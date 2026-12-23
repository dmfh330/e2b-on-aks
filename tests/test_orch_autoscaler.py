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
        self.nodes.append({'metadata': dict(name=name, labels=labels, annotations=annotations), 'spec': {}})
        self.api.append(dict(id=name, status='standby' if state else 'ready', sandboxCount=0,
                             sandboxStartingCount=0, metrics={}))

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
