"""离线模拟多节点快照迁移。只测试调度边界、内容验证和失败恢复。"""

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch


class RoundTripTest(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[1] / 'scripts/verify-multinode.py'
        spec = importlib.util.spec_from_file_location('verify_multinode', path)
        self.v = v = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, E2B_API_URL='http://test.invalid', E2B_ADMIN_TOKEN='test'), \
                patch.dict(sys.modules, e2b=MagicMock(), requests=MagicMock()):
            spec.loader.exec_module(v)
        self.sizes = {'a': v.D4DS, 'b': v.D4DS, 'test': v.D4S}
        self.sbx = MagicMock(sandbox_id='s')
        self.sbx.files.read.side_effect = lambda _: self.sbx.files.write.call_args.args[1]
        self.sbx.commands.run.return_value.stdout = 'digest  /file'
        v.nodes = Mock(return_value=[{'id': name, 'status': 'ready'} for name in self.sizes])
        self.original_placement = v.placement
        v.placement = Mock(side_effect=[{}, {'s': 'a'}, {}, {'s': 'test'}])
        v.exercise_disk = Mock(return_value='digest')
        v.log = Mock()
        v.Sandbox.connect.return_value = self.sbx
        v.set_status = Mock()

    def verify(self):
        args = SimpleNamespace(d4s_round_trip=True, io_seconds=1, timeout=180, force_cross_node=False)
        self.v.check_resume([self.sbx], 0, {'s': 'test'}, args, self.sizes)

    def test_round_trip(self):
        self.verify()
        calls = self.v.set_status.call_args_list
        self.assertEqual([c.args[:2] for c in calls], [
            ('test', 'standby'), ('test', 'ready'),
            ('a', 'standby'), ('b', 'standby'), ('b', 'ready'), ('a', 'ready'),
        ])
        self.assertEqual(len({c.args[2] for c in calls[2:]}), 1)
        self.assertEqual(self.v.exercise_disk.call_count, 2)
        self.assertEqual(len({c.args[0] for c in self.sbx.files.write.call_args_list}), 2)

    def test_partial_standby_failure_releases_only_successful_changes(self):
        self.v.set_status.side_effect = [None, None, None, RuntimeError('busy'), None]
        with self.assertRaisesRegex(RuntimeError, 'busy'):
            self.verify()
        self.assertEqual(self.v.set_status.call_args.args[:2], ('a', 'ready'))
        self.assertEqual(self.v.set_status.call_count, 5)

    def test_resume_failure_restores_source(self):
        self.v.Sandbox.connect.side_effect = RuntimeError('resume failed')
        with self.assertRaisesRegex(RuntimeError, 'resume failed'):
            self.verify()
        self.assertEqual(self.v.set_status.call_args.args[:2], ('test', 'ready'))

    def test_wrong_machine_fails(self):
        self.v.placement.side_effect = [{}, {'s': 'test'}]
        with self.assertRaisesRegex(RuntimeError, '机型'):
            self.verify()

    def test_changed_file_fails(self):
        self.sbx.commands.run.return_value.stdout = 'corrupted  /file'
        with self.assertRaisesRegex(RuntimeError, 'SHA-256'):
            self.verify()

    def test_scale_up_accepts_only_work_on_new_node(self):
        self.v.orch_nodes = Mock(return_value=set(self.sizes))
        self.v.kubectl = Mock()
        self.v.exercise = Mock(return_value=SimpleNamespace(sandbox_id='extra'))
        args = SimpleNamespace(timeout=600, template='base')
        self.v.placement.side_effect = [{'s': 'a'}, {'extra': 'test'}, {'s': 'b'}, {'extra': 'b'}]
        baseline = {'a', 'b'}
        self.assertEqual(self.v.check_scale_up([self.sbx], args, baseline, time.monotonic()), 'test')
        jobs = [self.sbx]
        with self.assertRaisesRegex(RuntimeError, '未验证新节点接单'):
            self.v.check_scale_up(jobs, args, baseline, time.monotonic())
        self.assertEqual(jobs[-1].sandbox_id, 'extra')  # 失败时同样交给 finally 清理

    def test_read_only_maintenance_and_zone_evidence(self):
        hosts = {n: {'metadata': {'labels': {'topology.kubernetes.io/zone': f'eastus2-{i}'},
                                  'annotations': {'cluster-autoscaler.kubernetes.io/scale-down-disabled': 'true'}},
                     'status': {'conditions': [{'type': 'Ready', 'status': 'True'}]}, 'spec': {}}
                 for i, n in enumerate(['a', 'b'], 1)}
        nodes = [dict(id=n, status='ready', sandboxCount=0, sandboxStartingCount=0, outstandingWork=0) for n in hosts]
        self.v.check_idle(hosts, nodes, {}, False, 2, 2)
        self.assertEqual(self.v.check_zones(hosts, hosts, 2), 2)
        with self.assertRaises(RuntimeError):
            self.v.check_idle(hosts, nodes, {}, True, 2)
        with self.assertRaises(RuntimeError):
            self.v.check_zones(hosts, ['a'], 2)
        for n in nodes:
            n.update(status='standby', statusOwner='maintenance')
        self.v.check_idle(hosts, nodes, {}, True, 2)
        for change in (dict(outstandingWork=1), dict(sandboxStartingCount=1), dict(sandboxCount=1),
                       dict(statusOwner='orch-autoscaler')):
            with self.assertRaises(RuntimeError):
                self.v.check_idle(hosts, [nodes[0] | change, nodes[1]], {}, True, 2)
        with self.assertRaises(RuntimeError):
            self.v.check_idle(hosts, nodes, {'active': 'a'}, True, 2)
        self.v.set_status.assert_not_called()

    def test_aggregate_report_has_no_workload_identifiers(self):
        self.assertEqual(self.v.percentiles([.2, .1, .4, .3]),
                         {'samples': 4, 'p50Ms': 200, 'p95Ms': 400, 'p99Ms': 400})
        objs = [MagicMock(sandbox_id='private-alpha'), MagicMock(sandbox_id='private-beta')]
        self.v.Sandbox.create.side_effect = objs
        self.v.check_sandbox = Mock()
        self.v.placement = Mock(return_value={'private-alpha': 'host-one', 'private-beta': 'host-two'})
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp, 'smoke.verification.json')
            with patch.object(sys, 'argv', ['verify', '--skip-pause', '--count', '2', '--report-json', str(report)]), \
                    patch.object(self.v, 'version', return_value='sample'):
                self.assertEqual(self.v.main(), 0)
            raw = report.read_text()
            self.assertNotIn('private-', raw)
            self.assertNotIn('host-', raw)
            data = json.loads(raw)
            self.assertTrue(data['passed'])
            self.assertEqual(data['create']['samples'], 2)
            self.assertEqual(data['placementCounts'], [1, 1])
            for obj in objs:
                obj.kill.assert_called_once()

    def test_placement_ignores_pod_left_by_removed_node(self):
        self.v.kubectl = Mock(side_effect=['old-pod deleted\nnew-pod present\n', 'present',
                                           'firecracker --api-sock /tmp/fc-idxyz-1.sock'])
        self.assertEqual(self.original_placement(), {'idxyz': 'present'})
        self.assertEqual(self.v.kubectl.call_args.args[:2], ('exec', 'new-pod'))

    def test_placement_does_not_hide_live_node_exec_errors(self):
        self.v.kubectl = Mock(side_effect=['pod present\n', 'present',
                                           subprocess.CalledProcessError(1, 'kubectl'), 'node/present'])
        with self.assertRaises(subprocess.CalledProcessError):
            self.original_placement()
