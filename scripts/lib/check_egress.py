"""对照项目声明检查 Azure 已部署的出站资源。只读取 ARM，不启动集群或向外发起探测。"""

import json
import os
import subprocess
import sys


def msg(en, zh):
    return zh if os.environ.get('E2B_LANG', '').startswith('zh') else en


def require(ok, en, zh):
    if not ok:
        raise ValueError(msg(en, zh))


def check(env, az):
    name = env['NAME_PREFIX']
    group = env['RESOURCE_GROUP']
    cluster = az(group, 'aks', 'show', '-n', f'aks-{name}')
    profile = cluster['networkProfile']
    require(profile['outboundType'] == env['AKS_OUTBOUND_TYPE'], 'AKS outboundType differs from configuration', 'AKS 实际 outboundType 与配置不一致')
    use_lb = profile['outboundType'] == 'loadBalancer'
    both = env['EGRESS_MIGRATION'] == 'true'
    keep_nat = not use_lb or both
    ips = {p['name']: p for p in az(group, 'network', 'public-ip', 'list')}
    nat_ip = ips.get(f'pip-{name}-nat')
    lb_ip = ips.get(f'pip-{name}-lb-egress')
    require(bool(nat_ip) == keep_nat and bool(lb_ip) == (use_lb or both), 'Unexpected egress IP count or name', '出站公网 IP 数量或名称与配置不一致')

    gateways = az(group, 'network', 'nat', 'gateway', 'list')
    nat = next((g for g in gateways if g['name'] == f'ng-{name}'), None)
    require(bool(nat) == keep_nat, 'Unexpected NAT Gateway state. Check billing.', 'NAT Gateway 与预期不一致，请检查是否仍在计费')
    if nat:
        require(nat_ip['natGateway']['id'].lower() == nat['id'].lower(), 'Unexpected NAT IP association', 'NAT 公网 IP 绑定不符')
    subnets = az(group, 'network', 'vnet', 'subnet', 'list', '--vnet-name', f'vnet-{name}')
    attached = {s['name']: (s.get('natGateway') or {}).get('id', '').lower() for s in subnets}
    for role in ('system', 'sandbox', 'dashboard'):
        expected = keep_nat if role == 'dashboard' else not use_lb
        require(attached[f'snet-{role}'] == (nat['id'].lower() if expected else ''),
                f'Unexpected NAT association on snet-{role}. Subnet NAT takes precedence over LB egress.',
                f'snet-{role} 的 NAT 关联不符，子网 NAT 会覆盖 LB 出站规则')

    lb = az(cluster['nodeResourceGroup'], 'network', 'lb', 'show', '-n', 'kubernetes')
    frontends = {f['id'].lower(): (f.get('publicIPAddress') or {}).get('id', '').lower()
                 for f in lb['frontendIPConfigurations']}
    require(ips[f'pip-{name}-ingress']['id'].lower() in frontends.values(), 'Envoy public frontend missing', '未找到 Envoy 公网前端')
    rules = lb.get('outboundRules') or []
    if use_lb:
        require(len(rules) == 1, 'Expected one AKS outbound rule', '预期一个 AKS 出站规则')
        rule = rules[0]
        actual = [frontends[f['id'].lower()] for f in rule['frontendIPConfigurations']]
        require(actual == [lb_ip['id'].lower()], 'The LB requires a dedicated public egress IP', 'LB 出站规则未使用预留的独立公网 IP')
        require(rule['allocatedOutboundPorts'] == int(env['AKS_LB_OUTBOUND_PORTS']), 'Unexpected SNAT ports per node', 'LB 每节点 SNAT 端口数不符')
    else:
        require(not rules, 'Unexpected LB outbound rule in NAT mode', 'NAT 模式仍有 LB 出站规则，请检查迁移状态')

    return (lb_ip if use_lb else nat_ip)['ipAddress'], nat_ip['ipAddress'] if keep_nat else None


def azure(group, *args):
    cmd = ['az', *args, '--subscription', os.environ['AZURE_SUBSCRIPTION_ID'], '-g', group,
           '--only-show-errors', '-o', 'json']
    return json.loads(subprocess.check_output(cmd, text=True, timeout=60))


if __name__ == '__main__':
    try:
        aks_ip, dashboard_ip = check(os.environ, azure)
    except (KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(msg(f'Egress check failed: {error}', f'出站配置检查未通过：{error}'))
    print(msg(f'Egress matches. AKS: {aks_ip}, Dashboard: {dashboard_ip or "dynamic Container Apps egress"}.',
              f'Azure 资源配置吻合。AKS 出口：{aks_ip}，Dashboard：{dashboard_ip or "Container Apps 动态出口"}。'))
    print(msg('Verify actual source addresses, database access and SNAT capacity separately.',
              '实际流量源地址、数据库连通性及 SNAT 余量还需单独验证。'))
