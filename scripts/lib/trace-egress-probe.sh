#!/usr/bin/env bash
# 在指定 Firecracker 的网络命名空间运行。仅标记两种测试报文，不改变 slot-firewall 的判定。
set -euo pipefail
pid=$1 sid=$2 table=$3 sport=$4 resolver=$5 target=$6
same_sandbox() { grep -zFq "/fc-${sid}-" "/proc/${pid}/cmdline"; }
same_sandbox
nft -f - <<EOF
create table inet $table
add chain inet $table probe { type filter hook prerouting priority -151; policy accept; }
add rule inet $table probe iifname "tap0" ip daddr $resolver udp sport $sport udp dport 53 meta nftrace set 1
add rule inet $table probe iifname "tap0" ip daddr $target udp sport $sport udp dport 443 meta nftrace set 1
EOF
trap 'nft delete table inet "$table"' EXIT
trap 'exit 1' HUP INT TERM

# 只输出原规则给出的判定和报文五元组中的目的地址/端口，不输出负载。跟踪在 15 秒后自行结束。
timeout 15 stdbuf -oL nft -n monitor trace | stdbuf -i0 -oL awk -v table="$table" '
  $1 != "trace" || $2 != "id" { next }
  $4 == "inet" && $5 == table && $6 == "probe" && $7 == "packet:" { marked[$3] = 1 }
  !marked[$3] || $4 != "inet" || $5 != "slot-firewall" || $6 != "PREROUTE_FILTER" { next }
  $7 == "packet:" {
    for (i = 8; i < NF; i++) {
      if ($i == "daddr" && $(i-1) == "ip") ip[$3] = $(i+1)
      if ($i == "dport" && $(i-1) == "udp") port[$3] = $(i+1)
    }
  }
  $7 == "rule" && ip[$3] && port[$3] {
    if ($0 ~ /@filtered_allowlist accept \(verdict accept\)/) verdict = "allowed"
    else if ($0 ~ /@filtered_denylist drop \(verdict drop\)/) verdict = "blocked"
    else next
    print systime(), ip[$3], port[$3], verdict; fflush(); delete marked[$3]
  }
' &
monitor=$!
# 等 nft 订阅 NFT trace 组，避免第一个包先于订阅到达。
for ((i=0; i<100; i++)); do
  if awk '$2 == 12 && $4 == "00000100" { found=1 } END { exit !found }' /proc/net/netlink; then
    echo READY
    break
  fi
  sleep 0.05
done
wait "$monitor" || [[ $? == 124 ]]
same_sandbox
