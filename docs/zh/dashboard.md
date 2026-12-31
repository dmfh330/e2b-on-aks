# Dashboard

[English](../dashboard.md) | **简体中文**

这是 E2B on AKS 自建的管理控制台，代码在 `dashboard/`，由 Azure Container Apps 托管。它通过 E2B 官方 API 管理沙箱和节点，从 ClickHouse 读取资源指标、宿主机磁盘 I/O 与网络吞吐，以及按沙箱归属的出站防火墙判定，为[沙箱滥用监测](abuse-monitoring.md)提供挖矿与公网扫描的复核入口。它与 E2B Embed 自带的 Dashboard 是不同的应用，版本由本仓库独立更新。详见[组件归属](architecture.md#组件归属)。

| 页面 | 内容 | 操作 |
|---|---|---|
| Overview（概览） | API 健康、就绪节点、估算沙箱内存余量、运行中/已暂停沙箱数、模板数、各节点负载及最近一小时团队并发和启动速率 | — |
| Quickstart（快速上手） | 用 curl、E2B CLI、Python SDK、JavaScript SDK 调用本部署的示例：先给出环境变量（API URL、域名，无域名模式另有 `E2B_SANDBOX_URL`，按当前部署自动填写；API key 是占位符），再按创建、列出、查询、延长超时、读写文件、暂停/恢复、销毁等步骤分标签页列出代码。右上角可切换模板（默认 `base`），示例中的模板名随之替换。代码块带语法高亮（随亮色/暗色主题切换），可一键复制，见下文 [Quickstart 页面](#quickstart-页面) | 只读 |
| Sandboxes（沙箱） | 全部运行中与已暂停的沙箱。**Source template** 列显示来源模板名称和 ID，可按任一项搜索；无法解析名称时仍显示 ID。列表还显示所在节点、规格、启动/到期时间，并分别高亮疑似挖矿和疑似公网扫描。点击 Sandbox ID 查看触发依据。 | 暂停、终止 |
| Sandbox detail（沙箱详情） | 状态、模板、所在节点、envd 版本、启动/到期时间、磁盘大小、metadata；**Abuse monitoring** 展示挖矿和公网扫描的独立判定与证据；CPU、内存（Used / Cache，Total 为虚线参考线）、磁盘三张时序图（沙箱整个生命周期）；宿主机侧的磁盘读写吞吐（Disk throughput）、磁盘请求数（Disk operations）与网络吞吐（Network throughput）三张时序图；沙箱日志（按级别筛选、关键字搜索、向前翻页，运行中每 10 秒刷新）。见下文 [Observability 页面](#observability-页面与沙箱详情页) | 只读 |
| Observability（可观测性） | Overview、Sandboxes、Lifecycle、Host、Services、Logs、Network、Egress review、Storage。查看沙箱与服务遥测，按目的地和投诉时间追溯出站审计；筛选条件保存在 URL 中。见下文 [Observability 页面](#observability-页面与沙箱详情页) | 只读 |
| Nodes（节点） | orchestrator 状态、standby 持有者、未完成工作、版本、创建计数及资源使用情况 | 没有 standby 持有者的节点可设为 ready / standby / draining |
| Templates（模板） | 团队可用的模板、构建状态、规格、启动次数 | — |
| Azure Resources（Azure 资源） | AKS 集群与各节点池（规格、节点数、自动伸缩范围、电源状态），资源组内全部资源：按资源类型分组筛选（默认「All」），每种类型显示 Azure 官方图标，资源名后的外链图标在新窗口打开该资源的 Azure 门户页面 | — |
| Database（数据库） | 侧边栏「Database」菜单组按 schema 列出 E2B PostgreSQL 中的全部表和视图；「All tables」页显示每个表的类型、列数、行数和注释。点开表后有 Data（数据）和 Structure（结构）两个标签页，见下文 [Database 页面](#database-页面) | 只读：搜索、筛选、排序、翻页、查看行详情 |

数据默认每 10 秒自动刷新（运行中的沙箱详情指标 5 秒、模板 30 秒、Azure 资源 60 秒；数据库表数据不自动刷新，表列表 30 秒）。界面文字全部为英文（见根目录 `AGENTS.md` 的语言要求）。

## 界面预览

以下截图使用[本地截图脚本](../../scripts/capture-dashboard.py)中的模拟数据。实际测量结果请看[实测报告](reports/README.md)。

![Overview 展示两台就绪主机、剩余沙箱内存及最近一小时负载](/screens/overview.png)

<details>
<summary>Nodes、Sandboxes、Observability 和 Sandbox detail</summary>

![Orchestrator 和可用大页](/screens/nodes.png)

![Sandboxes 和 Abuse monitoring](/screens/sandboxes.png)

![团队活动与沙箱指标](/screens/observability.png)

![沙箱资源使用历史](/screens/detail.png)

![Entra 管理员的构建窗口](/screens/build-window.png)

</details>

### 如何看沙箱容量

**Est. headroom** 汇总所有 `ready` 节点的剩余大页容量。每个节点从总容量中扣除已分配沙箱内存与已使用加已预定大页内存两者的较大值。下方标注单台节点的最大剩余量，因为单个沙箱要能放进一台主机。样本不完整时显示 **Unknown**。估算未计 CPU、团队并发和调度限制，覆盖 E2B 发现的所有节点，包括临时池。

就绪节点少于两台或没有就绪节点可容纳 512 MiB 时，Overview 会显示实时提示。另行配置的 Azure Monitor 告警见[运维手册](operations.md#告警)。团队图表每 30 秒刷新，容量表每 10 秒刷新。**Nodes** 禁止直接修改有持有者的 standby 节点。服务端写入前会再次核对，遇到冲突返回 HTTP 409。请等待发起维护的控制器或操作者解除该状态。

## 架构

```
浏览器 ──HTTPS──► Azure Container Apps（Next.js，公网 ingress）
  │  共享令牌或 Entra 会话                           │
  │                                                 ├─ Proxy 和路由层权限校验
  │                                                 ├─ E2B API（经 VNet 内部 LB；X-Admin-Token：/nodes…；X-API-Key：/v2/sandboxes…）
  │                                                 ├─ Azure Resource Manager（托管身份，资源组 Reader）
  │                                                 ├─ E2B PostgreSQL（只读会话，Database 页面）
  │                                                 └─ ClickHouse（只读账号 dashboard，经 VNet 访问内部 LB，Observability 页面）
```

- **前后端同一个 Next.js 应用**（App Router），代码在 `dashboard/`。依赖管理和运行用 **Bun**，UI 用 **shadcn/ui**（base-nova 风格，基于 Base UI）+ Tailwind CSS 4。
- **BFF 模式**：浏览器只访问同源的 `/api/*`，由服务端再去调用 E2B API 和 Azure ARM。E2B 管理员令牌、团队 API key、Azure 凭据只存在于服务端（Container App secret 和托管身份），不会下发到浏览器。
- 沙箱和节点管理使用 E2B 公开 API。可选的 **Build window** 只通过 AKS API 访问专用命名空间中的 ConfigMap。Database 仅管理员可访问，数据库浏览为只读。

### 鉴权

两种模式互斥。[Microsoft Entra 登录](advanced.md#microsoft-entra-登录)支持 Viewer、Operator 和 Administrator 角色，使用服务端签发的会话 Cookie。启用 Entra 后关闭共享令牌入口。写操作检查配置的 HTTPS 来源。服务端通过 API 路由包装函数在访问数据前复核身份与角色。

默认**共享令牌模式**（`DASHBOARD_AUTH_MODE=token`）下，持有 `DASHBOARD_TOKEN` 的用户拥有已开启功能的 Administrator 权限。构建控制需要 Entra。

1. 打开 dashboard 时进入 `/login`，输入 token。前端先用它请求 `/api/session` 验证，通过后存入浏览器 localStorage。
2. 之后前端每个 API 请求都由 `src/lib/client/api.ts` 统一加上 `Authorization: Bearer <token>`。
3. 服务端 `src/proxy.ts` 使用常数时间比较校验共享令牌。只有 `/api/healthz` 和 `/api/auth-mode` 两个 API 路由公开。
4. 收到 401 时前端会清掉 token 并回到登录页；侧边栏「Sign out」也会清掉 token。
5. 同一来源 IP 在 5 分钟内提交 20 次错误 token 后返回 429。失败登录和写操作（暂停、终止、节点状态）以 JSON 行写入日志（`audit` 字段，含来源 IP 和路径，不含 token），在 Log Analytics 中查询。计数在内存中，应用缩零或重启后清空。

所有响应带 CSP、HSTS、`X-Frame-Options: DENY`、`nosniff` 和 `Referrer-Policy` 头（`next.config.ts`）。页面引用外部来源的资源需要同步修改 CSP。

页面本身不含部署数据。浏览器通过已认证的 `/api/*` 请求获取数据。Entra 登录使用 `/auth/sign-in` 和 `/auth/callback`。

### API

| 方法 | 路径 | 上游调用 |
|---|---|---|
| GET | `/api/healthz` | —（无需 token） |
| GET | `/api/auth-mode` | 返回配置的登录方式，不含凭据 |
| GET / DELETE | `/api/session` | 验证身份（204），加 `?details=1` 返回角色与模式，或清除本地会话 |
| GET / POST | `/api/build-window` | 读取控制器报告；Entra 管理员可以使用资源版本提交限时请求。见[构建窗口](advanced.md#构建窗口)。 |
| GET | `/api/overview` | `GET /health`、`/nodes`、`/v2/sandboxes`、`/v2/templates` |
| GET | `/api/sandboxes` | `GET /v2/sandboxes?state=running,paused`（翻页）+ 每个节点的 `GET /nodes/{id}/sandboxes` 标注所在节点（每个节点的结果缓存 15 秒，模板别名缓存 30 秒）；附上 `miningAssessment` 和 `scanAssessment` |
| POST | `/api/sandboxes/{id}/pause` | `POST /sandboxes/{id}/pause` |
| DELETE | `/api/sandboxes/{id}` | `DELETE /sandboxes/{id}` |
| GET | `/api/nodes` | `GET /nodes` |
| POST | `/api/nodes/{id}` `{"status":"ready\|standby\|draining"}` | `POST /nodes/{id}` |
| GET | `/api/templates` | `GET /v2/templates`（翻页） |
| GET | `/api/sandboxes/{id}` | `GET /sandboxes/{id}`（去掉 `envdAccessToken` 等字段）+ 运行中时查 `/nodes/{id}/sandboxes` 标注所在节点；附上 `miningAssessment` 和 `scanAssessment`；不存在时返回 `{"sandbox": null}` |
| GET | `/api/sandboxes/{id}/metrics?range=` | `GET /sandboxes/{id}/metrics`（不带 `range` 时为沙箱整个生命周期） |
| GET | `/api/sandboxes/{id}/disk-io?range=` | 直接查 ClickHouse `otel.otel_metrics_sum` 中指标服务名 `sandbox-node-collector` 的 `sandbox.host.disk.io` / `sandbox.host.disk.operations`，按桶返回读写速率（`readBps`、`writeBps`、`readOps`、`writeOps`）和区间内总量；缺样时省略对应速率字段。不带 `range` 时为该沙箱有数据的整个区间。未配置 ClickHouse 时返回 `enabled: false` |
| GET | `/api/sandboxes/{id}/network-io?range=` | 查询同表的 `sandbox.host.network.io`，返回上联网卡的接收/发送字节速率（`rxBps`、`txBps`）和累计量，缺样时省略对应速率字段 |
| GET | `/api/sandboxes/{id}/logs` | `GET /v2/sandboxes/{id}/logs`。参数 `cursor`（毫秒时间戳）、`limit`（1–1000，默认 200）、`direction=forward\|backward`、`level=debug\|info\|warn\|error`（最低级别）、`search`（≤ 256 字符） |
| GET | `/api/sandboxes/metrics` | `GET /sandboxes/metrics?sandbox_ids=`（运行中沙箱，每批 100 个）：每个沙箱最新一次采样 |
| GET | `/api/metrics/team?range=1h\|6h\|24h\|7d\|30d` | `GET /teams/{teamID}/metrics` + `GET /teams/{teamID}/metrics/max`（`concurrent_sandboxes`、`sandbox_start_rate`） |
| GET | `/api/observability/{section}` | ClickHouse：`options`、`sandboxes`、`lifecycle`、`host`、`logs`、`network`、`services`、`breakdown`（需 `metric`）、`egress-review`、`storage`，对应下文的各个标签页。通用参数 `range`、`template`、`sandbox`、`service`、`host`、`level`、`type` |
| GET | `/api/connection` | —（返回 `apiUrl`、`domain`、`sandboxUrl`、`scheme`，供 Quickstart 页面生成示例；不含 API key 和管理 token） |
| GET | `/api/azure` | ARM：资源组资源列表、AKS 集群与节点池 |
| GET | `/api/db` | PostgreSQL：全部 schema 的表和视图（`pg_catalog`）、列数、行数 |
| GET | `/api/db/{schema}/{table}` | PostgreSQL：表结构（列、类型、默认值、注释、主键、唯一约束、外键、索引） |
| GET | `/api/db/{schema}/{table}/rows` | PostgreSQL：分页查询数据。参数 `limit`（≤ 500）、`offset`、`sort`、`dir=asc\|desc`、`q`（全列模糊搜索）、`filters`（JSON 数组，如 `[{"column":"status","op":"eq","value":"uploaded"}]`） |

非法的请求参数（例如 Sandbox ID 不是 1–64 位字母、数字或 `-`）返回 400。上游 4xx 原样返回（PostgreSQL 的输入错误，例如筛选值不是合法日期，也返回 400）。数据源未配置或暂时不可用（未设置 `CLICKHOUSE_URL` / `POSTGRES_CONNECTION_STRING`，PostgreSQL 连接失败、连接超时或正在重启）返回 503，其余 5xx 和网络错误返回 502。错误信息在 `{"error": "..."}` 中，前端用 toast 或错误条显示。

## Quickstart 页面

示例代码由 `src/lib/examples.ts` 生成，每个标签页的步骤按顺序执行，第一步创建的沙箱在后续步骤中复用，把所有步骤拼在一起就是一个可直接运行的脚本。

- **curl**：直接调用 E2B REST API（需要 `curl` 和 `jq`）。创建沙箱用 `POST /v2/sandboxes`，恢复用 `POST /v2/sandboxes/{id}/connect`，与最新 SDK 一致。文件读写直接访问沙箱内的 envd（`<scheme>://49983-<sandboxID>.<domain>/files`，请求头 `X-Access-Token` 填沙箱的 `envdAccessToken`）。执行命令走 envd 的 Connect 流式 RPC，不适合用 curl，页面提示改用 CLI 或 SDK。
- **E2B CLI**（`@e2b/cli`）：`sandbox` 系列命令和 `template list` 只需要 `E2B_API_KEY`，不需要 `e2b auth login`。
- **Python SDK**、**JavaScript SDK**（PyPI / npm 上的 `e2b`）：创建、执行命令、读写文件、列出、端口访问、延长超时、暂停/恢复、销毁。

环境变量与 `terraform -chdir=terraform/platform output -raw sdk_env` 的输出一致。团队 API key 按 BFF 的原则不下发到浏览器，示例里是占位符 `<your-team-api-key>`，用 `terraform -chdir=terraform/platform output -raw team_api_key` 获取。无域名模式下 `E2B_SANDBOX_URL` 取自 Container App 环境变量；没有注入时，如果 API 是 HTTP 且域名形如 `<IP>.sslip.io`，会推导为 `http://<IP>`。

代码块的语法高亮用 [Shiki](https://shiki.style/)（`src/lib/client/highlight.ts`）：只打包 bash、Python、JavaScript 三种语言和 `github-light` / `github-dark` 两套主题，使用 JavaScript 正则引擎（不加载 WASM），在浏览器里按需加载；加载完成前先显示纯文本。每个 token 同时带两套主题的颜色（CSS 变量 `--shiki-light` / `--shiki-dark`），`globals.css` 根据 `.dark` 类选用，切换主题无需重新高亮。SDK 标签页中的 `pip install` / `npm install` 按 bash 高亮。

示例已对照上游最新代码核对（`e2b-dev/runtime` `spec/openapi.yml`，`@e2b/cli` 2.26.1，`e2b` SDK 2.67.1（PyPI 与 npm）），并于 2026-12-13 在无域名模式、经 Envoy Gateway 入口的 E2B v0.32.0 部署上把四个标签页的全部步骤（交互式的 `e2b sandbox connect` 除外）都实际运行通过。上游接口或 SDK 有变化时，修改 `examples.ts` 后应重新验证。

## 沙箱滥用监测（Abuse monitoring）

**Sandboxes → Abuse monitoring** 并列显示 **Mining detection** 和 **Scan detection (1h)**。两个计数分别统计各自命中的沙箱，同一实例可以同时计入。点击 Sandbox ID 查看证据。

### 疑似公网扫描告警

`Suspected scan` 表示同一沙箱在一个固定 UTC 5 分钟桶内，同端口尝试了至少 32 个不同公网 IP，或对同一公网 IP 尝试了至少 32 个不同端口。列表和详情查看最近一小时；不要求连接成功，阻断也可触发。要调查更早的时段或已结束的实例，从列表打开 **Egress review**，选择 UTC 起止时间并按 Sandbox ID 核对。见[扫描证据、状态与采集范围](abuse-monitoring.md#疑似公网扫描)。

### 疑似挖矿告警

**Mining detection** 展示当前状态；点信息图标可查看规则。命中早期信号时列表行和详情卡片为红色，详情页列出判定依据供人工复核。

Dashboard 后端查询 ClickHouse，对运行中的沙箱做两层判断。第一层是最近 50 秒、每 5 秒一桶的 `Suspected mining` 早期信号；详情页显示依据。以下条件同时满足才提示：

- CPU 平均使用率至少 90%，且至少 90% 的 CPU 样本达到 90%。
- 已用内存波动不超过 `max(32 MiB, 总内存的 10%)`，已用磁盘空间波动不超过 32 MiB。
- 宿主机平均读写合计不超过 256 KiB/s，读写合计不超过 50 IOPS。
- CPU 和完整磁盘 I/O 各有至少 8 个有效时间桶、首尾至少相隔 35 秒、最近样本不超过 15 秒；已用内存和已用磁盘空间也各需至少 8 个有效桶。缺少证据显示 `Collecting telemetry`，查询不可用显示 `Telemetry unavailable`。

第二层用过去 1 小时的有效分钟计算 0–100 分，并用过去 6 小时的忙碌分钟计算持续性。每个 CPU 分钟至少有 9 个五秒桶，总计至少 25 个有效分钟；磁盘和网络只使用收发两方向均覆盖至少 50 秒的分钟。下列权重是初始配置，可根据真实对照数据校准：

| 特征 | 满分 | 阈值 |
|---|---:|---|
| CPU 强度 | 25 | 中位数从 50% 到 90% 线性增加；低于 30% 时整套评分为 0，最近 5 分钟也至少要有 3 个忙碌分钟 |
| CPU 平稳 | 20 | `标准差 / 均值` 从 0.05 到 0.15 递减 |
| 磁盘低流量 | 15 | 读写合计 P90 从 1 到 10 MiB/分钟递减 |
| 网络小而频繁 | 15 | 活跃分钟（收发合计 > 200 B）占比 60%–90% 递增，与网络 P90 从 100 到 1000 KiB/分钟的递减分相乘 |
| 持续性 | 25 | 最近 6 小时的 CPU ≥ 30% 的有效分钟从 30 到 180 递增 |

`Watch` 从 50 分开始；`Review` 从 75 分开始，并要求磁盘证据（至少 25 个有效磁盘分钟）、至少 30 个忙碌分钟和可交叉验证的网络数据（至少 10 分钟，覆盖至少 80% 的近期 CPU 有效分钟，活跃占比超过 60%，P90 低于 1000 KiB/分钟）。无数据不算零流量；证据不足时不会进入 `Review`。`Review` 表示人工复核，不自动暂停或销毁沙箱。规则不看模板名或自报的 metadata。合法的 CPU 密集作业也可能触发，低占用或间歇运行的挖矿可能漏报；这不是历史告警库。

#### 用离线负载验证

在仓库根目录用当前部署的 E2B SDK 环境运行：

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
uv run scripts/mining-simulation.py build
uv run scripts/mining-simulation.py run --count 2 --timeout 300
```

`build` 创建或复用私有的 `mining-simulation` 模板，`--rebuild` 可更新。`run` 只创建明确指定数量的沙箱，禁用公网访问和公开入口。启动命令持续占用 vCPU 并反复读写定长内存，不进行真实挖矿、无需矿池连接，也不持续写盘；每个沙箱到期结束。采样正常时，负载稳定后约一分钟可在 **Sandboxes** 列表或沙箱详情页查看早期告警。

空闲对照、RandomX 和 XMRig 离线基准的用途及验证结果见[验收样本与实测](abuse-monitoring.md#验收样本与实测)。

## Observability 页面与沙箱详情页

数据有两个来源：

- **E2B API**：Overview 标签页的团队指标（`GET /teams/{teamID}/metrics`）、运行中沙箱的最新用量（`GET /sandboxes/metrics`），以及沙箱详情页的指标和日志（`/sandboxes/{id}/metrics`、`/v2/sandboxes/{id}/logs`）。前提是 chart 开启了 `otelCollector.enabled`（默认开启）。
- **ClickHouse**（只读账号 `dashboard`）：其余标签页直接查询 E2B 写入 ClickHouse 的表，以及 OTel Collector 额外写入 `otel` 库的服务指标。数据链路见 `docs/architecture.md`「可观测性数据流」。未配置 `CLICKHOUSE_URL` 时，这些标签页显示未配置提示，Overview 不受影响。

### 标签页

| 标签页 | 数据表 | 内容 | 可用筛选 |
|---|---|---|---|
| Overview | E2B API | 运行中与已暂停数、峰值并发、峰值启动速率；「Concurrent sandboxes」「Sandbox start rate」时序图；运行中沙箱的最新 CPU / 内存 / 磁盘用量表（点击进入沙箱详情） | 时间范围 |
| Sandboxes | `sandbox_metrics_gauge` | envd 上报的沙箱资源：CPU（平均与最忙沙箱）、vCPU、内存（Used / Cache / Total）、磁盘（Used / Total）时序图，按沙箱汇总的用量表 | 时间范围、模板、沙箱 |
| Lifecycle | `sandbox_events` | 按事件类型堆叠的事件数柱状图、终止原因、暂停方式、按模板和规格的分布、运行时长的分位数与直方图、最近 100 条事件 | 时间范围、模板、沙箱 |
| Host | `sandbox_host_stats` | 宿主机侧的 cgroup / Firecracker 统计：Host CPU（user / system）、最忙 VM 的 CPU、内存分配与实际使用、cgroup 内存峰值、Firecracker 虚拟内存、vCPU 与 VM 数、按 VM 类型分布、每个 VM 的用量表 | 时间范围、模板、沙箱、VM 类型（sandbox / build） |
| Services | `otel.otel_metrics_*` | API、orchestrator、client-proxy、template-manager 等上报的全部 OTel 指标（不含 `e2b.*`），按名称前缀分组，每个指标一张卡片：counter 画每秒速率，histogram 画 p50 / p95 / p99，gauge 和 up-down counter 画各序列之和。可按名称搜索、按类型（Gauge / Counter / Up-down / Histogram）筛选；点击卡片在右侧打开详情，可按任意属性（attribute / resource attribute）分组，并选择统计量（p50 / p95 / p99 / Average / Observations/s，或 Sum / Average / Max） | 时间范围、服务、节点 |
| Logs | `sandbox_logs` | 按级别堆叠的日志量、按服务和级别的分布、日志列表 | 时间范围、沙箱、服务、级别 |
| Network | `sandbox_egress`、`webhook_deliveries` | 已审计的出站连接（按防火墙决策、协议、Top destinations）和生命周期 webhook 投递（按状态、延迟、事件类型、错误类别） | 时间范围、模板、沙箱 |
| Egress review | `sandbox_egress` | 回看[疑似公网扫描](abuse-monitoring.md#疑似公网扫描)的沙箱、目标与命中窗口；[调查出口 IP 投诉](abuse-monitoring.md#出口-ip-投诉调查)时可按站点反查团队及沙箱 | 时间范围或自定义 UTC 起止时间、可见的 TLS SNI / HTTP Host 或目的 IP |
| Storage | `system.parts` | `default` 和 `otel` 两个库各表的磁盘占用、未压缩大小、压缩比、行数、part 数、最早/最新数据时间 | — |

- **筛选**：所有筛选器在标签页下方排成一行，只显示当前标签页用得上的；「Reset filters」清空。切换标签页时会去掉新标签页不用的条件。筛选条件写在 URL（`/observability?tab=host&range=6h&template=base`），可以收藏或分享。
- **时间桶**：服务端按时间范围选桶宽（1H / 6H / 24H / 7D / 30D 分别为 1 分钟 / 5 分钟 / 15 分钟 / 1 小时 / 4 小时），每张图 60–180 个桶。计数类（事件、日志、出站连接、投递）的空桶补零；gauge 类（资源用量）的空桶留空，不画成假的 0。
- **团队 ID**：Overview 的指标接口按团队查询。服务端先取任意一个沙箱，用 `GET /admin/sandboxes/{id}` 读出 `teamID`；没有沙箱时用 `GET /unstable/admin/templates/lookup` 按模板查团队。结果缓存在进程内。
- **团队指标是稀疏的**：上游只返回有数据的时间点。刚部署或长时间无沙箱时图表为空，页面会提示。「Sandbox start rate」是每个时间步的平均值（个/秒），所以会比卡片里的峰值低。
- **日志**：沙箱详情页与 SDK 用同一个接口 `/v2/sandboxes/{id}/logs`，包括 orchestrator 对该沙箱的日志（例如 `CPU usage threshold exceeded`）和沙箱内 envd 的日志，经 Vector 写入 ClickHouse。默认最新的在前，「Load older」以最早一条的时间戳为游标继续往前翻。
- **沙箱详情图表**：六张图按同一时间轴联动，悬停任一图会在其他图上显示同一时间的值。运行中每 5 秒刷新，横轴精确到秒；缺样显示为「—」。覆盖较长历史时，磁盘及网络 I/O 使用更宽的时间窗口并标明窗口大小。
- **沙箱网络吞吐**：「Network throughput」每 5 秒读取沙箱网络命名空间上联 `eth0` 的接收、发送累计字节。按同一 `execution_id` 求差，网络槽位复用时不把旧累计值计入。它包含经过该接口的内外部转发流量，不能识别目标 IP、协议或矿池；从启用采集后开始有数据。
- **沙箱磁盘读写**：沙箱详情页的「Disk throughput」「Disk operations」来自 [`sandbox-node-collector`](operations.md#沙箱节点采集器sandbox-node-collector) 的 `metrics` 容器，默认每 5 秒采集宿主机侧数据。
- **累计计数器的求差规则**：磁盘与网络两类累计计数器由 `src/lib/server/host-counters.ts` 统一换算，`disk-io.ts`、`network-io.ts` 和挖矿评分共用同一套规则。每个 `(sandbox_id, execution_id, 指标, 方向)` 是一条序列，暂停后恢复会启动新进程、产生新序列。每条序列的第一个样本没有前值，直接丢弃（网络槽位复用时计数器可能不从 0 开始）。之后每个样本与同序列上一个样本求差；两者相隔超过 8 秒视为缺数据，不计入。累计值变小视为计数器重置，差值取新值。差值之和除以覆盖的秒数得到每个时间桶的速率。这两项指标也会出现在 Services 标签页的 `sandbox` 分组里，可按 `sandbox_id`、`host.name` 分组。需要配置 ClickHouse。
- **服务指标保留 7 天**：`otel` 库的表由 OTel Collector 的 ClickHouse exporter 自动建表，TTL 168 小时，与 E2B 自己的表互不影响。所以 Services 标签页选 30D 时最多也只有 7 天的数据。

### ClickHouse 访问

- **只读账号**：`charts/e2b/files/clickhouse-dashboard-user.xml` 定义用户 `dashboard`，只有 `default.*`、`otel.*`、`system.parts`、`system.tables` 的 SELECT 权限。profile 设为 `readonly=1`（客户端不能修改设置），单条查询最多 30 秒、1 GB 内存、20 万行。密码由 platform 随机生成（输出 `clickhouse_dashboard_password`）。
- **网络**：ClickHouse 不暴露到公网。platform 创建内部负载均衡 Service `clickhouse-internal`，固定使用 system 子网的私有 IP（输出 `clickhouse_url`，例如 `http://10.40.3.250:8123`）。Container Apps 环境加入 infra 的 `snet-dashboard` 子网（默认 `10.40.10.0/27`，`.env` 的 `SUBNET_DASHBOARD_CIDR`），经 VNet 访问该地址。
- **SQL 拼装**：查询全部写在服务端 `src/lib/server/observability.ts` 和 `otel.ts`，请求参数一律以 ClickHouse 查询参数（`{name:Type}`）传入，不拼进 SQL；Services 详情的分组键只能取自该指标实际存在的属性名。

### 图表

用 [Recharts](https://recharts.org/) 3 和 shadcn `chart` 组件，时序图封装在 `src/components/time-series-chart.tsx`，Observability 的卡片、柱状图、条形图、直方图和图例在 `src/components/observability/obs-charts.tsx`，数值格式化在 `obs-units.ts`：

- **图表类型**：随时间变化的连续量用折线图；离散计数（事件、日志、出站连接、webhook 投递）用堆叠柱状图；分类排名（终止原因、模板、协议、表大小）用横向条形图；运行时长用直方图；单个数值用统计卡片；Services 标签页每个指标用迷你折线图。
- **约定**：每张图都有图表 / 表格两种视图，都有 tooltip；两条以上序列才显示图例；不用双纵轴；纵轴取整（字节按 1024 进制）；刷新时保留上一次的图并变淡。
- **颜色**：分类颜色按固定顺序取 `globals.css` 的 `--chart-1` … `--chart-8`，同一个分组值在不同图里颜色相同，超过 7 组的合并为灰色的「Other」。亮色 `#257de0` `#f47230` `#00b894` `#f2a600` `#ee7fac` `#008a17` `#6a4ce2` `#ec4647`，暗色 `#338ced` `#e76624` `#00a888` `#d28e05` `#e24d8b` `#0aac23` `#9887ef` `#eb6263`，已校验色觉障碍下相邻颜色的区分度和对背景的对比度。错误、警告等状态色只用于状态，并且总是配图标和文字。

## Database 页面

数据来源是 `POSTGRES_CONNECTION_STRING`，即 E2B API 使用的同一个数据库（根目录 `.env` 的 `PG_CONNECTION`）。未配置时侧边栏「Database」为空，页面提示 `POSTGRES_CONNECTION_STRING not configured`。

- **表列表**：通过 `pg_catalog` 自动发现，不需要预先登记表名。包括全部 schema（`public`、`auth`、`projection`、`river` 等，排除 `pg_catalog`、`information_schema`），以及普通表、分区表（只显示父表）、视图、物化视图和外部表；当前用户没有 SELECT 权限的表不显示。行数在估算值不超过 20 万时用 `count(*)` 精确统计，否则显示 `pg_class.reltuples` 估算值（带 `~`）。侧边栏只取表名（`?counts=false`），不触发 `count(*)`。
- **Data 标签页**：
  - 「Search all columns」：所有列转成文本后做不区分大小写的模糊匹配。
  - 「Add filter」：可以加多个条件（AND），每个条件选列、运算符、值。运算符有 `=`、`≠`、`contains`、`does not contain`；数值和日期列另有 `>`、`≥`、`<`、`≤`；可空列另有 `is null`、`is not null`。数值、日期、布尔、枚举、网络地址列按原生类型比较，其余（文本、uuid、json、数组等）按文本比较。
  - 点击列头排序（升序 → 降序 → 取消），默认按主键排序；每页 25/50/100/200 行。
  - 外键列的值是链接，点击跳到被引用表并自动筛选出对应行。
  - 点击一行在右侧打开行详情：每个字段完整显示（JSON 格式化），可复制单个字段或整行 JSON，也可以点筛选图标（「Filter rows by this value」）按该字段的值筛选。
  - 筛选条件写在 URL 里（`/database?table=public.envs&where=[...]`），可以直接收藏或分享链接（打开仍需 token）。
- **Structure 标签页**：列（类型、是否可空、默认值、PK/UNIQUE/FK、注释）、索引定义、外键。

**只读保证**：

- 每个连接在启动参数中设置 `default_transaction_read_only = on` 和 `statement_timeout = 15s`（`application_name = e2b-dashboard`），任何写操作都会被 PostgreSQL 拒绝（`25006 read-only transaction`）。
- SQL 全部由服务端 `src/lib/server/db.ts` 拼装：表名、列名、类型只取自 `pg_catalog` 的查询结果，请求里的筛选值一律作为绑定参数，不会拼进 SQL。
- `bytea` 只显示前 64 字节的十六进制。
- **敏感列脱敏**：名称为 `token`、`secret`、`password`、`api_key`、`access_token` 或以 `_hash` 结尾的列整列显示 `[redacted]`；名为 `config` 的 JSON 列（如 `snapshots.config`）把键名含 password、secret、token、headers 等的值替换掉。这些列不参与搜索和排序，只能按是否为空筛选。

**网络**：Dashboard 从 `snet-dashboard` 上的 Container Apps 直连 PostgreSQL。默认 `DASHBOARD_POSTGRES_MODE=nat`，使用 infra 的 `nat_egress_ip`。在 AKS 切换到 LB 且 `EGRESS_MIGRATION=true` 时，Dashboard 仍使用原 NAT，AKS 已换为新 IP。下面的单地址放行方法仅适用于 Dashboard 保留 NAT 的情况：

```bash
terraform -chdir=terraform/dashboard output -raw dashboard_outbound_ip
az postgres flexible-server firewall-rule create -g <PG 资源组> --server-name <PG 服务器名> \
  --name dashboard --start-ip-address <IP> --end-ip-address <IP>
```

移除 NAT 后，`dashboard_outbound_type` 为 `containerApps`，没有固定的 `dashboard_outbound_ip`。AKS 的出站规则只作用于集群后端。按 [Container Apps 网络说明](https://learn.microsoft.com/azure/container-apps/networking)，平台提供的公网出口可能变化，不应把候选地址列表全部放行。需要 Database 时用 `private` 并提前验证路由、DNS 和数据库权限；无此条件可用 `disabled`，不再向 Dashboard 注入数据库连接串。无论哪种模式，ClickHouse 仍经独立的内网 LB 查询。

## 部署

dashboard 是 `scripts/deploy.sh` 的第 4 个阶段，`scripts/deploy.sh`（all）会自动部署；也可以单独执行：

```bash
scripts/deploy.sh dashboard   # 需要 infra、platform 已部署
scripts/deploy.sh output      # 打印 Dashboard 地址
terraform -chdir=terraform/dashboard output -raw dashboard_token  # 令牌模式，仅在可信终端查看
```

`terraform/dashboard` 读取 infra、platform 的远程 state（资源组、区域、AKS 名称、E2B API 地址、管理员令牌、团队 API key），以及 `.env` 的 `PG_CONNECTION`（`scripts/deploy.sh` 通过 `TF_VAR_postgres_connection_string` 传入），创建：

| 资源 | 说明 |
|---|---|
| `azurerm_container_registry` | Basic SKU，关闭 admin 账号 |
| `terraform_data.image` | `az acr build` 用 `dashboard/Dockerfile` 在 ACR 中构建镜像，**部署机不需要 Docker 或 Bun** |
| `azurerm_user_assigned_identity` | ACR 上 AcrPull（拉镜像），资源组上 Reader（Azure 资源页） |
| `azurerm_log_analytics_workspace` | Container Apps 日志，保留 30 天 |
| `azurerm_container_app_environment` | Consumption 环境 |
| `azurerm_container_app` | 公网 HTTPS ingress（Azure 托管证书，`*.azurecontainerapps.io`），0.25 vCPU / 0.5 GiB（见[容器规格](#容器规格)），`/api/healthz` 探针 |

全部资源都在统一资源组中，并带 `Cogscontrol`、`CostControl`、`SecurityControl` = `Ignore` 标签。

**镜像版本**：tag 是 `dashboard/` 下构建输入（`src/`、`public/`、`package.json`、`bun.lock`、`Dockerfile` 等）的内容哈希。源码不变时重跑不会重新构建；改了代码再执行 `scripts/deploy.sh dashboard` 就会构建新镜像并滚动出新 revision。

**Dockerfile**：两阶段构建，基于 `oven/bun:<version>-alpine`。builder 阶段先 `bun install --frozen-lockfile`，再用 `bun run --bun build` 让 Bun 运行时执行 `next typegen`、`bun check`、`bun test` 和 `next build`（`output: "standalone"`），不再额外安装 Node。runner 阶段只复制 standalone 输出和静态资源，以非 root 用户 `bun run server.js`。镜像中不放任何 `.env`，运行时配置全部来自 Container App 的环境变量和 secret。

Bun 1.5 的 AOT 编译（`bun compile`）目前不采用。2026-12-20 实测，AOT 版本冷启动从约 2 s 降到约 0.3 s，空闲内存从 76 MiB 降到 20 MiB。但 AOT 无法安装 Next.js 的 `Date` 扩展（日志报 `Failed to install \`Date\` class extension`），而本项目开启了 `cacheComponents`，读取当前时间的代码因此可能不会正确触发动态渲染。另外 Bun 官方仍将 AOT 标记为实验功能。等 Next.js 或 Bun 解决这个兼容问题后再评估。

### 配置（`.env`）

| 变量 | 默认 | 说明 |
|---|---|---|
| `DASHBOARD_AUTH_MODE` / `DASHBOARD_ENTRA_ROLES` | `token` / `""` | 设为 `entra` 并提供 GUID 到角色的 JSON 映射以启用单租户登录。见[目录权限与回退](advanced.md#microsoft-entra-登录)。 |
| `DASHBOARD_TOKEN` | `""` | 令牌模式下留空则由 Terraform 生成 40 位随机串；自定义时至少 16 个可见 ASCII 字符。使用 Entra 时必须留空。 |
| `DASHBOARD_BUILD_CONTROL` | `false` | 可选，需启用 Entra 和集群内回收任务。启动或延长构建窗口可能产生计算费用。 |
| `DASHBOARD_MIN_REPLICAS` | `0` | 无 HTTP 请求时允许缩到零；设为 `1` 保持常驻 |
| `DASHBOARD_POSTGRES_MODE` | `nat` | `nat` 依赖固定 NAT 出口；`private` 表示已验证私有访问；`disabled` 关闭 Database 直连。此项不创建数据库私有终结点 |
| `DASHBOARD_ALLOWED_IP_RANGES` | `""` | 逗号分隔的公网 IPv4 CIDR，设置后只有这些来源能访问（Container Apps ingress IP 限制）。留空表示不限制来源，仍需 token |

修改后执行 `scripts/deploy.sh dashboard` 生效。注入的密钥变更时，`terraform_data.secret_revision` 会更新容器模板中的 `CONFIG_REVISION` 标识，标识不含密钥。即使镜像不变也会发布新修订。见[密钥轮换](operations.md#密钥轮换)。

Container App 最多运行 1 个副本，通过 [Container Apps 默认 HTTP 伸缩规则](https://learn.microsoft.com/azure/container-apps/scale-app)按请求唤醒。旧 `.env` 未设置时也默认缩零，下次部署后首次访问可能冷启动，进程内短期缓存会重建。需要避免冷启动时设为 `1`。浏览器持续刷新或外部探活会延长活跃时间。验收时关闭页面和外部轮询，等副本降至 0，再请求 `/api/healthz` 验证唤醒并登录查询沙箱；缩零不影响 AKS 节点采集。

2026-12-18 已在 revision 17 验证缩零和唤醒。Azure CLI 的 `minReplicas` 可能省略或返回 `null`；用 `az containerapp replica list -g <资源组> -n <应用名> --revision <当前修订名> --query 'length(@)'` 核实实际副本数。本次实测冷请求约 51 秒，热请求约 0.7 秒，见[正式迁移记录](reports/multinode-eastus2.md#正式沙箱池轮换与-dashboard-缩零eastus22026-12-18)。

### 容器规格

Container App 使用 0.25 vCPU / 0.5 GiB（Consumption 允许的最小组合）。2026-12-20 从 0.5 vCPU / 1 GiB 降下来，按需 30 小时每月从约 $1.62 降到 $0.81，常驻时从约 $12.96 降到 $6.48。评估时 AKS 正常运行，数据来自真实的 E2B API、PostgreSQL 和 ClickHouse；测试机到 eastus2 每个请求有约 680 ms 的固定网络开销（含 TLS 握手），下表已包含这部分。

| 测试项 | 0.5 vCPU / 1 GiB | 0.25 vCPU / 0.5 GiB |
|---|---|---|
| 页面、`/api/session` 等轻量请求（中位数） | 约 680 ms | 约 680 ms |
| `/api/db`、`/api/azure`（中位数） | 1.32 s、1.99 s | 1.33 s、2.07 s |
| `/api/db/<schema>/<table>/rows?limit=500`（约 190 KB） | 1.57 s | 1.67 s |
| `/api/observability/services?range=7d`（约 250 KB） | 4.95 s | 5.09 s |
| Observability 全部分区 × 2 个范围同时请求（18 个） | 1.1–2.8 s | 0.8–1.7 s |
| 26 个重请求同时发出（8 轮墙钟中位数） | 约 2.3 s | 约 5 s |
| 容器 CPU 峰值（1 分钟粒度）/ 内存工作集峰值 | 47 mcore / 194 MiB | 51 mcore / 219 MiB |

单个请求两种规格基本一致，耗时主要在上游（ClickHouse、ARM、PostgreSQL）。页面按标签页加载，单个用户同时发出的请求一般不超过 4 个（当前标签页、`options` 和侧边栏的 `/api/db`），这种负载下看不出差别。只有多个管理员同时打开重页面时，0.25 vCPU 会让并发请求变慢一倍左右。内存峰值约为上限的 43%。需要更好的并发性能时，把 `terraform/dashboard/main.tf` 中的 `cpu`、`memory` 改回 `0.5`、`"1Gi"`，成本同步翻倍。

**冷启动**：启动探针每秒探测一次（最多 30 次），就绪探针成功 1 次即接流量。azurerm 默认的探针参数是周期 10 s、就绪需连续成功 3 次，会让副本在应用已经启动后再空等约 30 s。2026-12-20 改为现参数后，0.25 vCPU 下从零唤醒的首个请求从 56.6 s 降到 21.6–41.5 s（两轮）。以 21.6 s 那轮为例：拉取镜像（约 90 MB）3.4 s，平台创建容器约 10 s，容器启动到应用开始服务约 6 s；其余耗时和波动来自 Container Apps 的调度。

### Container App 环境变量

| 变量 | 来源 |
|---|---|
| `DASHBOARD_TOKEN` | 仅令牌模式使用 secret `dashboard-token` |
| `DASHBOARD_AUTH_MODE`、`DASHBOARD_BUILD_CONTROL` | Terraform 功能设置 |
| `DASHBOARD_ENTRA_TENANT_ID`、`DASHBOARD_ENTRA_CLIENT_ID`、`DASHBOARD_ORIGIN`、`DASHBOARD_SESSION_KEY` | 仅 Entra 模式：AKS 租户、托管应用注册、规范 HTTPS 来源和会话密钥 Secret |
| `AKS_SERVER`、`AKS_CA_B64` | 仅启用构建控制时注入：托管身份客户端使用的集群地址和 CA |
| `E2B_API_URL` | platform 输出 `api_internal_url`：API 的内部负载均衡器，服务端调用走 VNet |
| `E2B_PUBLIC_API_URL`、`E2B_DOMAIN` | platform 输出 `api_url`、`domain`，页面展示和示例代码使用 |
| `E2B_SANDBOX_URL` | platform 输出 `sandbox_url`，只在无域名模式下注入，Quickstart 页面生成示例时使用 |
| `E2B_ADMIN_TOKEN` | secret `e2b-admin-token`（platform 输出 `admin_token`，即 `e2b-secrets` 中的 `ADMIN_TOKEN`） |
| `E2B_API_KEY` | secret `e2b-api-key`（platform 输出 `team_api_key`） |
| `POSTGRES_CONNECTION_STRING` | secret `postgres-connection-string`（`.env` 的 `PG_CONNECTION`；为空时不注入，Database 页面不可用） |
| `CLICKHOUSE_URL`、`CLICKHOUSE_USER` | platform 输出 `clickhouse_url`（内部 LB 地址）、`clickhouse_dashboard_user` |
| `CLICKHOUSE_PASSWORD` | secret `clickhouse-password`（platform 输出 `clickhouse_dashboard_password`） |
| `AZURE_CLIENT_ID` | 用户分配托管身份，`DefaultAzureCredential` 据此选择身份 |
| `AZURE_SUBSCRIPTION_ID`、`AZURE_RESOURCE_GROUP`、`AKS_CLUSTER_NAME` | Azure 资源页的查询范围 |

## 本地开发

```bash
cd dashboard
bun install
cp .env.example .env.local     # 填 DASHBOARD_TOKEN、E2B_*、POSTGRES_CONNECTION_STRING、CLICKHOUSE_*；Azure 页用本机 az login 的身份
bun dev                        # http://localhost:3000
bun run lint && bun run build  # 提交前检查（build 已包含类型检查和单元测试）
bun test                       # 只跑单元测试（约 0.05 s）
```

`bun run lint` 用 Bun 内置的 `bun lint`，直接读取 `eslint.config.mjs`，规则和报错与 ESLint 一致，速度快约 20 倍。`@next/eslint-plugin-next` 的规则仍以 JavaScript 运行，所以 `eslint` 和 `eslint-config-next` 依赖要保留。

类型检查用 Bun 内置的 `bun check`（基于 TypeScript 7.1），比 `next build` 自带的检查快得多（本项目约 0.1 s 对 3.9 s）。`bun run build` 依次执行 `next typegen`（生成 `LayoutProps`、`RouteContext` 等路由类型）、`bun check`、`bun test`、`next build`；`next.config.ts` 的 `typescript.ignoreBuildErrors` 关掉了 Next.js 自带的检查，避免重复。类型错误或测试失败时构建不会继续，所以也无法部署。只做类型检查用 `bun run typecheck`。TypeScript 6 起 `types` 默认为空，`tsconfig.json` 显式列出 `node` 和 `bun`（`@types/bun` 提供 `bun:test` 的类型）。

**单元测试**用 Bun 内置的 `bun test`，测试文件与被测模块放在一起（`*.test.ts`），不连接任何外部服务。`server-only` 在 React Server 环境之外一被导入就会抛错，所以 `test/setup.ts` 通过 `bunfig.toml` 的 preload 把它 mock 成空模块。覆盖范围：

| 测试文件 | 内容 |
|---|---|
| `src/lib/server/auth.test.ts` | Bearer 头解析、token 校验（未配置 token 时一律拒绝） |
| `src/lib/server/db.test.ts` | Database 页面拼 SQL：标识符只取自目录并转义，值只走绑定参数，未知列、未知运算符、目录里不存在的表被拒绝，分页上限，只读会话，PostgreSQL 错误码到 400 / 502 / 503 的映射，`filters` 参数校验。用假的 `pg.Pool` 记录实际 SQL |
| `src/lib/server/mining-rule.test.ts` | 挖矿早期信号和分钟级评分：典型的满载、波动、空闲、刚停止、数据不足曲线，以及进入 Review 需要的磁盘和网络佐证 |
| `src/lib/server/request-validation.test.ts` | 时间范围、筛选值、沙箱 ID、出站复核的目标地址和时间窗口 |

2026-12-21 用变异测试验证过这些测试：向源码注入 16 种缺陷（例如标识符不转义、值直接拼进 SQL、关闭只读会话、Bearer 前缀不锚定、Review 不要求网络覆盖率），每一种都会让测试失败。

依赖升级的限制：`eslint-config-next` 依赖的 react、import、jsx-a11y 插件还没有声明支持 ESLint 10，所以 ESLint 保持 9.x。它带的 typescript-eslint 要求 TypeScript `<6.1`，装 7.x 时 `bun lint` 直接报错 “typescript-eslint does not support TS 7.0”，所以 `package.json` 用 `~6.0.3` 锁在 6.0 补丁线（`bun check` 自带 TypeScript 7.1，不受影响）。2026-12-21 升级到 TypeScript 6.0.3、`@types/node` 26 后，`tsc --noEmit`、`bun lint`、`eslint .`、`bun run build` 和镜像构建均通过。

E2B 相关的值可以从已部署环境获取：

```bash
terraform -chdir=terraform/platform output -raw api_url
terraform -chdir=terraform/platform output -raw admin_token
terraform -chdir=terraform/platform output -raw team_api_key
```

`POSTGRES_CONNECTION_STRING` 用根目录 `.env` 的 `PG_CONNECTION`，PostgreSQL 防火墙需要放行本机出口 IP。

ClickHouse 在本机经 port-forward 访问：

```bash
kubectl -n e2b port-forward svc/clickhouse 8123   # 另开终端保持运行
# .env.local：CLICKHOUSE_URL=http://127.0.0.1:8123，CLICKHOUSE_USER=dashboard
terraform -chdir=terraform/platform output -raw clickhouse_dashboard_password
```

### 代码结构

```
dashboard/
  Dockerfile, .dockerignore    镜像构建（terraform/dashboard 使用）
  src/proxy.ts                 /api/* 的 token 校验
  src/lib/types/               前后端共用的数据类型，按领域拆分（e2b、sandbox、abuse、observability、database、azure；字段取自上游 openapi）
  src/lib/abuse-rules.ts       挖矿与出站扫描规则的全部阈值，服务端查询、评分和界面说明共用
  src/lib/server/              仅服务端：config（环境变量）、auth、http（统一错误处理、参数校验）、e2b、azure、db（PostgreSQL 只读查询）、clickhouse
  src/lib/server/host-counters.ts  宿主机累计计数器（磁盘、网络）的统一求差规则；disk-io、network-io 基于它
  src/lib/server/mining-*.ts   挖矿早期信号（mining-rule）、分钟级评分（mining-score）、汇总为 miningAssessment（mining-assessment）
  src/lib/server/egress-review.ts  出站审计复核与 scanAssessment
  src/lib/server/ttl-cache.ts  进程内的短时缓存（节点沙箱列表、模板别名）
  src/lib/db.ts                前后端共用：Database 页面链接（tableHref）、筛选运算符
  src/lib/server/range.ts      时间范围参数（1h…30d）→ start / end（Unix 秒）
  src/lib/examples.ts          Quickstart 页面的 curl / CLI / SDK 示例（纯函数）
  src/lib/azure-icons.ts       Azure 资源类型 → 官方图标与显示名称
  src/lib/client/              仅浏览器：token（localStorage）、api（带 token 的 fetch + SWR）、highlight（Shiki 语法高亮）
  src/app/api/**/route.ts      BFF 接口，每个文件只做参数处理并调用 lib/server
  src/app/login/               登录页
  src/app/(console)/           需要登录的页面（共享侧边栏布局与 AuthGate）
  src/components/              页面通用组件（page-header、status-badge、stat-card、query-state、confirm-dialog、code-block、time-series-chart（时序图 + 表格视图）、range-picker、sandbox-logs、abuse-ui（告警徽章）…）
  src/components/observability/  Observability 各标签页，共用的 obs-ui（筛选与取数）、obs-charts（图表）、obs-units（单位格式化）
  src/components/database/     Database 页面：表列表（database-view）、表浏览器（table-browser）
  src/components/ui/           shadcn 生成的组件（bunx shadcn@latest add <name> 添加）
  src/**/*.test.ts             单元测试（bun test），与被测模块放在一起
  test/setup.ts                测试预加载：mock 掉 server-only（由 bunfig.toml 引用）
  public/azure-icons/          Azure 官方服务图标（SVG）
```

### Azure 图标

`public/azure-icons/` 中的 SVG 来自微软官方的 [Azure Architecture Icons](https://learn.microsoft.com/azure/architecture/icons/)（`Azure_Public_Service_Icons_V25.zip`），按资源类型逐个挑选并改成 kebab-case 文件名，内容未修改。资源类型（如 `Microsoft.App/containerApps`）到图标文件的对应关系在 `src/lib/azure-icons.ts`，没有对应图标的类型显示通用图标。控制台自己的 logo 和 favicon 是本项目的简单图形（`public/logo.svg` 与 `src/app/icon.svg`，组件 `src/components/app-logo.tsx`），不使用微软的产品图标。资源组中出现新类型时，从图标包中找到对应 SVG 复制进来，并在 `ICONS`（以及需要时 `LABELS`）中加一行。图标的使用须遵守图标包中微软的使用条款（只用于架构图、文档等表示对应 Azure 服务的场景，不得修改或用作自有产品标识）。

新增一个页面通常只需要：

1. 在 `src/lib/server/` 中加上游调用；
2. 在 `src/app/api/` 中加 route（用 `handle()` 包装，自动处理错误和动态渲染）；
3. 在 `src/app/(console)/` 中加页面，用 `useApi()` 取数；
4. 在 `src/components/app-sidebar.tsx` 的 `NAV` 中加一项。

## 安全说明

- dashboard 拥有 E2B **管理员令牌**（可修改节点状态）和**团队 API key**（可终止、暂停该团队的沙箱），DASHBOARD_TOKEN 等同于这些权限，请妥善保管；建议同时设置 `DASHBOARD_ALLOWED_IP_RANGES`。
- 轮换 token：在 `.env` 中把 `DASHBOARD_TOKEN` 设为新值，再执行 `scripts/deploy.sh dashboard`。已登录的浏览器会在下一次请求时收到 401 并回到登录页。
- token 保存在浏览器 localStorage 中，共用电脑上用完请点「Sign out」。
- 托管身份在资源组上只有 Reader 权限，Azure 资源页是只读的。
- Database 页面使用 `PG_CONNECTION` 的账号（通常是 E2B 的库管理员账号），会话虽然强制只读，但**能看到全部表的数据**（凭据和哈希列脱敏，见 [Database 页面](#database-页面)），包括用户邮箱、沙箱 metadata 等。脱敏按列名和键名匹配，不保证覆盖所有敏感内容。如果需要收紧，可以创建一个只读账号（只授予需要的 schema/表的 `SELECT`），在 `terraform/dashboard` 中单独传入它的连接串；没有 SELECT 权限的表不会出现在列表中。
- 轮换 E2B 管理员令牌或团队 API key 后（见 [运维](operations.md#密钥轮换)），需要重新执行 `scripts/deploy.sh dashboard` 更新 secret。

## 成本

| 资源 | 月成本（USD，约数） |
|---|---|
| Container Apps（Consumption，0.25 vCPU / 0.5 GiB，假设每月活跃 30 小时，未扣免费额度） | 按需约 0.81；常驻另有 700 小时空闲时合计约 6.48，见[成本口径](cost.md#azure-用量成本估算) |
| Container Registry Basic | ~5 |
| Log Analytics | 按日志量，通常 < 1 |

## 故障排查

| 现象 | 排查 |
|---|---|
| `scripts/deploy.sh dashboard` 报 `Unsupported attribute ... admin_token` | platform 是旧版本部署的，没有 `admin_token` 输出：先执行 `scripts/deploy.sh platform` |
| `az acr build` 失败 | 查看输出中的构建日志；本地可用 `cd dashboard && bun install && bun run build` 复现 |
| Container App 一直不就绪 / 拉取镜像失败 | `az containerapp logs show -g <RG> -n <NAME_PREFIX>-dashboard --type system`；首次部署时 AcrPull 授权可能还没生效，稍后重跑 `scripts/deploy.sh dashboard` |
| 页面提示 `E2B API: ...` 或 502 | `az containerapp logs show -g <RG> -n <NAME_PREFIX>-dashboard`；确认 `terraform -chdir=terraform/platform output api_url` 能从公网访问 |
| Database 页面报 `PostgreSQL: ... timeout`、`ECONNREFUSED` 或 502 | PostgreSQL 防火墙没有放行 dashboard 出站 IP：见 [Database 页面](#database-页面) 的「网络」 |
| Database 页面提示 `POSTGRES_CONNECTION_STRING not configured` | `.env` 的 `PG_CONNECTION` 为空，或部署时没有经过 `scripts/deploy.sh`（未设置 `TF_VAR_postgres_connection_string`） |
| Observability 除 Overview 外的标签页提示未配置 | `CLICKHOUSE_URL` 为空：platform 是旧版本部署的（没有 `clickhouse_url` 输出），先执行 `scripts/deploy.sh platform` 再部署 dashboard |
| Observability 报 `ClickHouse: ... timeout` 或 `ECONNREFUSED` | `kubectl -n e2b get svc clickhouse-internal` 应有 EXTERNAL-IP（等于 `clickhouse_url` 中的地址）；Container Apps 环境应位于 `snet-dashboard` 子网（`az containerapp env show ... --query properties.vnetConfiguration`） |
| Observability 报 `ClickHouse: ... Authentication failed` | ClickHouse Pod 没有加载新的用户配置：`kubectl -n e2b rollout restart statefulset/clickhouse` |
| Services 标签页为空 | `kubectl -n e2b logs deploy/otel-collector` 检查 `clickhouse/otel` exporter 是否报错；服务指标约每分钟上报一次，刚部署时需等几分钟 |
| Azure 资源页报 403 | 刚部署时 Reader 角色可能还在生效中（几分钟） |
| 登录总是提示 `Invalid token` | 在可信终端读取具名输出 `dashboard_token`；修改 `.env` 后重新运行 `scripts/deploy.sh dashboard`，核对新修订已就绪。 |
