#!/usr/bin/env bash
# 销毁：dashboard → platform → infra。bootstrap（资源组和 state 账号）默认保留，传 --all 一并删除资源组。
# 注意：会删除所有沙箱、模板与快照，无法恢复。用户自备的 PostgreSQL 不会被删除，其中的 E2B 数据保留。
# 配置同样来自 .env，并做离线检查（变量齐全、格式合法），保证 Terraform 变量与部署时一致。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF="${TF:-terraform}"
ALL=false
SKIP_PLATFORM=false
for arg in "$@"; do
  case "$arg" in
    --all) ALL=true ;;
    --skip-unreachable-platform) SKIP_PLATFORM=true ;;
    *) echo "Usage: $0 [--all] [--skip-unreachable-platform]" >&2; exit 2 ;;
  esac
done
# shellcheck source=lib/env.sh
. "$ROOT/scripts/lib/env.sh"

[ -f "$ROOT/terraform/backend.hcl" ] || { msg 'Missing terraform/backend.hcl. Nothing to destroy.' '缺少 terraform/backend.hcl，没有可销毁的部署' >&2; exit 1; }

load_env
validate_env
check_no_tfvars
export_tf_vars

# 资源组以 backend.hcl（即实际部署时 bootstrap 的输出）为准。
rg="$(backend_value resource_group_name)"
sa="$(backend_value storage_account_name)"
if [[ -z $rg || -z $sa || $RESOURCE_GROUP != "$rg" ]]; then
  msg 'Missing backend details or resource group mismatch. Refusing to destroy.' '后端配置缺失或资源组不匹配，停止销毁。' >&2
  exit 1
fi

# 在首次 destroy 之前检查所有后端。即使集群不可达，也不允许跳过 state 读取。
for stage in dashboard platform infra; do
  tf_init "$stage" >/dev/null
  if ! resources=$("$TF" -chdir="$ROOT/terraform/$stage" state list); then
    msg "Cannot read $stage state. No resources destroyed." "无法读取 $stage 的 state，未销毁任何资源。" >&2
    exit 1
  fi
  case "$stage" in
    dashboard) dashboard_state=$resources ;;
    platform) platform_state=$resources ;;
    infra) infra_state=$resources ;;
  esac
done
if [[ -n $infra_state ]]; then
  deployed_sub=$("$TF" -chdir="$ROOT/terraform/infra" output -raw subscription_id)
  [[ $AZURE_SUBSCRIPTION_ID == "$deployed_sub" ]] || { msg 'Subscription mismatch.' '订阅不匹配。' >&2; exit 1; }
fi
if [[ $ALL == true && ! -s "$ROOT/terraform/bootstrap/terraform.tfstate" ]]; then
  msg 'Restore the local bootstrap state before using --all.' '使用 --all 前请恢复本地 bootstrap state。' >&2
  exit 1
fi

echo "Subscription: $AZURE_SUBSCRIPTION_ID"
if [[ $ALL == true ]]; then msg 'This also deletes the state account and resource group.' '将同时删除 state 账号和资源组。'; fi
read -r -p "$(msg "Destroy E2B, including all templates and snapshots. Type $rg to confirm: " "将销毁 E2B 及全部模板和快照，输入资源组名 $rg 继续：")" ans
[[ $ans == "$rg" ]] || exit 1
if [[ $SKIP_PLATFORM == true ]]; then
  read -r -p "$(msg "Skip Kubernetes cleanup for an unreachable cluster. Type skip-$rg to confirm: " "集群不可达，跳过 Kubernetes 卸载。输入 skip-$rg 再次确认：")" ans
  [[ $ans == "skip-$rg" ]] || exit 1
fi

echo "==> dashboard"
if [ -n "$dashboard_state" ]; then
  "$TF" -chdir="$ROOT/terraform/dashboard" destroy -input=false -auto-approve \
    -var="state_storage_account_name=$sa"
else
  msg 'Empty dashboard state; skipping.' 'dashboard state 为空，跳过。'
fi

echo "==> platform"
if [[ -n $platform_state && $SKIP_PLATFORM == false ]]; then
  "$TF" -chdir="$ROOT/terraform/platform" destroy -input=false -auto-approve \
    -var="state_storage_account_name=$sa"
fi

echo "==> infra"
if [[ -n $infra_state ]]; then
  "$TF" -chdir="$ROOT/terraform/infra" destroy -input=false -auto-approve
fi

if [[ $ALL == true ]]; then
  # 资源组中如果还有 Terraform 之外的资源（例如 AKS 自动创建的告警规则），azurerm 会拒绝删除并列出它们；
  # 确认后手动删除（az resource list -g <资源组>），再重新执行本脚本。
  echo "==> bootstrap（删除资源组 $rg）"
  "$TF" -chdir="$ROOT/terraform/bootstrap" destroy -input=false -auto-approve
  rm -f "$ROOT/terraform/backend.hcl"
fi
