#!/usr/bin/env python3
"""orch-autoscaler：按沙箱内存需求伸缩 orchestrator 节点池。

沙箱是宿主机上的 Firecracker 进程，Kubernetes 看不到它们的资源占用，
cluster-autoscaler 无法据此扩缩容。本控制器把需求翻译成 cluster-autoscaler 能理解的信号：

- 扩容：占位 Deployment（每个节点一个 Pod，彼此反亲和）的副本数 = 期望节点数，
  多出的 Pod 处于 Pending，cluster-autoscaler 就会加节点。
- 缩容：选沙箱最少的节点，通过 E2B admin API 设为 standby（不再接新沙箱，已有沙箱继续运行），
  等节点上沙箱清零后，去掉 scale-down-disabled 注解、cordon、减少占位副本，
  cluster-autoscaler 随后删除这个空节点。负载回升或等待超时则撤销。

状态记在节点注解上（e2b.dev/autoscaler-state、e2b.dev/autoscaler-since），控制器重启后可以接着做。
只用 Python 标准库。
"""

import json
import math
import os
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

SA = "/var/run/secrets/kubernetes.io/serviceaccount"
K8S = "https://kubernetes.default.svc"
GIB = 1 << 30

NAMESPACE = os.environ.get("NAMESPACE") or open(f"{SA}/namespace").read().strip()
E2B_API = os.environ.get("E2B_API", "http://api")
ADMIN_TOKEN = os.environ["ADMIN_TOKEN"]
ROLE_KEY = os.environ.get("ROLE_LABEL_KEY", "e2b.dev/role")
ROLE_VALUE = os.environ.get("ROLE_LABEL_VALUE", "orchestrator")
AGENT_POOL = os.environ["AGENT_POOL"]
PLACEHOLDER = os.environ.get("PLACEHOLDER_DEPLOYMENT", "orch-capacity")
MIN_NODES = int(os.environ["MIN_NODES"])
MAX_NODES = int(os.environ["MAX_NODES"])
HEADROOM = float(os.environ.get("HEADROOM_GIB", "6")) * GIB
# 节点尚未注册到 E2B 时，用配置的 hugepages 估算单节点容量。
NODE_CAPACITY = int(os.environ.get("HUGEPAGES", "3072")) * 2 * 1024 * 1024
SCALE_DOWN_ENABLED = os.environ.get("SCALE_DOWN_ENABLED", "true") == "true"
SCALE_DOWN_DELAY = int(os.environ.get("SCALE_DOWN_DELAY_MINUTES", "15")) * 60
DRAIN_TIMEOUT = int(os.environ.get("DRAIN_TIMEOUT_MINUTES", "75")) * 60
INTERVAL = int(os.environ.get("INTERVAL_SECONDS", "20"))
# 节点持续不能接新沙箱超过这么久才补节点，避开新节点注册和 orchestrator 重启。
UNAVAILABLE_GRACE = 5 * 60

OWNER = "orch-autoscaler"  # E2B standby 的 owner，避免和运维手动设置的 standby 互相覆盖
STATE = "e2b.dev/autoscaler-state"  # draining | removing
SINCE = "e2b.dev/autoscaler-since"
NO_SCALE_DOWN = "cluster-autoscaler.kubernetes.io/scale-down-disabled"
DELETION_COST = "controller.kubernetes.io/pod-deletion-cost"

_ctx = ssl.create_default_context(cafile=f"{SA}/ca.crt")


def log(msg, **kv):
    extra = " ".join(f"{k}={v}" for k, v in kv.items())
    print(f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} {msg} {extra}".rstrip(), flush=True)


def http(method, url, body=None, headers=None, ctx=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    with urllib.request.urlopen(req, timeout=15, context=ctx) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else None


def kube(method, path, body=None, patch="application/merge-patch+json"):
    with open(f"{SA}/token") as f:
        headers = {"Authorization": f"Bearer {f.read().strip()}"}
    if body is not None:
        headers["Content-Type"] = patch if method == "PATCH" else "application/json"
    return http(method, K8S + path, body, headers, _ctx)


def e2b(method, path, body=None):
    headers = {"X-Admin-Token": ADMIN_TOKEN}
    if body is not None:
        headers["Content-Type"] = "application/json"
    return http(method, E2B_API + path, body, headers)


def annotate_node(name, annotations, unschedulable=None):
    body = {"metadata": {"annotations": annotations}}
    if unschedulable is not None:
        body["spec"] = {"unschedulable": unschedulable}
    kube("PATCH", f"/api/v1/nodes/{name}", body)


def set_e2b_status(node_id, status):
    body = {"status": status}
    if status == "standby":
        body["owner"] = OWNER
    e2b("POST", f"/nodes/{node_id}", body)


def demand_bytes(n):
    """节点上沙箱占用的内存：已分配内存与实际占用的 hugepages 取大。"""
    m = n.get("metrics") or {}
    page = m.get("hugePageSizeBytes") or 2 * 1024 * 1024
    pages = (m.get("hugePagesUsed") or 0) + (m.get("hugePagesReserved") or 0)
    return max(m.get("allocatedMemoryBytes") or 0, pages * page)


def capacity_bytes(n):
    m = (n or {}).get("metrics") or {}
    total = (m.get("hugePagesTotal") or 0) * (m.get("hugePageSizeBytes") or 0)
    return total or NODE_CAPACITY


class Controller:
    def __init__(self):
        self.over_since = None  # 节点数持续多于需求的起点
        self.empty_seen = {}  # 节点连续被观察到为空的次数（E2B 计数有延迟）
        self.unavailable_since = {}  # 节点开始不能接新沙箱的时间
        self.last = None

    def node_lists(self):
        # 与 orch-capacity.nodeSelector 一致。其他池由各自的生命周期管理方负责。
        sel = urllib.parse.quote(f"{ROLE_KEY}={ROLE_VALUE},agentpool={AGENT_POOL}")
        items = kube("GET", f"/api/v1/nodes?labelSelector={sel}")["items"]
        nodes = []
        for it in items:
            # cluster-autoscaler 正在删除的节点不算
            taints = it["spec"].get("taints") or []
            if any(t.get("key") == "ToBeDeletedByClusterAutoscaler" for t in taints):
                continue
            nodes.append(it)
        e2b_nodes = {n["id"]: n for n in e2b("GET", "/nodes")}
        return nodes, e2b_nodes

    def placeholder(self):
        return kube("GET", f"/apis/apps/v1/namespaces/{NAMESPACE}/deployments/{PLACEHOLDER}")

    def reconcile_replicas(self, target, protected):
        previous = self.placeholder()["spec"].get("replicas", 1)
        # 只有业务需求能提高副本数。排空前保留已有占位，不为额外注册的节点创建新占位。
        replicas = max(target, min(previous, protected, MAX_NODES))
        if previous != replicas:
            log("scale placeholder", replicas=replicas, previous=previous)
            kube("PATCH", f"/apis/apps/v1/namespaces/{NAMESPACE}/deployments/{PLACEHOLDER}/scale",
                 {"spec": {"replicas": replicas}})
        return replicas

    def placeholder_pod_on(self, node_name):
        sel = urllib.parse.quote(f"app.kubernetes.io/name={PLACEHOLDER}")
        fs = urllib.parse.quote(f"spec.nodeName={node_name}")
        pods = kube("GET", f"/api/v1/namespaces/{NAMESPACE}/pods?labelSelector={sel}&fieldSelector={fs}")
        return [p["metadata"]["name"] for p in pods["items"]]

    def release(self, name, e2b_node, reason):
        """撤销缩容：节点恢复接收沙箱，并重新受 scale-down-disabled 保护。"""
        log("cancel scale-down", node=name, reason=reason)
        if e2b_node and e2b_node.get("status") == "standby":
            set_e2b_status(name, "ready")
        annotate_node(name, {STATE: None, SINCE: None, NO_SCALE_DOWN: "true"}, unschedulable=False)
        for pod in self.placeholder_pod_on(name):
            kube("PATCH", f"/api/v1/namespaces/{NAMESPACE}/pods/{pod}",
                 {"metadata": {"annotations": {DELETION_COST: None}}})
        self.empty_seen.pop(name, None)
        self.over_since = None

    def tick(self):
        now = time.time()
        nodes, e2b_nodes = self.node_lists()
        by_state = {"active": [], "draining": [], "removing": []}
        for n in nodes:
            state = n["metadata"].get("annotations", {}).get(STATE)
            by_state[state if state in by_state else "active"].append(n)

        # 未就绪、被人工停止接收或 cordon 的节点不提供容量：它上面的需求不占其他节点，节点本身超过宽限期后另行补足。
        unavailable = {n["metadata"]["name"] for n in by_state["active"]
                       if (e2b_nodes.get(n["metadata"]["name"]) or {}).get("status") != "ready"
                       or n["spec"].get("unschedulable")}
        self.unavailable_since = {name: self.unavailable_since.get(name, now) for name in unavailable}
        lost = sum(now - since >= UNAVAILABLE_GRACE for since in self.unavailable_since.values())
        demand = sum(demand_bytes(e2b_nodes.get(n["metadata"]["name"], {})) for n in nodes
                     if n["metadata"]["name"] not in unavailable)
        caps = [capacity_bytes(e2b_nodes.get(n["metadata"]["name"])) for n in nodes] or [NODE_CAPACITY]
        cap = min(caps)
        target = max(MIN_NODES, min(MAX_NODES, math.ceil((demand + HEADROOM) / cap) + lost))
        active = len(by_state["active"])

        # 需求回升：先撤销正在进行的缩容（removing 的节点还在，直接收回比等新节点快）。
        for st in ("removing", "draining"):
            for n in list(by_state[st]):
                if target > active:
                    name = n["metadata"]["name"]
                    self.release(name, e2b_nodes.get(name), f"demand needs {target} nodes")
                    by_state[st].remove(n)
                    by_state["active"].append(n)
                    active += 1

        # 正在缩容的节点：保持 standby，空了就交给 cluster-autoscaler，超时就撤销。
        for n in list(by_state["draining"]):
            name = n["metadata"]["name"]
            ann = n["metadata"].get("annotations", {})
            en = e2b_nodes.get(name)
            since = float(ann.get(SINCE, now))
            if en and en.get("status") == "ready":
                set_e2b_status(name, "standby")  # api 重启等原因丢了 standby，重新设置
                continue
            busy = en is None or en.get("sandboxCount", 1) or en.get("sandboxStartingCount", 1) or en.get("outstandingWork", 0)
            if busy:
                self.empty_seen[name] = 0
                if now - since > DRAIN_TIMEOUT:
                    self.release(name, en, "drain timeout")
                    by_state["draining"].remove(n)
                    by_state["active"].append(n)
                    active += 1
                continue
            self.empty_seen[name] = self.empty_seen.get(name, 0) + 1
            if self.empty_seen[name] < 2:
                continue
            log("node empty, hand over to cluster-autoscaler", node=name, waited=f"{int(now - since)}s")
            annotate_node(name, {STATE: "removing", SINCE: str(now), NO_SCALE_DOWN: None}, unschedulable=True)
            for pod in self.placeholder_pod_on(name):
                kube("PATCH", f"/api/v1/namespaces/{NAMESPACE}/pods/{pod}",
                     {"metadata": {"annotations": {DELETION_COST: "-1000"}}})
            by_state["draining"].remove(n)
            by_state["removing"].append(n)

        # scale-down-disabled 以控制器为准：active/draining 节点每轮补上（node-prep 启动时可能没打成功），
        # removing 节点每轮去掉（node-prep 重启会重新加上）。
        for st, want in (("active", "true"), ("draining", "true"), ("removing", None)):
            for n in by_state[st]:
                if n["metadata"].get("annotations", {}).get(NO_SCALE_DOWN) != want:
                    annotate_node(n["metadata"]["name"], {NO_SCALE_DOWN: want})

        # 发起缩容：节点数持续多于需求，每次只缩一个节点。
        if (SCALE_DOWN_ENABLED and active > target and active > MIN_NODES
                and not by_state["draining"] and not by_state["removing"]):
            self.over_since = self.over_since or now
            if now - self.over_since >= SCALE_DOWN_DELAY:
                candidates = [n for n in by_state["active"]
                              if (e2b_nodes.get(n["metadata"]["name"]) or {}).get("status") == "ready"
                              and not n["spec"].get("unschedulable")]
                # 异常节点不算数：缩容后仍要保留至少 MIN_NODES 个可接沙箱的节点。
                if len(candidates) > MIN_NODES:
                    pick = min(candidates, key=lambda n: (
                        e2b_nodes[n["metadata"]["name"]].get("sandboxCount", 0),
                        demand_bytes(e2b_nodes[n["metadata"]["name"]])))
                    name = pick["metadata"]["name"]
                    log("start scale-down", node=name, active=active, target=target,
                        sandboxes=e2b_nodes[name].get("sandboxCount"))
                    set_e2b_status(name, "standby")
                    annotate_node(name, {STATE: "draining", SINCE: str(now)})
                    by_state["active"].remove(pick)
                    by_state["draining"].append(pick)
                    active -= 1
                    self.over_since = None
        elif active <= target:
            self.over_since = None

        replicas = self.reconcile_replicas(target, active + len(by_state["draining"]))

        summary = (active, len(by_state["draining"]), len(by_state["removing"]), target, replicas, lost)
        if summary != self.last:
            log("state", demandGiB=f"{demand / GIB:.1f}", nodeCapacityGiB=f"{cap / GIB:.1f}",
                active=active, unavailable=lost, draining=len(by_state["draining"]),
                removing=len(by_state["removing"]), target=target, replicas=replicas)
            self.last = summary


def main():
    log("orch-autoscaler started", pool=AGENT_POOL, min=MIN_NODES, max=MAX_NODES, headroomGiB=HEADROOM / GIB,
        scaleDown=SCALE_DOWN_ENABLED, scaleDownDelay=f"{SCALE_DOWN_DELAY}s", drainTimeout=f"{DRAIN_TIMEOUT}s")
    c = Controller()
    while True:
        try:
            c.tick()
        except urllib.error.HTTPError as e:
            log("error", status=e.code, url=e.url, body=e.read()[:300].decode(errors="replace"))
        except Exception as e:  # noqa: BLE001 —— 单轮失败不退出，下一轮重试
            log("error", err=repr(e))
        time.sleep(INTERVAL)


if __name__ == "__main__":
    sys.exit(main())
