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
  KUBERNETES_VERSION AKS_SKU_TIER AKS_CILIUM_ENABLED API_SERVER_AUTHORIZED_IP_RANGES ADMIN_GROUP_OBJECT_IDS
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
  ALERT_EMAIL EXTRA_TAGS E2B_VALUES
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
err() { ENV_ERRORS+=("$*"); }
warn() { ENV_WARNINGS+=("$*"); }

# 打印收集到的问题；有错误时退出。
report_env() {
  local title="$1" i
  if [ ${#ENV_WARNINGS[@]} -gt 0 ]; then
    echo "[$title] 警告：" >&2
    for i in "${ENV_WARNINGS[@]}"; do echo "  - $i" >&2; done
  fi
  if [ ${#ENV_ERRORS[@]} -gt 0 ]; then
    echo "[$title] 发现 ${#ENV_ERRORS[@]} 个问题，部署未开始：" >&2
    for i in "${ENV_ERRORS[@]}"; do echo "  ✗ $i" >&2; done
    echo >&2
    echo "请先修改 $ROOT/.env（各变量的说明与默认值见 .env.example），然后重新运行。" >&2
    exit 1
  fi
  ENV_WARNINGS=()
}

load_env() {
  if [ ! -f "$ROOT/.env" ]; then
    echo "缺少配置文件 $ROOT/.env。请先执行 cp .env.example .env 并按说明填写，然后重新运行。" >&2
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
  AKS_OUTBOUND_TYPE=${AKS_OUTBOUND_TYPE-userAssignedNATGateway}
  AKS_LB_OUTBOUND_PORTS=${AKS_LB_OUTBOUND_PORTS-4096}
  EGRESS_MIGRATION=${EGRESS_MIGRATION-false}
  ORCH_POOL_ROTATION_ENABLED=${ORCH_POOL_ROTATION_ENABLED-false}
  DASHBOARD_POSTGRES_MODE=${DASHBOARD_POSTGRES_MODE-nat}
  DASHBOARD_MIN_REPLICAS=${DASHBOARD_MIN_REPLICAS-0}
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
      err "$k 未配置：.env 中缺少这一项（可以为空的变量也要写出来，例如 $k=\"\"），请参考 .env.example 添加"
    fi
  done
  for k in "${ENV_REQUIRED[@]}"; do
    if [ -n "${!k+x}" ] && [ -z "${!k}" ]; then err "$k 不能为空"; fi
  done
  for k in "${ENV_KEYS[@]}"; do
    if [[ "${!k:-}" == *"<"*">"* ]]; then err "$k 仍是示例占位值（${!k}），请替换为实际值"; fi
  done
  # 缺项时后续检查没有意义，先报告。
  report_env ".env 检查"

  is_uuid "$AZURE_SUBSCRIPTION_ID" || err "AZURE_SUBSCRIPTION_ID 必须是订阅 ID（GUID），当前为 '$AZURE_SUBSCRIPTION_ID'"
  [[ "$AZURE_LOCATION" =~ ^[a-z0-9]+$ ]] || err "AZURE_LOCATION 必须是区域的短名称（例如 eastus2，可用 az account list-locations -o table 查看），当前为 '$AZURE_LOCATION'"
  [ -z "$REDIS_LOCATION" ] || [[ "$REDIS_LOCATION" =~ ^[a-z0-9]+$ ]] || err "REDIS_LOCATION 必须为空或区域短名称，当前为 '$REDIS_LOCATION'"

  if ! [[ "$RESOURCE_GROUP" =~ ^[-A-Za-z0-9_.()]{1,80}$ ]] || [[ "$RESOURCE_GROUP" == *. ]]; then
    err "RESOURCE_GROUP 只能包含字母、数字、-_.()，长度 1-80，且不能以 . 结尾，当前为 '$RESOURCE_GROUP'"
  fi
  [[ "$NAME_PREFIX" =~ ^[a-z][a-z0-9]{2,11}$ ]] || err "NAME_PREFIX 必须是 3-12 个小写字母或数字并以字母开头（用于存储账号等全局唯一名称），当前为 '$NAME_PREFIX'"

  if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^([a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]; then
    err "DOMAIN 必须为空（使用 sslip.io + HTTP）或小写域名（例如 e2b.example.com），当前为 '$DOMAIN'"
  fi
  if [ -n "$ACME_EMAIL" ] && ! [[ "$ACME_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
    err "ACME_EMAIL 必须为空或合法邮箱，当前为 '$ACME_EMAIL'"
  fi
  if [ -n "$ALERT_EMAIL" ] && ! [[ "$ALERT_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
    err "ALERT_EMAIL 必须为空（不创建告警）或合法邮箱，当前为 '$ALERT_EMAIL'"
  fi
  [[ "$ACME_SERVER" =~ ^https://[^[:space:]]+$ ]] || err "ACME_SERVER 必须是 https:// 开头的 ACME 目录地址，当前为 '$ACME_SERVER'"
  [[ "$KUBERNETES_VERSION" =~ ^[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || err "KUBERNETES_VERSION 必须形如 1.37，当前为 '$KUBERNETES_VERSION'"

  local x
  while IFS= read -r x; do
    is_uuid "$x" || err "ADMIN_GROUP_OBJECT_IDS 中的 '$x' 不是 Entra 组 object ID（GUID）"
  done < <(split_list "$ADMIN_GROUP_OBJECT_IDS")

  local pool vm min max
  for pool in SYSTEM ORCH BUILD; do
    vm="${pool}_POOL_VM_SIZE"; min="${pool}_POOL_MIN_COUNT"; max="${pool}_POOL_MAX_COUNT"
    [[ "${!vm}" =~ ^Standard_[A-Za-z0-9_]+$ ]] || err "$vm 必须是 VM 规格名（例如 Standard_D8ds_v6），当前为 '${!vm}'"
    if ! is_int "${!min}" || ! is_int "${!max}"; then
      err "$min、$max 必须是非负整数，当前为 '${!min}'、'${!max}'"
    elif [ "${!min}" -gt "${!max}" ]; then
      err "$min（${!min}）不能大于 $max（${!max}）"
    elif [ "${!max}" -lt 1 ]; then
      err "$max 至少为 1"
    fi
  done
  if is_int "$SYSTEM_POOL_MIN_COUNT" && [ "$SYSTEM_POOL_MIN_COUNT" -lt 1 ]; then err "SYSTEM_POOL_MIN_COUNT 至少为 1（系统节点池不能缩到 0）"; fi
  if is_int "$ORCH_POOL_MIN_COUNT" && [ "$ORCH_POOL_MIN_COUNT" -lt 2 ]; then err "ORCH_POOL_MIN_COUNT 至少为 2：本方案要求沙箱多节点运行"; fi
  is_bool "$ORCH_AUTOSCALE_ENABLED" || err "ORCH_AUTOSCALE_ENABLED 必须是 true 或 false，当前为 '$ORCH_AUTOSCALE_ENABLED'"
  local k
  for k in ORCH_AUTOSCALE_HEADROOM_GIB ORCH_AUTOSCALE_SCALE_DOWN_DELAY_MINUTES ORCH_AUTOSCALE_DRAIN_TIMEOUT_MINUTES; do
    if ! is_int "${!k}" || [ "${!k}" -lt 1 ]; then err "$k 必须是不小于 1 的整数，当前为 '${!k}'"; fi
  done
  if is_int "$BUILD_POOL_MIN_COUNT" && [ "$BUILD_POOL_MIN_COUNT" -lt 1 ]; then err "BUILD_POOL_MIN_COUNT 至少为 1：首次部署要构建 base 模板"; fi
  if ! is_int "$BUILD_POOL_AUTO_STOP_MINUTES" || { [ "$BUILD_POOL_AUTO_STOP_MINUTES" -ne 0 ] && [ "$BUILD_POOL_AUTO_STOP_MINUTES" -lt 15 ]; }; then
    err "BUILD_POOL_AUTO_STOP_MINUTES 必须为 0（不自动停池）或不小于 15 的整数，当前为 '$BUILD_POOL_AUTO_STOP_MINUTES'"
  fi

  [[ "$AKS_SKU_TIER" =~ ^(Free|Standard|Premium)$ ]] || err "AKS_SKU_TIER 必须是 Free、Standard 或 Premium，当前为 '$AKS_SKU_TIER'"
  is_bool "$AKS_CILIUM_ENABLED" || err "AKS_CILIUM_ENABLED 必须是 true 或 false"
  is_bool "$ORCH_POOL_ROTATION_ENABLED" || err "ORCH_POOL_ROTATION_ENABLED 必须是 true 或 false"
  is_bool "$EGRESS_MIGRATION" || err "EGRESS_MIGRATION 必须是 true 或 false"
  [[ "$AKS_OUTBOUND_TYPE" =~ ^(userAssignedNATGateway|loadBalancer)$ ]] || err "AKS_OUTBOUND_TYPE 只能是 userAssignedNATGateway 或 loadBalancer"
  [[ "$DASHBOARD_POSTGRES_MODE" =~ ^(nat|private|disabled)$ ]] || err "DASHBOARD_POSTGRES_MODE 只能是 nat、private 或 disabled"
  if [[ ! $AKS_LB_OUTBOUND_PORTS =~ ^(0|[1-9][0-9]{0,4})$ ]] || (( AKS_LB_OUTBOUND_PORTS > 64000 || AKS_LB_OUTBOUND_PORTS % 8 != 0 )); then
    err "AKS_LB_OUTBOUND_PORTS 必须是 0 到 64000 之间的 8 的倍数"
  elif [[ $AKS_OUTBOUND_TYPE == loadBalancer ]] && is_int "$SYSTEM_POOL_MAX_COUNT" && is_int "$ORCH_POOL_MAX_COUNT" && is_int "$BUILD_POOL_MAX_COUNT"; then
    local peak=$((10#$SYSTEM_POOL_MAX_COUNT + (33 * 10#$SYSTEM_POOL_MAX_COUNT + 99) / 100 + 10#$ORCH_POOL_MAX_COUNT + 10#$BUILD_POOL_MAX_COUNT + 2))
    if (( peak * AKS_LB_OUTBOUND_PORTS > 64000 )); then err "单个 LB 出口 IP 无法为 $peak 台节点（含升级余量）分配足够的 SNAT 端口，请降低 AKS_LB_OUTBOUND_PORTS 或保留 NAT"; fi
  fi
  if [[ $EGRESS_MIGRATION == true ]]; then
    warn "出口迁移窗口：两套出口 IP 和 NAT Gateway 仍会计费，验收后按 docs/zh/operations.md 收尾"
  elif [[ $AKS_OUTBOUND_TYPE == loadBalancer && $DASHBOARD_POSTGRES_MODE == nat ]]; then
    err "AKS 的 LB 不覆盖 Dashboard 子网。移除 NAT 前请确认 PostgreSQL 私网可达并设 DASHBOARD_POSTGRES_MODE=private，或设为 disabled 关闭 Database 直连"
  fi
  is_bool "$REDIS_HIGH_AVAILABILITY" || err "REDIS_HIGH_AVAILABILITY 必须是 true 或 false，当前为 '$REDIS_HIGH_AVAILABILITY'"
  [[ "$STORAGE_REPLICATION" =~ ^(LRS|ZRS|GRS|GZRS)$ ]] || err "STORAGE_REPLICATION 必须是 LRS、ZRS、GRS 或 GZRS，当前为 '$STORAGE_REPLICATION'"
  if ! is_int "$SANDBOX_HUGEPAGES" || [ "$SANDBOX_HUGEPAGES" -lt 512 ]; then
    err "SANDBOX_HUGEPAGES 必须是不小于 512（1 GiB）的整数，当前为 '$SANDBOX_HUGEPAGES'"
  fi
  if ! is_int "$TEAM_CONCURRENT_SANDBOXES" || [ "$TEAM_CONCURRENT_SANDBOXES" -lt 1 ]; then
    err "TEAM_CONCURRENT_SANDBOXES 必须是不小于 1 的整数，当前为 '$TEAM_CONCURRENT_SANDBOXES'"
  elif is_int "$SANDBOX_HUGEPAGES" && is_int "$ORCH_POOL_MAX_COUNT"; then
    # 按 base 模板的 512 MiB 沙箱估算沙箱节点池扩到 MAX_COUNT 后的容量；更大的模板容量更小。
    local capacity=$((ORCH_POOL_MAX_COUNT * SANDBOX_HUGEPAGES * 2 / 512))
    if [ "$TEAM_CONCURRENT_SANDBOXES" -gt "$capacity" ]; then
      warn "TEAM_CONCURRENT_SANDBOXES=$TEAM_CONCURRENT_SANDBOXES 超过沙箱节点池扩到 ORCH_POOL_MAX_COUNT 后约 $capacity 个 512 MiB 沙箱的容量，超出部分会因节点资源不足而创建失败"
    fi
  fi
  is_bool "$STORAGE_PUBLIC_NETWORK_ACCESS" || err "STORAGE_PUBLIC_NETWORK_ACCESS 必须是 true 或 false，当前为 '$STORAGE_PUBLIC_NETWORK_ACCESS'"
  [[ "$REDIS_SKU" =~ ^[A-Za-z]+_[A-Za-z0-9]+$ ]] || err "REDIS_SKU 必须是 Azure Managed Redis SKU（例如 Balanced_B1），当前为 '$REDIS_SKU'"

  # state 私有终结点：三项要么都为空，要么都填写。
  local pe_set=0
  [ -n "$STATE_PE_SUBNET_ID" ] && pe_set=$((pe_set + 1))
  [ -n "$STATE_PE_LOCATION" ] && pe_set=$((pe_set + 1))
  [ -n "$STATE_PE_DNS_ZONE_ID" ] && pe_set=$((pe_set + 1))
  if [ "$pe_set" -ne 0 ] && [ "$pe_set" -ne 3 ]; then
    err "STATE_PE_SUBNET_ID、STATE_PE_LOCATION、STATE_PE_DNS_ZONE_ID 必须同时为空或同时填写"
  elif [ "$pe_set" -eq 3 ]; then
    [[ "$STATE_PE_SUBNET_ID" =~ ^/subscriptions/[^/]+/resourceGroups/[^/]+/providers/Microsoft.Network/virtualNetworks/[^/]+/subnets/[^/]+$ ]] ||
      err "STATE_PE_SUBNET_ID 必须是子网的完整资源 ID（/subscriptions/.../virtualNetworks/<vnet>/subnets/<subnet>）"
    [[ "$STATE_PE_DNS_ZONE_ID" =~ ^/subscriptions/[^/]+/resourceGroups/[^/]+/providers/Microsoft.Network/privateDnsZones/privatelink\.blob\.core\.windows\.net$ ]] ||
      err "STATE_PE_DNS_ZONE_ID 必须是 privatelink.blob.core.windows.net 私有 DNS 区域的完整资源 ID"
    [[ "$STATE_PE_LOCATION" =~ ^[a-z0-9]+$ ]] || err "STATE_PE_LOCATION 必须是区域短名称（与该子网所在 VNet 的区域一致）"
  fi

  # PostgreSQL 连接串（与 platform 变量的校验规则一致）。
  if ! [[ "$PG_CONNECTION" =~ ^postgres(ql)?://[^@/]+@[^/]+/[^?]+ ]]; then
    err "PG_CONNECTION 必须形如 postgresql://user:password@host:5432/database?sslmode=verify-full（密码中的特殊字符需 URL 编码）"
  elif [[ "$PG_CONNECTION" != *sslmode=* ]]; then
    warn "PG_CONNECTION 未指定 sslmode，建议加上 sslmode=verify-full"
  fi

  # Dashboard（terraform/dashboard）。
  [[ "$DASHBOARD_MIN_REPLICAS" =~ ^[01]$ ]] || err "DASHBOARD_MIN_REPLICAS 必须是 0 或 1"
  if [ -n "$DASHBOARD_TOKEN" ] && ! [[ "$DASHBOARD_TOKEN" =~ ^[!-~]{16,}$ ]]; then
    err "DASHBOARD_TOKEN 必须为空（自动生成）或至少 16 个可见 ASCII 字符（不含空白）"
  fi

  # CIDR、JSON 的检查交给 python3 标准库。
  local py_out
  if ! py_out="$(python3 -I - <<'PY'
import ipaddress, json, os, sys
e = os.environ
errs = []
def net(k):
    try:
        return ipaddress.ip_network(e[k], strict=True)
    except ValueError as x:
        errs.append(f"{k} 不是合法的 CIDR（{e[k]}）：{x}")
nets = {k: net(k) for k in ["VNET_CIDR", "SUBNET_SYSTEM_CIDR", "SUBNET_SANDBOX_CIDR", "SUBNET_PRIVATE_ENDPOINT_CIDR", "SUBNET_DASHBOARD_CIDR", "POD_CIDR", "SERVICE_CIDR"]}
if all(nets.values()):
    vnet = nets["VNET_CIDR"]
    subs = ["SUBNET_SYSTEM_CIDR", "SUBNET_SANDBOX_CIDR", "SUBNET_PRIVATE_ENDPOINT_CIDR", "SUBNET_DASHBOARD_CIDR"]
    for k in subs:
        if not nets[k].subnet_of(vnet):
            errs.append(f"{k}（{nets[k]}）必须在 VNET_CIDR（{vnet}）之内")
    if nets["SUBNET_DASHBOARD_CIDR"].prefixlen > 27:
        errs.append(f"SUBNET_DASHBOARD_CIDR（{nets['SUBNET_DASHBOARD_CIDR']}）至少要 /27（Container Apps 环境的要求）")
    for i, a in enumerate(subs):
        for b in subs[i + 1:]:
            if nets[a].overlaps(nets[b]):
                errs.append(f"{a}（{nets[a]}）与 {b}（{nets[b]}）重叠")
    reserved = {"沙箱内部网段 10.11.0.0/16": ipaddress.ip_network("10.11.0.0/16"),
                "沙箱内部网段 10.12.0.0/16": ipaddress.ip_network("10.12.0.0/16")}
    for k in ["VNET_CIDR", "POD_CIDR", "SERVICE_CIDR"]:
        for name, r in reserved.items():
            if nets[k].overlaps(r):
                errs.append(f"{k}（{nets[k]}）与{name}重叠")
    for a, b in [("VNET_CIDR", "POD_CIDR"), ("VNET_CIDR", "SERVICE_CIDR"), ("POD_CIDR", "SERVICE_CIDR")]:
        if nets[a].overlaps(nets[b]):
            errs.append(f"{a}（{nets[a]}）与 {b}（{nets[b]}）重叠")
    try:
        dns = ipaddress.ip_address(e["DNS_SERVICE_IP"])
        if dns not in nets["SERVICE_CIDR"]:
            errs.append(f"DNS_SERVICE_IP（{dns}）必须在 SERVICE_CIDR（{nets['SERVICE_CIDR']}）之内")
    except ValueError:
        errs.append(f"DNS_SERVICE_IP 不是合法 IP（{e['DNS_SERVICE_IP']}）")
for k in ["API_SERVER_AUTHORIZED_IP_RANGES", "DASHBOARD_ALLOWED_IP_RANGES"]:
    for x in [s.strip() for s in e[k].split(",") if s.strip()]:
        try:
            n = ipaddress.ip_network(x, strict=False)
            if n.version != 4 or n.is_private:
                errs.append(f"{k} 中的 {x} 必须是公网 IPv4 CIDR")
        except ValueError:
            errs.append(f"{k} 中的 {x} 不是合法的 CIDR")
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
        errs.append(f"{k} 必须为空或 JSON 对象（例如 {{\"owner\": \"team-a\"}}）：{x}")
print("\n".join(errs))
sys.exit(1 if errs else 0)
PY
)"; then
    while IFS= read -r x; do [ -n "$x" ] && err "$x"; done <<<"$py_out"
  fi

  report_env ".env 检查"
}

# 在线检查：需要 az login。只读，不修改任何 Azure 资源。
validate_azure() {
  local sub="$AZURE_SUBSCRIPTION_ID" loc="$AZURE_LOCATION" x state

  state="$(az account show -s "$sub" --query state -o tsv 2>/dev/null || true)"
  if [ -z "$state" ]; then
    err "当前 az login 的账号无法访问订阅 $sub（AZURE_SUBSCRIPTION_ID）。请检查订阅 ID，或用有权限的账号 az login"
    report_env "Azure 检查"
  fi
  [ "$state" = "Enabled" ] || err "订阅 $sub 的状态是 $state，不是 Enabled"

  local locations
  locations="$(az account list-locations -o tsv --query "[?metadata.regionType=='Physical'].name" 2>/dev/null)"
  grep -qx "$loc" <<<"$locations" || err "AZURE_LOCATION=$loc 不是订阅中可用的区域（az account list-locations -o table）"
  if [ -n "$REDIS_LOCATION" ] && ! grep -qx "$REDIS_LOCATION" <<<"$locations"; then
    err "REDIS_LOCATION=$REDIS_LOCATION 不是订阅中可用的区域"
  fi
  if [ -n "$STATE_PE_LOCATION" ] && ! grep -qx "$STATE_PE_LOCATION" <<<"$locations"; then
    err "STATE_PE_LOCATION=$STATE_PE_LOCATION 不是订阅中可用的区域"
  fi
  report_env "Azure 检查"

  # 资源提供程序必须已注册，否则创建资源时报 MissingSubscriptionRegistration。
  local rp
  for rp in Microsoft.ContainerService Microsoft.Compute Microsoft.Network Microsoft.Storage Microsoft.Cache Microsoft.ManagedIdentity \
    Microsoft.App Microsoft.OperationalInsights Microsoft.ContainerRegistry; do
    state="$(az provider show -n "$rp" --subscription "$sub" --query registrationState -o tsv 2>/dev/null || true)"
    [ "$state" = "Registered" ] || err "资源提供程序 $rp 未注册（当前：${state:-未知}）。执行 az provider register -n $rp --subscription $sub 并等待状态变为 Registered"
  done

  # AKS 版本。
  local versions
  versions="$(az aks get-versions -l "$loc" --subscription "$sub" --query "values[].version" -o tsv 2>/dev/null || true)"
  if [ -n "$versions" ] && ! grep -qx "$(cut -d. -f1-2 <<<"$KUBERNETES_VERSION")" <<<"$versions"; then
    err "KUBERNETES_VERSION=$KUBERNETES_VERSION 在 $loc 不可用，可选：$(tr '\n' ' ' <<<"$versions")"
  fi

  # VM 规格可用性与 vCPU 配额（按初始节点数 min_count 计算，max_count 只给出警告）。
  # az vm list-skus 在客户端过滤全量列表，单次约 1-2 分钟；直接调用 REST API 按区域过滤，只取一次。
  local tmp out
  tmp="$(mktemp -d)"
  if az rest --method get -o json \
      --url "https://management.azure.com/subscriptions/$sub/providers/Microsoft.Compute/skus?api-version=2021-07-01&\$filter=location%20eq%20'$loc'" \
      >"$tmp/skus.json" 2>/dev/null &&
    az vm list-usage -l "$loc" --subscription "$sub" -o json >"$tmp/usage.json" 2>/dev/null; then
    out="$(python3 -I - "$tmp/skus.json" "$tmp/usage.json" <<'PY' || true
import json, os, re, sys
e = os.environ
loc = e["AZURE_LOCATION"]
skus = {s["name"]: s for s in json.load(open(sys.argv[1]))["value"] if s.get("resourceType") == "virtualMachines"}
usage = {u["name"]["value"]: (int(u["currentValue"]), int(u["limit"])) for u in json.load(open(sys.argv[2]))}
need_min, need_max = {}, {}
for pool, desc in [("SYSTEM", "系统"), ("ORCH", "沙箱"), ("BUILD", "构建")]:
    vm = e[f"{pool}_POOL_VM_SIZE"]
    mn, mx = int(e[f"{pool}_POOL_MIN_COUNT"]), int(e[f"{pool}_POOL_MAX_COUNT"])
    s = skus.get(vm)
    if not s:
        print(f"E\t{pool}_POOL_VM_SIZE={vm} 在 {loc} 不存在（大小写需一致，例如 Standard_D8ds_v6）")
        continue
    if any(r.get("type") == "Location" for r in s.get("restrictions", [])):
        print(f"E\t{pool}_POOL_VM_SIZE={vm} 在 {loc} 对当前订阅不可用（NotAvailableForSubscription），请换规格或区域")
        continue
    caps = {c["name"]: c["value"] for c in s.get("capabilities", [])}
    if pool != "SYSTEM" and not re.match(r"^Standard_[DE]\d+[a-z]*_v[56]$", vm):
        print(f"W\t{pool}_POOL_VM_SIZE={vm}：{desc}节点需要支持嵌套虚拟化，已验证的是 Dv5/Dv6、Ev5/Ev6 系列（如 Standard_D8ds_v6）")
    v = int(caps.get("vCPUs", "0"))
    mem = float(caps.get("MemoryGB", "0"))
    if pool == "SYSTEM" and (v < 4 or mem < 16):
        print(f"E\tSYSTEM_POOL_VM_SIZE={vm}（{v} vCPU / {mem:g} GiB）太小：系统组件合计约需 2.5 vCPU / 5 GiB，加上 AKS 系统组件至少要 4 vCPU / 16 GiB")
    if pool != "SYSTEM":
        hp_gib = int(e["SANDBOX_HUGEPAGES"]) * 2 / 1024
        if hp_gib > mem / 2:
            print(f"E\tSANDBOX_HUGEPAGES={e['SANDBOX_HUGEPAGES']}（{hp_gib:g} GiB）超过 {pool}_POOL_VM_SIZE={vm} 内存（{mem:g} GiB）的一半，节点会因内存不足无法运行 orchestrator，请调小")
    for f in (s["family"], "cores"):
        need_min[f] = need_min.get(f, 0) + mn * v
        need_max[f] = need_max.get(f, 0) + mx * v
for f in need_min:
    if f not in usage:
        continue
    cur, lim = usage[f]
    free = lim - cur
    name = "区域总 vCPU（cores）" if f == "cores" else f
    if free < need_min[f]:
        print(f"E\t{loc} 的 vCPU 配额不足：{name} 剩余 {free}（已用 {cur} / 上限 {lim}），初始节点需要 {need_min[f]}。请申请提高配额，或调小节点数/规格")
    elif free < need_max[f]:
        print(f"W\t{loc} 的 {name} 剩余 vCPU 配额 {free}，小于各节点池扩到 MAX_COUNT 所需的 {need_max[f]}，自动扩容会受限")
PY
)"
    while IFS=$'\t' read -r kind msg; do
      case "$kind" in E) err "$msg" ;; W) warn "$msg" ;; esac
    done <<<"$out"
  else
    warn "无法查询 $loc 的 VM 规格或配额，跳过该项检查"
  fi
  rm -rf "$tmp"

  # 统一资源组：已存在但不是本仓库的 bootstrap 创建的，bootstrap 会报 already exists；区域不同会导致重建。
  local rg_loc bootstrap_state="$ROOT/terraform/bootstrap/terraform.tfstate"
  rg_loc="$(az group show -n "$RESOURCE_GROUP" --subscription "$sub" --query location -o tsv 2>/dev/null || true)"
  if [ -n "$rg_loc" ]; then
    if ! { [ -f "$bootstrap_state" ] && grep -q "\"name\": \"$RESOURCE_GROUP\"" "$bootstrap_state"; }; then
      err "资源组 $RESOURCE_GROUP 已存在，但不是本仓库的 bootstrap 创建的（terraform/bootstrap/terraform.tfstate 中没有它）。请换一个 RESOURCE_GROUP，或先删除该资源组"
    elif [ "$rg_loc" != "$loc" ]; then
      err "资源组 $RESOURCE_GROUP 位于 $rg_loc，与 AZURE_LOCATION=$loc 不一致；部署后更改区域会删除并重建全部资源。请把 AZURE_LOCATION 改回 $rg_loc"
    fi
  fi
  if [ -f "$ROOT/terraform/backend.hcl" ]; then
    x="$(backend_value resource_group_name)"
    [ "$x" = "$RESOURCE_GROUP" ] ||
      err "terraform/backend.hcl 中的资源组（$x）与 RESOURCE_GROUP（$RESOURCE_GROUP）不一致。部署后不能更改资源组；如确需更换，请先用原值执行 scripts/destroy.sh --all"
  fi

  # state 私有终结点引用的子网与 DNS 区域必须存在，且终结点区域与 VNet 一致。
  if [ -n "$STATE_PE_SUBNET_ID" ]; then
    local vnet_loc
    az network vnet subnet show --ids "$STATE_PE_SUBNET_ID" --query id -o tsv >/dev/null 2>&1 ||
      err "STATE_PE_SUBNET_ID 指向的子网不存在或无权访问：$STATE_PE_SUBNET_ID"
    vnet_loc="$(az resource show --ids "${STATE_PE_SUBNET_ID%/subnets/*}" --query location -o tsv 2>/dev/null || true)"
    [ -z "$vnet_loc" ] || [ "$vnet_loc" = "$STATE_PE_LOCATION" ] ||
      err "STATE_PE_LOCATION=$STATE_PE_LOCATION 与子网所在 VNet 的区域（$vnet_loc）不一致"
    az network private-dns zone show --ids "$STATE_PE_DNS_ZONE_ID" --query id -o tsv >/dev/null 2>&1 ||
      err "STATE_PE_DNS_ZONE_ID 指向的私有 DNS 区域不存在或无权访问：$STATE_PE_DNS_ZONE_ID"
  fi

  # PostgreSQL 主机名在部署机上能否解析（私有 DNS 可能只在集群 VNet 内可解析，因此只警告）。
  local pg_host
  pg_host="$(sed -E 's#^[a-z]+://[^@]*@([^:/?]+).*#\1#' <<<"$PG_CONNECTION")"
  getent hosts "$pg_host" >/dev/null 2>&1 ||
    warn "PG_CONNECTION 的主机 $pg_host 在部署机上无法解析；如果它只在集群 VNet 内可解析可以忽略，否则请检查主机名"

  check_secret_auth "$pg_host"

  report_env "Azure 检查"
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
      "") warn "无法读取 PostgreSQL ${pg_id##*/} 的认证配置，跳过密码认证检查" ;;
      *) warn "PostgreSQL ${pg_id##*/} 的密码认证为 $state：E2B 只能用 PG_CONNECTION 中的密码登录，API、db-migrator 和 Dashboard 将无法连接。请确认是否被组织策略关闭，恢复为 Enabled（az postgres flexible-server update --ids <ID> --password-auth Enabled）或申请豁免" ;;
    esac
  fi

  # 首次部署时 Redis 尚未创建，跳过。
  cluster="$(az redisenterprise list -g "$RESOURCE_GROUP" --subscription "$sub" --only-show-errors --query "[0].name" -o tsv 2>/dev/null || true)"
  if [ -n "$cluster" ]; then
    state="$(az redisenterprise database show -g "$RESOURCE_GROUP" --cluster-name "$cluster" --subscription "$sub" \
      --only-show-errors --query accessKeysAuthentication -o tsv 2>/dev/null || true)"
    case "$state" in
      Enabled) ;;
      "") warn "无法读取 Redis $cluster 的访问密钥配置，跳过检查" ;;
      *) warn "Redis $cluster 的访问密钥认证为 $state：E2B 只能用访问密钥（REDIS_PASSWORD）连接，API 和 orchestrator 将无法连接。请确认是否被组织策略关闭；部署 infra 会按配置尝试恢复为 Enabled，若被策略拒绝需申请豁免" ;;
    esac
  fi
}

# 模块目录中的 tfvars 会覆盖 TF_VAR_*，与 .env 冲突，因此不允许存在。
check_no_tfvars() {
  local f
  for f in "$ROOT"/terraform/{bootstrap,infra,platform,dashboard}/{terraform.tfvars,terraform.tfvars.json,*.auto.tfvars,*.auto.tfvars.json}; do
    [ -e "$f" ] && err "${f#"$ROOT"/} 会覆盖 .env 中的配置。部署配置已统一到 .env，请把其中的设置迁移到 .env 后删除该文件"
  done
  report_env "配置来源检查"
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
  export TF_VAR_alert_email="$ALERT_EMAIL"
  export TF_VAR_dashboard_min_replicas="$DASHBOARD_MIN_REPLICAS"
  export TF_VAR_dashboard_postgres_mode="$DASHBOARD_POSTGRES_MODE"
  TF_VAR_allowed_ip_ranges="$(hcl_list "$DASHBOARD_ALLOWED_IP_RANGES")"
  export TF_VAR_allowed_ip_ranges
  if [ -n "$EXTRA_TAGS" ]; then export TF_VAR_tags="$EXTRA_TAGS"; else unset TF_VAR_tags; fi
  if [ -n "$E2B_VALUES" ]; then export TF_VAR_e2b_values="$E2B_VALUES"; else unset TF_VAR_e2b_values; fi
}
