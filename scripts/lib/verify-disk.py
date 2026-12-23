"""在临时沙箱内运行。只反复覆盖 16 MiB，限制为每秒最多 4 次 1 MiB 写入。"""

import hashlib
import json
import math
import os
import sys
import time


seconds = int(sys.argv[1])
if not 1 <= seconds <= 300:
    raise ValueError('invalid duration')
block = 1024 * 1024
latencies = []
start = time.monotonic()
with open(sys.argv[2], 'x+b', buffering=0) as f:
    while time.monotonic() - start < seconds:
        offset = len(latencies) % 16 * block
        payload = os.urandom(block)
        f.seek(offset)
        t = time.monotonic()
        if f.write(payload) != block:
            raise OSError('short write')
        os.fsync(f.fileno())
        latencies.append((time.monotonic() - t) * 1000)
        f.seek(offset)
        if f.read(block) != payload:
            raise OSError('read verification failed')
        time.sleep(max(0, 0.25 - (time.monotonic() - t)))
    f.seek(0)
    digest = hashlib.sha256(f.read()).hexdigest()

print(json.dumps({
    'seconds': round(time.monotonic() - start, 2),
    'mib': len(latencies),
    'p95_ms': round(sorted(latencies)[math.ceil(len(latencies) * 0.95) - 1], 2),
    'sha256': digest,
}))
