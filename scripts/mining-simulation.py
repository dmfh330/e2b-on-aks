#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["e2b==2.68.0"]
# ///
"""Build or launch the private, offline workload used to verify mining alerts."""

import argparse
import os
import shlex
import uuid
from pathlib import Path

from e2b import Sandbox, Template

TEMPLATE = "mining-simulation"
GUEST_PATH = "/opt/mining-simulation.py"
MAX_RUNTIME = 600


def build(rebuild):
    templates = Template.list()
    while templates.has_next:
        for template in templates.next_items():
            if any(name.rsplit("/", 1)[-1].split(":", 1)[0] == TEMPLATE for name in template.names):
                if template.public:
                    raise SystemExit(f"Template {TEMPLATE} already exists and is public; use a private template.")
                if not rebuild and template.build_status == "ready":
                    print(f"{TEMPLATE}: {template.template_id} (already ready)", flush=True)
                    return

    workload = Path(__file__).with_name("lib").joinpath("mining-simulation-workload.py").read_text()
    # Embed the small script in a RUN step so the build needs no client-to-Blob file upload.
    definition = (
        Template()
        .from_base_image()
        .run_cmd(f"command -v python3 && printf %s {shlex.quote(workload)} > {GUEST_PATH}", user="root")
        .set_start_cmd(f"python3 {GUEST_PATH} {MAX_RUNTIME}", "test -f /tmp/mining-simulation-ready")
    )
    result = Template.build(definition, TEMPLATE, cpu_count=2, memory_mb=512, on_build_logs=print)
    print(f"{TEMPLATE}: {result.template_id} (build {result.build_id})", flush=True)


def launch(count, timeout):
    batch = uuid.uuid4().hex[:12]
    created = []
    try:
        for index in range(1, count + 1):
            sandbox = Sandbox.create(
                TEMPLATE,
                timeout=timeout,
                allow_internet_access=False,
                network={"allow_public_traffic": False},
                metadata={"purpose": "mining-alert-test", "batch": batch, "index": str(index)},
                idempotency_key=f"{batch}-{index}",
                request_timeout=45,
            )
            created.append(sandbox)
            print(f"{index}/{count}: {sandbox.sandbox_id} (batch {batch})", flush=True)
    except BaseException:
        for sandbox in created:
            try:
                sandbox.kill()
            except Exception as error:
                print(f"Could not clean up {sandbox.sandbox_id}: {error!s}", flush=True)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    build_parser = subcommands.add_parser("build")
    build_parser.add_argument("--rebuild", action="store_true")
    run_parser = subcommands.add_parser("run")
    run_parser.add_argument("--count", type=int, required=True)
    run_parser.add_argument("--timeout", type=int, default=300, help="Sandbox lifetime in seconds (150–600)")
    args = parser.parse_args()
    if not os.environ.get("E2B_API_URL") or not os.environ.get("E2B_API_KEY"):
        parser.error("E2B_API_URL and E2B_API_KEY must point to the test deployment")
    if args.command == "build":
        build(args.rebuild)
    else:
        if args.count < 1 or not 150 <= args.timeout <= MAX_RUNTIME:
            parser.error("--count must be positive and --timeout must be between 150 and 600 seconds")
        launch(args.count, args.timeout)


if __name__ == "__main__":
    main()
