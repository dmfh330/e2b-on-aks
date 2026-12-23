#!/usr/bin/env bash
# 一键部署：bootstrap（资源组与远程 state）→ infra（Azure 资源）→ platform（集群内组件）→ dashboard（管理控制台）。
# 全部部署配置来自仓库根目录的 .env（cp .env.example .env 后填写），不再使用 terraform.tfvars。
# 运行前会检查 .env 的每个变量是否已配置、是否合法，并在线检查订阅、区域、VM 规格与配额等，
# 任何一项不合格都会列出问题并退出，修改 .env 后重新运行即可。
# 用法：scripts/deploy.sh [check|check-egress|bootstrap|infra-plan|infra|platform|dashboard|all|output]
#   默认 all；check 只做检查不部署；output 只读取并打印已部署环境的访问信息（不做检查、不修改任何资源）
#   轮换密钥：scripts/deploy.sh platform -replace=<资源地址>，见 docs/zh/operations.md「密钥轮换」
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF="${TF:-terraform}"
STAGE="${1:-all}"
[ $# -gt 0 ] && shift
REPLACE=("$@")
# shellcheck source=lib/env.sh
. "$ROOT/scripts/lib/env.sh"

log() { printf '\n==> %s\n' "$*"; }

case "$STAGE" in check|check-egress|bootstrap|infra-plan|infra|platform|dashboard|all|output) ;; *) echo "用法：$0 [check|check-egress|bootstrap|infra-plan|infra|platform|dashboard|all|output]" >&2; exit 2 ;; esac
for a in "$@"; do
  [[ $STAGE == platform && $a == -replace=* ]] || { echo "不支持的参数：$a（只有 platform 接受 -replace=<资源地址>）" >&2; exit 2; }
done

# ---- 只读：打印访问信息 ----
# 部署完成后随时可运行：读取 platform/infra 的 Terraform 输出（API 地址、API key、SDK 环境变量、kubeconfig 命令）。
show_outputs() {
  local rg
  rg="$(backend_value resource_group_name)"
  log "访问信息"
  "$TF" -chdir="$ROOT/terraform/platform" output
  echo
  echo "SDK 环境变量（可直接 eval \"\$(terraform -chdir=terraform/platform output -raw sdk_env)\"）："
  "$TF" -chdir="$ROOT/terraform/platform" output -raw sdk_env
  echo
  echo
  echo "获取 kubeconfig："
  echo "  az aks get-credentials -g $rg -n $("$TF" -chdir="$ROOT/terraform/infra" output -raw cluster_name) && kubelogin convert-kubeconfig -l azurecli"

  local url
  if url="$("$TF" -chdir="$ROOT/terraform/dashboard" output -raw dashboard_url 2>/dev/null)"; then
    echo
    echo "Dashboard 地址："
    echo "  $url"
    echo "Dashboard 登录 token（只复制下一行的 token 本身）："
    echo "  $("$TF" -chdir="$ROOT/terraform/dashboard" output -raw dashboard_token)"
  else
    echo
    echo "Dashboard 尚未部署（scripts/deploy.sh dashboard）"
  fi
}

if [ "$STAGE" = output ]; then
  command -v "$TF" >/dev/null || { echo "缺少命令：$TF" >&2; exit 1; }
  az account show >/dev/null 2>&1 || { echo "请先 az login" >&2; exit 1; }
  [ -f "$ROOT/terraform/backend.hcl" ] || { echo "缺少 terraform/backend.hcl：尚未部署" >&2; exit 1; }
  for s in infra platform dashboard; do
    tf_init "$s" >/dev/null
  done
  show_outputs
  exit 0
fi

if [[ $STAGE == check-egress ]]; then
  load_env
  validate_env
  export AKS_OUTBOUND_TYPE AKS_LB_OUTBOUND_PORTS EGRESS_MIGRATION
  exec python3 "$ROOT/scripts/lib/check_egress.py"
fi

# ---- 部署前检查 ----
for c in "$TF" az kubelogin kubectl python3; do
  command -v "$c" >/dev/null || err "缺少命令：$c"
done
report_env "工具检查"
az account show >/dev/null 2>&1 || { echo "请先 az login" >&2; exit 1; }

load_env
validate_env
check_no_tfvars
log "在线检查 Azure 订阅 $AZURE_SUBSCRIPTION_ID（区域 $AZURE_LOCATION、VM 规格与配额等）"
validate_azure
export_tf_vars
echo "配置检查通过：资源组 $RESOURCE_GROUP，区域 $AZURE_LOCATION，沙箱节点 ${ORCH_POOL_MIN_COUNT}–${ORCH_POOL_MAX_COUNT} × $ORCH_POOL_VM_SIZE"
[ "$STAGE" = check ] && exit 0

# ---- 各阶段 ----
need_backend() {
  [ -f "$ROOT/terraform/backend.hcl" ] || { echo "缺少 terraform/backend.hcl，请先执行 $0 bootstrap" >&2; exit 1; }
  wait_state_access
}

# bootstrap 刚授予的 Storage Blob Data Contributor 需要几分钟才在数据面生效，
# 期间 terraform init 会报 403 AuthorizationPermissionMismatch，因此先等到能列出 state 容器。
wait_state_access() {
  local sa ct i
  sa="$(backend_value storage_account_name)"
  ct="$(backend_value container_name)"
  for i in $(seq 1 60); do
    if az storage blob list --account-name "$sa" -c "$ct" --auth-mode login --num-results 1 -o none 2>/dev/null; then
      return 0
    fi
    [ "$i" = 1 ] && echo "等待 state 存储账号 $sa 的 Blob 数据权限生效（新授予的角色通常需要 1-10 分钟）..."
    sleep 10
  done
  echo "10 分钟后仍无法访问 $sa/$ct：请确认当前身份有 Storage Blob Data Contributor 角色，且部署机能经私有终结点访问该存储账号" >&2
  exit 1
}

bootstrap() {
  log "bootstrap：创建资源组 $RESOURCE_GROUP 与 Terraform state 存储账号"
  "$TF" -chdir="$ROOT/terraform/bootstrap" init -input=false
  "$TF" -chdir="$ROOT/terraform/bootstrap" apply -input=false -auto-approve
  "$TF" -chdir="$ROOT/terraform/bootstrap" output -raw backend_config > "$ROOT/terraform/backend.hcl"
  echo "已写入 terraform/backend.hcl"
}

infra() (
  need_backend
  log "infra：检查 $RESOURCE_GROUP 的网络、AKS 节点池、Redis、Blob、DNS 变更"
  tf_init infra
  # 计划可能含敏感值。只在本仓库的 .terraform 下短暂保留，并且只应用检查过的同一份计划。
  local dir plan notice answer
  dir=$(mktemp -d "$ROOT/terraform/infra/.terraform/plan.XXXXXXXX")
  trap 'rm -rf "$dir"' EXIT
  plan="$dir/infra.tfplan"
  if [[ $STAGE == infra-plan ]]; then export ARM_RESOURCE_PROVIDER_REGISTRATIONS=none; fi
  "$TF" -chdir="$ROOT/terraform/infra" plan -input=false -out="$plan"
  notice=$("$TF" -chdir="$ROOT/terraform/infra" show -json "$plan" | python3 "$ROOT/scripts/lib/infra_plan.py")
  if [[ -n $notice ]]; then
    echo "$notice" >&2
    if [[ $STAGE == infra-plan ]]; then return 0; fi
    if [[ $STAGE != infra || ! -t 0 ]]; then
      echo '维护操作禁止自动执行。按 docs/zh/operations.md 完成准备后在终端单独执行 scripts/deploy.sh infra。' >&2
      exit 1
    fi
    read -r -p "核对维护条件与回退方案后输入 aks-$NAME_PREFIX 确认：" answer
    [[ $answer == "aks-$NAME_PREFIX" ]] || exit 1
  fi
  if [[ $STAGE == infra-plan ]]; then return 0; fi
  "$TF" -chdir="$ROOT/terraform/infra" apply -input=false "$plan"

  local ns
  ns="$("$TF" -chdir="$ROOT/terraform/infra" output -json dns_name_servers)"
  if [ "$ns" != "[]" ]; then
    log "请在域名注册商处把 NS 委派到：$ns（委派生效前证书会一直 pending）"
  fi
)

platform() {
  need_backend
  log "platform：Envoy Gateway、cert-manager、E2B chart（首次含 base 模板构建，约 10-20 分钟）"
  local sa
  sa="$(backend_value storage_account_name)"
  tf_init platform
  "$TF" -chdir="$ROOT/terraform/platform" apply -input=false -auto-approve \
    -var="state_storage_account_name=$sa" ${REPLACE[@]+"${REPLACE[@]}"}

  log "platform 部署完成"
}

dashboard() {
  need_backend
  log "dashboard：ACR 构建镜像（dashboard/Dockerfile）并部署到 Azure Container Apps"
  local sa
  sa="$(backend_value storage_account_name)"
  tf_init dashboard
  "$TF" -chdir="$ROOT/terraform/dashboard" apply -input=false -auto-approve \
    -var="state_storage_account_name=$sa"
}

done_msg() {
  log "部署完成"
  show_outputs
  echo "之后可随时运行 scripts/deploy.sh output 再次查看以上信息。"
}

case "$STAGE" in
  bootstrap) bootstrap ;;
  infra-plan|infra) infra ;;
  platform) platform && done_msg ;;
  dashboard) dashboard && done_msg ;;
  all)
    [ -f "$ROOT/terraform/backend.hcl" ] || bootstrap
    infra
    platform
    dashboard
    done_msg
    ;;
esac
