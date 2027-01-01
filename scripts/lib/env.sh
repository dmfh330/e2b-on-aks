# shellcheck shell=bash
# 部署配置的唯一来源：仓库根目录的 .env（模板见 .env.example）。
# 本文件由 scripts/deploy.sh、scripts/destroy.sh source，提供：
#   load_env            读取 .env（环境变量中已设置的同名变量优先）
#   validate_env        离线检查：变量是否都已配置、格式与取值是否合法
#   validate_azure      在线检查：订阅、区域、资源提供程序、VM 规格与配额、AKS 版本、资源组、私有终结点等
#   export_tf_vars      把 .env 中的配置转换为 Terraform 的 TF_VAR_* 环境变量
#   backend_value / tf_init  读取 backend.hcl 字段、用远程 state 初始化根模块
# 任何一项不合格都会列出全部问题并退出，提示用户先修改 .env 再重新运行。

# .env 中必须出现的全部变量（可以为空的变量也必须写出来，表示用户已确认使用默认行为）。
ENV_KEYS=(
  AZURE_SUBSCRIPTION_ID AZURE_LOCATION RESOURCE_GROUP NAME_PREFIX
  DOMAIN ACME_EMAIL ACME_SERVER
  KUBERNETES_VERSION AKS_SKU_TIER AKS_CILIUM_ENABLED AKS_AVAILABILITY_ZONES API_SERVER_AUTHORIZED_IP_RANGES ADMIN_GROUP_OBJECT_IDS
  SYSTEM_POOL_VM_SIZE SYSTEM_POOL_MIN_COUNT SYSTEM_POOL_MAX_COUNT
  ORCH_POOL_VM_SIZE ORCH_POOL_MIN_COUNT ORCH_POOL_MAX_COUNT ORCH_POOL_ROTATION_ENABLED
  ORCH_AUTOSCALE_ENABLED ORCH_AUTOSCALE_HEADROOM_GIB ORCH_AUTOSCALE_SCALE_DOWN_DELAY_MINUTES ORCH_AUTOSCALE_DRAIN_TIMEOUT_MINUTES
  BUILD_POOL_VM_SIZE BUILD_POOL_MIN_COUNT BUILD_POOL_MAX_COUNT BUILD_POOL_AUTO_STOP_MINUTES SANDBOX_HUGEPAGES TEAM_CONCURRENT_SANDBOXES
  VNET_CIDR SUBNET_SYSTEM_CIDR SUBNET_SANDBOX_CIDR SUBNET_PRIVATE_ENDPOINT_CIDR SUBNET_DASHBOARD_CIDR
  POD_CIDR SERVICE_CIDR DNS_SERVICE_IP
  AKS_OUTBOUND_TYPE AKS_LB_OUTBOUND_PORTS EGRESS_MIGRATION DASHBOARD_POSTGRES_MODE
  REDIS_SKU REDIS_HIGH_AVAILABILITY REDIS_LOCATION STORAGE_REPLICATION STORAGE_PUBLIC_NETWORK_ACCESS
  STATE_PE_SUBNET_ID STATE_PE_LOCATION STATE_PE_DNS_ZONE_ID
  PG_CONNECTION POSTGRES_SERVER_ID
  DASHBOARD_TOKEN DASHBOARD_ALLOWED_IP_RANGES DASHBOARD_MIN_REPLICAS
  DASHBOARD_AUTH_MODE DASHBOARD_ENTRA_ROLES DASHBOARD_BUILD_CONTROL
  ALERT_EMAIL OPS_ALERT_WEBHOOK_URL EXTRA_TAGS E2B_VALUES
)

# 必须为非空的变量。
ENV_REQUIRED=(
  AZURE_SUBSCRIPTION_ID AZURE_LOCATION RESOURCE_GROUP NAME_PREFIX ACME_SERVER KUBERNETES_VERSION AKS_SKU_TIER
  SYSTEM_POOL_VM_SIZE SYSTEM_POOL_MIN_COUNT SYSTEM_POOL_MAX_COUNT
  ORCH_POOL_VM_SIZE ORCH_POOL_MIN_COUNT ORCH_POOL_MAX_COUNT
  ORCH_AUTOSCALE_ENABLED ORCH_AUTOSCALE_HEADROOM_GIB ORCH_AUTOSCALE_SCALE_DOWN_DELAY_MINUTES ORCH_AUTOSCALE_DRAIN_TIMEOUT_MINUTES
  BUILD_POOL_VM_SIZE BUILD_POOL_MIN_COUNT BUILD_POOL_MAX_COUNT BUILD_POOL_AUTO_STOP_MINUTES SANDBOX_HUGEPAGES TEAM_CONCURRENT_SANDBOXES
  VNET_CIDR SUBNET_SYSTEM_CIDR SUBNET_SANDBOX_CIDR SUBNET_PRIVATE_ENDPOINT_CIDR SUBNET_DASHBOARD_CIDR
  POD_CIDR SERVICE_CIDR DNS_SERVICE_IP
  REDIS_SKU REDIS_HIGH_AVAILABILITY STORAGE_REPLICATION STORAGE_PUBLIC_NETWORK_ACCESS PG_CONNECTION
)

# 读取 terraform/backend.hcl（bootstrap 的输出）中的字段，例如 backend_value storage_account_name。
backend_value() { sed -n "s/^$1 *= *\"\(.*\)\"/\1/p" "$ROOT/terraform/backend.hcl"; }

# 用远程 state 初始化根模块 terraform/<模块>（state key 为 <模块>.tfstate），其余参数原样传给 terraform init。
tf_init() {
  local module="$1"
  shift
  "$TF" -chdir="$ROOT/terraform/$module" init -input=false -reconfigure \
    -backend-config="$ROOT/terraform/backend.hcl" -backend-config="key=$module.tfstate" "$@"
}

ENV_ERRORS=()
ENV_WARNINGS=()
# CLI language is a caller preference, independent of deployment settings.
msg() {
  if [[ ${E2B_LANG:-en} == zh* ]]; then printf '%s\n' "${2-$1}"; else printf '%s\n' "$1"; fi
}
err() { ENV_ERRORS+=("$(msg "$@")"); }
warn() { ENV_WARNINGS+=("$(msg "$@")"); }

# 打印收集到的问题；有错误时退出。
report_env() {
  local title="$1" i
  if [ ${#ENV_WARNINGS[@]} -gt 0 ]; then
    msg "[$title] Warnings:" "[$title] 警告：" >&2
    for i in "${ENV_WARNINGS[@]}"; do echo "  - $i" >&2; done
  fi
  if [ ${#ENV_ERRORS[@]} -gt 0 ]; then
    msg "[$title] ${#ENV_ERRORS[@]} error(s). Deployment has not started:" "[$title] 发现 ${#ENV_ERRORS[@]} 个问题，部署未开始：" >&2
    for i in "${ENV_ERRORS[@]}"; do echo "  ✗ $i" >&2; done
    echo >&2
    msg 'Check prerequisites and .env against .env.example before retrying.' '请核对前置条件和 .env（各变量的说明与默认值见 .env.example），然后重新运行。' >&2
    exit 1
  fi
  ENV_WARNINGS=()
}

load_env() {
  if [ ! -f "$ROOT/.env" ]; then
    msg 'Missing .env. Run cp .env.example .env and fill in the required values.' '缺少配置文件 .env。请先执行 cp .env.example .env 并按说明填写，然后重新运行。' >&2
    exit 1
  fi
  # 记录已在环境变量中设置的值，source .env 后恢复，使环境变量优先。
  local k saved=()
  for k in "${ENV_KEYS[@]}"; do
    if [ -n "${!k+x}" ]; then saved+=("$k=${!k}"); fi
  done
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/.env"
  set +a
  # 兼容旧 .env，不自动切换出口或启用节点池轮换。
  AKS_CILIUM_ENABLED=${AKS_CILIUM_ENABLED-false}
  export AKS_AVAILABILITY_ZONES=${AKS_AVAILABILITY_ZONES-}
  AKS_OUTBOUND_TYPE=${AKS_OUTBOUND_TYPE-userAssignedNATGateway}
  AKS_LB_OUTBOUND_PORTS=${AKS_LB_OUTBOUND_PORTS-4096}
  EGRESS_MIGRATION=${EGRESS_MIGRATION-false}
  ORCH_POOL_ROTATION_ENABLED=${ORCH_POOL_ROTATION_ENABLED-false}
  DASHBOARD_POSTGRES_MODE=${DASHBOARD_POSTGRES_MODE-nat}
  DASHBOARD_MIN_REPLICAS=${DASHBOARD_MIN_REPLICAS-0}
  export DASHBOARD_AUTH_MODE=${DASHBOARD_AUTH_MODE-token}
  export DASHBOARD_ENTRA_ROLES=${DASHBOARD_ENTRA_ROLES-}
  DASHBOARD_BUILD_CONTROL=${DASHBOARD_BUILD_CONTROL-false}
  OPS_ALERT_WEBHOOK_URL=${OPS_ALERT_WEBHOOK_URL-}
  BUILD_POOL_AUTO_STOP_MINUTES=${BUILD_POOL_AUTO_STOP_MINUTES-0}
  POSTGRES_SERVER_ID=${POSTGRES_SERVER_ID-}
  ALERT_EMAIL=${ALERT_EMAIL-}
  for k in "${saved[@]}"; do export "${k%%=*}=${k#*=}"; done
}

is_uuid() { [[ "$1" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; }
is_int() { [[ "$1" =~ ^[0-9]+$ ]]; }
is_bool() { [[ "$1" == true || "$1" == false ]]; }
# 逗号分隔的列表（去掉空白）。
split_list() { tr ',' '\n' <<<"$1" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | sed '/^$/d'; }
# 转成 HCL 列表：["a","b"]
hcl_list() {
  local out="" x
  while IFS= read -r x; do out+="${out:+,}\"$x\""; done < <(split_list "$1")
  echo "[$out]"
}

validate_env() {
  local k
  for k in "${ENV_KEYS[@]}"; do
    if [ -z "${!k+x}" ]; then
      err "Missing $k in .env. Add it from .env.example, even if the value is empty." "$k 未配置：.env 中缺少这一项，请参考 .env.example 添加。"
    fi
  done
  for k in "${ENV_REQUIRED[@]}"; do
    if [ -n "${!k+x}" ] && [ -z "${!k}" ]; then err "$k is required" "$k 不能为空"; fi
  done
  for k in "${ENV_KEYS[@]}"; do
    if [[ "${!k:-}" == *"<"*">"* ]]; then err "$k still contains a placeholder" "$k 仍是示例占位值，请替换为实际值"; fi
  done
  # 缺项时后续检查没有意义，先报告。
  report_env .env

  is_uuid "$AZURE_SUBSCRIPTION_ID" || err 'AZURE_SUBSCRIPTION_ID must be a GUID' 'AZURE_SUBSCRIPTION_ID 必须是订阅 ID（GUID）'
  [[ "$AZURE_LOCATION" =~ ^[a-z0-9]+$ ]] || err 'Use a region name such as eastus2 for AZURE_LOCATION' 'AZURE_LOCATION 必须是区域的短名称（例如 eastus2）'
  [ -z "$REDIS_LOCATION" ] || [[ "$REDIS_LOCATION" =~ ^[a-z0-9]+$ ]] || err 'Use a region name or leave REDIS_LOCATION empty' 'REDIS_LOCATION 必须为空或区域短名称'

  if ! [[ "$RESOURCE_GROUP" =~ ^[-A-Za-z0-9_.()]{1,80}$ ]] || [[ "$RESOURCE_GROUP" == *. ]]; then
    err 'RESOURCE_GROUP: use 1–80 letters, digits or -_.() with no trailing period' 'RESOURCE_GROUP 只能包含字母、数字、-_.()，长度 1-80，且不能以 . 结尾'
  fi
  [[ "$NAME_PREFIX" =~ ^[a-z][a-z0-9]{2,11}$ ]] || err 'NAME_PREFIX: 3–12 lowercase letters or digits, starting with a letter' 'NAME_PREFIX 必须是 3-12 个小写字母或数字并以字母开头'

  if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^([a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]; then
    err 'Use a lowercase DOMAIN such as e2b.example.com or leave it empty' 'DOMAIN 必须为空或小写域名（例如 e2b.example.com）'
  fi
  if [ -n "$ACME_EMAIL" ] && ! [[ "$ACME_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
    err 'ACME_EMAIL must be empty or a valid email address' 'ACME_EMAIL 必须为空或合法邮箱'
  fi
  if [ -n "$ALERT_EMAIL" ] && ! [[ "$ALERT_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
    err 'ALERT_EMAIL must be empty or a valid email address' 'ALERT_EMAIL 必须为空（不创建告警）或合法邮箱'
  fi
  [[ "$ACME_SERVER" =~ ^https://[^[:space:]]+$ ]] || err 'ACME_SERVER must be an HTTPS directory URL' 'ACME_SERVER 必须是 https:// 开头的 ACME 目录地址'
  [[ "$KUBERNETES_VERSION" =~ ^[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || err 'Use a KUBERNETES_VERSION such as 1.37' 'KUBERNETES_VERSION 必须形如 1.37'

  local x
  while IFS= read -r x; do
    is_uuid "$x" || err 'ADMIN_GROUP_OBJECT_IDS must contain Entra group GUIDs' 'ADMIN_GROUP_OBJECT_IDS 必须填写 Entra 组 object ID（GUID）'
  done < <(split_list "$ADMIN_GROUP_OBJECT_IDS")

  local pool vm min max
  for pool in SYSTEM ORCH BUILD; do
    vm="${pool}_POOL_VM_SIZE"; min="${pool}_POOL_MIN_COUNT"; max="${pool}_POOL_MAX_COUNT"
    [[ "${!vm}" =~ ^Standard_[A-Za-z0-9_]+$ ]] || err "$vm must be a VM size such as Standard_D8ds_v6" "$vm 必须是 VM 规格名（例如 Standard_D8ds_v6）"
    if ! is_int "${!min}" || ! is_int "${!max}"; then
      err "$min and $max must be non-negative integers" "$min、$max 必须是非负整数"
    elif [ "${!min}" -gt "${!max}" ]; then
      err "$min must not exceed $max" "$min（${!min}）不能大于 $max（${!max}）"
    elif [ "${!max}" -lt 1 ]; then
      err "$max must be at least 1" "$max 至少为 1"
    fi
  done
  if is_int "$SYSTEM_POOL_MIN_COUNT" && [ "$SYSTEM_POOL_MIN_COUNT" -lt 1 ]; then err 'SYSTEM_POOL_MIN_COUNT must be at least 1' 'SYSTEM_POOL_MIN_COUNT 至少为 1'; fi
  if is_int "$ORCH_POOL_MIN_COUNT" && [ "$ORCH_POOL_MIN_COUNT" -lt 2 ]; then err 'ORCH_POOL_MIN_COUNT must be at least 2 for multi-node sandboxes' 'ORCH_POOL_MIN_COUNT 至少为 2：本方案要求沙箱多节点运行'; fi
  for k in ORCH_AUTOSCALE_ENABLED AKS_CILIUM_ENABLED ORCH_POOL_ROTATION_ENABLED EGRESS_MIGRATION REDIS_HIGH_AVAILABILITY STORAGE_PUBLIC_NETWORK_ACCESS DASHBOARD_BUILD_CONTROL; do
    is_bool "${!k}" || err "$k must be true or false" "$k 必须是 true 或 false"
  done
  for k in ORCH_AUTOSCALE_HEADROOM_GIB ORCH_AUTOSCALE_SCALE_DOWN_DELAY_MINUTES ORCH_AUTOSCALE_DRAIN_TIMEOUT_MINUTES; do
    if ! is_int "${!k}" || [ "${!k}" -lt 1 ]; then err "$k must be a positive integer" "$k 必须是不小于 1 的整数"; fi
  done
  if is_int "$BUILD_POOL_MIN_COUNT" && [ "$BUILD_POOL_MIN_COUNT" -lt 1 ]; then err 'BUILD_POOL_MIN_COUNT must be at least 1 to build base' 'BUILD_POOL_MIN_COUNT 至少为 1：首次部署要构建 base 模板'; fi
  if ! is_int "$BUILD_POOL_AUTO_STOP_MINUTES" || { [ "$BUILD_POOL_AUTO_STOP_MINUTES" -ne 0 ] && [ "$BUILD_POOL_AUTO_STOP_MINUTES" -lt 15 ]; }; then
    err 'BUILD_POOL_AUTO_STOP_MINUTES must be 0 or an integer of at least 15' 'BUILD_POOL_AUTO_STOP_MINUTES 必须为 0 或不小于 15 的整数'
  fi

  [[ "$AKS_SKU_TIER" =~ ^(Free|Standard|Premium)$ ]] || err 'AKS_SKU_TIER must be Free, Standard or Premium' 'AKS_SKU_TIER 必须是 Free、Standard 或 Premium'
  [[ "$AKS_OUTBOUND_TYPE" =~ ^(userAssignedNATGateway|loadBalancer)$ ]] || err 'AKS_OUTBOUND_TYPE must be userAssignedNATGateway or loadBalancer' 'AKS_OUTBOUND_TYPE 只能是 userAssignedNATGateway 或 loadBalancer'
  [[ "$DASHBOARD_POSTGRES_MODE" =~ ^(nat|private|disabled)$ ]] || err 'DASHBOARD_POSTGRES_MODE must be nat, private or disabled' 'DASHBOARD_POSTGRES_MODE 只能是 nat、private 或 disabled'
  if [[ ! $AKS_LB_OUTBOUND_PORTS =~ ^(0|[1-9][0-9]{0,4})$ ]] || (( AKS_LB_OUTBOUND_PORTS > 64000 || AKS_LB_OUTBOUND_PORTS % 8 != 0 )); then
    err 'AKS_LB_OUTBOUND_PORTS must be a multiple of 8 between 0 and 64000' 'AKS_LB_OUTBOUND_PORTS 必须是 0 到 64000 之间的 8 的倍数'
  elif [[ $AKS_OUTBOUND_TYPE == loadBalancer ]] && is_int "$SYSTEM_POOL_MAX_COUNT" && is_int "$ORCH_POOL_MAX_COUNT" && is_int "$BUILD_POOL_MAX_COUNT"; then
    local peak=$((10#$SYSTEM_POOL_MAX_COUNT + (33 * 10#$SYSTEM_POOL_MAX_COUNT + 99) / 100 + 10#$ORCH_POOL_MAX_COUNT + 10#$BUILD_POOL_MAX_COUNT + 2))
    if (( peak * AKS_LB_OUTBOUND_PORTS > 64000 )); then err "Insufficient SNAT ports for $peak nodes including surge; reduce AKS_LB_OUTBOUND_PORTS or keep NAT" "单个 LB 出口 IP 无法为 $peak 台节点（含升级余量）分配足够的 SNAT 端口，请降低 AKS_LB_OUTBOUND_PORTS 或保留 NAT"; fi
  fi
  if [[ $EGRESS_MIGRATION == true ]]; then
    warn 'Migration active: both IPs and NAT Gateway remain billable. Follow docs/operations.md.' '出口迁移窗口：两套出口 IP 和 NAT Gateway 仍会计费，验收后按 docs/zh/operations.md 收尾'
  elif [[ $AKS_OUTBOUND_TYPE == loadBalancer && $DASHBOARD_POSTGRES_MODE == nat ]]; then
    err 'AKS egress excludes the Dashboard. Set DASHBOARD_POSTGRES_MODE to private or disabled before retiring NAT.' 'AKS 的 LB 不覆盖 Dashboard 子网。移除 NAT 前请确认 PostgreSQL 私网可达并设 DASHBOARD_POSTGRES_MODE=private，或设为 disabled 关闭 Database 直连'
  fi
  [[ "$STORAGE_REPLICATION" =~ ^(LRS|ZRS|GRS|GZRS)$ ]] || err 'STORAGE_REPLICATION must be LRS, ZRS, GRS or GZRS' 'STORAGE_REPLICATION 必须是 LRS、ZRS、GRS 或 GZRS'
  if ! is_int "$SANDBOX_HUGEPAGES" || [ "$SANDBOX_HUGEPAGES" -lt 512 ]; then
    err 'SANDBOX_HUGEPAGES must be an integer of at least 512 (1 GiB)' 'SANDBOX_HUGEPAGES 必须是不小于 512（1 GiB）的整数'
  fi
  if ! is_int "$TEAM_CONCURRENT_SANDBOXES" || [ "$TEAM_CONCURRENT_SANDBOXES" -lt 1 ]; then
    err 'TEAM_CONCURRENT_SANDBOXES must be a positive integer' 'TEAM_CONCURRENT_SANDBOXES 必须是不小于 1 的整数'
  elif is_int "$SANDBOX_HUGEPAGES" && is_int "$ORCH_POOL_MAX_COUNT"; then
    # 按 base 模板的 512 MiB 沙箱估算沙箱节点池扩到 MAX_COUNT 后的容量；更大的模板容量更小。
    local capacity=$((ORCH_POOL_MAX_COUNT * SANDBOX_HUGEPAGES * 2 / 512))
    if [ "$TEAM_CONCURRENT_SANDBOXES" -gt "$capacity" ]; then
      warn "TEAM_CONCURRENT_SANDBOXES exceeds estimated capacity ($capacity sandboxes at 512 MiB)" "TEAM_CONCURRENT_SANDBOXES 超过最大池约 $capacity 个 512 MiB 沙箱的容量，超出部分可能创建失败"
    fi
  fi
  [[ "$REDIS_SKU" =~ ^[A-Za-z]+_[A-Za-z0-9]+$ ]] || err 'Use an Azure Managed Redis SKU such as Balanced_B1' 'REDIS_SKU 必须是 Azure Managed Redis SKU（例如 Balanced_B1）'

  # state 私有终结点：三项要么都为空，要么都填写。
  local pe_set=0
  [ -n "$STATE_PE_SUBNET_ID" ] && pe_set=$((pe_set + 1))
  [ -n "$STATE_PE_LOCATION" ] && pe_set=$((pe_set + 1))
  [ -n "$STATE_PE_DNS_ZONE_ID" ] && pe_set=$((pe_set + 1))
  if [ "$pe_set" -ne 0 ] && [ "$pe_set" -ne 3 ]; then
    err 'Set all three STATE_PE_* values or leave all empty' 'STATE_PE_SUBNET_ID、STATE_PE_LOCATION、STATE_PE_DNS_ZONE_ID 必须同时为空或同时填写'
  elif [ "$pe_set" -eq 3 ]; then
    [[ "$STATE_PE_SUBNET_ID" =~ ^/subscriptions/[^/]+/resourceGroups/[^/]+/providers/Microsoft.Network/virtualNetworks/[^/]+/subnets/[^/]+$ ]] ||
      err 'STATE_PE_SUBNET_ID must be a full subnet resource ID' 'STATE_PE_SUBNET_ID 必须是子网的完整资源 ID'
    [[ "$STATE_PE_DNS_ZONE_ID" =~ ^/subscriptions/[^/]+/resourceGroups/[^/]+/providers/Microsoft.Network/privateDnsZones/privatelink\.blob\.core\.windows\.net$ ]] ||
      err 'STATE_PE_DNS_ZONE_ID must identify a privatelink.blob.core.windows.net zone' 'STATE_PE_DNS_ZONE_ID 必须是 privatelink.blob.core.windows.net 私有 DNS 区域的完整资源 ID'
    [[ "$STATE_PE_LOCATION" =~ ^[a-z0-9]+$ ]] || err 'Set STATE_PE_LOCATION to the subnet region' 'STATE_PE_LOCATION 必须是区域短名称（与该子网所在 VNet 的区域一致）'
  fi

  # PostgreSQL 连接串（与 platform 变量的校验规则一致）。
  if ! [[ "$PG_CONNECTION" =~ ^postgres(ql)?://[^@/]+@[^/]+/[^?]+ ]]; then
    err 'PG_CONNECTION must be a PostgreSQL URL with an encoded password, host and database' 'PG_CONNECTION 必须是含账号、主机名和数据库名的 PostgreSQL URL（密码中的特殊字符需 URL 编码）'
  elif [[ "$PG_CONNECTION" != *sslmode=* ]]; then
    warn 'Consider adding sslmode=verify-full to PG_CONNECTION' 'PG_CONNECTION 未指定 sslmode，建议加上 sslmode=verify-full'
  fi

  # Dashboard（terraform/dashboard）。
  [[ "$DASHBOARD_MIN_REPLICAS" =~ ^[01]$ ]] || err 'DASHBOARD_MIN_REPLICAS must be 0 or 1' 'DASHBOARD_MIN_REPLICAS 必须是 0 或 1'
  if [ -n "$DASHBOARD_TOKEN" ] && ! [[ "$DASHBOARD_TOKEN" =~ ^[!-~]{16,}$ ]]; then
    err 'DASHBOARD_TOKEN must be empty or at least 16 visible ASCII characters' 'DASHBOARD_TOKEN 必须为空（自动生成）或至少 16 个可见 ASCII 字符（不含空白）'
  fi
  if [[ $DASHBOARD_AUTH_MODE == entra ]]; then
    [[ -z $DASHBOARD_TOKEN ]] || err 'Leave DASHBOARD_TOKEN empty in Entra mode' 'Entra 模式下 DASHBOARD_TOKEN 必须为空'
  elif [[ $DASHBOARD_AUTH_MODE != token || -n $DASHBOARD_ENTRA_ROLES ]]; then
    err 'Use DASHBOARD_AUTH_MODE=entra with roles or token with empty DASHBOARD_ENTRA_ROLES' '使用 entra 并分配角色，或使用 token 且将 DASHBOARD_ENTRA_ROLES 留空'
  fi
  if [[ $DASHBOARD_BUILD_CONTROL == true && ( $DASHBOARD_AUTH_MODE != entra || $BUILD_POOL_AUTO_STOP_MINUTES == 0 ) ]]; then
    err 'DASHBOARD_BUILD_CONTROL requires Entra and BUILD_POOL_AUTO_STOP_MINUTES >= 15' 'DASHBOARD_BUILD_CONTROL 需要 Entra 和至少 15 分钟的自动停池配置'
  fi
  if [[ -n $OPS_ALERT_WEBHOOK_URL && ! $OPS_ALERT_WEBHOOK_URL =~ ^https://[^[:space:]#]+$ ]]; then
    err 'OPS_ALERT_WEBHOOK_URL must be an HTTPS URL' 'OPS_ALERT_WEBHOOK_URL 必须是 HTTPS 地址'
  fi

  # CIDR、JSON 的检查交给 python3 标准库。
  local py_out
  if ! py_out="$(python3 -I - <<'PY'
import ipaddress, json, os, re, sys
e = os.environ
errs = []
def error(en, zh):
    errs.append(zh if e.get('E2B_LANG', '').startswith('zh') else en)

if e['DASHBOARD_AUTH_MODE'] == 'entra':
    try:
        roles = json.loads(e['DASHBOARD_ENTRA_ROLES'])
        if (not isinstance(roles, dict) or 'Administrator' not in roles.values()
                or any(not re.fullmatch(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}', k, re.I)
                       or v not in ('Viewer', 'Operator', 'Administrator') for k, v in roles.items())):
            raise ValueError
    except ValueError:
        error('DASHBOARD_ENTRA_ROLES needs a JSON GUID-to-role map including an Administrator',
              'DASHBOARD_ENTRA_ROLES 需要从 GUID 到角色的 JSON 对象，必须包含 Administrator')

if e['AKS_AVAILABILITY_ZONES']:
    zones = [z.strip() for z in e['AKS_AVAILABILITY_ZONES'].split(',')]
    if len(set(zones)) != len(zones) or len(zones) < 2 or not set(zones) <= {'1', '2', '3'}:
        error('AKS_AVAILABILITY_ZONES needs two or three distinct zones (1,2,3)', 'AKS_AVAILABILITY_ZONES 需填写 2–3 个不同的可用区（1,2,3）')
    for k in ('SYSTEM_POOL_MIN_COUNT', 'ORCH_POOL_MIN_COUNT'):
        if e[k].isdigit() and int(e[k]) < len(zones):
            error(f'{k} must cover all selected zones', f'{k} 不能小于选择的可用区数量')

def net(k):
    try:
        return ipaddress.IPv4Network(e[k], strict=True)
    except ValueError:
        error(f"{k} must be an IPv4 network in CIDR notation", f"{k} 不是合法的 IPv4 CIDR")
nets = {k: net(k) for k in ["VNET_CIDR", "SUBNET_SYSTEM_CIDR", "SUBNET_SANDBOX_CIDR", "SUBNET_PRIVATE_ENDPOINT_CIDR", "SUBNET_DASHBOARD_CIDR", "POD_CIDR", "SERVICE_CIDR"]}
if all(nets.values()):
    vnet = nets["VNET_CIDR"]
    subs = ["SUBNET_SYSTEM_CIDR", "SUBNET_SANDBOX_CIDR", "SUBNET_PRIVATE_ENDPOINT_CIDR", "SUBNET_DASHBOARD_CIDR"]
    for k in subs:
        if not nets[k].subnet_of(vnet):
            error(f"{k} must be within VNET_CIDR", f"{k}（{nets[k]}）必须在 VNET_CIDR（{vnet}）之内")
    if nets["SUBNET_DASHBOARD_CIDR"].prefixlen > 27:
        error('SUBNET_DASHBOARD_CIDR must be /27 or larger', 'SUBNET_DASHBOARD_CIDR 至少要 /27（Container Apps 环境的要求）')
    for i, a in enumerate(subs):
        for b in subs[i + 1:]:
            if nets[a].overlaps(nets[b]):
                error(f"{a} overlaps {b}", f"{a}（{nets[a]}）与 {b}（{nets[b]}）重叠")
    reserved = {"沙箱内部网段 10.11.0.0/16": ipaddress.ip_network("10.11.0.0/16"),
                "沙箱内部网段 10.12.0.0/16": ipaddress.ip_network("10.12.0.0/16")}
    for k in ["VNET_CIDR", "POD_CIDR", "SERVICE_CIDR"]:
        for name, r in reserved.items():
            if nets[k].overlaps(r):
                error(f"{k} overlaps sandbox network {r}", f"{k}（{nets[k]}）与{name}重叠")
    for a, b in [("VNET_CIDR", "POD_CIDR"), ("VNET_CIDR", "SERVICE_CIDR"), ("POD_CIDR", "SERVICE_CIDR")]:
        if nets[a].overlaps(nets[b]):
            error(f"{a} overlaps {b}", f"{a}（{nets[a]}）与 {b}（{nets[b]}）重叠")
    service = nets['SERVICE_CIDR']
    reserved_ips = {service.network_address, service.broadcast_address, service[1] if service.num_addresses > 1 else service[0]}
    try:
        dns = ipaddress.IPv4Address(e['DNS_SERVICE_IP'])
        if dns not in service or dns in reserved_ips:
            error('DNS_SERVICE_IP must be an available address in SERVICE_CIDR', 'DNS_SERVICE_IP 必须是 SERVICE_CIDR 中的可用地址')
        reserved_ips.add(dns)
    except ValueError:
        error('DNS_SERVICE_IP must be an IPv4 address', 'DNS_SERVICE_IP 必须是 IPv4 地址')
    try:
        values = json.loads(e['E2B_VALUES'] or '{}')
        fixed = values.get('fixedClusterIPs', {}) if isinstance(values, dict) else {}
        if not isinstance(fixed, dict):
            raise ValueError
        for i, key in enumerate(('vector', 'clickhouse', 'otelCollector'), 200):
            if key in fixed and not isinstance(fixed[key], str):
                raise ValueError
            ip = ipaddress.IPv4Address(fixed[key]) if key in fixed else service[i]
            if ip not in service or ip in reserved_ips:
                raise ValueError
            reserved_ips.add(ip)
    except (ValueError, IndexError):
        error('Check SERVICE_CIDR and fixedClusterIPs: offsets 200–202 or overrides must be usable, distinct and separate from DNS_SERVICE_IP',
              '请核对 SERVICE_CIDR 与 fixedClusterIPs：偏移 200–202 或手动地址须可用、互不重复且与 DNS_SERVICE_IP 不冲突')
for k in ["API_SERVER_AUTHORIZED_IP_RANGES", "DASHBOARD_ALLOWED_IP_RANGES"]:
    for x in [s.strip() for s in e[k].split(",") if s.strip()]:
        try:
            n = ipaddress.ip_network(x, strict=False)
            if n.version != 4 or n.is_private:
                error(f"{k} requires public IPv4 CIDRs", f"{k} 中的 {x} 必须是公网 IPv4 CIDR")
        except ValueError:
            error(f"Invalid CIDR in {k}", f"{k} 中的 {x} 不是合法的 CIDR")
for k in ["EXTRA_TAGS", "E2B_VALUES"]:
    if not e[k].strip():
        continue
    try:
        v = json.loads(e[k])
        if not isinstance(v, dict):
            raise ValueError("必须是 JSON 对象")
        if k == "EXTRA_TAGS" and not all(isinstance(t, str) for t in v.values()):
            raise ValueError("标签值必须都是字符串")
    except ValueError as x:
        error(f"{k} must be empty or a JSON object; tags need string values", f"{k} 必须为空或 JSON 对象：{x}")
print("\n".join(errs))
sys.exit(1 if errs else 0)
PY
)"; then
    [[ -n $py_out ]] || err 'Failed to validate network and JSON settings' '网络或 JSON 校验程序运行失败'
    while IFS= read -r x; do [ -n "$x" ] && err "$x"; done <<<"$py_out"
  fi

  report_env .env
}

# Online validation for stages which can actually provision nodes. Only query the target cluster.
check_aks_capacity() (
  local sub=$AZURE_SUBSCRIPTION_ID loc=$AZURE_LOCATION tmp out versions
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  echo '[]' >"$tmp/current.json"
  if [[ -n $1 ]]; then
    if ! az aks list -g "$RESOURCE_GROUP" --subscription "$sub" --only-show-errors -o json \
      --query "[?name=='aks-$NAME_PREFIX'].{power:powerState.code,pools:agentPoolProfiles[].{name:name,vmSize:vmSize,count:count,power:powerState.code}}" >"$tmp/current.json"; then
      msg 'Cannot determine current AKS node counts. Check AKS read access.' '无法读取 AKS 当前节点数，请检查集群读取权限。' >&2
      exit 1
    fi
  fi
  # Existing clusters upgrade separately. Terraform ignores their Kubernetes version.
  if grep -Eq '^[[:space:]]*\[[[:space:]]*\][[:space:]]*$' "$tmp/current.json"; then
    versions="$(az aks get-versions -l "$loc" --subscription "$sub" --query 'values[].version' -o tsv 2>/dev/null || true)"
    if [[ -n $versions ]] && ! grep -Fxq "$(cut -d. -f1-2 <<<"$KUBERNETES_VERSION")" <<<"$versions"; then
      err "KUBERNETES_VERSION=$KUBERNETES_VERSION unavailable in $loc: ${versions//$'\n'/ }" "KUBERNETES_VERSION=$KUBERNETES_VERSION 在 $loc 不可用，可选：${versions//$'\n'/ }"
    fi
  fi
  if az rest --method get -o json \
      --url "https://management.azure.com/subscriptions/$sub/providers/Microsoft.Compute/skus?api-version=2021-07-01&\$filter=location%20eq%20'$loc'" \
      >"$tmp/skus.json" 2>/dev/null &&
    az vm list-usage -l "$loc" --subscription "$sub" -o json >"$tmp/usage.json" 2>/dev/null; then
    if ! out=$(python3 -I "$ROOT/scripts/lib/aks_quota.py" "$tmp/skus.json" "$tmp/usage.json" "$tmp/current.json"); then
      err 'Could not interpret Azure SKU, usage or pool data.' '无法解析 Azure 机型、用量或节点池信息。'
    else
      while IFS=$'\t' read -r kind text; do
        case "$kind" in E) err "$text" ;; W) warn "$text" ;; esac
      done <<<"$out"
    fi
  else
    warn "Could not check VM sizes or quota in $loc." "无法查询 $loc 的 VM 规格或配额，跳过该项检查"
  fi
  report_env AKS
)

# 在线检查：需要 az login。只读，不修改任何 Azure 资源。
validate_azure() {
  local sub="$AZURE_SUBSCRIPTION_ID" loc="$AZURE_LOCATION" x state stage="${1:-check}"

  state="$(az account show -s "$sub" --query state -o tsv 2>/dev/null || true)"
  if [ -z "$state" ]; then
    err 'Cannot access AZURE_SUBSCRIPTION_ID. Check az login and the selected subscription.' '当前登录账号无法访问 AZURE_SUBSCRIPTION_ID，请检查订阅或重新 az login。'
    report_env Azure
  fi
  [ "$state" = "Enabled" ] || err "Subscription state: $state (expected Enabled)" "订阅状态是 $state，需要 Enabled"

  local locations
  # az account list-locations 不接受 --subscription（CLI 2.94.1），直接按订阅查询 ARM。
  if ! locations="$(az rest --method get -o tsv --query "value[?metadata.regionType=='Physical'].name" \
      --url "https://management.azure.com/subscriptions/$sub/locations?api-version=2022-12-01")"; then
    err 'Could not list Azure regions. See the Azure CLI error above.' '无法查询订阅的可用区域，请查看上方 Azure CLI 报错。'
    report_env Azure
  fi
  grep -qx "$loc" <<<"$locations" || err "AZURE_LOCATION=$loc is unavailable. Check az account list-locations." "AZURE_LOCATION=$loc 不是订阅中可用的区域（az account list-locations -o table）"
  if [ -n "$REDIS_LOCATION" ] && ! grep -qx "$REDIS_LOCATION" <<<"$locations"; then
    err "REDIS_LOCATION=$REDIS_LOCATION is unavailable" "REDIS_LOCATION=$REDIS_LOCATION 不是订阅中可用的区域"
  fi
  if [ -n "$STATE_PE_LOCATION" ] && ! grep -qx "$STATE_PE_LOCATION" <<<"$locations"; then
    err "STATE_PE_LOCATION=$STATE_PE_LOCATION is unavailable" "STATE_PE_LOCATION=$STATE_PE_LOCATION 不是订阅中可用的区域"
  fi
  report_env Azure

  # 资源提供程序必须已注册，否则创建资源时报 MissingSubscriptionRegistration。
  local rp
  for rp in Microsoft.ContainerService Microsoft.Compute Microsoft.Network Microsoft.Storage Microsoft.Cache Microsoft.ManagedIdentity \
    Microsoft.App Microsoft.OperationalInsights Microsoft.ContainerRegistry; do
    if ! state="$(az provider show -n "$rp" --subscription "$sub" --query registrationState -o tsv)"; then
      err "Could not query resource provider $rp. See the Azure CLI error above." "无法查询资源提供程序 $rp，请查看上方 Azure CLI 报错。"
      report_env Azure
    fi
    [ "$state" = "Registered" ] || err "Register $rp in the target subscription and wait for Registered (az provider register -n $rp)." "资源提供程序 $rp 未注册。在目标订阅中执行 az provider register -n $rp 并等待状态变为 Registered。"
  done

  # 统一资源组：已存在但不是本仓库的 bootstrap 创建的，bootstrap 会报 already exists；区域不同会导致重建。
  local rg_exists rg_loc='' bootstrap_state="$ROOT/terraform/bootstrap/terraform.tfstate"
  if ! rg_exists="$(az group exists -n "$RESOURCE_GROUP" --subscription "$sub")" ||
    { [ "$rg_exists" = true ] && ! rg_loc="$(az group show -n "$RESOURCE_GROUP" --subscription "$sub" --query location -o tsv)"; }; then
    err "Could not query RESOURCE_GROUP=$RESOURCE_GROUP. See the Azure CLI error above." "无法查询资源组 $RESOURCE_GROUP，请查看上方 Azure CLI 报错。"
    report_env Azure
  fi
  if [ -n "$rg_loc" ]; then
    if ! { [ -f "$bootstrap_state" ] && grep -q "\"name\": \"$RESOURCE_GROUP\"" "$bootstrap_state"; }; then
      err 'Existing RESOURCE_GROUP does not match local bootstrap state. Restore that state or choose a new group.' '资源组已存在，与本地 bootstrap state 不符。请恢复该 state 或选择新资源组。'
    elif [ "$rg_loc" != "$loc" ]; then
      err "Set AZURE_LOCATION back to $rg_loc to avoid recreating resources." "更改区域会重建资源，请把 AZURE_LOCATION 改回 $rg_loc。"
    fi
  fi
  if [ -f "$ROOT/terraform/backend.hcl" ]; then
    x="$(backend_value resource_group_name)"
    [ "$x" = "$RESOURCE_GROUP" ] ||
      err 'RESOURCE_GROUP must match terraform/backend.hcl. Restore the original value.' 'RESOURCE_GROUP 与 terraform/backend.hcl 不一致，请恢复原值。'
  fi

  # state 私有终结点引用的子网与 DNS 区域必须存在，且终结点区域与 VNet 一致。
  if [ -n "$STATE_PE_SUBNET_ID" ]; then
    local vnet_loc
    az network vnet subnet show --ids "$STATE_PE_SUBNET_ID" --query id -o tsv >/dev/null 2>&1 ||
      err 'Cannot access STATE_PE_SUBNET_ID' 'STATE_PE_SUBNET_ID 指向的子网不存在或无权访问'
    vnet_loc="$(az resource show --ids "${STATE_PE_SUBNET_ID%/subnets/*}" --query location -o tsv 2>/dev/null || true)"
    [ -z "$vnet_loc" ] || [ "$vnet_loc" = "$STATE_PE_LOCATION" ] ||
      err "STATE_PE_LOCATION must match the VNet location ($vnet_loc)" "STATE_PE_LOCATION 与子网所在 VNet 的区域（$vnet_loc）不一致"
    az network private-dns zone show --ids "$STATE_PE_DNS_ZONE_ID" --query id -o tsv >/dev/null 2>&1 ||
      err 'Cannot access STATE_PE_DNS_ZONE_ID' 'STATE_PE_DNS_ZONE_ID 指向的私有 DNS 区域不存在或无权访问'
  fi

  # PostgreSQL 主机名在部署机上能否解析（私有 DNS 可能只在集群 VNet 内可解析，因此只警告）。
  local pg_host
  pg_host="$(sed -E 's#^[a-z]+://[^@]*@([^:/?]+).*#\1#' <<<"$PG_CONNECTION")"
  getent hosts "$pg_host" >/dev/null 2>&1 ||
    warn 'The PostgreSQL host does not resolve here. Verify DNS from the cluster VNet.' '部署机无法解析 PostgreSQL 主机，请在集群 VNet 内确认 DNS。'

  check_secret_auth "$pg_host"

  report_env "$(msg 'Azure checks' 'Azure 检查')"
  case "$stage" in
    check|all|infra|infra-plan) check_aks_capacity "$rg_loc" ;;
  esac
}

# 上游 E2B 连接 PostgreSQL 只接受连接串密码，连接 Redis 只接受访问密钥，不支持托管身份。组织策略若关闭
# PostgreSQL 密码认证或 Redis 访问密钥，API、orchestrator、Dashboard 都会连不上。这里只读检查并提示，不做修改。
check_secret_auth() {
  local sub="$AZURE_SUBSCRIPTION_ID" pg_host="$1" pg_id state cluster
  pg_id="$POSTGRES_SERVER_ID"
  if [ -z "$pg_id" ]; then
    pg_id="$(az postgres flexible-server list --subscription "$sub" --only-show-errors \
      --query "[?fullyQualifiedDomainName=='$pg_host'].id | [0]" -o tsv 2>/dev/null || true)"
  fi
  if [ -n "$pg_id" ]; then
    state="$(az postgres flexible-server show --ids "$pg_id" --only-show-errors --query authConfig.passwordAuth -o tsv 2>/dev/null || true)"
    case "$state" in
      Enabled) ;;
      "") warn 'Cannot verify the PostgreSQL password authentication setting.' '无法读取 PostgreSQL 认证配置，跳过密码认证检查。' ;;
      *) warn "PostgreSQL password authentication: $state. E2B requires password authentication; check with your administrator." "PostgreSQL ${pg_id##*/} 的密码认证为 $state：E2B 需要密码认证，请联系管理员。" ;;
    esac
  fi

  # 首次部署时 Redis 尚未创建，跳过。
  cluster="$(az redisenterprise list -g "$RESOURCE_GROUP" --subscription "$sub" --only-show-errors --query "[0].name" -o tsv 2>/dev/null || true)"
  if [ -n "$cluster" ]; then
    state="$(az redisenterprise database show -g "$RESOURCE_GROUP" --cluster-name "$cluster" --subscription "$sub" \
      --only-show-errors --query accessKeysAuthentication -o tsv 2>/dev/null || true)"
    case "$state" in
      Enabled) ;;
      "") warn 'Cannot verify the Redis access key setting.' '无法读取 Redis 的访问密钥配置，跳过检查。' ;;
      *) warn "Redis access key authentication: $state. E2B requires access keys; check with your administrator." "Redis $cluster 的访问密钥认证为 $state：E2B 需要访问密钥，请联系管理员。" ;;
    esac
  fi
}

# 模块目录中的 tfvars 会覆盖 TF_VAR_*，与 .env 冲突，因此不允许存在。
check_no_tfvars() {
  local f
  for f in "$ROOT"/terraform/{bootstrap,infra,platform,dashboard}/{terraform.tfvars,terraform.tfvars.json,*.auto.tfvars,*.auto.tfvars.json}; do
    [ -e "$f" ] && err "Move ${f#"$ROOT"/} settings to .env and remove the conflicting file." "${f#"$ROOT"/} 会覆盖 .env，请把其中的设置迁移到 .env 后删除该文件。"
  done
  report_env "$(msg 'Configuration source' '配置来源检查')"
}

export_tf_vars() {
  export TF_VAR_subscription_id="$AZURE_SUBSCRIPTION_ID"
  export TF_VAR_location="$AZURE_LOCATION"
  export TF_VAR_resource_group_name="$RESOURCE_GROUP"
  export TF_VAR_state_resource_group_name="$RESOURCE_GROUP"
  export TF_VAR_name="$NAME_PREFIX"
  export TF_VAR_domain="$DOMAIN"
  export TF_VAR_acme_email="$ACME_EMAIL"
  export TF_VAR_acme_server="$ACME_SERVER"
  export TF_VAR_kubernetes_version="$KUBERNETES_VERSION"
  export TF_VAR_aks_sku_tier="$AKS_SKU_TIER"
  export TF_VAR_aks_cilium_enabled="$AKS_CILIUM_ENABLED"
  TF_VAR_aks_availability_zones=$(hcl_list "$AKS_AVAILABILITY_ZONES")
  export TF_VAR_aks_availability_zones
  export TF_VAR_aks_outbound_type="$AKS_OUTBOUND_TYPE"
  export TF_VAR_aks_lb_outbound_ports="$AKS_LB_OUTBOUND_PORTS"
  export TF_VAR_egress_migration="$EGRESS_MIGRATION"
  export TF_VAR_sandbox_hugepages="$SANDBOX_HUGEPAGES"
  export TF_VAR_team_concurrent_sandboxes="$TEAM_CONCURRENT_SANDBOXES"
  export TF_VAR_orch_autoscaler="{enabled=$ORCH_AUTOSCALE_ENABLED,headroom_gib=$ORCH_AUTOSCALE_HEADROOM_GIB,scale_down_delay_minutes=$ORCH_AUTOSCALE_SCALE_DOWN_DELAY_MINUTES,drain_timeout_minutes=$ORCH_AUTOSCALE_DRAIN_TIMEOUT_MINUTES}"
  export TF_VAR_redis_high_availability="$REDIS_HIGH_AVAILABILITY"
  export TF_VAR_storage_replication="$STORAGE_REPLICATION"
  TF_VAR_api_server_authorized_ip_ranges="$(hcl_list "$API_SERVER_AUTHORIZED_IP_RANGES")"
  TF_VAR_admin_group_object_ids="$(hcl_list "$ADMIN_GROUP_OBJECT_IDS")"
  export TF_VAR_api_server_authorized_ip_ranges TF_VAR_admin_group_object_ids
  export TF_VAR_system_pool="{vm_size=\"$SYSTEM_POOL_VM_SIZE\",min_count=$SYSTEM_POOL_MIN_COUNT,max_count=$SYSTEM_POOL_MAX_COUNT}"
  export TF_VAR_orchestrator_pool="{vm_size=\"$ORCH_POOL_VM_SIZE\",min_count=$ORCH_POOL_MIN_COUNT,max_count=$ORCH_POOL_MAX_COUNT,rotation_enabled=$ORCH_POOL_ROTATION_ENABLED}"
  export TF_VAR_builder_pool="{vm_size=\"$BUILD_POOL_VM_SIZE\",min_count=$BUILD_POOL_MIN_COUNT,max_count=$BUILD_POOL_MAX_COUNT}"
  export TF_VAR_build_pool_auto_stop_minutes="$BUILD_POOL_AUTO_STOP_MINUTES"
  export TF_VAR_vnet_cidr="$VNET_CIDR"
  export TF_VAR_subnet_cidrs="{system=\"$SUBNET_SYSTEM_CIDR\",sandbox=\"$SUBNET_SANDBOX_CIDR\",private_endpoint=\"$SUBNET_PRIVATE_ENDPOINT_CIDR\",dashboard=\"$SUBNET_DASHBOARD_CIDR\"}"
  export TF_VAR_pod_cidr="$POD_CIDR"
  export TF_VAR_service_cidr="$SERVICE_CIDR"
  export TF_VAR_dns_service_ip="$DNS_SERVICE_IP"
  export TF_VAR_redis_sku="$REDIS_SKU"
  if [ -n "$REDIS_LOCATION" ]; then export TF_VAR_redis_location="$REDIS_LOCATION"; else unset TF_VAR_redis_location; fi
  export TF_VAR_storage_public_network_access="$STORAGE_PUBLIC_NETWORK_ACCESS"
  if [ -n "$STATE_PE_SUBNET_ID" ]; then
    export TF_VAR_private_endpoint="{subnet_id=\"$STATE_PE_SUBNET_ID\",location=\"$STATE_PE_LOCATION\",private_dns_zone_id=\"$STATE_PE_DNS_ZONE_ID\"}"
  else
    unset TF_VAR_private_endpoint
  fi
  # 敏感值只经环境变量传递，不出现在命令行或文件中。
  export TF_VAR_postgres_connection_string="$PG_CONNECTION"
  export TF_VAR_postgres_server_id="$POSTGRES_SERVER_ID"
  export TF_VAR_dashboard_token="$DASHBOARD_TOKEN"
  export TF_VAR_dashboard_auth_mode="$DASHBOARD_AUTH_MODE"
  export TF_VAR_dashboard_build_control="$DASHBOARD_BUILD_CONTROL"
  if [[ -n $DASHBOARD_ENTRA_ROLES ]]; then export TF_VAR_dashboard_entra_roles="$DASHBOARD_ENTRA_ROLES"; else unset TF_VAR_dashboard_entra_roles; fi
  export TF_VAR_ops_alert_webhook_url="$OPS_ALERT_WEBHOOK_URL"
  export TF_VAR_alert_email="$ALERT_EMAIL"
  export TF_VAR_dashboard_min_replicas="$DASHBOARD_MIN_REPLICAS"
  export TF_VAR_dashboard_postgres_mode="$DASHBOARD_POSTGRES_MODE"
  TF_VAR_allowed_ip_ranges="$(hcl_list "$DASHBOARD_ALLOWED_IP_RANGES")"
  export TF_VAR_allowed_ip_ranges
  if [ -n "$EXTRA_TAGS" ]; then export TF_VAR_tags="$EXTRA_TAGS"; else unset TF_VAR_tags; fi
  if [ -n "$E2B_VALUES" ]; then export TF_VAR_e2b_values="$E2B_VALUES"; else unset TF_VAR_e2b_values; fi
}
