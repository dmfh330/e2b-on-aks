# 故障排查

[English](../troubleshooting.md) | **简体中文**

先看全局状态（`E2B_API_URL` 等环境变量用 `eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"` 导入）：

```bash
kubectl -n e2b get pods -o wide
kubectl -n e2b get gateway,httproute
kubectl get nodes -L e2b.dev/role -o custom-columns='NAME:.metadata.name,ROLE:.metadata.labels.e2b\.dev/role,HUGEPAGES:.status.allocatable.hugepages-2Mi,READY:.status.conditions[-1].type'
ADMIN=$(kubectl -n e2b get secret e2b-secrets -o jsonpath='{.data.ADMIN_TOKEN}' | base64 -d)
kubectl -n e2b port-forward svc/api 8080:80 >/dev/null &   # 无域名时公网入口丢弃管理员令牌
curl -s http://127.0.0.1:8080/nodes -H "X-Admin-Token: $ADMIN" | jq '.[] | {id, status, sandboxCount, version}'
```

## 部署阶段

可选功能请参阅[配置与回退](advanced.md)。Microsoft 登录失败时，核对 Web 回调地址、托管身份的联合凭据、租户和用户的应用角色。**Build window** 不可用时，核对 Container Apps 到 AKS 的网络、命名空间授权及最近一次回收任务。Webhook 长时间无通知时检查 `kubectl -n e2b get cronjob ops-monitor` 与近期任务。公开反馈请勿包含凭据、目录 ID 或接收地址。

| 预检或部署问题 | 处理 |
|---|---|
| `SERVICE_CIDR` 或 `fixedClusterIPs` 报错 | 预留偏移 200–202，避开 DNS。升级前先核对已有 `vector`、`clickhouse`、`otel-collector` Service 的地址。 |
| 节点一直处于 `restoring` | 查看 E2B 的 `statusOwner`、伸缩控制器日志和节点缩容保护。人工 standby 由持有者释放。排查 Kubernetes 写入故障期间保留保护。 |
| 部署阶段返回非零 | 先停止，排除故障后重试对应阶段。旧 Terraform 输出可能仍然反映上一次部署。 |
| 终端没有打印凭据 | 默认隐藏。请在可信终端只读取所需的具名输出，见[密钥轮换](operations.md#密钥轮换)。 |

| 现象 | 原因 | 处理 |
|---|---|---|
| `terraform init` 报 `403 AuthorizationFailure` | 存储账号被组织策略强制关闭公网，或刚分配的数据面角色尚未生效 | 见 deployment.md「组织策略关闭公网访问（全私网部署）」；角色生效可能需要 5 分钟 |
| API、orchestrator 或 Dashboard 连不上 PostgreSQL / Redis（认证失败），`deploy.sh check` 提示「密码认证为 Disabled」或「访问密钥认证为 Disabled」 | 组织策略关闭了 PostgreSQL 密码认证或 Redis 访问密钥。上游 E2B 连接这两者只支持连接串密码和访问密钥，不支持托管身份，私有链接也绕不开 | 确认是否为策略所致。PostgreSQL 用 `az postgres flexible-server update --ids <ID> --password-auth Enabled` 恢复；Redis 重新部署 infra 会按配置恢复。若策略持续生效，向治理负责人申请对这两个资源豁免 |
| 运行时 Blob 的 `publicNetworkAccess`、`allowSharedKeyAccess` 被外部改写（组织策略或订阅内的自动化） | 订阅内的外部自动化，不属于本项目 | 节点和部署机均经私有终结点访问，本方案不使用共享密钥，两项被改成任意值都不影响功能，无需处理。`terraform plan` 中这两项的漂移可以忽略；VNet 外的 SDK 客户端上传 `COPY` 文件依赖公网，被关闭时会失败，需接入部署机 VNet |
| `terraform init` 报 `403 AuthorizationPermissionMismatch`（Failed to get existing workspaces） | bootstrap 刚授予的 Storage Blob Data Contributor 尚未在数据面生效（通常 1-10 分钟） | `scripts/deploy.sh` 会在 init 前自动等待；手动执行 Terraform 时稍等几分钟再重试 |
| `InvalidTagNameCharacters` | 标签名含 `/` 等字符 | 标签名不要使用 `/`、`<`、`>`、`%`、`&`、`\`、`?` |
| 创建节点池时报 SKU 不可用或配额不足 | 订阅限制或区域容量（`deploy.sh check` 只能查订阅限制和配额，查不到实时容量） | 在 `.env` 中换用同样支持嵌套虚拟化的规格，例如 `Standard_D4ds_v6` → `Standard_D8ds_v6` / `Standard_E4ds_v6`，或换区域；配额不足时在门户申请提额 |
| Redis 报 `CacheCapacityUnavailable` | 区域内该 SKU 暂无容量（常见于热门区域） | 换 `.env` 的 `REDIS_SKU`，或把 `REDIS_LOCATION` 设为邻近区域。可用 `az rest --method put` 直接探测，容量错误会立即返回 |
| 每次 plan 都要重建公网 IP（`ip_tags # forces replacement`） | Azure 自动给 IP 添加 `FirstPartyUsage` 标签 | 已在代码中 `ignore_changes = [ip_tags, zones]`；如自行修改需保留 |
| `terraform plan` 在大量资源上显示 tags 更新，新增 `CostControl`、`SecurityControl` | 部分订阅的治理自动化会定期删除这两个标签，AKS 节点资源组里的 VMSS、负载均衡器也会被删。Terraform 下次 apply 会重新加上，属于外部漂移，不是配置错误 | 用 Resource Graph 的 `resourcechanges` 或资源的活动日志确认是谁删除的。需要长期保留这两个标签时，向组织的治理负责人申请豁免；不要用定时任务反复补标签来绕过治理 |
| `kubectl` 报 `no such host`，api `/health` 超时，节点全部消失 | AKS 集群被停机。部分订阅的治理自动化会定时停止集群。自己执行 `az aks stop` 的效果相同 | `az aks show -g <RESOURCE_GROUP> -n aks-e2b --query powerState.code` 为 `Stopped` 时执行 `az aks start`；用 `az monitor activity-log list -g <RESOURCE_GROUP> --offset 7d` 查 `managedClusters/stop/action` 的调用方。停机时运行中的沙箱随节点一起结束，不会恢复；已暂停沙箱的快照在 Blob 中，不受影响 |
| 从公网调用 `/nodes` 等管理接口返回 401，令牌确认正确 | 无域名模式下公网入口丢弃 `X-Admin-Token`，避免令牌明文经公网传输 | `kubectl -n e2b port-forward svc/api 8080:80` 后访问 `http://127.0.0.1:8080`，或配置域名启用 HTTPS |
| Dashboard 登录返回 429 | 同一来源 5 分钟内 20 次错误 token | 等 5 分钟；在 Container Apps 日志中搜索 `auth_failed` 查来源 |
| 普通 Pod 访问 Azure 元数据服务超时 | `imds-guard` 按设计阻断 | 改用 Workload Identity，见[节点元数据访问限制](operations.md#节点元数据访问限制) |
| platform 报 `Unauthorized` / kubelogin 错误 | 未 `az login`，或部署者的 AKS RBAC Cluster Admin 角色尚未生效 | 重新 `az login`，等待几分钟后重试 |
| Envoy 的 LoadBalancer Service 一直 `<pending>`，`Gateway` 的 `Programmed` 为 `False`（`AddressNotAssigned`） | 控制平面身份对公网 IP 所在 RG 没有权限，注解中的 RG/IP 名称错误，或该 IP 仍被其他 Service 占用。节点池扩缩容时偶尔出现 `412 PreconditionFailed`，云控制器会自动重试 | `kubectl -n envoy-gateway-system describe svc -l gateway.envoyproxy.io/owning-gateway-name=e2b` 查看事件，`kubectl -n e2b describe gateway e2b` 查看状态 |
| db-migrator 报 `role "postgres" does not exist` | 上游迁移 `GRANT ... TO postgres`，Azure Flexible 没有该角色 | chart 中的 `ensure-postgres-role` 初始化容器会创建一个 NOLOGIN 的 `postgres` 角色；如果使用旧版 chart，需要手动执行一次 |
| `deploy.sh` 报 `Missing .env`、缺少配置文件或配置项 | 没有 `.env`，或它是从旧版 `.env.example` 复制的 | 仅新建环境时复制 `.env.example`；已有 `.env` 时对照补齐缺少的键（可选项写 `""`） |
| `deploy.sh` 报 `发现 N 个问题，部署未开始`，并列出若干 `✗` | `.env` 中的值不合格（格式、CIDR 重叠、节点数、规格受限、配额不足等），每一行给出了变量名和原因 | 按提示修改 `.env`，再运行 `scripts/deploy.sh check`，通过后再部署。「警告」下列出的项目不阻止部署 |
| `deploy.sh` 报 `terraform/<模块>/terraform.tfvars 会覆盖 .env 中的配置` | 旧版本遗留的 tfvars 会覆盖 `.env` 的设置 | 把其中的值迁移到 `.env` 后删除这些文件 |
| `deploy.sh` 报资源组已存在但不在 bootstrap state 中 | `RESOURCE_GROUP` 与他人或其他项目的资源组重名，或 `terraform/bootstrap/terraform.tfstate` 丢失 | 换一个资源组名；确属本部署时，从备份取回 `terraform/bootstrap/terraform.tfstate` 和 `terraform/backend.hcl`，见[换机器接管](backup.md#换机器接管) |
| `deploy.sh` 报 `backend.hcl` 中的资源组与 `RESOURCE_GROUP` 不一致 | 部署后修改了 `RESOURCE_GROUP` | 改回原值；确需更换见 deployment.md「资源组」 |
| db-migrator 报 `extension "btree_gin" is not allow-listed` | 自备的 Azure Flexible Server 未允许所需扩展 | 在服务器参数 `azure.extensions` 中追加 `BTREE_GIN,UNACCENT`（保留原有值），无需重启，然后重跑 platform |
| `ensure-postgres-role` 报 `root certificate file "/root/.postgresql/root.crt" does not exist` | 使用了旧版 chart：`verify-full` 下 libpq 默认找本地 CA 文件 | 升级到当前 chart（会按条件设置 `PGSSLROOTCERT=system`），或在连接串中加 `sslrootcert=system` |
| db-migrator / api 连接 PostgreSQL 超时 | 自备 PostgreSQL 的防火墙未放行集群出网 IP，或私有网络不通 | 公网访问时核对 `terraform -chdir=terraform/infra output -raw aks_egress_ip`（旧版看 `nat_egress_ip`）；私有访问时检查 VNet 互通与私有 DNS 链接 |
| db-migrator 报 `password authentication failed` 或 URL 解析错误 | 连接串中的密码含特殊字符未做 URL 编码 | 对密码做 URL 编码后更新 `.env`，重跑 `scripts/deploy.sh platform` |
| platform 报 `cannot re-use a name that is still in use` | 上一次 helm 安装失败，release 记录残留，但 Terraform state 中没有它 | 确认 `kubectl -n e2b get pods` 中没有需要保留的工作负载，然后 `helm -n e2b uninstall e2b`，再重新执行 platform |
| `Error acquiring the state lock` | 上一次 terraform 进程被中断，Blob 租约未释放 | 确认没有其他 terraform 在运行，用错误信息里的 ID 执行 `terraform force-unlock <ID>` |
| helm 安装超时，卡在 post-install hook | base 模板构建失败或 template-manager 未就绪 | `kubectl -n e2b logs job/base-template`、`kubectl -n e2b logs ds/template-manager -c orchestrator` |

## 沙箱节点

| 现象 | 排查 |
|---|---|
| orchestrator Pod `Pending`，事件为 `Insufficient hugepages-2Mi` | 节点 allocatable 中 hugepages 为 0。查看 `kubectl -n e2b logs -l app.kubernetes.io/name=node-prep --tail=20`，node-prep 会重启 kubelet。也可手动执行 `kubectl debug node/<node> -it --image=busybox -- chroot /host systemctl restart kubelet` |
| `Init:Error`，容器为 preflight | `kubectl -n e2b logs <pod> -c preflight`：缺 `/dev/kvm`（VM 规格不支持嵌套虚拟化）、缺 nbd 模块、磁盘空间不足（`PF_MIN_FREE_GIB`） |
| `Init:Error`，容器为 fetch-artifacts | 节点无法访问 `storage.googleapis.com`（NAT Gateway 或防火墙），或 sha256 校验失败（版本号写错） |
| `CrashLoopBackOff`，launcher 报 orchestrator exited | `kubectl -n e2b logs <pod> -c orchestrator --previous`。常见原因：Redis 连接失败（私有终结点 DNS）、Blob 403（kubelet 身份角色未生效）、ClickHouse 连接失败 |
| Pod Running 但 api 没有发现节点 | api 只发现 Running 状态的 Pod，并且需要 `/health` 正常：`kubectl -n e2b logs deploy/api \| grep -i orchestrator`。确认 api 的 Role 能 list pods |
| 沙箱很多但 orch 节点没有扩容 | `kubectl -n e2b logs deploy/orch-autoscaler --tail=20` 看 `demandGiB` 和 `target`；`target` 已到 `maxNodes` 时需调大 `ORCH_POOL_MAX_COUNT`。`kubectl -n e2b get pods -l app.kubernetes.io/name=orch-capacity` 有 Pending 但没新节点时，看 `kubectl get events -A --field-selector reason=NotTriggerScaleUp`（常见是 VM 配额不足）。见[沙箱节点自动伸缩](operations.md#沙箱节点自动伸缩orch-节点池) |
| 节点长期 `standby`，不接收新沙箱 | 节点带注解 `e2b.dev/autoscaler-state=draining` 时，是 orch-autoscaler 在等节点上的沙箱结束，超过 `ORCH_AUTOSCALE_DRAIN_TIMEOUT_MINUTES` 会自动恢复 `ready`。没有这个注解而 `statusOwner` 是 `orch-autoscaler`，通常是注解被手工删掉，按[节点维护](operations.md#节点维护排空一个沙箱节点)把状态改回 `ready` |

在宿主机命名空间中检查（orchestrator 容器即可）：

```bash
POD=$(kubectl -n e2b get pod -l app.kubernetes.io/name=orchestrator -o name | head -1)
kubectl -n e2b exec $POD -c orchestrator -- nsenter -t 1 -m -n -- sh -c '
  getent hosts <redis-host> <storage>.blob.core.windows.net   # 应解析为 10.40.9.x
  curl -s -o /dev/null -w "%{http_code}\n" http://10.96.0.201:8123/ping  # ClickHouse 固定 IP
  ls /sys/fs/cgroup/e2b                                       # 本节点上的沙箱
  cat /proc/meminfo | grep -i huge'
```

## 沙箱使用

| 现象 | 排查 |
|---|---|
| `Sandbox.create` 返回 `429: Rate limit exceeded ... maximum number of concurrent E2B sandboxes (N)` | 团队并发上限，不是节点容量问题。上限由 `.env` 的 `TEAM_CONCURRENT_SANDBOXES` 管理（默认 24），改后 `scripts/deploy.sh platform`，最多 5 分钟生效；重启 api 无效。见 operations.md「团队并发上限」 |
| `Sandbox.create` 返回 5xx `no nodes available` | `/nodes` 中没有 ready 节点；查看 orchestrator Pod 与 api 日志 |
| `Sandbox.create` 报 `JSONDecodeError`，或 SDK / CLI 收到纯文本 `400 Bad Request` | Envoy Gateway 默认拒绝带下划线的请求头，而 E2B SDK 会发送 `lang_version`、`package_version`、`sdk_runtime`。确认 `kubectl -n e2b get clienttrafficpolicy e2b -o jsonpath='{.spec.headers}'` 输出 `withUnderscoresAction: Allow`，且 `status` 中 `Accepted` 为 `True`。用 `curl -i -H 'lang_version: x' $E2B_API_URL/health` 复现，正常应返回 200 |
| 创建成功但命令超时 / 502 | 依次检查 Envoy Gateway → client-proxy → 节点 `:5007`。client-proxy 日志：`kubectl -n e2b logs deploy/client-proxy`；system 节点到沙箱子网的 5007 端口需要放通（同一 VNet 默认放通） |
| 无域名模式下访问沙箱返回 `404`（响应不带 client-proxy 的 JSON 或文本错误） | 无域名模式的请求 Host 是裸 IP，由 `sandbox` 路由兜底交给 client-proxy；该路由在 TLS 模式才限定 `*.<domain>`。检查 `kubectl -n e2b get httproute sandbox -o yaml` 的 `hostnames` 应为空、`status.parents` 已 `Accepted`。`curl -H "E2b-Sandbox-Id: x" http://<ingressIP>/` 应由 client-proxy 返回 `400 missing header`，不应是 `404` |
| 无域名模式下 SDK 连接 `https://...` 失败 | 没有设置 `E2B_SANDBOX_URL=http://<ingressIP>`，或 API URL 用了 https |
| 证书一直 pending | `kubectl -n e2b describe certificate e2b-wildcard`、`kubectl -n cert-manager logs deploy/cert-manager`。NS 是否已委派：`dig NS <domain> +short` |
| 暂停/恢复失败 | orchestrator 日志中的 Blob 错误；kubelet 身份需要 Storage Blob Data Contributor 角色 |
| 模板构建上传文件失败（403 / 网络错误） | 存储账号关闭了公网访问；见架构文档的安全说明 |

## 日志

```bash
kubectl -n e2b logs deploy/api -f
kubectl -n e2b logs ds/orchestrator -c orchestrator --all-pods=true --prefix -f
kubectl -n e2b exec sts/clickhouse -- clickhouse-client --user clickhouse --password "$(kubectl -n e2b get secret e2b-secrets -o jsonpath='{.data.CLICKHOUSE_PASSWORD}' | base64 -d)" -q 'SHOW TABLES'
```
