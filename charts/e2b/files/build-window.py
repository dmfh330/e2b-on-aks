"""Reconcile the optional Dashboard lease alongside the independent CLI lease."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import ssl
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

SA = Path('/var/run/secrets/kubernetes.io/serviceaccount')
CONTROL = 'e2b-build-control'
MAX_WINDOW_SECONDS = 240 * 60


def configmap(namespace, name, patch=None):
    headers = {'Authorization': 'Bearer ' + (SA / 'token').read_text().strip()}
    body = None
    if patch is not None:
        body = json.dumps(patch).encode()
        headers['Content-Type'] = 'application/merge-patch+json'
    req = Request(f'https://kubernetes.default.svc/api/v1/namespaces/{namespace}/configmaps/{name}',
                  data=body, headers=headers, method='GET' if body is None else 'PATCH')
    with urlopen(req, timeout=15, context=ssl.create_default_context(cafile=str(SA / 'ca.crt'))) as res:
        return json.load(res)


def leases(now):
    try:
        cli = int(configmap((SA / 'namespace').read_text().strip(), 'build-pool-lease')['data']['until'])
    except HTTPError as exc:
        if exc.code != 404:
            raise
        cli = 0
    request = configmap(CONTROL, 'build-request')
    data = request.get('data') or {}
    issued, until = (int(data['issuedAt']), int(data['until'])) if data else (0, 0)
    if cli < 0 or issued < 0 or issued > now + 30 or (until != 0 and not 900 <= until - issued <= MAX_WINDOW_SECONDS):
        raise ValueError('invalid build lease')
    return cli, issued, until, request['metadata']['resourceVersion']


def decide(pool, window, active, now):
    cli, issued, until, _ = window
    if (pool.get('name') != 'build' or pool.get('mode') != 'User'
            or (pool.get('nodeLabels') or {}).get('e2b.dev/role') != 'builder'):
        raise ValueError('wrong pool')
    if pool.get('provisioningState') != 'Succeeded':
        return 'wait'
    power = pool['powerState']['code']
    # Never wake a pool on a stale request after a long outage. A fresh lease is required.
    if now < until and now - issued <= 900:
        if power == 'Stopped':
            return 'start'
        if power == 'Running' and pool.get('enableAutoScaling') is False and pool.get('count') == 0:
            return 'restore-autoscaling'
    if power == 'Running' and active == 0 and max(cli, until) <= now:
        return 'stop'
    return 'keep'


def sample(previous, pool, now):
    """Estimate node hours from consecutive observations only, skipping gaps and SKU changes."""
    month = datetime.fromtimestamp(now, timezone.utc).strftime('%Y-%m')
    power, sku = pool['powerState']['code'], pool['vmSize']
    nodes = int(pool['count']) if power == 'Running' else 0
    seconds = covered = 0
    if previous.get('month') == month and previous.get('sku') == sku:
        seconds, covered = previous['nodeSeconds'], previous['coveredSeconds']
        dt = now - previous['observedAt']
        if 0 < dt <= 600:
            seconds += previous['nodes'] * dt
            covered += dt
    return dict(month=month, observedAt=now, power=power, sku=sku, region=pool.get('location') or os.getenv('POOL_REGION', ''),
                nodes=nodes, nodeSeconds=seconds, coveredSeconds=covered)


def az(*args):
    # Never include the login arguments in an exception or log.
    result = subprocess.run(['az', *args, '--only-show-errors'], capture_output=True, timeout=120)
    if result.returncode:
        raise RuntimeError('Azure CLI request failed')
    return result.stdout


def reconcile():
    active = int(Path('/work/active').read_text())
    if active < 0 or os.environ['AGENT_POOL'] != 'build':
        raise ValueError('invalid build settings')
    initial = leases(int(time.time()))
    existing = configmap(CONTROL, 'build-report')
    previous = json.loads((existing.get('data') or {}).get('report', '{}'))
    az('login', '--service-principal', '-u', os.environ['AZURE_CLIENT_ID'], '-t', os.environ['AZURE_TENANT_ID'],
       '--federated-token', Path(os.environ['AZURE_FEDERATED_TOKEN_FILE']).read_text().strip(),
       '--allow-no-subscriptions', '-o', 'none')
    args = ['--subscription', os.environ['SUBSCRIPTION_ID'], '-g', os.environ['RESOURCE_GROUP'],
            '--cluster-name', os.environ['CLUSTER_NAME'], '-n', 'build']
    pool = json.loads(az('aks', 'nodepool', 'show', *args, '-o', 'json'))
    now = int(time.time())
    report = sample(previous, pool, now)
    window = leases(now)
    action = decide(pool, window, active, now) if initial == window else 'wait'
    report.update(action=action, activeBuilds=active, cliUntil=window[0])
    # No destructive action follows a failed database, lease or status read. Recheck both leases
    # immediately before any operation; a request change defers the decision to the next run.
    if action in ('start', 'stop', 'restore-autoscaling'):
        latest = int(time.time())
        if leases(latest) != window or decide(pool, window, active, latest) != action:
            report['action'] = 'wait'
        elif action == 'restore-autoscaling':
            az('aks', 'nodepool', 'update', *args, '--enable-cluster-autoscaler', '--min-count', os.environ['MIN_COUNT'],
               '--max-count', os.environ['MAX_COUNT'], '--no-wait', '-o', 'none')
        else:
            az('aks', 'nodepool', action, *args, '--no-wait', '-o', 'none')
    configmap(CONTROL, 'build-report', {'metadata': {'resourceVersion': existing['metadata']['resourceVersion']},
                                       'data': {'report': json.dumps(report)}})
    print(f"active_template_builds={active} action={report['action']} power={report['power']}")


if __name__ == '__main__':
    try:
        reconcile()
    except Exception as exc:
        sys.exit(f'Build window reconciliation failed ({type(exc).__name__}); verify AKS state and permissions.')
