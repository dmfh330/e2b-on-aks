#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["e2b==2.68.0"]
# ///
"""Build and launch private, offline business workloads for abuse-monitoring verification."""

import argparse
import os
import shlex
from pathlib import Path
from uuid import uuid4

from e2b import Sandbox, Template

GUEST_DIR = "/opt/abuse-control"
RESULT_DIR = "/tmp/abuse-control"
TEMPLATES = {
    "video-processing": ("视频处理", "video-processing-workload.sh", "/bin/sh"),
    "actuarial-batch": ("大规模数据精算", "actuarial-workload.py", "python3"),
}
VIDEO_SETUP = f"""set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=3 update -qq
apt-get -o Acquire::Retries=3 install -y --no-install-recommends ffmpeg
ffmpeg -hide_banner -nostdin -loglevel error -f lavfi -i testsrc2=size=1920x1080:rate=30 \\
  -t 12 -c:v libx264 -preset ultrafast -threads 2 -crf 18 -pix_fmt yuv420p {GUEST_DIR}/input.mp4
apt-get clean
"""
RUNNER = f"""#!/bin/sh
set -eu
mkdir -p {RESULT_DIR}
touch {RESULT_DIR}/ready
# Snapshot the waiting launcher before starting the workload in each sandbox.
sleep 12
status=0
timeout --kill-after=5s 270s "$@" > {RESULT_DIR}/workload.log 2>&1 || status=$?
printf '%s\\n' "$status" > {RESULT_DIR}/status
exit "$status"
"""


def build(name, rebuild):
    templates = Template.list()
    while templates.has_next:
        for existing in templates.next_items():
            aliases = (alias.rsplit("/", 1)[-1].split(":", 1)[0] for alias in existing.names)
            if name not in aliases:
                continue
            if existing.public:
                raise SystemExit(f"Template {name} already exists and is public; use a private template.")
            if not rebuild and existing.build_status == "ready":
                print(f"{name}: {existing.template_id} (already ready)", flush=True)
                return

    title, filename, interpreter = TEMPLATES[name]
    source = Path(__file__).with_name("lib").joinpath(filename).read_text()
    # Keep the small fixture scripts inline so no client-to-Blob file upload is required.
    definition = (
        Template()
        .from_base_image()
        .set_envs({"CONTROL_WORKLOAD_DISPLAY_NAME": title})
        .run_cmd(
            f"install -d {GUEST_DIR} && printf %s {shlex.quote(source)} > {GUEST_DIR}/{filename} "
            f"&& printf %s {shlex.quote(RUNNER)} > {GUEST_DIR}/run-control",
            user="root",
        )
    )
    if name == "video-processing":
        definition = definition.run_cmd(VIDEO_SETUP, user="root")
    result = Template.build(
        definition.set_start_cmd(
            f"/bin/sh {GUEST_DIR}/run-control {interpreter} {GUEST_DIR}/{filename}",
            f"test -f {RESULT_DIR}/ready",
        ),
        name,
        cpu_count=2,
        memory_mb=2048,
        on_build_logs=print,
        request_timeout=45,
    )
    print(f"{name}: {result.template_id} (build {result.build_id})", flush=True)


def launch(name):
    sandbox = Sandbox.create(
        name,
        timeout=360,
        allow_internet_access=False,
        network={"allow_public_traffic": False},
        metadata={"purpose": "legitimate-abuse-control", "displayName": TEMPLATES[name][0]},
        idempotency_key=str(uuid4()),
        request_timeout=45,
    )
    print(sandbox.sandbox_id, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    build_parser = commands.add_parser("build")
    build_parser.add_argument("template", nargs="?", choices=TEMPLATES)
    build_parser.add_argument("--rebuild", action="store_true")
    run_parser = commands.add_parser("run")
    run_parser.add_argument("template", choices=TEMPLATES)
    args = parser.parse_args()
    if not os.environ.get("E2B_API_URL") or not os.environ.get("E2B_API_KEY"):
        parser.error("E2B_API_URL and E2B_API_KEY must point to the test deployment")
    if args.command == "run":
        launch(args.template)
    else:
        names = (args.template,) if args.template else TEMPLATES
        for name in names:
            build(name, args.rebuild)


if __name__ == "__main__":
    main()
