"""Read operational health and send aggregate notifications. No synthetic sandboxes or builds."""

from collections import defaultdict
import json
import os
from pathlib import Path
import ssl
import sys
import time
from urllib.request import HTTPSHandler, HTTPRedirectHandler, Request, build_opener

SA = Path('/var/run/secrets/kubernetes.io/serviceaccount')
MIB = 1024 ** 2


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(url, headers=None, data=None, method=None, ca=None, limit=8 * MIB):
    req = Request(url, headers=headers or {}, data=data, method=method)
    client = build_opener(NoRedirect(), HTTPSHandler(context=ssl.create_default_context(cafile=ca)))
    with client.open(req, timeout=12) as response:
        raw = response.read(limit + 1)
        if len(raw) > limit:
            raise ValueError('oversized response')
        return raw


def state(patch=None):
    namespace = (SA / 'namespace').read_text().strip()
    url = f'https://kubernetes.default.svc/api/v1/namespaces/{namespace}/configmaps/e2b-ops-state'
    headers = {'Authorization': 'Bearer ' + (SA / 'token').read_text().strip()}
    if patch is not None:
        headers['Content-Type'] = 'application/merge-patch+json'
    return json.loads(fetch(url, headers, json.dumps({'data': patch}).encode() if patch else None,
                            'PATCH' if patch else 'GET', SA / 'ca.crt')).get('data') or {}


def query(sql):
    raw = fetch('http://clickhouse:8123/', {'X-ClickHouse-User': 'dashboard',
                'X-ClickHouse-Key': os.environ['CLICKHOUSE_DASHBOARD_PASSWORD']},
                (sql + ' FORMAT JSONEachRow').encode())
    return [json.loads(row) for row in raw.splitlines()]


def capacity(nodes, values):
    ready = [n for n in nodes if n.get('status') == 'ready']
    values['readyNodes'] = len(ready)
    remaining = []
    for n in ready:
        m = n['metrics']
        size = int(m['hugePageSizeBytes'])
        total = int(m['hugePagesTotal']) * size
        claimed = int(m['hugePagesUsed'] + m.get('hugePagesReserved', 0)) * size
        remaining.append(max(0, total - max(claimed, int(m['allocatedMemoryBytes']))) // MIB)
    values['largestFreeMiB'] = max(remaining, default=0)


# Read the instrumented HTTP routes only. Keep series keys opaque and group before sending.
HISTOGRAMS = """
SELECT sipHash64(ResourceAttributes, Attributes, MetricName, ExplicitBounds) AS series,
       AggregationTemporality AS temporality, toUnixTimestamp64Nano(StartTimeUnix) AS start,
       multiIf(endsWith(Attributes['http.route'], '/pause'), 'pause',
               Attributes['http.route'] IN ('/sandboxes', '/v2/sandboxes'), 'create', 'resume') AS op,
       toUInt16OrZero(if(empty(Attributes['http.status_code_granular']),
          Attributes['http.status_code'], Attributes['http.status_code_granular'])) AS status,
       ExplicitBounds AS bounds, BucketCounts AS counts
FROM otel.otel_metrics_histogram
WHERE TimeUnix > now() - INTERVAL 10 MINUTE AND endsWith(MetricName, 'http.server.duration')
  AND MetricUnit = 'ms' AND Attributes['http.method'] = 'POST'
  AND match(Attributes['http.route'], '^/(v2/)?sandboxes(/[^/]+/(connect|resume|pause))?$')
ORDER BY TimeUnix
"""

BUILDS = """
SELECT sipHash64(ResourceAttributes, Attributes) AS series, AggregationTemporality AS temporality,
       toUnixTimestamp64Nano(StartTimeUnix) AS start, [toUInt64(Value)] AS counts
FROM otel.otel_metrics_sum
WHERE TimeUnix > now() - INTERVAL 10 MINUTE AND MetricName = 'template.build.result'
  AND (Attributes['result'] IN ('internal_error', 'user_error') OR
       Attributes['build.result'] IN ('internal_error', 'user_error'))
ORDER BY TimeUnix
"""


def deltas(rows):
    last = {}
    for row in rows:
        counts = [int(v) for v in row['counts']]
        if int(row['temporality']) == 1:
            yield row, counts
        elif int(row['temporality']) == 2:
            key = row['series']
            previous = last.get(key)
            last[key] = row['start'], counts
            if previous is None:
                continue
            start, old = previous
            if len(old) != len(counts):
                raise ValueError('bucket layout changed')
            reset = row['start'] != start or any(a < b for a, b in zip(counts, old))
            yield row, counts if reset else [a - b for a, b in zip(counts, old)]


def latency(rows, values):
    buckets = defaultdict(int)
    for row, counts in deltas(rows):
        op = row['op']
        key = op + 'Requests'
        values[key] = values.get(key, 0) + sum(counts)
        if int(row['status']) >= 500:
            values[op + 'Errors'] = values.get(op + 'Errors', 0) + sum(counts)
        if op == 'create':
            bounds = row['bounds']
            if len(counts) != len(bounds) + 1:
                raise ValueError('incomplete histogram')
            for ceiling, count in zip([*bounds, float('inf')], counts):
                buckets[float(ceiling)] += count
    # Use an upper bucket bound, never interpolate through an open-ended bucket.
    if values.get('createRequests'):
        seen = 0
        for bound in sorted(buckets):
            seen += buckets[bound]
            if seen * 100 >= values['createRequests'] * 95:
                if bound == float('inf'):
                    values['createP95Overflow'] = True
                else:
                    values['createP95UpperMs'] = bound
                break


def evaluate(v):
    alarms = []
    if v.get('readyNodes', 2) < 2:
        alarms.append('fewer-than-two-ready-nodes')
    if v.get('largestFreeMiB', 512) < 512:
        alarms.append('sandbox-memory-low')
    if v.get('controllerAgeSeconds', 0) > 180:
        alarms.append('autoscaler-stale')
    if v.get('diskUsedPercent', 0) >= 80:
        alarms.append('clickhouse-disk-high')
    for op in ('create', 'pause', 'resume'):
        total = v.get(op + 'Requests', 0)
        if total and 100 * v.get(op + 'Errors', 0) >= 5 * total:
            alarms.append(op + '-server-errors')
    if v.get('createRequests', 0) >= 20 and (v.get('createP95Overflow') or v.get('createP95UpperMs', 0) > 5000):
        alarms.append('slow-sandbox-creation')
    if v.get('buildFailures', 0):
        alarms.append('template-build-failed')
    return alarms


def inspect(now, previous):
    values, faults = {}, []
    if os.environ['AUTOSCALER'] == 'true':
        values['controllerAgeSeconds'] = now - int(previous.get('heartbeat', 0))
    try:
        capacity(json.loads(fetch('http://api/nodes', {'X-Admin-Token': os.environ['ADMIN_TOKEN']})), values)
    except Exception:
        faults.append('node-metrics-unavailable')
    try:
        rows = query("SELECT round(100 * (1 - free_space / total_space), 1) AS used FROM system.disks "
                     "WHERE name = 'default' AND total_space > 0")
        values['diskUsedPercent'] = float(rows[0]['used'])
    except Exception:
        faults.append('clickhouse-disk-unavailable')
    if os.environ['OTEL'] == 'true':
        try:
            if not query('SELECT 1 AS sample FROM otel.otel_metrics_gauge WHERE TimeUnix > now() - INTERVAL 10 MINUTE LIMIT 1'):
                faults.append('telemetry-stale')
            latency(query(HISTOGRAMS), values)
            values['buildFailures'] = sum(counts[0] for _, counts in deltas(query(BUILDS)))
        except Exception:
            faults.append('service-metrics-unavailable')
    return values, sorted(faults + evaluate(values))


def notify(now, previous, values, alarms):
    signature = ','.join(alarms)
    if previous.get('signals') == signature and (not alarms or now - int(previous['sent']) < 3600):
        return False
    payload = {'observedAt': now, 'status': 'firing' if alarms else 'healthy', 'signals': alarms, 'metrics': values}
    url = os.environ['WEBHOOK_URL']
    if not url.startswith('https://'):
        raise ValueError('webhook must use HTTPS')
    fetch(url, {'Content-Type': 'application/json'}, json.dumps(payload, allow_nan=False).encode())
    state({'signals': signature, 'sent': str(now)})
    return True


if __name__ == '__main__':
    try:
        current = int(time.time())
        saved = state()
        metrics, signals = inspect(current, saved)
        delivered = notify(current, saved, metrics, signals)
        print(json.dumps({'signals': signals, 'sent': delivered}))
    except Exception as exc:
        sys.exit(f'Operational checks failed ({type(exc).__name__}); check receiver and service permissions.')
