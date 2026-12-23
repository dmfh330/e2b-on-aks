# 临时 D4s_v6 验收池

[English](README.md) | **简体中文**

只适用于仍在使用 `D4ds_v6` 的原沙箱池，在已授权的隔离验收窗口验证迁移至 `D4s_v6`，不参与 `deploy.sh`。**已经切换到 D4s_v6 的集群不要重复创建同机型测试池**，应改用 `--force-cross-node` 做同机型多节点验收。测试时在现有 AKS 上新增一台 `d4stest`，沿用沙箱子网、污点和角色。加入后会接收正常沙箱请求；仅在无其他用户提交任务时运行。额外产生 VM 和系统盘费用。保持同一工作目录和本地状态，确认删除前不要清理状态文件。

从仓库根目录执行，确保 Azure CLI 已选中 `.env` 的订阅。旧控制器会把测试池计入容量，曾触发原池从 2 扩至 3。新版通过 `agentpool=orch` 排除测试池；测试前检查 `orch-capacity` 的 nodeSelector 和控制器 `AGENT_POOL` 均指向 `orch`。记录测试前后原池节点数、占位副本数和 `TriggeredScaleUp` 事件。低负载时新增测试池不应增加原池副本；若仍在运行旧版，需预留额外配额和费用。

```bash
source .env
export TF_VAR_subscription_id="$AZURE_SUBSCRIPTION_ID" TF_VAR_resource_group_name="$RESOURCE_GROUP" TF_VAR_name="$NAME_PREFIX"
terraform -chdir=terraform/d4s-test init
terraform -chdir=terraform/d4s-test plan
# 只应新增一个池
terraform -chdir=terraform/d4s-test apply
kubectl get nodes -l agentpool=d4stest -o wide
kubectl -n e2b get pod -l app.kubernetes.io/name=orchestrator -o wide
```

按[验收步骤](../../docs/verification.md)设置 SDK 环境。确认测试节点通过预检，API 可见后执行：

```bash
uv run scripts/verify-multinode.py --count 6 --min-nodes 3 --require-node-prefix aks-d4stest- --d4s-round-trip --io-seconds 120
```

须先确认没有其他运行中沙箱。脚本按 Kubernetes 的 `node.kubernetes.io/instance-type` 校验机型。选中测试节点上的沙箱，在两种机型上分别持续写入、`fsync`、读回，往返 D4s_v6 → D4ds_v6 → D4s_v6，逐次核对落点和 SHA-256。每次只在恢复请求期间把非目标机型的就绪节点临时设为 `standby`。**回程时通常只剩测试节点可接收新任务**，禁止在有业务流量的集群上运行。若被强制终止，查看 `/nodes` 的 `statusOwner`，用日志中对应的 `verify-…` owner 恢复本次操作的节点，不要强制覆盖他人维护状态。

结束后按[节点维护](../../docs/zh/operations.md#节点维护排空一个沙箱节点)排空测试节点，确认无沙箱、无进行中的工作后清理。不要删除现有 `orch` 池。

```bash
terraform -chdir=terraform/d4s-test destroy
az aks nodepool list --subscription "$AZURE_SUBSCRIPTION_ID" -g "$RESOURCE_GROUP" --cluster-name "aks-$NAME_PREFIX" --query '[].name'
```
