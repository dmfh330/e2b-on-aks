# E2B on AKS

[English](README.md) | **简体中文**

### 📖 [阅读在线文档 →](https://dmfh330.github.io/e2b-on-aks/zh/)

[快速开始](https://dmfh330.github.io/e2b-on-aks/zh/quickstart) · [架构](https://dmfh330.github.io/e2b-on-aks/zh/architecture) · [部署](https://dmfh330.github.io/e2b-on-aks/zh/deployment) · [运维](https://dmfh330.github.io/e2b-on-aks/zh/operations) · [故障排查](https://dmfh330.github.io/e2b-on-aks/zh/troubleshooting) · [English](https://dmfh330.github.io/e2b-on-aks/)

> 本项目是社区示例，不是 Microsoft 或 E2B 的官方产品，也不提供官方支持。以 [Apache-2.0](LICENSE) 许可发布。

用 Terraform 在 Azure Kubernetes Service 上部署完整的 [E2B](https://github.com/e2b-dev/runtime) 自托管环境：API、client-proxy、**多个 Firecracker 沙箱节点**、模板构建节点，以及 Redis、Blob 等托管服务。PostgreSQL 由用户自备，部署前在 `.env` 中提供连接串。

- 沙箱节点是一个可自动伸缩的节点池（默认 2–3 台）：本项目的 `orch-autoscaler` 按沙箱占用的 hugepages 扩容，缩容前先让节点停止接收新沙箱、等已有沙箱结束再删除节点；沙箱在多个节点间调度；模板与快照存放在 Azure Blob，任意节点都可以恢复暂停的沙箱。
- **本项目自建沙箱滥用监测**包含两类独立信号：**疑似挖矿（`Suspected mining`）**依据沙箱资源指标，**疑似公网扫描（`Suspected scan`）**依据节点防火墙记录的出站目标 IP 和端口，放行、阻断都计入。Dashboard 在 **Sandboxes → Abuse monitoring** 按 Sandbox ID 展示结果；沙箱结束后仍可在 **Observability → Egress review** 按时段复核扫描证据。见[规则和验收结果](https://dmfh330.github.io/e2b-on-aks/zh/abuse-monitoring)。
- 自带 **Dashboard**（Next.js + shadcn/ui，部署在 Azure Container Apps，公网 HTTPS，单 token 鉴权）：集中查看和管理沙箱、orchestrator 节点、模板、Azure 资源，Observability 页面展示 ClickHouse 中的沙箱指标、生命周期事件、宿主机统计、服务 OTel 指标和日志，支持只读浏览 E2B 数据库各表，并提供 curl、CLI、SDK 的调用示例（Quickstart），见 [Dashboard](https://dmfh330.github.io/e2b-on-aks/zh/dashboard)。
- **本项目自建节点采集器 `sandbox-node-collector`**：每个沙箱节点一个 Pod。`metrics` 补齐按沙箱的磁盘吞吐、IOPS 和网络收发量；`tracer` 和 `writer` 采集并保存出站 TCP 防火墙判定。两条链路独立开关，分别服务于资源图表与挖矿检测、出站调查与扫描检测。见[可观测性架构](https://dmfh330.github.io/e2b-on-aks/zh/architecture#可观测性数据流)。
- **低成本默认配置**（[估算约 $818/月，含按需 Dashboard 和全私网访问，不含自备 PostgreSQL 和流量等用量](https://dmfh330.github.io/e2b-on-aks/zh/cost#azure-用量成本估算)）：system 1 × D4as_v6、orch 2 × D4s_v6、build 1 × D4ds_v6、AKS Free 层、Redis Balanced_B0 非 HA、LRS 存储、控制面单副本。按需停启构建池、每月仅构建 30 小时时约 $644/月。生产环境请按 [运维手册](https://dmfh330.github.io/e2b-on-aks/zh/operations#成本eastus2按需价格约数) 调整。
- Terraform 直接创建的 Azure 资源集中在 `.env` 的 `RESOURCE_GROUP`（默认 `e2b-on-aks`）。AKS 节点、Container Apps 底层资源可在 Azure 自动创建的托管资源组中。详见 [部署](https://dmfh330.github.io/e2b-on-aks/zh/deployment#资源组)。

## 组件归属与更新入口

**优先用 E2B 官方开源能力和 Azure 原生托管服务，只有现有能力满足不了需求时才由本项目补充。** 当前运行时对齐 E2B Embed **v0.32.0**，使用发布的公开镜像与二进制，不修改 E2B 源码。

| 归属 | 本方案用到什么 | 更新入口 |
|---|---|---|
| **E2B 官方开源** | API、client-proxy、orchestrator、template-manager、envd、迁移器、seed 和上游 `tools` | 按上游 Embed 的发布版本更新 [`charts/e2b/values.yaml`](charts/e2b/values.yaml) 和 `Chart.yaml`，部署 `platform` |
| **Azure 原生托管** | AKS、VNet／NAT／负载均衡、Azure Managed Redis、Blob、DNS、托管身份；Dashboard 使用 ACR、Container Apps 和 Log Analytics。PostgreSQL 由使用者提供，推荐 Azure Database for PostgreSQL Flexible Server | Terraform 的 `bootstrap`、`infra`、`dashboard` 按资源分别维护；已有 AKS 集群按 [AKS 升级流程](https://dmfh330.github.io/e2b-on-aks/zh/operations#aks-与节点镜像)升级 |
| **本项目自建与适配** | Terraform 和多节点 Helm 配置、`node-prep`、`orch-autoscaler`、`sandbox-node-collector`、Dashboard 和沙箱滥用监测 | 采集器和节点适配更新 `platform`；滥用检测规则、评分和界面更新 `dashboard` |

ClickHouse、Vector、OpenTelemetry Collector、Envoy Gateway、cert-manager 是第三方开源依赖，使用各自的发布版本。它们的版本与配置入口见[按组件选择升级入口](https://dmfh330.github.io/e2b-on-aks/zh/operations#按组件选择升级入口)，逐项归属见[架构文档](https://dmfh330.github.io/e2b-on-aks/zh/architecture#组件归属)。

```
Internet ─► Envoy Gateway (静态公网 IP, *.domain 通配符证书)
              ├─ api.<domain> ─► api ×1 ──(K8s Pod 发现, gRPC <nodeIP>:5008)─┐
              └─ *.<domain>   ─► client-proxy ×1 ──(<nodeIP>:5007)──────────┤
                                                                            ▼
                       [Azure] AKS orch 节点池：每节点运行 [E2B 官方] orchestrator + Firecracker 微虚机
                       [Azure] AKS build 节点池：运行 [E2B 官方] template-manager

指标数据流（每个 orch 节点）：
  [E2B 官方] 沙箱 envd → orchestrator ── CPU、内存、磁盘容量 ─────────┐
  [本项目]    sandbox-node-collector（metrics）─ 磁盘吞吐、IOPS、网络收发 ─┤
                                                                        ▼
                       [第三方开源] OpenTelemetry Collector → ClickHouse → [本项目] Dashboard 与滥用监测
                                                                           由 [Azure] Container Apps 托管
出站审计（同一 Pod）：TCP 防火墙判定 → tracer → 节点队列 → writer → ClickHouse → Dashboard 疑似扫描与历史复核
 共享：[Azure] Managed Redis、Blob（templates / build-cache）· PostgreSQL（用户自备）
```

## 快速开始

完整步骤见在线文档的[快速开始](https://dmfh330.github.io/e2b-on-aks/zh/quickstart)。

```bash
az login
cp .env.example .env        # 全部部署配置都在这里：至少填 AZURE_SUBSCRIPTION_ID、PG_CONNECTION
scripts/deploy.sh check     # 检查 .env 每个变量及订阅、区域、VM 规格、配额，不合格会列出并退出
scripts/deploy.sh           # bootstrap → infra → platform → dashboard，约 45–65 分钟
scripts/deploy.sh check-egress # 部署后只读核对出站 IP、LB 规则及 NAT 关联
scripts/deploy.sh output    # 只读：随时重新打印 API 地址、API key、SDK 环境变量、kubeconfig 命令、dashboard 地址与 token

eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
python3 -c "from e2b import Sandbox; s=Sandbox.create(); print(s.commands.run('uname -a').stdout)"
```

验收多节点：见 [多节点验收](https://dmfh330.github.io/e2b-on-aks/zh/verification)。已有环境先运行 `scripts/deploy.sh infra-plan` 预览。调整机型和[切换 LB 出站](https://dmfh330.github.io/e2b-on-aks/zh/operations#切换-aks-出站)要分开进行，各自保留回退路径。

## 文档

| 文档 | 内容 |
|---|---|
| [成本](https://dmfh330.github.io/e2b-on-aks/zh/cost) | 官方 Azure BYOC 对比、Azure 用量成本、降本选项与实测范围 |
| [架构](https://dmfh330.github.io/e2b-on-aks/zh/architecture) | 组件、网络、身份、多节点机制、可观测性与沙箱滥用监测架构 |
| [滥用监测](https://dmfh330.github.io/e2b-on-aks/zh/abuse-monitoring) | 沙箱滥用监测：覆盖范围、检测与复核流程、测试模板及演进计划 |
| [部署](https://dmfh330.github.io/e2b-on-aks/zh/deployment) | 前置条件、配额、`.env` 配置与部署前检查、分步部署、域名与证书、无域名模式 |
| [运维手册](https://dmfh330.github.io/e2b-on-aks/zh/operations) | 扩缩容、节点维护、升级 E2B 版本、轮换密钥、成本、销毁 |
| [Dashboard](https://dmfh330.github.io/e2b-on-aks/zh/dashboard) | Dashboard：功能、鉴权、部署、配置、本地开发与扩展 |
| [故障排查](https://dmfh330.github.io/e2b-on-aks/zh/troubleshooting) | 常见故障与排查命令 |
| [备份与恢复](https://dmfh330.github.io/e2b-on-aks/zh/backup) | 备份、恢复与换机器接管 |
| [多节点验收](https://dmfh330.github.io/e2b-on-aks/zh/verification) | 多节点验收步骤 |
| [实测报告](https://dmfh330.github.io/e2b-on-aks/zh/reports/) | 各机型的实测报告 |

## 目录

```
terraform/bootstrap/  远程 state 存储账号（本地 state，一次性）
terraform/infra/      RG、VNet/NAT、AKS（system/orch/build）、Redis、Blob、DNS、身份与 RBAC
terraform/platform/   Envoy Gateway、cert-manager、密钥 Secret、E2B chart
terraform/dashboard/  ACR（构建 dashboard 镜像）、Container Apps 环境与应用、托管身份
charts/e2b/           E2B Helm chart（Gateway 路由、api、client-proxy、orchestrator、template-manager、ClickHouse、Vector、
                      otel-collector、sandbox-node-collector、Jobs）
dashboard/            管理控制台（Next.js + shadcn/ui，Bun，Dockerfile）
scripts/              deploy.sh、destroy.sh（lib/env.sh：.env 加载与检查）、验收脚本 verify-*.py、
                      出站审计 profile 推导 derive-egress-profile.py、滥用监测测试模板、
                      全部离线检查 check.sh
tests/                离线单元测试
docs/                 中文文档
references/           参考资料与对比测试（不属于本项目代码，不参与部署）
```

## 注意

- Terraform state 含 PostgreSQL 连接串、Redis 密钥与团队 API key，存放在禁用共享密钥的存储账号中，只能通过 Entra ID 访问。`.env`、bootstrap 的本地 state 和 `terraform/backend.hcl` 只保存在部署机上，已加入 `.gitignore`，不要提交；备份方法见 [备份与恢复](https://dmfh330.github.io/e2b-on-aks/zh/backup)。
- 沙箱节点使用 kubelet 托管身份访问 Blob。`imds-guard` 阻断普通 Pod 经 IMDS 借用该身份，特权和 hostNetwork Pod 不受限，详见架构文档的「安全说明」。
