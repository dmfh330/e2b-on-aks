"""离线回放测试池加入、真实负载扩容和排空。无需集群或 Azure 凭据。"""

import importlib.util
import os
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit


SCRIPT = Path(__file__).resolve().parents[1] / 'charts/e2b/files/orch-autoscaler.py'


class AutoscalerTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location('autoscaler', SCRIPT)
        a = self.a = importlib.util.module_from_spec(spec)
        env = dict(NAMESPACE='e2b', ADMIN_TOKEN='test', AGENT_POOL='orch', MIN_NODES='2', MAX_NODES='3')
        with patch.dict(os.environ, env, clear=True), patch('ssl.create_default_context'):
            spec.loader.exec_module(a)
        a.log = Mock()
        self.controller = a.Controller()
        self.current = 2
        self.nodes = []
        self.api = []
        self.add('orch1')
        self.add('orch2')
        a.e2b = Mock(return_value=self.api)
        a.kube = Mock(side_effect=self.kube)
        a.annotate_node = Mock()

    def add(self, name, pool='orch', state=None):
        labels = {'e2b.dev/role': 'orchestrator', 'agentpool': pool}
        annotations = {self.a.STATE: state} if state else {}
        self.nodes.append({'metadata': dict(name=name, labels=labels, annotations=annotations, resourceVersion='1'),
                           'spec': {'unschedulable': state == 'removing'}})
        self.api.append(dict(id=name, status='standby' if state else 'ready', sandboxCount=0,
                             sandboxStartingCount=0, outstandingWork=0, metrics={},
                             statusOwner=self.a.OWNER if state else None))

    def patch_node(self, name, annotations, unschedulable=None, resource_version=None):
        node = next(n for n in self.nodes if n['metadata']['name'] == name)
        meta = node['metadata']
        if resource_version is not None:
            self.assertEqual(meta['resourceVersion'], resource_version)
        meta['resourceVersion'] = str(int(meta['resourceVersion']) + 1)
        for k, v in annotations.items():
            if v is None:
                meta['annotations'].pop(k, None)
            else:
                meta['annotations'][k] = v
        if unschedulable is not None:
            node['spec']['unschedulable'] = unschedulable
        return node

    def kube(self, method, path, body=None):
        if path.startswith('/api/v1/nodes?'):
            selector = parse_qs(urlsplit(path).query)['labelSelector'][0]
            labels = dict(pair.split('=') for pair in selector.split(','))
            self.assertEqual(labels, {'e2b.dev/role': 'orchestrator', 'agentpool': 'orch'})
            return {'items': [n for n in self.nodes if labels.items() <= n['metadata']['labels'].items()]}
        if path.endswith('/deployments/orch-capacity') and method == 'GET':
            return {'spec': {'replicas': self.current}}
        if path.endswith('/orch-capacity/scale') and method == 'PATCH':
            self.current = body['spec']['replicas']
            return
        if '/pods?' in path:
            return {'items': []}
        self.fail((method, path))

    def test_foreign_pool_is_not_managed(self):
        self.add('test1', 'd4stest')
        self.api[-1]['metrics']['allocatedMemoryBytes'] = 6 * self.a.GIB
        self.api[0]['metrics']['allocatedMemoryBytes'] = self.a.GIB
        self.controller.tick()
        self.assertEqual(self.current, 2)
        self.assertEqual({c.args[0] for c in self.a.annotate_node.call_args_list}, {'orch1', 'orch2'})
        self.assertIsNone(self.controller.over_since)

    def test_registration_does_not_create_demand(self):
        self.add('surge')
        self.api.pop()  # 节点已注册到 K8s，E2B 未就绪
        self.controller.tick()
        self.assertEqual(self.current, 2)
        self.a.annotate_node.assert_any_call('surge', {self.a.NO_SCALE_DOWN: 'true'})

    def test_scale_up_and_limit(self):
        self.api[0]['metrics']['allocatedMemoryBytes'] = 6 * self.a.GIB
        self.controller.tick()
        self.assertEqual(self.current, 2)
        self.api[1]['metrics']['allocatedMemoryBytes'] = self.a.GIB // 2
        self.controller.tick()
        self.assertEqual(self.current, 3)
        self.add('orch3')
        self.add('surge')
        self.controller.tick()
        self.assertEqual(self.current, 3)

    def test_wait_for_drain(self):
        self.current = 3
        self.add('orch3', state='draining')
        self.api[-1]['sandboxCount'] = 1
        self.controller.tick()
        self.assertEqual(self.current, 3)
        self.api[-1]['sandboxCount'] = 0
        self.controller.tick()
        self.assertEqual(self.current, 3)
        self.controller.tick()
        self.assertEqual(self.current, 2)
        cordons = [c for c in self.a.annotate_node.call_args_list if c.kwargs.get('unschedulable')]
        self.assertEqual(len(cordons), 1)
        self.assertEqual(cordons[0].args[0], 'orch3')
        self.assertEqual(cordons[0].args[1][self.a.STATE], 'removing')
        self.assertIsNone(cordons[0].args[1][self.a.NO_SCALE_DOWN])

    def tick_at(self, now):
        with patch.object(self.a.time, 'time', return_value=now):
            self.controller.tick()

    def test_cancel_does_not_accept_work_when_protection_patch_fails(self):
        self.add('orch3', state='removing')
        self.api[0]['metrics']['allocatedMemoryBytes'] = 7 * self.a.GIB
        self.a.annotate_node.side_effect = RuntimeError('conflict')
        with self.assertRaisesRegex(RuntimeError, 'conflict'):
            self.controller.tick()
        self.assertEqual(self.a.annotate_node.call_args.kwargs['resource_version'], '1')
        self.a.e2b.assert_called_once_with('GET', '/nodes')

    def test_cancel_retries_after_e2b_failure_and_restart(self):
        self.add('orch3', state='removing')
        self.api[0]['metrics']['allocatedMemoryBytes'] = 7 * self.a.GIB
        self.a.annotate_node.side_effect = self.patch_node
        self.a.set_e2b_status = Mock(side_effect=RuntimeError('unavailable'))
        with self.assertRaisesRegex(RuntimeError, 'unavailable'):
            self.controller.tick()
        ann = self.nodes[2]['metadata']['annotations']
        self.assertEqual(ann[self.a.STATE], 'restoring')
        self.assertEqual(ann[self.a.NO_SCALE_DOWN], 'true')
        self.a.set_e2b_status.side_effect = None
        self.api[0]['metrics'].clear()
        self.a.Controller().tick()
        self.a.set_e2b_status.assert_called_with('orch3', 'ready')
        self.assertNotIn(self.a.STATE, ann)
        self.assertFalse(self.nodes[2]['spec']['unschedulable'])
        self.assertEqual(ann[self.a.NO_SCALE_DOWN], 'true')

    def test_reprotect_busy_node_even_if_demand_dropped(self):
        self.add('orch3', state='removing')
        self.api[2].update(status='ready', statusOwner=None, sandboxCount=1)
        self.a.annotate_node.side_effect = self.patch_node
        self.controller.tick()
        ann = self.nodes[2]['metadata']['annotations']
        self.assertEqual(ann[self.a.NO_SCALE_DOWN], 'true')
        self.assertNotIn(self.a.STATE, ann)
        self.a.e2b.assert_called_once_with('GET', '/nodes')

    def test_manual_standby_and_missing_counters_cannot_be_removed(self):
        self.add('orch3', state='draining')
        self.current = 3
        self.api[2]['statusOwner'] = 'maintenance'
        self.controller.tick()
        self.controller.tick()
        self.api[2]['statusOwner'] = self.a.OWNER
        del self.api[2]['outstandingWork']
        self.controller.tick()
        self.controller.tick()
        self.assertEqual(self.current, 3)
        self.assertFalse(any(c.kwargs.get('unschedulable') for c in self.a.annotate_node.call_args_list))

    def test_removing_without_ownership_does_not_resume_scheduling(self):
        self.add('orch3', state='removing')
        self.api[2]['statusOwner'] = 'maintenance'
        self.a.annotate_node.side_effect = self.patch_node
        self.controller.tick()
        self.a.e2b.assert_called_once_with('GET', '/nodes')
        self.assertTrue(self.nodes[2]['spec']['unschedulable'])
        self.assertEqual(self.nodes[2]['metadata']['annotations'][self.a.NO_SCALE_DOWN], 'true')

    def test_deleting_node_cannot_be_restored(self):
        self.add('orch3', state='restoring')
        self.nodes[2]['metadata']['deletionTimestamp'] = '2026-12-25T00:00:00Z'
        self.controller.tick()
        self.a.e2b.assert_called_once_with('GET', '/nodes')
        self.assertNotIn('orch3', [c.args[0] for c in self.a.annotate_node.call_args_list])

    def test_losing_a_second_node_cancels_a_drain_before_handover(self):
        self.add('orch3', state='draining')
        self.current = 3
        self.a.annotate_node.side_effect = self.patch_node
        self.controller.tick()
        self.api[1]['status'] = 'unhealthy'
        self.controller.tick()
        self.a.e2b.assert_called_with('POST', '/nodes/orch3', {'status': 'ready', 'owner': self.a.OWNER})
        self.assertEqual(self.current, 3)
        self.assertEqual(self.nodes[2]['metadata']['annotations'][self.a.NO_SCALE_DOWN], 'true')

    def test_last_patch_failure_leaves_restartable_protected_node(self):
        self.add('orch3', state='restoring')
        self.nodes[2]['metadata']['annotations'][self.a.NO_SCALE_DOWN] = 'true'
        self.a.annotate_node.side_effect = RuntimeError('write failed')
        with self.assertRaisesRegex(RuntimeError, 'write failed'):
            self.controller.tick()
        self.api[2].update(status='ready', statusOwner=None, sandboxCount=1)
        self.a.annotate_node.side_effect = self.patch_node
        self.a.Controller().tick()
        ann = self.nodes[2]['metadata']['annotations']
        self.assertNotIn(self.a.STATE, ann)
        self.assertEqual(ann[self.a.NO_SCALE_DOWN], 'true')
        self.assertEqual(sum(c.args[0] == 'POST' for c in self.a.e2b.call_args_list), 1)

    def test_unavailable_node_is_replaced_after_grace(self):
        self.api[0]['metrics']['allocatedMemoryBytes'] = 6 * self.a.GIB
        self.api[1].update(status='unhealthy', metrics={'allocatedMemoryBytes': 6 * self.a.GIB})
        self.tick_at(1000)
        self.assertEqual(self.current, 2)  # 宽限期内：可能只是 orchestrator 在重启
        self.tick_at(1000 + self.a.UNAVAILABLE_GRACE)
        self.assertEqual(self.current, 3)

    def test_recovery_resets_grace(self):
        self.api[0]['metrics']['allocatedMemoryBytes'] = 6 * self.a.GIB
        for now, status in ((1000, 'unhealthy'), (1100, 'ready'), (1000 + self.a.UNAVAILABLE_GRACE, 'unhealthy')):
            self.api[1]['status'] = status
            self.tick_at(now)
        self.assertEqual(self.current, 2)

    def test_cordoned_node_without_demand_adds_nothing(self):
        self.nodes[1]['spec']['unschedulable'] = True
        self.tick_at(1000)
        self.tick_at(1000 + self.a.UNAVAILABLE_GRACE)
        self.assertEqual(self.current, 2)

    def test_scale_down_keeps_minimum_ready_nodes(self):
        self.current = 3
        self.add('orch3')
        self.api[2]['status'] = 'unhealthy'
        self.a.set_e2b_status = Mock()
        self.tick_at(1000)
        self.tick_at(1000 + self.a.SCALE_DOWN_DELAY)
        self.a.set_e2b_status.assert_not_called()
        self.api[2]['status'] = 'ready'
        self.tick_at(2000 + self.a.SCALE_DOWN_DELAY)
        self.tick_at(2000 + 2 * self.a.SCALE_DOWN_DELAY)
        self.a.set_e2b_status.assert_called_once()
