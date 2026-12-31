#!/usr/bin/env bash
# 一键部署：bootstrap（资源组与远程 state）→ infra（Azure 资源）→ platform（集群内组件）→ dashboard（管理控制台）。
# 全部部署配置来自仓库根目录的 .env（cp .env.example .env 后填写），不再使用 terraform.tfvars。
# 运行前会检查 .env 的每个变量是否已配置、是否合法，并在线检查订阅、区域、VM 规格与配额等，
# 任何一项不合格都会列出问题并退出，修改 .env 后重新运行即可。
# 用法：scripts/deploy.sh [check|check-egress|bootstrap|infra-plan|infra|platform|dashboard|all|output]
#   默认 all；check 只做检查不部署；output 默认隐藏密钥，可信终端可显式指定 --show-secrets。
#   轮换密钥：scripts/deploy.sh platform -replace=<资源地址>，见 docs/zh/operations.md「密钥轮换」
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF="${TF:-terraform}"
STAGE="${1:-all}"
[ $# -gt 0 ] && shift
REPLACE=("$@")
# shellcheck source=lib/env.sh
. "$ROOT/scripts/lib/env.sh"

log() { printf '\n==> %s\n' "$(msg "$@")"; }

case "$STAGE" in check|check-egress|bootstrap|infra-plan|infra|platform|dashboard|all|output) ;; *) echo "Usage: $0 [check|check-egress|bootstrap|infra-plan|infra|platform|dashboard|all|output [--show-secrets]]" >&2; exit 2 ;; esac
show_secrets=false
if [[ $STAGE == output && $# == 1 && $1 == --show-secrets ]]; then
  show_secrets=true
  shift
fi
for a in "$@"; do
  [[ $STAGE == platform && $a == -replace=?* ]] || { msg 'Only platform accepts -replace=<address>; only output accepts --show-secrets.' '参数错误。只有 platform 接受 -replace=<资源地址>，只有 output 接受 --show-secrets。' >&2; exit 2; }
done

# ---- 只读：打印访问信息 ----
# 部署完成后随时可运行：读取 platform/infra 的 Terraform 输出（API 地址、API key、SDK 环境变量、kubeconfig 命令）。
show_outputs() {
  local rg api cluster url mode
  rg="$(backend_value resource_group_name)"
  # 白名单也保护尚未升级、输出还未标记 sensitive 的旧 state。
  api=$("$TF" -chdir="$ROOT/terraform/platform" output -raw api_url)
  cluster=$("$TF" -chdir="$ROOT/terraform/infra" output -raw cluster_name)
  log 'Connection details' '访问信息'
  echo "API: $api"
  printf '  az aks get-credentials -g %q -n %q\n  kubelogin convert-kubeconfig -l azurecli\n' "$rg" "$cluster"
  echo '  eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"'
  if [[ $show_secrets == true ]]; then
    msg 'Sensitive output. Do not share this terminal or save its logs.' '以下为敏感输出，请勿分享终端或保存日志。' >&2
    "$TF" -chdir="$ROOT/terraform/platform" output -raw sdk_env
    echo
  fi
  if url="$("$TF" -chdir="$ROOT/terraform/dashboard" output -raw dashboard_url 2>/dev/null)"; then
    echo "Dashboard: $url"
    mode=$("$TF" -chdir="$ROOT/terraform/dashboard" output -raw dashboard_auth_mode 2>/dev/null || true)
    if [[ $mode == entra ]]; then
      msg 'Dashboard: sign in with Microsoft Entra.' 'Dashboard：使用 Microsoft Entra 登录。'
    elif [[ $show_secrets == true ]]; then
      msg 'Dashboard token:' 'Dashboard 登录 token：'
      "$TF" -chdir="$ROOT/terraform/dashboard" output -raw dashboard_token
      echo
    fi
  else
    msg 'Dashboard URL unavailable. Check the dashboard deployment and state access.' '未取得 Dashboard 地址，请检查部署和 state 访问权限。'
  fi
  msg 'To reveal credentials in a private terminal: scripts/deploy.sh output --show-secrets' '仅在可信终端查看凭据：scripts/deploy.sh output --show-secrets'
}

if [ "$STAGE" = output ]; then
  command -v "$TF" >/dev/null || { msg "Missing command: $TF" "缺少命令：$TF" >&2; exit 1; }
  az account show >/dev/null 2>&1 || { msg 'Run az login first.' '请先 az login。' >&2; exit 1; }
  [ -f "$ROOT/terraform/backend.hcl" ] || { msg 'Missing terraform/backend.hcl. Run bootstrap first.' '缺少 terraform/backend.hcl，请先执行 bootstrap。' >&2; exit 1; }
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
  command -v "$c" >/dev/null || err "Missing command: $c" "缺少命令：$c"
done
report_env "$(msg 'Tools' '工具检查')"
az account show >/dev/null 2>&1 || { msg 'Run az login first.' '请先 az login。' >&2; exit 1; }

load_env
validate_env
check_no_tfvars
log "Checking Azure configuration: $AZURE_LOCATION ($STAGE)" "在线检查 Azure 配置：$AZURE_LOCATION（$STAGE）"
validate_azure "$STAGE"
export_tf_vars
msg "Checks passed: $RESOURCE_GROUP in $AZURE_LOCATION, ${ORCH_POOL_MIN_COUNT}–${ORCH_POOL_MAX_COUNT} × $ORCH_POOL_VM_SIZE sandbox nodes" "配置检查通过：资源组 $RESOURCE_GROUP，区域 $AZURE_LOCATION，沙箱节点 ${ORCH_POOL_MIN_COUNT}–${ORCH_POOL_MAX_COUNT} × $ORCH_POOL_VM_SIZE"
[ "$STAGE" = check ] && exit 0
if [[ $STAGE != infra-plan ]]; then
  msg 'This operation may incur Azure charges. See docs/cost.md.' '此操作可能产生 Azure 费用，详见 docs/zh/cost.md。'
fi

# ---- 各阶段 ----
need_backend() {
  [ -f "$ROOT/terraform/backend.hcl" ] || { msg "Missing terraform/backend.hcl. Run $0 bootstrap first." "缺少 terraform/backend.hcl，请先执行 $0 bootstrap" >&2; exit 1; }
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
    [ "$i" = 1 ] && msg 'Waiting for state storage permissions (usually 1–10 minutes)...' '等待 state 存储账号的 Blob 数据权限生效（通常需要 1–10 分钟）...'
    sleep 10
  done
  msg 'State storage unavailable after 10 minutes. Check Storage Blob Data Contributor and endpoint connectivity.' '10 分钟后仍无法访问 state。请检查 Storage Blob Data Contributor 角色和网络连通性。' >&2
  exit 1
}

bootstrap() {
  log "bootstrap: resource group $RESOURCE_GROUP and state storage" "bootstrap：创建资源组 $RESOURCE_GROUP 与 Terraform state 存储账号"
  "$TF" -chdir="$ROOT/terraform/bootstrap" init -input=false
  "$TF" -chdir="$ROOT/terraform/bootstrap" apply -input=false -auto-approve
  "$TF" -chdir="$ROOT/terraform/bootstrap" output -raw backend_config > "$ROOT/terraform/backend.hcl"
  msg 'Wrote terraform/backend.hcl' '已写入 terraform/backend.hcl'
}

infra() (
  need_backend
  log "infra: reviewing network, AKS, Redis, Blob and DNS changes in $RESOURCE_GROUP" "infra：检查 $RESOURCE_GROUP 的网络、AKS 节点池、Redis、Blob、DNS 变更"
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
      msg 'Maintenance needs confirmation. Follow docs/operations.md and run scripts/deploy.sh infra in a terminal.' '维护操作禁止自动执行。按 docs/zh/operations.md 完成准备后在终端单独执行 scripts/deploy.sh infra。' >&2
      exit 1
    fi
    read -r -p "$(msg "Review the maintenance and rollback plan. Type aks-$NAME_PREFIX to proceed: " "核对维护条件与回退方案后输入 aks-$NAME_PREFIX 确认：")" answer
    [[ $answer == "aks-$NAME_PREFIX" ]] || exit 1
  fi
  if [[ $STAGE == infra-plan ]]; then return 0; fi
  "$TF" -chdir="$ROOT/terraform/infra" apply -input=false "$plan"

  local ns
  ns="$("$TF" -chdir="$ROOT/terraform/infra" output -json dns_name_servers)"
  if [ "$ns" != "[]" ]; then
    log "Delegate your DNS zone to $ns before certificate issuance." "请在域名注册商处把 NS 委派到：$ns（委派生效前证书会一直 pending）"
  fi
)

platform() {
  need_backend
  log 'platform: Envoy Gateway, optional cert-manager and E2B (including the first base build)' 'platform：Envoy Gateway、可选的 cert-manager、E2B chart（首次含 base 模板构建）'
  local sa
  sa="$(backend_value storage_account_name)"
  tf_init platform
  "$TF" -chdir="$ROOT/terraform/platform" apply -input=false -auto-approve \
    -var="state_storage_account_name=$sa" ${REPLACE[@]+"${REPLACE[@]}"}

  log 'Platform deployed' 'platform 部署完成'
}

dashboard() {
  need_backend
  log 'dashboard: building in ACR and deploying to Azure Container Apps' 'dashboard：ACR 构建镜像并部署到 Azure Container Apps'
  local sa
  sa="$(backend_value storage_account_name)"
  tf_init dashboard
  if [[ $DASHBOARD_AUTH_MODE == token ]]; then
    local current
    current=$("$TF" -chdir="$ROOT/terraform/dashboard" output -raw dashboard_auth_mode 2>/dev/null || true)
    if [[ $current == entra ]]; then
      local answer
      msg 'This switch deletes the managed Entra registration and restores shared-token access.' '此切换会删除托管的 Entra 注册并恢复共享令牌访问。' >&2
      [[ $STAGE == dashboard && -t 0 ]] || exit 1
      read -r -p "$(msg "Type $RESOURCE_GROUP to confirm: " "输入 $RESOURCE_GROUP 确认：")" answer
      [[ $answer == "$RESOURCE_GROUP" ]] || exit 1
    fi
  fi
  "$TF" -chdir="$ROOT/terraform/dashboard" apply -input=false -auto-approve \
    -var="state_storage_account_name=$sa"
}

done_msg() {
  log 'Deployment complete' '部署完成'
  show_outputs
}

case "$STAGE" in
  bootstrap) bootstrap ;;
  infra-plan|infra) infra ;;
  # Bash disables errexit inside a function used as an && condition.
  platform)
    platform
    done_msg
    ;;
  dashboard)
    dashboard
    done_msg
    ;;
  all)
    [ -f "$ROOT/terraform/backend.hcl" ] || bootstrap
    infra
    platform
    dashboard
    done_msg
    ;;
esac
