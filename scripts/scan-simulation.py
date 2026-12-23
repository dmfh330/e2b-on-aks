#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["e2b==2.68.0"]
# ///
"""构建私有沙箱模板，用本部署的出站阻断记录验收 Dashboard 扫描提示。"""

import argparse
import ipaddress
import json
import os
from pathlib import Path
import shlex
import subprocess
import uuid

from e2b import Sandbox, Template

NAME = "scan-simulation"
GUEST = "/opt/scan-simulation"
ROOT = Path(__file__).resolve().parents[1]

# The destination is the deployment's own outbound-only NAT address. The
# launcher checks the sandbox policy before invoking this fixed fixture.
WORKLOAD = '''from contextlib import ExitStack
import socket
import time
from pathlib import Path

address = Path("/opt/scan-simulation/nat-ip").read_text().strip()
# Keep all 32 fixture events inside one aligned five-minute audit bucket.
remaining = 300 - time.time() % 300
if remaining < 40:
    time.sleep(remaining + 1)
# Exercise outbound callbacks for our own 32 local listeners. The kernel
# allocates each port; there is no remote port list or discovery step.
with ExitStack() as stack:
    for _ in range(32):
        listener = stack.enter_context(socket.socket())
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        with socket.socket() as callback:
            callback.settimeout(0.5)
            try:
                callback.connect((address, listener.getsockname()[1]))
            except OSError:
                pass
# Only the node's actual firewall verdicts establish whether the test passed.
print("Fixture finished")
'''


def nat_ip():
    def output(name):
        return subprocess.check_output(["terraform", f"-chdir={ROOT / 'terraform/infra'}", "output", "-raw", name], text=True).strip()

    ip = ipaddress.IPv4Address(output("nat_egress_ip"))
    if not ip.is_global:
        raise ValueError("Expected this deployment's public NAT IPv4 address")
    addresses = json.loads(subprocess.check_output(["az", "network", "public-ip", "list", "-g", output("resource_group_name"), "-o", "json"]))
    if not any(a.get("ipAddress") == str(ip) and a.get("natGateway") and not a.get("ipConfiguration") for a in addresses):
        raise ValueError("Address is not attached exclusively to an outbound NAT gateway in this deployment")
    return str(ip)


def build(rebuild):
    templates = Template.list()
    while templates.has_next:
        for item in templates.next_items():
            if not any(alias.rsplit("/", 1)[-1].split(":", 1)[0] == NAME for alias in item.names):
                continue
            if item.public:
                raise RuntimeError("The simulation template must be private")
            if item.build_status == "ready" and not rebuild:
                print(f"{NAME}: {item.template_id} (already ready)")
                return
    definition = Template().from_base_image().run_cmd(
        f"install -d {GUEST} && printf %s {nat_ip()} > {GUEST}/nat-ip "
        f"&& printf %s {shlex.quote(WORKLOAD)} > {GUEST}/emit.py", user="root",
    )
    result = Template.build(definition, NAME, cpu_count=1, memory_mb=512, on_build_logs=print, request_timeout=60)
    print(f"{NAME}: {result.template_id} (build {result.build_id})", flush=True)


def launch(timeout, batch, index):
    address = nat_ip()
    sandbox = Sandbox.create(NAME, timeout=timeout,
                             network={"deny_out": ["0.0.0.0/0"], "allow_public_traffic": False},
                             metadata={"purpose": "blocked-scan-fixture", "batch": batch, "index": str(index)},
                             idempotency_key=f"{batch}-{NAME}-{index}", request_timeout=45)
    print(f"{NAME} {index}: {sandbox.sandbox_id}", flush=True)
    info = sandbox.get_info()
    policy = info.network or {}
    if (policy.get("allow_out") or policy.get("rules") or policy.get("egress_proxy")
            or policy.get("allow_public_traffic") is not False or policy.get("deny_out") != ["0.0.0.0/0"]):
        raise RuntimeError("Required deny-only policy is not active; fixture not started")
    if sandbox.files.read(f"{GUEST}/nat-ip").strip() != address:
        raise RuntimeError("Template has a different NAT address; rebuild it before testing")
    # Distinguish a completed replay from a concurrent or interrupted run.
    sandbox.commands.run(f"""set -eu
        state=/tmp/scan-fixture-started
        if mkdir "$state" 2>/dev/null; then
            python3 {GUEST}/emit.py
            touch "$state/done"
        elif ! test -f "$state/done"; then
            echo 'Fixture is in progress or was interrupted; check audit evidence' >&2
            exit 1
        fi""", timeout=75)
    return sandbox.sandbox_id


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    b = commands.add_parser("build")
    b.add_argument("--rebuild", action="store_true")
    r = commands.add_parser("run")
    r.add_argument("--count", type=int, choices=(1, 2), default=2)
    r.add_argument("--timeout", type=int, default=1800)
    args = parser.parse_args()
    if not os.environ.get("E2B_API_URL") or not os.environ.get("E2B_API_KEY"):
        parser.error("Configure the deployment's SDK environment first")
    if args.command == "build":
        build(args.rebuild)
    else:
        if not 150 <= args.timeout <= 1800:
            parser.error("--timeout must be between 150 and 1800 seconds")
        batch = "scan-check-" + uuid.uuid4().hex[:12]
        for i in range(1, args.count + 1):
            launch(args.timeout, batch, i)


if __name__ == "__main__":
    main()
