# 多节点验收

[English](../verification.md) | **简体中文**

## 步骤

检查 `kubectl` 使用目标 AKS 上下文，准备 `jq`、`curl`、Python ≥ 3.10 和 `uv`。验收脚本固定 Python SDK 2.68.1。[发布验收清单](release.md)单独跟踪全新安装、HTTPS、伸缩和清理。以下端口转发请在独立终端中执行，验收后退出该终端，停止转发并清除管理员令牌。

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
export E2B_ADMIN_TOKEN=$(kubectl -n e2b get secret e2b-secrets -o jsonpath='{.data.ADMIN_TOKEN}' | base64 -d)

# 无域名时公网入口丢弃管理员令牌，管理接口经 port-forward 访问
kubectl -n e2b port-forward svc/api 8080:80 >/dev/null &
forward_pid=$!
trap 'kill "$forward_pid" 2>/dev/null || true; unset E2B_ADMIN_TOKEN E2B_ADMIN_API_URL' EXIT
export E2B_ADMIN_API_URL=http://127.0.0.1:8080
curl -fsS --retry 8 --retry-connrefused --retry-delay 1 "$E2B_ADMIN_API_URL/health" >/dev/null

# 1. api 发现的沙箱节点（应 ≥ 2 个 ready）
curl -s "$E2B_ADMIN_API_URL/nodes" -H "X-Admin-Token: $E2B_ADMIN_TOKEN" | jq '.[] | {id, status}'

# 2. 并发创建沙箱，逐个验证命令、文件、端口，确认分布在 ≥ 2 个节点；再验证暂停/恢复
uv run scripts/verify-multinode.py --count 8
```

脚本通过 kubectl 读取每个沙箱节点上的 Firecracker 进程（`--api-sock /tmp/fc-<sandboxID>-*.sock`）来确定沙箱位于哪个节点。`/nodes` 返回的 `sandboxCount` 是周期同步的指标，沙箱 `clientID` 是固定的兼容值，两者都不能用来即时判断。

每个沙箱的检查项：

| 检查 | 路径 |
|---|---|
| `commands.run` | SDK → Envoy Gateway → client-proxy → 节点 :5007 → envd |
| `files.write` / `files.read` | 同上 |
| 沙箱内 `python3 -m http.server 8000`，从外部访问 `get_host(8000)` | `8000-<id>.<domain>` → client-proxy → 节点 → 沙箱端口 |
| `pause()` 后 `Sandbox.connect()`，读回暂停前写入的文件 | 快照写入 Blob，恢复时由 api 重新调度 |

### 只读检查和性能报告

准备好上述环境后，在维护窗口的**不同阶段**执行以下检查。它们不会创建或终止沙箱，会核对 Kubernetes 节点清单、API 发现、节点就绪、缩容保护、Firecracker 实际落点、运行中与启动中沙箱数量及未完成工作。检查只反映当前时刻；维护前须另行停接请求并检查构建任务。

```bash
# 演练前或自然缩容后，要求恰好两个空闲、就绪的节点。
uv run scripts/verify-multinode.py --check-idle --expect-nodes 2
# 运维人员已手动排空主机后：
uv run scripts/verify-multinode.py --check-drained
```

只读检查或负载验收都可以加 `--min-zones 2` 检查实际 AKS 可用区标签。负载模式只统计真正接到测试沙箱的主机。三区示例需调整要求的节点数和区数。见[可用区演练](advanced.md#可用区与维护)。

在授权窗口做性能测试时，给创建八个沙箱的命令加上 `--report-json run.verification.json`，目标文件必须尚不存在。报告包含 UTC 时间、SDK 版本、测试模式、通过和失败数、匿名节点分布、成功 `create()` 及成功创建加完整检查两组样本的最近秩 P50/P95/P99、每次暂停和连接耗时、清理失败数。扩容模式单独记录到额外沙箱验证完成为止的耗时。报告不含部署和沙箱标识、URL、模板名、原始错误及凭据。终端日志更详细，需妥善保管。请固定机型、模板、客户端位置和并发度后重复测量，少量样本无法证明服务等级目标。

### 可选：迁移与伸缩验收

仅在授权维护窗口执行。先准备上面的 SDK 环境。每项测试都有 Azure 计算成本，双向恢复会暂时限制沙箱放置，负载测试可能增加节点数。

1. 仅在原池仍使用 D4ds_v6、需要迁移前验证时，按[临时池步骤](../../terraform/d4s-test/README.zh-CN.md)创建单节点测试池，确认不影响常规池的 `orch-capacity`。运行 `uv run scripts/verify-multinode.py --count 6 --min-nodes 3 --require-node-prefix aks-d4stest- --d4s-round-trip --io-seconds 120`。同一沙箱依次在 D4s_v6 和 D4ds_v6 写入、同步并读回数据，每次暂停后在另一种机型上核对 SHA-256。每段默认 120 秒、最高 300 秒，反复覆盖最多 16 MiB 文件，每秒最多 4 次 1 MiB 写入；日志中的 P95 为来宾系统写入和 `fsync` 耗时，不代表裸盘吞吐上限。正式池已使用 D4s_v6 时，直接运行 `uv run scripts/verify-multinode.py --count 8 --force-cross-node`，无需额外建池。
2. 排空并销毁测试池。确认常规 orch 池恰好 2 台就绪且无运行中的沙箱，伸缩控制器启用、最大节点 ≥ 3、团队并发配额 ≥ 15。默认每节点 6 GiB 大页、余量 6 GiB，运行 `uv run scripts/verify-multinode.py --expect-scale-up --count 14`。14 个 512 MiB 沙箱保持负载，等待占位增加及第三台节点就绪，再创建 1 个沙箱检查真实落点、命令、文件和端口。脚本不直接扩容，结束时清理测试沙箱，节点仍遵守正常的缩容延迟。若修改模板内存、余量或池范围，按[扩容计算](operations.md#沙箱节点自动伸缩orch-节点池)调整数量。

历次实测结果见[实测与验收记录](reports/multinode-eastus2.md)。

## 历史验收记录

- [x] 按已知 IP、时段和团队反查专用测试沙箱：2026-12-08 07:23–07:28 UTC，`aks-e2b` 两个沙箱分别产生一条 DNS 放行和一条 UDP/443 阻断；线上 `Egress review` 对每个 IP 各返回 2 个 Sandbox ID。见[按需验收命令](abuse-monitoring.md#在最近一小时生成可核对的审计记录)。
- [x] **常驻采集，多节点 HTTPS**（2026-12-08 07:46 UTC）：`sandbox-egress-audit`（当时的独立 DaemonSet，现为 `sandbox-node-collector` 的 `tracer` 容器）在两个 orchestrator 节点均就绪。`ilvmorizz2q3wdwhxo19w` 使用默认网络，在 `vmss000000`；`i48weainmh3qp6uwedduz` 使用域名白名单，在 `vmss000001`。两者访问 Dashboard `/api/healthz` 均返回 200，按域名查询线上接口返回两个 ID（各放行 1 次）。后者还向同一公网 IP 发起带 `blocked.audit.invalid` SNI 的连接；未通过白名单，按此域名查到同一沙箱的 `0 / 1` 放行/全部判定。三条记录的 `router_id=aks-tcp-firewall`，均由节点常驻采集产生，未运行 UDP 入库脚本生成这些记录。

- [x] 原低成本默认配置（2 × D4ds_v6，hugepages 3072 页 = 6 GiB/节点）上，`--count 8` 于 2026-12-07（v0.31.0）和 2026-12-13（v0.32.0）通过。当前 D4s_v6 机型在已有 AKS 1.34.12 集群上于 2026-12-23 通过 `--count 8 --force-cross-node`。
- [x] 同一默认值下 `--count 16` 全部成功（每节点约 12 个 512 MiB 沙箱）：2026-12-16 把团队并发上限改为 24（`.env` 的 `TEAM_CONCURRENT_SANDBOXES`）后通过，见[团队并发上限 24 验收](reports/multinode-eastus2.md#团队并发上限-24-验收eastus22026-12-16)
- [x] Redis Balanced_B0 非 HA 下 api、orchestrator 工作正常（2026-12-13 的验收即在此配置上完成）
- [x] orch 池扩容 2 → 3，新节点自动被 api 发现并承载沙箱；空闲后缩回 2（2026-12-16，见[沙箱节点自动伸缩验收](reports/multinode-eastus2.md#沙箱节点自动伸缩验收eastus22026-12-16)）
- [x] 把一个节点标记为 `draining`（见 operations.md），之后新建的沙箱都落在其他节点（2026-12-13）
