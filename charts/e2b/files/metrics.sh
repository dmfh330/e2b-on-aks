#!/bin/bash
# sandbox-node-collector：在宿主机侧按沙箱采集磁盘与网络，以 OTLP/HTTP JSON 推给 otel-collector。
#
# 每个沙箱对应一个 firecracker 进程，命令行是 `--api-sock /tmp/fc-<sandboxID>-<executionID>.sock`：
#   - 字节数：/proc/<pid>/io 的 read_bytes / write_bytes（该进程真正落到存储层的读写，不含宿主机页缓存命中的读）；
#   - 次数：进程打开的 /dev/nbdN（沙箱 rootfs）在 /sys/block/nbdN/stat 里完成的读 / 写请求数。
# 两者都是累计值，startTimeUnixNano 取 firecracker 进程的启动时间：暂停后恢复会换新进程，计数从 0 重新开始。
# 只读 /proc 和 /sys，不进入沙箱、不调用 envd，对沙箱里的业务没有影响。不修改 E2B 的任何组件。
set -uo pipefail

INTERVAL="${INTERVAL:-5}"
if ! [[ "$INTERVAL" =~ ^[1-9][0-9]*$ ]]; then
  echo "INTERVAL 必须是正整数秒数" >&2
  exit 1
fi
ENDPOINT="${OTLP_ENDPOINT:?OTLP_ENDPOINT is required}"
NODE="${NODE_NAME:-$(hostname)}"
SYS="${HOST_SYS:-/sys}"
HZ="$(getconf CLK_TCK 2>/dev/null || echo 100)"
BTIME="$(awk '/^btime/ {print $2}' /proc/stat)"

declare -A NBD=()   # "<pid>:<starttime>" → nbdN，fd 不会变，只在第一次看到进程时解析
last_count=-1

log() { echo "$(date -u +%FT%TZ) sandbox-node-collector/metrics: $*"; }

# 每个沙箱向 OUT 追加一行：sandboxID executionID startNs readBytes writeBytes device readOps writeOps rxBytes txBytes。
# 不能放在 $(...) 里调用，否则子 shell 里更新的 NBD 缓存会丢失。
OUT=()
scan() {
  local p comm args cmd sid exec_id st start start_ns key dev k v rb wb ops rx tx iface counters
  local -A seen=()
  OUT=()
  for p in /proc/[0-9]*; do
    read -r comm 2>/dev/null <"$p/comm" || continue
    [ "$comm" = firecracker ] || continue
    mapfile -d '' -t args 2>/dev/null <"$p/cmdline" || continue
    cmd="${args[*]}"
    [[ $cmd =~ fc-([a-z0-9]+)-([a-z0-9]+)\.sock ]] || continue
    sid="${BASH_REMATCH[1]}" exec_id="${BASH_REMATCH[2]}"

    read -r -a st 2>/dev/null <"$p/stat" || continue
    start="${st[21]}"
    start_ns=$(((BTIME * HZ + start) * (1000000000 / HZ)))

    rb="" wb=""
    while read -r k v; do
      case "$k" in
        read_bytes:) rb="$v" ;;
        write_bytes:) wb="$v" ;;
      esac
    done 2>/dev/null <"$p/io"
    [ -n "$rb" ] && [ -n "$wb" ] || continue

    key="${p#/proc/}:$start"
    dev="${NBD[$key]:-}"
    if [ -z "$dev" ]; then
      [[ $(ls -l "$p/fd" 2>/dev/null) =~ /dev/(nbd[0-9]+) ]] && dev="${BASH_REMATCH[1]}" || dev="-"
    fi
    seen[$key]="$dev"

    ops="- -"
    if [ "$dev" != "-" ] && read -r -a st 2>/dev/null <"$SYS/block/$dev/stat"; then
      ops="${st[0]} ${st[4]}"
    fi
    # eth0 是 Firecracker 所在网络命名空间的上联 veth；tap0 也会看到宿主机与沙箱的本地流量。
    rx=- tx=-
    while IFS=: read -r iface counters; do
      [[ "${iface//[[:space:]]/}" == eth0 ]] || continue
      read -r -a st <<<"$counters"
      rx="${st[0]:--}" tx="${st[8]:--}"
      break
    done 2>/dev/null <"$p/net/dev"
    OUT+=("$sid $exec_id $start_ns $rb $wb $dev $ops $rx $tx")
  done
  # 只保留仍在运行的进程，避免 pid 复用时拿到旧映射。
  NBD=()
  for key in "${!seen[@]}"; do NBD[$key]="${seen[$key]}"; done
}

# 把 scan 的输出转换成 OTLP JSON（累计计数，属性 sandbox_id / execution_id / device / direction）。
to_otlp() {
  jq -cRs --arg node "$NODE" --arg now "$1" '
    def attr(k; v): {key: k, value: {stringValue: v}};
    def point(s; dir; val): {
      attributes: [attr("sandbox_id"; s.sid), attr("execution_id"; s.exec), attr("device"; s.dev), attr("direction"; dir)],
      startTimeUnixNano: s.start, timeUnixNano: $now, asInt: val };
    def sum(name; unit; desc; points): {
      name: name, unit: unit, description: desc,
      sum: {aggregationTemporality: 2, isMonotonic: true, dataPoints: points} };
    [split("\n")[] | select(length > 0) | split(" ")
       | {sid: .[0], exec: .[1], start: .[2], rb: .[3], wb: .[4], dev: .[5], r: .[6], w: .[7], rx: .[8], tx: .[9]}] as $s
    | {resourceMetrics: [{
        resource: {attributes: [attr("service.name"; "sandbox-node-collector"), attr("host.name"; $node)]},
        scopeMetrics: [{
          scope: {name: "e2b-on-aks/sandbox-node-collector"},
          metrics: [
            sum("sandbox.host.disk.io"; "By";
              "Bytes the sandbox'"'"'s Firecracker process read from / wrote to storage (/proc/<pid>/io)";
              [$s[] | point(.; "read"; .rb), point(.; "write"; .wb)]),
            sum("sandbox.host.disk.operations"; "{operation}";
              "Completed read / write requests on the sandbox rootfs NBD device (/sys/block/nbdN/stat)";
              [$s[] | select(.r != "-") | point(.; "read"; .r), point(.; "write"; .w)]),
            sum("sandbox.host.network.io"; "By";
              "Bytes received and sent by the sandbox network namespace uplink";
              [$s[] | select(.rx != "-" and .tx != "-") | .dev = "eth0" | point(.; "rx"; .rx), point(.; "tx"; .tx)])
          ] | map(select(.sum.dataPoints | length > 0))}]}]}'
}

# DRY_RUN=1：只采集一次并打印 OTLP JSON，不推送（排障用）。
if [ "${DRY_RUN:-0}" = 1 ]; then
  scan
  [ "${#OUT[@]}" -gt 0 ] && printf '%s\n' "${OUT[@]}" | to_otlp "${EPOCHREALTIME/./}000"
  exit 0
fi

log "node=$NODE endpoint=$ENDPOINT interval=${INTERVAL}s"
rm -f /tmp/metrics-ready
interval_us=$((INTERVAL * 1000000))
while :; do
  now="${EPOCHREALTIME/./}000"
  scan
  count="${#OUT[@]}"
  if [ "$count" -gt 0 ]; then
    code="$(printf '%s\n' "${OUT[@]}" | to_otlp "$now" |
      curl -s -m 10 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data-binary @- "$ENDPOINT")"
    rc=$?
    if [ "$rc" -ne 0 ] || [ "$code" != 200 ]; then
      rm -f /tmp/metrics-ready
      log "push failed: HTTP $code (exit $rc)"
    else
      touch /tmp/metrics-ready
    fi
  else
    # 空闲节点无需构造指标；完成一次采样即可就绪。
    touch /tmp/metrics-ready
  fi
  if [ "$count" != "$last_count" ]; then
    log "$count sandbox(es) on this node"
    last_count="$count"
  fi
  # 按时钟边界采样，避免扫描和上报耗时累积到下一轮间隔。
  remaining_us=$((interval_us - ${EPOCHREALTIME/./} % interval_us))
  printf -v delay '%d.%06d' "$((remaining_us / 1000000))" "$((remaining_us % 1000000))"
  sleep "$delay"
done
