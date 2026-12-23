# E2B BYOC on Azure：项目说明

## 这个目录的来历

用户从 E2B BYOC 控制台复制了为当前 Azure 订阅生成的 [main.tf](./main.tf)，先在本地用 Terraform 完成 bootstrap，再从 E2B 控制台发起部署。项目目标是拆解这套 Azure 架构，持续维护中文文档 [E2B-BYOC-Azure.md](./E2B-BYOC-Azure.md)。

- **本地 Terraform**：管理三个资源组、执行身份 `executor`、Google 联合身份、状态存储、授权、Lighthouse 和订阅注册。`terraform.tfstate` 是本地引导状态；`bootstrap.tfplan` 是历史计划。保留本地状态直至完整拆除已获确认。
- **E2B 控制台**：后续部署使用 `executor`，有独立的 Azure Blob 状态后端 `e2b<id>/tfstate`。本地配置没有 AKS、ACR、Redis、运行时存储和加密设施的完整声明。不要用本地状态推断整套部署的资源数量。
- **Azure / Kubernetes 控制器**：AKS 管理节点资源组，集群内还有 Argo CD、节点自动预配和存储控制器。直接修改下游对象可能与上游配置冲突。

## 盘点范围与方法

1. 用户使用已登录的 `az` CLI。每次先用 `az account show` 对照 `main.tf` 中的订阅与租户；不一致时停止并说明，避免切换账号或查错订阅。
2. 从整个订阅的 `az group list`、`az resource list` 开始，资源组名按大小写不敏感比较。部署位于 `westus2`，主组和 AKS 均名为 `e2b-<id>`，另有 `-bootstrap`、`-encryption` 组。用 AKS `nodeResourceGroup` 获取托管组，兼顾全局 DNS 和订阅级对象。
3. 用户自建 `proxy` VM 及其同组配套资源单列排除；E2B 的 `client-proxy` 必须保留。其余资源均纳入调查；区域共享资源如 Network Watcher 另列。用部署标签、资源引用、`managedBy` 和 Activity Log 交叉确认归属，不能只按名称或某一种标签过滤。
4. 统计口径以 `az resource list` 返回的资源 ID 去重。另查子配置、联合身份、RBAC、Lighthouse 和服务状态。区分节点池配置数、VMSS 实例数与独立 VM。每次更新注明 UTC 时间，分开写当次实测、停机前记录和推断，保留恢复基线。

## 操作边界

- 架构盘点默认只读。未经明确要求，不启停服务、不更改权限、不执行集群命令、不修改 Terraform 或云资源。此项目的 provider 可能在 `terraform plan` 时注册 Azure 资源提供程序，盘点不要运行 plan、apply 或 destroy。
- 只用管理面元数据。不要输出或提交状态文件、计划、密钥、令牌、连接串、kubeconfig、Kubernetes Secret 或原始日志。需要核对本地状态时仅提取资源类型、计数等必要字段。
- 上次核验（2026-12-17 UTC）AKS 已停止，NAP 为 `Manual`，Redis 仍运行。不要为核验历史应用而启动集群。先重新查询，再判断当前状态和费用影响。
