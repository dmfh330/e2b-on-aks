# 运维

[English](../operations.md) | **简体中文**

## 扩缩容

### 沙箱节点自动伸缩（orch 节点池）

沙箱是宿主机上的 Firecracker 进程，不是 Pod。orchestrator DaemonSet 一启动就占满节点的 hugepages，Kubernetes 看不到沙箱的真实负载，cluster-autoscaler 单独使用时既不会因沙箱增多而扩容，也可能删掉还有沙箱的节点。chart 里的 `orch-autoscaler` 把沙箱需求翻译成 cluster-autoscaler 能理解的信号，节点数在 `.env` 的 `ORCH_POOL_MIN_COUNT`～`ORCH_POOL_MAX_COUNT`（默认 2～3）之间自动变化：

| 组件 | 作用 |
|------|------|
| `orch-autoscaler`（Deployment，系统节点，1 副本） | 每 20 秒读取 E2B `GET /nodes`，按沙箱内存需求计算期望节点数，调整占位副本；负责缩容的 standby 与交接 |
| `orch-capacity`（Deployment，orch 节点） | 占位 Pod（`pause` 镜像，1m CPU / 8 Mi 内存），彼此反亲和，每个节点最多一个。副本数 = 期望节点数，多出的 Pod `Pending`，cluster-autoscaler 就会加节点 |
| `node-prep` | 节点启动时加 `cluster-autoscaler.kubernetes.io/scale-down-disabled=true`，cluster-autoscaler 不会自行删除沙箱节点；只有 orch-autoscaler 确认节点已空后才去掉这个注解 |

**期望节点数** = ceil((沙箱内存需求 + 余量) ÷ 单节点 hugepages)，再限制在 min～max 之间。沙箱内存需求取每个节点已分配给沙箱的内存（`allocatedMemoryBytes`）与已占用 hugepages 中的较大值；余量 `ORCH_AUTOSCALE_HEADROOM_GIB` 默认 6 GiB，约一个 D4s_v6 节点的沙箱容量，保证新节点就绪前仍有地方放沙箱。按默认值，2 个节点上的 512 MiB 沙箱超过 12 个时扩到 3 个节点。

**异常节点**：状态不是 `ready`（`unhealthy`、人工 `draining`/`standby`、尚未注册到 E2B）或被 cordon 的节点不提供容量。计算时只统计可用节点上的需求；节点连续不可用超过 5 分钟后，它在期望节点数之外单独计数，仍不超过池上限。例如一台已满、另一台异常时会扩到 3 台；需求很低时不会为异常节点额外加节点。缩容后至少保留 `ORCH_POOL_MIN_COUNT` 个可接沙箱的节点。控制器重启后 5 分钟重新计时。

**管理范围**：控制器和占位 Pod 都要求 `e2b.dev/role=orchestrator` 且 `agentpool=orch`。`orchAutoscaler.agentPool` 必须与 AKS 池名一致；部署前用 `kubectl get nodes -L agentpool,e2b.dev/role` 确认。其他池仍可由 E2B 发现并接收沙箱，但不参与本池的需求统计、占位和排空，移除前需独立排空。长期混合池需分别规划容量。

**扩容**：只有需求上升才能增加占位副本，注册额外节点不会自动要求补占位。实际副本数为 `max(期望数, min(原副本数, active + draining, 池上限))`，保留排空期的已有占位；占位 Deployment 设置 `maxSurge: 0`，升级时不额外申请节点。需要扩容时占位 Pod Pending，cluster-autoscaler 发起扩容。新节点加入后，node-prep 预留 hugepages 并重启 kubelet，orchestrator 下载制品后被 api 自动发现。2026-12-18 实测从 AKS `TriggeredScaleUp` 到 API 确认第三台就绪约 117 秒（见[真实负载扩容](reports/multinode-eastus2.md#真实负载扩容)）。

**缩容和恢复**：

1. 节点数持续多于期望值 `ORCH_AUTOSCALE_SCALE_DOWN_DELAY_MINUTES`（默认 15 分钟）后，控制器选沙箱最少的节点，通过 E2B admin API 把它设为 `standby`（owner 为 `orch-autoscaler`）。`standby` 的节点不再接收新沙箱，已有沙箱继续运行，可以随时恢复为 `ready`；状态记录在 orchestrator 本地，orchestrator 重启后仍然保留。节点打上注解 `e2b.dev/autoscaler-state=draining`。每次只缩一个节点。
2. 连续两次观察到本控制器持有 `standby`，且 `sandboxCount`、`sandboxStartingCount`、`outstandingWork` 三个计数均存在且为零，才 cordon 节点、移除 `scale-down-disabled`、写入 `removing`、降低占位 Pod 的删除成本并减少副本。交接期间仍持续核对持有者、状态和计数。
3. cluster-autoscaler 发现节点空闲 10 分钟（infra 的 `auto_scaler_profile.scale_down_unneeded`）后删除它。节点交给 cluster-autoscaler 后，正常情况下约 10 分钟被删除。
4. 需求回升、可用节点少于下限、排空超时（默认 75 分钟）或交接检查不通过时，控制器先带 Kubernetes 资源版本写入 `restoring` 和 `scale-down-disabled=true`。确认保护生效后，才解除自己持有的 standby，清理占位 Pod 的删除偏好并 uncordon。中断和重启后会重试；其他操作者持有的 standby 会保持受保护状态，等待持有者操作。已标记删除的节点不再恢复接单。

该机制覆盖 cluster-autoscaler 缩容。OS 重镜像、升级和主机故障仍可能终止沙箱。每周维护窗口前请停接新任务、等待活跃沙箱完成或暂停、核对上述三个计数，维护后验证恢复。见 [AKS 与节点镜像](#aks-与节点镜像)。

状态都记在节点注解上，控制器重启后会接着处理。查看当前状态：

```bash
kubectl -n e2b logs deploy/orch-autoscaler --tail=20        # 每次状态变化输出 demandGiB、active、unavailable、target、replicas
kubectl get nodes -l e2b.dev/role=orchestrator \
  -o custom-columns=NAME:.metadata.name,STATE:.metadata.annotations.e2b\.dev/autoscaler-state,NOSD:.metadata.annotations.cluster-autoscaler\.kubernetes\.io/scale-down-disabled
kubectl -n e2b get pods -l app.kubernetes.io/name=orch-capacity -o wide
```

调整参数改 `.env` 后执行 `scripts/deploy.sh platform`；改节点数范围（`ORCH_POOL_MIN_COUNT`/`ORCH_POOL_MAX_COUNT`）要先 `scripts/deploy.sh infra` 再 `platform`，控制器从 infra 输出读取范围。`ORCH_AUTOSCALE_ENABLED=false` 会删除控制器和占位 Pod，节点数停在当前值，此时按下文手动调整。

手动调整（关闭自动伸缩时，或需要临时提高下限）：

```bash
# -g 为 .env 中的 RESOURCE_GROUP（默认 e2b-on-aks）
az aks nodepool update -g e2b-on-aks --cluster-name aks-e2b -n orch --update-cluster-autoscaler --min-count 3 --max-count 6
```

长期配置应写回 `.env` 并执行 `scripts/deploy.sh infra`，避免与 Terraform 状态漂移（Terraform 忽略 `node_count` 的变化，但会管理 min/max）。手动缩容按下文「节点维护」先排空节点。

**整集群停机前的占位检查**：AKS 停止不会重置 Deployment 的副本数。若压测后仍有 3 个占位，重启时第 3 个 Pod 可能在控制器启动前触发额外扩容。通常可等待自然缩容；如果要立即停机，只在停止接单、确认全部沙箱及进行中工作为零、控制器已计算 `target=2` 且每个 orch 节点都有缩容保护后，才可用 `kubectl -n e2b scale deploy/orch-capacity --current-replicas=3 --replicas=2` 将本轮测试占位恢复到默认下限。按实际的下限和当前值调整。此操作不会直接删除 VM；不要对正在承载业务的集群执行。

### 团队并发上限

除了节点容量，E2B API 还限制每个团队同时运行的沙箱数，超出后创建请求返回 `429: Rate limit exceeded ... maximum number of concurrent E2B sandboxes (N)`。已暂停的沙箱不占名额。上游 v0.32.0 没有这个配置项，值只存在 PostgreSQL 里，api 按团队取值：

- `public.project_limits`：逐团队的覆盖行，有本团队的行就用它。从早期版本升级上来的库里，`system@e2b.dev` 团队有一行。
- `public.default_limits`：单行表，没有覆盖行的团队（包括 seed 创建的 `local-dev team`）都用它。上游默认 `concurrent_sandboxes = 10`，禁止删除这一行，只能 UPDATE。

本项目用 `.env` 的 `TEAM_CONCURRENT_SANDBOXES` 管理这个值，默认 24，约等于 2 个 D4s_v6 沙箱节点能容纳的 512 MiB 沙箱数。每次 `scripts/deploy.sh platform` 后，chart 的 `team-limits` hook 用 `PG_CONNECTION` 把两张表的 `concurrent_sandboxes` 统一改成这个值。这两张是上游预留的配置表，修改它们不算改动 E2B 代码。注意：

- **生效最多需要 5 分钟**。api 把团队信息（含上限）缓存在 Redis 里，条目最长保留 5 分钟；条目超过 1 分钟后，下一次请求会在后台重新读数据库。所以有请求时新值通常 1～2 分钟内生效。缓存不在 api 进程里，重启 api 不会让新值提前生效。
- 值会覆盖所有团队，包括手工在 `project_limits` 里给某个团队设的值。下次 apply 前手工改的值也会被改回 `.env` 的值。
- 调高前先算节点容量：`ORCH_POOL_MAX_COUNT` × 每节点沙箱数（`SANDBOX_HUGEPAGES` × 2 MiB ÷ 单沙箱内存）。上限超过这个容量时，`.env` 检查会给出警告，超出的请求会因节点资源不足失败，而不是返回 429。

集群停机时也可以从部署机直接改数据库，SQL 与 hook 相同：

```sql
UPDATE public.default_limits SET concurrent_sandboxes = 24 WHERE concurrent_sandboxes <> 24;
UPDATE public.project_limits SET concurrent_sandboxes = 24 WHERE concurrent_sandboxes <> 24;
```

两张表里还有 `max_vcpu`、`max_ram_mb`、`max_length_hours` 等单沙箱上限，本项目没有管理它们。Dashboard 的 Database 页面可以只读查看这两张表。

### 控制平面

`api`、`client-proxy` 是无状态的，默认各 1 副本以节省成本（单副本时不创建 PDB，避免阻塞节点排空）。需要高可用时在 `.env` 中设置 `E2B_VALUES='{"api":{"replicas":2},"clientProxy":{"replicas":2}}'`，然后 `scripts/deploy.sh platform`；副本数大于 1 时自动创建 PDB。

## 节点维护（排空一个沙箱节点）

整池维护时先停接请求和构建，确认 `sandboxCount`、`sandboxStartingCount`、`outstandingWork` 及宿主机实际进程。使用[只读验收命令](verification.md#只读检查和性能报告)检查维护前和恢复后的状态。[可用区演练](advanced.md#可用区与维护)单独安排。

```bash
NODE=aks-orch-xxxxx-vmss000001
ADMIN=$(kubectl -n e2b get secret e2b-secrets -o jsonpath='{.data.ADMIN_TOKEN}' | base64 -d)
# 无域名时公网入口丢弃管理员令牌，管理接口经 port-forward 访问；配置了域名可改用 api_url。
kubectl -n e2b port-forward svc/api 8080:80 >/dev/null &
API=http://127.0.0.1:8080

# 1. 标记 draining：api 不再往该节点放置新沙箱，已有沙箱继续运行
curl -X POST "$API/nodes/$NODE" -H "X-Admin-Token: $ADMIN" -H 'Content-Type: application/json' -d '{"status":"draining"}'
# 2. 等待该节点 sandboxCount 归零（沙箱超时结束或被用户暂停/销毁）
curl -s "$API/nodes" -H "X-Admin-Token: $ADMIN" | jq '.[] | {id, status, sandboxCount}'
# 3. cordon + drain（DaemonSet 不受 drain 影响，orchestrator 会随节点删除而停止）
kubectl cordon "$NODE"
kubectl drain "$NODE" --ignore-daemonsets --delete-emptydir-data
# 4. 维护完成后恢复
kubectl uncordon "$NODE"
curl -X POST "$API/nodes/$NODE" -H "X-Admin-Token: $ADMIN" -H 'Content-Type: application/json' -d '{"status":"ready"}'
```

只执行 `kubectl cordon` 并不会阻止 api 往该节点放置沙箱，因为调度决策在 E2B 内部。必须通过 `/nodes` 接口把节点标记为 `draining`。

开启自动伸缩时，orch-autoscaler 只从 `ready` 且未 cordon 的节点中挑缩容对象，不会动手工维护的节点。维护中的节点不提供容量：超过 5 分钟且剩余节点装不下需求时，它会扩出新节点（会产生费用；不希望扩容时先 `kubectl -n e2b scale deploy/orch-autoscaler --replicas=0`，维护后恢复）。

`node-prep` 在节点 hugepages 上报值与宿主机不一致时重启 kubelet，连续 3 次仍不一致就停止重启，日志为 `still differs ... not restarting again`。读取节点对象失败时只重试，不重启。

## 切换 AKS 出站

默认保留共享 NAT。新集群可直接设置 `AKS_OUTBOUND_TYPE=loadBalancer`，同时设 `DASHBOARD_POSTGRES_MODE=private` 或 `disabled`。先部署 infra，按 `aks_egress_ip` 配置 AKS 需要的访问权限，再部署 platform 和 dashboard。`private` 只是确认 Dashboard 已可通过私网访问 PostgreSQL，不创建额外网络资源。

现有集群使用[自建 VNet 的迁移路径](https://learn.microsoft.com/azure/aks/egress-outboundtype)。以下每行先改 `.env`，运行 `scripts/deploy.sh infra-plan` 审查，再单独运行 `scripts/deploy.sh infra`。确认 AKS 正常运行、备份已就绪，安排无构建及无重要长连接的维护窗口；**切换会改变公网源 IP，存量连接可能中断**。不要与机型轮换、Cilium 或版本升级同时执行。

| 步骤 | `AKS_OUTBOUND_TYPE` | `EGRESS_MIGRATION` | 验收条件 |
|---|---|---|---|
| 原状 | `userAssignedNATGateway` | `false` | AKS 和 Dashboard 共用 `nat_egress_ip`。记录出口和原放行规则 |
| 预留 | `userAssignedNATGateway` | `true` | 除已有资源漂移外只新增独立 LB 公网 IP。用 `terraform -chdir=terraform/infra output -raw lb_egress_ip` 取地址，在 PostgreSQL、受限 AKS API 及其他目的服务预放行，旧 IP 继续保留 |
| 切流 | `loadBalancer` | `true` | AKS 原地更新，解除 system/sandbox 两个 NAT 关联，Dashboard 继续用旧 NAT。检查下文各项。此时依然有网关和额外 IP 费用 |
| 收尾 | `loadBalancer` | `false` | **先**在上一步选好 `DASHBOARD_POSTGRES_MODE`、单独部署 dashboard，验证私网直连或关闭 Database。确认不需快速回退后，才移除 NAT、Dashboard 的 NAT 关联和原 IP。重跑 dashboard 同步输出，复查访问，清理旧 IP 白名单 |

`infra` 检查同一份 Terraform 保存计划。更换出口、释放公网 IP 或轮换 orch 机型要在终端阅读提示并输入集群名；`all` 和非交互部署不能代为确认。若计划要替换集群、删除 orch、切换时缺少任一预分配地址，脚本直接退出。`moved` 仅将原 NAT 资源映射到新 Terraform 地址，不应引起云上删除。绕过脚本直接 apply 会跳过计划保护。

**核对与回退**：

1. 每次切换后运行 `scripts/deploy.sh check-egress`。它只读检查 Azure 的实际 `outboundType`、静态地址、子网 NAT 关联、Envoy 入站前端、LB 出站规则和端口数。若与配置不符，先停止下一步，核对 `az aks show -g <RG> -n aks-<前缀> --query networkProfile` 和 `az network lb outbound-rule list -g <RG>-aks-nodes --lb-name kubernetes`。子网 NAT 优先于 LB 规则。最后用自有服务端的请求日志比对来自 AKS 和 Dashboard 的公网源 IP，不要把两者混用。`infra` 切换后以其输出及 Azure 为准，旧 `dashboard` 状态要等对应阶段更新后才反映新出口。
2. 确认 `/health`、`base` 创建、模板构建、私网 Redis/Blob、Dashboard 登录、ClickHouse 查询及 Database 路径可用。对代表性并发下载检查 Azure Monitor 中 LB 的 `Used SNAT Ports`、`Allocated SNAT Ports`、`SNAT Connection Count` 及失败连接。依赖 NAT 出口身份的测试仅在原 NAT 模式适用。
3. 一个[静态出站 IP](https://learn.microsoft.com/azure/aks/configure-load-balancer-standard)提供 64000 个 SNAT 端口。默认每台 4096；按 system、orch、build 上限 2+3+1 和升级余量 1+1+1 共 9 台，预留 36864。测试池等额外节点另算。`0` 为自动分配，小集群通常每台只有 1024，需留意并发连接耗尽。无法留足端口时保留 NAT。
4. 收尾前要回退：保持 `EGRESS_MIGRATION=true`，先切回 `userAssignedNATGateway`，核实原地址和两个子网关联，再关迁移开关释放 LB 出口。收尾后原地址无法保证找回：保持 `loadBalancer` 并先开迁移开关，取新建的 `nat_egress_ip` 重新放行，再按上述顺序退回。若原 IP 已释放，及时撤销旧授权。

## 轮换 orch 机型

新集群默认 `ORCH_POOL_VM_SIZE=Standard_D4s_v6`，保留 `BUILD_POOL_VM_SIZE=Standard_D4ds_v6`。已有 D4ds_v6 沙箱池切换前先按[临时验收池](../../terraform/d4s-test/README.zh-CN.md)验证双向恢复和持续读写。**AzureRM 5.15 的 `vm_size` 更新即使显示为 `update in-place`，也会创建临时池、删除原池、重建同名池再删除临时池，且不会等待 Firecracker 排空。** 见[提供程序说明](https://registry.terraform.io/providers/hashicorp/azurerm/5.15.0/docs/resources/kubernetes_cluster_node_pool)。

1. 在隔离维护窗口暂停外部创建、恢复和构建请求。核对目标机型配额、子网和 SNAT 端口，按原池与临时池可能同时存在计容量。确认没有名为 `orchtmp` 的池；如果存在，先排查上次轮换是否中断。
2. 记录 API、伸缩控制器和占位 Deployment 的原副本数。暂停伸缩控制器 `kubectl -n e2b scale deploy/orch-autoscaler --replicas=0`（仅在已启用时）。按[节点维护](#节点维护排空一个沙箱节点)先把所有原 orch 设为停止接收任务的状态，等待沙箱、启动中任务和未完成工作归零，核对宿主机进程。确认无业务后，维护窗口内将 `api` 和 `orch-capacity` 临时缩到 0，防止流量进入临时池、旧占位触发扩容。**这会暂停 API 服务。** 不要手工删除节点。
3. 修改 `ORCH_POOL_VM_SIZE`，在本次维护命令中分别用 `ORCH_POOL_ROTATION_ENABLED=true scripts/deploy.sh infra-plan`、`ORCH_POOL_ROTATION_ENABLED=true scripts/deploy.sh infra`。核对轮换目标仅为 orch。不要把 `ORCH_POOL_ROTATION_ENABLED` 长期开启。若失败，保持停接，核对两个池实际状态并恢复足够的健康节点，切勿盲目删除仍有沙箱的池。
4. 确认 `orchtmp` 已删除，原池名下至少两台目标机型 Ready。恢复原占位副本数，等待新节点上的 `orchestrator` 就绪，再恢复 `api` 和之前暂停的控制器。检查 API 注册、缩容保护、临时维护状态是否解除。关闭 `ORCH_POOL_ROTATION_ENABLED` 后复核计划，清除临时池名配置本身不应再次改变 VM 规格。执行[多节点验收](verification.md)后再恢复接单。回退也需要排空和轮换，不能靠直接改回 `.env` 恢复运行中的沙箱。

**构建池**：修改 `BUILD_POOL_VM_SIZE` 后，`infra` 阶段会借助临时池 `buildtmp` 轮换构建池。此操作没有确认提示，并会中断进行中的构建。请先停接新构建并等待现有构建完成，预留两个池同时存在所需的 vCPU 配额，并保持构建池为启动状态。轮换后确认 `buildtmp` 已删除，再构建一个测试模板。

## 升级

### 按组件选择升级入口

组件的[代码来源和托管位置](architecture.md#组件归属)决定升级入口。改一个组件时，先确认 Terraform 计划中的资源和可能触发的滚动更新，再执行对应阶段。

| 要更新的组件 | 版本或配置改哪里 | 部署与验收 |
|---|---|---|
| **E2B 官方运行时、迁移器和工具** | [`charts/e2b/values.yaml`](../../charts/e2b/values.yaml) 的 E2B `images`、`artifacts`，以及 [`Chart.yaml`](../../charts/e2b/Chart.yaml) 的 `appVersion` | `scripts/deploy.sh platform`；按下文逐节点重建 `orchestrator`，等构建结束后更新 `template-manager`，重跑[多节点验收](verification.md) |
| **E2B SDK / CLI** | 使用者环境里的官方 SDK／CLI 发布版本；验收脚本有固定依赖时在对应脚本内调整。上游 `node-e2b` 镜像自带的 SDK 则随镜像版本更新 | 用新 SDK 重新验证创建、命令、文件、端口、暂停和恢复。仅更新客户端时，不需要重发服务端镜像 |
| **Azure 基础设施** | `.env` 和 `terraform/infra/`；Terraform state 的资源组、存储和相关权限在 `terraform/bootstrap/` | `scripts/deploy.sh infra`（仅 state 资源用 `bootstrap`）。现有 AKS Kubernetes 和节点镜像按[维护流程](#aks-与节点镜像)升级；若下游依赖的 Terraform 输出或 Secret 有变化，再按 `infra → platform → dashboard` 更新 |
| **自备 PostgreSQL** | 由数据库所有者维护服务端版本、备份、扩展和网络；本项目通过 `.env` 的 `PG_CONNECTION` 接入 | 在预生产验证 E2B 数据迁移。只在连接信息变化时更新 `platform`、`dashboard` 并确认应用使用新连接 |
| **第三方 ClickHouse、Vector、OpenTelemetry Collector、psql 客户端** | `charts/e2b/values.yaml` 的第三方 `images`；集成配置在 `charts/e2b/files/` 和 `templates/` | `scripts/deploy.sh platform`；验证迁移、官方指标、三个自建指标和日志分别写入 ClickHouse，检查 Dashboard 查询 |
| **第三方 Envoy Gateway、cert-manager** | [`terraform/platform/variables.tf`](../../terraform/platform/variables.tf) 中 `envoy_gateway_version`、`cert_manager_version`；Helm 参数在 `terraform/platform/main.tf`，Gateway 与路由在 [`charts/e2b/templates/gateway.yaml`](../../charts/e2b/templates/gateway.yaml) | Envoy Gateway 升级前先更新 CRD（见[第三方开源依赖版本](#第三方开源依赖版本)），再 `scripts/deploy.sh platform`；验证 E2B API、沙箱端口路由和 HTTPS 证书（配置域名时） |
| **本项目的节点适配和沙箱节点采集器** | `charts/e2b/templates/node-prep.yaml`、[`sandbox-node-collector.yaml`](../../charts/e2b/templates/sandbox-node-collector.yaml)；指标脚本和出站审计脚本在 `charts/e2b/files/` | `scripts/deploy.sh platform`；核对每个 `orch` 节点一个采集 Pod、各容器就绪、[指标和审计入库](#沙箱节点采集器sandbox-node-collector)。涉及 kubelet 或节点配置时在维护窗口操作 |
| **本项目的 Dashboard、沙箱滥用监测及 Azure 托管资源** | `dashboard/src/lib/server/abuse-monitoring.ts` 汇集两类信号；挖矿判定与评分见 `mining-rule.ts`、`mining-score.ts` 和 `mining-assessment.ts`；扫描查询见 `egress-review.ts`；两类规则的全部阈值集中在 `dashboard/src/lib/abuse-rules.ts`。ACR、Container Apps、Log Analytics 在 `terraform/dashboard/` | `scripts/deploy.sh dashboard`；按[模块验收样本](abuse-monitoring.md#验收样本与实测)核对列表、详情的两类信号及 `Egress review` 的历史扫描证据。采集协议变动时同步更新 `platform` |
| **本项目的离线挖矿模拟模板** | `scripts/mining-simulation.py`、`scripts/lib/mining-simulation-workload.py` | 用[测试模板命令](dashboard.md#用离线负载验证)加 `--rebuild` 重新构建，通过 E2B API 更新模板，无需重发 AKS 工作负载 |
| **本项目的扫描模拟模板** | `scripts/scan-simulation.py` | 按[阻断记录验收](abuse-monitoring.md#用真实阻断记录验证疑似扫网)核对每个测试 ID 的 `Suspected scan`、目标数和阻断数；本部署的 NAT 地址变更后重新构建模板 |
| **本项目的正常业务对照模板** | `scripts/abuse-control-templates.py`、`scripts/lib/video-processing-workload.sh`、`scripts/lib/actuarial-workload.py` | 用[验收命令](abuse-monitoring.md#验收样本与实测)构建并运行 `video-processing`、`actuarial-batch`，同时查看工作负载产物和告警状态 |

Terraform 与 provider 约束在各模块的 `versions.tf`，实际 provider 版本由 `.terraform.lock.hcl` 锁定。仅改文档不需要部署。Helm chart 变更会重新执行已有迁移、seed 和模板构建 hook；这与 `orchestrator` / `template-manager` 的 `OnDelete` 实例更新是两回事。

### E2B 版本

2026-12-25 核对 runtime `124f055cb6`、E2B `3b5bddd7d9` 与已发布包。Embed 仍为 `v0.32.0`，envd 为 `v0.10.0`。验收脚本的 Python SDK 已固定为 `2.68.1`，JavaScript SDK 和 CLI 的目标版本分别为 `2.68.0`、`2.26.2`。当前选用与已实测版本的区别见[发布准备](release.md)。

E2B 服务镜像和制品固定在 `charts/e2b/values.yaml` 的 `images`、`artifacts` 中。升级先比较上游 [`main` 的 Embed 配置](https://github.com/e2b-dev/runtime/blob/main/embed/kubernetes/kustomization.yaml)和[发布记录](https://github.com/e2b-dev/runtime/releases)，以 Embed 的实际发布标签为准，同时检查 `.env` 中 `E2B_VALUES` 是否覆盖了镜像版本。核对新版本的环境变量、迁移、模板产物、Azure 存储接入和 Dashboard 依赖的 API 与指标口径后，再更新版本。不要用 `main` 提交号作为发布镜像标签。

当前锁定 E2B Embed **v0.32.0**，2026-12-13 与 `e2b-dev/runtime` 的 `main`（`08b89af151`）部署配置核对一致。2026-12-21 复核：仍没有比 v0.32.0 更新的发布；`main`（`1c804f3d`）的 Embed 配置把 tools / node-e2b / seed 指向未发布的构建 `v0.32.202612170507-3ca1ef235dc`，该构建新增默认开启的每日使用报告（`E2B_USAGE_REPORT`），等正式发布后再跟进，届时决定是否关闭报告。2026-12-23 复核：结论不变（`main` 为 `304090c7`，Embed 最新发布仍是 0.32.0）。下表区分 E2B 发布的镜像与 Embed 选用的制品：

| 组件 | 版本 |
|---|---|
| api / db-migrator / client-proxy / clickhouse-migrator | `v0.32.0` |
| tools / node-e2b / seed | `v0.32.0` |
| orchestrator（含 template-manager） | `v0.32.0` |
| envd | `v0.10.0` |
| firecracker | `v1.17-0.5.0`（通过 `DEFAULT_FIRECRACKER_VERSIONS` 传给 orchestrator） |
| 内核 | `vmlinux-6.1.177_5008931` |
| busybox | `1.36.1` |

v0.30.0 起 orchestrator 开启 `CREATE_HUGEPAGE_ADMISSION`（hugepage 池不足时，在启动或恢复前就拒绝），与上游一致。每节点的沙箱上限、并发启动数和网络槽位池可以通过 `sandboxNode.maxSandboxesPerNode`、`maxStartingInstancesPerNode`、`networkReusedSlotsPoolSize` 调整，留空就用默认值。

1. 更新 `artifacts.orchestratorVersion` 前，先为新版本生成出站审计 profile 并一起提交：

   ```bash
   uv run scripts/derive-egress-profile.py <新版本> --write
   ```

   脚本下载上游发布的 orchestrator，按 SHA-256 写入 `charts/e2b/files/egress-profiles.json`。逐节点滚动期间新旧版本并存，旧版本的 profile 要保留到所有节点都完成升级。推导失败说明上游改了防火墙实现，需要先适配 `charts/e2b/files/egress-verdict.c`，否则新节点上的 `tracer` 不会就绪，出站审计会中断（不影响沙箱）。
2. 更新版本后运行 `scripts/deploy.sh platform`。`db-migrator` 作为 pre-upgrade hook 先执行迁移，api/client-proxy 随后滚动更新；`clickhouse-migrator` 是 post-upgrade hook。数据库迁移可能不能随镜像版本回退，涉及迁移的升级应先验证备份和恢复。
3. 沙箱节点的 DaemonSet 使用 `OnDelete`，需要逐节点滚动：按上节把节点标记为 draining 并等待沙箱结束，然后删除该节点的 Pod。

   ```bash
   kubectl -n e2b delete pod -l app.kubernetes.io/name=orchestrator --field-selector spec.nodeName=$NODE
   ```

   新 Pod 的 `fetch-artifacts` 会下载新版本的 orchestrator、envd 和内核。旧版本内核与 firecracker 继续保留在节点上，供既有模板使用。
4. 构建任务结束后更新 `template-manager`。按[验收文档](verification.md)复测模板构建、沙箱分布和跨节点暂停恢复，再确认 Dashboard 的图表与告警数据，并记录实际验收版本。

### 第三方开源依赖版本

这些是各项目发布的镜像或 Helm chart，部署在 AKS。E2B 的迁移器属于上一节，ClickHouse 数据库本身属于这里；更换其版本需要核对两者的兼容性。

| 依赖 | 当前固定版本 | 升级重点 |
|---|---|---|
| ClickHouse | `26.8.71.3`（26.8 LTS） | 先备份数据，复验 E2B 迁移与查询、PVC 和 `otel` 表。已在本地验证 v0.32.0 的 `clickhouse-migrator` 在 `26.8.71.3` 上完成全部迁移；不能把恢复方案建立在 ClickHouse 原地降级上 |
| Vector | `0.64.0-alpine`（上游 `embed/compose` 仍为 0.62.0） | 0.63/0.64 的不兼容项（布尔简写、source 级 `acknowledgements`、VRL 读取指标值）本项目配置都没有用到。核对 `charts/e2b/files/vector.toml` 的解码、分帧和 Secret 后端，确认日志确实写入 ClickHouse，不只检查 HTTP 返回码 |
| OpenTelemetry Collector Contrib | `0.167.0`（上游 `embed/compose` 仍为 0.166.0） | 0.167.0 删除了 filter 处理器的 `include`/`exclude` 写法（旧配置启动即报 `'metrics' has invalid keys: include`），`otel-collector.yaml` 已改用 OTTL 的 `metric_conditions`，语义不变（正则不锚定）。启动时会提示 batch 处理器已弃用、与 exporter 自带批处理重复，均为警告，暂与上游保持一致。核对 `charts/e2b/files/otel-collector.yaml` 的 OTLP 接收器、过滤和 ClickHouse exporter；分别验证 `e2b.*`、`sandbox.host.*`、其他服务指标 |
| psql 客户端 | `postgres:19.0-alpine` | 只影响 `db-migrator` 初始化容器，验证 PostgreSQL TLS 和角色；不升级外部 PostgreSQL 服务端 |
| Envoy Gateway chart | `1.10.1`（`oci://docker.io/envoyproxy/gateway-helm`） | Helm 只在首次安装时创建 CRD，升级前先执行 `helm template eg oci://docker.io/envoyproxy/gateway-helm --version <新版本> --include-crds \| kubectl apply --server-side --force-conflicts -f -`（只取输出中的 CRD 也可以）。之后复验固定公网 IP 绑定、`Gateway` 的 `Programmed` 状态、API 与沙箱路由、WebSocket 长连接 |
| Ubuntu（出站审计） | `24.04`（`images.auditUbuntu`，按 digest 固定） | 只用于 `tracer` 容器安装 BCC 和 `egress-audit-db` 配置 Job；升级后确认探针仍能附加 |
| cert-manager chart | `v1.22.0` | 有域名时复验 CRD、Workload Identity、Azure DNS 的 DNS-01 签发。1.22 的不兼容项（ECDSA 默认 P-384、更严格的校验、通配符 CNAME）不影响本项目：证书用默认 RSA 密钥，DNS-01 直接写 Azure DNS 区域 |

Vector 配置使用 `decoding`／`framing` 处理 HTTP 日志，ClickHouse 密码通过挂载的 `directory` Secret 后端读取（`SECRET[k8s.CLICKHOUSE_PASSWORD]`）。OpenTelemetry Collector 对 E2B 指标配置 `create_schema: false`，由 E2B 的 `clickhouse-migrator` 维护表结构；Dashboard 用的 `otel` 库则由 exporter 建表。这些属于本项目的集成配置，升级镜像时都要复验。

Terraform 要求 `>= 1.11`，验证使用 `1.17.3`。各模块 provider 的实际版本见各自的 `.terraform.lock.hcl`。

### 指标采集（otel-collector）

- 开关：`charts/e2b/values.yaml` 的 `otelCollector.enabled`（默认 `true`）。关闭后各服务不再设置 `OTEL_COLLECTOR_GRPC_ENDPOINT`，也就不上报指标，Dashboard 的 Observability 页面和沙箱详情页的图表将没有数据（日志仍然可用，日志走 Vector）。
- 开启、关闭或修改 collector 地址后，api 和 client-proxy 会随 `helm upgrade` 滚动更新；orchestrator 和 template-manager 是 `OnDelete`，要按上节逐节点删除 Pod，新环境变量才生效。
- 检查数据是否写入：

  ```bash
  kubectl -n e2b logs deploy/otel-collector --tail=50
  # metrics_gauge / metrics_sum 是 Null 引擎入口表，数据在物化视图的目标表里
  kubectl -n e2b exec clickhouse-0 -- sh -c 'clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" \
    -q "SELECT metric_name, count(), max(timestamp) FROM sandbox_metrics_gauge GROUP BY metric_name"'
  # 其余服务指标（Dashboard 的 Observability → Services）在 otel 库，保留 7 天
  kubectl -n e2b exec clickhouse-0 -- sh -c 'clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" \
    -q "SELECT ServiceName, uniq(MetricName), max(TimeUnix) FROM otel.otel_metrics_sum GROUP BY ServiceName"'
  ```

- `otel` 库的保留期由 collector 的 `clickhouse/otel` exporter 的 `ttl` 决定（`charts/e2b/files/otel-collector.yaml`，默认 `168h`）。exporter 只在建表时写入 TTL，修改后要对已有表执行 `ALTER TABLE otel.<表> MODIFY TTL ...`，或删除 `otel` 库让 collector 重建。占用空间可在 Dashboard 的 Observability → Storage 查看。
- 数据盘（PVC `data-clickhouse-0`，默认 32Gi Standard SSD）由 platform 创建的 StorageClass `e2b-disk` 动态创建，磁盘带 infra 输出的全部标签（AKS 自带的 `managed-csi` 不会给磁盘打标签）。StatefulSet 的 `volumeClaimTemplates` 创建后不可修改，chart 会沿用已有 StatefulSet 的 StorageClass，所以 2026-12-13 之前部署的环境仍是 `managed-csi`，这块盘要补一次标签：`az tag update --resource-id <磁盘 ID> --operation Merge --tags $(terraform -chdir=terraform/infra output -json tags | jq -r 'to_entries[] | "\(.key)=\(.value)"')`，磁盘 ID 可由 `kubectl get pv $(kubectl -n e2b get pvc data-clickhouse-0 -o jsonpath='{.spec.volumeName}') -o jsonpath='{.spec.csi.volumeHandle}'` 取得。同理，`clickhouse.storageSize` 只在首次创建时生效；扩容时直接调大 PVC：`kubectl -n e2b patch pvc data-clickhouse-0 -p '{"spec":{"resources":{"requests":{"storage":"64Gi"}}}}'`，两种 StorageClass 都允许在线扩容。
- Dashboard 读取 ClickHouse 的只读账号 `dashboard` 定义在 `charts/e2b/files/clickhouse-dashboard-user.xml`，密码在 platform 的 Terraform state 中（输出 `clickhouse_dashboard_password`）。修改该文件后 ClickHouse StatefulSet 会随 `helm upgrade` 滚动重启（Pod 模板带配置的 checksum），重启期间 E2B 写入的指标和日志会短暂缓冲在 collector / Vector 中。
- ClickHouse 自身的 `system.*_log` 表默认永久保留。`charts/e2b/files/clickhouse-config.xml` 关闭了性能剖析和逐秒指标日志，`query_log`、`part_log`、`error_log` 保留 7 天。**此项改动之前部署的环境**，旧表不会自动删除（停用的表原样保留；保留的三张在下次写入时把旧表改名为 `*_0`、`*_1` 等再新建），升级后执行一次，删除停用的表、历史改名表和尚无 TTL 的 `error_log`：

  ```bash
  kubectl -n e2b exec -i statefulset/clickhouse -- sh <<'SH'
  ch() { clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" -q "$1"; }
  off='asynchronous_metric_log|background_schedule_pool_log|instrumentation_trace_log|metric_log|opentelemetry_span_log|processors_profile_log|query_metric_log|query_thread_log|query_views_log|text_log|trace_log'
  for t in $(ch "SELECT name FROM system.tables WHERE database = 'system' AND (match(name, '^($off)\$') OR match(name, '_log_[0-9]+\$') OR (name = 'error_log' AND engine_full NOT LIKE '% TTL %'))"); do
    echo "drop system.$t"
    ch "DROP TABLE IF EXISTS system.$t SYNC"
  done
  SH
  ```

### 沙箱节点采集器（sandbox-node-collector）

每个 `orch` 节点一个 Pod。`charts/e2b/values.yaml` 中的 `sandboxNodeCollector.metrics.enabled` 控制 `metrics`（需要启用 OTel）；`sandboxNodeCollector.egressAudit.enabled` 独立控制 `tracer` 和 `writer`。默认两项都开启；两条链路均关闭时不创建此 DaemonSet。更新任一启用模块都会滚动更新整个采集 Pod。

`kubectl -n e2b describe pod <采集Pod名>` 可分别检查容器状态。`metrics` 最近一次采样成功上报或节点空闲时就绪；`tracer` 成功附加探针后就绪。orchestrator 进程退出时（重启、升级、节点上重建 Pod），`tracer` 以退出码 0 结束，由 kubelet 重启后附加到新进程，所以 `tracer` 的 `RESTARTS` 随 orchestrator 重启次数增加、上次状态为 `Completed` 属正常；`writer` 检查本地队列可访问，投递失败会保留批次并记录日志。写入 ClickHouse 的凭据只注入 `writer`。审计链路的入库验证和日志命令见[常驻采集的覆盖与运维](abuse-monitoring.md#常驻采集的覆盖与运维)。

- 采样间隔：`sandboxNodeCollector.metrics.intervalSeconds`，默认 5 秒。
- 脚本在 `charts/e2b/files/metrics.sh`，运行在上游 `tools` 镜像（自带 bash、jq、curl）中。每轮扫描 `/proc` 中命令行含 `fc-<sandboxID>-<executionID>.sock` 的 firecracker 进程，读取 `/proc/<pid>/io`、`/sys/block/nbdN/stat` 以及 `/proc/<pid>/net/dev` 里 `eth0` 的字节计数，以 OTLP/HTTP JSON 推到 `http://otel-collector:4318/v1/metrics`。
- 指标容器的权限：`hostPID: true`、root、非特权，只额外保留 `SYS_PTRACE`（读其他进程的 `/proc/<pid>/io` 和 `fd` 需要），AppArmor `Unconfined`；宿主机 `/sys` 以只读方式挂载，根文件系统只读，不挂载 ServiceAccount token。
- 检查是否在工作：

  ```bash
  kubectl -n e2b get pods -l app.kubernetes.io/name=sandbox-node-collector -o wide
  kubectl -n e2b logs ds/sandbox-node-collector -c metrics --tail=20
  # 只采集一次并打印 OTLP JSON，不推送
  kubectl -n e2b exec <pod> -c metrics -- env DRY_RUN=1 bash /collector/metrics.sh | jq .
  # ClickHouse 中某个沙箱的最新累计值
  SID=<sandboxID>
  Q="SELECT MetricName, Attributes['direction'] AS dir, argMax(Value, TimeUnix) AS total, max(TimeUnix) AS last
     FROM otel.otel_metrics_sum
      WHERE ServiceName = 'sandbox-node-collector' AND Attributes['sandbox_id'] = {sid:String}
     GROUP BY MetricName, dir"
  kubectl -n e2b exec clickhouse-0 -- sh -c \
    'clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" --param_sid="$0" -q "$1"' "$SID" "$Q"
  ```

- 数据含义与限制：
  - 字节数是 firecracker 进程真正落到存储层的读写。命中宿主机页缓存的读不计入，沙箱内被 guest 页缓存吸收的读写也不会出现，所以通常小于沙箱内 `/proc/diskstats` 看到的值。
  - 请求数来自 NBD 设备，包含内核挂载 nbd 时的探测读，读次数会略多于沙箱实际发起的。
  - 只统计 rootfs（NBD）。暂停后恢复会启动新的 firecracker 进程（新的 `execution_id`），计数从 0 重新开始；Dashboard 按 `execution_id` 分段求增量，不会出现负值或尖峰。
  - 保留期与其他服务指标相同（`otel` 库，7 天）。

### AKS 与节点镜像

Kubernetes 版本不自动升级（`automatic_upgrade_channel = null`）。节点 OS 使用 `node_os_upgrade_channel = NodeImage`，只在每周维护窗口 `maintenance_window_node_os` 内重镜像节点，默认周日 18:00 UTC（北京时间周一 02:00）起 4 小时，可用 Terraform 变量 `node_os_maintenance_window` 调整。重镜像会结束节点上的沙箱，长时间运行的沙箱应避开该窗口；AKS 停机期间不会执行。查看计划：`az aks maintenanceconfiguration show -g e2b-on-aks --cluster-name aks-e2b -n aksManagedNodeOSUpgradeSchedule`。`kubernetes_version` 与节点池的 `orchestrator_version` 在 Terraform 中被忽略，修改 `.env` 的 `KUBERNETES_VERSION` 只影响新建集群；已有集群用下面的命令升级，AKS 只允许逐个次版本升级（例如 1.34 → 1.35 → 1.36 → 1.37）。维护窗口内的步骤：

```bash
az aks upgrade -g e2b-on-aks -n aks-e2b --control-plane-only -k <version>
az aks nodepool upgrade -g e2b-on-aks --cluster-name aks-e2b -n system -k <version>
# 沙箱节点池：先把所有节点标记 draining 并等待清空，再升级（max_surge=1，drain 超时 30 分钟）
az aks nodepool upgrade -g e2b-on-aks --cluster-name aks-e2b -n orch -k <version>
# 等待构建任务完成后再升级 build 池
az aks nodepool upgrade -g e2b-on-aks --cluster-name aks-e2b -n build -k <version>
```

更换节点镜像或内核后，要确认上游 preflight 依然通过：`kubectl -n e2b logs <orchestrator-pod> -c preflight`。

## 密钥轮换

常规 `apply` 和 `scripts/deploy.sh output` 隐藏管理凭据。仅在可信终端执行 `scripts/deploy.sh output --show-secrets` 显示 SDK 环境变量；仅令牌模式还会显示 Dashboard token。妥善保护终端录屏、state 和 JSON 输出。E2B 管理员令牌需单独显式查询 Terraform。已有环境需分别部署一次 `platform` 和 `dashboard` 才能更新旧 state 中的敏感标记。

Dashboard 模板包含不携带密钥值的 `CONFIG_REVISION` 标识。修改引用的密钥会生成新的 Container Apps 修订，无需重建镜像。检查最新修订就绪后登录并验证相关数据源。在 Terraform 之外更新密钥时，仍须重启修订或重新部署。

密码和令牌由 `terraform/platform/main.tf` 的 `random_*` 资源生成，写入 `e2b` 命名空间的 Secret，以环境变量注入各 Pod。用部署脚本轮换，它读取 `.env` 中的全部配置；**不要直接运行 `terraform apply -replace`**，那样 `E2B_VALUES`、团队并发上限等可能被改回默认值。

```bash
scripts/deploy.sh platform -replace=random_password.admin_token   # 可同时给多个 -replace
```

Secret 改变后会执行一次 `helm upgrade`（迁移、seed、模板构建和审计账号等 hook 随之运行），`statefulset/clickhouse` 在自身密码变化时自动重启。其他 Pod 不会自动重启，按下表处理。`orchestrator` 和 `template-manager` 是 `OnDelete`，要按[升级](#e2b-版本)中的方法排空后逐节点删除 Pod。

| 密钥 | `-replace=` 的资源地址或操作 | 轮换后 |
|---|---|---|
| 团队 API key | `random_id.team_api_key` | 执行 `scripts/deploy.sh dashboard`，更新 SDK 客户端。seed Job 写入新 key 并**删除旧的 seed key**，旧 key 立即失效（admin API 另建的 key 不受影响） |
| 管理员令牌 | `random_password.admin_token` | `kubectl -n e2b rollout restart deploy/api deploy/orch-autoscaler`（漏掉后者会让自动伸缩因 401 停摆），再执行 `scripts/deploy.sh dashboard` |
| 沙箱访问令牌哈希种子 | `random_password.hash_seed` | `kubectl -n e2b rollout restart deploy/api`。已签发的沙箱访问令牌会失效，宜在没有运行中沙箱时操作 |
| ClickHouse 主密码 | `random_password.clickhouse` | `kubectl -n e2b rollout restart deploy/api deploy/otel-collector deploy/vector ds/sandbox-node-collector`，再逐节点删除 orchestrator 和 template-manager Pod |
| ClickHouse 只读账号 `dashboard` | `random_password.clickhouse_dashboard` | 执行 `scripts/deploy.sh dashboard` |
| ClickHouse 审计账号 `egress_audit_writer` | `random_password.clickhouse_egress` | `kubectl -n e2b rollout restart ds/sandbox-node-collector` |
| PostgreSQL 密码 | 在自备 PostgreSQL 上修改密码，更新 `.env` 的 `PG_CONNECTION`，执行 `scripts/deploy.sh platform` | `kubectl -n e2b rollout restart deploy/api`；Dashboard 的数据库页面也读这个连接串，再执行 `scripts/deploy.sh dashboard` |
| Dashboard token | 修改 `.env` 的 `DASHBOARD_TOKEN` | 执行 `scripts/deploy.sh dashboard` |
| Redis 访问密钥 | `az redisenterprise database regenerate-key`，再执行 `scripts/deploy.sh infra` 和 `scripts/deploy.sh platform` | `kubectl -n e2b rollout restart deploy/api deploy/client-proxy`，再逐节点删除 orchestrator 和 template-manager Pod |

## 成本（eastus2，按需价格，约数）

按每月 730 小时、四台 VM、四块 128 GiB Premium 系统盘和 Dashboard 活跃 30 小时估算，默认两个私有终结点 **$795.28/月**，五个终结点 **$817.68/月**，五个终结点且构建池仅运行 30 小时 **$643.38/月**。另计自备 PostgreSQL、流量和日志等用量。见[成本模型](cost.md#azure-用量成本估算)。

新建生产环境请参考[生产配置示例](../../examples/production.env.example)。API、client-proxy 和 Vector 在多副本时优先分散到不同主机，并创建至少保留一个可用副本的 PDB。调度器仍可能将副本放在同一台主机上，请检查实际落点。PDB 约束主动驱逐，ClickHouse 仍是单副本。

| 取舍 | 影响 | 生产建议 |
|---|---|---|
| AKS Free 层 | 控制平面无 SLA | `AKS_SKU_TIER="Standard"`（+$73） |
| api / client-proxy / Vector 单副本 | 节点维护或 Pod 重启时 API 和沙箱流量短暂中断 | `E2B_VALUES` 调到 2 副本，`SYSTEM_POOL_MIN_COUNT="2"` |
| Redis B0 非 HA | 无副本，Redis 维护时 API 短暂不可用 | `REDIS_SKU="Balanced_B1"`、`REDIS_HIGH_AVAILABILITY="true"` |
| orch 用 D4s_v6、hugepages 6 GiB | 每节点约 12 个 512 MiB 沙箱 | 增加节点数，或验证更大机型后按维护流程轮换 |
| 存储 LRS | 单数据中心冗余 | `STORAGE_REPLICATION="ZRS"` |

完全不用时可停止整个集群（Redis、NAT 等仍计费）。不建议使用 Spot 承载运行中的沙箱，回收会结束沙箱。

### 只运行已有模板时暂停构建池

当 `base` 和所需模板已在 Blob 中、没有进行中或排队的构建、已暂停新的构建请求时，可以使用 [AKS 用户节点池停启](https://learn.microsoft.com/azure/aks/start-stop-nodepools) 暂停 `build`。在最低配置下保留 1 台 system 和 2 台 orch，少运行 1 台 D4ds_v6。此模式需要手动恢复，无法按构建请求唤醒。不要把 `BUILD_POOL_MIN_COUNT` 改为 0：`template-manager` 是 DaemonSet，无法触发从零扩容，`node-prep` 也会设置缩容保护。

在仓库根目录用 Bash 执行。`scripts/build-pool.sh` 用 `.env` 中的订阅、资源组和集群名获取临时 kubeconfig，不修改当前上下文，也不会启动整个集群。需要 `az`、`kubelogin`、`kubectl`、`jq` 和在 `e2b` 中创建、读取与删除检查 Job 的权限。仅适用于未开启 NAP 的集群。

```bash
bash scripts/build-pool.sh status
```

**先暂停 CI、用户和部署脚本的构建请求，再使用 `--builds-paused` 确认。** 脚本在集群内用临时 Job 只读检查 `public.active_template_builds`，有活动记录或检查失败时拒绝停池。该检查不能锁住后续请求。停池会中断池内所有工作负载，磁盘等资源仍可能计费。停池后验证已有模板能创建沙箱、执行命令及跨节点恢复；如失败立即恢复构建池。

```bash
bash scripts/build-pool.sh stop --builds-paused
```

构建、部署升级（包括 `base-template` hook）及完整验收前恢复。启动会恢复计算费用；脚本等待构建 Pod Ready，API 完成服务发现后再提交构建。

```bash
bash scripts/build-pool.sh start
```

启动等待超时后先查 `status`，再重跑 `start`；已运行的池只检查就绪。AKS 停池时会暂停该池的 Cluster Autoscaler，启动时恢复。不要直接操作 VMSS。2026-12-18 实测停池约 93 秒、启动至 Pod 就绪约 120 秒，建议在构建窗口前预留启动时间。可按[验收文档](verification.md)用 `scripts/verify-build-window.py` 验证构建链路。

### 构建池自动回收

下文介绍 CLI 租约。启用 [Dashboard 构建窗口](advanced.md#构建窗口)后增加独立租约，停池前会再次检查。Dashboard 窗口有效时也会阻止手动 `stop --builds-paused`。只有显式请求才能启动构建池。

`.env` 中设置 `BUILD_POOL_AUTO_STOP_MINUTES`（≥15，例如 `60`）并重新部署 `infra` 与 `platform` 后，会创建：

- 托管身份 `id-<前缀>-build-reaper`、只含集群读取和节点池读写的自定义角色，以及 `system:serviceaccount:e2b:build-pool-reaper` 的联合凭据（均不计费）；
- CronJob `build-pool-reaper`：每 5 分钟在 system 节点上只读查询活动构建，通过 Kubernetes API 读取 ConfigMap `build-pool-lease` 的过期时间（Unix 秒，只授予读取这一个 ConfigMap 的权限）。租约已过期且无活动构建时，对 `build` 池发起 AKS 停池；登录 Azure 后、发起停池前会再读一次租约，避免和刚执行的 `start` 冲突。
- 活动构建指 `active_template_builds` 中 1 天内已开始（`in_progress`）的构建，以及 30 分钟内尚未开始（`pending`，客户端仍在上传文件）的构建。上游只在同一模板、同一标签再次构建时作废旧的 `pending` 记录，被放弃的构建（例如上传阶段遇到 503）会永久留在表中，因此不计入。

上游无 builder 时直接返回 503，DaemonSet 也不会触发从零扩容，所以**不能按请求自动唤醒**。构建、升级（含 `base-template` hook）和验收前照常执行：

```bash
bash scripts/build-pool.sh start            # 先写租约（默认等于 BUILD_POOL_AUTO_STOP_MINUTES），再启动并等待 Pod Ready
bash scripts/build-pool.sh start --hold 180 # 长构建窗口
bash scripts/build-pool.sh release          # 提前结束窗口，无活动构建时下一轮停池
```

注意：

- 租约到期时若构建仍在进行，回收会等构建结束后的下一轮；构建结束到停池最多约 5 分钟加 AKS 停池时间。
- 用门户或 `az` 直接启动的池没有新租约，最快在下一轮被停掉；请统一使用脚本。
- `start` 在池处于 `Stopping` 时会报「节点池状态不稳定」，等停池完成后重试。
- `start` 返回后，API 发现构建节点通常还需要 1–2 分钟，这期间提交构建会返回 503 `Error when getting available build client`，稍后重试即可。
- 回收只检查数据库里的活动构建，不能锁住检查后才提交的请求；租约就是为此预留的窗口，构建请求应在租约内提交。
- 设回 `0` 并重新部署即删除 CronJob 和身份；已停的池需手动 `start`。
- 停池期间 AKS 把 `build` 报告为自动伸缩关闭、0 台，`terraform plan` 会显示要改回 `min_count=1`。`scripts/deploy.sh infra` 检测到这种情况会拒绝执行，先 `bash scripts/build-pool.sh start`（可加 `--hold 15`）再部署。
- 整个集群停机后再启动，已停的 `build` 池可能也会被启动，但没有新租约，回收任务会在下一轮再次停掉它。
- 查看日志：`kubectl -n e2b logs -l app.kubernetes.io/name=build-pool-reaper -c reaper --tail=20`。

## 离线检查

`REQUIRE_BUILD_TOOLS=1 scripts/check.sh` 执行 CI 检查，无需 Azure 账号：公开文件清单、ShellCheck、gitleaks 密钥扫描（Git 历史和当前文件）、Python 测试（含文档链接）、Terraform 格式、校验与模拟测试、Helm lint 和渲染、Dashboard lint、类型检查、单元测试和 Next.js 生产构建。安装依赖可能需要网络。未设置该标志时，缺少 Helm、Bun、ShellCheck 或 gitleaks 会跳过相应检查。

## 告警

[业务告警 Webhook](advanced.md#业务告警-webhook)独立于 Azure Monitor，在集群内读取 E2B、伸缩控制器和 ClickHouse 信号。将 `OPS_ALERT_WEBHOOK_URL` 留空即可关闭。

`.env` 的 `ALERT_EMAIL` 默认为空，不创建任何资源。填写邮箱后执行 `scripts/deploy.sh infra`，创建一个 Action Group 和以下告警：

| 告警 | 条件 |
|---|---|
| Redis 内存 | 超过 80%（淘汰策略为 NoEviction，写满后 API 失败） |
| 节点 NotReady | AKS 报告任一节点 NotReady（15 分钟窗口） |
| SNAT 失败 | 出站负载均衡器出现失败的 SNAT 连接（仅 LB 出站模式） |
| 集群被停止、存储账号被删除、Redis 被删除 | 资源组活动日志 |

指标告警按时间序列计费（约每条每月 0.1 美元），活动日志告警和邮件免费。集群主动停机（`az aks stop`）也会收到通知。未覆盖：API 健康探测（需另建可用性测试，另行计费）和 ClickHouse 磁盘使用率。

## 节点元数据访问限制

kubelet 托管身份可读写模板和快照，并挂在所有节点上。`imds-guard` DaemonSet 在每个节点的 `mangle/FORWARD` 链丢弃 Pod 网段到 `169.254.169.254` 和 `168.63.129.16:80,32526` 的流量；orchestrator 等 hostNetwork Pod 不受影响。需要给某个普通 Pod 访问 Azure 时用 Workload Identity。验证：

```bash
kubectl -n e2b exec deploy/api -- wget -qT5 -O- --header Metadata:true \
  'http://169.254.169.254/metadata/instance?api-version=2021-02-01'   # 应超时
```

删除 DaemonSet 后，已写入的规则保留到节点重启。

## 销毁

```bash
scripts/destroy.sh          # dashboard → platform → infra，保留 state 账号
scripts/destroy.sh --all    # 连同 state 账号一起删除
```

首次删除前核对资源组，读取三个远程 state，并在 infra state 非空时核对订阅。`--all` 还要求本地 bootstrap state 存在。输入资源组名确认后，任一阶段失败都会停止后续删除，已完成的删除不会回滚。仅在**集群永久不可达**时使用 `--skip-unreachable-platform`，再次输入 `skip-<资源组名>` 确认跳过 Kubernetes 卸载。仍会执行全部 state 检查。若保留后端，platform state 中会留下旧记录，复用前需核对处理。

会删除全部沙箱、模板与快照，且无法恢复。自备的 PostgreSQL 不会被删除，E2B 的表和数据仍留在其中；重新部署到同一个库时迁移会跳过已执行的部分，需要全新环境时请先手动清空该库。Azure DNS 区域会随 infra 删除，上级域名中的 NS 记录需要手动清理。
