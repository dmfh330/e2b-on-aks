# E2B on AKS

**English** | [简体中文](README.zh-CN.md)

[![Checks](https://github.com/dmfh330/e2b-on-aks/actions/workflows/check.yml/badge.svg)](https://github.com/dmfh330/e2b-on-aks/actions/workflows/check.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![E2B Embed v0.32.0](https://img.shields.io/badge/E2B_Embed-v0.32.0-2463eb)](charts/e2b/values.yaml)
[![Documentation](https://img.shields.io/badge/docs-English_%2F_中文-14805e)](https://dmfh330.github.io/e2b-on-aks/)

Run [E2B](https://github.com/e2b-dev/runtime) Firecracker sandboxes across multiple Azure Kubernetes Service nodes. Deploy with Terraform, scale with sandbox memory demand, and resume a paused sandbox on another host using Azure Blob Storage.

[Quickstart](https://dmfh330.github.io/e2b-on-aks/quickstart) · [Architecture](https://dmfh330.github.io/e2b-on-aks/architecture) · [Costs](https://dmfh330.github.io/e2b-on-aks/cost) · [Tested versions and roadmap](https://dmfh330.github.io/e2b-on-aks/release) · [Field reports](https://dmfh330.github.io/e2b-on-aks/reports/)

![Dashboard showing sandbox placement on two nodes and recent activity](docs/public/screens/overview.png)

*Dashboard preview with synthetic data. [View Nodes, Sandboxes, Observability and Sandbox detail](https://dmfh330.github.io/e2b-on-aks/dashboard#screenshots).*

## What has been verified

| Scenario | Azure field result |
|---|---|
| Parallel creation | Eight sandboxes completed command, file and HTTP checks in 5.4 seconds, four per node. |
| Cross-node recovery | A sandbox paused on one host resumed on another with its marker intact. A separate test verified file contents in both directions between D4s_v6 and D4ds_v6. |
| Scale-out | Fourteen 512 MiB sandboxes triggered a third node. The API saw it ready about 117 seconds after AKS triggered scale-out; the fifteenth sandbox ran there. |
| Scale-in | In a separate run the controller drained a third node and AKS returned to two nodes. |

These observations come from separate [eastus2 runs](https://dmfh330.github.io/e2b-on-aks/reports/multinode-eastus2) on December 18–23, 2026 using AKS 1.34.12 and E2B Embed v0.32.0. They describe those workloads only. **A fresh deployment with AKS 1.37, chart 0.4.0 and the new optional controls is pending cloud verification.**

## How it works

```mermaid
flowchart LR
  sdk[SDK / CLI] --> gw[Envoy Gateway]
  subgraph aks[Azure Kubernetes Service]
    gw --> api[E2B API]
    gw --> proxy[Client proxy]
    api --> a[Orchestrator A · Firecracker]
    api --> b[Orchestrator B · Firecracker]
    api --> builder[Template manager]
    proxy --> a
    proxy --> b
    ctl[orch-autoscaler] -->|Read demand and drain| api
    ctl -->|Placeholder pods| ca[AKS Cluster Autoscaler]
  end
  a <--> blob[(Blob · templates and snapshots)]
  b <--> blob
  builder --> blob
  api --> redis[(Azure Managed Redis)]
  api --> pg[(Your PostgreSQL)]
  dash[Dashboard · Container Apps] -->|Internal LB| api
```

- **Multi-node scheduling.** The API discovers orchestrators through Kubernetes. [`orch-autoscaler`](charts/e2b/files/orch-autoscaler.py) converts sandbox memory demand into pending pods for AKS. Before scale-in it stops new placements, checks for outstanding work and hands the idle host to AKS.
- **Observability.** The [Dashboard](https://dmfh330.github.io/e2b-on-aks/dashboard) combines E2B API data, ClickHouse metrics, logs, node-level disk and network counters and [abuse monitoring](https://dmfh330.github.io/e2b-on-aks/abuse-monitoring). Operators can review flagged activity by sandbox.
- **Optional operations.** Configure [Microsoft Entra roles, time-limited build windows, operational alerts and availability zones](https://dmfh330.github.io/e2b-on-aks/advanced). These features are off by default. See the [Entra](examples/entra.env.example) and [multi-zone](examples/multi-zone.env.example) overrides before enabling them.
- **Upgrades.** This project uses published E2B images and binaries without modifying E2B source. The [Helm chart](charts/e2b), [Terraform modules](terraform), [Dashboard](dashboard) and [verification scripts](scripts) live here. See [component ownership](https://dmfh330.github.io/e2b-on-aks/architecture#component-ownership) and [upgrade procedures](https://dmfh330.github.io/e2b-on-aks/operations#upgrades).

## Before you deploy

Allow **45–65 minutes**, plus firewall and DNS changes. Bring a dedicated PostgreSQL database, an Azure subscription with permission to assign roles and at least **16 regional vCPUs** across the required families. Check [dependencies and quotas](https://dmfh330.github.io/e2b-on-aks/deployment).

| Starting point | Configuration | Monthly estimate |
|---|---|---:|
| [Evaluation](examples/evaluation.env.example) | 1 system, 2 sandbox and 1 build node; shared NAT; two private endpoints | $795.28 |
| [Private data access](examples/private-network.env.example) | Same four nodes, five private endpoints | $817.68 |
| Private data access with scheduled builds | Keep both sandbox nodes. Run the build pool 30 hours per month. | $643.38 |
| [Production reference](examples/production.env.example) | Additional system capacity, replicated API and proxy, Standard tier, HA Redis and ZRS | [Size for your workload](https://dmfh330.github.io/e2b-on-aks/cost) |

The [pricing model](https://dmfh330.github.io/e2b-on-aks/cost#azure-usage-cost-estimate) uses a December 2026 retail snapshot and 730 hours per month. PostgreSQL, traffic, logs and other usage cost extra. The evaluation profile has single points of failure. The public Dashboard defaults to a shared operator token. An empty `DOMAIN` enables HTTP for temporary tests only. Configure HTTPS and trusted networks before sending sensitive traffic.

## Quickstart

```bash
git clone https://github.com/dmfh330/e2b-on-aks.git
cd e2b-on-aks
az login
cp .env.example .env       # Set AZURE_SUBSCRIPTION_ID, PG_CONNECTION and a new resource group
python3 scripts/estimate-azure-cost.py
scripts/deploy.sh check
```

**The next commands create billable resources.** Follow the [full walkthrough](https://dmfh330.github.io/e2b-on-aks/quickstart), including PostgreSQL extensions and permissions.

```bash
scripts/deploy.sh bootstrap
scripts/deploy.sh infra
terraform -chdir=terraform/infra output -raw aks_egress_ip
# Allow this IP for public PostgreSQL, or verify private routing. Delegate DNS if using HTTPS.
scripts/deploy.sh platform
scripts/deploy.sh dashboard
scripts/deploy.sh check-egress
scripts/deploy.sh output
```

Run a sandbox in a private terminal with `uv` and Python 3.10+:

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

Next, [verify multi-node placement and recovery](https://dmfh330.github.io/e2b-on-aks/verification). Deleting a sandbox leaves infrastructure running. Follow [teardown](https://dmfh330.github.io/e2b-on-aks/operations#destroy) when finished. Keep `.env`, Terraform state, `backend.hcl` and credential output private. Back up deployment files before changing machines.

## Operations and support

[Operations](https://dmfh330.github.io/e2b-on-aks/operations) · [Troubleshooting](https://dmfh330.github.io/e2b-on-aks/troubleshooting) · [Backup and recovery](https://dmfh330.github.io/e2b-on-aks/backup) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security reports](SECURITY.md)

Community reference implementation, maintained independently of Microsoft and E2B. Neither company provides official support for this project. Licensed under [Apache-2.0](LICENSE); see [NOTICE](NOTICE) for third-party material.
