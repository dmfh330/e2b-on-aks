# E2B BYOC 在 Azure 上的部署架构与资源清单

核验时间：2026-12-17 12:54–12:59 UTC。订阅：Visual Studio Enterprise 订阅（`<subscription-id>`），与 [main.tf](./main.tf) 的订阅、租户一致。区域：美国西部 2（`westus2`，DNS 区及其链接为全局资源）。E2B 部署 ID：`<deployment-id>`。

**快速导航**：[部署架构与时间线](#从本地-terraform-到运行集群) · [资源清单](#逐项清单) · [节点与算力](#节点与算力) · [身份与授权](#谁能管理哪些资源) · [后续研究](#后续研究方向)

## 先看结论

- **谁在部署？** 用户把 E2B 生成的 Terraform 复制到本目录，在本地跑完 bootstrap，再在 E2B 控制台发起部署。Azure 活动日志显示，随后写入 AKS、Redis、ACR 和网络的调用方是 bootstrap 建立的 `executor`。AKS 又创建了自己的托管资源组。
- **什么在运行？** 此次只读复核时，AKS 为 `Stopped`，实际节点 **0 台**，Azure Managed Redis 仍为 `Running`。停机前记录为 **10 台节点、40 vCPU**，其中 3 台来自常规节点池，7 台来自自动预配。节点数不能用来推算沙箱数。
- **数据依赖什么？** 100 GiB ClickHouse 盘仍在，模板和构建缓存容器、镜像库、Redis、部署状态容器均存在。运行时存储、ACR、Redis 和磁盘加密集引用同一版本的 Key Vault `data` 密钥。未验证数据内容、独立备份或沙箱可恢复性。

|资源组|盘点时保留的资源数|职责|
|---|---:|---|
|`e2b-<id>-bootstrap`|2|部署身份、基础设施状态|
|`e2b-<id>-encryption`|3|密钥、磁盘加密与身份|
|`e2b-<id>`|16|AKS、网络、Redis、镜像、模板及工作负载身份|
|`MC_e2b-<id>_e2b-<id>_westus2`|8|AKS 自动管理的节点、负载均衡、网络、持久盘|
|**E2B 小计**|**29**|以上 4 个资源组，均与本次部署有关|
|`NetworkWatcherRG`|2|区域网络诊断，单列为共享资源|
|`proxy`|10|用户自建虚拟机及配套资源，排除在 E2B 清单外|
|**订阅合计**|**41**|共 6 个资源组，按资源 ID 去重，忽略资源组大小写差异|

排除 `proxy` 组后剩 **31 项**。E2B 的 `client-proxy` 仍计入部署分析。资源组、未被 `az resource list` 单列的子配置、授权、Kubernetes 对象及已回收节点均不重复计数。

### 停机后的资源状态（2026-12-17 UTC）

|资源|盘点结果|对运行和费用的影响|
|---|---|---|
|AKS 与 3 个常规节点池|全部 `Stopped`|集群应用无法提供服务，未启动集群验证。|
|3 个 VMSS / 自动预配独立 VM|实际实例 0 / 0|节点计算已停止，池配置仍保留。|
|Azure Managed Redis|实例和 `default` 数据库均为 `Running`|独立于集群运行，应优先核对费用。|
|Premium ACR|注册表保留|仍可能产生层级费用，未核验镜像内容。|
|ClickHouse 数据盘|100 GiB，`Unattached`|磁盘仍存在，卸载后仍可能计费。|
|两个 Blob 存储账户|状态、模板、构建缓存共 3 个容器保留|按存储容量和操作等计费，数据完整性未验证。|
|网络、DNS 与加密设施|负载均衡器、2 个公网 IP、私有终结点、DNS 区、Key Vault 和 DES 保留|恢复依赖仍在，网络和密钥操作等可能产生费用。|

## 从本地 Terraform 到运行集群

```mermaid
flowchart TD
    T[本地 main.tf + 本地状态] --> B[创建 bootstrap、主组、加密组和授权]
    B --> X[executor 托管身份]
    B --> S[Blob: tfstate]
    C[E2B 控制台发起部署] --> G[Google 联合身份]
    G --> X
    X -->|部署状态| S
    X --> K[加密组: 身份、Key Vault、DES]
    X --> M[主组: VNet、DNS、ACR、Blob、Redis]
    X --> A[主组: AKS]
    A --> N[AKS 托管组: VMSS、负载均衡器、节点身份]
    A -->|停机前| P[Argo CD 管理集群应用]
    P --> W[入口、代理、编排器、ClickHouse、采集器]
    P -->|karpenter-pools| KP[Karpenter 节点池配置]
    KP --> D[NAP 自动预配独立 VM]
    W -->|调度需求| D
    W -->|ClickHouse PVC| V[托管组: 持久数据盘]
```

### 本地代码管到哪里

|阶段|本地声明与核验结果|管理边界|
|---|---|---|
|订阅准备|[main.tf:38–97](./main.tf#L38-L97) 中的 8 个资源提供程序及 `Microsoft.Compute` 均为 `Registered`，`EncryptionAtHost` 同样已注册。|注册影响整个订阅。`Compute` 有 `prevent_destroy`，首次配置后忽略 feature 列表变化。|
|建立部署边界|[main.tf:99–130](./main.tf#L99-L130)、[286–298](./main.tf#L286-L298) 创建三个资源组、`executor`、Google 联合身份与组级授权。|主组和加密组先由本地创建，后由 E2B 填充。第四个 `MC_…` 组由 AKS 管理，`managedBy` 指回该集群。|
|状态交接|[main.tf:248–284](./main.tf#L248-L284) 创建状态账户和私有容器 `tfstate`，输出 `azure_identity` 身份标识。|本地 `terraform.tfstate` 记录 bootstrap；Azure Blob 供后续部署独立管理状态。未读取远端状态文件或 E2B 内部 Terraform。|
|分开授权|[main.tf:13–35](./main.tf#L13-L35)、[131–246](./main.tf#L131-L246) 配置 Lighthouse、监控授权和检查权限。|工程师的 Lighthouse Reader、部署执行身份、集群工作负载身份有各自的权限范围。|

本地状态（Terraform `1.17.3`，serial `27`）包含 **26 个实例**：3 个资源组、1 个提供程序注册、1 个执行身份、1 个联合凭据、1 个存储账户、1 个容器、3 个自定义角色、10 个角色分配、1 个 Lighthouse 定义、2 个 Lighthouse 分配、2 个 `time_sleep`。其中只有执行身份和状态账户同时出现在上表的 29 项里。两个数字不能相加。仅凭本目录无法重建整套运行环境。

### 部署时间线（2026-12-17，UTC）

下表结合 ARM `createdTime` 和 Azure Activity Log 成功事件。资源创建时间、写操作完成时间和应用就绪时间各有含义；日志能核对 Azure 调用方，无法还原 E2B 控制台的每一步内部操作。

|时间|观察到的事件|架构含义|
|---|---|---|
|10:12:55–10:14:48|三个组写入成功，随后出现 `executor`、Google 联合凭据、状态账户、Lighthouse 分配和 `tfstate` 容器。|与本地 bootstrap 声明相符。|
|10:19–10:22|加密身份、Key Vault、磁盘加密集（DES）依次出现，`executor` 成功写入身份和 DES。|运行时服务依赖的加密资源提前准备。|
|10:27–10:38|`executor` 写入网络、ACR、运行时 Blob、四个工作负载身份、AKS、Redis 数据库和私有终结点。|多项基础服务并行部署。10:29 起托管组出现出站 IP、负载均衡器和节点身份。|
|10:32–10:46|`system`、`default`、`runtime` 三个 VMSS 先后出现；四个 AKS 联合身份及维护配置写入成功。|AKS 节点池和应用访问 Azure 的条件逐步就绪。|
|10:47–10:50|`cert-manager` 身份两次写入并清理 `_acme-challenge` TXT。|证实 DNS 验证操作。当前仅剩 NS、SOA 与这一过程相符。|
|10:50–11:29|先后出现 edge、ClickHouse、client-proxy、orchestrator 独立 VM 写入；11:18:47 创建 ClickHouse 盘。|常规节点池之外还有按工作负载分配的计算和独立持久卷。|
|12:05:46–12:06:08；12:24:41|7 台独立 VM 删除成功；随后 AKS `stop/action` 成功。|解释了历史清单与当前 0 实例的差异。此次盘点没有改变云上状态。|

## 运行时：入口、调度与数据

### AKS 技术栈

|层次|本次部署采用的组件|证据|
|---|---|---|
|集群控制面|Kubernetes `1.35.8`，AKS Base / Free|Azure 集群配置|
|容器网络|Azure CNI Overlay，Cilium 数据平面和网络策略|AKS `networkProfile`|
|计算调度|3 个常规节点池；停机前另有 NAP / Karpenter 自动节点|节点池配置、VM 活动日志与停机前记录；盘点时 NAP 为 `Manual`|
|身份与授权|Azure RBAC、OIDC、Workload Identity|集群配置、联合身份和角色分配|
|应用交付|Argo CD 管理 14 个应用|停机前记录|
|入口与证书|Azure Standard LB、Envoy Gateway、cert-manager|LB 和 DNS 事件已核验；集群组件来自停机前记录|
|沙箱服务|`edge-api`、`client-proxy`、`fleet-operator`、`orchestrator`|停机前应用清单；组件间调用关系为推断|

### 流量与数据路径

下图描述停机前的逻辑关系。Azure 侧前端、存储、私网和身份绑定已复核；虚线是根据历史应用及职责推断的逻辑流向，未做端到端请求追踪。

```mermaid
flowchart LR
    U[客户端] --> IP[edge 公网 IP] --> LB[Standard LB: TCP 443]
    LB -.-> E[Envoy]
    E -.-> API[edge-api]
    E -.-> P[client-proxy]
    API -.-> O[orchestrator]
    P -.-> SB[沙箱连接]
    O -.-> SB
    F[fleet-operator] -.-> O
    O -.-> B[Blob: 模板和构建缓存]
    O -.-> R[ACR: 镜像]
    A[AKS 节点子网] --> PE[Private Endpoint] --> DB[Azure Managed Redis]
    A --> OUT[同一 LB 的出站规则] --> OIP[独立出站 IP]
    CH[ClickHouse] --> PVC[data-clickhouse-0] --> D[100 GiB SSD]
```

- **流量分工**：`kubernetes` 负载均衡器跨资源组引用主组的入口 IP，TCP 443 指向 `kubernetes` 后端池；`aksOutboundRule` 使用托管组的另一个 IP 和 `aksOutboundBackendPool`。保留规则不代表停机时有健康后端。公有 ACME 区用于证书验证，不能据此推断业务域名的完整解析链。
- **集群内部**：AKS `1.35.8` 使用 Azure CNI Overlay，数据平面和网络策略均为 Cilium。节点在 `10.41.0.0/20`，Pod 地址段为 `10.245.0.0/16`，Service 地址段为 `10.1.0.0/16`。节点子网和 VMSS 网卡各关联一个 NSG。Redis 私有终结点也在 `nodes` 子网，`default` DNS 区组把它关联到已链接该 VNet 的私有 DNS 区。
- **为何空闲时还有节点**：`edge-api` 处理 API，`client-proxy` 转发连接，`orchestrator` 管理沙箱生命周期，`fleet-operator` 管理编排器容量。Karpenter 根据 Pod 调度需求预配节点。网关副本、代理和 ClickHouse 等本身就需要计算资源；历史记录不足以判断每台主机承载了多少沙箱，或沙箱内部采用何种隔离实现。
- **数据分工**：ACR 分发容器镜像，Blob 分开保存沙箱模板和构建缓存；Redis 提供共享低延迟存储，ClickHouse 使用独立持久卷。未读取 Redis 键、ClickHouse 表或对象内容，无法从 ARM 判断每个 API 对应的数据读写。

## 逐项清单

### 1. `e2b-<id>-bootstrap`：部署基础

|Azure 类型|名称|用途|
|---|---|---|
|用户分配托管身份|`e2b-<id>-executor`|部署执行身份，配置了 Google 联合身份凭据。可管理主组、加密组、集群和有关存储。|
|StorageV2，Standard_LRS|`e2b<id>`|含私有 `tfstate` 容器，Blob 版本控制已开，使用 Microsoft 管理的存储密钥。删除会影响后续部署状态追踪。|

三个资源组和状态账户在 `main.tf` 里均有 `prevent_destroy`。该设置约束 Terraform 操作，不能阻止从 Azure 侧直接删除。引导与运行时两个存储账户均禁用共享密钥访问和 Blob 匿名公开访问，最低 TLS 1.2。只有引导账户明确返回版本控制已开启，两个账户的 Blob 软删除都未启用。

### 2. `e2b-<id>-encryption`：数据保护

|Azure 类型|名称|用途|
|---|---|---|
|用户分配托管身份|`e2b-byoc-d6b2a87e48ed-encryption`|同时是 AKS 控制面身份，并关联 DES、运行时存储、ACR、Redis。日志中可见它执行独立 VM 的写入和删除。|
|Key Vault Standard|`e2bbyocd6b2a87e48edkv`|托管客户管理密钥，已启用清除保护，软删除保留期 90 天。|
|磁盘加密集 DES|`e2b-byoc-d6b2a87e48ed-encryption`|类型 `EncryptionAtRestWithCustomerKey`。AKS、三个 VMSS 的系统盘模板和 ClickHouse 数据盘均引用此 DES；自动跟随最新密钥版本关闭。|

#### 哪些数据共用一把密钥？

图中箭头从数据或服务指向其加密依赖。对比的是 Azure 配置中的版本化密钥引用，未读取密钥材料。

```mermaid
flowchart LR
    OS[3 个 VMSS 系统盘模板] --> DES[磁盘加密集 DES]
    PV[ClickHouse 100 GiB 数据盘] --> DES
    DES --> KV[Key Vault: data 同一版本]
    ACR[Premium ACR] --> KV
    REDIS[Azure Managed Redis] --> KV
    BLOB[运行时 Blob: 模板与缓存] --> KV
    STATE[引导 Blob: tfstate] --> MS[Microsoft 管理的存储密钥]
```

**恢复依赖**：对比管理面返回的密钥引用，DES、ACR、Redis 和运行时 Blob 当前使用同一 `data` 版本。只有磁盘经 DES 关联密钥，其余服务使用各自的客户管理密钥配置。任一服务仍依赖旧版本时，禁用该版本或撤销身份权限都可能影响恢复。节点另开了主机加密（`EncryptionAtHost`）。引导状态账户使用平台管理密钥，独立于这条依赖链。

### 3. `e2b-<id>`：主资源组

|Azure 类型|名称|用途及已核实配置|
|---|---|---|
|AKS 托管集群|`e2b-<id>`|Kubernetes `1.35.8`，Base / Free，已启用 Azure RBAC、OIDC 和 Workload Identity。`Stopped` / `Succeeded`。|
|容器注册表 ACR|`e2b<id>rt`|Premium，存放和分发镜像。与下行存储同名，分别计费。|
|StorageV2，Standard_LRS|`e2b<id>rt`|含 `fc-templates` 和 `fc-build-cache` 两个容器，分别用于沙箱模板和构建缓存。|
|Azure Managed Redis|`e2b-<id>-redis`|`Microsoft.Cache/redisEnterprise`，`Balanced_B0`，HA 开启，公网访问禁用。实例与 `default` 数据库均运行中；加密连接，`OSSCluster`、`VolatileLRU`，AOF 每秒持久化，RDB 未启用。|
|虚拟网络|`e2b-<id>`|地址空间 `10.41.0.0/16`，`nodes` 子网 `10.41.0.0/20`，供节点和私网通信使用。|
|网络安全组|`e2b-<id>-nodes`|节点网络的流量控制规则。|
|Standard 公网 IP|`e2b-<id>-edge`|公网 HTTPS 入口，绑定负载均衡器的入站前端。|
|公有 DNS 区|`acme.c-4d0120fac9fa.e2b-byoc.dev`|供 cert-manager 进行 ACME 域名验证；盘点时仅见 NS、SOA。|
|私有终结点|`e2b-<id>-redis-pe`|到 Redis 的 Private Link 连接状态为 `Approved`。|
|网络接口|`e2b-<id>-redis-pe.nic.<nic-guid>`|承载 Redis 私有终结点的内网地址。|
|私有 DNS 区|`privatelink.redis.azure.net`|含 `e2b-<id>-redis.westus2` 的 A 记录，使 Redis 名称解析到私有地址。|
|私有 DNS 虚拟网络链接|`privatelink.redis.azure.net/e2b-<id>-redis-vnet-link`|让该虚拟网络能查询私有 DNS 区。|
|用户分配托管身份|`e2b-<id>-argocd`|关联 `argocd/argocd-repo-server`，供 Argo CD 仓库服务使用。|
|用户分配托管身份|`e2b-<id>-runtime`|联合身份 `orchestrator`，可推送、删除 ACR 镜像并读写运行时 Blob。|
|用户分配托管身份|`e2b-<id>-cert-manager`|联合身份 `cert-manager`，可管理上述公有 DNS 区的验证记录。|
|用户分配托管身份|`e2b-<id>-cloud-metrics`|联合身份 `otel-collector-cloud`，读负载均衡器及 Redis 监控指标。|

### 4. `MC_e2b-<id>_e2b-<id>_westus2`：AKS 托管资源

|Azure 类型|名称|用途及停机前状态|
|---|---|---|
|VM 规模集|`aks-system-16596772-vmss`|`system`，2 × Standard_D4s_v6；承载系统组件、Argo CD、证书和控制器等。|
|VM 规模集|`aks-default-42191320-vmss`|`default`，1 × Standard_D4s_v6；角色标签 `client-proxy`，带对应专用污点，停机前单独停止。|
|VM 规模集|`aks-runtime-53390580-vmss`|`runtime`，Standard_D8ds_v5，原有 0 实例。角色标签 `orchestrator`，另有 `runtime-generation=aks-v1`。|
|托管磁盘 StandardSSD_LRS|`pvc-<pvc-guid>`|100 GiB，绑定 `e2b/data-clickhouse-0`，存储类 `byoc-cmek`。关闭 ClickHouse 后 Azure 显示 Unattached。|
|Standard 负载均衡器|`kubernetes`|两个前端，分别负责 TCP 443 入站和集群出站。|
|Standard 公网 IP|`<public-ip-guid>`|绑定负载均衡器的出站规则。|
|网络安全组|`aks-agentpool-66411640-nsg`|由 AKS 管理的节点网络规则。|
|用户分配托管身份|`e2b-<id>-agentpool`|节点身份，获授 `AcrPull` 拉取镜像。|

**三个常规节点池的当前配置**：均为 Ubuntu、托管 `Premium_LRS` 系统盘、主机加密开启，每节点 Pod 上限 250，节点池自动缩放关闭。按 `system / default / runtime` 顺序，系统盘为 128 / 128 / 256 GiB，AKS `count` 为 2 / 0 / 0，电源状态均为 `Stopped`。三个 VMSS 的 `sku.capacity` 和实例列表长度都为 0。`count=2` 是保留的池配置，不能按两台运行中的节点计费。

`default` 与 `runtime` 分别带有 `e2b-dedicated=client-proxy:NoSchedule`、`e2b-dedicated=orchestrator:NoSchedule`。污点限制哪些 Pod 可以调度到节点上；仅凭池名和角色标签不能证明工作负载实际落在哪台机器。下表保留了停机前观测到的独立节点。

**维护与存储**：节点镜像升级通道为 `NodeImage`，集群自动升级通道返回空值。`default`、`aksManagedAutoUpgradeSchedule`、`aksManagedNodeOSUpgradeSchedule` 三个维护窗口均为周四 06:00–10:00 UTC。Azure Disk CSI、File CSI 和快照控制器均启用。历史记录显示 ClickHouse StatefulSet 缩容时保留 PVC，但 PV 回收策略是 `Delete`。删除 PVC、集群或托管资源组可能连带删除数据盘；快照控制器已启用也不能证明存在快照备份。

## 节点与算力

### 停机前的 10 台节点如何组成 40 vCPU

按停机前的节点数和 VM 规格计算，常规池提供 **12 vCPU（30%）**，自动预配节点提供 **28 vCPU（70%）**。这里统计的是虚拟机标称容量，未扣除系统预留，也未测量 CPU 使用率。盘点时两类节点的实际实例数均为 0。

|来源|节点池或工作负载|节点数|每台 vCPU|合计 vCPU|占比|
|---|---|---:|---:|---:|---:|
|常规 VMSS|`system`|2|4|8|20%|
|常规 VMSS|`default`|1|4|4|10%|
|常规 VMSS|`runtime`|0|8|0|0%|
|NAP|Edge Gateway|3|4|12|30%|
|NAP|Client Proxy|2|2|4|10%|
|NAP|ClickHouse|1|4|4|10%|
|NAP|Orchestrator|1|8|8|20%|
|**合计**| |**10**| |**40**|**100%**|

```mermaid
pie showData
    title 停机前各类节点的标称容量（vCPU）
    "Edge Gateway" : 12
    "System" : 8
    "Orchestrator" : 8
    "Default" : 4
    "Client Proxy" : 4
    "ClickHouse" : 4
```

`runtime` 常规池当时为 0，编排器仍有一台由 NAP 提供的 8 vCPU 主机。只看 VMSS 会漏掉这部分容量。图中 `Default` 单列，避免仅凭 `client-proxy` 调度标签就把它与两台实测代理节点混在一起。

### 停机前的 7 台自动预配 VM（均已回收）

据停机前记录，这 7 台机器由 AKS 节点自动预配（NAP/Karpenter）创建，独立于上面的 3 个规模集。活动日志复核到全部 7 个 VM 名称和删除成功事件。每行原有同名 VM、网卡和 Premium_LRS 系统盘，以及 `cse-agent-karpenter`、`computeAksLinuxBilling`、`AKSLinuxExtension` 三个扩展，用于节点初始化、计量和 Linux 节点管理。按原记录合计 7 × 6 = **42 项历史资源**，不计入现存 29 项。

|VM / 网卡 / 系统盘名称|规格|作用|
|---|---|---|
|`aks-edge-27bvn`|Standard_D4s_v5|Envoy 网关副本|
|`aks-edge-gjp2q`|Standard_D4s_v6|Envoy 网关副本|
|`aks-edge-xcf4f`|Standard_D4s_v6|Envoy 网关副本|
|`aks-client-proxy-hw2hw`|Standard_D2s_v5|沙箱连接代理|
|`aks-client-proxy-qc5w8`|Standard_D2s_v5|沙箱连接代理|
|`aks-clickhouse-r6tzf`|Standard_D4s_v5|ClickHouse 数据库；另挂的持久盘已保留|
|`aks-orchestrator-2z8pv`|Standard_D8ds_v5|沙箱编排、主机初始化和运行环境准备|

## 谁能管理哪些资源

|授权对象|数量|构成|
|---|---:|---|
|用户分配托管身份|7|部署执行 1、AKS 控制面与加密共用 1、kubelet 1、工作负载 4|
|直接 RBAC 角色分配|25|本地状态匹配 10 条，其余 15 条在本地状态之外|
|联合身份凭据|5|Google OIDC 1 项、AKS OIDC 4 项|
|自定义角色定义|3|`access-reader`、`lb-metrics-grant`、`lb-metrics`|
|Azure Lighthouse|1 个定义、2 个分配|委派主组、加密组的管理面只读访问|

下图按使用者区分部署执行、集群工作负载与工程师访问。箭头标明身份关联或授权范围，具体角色见下表。

```mermaid
flowchart LR
    EXT[E2B 部署执行端] -->|Google OIDC| X[executor]
    X --> MG[主组与加密组管理]
    X --> ST[部署状态与运行时 Blob]
    X --> CL[AKS 集群管理]
    SA[AKS 的 4 个 ServiceAccount] -->|AKS OIDC| WI[4 个工作负载托管身份]
    WI --> RT[runtime: ACR 与 Blob]
    WI --> CM[cert-manager: ACME DNS]
    WI --> OT[cloud-metrics: LB 与 Redis 指标]
    WI --> AR[argocd: 未发现订阅内直接授权]
    ENG[E2B 工程师] -->|Azure Lighthouse| READ[主组与加密组 Reader]
```

### 部署执行、集群运行和人工只读访问

按托管身份的对象 ID 关联 Azure RBAC，7 个用户分配托管身份共匹配 **25 条直接角色分配**。其中 10 条与本地 Terraform 状态中的分配 ID 一致。下表省略公共前缀，范围限于本次订阅内可见的直接授权，不代表所有继承权限或第三方系统中的权限。

|身份|谁使用它|分配数|范围与角色|
|---|---|---:|---|
|`executor`|E2B 外部执行端，Google OIDC 联合身份|13|本地配置 10 条，详见下文。另有 AKS 上的 `Azure Kubernetes Service RBAC Cluster Admin`、Key Vault 上的 `Key Vault Crypto Officer` 和运行时存储上的 `Storage Blob Data Contributor`。|
|`…-encryption`|AKS 控制面及加密相关服务|5|托管组 `Contributor`；`nodes` 子网、入口 IP 各有 `Network Contributor`；DES 上 `Reader`；`data` 密钥上 `Key Vault Crypto User`。|
|`agentpool`|AKS kubelet|1|ACR 上 `AcrPull`。节点拉取镜像与运行时推送镜像使用不同身份。|
|`runtime`|`e2b/orchestrator`|3|ACR 上 `AcrPush`、`AcrDelete`；运行时存储上 `Storage Blob Data Contributor`。|
|`cert-manager`|`cert-manager/cert-manager`|1|公有 ACME 区 `DNS Zone Contributor`。|
|`cloud-metrics`|`e2b/otel-collector-cloud`|2|Redis 上 `Monitoring Reader`；托管组负载均衡器上自定义 `lb-metrics`。|
|`argocd`|`argocd/argocd-repo-server`|0|已配置联合身份，未查到该主体在本订阅的直接角色分配。仓库访问机制待核实。|

**两种联合身份**：`executor` 信任 `https://accounts.google.com` 签发的指定主体。表中最后四项的签发方均与该 AKS 的 OIDC issuer 一致，主体按 `命名空间/ServiceAccount` 展示。总计 5 项联合凭据，受众均为 `api://AzureADTokenExchange`。这些配置说明谁能代表托管身份，具体可操作的 Azure 资源由授权决定。

**本地给 `executor` 的 10 条授权**：主组、加密组各有 `Contributor` 和 `Role Based Access Control Administrator`（4 条）；bootstrap 组、执行身份、状态账户各有 `Reader`，状态账户另有 `Storage Blob Data Contributor`（4 条）；订阅上有两个自定义角色分配（2 条）。三个自定义角色的完整名称均带 `e2b-<id>-` 前缀：

- `access-reader` 允许核对角色定义、分配、资源提供程序、功能注册及 Lighthouse 定义。
- `lb-metrics-grant` 分配给 `executor`，带 2.0 条件。按 [本地条件](./main.tf#L172-L206)，写入仅限向自身以外的服务主体授予 `lb-metrics`，删除也限定角色和主体类型。托管组在引导阶段尚不存在，因此这条授权设在订阅层。
- `lb-metrics` 允许读取负载均衡器及指标等元数据，实际分配给 `cloud-metrics`，作用域收窄到 `kubernetes` 负载均衡器。

**Azure Lighthouse**：查到 `E2B AutoBYOC read access (e2b-<id>)` 定义，角色为 `Reader`。主组、加密组各有一个成功分配，ID 与本地状态相符；bootstrap 和 AKS 托管组均未查到分配。该委派只提供管理面读取，不授予 Blob 内容、密钥值或 Kubernetes 对象的读取权限。它与自动部署的 `executor` 分开管理。

**停机后授权仍在**：AKS 资源范围内直接分配的 `Azure Kubernetes Service RBAC Cluster Admin` 只有 `executor` 一条。原停机记录提及的临时用户授权已撤销。停机不会撤销部署身份或 Lighthouse 委派，后续在 E2B 控制台发起部署仍可能改变云上配置。

### Argo CD 应用（停机前记录）

停机前查到 14 个应用，原先均开启自动同步、自愈和清理。此次 AKS 已停止，未连接 Kubernetes API，无法复核当前应用版本、Pod 或路由。以下为原记录的应用分工。

|应用|作用|
|---|---|
|`root`、`karpenter-pools`|管理子应用与弹性节点池配置。|
|`cert-manager`、`envoy-gateway-crds`、`envoy-gateway`、`edge`|证书、网关资源定义、网关控制器和入口路由。|
|`edge-api`、`client-proxy`|对接服务请求和沙箱流量。|
|`fleet-operator`、`node-init`、`orchestrator`|管理编排器容量、初始化节点、创建和调度沙箱。|
|`clickhouse`、`logs-collector`、`otel-collector`|分析型数据存储、日志与遥测采集。|

这解释了为何手动停掉一台 VM 未必能维持停机：应用控制器可能恢复副本，调度需求又可能使 NAP 补建节点。若要复原整套部署，还需要 E2B 侧的部署配置、Argo CD 应用来源和版本、节点池声明及数据恢复方案。本地 bootstrap 和 ARM 清单都不包含这些完整信息。

## 停机记录、恢复与费用

**历史操作**：原记录显示，先停止 `default` 池，暂停 Argo CD 应用控制器，将 4 个 Karpenter 池 CPU 上限设为 0；缩容业务组件后核实 PVC 仍为 Bound、Azure 数据盘已卸载，随后回收全部 7 台自动节点。

随后将节点预配从 `Auto` 改为 `Manual` 并停止 AKS。微软说明启用 NAP 的集群不支持直接停机。本次复核为 `mode=Manual`、`defaultNodePools=None`、`powerState=Stopped`、`provisioningState=Succeeded`，托管组无独立 VM，ClickHouse 数据盘为 `Unattached`。

**长期保留期限**：[微软 AKS 停启文档](https://learn.microsoft.com/azure/aks/start-stop-cluster)说明，停机集群状态最多保留 12 个月。若要长期保存，建议在 2027 年 12 月 17 日之前完成恢复验证或独立备份。此期限针对集群状态。

**恢复核对基线（历史值，未经重启验证）**：先协调 E2B 控制台的期望状态，检查区域容量、密钥依赖和数据备份。仅启动 AKS 不能保证恢复服务。

1. 常规节点池：原 `system=2`、`default=1`、`runtime=0`。NAP 原为 `Auto`，`defaultNodePools=None`。
2. 检查是否需要由原部署重建 Karpenter 池。原 CPU 上限：clickhouse 48、client-proxy 136、edge 28、orchestrator 24。这些是上限，不能作为实际用量相加。
3. `argocd/argocd-application-controller` 原为 1 副本。核对同步目标与副本：ClickHouse 1、client-proxy 2、edge-api 1、fleet-operator 1、orchestrator 1、Envoy 控制器 1、入口代理 3。接入流量前确认原 PVC 挂载、Redis 连接和网关健康。

|停机后仍需关注|原因|
|---|---|
|托管 Redis、Premium ACR|优先核账。独立于集群，分别有实例和注册表层级费用，空闲也可能持续计费。|
|100 GiB SSD、Blob、镜像及可能保留的节点盘|按预配容量、实际存储量、超额容量或操作计费；磁盘未挂载也可能收费。|
|2 个公网 IP、Standard 负载均衡器、Redis 私有终结点、公私 DNS|可能产生地址、规则、连接、区域、查询或流量费用。|
|Key Vault|按密钥类型、操作量等计费；保留加密依赖。|

可在 Azure 成本管理中按上述 4 个资源组筛选，再按资源及计量项分组比较停机前后完整日期。账单有延迟，E2B 平台侧费用需另查。本次未查询账单，不估算实际金额。

## 后续研究方向

如果目标是复刻一套类似的 BYOC 环境，下表把已有证据与仍需补齐的配置分开。集群内证据需等到经授权恢复服务后再核对。

|研究方向|已确认的结构|仍需核实的问题与材料|
|---|---|---|
|1. Bootstrap 与跨云身份|本地 Terraform 建立 Google 联合身份、`executor` 和状态存储。活动日志能关联后续 Azure 写入。|E2B 如何划分部署阶段、保存版本和处理失败回滚？需对照控制台部署历史与可导出的配置。|
|2. AKS 与 Karpenter|常规 VMSS 和自动预配独立 VM 并存，停机前后容量差异可量化。|各类 Pod 为什么落到特定机型？需对照 NodePool、AKSNodeClass、Pod 资源请求、容忍度与调度事件。|
|3. Orchestrator 与沙箱生命周期|存在专用编排器节点、`fleet-operator`、`node-init` 和 `orchestrator`。|一次创建、连接、回收分别经过哪些组件？需对照工作负载版本、路由声明和脱敏的生命周期事件。Azure VM 数量无法说明沙箱密度或隔离实现。|
|4. 模板与构建|ACR 与 `fc-templates`、`fc-build-cache` 分开存储，运行时身份具备相应权限。|镜像、模板版本和缓存如何关联？需对照构建配置、产物元数据与保留策略。|
|5. Argo CD 与 GitOps|历史记录有 14 个应用，包含 `root`、`karpenter-pools` 和业务服务。|部署来源、版本、同步顺序与覆盖参数是什么？需核对 Application 的来源、目标版本、依赖及同步策略。|

## 其余非 proxy 资源与盘点边界

`NetworkWatcherRG` 中有两个区域网络诊断资源：`NetworkWatcher_westus2` 于 2026-12-17 10:27:59 UTC 创建，与这次 VNet 写入成功在同一秒，可能由该区域网络初始化触发；`NetworkWatcher_southeastasia` 于 2026-08-29 创建，早于本次部署。两者均按区域共享资源单列，无法证明由 E2B 独占。

**为什么不能只筛部署标签**：29 项中有 17 项带 `e2b-deployment-id`，加密组 3 项带 `DeploymentID`，值均为本文部署 ID。另 9 项靠状态和引用关系确认：bootstrap 2 项，主组 Redis、私有终结点、网卡、私有 DNS 区及链接 5 项，托管组 `default` VMSS 和 ClickHouse 盘 2 项。只按一种标签查询会漏项。

### 如何只读复核

以下命令使用当前 Azure CLI 订阅。先核对订阅和租户与 `main.tf` 一致。订阅清单有意保留所有组，便于发现新增资源；汇总时使用本文的排除规则。

```bash
az account show --query '{name:name,subscription:id,tenant:tenantId}' -o table
az group list --query '[].[name,location]' -o tsv
az resource list --query '[].[resourceGroup,type,name,location,sku.name]' -o tsv

rg=e2b-<id>
mc=$(az aks show -g "$rg" -n "$rg" --query nodeResourceGroup -o tsv)
az aks show -g "$rg" -n "$rg" --query '{state:powerState.code,version:currentKubernetesVersion,nap:nodeProvisioningProfile}'
az aks nodepool list -g "$rg" --cluster-name "$rg" --query '[].[name,powerState.code,count,vmSize,nodeTaints]' -o json
az vmss list -g "$mc" --query '[].[name,sku.capacity]' -o tsv
az vm list -g "$mc" --query '[].[name,hardwareProfile.vmSize]' -o tsv
az disk list -g "$mc" --query '[].[name,diskSizeGB,diskState,encryption.type]' -o tsv
```

**证据范围**：本次以 Azure CLI、ARM 资源引用与创建时间、活动日志、联合身份、直接 RBAC 分配、Lighthouse 及本地 Terraform 声明和状态元数据为依据。停机前应用、节点规格、PVC/PV 策略与恢复参数来自原记录。未访问 E2B 控制台内部配置、远端状态内容、Kubernetes Secret、密钥材料、镜像层或数据库记录。后续部署可能改变清单。

背景资料：[AKS 节点自动预配](https://learn.microsoft.com/azure/aks/node-autoprovision) · [AKS 工作负载身份](https://learn.microsoft.com/azure/aks/workload-identity-overview) · [Azure CNI Overlay](https://learn.microsoft.com/azure/aks/azure-cni-overlay) · [Azure Lighthouse 架构](https://learn.microsoft.com/azure/lighthouse/concepts/architecture)。
