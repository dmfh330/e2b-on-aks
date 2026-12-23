# 快速开始

[English](../quickstart.md) | **简体中文**

本页是跑通部署的最短路径。前置条件、配额和配置项请先看[部署](deployment.md)。

```bash
az login
cp .env.example .env          # 至少填 AZURE_SUBSCRIPTION_ID、PG_CONNECTION
scripts/deploy.sh check       # 检查 .env、订阅、区域、VM 规格和配额
scripts/deploy.sh             # bootstrap → infra → platform → dashboard，约 45–65 分钟
scripts/deploy.sh check-egress
scripts/deploy.sh output      # API 地址、API key、SDK 环境变量、kubeconfig 命令、dashboard 地址与 token
```

用 Python SDK 启动一个沙箱：

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
python3 -c "from e2b import Sandbox; s=Sandbox.create(); print(s.commands.run('uname -a').stdout)"
```

然后按[多节点验收](verification.md)确认沙箱确实运行在多个节点上。

::: warning
以上命令会创建计费的 Azure 资源，估算见[成本](cost.md)。
:::
