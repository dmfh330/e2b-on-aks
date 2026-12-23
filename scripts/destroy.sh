#!/usr/bin/env bash
# 销毁：dashboard → platform → infra。bootstrap（资源组和 state 账号）默认保留，传 --all 一并删除资源组。
# 注意：会删除所有沙箱、模板与快照，无法恢复。用户自备的 PostgreSQL 不会被删除，其中的 E2B 数据保留。
# 配置同样来自 .env，并做离线检查（变量齐全、格式合法），保证 Terraform 变量与部署时一致。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF="${TF:-terraform}"
ALL="${1:-}"
if [ $# -gt 1 ] || { [ -n "$ALL" ] && [ "$ALL" != "--all" ]; }; then echo "用法：$0 [--all]" >&2; exit 2; fi
# shellcheck source=lib/env.sh
. "$ROOT/scripts/lib/env.sh"

[ -f "$ROOT/terraform/backend.hcl" ] || { echo "缺少 terraform/backend.hcl，没有可销毁的部署" >&2; exit 1; }

load_env
validate_env
check_no_tfvars
export_tf_vars

# 资源组以 backend.hcl（即实际部署时 bootstrap 的输出）为准。
rg="$(backend_value resource_group_name)"
sa="$(backend_value storage_account_name)"
if [ "$RESOURCE_GROUP" != "$rg" ]; then
  echo "注意：.env 的 RESOURCE_GROUP（$RESOURCE_GROUP）与 backend.hcl 的资源组（$rg）不一致，按 backend.hcl 销毁。"
  export TF_VAR_resource_group_name="$rg" TF_VAR_state_resource_group_name="$rg"
fi

echo "订阅：$AZURE_SUBSCRIPTION_ID"
read -r -p "将销毁资源组 $rg 中 E2B 部署的全部资源（含模板和快照），输入资源组名 $rg 继续：" ans
[ "$ans" = "$rg" ] || exit 1

echo "==> dashboard"
tf_init dashboard >/dev/null
# 读取 state 失败（认证、网络）要停下，不能当成“未部署”跳过。
if ! dashboard_state="$("$TF" -chdir="$ROOT/terraform/dashboard" state list)"; then
  echo "无法读取 dashboard 的 state，未销毁任何资源" >&2
  exit 1
fi
if [ -n "$dashboard_state" ]; then
  "$TF" -chdir="$ROOT/terraform/dashboard" destroy -input=false -auto-approve \
    -var="state_storage_account_name=$sa"
else
  echo "dashboard 未部署，跳过"
fi

echo "==> platform"
tf_init platform >/dev/null
# 卸载 E2B chart 与 Envoy Gateway（Envoy 的 LoadBalancer Service 随后异步回收）；集群随后整体删除，失败不阻塞。
# 入口公网 IP 在 infra 中排在集群之后删除，不依赖这里的 Service 是否已回收。
"$TF" -chdir="$ROOT/terraform/platform" destroy -input=false -auto-approve \
  -var="state_storage_account_name=$sa" || \
  echo "platform destroy 失败（集群可能已不可达），继续删除 infra"

echo "==> infra"
tf_init infra >/dev/null
"$TF" -chdir="$ROOT/terraform/infra" destroy -input=false -auto-approve

if [ "$ALL" = "--all" ]; then
  # 资源组中如果还有 Terraform 之外的资源（例如 AKS 自动创建的告警规则），azurerm 会拒绝删除并列出它们；
  # 确认后手动删除（az resource list -g <资源组>），再重新执行本脚本。
  echo "==> bootstrap（删除资源组 $rg）"
  "$TF" -chdir="$ROOT/terraform/bootstrap" destroy -input=false -auto-approve
  rm -f "$ROOT/terraform/backend.hcl"
fi
