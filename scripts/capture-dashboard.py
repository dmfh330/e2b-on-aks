# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright==1.66.1"]
# ///
"""Capture the local production UI with synthetic data. Never connect to a deployment."""

from datetime import datetime, timezone
from math import cos, sin
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'dashboard'
OUTPUT = ROOT / 'docs/public/screens'
NOW = int(datetime(2026, 12, 18, 15, 0, tzinfo=timezone.utc).timestamp())
MIB = 1024 ** 2


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat()


def node(i, cpu, ram):
    return dict(id=f'orch-demo-{i:02}', status='ready', statusChangedAt=iso(NOW - 14400),
                version='0.32.0', commit='example', sandboxCount=4, sandboxStartingCount=0,
                maxSandboxes=200, createSuccesses=261 + i * 19, createFails=i - 1,
                machineInfo=dict(cpuArchitecture='amd64', cpuModelName='Intel Xeon'),
                metrics=dict(cpuCount=4, cpuPercent=cpu, allocatedCPU=8, memoryTotalBytes=16384 * MIB,
                             memoryUsedBytes=ram * MIB, allocatedMemoryBytes=3072 * MIB,
                             hugePagesTotal=3072, hugePagesUsed=1480, hugePagesReserved=56,
                             hugePageSizeBytes=2 * MIB))


NODES = [node(1, 42, 7520), node(2, 61, 9830)]
TEMPLATES = ('python-data', 'base', 'node-runtime', 'base')


def sandbox(i):
    paused = i >= 8
    return dict(sandboxID=f'demo-{i + 1:03}', templateID=f'tpl-demo-{i % 4 + 1}', alias=TEMPLATES[i % 4],
                state='paused' if paused else 'running', startedAt=iso(NOW - 1800 + i * 45),
                endAt=iso(NOW + 1800 + i * 45), cpuCount=2, memoryMB=1024 if i % 4 < 2 else 512,
                diskSizeMB=2048, envdVersion='0.10.0', metadata={'project': 'demo'},
                nodeID=None if paused else NODES[i % 2]['id'],
                miningAssessment={'status': 'not-running' if paused else 'no-signal',
                                  'windowSeconds': 50, 'observedAt': NOW},
                scanAssessment={'status': 'no-public-audit' if paused else 'no-signal'})


SANDBOXES = [sandbox(i) for i in range(10)]
SANDBOXES[2]['miningAssessment'] = {'status': 'suspected'}
SANDBOXES[5]['scanAssessment'] = {'status': 'suspected', 'evidence': {
    'pattern': 'hosts', 'bucket': NOW - 300, 'target': '443', 'distinctTargets': 80,
    'allowed': 3, 'attempts': 92, 'sandbox': 'demo-006', 'team': 'demo'}}


def metrics(i, memory=1024):
    return dict(timestampUnix=NOW - 1800 + i * 15, cpuCount=2,
                cpuUsedPct=40 + 19 * sin(i / 6) + 12 * cos(i / 2) + 4 * sin(i * 3),
                memUsed=int((0.35 + i / 470 + sin(i / 3) / 22) * memory * MIB),
                memCache=int((85 + cos(i / 6) * 20) * MIB), memTotal=memory * MIB,
                diskUsed=int((240 + i * 5 + sin(i / 2) * 9) * MIB), diskTotal=2048 * MIB)


def team_metrics(window):
    start = NOW - (3600 if window == '1h' else 86400)
    series = [dict(timestampUnix=start + i * (NOW - start) // 120,
                   concurrentSandboxes=round(8 + 3 * sin(i / 9) + 2 * cos(i / 3) + sin(i / 1.7)),
                   sandboxStartRate=0.13 + 0.08 * sin(i / 12) + 0.03 * cos(i / 4) + 0.018 * sin(i * 2))
              for i in range(121)]
    series[-1]['concurrentSandboxes'] = 8

    def peak(key):
        p = max(series, key=lambda s: s[key])
        return dict(value=p[key], timestampUnix=p['timestampUnix'])

    return dict(teamID='demo', range=window, start=start, end=NOW, series=series,
                peakConcurrent=peak('concurrentSandboxes'), peakStartRate=peak('sandboxStartRate'))


def fixtures(path, query, mode, role):
    if path == '/api/auth-mode':
        return dict(mode=mode)
    if path == '/api/session':
        return dict(mode=mode, role=role, buildControl=mode == 'entra')
    if path == '/api/build-window':
        return dict(version='1', until=NOW + 2700, stale=False,
                    report=dict(observedAt=NOW - 60, activeBuilds=1, cliUntil=0, month='2026-12', nodeSeconds=79200,
                                coveredSeconds=1468800, region='eastus2', sku='Standard_D4ds_v6', nodes=1,
                                power='Running', action='keep'))
    if path == '/api/azure':
        pools = [dict(name=name, mode='System' if name == 'system' else 'User', vmSize=vm, count=n,
                      minCount=n, maxCount=mx, autoScaling=True, powerState='Running')
                 for name, vm, n, mx in [('system', 'Standard_D4as_v6', 1, 2), ('orch', 'Standard_D4s_v6', 2, 3),
                                         ('build', 'Standard_D4ds_v6', 1, 1)]]
        return dict(enabled=True, subscriptionId='example', resourceGroup='demo', resources=[],
                    cluster=dict(name='demo', powerState='Running', provisioningState='Succeeded',
                                 kubernetesVersion='1.37', nodePools=pools))
    if path == '/api/db':
        return dict(enabled=False)
    if path == '/api/overview':
        return dict(healthy=True, apiUrl='https://api.e2b.example.com', domain='e2b.example.com',
                    nodes=NODES, sandboxes=dict(running=8, paused=2), templates=6)
    if path == '/api/metrics/team':
        return team_metrics(parse_qs(query)['range'][0])
    if path == '/api/nodes':
        return NODES
    if path == '/api/observability/options':
        return dict(enabled=True, templates=[], sandboxes=[], hosts=[], services=[], logServices=[])
    if path == '/api/sandboxes':
        return SANDBOXES
    if path == '/api/sandboxes/metrics':
        return {s['sandboxID']: dict(metrics(120 - i * 9, s['memoryMB']), timestampUnix=NOW - 5)
                for i, s in enumerate(SANDBOXES[:8])}
    if path == '/api/sandboxes/demo-001':
        return dict(sandbox=SANDBOXES[0])
    if path.endswith('/demo-001/metrics'):
        return [metrics(i) for i in range(121)]
    if path.endswith('/demo-001/logs'):
        return []
    if path.endswith(('/demo-001/disk-io', '/demo-001/network-io')):
        points = [dict(t=NOW - 1800 + i * 15, readBps=(2 + cos(i / 2)) * MIB,
                       writeBps=(1 + sin(i / 6)) * MIB, readOps=90 + 56 * cos(i / 4),
                       writeOps=28 + 14 * sin(i / 5), rxBps=(4 + 3 * sin(i / 8)) * MIB,
                       txBps=(1 + cos(i / 3)) * MIB) for i in range(121)]
        totals = {name: sum(p[k] * 15 for p in points[:-1]) for k, name in (
            ('readBps', 'readBytes'), ('writeBps', 'writeBytes'), ('readOps', 'readOps'),
            ('writeOps', 'writeOps'), ('rxBps', 'rxBytes'), ('txBps', 'txBytes'))}
        return dict(enabled=True, start=NOW - 1800, end=NOW, step=15, points=points, totals=totals)
    raise ValueError(f'Add a synthetic response for {path}')


def capture(origin):
    mode, role = 'token', 'Administrator'

    def handle(route):
        url = urlsplit(route.request.url)
        if not route.request.url.startswith(origin + '/'):
            return route.abort()
        if url.path == '/api/session' and not url.query:
            return route.fulfill(status=204)
        if url.path.startswith('/api/'):
            if route.request.method != 'GET':
                raise RuntimeError('Screenshot requests must be read-only')
            return route.fulfill(json=fixtures(url.path, url.query, mode, role))
        return route.continue_()

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=shutil.which('google-chrome') or shutil.which('chromium'))
        page = browser.new_page(locale='en-US', timezone_id='UTC', color_scheme='light', reduced_motion='reduce')
        page.route('**/*', handle)
        page.clock.set_fixed_time(datetime.fromtimestamp(NOW, timezone.utc))
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.goto(origin + '/login')
        page.get_by_label('Token', exact=True).fill('synthetic-screen-preview')
        page.get_by_role('button', name='Sign in').click()
        page.wait_for_url(origin + '/')
        for name, path, width, height in [
            ('overview', '/', 1536, 902), ('nodes', '/nodes', 1490, 552),
            ('sandboxes', '/sandboxes', 1740, 900), ('observability', '/observability', 1536, 1440),
            ('detail', '/sandboxes/demo-001', 1580, 1480),
            ('build-window', '/azure', 1460, 925),
        ]:
            if name == 'build-window':
                mode = 'entra'
                page.goto(origin + '/login', wait_until='networkidle')
                page.get_by_text('Sign in with Microsoft', exact=True).wait_for(timeout=5000)
            page.set_viewport_size({'width': width, 'height': height})
            page.goto(origin + path, wait_until='networkidle')
            marker = 'Build window' if name == 'build-window' else 'orch-demo-01'
            page.get_by_text(marker, exact=True).first.wait_for(timeout=5000)
            if name in ('overview', 'observability', 'detail'):
                page.locator('.recharts-area-curve').first.wait_for(timeout=5000)
            # Next.js also keeps an empty live region for route announcements.
            alerts = [s for s in page.locator('main [role=alert]').all_text_contents() if s.strip()]
            if errors or alerts:
                raise RuntimeError((name, errors, alerts))
            text = page.locator('body').inner_text()
            if 'undefined' in text or 'NaN' in text:
                raise RuntimeError(f'Incomplete sample data for {name}')
            page.screenshot(path=OUTPUT / f'{name}.png', animations='disabled')
            print(f'Captured {name}')
        page.get_by_role('button', name='60 min', exact=True).click()
        page.get_by_text('Request a 60-minute build window?', exact=True).wait_for(timeout=5000)
        page.get_by_role('button', name='Cancel').click()
        role = 'Viewer'
        page.reload(wait_until='networkidle')
        page.get_by_text('Build window', exact=True).wait_for(timeout=5000)
        assert page.get_by_role('button', name='60 min', exact=True).count() == 0
        assert page.get_by_text('All tables', exact=True).count() == 0
        page.goto(origin + '/nodes', wait_until='networkidle')
        assert page.get_by_role('button', name='Actions').first.is_disabled()
        print('Checked Entra sign-in, Administrator confirmation and Viewer controls with fixtures')
        browser.close()


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    # A standalone production build, with no local env files or Azure CLI context.
    with tempfile.TemporaryDirectory() as tmp:
        server = Path(tmp) / 'preview'
        shutil.copytree(APP / '.next/standalone', server, symlinks=True, ignore=shutil.ignore_patterns('.env*'))
        (server / '.next/static').symlink_to(APP / '.next/static')
        (server / 'public').symlink_to(APP / 'public')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        env = dict(PATH=os.environ['PATH'], HOME=tmp, HOSTNAME='127.0.0.1', PORT=str(port),
                   NODE_ENV='production', NEXT_TELEMETRY_DISABLED='1')
        with subprocess.Popen(['bun', 'server.js'], cwd=server, env=env, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as process:
            try:
                for line in process.stdout:
                    if 'Ready in' in line:
                        break
                    print(line.rstrip())
                else:
                    raise RuntimeError('Next.js failed to start')
                capture(f'http://127.0.0.1:{port}')
            finally:
                process.terminate()


if __name__ == '__main__':
    main()
