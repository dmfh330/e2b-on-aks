# E2B on AKS 与官方 Azure BYOC：资源差异与低成本部署策略

[English](../cost.md) | **简体中文**

**默认保留两个沙箱节点。** 优先复用官方已验证的公开组件和 AKS 原生能力，按实际负载决定是否独占节点。当前最低完整配置为 4 台；已有模板且可以暂停构建时，可尝试只运行 3 台。两种模式都保留跨节点调度和恢复所需的两个 orchestrator。

## 比较依据

- 本项目：[架构](architecture.md)、[AKS](../../terraform/infra/aks.tf)、[网络](../../terraform/infra/network.tf)、[数据服务](../../terraform/infra/data.tf)、[Helm 默认值](../../charts/e2b/values.yaml)、[Dashboard](../../terraform/dashboard/main.tf)。2026-12-18 核对 Azure 节点池、VMSS、网络和 Dashboard 配置。下文估算正常运行时的成本，历史机型及常驻 Dashboard 单列为迁移前基线。
- 官方：一次 E2B 官方 Azure BYOC 部署在 2026-12-17 的资源盘点（原始盘点记录不随仓库发布）。盘点时集群已停、实例为零，4 个资源组保留 29 项 Azure 资源。下文计算数据来自停机前记录。不能直接把 Azure 资源数与 Terraform 声明数比较。
- 该样本不代表所有 BYOC 部署。未观察到的服务可能位于客户订阅之外。官方组件名可核实，内部调度算法、请求路径和数据归属仍有未知。上游 `embed/kubernetes` 是发布及配置参考，不能用它的单节点拓扑推断 BYOC。

## 节点与成本

| 工作负载 | 本项目正常运行 | 官方停机前样本 |
|---|---|---|
| 系统 | system：1–2 × D4as_v6，共享平台服务 | system：2 × D4s_v6；default：1 × D4s_v6，带代理标签，实际负载未知 |
| 入口、代理 | Envoy 代理 2 副本、API 和 client-proxy 各 1 副本，共用 system | NAP：Edge 3 × 4 vCPU，代理 2 × 2 vCPU |
| ClickHouse | system 上单副本 | NAP：1 × 4 vCPU |
| 沙箱 | orch：2–3 × D4s_v6，每台预留 6 GiB 大页 | runtime 常规池 0 台；NAP：1 × 8 vCPU |
| 模板 | build：1 × D4ds_v6，与 orch 同用宿主机端口 5008，须分开 | 未确认独立构建节点或构建服务位置 |
| 合计 | **4–6 台，16–24 vCPU** | **10 台，40 vCPU**，其中 7 台来自 NAP |

两边对比点的沙箱宿主机均有 8 个标称 vCPU（本项目取下限），无法据此推算同等吞吐、沙箱并发或费用。官方样本的 40 vCPU 也不能作为采购下限。系统池只有一台时，多个副本仍可能同时中断。

**低成本运行方式：** 首次安装及构建时保留 4 台起。若只用已有模板，按[暂停构建池](operations.md#只运行已有模板时暂停构建池)用 `scripts/build-pool.sh` 停 `build`，最低降到 **3 台、12 vCPU**。每停一小时减少一台 D4ds_v6 的运行时间；构建不会自动唤醒，升级前需恢复；可设 `BUILD_POOL_AUTO_STOP_MINUTES` 由集群内 [build-pool-reaper](operations.md#构建池自动回收) 在租约过期且无活动构建后自动停池（2026-12-19 已在 Azure [实测](reports/multinode-eastus2.md#构建池自动回收eastus22026-12-19)；本部署设为 60 分钟，新部署默认关闭）。2026-12-18 已在 Azure [验证已有模板和跨节点恢复](reports/multinode-eastus2.md#构建池停启与-d4s_v6-验收eastus22026-12-18)。勿压缩为单个 orch，勿用可随时回收的实例承载活跃沙箱。

## Azure 用量成本估算

### Chart 0.4.0 可选功能

- 默认节点数量不变。[Entra](advanced.md) 使用联合身份，组分配和条件访问需核对许可证。构建控制复用回收器。按快照价格，每多运行一台 D4ds_v6 一小时，计算费用增加约 $0.249。即使未提交模板，申请窗口也可能产生费用。界面按采样节点小时估算，跳过采样中断时段。
- 可选 `ops-monitor` 每五分钟执行，运行时请求 10m CPU、32 MiB 内存。接收端、出站流量和日志需计入预算，无需专用 VM。无需业务通知时可只使用现有 Azure 资源告警。
- [三区示例](../../examples/multi-zone.env.example)比体验配置增加两台 D4as_v6 系统节点、一台 D4s_v6 沙箱节点、三块系统盘和 Standard 控制面。按 730 小时估算，每月额外约 **$539.94**，另计高可用 Redis、ZRS 和浮动用量。与下方生产示例分别估算。默认仍保留两个沙箱节点的最低配置。

**默认配置预算：$795.28/月**，包括四台 VM、NAT、按需 Dashboard、两个私有终结点（Redis、运行时 Blob）和两个私有 DNS 区。未计用户自备的 PostgreSQL、网络用量和下列浮动费用。各场景沿用相同区域的价格快照。

| 配置 | 私有终结点 / DNS 区 | USD/月 | 估算脚本参数 |
|---|---|---:|---|
| `.env.example` | 2 / 2 | 795.28 | 无 |
| 启用 `STATE_PE_*`（state 和 SDK 上传终结点） | 4 / 2 | 809.88 | `--state-pe` |
| 默认配置仅加 `POSTGRES_SERVER_ID` | 3 / 3 | 803.08 | `--postgres-pe` |
| 两项都开：数据服务私网访问 | 5 / 3 | 817.68 | `--private-access` |
| 数据服务私网访问、构建池运行 30h | 5 / 3 | 643.38 | `--private-access --build-hours 30` |
| 同样构建 30h，LB 出站并移除 NAT | 5 / 3 | 610.53 | `--private-access --build-hours 30 --lb-egress` |

后面的逐项对比采用**五个终结点**的口径，比默认配置每月多 $22.40。部署机已有 DNS 区不计入。数据服务使用私网时，SDK 和 Dashboard 入口仍可对公网提供服务。两组选项覆盖的数据路径不同，限制访问前请先确认 DNS 和路由。官方样本十台全部运行整月约 $1,786；若七台动态节点只运行半月，约 $1,201。区域、节点小时和负载不同，不能据此推断同等业务量下的节省比例。

[生产参考示例](../../examples/production.env.example)增加一台 system 节点（每月计算约 $132.86、系统盘 $17.92）和 Standard 控制面（约 $73）。在默认预算上至少增加 $223.78，**另计**高可用 Redis、ZRS、告警、数据库和用量。按实测需求调整容量。Dashboard 图表和伸缩恢复逻辑的变更没有新增常驻服务。

**已落地范围（2026-12-18）：** 正式 `orch` 池已轮换为 2–3 台 D4s_v6，Dashboard 已验证空闲缩零和 HTTP 唤醒。按现有 ClickHouse HDD、四台 VM 整月和 Dashboard 活跃 30 小时估算，$882.48 → **$802.52/月**，预计每月少 $79.96。2026-12-19 起构建池自动回收、全私网访问均已上线，AKS 已改用 LB 出站并移除 NAT：按现有 HDD、整月运行 build 约 **$783.96/月**，build 每月只运行 30 小时约 **$609.66/月**。见[出口迁移记录](reports/multinode-eastus2.md#移除-nat-改用-lb-出站eastus22026-12-19)。2026-12-20 Dashboard 从 0.5 vCPU / 1 GiB 降到 0.25 vCPU / 0.5 GiB，按需 30 小时每月再少 $0.81，见[规格评估](dashboard.md#容器规格)；本节以下数字均按新规格计算。

### 口径与明细

价格快照：2026-12-18 [Azure Retail Prices API](https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices)，[D4ds_v6 查询示例](https://prices.azure.com/api/retail/prices?$filter=armRegionName%20eq%20%27eastus2%27%20and%20armSkuName%20eq%20%27Standard_D4ds_v6%27%20and%20priceType%20eq%20%27Consumption%27)。按各自区域、本项目 `eastus2`（Redis `eastus`）、官方 `westus2`，Linux 按需、USD、730 小时/月，排除 Windows、Spot、低优先级及预留价。未抵扣优惠、赠额、免费用量，也未加税。两边均为**运行预算**，实际停机期间不能套用整月 VM 费用。

| Azure 项目 | 本项目 USD/月 | 官方样本 USD/月 | 数量与零售单价（美元） |
|---|---:|---:|---|
| AKS Free 控制面 | 0 | 0 | 两边均为 Free |
| 常规节点计算 | 609.55 | 442.38 | 本项目 D4as_v6 × 1 @ 0.182/h、D4s_v6 × 2 @ 0.202/h、D4ds_v6 × 1 @ 0.249/h；官方 D4s_v6 × 3 @ 0.202/h |
| NAP 节点计算 | 0 | 1,045.36 | 官方 D4s_v6 × 2 @ 0.202/h、D4s_v5 × 2 @ 0.192/h、D2s_v5 × 2 @ 0.096/h、D8ds_v5 × 1 @ 0.452/h |
| Premium 系统盘 | 71.68 | 179.20 | 4 / 10 × P10（128 GiB）@ 17.92/月；官方 7 台 NAP 的容量为假设 |
| ClickHouse 数据盘 | 2.40 | 9.60 | 按部署目标 Standard SSD LRS，32 GiB 为 E4，100 GiB 按 E10 档 |
| Managed Redis B0 | 11.68 | 23.36 | [B0](https://azure.microsoft.com/pricing/details/managed-redis/) @ 0.016/h，非 HA 按 1 个、HA 按 2 个计费单元估算 |
| NAT Gateway | 32.85 | 0 | 默认 1 / 0 × 0.045/h；仅切换 AKS 路由而保留网关时仍需支付 |
| Standard LB | 36.50 | 18.25 | 公网和内网各一台 / 共用一台，按每台前 5 条规则 0.025/h 预算 |
| Standard 公网 IPv4 | 7.30 | 7.30 | 各 2 × 0.005/h |
| Private Endpoint | 36.50 | 7.30 | Redis、运行时 Blob、状态 Blob、部署机侧运行时 Blob、PostgreSQL / 仅 Redis，0.01/h/个 |
| DNS 区 | 1.50 | 1.00 | 本项目 3 个私有区（blob、redis、postgres；state 侧区域属外部资源组未计）/ 官方一公一私，0.50/月/个 |
| Blob 热层 LRS | 1.84 | 1.84 | 各假设两个账户合计月均 100 GB × 0.0184/GB/月 |
| ACR | 5.07 | 50.69 | Basic 0.1666/天、Premium 1.6666/天，按 730/24 天 |
| Dashboard 计算 | 0.81 | — | Consumption 0.25 vCPU / 0.5 GiB，假设活跃 30h（含冷却时间），其余时间缩零；官方客户侧未见对应实例 |
| **已估算项目合计** | **817.68** | **1,786.28** | 按新部署的 ClickHouse SSD 计算，不含下述未知用量和外部服务 |

**影响预算的假设：**

- 本项目三个池的 Azure 配置均为 `Managed`、128 GiB，VMSS 使用 `Premium_LRS`。带本地临时盘不等于使用临时系统盘。启动验收时从 `data-clickhouse-0` PVC 反查 Azure 盘，确认现网 `managed-csi` 使用 32 GiB `Standard_LRS`（S4 HDD，$1.536/月）。按此盘估算，固定四节点时从原 D4ds_v6 沙箱池、常驻 Dashboard 的 $876.00/月降至 $801.71/月。机型每月少 $68.62，Dashboard 按上述假设少 $5.67。官方常规 runtime 池当时 0 台，不计 256 GiB 盘；若 NAP 七块均为 P15（256 GiB，34.56/月），整月再加 $116.48。
- **用量另加**：基表没有流量实测，按 0 GB 处理量起算。NAT 每 GB $0.045，Standard LB $0.005，Private Link 首档 $0.01。若三类计量各 100 GB，本项目加 $6，官方仅后两类加 $1.50。不同链路应按各自实际计量填入。公网带宽、跨区（含本项目跨区域 Redis）、Blob/磁盘操作、快照、DNS 查询、Key Vault 操作、Redis 持久化附加用量、日志摄取、ACR 构建及超额存储、Container Apps 请求和其他托管附属资源未计。
- PostgreSQL 为本项目外部必需依赖，规格和分摊未知；官方客户侧未观察到对应实例。两边均未计数据库费用。官方商业许可及运维费用不属于 Azure 用量。估算不代表账单总额；应以 Azure Cost Management 分服务实际用量复核。
- Dashboard 活跃每秒 `0.25 × 0.000024 + 0.5 × 0.000003`，空闲每秒 `0.25 × 0.000003 + 0.5 × 0.000003`。若持续活跃，整月计算约 $19.71。新配置默认空闲缩零，按 30 活跃小时（含冷启动及冷却）约 $0.81；常驻时（另有 700 小时空闲）约 $6.48。频繁访问时未必比常驻便宜，见 [Container Apps 计费](https://learn.microsoft.com/azure/container-apps/billing)。

### 场景与复算

| 场景 | 月预算 USD | 约束 |
|---|---:|---|
| 迁移前：四节点，orch D4ds_v6、常驻 Dashboard | 876.00 | 按现有 HDD；换成新部署 SSD 同口径为 $876.87 |
| 四节点，orch D4s_v6、按需 Dashboard | 801.71 | 全私网之前；按现有 HDD，新部署 SSD 为 $802.58 |
| 上一行 + 全私网（部署机侧 Blob、PostgreSQL 私有终结点） | 816.81 | 当前现网；按现有 HDD，新部署 SSD 为 $817.68。以下各行均含全私网 |
| 三节点，整月不构建 | 635.91 | 以下各行按新部署 SSD，保守保留 build 系统盘预算；无自动唤醒 |
| 三节点 + build 30h | 643.38 | 保留 D4ds_v6 构建，按租约自动回收；按现有 HDD 为 $642.51 |
| 上一行 + AKS 使用 LB，保留 Dashboard NAT | 647.03 | 假设迁移期持续整月；多一个静态 IP，每月多 $3.65 |
| 上一行完成迁移、移除 NAT | **610.53** | 按同一新部署 SSD 口径；保留现网 HDD 时 $609.66。Dashboard 数据库已走私网，不再依赖 NAT |
| 三节点 + build 30h，orch/build 改 D4s_v6 | 641.97 | D4s_v6 构建未验证，每月只再省 $1.41 |
| 官方 3 台常规整月 + 7 台 NAP 各 365h | 1,200.88 | NAP 系统盘随节点按比例计；缩短运行时长可能改变可用性 |

在仓库根目录离线复算，脚本内固定价格快照，不读取 `.env` 或账单。各参数独立，默认为四台和十台整月、Dashboard 按需 30h、Blob 100 GB。暂停 build 时 VM 时长可减，系统盘是否释放需实际核账。

```bash
python3 scripts/estimate-azure-cost.py
python3 scripts/estimate-azure-cost.py --private-access --existing-pvc
python3 scripts/estimate-azure-cost.py --existing-pvc --legacy-state-only
python3 scripts/estimate-azure-cost.py --d4ds-orch --keep-warm --existing-pvc --legacy-state-only
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --nap-hours 365
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --d4s-orch
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --d4s-orch --lb-egress --egress-migration
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --d4s-orch --lb-egress
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --d4s
python3 scripts/estimate-azure-cost.py --blob-gb 200 --nat-gb 100 --lb-gb 100 --private-gb 100
```

## 优化顺序与技术依据

1. **构建池优先。** 每少运行 100 小时省 $24.90。上游 [构建入口](https://github.com/e2b-dev/runtime/blob/b6ab7d0254d7c242dec9c3bd29b1679c1cc8f5c5/packages/api/internal/handlers/template_start_build_v2.go#L238-L262) 立即选 builder，找不到时返回 503；请求不会自动生成待调度 Pod。当前 DaemonSet 和缩容保护也不支持按请求归零。先按构建窗口停启。自动化需在提交前唤醒、确认 API 发现节点、阻止并发停池并确认任务排空；仅设置 `min_count=0` 或安装 Karpenter 均不够。
2. **orch 已迁移，build 保留原机型。** `eastus2` 同为 4 vCPU / 16 GiB 的 [D4s_v6 支持嵌套虚拟化](https://learn.microsoft.com/azure/virtual-machines/sizes/general-purpose/dsv6-series)，$0.202/h，订阅 Dsv6 配额核对时剩 100 vCPU，有可用区限制。相对 D4ds_v6 每台整月少 $34.31，无本地临时盘。2026-12-18 已验证 KVM、大页、NBD、磁盘余量及[两种机型双向恢复](reports/multinode-eastus2.md#伸缩控制器升级及出口预演eastus22026-12-18)。每台各 120 秒限速读写，写入及 fsync 的 P95 分别为 D4s_v6 2.10 ms、D4ds_v6 1.56 ms；重 I/O 场景仍需代表性压测。生产变更按[整个池排空及轮换流程](operations.md#轮换-orch-机型)操作。D4ds_v5（$0.226/h）及 D4as_v5 有订阅区域限制。D2s_v6（$0.101/h）只有 8 GiB，不符合当前 6 GiB 大页不超过内存一半的检查；[AKS 系统池](https://learn.microsoft.com/azure/aks/use-system-pools)至少 4 vCPU，本项目另要求 16 GiB。保留现有 system 规格。
3. **可选 Standard LB 出站。** [AKS 支持自建 VNet 迁移](https://learn.microsoft.com/azure/aks/egress-outboundtype)到 `loadBalancer`。本项目沿用官方的入站、出站独立前端设计，额外用 Terraform 预分配出口 IP 以便提前放行。按[迁移及回退步骤](operations.md#切换-aks-出站)操作。完全移除 NAT 后，整月少 $32.85 固定费；相同 AKS 出站处理量每 GB 另省 $0.04。比较时给两种模式都传 `--aks-egress-gb 100`，不要在 `--nat-gb` 或 `--lb-gb` 重复计入。本项目模型中该场景差额 $36.85/月，公网带宽单独计费。Dashboard 的 Container Apps 有自己的出口；保留其固定 NAT 需求时没有上述固定费节省。
4. **NAP 单独试验。** [AKS 托管 Karpenter](https://learn.microsoft.com/azure/aks/node-auto-provisioning)响应 Pending Pod，无法感知宿主机微虚机是否空闲。验证限定机型、总容量、禁止主动合并和排空后再替换节点供应机制；保留必要的沙箱生命周期控制。无需仅为复制官方拓扑而拆分空闲节点。

## 组件和设计模式

| 领域 | 本项目 | 官方样本 | 低成本取舍 |
|---|---|---|---|
| 部署边界 | 主组 + AKS 托管组；Terraform 管理四阶段，Helm 发布 | bootstrap、加密、主组、AKS 托管组；控制台经 executor 部署，Argo CD 管理 14 个应用 | 保留 Terraform；多集群确有持续同步需求时再评估 Argo CD，同一对象只交给一个管理方 |
| 控制面 | 开源 API、用户自备 PostgreSQL、迁移与团队初始化 | edge-api；客户资源未见 PostgreSQL | 保留数据库，不能据此推断官方无数据库或直接替换 API |
| 调度 | Kubernetes 服务发现，DaemonSet，orch-autoscaler 计算大页需求、排空，Cluster Autoscaler 增减 VMSS | fleet-operator、Karpenter 池和 AKS NAP 的历史记录；盘点时 NAP 为 Manual | 复用 AKS 扩缩容；仅补足宿主机沙箱感知。验证 NAP 前保留缩容保护 |
| 集群网络 | AKS Free、Azure CNI Overlay；`AKS_CILIUM_ENABLED=true` 可选 | AKS Free、Overlay + Cilium | 优先在新集群测试[托管 Cilium](deployment.md)，不新增独立控制器或节点池 |
| 入口 | LB、Envoy Gateway、配置域名后用 cert-manager 和 Azure DNS；无域名仅 HTTP 验证。Dashboard 经内部 LB 调 API，复用现有内部 LB，不超过前 5 条规则，不另收费 | Standard LB、Envoy Gateway、cert-manager、ACME DNS 区 | 继续复用；利用已有软拓扑分散，按负载增加副本 |
| 出口和私网 | 默认共享 NAT，可选 AKS LB 静态出口（本部署已切换并移除 NAT）；system、sandbox、私有终结点、Dashboard 分子网；Redis 和 Blob 私有终结点 | LB 出站规则；节点与 Redis 私有终结点共子网，未见 Blob 私有终结点 | 2026-12-19 本部署已切换到 LB 出站并移除 NAT，Dashboard 数据库走私网。先验证 Dashboard 私网数据库访问、白名单和 SNAT 余量 |
| Redis | Managed Redis B0，非 HA，NoCluster、NoEviction，未显式配置 AOF | B0，HA、OSSCluster、VolatileLRU、每秒 AOF | 保留廉价默认值并接受单点风险；按恢复目标选 HA，单独验证客户端与淘汰策略 |
| Blob | 状态与运行时账户分离；templates、build-cache；快照跨节点共享 | 状态与运行时账户分离；fc-templates、fc-build-cache | 继续 LRS、Entra 授权和共享存储；节点、部署机 SDK 上传均走私有终结点，公网被策略关闭不受影响（[实测](reports/multinode-eastus2.md#全私网访问eastus22026-12-19)）；官方恢复能力未实测 |
| 观测 | ClickHouse 32 GiB Standard SSD、Vector、OTel、沙箱级 I/O、网络与防火墙审计 | ClickHouse 100 GiB Standard SSD、云指标采集身份 | 先控保留期和写入量，持续出现资源争用再拆池；官方沙箱级监测范围未知 |
| 镜像和控制台 | 公开运行时镜像；ACR Basic、Container Apps、Log Analytics 承载自建 Dashboard，通过内部 LB 读 ClickHouse | Premium ACR 用于运行时，E2B 控制台发起管理 | 无需为公开镜像默认升级 ACR；仅需 SDK 时可省去独立 dashboard 部署阶段及其管理功能 |
| 身份 | AKS、kubelet、cert-manager、Dashboard 身份；宿主机经 kubelet 身份访问 Blob，`imds-guard` 阻断普通 Pod 借用 | runtime、Argo CD、证书、云指标等独立工作负载身份；Google 联合 executor、Lighthouse | 优先验证 runtime 独立身份与宿主机令牌兼容性；自管无需厂商远程授权 |
| 加密 | 平台默认加密，未配 CMK 或 DES | 主机加密；Key Vault 同一版本密钥供运行时 Blob、Redis、ACR 和磁盘加密集使用；状态账户例外 | 按合规要求引入，同时验证密钥轮换、授权与恢复 |

## 后续变更的验收条件

**2026-12-22 默认值变化**：新增 `imds-guard`（复用现有节点，请求 5m CPU / 16 MiB）和可选告警（默认关闭；开启后指标告警约每条每月 $0.1）。节点不可用超过 5 分钟且剩余容量不足时，`orch` 会扩一台，故障期间多出该节点的小时费用。上表金额未变。

**2026-12-18 额外扩容修正（Helm revision 22）**：旧版仅按角色匹配，临时池加入会增加常规池占位副本。新版使用 AKS `agentpool` 标签限定管理范围，按实际需求增加占位，沿用原有排空保护。无需新服务。已实测从 3 台自然回收至 2 台，按[临时池复测步骤](../../terraform/d4s-test/README.zh-CN.md)加入额外 D4s_v6 后原池及占位数量均保持 2。移除临时池后，[14 个真实沙箱触发 2→3 扩容](reports/multinode-eastus2.md#真实负载扩容)，从开始创建到新节点就绪 134.5 秒，第 15 个沙箱落在新节点并通过检查。离线测试：`python3 -B -m unittest discover -s tests -v`。

1. **先复用。** 先核对上游公开发行版、官方样本、AKS 托管能力及开源实现。`edge-api`、`fleet-operator` 的未公开行为不作为已知接口。保留自建适配时记录缺口；上游覆盖宿主机初始化、排空或按沙箱观测后，以同一验收用例替换。
2. **先测再增配。** 查看系统池调度失败、代理延迟、ClickHouse 磁盘增长和沙箱排队。优先调资源请求、保留期和副本，持续瓶颈才增加常驻节点。KVM、临时盘、大页和节点就绪时间都要纳入低价 SKU 选型。
3. **分开验证。** Cilium 测试网关、固定 ClusterIP、宿主机网络、私有 DNS、出站审计。NAP 在隔离环境验证从零预配、缩容排空、节点合并和费用上限；不能直接与当前 Cluster Autoscaler 叠加，且 NAP 不支持上述停池方式。
4. **回归。** 依照[多节点验收](verification.md)确认分布、暂停、跨节点恢复、构建和代理，记录变更前后节点小时、故障影响与回退步骤。三节点模式单独测已有模板；恢复 build 后再跑完整验收。
