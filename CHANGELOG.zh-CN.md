# 变更记录

[English](CHANGELOG.md) | **简体中文**

## 尚未发布

社区参考方案的候选版本变更。见[验收状态](docs/zh/release.md)。

- 沿用上游正式发布的 E2B Embed v0.32.0 和 envd v0.10.0。本地 Helm chart 更新到 0.4.0，验收脚本 Python SDK 更新到 2.68.1。
- 增加可选的 [Entra 登录、限时构建窗口、业务告警和新集群可用区选择](docs/zh/advanced.md)。四项默认关闭，待云上验收。
- 增加维护前只读检查、脱敏性能汇总和手动触发的候选包工作流。工作流验证和打包指定提交，不对外发布。
- 节点恢复接单前先恢复缩容保护。中断后重试，在交接前核对 standby 持有者和全部工作计数。
- 部署失败返回真实错误码。按新增 vCPU 核对配额，支持自定义 Service CIDR，读取 state 或任一阶段失败时停止销毁。
- 部署前检查改为通过 Azure Resource Manager 查询区域。Azure CLI 2.94.1 不接受 `az account list-locations --subscription`，曾导致所有区域被误报为不可用。区域、资源提供程序或资源组查询失败时，检查现在会停止并显示 CLI 原始报错。
- 支持在已有集群上修改 `BUILD_POOL_VM_SIZE`。此前缺少临时池名，AzureRM 会拒绝该变更。见[构建池轮换](docs/zh/operations.md#轮换-orch-机型)。
- 常规 Terraform 和 CLI 输出隐藏凭据。主动查看方法见[密钥轮换](docs/zh/operations.md#密钥轮换)。注入 Dashboard 的密钥变更会触发新的 Container Apps 修订。
- Overview 显示沙箱内存余量估算、节点可用情况及近期活动。保护由其他操作者或控制器持有的 standby 状态。
- 多副本 Vector 优先分散到不同系统节点，主动驱逐时保护一个可用副本。文档站仅在需要时加载图表渲染器。
- 增加配置示例、模拟数据截图、TLS 渲染检查、Dashboard 生产构建和发布验收清单。默认预算按 `.env.example` 创建的两个终结点估算，五个终结点的场景使用 `--private-access`。
- `scripts/check.sh` 和 CI 使用 ShellCheck 检查 Shell 脚本，并用 gitleaks 扫描 Git 历史和当前文件中的密钥。

**升级：**备份部署文件，确认构建池就绪，检查 `scripts/deploy.sh infra-plan`，再依次执行 `infra`、`platform` 和 `dashboard`。核对固定 Service IP 并验证 Dashboard 新修订。已有 AKS 集群按[独立升级流程](docs/zh/operations.md#aks-与节点镜像)操作。迁移前阅读[恢复指南](docs/zh/backup.md)。
