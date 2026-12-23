# 多节点实测报告（eastus2）

[English](../../reports/multinode-eastus2.md) | **简体中文**

本报告汇总本项目在 Azure `eastus2` 上的部署和验收结果。公网 IP、数据库和存储账号名称已替换为占位符，机型、版本和测量值保持原样。当前应执行的步骤见[多节点验收](../verification.md)。

## 机型对比

各次测试的日期、软件版本和负载不同，数字只说明当次观测，不是受控的性能对比。

| 沙箱节点机型 | 测试日期 | 多节点调度与恢复 | 其他观测 |
|---|---|---|---|
| `Standard_D8ds_v6` | 2026-10-29 | 8 个沙箱成功 7 个，分布在 2 台；暂停恢复通过 | 失败的 1 个是当时只预留 4 GiB 大页、残留沙箱占用所致 |
| `Standard_D4ds_v6` | 2026-12-07 至 12-16 | 16 个沙箱全部成功（8+8） | 扩容 2→3：从触发到 API 发现新节点约 106 秒 |
| `Standard_D4s_v6` | 2026-12-18 起 | 通过；与 `D4ds_v6` 双向跨机型恢复通过 | 扩容 2→3 从触发到 API 确认就绪约 117 秒；限速读写 120 秒，写入 + fsync P95 2.10 ms（`D4ds_v6` 为 1.56 ms） |

`Standard_D4s_v6` 上的模板构建未验证。AMD 和 Arm 机型尚无实测。

以下按时间倒序记录各次验收，部分早期小节排在末尾。

## 重新部署验收（eastus2，2026-12-23）

E2B Embed v0.32.0，AKS 1.34.12，orch 池 2 × `Standard_D4s_v6`。集群从 Stopped 启动后执行 `deploy.sh all`：infra 0 新增、17 原地更新、0 销毁，platform 无变化，dashboard 重建镜像并发布。`verify-multinode.py --count 8 --force-cross-node` 在 5.4 秒内创建并验证 8 个沙箱，两节点各 4 个；暂停后跨节点恢复通过。

## 安全与运维优化部署（eastus2，2026-12-22）

E2B 仍为 Embed v0.32.0。内容：Pod 元数据访问限制（`imds-guard`）、管理接口改走内部负载均衡器、Dashboard 加固与敏感列脱敏、数据删除保护、自动伸缩与回收器修复、ClickHouse 系统日志限制、可选告警（本环境未开启）。环境：AKS 1.34.12，orch 池 2 × `Standard_D4s_v6`。

- **部署**：集群处于 Stopped，`az aks start` 后启动构建池，依次执行 `infra`（0 新增、17 原地更新、0 销毁）、`platform`（只更新 `helm_release.e2b`）、`dashboard`。部署前有 11 个已暂停沙箱，没有运行中的沙箱。
- **元数据限制**：部署前普通 Pod 访问 IMDS 返回 200；部署后 `api`、`client-proxy`、`orch-autoscaler`、`clickhouse` 访问超时，DNS 解析正常。`clickhouse` 到 WireServer 32526 端口同样超时。Microsoft Defender sensor（非 hostNetwork）心跳与上报无报错。
- **管理接口**：公网入口带 `X-Admin-Token` 访问 `/nodes` 返回 401（`/health` 200），经 `port-forward` 返回节点列表；Dashboard 经 `api-internal`（`10.40.3.249`）正常读取节点。
- **多节点**：`verify-multinode.py --count 8 --force-cross-node` 在 6.5 秒内创建 8 个沙箱，两节点各 4 个，检查全部通过，暂停后跨节点恢复通过。
- **Dashboard**：线上浏览器访问 8 个页面，无 CSP 或接口报错；`team_api_keys.api_key_hash` 显示 `[redacted]`。限速只在本地生产构建上验证（第 21 次错误 token 返回 429）。
- **ClickHouse**：清理旧系统日志表后数据盘占用从 7.2 GiB 降到 119 MiB。
- **未在线上验证**：节点故障时的扩容补偿、数据删除拒绝、密钥轮换重启、告警资源；仅有离线测试或代码检查。

## 周边组件升级验收（eastus2，2026-12-21）

E2B 仍为 Embed v0.32.0（上游没有更新的发布，runtime main `1c804f3d`），本轮只升级周边组件：ClickHouse `26.8.71.3`、Vector `0.64.0`、OTel Collector `0.167.0`（filter 改用 OTTL 条件）、azurerm provider `5.16.0`、kubernetes provider `3.6.0`，以及 Dashboard 的 TypeScript `6.0.3`、`@types/node` 26、shiki `4.6.2`。cert-manager 默认版本升到 `v1.22.0`，但本环境为无域名模式，没有安装 cert-manager。环境：AKS 1.34.12，orch 池 2 × `Standard_D4s_v6`。

- **准备**：集群处于 Stopped，`az aks start` 后所有 Pod 自动恢复。升级前为 ClickHouse 数据盘创建增量快照 `snap-clickhouse-pre-26-8-71`（资源组 `e2b-on-aks`，带必需标签），确认不需要回退后可删除。`build-pool.sh start --hold 60` 启动构建池后再部署，结束后 `release`。
- **部署**：platform 计划只更新 `helm_release.e2b`。ClickHouse 重启期间 otel-collector 连接被拒，重启 4 次后恢复，这是启动顺序造成的；`db-migrator`、`clickhouse-migrator`、`seed`、`base-template` hook 均完成。
- **多节点**：`verify-multinode.py --count 8` 在 5.5 秒内创建 8 个沙箱，两个节点各 4 个，检查全部通过，暂停恢复通过；`--count 4 --force-cross-node` 跨节点恢复（`vmss00000e` → `vmss00000f`）通过。`verify-build-window.py --copy` 构建耗时 21.6 秒，内容一致。
- **日志与指标**：15 分钟内 `sandbox_logs` 有 304 行，`sandbox_metrics_gauge_local` 有 792 行，`team_metrics_gauge_local` 有 12 行。`otel` 库持续写入服务指标和 `sandbox.host.*`，`otel` 库中没有 `e2b.*` 指标，说明过滤语义与升级前一致。
- **Dashboard**：重建镜像并部署。`/api/healthz`、`session`、`nodes`、`sandboxes`、`templates`、`db` 及 Observability 各分区均正常。验收中发现 `/api/metrics/team` 返回 404：团队里第一个沙箱是已暂停的，上游 `/admin/sandboxes/{id}` 对暂停沙箱返回 404，原代码报错后没有回退到模板查找。已改为只用运行中的沙箱查找，失败时回退到模板查找；重新部署后返回 200。

## 依赖升级部署（eastus2，2026-12-21）

部署 `535c928`：ClickHouse 26.8.71.3、Vector 0.64.0、OTel Collector 0.167.0、azurerm 5.16.0、Dashboard 依赖升级。E2B 仍为 Embed v0.32.0。

- **备份**：部署前为 ClickHouse 数据盘创建增量快照 `clickhouse-pre-26-8-71-202612211327`（32 GiB），留作回退。
- **部署**：`deploy.sh all`。infra 只有标签恢复（azurerm 5.16 未带来实际变更）。platform 无变化：chart 0.3.1 已在当天 10:31 发布（revision 27），三个组件已是新版本。Dashboard 镜像 `705b37e0119e` 与 Terraform 计算的代码哈希一致。cert-manager 只在配置域名时安装，本部署不涉及。
- **观测链路**：ClickHouse 最近 10 分钟写入 `otel_metrics_gauge` 9728 行、`otel_metrics_sum` 8924 行，新数据片段持续生成。
- **功能**：Dashboard 9 个接口返回 200 或 204；8 个沙箱 4+4 分布，跨节点恢复通过；`verify-build-window.py --copy` 构建 22.2 秒，内容一致。

## 移除 NAT 改用 LB 出站（eastus2，2026-12-19）

按[切换 AKS 出站](../operations.md#切换-aks-出站)的三步执行。动手前确认：数据库防火墙没有针对 NAT IP 的规则（现有规则为放行全部），`API_SERVER_AUTHORIZED_IP_RANGES` 为空，Dashboard 已经通过私有终结点访问数据库，因此没有任何放行规则依赖旧 IP `<原出口 IP>`。

- **预留**：`EGRESS_MIGRATION=true`，只新增 `pip-e2b-lb-egress`（`<新出口 IP>`）。
- **切流**：`AKS_OUTBOUND_TYPE=loadBalancer`，AKS 原地更新约 2 分 51 秒，解除 system、sandbox 子网的 NAT 关联。`check-egress` 显示配置吻合；两台 orch 和 build 节点访问 `api.ipify.org` 返回 `<新出口 IP>`。8 个沙箱 4+4 分布，跨节点恢复通过；`verify-build-window.py --copy` 构建 21.0 秒，内容一致；沙箱内出口 IP 为 `<新出口 IP>`，访问 PyPI 返回 200。
- **收尾**：`EGRESS_MIGRATION=false`，删除 NAT 网关、其公网 IP 和 Dashboard 子网关联。`check-egress` 显示 Dashboard 改用 Container Apps 动态出口。重新部署 dashboard 后，冷启动访问 `/api/healthz` 用时 47 秒；`session`、`nodes`、`sandboxes`、`templates`、`overview`、`db`、`observability` 均返回 200 或 204。
- **费用**：按现有 HDD、四台 VM 整月运行约 $784.77/月，比切换前少 $32.85。

## 全私网访问（eastus2，2026-12-19）

目标：公司策略随时可能关闭存储账号或数据库的公网访问，本方案不能依赖外部定时任务恢复公网。

- **新增私有终结点**：模板存储账号在部署机 VNet（`STATE_PE_*` 的子网）新增 `pe-e2b-blob-client`，部署机解析 `<storage-account>.blob.core.windows.net` 为 `<部署机 VNet 私有 IP>`。PostgreSQL（`POSTGRES_SERVER_ID`）在 `snet-private-endpoints` 新增 `pe-e2b-postgres`，连接自动批准，`privatelink.postgres.database.azure.com` 中 `<pg-server>` 为 `10.40.9.6`。
- **数据库**：Dashboard 容器和 API Pod 都把 `<pg-server>.postgres.database.azure.com` 解析为 `10.40.9.6`；Dashboard `/api/db` 返回 200，API 启动时连上数据库。`DASHBOARD_POSTGRES_MODE` 改为 `private`。
- **COPY 构建**：15:38:13 把存储账号设为公网关闭、共享密钥关闭，立即运行 `verify-build-window.py --copy`。API 在 15:38:16 签发上传地址（201，表示需要上传），15:38:22 复查时公网仍为关闭；构建耗时 21.3 秒，沙箱中的文件内容一致。15:38:39 订阅内的外部自动化才把公网重新打开。
- **回收竞态**：集群启动后补跑的回收任务读到了旧租约，在 `build-pool.sh start` 写入新租约后仍发起了停池。已改为通过 Kubernetes API 读取租约，并在停池前再读一次。
- **被放弃的构建**：上传阶段返回 503 的两次构建在 `active_template_builds` 中以 `pending` 状态永久留存。回收判断已改为只统计 1 天内 `in_progress`、30 分钟内 `pending` 的构建。
- **复测回收**：08:00 UTC 两条记录超过 30 分钟后执行 `release`，回收任务日志为 `active_template_builds=0`，登录前后两次读租约均已过期，发起停池，约 2 分钟后 `build` 为 `Stopped (Succeeded)`。
- 8 个沙箱 4+4 分布，跨节点恢复通过。

## 构建池自动回收（eastus2，2026-12-19）

上游核对：runtime main `1b9813e9a8`，release `2026.30`，Embed 镜像仍为 `v0.32.0`。以 `BUILD_POOL_AUTO_STOP_MINUTES=15` 定向 apply infra（托管身份、自定义角色、联合凭据，以及其他资源的标签补回；保留现网 `NodeImage` 通道），再 apply platform 部署 CronJob `build-pool-reaper`，每次手动 `kubectl create job --from=cronjob/build-pool-reaper` 触发：

- **租约内**：`build-pool.sh start --hold 30` 后，`active_template_builds=0`、剩余 1779 秒，日志 `keep build pool`。
- **构建中**：`verify-build-window.py --sleep 240` 运行约 75 秒时执行 `release`，`active_template_builds=1`，保留构建池；构建 288.6 秒完成，临时模板可启动且内容一致。
- **空闲且租约过期**：发起 `stop requested for build`，约 150 秒后 `build` 为 `Stopped (Succeeded)`。
- **权限问题**：首轮停池报 `LinkedAuthorizationFailed`。PUT 节点池会校验 `snet-sandbox` 的 `subnets/join/action`，已把该权限加入自定义角色并在子网范围分配。

验收后 `.env` 设为 60 分钟，AKS 已停机。

**2026-12-19 补充（Dashboard 发布与阈值同步）**：

- Dashboard 发布 revision 18（镜像 `404b7ffabef1`），包含 `29df840..HEAD` 的改动，以及扫描评估缓存、长时间范围刷新降频两项修复。`/api/healthz`、`session`、`nodes`、`sandboxes`、`templates`、`overview`、`db`、`observability/options`、`egress-review` 返回 200 或 204，延迟 0.7–2.0 秒；未带令牌访问返回 401。
- 发现：`build` 池先被回收任务停掉、整个集群再停机并启动后，AKS 把该池恢复为“运行中、自动伸缩关闭、0 台”。回收任务再次停池后，`nodepool start` 仍然是 0 台，模板 Pod 等待超时。已修复：`build-pool.sh start` 检测到自动伸缩关闭时，按 `.env` 恢复为 1–1 台，实测约 1 分钟 Pod 就绪。`infra_plan.py` 会在池处于这种状态时拒绝部署 infra。
- infra 补回标签并输出 60 分钟阈值，platform 同步后回收任务日志显示租约剩余 1326 秒，保留构建池。`verify-multinode.py` 8 个沙箱 4+4 分布，跨节点恢复通过。验收后停机。

## 正式沙箱池轮换与 Dashboard 缩零（eastus2，2026-12-18）

本轮迁移正式 `orch` 池和 Dashboard 的伸缩配置。保留 AKS 1.34.12、E2B Embed v0.32.0、`system` D4as_v6、`build` D4ds_v6、共享 NAT 和数据库防火墙。上游核对：runtime `109fc2dbc0`、E2B `75a7d66463`，Python SDK 2.68.0。

- **排空**：两台原 D4ds_v6 分别有一个占位 Pod，7 个模板就绪，`active_template_builds` 为 0。暂停伸缩控制器，给两个原节点设置带维护 owner 的 `standby`；确认沙箱、启动中任务和未完成工作为 0 后，把 API 和占位临时缩到 0，再次检查宿主机无 Firecracker 沙箱。
- **轮换**：Terraform 使用一次性的 `orchtmp`，`orch` 节点池更新耗时 3 分 51 秒。轮换后关闭轮换开关，确认 Terraform 状态中 `temporary_name_for_rotation=null`，实际 VMSS 为 `aks-orch-24976943-vmss`，两台 `Standard_D4s_v6`，自动伸缩范围 2–3。两台节点都通过 KVM 和 NBD 检查，各 3072 个 2 MiB 大页，根分区可用 101 GiB。保留现网 `NodeImage` 通道，未将仓库声明的 `None` 一并发布。
- **验收**：恢复两个占位、一个 API 和一个 `orch-autoscaler`；`uv run scripts/verify-multinode.py --count 8 --timeout 360 --min-nodes 2 --force-cross-node` 在 5.3 秒内创建并验证 8 个 `base` 沙箱，两个新节点各 4 个，命令、文件和 HTTP 端口全部通过。`im0z6nvx40zzi7t69duxy` 在 `…000000` 暂停并在 `…000001` 恢复，标记内容一致，源节点恢复 `ready`。
- **Dashboard**：只调整 `min_replicas`，沿用原 ACR 镜像 `e28557deca21`，未发布工作区的其他应用改动。`e2b-dashboard--0000017` 接收全部流量，实测副本 0 → 1，冷启动访问 `/api/healthz` 返回 200，耗时 51.21 秒；同轮热请求耗时 0.69 秒。`/api/session` 返回 204，节点、沙箱、模板、数据库和观测选项接口均为 200。单次请求耗时仅供评估，不能当作 SLA。
- **独立配置漂移**：Terraform 于 13:25:09 UTC 将运行时存储的公网访问和共享密钥恢复为关闭；13:25:21 UTC，Resource Graph 显示订阅内的自动化再次开启这两项。匿名 Blob 访问仍被禁止，state 存储仍关闭公网和共享密钥。详见[排障记录](../troubleshooting.md#部署阶段)。
- **收尾**：Azure Monitor 记录 13:21–13:25 UTC Dashboard 的每分钟最大副本数均为 0，13:26 UTC 唤醒至 1。停机前两个新节点均无沙箱、启动中任务或未完成工作，7 个模板就绪。停机后复核 AKS 为 `Stopped/Succeeded`，原三个池均为 `Stopped`、VMSS 容量均为 0，节点资源组没有 `orchtmp` 或 `d4stest` 残留。Dashboard 独立按请求伸缩，AKS 停机期间沙箱服务不可用。

## 构建池停启与 D4s_v6 验收（eastus2，2026-12-18）

AKS 1.34.12、E2B API v0.32.0、Python SDK 2.68.0。集群启动后确认两个 orch 均 ready，已有 7 个模板 ready，无活动构建。按[构建池操作](../operations.md#只运行已有模板时暂停构建池)测试。

- `stop --builds-paused` 的只读 Job 检查通过，整个命令约 93 秒。停池后 `template-manager` 期望和就绪数均为 0，集群只剩 1 × D4as_v6 和 2 × D4ds_v6。
- `verify-multinode.py --count 4 --timeout 180`：4 个 `base` 沙箱全部通过命令、文件、HTTP 端口检查，创建及检查用时 4.8 秒，两个 orch 各 2 个。暂停后 Firecracker 进程退出，恢复后标记文件正确。这一次恢复到原节点 `…000007`。
- 另一次并发测试的 5 个沙箱也都恢复在各自原节点。为验证跨节点恢复，随后对测试沙箱 `ivimrkzs51n5fr6uwo8tp` 暂停并确认进程消失，将源节点 `…000008` 临时置为 `standby`，恢复后在 `…000007` 读回原文件，再将源节点恢复为 `ready`。测试期间没有构建节点。
- `bash scripts/build-pool.sh start` 约 120 秒返回，新节点上的 `template-manager` Ready。首次从 `base` 构建耗时 19.3 秒，启动后未找到 `/tmp` 中的构建标记。改写 `/home/user/verified-build` 复测，构建耗时 12.1 秒，成功从新模板启动沙箱并读回标记。两个测试模板均已删除，未替换 `base`。以上是单次观测，不能保证每次冷启动耗时。
- [独立 Terraform 测试池](../../../terraform/d4s-test/README.zh-CN.md)新增 1 台 `Standard_D4s_v6`，创建约 107 秒。Ubuntu 24.04，128 GiB 托管 OS 盘，根分区可用 101 GiB，`/dev/kvm`、`nbd` 检查通过，3072 个 2 MiB 大页。API 发现测试节点和原来两个 `D4ds_v6`。
- `--count 6 --min-nodes 3 --require-node-prefix aks-d4stest- --force-cross-node`：6 个沙箱全部通过，命令、文件、端口检查共 4.4 秒，三台各 2 个。沙箱 `ic5es4jys0zv04sxfw03u` 在 `aks-d4stest-35471880-vmss000000` 暂停，进程退出，源节点临时 `standby`，恢复至 `aks-orch-69130377-vmss000007`，读回 `survived-pause`。验证了 **D4s_v6 → D4ds_v6**，未测反向、D4s_v6 构建及长期高负载。
- **临时池影响**：测试池使用与 orch 相同的角色。11:28:50 UTC 伸缩控制器把占位副本从 2 增到 3；`orch-capacity` Pending 触发原池从 2 扩到 3，11:30:11 占位副本增至 4，当时计算需求仍为 2。额外的 `…000009` 正在初始化时，原验收脚本解析未调度的 Pod 失败，已改为仅检查 Running Pod。上述 6 个沙箱没有调度到额外节点。复测需给原池留出配额和费用余量。

- 收尾：确认所有节点沙箱数及未完成工作为 0，Terraform 删除 `d4stest` 后本地资源列表为空。AKS 及原三个池恢复 `Stopped`，Azure 复核三个 VMSS 的 `sku.capacity` 均为 0。未更换原池机型。

复测时可用 `uv run scripts/verify-multinode.py --count 4 --force-cross-node`。此选项会短暂改变调度状态，仅在没有并行维护、自动排空或其他用户提交任务的隔离窗口使用。若进程被强制终止，检查 `/nodes` 并手动恢复本次测试改变的节点。普通验收不改变节点状态。

恢复构建池后，加载上文 SDK 环境，执行 `uv run scripts/verify-build-window.py`。脚本创建随机命名的临时模板，并用独立沙箱校验文件内容，最后清理沙箱与已构建模板。若构建期间中断，按输出的名称检查有无残留。

## 伸缩控制器升级及出口预演（eastus2，2026-12-18）

- 本轮只对 `platform` 做了实际部署。Terraform 计划为 `helm_release.e2b` 原地更新，唯一的 values 变化是 `chartHash`。服务端渲染与 Helm revision 21 → 22 比对均只涉及 `orch-autoscaler` ConfigMap、同名 Deployment 和 `orch-capacity` Deployment。常规 hooks 成功，ClickHouse 继续使用原 PVC。没有应用 infra 或 Dashboard 变更。
- 11:55:02 UTC，升级前已有的 3 个占位副本在重启时触发常规池从 2 扩到 3。12:00:59 UTC，新版控制器启动，`pool=orch`，业务需求为 0，目标为 2，保留 3 个副本等待安全缩容。`orch-capacity` 的 `nodeSelector` 包含 `agentpool=orch`，滚动升级 `maxSurge=0`。
- **回归与自然缩容**：4 个 `base` 沙箱全部通过，创建和功能检查用时 4.2 秒，`…00c` 上的沙箱恢复到 `…00b`。12:16:02 UTC 控制器将空闲 `…00a` 设为 `standby`；12:16:42 连续两轮确认无负载后交给 AKS，副本从 3 降至 2。12:28:18 Kubernetes 删除事件确认，原池只剩 `…00b` 和 `…00c`，各有一个占位 Pod。全程沿用 15 分钟缩容延迟和 AKS 的 10 分钟空闲阈值。
- 节点删除后，旧 `orchestrator` Pod 曾短暂显示为 `Running/Ready`，第一次检查宿主机进程时 `kubectl exec` 因 Node 已回收而失败。验收脚本现会比对 Node 列表，跳过明确已删除的节点。对仍存在的节点，执行错误仍然会使验收失败。
- **临时池隔离**：12:29 UTC 在两台常规节点基线上创建 `d4stest`。API 共发现 3 台，首次 6 个沙箱在各台均分，创建和功能检查用时 4.6 秒。测试池加入后原池仍为 2 台，两个占位 Pod 都在原池，控制器仍为 `active=2`、`target=2`、`replicas=2`，没有因测试池加入产生新的 `TriggeredScaleUp`。
- **首次往返的中断**：D4s_v6 上完成 475 MiB 写入及读回，恢复到 D4ds_v6 后文件摘要正确，继续完成 476 MiB 写入及读回。第二次暂停前 SDK 覆盖 `/tmp/pause-marker` 报 `permission denied`，尚未执行回程。已将每段校验改为不同的随机文件名，避免重复写入原标记。
- **完整往返通过**：复测 6 个 `base` 沙箱，三台各 2 个，2.9 秒完成创建、命令、文件及 HTTP 检查。沙箱 `iixnmq30bg0trr7j2k36r` 从 `aks-d4stest-20927325-vmss000000` 恢复到 `aks-orch-69130377-vmss00000c`，再恢复到原测试节点。两次都确认暂停时原进程退出、恢复机型正确、标记文件及 SHA-256 一致。各节点恢复为 `ready`，原池占位数仍为 2。

| 写入机型 | 读写时长 | 循环写入并读回 | 写入 + fsync P95 | 恢复后校验机型 |
|---|---:|---:|---:|---|
| `Standard_D4s_v6` | 120.21 秒 | 475 MiB | 2.10 ms | `Standard_D4ds_v6` |
| `Standard_D4ds_v6` | 120.24 秒 | 476 MiB | 1.56 ms | `Standard_D4s_v6` |

这轮是低速持续写入及恢复一致性验证，不能推断长期峰值或并发写入性能。D4s_v6 的模板构建能力仍未验证。

### 真实负载扩容

12:43 UTC 排空 `d4stest` 后用 Terraform 销毁临时池，确认常规池仅有两台。执行 `uv run scripts/verify-multinode.py --expect-scale-up --count 14`，未直接修改 VM 数或占位副本来触发扩容。

| UTC 时间 | 观察结果 |
|---|---|
| 12:43:57–12:44:06 | 14 个 `base` 沙箱全部通过命令、文件和端口检查，用时 9.1 秒；两台各 7 个 |
| 12:44:07 | 控制器记录 `demandGiB=7.0`，单台容量 6 GiB，加 6 GiB 余量，目标 `ceil(13/6)=3`；占位副本从 2 调至 3 |
| 12:44:15 | AKS 记录 `TriggeredScaleUp`，常规 `orch` VMSS 从 2 扩到 3 |
| 12:46:12 | 距开始创建沙箱 134.5 秒，原 14 个沙箱仍在运行，API 确认 `…00d` 就绪 |
| 12:46:26 | 第 15 个沙箱 `iswx2qigo7f35nhycnnxj` 实际落在新节点并通过功能检查，脚本清理测试沙箱 |
| 12:46:47 | 控制器观测到 `demandGiB=0.0`、`target=2`；API 和宿主机确认无运行中的沙箱，无进行中的工作 |

结果：临时池的加入没有误触发常规扩容；在真实需求增加时，新控制器仍能触发 AKS 扩容并提供可用的沙箱容量。

**本轮收尾**：确认全部沙箱退出、未完成工作为零、控制器目标回到 2、三台 orch 的缩容保护均生效。为避免下次启动时遗留的占位副本提前触发付费扩容，停机前手动把 `orch-capacity` 从 3 复位为 2；这一步不计入自然缩容结果。Azure 回查集群 `Stopped/Succeeded`，仅保留 system、orch、build 三个已停止的池，VMSS 容量均为 0。测试池 Terraform 状态为空，节点资源组没有 `d4stest` 残留，原机型及 `userAssignedNATGateway` 出站保持不变。

### 出口预演

- `scripts/deploy.sh check-egress` 只读确认三个业务子网共用原 NAT，公网和内网 LB 各有 1 条负载均衡规则、0 条出站规则。基于保存状态的 `-refresh=false` 预演默认无 Azure 资源增删改，预留 LB 出口仅新增 1 个公网 IP。刷新 Azure 后，默认配置还会将现网 `nodeOsUpgradeChannel=NodeImage` 调回仓库声明的 `None`，维护时需单独核对。LB 迁移方案的 AKS 计划为原地更新；本轮没有执行出站切换，未测 LB 的实际源地址和并发容量。

## 实测结果（eastus2，2026-10-29）

环境：AKS 1.34，orch 池 2 × Standard_D8ds_v6（Ubuntu 24.04，内核 6.8），无域名模式（`<入口 IP>.sslip.io`）。

```
api 发现 2 个 ready 节点：['aks-orch-40234510-vmss000000', 'aks-orch-40234510-vmss000001']
并发创建 8 个沙箱（模板 base）
创建并验证 7 个，失败 1 个，用时 2.0s
  失败：500: Failed to place sandbox: this node cannot map 512 MiB of guest memory: its memory pool is too small ...
  idwupprrrx22mtl6eoxdi → aks-orch-40234510-vmss000000
  ioyegmewcm3570glz8n21 → aks-orch-40234510-vmss000000
  im87ubf5q4k6ue5j1npbx → aks-orch-40234510-vmss000000
  incaf8ccyr6d9287jugg6 → aks-orch-40234510-vmss000001
  i5k0or1d7zdjt4wrqsmx0 → aks-orch-40234510-vmss000001
  i4aog3notrwmysv4u99nv → aks-orch-40234510-vmss000001
  i1vksthduy5otq6i0c2hy → aks-orch-40234510-vmss000000
各节点沙箱数：{'aks-orch-40234510-vmss000000': 4, 'aks-orch-40234510-vmss000001': 3}
暂停 idwupprrrx22mtl6eoxdi（位于 aks-orch-40234510-vmss000000）
暂停后 firecracker 进程已退出
恢复后读取标记文件：'survived-pause'
```

结论：

- **多节点调度成立**：7 个沙箱分布在 2 个节点（4 + 3），每个沙箱的命令、文件、端口访问都通过。
- **暂停/恢复成立**：暂停后 Firecracker 进程退出，恢复后读回了暂停前写入的文件。
- **失败的 1 个**是容量问题，不是调度问题。当时每节点只预留 4 GiB hugepages（约 7 个 512 MiB 沙箱），并且前几轮测试残留的沙箱占用了一部分。之后 node-prep 改为在 kubelet 上报值与宿主机不一致时重启 kubelet。**这项改动尚未在集群上验证**。

## 指标与日志（2026-11-25，上游 runtime main 30723ed / v0.30.0）

开启 otel-collector（`0.165.0`）并重建 orchestrator、template-manager Pod 后：

- ClickHouse `sandbox_metrics_gauge` 每个沙箱约 5 秒一条 `e2b.sandbox.cpu/ram/disk.*`，`team_metrics_gauge` 有 `e2b.team.sandbox.running`。
- `GET /teams/{teamID}/metrics` 返回并发数 3（与实际运行中的 3 个沙箱一致），`/metrics/max?metric=sandbox_start_rate` 为 0.6/s。
- 在一个沙箱里用 `e2b sandbox exec` 跑满 2 个 vCPU、写 300 MB 磁盘、占用 150 MB 内存，`GET /sandboxes/{id}/metrics` 的 CPU 升到 100%，内存和磁盘同步上升；`/v2/sandboxes/{id}/logs?level=warn` 返回 orchestrator 的 `CPU usage threshold exceeded`。
- Dashboard 的 Observability 页面和沙箱详情页显示上述数据，亮色 / 暗色、1400px / 390px 宽度下无溢出。

## Dashboard Observability 改版后复验（2026-11-27，上游 runtime main 86cb503 / v0.30.0）

infra 新增 `snet-dashboard`、platform 新增 ClickHouse 内部负载均衡器与 `otel` 服务指标库之后，重跑 `verify-multinode.py --count 8`：

- api 发现 2 个 ready 节点（`aks-orch-69130377-vmss000000` / `000001`）。
- 8 个沙箱全部创建并通过检查，用时 4.7 秒，两个节点各 4 个。
- 暂停后 Firecracker 进程退出，恢复后读回 `survived-pause`。
- Observability 的 8 个标签页在亮色 / 暗色 1400px 和亮色 390px 下无横向溢出。Services 标签页列出 139 个服务指标（22 组）。Network 标签页因未配置出站规则和 webhook 显示空状态（符合预期）。

## 宿主机侧沙箱磁盘读写（2026-12-04，上游 runtime main 6820fbe / v0.30.0）

首次部署本项目的沙箱指标采集器，并给 otel-collector 打开 OTLP/HTTP :4318 之后：

- 两个 orch 节点（`aks-orch-69130377-vmss000000` / `000001`）各运行一个 Pod，非特权（只有 `SYS_PTRACE`）就能读取 firecracker 进程的 `/proc/<pid>/io` 和 fd，每个 Pod 约 1–2m CPU、1 MiB 内存。只有首次部署时 otel-collector 正在滚动，推送失败了一次，之后没有 `push failed`。
- 新建沙箱后，在沙箱里 `dd` 写入 200 MiB（`conv=fsync`）。`otel.otel_metrics_sum` 中该沙箱的 `sandbox.host.disk.io{direction=write}` 为 210,968,576 B（多出的约 1 MiB 是文件系统元数据和日志），`sandbox.host.disk.operations` 的写次数为 1663，`device=nbd6`，`host.name` 与沙箱所在节点一致。
- Dashboard `GET /api/sandboxes/{id}/disk-io` 返回 `enabled: true`，步长 30 秒，总写入与 ClickHouse 一致；非法 ID 返回 400。
- 暂停后恢复（`POST /sandboxes/{id}/pause` → `/connect`）：出现新的 `execution_id`，`StartTimeUnix` 为新 firecracker 进程的启动时间，计数从 0 开始；Dashboard 接口的 19 个桶中没有负值，总量是两段之和。恢复后在沙箱内读取那个 200 MiB 文件，宿主机侧只增加 8 KiB 读，因为数据来自内存快照中的 guest 页缓存（符合 operations.md 中说明的限制）。

## E2B Embed v0.31.0 升级验收（eastus2，2026-12-07）

上游 `e2b-dev/runtime` 提交 `4b30857`，Python SDK `2.67.1`。升级前在隔离 PostgreSQL 实例恢复备份并演练官方迁移，另为 ClickHouse 数据盘创建快照。上线后 PostgreSQL、ClickHouse 迁移和初始化任务均完成；两个 orchestrator 和一个 template-manager 的宿主机二进制通过上游 SHA-256 校验。

- 两个 `Standard_D4ds_v6` 沙箱节点均为 `ready`。用 `verify-multinode.py --count 8` 并发创建 8 个 `base` 沙箱，节点各承载 4 个；命令、文件读写和端口访问全部通过。暂停后 Firecracker 进程退出，恢复后读回原文件。
- 用新版 template-manager 构建并启动了临时模板，读回构建阶段写入的文件。另将一个 `base` 沙箱暂停，排空源节点后在另一节点恢复，读回暂停前写入的标记。验收资源已清理，`base`、`mining-simulation`、`mining-test` 三个模板仍为 `ready`。

### 沙箱滥用监测验收

以下分别记录[沙箱滥用监测](../abuse-monitoring.md)的挖矿与公网扫描验收。

**双信号展示回归**（2026-12-08，本地生产构建）：用同一沙箱同时命中两类规则的 API 样本验证了 390px 浏览器视图。**Abuse monitoring** 的挖矿与扫描计数各为 1，列表同一行和详情同一区域均保留两个标签；列表中的 **Egress review** 链接指向历史调查入口。

#### 疑似挖矿：早期信号与正常业务对照

短时离线负载用于验证早期告警和证据展示，不用于验证长期 `Review`。

- 用 `mining-test` 离线运行 RandomX，启动约 141 秒后显示 `Suspected mining`，132,000 次哈希正常完成（752.3 H/s）。线上 Dashboard 的列表行和详情告警卡片均显示红色；浏览器还验证了亮色、暗色下采集中为中性色、仅 `Watch` 为琥珀色。
- 用 `xmrig-mining-test` 离线运行 XMRig `v6.27.0`，完成 250,000 次哈希，实测 1,142.2 H/s，结果与上游校验值一致。
- 早期告警窗口缩短到 50 秒后，`xmrig-mining-test` 从启动到首次显示 `Suspected mining` 约 79 秒（此前同模板约 148 秒）；同时启动的空闲 `base` 约 46 秒后显示 `No signal detected`。新版列表、详情卡片和规则说明已在线验证。
- 正常业务对照 `video-processing` 约 130 秒完成任务，输出 180 秒、5,400 帧的 720p H.264 视频（约 54 MiB），CPU 峰值约 86.8%。`actuarial-batch` 约 74 秒完成 1,600 万个年度赔付情景，平均损失、VaR 和尾部期望损失均输出，CPU 峰值 100%，连续 10 个五秒样本达到 90% 以上。两者在任务期间均从 `Collecting telemetry` 转为 `No signal detected`，未观察到疑似挖矿告警。

#### 疑似公网扫描：规则边界与多节点实测

- **隔离回放**（2026-12-08）：在隔离 ClickHouse 回放合成判定，用实际 Dashboard 查询和浏览器核对列表、详情与 `Egress review`。同端口的 32 个不同公网 IP（全部放行）、同公网 IP 的 32 个不同端口（全部阻断）均显示 `Suspected scan`；31 个目标、同一目标重复 1,000 次、分属两桶且每桶不足阈值、仅私网地址和空审计均不高亮。审计表不可用时沙箱列表仍可用，显示 `Audit unavailable`。合成数据未写入生产审计表。
- **线上验收**（2026-12-08 08:59:14 UTC）：私有 `scan-simulation`（`14bhuegaf43fc3kbq1sg`）的两个实例分别为 `vmss000001` 上的 `inbxdas8x8nh76qlub4p5` 和 `vmss000000` 上的 `i37r2bpqzjmyl7enyhfp3`。每个实例对本部署的 NAT 地址 `<原出口 IP>` 产生 32 条真实 `aks-tcp-firewall` 判定，覆盖 32 个不同端口，全部阻断。**Sandboxes** 和 **Egress review** 均返回两个 `Suspected scan`。其余 6 个模板各 2 个实例，均有公网审计并显示 `No scan pattern`。两批证据可在 **Egress review** 选取 08:55–09:00 UTC 核对。

### 出站审计面板（2026-12-08，隔离验证）

用与部署相同的 ClickHouse `26.8.46.6`、本地 Dashboard 生产构建和合成审计行验证。一个团队的两个沙箱连续三个 5 分钟桶各贡献 120/150 次放行，页面标记 `Review`，站点反查得 360/450 次；中间断桶、首末桶不完整的对照未命中。对 32 个地址的同端口尝试、同地址 32 个端口的尝试分别提示复核，私网样本未命中。390px 浏览器下验证了目的地下钻、UTC 时间筛选，以及“有审计但无匹配”和“时段无审计”两种空状态。

### 统一节点采集器（2026-12-08，aks-e2b）

`sandbox-node-collector` 在两个 `orch` 节点各有一个 Pod，`metrics`、`tracer`、`writer` 均就绪。Helm 渲染验证了 `sandboxNodeCollector.metrics.enabled`、`sandboxNodeCollector.egressAudit.enabled` 和 `otelCollector.enabled` 全部 8 种开关组合。

- **资源指标**：09:33 UTC，两个 `base` 测试沙箱分别位于 `vmss000000`（`iqajgf6x22pqydgq2rtfh`）和 `vmss000001`（`iagx6a7yfqy800ne4n1lo`）。ClickHouse 以 `ServiceName='sandbox-node-collector'` 查到两个沙箱各自的磁盘字节、磁盘操作数和网络收发字节，三项均连续采样。
- **出站审计**：两个测试沙箱访问本部署 API 的 `/health`；09:33:27–28 UTC 在 `default.sandbox_egress` 中分别查到对应 Sandbox ID 和节点的最新放行判定。验收后已销毁这两个临时沙箱。
- **线上接口**：Helm revision 14 已部署；Dashboard `e2b-dashboard--0000015` 承接 100% 流量。两个沙箱的 `disk-io`、`network-io` 接口均返回与 ClickHouse 最新采样时间一致的数据点；同一时间段的 `Egress review` 查回两个沙箱对本部署 API 的放行记录。

## E2B Embed v0.32.0 + Envoy Gateway 升级验收（eastus2，2026-12-13）

上游 `e2b-dev/runtime` main `08b89af151`（发布 v0.32.0），orchestrator 和 template-manager 自报 `0.32.0` / `8ac02f8947`，Firecracker `v1.17-0.5.0`，envd `0.10.0`。入口从 ingress-nginx 换成 Envoy Gateway `1.10.1`，仍用原固定公网 IP `<入口 IP>`（无域名模式）。环境：AKS 1.34.12，orch 池 2 × `Standard_D4ds_v6`（Ubuntu 24.04.5，内核 `6.8.0-1073-azure`，每节点 6 GiB hugepages），Redis `Balanced_B0`、高可用关闭。

- **入口兼容性问题**：切换后 SDK 的 `Sandbox.create` 抛 `JSONDecodeError`。原因是 E2B SDK 发送 `lang_version`、`package_version`、`sdk_runtime` 等带下划线的请求头，Envoy Gateway 默认以纯文本 `400 Bad Request` 拒绝（ingress-nginx 是静默丢弃这类请求头）。在 `ClientTrafficPolicy` 中设 `headers.withUnderscoresAction: Allow` 后恢复，见 `charts/e2b/templates/gateway.yaml`。
- **路由与超时**：api `/health` 返回 200；直接访问裸 IP 由 client-proxy 返回 `400 missing header`；不存在的沙箱返回 502 JSON。Envoy 生效配置中 `stream_idle_timeout` 为 3600s，路由超时为 0（不限），WebSocket upgrade 已开启。证书模式（HTTPS 监听、HTTP→HTTPS 跳转）的渲染结果通过 server-side dry-run 校验。
- **多节点**：api 发现 2 个 `ready` 节点。`verify-multinode.py --count 8` 在 4.5 秒内并发创建 8 个 `base` 沙箱，`vmss000002`、`vmss000003` 各 4 个，命令、文件读写和端口访问全部通过。暂停后 Firecracker 进程退出，恢复后读回 `survived-pause`。
- **排空**：把 `vmss000002` 设为 `draining` 后新建 4 个沙箱，全部落在 `vmss000003`；验收后两个节点都恢复为 `ready`。
- **Dashboard Quickstart**：从 `dashboard/src/lib/examples.ts` 生成 curl、CLI、Python、JavaScript 四个标签页的示例并逐一执行，全部通过（`@e2b/cli` 2.26.1，`e2b` SDK 2.67.1，Node 22；CLI 跳过交互式的 `sandbox connect`）。
- **出站审计**：`verify-egress-audit.py` 通过。沙箱 `icno38uip0uapnc5ul1yn` 经 HTTPS 访问 Dashboard 返回 200；`8.8.8.8:53/UDP` 放行、Dashboard IP 的 `443/UDP` 阻断，两条判定均可在 Dashboard 的 **Egress review** 查到。
- **`--count 16` 未通过**：创建 9 个后其余 7 个返回 429。这是团队并发上限（`public.default_limits.concurrent_sandboxes = 10`，当时另有 1 个审计沙箱在运行），不是节点容量问题。已创建的 9 个仍分布在两个节点（4 + 5），暂停和恢复正常。提高上限的方法见[团队并发上限](../operations.md#团队并发上限)。

## 团队并发上限 24 验收（eastus2，2026-12-16）

- **版本**：E2B Embed v0.32.0（上游 runtime `main` 最新发布未变），Envoy Gateway 1.10.1，AKS 1.34.12，2 × `Standard_D4ds_v6` 沙箱节点（hugepages 3072 页 = 6 GiB/节点）。
- **配置**：`.env` 新增 `TEAM_CONCURRENT_SANDBOXES="24"`。`scripts/deploy.sh platform` 后 `team-limits` hook 执行成功（Helm rev 19），日志为两条 `UPDATE 0`：数据库在集群停机期间已用同样的 SQL 从部署机改为 24。改动前 `default_limits.concurrent_sandboxes = 10`、`system@e2b.dev` 在 `project_limits` 中的覆盖值为 20；改动后两个团队的生效值均为 24。
- **集群**：验收前集群处于 Stopped（2026-12-13 16:08 UTC 被订阅内的自动化停止），`az aks start` 用时约 6 分钟，节点重建为 `vmss000004`、`vmss000005`，所有 Pod 自动恢复。
- **多节点**：`verify-multinode.py --count 16` 在 7.2 秒内并发创建 16 个 `base` 沙箱，失败 0 个，两个节点各 8 个，命令、文件读写和端口访问全部通过；未再出现 429。暂停后 Firecracker 进程退出，恢复后读回 `survived-pause`。结束后 16 个沙箱全部销毁。

## 沙箱节点自动伸缩验收（eastus2，2026-12-16）

- **版本与配置**：E2B Embed v0.32.0，AKS 1.34.12，orch 池 `Standard_D4ds_v6` 2–3 台（6 GiB hugepages/节点）。`orch-autoscaler` 默认参数：余量 6 GiB、缩容等待 15 分钟、排空超时 75 分钟；infra 的 `scale_down_unneeded` 由 30m 改为 10m。
- **扩容 2 → 3**：08:05:21 UTC `verify-multinode.py --count 14 --keep` 在 4.0 秒内创建 14 个沙箱（每节点 7 个）。08:05:42 控制器算出需求 7.0 GiB、目标 3 个节点，`orch-capacity` 调到 3 副本；cluster-autoscaler 立即 `TriggeredScaleUp`。08:06:24 新节点 `vmss000006` 注册，08:07:02 Ready（node-prep 重启了 kubelet），08:07:28 api 发现其为 `ready`。**从触发到可接收沙箱约 1 分 46 秒**。随后 `--count 4` 的 4 个沙箱全部落在新节点（最空的节点）。
- **缩容 3 → 2**：08:08:56 把每节点沙箱减为 1 个。08:24:05（需求低于 3 节点满 15 分钟）控制器选中 `vmss000004`，E2B 状态变为 `standby`（owner `orch-autoscaler`），节点注解 `draining`。
  - 控制器重启后（08:24:56）从节点注解读出 `draining=1`，继续处理。
  - 08:25:41 新建 6 个沙箱，api 只发现 2 个 ready 节点，6 个全部落在 `vmss000005`/`vmss000006`；`vmss000004` 上原有的沙箱继续运行。
  - 08:26:07 删除 `vmss000004` 上最后一个沙箱，08:26:36 控制器连续两次看到节点为空，去掉缩容保护、cordon，占位副本降为 2，注解改为 `removing`。
  - 08:41:20 cluster-autoscaler 以 `ScaleDownEmpty` 删除 `vmss000004`（下文的重新部署让 node-prep 在约 08:29 重新加过一次保护注解，10 分钟空闲计时随之重算），orch 池回到 2 个节点，api 随后不再列出该节点。从开始缩容到节点删除约 17 分钟，期间没有沙箱被中断。
  - 未在集群上演练「需求回升时收回 draining/removing 节点」和「排空超时撤销」，这两条路径由离线模拟覆盖。
- **发现并修复的问题**：集群 06:32 启动时重建的 `vmss000004`、`vmss000005` 上，node-prep 设置 `scale-down-disabled` 的 PATCH 失败且没有重试，两个节点都没有这个注解（期间靠占位 Pod 的 `safe-to-evict: "false"` 保护）。已改为 node-prep 重试，并由控制器每轮为 active/draining 节点补上、为 removing 节点去掉；重新部署后 node-prep 在 `vmss000004` 上重新加的注解被控制器在下一轮去掉。
