"""不读取部署凭据，验证 .env 兼容性、出口组合与增量费用。"""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from scripts.lib.check_egress import check


ROOT = Path(__file__).resolve().parents[1]


class EgressTest(unittest.TestCase):
    def validate(self, **overrides):
        with tempfile.TemporaryDirectory() as temp:
            # 旧配置没有以下新变量，依赖 load_env 的兼容默认值。
            new = ('AKS_OUTBOUND_TYPE=', 'AKS_LB_OUTBOUND_PORTS=', 'EGRESS_MIGRATION=',
                   'DASHBOARD_POSTGRES_MODE=', 'ORCH_POOL_ROTATION_ENABLED=')
            lines = (ROOT / '.env.example').read_text().splitlines()
            Path(temp, '.env').write_text('\n'.join(x for x in lines if not x.startswith(new)))
            env = dict(PATH=os.environ['PATH'], ROOT=temp,
                       AZURE_SUBSCRIPTION_ID='00000000-0000-4000-8000-000000000000',
                       PG_CONNECTION='postgresql://example@example.invalid/db?sslmode=verify-full', **overrides)
            return subprocess.run(['bash', '-eu', '-c', '''
                source scripts/lib/env.sh
                load_env
                validate_env
                export_tf_vars
                echo "$TF_VAR_aks_outbound_type $TF_VAR_aks_lb_outbound_ports $TF_VAR_egress_migration $TF_VAR_dashboard_postgres_mode"
            '''], cwd=ROOT, env=env, capture_output=True, text=True)

    def test_legacy_defaults(self):
        p = self.validate()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.strip(), 'userAssignedNATGateway 4096 false nat')

    def test_lb_without_dashboard_path_is_rejected(self):
        p = self.validate(AKS_OUTBOUND_TYPE='loadBalancer')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('DASHBOARD_POSTGRES_MODE', p.stderr)
        for extra in ({'EGRESS_MIGRATION': 'true'}, {'DASHBOARD_POSTGRES_MODE': 'disabled'},
                      {'DASHBOARD_POSTGRES_MODE': 'private'}):
            p = self.validate(AKS_OUTBOUND_TYPE='loadBalancer', **extra)
            self.assertEqual(p.returncode, 0, p.stderr)

    def test_port_budget_includes_rollout(self):
        for ports in ('-1', '8.5', '4097', '8192', '64008'):
            p = self.validate(AKS_OUTBOUND_TYPE='loadBalancer', AKS_LB_OUTBOUND_PORTS=ports,
                              DASHBOARD_POSTGRES_MODE='private')
            self.assertNotEqual(p.returncode, 0, ports)
            self.assertIn('AKS_LB_OUTBOUND_PORTS', p.stderr)

    def test_service_cidr_and_dns(self):
        opts = dict(SERVICE_CIDR='10.98.0.0/16', DNS_SERVICE_IP='10.98.0.10')
        p = self.validate(**opts)
        self.assertEqual(p.returncode, 0, p.stderr)
        for change in ({'DNS_SERVICE_IP': '10.98.0.201'}, {'DNS_SERVICE_IP': '10.98.0.1'},
                       {'SERVICE_CIDR': '10.98.0.0/25'},
                       {'E2B_VALUES': '{"fixedClusterIPs":{"vector":"10.96.0.200"}}'},
                       {'E2B_VALUES': '{"fixedClusterIPs":{"vector":"10.98.0.201"}}'}):
            p = self.validate(**(opts | change))
            self.assertNotEqual(p.returncode, 0, change)
            self.assertIn('SERVICE_CIDR', p.stderr)

    def test_incremental_cost(self):
        def monthly(*args):
            output = subprocess.check_output([sys.executable, 'scripts/estimate-azure-cost.py',
                                              '--aks-egress-gb', '100', *args], cwd=ROOT, text=True)
            return float(output.splitlines()[-1].split('|')[2])

        lb = monthly('--lb-egress')
        self.assertAlmostEqual(monthly() - lb, 32.85 + 100 * (0.045 - 0.005))
        self.assertAlmostEqual(monthly('--lb-egress', '--egress-migration') - lb, 32.85 + 3.65)

    def test_migration_budget(self):
        def local_cost(*args):
            result = subprocess.check_output([sys.executable, 'scripts/estimate-azure-cost.py', *args],
                                             cwd=ROOT, text=True)
            return float(result.splitlines()[-1].split('|')[2])

        # Dashboard 按 0.25 vCPU / 0.5 GiB 计（2026-12-20 起）。
        self.assertEqual(local_cost(), 795.28)
        self.assertEqual(local_cost('--state-pe'), 809.88)
        self.assertEqual(local_cost('--postgres-pe'), 803.08)
        self.assertEqual(local_cost('--state-pe', '--postgres-pe'), 817.68)
        self.assertEqual(local_cost('--private-access'), 817.68)
        self.assertEqual(local_cost('--private-access', '--build-hours', '30', '--lb-egress'), 610.53)
        self.assertEqual(local_cost('--d4s-orch'), local_cost())
        self.assertEqual(local_cost('--private-access', '--existing-pvc'), 816.81)
        self.assertEqual(local_cost('--private-access', '--existing-pvc', '--build-hours', '30'), 642.51)
        # 全私网之前的历史口径保持不变：两个私有终结点加一个 DNS 区为 $15.10。
        self.assertEqual(local_cost('--no-private-access'), 802.58)
        self.assertEqual(local_cost('--existing-pvc', '--no-private-access'), 801.71)
        self.assertEqual(local_cost('--existing-pvc', '--d4ds-orch', '--keep-warm', '--no-private-access'), 876.00)
        self.assertAlmostEqual(local_cost('--private-access') - local_cost('--legacy-state-only'), 15.10)
        # 常驻比按需 30 小时多 700 小时空闲费：700 × 3600 × (0.25 + 0.5) × 0.000003。
        self.assertAlmostEqual(local_cost('--keep-warm') - local_cost(), 5.67, places=2)


class AzureRoutingTest(unittest.TestCase):
    def setUp(self):
        self.env = dict(NAME_PREFIX='demo', RESOURCE_GROUP='rg', AKS_OUTBOUND_TYPE='loadBalancer',
                        EGRESS_MIGRATION='false', AKS_LB_OUTBOUND_PORTS='4096')
        self.rule = {'frontendIPConfigurations': [{'id': 'out'}], 'allocatedOutboundPorts': 4096}
        self.data = {
            ('aks', 'show'): {'nodeResourceGroup': 'mc', 'networkProfile': {'outboundType': 'loadBalancer'}},
            ('network', 'public-ip'): [
                {'name': 'pip-demo-ingress', 'id': 'ip1'},
                {'name': 'pip-demo-lb-egress', 'id': 'ip2', 'ipAddress': '192.0.2.11'},
            ],
            ('network', 'nat'): [],
            ('network', 'vnet'): [{'name': 'snet-' + n} for n in ('system', 'sandbox', 'dashboard')],
            ('network', 'lb'): {'outboundRules': [self.rule], 'frontendIPConfigurations': [
                {'id': 'in', 'publicIPAddress': {'id': 'IP1'}},
                {'id': 'out', 'publicIPAddress': {'id': 'IP2'}},
            ]},
        }

    def az(self, group, *args):
        self.assertEqual(group, 'mc' if args[1] == 'lb' else 'rg')
        return self.data[args[:2]]

    def test_lb_and_retained_nat(self):
        self.assertEqual(check(self.env, self.az), ('192.0.2.11', None))
        self.env['EGRESS_MIGRATION'] = 'true'
        self.data['network', 'public-ip'].append({'name': 'pip-demo-nat', 'ipAddress': '192.0.2.10',
                                                   'natGateway': {'id': 'nat'}})
        self.data['network', 'nat'].append({'name': 'ng-demo', 'id': 'nat'})
        self.data['network', 'vnet'][2]['natGateway'] = {'id': 'nat'}
        self.assertEqual(check(self.env, self.az), ('192.0.2.11', '192.0.2.10'))

    def test_incorrect_snat_ports(self):
        self.rule['allocatedOutboundPorts'] = 0
        with self.assertRaisesRegex(ValueError, 'SNAT'):
            check(self.env, self.az)

    def test_leftover_nat_override(self):
        self.data['network', 'vnet'][1]['natGateway'] = {'id': 'other'}
        with self.assertRaisesRegex(ValueError, 'snet-sandbox'):
            check(self.env, self.az)

    def test_inbound_ip_not_accepted_for_egress(self):
        self.rule['frontendIPConfigurations'][0]['id'] = 'in'
        with self.assertRaisesRegex(ValueError, 'dedicated|独立公网 IP'):
            check(self.env, self.az)
