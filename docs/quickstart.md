# Quickstart

**English** | [简体中文](zh/quickstart.md)

This page is the shortest path to a running deployment. Read [Deployment](deployment.md) first for prerequisites, quotas and configuration.

```bash
az login
cp .env.example .env          # set at least AZURE_SUBSCRIPTION_ID and PG_CONNECTION
scripts/deploy.sh check       # validates .env, subscription, region, VM sizes and quotas
scripts/deploy.sh             # bootstrap → infra → platform → dashboard, about 45–65 minutes
scripts/deploy.sh check-egress
scripts/deploy.sh output      # API URL, API key, SDK variables, kubeconfig command, dashboard URL and token
```

Start a sandbox with the Python SDK:

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
python3 -c "from e2b import Sandbox; s=Sandbox.create(); print(s.commands.run('uname -a').stdout)"
```

Then confirm that sandboxes really run on multiple nodes with [Multi-node verification](verification.md).

::: warning
These commands create billable Azure resources. See [Cost](cost.md) for the estimate.
:::
