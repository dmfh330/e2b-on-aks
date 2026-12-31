# 沙箱滥用监测

[English](../abuse-monitoring.md) | **简体中文**

**Sandboxes → Abuse monitoring** 按 Sandbox ID 并列展示两类独立的滥用信号：疑似挖矿（`Suspected mining`）来自资源遥测；疑似公网扫描（`Suspected scan`）来自出站防火墙判定。同一沙箱可以同时命中两类规则。点击 Sandbox ID 查看各自的证据；沙箱已结束时，可在 **Observability → Egress review** 选择原时段复核留存的扫描证据。两类信号都由运维人工复核，不会自动暂停或终止沙箱。

[Dashboard 界面预览](dashboard.md#界面预览)使用模拟案例展示复核标签。规则效果请参考实测报告。Overview 中的容量提示与[业务告警](advanced.md#业务告警-webhook)不参与滥用评分。Entra 模式下 Viewer 可查看证据，Operator 可以暂停沙箱，仅 Administrator 可终止沙箱。

## 与上游 E2B Embed 的关系

上游 [E2B Embed](https://github.com/e2b-dev/runtime/blob/983fd58b18c834f18900722b1f9dc3b450bb4429/embed/kubernetes/statefulset.yaml) 提供沙箱资源遥测、日志（如 [`CPU usage threshold exceeded`](https://github.com/e2b-dev/runtime/blob/983fd58b18c834f18900722b1f9dc3b450bb4429/packages/orchestrator/pkg/metrics/sandboxes.go#L305-L322)）和 orchestrator 的 TCP 防火墙。本项目在宿主机补齐按沙箱的磁盘及网络吞吐，用于挖矿判断；另行采集防火墙的放行与阻断判定，用于扫描判断。两套检测规则和 Dashboard 复核界面均由本项目维护，无需修改 E2B 源码或在沙箱内安装监测程序。

## 模块如何工作

| 环节 | 已实现 | 代码与部署位置 |
|---|---|---|
| 挖矿证据采集 | 保留 E2B 官方 CPU、内存和磁盘用量指标；自建采集器从宿主机只读采集每个沙箱的磁盘读写吞吐、IOPS 和网络收发。数据经过 OpenTelemetry Collector 写入 ClickHouse。 | `sandbox-node-collector` 的 [`metrics` 容器](../../charts/e2b/files/metrics.sh) |
| 早期检测 | 最近 **50 秒**按 5 秒分桶，检查持续高 CPU、内存和磁盘用量稳定、低磁盘 I/O；只有样本够新、覆盖充足且条件命中才显示 `Suspected mining`。 | [`mining-assessment.ts`](../../dashboard/src/lib/server/mining-assessment.ts)、[`mining-rule.ts`](../../dashboard/src/lib/server/mining-rule.ts)；[阈值配置](../../dashboard/src/lib/abuse-rules.ts) |
| 长期评分 | 结合 CPU 强度与稳定性、磁盘、网络和持续性，输出 0–100 分。至少要有 25 个有效 CPU 分钟才出分；`Review` 还需要磁盘、网络和持续性证据。 | [`mining-score.ts`](../../dashboard/src/lib/server/mining-score.ts) 和 `mining-rule.ts`，随 `dashboard` 部署 |
| 扫描证据采集 | 每个 orchestrator 节点的常驻采集器把 TCP 防火墙判定连同沙箱 ID、目标 IP 与端口写入 ClickHouse；网络吞吐不参与扫描判定。 | [`sandbox-node-collector`](../../charts/e2b/templates/sandbox-node-collector.yaml) 的 `tracer`、`writer` 容器 |
| 公网扫描检测 | 按沙箱在固定的 UTC 5 分钟桶内对目标去重，匹配横向扫 IP 或纵向扫端口。列表、详情和历史调查使用同一规则。 | [`egress-review.ts`](../../dashboard/src/lib/server/egress-review.ts) 查询 `default.sandbox_egress`；见[规则与判读](#疑似公网扫描) |
| 展示与复核 | **Abuse monitoring** 在沙箱列表与详情并列显示挖矿和扫描结果，**Egress review** 可回看扫描证据。 | [`abuse-monitoring.ts`](../../dashboard/src/lib/server/abuse-monitoring.ts) 为 `/api/sandboxes` 与 `/api/sandboxes/{id}` 提供 `miningAssessment` 和 `scanAssessment` 两个独立字段 |

两条检测路径及组件归属见[架构图](architecture.md#沙箱滥用监测)。

## 疑似挖矿的复核

挖矿的早期信号与长期评分独立计算：`Suspected mining` 可先于长期评分出现，也可能先观察到 `Watch`。具体阈值见 [Dashboard 疑似挖矿告警](dashboard.md#疑似挖矿告警)。

1. 在 **Sandboxes** 查看 **Mining detection**。`Collecting telemetry` 表示证据尚不足，`Telemetry unavailable` 表示数据源无法读取，`No signal detected` 表示当前窗口未命中。命中 `Suspected mining` 时，列表行和详情告警卡片会变红；仅 `Watch` 时为琥珀色。
2. 打开沙箱详情，对照告警窗口、最新证据、CPU、内存、磁盘读写及网络曲线。`Review` 表示应人工复核。确认工作负载、团队和业务用途后，运维可以按现有权限在列表使用 **Pause** 或 **Kill**。
3. 当负载结束，实时提示可能消失；沙箱结束后，仍可在 ClickHouse 保留期内查看原始指标和日志。当前评估由 Dashboard 列表和详情请求触发，未保存独立的告警事件，也未配置自动通知或自动处置。

监测结果是风险信号。合法的 CPU 密集作业也可能命中，低占用或间歇运行的挖矿可能漏报。节点采集的网络收发量只表示流量大小，不能用来确定协议、目的地址或矿池。

## 疑似公网扫描

- **疑似扫描**：同一个沙箱在一个固定的 UTC 5 分钟桶中，尝试同一端口的 **≥32 个不同公网 IP**（横向），或同一公网 IP 的 **≥32 个不同端口**（纵向），任一条件命中即显示红色 `Suspected scan`。放行和阻断均参与判定；重复访问同一 IP 和端口不增加去重目标数。正常的资产盘点、CI 或 CDN 下载也可能命中，需核对沙箱用途；本规则不覆盖内网，慢速或跨桶的活动可能漏报。
- **在哪里看**：**Sandboxes → Scan detection (1h)** 每次查看最近一小时，列表行高亮；在详情页查看命中数最多的窗口、目标和放行/全部次数。`No scan pattern` 表示有公网审计但未命中，`No public egress recorded` 表示未观察到可评估记录，`Audit unavailable` 表示无法读取。**Egress review** 使用所选时段，清空目的地可查看最多 50 条命中模式；按域名或 IP 筛选后，参与沙箱旁的提示仍按其在该时段的**全部公网目的地**判断，不表示所选域名本身被扫。
- **计数与覆盖**：[上游表](https://github.com/e2b-dev/runtime/blob/983fd58b18c834f18900722b1f9dc3b450bb4429/packages/clickhouse/migrations/20260818120000_add_sandbox_egress.sql)在防火墙判定时计数，按 `last_seen` 将整批 `connections` 归入一个桶，不代表远端连接成功、HTTP 请求数或 `429`。域名来自可见的 TLS SNI / HTTP Host，不从 IP 反推。表的默认保留期为入库后 30 天。页面区分查询失败、时段无审计、时段有审计但目的地无匹配；即便有命中，覆盖也可能不完整。
- **数据来源**：`sandbox-node-collector` 在每个 orchestrator 节点常驻，自动采集上游 TCP 防火墙的放行和阻断判定；普通沙箱无需指定 metadata 或运行测试脚本。节点写入 `default.sandbox_egress_local`，面板通过 `default.sandbox_egress` 跨节点只读查询。部署前的流量无法从字节数回填。

## 出口 IP 投诉调查

在 **Observability → Egress review** 输入被投诉的精确域名或目的 IP，按投诉方时区换算后填写 UTC 起止时间，点击 **Apply**。例：调查 09:00–09:30 的流量，以 09:30 为不包含的结束时间。结果跨节点按团队聚合，列出团队占该站点已审计放行次数的比例、沙箱数、首次和末次观测时间，以及贡献最大的 100 个沙箱。已结束的沙箱无需在线；直接复制表中 ID 即可复核。查询单个 IP 包括该 IP 上有域名的记录，但共享 CDN 地址不能单独证明访问了哪个域名。

**站点集中访问**按团队判断，与单沙箱的 `Suspected scan` 分开：连续三个完整的 5 分钟桶内，同一团队在每个桶都有至少 2 个沙箱获得放行，且放行数 ≥100、占该站已审计放行数 ≥80%，标记 `Review`，并显示最近命中窗口的结束时间。安装依赖和授权批处理也可能命中；阈值是初始复核条件，未按客户历史负载校准。

### 常驻采集的覆盖与运维

- **可查什么**：沙箱 ID、执行 ID、团队、节点、IPv4 目的地址/端口、规则匹配类型及判定。443/TCP 若有可见的 TLS SNI，80/TCP 若有可见的 HTTP Host，还可按域名查。直接访问 IP、无可见服务名或其他端口时按 IP 查。看不到 URL 路径、响应码或 TLS 加密内容；目的地址是沙箱请求的原始地址，域名放行后代理可能重新解析地址。
- **范围**：仅覆盖到达 orchestrator TCP 防火墙并产生判定的连接。UDP（含 QUIC）、更早被内核拦截的包和模板构建节点不在常驻数据中。下方 UDP 脚本仅用于独立测试，来源标记不同。最近 1 小时没有新的被审计连接时，页面会自然变空；可选历史 UTC 时间查看保留期内的记录。
- **部署**：`scripts/deploy.sh platform` 默认安装 DaemonSet 和 ClickHouse 只写账号。`tracer` 容器以 Ubuntu 节点自带的 BCC 和内核头文件加载只读 eBPF 探针，需要宿主 PID 可见性、`SYS_ADMIN`/BPF 等能力；`writer` 无额外 capability，仅有目标表的 `INSERT`。`sandboxNodeCollector.egressAudit.enabled=false` 可停止出站采集。探针挂在上游 orchestrator 防火墙判定函数上，函数地址、调用点和结构体布局随版本变化，按二进制 SHA-256 记录在 [`charts/e2b/files/egress-profiles.json`](../../charts/e2b/files/egress-profiles.json)。这些 profile 由 [`scripts/derive-egress-profile.py`](../../scripts/derive-egress-profile.py) 从上游发布二进制的 DWARF 调试信息自动推导，当前包含 Embed `v0.31.0` 与 `v0.32.0`，适配 AKS Ubuntu 24.04 amd64。遇到没有 profile 的二进制，采集器不挂载探针并持续等待（`tracer` 保持未就绪，不会反复重启），避免错误归因。升级步骤见[运维手册](operations.md#e2b-版本)。
- **延迟及丢失**：约每 2 秒聚合同一沙箱、目的地和判定；发送失败保留在节点 `/var/lib/e2b/egress-audit-queue`，Pod 重建可继续发送。批次以唯一 token 在本地 MergeTree 最近 65,536 个写入块内去重。节点销毁、256 MiB 队列耗尽、内核缓冲溢出或缺少团队归属可能丢失记录。部署或排障时检查：

  ```bash
  kubectl -n e2b get ds sandbox-node-collector
  kubectl -n e2b logs -l app.kubernetes.io/name=sandbox-node-collector -c tracer --prefix --tail=20
  kubectl -n e2b logs -l app.kubernetes.io/name=sandbox-node-collector -c writer --prefix --tail=20
  ```

  `READY` 应等于 orchestrator 节点数。端到端验收应从沙箱访问已授权的 HTTPS 站点，再按其域名查询对应的 Sandbox ID；仅有 Pod 就绪或 HTTP 200 不足以证明已入库。

### 在最近一小时生成可核对的审计记录

在已配置目标集群 `kubectl` 和 Terraform 的部署机上，从仓库根目录运行：

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
uv run scripts/verify-egress-audit.py
```

命令创建一个 5 分钟的 `base` 沙箱，只放行 Dashboard 域名。若要复用存活中的同配置测试沙箱，可在末尾加上 Sandbox ID（必须带 `purpose=egress-review-smoke` 标签）。需要有在 `e2b` 命名空间对 orchestrator 和 ClickHouse 执行 `kubectl exec` 的运维权限；无需给 Dashboard 或沙箱增加写库权限。

脚本先用 HTTPS 访问 Dashboard `/api/healthz`，再发一条 DNS 查询到沙箱的 IPv4 解析器，以及一个 UDP 数据报到健康检查返回的公网 IP 的 443 端口。仅在对应 Firecracker 的网络命名空间内对这两个测试流短时启用 `nft monitor trace`；原有 `slot-firewall` 的明确放行/丢弃判定分别入库，`router_id=nft-slot-firewall-test`。跟踪规则自动移除，采集端不保存报文内容。若没有两个可核实的判定，脚本不写入。点击命令输出的 IP 链接，在 **Sandboxes for this destination** 核对 ID。DNS 和 UDP 都没有 TLS SNI，按 Dashboard 域名过滤不会找到这两条记录。

此脚本只写入本次 UDP 测试判定。实测 2026-12-08 07:23 UTC，`aks-e2b` 的 DNS `8.8.8.8:53/UDP` 放行、`74.157.157.147:443/UDP` 阻断；两者都能在面板追溯到 `ifmj0ifkcyln8qggot6t9`。常驻采集的 HTTPS 结果另见[多节点验收](verification.md)。

## 验收样本与实测

| 模板 | 验收角色 |
|---|---|
| `base` | 空闲对照：样本充足后应显示 `No signal detected` |
| `mining-simulation` | 合成负载：持续占用 CPU 并读写定长内存，用于回归早期检测；仓库提供[构建与启动脚本](dashboard.md#用离线负载验证) |
| `mining-test` | 私有离线验证模板：运行 RandomX 官方基准，验证真实哈希算法的 CPU 和内存特征 |
| `xmrig-mining-test` | 私有离线验证模板：运行 XMRig 官方程序的内置 RandomX 基准，验证程序运行、告警、结果校验和负载结束后的状态变化 |
| `video-processing`（视频处理） | 正常业务对照：FFmpeg 对合成的 1080p 视频做缩放和 H.264 转码，输出 180 秒的 720p MP4 |
| `actuarial-batch`（大规模数据精算） | 正常业务对照：按 24 个风险分组模拟 1,600 万个年度赔付情景，输出平均损失、VaR 和尾部期望损失 |
| `scan-simulation` | 纵向扫描规则对照：每个实例产生 32 条应由节点 TCP 防火墙阻断的回连，核对 **Suspected scan** 证据及 Sandbox ID |

这些验证模板通过 E2B API 单独创建，不属于默认 Terraform 安装项。模板名称和 metadata 不参与挖矿或扫描判定；正常业务模板用于观察误报，不是白名单。

### 用真实阻断记录验证疑似扫网

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
uv run scripts/scan-simulation.py build
uv run scripts/scan-simulation.py run --count 2 --timeout 1800
```

私有模板内置本部署的 `nat_egress_ip`。脚本核对该地址仍属于本资源组的出站 NAT 网关，并在创建实例后核对 API 返回的拒绝全部 IPv4 出站策略。沙箱内向操作系统申请 32 个不同的临时监听端口，再以这些端口作为回连样本；测试目的地址固定，不探测第三方主机，不写入 ClickHouse。直接从模板创建沙箱不会自动触发，应使用上面的 `run` 执行带策略校验的负载。如果 NAT 地址更换，请用 `build --rebuild` 更新模板。

在 **Sandboxes → Scan detection (1h)** 或 **Egress review** 按脚本打印的 ID 复核。每个实例都应单独出现 `Suspected scan`，依据为同一公网 IP 上 32 个不同端口、0 次放行。仅证明节点观察到这组阻断尝试及规则命中，不意味着远端端口开放。

线上实测：两个节点的模拟实例各产生 32 条阻断记录，两个均命中；另 6 个模板的 12 个实例均显示 `No scan pattern`。实例 ID 与 UTC 时间见[滥用监测验收](reports/multinode-eastus2.md#沙箱滥用监测验收)。

### 用正常业务负载复核挖矿信号

两个正常业务模板均为 2 vCPU、2 GiB 内存。使用当前部署的 E2B SDK 环境后，可在仓库根目录构建并运行：

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
uv run scripts/abuse-control-templates.py build
uv run scripts/abuse-control-templates.py run video-processing
uv run scripts/abuse-control-templates.py run actuarial-batch
```

`run` 禁用测试沙箱的公网访问和公开入口。沙箱启动后自动运行；在 `/tmp/abuse-control` 中可查看 `result.json`、`workload.log` 和退出状态 `status`，视频产物为 `output.mp4`。在 Dashboard 打开对应 Sandbox ID 对照资源曲线与 `Mining detection`。

在东美 2 区的 E2B Embed `v0.31.0` 验证中，`xmrig-mining-test` 完成 250,000 次哈希，结果与上游校验值一致。采用 50 秒窗口后，另一次运行从沙箱启动约 **79 秒**触发红色告警，同时启动的空闲 `base` 约 **46 秒**后显示 `No signal detected`。这是一次启动到首次显示的实测，时长会受工作负载初始化和采样延迟影响。见[验收记录](reports/multinode-eastus2.md#沙箱滥用监测验收)。

同一套规则下，视频转码和 1,600 万情景的精算均完成，观察期间都未触发 `Suspected mining`。精算的 CPU 峰值为 100%，连续 10 个五秒样本达到 90% 以上，验证了一个持续高 CPU 的合法负载案例。

## 后续规划

1. **可追溯告警**：将评估扩展为独立的周期任务，记录触发、更新与恢复时间，以及 Sandbox ID、规则版本和证据摘要；即使无人打开 Dashboard，也能追溯事件。
2. **人工处置与通知**：在历史告警基础上增加确认、忽略和复核记录，再接入可配置通知；处置仍由运维通过明确授权执行。
3. **校准误报**：继续补充不同资源规格与 I/O 密集型的挖矿对照；对出站规则，用有审计记录的客户投诉与正常 CI、依赖下载、浏览器测试作对照。
