#!/bin/bash
# 节点本地队列只发送完整批次。用文件名作去重 token，写入成功才删除。
set -eu
shopt -s nullglob
cd /queue
while true; do
  for batch in *.jsonl; do
    [[ $batch =~ ^[0-9]+-[a-f0-9]{32}\.jsonl$ ]] || continue
    if ! curl -fsS --connect-timeout 3 --max-time 15 --config - \
        --data-binary "@$batch" --output /dev/null \
        "http://clickhouse:8123/?query=INSERT%20INTO%20default.sandbox_egress_local%20FORMAT%20JSONEachRow&async_insert=0&insert_deduplicate=1&insert_deduplication_token=$batch" <<<"user = \"egress_audit_writer:$AUDIT_PASSWORD\""; then
      echo 'ClickHouse write failed; retaining batch for retry' >&2
      sleep 5
      break
    fi
    rm -- "$batch"
  done
  sleep 1
done
