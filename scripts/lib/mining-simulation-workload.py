"""Synthetic CPU and RAM workload. It has no network or cryptocurrency code."""

import multiprocessing
import os
import sys
import time
from pathlib import Path


def exercise_cpu(runtime):
    workspace = bytearray(16 * 1024 * 1024)
    for offset in range(0, len(workspace), 4096):
        workspace[offset] = 1
    cursor = 0
    mask = len(workspace) - 1
    # CPU time excludes time spent parked in the template snapshot.
    deadline = time.process_time() + runtime
    while time.process_time() < deadline:
        for _ in range(32768):
            cursor = (cursor * 1664525 + 1013904223) & mask
            workspace[cursor] = (workspace[cursor] + 1) & 255


def main():
    runtime = max(1, min(600, int(sys.argv[1])))
    workers = [multiprocessing.Process(target=exercise_cpu, args=(runtime,)) for _ in os.sched_getaffinity(0)]
    for worker in workers:
        worker.start()
    Path("/tmp/mining-simulation-ready").touch()
    try:
        for worker in workers:
            worker.join()
    finally:
        for worker in workers:
            if worker.is_alive():
                worker.terminate()
                worker.join()


if __name__ == "__main__":
    main()
