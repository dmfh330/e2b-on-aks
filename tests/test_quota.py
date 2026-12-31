"""Exercise new, running and rotating pools using synthetic Azure responses."""

from pathlib import Path
import unittest

from scripts.lib.aks_quota import check


class QuotaTest(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[1] / '.env.example'
        self.env = {k: v.strip('"') for k, v in (s.split('=', 1) for s in path.read_text().splitlines()
                                                 if s and s[0].isupper())}
        self.skus, self.pools = [], []
        self.usage = [{'name': {'value': 'cores'}, 'currentValue': 16, 'limit': 24}]
        for pool in ('SYSTEM', 'ORCH', 'BUILD'):
            vm = self.env[f'{pool}_POOL_VM_SIZE']
            self.skus.append({'resourceType': 'virtualMachines', 'name': vm, 'family': pool,
                              'capabilities': [{'name': 'vCPUs', 'value': 4}, {'name': 'MemoryGB', 'value': 16}]})
            count = int(self.env[f'{pool}_POOL_MIN_COUNT'])
            self.pools.append({'name': pool.lower(), 'vmSize': vm, 'count': count, 'power': 'Running'})
            self.usage.append({'name': {'value': pool.lower()}, 'currentValue': count * 4, 'limit': 12})

    def messages(self, power='Running'):
        clusters = [{'power': power, 'pools': self.pools}] if power else []
        return list(check(self.env, {'value': self.skus}, self.usage, clusters))

    def test_existing_cluster_uses_only_incremental_quota(self):
        self.assertEqual(self.messages(), [])
        self.usage[0]['limit'] = 16
        self.assertEqual([k for k, _ in self.messages()], ['W'])
        self.env['ORCH_POOL_MIN_COUNT'] = '3'
        self.assertEqual(self.messages()[0][0], 'E')
        self.assertIn('4 additional', self.messages()[0][1])

    def test_new_and_stopped_clusters_need_full_capacity(self):
        for power in ('', 'Stopped'):
            self.assertIn('16 additional', self.messages(power)[0][1])
        for u in self.usage:
            u['currentValue'] = 0
        self.assertEqual(self.messages(''), [])

    def test_same_family_rotation_needs_parallel_quota(self):
        self.pools[1]['vmSize'] = 'Standard_D8s_v6'
        self.pools[1]['count'] = 3
        messages = self.messages()
        self.assertTrue(any(k == 'E' and '12 additional' in m and 'orch' in m for k, m in messages))

    def test_stopped_pool_is_not_available_capacity(self):
        self.pools[2]['power'] = 'Stopped'
        self.usage[0]['limit'] = 17
        self.assertIn('4 additional', self.messages()[0][1])

    def test_shape_validation_survives_zero_increment(self):
        self.env['SANDBOX_HUGEPAGES'] = '8192'
        self.assertEqual(len([m for k, m in self.messages() if k == 'E' and 'SANDBOX_HUGEPAGES' in m]), 2)

    def test_requested_zones_must_be_available_and_unrestricted(self):
        self.env['AKS_AVAILABILITY_ZONES'] = '1,2'
        for sku in self.skus:
            sku['locationInfo'] = [{'location': 'eastus2', 'zones': ['1', '2', '3']}]
        self.assertEqual(self.messages(), [])
        self.skus[1]['restrictions'] = [{'type': 'Zone', 'restrictionInfo': {'zones': ['2']}}]
        self.assertEqual(self.messages()[0][0], 'E')
        self.assertIn('Standard_D4s_v6', self.messages()[0][1])
