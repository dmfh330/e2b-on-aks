# 可选运维功能

[English](../advanced.md) | **简体中文**

Chart 0.4.0 提供一组可选功能。原有部署默认继续使用共享令牌、现有节点池配置，不启用业务告警 Webhook。新功能经过本地测试，投入生产前仍须完成 [Azure 验收](release.md)。请先检查[成本](cost.md)，备份部署文件，每次变更一个功能。示例中只需将适用的配置项复制到 `.env`。

## Microsoft Entra 登录

按 [Entra 示例](../../examples/entra.env.example)在 AKS 所属租户配置。部署身份需要有权创建和管理应用注册、企业应用、联合凭据，并向用户或组分配应用角色。仅有订阅 Owner 不会自动获得这些目录权限。请与目录管理员核对[微软角色分配说明](https://learn.microsoft.com/entra/identity-platform/howto-add-app-roles-in-apps)以及组分配和条件访问需要的许可证。

```bash
DASHBOARD_AUTH_MODE="entra"
DASHBOARD_TOKEN=""
DASHBOARD_ENTRA_ROLES='{"<用户或组的对象ID>":"Administrator","<另一个对象ID>":"Viewer"}'
```

只在私有 `.env` 中填写真实对象 ID，至少指定一个 `Administrator`。执行 `scripts/deploy.sh check`，再执行 `scripts/deploy.sh dashboard`。Terraform 创建仅允许已分配用户登录的单租户应用。Web 回调为 `https://<dashboard-fqdn>/auth/callback`。Container Apps 用户分配托管身份通过[联合凭据](https://learn.microsoft.com/entra/workload-id/workload-identity-federation-config-app-trust-managed-identity)完成客户端认证，无需目录应用密码。使用生成的 HTTPS 地址登录。该流程依赖 Azure 上的托管身份，本地开发使用令牌模式。

| 角色 | 权限 |
|---|---|
| Viewer | 查看运维页面、沙箱元数据、指标、日志、事件和 Azure 资源清单。只分配给有权查看这些数据的人员。 |
| Operator | Viewer 权限，另可暂停沙箱和修改节点状态。有持有者的 standby 需先由其持有者解除。 |
| Administrator | Operator 权限，另可终止沙箱、访问已启用的 Database 和提交可选的构建窗口请求。 |

同时分配多个角色时取最高权限。服务端校验授权码、PKCE、state、nonce、签名、签发方、租户、受众与角色。会话 Cookie 设置 `Secure`、`HttpOnly` 和 `SameSite=Lax`，最长 30 分钟且不超过 ID 令牌有效期。写操作校验请求来源。**Sign out** 清除本地会话。组成员变更可能到下次登录时才生效；修改 Terraform 角色映射并部署会轮换会话密钥。写操作审计包含角色、用户的匿名化标识、路径与结果。请限制 Log Analytics 工作区的访问范围。

回退前先释放 Dashboard 的构建租约并关闭构建控制。设置 `DASHBOARD_AUTH_MODE=token`，清空 `DASHBOARD_ENTRA_ROLES`，在交互终端单独执行 `dashboard`。核对影响后再输入资源组名确认：Terraform 会删除该方案管理的 Entra 注册及角色分配，恢复共享凭据。完成销毁前保留目录管理权限。

## 构建窗口

前提：Entra 登录，`BUILD_POOL_AUTO_STOP_MINUTES` 至少 15，Container Apps 可访问 AKS API。若限制了 API Server 来源，需包含已核实的 Dashboard 出站地址。Dashboard 需要固定出口时保留 NAT。`AKS_OUTBOUND_TYPE=loadBalancer` 只覆盖 AKS。

1. 先开启并核实[构建池自动回收](operations.md#构建池自动回收)。必要时先用 CLI 开启升级窗口。设 `DASHBOARD_BUILD_CONTROL=true`，按 `infra`、`platform`、`dashboard` 顺序部署。回收器从 infra 读取构建池上下限。角色授权可能延迟数分钟生效。
2. 控制台身份仅在 `e2b-build-control` 命名空间内拥有 ConfigMap 读写权限。该命名空间仅供 `build-request` 和 `build-report` 使用。Dashboard 不获得 Azure 节点池写权限。已有集群内 `build-pool-reaper` 仅操作 `build` 用户池。
3. 打开 **Azure Resources → Build window**，等回收器首次上报。Administrator 可申请 **15、30、60、120 或 240 分钟**，或点击 **Release**。启动节点会产生 Azure 费用。窗口从提交时开始计时，包含回收器下一轮五分钟检查和预配耗时。提交构建前仍需等 `template-manager` 就绪且 API 完成发现。申请成功只表示租约已更新。
4. 报告超过 12 分钟未刷新时禁止申请。超过 15 分钟仍未处理的启动请求不能唤醒已停节点池。长时间停机后请重新申请。版本冲突时先刷新。若 AKS 显示节点池运行中、自动伸缩关闭且节点数为零，回收器可按配置恢复自动伸缩。它不会启动整个集群。
5. **Release** 清除 Dashboard 窗口。CLI 租约独立生效。两份租约都到期且无活动构建时才会自动停池。请在有效租约内提交构建，数据库检查不能预留未来的任务。关闭功能前先释放窗口并确认没有活动构建，关闭控制后先部署 `dashboard` 再部署 `platform`。移除控制命名空间会丢弃其中的采样数据。

节点小时仅累计同一 UTC 月、同一机型下间隔不超过十分钟的连续观测，跳过缺失时段。计算费用仅对 `eastus2` 的 D4ds_v6 和 D4s_v6 按 2026 年 12 月快照估算。实际费用请查 Azure Cost Management。

![Azure Resources 的构建窗口，使用模拟数据](/screens/build-window.png)

## 业务告警 Webhook

将 `OPS_ALERT_WEBHOOK_URL` 设为自己管理的 HTTPS JSON POST 接收地址，再部署 `platform`。接收端应直接返回 2xx。地址保存在 Kubernetes Secret 和敏感 Terraform state 中，不能贴在 issue 里。开启该选项会修改 ClickHouse 用户配置，可能重启 ClickHouse，请安排维护时间。清空该配置并重新部署 `platform` 可关闭。

`ops-monitor` 每五分钟读取 `/nodes`、伸缩控制器心跳和 ClickHouse。只读账号仅新增 `system.disks` 的 `name`、`total_space` 和 `free_space` 列权限。首次检查、告警集合变化、持续异常每小时及恢复时发送通知，发送失败后下一轮重试。消息包含 Unix 时间戳、`healthy` 或 `firing`、信号名称和聚合测量值，不含用户、沙箱及节点标识。

| 信号 | 条件 |
|---|---|
| 节点与内存 | 就绪节点少于 2 台，或没有就绪节点的估算可用内存达到 512 MiB |
| 伸缩控制器 | 启用时，最后一次成功处理后的心跳超过 180 秒 |
| ClickHouse | 默认盘已用比例 ≥ 80% 或磁盘查询失败 |
| 创建、暂停、恢复与连接 | 按操作统计，最近十分钟内 HTTP 5xx 比例 ≥ 5%。连接计入恢复。流量稀少时单次失败也会触发。 |
| 创建延迟 | 至少 20 次创建，P95 所在直方图区间上界超过 5,000 毫秒或落在无上界的区间 |
| 模板构建 | 构建结果计数器增量中出现用户错误或内部错误 |
| 采集 | 节点或服务指标查询失败，或缺少近期 OTel gauge 样本 |

服务指标检查依赖 OTel。没有流量时不判断延迟与错误率，累计计数器至少需要两个样本。升级 E2B 后核对路由标签和单位。HTTP 操作统计可能包含重试。正式依赖告警前，先用专用接收端测试投递，核对 CronJob 日志并验证一次恢复。集群被停止或接收端不可达时，监测任务无法发送通知，请保留 [Azure Monitor 告警](operations.md#告警)和独立的投递监测。

## 可用区与维护

[多可用区示例](../../examples/multi-zone.env.example)仅用于**新集群**，三个节点池均选择 1、2、3 区。最低七台（28 vCPU）、最高九台（36 vCPU），另需升级余量。核对各机型系列在三个区的可用性、DNS、配额、SNAT 端口和实际库存。脚本会拒绝修改已有池的可用区。AKS 尽力分散节点，请使用 `--min-zones` 和 `kubectl get nodes -L topology.kubernetes.io/zone` 确认实际分布。

在已授权的隔离环境演练：停接请求与构建，暂停测试沙箱，等待在途工作完成，并按[节点维护](operations.md)操作。变更前运行 `--check-drained`，恢复接单后执行 `--check-idle`，然后验证跨节点恢复和新模板构建。可由运维人员暂时停止某个区的主机接单，记录剩余容量，再恢复原状态。请勿删除承载任务的 VM。此演练检查调度；真实可用区故障、PostgreSQL 恢复和 ClickHouse 磁盘还原需要分别验证。构建池和 ClickHouse 仍为单副本，LRS 盘可能绑定某个区。见[备份与恢复](backup.md)。
