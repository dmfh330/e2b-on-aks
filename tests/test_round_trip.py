"""离线模拟多节点快照迁移。只测试调度边界、内容验证和失败恢复。"""

import importlib.util
import os
import subprocess
import sys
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
