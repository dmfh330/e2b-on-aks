# E2B on AKS vs. the official Azure BYOC: resource differences and low-cost deployment strategy

**English** | [简体中文](zh/cost.md)

**Two sandbox nodes are kept by default.** Reuse publicly available components that upstream has proven and native AKS capabilities first, and decide whether to dedicate nodes based on actual load. The current minimum full configuration is 4 nodes; when templates already exist and builds can be paused, you can try running just 3. Both modes keep the two orchestrators needed for cross-node scheduling and recovery.

## Basis for comparison

- This project: [architecture](architecture.md), [AKS](../terraform/infra/aks.tf), [network](../terraform/infra/network.tf), [data services](../terraform/infra/data.tf), [Helm defaults](../charts/e2b/values.yaml), [Dashboard](../terraform/dashboard/main.tf). The Azure node pool, VMSS, network and Dashboard configuration was checked on 2026-12-18. The estimates below cover the cost of normal operation; historical VM sizes and an always-on Dashboard are listed separately as the pre-migration baseline.
- Official: a resource inventory of one official E2B Azure BYOC deployment taken on 2026-12-17 (the raw inventory records are not published with the repository). The cluster was stopped with zero instances at inventory time, and 4 resource groups retained 29 Azure resources. The compute data below comes from records made before the stop. The number of Azure resources cannot be compared directly with the number of Terraform declarations.
- This sample does not represent every BYOC deployment. Services that were not observed may live outside the customer subscription. The names of the official components can be verified, but the internal scheduling algorithm, request paths and data ownership remain partly unknown. Upstream `embed/kubernetes` is a reference for releases and configuration; its single-node topology cannot be used to infer BYOC.

## Nodes and cost

| Workload | This project in normal operation | Official sample before stop |
|---|---|---|
| System | system: 1–2 × D4as_v6, shared platform services | system: 2 × D4s_v6; default: 1 × D4s_v6, with a proxy label, actual load unknown |
| Ingress, proxy | 2 Envoy proxy replicas, 1 API and 1 client-proxy replica, sharing system | NAP: Edge 3 × 4 vCPU, proxy 2 × 2 vCPU |
| ClickHouse | Single replica on system | NAP: 1 × 4 vCPU |
| Sandboxes | orch: 2–3 × D4s_v6, 6 GiB of hugepages reserved on each | 0 nodes in the regular runtime pool; NAP: 1 × 8 vCPU |
| Templates | build: 1 × D4ds_v6, uses host port 5008 just like orch, so they must be separate | No dedicated build node or build service location confirmed |
| Total | **4–6 nodes, 16–24 vCPU** | **10 nodes, 40 vCPU**, 7 of them from NAP |

At the point of comparison, the sandbox hosts on both sides have 8 nominal vCPUs (this project at its lower bound); equal throughput, sandbox concurrency or cost cannot be inferred from that. Nor can the 40 vCPUs of the official sample be taken as a purchasing floor. When the system pool has only one node, multiple replicas can still be interrupted at the same time.

**Low-cost operation:** start with at least 4 nodes for the first installation and for builds. If you only use existing templates, stop `build` with `scripts/build-pool.sh` as described in [Pause the build pool when only running existing templates](operations.md#pause-the-build-pool-when-only-running-existing-templates), bringing the minimum down to **3 nodes, 12 vCPU**. Every hour stopped saves one hour of D4ds_v6 runtime; builds do not wake the pool automatically, so restore it before upgrading. You can set `BUILD_POOL_AUTO_STOP_MINUTES` so that the in-cluster [build-pool-reaper](operations.md#automatic-build-pool-reaping) stops the pool automatically once the lease has expired and no builds are active ([field-tested](reports/multinode-eastus2.md#automatic-build-pool-reaping-eastus2-2026-12-19) on Azure on 2026-12-19; this deployment sets 60 minutes, and it is off by default for new deployments). [Existing templates and cross-node recovery were verified](reports/multinode-eastus2.md#build-pool-stopstart-and-d4s_v6-verification-eastus2-2026-12-18) on Azure on 2026-12-18. Do not shrink to a single orch node, and do not host active sandboxes on instances that can be reclaimed at any time.

## Azure usage cost estimate

### Optional features in chart 0.4.0

- No change to the default VM footprint. [Entra](advanced.md) uses federated identity; check licensing for groups and Conditional Access. Build control reuses the existing reaper. Each additional hour with one D4ds_v6 running adds about $0.249 in compute at the snapshot price. A request can incur charges even if no template is submitted. The UI uses observed node-hours and excludes sampling gaps.
- The optional `ops-monitor` CronJob requests 10m CPU and 32 MiB while running every five minutes. Budget for the receiver, outbound traffic and logs. It adds no dedicated VM. Use the existing Azure resource alerts alone if application notifications are unnecessary.
- [Three zones](../examples/multi-zone.env.example) add two D4as_v6 system nodes, one D4s_v6 sandbox node, three OS disks and the Standard control plane to the evaluation baseline: about **$539.94 extra/month** at 730h, plus HA Redis, ZRS and variable usage. This is an alternative to the production example below. The default two sandbox nodes remain the minimum.

**Budget for the default settings:** **$795.28/month** for four VMs, NAT, an on-demand Dashboard, two private endpoints (Redis and runtime Blob) and two private DNS zones. This estimate excludes your PostgreSQL server, network usage and the variable items below. The estimator uses the same regional price snapshot for every scenario.

| Configuration | Private endpoints / DNS zones | USD/month | Estimator flags |
|---|---|---:|---|
| `.env.example` | 2 / 2 | 795.28 | None |
| Add `STATE_PE_*` (state and SDK upload endpoints) | 4 / 2 | 809.88 | `--state-pe` |
| Add just `POSTGRES_SERVER_ID` to the defaults | 3 / 3 | 803.08 | `--postgres-pe` |
| Both options: private data access | 5 / 3 | 817.68 | `--private-access` |
| Private data access, build pool running 30h | 5 / 3 | 643.38 | `--private-access --build-hours 30` |
| Same 30h window, LB egress and NAT removed | 5 / 3 | 610.53 | `--private-access --build-hours 30 --lb-egress` |

The detailed comparison below uses **five endpoints**. This adds $22.40 to the defaults. The pre-existing DNS zone for the deployment host is excluded. Private data access leaves the public SDK and Dashboard endpoints in place. The two configurations protect different data paths; check DNS and routes before restricting access. The official sample costs about $1,786 with all ten nodes running for a full month or $1,201 if its seven dynamic nodes run half the month. Different regions, node hours and workloads prevent a like-for-like comparison.

The [production example](../examples/production.env.example) adds a second system node (about $132.86 compute and $17.92 OS disk per month) and the Standard control plane (about $73). Budget at least this additional $223.78 **plus** HA Redis, ZRS, alerts, and your database and usage. Adjust capacity from observed demand. Dashboard charts and the autoscaler recovery changes add no persistent services.

**Implemented scope (2026-12-18):** the production `orch` pool has been rotated to 2–3 D4s_v6 nodes, and the Dashboard has been verified to scale to zero when idle and wake up on HTTP requests. Estimated with the existing ClickHouse HDD, four VMs for a full month and 30 active Dashboard hours, $882.48 → **$802.52/month**, an expected saving of $79.96 per month. Since 2026-12-19, automatic build pool reaping and fully private access are live, and AKS has switched to LB egress with NAT removed: with the existing HDD and build running the full month, about **$783.96/month**; with build running only 30 hours per month, about **$609.66/month**. See the [egress migration record](reports/multinode-eastus2.md#replacing-nat-with-lb-egress-eastus2-2026-12-19). On 2026-12-20 the Dashboard was reduced from 0.5 vCPU / 1 GiB to 0.25 vCPU / 0.5 GiB, saving a further $0.81 per month at 30 on-demand hours; see the [sizing assessment](dashboard.md#container-sizing). All figures below in this section use the new size.

### Methodology and breakdown

Price snapshot: 2026-12-18, [Azure Retail Prices API](https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices), [D4ds_v6 query example](https://prices.azure.com/api/retail/prices?$filter=armRegionName%20eq%20%27eastus2%27%20and%20armSkuName%20eq%20%27Standard_D4ds_v6%27%20and%20priceType%20eq%20%27Consumption%27). Each side is priced in its own region, this project in `eastus2` (Redis in `eastus`) and the official sample in `westus2`; Linux pay-as-you-go, USD, 730 hours/month, excluding Windows, Spot, low-priority and reservation prices. No discounts, credits or free usage are deducted, and no tax is added. Both sides are **running budgets**; a full month of VM charges must not be applied to periods when resources are actually stopped.

| Azure item | This project USD/month | Official sample USD/month | Quantity and retail unit price (USD) |
|---|---:|---:|---|
| AKS Free control plane | 0 | 0 | Free on both sides |
| Regular node compute | 609.55 | 442.38 | This project: D4as_v6 × 1 @ 0.182/h, D4s_v6 × 2 @ 0.202/h, D4ds_v6 × 1 @ 0.249/h; official: D4s_v6 × 3 @ 0.202/h |
| NAP node compute | 0 | 1,045.36 | Official: D4s_v6 × 2 @ 0.202/h, D4s_v5 × 2 @ 0.192/h, D2s_v5 × 2 @ 0.096/h, D8ds_v5 × 1 @ 0.452/h |
| Premium OS disks | 71.68 | 179.20 | 4 / 10 × P10 (128 GiB) @ 17.92/month; the capacity of the 7 official NAP nodes is an assumption |
| ClickHouse data disk | 2.40 | 9.60 | Standard SSD LRS per the deployment target, E4 for 32 GiB, 100 GiB priced at the E10 tier |
| Managed Redis B0 | 11.68 | 23.36 | [B0](https://azure.microsoft.com/pricing/details/managed-redis/) @ 0.016/h, estimated as 1 billing unit for non-HA and 2 for HA |
| NAT Gateway | 32.85 | 0 | By default 1 / 0 × 0.045/h; still charged if only the AKS route is switched and the gateway is kept |
| Standard LB | 36.50 | 18.25 | One public and one internal / one shared, budgeted at 0.025/h for the first 5 rules on each |
| Standard public IPv4 | 7.30 | 7.30 | 2 × 0.005/h each |
| Private Endpoint | 36.50 | 7.30 | Redis, runtime Blob, state Blob, deployment-machine-side runtime Blob, PostgreSQL / Redis only, 0.01/h each |
| DNS zones | 1.50 | 1.00 | This project: 3 private zones (blob, redis, postgres; the state-side zone belongs to an external resource group and is not counted) / official: one public and one private, 0.50/month each |
| Blob hot tier LRS | 1.84 | 1.84 | Each assumes a monthly average of 100 GB across the two accounts × 0.0184/GB/month |
| ACR | 5.07 | 50.69 | Basic 0.1666/day, Premium 1.6666/day, over 730/24 days |
| Dashboard compute | 0.81 | — | Consumption 0.25 vCPU / 0.5 GiB, assuming 30 active hours (including cooldown), scaled to zero the rest of the time; no corresponding instance seen on the official customer side |
| **Total of estimated items** | **817.68** | **1,786.28** | Calculated with the ClickHouse SSD of a new deployment; excludes the unknown usage and external services below |

**Assumptions that affect the budget:**

- All three pools of this project are configured in Azure as `Managed`, 128 GiB, and the VMSS use `Premium_LRS`. Having a local temporary disk does not mean an ephemeral OS disk is used. During startup verification, the Azure disk was traced back from the `data-clickhouse-0` PVC, confirming that the live `managed-csi` uses a 32 GiB `Standard_LRS` disk (S4 HDD, $1.536/month). Estimated with that disk, a fixed four nodes goes from $876.00/month with the original D4ds_v6 sandbox pool and an always-on Dashboard down to $801.71/month. The VM sizes save $68.62 per month, and the Dashboard saves $5.67 under the assumptions above. The official regular runtime pool had 0 nodes at the time, so no 256 GiB disks are counted; if all seven NAP disks are P15 (256 GiB, 34.56/month), a full month adds another $116.48.
- **Usage is extra**: the base table has no traffic measurements and starts from 0 GB processed. NAT Gateway costs $0.045 per GB, Standard LB $0.005, and the first tier of Private Link $0.01. With 100 GB in each of the three meters, this project adds $6, while the official sample adds only $1.50 for the latter two. Enter each link according to what it is actually metered at. Public bandwidth, cross-region traffic (including this project's cross-region Redis), Blob/disk operations, snapshots, DNS queries, Key Vault operations, add-on usage for Redis persistence, log ingestion, ACR builds and excess storage, Container Apps requests and other managed ancillary resources are not counted.
- PostgreSQL is a required external dependency of this project whose size and cost allocation are unknown; no corresponding instance was observed on the official customer side. Database costs are counted for neither side. Official commercial licensing and operations fees are not Azure usage. The estimate does not represent the total bill; check it against actual per-service usage in Azure Cost Management.
- The Dashboard costs `0.25 × 0.000024 + 0.5 × 0.000003` per active second and `0.25 × 0.000003 + 0.5 × 0.000003` per idle second. If continuously active, compute for a full month is about $19.71. The new configuration scales to zero when idle by default, about $0.81 for 30 active hours (including cold starts and cooldown); when always on (with another 700 idle hours), about $6.48. With frequent access it is not necessarily cheaper than always on; see [Container Apps billing](https://learn.microsoft.com/azure/container-apps/billing).

### Scenarios and recalculation

| Scenario | Monthly budget USD | Constraints |
|---|---:|---|
| Before migration: four nodes, orch D4ds_v6, always-on Dashboard | 876.00 | With the existing HDD; $876.87 on the same basis with the new-deployment SSD |
| Four nodes, orch D4s_v6, on-demand Dashboard | 801.71 | Before fully private access; with the existing HDD, $802.58 with the new-deployment SSD |
| Previous row + fully private access (deployment-machine-side Blob and PostgreSQL private endpoints) | 816.81 | Current live environment; with the existing HDD, $817.68 with the new-deployment SSD. All rows below include fully private access |
| Three nodes, no builds all month | 635.91 | Rows from here on use the new-deployment SSD and conservatively keep the build OS disk in the budget; no automatic wake-up |
| Three nodes + 30h of build | 643.38 | Keeps D4ds_v6 builds, reaped automatically by lease; $642.51 with the existing HDD |
| Previous row + AKS using LB, Dashboard NAT kept | 647.03 | Assumes the migration period lasts the full month; one extra static IP, $3.65 more per month |
| Previous row with migration completed and NAT removed | **610.53** | Same new-deployment SSD basis; $609.66 when keeping the live HDD. The Dashboard database already uses the private network and no longer depends on NAT |
| Three nodes + 30h of build, orch/build changed to D4s_v6 | 641.97 | D4s_v6 builds are not verified, and it saves only another $1.41 per month |
| Official: 3 regular nodes for a full month + 7 NAP nodes at 365h each | 1,200.88 | NAP OS disks are prorated with the nodes; shorter runtime may change availability |

Recalculate offline from the repository root; the script has a fixed price snapshot built in and reads neither `.env` nor billing data. The parameters are independent. Defaults are four and ten nodes for a full month, 30h of on-demand Dashboard and 100 GB of Blob. Pausing build reduces VM hours; whether OS disks are released must be checked against the actual bill.

```bash
python3 scripts/estimate-azure-cost.py
python3 scripts/estimate-azure-cost.py --private-access --existing-pvc
python3 scripts/estimate-azure-cost.py --existing-pvc --legacy-state-only
python3 scripts/estimate-azure-cost.py --d4ds-orch --keep-warm --existing-pvc --legacy-state-only
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --nap-hours 365
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --d4s-orch
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --d4s-orch --lb-egress --egress-migration
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --d4s-orch --lb-egress
python3 scripts/estimate-azure-cost.py --private-access --build-hours 30 --d4s
python3 scripts/estimate-azure-cost.py --blob-gb 200 --nat-gb 100 --lb-gb 100 --private-gb 100
```

## Optimization order and technical rationale

1. **Build pool first.** Every 100 fewer hours of runtime saves $24.90. The upstream [build entry point](https://github.com/e2b-dev/runtime/blob/b6ab7d0254d7c242dec9c3bd29b1679c1cc8f5c5/packages/api/internal/handlers/template_start_build_v2.go#L238-L262) picks a builder immediately and returns 503 if none is found; a request does not create a pending Pod on its own. The current DaemonSet and scale-down protection also do not support going to zero on demand. Start and stop by build window first. Automation would need to wake the pool before submission, confirm that the API has discovered the node, prevent concurrent pool stops and confirm that tasks are drained; merely setting `min_count=0` or installing Karpenter is not enough.
2. **orch has been migrated; build keeps the original VM size.** [D4s_v6, which supports nested virtualization](https://learn.microsoft.com/azure/virtual-machines/sizes/general-purpose/dsv6-series), also has 4 vCPU / 16 GiB in `eastus2`, costs $0.202/h, had 100 vCPUs of Dsv6 quota left in the subscription when checked, and has availability zone restrictions. Compared with D4ds_v6, each node costs $34.31 less per full month and has no local temporary disk. KVM, hugepages, NBD, disk headroom and [recovery in both directions between the two VM sizes](reports/multinode-eastus2.md#autoscaler-upgrade-and-egress-rehearsal-eastus2-2026-12-18) were verified on 2026-12-18. With 120 seconds of rate-limited reads and writes on each, the P95 of write plus fsync was 2.10 ms on D4s_v6 and 1.56 ms on D4ds_v6; I/O-heavy scenarios still need representative load testing. For production changes, follow the [whole-pool drain and rotation procedure](operations.md#rotating-the-orch-vm-size). D4ds_v5 ($0.226/h) and D4as_v5 have subscription region restrictions. D2s_v6 ($0.101/h) has only 8 GiB, which fails the current check that 6 GiB of hugepages must not exceed half of memory; an [AKS system pool](https://learn.microsoft.com/azure/aks/use-system-pools) requires at least 4 vCPU, and this project additionally requires 16 GiB. Keep the existing system size.
3. **Optional Standard LB egress.** [AKS supports migrating with a bring-your-own VNet](https://learn.microsoft.com/azure/aks/egress-outboundtype) to `loadBalancer`. This project follows the official design of separate inbound and outbound frontends, and additionally preallocates the egress IP with Terraform so that it can be allowlisted in advance. Follow the [migration and rollback steps](operations.md#switching-aks-egress). After NAT is removed completely, the fixed fee drops by $32.85 per month; the same AKS egress volume saves another $0.04 per GB. When comparing, pass `--aks-egress-gb 100` to both modes and do not count it again in `--nat-gb` or `--lb-gb`. In this project's model the difference in that scenario is $36.85/month; public bandwidth is billed separately. The Dashboard's Container Apps have their own egress; if its fixed NAT requirement is kept, the fixed-fee saving above does not apply.
4. **Trial NAP separately.** [AKS managed Karpenter](https://learn.microsoft.com/azure/aks/node-auto-provisioning) responds to Pending Pods and cannot sense whether microVMs on a host are idle. Replace the node provisioning mechanism only after verifying restricted VM sizes, total capacity, disabled proactive consolidation and draining; keep the necessary sandbox lifecycle controls. There is no need to split idle nodes just to copy the official topology.

## Components and design patterns

| Area | This project | Official sample | Low-cost trade-off |
|---|---|---|---|
| Deployment boundary | Main group + AKS managed group; Terraform manages four stages, Helm releases | bootstrap, encryption, main group, AKS managed group; the console deploys via an executor, Argo CD manages 14 applications | Keep Terraform; evaluate Argo CD only when multiple clusters really need continuous sync, and give each object a single owner |
| Control plane | Open-source API, user-provided PostgreSQL, migrations and team initialization | edge-api; no PostgreSQL seen in customer resources | Keep the database; this does not imply that the official setup has no database or that the API can be swapped out directly |
| Scheduling | Kubernetes service discovery, DaemonSet, orch-autoscaler computes hugepage demand and drains, Cluster Autoscaler adds and removes VMSS instances | Historical records of fleet-operator, Karpenter pools and AKS NAP; NAP was Manual at inventory time | Reuse AKS scaling; only add host sandbox awareness. Keep scale-down protection until NAP is verified |
| Cluster networking | AKS Free, Azure CNI Overlay; `AKS_CILIUM_ENABLED=true` optional | AKS Free, Overlay + Cilium | Test [managed Cilium](deployment.md) on a new cluster first; add no separate controller or node pool |
| Ingress | LB, Envoy Gateway, cert-manager and Azure DNS when a domain is configured; HTTP verification only without a domain. The Dashboard calls the API through the internal LB, reusing the existing one without exceeding the first 5 rules, at no extra charge | Standard LB, Envoy Gateway, cert-manager, ACME DNS zone | Keep reusing; use the existing soft topology spread and add replicas according to load |
| Egress and private networking | Shared NAT by default, optional static AKS LB egress (this deployment has switched and removed NAT); separate subnets for system, sandbox, private endpoints and Dashboard; private endpoints for Redis and Blob | LB outbound rules; nodes and the Redis private endpoint share a subnet, no Blob private endpoint seen | On 2026-12-19 this deployment switched to LB egress and removed NAT, with the Dashboard database on the private network. Verify Dashboard private database access, allowlists and SNAT headroom first |
| Redis | Managed Redis B0, non-HA, NoCluster, NoEviction, AOF not explicitly configured | B0, HA, OSSCluster, VolatileLRU, AOF every second | Keep the cheap default and accept the single-point risk; choose HA according to recovery objectives, and verify client and eviction policy separately |
| Blob | Separate state and runtime accounts; templates, build-cache; snapshots shared across nodes | Separate state and runtime accounts; fc-templates, fc-build-cache | Keep LRS, Entra authorization and shared storage; SDK uploads from nodes and the deployment machine both go through private endpoints and are unaffected when policy disables public access ([field-tested](reports/multinode-eastus2.md#fully-private-access-eastus2-2026-12-19)); official recovery capability not measured |
| Observability | ClickHouse 32 GiB Standard SSD, Vector, OTel, sandbox-level I/O, network and firewall audit | ClickHouse 100 GiB Standard SSD, cloud metrics collection identity | Control retention and write volume first, split pools only when resource contention persists; scope of official sandbox-level monitoring unknown |
| Images and console | Public runtime images; ACR Basic, Container Apps and Log Analytics host the self-built Dashboard, which reads ClickHouse through the internal LB | Premium ACR for the runtime, management initiated from the E2B console | No need to upgrade ACR by default for public images; if only the SDK is needed, the separate dashboard deployment stage and its management features can be skipped |
| Identity | AKS, kubelet, cert-manager and Dashboard identities; hosts access Blob with the kubelet identity, `imds-guard` blocks ordinary Pods from borrowing it | Separate workload identities for runtime, Argo CD, certificates, cloud metrics, etc.; Google-federated executor, Lighthouse | Verify first that a separate runtime identity is compatible with host tokens; self-management needs no remote vendor authorization |
| Encryption | Platform default encryption, no CMK or DES configured | Host encryption; one version of a Key Vault key used by runtime Blob, Redis, ACR and the disk encryption set; the state account is an exception | Introduce according to compliance requirements, verifying key rotation, authorization and recovery at the same time |

## Verification criteria for future changes

**2026-12-22 default changes**: added `imds-guard` (reuses existing nodes, requests 5m CPU / 16 MiB) and optional alerts (off by default; when enabled, metric alerts cost about $0.1 per rule per month). When a node has been unavailable for more than 5 minutes and remaining capacity is insufficient, `orch` scales out by one node, adding that node's hourly charge for the duration of the fault. The amounts in the tables above are unchanged.

**2026-12-18 extra scale-out fix (Helm revision 22)**: the old version matched by role only, so adding a temporary pool increased the regular pool's placeholder replicas. The new version uses the AKS `agentpool` label to limit the managed scope, adds placeholders according to actual demand and keeps the existing drain protection. No new service is needed. A natural reap from 3 nodes to 2 has been field-tested; after adding an extra D4s_v6 following the [temporary pool retest steps](../terraform/d4s-test/README.md), the node count of the original pool and the placeholder count both stayed at 2. After removing the temporary pool, [14 real sandboxes triggered a 2→3 scale-out](reports/multinode-eastus2.md#scale-out-under-real-load): 134.5 seconds from the start of creation until the new node was ready, and the 15th sandbox landed on the new node and passed the checks. Offline tests: `python3 -B -m unittest discover -s tests -v`.

1. **Reuse first.** Check the upstream public releases, the official sample, AKS managed capabilities and open-source implementations first. The non-public behavior of `edge-api` and `fleet-operator` is not treated as a known interface. Record the gap when keeping a self-built adaptation; once upstream covers host initialization, draining or per-sandbox observability, replace it using the same verification cases.
2. **Measure before adding capacity.** Look at system pool scheduling failures, proxy latency, ClickHouse disk growth and sandbox queueing. Adjust resource requests, retention and replicas first, and add always-on nodes only for persistent bottlenecks. KVM, temporary disks, hugepages and node readiness time all have to be considered when choosing a cheap SKU.
3. **Verify separately.** For Cilium, test the gateway, fixed ClusterIPs, host networking, private DNS and egress audit. For NAP, verify provisioning from zero, scale-down draining, node consolidation and cost caps in an isolated environment; it cannot be layered directly on the current Cluster Autoscaler, and NAP does not support the pool stop method above.
4. **Regression.** Confirm distribution, pause, cross-node recovery, builds and proxying per [multi-node verification](verification.md), and record node hours before and after the change, failure impact and rollback steps. Test existing templates separately in three-node mode; run the full verification again after restoring build.
