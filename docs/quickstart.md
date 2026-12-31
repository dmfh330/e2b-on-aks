# Quickstart

**English** | [简体中文](zh/quickstart.md)

Allow **45–65 minutes** for a new deployment, plus time for database access and DNS delegation. The deployment uses four VMs at minimum, including two sandbox nodes. Read [Deployment](deployment.md) for prerequisites and [Release readiness](release.md) for tested versions.

::: warning Before creating resources
The default [estimate](cost.md) is **$795.28/month** before PostgreSQL, traffic, logs and other usage. `bootstrap` starts creating billable resources. An empty `DOMAIN` uses HTTP, including the SDK key and sandbox traffic. Use disposable data for a brief evaluation or configure a delegated domain for HTTPS.
:::

## 1. Prepare the host and database

Use Linux or WSL with Bash, Azure CLI, Terraform ≥ 1.11, `kubelogin`, `kubectl`, Python ≥ 3.10 and `uv`. Allow 16 initial vCPUs and 24 at the default pool limits. Prepare a dedicated PostgreSQL database with `btree_gin`, `unaccent` and the [required privileges](deployment.md#postgresql-bring-your-own).

```bash
git clone https://github.com/dmfh330/e2b-on-aks.git
cd e2b-on-aks
az login
cp .env.example .env
```

Set `AZURE_SUBSCRIPTION_ID` and `PG_CONNECTION` in `.env`. Choose a new resource group. For HTTPS, set `DOMAIN`. Review the [configuration examples](deployment.md) before using production data. To switch CLI messages to Chinese, use `export E2B_LANG=zh`.

```bash
python3 scripts/estimate-azure-cost.py
scripts/deploy.sh check
```

## 2. Deploy in stages

```bash
scripts/deploy.sh bootstrap
scripts/deploy.sh infra
terraform -chdir=terraform/infra output -raw aks_egress_ip
```

**Before `platform`:** allow the displayed egress IP in the PostgreSQL firewall for public database access, or verify the private endpoint and DNS. With the default shared NAT the Dashboard uses the same IP. If using a domain, delegate the zone to the servers listed by `terraform -chdir=terraform/infra output dns_name_servers`.

```bash
scripts/deploy.sh platform
scripts/deploy.sh dashboard
scripts/deploy.sh check-egress
scripts/deploy.sh output
```

Use the printed kubeconfig commands. For HTTPS, wait for `kubectl -n e2b get certificate e2b-wildcard` to show `Ready=True`. If a stage fails, fix the error and retry that stage. `scripts/deploy.sh` runs all stages together when no intervening firewall or DNS changes are needed.

## 3. Run and clean up a sandbox

Use a private shell with tracing turned off. The SDK output sets credentials in the current process. `uv` installs the pinned SDK in an isolated environment.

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

Expect a Linux kernel description. Follow [multi-node verification](verification.md) to confirm placement on two hosts and recovery on a different node. Open the [Dashboard](dashboard.md) URL printed by `output`. In default token mode, retrieve its token privately with `terraform -chdir=terraform/dashboard output -raw dashboard_token`. With [Entra](advanced.md) enabled, select **Sign in with Microsoft**. Build controls, alerts and zone selection require separate opt-in.

## 4. Control costs

Removing a sandbox leaves Azure infrastructure running. [Pause the build pool](operations.md#pause-the-build-pool-when-only-running-existing-templates) when using existing templates, or follow the [teardown instructions](operations.md#destroy) to remove a disposable deployment. Save the state and configuration as described in [Backup and recovery](backup.md) before leaving a deployment in service.
