# E2B on AKS

**English** | [简体中文](README.zh-CN.md)

### 📖 [Read the documentation →](https://dmfh330.github.io/e2b-on-aks/)

[Quickstart](https://dmfh330.github.io/e2b-on-aks/quickstart) · [Architecture](https://dmfh330.github.io/e2b-on-aks/architecture) · [Deployment](https://dmfh330.github.io/e2b-on-aks/deployment) · [Operations](https://dmfh330.github.io/e2b-on-aks/operations) · [Troubleshooting](https://dmfh330.github.io/e2b-on-aks/troubleshooting) · [中文](https://dmfh330.github.io/e2b-on-aks/zh/)

> This project is a community sample. It is not an official Microsoft or E2B product and comes with no official support. It is released under the [Apache-2.0](LICENSE) license.

Deploy a complete self-hosted [E2B](https://github.com/e2b-dev/runtime) environment on Azure Kubernetes Service with Terraform: the API, client-proxy, **multiple Firecracker sandbox nodes**, template build nodes, and managed services such as Redis and Blob. You bring your own PostgreSQL and provide its connection string in `.env` before deployment.

- Sandbox nodes form an autoscaling node pool (2–3 nodes by default): this project's `orch-autoscaler` scales out based on the hugepages used by sandboxes, and before scaling in it first stops a node from accepting new sandboxes, waits for the existing ones to finish, and only then deletes the node. Sandboxes are scheduled across nodes. Templates and snapshots are stored in Azure Blob, so a paused sandbox can be resumed on any node.
- **This project includes its own sandbox abuse monitoring** with two independent kinds of signals: **suspected mining (`Suspected mining`)** is based on sandbox resource metrics, and **suspected public network scan (`Suspected scan`)** is based on the outbound destination IPs and ports recorded by the node firewall, counting both allowed and blocked connections. The Dashboard shows results by Sandbox ID under **Sandboxes → Abuse monitoring**; after a sandbox ends, you can still review the scan evidence by time range under **Observability → Egress review**. See [rules and verification results](https://dmfh330.github.io/e2b-on-aks/abuse-monitoring).
- Ships with a **Dashboard** (Next.js + shadcn/ui, deployed to Azure Container Apps, public HTTPS, single-token authentication): view and manage sandboxes, orchestrator nodes, templates, and Azure resources in one place. The Observability page shows sandbox metrics, lifecycle events, host statistics, and service OTel metrics and logs from ClickHouse. It also supports read-only browsing of the E2B database tables and provides curl, CLI, and SDK examples (Quickstart). See [Dashboard](https://dmfh330.github.io/e2b-on-aks/dashboard).
- **This project's own node collector, `sandbox-node-collector`**: one Pod per sandbox node. `metrics` fills in per-sandbox disk throughput, IOPS, and network receive/transmit volume; `tracer` and `writer` capture and store outbound TCP firewall decisions. The two pipelines have independent switches and serve, respectively, resource charts and mining detection, and egress investigation and scan detection. See [observability architecture](https://dmfh330.github.io/e2b-on-aks/architecture#observability-data-flow).
- **Low-cost default configuration** ([estimated at about $818/month, including the on-demand Dashboard and fully private access, excluding usage such as your own PostgreSQL and traffic](https://dmfh330.github.io/e2b-on-aks/cost#azure-usage-cost-estimate)): system 1 × D4as_v6, orch 2 × D4s_v6, build 1 × D4ds_v6, AKS Free tier, non-HA Redis Balanced_B0, LRS storage, single-replica control plane. Stopping and starting the build pool on demand, with only 30 hours of builds per month, comes to about $644/month. For production, adjust according to [Operations](https://dmfh330.github.io/e2b-on-aks/operations#cost-eastus2-approximate-on-demand-prices).
- Azure resources created directly by Terraform are grouped in the `RESOURCE_GROUP` from `.env` (default `e2b-on-aks`). AKS nodes and the underlying Container Apps resources can live in managed resource groups that Azure creates automatically. See [Deployment](https://dmfh330.github.io/e2b-on-aks/deployment#resource-groups).

## Component ownership and update paths

**Official E2B open source capabilities and Azure managed services come first; this project adds something only when the existing capabilities cannot meet a requirement.** The current runtime is aligned with E2B Embed **v0.32.0**, using the released public images and binaries without modifying E2B source code.

| Ownership | What this solution uses | Update path |
|---|---|---|
| **Official E2B open source** | API, client-proxy, orchestrator, template-manager, envd, migrators, seed, and the upstream `tools` | Update [`charts/e2b/values.yaml`](charts/e2b/values.yaml) and `Chart.yaml` to the upstream Embed release, then deploy `platform` |
| **Azure managed** | AKS, VNet/NAT/load balancing, Azure Managed Redis, Blob, DNS, managed identities; the Dashboard uses ACR, Container Apps, and Log Analytics. You provide PostgreSQL; Azure Database for PostgreSQL Flexible Server is recommended | Terraform `bootstrap`, `infra`, and `dashboard` are maintained separately by resource; existing AKS clusters are upgraded following the [AKS upgrade procedure](https://dmfh330.github.io/e2b-on-aks/operations#aks-and-node-images) |
| **Built and adapted by this project** | Terraform and multi-node Helm configuration, `node-prep`, `orch-autoscaler`, `sandbox-node-collector`, Dashboard, and sandbox abuse monitoring | Update `platform` for the collector and node adaptations; update `dashboard` for abuse detection rules, scoring, and UI |

ClickHouse, Vector, OpenTelemetry Collector, Envoy Gateway, and cert-manager are third-party open source dependencies that use their own releases. For their versions and where to configure them, see [choosing the upgrade path by component](https://dmfh330.github.io/e2b-on-aks/operations#choosing-the-upgrade-path-by-component); for item-by-item ownership, see the [architecture document](https://dmfh330.github.io/e2b-on-aks/architecture#component-ownership).

```
Internet ─► Envoy Gateway (static public IP, *.domain wildcard certificate)
              ├─ api.<domain> ─► api ×1 ──(K8s Pod discovery, gRPC <nodeIP>:5008)─┐
              └─ *.<domain>   ─► client-proxy ×1 ──(<nodeIP>:5007)────────────────┤
                                                                                  ▼
                        [Azure] AKS orch node pool: each node runs [official E2B] orchestrator + Firecracker microVMs
                        [Azure] AKS build node pool: runs [official E2B] template-manager

Metrics data flow (each orch node):
  [official E2B] sandbox envd → orchestrator ── CPU, memory, disk capacity ───────────────────┐
  [this project] sandbox-node-collector (metrics) ─ disk throughput, IOPS, network rx/tx ─────┤
                                                                                              ▼
                        [third-party OSS] OpenTelemetry Collector → ClickHouse → [this project] Dashboard and abuse monitoring
                                                                                 hosted by [Azure] Container Apps
Egress audit (same Pod): TCP firewall decision → tracer → node queue → writer → ClickHouse → Dashboard suspected scans and historical review
  Shared: [Azure] Managed Redis, Blob (templates / build-cache) · PostgreSQL (bring your own)
```

## Quick start

For the full walkthrough, see the [Quickstart](https://dmfh330.github.io/e2b-on-aks/quickstart) on the documentation site.

```bash
az login
cp .env.example .env        # all deployment configuration lives here: at minimum set AZURE_SUBSCRIPTION_ID and PG_CONNECTION
scripts/deploy.sh check     # checks every .env variable plus subscription, region, VM sizes, and quota; lists failures and exits
scripts/deploy.sh           # bootstrap → infra → platform → dashboard, about 45–65 minutes
scripts/deploy.sh check-egress # after deployment, read-only check of egress IPs, LB rules, and NAT associations
scripts/deploy.sh output    # read-only: reprint the API address, API key, SDK environment variables, kubeconfig command, dashboard address and token at any time

eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
python3 -c "from e2b import Sandbox; s=Sandbox.create(); print(s.commands.run('uname -a').stdout)"
```

To verify multi-node operation, see [Multi-node verification](https://dmfh330.github.io/e2b-on-aks/verification). For an existing environment, run `scripts/deploy.sh infra-plan` first to preview changes. Change VM sizes and [switch to LB egress](https://dmfh330.github.io/e2b-on-aks/operations#switching-aks-egress) separately, keeping a rollback path for each.

## Documentation

The documentation is in English; Every page is also available in [Chinese](https://dmfh330.github.io/e2b-on-aks/zh/).

| Document | Contents |
|---|---|
| [Cost](https://dmfh330.github.io/e2b-on-aks/cost) | Comparison with official Azure BYOC, Azure usage cost, cost reduction options, and the scope of field tests |
| [Architecture](https://dmfh330.github.io/e2b-on-aks/architecture) | Components, networking, identity, multi-node mechanics, observability, and sandbox abuse monitoring architecture |
| [Abuse monitoring](https://dmfh330.github.io/e2b-on-aks/abuse-monitoring) | Sandbox abuse monitoring: coverage, detection and review process, test templates, and roadmap |
| [Deployment](https://dmfh330.github.io/e2b-on-aks/deployment) | Prerequisites, quota, `.env` configuration and pre-deployment checks, step-by-step deployment, domains and certificates, no-domain mode |
| [Operations](https://dmfh330.github.io/e2b-on-aks/operations) | Scaling, node maintenance, upgrading the E2B version, secret rotation, cost, teardown |
| [Dashboard](https://dmfh330.github.io/e2b-on-aks/dashboard) | Dashboard: features, authentication, deployment, configuration, local development, and extension |
| [Troubleshooting](https://dmfh330.github.io/e2b-on-aks/troubleshooting) | Common failures and troubleshooting commands |
| [Backup and recovery](https://dmfh330.github.io/e2b-on-aks/backup) | Backup, restore, and taking over from a new machine |
| [Multi-node verification](https://dmfh330.github.io/e2b-on-aks/verification) | Multi-node verification steps |
| [Field reports](https://dmfh330.github.io/e2b-on-aks/reports/) | Field test reports for each VM size |

## Directory layout

```
terraform/bootstrap/  remote state storage account (local state, one-time)
terraform/infra/      RG, VNet/NAT, AKS (system/orch/build), Redis, Blob, DNS, identities and RBAC
terraform/platform/   Envoy Gateway, cert-manager, key Secret, E2B chart
terraform/dashboard/  ACR (builds the dashboard image), Container Apps environment and app, managed identity
charts/e2b/           E2B Helm chart (Gateway routes, api, client-proxy, orchestrator, template-manager, ClickHouse, Vector,
                      otel-collector, sandbox-node-collector, Jobs)
dashboard/            management console (Next.js + shadcn/ui, Bun, Dockerfile)
scripts/              deploy.sh, destroy.sh (lib/env.sh: .env loading and checks), verification scripts verify-*.py,
                      egress audit profile derivation derive-egress-profile.py, abuse monitoring test templates,
                      all offline checks check.sh
tests/                offline unit tests
docs/                 documentation (English)
docs/zh/              documentation (Chinese)
references/           reference material and comparison tests (not part of this project's code, not deployed)
```

## Notes

- Terraform state contains the PostgreSQL connection string, Redis keys, and team API keys. It is kept in a storage account with shared keys disabled and can be accessed only through Entra ID. `.env`, the bootstrap local state, and `terraform/backend.hcl` exist only on the deployment machine and are listed in `.gitignore`; do not commit them. For how to back them up, see [Backup and recovery](https://dmfh330.github.io/e2b-on-aks/backup).
- Sandbox nodes use the kubelet managed identity to access Blob. `imds-guard` blocks ordinary Pods from borrowing that identity through IMDS; privileged and hostNetwork Pods are not restricted. See "Security notes" in the architecture document.
