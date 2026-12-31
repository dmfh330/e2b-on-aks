"""维护窗口的 Terraform 计划审查，所有测试只用合成数据。"""

import unittest

from scripts.lib.infra_plan import review


class InfraPlanTest(unittest.TestCase):
    def setUp(self):
        self.plan = {'resource_changes': []}
        self.cluster = self.change('azurerm_kubernetes_cluster.main',
                                   {'network_profile': [{'outbound_type': 'userAssignedNATGateway'}]})
        self.pool = self.change('azurerm_kubernetes_cluster_node_pool.orchestrator',
                                {'vm_size': 'Standard_D4ds_v6'})
        self.nat = self.change('azurerm_public_ip.nat[0]', {'ip_address': '192.0.2.10'})

    def change(self, address, values):
        c = {'actions': ['no-op'], 'before': values, 'after': values}
        self.plan['resource_changes'].append({'address': address, 'change': c})
        return c

    def test_unmodified_plan(self):
        self.assertEqual(review(self.plan), [])

    def test_stopped_build_pool_blocked(self):
        running = {'auto_scaling_enabled': True, 'min_count': 1, 'max_count': 1}
        builder = self.change('azurerm_kubernetes_cluster_node_pool.builder',
                              {'auto_scaling_enabled': False, 'min_count': 0, 'max_count': 0})
        builder.update(actions=['update'], after=running)
        with self.assertRaisesRegex(ValueError, 'build-pool.sh start'):
            review(self.plan)
        builder.update(actions=['no-op'], before=running)
        self.assertEqual(review(self.plan), [])

    def test_replacement_blocked(self):
        for resource in (self.pool, self.cluster):
            resource['actions'] = ['create', 'delete']
            with self.assertRaises(ValueError):
                review(self.plan)

    def test_rezoning_an_existing_pool_is_blocked(self):
        self.pool['after'] = {**self.pool['before'], 'zones': ['1', '2']}
        with self.assertRaisesRegex(ValueError, 'AKS_AVAILABILITY_ZONES'):
            review(self.plan)
            resource['actions'] = ['no-op']

    def test_staged_switch_and_rollback(self):
        self.cluster.update(actions=['update'], after={'network_profile': [{'outbound_type': 'loadBalancer'}]})
        with self.assertRaisesRegex(ValueError, 'EGRESS_MIGRATION'):
            review(self.plan)
        lb = self.change('azurerm_public_ip.lb_egress[0]', {'ip_address': '192.0.2.11'})
        self.assertEqual(len(review(self.plan)), 1)
        self.cluster['after'], self.cluster['before'] = self.cluster['before'], self.cluster['after']
        self.assertEqual(len(review(self.plan)), 1)
        lb.update(actions=['delete'], after=None)
        with self.assertRaisesRegex(ValueError, 'EGRESS_MIGRATION'):
            review(self.plan)

    def test_rotation_is_separate(self):
        self.pool.update(actions=['update'], after={'vm_size': 'Standard_D4s_v6'})
        with self.assertRaisesRegex(ValueError, 'ORCH_POOL_ROTATION_ENABLED'):
            review(self.plan)
        self.pool['after']['temporary_name_for_rotation'] = 'orchtmp'
        self.assertEqual(len(review(self.plan)), 1)
        self.nat.update(actions=['delete'], after=None)
        with self.assertRaisesRegex(ValueError, 'separate windows|不同维护窗口'):
            review(self.plan)

    def test_retire_old_address_requires_confirmation(self):
        self.nat.update(actions=['delete'], after=None)
        self.assertEqual(len(review(self.plan)), 1)

    def test_data_replacement_blocked(self):
        for address in ('azurerm_storage_account.main', 'azurerm_storage_container.templates'):
            resource = self.change(address, {})
            resource['actions'] = ['delete', 'create']
            with self.assertRaisesRegex(ValueError, 'templates and snapshots|模板和快照'):
                review(self.plan)
            resource['actions'] = ['update']
        self.assertEqual(review(self.plan), [])

    def test_redis_replacement_needs_confirmation(self):
        self.change('azurerm_managed_redis.main', {})['actions'] = ['delete', 'create']
        self.assertEqual(len(review(self.plan)), 1)
