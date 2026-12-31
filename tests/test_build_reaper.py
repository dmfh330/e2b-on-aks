"""不访问 Azure，验证构建池自动回收的 .env 校验、Helm 渲染和 Terraform 权限声明。"""

import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
CHART_BASE = ['--set', 'storage.accountName=a', '--set', 'kubeletClientId=x', '--set', 'ingressIP=1.2.3.4',
              '--set', 'ingress.publicIP.name=p', '--set', 'ingress.publicIP.resourceGroup=r']
REAPER = ['--set', 'buildReaper.enabled=true', '--set', 'buildReaper.clientId=c', '--set', 'buildReaper.subscriptionId=s',
          '--set', 'buildReaper.resourceGroup=r', '--set', 'buildReaper.clusterName=k']


class EnvTest(unittest.TestCase):
    def run_env(self, value):
        with tempfile.TemporaryDirectory() as temp:
            lines = (ROOT / '.env.example').read_text().splitlines()
            lines = [x for x in lines if not x.startswith('BUILD_POOL_AUTO_STOP_MINUTES=')]
            if value is not None:
                lines.append(f'BUILD_POOL_AUTO_STOP_MINUTES="{value}"')
            Path(temp, '.env').write_text('\n'.join(lines))
            env = dict(PATH=os.environ['PATH'], ROOT=temp,
                       AZURE_SUBSCRIPTION_ID='00000000-0000-4000-8000-000000000000',
                       PG_CONNECTION='postgresql://example@example.invalid/db?sslmode=verify-full')
            return subprocess.run(['bash', '-eu', '-c', '''
                source scripts/lib/env.sh
                load_env
                validate_env
                if ((${#ENV_ERRORS[@]})); then printf '%s\\n' "${ENV_ERRORS[@]}" >&2; exit 1; fi
                export_tf_vars
                echo "$TF_VAR_build_pool_auto_stop_minutes"
            '''], cwd=ROOT, env=env, capture_output=True, text=True)

    def test_legacy_env_defaults_to_disabled(self):
        p = self.run_env(None)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.strip(), '0')

    def test_accepts_zero_and_fifteen(self):
        for value in ('0', '15', '60'):
            p = self.run_env(value)
            self.assertEqual(p.returncode, 0, p.stderr)
            self.assertEqual(p.stdout.strip(), value)

    def test_rejects_short_or_invalid(self):
        for value in ('7', '-1', 'abc', ''):
            p = self.run_env(value)
            self.assertNotEqual(p.returncode, 0, value)
            self.assertIn('BUILD_POOL_AUTO_STOP_MINUTES', p.stderr)


@unittest.skipUnless(shutil.which('helm'), 'helm not installed')
class ChartTest(unittest.TestCase):
    def render(self, *args):
        return subprocess.run(['helm', 'template', 't', str(ROOT / 'charts/e2b'), *CHART_BASE, *args],
                              capture_output=True, text=True)

    def test_disabled_by_default(self):
        p = self.render()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertNotIn('build-pool-reaper', p.stdout)
        self.assertNotIn('build-window-controller', p.stdout)
        self.assertNotIn('ops-monitor', p.stdout)

    def test_dashboard_control_is_strictly_opt_in(self):
        enable = ['--set', 'buildReaper.dashboardControl=true']
        self.assertNotEqual(self.render(*enable).returncode, 0)
        self.assertNotEqual(self.render(*REAPER, *enable, '--set', 'buildReaper.agentPool=orch').returncode, 0)
        p = self.render(*REAPER, *enable)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('namespace: e2b-build-control', p.stdout)
        self.assertIn('/app/build-window.py', p.stdout)
        self.assertIn('resourceNames: [build-request]', p.stdout)
        self.assertIn('resourceNames: [build-report]', p.stdout)

    def test_monitor_references_a_secret_and_has_limited_permissions(self):
        p = self.render('--set', 'opsAlerts.enabled=true')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('secretKeyRef: { name: e2b-ops-alerts, key: WEBHOOK_URL }', p.stdout)
        self.assertIn('resourceNames: [e2b-ops-state]', p.stdout)
        self.assertIn('name: REPORT_HEARTBEAT, value: "true"', p.stdout)
        self.assertIn('SELECT(name, free_space, total_space) ON system.disks', p.stdout)
        self.assertNotIn('ON system.disks', self.render().stdout)

    def test_enabled_renders_workload_identity(self):
        p = self.render(*REAPER, '-s', 'templates/build-reaper.yaml')
        self.assertEqual(p.returncode, 0, p.stderr)
        out = p.stdout
        self.assertIn('azure.workload.identity/client-id: "c"', out)
        self.assertIn('azure.workload.identity/use: "true"', out)
        self.assertIn('concurrencyPolicy: Forbid', out)
        self.assertIn('resourceNames: [build-pool-lease]', out)
        self.assertIn('verbs: [get]', out)
        # 停池前必须再读一次租约：check_lease 在 stop 之前出现两次。
        script = out[out.index('check_lease()'):out.index('nodepool stop')]
        self.assertEqual(script.count('check_lease\n'), 2)
        self.assertIn('active_template_builds', out)
        self.assertIn("status_group = 'pending' and a.created_at > now() - interval '30 minutes'", out)
        self.assertIn('value: "build"', out)

    def test_rejects_short_idle_and_missing_identity(self):
        p = self.render(*REAPER, '--set', 'buildReaper.idleMinutes=5')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('idleMinutes', p.stderr)
        p = self.render(*REAPER, '--set', 'buildReaper.clientId=')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('clientId', p.stderr)


class TerraformTest(unittest.TestCase):
    def test_role_is_minimal_and_covers_subnet_join(self):
        tf = (ROOT / 'terraform/infra/build_reaper.tf').read_text()
        actions = set(re.findall(r'"(Microsoft\.[^"]+)"', tf))
        self.assertEqual(actions, {
            'Microsoft.ContainerService/managedClusters/read',
            'Microsoft.ContainerService/managedClusters/agentPools/read',
            'Microsoft.ContainerService/managedClusters/agentPools/write',
            'Microsoft.Network/virtualNetworks/subnets/join/action',
        })
        self.assertIn('scope              = azurerm_subnet.sandbox.id', tf)
        self.assertIn('system:serviceaccount:e2b:build-pool-reaper', tf)
        # 每个支持 tags 的资源都要带 local.tags。
        self.assertIn('tags                = local.tags', tf)


if __name__ == '__main__':
    unittest.main()
