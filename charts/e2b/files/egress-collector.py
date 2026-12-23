"""Collect E2B TCP firewall verdicts on an AKS Ubuntu orchestrator node."""

import ctypes
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import signal
import struct
import subprocess
import time
import uuid

from bcc import BPF
from bcc.libbcc import lib


# Probe offsets are per released executable: egress-profiles.json maps each
# known SHA256 to its RecordDecision call sites and struct/frame offsets
# (scripts/derive-egress-profile.py). Unknown executables are never probed.
CODE, QUEUE, READY = Path("/collector"), Path("/queue"), Path("/state/attached")
ARTIFACT = Path("/var/lib/e2b/bin/orchestrator")
HOSTNAME = re.compile(r"[a-z0-9_-]+(?:\.[a-z0-9_-]+)*", re.ASCII)


def server_name(raw):
    # Store only hostnames / IP literals; never retain paths, headers or URLs.
    host = raw.decode("ascii", errors="replace").lower().rstrip(".")
    host, sep, port = host.rpartition(":") if host.count(":") == 1 else (host, "", "")
    if sep and not port.isdecimal():
        return None
    return host if HOSTNAME.fullmatch(host) else None


def orchestrator():
    """Wait for the installed orchestrator artifact to run; return (pid, exe, profile).

    Waiting (instead of exiting) keeps the container from crash-looping while
    the orchestrator starts, restarts, or runs a release without a profile.
    The tracer then simply stays unready.
    """
    profiles = json.loads((CODE / "egress-profiles.json").read_text())
    reported, hashed = None, (None, None)
    while True:
        try:
            pid = subprocess.check_output(["pgrep", "-xo", "orchestrator"], text=True).strip()
            executable = Path(f"/proc/{pid}/exe")
            if ARTIFACT.samefile(executable):
                st = executable.stat()
                identity = (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns)
                if hashed[0] != identity:  # hash a ~150 MB binary only when it changes
                    with executable.open("rb") as binary:
                        hashed = (identity, hashlib.file_digest(binary, "sha256").hexdigest())
                digest = hashed[1]
                if digest in profiles:
                    return pid, executable, profiles[digest]
                status = (f"No egress profile for orchestrator sha256 {digest}; probes not attached. "
                          "Add one with scripts/derive-egress-profile.py")
            else:
                status = "Waiting for orchestrator to run the installed artifact"
        except (subprocess.CalledProcessError, OSError):  # no orchestrator, or it just exited
            status = "Waiting for orchestrator to start"
        if status != reported:
            print(status, flush=True)
            reported = status
        time.sleep(10)


def main():
    READY.unlink(missing_ok=True)
    os.umask(0o077)
    QUEUE.chmod(0o700)
    pid, executable, profile = orchestrator()
    cflags = [f"-D{name}={value}" for name, value in profile["defines"].items()]
    bpf = BPF(text=(CODE / "egress-verdict.c").read_text(), cflags=cflags)
    perf = bpf["verdicts"]
    node = os.environ["NODE_NAME"]
    rows = {}
    dropped = 0
    running = True
    epoch_offset = time.time_ns() - time.monotonic_ns()

    def stop(*_):
        nonlocal running
        running = False

    def receive(cpu, data, size):
        nonlocal dropped
        event = perf.event(data)
        try:
            team = str(uuid.UUID(event.team.decode("ascii")))
            sandbox = event.sandbox.decode("ascii")
            if not sandbox or event.match not in (b"domain", b"cidr", b"none"):
                raise ValueError("missing attribution or invalid match type")
            key = (team, sandbox, event.execution.decode("ascii"), event.template.decode("ascii"),
                   event.build.decode("ascii"), str(ipaddress.IPv4Address(struct.pack("=I", event.ipv4))),
                   event.port, server_name(event.hostname), "allowed" if event.allowed else "blocked", event.match.decode())
        except ValueError:
            dropped += 1
            return
        stamp = (epoch_offset + event.mono_ns) // 1_000_000_000
        counts = rows.setdefault(key, [stamp, stamp, 0])
        counts[0] = min(stamp, counts[0])
        counts[1] = max(stamp, counts[1])
        counts[2] += 1

    def flush():
        nonlocal dropped
        if not rows:
            return
        queued_bytes = 0
        for batch in QUEUE.glob("*.jsonl"):
            try:
                queued_bytes += batch.stat().st_size
            except FileNotFoundError:  # committed by the sender
                continue
        if queued_bytes >= 256 * 1024**2:
            dropped += sum(v[2] for v in rows.values())
        else:
            # The sender only opens complete batches. The previous .part (if
            # the tracer was killed mid-write) is safe to replace.
            temp = QUEUE / "current.part"
            with temp.open("w") as out:
                for key, (first, last, count) in rows.items():
                    team, sandbox, execution, template, build, ip, port, host, decision, match = key
                    row = dict(team_id=team, sandbox_id=sandbox, sandbox_execution_id=execution,
                               sandbox_template_id=template, sandbox_build_id=build, sandbox_type="sandbox",
                               node_id=node, router_id="aks-tcp-firewall", destination_ip=ip, destination_port=port,
                               server_name=host, decision=decision, match_type=match, connections=count,
                               protocol={443: "tls", 80: "http"}.get(port, "other"), first_seen=first, last_seen=last)
                    out.write(json.dumps(row, separators=(",", ":")) + "\n")
                out.flush()
                os.fsync(out.fileno())
            temp.rename(QUEUE / f"{time.time_ns()}-{uuid.uuid4().hex}.jsonl")
        rows.clear()

    probe_fds = []
    try:
        signal.signal(signal.SIGTERM, stop)
        signal.signal(signal.SIGINT, stop)
        perf.open_perf_buffer(receive, page_cnt=64, lost_cb=lambda count: print(f"Lost {count} kernel verdicts", flush=True))
        for site in profile["sites"]:
            function = site["program"].encode()
            # AKS Ubuntu's BCC 0.29 Python binding omits the seventh native
            # argument. A stray reference-counter offset can otherwise make
            # the kernel try to update the executable. Explicitly pass zero.
            path, position = BPF._check_path_symbol(
                str(ARTIFACT), profile["symbolPrefix"] + site["function"], None, -1, site["offset"])
            program = bpf.load_func(function, BPF.KPROBE)
            fd = lib.bpf_attach_uprobe(program.fd, 0, function, path, ctypes.c_uint64(position), -1, ctypes.c_uint32(0))
            if fd < 0:
                raise RuntimeError(f"Cannot attach {site['program']} to the audited binary")
            probe_fds.append(fd)
        READY.touch()
        print(f"Attached {len(probe_fds)} verdict probes on {node} "
              f"(orchestrator {profile['version']}, PID {pid})", flush=True)
        next_flush = time.monotonic() + 2
        last_failures = 0
        while running and executable.exists():
            bpf.perf_buffer_poll(timeout=250)
            if time.monotonic() >= next_flush or len(rows) >= 2048:
                flush()
                failures = bpf["read_failures"][0].value
                if dropped or failures != last_failures:
                    print(f"Dropped {dropped} verdicts; {failures-last_failures} unreadable probe events", flush=True)
                    last_failures, dropped = failures, 0
                epoch_offset = time.time_ns() - time.monotonic_ns()
                next_flush = time.monotonic() + 2
    finally:
        READY.unlink(missing_ok=True)
        for fd in probe_fds:
            lib.bpf_close_perf_event_fd(fd)
        flush()
        bpf.cleanup()


if __name__ == "__main__":
    main()
