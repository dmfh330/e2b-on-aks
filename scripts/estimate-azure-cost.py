"""按 docs/zh/cost.md 的 2026-12-18 Azure USD 零售价快照估算，不访问 Azure。"""

import argparse
import math
import os

MONTH = 730
P10 = 17.92


def text(en, zh):
    return zh if os.environ.get('E2B_LANG', '').startswith('zh') else en


def costs(args):
    # 本项目 eastus2（Redis eastus）；官方 westus2。停 build 保守保留 OS 盘预算。
    build = args.build_hours
    active = args.dashboard_hours
    idle = MONTH - active if args.keep_warm else 0
    orch_rate = 0.249 if args.d4ds_orch else 0.202
    build_rate = 0.202 if args.d4s else 0.249
    # 迁移时新旧 IP 和 NAT 网关同时计费。AKS 出站按选中的路径计一次。
    retain_nat = not args.lb_egress or args.egress_migration
    nat_gb = args.nat_gb + (0 if args.lb_egress else args.aks_egress_gb)
    lb_gb = args.lb_gb + (args.aks_egress_gb if args.lb_egress else 0)
    # 官方三个常规节点一直运行；七台 NAP 在各自运行期间创建系统盘。
    nap = args.nap_hours
    # 默认仅 AKS 侧的 Blob 和 Redis。STATE_PE_* 同时创建 state 与客户端运行时 Blob 终结点。
    endpoints = 2 + 2 * args.state_pe + args.postgres_pe + args.legacy_state_only
    zones = 2 + args.postgres_pe
    return {
        text('Regular nodes', '常规节点计算'): (MONTH * (0.182 + 2 * orch_rate) + build * build_rate, MONTH * 3 * 0.202),
        text('NAP nodes', 'NAP 计算'): (0, nap * (2 * 0.202 + 2 * 0.192 + 2 * 0.096 + 0.452)),
        text('Premium OS disks', 'Premium 系统盘'): (4 * P10, (3 + 7 * nap / MONTH) * P10),
        text('ClickHouse data disk', 'ClickHouse 数据盘'): (1.536 if args.existing_pvc else 2.40, 9.60),
        'Managed Redis B0': (MONTH * 0.016, MONTH * 2 * 0.016),
        text('NAT Gateway and data', 'NAT 网关及处理量'): (0.045 * (MONTH + nat_gb) if retain_nat else 0, 0),
        text('Standard LB and data', 'Standard LB 及处理量'): (0.025 * MONTH * 2 + 0.005 * lb_gb,
                                                           0.025 * MONTH + 0.005 * (args.lb_gb + args.aks_egress_gb)),
        text('Public IPv4', '公网 IPv4'): ((2 + args.egress_migration) * 0.005 * MONTH, 2 * 0.005 * MONTH),
        text('Private endpoints and data', '私有终结点及处理量'): tuple(0.01 * (MONTH * n + args.private_gb) for n in (endpoints, 1)),
        text('DNS zones', 'DNS 区'): (0.5 * zones, 1),
        text('Hot Blob LRS', 'Blob 热层 LRS'): (0.0184 * args.blob_gb,) * 2,
        'ACR': (0.1666 * MONTH / 24, 1.6666 * MONTH / 24),
        text('Dashboard compute', 'Dashboard 计算'): (3600 * (active * 0.0000075 + idle * 0.00000225), 0),
    }


def main():
    parser = argparse.ArgumentParser(description=text('Offline estimate using the 2026-12-18 price snapshot in docs/cost.md.', __doc__))
    for name, default, help_text in [
        ('build-hours', MONTH, text('Build node hours', '本项目构建节点运行小时')),
        ('dashboard-hours', 30, text('Active Dashboard hours including startup and cooldown', 'Dashboard 活跃小时，含启动和冷却')),
        ('nap-hours', MONTH, text('Hours per NAP node in the BYOC sample', '官方每台自动预配节点的运行小时')),
        ('blob-gb', 100, text('Average Blob storage in GB for each deployment', '两边各自的月均 Blob 存量 GB')),
        ('aks-egress-gb', 0, text('AKS egress in GB, counted once per deployment', '两边各自的 AKS 出站处理 GB，勿在下面重复计入')),
        ('nat-gb', 0, text('Additional NAT traffic in GB', '本项目其他 NAT 处理 GB')),
        ('lb-gb', 0, text('Other LB traffic in GB per deployment', '两边各自的其他 LB 处理 GB')),
        ('private-gb', 0, text('Private Link traffic in GB per deployment (first tier)', '两边各自的 Private Link 合计处理 GB（首档）')),
    ]:
        parser.add_argument('--' + name, type=float, default=default, help=help_text)
    parser.add_argument('--keep-warm', action='store_true', help=text('Keep one Dashboard replica warm', '按迁移前 Dashboard 常驻一个副本估算'))
    parser.add_argument('--existing-pvc', action='store_true', help=text('Use a 32 GiB Standard HDD for ClickHouse', '按现网 ClickHouse 的 32 GiB Standard HDD 估算'))
    parser.add_argument('--state-pe', action='store_true', help=text('STATE_PE_*: state and client Blob endpoints', 'STATE_PE_*：state 和部署机侧运行时 Blob 私有终结点'))
    parser.add_argument('--postgres-pe', action='store_true', help=text('POSTGRES_SERVER_ID: PostgreSQL endpoint and DNS zone', 'POSTGRES_SERVER_ID：PostgreSQL 私有终结点和 DNS 区'))
    parser.add_argument('--private-access', action='store_true', help=text('Enable --state-pe and --postgres-pe', '同时启用 --state-pe 和 --postgres-pe'))
    parser.add_argument('--legacy-state-only', '--no-private-access', action='store_true',
                        help=text('Historical 3-endpoint profile: Redis, runtime Blob and state', '仅用于复算历史的 3 终结点配置：Redis、运行时 Blob 和 state'))
    parser.add_argument('--lb-egress', action='store_true', help=text('Use Standard LB for AKS egress', 'AKS 改用 Standard LB 出站'))
    parser.add_argument('--egress-migration', action='store_true', help=text('Keep both egress IPs and NAT', '按整月保留两套出口地址和 NAT 网关估算'))
    sizes = parser.add_mutually_exclusive_group()
    sizes.add_argument('--d4s-orch', action='store_true', help=text('Default: D4s_v6 orch, D4ds_v6 build', '默认：仅 orch 使用 D4s_v6，保留 D4ds_v6 构建池'))
    sizes.add_argument('--d4ds-orch', action='store_true', help=text('D4ds_v6 for both pools', '按迁移前的 D4ds_v6 沙箱池及构建池估算'))
    sizes.add_argument('--d4s', action='store_true', help=text('D4s_v6 for both pools (build unverified)', '模拟 orch 和 build 均换成 D4s_v6（构建待验证）'))
    args = parser.parse_args()
    if args.private_access:
        args.state_pe = args.postgres_pe = True
    if args.legacy_state_only and (args.state_pe or args.postgres_pe):
        parser.error(text('Do not combine historical and current private endpoint settings', '请勿将历史配置与当前私网参数混用'))
    if args.lb_egress and not args.egress_migration and args.nat_gb:
        parser.error(text('NAT is disabled. Use --aks-egress-gb instead of --nat-gb.', '已移除 NAT，不能再传 --nat-gb；比较相同出站流量时请使用 --aks-egress-gb'))
    for key, value in vars(args).items():
        if not math.isfinite(value) or value < 0 or (key.endswith('_hours') and value > MONTH):
            parser.error(text(f'{key} must be finite and nonnegative; hours cannot exceed {MONTH}', f'{key} 必须非负且有限，小时数不能超过 {MONTH}'))
    rows = costs(args)
    rows[text('Total', '合计')] = tuple(map(sum, zip(*rows.values())))
    print(text('2026-12-18 prices. Excludes PostgreSQL and unmetered usage. See docs/cost.md.',
               '2026-12-18 价格快照，不含 PostgreSQL 和未计用量。详见 docs/zh/cost.md。'))
    print(text('| USD/month | This project | BYOC sample |', '| USD/月 | 本项目 | 官方样本 |'))
    print('|---|---:|---:|')
    for title, (local, official) in rows.items():
        print(f'| {title} | {local:.2f} | {official:.2f} |')


if __name__ == '__main__':
    main()
