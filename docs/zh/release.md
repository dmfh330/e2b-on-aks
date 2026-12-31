# 发布准备

[English](../release.md) | **简体中文**

这是一个社区参考方案。默认四节点配置优先控制成本，存在单点故障。承载生产负载前，请评估[生产参考配置](deployment.md)并演练恢复。

## 兼容性和验证依据

核对日期：2026-12-25。仓库中指定的版本代表部署目标，最后一列列出 [eastus2 实测](reports/multinode-eastus2.md)已记录的验证范围。

| 组件 | 当前目标 | 已有验证记录 |
|---|---|---|
| AKS / 宿主机 | 1.37、Ubuntu 24.04、Linux amd64 | 已有集群 1.34.12，待验证 1.37 全新安装 |
| 沙箱 / 构建机型 | 2–3 × D4s_v6 / D4ds_v6 | D4s_v6 沙箱分布、D4ds_v6 构建和跨机型恢复 |
| E2B Embed / envd | v0.32.0 / v0.10.0 | v0.32.0；12 月 23 日 8 个沙箱按 4+4 分布并强制跨节点恢复 |
| 本地 Helm chart | 0.4.0 | 线上历史版本为 0.3.1。恢复逻辑、[可选功能](advanced.md)和可用区选择目前仅通过本地测试。 |
| Python SDK | 2.68.1 | 12 月 18 日报告使用 2.68.0 |
| JavaScript SDK / CLI | 2.68.0 / 2.26.2 | 12 月 13 日使用 2.67.1 / 2.26.1 |
| 入口 | Envoy Gateway 1.10.1，可选 cert-manager v1.22.0 | 已验证 HTTP，待实测当前组合的通配符证书签发 |

修改 `KUBERNETES_VERSION` 不会升级已有集群。请按 [AKS 升级流程](operations.md#aks-与节点镜像)操作。创建新集群前核对 [AKS 支持周期](https://learn.microsoft.com/azure/aks/supported-kubernetes-versions)及区域可用版本。

## 新版本验收

云上步骤仅限已授权、预算获批的隔离环境，准备全新数据库和可委派的测试域名。请在[脱敏报告](reports/README.md)中记录提交、版本、区域、耗时、失败情况和清理结果。完成对应实测后再勾选。

- [ ] 在干净检出中运行 `REQUIRE_BUILD_TOOLS=1 scripts/check.sh`，用锁定依赖构建文档。审核公开文件清单和再分发许可。
- [ ] 从空资源组开始执行[快速开始](quickstart.md)。验证 bootstrap、三个节点池、首次迁移、`base`、`check-egress`、证书就绪和 API 的 HTTPS 请求。
- [ ] 运行 Python 示例和 Dashboard **Quickstart** 中的 JavaScript 与 CLI 示例。验证命令、文件访问并清理测试沙箱。
- [ ] 按[多节点验收](verification.md)准备，在维护窗口执行 `uv run scripts/verify-multinode.py --count 8 --force-cross-node`，在另一节点读取标记文件。
- [ ] 从两个空闲节点开始[扩容验收](verification.md#可选迁移与伸缩验收)，确认第三个节点接单。等待自然缩容，确认剩余两台均就绪并受保护。
- [ ] 演练[构建池停启](operations.md#只运行已有模板时暂停构建池)。停池时验证已有模板，恢复后运行 `uv run scripts/verify-build-window.py --copy`。
- [ ] 重跑 `infra-plan` 和部署，检查意外替换；轮换 Dashboard 令牌，验证新修订及访问。演练[恢复流程](backup.md)。
- [ ] 在单独启用可选功能的隔离环境，用不同 Entra 角色登录，测试一次限时构建与释放、双租约和自动停池，确认异常与恢复通知送达，记录实际可用区分布。
- [ ] 在临时环境执行[销毁](operations.md#销毁)，确认只保留预期资源并核查后续费用。外部数据库由其所有者另行清理。

验收结果经审核后再创建版本标签和 GitHub Release，附实测报告、实际支持的组合、升级和回退说明、已知限制。项目发布版本、Chart 和上游 Embed 分别维护版本号。

## 候选发布包

选定审核后的提交，在 **Actions → Release candidate → Run workflow** 运行只读工作流。它会执行测试，按 Kubernetes、Envoy Gateway 和 cert-manager 的资源定义校验默认及扩展配置，构建文档站，上传源码、Helm 包和 `SHA256SUMS`，保留 14 天。工作流不部署 Azure 资源，也不发布正式版本。干净检出可在本地运行 `python3 scripts/package-release.py --output dist`。私下预览工作区改动时使用 `--preview` 和空输出目录，检查所有打包文件。下载后在制品目录执行 `sha256sum -c SHA256SUMS`。

## 路线图

1. 在代表性负载下演练 OS 维护、故障节点补偿、数据库恢复和可用区故障，测量创建与恢复的延迟分布及失败率。
2. 与目录管理员共同验证 Entra 联合身份和账号生命周期，审核审计保留期及构建命名空间权限。
3. 根据实测负载校准业务告警阈值，对比构建费用估算与实际计费节点小时，验证维护期间的告警投递。
