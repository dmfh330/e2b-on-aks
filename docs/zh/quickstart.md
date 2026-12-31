# 快速开始

[English](../quickstart.md) | **简体中文**

首次部署约需 **45–65 分钟**，另需预留数据库放行和 DNS 委派时间。最低使用四台 VM，其中两台承载沙箱。前置条件见[部署](deployment.md)，已验证的版本见[发布准备](release.md)。

::: warning 创建资源前
默认配置[预算](cost.md)为 **$795.28/月**，另计 PostgreSQL、流量、日志等用量。从 `bootstrap` 开始创建计费资源。`DOMAIN` 为空时，SDK 密钥和沙箱流量均经 HTTP 传输。短时体验请使用可丢弃的数据，或配置委派域名启用 HTTPS。
:::

## 1. 准备部署机和数据库

使用 Linux 或 WSL，准备 Bash、Azure CLI、Terraform ≥ 1.11、`kubelogin`、`kubectl`、Python ≥ 3.10 和 `uv`。首次需要 16 个 vCPU，默认扩容上限为 24 个。准备独立的 PostgreSQL 数据库，允许 `btree_gin`、`unaccent` 扩展并配置[所需权限](deployment.md#postgresql用户自备)。

```bash
git clone https://github.com/dmfh330/e2b-on-aks.git
cd e2b-on-aks
az login
cp .env.example .env
```

在 `.env` 中填写 `AZURE_SUBSCRIPTION_ID`、`PG_CONNECTION`，选择新的资源组。启用 HTTPS 时填写 `DOMAIN`。接入生产数据前先核对[配置示例](deployment.md)。需要中文部署提示时执行 `export E2B_LANG=zh`。

```bash
python3 scripts/estimate-azure-cost.py
scripts/deploy.sh check
```

## 2. 分阶段部署

```bash
scripts/deploy.sh bootstrap
scripts/deploy.sh infra
terraform -chdir=terraform/infra output -raw aks_egress_ip
```

**执行 `platform` 前**：公网数据库需要在 PostgreSQL 防火墙放行上一步的出站 IP；私网数据库需要确认私有终结点和 DNS。默认共享 NAT 时 Dashboard 使用相同出站 IP。配置域名后，按 `terraform -chdir=terraform/infra output dns_name_servers` 输出完成 DNS 委派。

```bash
scripts/deploy.sh platform
scripts/deploy.sh dashboard
scripts/deploy.sh check-egress
scripts/deploy.sh output
```

执行输出中的 kubeconfig 命令。使用 HTTPS 时，等 `kubectl -n e2b get certificate e2b-wildcard` 显示 `Ready=True`。某一阶段失败时先排错，再重试该阶段。无需中途调整防火墙或 DNS 时，也可运行 `scripts/deploy.sh` 连续执行四个阶段。

## 3. 启动并清理一个沙箱

在可信终端关闭命令跟踪后执行。SDK 输出会将凭据设为当前进程的环境变量，`uv` 在隔离环境中安装指定版本的 SDK。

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

预期输出 Linux 内核信息。按[多节点验收](verification.md)确认两个宿主机均接到沙箱并验证跨节点恢复。打开 `output` 打印的 [Dashboard](dashboard.md) 地址。默认令牌模式下，在可信终端执行 `terraform -chdir=terraform/dashboard output -raw dashboard_token` 可单独查看登录令牌。启用 [Entra](advanced.md) 后选择 **Sign in with Microsoft**。构建控制、告警和可用区需要另行开启。

## 4. 控制费用

清理沙箱后 Azure 基础设施仍在运行。只用已有模板时可以[暂停构建池](operations.md#只运行已有模板时暂停构建池)，临时环境体验结束后按[销毁步骤](operations.md#销毁)清理。长期保留环境时，请先按[备份与恢复](backup.md)保存配置和 state。
