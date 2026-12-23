"""按 docs/zh/cost.md 的 2026-12-18 Azure USD 零售价快照估算，不访问 Azure。"""

import argparse
import math

MONTH = 730
P10 = 17.92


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
    # 运行时 Blob、Redis、state；全私网再加部署机侧 Blob 和 PostgreSQL，并多一个 privatelink.postgres 区域。
    endpoints = 3 if args.no_private_access else 5
    zones = 2 if args.no_private_access else 3
    return {
        '常规节点计算': (MONTH * (0.182 + 2 * orch_rate) + build * build_rate, MONTH * 3 * 0.202),
        'NAP 计算': (0, nap * (2 * 0.202 + 2 * 0.192 + 2 * 0.096 + 0.452)),
        'Premium 系统盘': (4 * P10, (3 + 7 * nap / MONTH) * P10),
        'ClickHouse 数据盘': (1.536 if args.existing_pvc else 2.40, 9.60),
        'Managed Redis B0': (MONTH * 0.016, MONTH * 2 * 0.016),
        'NAT 网关及处理量': (0.045 * (MONTH + nat_gb) if retain_nat else 0, 0),
        'Standard LB 及处理量': (0.025 * MONTH * 2 + 0.005 * lb_gb,
                               0.025 * MONTH + 0.005 * (args.lb_gb + args.aks_egress_gb)),
        '公网 IPv4': ((2 + args.egress_migration) * 0.005 * MONTH, 2 * 0.005 * MONTH),
        '私有终结点及处理量': tuple(0.01 * (MONTH * n + args.private_gb) for n in (endpoints, 1)),
        'DNS 区': (0.5 * zones, 1),
        'Blob 热层 LRS': (0.0184 * args.blob_gb,) * 2,
        'ACR': (0.1666 * MONTH / 24, 1.6666 * MONTH / 24),
        'Dashboard 计算': (3600 * (active * 0.0000075 + idle * 0.00000225), 0),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name, default, help_text in [
        ('build-hours', MONTH, '本项目构建节点运行小时'),
        ('dashboard-hours', 30, 'Dashboard 按活跃费率运行小时，含启动和冷却'),
        ('nap-hours', MONTH, '官方每台自动预配节点的运行小时（简化为相同）'),
        ('blob-gb', 100, '两边各自的月均 Blob 存量 GB'),
        ('aks-egress-gb', 0, '两边各自的 AKS 出站处理 GB，随出口模式计费，勿在下面重复计入'),
        ('nat-gb', 0, '本项目其他 NAT 处理 GB'),
        ('lb-gb', 0, '两边各自的其他 LB 处理 GB'),
        ('private-gb', 0, '两边各自的 Private Link 合计处理 GB（首档）'),
    ]:
        parser.add_argument('--' + name, type=float, default=default, help=help_text)
    parser.add_argument('--keep-warm', action='store_true', help='按迁移前 Dashboard 常驻一个副本估算')
    parser.add_argument('--existing-pvc', action='store_true', help='按现网 ClickHouse 的 32 GiB Standard HDD 估算')
    parser.add_argument('--no-private-access', action='store_true',
                        help='不含部署机侧 Blob 和 PostgreSQL 私有终结点（全私网之前的配置）')
    parser.add_argument('--lb-egress', action='store_true', help='AKS 改用 Standard LB 出站')
    parser.add_argument('--egress-migration', action='store_true', help='按整月保留两套出口地址和 NAT 网关估算')
    sizes = parser.add_mutually_exclusive_group()
    sizes.add_argument('--d4s-orch', action='store_true', help='默认：仅 orch 使用 D4s_v6，保留 D4ds_v6 构建池')
    sizes.add_argument('--d4ds-orch', action='store_true', help='按迁移前的 D4ds_v6 沙箱池及构建池估算')
    sizes.add_argument('--d4s', action='store_true', help='模拟 orch 和 build 均换成 D4s_v6（构建待验证）')
    args = parser.parse_args()
    if args.lb_egress and not args.egress_migration and args.nat_gb:
        parser.error('已移除 NAT，不能再传 --nat-gb；比较相同出站流量时请使用 --aks-egress-gb')
    for key, value in vars(args).items():
        if not math.isfinite(value) or value < 0 or (key.endswith('_hours') and value > MONTH):
            parser.error(f'{key} 必须非负且有限，小时数不能超过 {MONTH}')
    rows = costs(args)
    rows['合计'] = tuple(map(sum, zip(*rows.values())))
    print('| USD/月 | 本项目 | 官方样本 |\n|---|---:|---:|')
    for title, (local, official) in rows.items():
        print(f'| {title} | {local:.2f} | {official:.2f} |')


if __name__ == '__main__':
    main()
