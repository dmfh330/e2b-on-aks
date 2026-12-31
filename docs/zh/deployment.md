# 部署

[English](../deployment.md) | **简体中文**

按[组件归属](architecture.md#组件归属)组织部署：`bootstrap`、`infra` 创建 Azure 基础设施，`platform` 在 AKS 上部署 E2B 官方发布制品、第三方开源依赖和本项目的适配组件，`dashboard` 用 Azure 托管服务构建并运行本项目的控制台。更新已有部署时，见[按组件选择升级入口](operations.md#按组件选择升级入口)。

## 前置条件

| 工具 | 版本 |
|---|---|
| Azure CLI | 已 `az login`，账号对目标订阅有 Owner（需要创建角色分配） |
| Terraform | ≥ 1.11（子网 NSG 使用只写参数；验证使用 1.17.3） |
| kubelogin | ≥ 0.1（AKS 关闭了本地账号，kubectl / Terraform 通过它获取 Entra ID 令牌） |
| Bash、kubectl、Python 3.10+ | 部署脚本必需。建议使用带 GNU 工具的 Linux 或 WSL。 |
| Helm、`uv`、`jq` | Chart 检查、SDK 验收和运维用 |

**配额**（eastus2 默认部署，默认规格已按“能跑通的最便宜组合”选择）：

| VM 系列 | 用途 | vCPU（最少 → 上限） |
|---|---|---|
| Standard DSv6 Family | orch 2–3 × D4s_v6 | 8 → 12 |
| Standard DDSv6 Family | build 1 × D4ds_v6 | 4 → 4 |
| Standard Dav6 Family | system 1–2 × D4as_v6 | 4 → 8 |
| Total Regional vCPUs | 合计 | 16 → 24 |

`scripts/deploy.sh check` 会在线核对上述配额、VM 规格在本订阅是否受限，不需要手动查询。

**VM 规格要求**：沙箱节点（orch、build）必须支持嵌套虚拟化（`/dev/kvm`），使用 Intel 的 Dv6/Ddsv6、Ev6/Edsv6 等系列；带 `d` 的规格有本地临时盘，只有 AKS 池的 `osDiskType` 为 `Ephemeral` 才能按无独立系统盘费用估算。某些订阅禁用了 B 系列和 v5 系列，默认值因此选用 v6。system 节点不跑沙箱，选用更便宜的 AMD `D4as_v6`（至少 4 vCPU / 16 GiB）。

## 配置（`.env`）

**部署所需的全部配置都在仓库根目录的 `.env` 中**，不再使用 `terraform.tfvars`。各模块中出现 `terraform.tfvars`、`*.auto.tfvars` 或 `*.tfvars.json` 时脚本会报错退出（这些文件的优先级高于 `.env` 导出的 `TF_VAR_*`，会让检查失效）。

```bash
cp .env.example .env      # 每个变量的含义与取值要求见 .env.example 中的注释
vi .env                   # 至少填写 AZURE_SUBSCRIPTION_ID、PG_CONNECTION
scripts/deploy.sh check   # 只检查，不部署
```

`.env.example` 中的**每个键都必须出现在 `.env` 中**，可选项可以留空（`""`）。已在环境变量中设置的同名变量优先于 `.env`。

先复制 `.env.example`，再参考下列文件替换对应设置。这些文件只含**差异项**，部署配置仍统一保存在 `.env` 中。Bash 脚本会加载并执行该文件，运行前请检查内容。在终端设置 `E2B_LANG=zh` 可切换为中文部署提示。

| 示例 | 用途 |
|---|---|
| [体验配置](../../examples/evaluation.env.example) | 默认四台节点。HTTP 仅用于临时测试和可丢弃的数据。 |
| [生产参考](../../examples/production.env.example) | 新集群：双 system 节点、服务多副本、Standard 控制面、Redis 高可用、ZRS、告警和入口限制。需要填写 DNS 和网络设置，另计容量费用并验证故障切换。ClickHouse 仍为单副本，Dashboard 使用共享管理令牌。 |
| [数据服务私网访问](../../examples/private-network.env.example) | 部署机具备私网路由和 DNS 时可与任一示例组合。SDK 和 Dashboard 入口仍为公网。 |
| [Entra 角色](../../examples/entra.env.example) | 可选单租户应用注册和用户级审计，需要目录权限。分配运维权限前先核对[构建控制](advanced.md)。 |
| [多可用区](../../examples/multi-zone.env.example) | 仅限新集群。三区示例最低七台 VM，使用前确认区域配额和预算。 |

在已有环境变更高可用、存储、机型或出站方式之前，请先查看 `scripts/deploy.sh infra-plan` 和[运维手册](operations.md)。创建资源前先核对[成本](cost.md)。

| 变量 | 默认 | 说明 |
|---|---|---|
| `AZURE_SUBSCRIPTION_ID` | — | 必填，UUID |
| `AZURE_LOCATION` | `eastus2` | 区域短名 |
| `RESOURCE_GROUP` | `e2b-on-aks` | 所有资源所在的资源组，见下一节 |
| `NAME_PREFIX` | `e2b` | 资源名前缀 |
| `EXTRA_TAGS` | `""` | 附加标签（JSON 对象）。`Cogscontrol`、`CostControl`、`SecurityControl` = `Ignore` 为强制标签，总会带上且无法覆盖 |
| `DOMAIN` | `""` | 例如 `e2b.example.com`。留空则用 `<ingressIP>.sslip.io` + HTTP |
| `ACME_EMAIL`、`ACME_SERVER` | `""`、Let's Encrypt 正式环境 | 设置 `DOMAIN` 时使用 |
| `KUBERNETES_VERSION` | `1.37` | 必须是该区域 `az aks get-versions` 支持的版本 |
| `AKS_AVAILABILITY_ZONES` | `""` | 仅限新建时选择 2–3 个不同可用区，如 `1,2,3`。系统池和沙箱池下限都须至少等于区数。 |
| `AKS_SKU_TIER` | `Free` | `Free` 无控制面 SLA，生产建议 `Standard`（约 $73/月） |
| `AKS_CILIUM_ENABLED` | `false` | `true` 使用 AKS 托管的 Azure CNI Powered by Cilium 数据平面和网络策略引擎，保留 Overlay。优先在新集群验证；已有集群切换可能重建节点或集群，先审查 plan，排空并备份后再迁移。开启引擎不会自动创建隔离规则，也不能代替宿主机上的沙箱防火墙。 |
| `AKS_OUTBOUND_TYPE` | `userAssignedNATGateway` | 默认 AKS 和 Dashboard 共用 NAT；`loadBalancer` 用 Standard LB 的独立静态出口。已有部署按[分阶段切换](operations.md#切换-aks-出站)操作 |
| `AKS_LB_OUTBOUND_PORTS` | `4096` | LB 每节点 SNAT 端口数。`0` 使用 Azure 自动分配，正数须为 8 的倍数且所有节点（含升级余量）合计 ≤ 64000 |
| `EGRESS_MIGRATION` | `false` | `true` 保留新旧出口 IP 和 Dashboard 的 NAT，供迁移或回退。长期启用仍有网关和额外 IP 费用 |
| `API_SERVER_AUTHORIZED_IP_RANGES` | `""` | 逗号分隔的公网 CIDR，建议限制为部署机出口 IP |
| `ADMIN_GROUP_OBJECT_IDS` | `""` | 逗号分隔的集群管理员 Entra 组 ID |
| `SYSTEM_POOL_*` | `Standard_D4as_v6`，1–2 | `MIN_COUNT` ≥ 1 |
| `ORCH_POOL_*` | `Standard_D4s_v6`，2–3 | **`MIN_COUNT` 必须 ≥ 2**（多节点）。现有池切换机型需先排空，不能只修改变量直接部署 |
| `ORCH_POOL_ROTATION_ENABLED` | `false` | 仅[轮换已有 orch 机型](operations.md#轮换-orch-机型)时启用。新集群直接选择 `ORCH_POOL_VM_SIZE` 即可 |
| `ORCH_AUTOSCALE_*` | `true`，余量 `6` GiB，缩容等待 `15` 分钟，排空超时 `75` 分钟 | orch 节点自动伸缩（范围取 `ORCH_POOL_MIN_COUNT`–`MAX_COUNT`），见[沙箱节点自动伸缩](operations.md#沙箱节点自动伸缩orch-节点池) |
| `BUILD_POOL_*` | `Standard_D4ds_v6`，1–1 | `MIN_COUNT` ≥ 1（模板构建依赖它） |
| `SANDBOX_HUGEPAGES` | `3072`（6 GiB） | 每个沙箱节点预留的 2 MiB 页数，不能超过 orch/build 规格内存的一半；决定单节点可同时运行的沙箱内存总量 |
| `TEAM_CONCURRENT_SANDBOXES` | `24` | 每个团队同时运行的沙箱上限（上游默认 10），每次 apply 后写入 E2B 数据库，5 分钟内生效；超过沙箱节点池容量时检查会警告，见[团队并发上限](operations.md#团队并发上限) |
| `VNET_CIDR`、`SUBNET_*_CIDR`、`POD_CIDR`、`SERVICE_CIDR`、`DNS_SERVICE_IP` | `10.40.0.0/16` 等 | 子网须在 VNet 内且互不重叠；VNet、Pod、Service 网段不能互相重叠 |
| `REDIS_SKU` | `Balanced_B0` | 最便宜的 Managed Redis 规格 |
| `REDIS_HIGH_AVAILABILITY` | `false` | 生产建议 `true`（费用翻倍）。**已部署后修改会重建 Redis**：运行中沙箱状态丢失、访问密钥改变，先排空沙箱，部署脚本会要求确认 |
| `REDIS_LOCATION` | `""`（与集群相同） | Redis 区域容量不足时改到邻近区域（验证时 eastus2 无容量，改用 `eastus`）。私有终结点仍在集群 VNet 中，跨区域延迟约 1–2 ms |
| `STORAGE_REPLICATION` | `LRS` | 生产可改 `ZRS`。部分切换（如 LRS→GZRS）需要重建账号、会丢失全部模板和快照，部署脚本直接拒绝 |
| `STORAGE_PUBLIC_NETWORK_ACCESS` | `true` | 见下文「组织策略强制关闭存储公网访问」 |
| `STATE_PE_SUBNET_ID`、`STATE_PE_LOCATION`、`STATE_PE_DNS_ZONE_ID` | `""` | state 账号的私有终结点，三项要么都填要么都留空 |
| `ALERT_EMAIL` | `""` | 可选 Azure Monitor [告警](operations.md#告警) |
| `OPS_ALERT_WEBHOOK_URL` | `""` | 可选[业务告警定时任务](advanced.md#业务告警-webhook)的 HTTPS 接收地址，按密钥保管 |
| `PG_CONNECTION` | — | 必填，自备 PostgreSQL 连接串，见下文 |
| `DASHBOARD_TOKEN` | `""` | 共享令牌模式留空自动生成。Entra 模式必须留空。 |
| `DASHBOARD_AUTH_MODE`、`DASHBOARD_ENTRA_ROLES` | `token`、`""` | `entra` 配合用户或组对象 ID 到角色的 JSON 映射，见[登录说明](advanced.md#microsoft-entra-登录)。 |
| `DASHBOARD_BUILD_CONTROL` | `false` | 设置回收器后可为 Entra 管理员开启[构建窗口](advanced.md#构建窗口)。 |
| `DASHBOARD_MIN_REPLICAS` | `0` | 空闲时缩零，首次 HTTP 请求可能冷启动。设为 `1` 可恢复常驻单副本 |
| `DASHBOARD_POSTGRES_MODE` | `nat` | `nat` 要求 Dashboard 有 NAT 固定出口；移除 NAT 前须选择 `private`（已验证私网）或 `disabled`（仅关闭 Database 直连）。不改变 AKS 的 PostgreSQL 配置 |
| `DASHBOARD_ALLOWED_IP_RANGES` | `""` | 允许访问 dashboard 的公网 CIDR，逗号分隔；留空不限制 |
| `E2B_VALUES` | `""` | 覆盖 chart values 的 JSON 对象，例如 `{"api":{"replicas":2},"clientProxy":{"replicas":2}}` |

### 部署前检查

`scripts/deploy.sh check` 只做预检，不创建资源。部署各阶段在应用变更前检查相应条件。`output` 只读现有输出，`check-egress` 单独核对出站配置。

- **工具**：`terraform`、`az`、`kubelogin`、`kubectl`、`python3`，且已 `az login`。
- **离线检查**：每个键都已定义、必填项非空、没有残留 `<...>` 占位符；UUID、区域名、资源组名、域名、邮箱、Kubernetes 版本、节点数、枚举值、布尔值的格式；CIDR 的包含与重叠关系；JSON 合法；`PG_CONNECTION` 格式（缺少 `sslmode` 时给出警告）。
- **服务地址**：`SERVICE_CIDR` 需要容纳 Vector、ClickHouse 和 OTel 的偏移 200–202。首次部署可显式设置 `E2B_VALUES.fixedClusterIPs`。地址必须在对应子网内可用、彼此不同，并避开首个服务地址和 `DNS_SERVICE_IP`。升级时保留已有 Service IP。
- **在线检查（只读）**：订阅、区域、资源提供程序注册状态、资源组归属和区域、`backend.hcl`、私有终结点子网和 DNS 区域。PostgreSQL 主机名无法解析时警告。
- **计算资源检查**（`check`、`infra-plan`、`infra`、`all`）：新集群检查 Kubernetes 版本可用性，同时检查机型限制、系统池规格和大页容量。按 VM 系列和区域总核数检查增量，扣除同池同机型已运行的节点；轮换机型按需要额外节点池估算；停机节点不抵扣。剩余配额无法满足最低容量时报错，无法达到上限时警告。`bootstrap`、`platform`、`dashboard` 跳过此项。配额充足不保证区域有库存。
- **认证方式检查（只读）**：PostgreSQL 密码认证和 Redis 访问密钥仍为 Enabled。E2B 连接这两者只能用密码和密钥，被组织策略关闭时给出警告，不做修改。PostgreSQL 服务器取 `POSTGRES_SERVER_ID`，未填时按连接串主机名在订阅内查找；首次部署 Redis 尚未创建时跳过。

`scripts/destroy.sh` 同样读取 `.env` 并做离线检查。

## 资源组

本方案由 Terraform 直接创建的 Azure 资源集中在**同一个资源组**中，资源组名在仓库根目录的 `.env` 中设置：

```bash
RESOURCE_GROUP="e2b-on-aks"   # 默认值
```

- bootstrap 创建该资源组，并在其中创建 Terraform state 存储账号（以及可选的私有终结点）；infra 通过 data source 引用它，网络、AKS、托管身份、Redis、Blob、DNS、公网 IP、NAT 网关等全部建在其中；platform 中 Envoy 代理的 LoadBalancer Service 也按名称绑定其中的入口公网 IP。
- `deploy.sh`/`destroy.sh` 读取 `RESOURCE_GROUP`（已在环境变量中设置时以环境变量为准），通过 `TF_VAR_resource_group_name` 传给 bootstrap 和 infra，并作为 platform 的 `state_resource_group_name`。
- Azure 自动管理的底层资源可在独立资源组：AKS 节点 VMSS、托管磁盘、节点 NIC 等位于 `<RESOURCE_GROUP>-aks-nodes`；Container Apps 环境也可创建托管资源组存放底层网络资源。它们由 Azure 服务随主资源管理。
- 部署后不要修改 `RESOURCE_GROUP`：`backend.hcl` 记录的 state 资源组与 `.env` 不一致时，`deploy.sh` 会直接退出。确需更换时，先用原值执行 `scripts/destroy.sh --all`，再改名重新部署。
- `scripts/destroy.sh` 只销毁 dashboard、platform 和 infra，资源组和 state 账号保留；加 `--all` 才删除资源组。如果资源组中还有 Terraform 之外的资源，azurerm 会拒绝删除并列出它们，确认后手动清理再重试。

## PostgreSQL（用户自备）

部署前由使用者提供 PostgreSQL，Azure 上优先选用 Azure Database for PostgreSQL Flexible Server。数据库的创建、备份、维护与升级由使用者负责，本仓库只通过 `.env` 接入连接串并执行 E2B 的 schema 迁移（`.env` 含数据库密码，不要提交到 git）：

```bash
cp .env.example .env
# RESOURCE_GROUP="e2b-on-aks"   # 所有 Azure 资源所在的资源组，见上一节
# PG_CONNECTION="postgresql://<user>:<password>@<server>.postgres.database.azure.com:5432/e2b?sslmode=verify-full"
```

已在环境变量中设置 `PG_CONNECTION` 时，以环境变量为准。`deploy.sh` 在部署前检查它，缺失或格式不对时直接退出。连接串写入 Kubernetes Secret `e2b-secrets` 的 `POSTGRES_CONNECTION_STRING`，api、db-migrator、seed 都使用它。

对数据库的要求：

| 要求 | 说明 |
|---|---|
| 数据库已存在 | 例如 `e2b`。E2B 的迁移在该库中建表，与其他应用共用服务器时建议用独立的库 |
| 扩展 `btree_gin`、`unaccent` | 上游迁移会执行 `CREATE EXTENSION`。Azure Flexible Server 需先在服务器参数 `azure.extensions` 中允许它们（保留原有值，追加即可）：`az postgres flexible-server parameter set -g <rg> -s <server> -n azure.extensions -v "<原值>,BTREE_GIN,UNACCENT"` |
| `CREATEROLE` 权限 | 上游迁移会 `GRANT ... TO postgres`。Azure Flexible Server 没有 `postgres` 角色，db-migrator 的初始化容器会创建一个 NOLOGIN 的同名角色。Flexible Server 的管理员账号默认具备该权限 |
| 网络可达 | 公网访问：先部署 infra，将 `terraform -chdir=terraform/infra output -raw aks_egress_ip` 加入服务器防火墙后再部署 platform。旧版 infra 仅有 `nat_egress_ip`。Dashboard 需[单独检查](dashboard.md#database-页面)。私有访问：服务器所在 VNet 需与集群 VNet 互通且地址不重叠，私有 DNS 区域需链接到集群 VNet |
| TLS | 推荐 `sslmode=verify-full`。上游镜像自带系统 CA；psql 初始化容器在 `verify-ca`/`verify-full` 且未指定 `sslrootcert` 时自动使用系统 CA（`PGSSLROOTCERT=system`） |
| 密码编码 | 密码中的 `@`、`:`、`/`、`#`、`?`、`%` 等字符需要 URL 编码 |

部署前可以先在部署机上验证连通性和扩展设置（需要 docker）：

```bash
set -a; . ./.env; set +a
docker run --rm -e PGSSLROOTCERT=system postgres:19.0-alpine \
  psql "$PG_CONNECTION" -Atc "select version(); show azure.extensions;"
```

## 一键部署

```bash
scripts/deploy.sh            # 等同于依次执行 bootstrap、infra、platform、dashboard
scripts/deploy.sh infra      # 只执行某一阶段
scripts/deploy.sh output     # API 地址、kubeconfig 命令、SDK 设置命令和 Dashboard 地址
```

| 阶段 | 耗时 | 内容 |
|---|---|---|
| bootstrap | 1 分钟 | 统一资源组（`.env` 的 `RESOURCE_GROUP`，默认 `e2b-on-aks`）、state 存储账号（本地 state，`terraform/bootstrap/terraform.tfstate` 请妥善保存），生成 `terraform/backend.hcl` |
| infra | 15–25 分钟 | Azure 原生资源：AKS 和节点池、虚拟网络、NAT、身份、Managed Redis、Blob 等，Redis 通常最慢 |
| platform | 15–30 分钟 | E2B 官方镜像与制品、第三方 Helm 依赖和本项目自建采集器；首次安装等待沙箱节点就绪并构建 `base` 模板 |
| dashboard | 5–10 分钟 | ACR 中用 `dashboard/Dockerfile` 构建本项目镜像（部署机不需要 Docker），在 Azure Container Apps 运行，见 [dashboard.md](dashboard.md) |

## 分步部署

```bash
scripts/deploy.sh check       # 只检查 .env 与 Azure 环境
scripts/deploy.sh bootstrap   # 资源组 + state 账号，生成 terraform/backend.hcl
scripts/deploy.sh infra-plan  # 预览变更及迁移保护检查，不 apply
scripts/deploy.sh infra
scripts/deploy.sh platform
scripts/deploy.sh dashboard
scripts/deploy.sh check-egress # 只读核对 Azure 的实际 AKS 出口、子网 NAT 和 LB 规则（在安装 Envoy 后运行）
```

各阶段先完成对应检查，再由 `scripts/lib/env.sh` 中的 `export_tf_vars` 把 `.env` 转成 `TF_VAR_*`。仅在可信终端使用 `scripts/deploy.sh output --show-secrets` 显示 SDK 环境变量；共享令牌模式下还会显示 Dashboard token。只需单个值时，使用 Terraform 具名输出。避免将这些内容记录到日志和录屏中。

**从早期版本升级（Dashboard 接入 VNet）**：Dashboard 的 Observability 页面要经 VNet 读取 ClickHouse，因此 infra 新增了 `snet-dashboard` 子网（`.env` 的 `SUBNET_DASHBOARD_CIDR`，默认 `10.40.10.0/27`，至少 /27，不能与其他子网重叠），platform 新增了 ClickHouse 内部负载均衡器和只读账号。升级时按 infra → platform → dashboard 的顺序执行。Container Apps 环境加入子网会**重建环境**，dashboard 的访问地址（`*.azurecontainerapps.io`）随之改变，用 `scripts/deploy.sh output` 查看新地址；登录 token 不变。

## 组织策略关闭公网访问（全私网部署）

有些租户的策略（Modify 效果）会把新建存储账号的 `publicNetworkAccess` 强制改为 `Disabled`。表现为 `terraform init` 报 `403 AuthorizationFailure`，执行 `az storage account update --public-network-access Enabled` 后值仍然是 `Disabled`。

处理方法：

1. **state 账号**：在 `.env` 中设置 `STATE_PE_SUBNET_ID`、`STATE_PE_LOCATION`、`STATE_PE_DNS_ZONE_ID`，把私有终结点建在部署机所在 VNet，并引用一个已链接该 VNet 的 `privatelink.blob.core.windows.net` 区域。然后重新执行 `scripts/deploy.sh bootstrap`，确认 `getent hosts <account>.blob.core.windows.net` 解析到私有 IP。
2. **模板存储账号**：AKS 节点始终经 VNet 内私有终结点访问。设置了第 1 步的 `STATE_PE_*` 后，infra 还会在同一子网为模板存储账号创建私有终结点 `pe-<前缀>-blob-client`。部署机及该 VNet 内的 SDK 客户端上传 `COPY` 文件时走私网，`STORAGE_PUBLIC_NETWORK_ACCESS` 可设为 `"false"`。VNet 之外的客户端需经 VPN 或对等互连接入该 VNet，否则带本地文件的构建会失败。
3. **PostgreSQL**：在 `.env` 中设置 `POSTGRES_SERVER_ID`（Flexible Server 资源 ID）。infra 会在 `snet-private-endpoints` 创建私有终结点，并建立链接到本 VNet 的 `privatelink.postgres.database.azure.com` 区域。API、db-migrator 和 Dashboard 用原连接串即可走私网，数据库公网被关闭也不受影响；服务器自身的公网设置不变。核实无误后把 `DASHBOARD_POSTGRES_MODE` 设为 `private`，不再依赖 NAT 出口和数据库防火墙。部署者需要对该服务器有批准私有终结点连接的权限，否则连接会停在待批准状态。
4. **Redis**：始终经私有终结点访问，公网关闭。

完成以上步骤后，运行时访问的存储、数据库和 Redis 都不依赖公网，也不需要任何外部定时任务来恢复公网。Dashboard 的 ACR 是 Basic 档，不支持关闭公网，组织策略无法改动它。各私有终结点每个约 $7.3/月。

## 组织策略自动给子网挂 NSG

有些租户的策略会给没有 NSG 的子网自动关联一个空 NSG（名称类似 `vnet-e2b-snet-system-nsg-eastus2`）。它的默认规则 `DenyAllInbound` 会挡住公网到入口（Envoy Gateway）的流量，表现为 API 地址和沙箱地址从公网访问超时（集群内部一切正常，dashboard 报 `E2B API: The operation timed out.`）。

infra 因此给四个子网都显式关联了 Terraform 管理的 NSG（`nsg-<NAME_PREFIX>-system`/`-sandbox`/`-private-endpoints`/`-dashboard`）：system 子网放行来自 Internet、目的地址为入站公网 IP 的 TCP 80/443，其余三个只保留默认规则（Dashboard 的公网入口由 Container Apps 托管，不经过该 NSG）。子网的 NSG 用只写参数 `network_security_group_id_wo` 设置，所以需要 Terraform ≥ 1.11。

关联后，策略之前创建的空 NSG 会变成未关联状态，留在资源组中。确认不再使用后可以手动删除，否则 `scripts/destroy.sh --all` 删除资源组时会被拒绝：

```bash
az network nsg list -g e2b-on-aks --query "[?subnets==null].name" -o tsv
az network nsg delete -g e2b-on-aks -n <name>
```

## 域名与证书

设置 `DOMAIN` 后，infra 会创建 Azure DNS 区域，A 记录 `api` 和 `*` 指向入站 IP。

1. `terraform -chdir=terraform/infra output dns_name_servers`。在上级域名（注册商或父 DNS 区域）为该子域添加 NS 记录，指向这四个服务器。
2. platform 安装 cert-manager 与 ClusterIssuer，`Certificate e2b-wildcard` 通过 DNS-01 签发 `<domain>` 与 `*.<domain>`。
3. 检查：`kubectl -n e2b get certificate`，READY=True 即可。NS 委派生效前会一直 pending，委派后通常几分钟内签发。

调试证书时建议先设置 `ACME_SERVER="https://acme-staging-v02.api.letsencrypt.org/directory"`，避免触发 Let's Encrypt 的速率限制。

已经部署后再补域名：在 `.env` 中设置 `DOMAIN`，然后依次重跑 infra 和 platform。SDK 改用新的 `sdk_env`。

## 无域名模式（验证用）

`DOMAIN=""` 时：

- API：`http://api.<ingressIP>.sslip.io`（sslip.io 把任意 `*.<ip>.sslip.io` 解析为该 IP）。
- 沙箱：SDK 设置 `E2B_SANDBOX_URL=http://<ingressIP>`，envd 请求带 `E2b-Sandbox-Id` 头，由 Gateway 上不带主机名的 `sandbox` 路由交给 client-proxy。
- 自定义端口：`http://<port>-<sandboxID>.<ingressIP>.sslip.io`。

`terraform -chdir=terraform/platform output -raw sdk_env` 会输出对应的环境变量。

## 访问集群

```bash
az aks get-credentials -g e2b-on-aks -n aks-e2b   # -g 为 .env 中的 RESOURCE_GROUP
kubelogin convert-kubeconfig -l azurecli
kubectl -n e2b get pods -o wide
```
