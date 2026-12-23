# 备份、恢复与换机器接管

[English](../backup.md) | **简体中文**

## 数据在哪里

| 数据 | 位置 | 现有保护 | 丢失后果 |
|---|---|---|---|
| 模板、暂停沙箱的快照 | 运行时存储账号的 `templates` 容器 | Blob 与容器软删除各 7 天；部署脚本拒绝重建账号和容器 | 模板和已暂停沙箱无法使用 |
| 构建缓存 | `build-cache` 容器 | 30 天过期，可再生 | 下次构建变慢 |
| 团队、模板与快照记录 | 自备 PostgreSQL | 由你管理 | 平台不可用 |
| 指标、日志、事件、出站审计 | ClickHouse 数据盘 `data-clickhouse-0` | **无**，按保留期自动过期 | 历史观测数据丢失，不影响沙箱 |
| Terraform state（infra、platform、dashboard） | state 存储账号的 `tfstate` 容器 | 版本控制，软删除 14 天 | Terraform 无法接管现有资源 |
| bootstrap state、`backend.hcl`、`.env` | 部署机本地（不进 git） | **无**，需自行备份 | 见「换机器接管」 |
| 沙箱访问令牌种子、各组件密码 | platform state 与 `e2b-secrets` | 随 state | 已签发的令牌失效 |

Redis 只保存运行态，不需要备份。

## 换机器接管

`.env`、`terraform/backend.hcl` 和 `terraform/bootstrap/terraform.tfstate` 含密钥或部署标识，不提交到 git。部署后把这三个文件存到受控的安全位置（如密码管理器或 Key Vault）。新机器上：

1. 安装 [deployment.md](deployment.md) 列出的工具，克隆仓库，把三个备份文件放回原路径，`az login`。
2. state 账号关闭了公网访问时（设置了 `STATE_PE_*`），新机器必须在同一 VNet 内，或能经该 VNet 访问私有终结点。
3. `scripts/deploy.sh check`，通过后 `scripts/deploy.sh infra-plan` 确认没有意外变更。
4. `az aks get-credentials -g <资源组> -n aks-<NAME_PREFIX> && kubelogin convert-kubeconfig -l azurecli`。
5. 当前登录身份与原部署者不同时，`infra`、`bootstrap` 计划会把部署者的角色分配换成新身份，执行前先确认。

重新执行过 `bootstrap` 后，记得更新备份的 state 文件。

## 恢复误删的模板或快照

需要在能访问存储私有终结点的机器上执行，7 天内有效。

```bash
ACCOUNT=$(terraform -chdir=terraform/infra output -raw storage_account_name)

# 整个容器被删除：找到版本号后恢复
az storage container list --account-name "$ACCOUNT" --auth-mode login --include-deleted \
  --query "[?deleted].{name:name,version:version}" -o table
az storage container restore --account-name "$ACCOUNT" --auth-mode login --name templates --deleted-version <版本号>

# 个别 Blob 被删除
az storage blob list --account-name "$ACCOUNT" -c templates --auth-mode login --include d \
  --query "[?deleted].name" -o tsv
az storage blob undelete --account-name "$ACCOUNT" -c templates --auth-mode login --name <Blob 名>
```

超过 7 天或账号本身被删除时无法用上述方式恢复。需要更长保护期时调大 `terraform/infra/storage.tf` 中的天数（删除的数据在保留期内照常计费）。

## 恢复 Terraform state

state 账号开启了版本控制：

```bash
SA=$(sed -n 's/^storage_account_name *= *"\(.*\)"/\1/p' terraform/backend.hcl)
az storage blob list --account-name "$SA" -c tfstate --auth-mode login --include v \
  --prefix infra.tfstate --query "[].{version:versionId,time:properties.lastModified}" -o table
az storage blob download --account-name "$SA" -c tfstate --auth-mode login -n infra.tfstate \
  --version-id <版本号> -f /tmp/infra.tfstate
```

确认内容正确后，在对应模块目录用 `terraform state push` 写回。写回会覆盖当前 state，先停止其他 Terraform 操作。

## 涉及数据库迁移的升级

E2B 的迁移不保证可回退。升级前：

1. 停止接收新任务，排空沙箱。
2. 记下 UTC 时间，作为恢复点。Azure Database for PostgreSQL Flexible Server 用[时间点恢复](https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-backup-restore)还原到**新的**服务器，再把 `PG_CONNECTION` 指过去。
3. 需要保留观测数据时给 ClickHouse 盘做快照（带上本项目标签）：

   ```bash
   DISK=$(kubectl get pv "$(kubectl -n e2b get pvc data-clickhouse-0 -o jsonpath='{.spec.volumeName}')" \
     -o jsonpath='{.spec.csi.volumeHandle}')
   az snapshot create -g <资源组> -n clickhouse-$(date +%Y%m%d) --source "$DISK" \
     --tags $(terraform -chdir=terraform/infra output -json tags | jq -r 'to_entries[] | "\(.key)=\(.value)"')
   ```

PostgreSQL 与 Blob 没有统一的恢复点：数据库回退后，回退点之后创建的模板和快照记录会消失（Blob 中的文件成为孤儿）；回退点之后删除的记录会重新出现，但文件超过 7 天已无法找回。恢复后创建沙箱、恢复暂停沙箱各验证一次。

从快照还原 ClickHouse 盘的步骤尚未实测。
