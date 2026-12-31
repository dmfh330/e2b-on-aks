# E2B on AKS

[English](README.md) | **简体中文**

[![检查](https://github.com/dmfh330/e2b-on-aks/actions/workflows/check.yml/badge.svg)](https://github.com/dmfh330/e2b-on-aks/actions/workflows/check.yml)
[![许可：Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![E2B Embed v0.32.0](https://img.shields.io/badge/E2B_Embed-v0.32.0-2463eb)](charts/e2b/values.yaml)
[![文档](https://img.shields.io/badge/docs-English_%2F_中文-14805e)](https://dmfh330.github.io/e2b-on-aks/zh/)

在 Azure Kubernetes Service 的多个节点上运行 [E2B](https://github.com/e2b-dev/runtime) Firecracker 沙箱。用 Terraform 部署，按沙箱内存需求伸缩，通过 Azure Blob Storage 把暂停的沙箱恢复到另一台主机。

[快速开始](https://dmfh330.github.io/e2b-on-aks/zh/quickstart) · [架构](https://dmfh330.github.io/e2b-on-aks/zh/architecture) · [成本](https://dmfh330.github.io/e2b-on-aks/zh/cost) · [已验证版本与路线图](https://dmfh330.github.io/e2b-on-aks/zh/release) · [实测报告](https://dmfh330.github.io/e2b-on-aks/zh/reports/)

![Dashboard 展示两台节点上的沙箱分布及近期负载](docs/public/screens/overview.png)

*Dashboard 预览使用模拟数据。[查看 Nodes、Sandboxes、Observability 和 Sandbox detail](https://dmfh330.github.io/e2b-on-aks/zh/dashboard#界面预览)。*

## 已经验证了什么

| 场景 | Azure 实测结果 |
|---|---|
| 并发创建 | 5.4 秒内创建 8 个沙箱并完成命令、文件和 HTTP 检查，两台节点各 4 个。 |
| 跨节点恢复 | 在一台主机暂停后，另一台恢复并读回标记。另一次测试在 D4s_v6 和 D4ds_v6 之间双向恢复并校验文件内容。 |
| 扩容 | 14 个 512 MiB 沙箱触发第三台节点扩容。从 AKS 触发扩容到 API 确认就绪约 117 秒，第 15 个沙箱落在新节点。 |
| 缩容 | 在单独一次测试中，控制器排空第三台节点，AKS 自然回收至两台。 |

这些数据来自 2026 年 12 月 18–23 日不同轮次的 [eastus2 实测](https://dmfh330.github.io/e2b-on-aks/zh/reports/multinode-eastus2)，使用 AKS 1.34.12 和 E2B Embed v0.32.0，仅反映当时的工作负载。**当前默认 AKS 1.37、chart 0.4.0 的全新部署和新增可选功能仍待云上验收。**

## 工作原理

```mermaid
flowchart LR
  sdk[SDK / CLI] --> gw[Envoy Gateway]
  subgraph aks[Azure Kubernetes Service]
    gw --> api[E2B API]
    gw --> proxy[Client proxy]
    api --> a[Orchestrator A · Firecracker]
    api --> b[Orchestrator B · Firecracker]
    api --> builder[模板构建节点]
    proxy --> a
    proxy --> b
    ctl[orch-autoscaler] -->|读取负载和排空| api
    ctl -->|占位 Pod| ca[AKS Cluster Autoscaler]
  end
  a <--> blob[(Blob · 模板与快照)]
  b <--> blob
  builder --> blob
  api --> redis[(Azure Managed Redis)]
  api --> pg[(自备 PostgreSQL)]
  dash[Dashboard · Container Apps] -->|内部负载均衡器| api
```

- **多节点调度。** API 通过 Kubernetes 发现 orchestrator。[`orch-autoscaler`](charts/e2b/files/orch-autoscaler.py) 将沙箱内存需求转换成待调度的 Pod 来触发 AKS 扩容。缩容时先停止接单，检查未完成工作，再将空闲主机交给 AKS 回收。
- **可观测性。** [Dashboard](https://dmfh330.github.io/e2b-on-aks/zh/dashboard) 汇总 E2B API 数据、ClickHouse 指标、日志、节点采集的磁盘和网络计数，以及[沙箱滥用监测](https://dmfh330.github.io/e2b-on-aks/zh/abuse-monitoring)。运维人员可按沙箱复核告警依据。
- **可选运维功能。** 可按需配置 [Microsoft Entra 角色、限时构建窗口、业务告警和可用区](https://dmfh330.github.io/e2b-on-aks/zh/advanced)，默认均关闭。启用前请阅读 [Entra](examples/entra.env.example) 和[多可用区](examples/multi-zone.env.example)示例。
- **升级。** 直接使用上游发布的镜像和二进制，保持 E2B 源码不变。本仓库维护 [Helm chart](charts/e2b)、[Terraform 模块](terraform)、[Dashboard](dashboard) 和[验收脚本](scripts)。见[组件归属](https://dmfh330.github.io/e2b-on-aks/zh/architecture#组件归属)和[升级流程](https://dmfh330.github.io/e2b-on-aks/zh/operations#升级)。

## 部署前准备

预计 **45–65 分钟**，另需预留防火墙调整和 DNS 委派时间。准备独立的 PostgreSQL 数据库、可分配角色的 Azure 订阅，以及对应 VM 系列合计至少 **16 个区域 vCPU**。参阅[前置条件和配额](https://dmfh330.github.io/e2b-on-aks/zh/deployment)。

| 场景 | 配置 | 月预算 |
|---|---|---:|
| [体验配置](examples/evaluation.env.example) | 1 台 system、2 台沙箱节点、1 台构建节点，共享 NAT，两个私有终结点 | $795.28 |
| [数据服务私网访问](examples/private-network.env.example) | 同样四台节点，五个私有终结点 | $817.68 |
| 数据服务私网访问、按需构建 | 保留两个沙箱节点，构建池每月运行 30 小时 | $643.38 |
| [生产参考](examples/production.env.example) | 增加系统池容量、API 和代理副本，使用 Standard 层、高可用 Redis 和 ZRS | [按工作负载评估](https://dmfh330.github.io/e2b-on-aks/zh/cost) |

[成本模型](https://dmfh330.github.io/e2b-on-aks/zh/cost#azure-用量成本估算)采用 2026 年 12 月零售价快照，每月 730 小时。另计 PostgreSQL、流量、日志等用量。体验配置存在单点故障。公网 Dashboard 默认使用共享管理令牌。`DOMAIN` 留空时仅适合临时 HTTP 验证。传输敏感数据前请配置 HTTPS 和可信网络。

## 快速开始

```bash
git clone https://github.com/dmfh330/e2b-on-aks.git
cd e2b-on-aks
az login
cp .env.example .env       # 填写 AZURE_SUBSCRIPTION_ID、PG_CONNECTION 和新的资源组名
export E2B_LANG=zh
python3 scripts/estimate-azure-cost.py
scripts/deploy.sh check
```

**以下命令会创建计费资源。** 请按[完整教程](https://dmfh330.github.io/e2b-on-aks/zh/quickstart)先准备 PostgreSQL 扩展和权限。

```bash
scripts/deploy.sh bootstrap
scripts/deploy.sh infra
terraform -chdir=terraform/infra output -raw aks_egress_ip
# 公网 PostgreSQL 放行这个 IP，或确认私网连通。使用 HTTPS 时完成 DNS 委派。
scripts/deploy.sh platform
scripts/deploy.sh dashboard
scripts/deploy.sh check-egress
scripts/deploy.sh output
```

在可信终端使用 `uv` 和 Python 3.10+ 启动沙箱：

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
uv run --no-project --with e2b==2.68.1 python - <<'PY'
from e2b import Sandbox

sandbox = Sandbox.create(timeout=120)
try:
    print(sandbox.commands.run('uname -a').stdout)
finally:
    sandbox.kill()
PY
```

接着[验证多节点分布和恢复](https://dmfh330.github.io/e2b-on-aks/zh/verification)。清理沙箱后 Azure 基础设施仍在运行，体验结束后按[销毁步骤](https://dmfh330.github.io/e2b-on-aks/zh/operations#销毁)清理。妥善保管 `.env`、Terraform state、`backend.hcl` 和凭据输出，换机前备份部署文件。

## 运维与支持

[运维手册](https://dmfh330.github.io/e2b-on-aks/zh/operations) · [故障排查](https://dmfh330.github.io/e2b-on-aks/zh/troubleshooting) · [备份与恢复](https://dmfh330.github.io/e2b-on-aks/zh/backup) · [变更记录](CHANGELOG.zh-CN.md) · [贡献指南](CONTRIBUTING.zh-CN.md) · [安全问题反馈](SECURITY.zh-CN.md)

本方案由社区独立维护，Microsoft 和 E2B 不提供官方支持。使用 [Apache-2.0](LICENSE) 许可，第三方资料说明见 [NOTICE](NOTICE)。
