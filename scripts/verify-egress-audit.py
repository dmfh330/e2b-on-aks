#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["e2b==2.68.0"]
# ///
"""在专用沙箱产生两条 UDP 流，从其节点防火墙取真实判定并验收 Egress review。"""

import argparse
from datetime import datetime, timezone
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import subprocess
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

from e2b import Sandbox


KUBE = ["kubectl", "--request-timeout=40s", "-n", "e2b"]
HOST = ["nsenter", "-t", "1", "-m", "-n", "--"]
CH = KUBE + ["exec", "-i", "clickhouse-0", "--", "sh", "-c",
             'exec clickhouse-client --user "$CLICKHOUSE_USER" --password "$CLICKHOUSE_PASSWORD" "$@"', "client"]
GUEST = """import secrets, socket, struct, sys
domain, dns, dest, port = sys.argv[1:]
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
    sock.bind(('', int(port)))
    query = b''.join(bytes([len(s)]) + s.encode('ascii') for s in domain.split('.')) + b'\\0'
    sock.sendto(struct.pack('!6H', secrets.randbits(16), 256, 1, 0, 0, 0) + query + struct.pack('!HH', 1, 1), (dns, 53))
    sock.sendto(b'egress-review-test', (dest, 443))
"""


def output(command, stdin=None):
    return subprocess.check_output(command, input=stdin, text=True, timeout=50).strip()


def dashboard_output(key):
    return output(["terraform", "-chdir=terraform/dashboard", "output", "-raw", key])


def get_json(url, headers):
    with urlopen(Request(url, headers=headers), timeout=25) as response:
        return json.load(response)


def sandbox_info(sid):
    return get_json(os.environ["E2B_API_URL"].rstrip("/") + "/sandboxes/" + sid,
                    {"X-API-Key": os.environ["E2B_API_KEY"]})


def find_firecracker(sid):
    pods = json.loads(output(KUBE + ["get", "pods", "-l", "app.kubernetes.io/name=orchestrator", "-o", "json"]))
    lookup = '''for p in $(pgrep -x firecracker); do
      if grep -zFq "/fc-$1-" "/proc/$p/cmdline"; then echo "$p"; fi
    done'''
    for pod in pods["items"]:
        remote = KUBE + ["exec", pod["metadata"]["name"], "-c", "orchestrator", "--"] + HOST
        pid = output(remote + ["sh", "-c", lookup, "sh", sid])
        if pid.isdigit():
            return remote, pod["spec"]["nodeName"], pid
    raise RuntimeError(f"未找到运行 {sid} 的 orchestrator")


def capture(sandbox, host, resolver, target, remote, pid):
    port = str(40000 + secrets.randbelow(20000))
    table = "e2b_test_" + secrets.token_hex(6)
    script = Path(__file__).with_name("lib").joinpath("trace-egress-probe.sh").read_text()
    command = remote + ["nsenter", "-t", pid, "-n", "--", "bash", "-c", script,
                        "trace", pid, sandbox.sandbox_id, table, port, resolver, target]
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as monitor:
        if monitor.stdout.readline().strip() != "READY":
            raise RuntimeError("测试沙箱的防火墙跟踪未就绪")
        sandbox.commands.run(shlex.join(["python3", "-c", GUEST, host, resolver, target, port]), timeout=8)
        lines, _ = monitor.communicate(timeout=35)
        if monitor.returncode:
            raise RuntimeError("节点跟踪未正常结束，未写入数据")
    records = []
    for line in lines.splitlines():
        epoch, ip, port, decision = line.split()
        seen = datetime.fromtimestamp(int(epoch), timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        records.append(dict(first_seen=seen, last_seen=seen, destination_ip=ip, destination_port=int(port), decision=decision))
    if len(records) != 2 or {(r["destination_ip"], r["destination_port"]) for r in records} != {(target, 443), (resolver, 53)}:
        raise RuntimeError(f"未观察到两个测试流各一个明确判定，未写入数据：{records}")
    return records


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sandbox_id", nargs="?", help="已有的专用出站测试沙箱；省略则创建一个 5 分钟的 base")
    args = parser.parse_args()
    dash = dashboard_output("dashboard_url").rstrip("/")
    host = urlsplit(dash).hostname
    if args.sandbox_id:
        if not re.fullmatch(r"[a-z0-9]{8,40}", args.sandbox_id):
            parser.error("Sandbox ID 无效")
        info = sandbox_info(args.sandbox_id)
        if info["state"] != "running" or (info.get("metadata") or {}).get("purpose") != "egress-review-smoke":
            parser.error("只能使用运行中且 purpose=egress-review-smoke 的测试沙箱")
        end = datetime.fromisoformat(info["endAt"].replace("Z", "+00:00"))
        if (end - datetime.now(timezone.utc)).total_seconds() < 75:
            parser.error("沙箱剩余时间不足 75 秒")
        sandbox = Sandbox.connect(args.sandbox_id, timeout=60)
    else:
        sandbox = Sandbox.create("base", timeout=300, metadata={"purpose": "egress-review-smoke"},
                                 network={"allow_out": [host], "deny_out": ["0.0.0.0/0"], "allow_public_traffic": False})
        info = sandbox_info(sandbox.sandbox_id)
    sid = sandbox.sandbox_id
    print(f"Sandbox: {sid}", flush=True)
    network = info.get("network") or {}
    if network.get("allowOut") != [host] or network.get("denyOut") != ["0.0.0.0/0"]:
        raise RuntimeError("需要只放行 Dashboard 域名的测试沙箱")

    status, peer, tls = sandbox.commands.run(shlex.join([
        "curl", "--noproxy", "*", "-4fsS", "-o", "/dev/null", "--max-time", "12", "-w",
        "%{http_code} %{remote_ip} %{ssl_verify_result}", dash + "/api/healthz",
    ]), timeout=16).stdout.split()
    target = str(IPv4Address(peer))
    dns = sandbox.commands.run("cat /etc/resolv.conf").stdout
    resolver = str(IPv4Address(re.search(r"^nameserver\s+(\S+)", dns, re.M).group(1)))
    if status != "200" or tls != "0" or not all(IPv4Address(ip).is_global for ip in (resolver, target)):
        raise RuntimeError("需要真实的公网 IPv4 DNS 解析器及返回 HTTPS 200 的 Dashboard")
    print(f"HTTPS {status}: {host} ({target}); DNS: {resolver}", flush=True)
    remote, node, pid = find_firecracker(sid)
    records = capture(sandbox, host, resolver, target, remote, pid)
    if sandbox_info(sid)["startedAt"] != info["startedAt"]:
        raise RuntimeError("沙箱在测试过程中重启，未写入数据")

    # 归属信息来自平台生命周期事件；不能用用户提供的 metadata 填充团队或执行 ID。
    identity = json.loads(output(CH + ["--param_sid", sid, "--param_start", info["startedAt"]], """
        SELECT DISTINCT sandbox_team_id AS team_id, sandbox_id, sandbox_execution_id, sandbox_template_id, sandbox_build_id
        FROM default.sandbox_events WHERE sandbox_id={sid:String} AND type='sandbox.lifecycle.created'
          AND abs(dateDiff('second',timestamp,parseDateTime64BestEffort({start:String},9))) < 2 FORMAT JSONEachRow"""))
    for record in records:
        record.update(identity, sandbox_type="sandbox", node_id=node, router_id="nft-slot-firewall-test",
                      server_name=None, match_type="cidr", connections=1, protocol="udp")
    output(CH, "INSERT INTO default.sandbox_egress SETTINGS distributed_foreground_insert=1 FORMAT JSONEachRow\n"
           + "\n".join(map(json.dumps, records)))

    headers = {"Authorization": "Bearer " + dashboard_output("dashboard_token")}
    for record in records:
        query = urlencode({"range": "1h", "destination": record["destination_ip"]})
        review = get_json(dash + "/api/observability/egress-review?" + query, headers)
        if not any(row["sandbox"] == sid for row in review["sandboxes"]):
            raise RuntimeError(f"已入库，但页面尚未返回沙箱 {sid}")
        print(f"{record['destination_ip']}:{record['destination_port']}/UDP {record['decision']}  "
              f"{dash}/observability?tab=egress-review&{query}")


if __name__ == "__main__":
    main()
