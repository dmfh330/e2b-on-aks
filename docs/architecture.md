# Architecture

**English** | [简体中文](zh/architecture.md)

## Component ownership

This solution runs sandboxes with **official E2B open source capabilities** first, and hosts the infrastructure on **Azure managed services** first. Only when official capabilities or the default deployment model cannot cover AKS multi-node, per-sandbox diagnostics, or operational needs is the gap filled in this project's deployment configuration or in separate components. Component ownership is determined by **where the code comes from**; where it is hosted is listed separately. For example, the Dashboard is this project's code, and Azure Container Apps is its managed runtime environment.

| Ownership | Scope | What this project maintains |
|---|---|---|
| **Official E2B open source** | API, client-proxy, orchestrator, template-manager, envd, `db-migrator`, `clickhouse-migrator`, seed, `tools`, and `node-e2b`; Firecracker, kernel, and BusyBox are those selected by the E2B Embed release artifacts. SDK / CLI come from `e2b-dev/E2B`. | Pins images and artifacts by release version; connects AKS service discovery, Azure data services, and identities in Helm. E2B source is not forked, and the official CPU, memory, and disk capacity metrics are still collected by `envd` and the orchestrator. |
| **Azure managed** | AKS managed Kubernetes, node pools, and Azure CNI Overlay; Azure VNet, NAT, Load Balancer, DNS/Private DNS, Private Endpoint, Managed Redis, Blob, managed disks, Entra ID/managed identities; the Dashboard uses ACR, Container Apps, and Log Analytics. | Terraform manages resources, sizes, networking, and role assignments. You provide PostgreSQL; Azure Database for PostgreSQL Flexible Server is recommended. This project only takes the connection string and runs the E2B database migrations. |
| **Built and adapted by this project** | Multi-node deployment configuration in `terraform/` and `charts/e2b/`; node initialization and scale-in protection in `node-prep`; sandbox node autoscaling in `orch-autoscaler`; disk and network metrics and TCP firewall audit in `sandbox-node-collector`; the management console and [sandbox abuse monitoring](#sandbox-abuse-monitoring) in `dashboard/`; verification scripts and test templates in `scripts/`. | This project maintains this code and configuration. `node-prep` reuses the upstream `host-setup.sh`; the metrics container uses the upstream `tools` image; the egress audit observes firewall decisions on the node. None of them modifies E2B binaries. |

**Third-party open source dependencies**: ClickHouse, Vector, and OpenTelemetry Collector are deployed to AKS by this solution, reusing the E2B Embed integration approach; Envoy Gateway and cert-manager use their own Helm charts. Azure provides underlying services such as AKS, load balancing, disks, and DNS, while these open source workloads themselves are still deployed and upgraded by this solution. For example, `otel-collector` uses the official OpenTelemetry image, E2B Embed provides the reference configuration, and this project maintains a separate Deployment, OTLP/HTTP ingestion, and ClickHouse per-database configuration.

```mermaid
flowchart LR
    subgraph AZURE["Azure managed · declared in Terraform"]
        AKS["AKS · system / orch / build node pools"]
        DATA["Azure Managed Redis / Blob / Managed Disks"]
        NETWORK["VNet / NAT / Load Balancer / DNS / managed identities"]
        APPS["ACR / Container Apps / Log Analytics"]
    end
    subgraph E2B["Official E2B open source · release artifacts"]
        RUNTIME["API / client-proxy / orchestrator / template-manager / envd"]
    end
    subgraph PROJECT["Maintained by this project · fills deployment and operations gaps"]
        ADAPT["Multi-node Helm configuration / node-prep / orch-autoscaler"]
        SAMPLER["sandbox-node-collector"]
        DASHBOARD["Dashboard / sandbox abuse monitoring"]
    end
    OSS["Third-party open source · deployed on AKS<br/>ClickHouse / Vector / OpenTelemetry / Envoy Gateway / cert-manager"]
    PG["PostgreSQL · bring your own<br/>Azure PostgreSQL Flexible Server recommended"]

    AKS -->|"hosts"| RUNTIME
    AKS -->|"hosts"| OSS
    AKS -->|"hosts"| SAMPLER
    APPS -->|"builds and hosts"| DASHBOARD
    NETWORK --> AKS
    ADAPT -->|"deployment and node initialization"| RUNTIME
    RUNTIME -->|"catalog and shared storage"| DATA
    RUNTIME -->|"E2B database"| PG
    RUNTIME -->|"official resource metrics and logs"| OSS
    SAMPLER -->|"per-sandbox disk I/O, network throughput, and firewall decisions"| OSS
    OSS -->|"read-only observability data"| DASHBOARD
```

When updating a component, first confirm where its code comes from and where it is deployed, then see [choosing the upgrade path by component](operations.md#choosing-the-upgrade-path-by-component). When new upstream capabilities can cover an existing gap, verify the interface, metric definitions, and multi-node behavior before deciding whether to replace this project's supplementary component. For example, to retire the custom collector in the future, you would first need to verify that native E2B metrics provide read/write throughput, IOPS, and receive/transmit traffic by Sandbox ID, and switch the Dashboard and scoring to the new data source.

## Components and placement

The [optional operating features](advanced.md) reuse the system pool. A five-minute `ops-monitor` CronJob reads service counters and ClickHouse disk capacity. For build controls, the Dashboard uses its managed identity and the AKS server CA to read and update ConfigMaps in `e2b-build-control`. Only the existing reaper submits Azure node-pool operations. Single-tenant Entra login uses a federated credential on the console identity. The default deployment creates no Entra application or build-control namespace.

| Component | Form | Node pool | Description |
|---|---|---|---|
| api | Deployment ×1 (adjustable) | system | REST API (:3000) and internal gRPC (:5009). Discovers sandbox nodes by listing Pods through the Kubernetes API |
| client-proxy | Deployment ×1 (adjustable) | system | Sandbox traffic entry point; routes by `<port>-<sandboxID>.<domain>` or the `E2b-Sandbox-Id` header to `:5007` on the node hosting the sandbox |
| orchestrator | DaemonSet | orch | One per node; manages the Firecracker microVMs on that node |
| template-manager | DaemonSet | build | Builds templates (rootfs + memory snapshot) and writes the output to Blob |
| node-prep | DaemonSet | orch, build | Reserves hugepages, loads nbd, restarts kubelet when necessary, and annotates the node to prevent cluster-autoscaler scale-in (on orch nodes the annotation is removed only after orch-autoscaler has drained them) |
| orch-capacity | Deployment (replica count set by orch-autoscaler) | orch | Placeholder pause Pods; anti-affinity ensures at most one per node in the regular pool. When replicas exceed schedulable nodes, Pending Pods appear and trigger cluster-autoscaler to scale out |
| orch-autoscaler | Deployment ×1 | system | This project's scaling controller: computes the target node count from the hugepages demand reported by `/nodes` plus headroom, and increases orch-capacity to scale out; to scale in it sets a node to `standby`, removes scale-in protection once its sandboxes are gone, and lets cluster-autoscaler delete it. See [sandbox node autoscaling](operations.md#sandbox-node-autoscaling-orch-pool) |
| ClickHouse | StatefulSet ×1 (Standard SSD 32Gi; the `e2b-disk` StorageClass is created by platform and tags the disk with this deployment's tags) | system | Sandbox metrics and logs |
| Vector | Deployment ×1 (adjustable) | system | Receives orchestrator/envd logs and writes them to ClickHouse |
| otel-collector | Deployment ×1 | system | Third-party OpenTelemetry Collector (`otel/opentelemetry-collector-contrib`), using the E2B Embed reference configuration adapted by this project. gRPC :4317 receives E2B service metrics; HTTP :4318 receives metrics from the custom collector. `e2b.*` is written to the E2B metrics tables, everything else to the `otel` database. Can be disabled with `otelCollector.enabled=false` |
| sandbox-node-collector | DaemonSet | orch | One Pod per node. `metrics` reads disk and network counters from the host every 5 seconds and writes them to ClickHouse through OTel; `tracer` captures E2B TCP firewall decisions, and `writer` writes them directly to ClickHouse. Permissions, switches, and queues are separated per container. See [configuration and health checks](operations.md#sandbox-node-collector-sandbox-node-collector) |
| db-migrator / clickhouse-migrator / seed / team-limits / base-template | Helm hook Job | system | Migrations (including creating the NOLOGIN `postgres` role), writing the team and API key, writing the team concurrency limit, building the `base` template |
| Envoy Gateway | Helm (controller) + E2B chart (`Gateway`, `HTTPRoute`) | system | Gateway API entry point; the LoadBalancer Service of the Envoy proxy (2 replicas) is bound to the static public IP created by Terraform |
| cert-manager | Helm (only when a domain is configured) | system | Let's Encrypt DNS-01; issues `<domain>` and `*.<domain>` |
| Dashboard | This project's image, Azure Container Apps | Outside the AKS cluster | Manages sandboxes and nodes through the E2B API; queries ClickHouse read-only over the VNet and provides resource charts, abuse alerts, and review evidence |

External services:

| Service | Configuration | Access |
|---|---|---|
| PostgreSQL (bring your own) | Not created by this solution. The connection string comes from `PG_CONNECTION` in `.env` and is written to `POSTGRES_CONNECTION_STRING` in the Secret; for requirements see "PostgreSQL (bring your own)" in the deployment document | With public access, allow `aks_egress_ip` and check the Dashboard separately; with private access, it must be reachable from the cluster VNet |
| Azure Managed Redis | Balanced_B0 non-HA by default (`REDIS_SKU` and `REDIS_HIGH_AVAILABILITY` in `.env`), NoCluster, TLS :10000 | Private endpoint (privatelink.redis.azure.net) |
| Storage Account (LRS by default, `STORAGE_REPLICATION`) | Containers `templates` and `build-cache`, shared keys disabled | Private endpoint (privatelink.blob.core.windows.net) + Entra ID |

For a production deployment, check how replicas are distributed across system nodes. The multi-replica API, client-proxy and Vector configurations prefer separate hosts and emit disruption budgets. See the [operational trade-offs](operations.md#cost-eastus2-approximate-on-demand-prices).

## How multi-node works

The upstream `embed/kubernetes` packs all components into a single StatefulSet, which can only run on one node. This solution splits it apart and relies on three capabilities that upstream already supports:

1. **Service discovery**: the api sets `SERVICE_DISCOVERY_PROVIDER=kubernetes` and periodically lists Running Pods in the namespace labeled `app.kubernetes.io/name=orchestrator` (and `template-manager`), establishes gRPC connections to `status.hostIP:5008`, and uses `spec.nodeName` as the node ID. A new node joins the scheduling pool automatically once it has joined the cluster and its DaemonSet Pod has started.
2. **Scheduling**: the api places sandboxes across all ready nodes (considering each node's CPU/memory load and the number of sandboxes being started) and writes the "sandbox → node IP" mapping to the Redis catalog.
3. **Shared storage**: `TEMPLATE_STORAGE_URL=azblob://templates`. Template build outputs and snapshots produced by pausing are both written to Blob, so any node can pull a template to start a sandbox, or resume a paused sandbox on a different node.

Traffic path: SDK → Envoy Gateway → client-proxy → (looks up the Redis catalog) → `:5007` on the node hosting the sandbox (the proxy built into the orchestrator) → envd or a user port inside the microVM.

## Sandbox nodes

Firecracker needs KVM and host-level resources, which makes sandbox nodes rather special:

- **VM size**: the sandbox pool defaults to `Standard_D4s_v6` (4 vCPU / 16 GiB, `ORCH_POOL_VM_SIZE` in `.env`), which supports nested virtualization (`/dev/kvm`) and has no local temporary disk. The build pool stays on `Standard_D4ds_v6`. Both sizes pass the upstream preflight on Ubuntu 24.04: KVM, the `nbd` kernel module, glibc ≥ 2.35, and disk space. On 2026-12-18, resume in both directions between the two sizes was verified with the same sandbox; see the [verification record](reports/multinode-eastus2.md#autoscaler-upgrade-and-egress-rehearsal-eastus2-2026-12-18).
- **hostNetwork + privileged + hostPID**: the orchestrator needs to create TAP devices, iptables rules, network namespaces, and NBD devices.
- **Host processes**: the launcher in the tools image uses `nsenter -t 1` to run the upstream-released orchestrator binary in all of the host's namespaces. The binary, envd, kernel, and firecracker are downloaded from the upstream public bucket by the `fetch-artifacts` init container and verified by sha256.
- **hugepages**: each node reserves `SANDBOX_HUGEPAGES` 2 MiB pages (3072 by default, i.e. 6 GiB, about 12 sandboxes of 512 MiB), and the orchestrator Pod requests the same amount of `hugepages-2Mi`. The kubelet lifts the cgroup hugetlb limit only when a Pod requests hugepages.
- **DNS**: the orchestrator runs in the host mount namespace and sees the node's own `/etc/resolv.conf` (Azure DNS), which cannot resolve `*.svc.cluster.local`. The platform derives fixed ClusterIPs for Vector, ClickHouse and the OTel Collector at offsets 200, 201 and 202 in the **deployed** AKS Service CIDR. With the defaults these are `10.96.0.200`–`10.96.0.202`. Redis and Blob use private DNS zones linked to the VNet.
- **Graceful termination**: the DaemonSet termination grace period is 180 seconds. On SIGTERM, the launcher first ends all sandbox cgroups on the node and then lets the orchestrator exit, to avoid leaving orphan microVMs behind.
- **Upgrade strategy**: `OnDelete`. `helm upgrade` does not automatically restart the orchestrator, because a restart ends all sandboxes on the node; operators delete the Pods node by node (see operations.md).
- **Separate node pool for template-manager**: it and the orchestrator both listen on `5008` (hostNetwork), so they cannot coexist on the same node.

## Observability data flow

### Why a custom sandbox metrics collector

The E2B Embed used by the current deployment provides per-sandbox **CPU, memory, and disk capacity and usage**, and these metrics are still collected by the official components. **How much disk space is used** cannot answer **how much is read and written per second or how many I/O operations complete**. The upstream orchestrator can read Firecracker's block device statistics, but the exported `orchestrator.sandbox.fc.block.*` histograms have no `sandbox_id`; current upstream metrics also have no network receive/transmit byte counts that can be attributed directly to a single sandbox. Node-level metrics mix the activity of multiple sandboxes and cannot be used to diagnose an individual sandbox or to score suspected mining.

Therefore, the `metrics` container of `sandbox-node-collector` reads Linux counters read-only on each `orch` node and attributes disk and network activity to specific sandboxes, without changing E2B components or installing an agent inside the sandbox. The metrics are written by OpenTelemetry Collector to `otel.otel_metrics_sum` in ClickHouse.

| Ownership | Per-sandbox metrics collected | Data source and use |
|---|---|---|
| Official E2B `envd` + orchestrator | CPU utilization, memory used/cached/total, disk used/total capacity | Linux statistics inside the sandbox; shows resource usage |
| This project's node collector `metrics` | **Disk read/write throughput** `sandbox.host.disk.io` | Cumulative `read_bytes` and `write_bytes` in the Firecracker `/proc/<pid>/io`; differences between adjacent samples give B/s |
| This project's node collector `metrics` | **Disk read/write IOPS** `sandbox.host.disk.operations` | Cumulative completed read and write requests in `/sys/block/nbdN/stat` of the NBD device backing the sandbox root disk; differences between adjacent samples give IOPS |
| This project's node collector `metrics` | **Network receive/transmit throughput** `sandbox.host.network.io` | Cumulative receive and transmit bytes of the uplink `eth0` in `/proc/<pid>/net/dev` of the network namespace where Firecracker runs; differences between adjacent samples give B/s, which can be aggregated per minute for scoring |

### Metrics and log flow

```mermaid
flowchart LR
    subgraph ORCH["AKS · orch node pool (each sandbox node)"]
        subgraph UPSTREAM["Official E2B components"]
            ENVD["envd inside the sandbox<br/>CPU, memory, disk capacity"]
            ORCHD["orchestrator"]
            ENVD -->|"pulled about every 5 seconds"| ORCHD
        end
        HOST["Host Linux counters<br/>Firecracker process, root disk NBD, uplink eth0"]
        CUSTOM["sandbox-node-collector · metrics<br/>adds disk throughput, IOPS, network rx/tx by Sandbox ID"]
        HOST -->|"read-only sampling every 5 seconds"| CUSTOM
    end

    subgraph SYSTEM["AKS · system node pool"]
        OTEL["OpenTelemetry Collector"]
        GAUGE["ClickHouse<br/>E2B metrics tables such as sandbox_metrics_gauge"]
        COUNTER["ClickHouse · otel.otel_metrics_sum<br/>sandbox.host.* cumulative counters"]
        SERVICE_METRICS["ClickHouse · otel.otel_metrics_*<br/>other service metrics"]
        API["E2B API"]
        VECTOR["Vector"]
        LOGS["ClickHouse log tables"]
        SERVICES["E2B API, client-proxy, template-manager<br/>service metrics"]
        SERVICES -->|"OTLP/gRPC"| OTEL
        OTEL -->|"e2b.* distributed via materialized views"| GAUGE
        OTEL -->|"sandbox.host.*"| COUNTER
        OTEL -->|"other service metrics"| SERVICE_METRICS
        GAUGE --> API
        VECTOR --> LOGS --> API
    end

    ORCHD -->|"official metrics · OTLP/gRPC :4317"| OTEL
    CUSTOM -->|"custom metrics · OTLP/HTTP :4318"| OTEL
    ORCHD -->|"orchestrator / envd logs · HTTP"| VECTOR
    API -->|"sandbox resource metrics and logs"| DASH["Dashboard · Azure Container Apps<br/>sandbox details, observability, sandbox abuse monitoring"]
    GAUGE -->|"read-only queries · abuse monitoring and observability"| DASH
    COUNTER -->|"read-only queries · disk and network charts, abuse monitoring"| DASH
    SERVICE_METRICS -->|"read-only queries · observability"| DASH

    classDef custom fill:#fff1cd,stroke:#9a6700,color:#532f00;
    class CUSTOM custom;
```

- A service reports telemetry whenever `OTEL_COLLECTOR_GRPC_ENDPOINT` is set (`host:port`, without a scheme). The chart's `e2b.otelEnv` injects `otel-collector:4317` into api and client-proxy, and the collector's fixed IP (default `10.96.0.202:4317`) into orchestrator and template-manager, which run in the host network namespace.
- The collector configuration (`charts/e2b/files/otel-collector.yaml`) comes from upstream, with addresses and passwords adapted: `filter/external_metrics` passes only `e2b.*` metrics, the ClickHouse exporter sets `create_schema: false`, and the table schema is created by clickhouse-migrator; traces and logs go to `nop`.
- This solution adds a `metrics/service` pipeline: `filter/service_metrics` passes all metrics other than `e2b.*`, which the `clickhouse/otel` exporter writes to a separate `otel` database (the exporter creates tables automatically, TTL 168 hours) without touching E2B's own tables. The Dashboard queries through the read-only account `dashboard` (`charts/e2b/files/clickhouse-dashboard-user.xml`), and ClickHouse is not exposed to the public internet.
- Custom metrics are reported as cumulative counters with `sandbox_id`, `execution_id`, `device`, `direction`, and the resource attributes `service.name=sandbox-node-collector` and `host.name`. The Dashboard computes rates from adjacent samples of the same execution, which avoids counting old counter values into a new process after pause and resume. Network byte counts can be used for scoring, but they contain no remote address or protocol and cannot be used to identify mining pools.
- The Dashboard joins the VNet through `snet-dashboard` and queries `default.*` and `otel.*` read-only through `clickhouse-internal` (HTTP :8123).

## Sandbox abuse monitoring

This is an operations module built by this project, with two independent detection paths. **Suspected mining** computes early signals and long-term scores from sandbox resource metrics; **suspected public network scan** uses the node TCP firewall audit to identify horizontal or vertical scans by Sandbox ID, destination IP, and port. The `dashboard` queries ClickHouse read-only for both and presents the evidence under **Abuse monitoring**, without relying on template names or metadata.

```mermaid
flowchart LR
    OFFICIAL["Official E2B resource metrics<br/>CPU / memory / used disk space"]
    HOST["This project's host collector<br/>per-sandbox disk throughput, IOPS, and network rx/tx"]
    STORE["ClickHouse<br/>metrics joined by Sandbox ID"]
    OFFICIAL --> STORE
    HOST --> STORE
    FIREWALL["orchestrator TCP firewall<br/>allows or blocks per sandbox"] --> AUDIT["sandbox-node-collector · tracer / writer"]
    AUDIT --> EGRESS["ClickHouse · sandbox_egress"]

    subgraph ABUSE["This project · sandbox abuse monitoring"]
        EARLY["Early detection<br/>50-second window · Suspected mining"]
        SCORE["Long-term score<br/>valid minutes · Watch / Review"]
        SCAN["Public network scan detection<br/>fixed 5-minute buckets · Suspected scan"]
        VIEW["Dashboard list and details<br/>both signal types with their evidence"]
        EARLY --> VIEW
        SCORE --> VIEW
        SCAN --> VIEW
        SCAN --> HISTORY["Egress review<br/>review by historical time range"]
    end

    STORE -->|"read-only queries"| EARLY
    STORE -->|"read-only queries"| SCORE
    EGRESS -->|"read-only queries"| SCAN
    VIEW --> OPERATOR["Manual review by operators<br/>use existing Pause / Kill actions as needed"]
    HISTORY --> OPERATOR
```

Verdicts in the list and details change with the query window. Mining evidence can be compared with the resource curves and the CPU threshold logs in **Logs**; scan evidence can be reviewed by UTC time in **Egress review**, where decisions within the retention period remain available after the sandbox ends. For details, see the [mining rules](dashboard.md#suspected-mining-alerts), the [scan rules](abuse-monitoring.md#suspected-public-network-scan), and the [abuse monitoring verification](reports/multinode-eastus2.md#sandbox-abuse-monitoring-verification).

## Networking

Default `AKS_OUTBOUND_TYPE=userAssignedNATGateway`:

```
VNet 10.40.0.0/16
├─ snet-system             10.40.0.0/22   system node pool            ─┐
├─ snet-sandbox            10.40.4.0/22   orch / build node pools     ─┴─ NAT Gateway (fixed egress IP)
├─ snet-private-endpoints  10.40.9.0/24   Redis / Blob private endpoints
└─ snet-dashboard          10.40.10.0/27  Dashboard Container Apps environment (delegated to Microsoft.App/environments, egress also via NAT)
Pod CIDR 10.244.0.0/16 (Azure CNI Overlay) · Service CIDR 10.96.0.0/16
```

- Inbound: a single static Standard public IP. The LoadBalancer Service that Envoy Gateway generates for the `e2b` Gateway is bound to it through an annotation (`externalTrafficPolicy: Local`, preserving the client source address). The DNS A records `api` and `*` point to that IP.
- Default egress (`AKS_OUTBOUND_TYPE=userAssignedNATGateway`): sandbox internet access (pip/npm and so on), node downloads of images and artifacts, and Dashboard outbound traffic all go through the NAT Gateway. This deployment switched to the `loadBalancer` option below on 2026-12-19 and removed NAT.
- Optional `loadBalancer`: AKS uses a separate `pip-<prefix>-lb-egress` outbound frontend on the existing Standard LB, keeping the Envoy inbound IP. The `system` and `sandbox` subnets are no longer associated with NAT. With `EGRESS_MIGRATION=true`, NAT is still kept for `snet-dashboard`; once the switch is complete, the Dashboard uses Container Apps' own egress. See the [migration steps](operations.md#switching-aks-egress).
- Internal load balancing: the Service `clickhouse-internal` (Azure internal LB) always uses the sixth address from the end of the system subnet (`10.40.3.250` by default), solely for the Dashboard to read ClickHouse.
- MicroVM networking is created on the host by the orchestrator (one network namespace and TAP per sandbox) and consumes no VNet or Pod IPs.

## Identity and permissions

| Identity | Purpose | Permissions |
|---|---|---|
| `id-e2b-aks` (control plane) | Manages the load balancer, binds the static IP, assigns the kubelet identity to nodes | Network Contributor on the RG; Managed Identity Operator on the kubelet identity |
| `id-e2b-kubelet` (nodes) | Pulls images; **orchestrator / template-manager access Blob** | Storage Blob Data Contributor on the storage account |
| `id-e2b-cert-manager` | Writes TXT records for DNS-01 (Workload Identity) | DNS Zone Contributor on the DNS zone |
| `e2b-dashboard` (Container App) | The dashboard pulls its image and reads Azure resources | AcrPull on the ACR; Reader on the resource group |
| Deployer (the user running Terraform) | Installs Helm charts, troubleshoots | AKS RBAC Cluster Admin; Blob Data Contributor on the storage account |

AKS has local accounts disabled and uses Entra ID and Azure RBAC; `kubectl` requires `kubelogin`.

## Main differences from the upstream single-node setup

| Item | Upstream embed/kubernetes | This solution |
|---|---|---|
| Topology | 1 StatefulSet, all components in the same Pod | A separate workload per component, DaemonSets on sandbox nodes |
| Service discovery | `local` (127.0.0.1:5008) | `kubernetes` (Pod labels + hostIP) |
| Template/snapshot storage | Node-local directory | Azure Blob (shared across nodes) |
| PostgreSQL | Container | Bring your own (connection string injected, TLS verify-full supported) |
| Redis | Container | Azure managed service (private network, TLS) |
| ENVIRONMENT | `local` | `prod` (avoids the discovery and NFS behavior of local mode) |
| Entry point | Node IP + port | Envoy Gateway (Gateway API) + wildcard certificate |
| Dashboard | Uses the Dashboard image provided by E2B Embed | Deploys this project's `dashboard/` to Azure Container Apps, for AKS operations, resource observability, and risk review |
| Sandbox abuse monitoring | Upstream provides resource telemetry, threshold logs for CPU and others, TCP firewall decisions, and the egress audit table schema | Custom [sandbox abuse monitoring](#sandbox-abuse-monitoring): mining risk assessment, public network scan detection based on node egress audit, and a manual review entry point in the Dashboard |

## Security notes

- **The kubelet identity is visible to all Pods on the node**: the orchestrator runs in the host namespaces and cannot use tokens projected by Workload Identity, so it uses the node's kubelet managed identity. Azure IMDS is open by default to all Pods on the same node, and a token for this identity can read and write template storage. Mitigations:
  - the orch/build node pools carry `NoSchedule` taints. E2B workloads, this project's `node-prep`, and the sandbox metrics collector are scheduled according to their respective node roles and tolerations;
  - the identity is granted permissions only on the storage account (plus AKS default permissions such as AcrPull);
  - `imds-guard` blocks ordinary (non-hostNetwork) Pods from accessing IMDS and WireServer on every node; see [node metadata access restriction](operations.md#node-metadata-access-restriction). Anyone able to run hostNetwork or privileged Pods on a node can still obtain the identity.
- **Privileged containers**: Pods on sandbox nodes are privileged + hostPID + hostNetwork, equivalent to node root. Do not allow untrusted workloads to be scheduled on these nodes.
- **Sandbox isolation** relies on Firecracker microVMs, the same as upstream E2B.
- **Terraform state** contains all secrets (PG password, Redis access keys, team API keys, admin token). The state account has shared keys disabled, can be accessed only through Entra ID, and has versioning and soft delete enabled. Do not commit state to git. Deployment configuration is kept in `.env` (which contains the PostgreSQL password, is listed in `.gitignore`, and must not be committed).
- **Storage account public access**: nodes access Blob through a private endpoint. When the SDK uploads local files while building a template (`COPY` instruction), it uses a user delegation SAS issued by the orchestrator and writes directly to Blob from the client. The upload address is `<account>.blob.core.windows.net`, and DNS on the client's network determines whether it goes over the private or public network. When `STATE_PE_*` is set, infra creates a private endpoint for the template storage account in the deployment machine's VNet; clients in that VNet use the private network, and public access to storage can be disabled (Entra ID/SAS only, no shared keys). Clients outside the VNet need VPN access or public access enabled on storage. For PostgreSQL, a private endpoint can be created with `POSTGRES_SERVER_ID`; see "Organization policy disables public network access (fully private deployment)" in deployment.md.
- **Management interface**: the Dashboard calls the API through an internal load balancer (`api-internal`), so the admin token does not travel over the public internet. Without a domain, the public entry point drops `X-Admin-Token`.
- **No-domain mode** (sslip.io) has only HTTP, so team API keys and sandbox traffic are still sent in plaintext; use it for verification only.
- **Alerts and backup**: see [operations](operations.md#alerts) and [backup and restore](backup.md).
