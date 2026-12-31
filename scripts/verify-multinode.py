#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["e2b==2.68.1", "requests==2.34.2"]
# ///
"""多节点验收：沙箱分布在 >=2 个 orchestrator 节点，命令/文件/端口/暂停恢复全部可用。

用法（在仓库根目录）：
    eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
    export E2B_ADMIN_TOKEN=$(kubectl -n e2b get secret e2b-secrets -o jsonpath='{.data.ADMIN_TOKEN}' | base64 -d)
    kubectl -n e2b port-forward svc/api 8080:80 &           # 仅无域名模式
    export E2B_ADMIN_API_URL=http://127.0.0.1:8080          # 仅无域名模式
    uv run scripts/verify-multinode.py --count 8

环境变量：E2B_API_URL、E2B_API_KEY、E2B_DOMAIN、E2B_ADMIN_TOKEN，无域名模式另需 E2B_SANDBOX_URL。
沙箱落在哪个节点通过 kubectl 读取各节点上的 Firecracker 进程确定（需要当前 kubeconfig 能 exec 到 e2b 命名空间）；
/nodes 的 sandboxCount 是周期同步的指标，不能用来即时判断。
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
from importlib.metadata import version
from math import ceil
from pathlib import Path
from uuid import uuid4

import requests
from e2b import Sandbox

API_URL = os.environ["E2B_API_URL"].rstrip("/")
ADMIN_TOKEN = os.environ["E2B_ADMIN_TOKEN"]
# 纯 HTTP 的公网入口丢弃管理员令牌，管理接口经 port-forward 访问。
ADMIN_API_URL = os.environ.get("E2B_ADMIN_API_URL")
DOMAIN = os.environ.get("E2B_DOMAIN", "")
SCHEME = "http" if os.environ.get("E2B_SANDBOX_URL") else "https"
NAMESPACE = os.environ.get("E2B_NAMESPACE", "e2b")
D4S = "Standard_D4s_v6"
D4DS = "Standard_D4ds_v6"


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def nodes():
    r = requests.get(f"{ADMIN_API_URL or API_URL}/nodes", headers={"X-Admin-Token": ADMIN_TOKEN}, timeout=30)
    r.raise_for_status()
    return r.json()


def kubectl(*args):
    return subprocess.run(["kubectl", "-n", NAMESPACE, *args], check=True, capture_output=True, text=True).stdout


def set_status(node, status, owner):
    log(f"设置 {node} 为 {status}（owner={owner}）")
    requests.post(f"{ADMIN_API_URL or API_URL}/nodes/{node}", headers={"X-Admin-Token": ADMIN_TOKEN},
                  json={"status": status, "owner": owner}, timeout=30).raise_for_status()


@contextmanager
def temporary_standby(excluded):
    """仅在恢复请求期间限制调度；409 时不强行覆盖其他维护者的状态。"""
    owner = f"verify-{uuid4().hex}"
    with ExitStack() as restore:
        for node in sorted(excluded):
            set_status(node, 'standby', owner)
            restore.callback(set_status, node, 'ready', owner)
        yield


def vm_sizes():
    items = json.loads(kubectl('get', 'nodes', '-o', 'json'))['items']
    return {n['metadata']['name']: n['metadata']['labels'].get('node.kubernetes.io/instance-type')
            for n in items}


def orch_nodes():
    pool = kubectl('get', 'deploy/orch-capacity', '-o', 'jsonpath={.spec.template.spec.nodeSelector.agentpool}')
    if not pool:
        raise RuntimeError('缺少 orch-capacity 的 agentpool 约束，请先升级伸缩控制器')
    return set(kubectl('get', 'nodes', '-l', f'agentpool={pool}', '-o', 'jsonpath={.items[*].metadata.name}').split())


def placement():
    """{sandboxID: 节点名}，依据宿主机上 firecracker 的 --api-sock /tmp/fc-<sandboxID>-<随机>.sock。"""
    result = {}
    pods = kubectl("get", "pod", "-l", "app.kubernetes.io/name=orchestrator",
                   "--field-selector=status.phase=Running",
                   "-o", "jsonpath={range .items[*]}{.metadata.name} {.spec.nodeName}{\"\\n\"}{end}")
    # AKS 已回收 Node 后，DaemonSet 的旧 Pod 仍可能短暂显示为 Running/Ready。
    present = set(kubectl('get', 'nodes', '-o', 'jsonpath={.items[*].metadata.name}').split())
    for line in pods.strip().splitlines():
        pod, node = line.split()
        if node not in present:
            continue
        try:
            ps = kubectl("exec", pod, "-c", "orchestrator", "--", "nsenter", "-t", "1", "-m", "--", "ps", "-eo", "args")
        except subprocess.CalledProcessError:
            if kubectl('get', 'node', node, '--ignore-not-found', '-o', 'name').strip():
                raise  # 存活节点的执行错误必须让验收失败
            continue
        for sid in re.findall(r"firecracker --api-sock /tmp/fc-([a-z0-9]+)-", ps):
            result[sid] = node
    return result


def exercise(i, template, timeout, sample=None):
    started = time.monotonic()
    sbx = Sandbox.create(template=template, timeout=timeout, metadata={"verify": "multinode", "i": str(i)})
    try:
        if sample is not None:
            sample['create'] = time.monotonic() - started
        check_sandbox(sbx, i)
        if sample is not None:
            sample['verified'] = time.monotonic() - started
    except BaseException:
        sbx.kill()
        raise
    return sbx


def check_sandbox(sbx, i):
    r = sbx.commands.run("echo hello-$(hostname) && uname -r && nproc")
    assert r.exit_code == 0 and "hello-" in r.stdout, r
    sbx.files.write(f"/tmp/verify-{i}.txt", f"payload-{i}")
    assert sbx.files.read(f"/tmp/verify-{i}.txt") == f"payload-{i}"
    # 端口暴露：沙箱内起 HTTP 服务，经 ingress → client-proxy → 节点 orchestrator 代理访问。
    sbx.commands.run("cd /tmp && python3 -m http.server 8000 >/dev/null 2>&1", background=True)
    host = sbx.get_host(8000)
    body = ""
    for _ in range(30):
        try:
            resp = requests.get(f"{SCHEME}://{host}/verify-{i}.txt", timeout=10)
            if resp.status_code == 200:
                body = resp.text
                break
        except requests.RequestException:
            pass
        time.sleep(1)
    assert body == f"payload-{i}", f"port 8000 via {host}: {body!r}"


def exercise_disk(sbx, seconds, path):
    """在访客系统内循环写入有限大小的文件，记录延迟，返回用于跨节点复核的摘要。"""
    program = (Path(__file__).parent / 'lib' / 'verify-disk.py').read_text()
    result = sbx.commands.run(f"python3 - {seconds} {path} <<'PY'\n{program}\nPY",
                              timeout=seconds + 30, request_timeout=seconds + 45)
    stats = json.loads(result.stdout)
    log(f"磁盘读写校验 {stats['mib']} MiB，耗时 {stats['seconds']} 秒，写入及 fsync 的 P95 为 {stats['p95_ms']} ms")
    return stats['sha256']


def check_resume(sandboxes, index, where, args, sizes):
    sid = sandboxes[index].sandbox_id
    source = where[sid]
    hops = []
    # 往返使用同一个沙箱：D4s → D4ds → D4s。普通验收只暂停一次。
    for target_size in ([D4DS, D4S] if args.d4s_round_trip else [None]):
        sbx = sandboxes[index]
        marker = uuid4().hex
        # 恢复后的 /tmp 可能保留上一次检查的文件，避免换用户后覆盖已有文件。
        marker_path = f'/tmp/pause-marker-{marker}'
        path = f'/home/user/verify-{marker}'
        if target_size:
            log(f"在 {source} ({sizes[source]}) 上验证持续读写")
            digest = exercise_disk(sbx, args.io_seconds, path)
        sbx.files.write(marker_path, marker)
        log(f"暂停 {sid}（位于 {source}）")
        started = time.monotonic()
        sbx.pause()
        pause_ms = round((time.monotonic() - started) * 1000, 2)
        if sid in placement():
            raise RuntimeError('暂停后 Firecracker 进程仍在')

        excluded = set()
        if args.force_cross_node or target_size:
            ready = {n['id'] for n in nodes() if n['status'] == 'ready'}
            if target_size:
                if any(sizes.get(n) not in (D4S, D4DS) for n in ready):
                    raise RuntimeError('存在未识别的 ready 节点，不修改调度状态')
                excluded = {n for n in ready if sizes[n] != target_size}
            else:
                excluded = {source}
            if source not in ready or not ready - excluded:
                raise RuntimeError('源节点不再 ready 或无可用目标节点')

        with temporary_standby(excluded):
            started = time.monotonic()
            resumed = Sandbox.connect(sid, timeout=args.timeout)
            connect_ms = round((time.monotonic() - started) * 1000, 2)
            sandboxes[index] = resumed
        target = placement()[sid]
        log(f"恢复 {sid}：{source} → {target}")
        if target in excluded or (target_size and sizes.get(target) != target_size):
            raise RuntimeError('恢复未落在要求的节点或机型上')
        if resumed.files.read(marker_path) != marker:
            raise RuntimeError('恢复后的标记文件不匹配')
        if target_size:
            if resumed.commands.run(f'sha256sum {path}').stdout.split()[0] != digest:
                raise RuntimeError('跨机型恢复后文件 SHA-256 不匹配')
            resumed.commands.run(f'rm -- {path}')
            log(f"已在 {sizes[target]} 上核对文件 SHA-256")
        hops.append({'pauseMs': pause_ms, 'connectMs': connect_ms, 'crossNode': source != target})
        source = target
    return hops


def check_scale_up(sandboxes, args, baseline, started):
    """保持原沙箱负载，通过 Kubernetes 的 watch 等待扩容，不直接调整节点数或占位副本。"""
    target = len(baseline) + 1
    kubectl('wait', 'deploy/orch-capacity', f'--for=jsonpath={{.spec.replicas}}={target}', '--timeout=2m')
    log(f"占位副本已增至 {target}，距开始创建 {time.monotonic() - started:.1f} 秒")
    kubectl('wait', 'deploy/orch-capacity', f'--for=jsonpath={{.status.readyReplicas}}={target}', '--timeout=5m')
    current = orch_nodes()
    if not baseline < current or len(current) != target:
        raise RuntimeError('没有在原节点池中观察到预期的扩容')
    added = current - baseline
    node, = added
    kubectl('wait', 'pod', '-l', 'app.kubernetes.io/name=orchestrator', f'--field-selector=spec.nodeName={node}',
            '--for=create', '--for=condition=Ready', '--timeout=2m')
    where = placement()
    if any(s.sandbox_id not in where for s in sandboxes):
        raise RuntimeError('扩容期间有原沙箱不在运行')
    if current != {n['id'] for n in nodes() if n['status'] == 'ready'}:
        raise RuntimeError('E2B 未发现新增的 ready 节点或原节点离线')
    log(f"新增 ready 节点 {sorted(added)}，距开始创建 {time.monotonic() - started:.1f} 秒")
    # 必须有实际命令、文件与端口检查落到新节点，不能只看池的 VM 数。
    extra = exercise(len(sandboxes), args.template, args.timeout)
    sandboxes.append(extra)
    node = placement()[extra.sandbox_id]
    if node not in added:
        raise RuntimeError(f'新增沙箱落在原节点 {node}，未验证新节点接单')
    log(f"扩容后沙箱 {extra.sandbox_id} → {node}")
    return node


def percentiles(seconds):
    """Nearest-rank percentiles. Small runs describe their own samples only."""
    values = sorted(seconds)
    if not values:
        return {'samples': 0}
    return {'samples': len(values), **{f'p{p}Ms': round(1000 * values[ceil(len(values) * p / 100) - 1], 2)
                                       for p in (50, 95, 99)}}


def host_inventory():
    items = json.loads(kubectl('get', 'nodes', '-l', 'e2b.dev/role=orchestrator', '-o', 'json'))['items']
    return {n['metadata']['name']: n for n in items}


def check_zones(inventory, used, minimum):
    labels = [inventory[name]['metadata']['labels'] for name in used]
    zones = {meta.get('topology.kubernetes.io/zone', '') for meta in labels}
    zones = {z for z in zones if re.search(r'-[123]$', z)}
    if len(zones) < minimum:
        raise RuntimeError('Insufficient verified availability zones')
    return len(zones)


def check_idle(inventory, api_nodes, running, drained, minimum, expected=None):
    """Read-only guard for a controlled rehearsal. Never drain, uncordon or delete anything."""
    by_name = {n['id']: n for n in api_nodes}
    if len(inventory) < minimum or (expected is not None and len(inventory) != expected):
        raise RuntimeError('Unexpected sandbox node count')
    if set(by_name) != set(inventory) or running:
        raise RuntimeError('Node discovery mismatch or Firecracker processes still running')
    for name, node in inventory.items():
        api = by_name[name]
        ann = node['metadata'].get('annotations') or {}
        if node['metadata'].get('deletionTimestamp') or ann.get('e2b.dev/autoscaler-state'):
            raise RuntimeError('Scaling or deletion in progress')
        if ann.get('cluster-autoscaler.kubernetes.io/scale-down-disabled') != 'true':
            raise RuntimeError('Missing scale-down protection')
        if not any(c.get('type') == 'Ready' and c.get('status') == 'True' for c in node['status']['conditions']):
            raise RuntimeError('Kubernetes node is not ready')
        if drained:
            if api.get('status') not in ('standby', 'draining') or api.get('statusOwner') == 'orch-autoscaler':
                raise RuntimeError('Stop intake and drain each node before maintenance')
        elif api.get('status') != 'ready' or node['spec'].get('unschedulable'):
            raise RuntimeError('Expected ready, schedulable nodes')
        if any(api.get(key) != 0 for key in ('sandboxCount', 'sandboxStartingCount', 'outstandingWork')):
            raise RuntimeError('Unfinished work or a missing node counter')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=8)
    ap.add_argument("--template", default="base")
    ap.add_argument("--timeout", type=int, default=900, help="沙箱存活秒数")
    ap.add_argument("--min-nodes", type=int, default=2)
    ap.add_argument("--require-node-prefix", help="至少一个通过检查的沙箱必须落在指定前缀的节点上")
    pause = ap.add_mutually_exclusive_group()
    pause.add_argument("--skip-pause", action="store_true")
    pause.add_argument("--force-cross-node", action="store_true", help="仅限维护窗口：恢复前将源节点临时设为 standby，要求跨节点恢复")
    pause.add_argument("--d4s-round-trip", action="store_true", help="仅限隔离维护窗口：验证 D4s_v6 → D4ds_v6 → D4s_v6，恢复时暂时停调度其他机型")
    pause.add_argument("--expect-scale-up", action="store_true", help="仅限空闲集群：保持负载，等待扩出 1 台付费节点并验证接单，使用默认配置时配合 --count 14")
    pause.add_argument('--check-idle', action='store_true', help='Read-only: require ready, idle, protected hosts')
    pause.add_argument('--check-drained', action='store_true', help='Read-only: require manually drained, empty hosts')
    ap.add_argument('--expect-nodes', type=int, help='Exact host count for a read-only check')
    ap.add_argument('--min-zones', type=int, default=0, choices=range(4), help='Minimum observed AKS zones')
    ap.add_argument('--report-json', type=Path, help='Write an aggregate verification report to a NEW file')
    ap.add_argument("--io-seconds", type=int, default=120, help="双向恢复时每种机型持续读写秒数（1–300）")
    ap.add_argument("--keep", action="store_true", help="结束后不销毁沙箱")
    args = ap.parse_args()
    if args.count < 1 or args.min_nodes < 2 or args.timeout < 1:
        ap.error('要求正数 --count、--timeout 和至少两个节点')
    if args.expect_scale_up and (args.keep or args.timeout < 660):
        ap.error('扩容验收要求 --timeout 至少 660 秒，且不能使用 --keep')
    if args.d4s_round_trip and (not 1 <= args.io_seconds <= 300 or args.timeout < 2 * args.io_seconds + 120):
        ap.error('双向恢复要求 --io-seconds 为 1–300 且 --timeout 至少为 2 × 读写秒数 + 120 秒')

    if args.check_idle or args.check_drained:
        if args.keep or args.report_json:
            ap.error('Read-only mode does not accept --keep or --report-json')
        inventory = host_inventory()
        check_idle(inventory, nodes(), placement(), args.check_drained, args.min_nodes, args.expect_nodes)
        zones = check_zones(inventory, inventory, args.min_zones)
        log(f'Checked {len(inventory)} protected and idle orchestrators, verified zones: {zones}')
        return 0
    if args.expect_nodes is not None:
        ap.error('--expect-nodes requires --check-idle or --check-drained')
    if args.report_json and (args.report_json.exists() or not args.report_json.parent.is_dir()):
        ap.error('--report-json requires a new file in an existing directory')
    ready = [n for n in nodes() if n["status"] == "ready"]
    log(f"api 发现 {len(ready)} 个 ready 节点：{[n['id'] for n in ready]}")
    if len(ready) < args.min_nodes:
        ap.error('ready 节点数不足')
    baseline = {n['id'] for n in ready}
    if args.expect_scale_up:
        replicas = int(kubectl('get', 'deploy/orch-capacity', '-o', 'jsonpath={.spec.replicas}'))
        if len(baseline) != args.min_nodes or replicas != args.min_nodes or baseline != orch_nodes():
            ap.error('验收前仅应有常规 orch 池，节点均 ready 且数量、占位副本数都等于 --min-nodes')
        if placement():
            ap.error('仅在没有其他运行中沙箱的隔离窗口执行扩容验收')
    sizes = vm_sizes() if args.d4s_round_trip else {}
    if args.d4s_round_trip:
        if {sizes.get(n['id']) for n in ready} != {D4S, D4DS}:
            ap.error('需要且只允许 D4s_v6 和 D4ds_v6 两种 ready 节点')
        if placement():
            ap.error('当前有运行中的沙箱，请在隔离维护窗口执行双向恢复')

    log(f"并发创建 {args.count} 个沙箱（模板 {args.template}）")
    samples = [{} for _ in range(args.count)]
    result = {'timeUtc': datetime.now(timezone.utc).isoformat(), 'requested': args.count,
              'sdkVersion': version('e2b') if args.report_json else None,
              'mode': next((key for key in ['expect_scale_up', 'force_cross_node', 'd4s_round_trip', 'skip_pause']
                            if getattr(args, key)), 'resume'), 'passed': False, 'cleanupFailures': 0}
    t0 = time.monotonic()
    with ThreadPoolExecutor(max_workers=min(args.count, 4) if args.expect_scale_up else args.count) as ex:
        futs = [ex.submit(exercise, i, args.template, args.timeout, samples[i]) for i in range(args.count)]
        sandboxes = []
        errors = []
        for f in futs:
            try:
                sandboxes.append(f.result())
            except Exception as e:  # noqa: BLE001
                errors.append(e)
    elapsed = time.monotonic() - t0
    result.update(verified=len(sandboxes), failed=len(errors), batchSeconds=round(elapsed, 3),
                  create=percentiles(s['create'] for s in samples if 'create' in s),
                  createAndCheck=percentiles(s['verified'] for s in samples if 'verified' in s))
    log(f"创建并验证 {len(sandboxes)} 个，失败 {len(errors)} 个，用时 {elapsed:.1f}s")
    for e in errors:
        log(f"  失败：{e!r}")

    try:
        where = placement()
        used = Counter(where[s.sandbox_id] for s in sandboxes)
        result['placementCounts'] = sorted(used.values())
        if args.min_zones:
            result['verifiedZones'] = check_zones(host_inventory(), used, args.min_zones)
        for s in sandboxes:
            log(f"  {s.sandbox_id} → {where[s.sandbox_id]}")
        log(f"各节点沙箱数：{dict(used)}")
        if errors or len(used) < args.min_nodes:
            raise RuntimeError('部分沙箱检查失败或分布节点数不足')
        candidates = [i for i, s in enumerate(sandboxes)
                      if where[s.sandbox_id].startswith(args.require_node_prefix or '')
                      and (not args.d4s_round_trip or sizes.get(where[s.sandbox_id]) == D4S)]
        if not candidates:
            raise RuntimeError('没有沙箱落到指定的节点或机型')
        if args.expect_scale_up:
            added = check_scale_up(sandboxes, args, baseline, t0)
            used[added] += 1
            result['scaleOutAndVerifySeconds'] = round(time.monotonic() - t0, 3)
        elif not args.skip_pause:
            result['recovery'] = check_resume(sandboxes, candidates[0], where, args, sizes)
        result['passed'] = True
    except Exception as exc:
        result['failureType'] = type(exc).__name__
        log(f"验收失败：{exc!r}")
    finally:
        result['kept'] = args.keep
        if not args.keep:
            for s in sandboxes:
                try:
                    s.kill()
                except Exception as e:
                    result['cleanupFailures'] += 1
                    result['passed'] = False
                    log(f"kill {s.sandbox_id}: {e!r}")
        if args.report_json:
            with args.report_json.open('x', encoding='utf-8') as out:
                json.dump(result, out, indent=2, allow_nan=False)
                out.write('\n')
    if result['passed']:
        log(f"通过：沙箱分布在 {len(used)} 个节点上")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
