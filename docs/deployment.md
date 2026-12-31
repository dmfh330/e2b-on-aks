# Deployment

**English** | [简体中文](zh/deployment.md)

The deployment is organized by [component ownership](architecture.md#component-ownership): `bootstrap` and `infra` create the Azure infrastructure, `platform` deploys the official E2B release artifacts, third-party open source dependencies and this project's adaptation components on AKS, and `dashboard` uses Azure managed services to build and run this project's console. To update an existing deployment, see [Choosing the upgrade path by component](operations.md#choosing-the-upgrade-path-by-component).

## Prerequisites

| Tool | Version |
|---|---|
| Azure CLI | `az login` completed, with an account that has Owner on the target subscription (role assignments need to be created) |
| Terraform | ≥ 1.11 (the subnet NSGs use write-only arguments; verified with 1.17.3) |
| kubelogin | ≥ 0.1 (AKS has local accounts disabled; kubectl / Terraform use it to obtain Entra ID tokens) |
| Bash, kubectl, Python 3.10+ | Required by the deployment scripts. Use Linux or WSL with GNU tools. |
| Helm, `uv`, `jq` | Chart checks, SDK verification and maintenance tasks |

**Quota** (default deployment in eastus2; the default sizes are chosen as the "cheapest combination that works"):

| VM family | Use | vCPU (minimum → maximum) |
|---|---|---|
| Standard DSv6 Family | orch 2–3 × D4s_v6 | 8 → 12 |
| Standard DDSv6 Family | build 1 × D4ds_v6 | 4 → 4 |
| Standard Dav6 Family | system 1–2 × D4as_v6 | 4 → 8 |
| Total Regional vCPUs | Total | 16 → 24 |

`scripts/deploy.sh check` verifies the quotas above online, and whether the VM sizes are restricted in this subscription, so you don't need to look them up manually.

**VM size requirements**: sandbox nodes (orch, build) must support nested virtualization (`/dev/kvm`), using Intel series such as Dv6/Ddsv6 or Ev6/Edsv6. Sizes with `d` have a local temporary disk; they can only be estimated as having no separate OS disk cost if the AKS pool's `osDiskType` is `Ephemeral`. Some subscriptions disable the B series and v5 series, so the defaults use v6. The system nodes don't run sandboxes and use the cheaper AMD `D4as_v6` (at least 4 vCPU / 16 GiB).

## Configuration (`.env`)

**All configuration needed for deployment is in `.env` at the repository root**; `terraform.tfvars` is no longer used. If `terraform.tfvars`, `*.auto.tfvars` or `*.tfvars.json` appears in any module, the script exits with an error (these files take precedence over the `TF_VAR_*` exported from `.env`, which would defeat the checks).

```bash
cp .env.example .env      # see the comments in .env.example for each variable's meaning and allowed values
vi .env                   # fill in at least AZURE_SUBSCRIPTION_ID and PG_CONNECTION
scripts/deploy.sh check   # check only, no deployment
```

**Every key in `.env.example` must be present in `.env`**; optional ones may be left empty (`""`). A variable of the same name already set in the environment takes precedence over `.env`.

Start with `.env.example` and replace matching settings using the files below. These files contain **overrides**; `.env` remains the deployment file. The Bash scripts source it, so review changes before running them. Set `E2B_LANG=zh` in your shell for Chinese deployment messages.

| Example | Use |
|---|---|
| [Evaluation](../examples/evaluation.env.example) | The four-node baseline. Use plain HTTP only for temporary tests with disposable data. |
| [Production reference](../examples/production.env.example) | New clusters: two system nodes, replicated services, Standard tier, HA Redis, ZRS, alerts and restricted access. Supply DNS and network settings. Budget extra capacity and test failover. ClickHouse remains single-replica and the Dashboard uses a shared operator token. |
| [Private data access](../examples/private-network.env.example) | Add to either example when the deployment host has private routes and DNS. SDK and Dashboard ingress remain public. |
| [Entra roles](../examples/entra.env.example) | Optional single-tenant registration and per-user audit. Requires directory permissions. Review [build controls](advanced.md) before granting operator access. |
| [Multiple zones](../examples/multi-zone.env.example) | New deployments only. Seven VMs minimum with three zones; confirm regional quota and costs first. |

On existing environments, review `scripts/deploy.sh infra-plan` and the [operations guide](operations.md) before changing HA, storage, VM size or egress. See [costs](cost.md) before creating resources.

| Variable | Default | Description |
|---|---|---|
| `AZURE_SUBSCRIPTION_ID` | — | Required, UUID |
| `AZURE_LOCATION` | `eastus2` | Region short name |
| `RESOURCE_GROUP` | `e2b-on-aks` | Resource group that holds all resources; see the next section |
| `NAME_PREFIX` | `e2b` | Resource name prefix |
| `EXTRA_TAGS` | `""` | Additional tags (JSON object). `Cogscontrol`, `CostControl`, `SecurityControl` = `Ignore` are mandatory tags that are always applied and cannot be overridden |
| `DOMAIN` | `""` | For example `e2b.example.com`. If empty, `<ingressIP>.sslip.io` + HTTP is used |
| `ACME_EMAIL`, `ACME_SERVER` | `""`, Let's Encrypt production | Used when `DOMAIN` is set |
| `KUBERNETES_VERSION` | `1.37` | Must be a version supported by `az aks get-versions` in the region |
| `AKS_AVAILABILITY_ZONES` | `""` | Optional for new clusters. Use 2–3 distinct zones, e.g. `1,2,3`. Raise both system and sandbox minimums to at least the zone count. |
| `AKS_SKU_TIER` | `Free` | `Free` has no control plane SLA; `Standard` is recommended for production (about $73/month) |
| `AKS_CILIUM_ENABLED` | `false` | `true` uses the AKS-managed Azure CNI Powered by Cilium data plane and network policy engine, keeping Overlay. Verify on a new cluster first; switching an existing cluster may recreate nodes or the cluster, so review the plan, and drain and back up before migrating. Enabling the engine does not create isolation rules automatically, nor does it replace the sandbox firewall on the host. |
| `AKS_OUTBOUND_TYPE` | `userAssignedNATGateway` | By default AKS and the Dashboard share a NAT; `loadBalancer` uses separate static egress from a Standard LB. For existing deployments, follow the [phased switch](operations.md#switching-aks-egress) |
| `AKS_LB_OUTBOUND_PORTS` | `4096` | SNAT ports per node on the LB. `0` uses Azure's automatic allocation; a positive number must be a multiple of 8, and the total across all nodes (including upgrade surge) must be ≤ 64000 |
| `EGRESS_MIGRATION` | `false` | `true` keeps both the old and new egress IPs and the Dashboard's NAT, for migration or rollback. Leaving it enabled long term still incurs gateway and extra IP charges |
| `API_SERVER_AUTHORIZED_IP_RANGES` | `""` | Comma-separated public CIDRs; restricting to the deployment machine's egress IP is recommended |
| `ADMIN_GROUP_OBJECT_IDS` | `""` | Comma-separated Entra group IDs of cluster administrators |
| `SYSTEM_POOL_*` | `Standard_D4as_v6`, 1–2 | `MIN_COUNT` ≥ 1 |
| `ORCH_POOL_*` | `Standard_D4s_v6`, 2–3 | **`MIN_COUNT` must be ≥ 2** (multi-node). Changing the VM size of an existing pool requires draining first; you can't just edit the variable and deploy |
| `ORCH_POOL_ROTATION_ENABLED` | `false` | Enable only when [rotating the VM size of an existing orch pool](operations.md#rotating-the-orch-vm-size). For a new cluster, just choose `ORCH_POOL_VM_SIZE` |
| `ORCH_AUTOSCALE_*` | `true`, headroom `6` GiB, scale-down wait `15` minutes, drain timeout `75` minutes | Autoscaling of orch nodes (range taken from `ORCH_POOL_MIN_COUNT`–`MAX_COUNT`); see [Sandbox node autoscaling](operations.md#sandbox-node-autoscaling-orch-pool) |
| `BUILD_POOL_*` | `Standard_D4ds_v6`, 1–1 | `MIN_COUNT` ≥ 1 (template builds depend on it) |
| `SANDBOX_HUGEPAGES` | `3072` (6 GiB) | Number of 2 MiB pages reserved on each sandbox node; must not exceed half the memory of the orch/build size. It determines the total sandbox memory that can run concurrently on one node |
| `TEAM_CONCURRENT_SANDBOXES` | `24` | Maximum number of concurrently running sandboxes per team (upstream default 10), written to the E2B database after every apply and effective within 5 minutes; the check warns if it exceeds the sandbox node pool's capacity, see [Team concurrency limit](operations.md#team-concurrency-limit) |
| `VNET_CIDR`, `SUBNET_*_CIDR`, `POD_CIDR`, `SERVICE_CIDR`, `DNS_SERVICE_IP` | `10.40.0.0/16` etc. | Subnets must be inside the VNet and not overlap each other; the VNet, Pod and Service ranges must not overlap |
| `REDIS_SKU` | `Balanced_B0` | The cheapest Managed Redis size |
| `REDIS_HIGH_AVAILABILITY` | `false` | `true` is recommended for production (doubles the cost). **Changing it after deployment recreates Redis**: the state of running sandboxes is lost and access keys change. Drain sandboxes first; the deploy script asks for confirmation |
| `REDIS_LOCATION` | `""` (same as the cluster) | Use a nearby region when Redis capacity is insufficient in the region (during verification eastus2 had no capacity, so `eastus` was used). The private endpoint is still in the cluster VNet; cross-region latency is about 1–2 ms |
| `STORAGE_REPLICATION` | `LRS` | May be changed to `ZRS` for production. Some switches (such as LRS→GZRS) require recreating the account and lose all templates and snapshots; the deploy script rejects them outright |
| `STORAGE_PUBLIC_NETWORK_ACCESS` | `true` | See "Organization policy disables public network access" below |
| `STATE_PE_SUBNET_ID`, `STATE_PE_LOCATION`, `STATE_PE_DNS_ZONE_ID` | `""` | Private endpoint for the state account; set all three or leave all three empty |
| `ALERT_EMAIL` | `""` | Optional Azure Monitor [alerts](operations.md#alerts) |
| `OPS_ALERT_WEBHOOK_URL` | `""` | Optional sensitive HTTPS receiver for the [operational CronJob](advanced.md#operational-webhook) |
| `PG_CONNECTION` | — | Required, connection string of your own PostgreSQL; see below |
| `DASHBOARD_TOKEN` | `""` | Generated automatically in shared-token mode. Leave empty for Entra. |
| `DASHBOARD_AUTH_MODE`, `DASHBOARD_ENTRA_ROLES` | `token`, `""` | Use `entra` with a JSON map of user/group object IDs to roles. See [sign-in](advanced.md#microsoft-entra-sign-in). |
| `DASHBOARD_BUILD_CONTROL` | `false` | Enable [build windows](advanced.md#build-windows) for Entra administrators after configuring the reaper. |
| `DASHBOARD_MIN_REPLICAS` | `0` | Scales to zero when idle; the first HTTP request may cold start. Set to `1` to restore a single always-on replica |
| `DASHBOARD_POSTGRES_MODE` | `nat` | `nat` requires the Dashboard to have a fixed NAT egress; before removing the NAT, choose `private` (private network verified) or `disabled` (only turns off the direct Database connection). Does not change the AKS PostgreSQL configuration |
| `DASHBOARD_ALLOWED_IP_RANGES` | `""` | Public CIDRs allowed to access the dashboard, comma-separated; empty means no restriction |
| `E2B_VALUES` | `""` | JSON object that overrides chart values, for example `{"api":{"replicas":2},"clientProxy":{"replicas":2}}` |

### Pre-deployment checks

`scripts/deploy.sh check` runs the preflight checks without creating resources. Deployment stages check their prerequisites before applying changes. `output` only reads existing outputs, and `check-egress` checks routing separately.

- **Tools**: `terraform`, `az`, `kubelogin`, `kubectl`, `python3`, and `az login` completed.
- **Offline checks**: every key is defined, required items are non-empty and no `<...>` placeholders remain; format of UUIDs, region names, resource group names, domain, email, Kubernetes version, node counts, enum values and booleans; CIDR containment and overlap; valid JSON; `PG_CONNECTION` format (a warning if `sslmode` is missing).
- **Service addresses**: `SERVICE_CIDR` must accommodate offsets 200–202 for Vector, ClickHouse and OTel. You can supply explicit `E2B_VALUES.fixedClusterIPs` on initial installation. Addresses must be distinct and usable in that subnet, excluding its first service address and `DNS_SERVICE_IP`. Preserve existing Service IPs on upgrades.
- **Online checks (read-only)**: subscription, region, provider registration, resource group ownership and region, `backend.hcl`, private endpoint subnet and DNS zone. An unresolved PostgreSQL host generates a warning.
- **Compute checks** (`check`, `infra-plan`, `infra`, `all`): check Kubernetes availability for new clusters, SKU restrictions, system pool size and hugepage capacity. For each family and regional vCPUs, compare free quota with the increase required beyond already running nodes of the same pool and SKU. VM rotation budgets for an additional pool. Stopped pools receive no credit. Insufficient quota for minimum capacity blocks deployment; insufficient quota for maximum capacity issues a warning. `bootstrap`, `platform` and `dashboard` skip this check. Quota does not guarantee regional stock.
- **Authentication method checks (read-only)**: PostgreSQL password authentication and Redis access keys are still Enabled. E2B can only connect to these two with a password and a key; if organization policy has disabled them, a warning is shown and nothing is modified. The PostgreSQL server is taken from `POSTGRES_SERVER_ID`, or looked up in the subscription by the host name in the connection string if not set; skipped for Redis on a first deployment, when it doesn't exist yet.

`scripts/destroy.sh` also reads `.env` and runs the offline checks.

## Resource groups

The Azure resources that this solution creates directly with Terraform are all in **one resource group**, whose name is set in `.env` at the repository root:

```bash
RESOURCE_GROUP="e2b-on-aks"   # default
```

- bootstrap creates the resource group, and creates the Terraform state storage account (and optionally a private endpoint) in it; infra references it through a data source, and the network, AKS, managed identities, Redis, Blob, DNS, public IPs, NAT gateway and so on are all created in it; in platform, the Envoy proxy's LoadBalancer Service also binds by name to the ingress public IP in it.
- `deploy.sh`/`destroy.sh` read `RESOURCE_GROUP` (the environment variable wins if already set), pass it to bootstrap and infra as `TF_VAR_resource_group_name`, and use it as platform's `state_resource_group_name`.
- Underlying resources managed automatically by Azure may be in separate resource groups: the AKS node VMSS, managed disks, node NICs and so on are in `<RESOURCE_GROUP>-aks-nodes`; the Container Apps environment may also create a managed resource group for underlying network resources. Azure services manage them along with the main resources.
- Don't change `RESOURCE_GROUP` after deployment: if the state resource group recorded in `backend.hcl` doesn't match `.env`, `deploy.sh` exits immediately. If you really need to change it, first run `scripts/destroy.sh --all` with the original value, then rename and redeploy.
- `scripts/destroy.sh` only destroys dashboard, platform and infra, keeping the resource group and state account; the resource group is only deleted with `--all`. If the resource group contains resources not managed by Terraform, azurerm refuses to delete it and lists them; after confirming, clean them up manually and retry.

## PostgreSQL (bring your own)

You provide PostgreSQL before deployment; on Azure, Azure Database for PostgreSQL Flexible Server is the preferred choice. You are responsible for creating, backing up, maintaining and upgrading the database. This repository only takes the connection string through `.env` and runs E2B's schema migrations (`.env` contains the database password; don't commit it to git):

```bash
cp .env.example .env
# RESOURCE_GROUP="e2b-on-aks"   # resource group for all Azure resources; see the previous section
# PG_CONNECTION="postgresql://<user>:<password>@<server>.postgres.database.azure.com:5432/e2b?sslmode=verify-full"
```

If `PG_CONNECTION` is already set in the environment, the environment variable wins. `deploy.sh` checks it before deploying and exits immediately if it is missing or malformed. The connection string is written to `POSTGRES_CONNECTION_STRING` in the Kubernetes Secret `e2b-secrets`, which api, db-migrator and seed all use.

Database requirements:

| Requirement | Description |
|---|---|
| The database already exists | For example `e2b`. E2B's migrations create tables in this database; a dedicated database is recommended when the server is shared with other applications |
| Extensions `btree_gin`, `unaccent` | The upstream migrations run `CREATE EXTENSION`. Azure Flexible Server must first allow them in the server parameter `azure.extensions` (keep the existing values and append): `az postgres flexible-server parameter set -g <rg> -s <server> -n azure.extensions -v "<existing values>,BTREE_GIN,UNACCENT"` |
| `CREATEROLE` privilege | The upstream migrations run `GRANT ... TO postgres`. Azure Flexible Server has no `postgres` role, so db-migrator's init container creates a NOLOGIN role with that name. The Flexible Server administrator account has this privilege by default |
| Network reachability | Public access: deploy infra first, add `terraform -chdir=terraform/infra output -raw aks_egress_ip` to the server firewall, then deploy platform. Older infra only has `nat_egress_ip`. The Dashboard needs to be [checked separately](dashboard.md#database-page). Private access: the server's VNet must be connected to the cluster VNet with non-overlapping addresses, and the private DNS zone must be linked to the cluster VNet |
| TLS | `sslmode=verify-full` is recommended. The upstream images ship with system CAs; the psql init container uses the system CAs automatically (`PGSSLROOTCERT=system`) for `verify-ca`/`verify-full` when `sslrootcert` isn't specified |
| Password encoding | Characters such as `@`, `:`, `/`, `#`, `?`, `%` in the password must be URL encoded |

Before deploying, you can verify connectivity and the extension settings from the deployment machine (requires docker):

```bash
set -a; . ./.env; set +a
docker run --rm -e PGSSLROOTCERT=system postgres:19.0-alpine \
  psql "$PG_CONNECTION" -Atc "select version(); show azure.extensions;"
```

## One-command deployment

```bash
scripts/deploy.sh            # same as running bootstrap, infra, platform, dashboard in order
scripts/deploy.sh infra      # run only one stage
scripts/deploy.sh output     # API URL, kubeconfig command, SDK setup command and Dashboard URL
```

| Stage | Duration | Contents |
|---|---|---|
| bootstrap | 1 minute | The single resource group (`RESOURCE_GROUP` in `.env`, default `e2b-on-aks`) and the state storage account (local state; keep `terraform/bootstrap/terraform.tfstate` safe); generates `terraform/backend.hcl` |
| infra | 15–25 minutes | Azure native resources: AKS and node pools, virtual network, NAT, identities, Managed Redis, Blob and so on; Redis is usually the slowest |
| platform | 15–30 minutes | Official E2B images and artifacts, third-party Helm dependencies and this project's own collector; the first install waits for sandbox nodes to be ready and builds the `base` template |
| dashboard | 5–10 minutes | Builds this project's image in ACR from `dashboard/Dockerfile` (the deployment machine doesn't need Docker) and runs it on Azure Container Apps; see [dashboard.md](dashboard.md) |

## Step-by-step deployment

```bash
scripts/deploy.sh check       # check .env and the Azure environment only
scripts/deploy.sh bootstrap   # resource group + state account, generates terraform/backend.hcl
scripts/deploy.sh infra-plan  # preview changes and migration protection checks, no apply
scripts/deploy.sh infra
scripts/deploy.sh platform
scripts/deploy.sh dashboard
scripts/deploy.sh check-egress # read-only check of the actual AKS egress, subnet NAT and LB rules in Azure (run after Envoy is installed)
```

Each stage runs the applicable checks and exports `TF_VAR_*` from `.env` via `export_tf_vars` in `scripts/lib/env.sh`. Run `scripts/deploy.sh output --show-secrets` only in a private terminal to display the SDK environment and, in shared-token mode, Dashboard token. To retrieve a single value, use a named Terraform output. Keep the display out of logs and screen recordings.

**Upgrading from earlier versions (Dashboard joins the VNet)**: the Dashboard's Observability page reads ClickHouse through the VNet, so infra adds the `snet-dashboard` subnet (`SUBNET_DASHBOARD_CIDR` in `.env`, default `10.40.10.0/27`, at least /27, not overlapping other subnets), and platform adds a ClickHouse internal load balancer and a read-only account. Upgrade in the order infra → platform → dashboard. Adding a subnet to the Container Apps environment **recreates the environment**, so the dashboard URL (`*.azurecontainerapps.io`) changes; run `scripts/deploy.sh output` to see the new URL. The sign-in token stays the same.

## Organization policy disables public network access (fully private deployment)

Some tenants have policies (Modify effect) that force `publicNetworkAccess` of newly created storage accounts to `Disabled`. The symptom is that `terraform init` reports `403 AuthorizationFailure`, and the value is still `Disabled` after running `az storage account update --public-network-access Enabled`.

How to handle it:

1. **State account**: set `STATE_PE_SUBNET_ID`, `STATE_PE_LOCATION` and `STATE_PE_DNS_ZONE_ID` in `.env` to create the private endpoint in the VNet of the deployment machine, referencing a `privatelink.blob.core.windows.net` zone already linked to that VNet. Then rerun `scripts/deploy.sh bootstrap` and confirm that `getent hosts <account>.blob.core.windows.net` resolves to a private IP.
2. **Template storage account**: AKS nodes always access it through a private endpoint in the VNet. With the `STATE_PE_*` from step 1 set, infra also creates a private endpoint `pe-<prefix>-blob-client` for the template storage account in the same subnet. `COPY` file uploads from the deployment machine and from SDK clients in that VNet then go over the private network, and `STORAGE_PUBLIC_NETWORK_ACCESS` can be set to `"false"`. Clients outside the VNet need to connect to it through VPN or peering, otherwise builds with local files fail.
3. **PostgreSQL**: set `POSTGRES_SERVER_ID` (the Flexible Server resource ID) in `.env`. infra creates a private endpoint in `snet-private-endpoints` and a `privatelink.postgres.database.azure.com` zone linked to this VNet. The API, db-migrator and Dashboard go over the private network with the original connection string, unaffected even if public access to the database is disabled; the server's own public network settings don't change. After verifying, set `DASHBOARD_POSTGRES_MODE` to `private` so it no longer depends on the NAT egress and database firewall. The deployer needs permission to approve private endpoint connections on the server, otherwise the connection stays pending approval.
4. **Redis**: always accessed through a private endpoint, with public access disabled.

After these steps, the storage, database and Redis accessed at runtime don't depend on public networking, and no external scheduled job is needed to restore public access. The Dashboard's ACR is on the Basic tier, which doesn't support disabling public access, so organization policy can't change it. Each private endpoint is about $7.3/month.

## Organization policy automatically attaches NSGs to subnets

Some tenants have policies that automatically associate an empty NSG (with a name like `vnet-e2b-snet-system-nsg-eastus2`) with subnets that have none. Its default rule `DenyAllInbound` blocks traffic from the internet to the ingress (Envoy Gateway), so access to the API and sandbox addresses from the internet times out (everything inside the cluster is healthy, and the dashboard reports `E2B API: The operation timed out.`).

infra therefore explicitly associates a Terraform-managed NSG with each of the four subnets (`nsg-<NAME_PREFIX>-system`/`-sandbox`/`-private-endpoints`/`-dashboard`): the system subnet allows TCP 80/443 from Internet to the ingress public IP, and the other three keep only the default rules (the Dashboard's public ingress is hosted by Container Apps and doesn't pass through this NSG). The subnet NSG is set with the write-only argument `network_security_group_id_wo`, which is why Terraform ≥ 1.11 is required.

After the association, the empty NSGs previously created by the policy become unassociated and remain in the resource group. After confirming they're no longer used you can delete them manually; otherwise `scripts/destroy.sh --all` is refused when deleting the resource group:

```bash
az network nsg list -g e2b-on-aks --query "[?subnets==null].name" -o tsv
az network nsg delete -g e2b-on-aks -n <name>
```

## Domain and certificates

With `DOMAIN` set, infra creates an Azure DNS zone with A records `api` and `*` pointing to the ingress IP.

1. `terraform -chdir=terraform/infra output dns_name_servers`. In the parent domain (registrar or parent DNS zone), add NS records for this subdomain pointing to these four servers.
2. platform installs cert-manager and a ClusterIssuer, and `Certificate e2b-wildcard` issues `<domain>` and `*.<domain>` through DNS-01.
3. Check: `kubectl -n e2b get certificate`; READY=True is all you need. It stays pending until the NS delegation takes effect, and is usually issued within a few minutes after delegation.

When debugging certificates, first set `ACME_SERVER="https://acme-staging-v02.api.letsencrypt.org/directory"` to avoid hitting Let's Encrypt rate limits.

To add a domain after deployment: set `DOMAIN` in `.env`, then rerun infra and platform in turn. SDK clients switch to the new `sdk_env`.

## Domainless mode (for verification)

With `DOMAIN=""`:

- API: `http://api.<ingressIP>.sslip.io` (sslip.io resolves any `*.<ip>.sslip.io` to that IP).
- Sandboxes: the SDK sets `E2B_SANDBOX_URL=http://<ingressIP>`; envd requests carry the `E2b-Sandbox-Id` header, and the hostname-less `sandbox` route on the Gateway hands them to client-proxy.
- Custom ports: `http://<port>-<sandboxID>.<ingressIP>.sslip.io`.

`terraform -chdir=terraform/platform output -raw sdk_env` prints the corresponding environment variables.

## Accessing the cluster

```bash
az aks get-credentials -g e2b-on-aks -n aks-e2b   # -g is RESOURCE_GROUP from .env
kubelogin convert-kubeconfig -l azurecli
kubectl -n e2b get pods -o wide
```
