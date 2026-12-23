"""审查 infra 的已保存计划。只输出维护提示，不记录可能含密钥的计划内容。"""

import json
import sys


def review(plan):
    if plan.get('errored') or not plan.get('complete', True):
        raise ValueError('infra 计划不完整，请排查后重试。')
    changes = {r['address']: r['change'] for r in plan['resource_changes']}
    cluster = changes['azurerm_kubernetes_cluster.main']
    pool = changes['azurerm_kubernetes_cluster_node_pool.orchestrator']
    if any('delete' in c['actions'] for c in (cluster, pool)):
        raise ValueError('计划会替换或删除 AKS 或 orch 池，停止部署。请先检查 provider 版本和迁移路径。')
    for address in ('azurerm_storage_account.main', 'azurerm_storage_container.templates'):
        if 'delete' in changes.get(address, {}).get('actions', []):
            raise ValueError(f'计划会替换或删除 {address}，全部模板和快照将丢失，停止部署。'
                             '请检查 STORAGE_REPLICATION 等改动。')

    # 停池后 AKS 报告 auto_scaling_enabled=false、min/max=0，此时 apply 会尝试改写停止中的池。
    builder = changes.get('azurerm_kubernetes_cluster_node_pool.builder', {})
    before = builder.get('before') or {}
    if before and not before.get('auto_scaling_enabled') and before.get('min_count') == 0 and 'update' in builder['actions']:
        raise ValueError('build 池处于停止状态，先运行 bash scripts/build-pool.sh start，再部署 infra。')

    notices = []
    # 开启高可用、换用不支持原地扩缩的 SKU 或换区域都会重建 Redis，是合法但要确认的操作。
    if 'delete' in changes.get('azurerm_managed_redis.main', {}).get('actions', []):
        notices.append('将删除并重建 Redis：API 中断，运行中沙箱的状态丢失，访问密钥改变。先排空沙箱；'
                       '之后运行 platform 并按 docs/zh/operations.md 的 Redis 密钥一行重启工作负载。')
    if cluster.get('before'):
        old = cluster['before']['network_profile'][0]['outbound_type']
        new = cluster['after']['network_profile'][0]['outbound_type']
        if old != new:
            for name in ('nat', 'lb_egress'):
                ip = changes.get(f'azurerm_public_ip.{name}[0]', {})
                if not (ip.get('before') or {}).get('ip_address') or 'delete' in ip['actions']:
                    raise ValueError('切换出口前必须先保持原 AKS_OUTBOUND_TYPE，以 EGRESS_MIGRATION=true 预留两个 IP 并完成放行。')
            notices.append(f'AKS 出口 {old} → {new}：连接可能中断，确认已放行新 IP 并保留旧出口。')
    for address, change in changes.items():
        if address.startswith('azurerm_public_ip.') and 'delete' in change['actions']:
            notices.append(f'将释放 {address}，地址可能无法找回。确认已验证新出口、Dashboard 和 PostgreSQL。')

    if pool.get('before') and pool['before']['vm_size'] != pool['after']['vm_size']:
        if notices:
            raise ValueError('请把 orch 机型轮换和网络迁移分在不同维护窗口。')
        if pool['after'].get('temporary_name_for_rotation') != 'orchtmp':
            raise ValueError('更改现有 orch 的 VM 规格会轮换整个池。请先完成双向恢复验收，再按维护步骤开启 ORCH_POOL_ROTATION_ENABLED。')
        notices.append('AzureRM 将轮换整个 orch 池。确认已停接任务、排空所有沙箱、暂停伸缩控制器、核对临时配额且不存在同名 orchtmp 池。')
    return notices


if __name__ == '__main__':
    try:
        for notice in review(json.load(sys.stdin)):
            print(notice)
    except (KeyError, TypeError, IndexError, json.JSONDecodeError):
        sys.exit('无法解析完整的 Terraform infra 计划，拒绝自动执行。')
    except ValueError as exc:
        sys.exit(str(exc))
