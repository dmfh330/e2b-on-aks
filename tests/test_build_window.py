"""Replay the paid build pool control path without Azure or Kubernetes credentials."""

import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('window', Path(__file__).parents[1] / 'charts/e2b/files/build-window.py')
window = importlib.util.module_from_spec(spec)
spec.loader.exec_module(window)


class BuildWindowTest(unittest.TestCase):
    def setUp(self):
        self.pool = dict(name='build', mode='User', nodeLabels={'e2b.dev/role': 'builder'},
                         powerState={'code': 'Stopped'}, provisioningState='Succeeded', vmSize='Standard_D4ds_v6',
                         location='eastus2', count=1, enableAutoScaling=True)

    def test_only_a_recent_explicit_request_starts_the_pool(self):
        self.assertEqual(window.decide(self.pool, (9000, 0, 0, '1'), 0, 1400), 'keep')
        self.assertEqual(window.decide(self.pool, (0, 1000, 4600, '2'), 0, 1400), 'start')
        self.assertEqual(window.decide(self.pool, (0, 1000, 4600, '2'), 0, 2500), 'keep')
        self.pool['name'] = 'orch'
        with self.assertRaises(ValueError):
            window.decide(self.pool, (0, 1000, 4600, '2'), 0, 1400)

    def test_stop_requires_both_leases_and_no_active_builds(self):
        self.pool['powerState']['code'] = 'Running'
        for cli, until, active in [(3000, 0, 0), (0, 4000, 0), (0, 0, 1)]:
            self.assertEqual(window.decide(self.pool, (cli, 1000, until, '1'), active, 2000), 'keep')
        self.assertEqual(window.decide(self.pool, (0, 1000, 0, '1'), 0, 2000), 'stop')
        self.pool.update(enableAutoScaling=False, count=0)
        self.assertEqual(window.decide(self.pool, (0, 1000, 4600, '2'), 0, 1200), 'restore-autoscaling')
        self.pool['provisioningState'] = 'Updating'
        self.assertEqual(window.decide(self.pool, (0, 1000, 4600, '2'), 0, 1200), 'wait')

    def test_lease_limit_and_malformed_input_fail_closed(self):
        for data in ({'issuedAt': '1000', 'until': '99999'}, {'issuedAt': 'bad'}, {'until': '0'}):
            with patch.object(window, 'configmap', side_effect=[{'data': {'until': '0'}}, {'data': data}]), \
                    patch.object(window.Path, 'read_text', return_value='test'), self.assertRaises((ValueError, KeyError)):
                window.leases(1000)

    def test_node_hours_skip_gaps_and_reset_at_month_boundary(self):
        self.pool['powerState']['code'] = 'Running'
        first = window.sample({}, self.pool, 1000)
        next_sample = window.sample(first, self.pool, 1300)
        self.assertEqual(next_sample['nodeSeconds'], 300)
        self.assertEqual(window.sample(next_sample, self.pool, 2600)['nodeSeconds'], 300)
        self.assertEqual(window.sample(next_sample, self.pool, 32 * 86400)['nodeSeconds'], 0)

    def test_renewal_before_stop_prevents_arm_write(self):
        self.pool['powerState']['code'] = 'Running'
        old = (0, 0, 0, '1')
        env = {k: 'sample' for k in ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'AZURE_FEDERATED_TOKEN_FILE',
                                      'SUBSCRIPTION_ID', 'RESOURCE_GROUP', 'CLUSTER_NAME']}
        with patch.dict(window.os.environ, env, AGENT_POOL='build'), \
                patch.object(window.Path, 'read_text', return_value='0'), \
                patch.object(window, 'leases', side_effect=[old, old, (1234, 0, 0, '1')]), \
                patch.object(window, 'configmap', return_value={'metadata': {'resourceVersion': '1'}}), \
                patch.object(window, 'az', side_effect=['', window.json.dumps(self.pool)]) as az, patch('builtins.print'):
            window.reconcile()
        self.assertEqual(az.call_count, 2)
