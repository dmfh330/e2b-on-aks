#!/usr/bin/env bash
# 构建窗口：只操作当前项目的 build 用户池，不启动整个集群。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
source "$ROOT/scripts/lib/env.sh"
usage=$(msg 'Usage: bash scripts/build-pool.sh status | start [--hold minutes] | release | stop --builds-paused' '用法：bash scripts/build-pool.sh status | start [--hold 分钟] | release | stop --builds-paused')
hold=''
case "$#:$*" in
  1:status|1:start|1:release|'2:stop --builds-paused') ;;
  3:start\ --hold\ *) hold=$3; [[ $hold =~ ^[1-9][0-9]*$ ]] || { echo "$usage" >&2; exit 2; } ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
load_env
# 租约时长：自动回收启用时默认与空闲阈值相同，否则 60 分钟（只在手动 stop 前起记录作用）。
if [[ -z $hold ]]; then
  hold=${BUILD_POOL_AUTO_STOP_MINUTES:-0}
  [[ $hold =~ ^[1-9][0-9]*$ ]] || hold=60
fi
fail() { msg "$@" >&2; exit 1; }
cluster=(--subscription "$AZURE_SUBSCRIPTION_ID" -g "$RESOURCE_GROUP" --only-show-errors)
name="aks-$NAME_PREFIX"
pool=("${cluster[@]}" --cluster-name "$name" -n build)
aks=$(az aks show "${cluster[@]}" -n "$name" -o json)
info=$(az aks nodepool show "${pool[@]}" -o json)
power=$(jq -r '.powerState.code' <<<"$info")
echo "$RESOURCE_GROUP/$name: $(jq -r '.powerState.code' <<<"$aks"), build: $power ($(jq -r .provisioningState <<<"$info"))"
[[ $1 == status ]] && exit 0
jq -e '.powerState.code == "Running" and .provisioningState == "Succeeded" and (.nodeProvisioningProfile.mode // "Manual") == "Manual"' <<<"$aks" >/dev/null || fail 'Requires a running, healthy cluster with NAP disabled.' '需要 Running/Succeeded 且未启用 NAP 的集群。'
jq -e '.mode == "User" and .provisioningState == "Succeeded" and .nodeLabels["e2b.dev/role"] == "builder"' <<<"$info" >/dev/null || fail 'Unexpected build pool type, state or label.' 'build 池类型、状态或标签不匹配。'
[[ $power == Running || $power == Stopped ]] || fail 'Wait for the node pool operation to finish.' '节点池状态不稳定。'
[[ $1 == stop && $power == Stopped ]] && exit 0
[[ $1 == release && $power == Stopped ]] && exit 0

# 绑定项目订阅和集群，独立于当前 kubectl 上下文。
tmp=$(mktemp -d)
export KUBECONFIG="$tmp/config"
check_job=''
cleanup() {
  if [[ -n $check_job ]]; then kubectl -n e2b delete "$check_job" --wait=false --ignore-not-found || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
az aks get-credentials "${cluster[@]}" -n "$name" --file "$KUBECONFIG" --format exec
kubelogin convert-kubeconfig -l azurecli -s "$AZURE_SUBSCRIPTION_ID"
kubectl -n e2b get ds template-manager -o name
# 租约写在启动前：集群内 build-pool-reaper 在租约过期且无活动构建时停池。
write_lease() {
  kubectl -n e2b create configmap build-pool-lease --from-literal=until="$1" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
}
if [[ $1 == release ]]; then
  write_lease 0
  msg 'CLI lease released. The reaper waits for active builds and any Dashboard lease.' '已释放 CLI 租约；回收器会等待构建结束和 Dashboard 租约到期。'
  exit 0
fi
if [[ $1 == start ]]; then
  expires=$(( $(date +%s) + hold * 60 ))
  write_lease "$expires"
  end_time=$(date -d "@$expires" '+%F %T %Z')
  msg "Build lease: $hold minutes, until $end_time. Running nodes incur charges." "构建租约：$hold 分钟（至 $end_time）。运行节点会产生费用。"
  if [[ $power == Stopped ]]; then az aks nodepool start "${pool[@]}" -o none; fi
  # 整个集群停机再启动后，已停的池可能恢复为“自动伸缩关闭、0 台”，nodepool start 不会自行恢复。
  if [[ $(az aks nodepool show "${pool[@]}" --query enableAutoScaling -o tsv) != true ]]; then
    msg "Restoring build pool autoscaling: $BUILD_POOL_MIN_COUNT–$BUILD_POOL_MAX_COUNT nodes" "build 池自动伸缩已关闭，按 .env 恢复为 $BUILD_POOL_MIN_COUNT–$BUILD_POOL_MAX_COUNT 台"
    az aks nodepool update "${pool[@]}" --enable-cluster-autoscaler \
      --min-count "$BUILD_POOL_MIN_COUNT" --max-count "$BUILD_POOL_MAX_COUNT" -o none
  fi
  kubectl -n e2b wait --for=create pod -l app.kubernetes.io/name=template-manager --timeout=10m
  kubectl -n e2b wait --for=condition=Ready pod -l app.kubernetes.io/name=template-manager --timeout=10m
  kubectl -n e2b get pods -l app.kubernetes.io/name=template-manager -o wide
  msg 'Build pods ready. Wait for API discovery before submitting a build.' '构建 Pod 已就绪，提交构建前还需等待 API 完成服务发现。'
  exit 0
fi

# 操作者必须先暂停所有构建入口。数据库检查不能消除检查后新提交的竞态。
check_job=$(kubectl -n e2b create -o name -f - <<'YAML'
apiVersion: batch/v1
kind: Job
metadata:
  generateName: build-idle-check-
spec:
  backoffLimit: 0
  activeDeadlineSeconds: 90
  ttlSecondsAfterFinished: 180
  template:
    spec:
      automountServiceAccountToken: false
      restartPolicy: Never
      nodeSelector: {e2b.dev/role: system}
      containers:
        - name: check
          image: postgres:19.0-alpine
          env:
            - name: PGDATABASE
              valueFrom:
                secretKeyRef: {name: e2b-secrets, key: POSTGRES_CONNECTION_STRING}
            - {name: PGOPTIONS, value: '-c default_transaction_read_only=on -c statement_timeout=10000'}
          command: [sh, -ec]
          args:
            - |
              case "$PGDATABASE" in
                *sslrootcert=*) ;;
                *sslmode=verify-*) export PGSSLROOTCERT=system ;;
              esac
              psql -XAt -v ON_ERROR_STOP=1 -d "$PGDATABASE" -c "select count(*) from public.active_template_builds a join public.env_builds b on b.id = a.build_id where (b.status_group = 'in_progress' and a.created_at > now() - interval '1 day') or (b.status_group = 'pending' and a.created_at > now() - interval '30 minutes')"
YAML
)
kubectl -n e2b wait "$check_job" --for=condition=complete --timeout=100s
[[ $(kubectl -n e2b logs "$check_job") == 0 ]] || fail 'Active builds or inconclusive result. Refusing to stop.' '检测到活动构建或检查结果异常，拒绝停池。'
if [[ $DASHBOARD_BUILD_CONTROL == true ]]; then
  dashboard_until=$(kubectl -n e2b-build-control get configmap build-request -o json | jq -er 'if (.data // {}) == {} then "0" else .data.until end')
  [[ $dashboard_until =~ ^[0-9]+$ && $dashboard_until -le $(date +%s) ]] || fail 'Dashboard build window active or invalid. Refusing to stop.' 'Dashboard 构建租约有效或无法确认，拒绝停池。'
fi
az aks nodepool stop "${pool[@]}" -o none
az aks nodepool show "${pool[@]}" --query powerState.code -o tsv
