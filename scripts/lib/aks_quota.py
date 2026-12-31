"""Compare Azure quota with the extra capacity required by this AKS deployment."""

from collections import Counter
import json
import os
import re
import sys


def check(env, catalog, usage, clusters):
    zh = env.get('E2B_LANG', '').startswith('zh')
    loc = env['AZURE_LOCATION']
    skus = {s['name']: s for s in catalog['value'] if s.get('resourceType') == 'virtualMachines'}
    quotas = {u['name']['value'].lower(): (int(u['currentValue']), int(u['limit'])) for u in usage}
    # The CLI query selects the exact cluster in the target resource group and subscription.
    current = {}
    if clusters and (clusters[0].get('power') or 'Running') == 'Running':
        current = {p['name']: p for p in clusters[0]['pools'] if p.get('power') in (None, 'Running')}

    minimum, maximum = Counter(), Counter()
    for pool in ('SYSTEM', 'ORCH', 'BUILD'):
        vm = env[f'{pool}_POOL_VM_SIZE']
        mn = int(env[f'{pool}_POOL_MIN_COUNT'])
        mx = int(env[f'{pool}_POOL_MAX_COUNT'])
        sku = skus.get(vm)
        if not sku or any(r.get('type') == 'Location' for r in sku.get('restrictions', [])):
            yield 'E', (f'{pool}_POOL_VM_SIZE={vm} 在 {loc} 不存在或对此订阅不可用' if zh else
                        f'{pool}_POOL_VM_SIZE={vm} is unavailable in {loc} for this subscription')
            continue
        requested = {x.strip() for x in env.get('AKS_AVAILABILITY_ZONES', '').split(',') if x.strip()}
        if requested:
            supported = {z for info in sku.get('locationInfo', []) if info.get('location') == loc
                         for z in info.get('zones') or []}
            blocked = {z for r in sku.get('restrictions', []) if r.get('type') == 'Zone'
                       for z in (r.get('restrictionInfo') or {}).get('zones') or []}
            missing = sorted(requested - (supported - blocked))
            if missing:
                yield 'E', (f'无法确认 {vm} 在 {loc} 的可用区 {missing} 中可用' if zh else
                            f'Cannot confirm {vm} availability in {loc} zones {missing}')
        caps = {c['name']: c['value'] for c in sku['capabilities']}
        cores, memory = int(caps['vCPUs']), float(caps['MemoryGB'])
        if pool == 'SYSTEM':
            if cores < 4 or memory < 16:
                yield 'E', ('SYSTEM_POOL_VM_SIZE 至少需要 4 vCPU / 16 GiB' if zh else
                            'SYSTEM_POOL_VM_SIZE requires at least 4 vCPUs and 16 GiB')
        else:
            if not re.match(r'^Standard_[DE]\d+[a-z]*_v[56]$', vm):
                yield 'W', (f'请确认 {pool}_POOL_VM_SIZE={vm} 支持嵌套虚拟化' if zh else
                            f'Check nested virtualization support for {pool}_POOL_VM_SIZE={vm}')
            if int(env['SANDBOX_HUGEPAGES']) / 512 > memory / 2:
                yield 'E', (f'SANDBOX_HUGEPAGES 超过 {pool}_POOL_VM_SIZE={vm} 内存的一半' if zh else
                            f'SANDBOX_HUGEPAGES exceeds half the RAM of {pool}_POOL_VM_SIZE={vm}')

        # Already allocated VMs count towards Azure usage. A rotation, in contrast, needs a
        # temporary pool alongside the original one, even when both SKUs share a family.
        old = current.get(pool.lower(), {})
        count = int(old.get('count') or 0)
        if old.get('vmSize') == vm:
            additional = max(0, mn - count)
            peak = max(0, mx - count)
        else:
            additional = max(mn, count)
            peak = max(mx, count)
        for key in (sku['family'].lower(), 'cores'):
            minimum[key] += cores * additional
            maximum[key] += cores * peak

    for key, required in minimum.items():
        if not maximum[key]:
            continue
        if key not in quotas:
            yield 'W', (f'无法核对 {key} 配额' if zh else f'Quota data unavailable for {key}')
            continue
        used, limit = quotas[key]
        free = max(0, limit - used)
        if free < required:
            yield 'E', (f'{loc} {key} 剩余 {free} vCPU，本次需要新增 {required} vCPU' if zh else
                        f'{loc} {key}: {free} vCPUs free, {required} additional vCPUs required')
        elif free < maximum[key]:
            yield 'W', (f'{loc} {key} 剩余 {free} vCPU，扩至上限还需 {maximum[key]} vCPU' if zh else
                        f'{loc} {key}: {free} vCPUs free, scaling to maximum needs {maximum[key]} additional vCPUs')


if __name__ == '__main__':
    inputs = []
    for path in sys.argv[1:]:
        with open(path) as f:
            inputs.append(json.load(f))
    for kind, message in check(os.environ, *inputs):
        print(kind, message, sep='\t')
