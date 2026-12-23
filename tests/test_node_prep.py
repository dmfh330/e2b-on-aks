"""从 node-prep 模板取出巡检脚本，用假的 curl、nsenter 运行。无需集群。"""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import textwrap
import unittest


SOURCE = Path(__file__).resolve().parents[1] / 'charts/e2b/templates/node-prep.yaml'


def node(hugepages):
    return f"""echo '{{"status":{{"allocatable":{{"hugepages-2Mi":"{hugepages}"}}}}}}'"""


@unittest.skipUnless(shutil.which('bash') and shutil.which('jq'), 'bash or jq not installed')
class NodePrepLoopTest(unittest.TestCase):
    def restarts(self, curl, iterations=6):
        script = textwrap.dedent(SOURCE.read_text().split('            - |\n', 1)[1])
        functions = script[script.index('kube() {'):script.index('# 宿主机实际预留')]
        loop = script[script.index('restarts=0'):]
        with tempfile.TemporaryDirectory() as temp:
            for name, body in (('curl', curl), ('nsenter', f'echo restart >> {temp}/restarted')):
                stub = Path(temp, name)
                stub.write_text(f'#!/bin/sh\n{body}\n')
                stub.chmod(0o755)
            Path(temp, 'token').write_text('t')
            # sleep 计数后退出，让无限循环在固定轮数后结束。
            harness = (f'set -uo pipefail\nSA={temp}; NODE_NAME=n1; n=0\n'
                       f'sleep() {{ n=$((n + 1)); [ "$n" -lt {iterations} ] || exit 0; }}\n'
                       'host_mi() { echo 6144; }\n' + functions + loop)
            env = dict(os.environ, PATH=f'{temp}:{os.environ["PATH"]}')
            out = subprocess.run(['bash', '-c', harness], env=env, capture_output=True, text=True, timeout=30)
            self.assertEqual(out.returncode, 0, out.stderr)
            restarted = Path(temp, 'restarted')
            return len(restarted.read_text().splitlines()) if restarted.exists() else 0

    def test_api_failure_does_not_restart_kubelet(self):
        self.assertEqual(self.restarts('exit 22'), 0)
        self.assertEqual(self.restarts('exit 0'), 0)  # 空响应

    def test_matching_pages_do_not_restart(self):
        self.assertEqual(self.restarts(node('6Gi')), 0)

    def test_persistent_mismatch_stops_after_three_restarts(self):
        self.assertEqual(self.restarts(node('0'), iterations=10), 3)


if __name__ == '__main__':
    unittest.main()
