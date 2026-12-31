# 架构

[English](../architecture.md) | **简体中文**

## 组件归属

本方案优先用 **E2B 官方开源能力**运行沙箱，优先用 **Azure 原生托管服务**承载基础设施。只有官方能力或默认部署方式不能覆盖 AKS 多节点、按沙箱诊断或运维需求时，才在本项目的部署配置或独立组件中补齐。组件归属按**代码来源**判断，托管位置另列：例如 Dashboard 是本项目代码，Azure Container Apps 是它的托管运行环境。

| 归属 | 使用范围 | 本项目维护什么 |
|---|---|---|
| **E2B 官方开源** | API、client-proxy、orchestrator、template-manager、envd、`db-migrator`、`clickhouse-migrator`、seed、`tools` 和 `node-e2b`；Firecracker、内核和 BusyBox 随 E2B Embed 发布制品选用。SDK / CLI 来自 `e2b-dev/E2B`。 | 按发布版本固定镜像和制品；在 Helm 中接入 AKS 服务发现、Azure 数据服务和身份。E2B 源码不分叉，官方 CPU、内存和磁盘容量指标仍由 `envd` 和 orchestrator 采集。 |
| **Azure 原生托管** | AKS 托管 Kubernetes、节点池和 Azure CNI Overlay；Azure VNet、NAT、Load Balancer、DNS／Private DNS、Private Endpoint、Managed Redis、Blob、托管磁盘、Entra ID／托管身份；Dashboard 使用 ACR、Container Apps、Log Analytics。 | Terraform 管理资源、规格、网络与角色分配。PostgreSQL 由使用者提供，推荐 Azure Database for PostgreSQL Flexible Server；本项目只接入连接串并运行 E2B 的数据库迁移。 |
| **本项目自建与适配** | `terraform/` 与 `charts/e2b/` 的多节点部署配置；`node-prep` 的节点初始化和缩容保护；`orch-autoscaler` 的沙箱节点自动伸缩；`sandbox-node-collector` 的磁盘与网络指标、TCP 防火墙审计；`dashboard/` 的管理控制台和[沙箱滥用监测](#沙箱滥用监测)；`scripts/` 的验收脚本与测试模板。 | 本项目维护这些代码和配置。`node-prep` 复用上游 `host-setup.sh`；指标容器使用上游 `tools` 镜像；出站审计在节点观察防火墙判定。均不修改 E2B 二进制。 |

**第三方开源依赖**：ClickHouse、Vector、OpenTelemetry Collector 由本方案部署到 AKS，复用 E2B Embed 的集成方式；Envoy Gateway、cert-manager 使用各自的 Helm chart。Azure 提供 AKS、负载均衡、磁盘和 DNS 等底层服务，这些开源工作负载本身仍由本方案部署和升级。例如 `otel-collector` 使用 OpenTelemetry 官方镜像，E2B Embed 提供参考配置，本项目维护独立 Deployment、OTLP/HTTP 接收和 ClickHouse 分库配置。

```mermaid
flowchart LR
    subgraph AZURE["Azure 原生托管 · Terraform 声明"]
        AKS["AKS · system / orch / build 节点池"]
        DATA["Azure Managed Redis / Blob / Managed Disks"]
        NETWORK["VNet / NAT / Load Balancer / DNS / 托管身份"]
        APPS["ACR / Container Apps / Log Analytics"]
    end
    subgraph E2B["E2B 官方开源 · 使用发布制品"]
        RUNTIME["API / client-proxy / orchestrator / template-manager / envd"]
    end
    subgraph PROJECT["本项目维护 · 补齐部署与运维需求"]
        ADAPT["多节点 Helm 配置 / node-prep / orch-autoscaler"]
        SAMPLER["sandbox-node-collector"]
        DASHBOARD["Dashboard / 沙箱滥用监测"]
    end
    OSS["第三方开源 · 部署在 AKS<br/>ClickHouse / Vector / OpenTelemetry / Envoy Gateway / cert-manager"]
    PG["PostgreSQL · 使用者自备<br/>推荐 Azure PostgreSQL Flexible Server"]

    AKS -->|"承载"| RUNTIME
    AKS -->|"承载"| OSS
    AKS -->|"承载"| SAMPLER
    APPS -->|"构建与托管"| DASHBOARD
    NETWORK --> AKS
    ADAPT -->|"部署与节点初始化"| RUNTIME
    RUNTIME -->|"目录与共享存储"| DATA
    RUNTIME -->|"E2B 数据库"| PG
    RUNTIME -->|"官方资源指标与日志"| OSS
    SAMPLER -->|"按沙箱的磁盘 I/O、网络吞吐与防火墙判定"| OSS
    OSS -->|"只读观测数据"| DASHBOARD
```

更新某个组件时，先确认代码来源和部署位置，再看[按组件选择升级入口](operations.md#按组件选择升级入口)。上游新增能力能覆盖现有缺口时，先核对接口、指标口径和多节点行为，再决定是否替换本项目补充组件。例如以后要停用自建采集器，需要先验证 E2B 原生指标能按 Sandbox ID 提供读写吞吐、IOPS、收发流量，并让 Dashboard 和评分切换到新数据源。

## 组件与放置

[可选运维功能](advanced.md)复用系统池。`ops-monitor` 每五分钟读取服务计数和 ClickHouse 磁盘容量。构建控制启用后，Dashboard 使用托管身份和 AKS 服务端 CA 读写 `e2b-build-control` 命名空间中的 ConfigMap。Azure 节点池操作由已有回收器提交。单租户 Entra 登录通过控制台身份的联合凭据实现。默认配置不创建 Entra 应用和构建控制命名空间。

| 组件 | 形式 | 节点池 | 说明 |
|---|---|---|---|
| api | Deployment ×1（可调） | system | REST API（:3000）与内部 gRPC（:5009）。通过 Kubernetes API 列举 Pod 发现沙箱节点 |
| client-proxy | Deployment ×1（可调） | system | 沙箱流量入口，按 `<port>-<sandboxID>.<domain>` 或 `E2b-Sandbox-Id` 头路由到沙箱所在节点的 `:5007` |
| orchestrator | DaemonSet | orch | 每节点一个，管理该节点上的 Firecracker 微虚机 |
| template-manager | DaemonSet | build | 构建模板（rootfs + 内存快照），产物写入 Blob |
| node-prep | DaemonSet | orch、build | 预留 hugepages、加载 nbd、必要时重启 kubelet、给节点加上禁止 cluster-autoscaler 缩容的注解（orch 节点由 orch-autoscaler 排空后再解除） |
| orch-capacity | Deployment（副本数由 orch-autoscaler 设置） | orch | 占位 pause Pod，反亲和保证常规池每节点最多一个；副本数大于可调度节点数时产生 Pending Pod，触发 cluster-autoscaler 扩容 |
| orch-autoscaler | Deployment ×1 | system | 本项目的伸缩控制器：按 `/nodes` 报告的 hugepages 需求加余量计算目标节点数，扩容时调大 orch-capacity；缩容时把节点设为 `standby`，等沙箱清空后解除缩容保护，交给 cluster-autoscaler 删除。见[沙箱节点自动伸缩](operations.md#沙箱节点自动伸缩orch-节点池) |
| ClickHouse | StatefulSet ×1（Standard SSD 32Gi，StorageClass `e2b-disk` 由 platform 创建并给磁盘打上本部署的标签） | system | 沙箱指标与日志 |
| Vector | Deployment ×1（可调） | system | 接收 orchestrator/envd 日志写入 ClickHouse |
| otel-collector | Deployment ×1 | system | 第三方 OpenTelemetry Collector（`otel/opentelemetry-collector-contrib`），采用 E2B Embed 的参考配置并由本项目适配。gRPC :4317 接收 E2B 服务指标；HTTP :4318 接收自建采集器的指标。`e2b.*` 写入 E2B 指标表，其余写入 `otel` 库。`otelCollector.enabled=false` 可关闭 |
| sandbox-node-collector | DaemonSet | orch | 每节点一个 Pod。`metrics` 每 5 秒从宿主机读磁盘和网络计数，经 OTel 写入 ClickHouse；`tracer` 采集 E2B TCP 防火墙判定，`writer` 直接写入 ClickHouse。权限、开关和队列按容器分开。见[配置与健康检查](operations.md#沙箱节点采集器sandbox-node-collector) |
| db-migrator / clickhouse-migrator / seed / team-limits / base-template | Helm hook Job | system | 迁移（含创建 NOLOGIN 的 `postgres` 角色）、写入团队与 API key、写入团队并发上限、构建 `base` 模板 |
| Envoy Gateway | Helm（控制器）＋ E2B chart（`Gateway`、`HTTPRoute`） | system | Gateway API 入口；Envoy 代理（2 副本）的 LoadBalancer Service 绑定 Terraform 创建的静态公网 IP |
| cert-manager | Helm（仅有域名时） | system | Let's Encrypt DNS-01，签发 `<domain>` 与 `*.<domain>` |
| Dashboard | 本项目镜像，Azure Container Apps | AKS 集群外 | 通过 E2B API 管理沙箱与节点；通过 VNet 只读查询 ClickHouse，提供资源图表、滥用告警和复核证据 |

外部服务：

| 服务 | 配置 | 访问方式 |
|---|---|---|
| PostgreSQL（用户自备） | 本方案不创建。连接串来自 `.env` 的 `PG_CONNECTION`，写入 Secret 的 `POSTGRES_CONNECTION_STRING`；要求见部署文档「PostgreSQL（用户自备）」 | 公网访问时按 `aks_egress_ip` 放行，Dashboard 另行核对；私有访问时需与集群 VNet 互通 |
| Azure Managed Redis | 默认 Balanced_B0、非 HA（`.env` 的 `REDIS_SKU`、`REDIS_HIGH_AVAILABILITY`），NoCluster，TLS :10000 | 私有终结点（privatelink.redis.azure.net） |
| Storage Account（默认 LRS，`STORAGE_REPLICATION`） | 容器 `templates`、`build-cache`，禁用共享密钥 | 私有终结点（privatelink.blob.core.windows.net）+ Entra ID |

生产部署请核对系统节点的副本分布。API、client-proxy 和 Vector 的多副本配置会优先分散到不同主机并生成 PDB。详见[运维取舍](operations.md#成本eastus2按需价格约数)。

## 多节点是如何实现的

上游 `embed/kubernetes` 把所有组件塞进一个 StatefulSet，只能运行在一台节点上。本方案把它拆开，并利用上游已经支持的三项能力：

1. **服务发现**：api 设置 `SERVICE_DISCOVERY_PROVIDER=kubernetes`，周期性列出命名空间内带 `app.kubernetes.io/name=orchestrator`（以及 `template-manager`）标签、处于 Running 的 Pod，以 `status.hostIP:5008` 建立 gRPC 连接，节点 ID 为 `spec.nodeName`。新节点加入、DaemonSet Pod 启动后自动进入调度池。
2. **调度**：api 在所有 ready 节点间放置沙箱（考虑各节点 CPU/内存负载与正在启动的沙箱数），并把「沙箱 → 节点 IP」写入 Redis 目录。
3. **共享存储**：`TEMPLATE_STORAGE_URL=azblob://templates`。模板构建产物与暂停产生的快照都写入 Blob，任何节点都能拉取模板启动沙箱，或在另一节点上恢复已暂停的沙箱。

流量路径：SDK → Envoy Gateway → client-proxy →（查 Redis 目录）→ 沙箱所在节点 `:5007`（orchestrator 内置代理）→ 微虚机内 envd 或用户端口。

## 沙箱节点

Firecracker 需要 KVM 和宿主机级别的资源，沙箱节点因此比较特殊：

- **VM 规格**：沙箱池默认 `Standard_D4s_v6`（4 vCPU / 16 GiB，`.env` 的 `ORCH_POOL_VM_SIZE`），支持嵌套虚拟化（`/dev/kvm`），没有本地临时盘。构建池保留 `Standard_D4ds_v6`。两种规格在 Ubuntu 24.04 上都满足上游 preflight：KVM、`nbd` 内核模块、glibc ≥ 2.35、磁盘空间。2026-12-18 已用同一沙箱验证两种机型的双向恢复，见[验收记录](reports/multinode-eastus2.md#伸缩控制器升级及出口预演eastus22026-12-18)。
- **hostNetwork + privileged + hostPID**：orchestrator 需要创建 TAP 设备、iptables 规则、网络命名空间和 NBD 设备。
- **宿主机进程**：tools 镜像中的 launcher 用 `nsenter -t 1` 在宿主机的所有命名空间中运行上游发布的 orchestrator 二进制。二进制、envd、内核、firecracker 由 `fetch-artifacts` 初始化容器从上游公开 bucket 下载并校验 sha256。
- **hugepages**：每节点预留 `SANDBOX_HUGEPAGES` 个 2 MiB 页（默认 3072，即 6 GiB，约 12 个 512 MiB 沙箱），orchestrator Pod 申请同等数量的 `hugepages-2Mi`。kubelet 只在 Pod 申请 hugepages 时放开 cgroup 的 hugetlb 限额。
- **DNS**：orchestrator 在宿主机挂载命名空间里运行，看到的是节点自己的 `/etc/resolv.conf`（Azure DNS），解析不了 `*.svc.cluster.local`。platform 根据**已部署的** AKS Service CIDR 推导 Vector、ClickHouse 和 OTel Collector 的固定 ClusterIP，分别取偏移 200、201、202，默认 `10.96.0.200`–`10.96.0.202`。Redis 与 Blob 通过 VNet 链接的私有 DNS 区域解析。
- **优雅终止**：DaemonSet 终止宽限期 180 秒。launcher 收到 SIGTERM 时先结束本节点所有沙箱 cgroup，再让 orchestrator 退出，避免残留孤儿微虚机。
- **升级策略**：`OnDelete`。`helm upgrade` 不会自动重启 orchestrator，因为重启会结束节点上的全部沙箱，由运维逐节点删除 Pod（见 operations.md）。
- **template-manager 独立节点池**：它与 orchestrator 都监听 `5008`（hostNetwork），不能共存在同一节点。

## 可观测性数据流

### 为什么要自建沙箱指标采集器

当前部署使用的 E2B Embed 提供按沙箱的 **CPU、内存、磁盘容量与已用量**，这些指标继续由官方组件采集。**磁盘用了多少空间**不能回答**每秒读写多少、完成多少次 I/O**。上游 orchestrator 虽能读到 Firecracker 的块设备统计，但导出的 `orchestrator.sandbox.fc.block.*` 直方图没有 `sandbox_id`；当前上游指标也没有可直接归属到单个沙箱的网络收发字节数。节点级指标会混合多个沙箱的活动，不能用于单个沙箱的诊断或疑似挖矿评分。

因此，`sandbox-node-collector` 的 `metrics` 容器在每个 `orch` 节点只读 Linux 计数器，把磁盘和网络活动关联到具体沙箱，无需改动 E2B 组件或在沙箱内安装 agent。指标由 OpenTelemetry Collector 写入 ClickHouse 的 `otel.otel_metrics_sum`。

| 归属 | 按沙箱采集的指标 | 数据来源与用途 |
|---|---|---|
| E2B 官方 `envd` + orchestrator | CPU 使用率、内存已用／缓存／总量、磁盘已用／总容量 | 沙箱内部的 Linux 统计；可看资源占用 |
| 本项目节点采集器 `metrics` | **磁盘读／写吞吐** `sandbox.host.disk.io` | Firecracker 的 `/proc/<pid>/io` 中累计的 `read_bytes`、`write_bytes`；相邻采样求差得到 B/s |
| 本项目节点采集器 `metrics` | **磁盘读／写 IOPS** `sandbox.host.disk.operations` | 沙箱根盘的 NBD 设备 `/sys/block/nbdN/stat` 中累计完成的读、写请求数；相邻采样求差得到 IOPS |
| 本项目节点采集器 `metrics` | **网络接收／发送吞吐** `sandbox.host.network.io` | Firecracker 所在网络命名空间的 `/proc/<pid>/net/dev` 中上联 `eth0` 的累计收发字节；相邻采样求差得到 B/s，可按分钟聚合用于评分 |

### 指标和日志流向

```mermaid
flowchart LR
    subgraph ORCH["AKS · orch 节点池（每个沙箱节点）"]
        subgraph UPSTREAM["E2B 官方组件"]
            ENVD["沙箱内 envd<br/>CPU、内存、磁盘容量"]
            ORCHD["orchestrator"]
            ENVD -->|"约每 5 秒拉取"| ORCHD
        end
        HOST["宿主机 Linux 计数器<br/>Firecracker 进程、根盘 NBD、上联 eth0"]
        CUSTOM["sandbox-node-collector · metrics<br/>按 Sandbox ID 补充磁盘吞吐、IOPS、网络收发"]
        HOST -->|"每 5 秒只读采样"| CUSTOM
    end

    subgraph SYSTEM["AKS · system 节点池"]
        OTEL["OpenTelemetry Collector"]
        GAUGE["ClickHouse<br/>sandbox_metrics_gauge 等 E2B 指标表"]
        COUNTER["ClickHouse · otel.otel_metrics_sum<br/>sandbox.host.* 累计计数"]
        SERVICE_METRICS["ClickHouse · otel.otel_metrics_*<br/>其余服务指标"]
        API["E2B API"]
        VECTOR["Vector"]
        LOGS["ClickHouse 日志表"]
        SERVICES["E2B API、client-proxy、template-manager<br/>服务指标"]
        SERVICES -->|"OTLP/gRPC"| OTEL
        OTEL -->|"e2b.* 经物化视图分发"| GAUGE
        OTEL -->|"sandbox.host.*"| COUNTER
        OTEL -->|"其余服务指标"| SERVICE_METRICS
        GAUGE --> API
        VECTOR --> LOGS --> API
    end

    ORCHD -->|"官方指标 · OTLP/gRPC :4317"| OTEL
    CUSTOM -->|"自建指标 · OTLP/HTTP :4318"| OTEL
    ORCHD -->|"orchestrator / envd 日志 · HTTP"| VECTOR
    API -->|"沙箱资源指标与日志"| DASH["Dashboard · Azure Container Apps<br/>沙箱详情、可观测性、沙箱滥用监测"]
    GAUGE -->|"只读查询 · 滥用监测与可观测性"| DASH
    COUNTER -->|"只读查询 · 磁盘、网络图表与滥用监测"| DASH
    SERVICE_METRICS -->|"只读查询 · 可观测性"| DASH

    classDef custom fill:#fff1cd,stroke:#9a6700,color:#532f00;
    class CUSTOM custom;
```

- 服务只要设置了 `OTEL_COLLECTOR_GRPC_ENDPOINT`（`host:port`，不带协议）就会上报遥测。chart 的 `e2b.otelEnv` 给 api、client-proxy 注入 `otel-collector:4317`，给运行在宿主机网络命名空间的 orchestrator、template-manager 注入采集器的固定 IP（默认 `10.96.0.202:4317`）。
- collector 配置（`charts/e2b/files/otel-collector.yaml`）取自上游，做了地址和密码的适配：`filter/external_metrics` 只放行 `e2b.*` 指标，ClickHouse exporter 设 `create_schema: false`，表结构由 clickhouse-migrator 创建；traces 和 logs 接到 `nop`。
- 本方案新增一条 `metrics/service` 管道：`filter/service_metrics` 放行 `e2b.*` 以外的全部指标，由 `clickhouse/otel` exporter 写入独立的 `otel` 库（exporter 自动建表，TTL 168 小时），不改动 E2B 自己的表。Dashboard 通过只读账号 `dashboard`（`charts/e2b/files/clickhouse-dashboard-user.xml`）查询，ClickHouse 不暴露到公网。
- 自建指标以累计计数上报，带有 `sandbox_id`、`execution_id`、`device`、`direction`，以及资源属性 `service.name=sandbox-node-collector` 和 `host.name`。Dashboard 用同一次运行的相邻样本算速率，避免暂停恢复后把旧计数算进新进程；网络字节数可用于评分，但不包含远端地址或协议，不能据此识别矿池。
- Dashboard 经 `snet-dashboard` 接入 VNet，通过 `clickhouse-internal`（HTTP :8123）只读查询 `default.*` 和 `otel.*`。

## 沙箱滥用监测

这是本项目自建的运维模块，包含两条独立的检测路径。**疑似挖矿**使用沙箱资源指标计算早期信号与长期评分；**疑似公网扫描**使用节点 TCP 防火墙审计，按 Sandbox ID、目的 IP 和端口识别横向或纵向扫描。两者均由 `dashboard` 只读查询 ClickHouse，在 **Abuse monitoring** 中展示证据，不依赖模板名称或 metadata。

```mermaid
flowchart LR
    OFFICIAL["E2B 官方资源指标<br/>CPU / 内存 / 已用磁盘空间"]
    HOST["本项目宿主机采集器<br/>按沙箱采集磁盘吞吐、IOPS 和网络收发"]
    STORE["ClickHouse<br/>按 Sandbox ID 关联指标"]
    OFFICIAL --> STORE
    HOST --> STORE
    FIREWALL["orchestrator TCP 防火墙<br/>按沙箱放行或阻断"] --> AUDIT["sandbox-node-collector · tracer / writer"]
    AUDIT --> EGRESS["ClickHouse · sandbox_egress"]

    subgraph ABUSE["本项目 · 沙箱滥用监测"]
        EARLY["早期检测<br/>50 秒窗口 · Suspected mining"]
        SCORE["长期评分<br/>有效分钟 · Watch / Review"]
        SCAN["公网扫描检测<br/>固定 5 分钟桶 · Suspected scan"]
        VIEW["Dashboard 列表与详情<br/>两类信号及各自证据"]
        EARLY --> VIEW
        SCORE --> VIEW
        SCAN --> VIEW
        SCAN --> HISTORY["Egress review<br/>按历史时段复核"]
    end

    STORE -->|"只读查询"| EARLY
    STORE -->|"只读查询"| SCORE
    EGRESS -->|"只读查询"| SCAN
    VIEW --> OPERATOR["运维人工复核<br/>按需使用已有 Pause / Kill 操作"]
    HISTORY --> OPERATOR
```

列表和详情的判定随查询窗口变化。挖矿证据可与资源曲线、**Logs** 中的 CPU 阈值日志对照；扫描证据可在 **Egress review** 按 UTC 时间复核，沙箱结束后仍可查到保留期内的判定。详见[挖矿规则](dashboard.md#疑似挖矿告警)、[扫描规则](abuse-monitoring.md#疑似公网扫描)和[滥用监测验收](reports/multinode-eastus2.md#沙箱滥用监测验收)。

## 网络

默认 `AKS_OUTBOUND_TYPE=userAssignedNATGateway`：

```
VNet 10.40.0.0/16
├─ snet-system             10.40.0.0/22   system 节点池             ─┐
├─ snet-sandbox            10.40.4.0/22   orch / build 节点池        ─┴─ NAT Gateway（固定出网 IP）
├─ snet-private-endpoints  10.40.9.0/24   Redis / Blob 私有终结点
└─ snet-dashboard          10.40.10.0/27  Dashboard 的 Container Apps 环境（委派 Microsoft.App/environments，出站也走 NAT）
Pod CIDR 10.244.0.0/16（Azure CNI Overlay） · Service CIDR 10.96.0.0/16
```

- 入站：一个静态 Standard 公网 IP，Envoy Gateway 为 `e2b` Gateway 生成的 LoadBalancer Service 通过注解绑定它（`externalTrafficPolicy: Local`，保留客户端源地址）。DNS A 记录 `api` 和 `*` 指向该 IP。
- 默认出站（`AKS_OUTBOUND_TYPE=userAssignedNATGateway`）：沙箱访问互联网（pip/npm 等）、节点下载镜像和制品以及 Dashboard 的出站流量，都走 NAT Gateway。本部署已于 2026-12-19 切换为下面的 `loadBalancer` 并移除 NAT。
- 可选 `loadBalancer`：AKS 在现有 Standard LB 上使用独立的 `pip-<前缀>-lb-egress` 出站前端，保留 Envoy 入站 IP。`system` 和 `sandbox` 子网不再关联 NAT。`EGRESS_MIGRATION=true` 时仍为 `snet-dashboard` 保留 NAT；完成切换后 Dashboard 使用 Container Apps 自身的出口。见[迁移步骤](operations.md#切换-aks-出站)。
- 内部负载均衡：Service `clickhouse-internal`（Azure 内部 LB）固定使用 system 子网倒数第 6 个地址（默认 `10.40.3.250`），只供 Dashboard 读取 ClickHouse。
- 微虚机网络由 orchestrator 在宿主机上创建（每个沙箱一个网络命名空间与 TAP），不消耗 VNet 或 Pod IP。

## 身份与权限

| 身份 | 用途 | 权限 |
|---|---|---|
| `id-e2b-aks`（控制平面） | 管理负载均衡器、绑定静态 IP、给节点分配 kubelet 身份 | RG 上 Network Contributor；kubelet 身份上 Managed Identity Operator |
| `id-e2b-kubelet`（节点） | 拉取镜像；**orchestrator / template-manager 访问 Blob** | 存储账号上 Storage Blob Data Contributor |
| `id-e2b-cert-manager` | DNS-01 写 TXT 记录（Workload Identity） | DNS 区域上 DNS Zone Contributor |
| `e2b-dashboard`（Container App） | dashboard 拉取镜像、读取 Azure 资源 | ACR 上 AcrPull；资源组上 Reader |
| 部署者（运行 Terraform 的用户） | 安装 Helm chart、排障 | AKS RBAC Cluster Admin；存储账号 Blob Data Contributor |

AKS 关闭了本地账号，使用 Entra ID 和 Azure RBAC，`kubectl` 需配合 `kubelogin`。

## 与上游单节点方案的主要差异

| 项 | 上游 embed/kubernetes | 本方案 |
|---|---|---|
| 拓扑 | 1 个 StatefulSet，全部组件同 Pod | 每组件独立工作负载，沙箱节点 DaemonSet |
| 服务发现 | `local`（127.0.0.1:5008） | `kubernetes`（Pod 标签 + hostIP） |
| 模板/快照存储 | 节点本地目录 | Azure Blob（多节点共享） |
| PostgreSQL | 容器 | 用户自备（连接串注入，支持 TLS verify-full） |
| Redis | 容器 | Azure 托管服务（私有网络，TLS） |
| ENVIRONMENT | `local` | `prod`（避免 local 模式的发现与 NFS 行为） |
| 入口 | 节点 IP + 端口 | Envoy Gateway（Gateway API）+ 通配符证书 |
| Dashboard | 使用 E2B Embed 提供的 Dashboard 镜像 | 部署本项目 `dashboard/` 到 Azure Container Apps，用于 AKS 运维、资源观测和风险复核 |
| 沙箱滥用监测 | 上游提供资源遥测、CPU 等阈值日志、TCP 防火墙判定和出站审计表结构 | 自建[沙箱滥用监测](#沙箱滥用监测)：挖矿风险评估、基于节点出站审计的公网扫描检测，以及 Dashboard 人工复核入口 |

## 安全说明

- **kubelet 身份对节点上所有 Pod 可见**：orchestrator 运行在宿主机命名空间中，无法使用 Workload Identity 投射的令牌，因此使用节点的 kubelet 托管身份。Azure IMDS 默认对同节点所有 Pod 开放，拿到这个身份的令牌即可读写模板存储。缓解措施：
  - orch/build 节点池带 `NoSchedule` 污点。E2B 工作负载、本项目的 `node-prep`、沙箱指标采集器按各自的节点角色和容忍配置调度；
  - 该身份只在存储账号上授权（另有 AcrPull 等 AKS 默认权限）；
  - `imds-guard` 在每个节点阻断普通（非 hostNetwork）Pod 访问 IMDS 和 WireServer，见[节点元数据访问限制](operations.md#节点元数据访问限制)。能在节点上运行 hostNetwork 或特权 Pod 的主体仍可获取该身份。
- **特权容器**：沙箱节点上的 Pod 是 privileged + hostPID + hostNetwork，等同于节点 root。不要给不受信任的工作负载这些节点的调度权限。
- **沙箱隔离**依赖 Firecracker 微虚机，与上游 E2B 一致。
- **Terraform state** 含所有密钥（PG 密码、Redis 访问密钥、团队 API key、管理员令牌）。state 账号禁用共享密钥，只能通过 Entra ID 访问，并开启版本控制与软删除。不要把 state 提交到 git。部署配置集中在 `.env`（含 PostgreSQL 密码，已加入 `.gitignore`，不要提交）。
- **存储账号公网访问**：节点经私有终结点访问 Blob。SDK 构建模板时上传本地文件（`COPY` 指令），使用 orchestrator 签发的用户委托 SAS，从客户端直接写 Blob，上传地址是 `<账号>.blob.core.windows.net`，由客户端所在网络的 DNS 决定走私网还是公网。设置 `STATE_PE_*` 后，infra 会在部署机 VNet 为模板存储账号建私有终结点，该 VNet 内的客户端走私网，存储公网可以关闭（仅 Entra ID/SAS，无共享密钥）。VNet 之外的客户端需经 VPN 接入或开启存储公网。PostgreSQL 可用 `POSTGRES_SERVER_ID` 建私有终结点，见 deployment.md「组织策略关闭公网访问（全私网部署）」。
- **管理接口**：Dashboard 经内部负载均衡器（`api-internal`）调用 API，管理员令牌不走公网。无域名时公网入口丢弃 `X-Admin-Token`。
- **无域名模式**（sslip.io）只有 HTTP，团队 API key 和沙箱流量仍明文传输，只能用于验证。
- **告警与备份**：见[运维](operations.md#告警)和[备份与恢复](backup.md)。
