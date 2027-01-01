# Operations

**English** | [简体中文](zh/operations.md)

## Scaling

### Sandbox node autoscaling (orch pool)

Sandboxes are Firecracker processes on the host, not Pods. The orchestrator DaemonSet takes all of the node's hugepages as soon as it starts, and Kubernetes can't see the real load from sandboxes. cluster-autoscaler on its own therefore neither scales out as sandboxes increase, nor avoids deleting nodes that still have sandboxes. `orch-autoscaler` in the chart translates sandbox demand into signals that cluster-autoscaler understands, and the node count changes automatically between `ORCH_POOL_MIN_COUNT` and `ORCH_POOL_MAX_COUNT` in `.env` (default 2–3):

| Component | Role |
|------|------|
| `orch-autoscaler` (Deployment, system nodes, 1 replica) | Reads E2B `GET /nodes` every 20 seconds, computes the desired node count from sandbox memory demand and adjusts the placeholder replicas; handles standby and handover for scale-down |
| `orch-capacity` (Deployment, orch nodes) | Placeholder Pods (`pause` image, 1m CPU / 8 Mi memory) with anti-affinity to each other, at most one per node. Replicas = desired node count; extra Pods stay `Pending` and cluster-autoscaler adds nodes |
| `node-prep` | Adds `cluster-autoscaler.kubernetes.io/scale-down-disabled=true` when a node starts, so cluster-autoscaler doesn't delete sandbox nodes on its own; the annotation is removed only after orch-autoscaler confirms the node is empty |

**Desired node count** = ceil((sandbox memory demand + headroom) ÷ hugepages per node), then clamped between min and max. Sandbox memory demand takes, for each node, the larger of the memory already allocated to sandboxes (`allocatedMemoryBytes`) and the hugepages in use; the headroom `ORCH_AUTOSCALE_HEADROOM_GIB` defaults to 6 GiB, about the sandbox capacity of one D4s_v6 node, so there is still room for sandboxes before a new node is ready. With the defaults, more than 12 sandboxes of 512 MiB on 2 nodes scales out to 3 nodes.

**Abnormal nodes**: nodes that are not `ready` (`unhealthy`, manually `draining`/`standby`, not yet registered with E2B) or are cordoned provide no capacity. The calculation only counts demand on usable nodes; after a node has been continuously unavailable for more than 5 minutes, it is counted separately on top of the desired node count, still not exceeding the pool maximum. For example, with one node full and another abnormal, it scales to 3; when demand is very low, no extra node is added for an abnormal node. After scale-down, at least `ORCH_POOL_MIN_COUNT` nodes that can accept sandboxes are kept. The 5-minute timer restarts after a controller restart.

**Managed scope**: both the controller and the placeholder Pods require `e2b.dev/role=orchestrator` and `agentpool=orch`. `orchAutoscaler.agentPool` must match the AKS pool name; confirm with `kubectl get nodes -L agentpool,e2b.dev/role` before deployment. Other pools can still be discovered by E2B and receive sandboxes, but are not included in this pool's demand statistics, placeholders or draining, and must be drained separately before removal. Long-term mixed pools need separate capacity planning.

**Scale-out**: only rising demand increases the placeholder replicas; registering extra nodes does not automatically require more placeholders. The actual replica count is `max(desired, min(current replicas, active + draining, pool maximum))`, which keeps existing placeholders during draining; the placeholder Deployment sets `maxSurge: 0` so upgrades don't request extra nodes. When scale-out is needed, a placeholder Pod is Pending and cluster-autoscaler starts scaling out. After the new node joins, node-prep reserves hugepages and restarts kubelet, and the orchestrator is discovered by the api automatically after downloading artifacts. Measured on 2026-12-18, it took about 117 seconds from the AKS `TriggeredScaleUp` to the API confirming the third node ready (see [Scale-out under real load](reports/multinode-eastus2.md#scale-out-under-real-load)).

**Scale-down and recovery**:

1. After the node count has stayed above the desired value for `ORCH_AUTOSCALE_SCALE_DOWN_DELAY_MINUTES` (default 15 minutes), the controller picks the node with the fewest sandboxes and sets it to `standby` through the E2B admin API (owner `orch-autoscaler`). A `standby` node accepts no new sandboxes, existing sandboxes keep running, and it can be restored to `ready` at any time; the state is recorded locally in the orchestrator and survives orchestrator restarts. The node gets the annotation `e2b.dev/autoscaler-state=draining`. Only one node is scaled down at a time.
2. The controller needs two consecutive observations of its own `standby` with `sandboxCount`, `sandboxStartingCount` and `outstandingWork` all present and zero. It then cordons the node, removes `scale-down-disabled`, sets `removing`, lowers the placeholder's deletion cost and reduces replicas. It continues to check the owner, status and counts during handover.
3. cluster-autoscaler finds the node idle for 10 minutes (`auto_scaler_profile.scale_down_unneeded` in infra) and deletes it. Once the node is handed to cluster-autoscaler, it is normally deleted in about 10 minutes.
4. If demand rises, available nodes fall below the minimum, the drain times out (75 minutes by default), or the handover checks fail, the controller first records `restoring` and `scale-down-disabled=true` in a version-checked Kubernetes write. Only after confirming protection can it release its own standby, clear the placeholder preference and uncordon the node. Interrupted operations retry after restart. A foreign standby stays protected until its owner acts. The controller skips nodes already marked for deletion.

This mechanism covers cluster-autoscaler scale-in. OS reimaging, upgrades and host failure can still terminate sandboxes. Before the weekly maintenance window, pause new requests, let active sandboxes finish or pause them, check all three counters and verify recovery afterwards. See [AKS and node images](#aks-and-node-images).

All state is recorded in node annotations, so the controller resumes after a restart. View the current state:

```bash
kubectl -n e2b logs deploy/orch-autoscaler --tail=20        # prints demandGiB, active, unavailable, target, replicas on every state change
kubectl get nodes -l e2b.dev/role=orchestrator \
  -o custom-columns=NAME:.metadata.name,STATE:.metadata.annotations.e2b\.dev/autoscaler-state,NOSD:.metadata.annotations.cluster-autoscaler\.kubernetes\.io/scale-down-disabled
kubectl -n e2b get pods -l app.kubernetes.io/name=orch-capacity -o wide
```

To adjust parameters, edit `.env` and run `scripts/deploy.sh platform`; to change the node count range (`ORCH_POOL_MIN_COUNT`/`ORCH_POOL_MAX_COUNT`), run `scripts/deploy.sh infra` first and then `platform`, because the controller reads the range from the infra output. `ORCH_AUTOSCALE_ENABLED=false` removes the controller and placeholder Pods and the node count stays at its current value; then adjust manually as below.

Manual adjustment (when autoscaling is off, or to temporarily raise the minimum):

```bash
# -g is RESOURCE_GROUP from .env (default e2b-on-aks)
az aks nodepool update -g e2b-on-aks --cluster-name aks-e2b -n orch --update-cluster-autoscaler --min-count 3 --max-count 6
```

Long-term configuration should be written back to `.env` and applied with `scripts/deploy.sh infra` to avoid drifting from the Terraform state (Terraform ignores changes to `node_count`, but manages min/max). For manual scale-down, first drain the node as described in "Node maintenance" below.

**Placeholder check before stopping the whole cluster**: stopping AKS doesn't reset the Deployment replica count. If there are still 3 placeholders after a load test, the third Pod may trigger an extra scale-out before the controller starts on restart. Normally you can wait for the natural scale-down; if you need to stop immediately, only after new work is no longer accepted, all sandboxes and in-progress work are confirmed to be zero, the controller has computed `target=2` and every orch node has scale-down protection, may you use `kubectl -n e2b scale deploy/orch-capacity --current-replicas=3 --replicas=2` to restore this round's test placeholders to the default minimum. Adjust according to the actual minimum and current value. This operation doesn't delete VMs directly; don't run it on a cluster that is serving business traffic.

### Team concurrency limit

Besides node capacity, the E2B API limits the number of concurrently running sandboxes per team; beyond it, create requests return `429: Rate limit exceeded ... maximum number of concurrent E2B sandboxes (N)`. Paused sandboxes don't count. Upstream v0.32.0 has no configuration option for this; the value exists only in PostgreSQL, and the api reads it per team:

- `public.project_limits`: per-team override rows; if the team has a row, it is used. In databases upgraded from earlier versions, the `system@e2b.dev` team has a row.
- `public.default_limits`: a single-row table; teams without an override row (including `local-dev team` created by seed) use it. The upstream default is `concurrent_sandboxes = 10`; deleting this row is forbidden, only UPDATE is allowed.

This project manages the value with `TEAM_CONCURRENT_SANDBOXES` in `.env`, default 24, roughly the number of 512 MiB sandboxes that 2 D4s_v6 sandbox nodes can hold. After every `scripts/deploy.sh platform`, the chart's `team-limits` hook uses `PG_CONNECTION` to set `concurrent_sandboxes` in both tables to this value. These two are configuration tables reserved by upstream, so modifying them doesn't count as changing E2B code. Note:

- **It takes up to 5 minutes to take effect**. The api caches team information (including the limit) in Redis, with entries kept for at most 5 minutes; after an entry is more than 1 minute old, the next request rereads the database in the background. So with traffic, the new value usually takes effect within 1–2 minutes. The cache is not in the api process, so restarting the api doesn't make the new value take effect sooner.
- The value overrides all teams, including values set manually for a team in `project_limits`. Values changed by hand are also reverted to the `.env` value on the next apply.
- Before raising it, calculate node capacity: `ORCH_POOL_MAX_COUNT` × sandboxes per node (`SANDBOX_HUGEPAGES` × 2 MiB ÷ memory per sandbox). When the limit exceeds this capacity, the `.env` check warns, and the excess requests fail for lack of node resources instead of returning 429.

While the cluster is stopped you can also change the database directly from the deployment machine, with the same SQL as the hook:

```sql
UPDATE public.default_limits SET concurrent_sandboxes = 24 WHERE concurrent_sandboxes <> 24;
UPDATE public.project_limits SET concurrent_sandboxes = 24 WHERE concurrent_sandboxes <> 24;
```

The two tables also contain per-sandbox limits such as `max_vcpu`, `max_ram_mb` and `max_length_hours`, which this project doesn't manage. The Dashboard's Database page can view these two tables read-only.

### Control plane

`api` and `client-proxy` are stateless and run 1 replica each by default to save cost (no PDB is created with a single replica, to avoid blocking node drains). When you need high availability, set `E2B_VALUES='{"api":{"replicas":2},"clientProxy":{"replicas":2}}'` in `.env`, then run `scripts/deploy.sh platform`; a PDB is created automatically when replicas are more than 1.

## Node maintenance: draining a sandbox node

For pool-wide maintenance, pause user traffic and builds first. Check `sandboxCount`, `sandboxStartingCount`, `outstandingWork` and actual host placement before continuing. The [read-only verification commands](verification.md#read-only-checks-and-benchmark-reports) support pre-maintenance and recovery checks. Plan [availability-zone exercises](advanced.md#availability-zones-and-maintenance) separately.

```bash
NODE=aks-orch-xxxxx-vmss000001
ADMIN=$(kubectl -n e2b get secret e2b-secrets -o jsonpath='{.data.ADMIN_TOKEN}' | base64 -d)
# Without a domain the public ingress drops the admin token, so use port-forward for admin endpoints; with a domain you can use api_url instead.
kubectl -n e2b port-forward svc/api 8080:80 >/dev/null &
API=http://127.0.0.1:8080

# 1. Mark as draining: the api stops placing new sandboxes on the node, existing sandboxes keep running
curl -X POST "$API/nodes/$NODE" -H "X-Admin-Token: $ADMIN" -H 'Content-Type: application/json' -d '{"status":"draining"}'
# 2. Wait for the node's sandboxCount to reach zero (sandboxes time out or are paused/killed by users)
curl -s "$API/nodes" -H "X-Admin-Token: $ADMIN" | jq '.[] | {id, status, sandboxCount}'
# 3. cordon + drain (DaemonSets are not affected by drain; the orchestrator stops when the node is deleted)
kubectl cordon "$NODE"
kubectl drain "$NODE" --ignore-daemonsets --delete-emptydir-data
# 4. Restore after maintenance
kubectl uncordon "$NODE"
curl -X POST "$API/nodes/$NODE" -H "X-Admin-Token: $ADMIN" -H 'Content-Type: application/json' -d '{"status":"ready"}'
```

Running only `kubectl cordon` doesn't stop the api from placing sandboxes on the node, because scheduling decisions are made inside E2B. You must mark the node `draining` through the `/nodes` endpoint.

With autoscaling on, orch-autoscaler only picks scale-down candidates among `ready` and uncordoned nodes and won't touch manually maintained nodes. A node under maintenance provides no capacity: after more than 5 minutes, if the remaining nodes can't hold the demand, it scales out a new node (which incurs cost; if you don't want that, first run `kubectl -n e2b scale deploy/orch-autoscaler --replicas=0` and restore it after maintenance).

`node-prep` restarts kubelet when the hugepages reported by the node don't match the host, and stops restarting after 3 consecutive mismatches, logging `still differs ... not restarting again`. Failures reading the node object are only retried, without restarting.

## Switching AKS egress

The shared NAT is kept by default. New clusters can set `AKS_OUTBOUND_TYPE=loadBalancer` directly, together with `DASHBOARD_POSTGRES_MODE=private` or `disabled`. Deploy infra first, configure the access AKS needs using `aks_egress_ip`, then deploy platform and dashboard. `private` only confirms that the Dashboard can already reach PostgreSQL over the private network; it creates no additional network resources.

Existing clusters use the [migration path for a bring-your-own VNet](https://learn.microsoft.com/azure/aks/egress-outboundtype). For each row below, first change `.env`, run `scripts/deploy.sh infra-plan` to review, then run `scripts/deploy.sh infra` separately. Confirm AKS is running normally and backups are ready, and schedule a maintenance window with no builds and no important long-lived connections; **switching changes the public source IP and existing connections may be interrupted**. Don't do it at the same time as a VM size rotation, Cilium or a version upgrade.

| Step | `AKS_OUTBOUND_TYPE` | `EGRESS_MIGRATION` | Acceptance criteria |
|---|---|---|---|
| Current state | `userAssignedNATGateway` | `false` | AKS and Dashboard share `nat_egress_ip`. Record the egress and existing allow rules |
| Reserve | `userAssignedNATGateway` | `true` | Apart from existing resource drift, only a separate LB public IP is added. Get the address with `terraform -chdir=terraform/infra output -raw lb_egress_ip` and pre-allow it in PostgreSQL, the restricted AKS API and other destination services, keeping the old IP |
| Cut over | `loadBalancer` | `true` | AKS is updated in place, the two NAT associations of system/sandbox are removed, and the Dashboard keeps using the old NAT. Check the items below. The gateway and extra IP are still billed at this point |
| Finish | `loadBalancer` | `false` | **First** choose `DASHBOARD_POSTGRES_MODE` in the previous step, deploy dashboard separately, and verify the direct private connection or turn off Database. Only after confirming no quick rollback is needed, remove the NAT, the Dashboard's NAT association and the original IP. Rerun dashboard to sync outputs, recheck access, and clean up the old IP from allowlists |

`infra` checks the same saved Terraform plan. Changing egress, releasing a public IP or rotating the orch VM size requires reading the prompt at a terminal and typing the cluster name; `all` and non-interactive deployments can't confirm on your behalf. If the plan would replace the cluster, delete orch, or lacks either pre-allocated address during a switch, the script exits immediately. `moved` only maps the original NAT resources to new Terraform addresses and shouldn't cause any deletion in the cloud. Applying directly without the script skips the plan protection.

**Verification and rollback**:

1. After each switch, run `scripts/deploy.sh check-egress`. It only reads Azure's actual `outboundType`, static addresses, subnet NAT associations, Envoy inbound frontend, LB outbound rules and port counts. If they don't match the configuration, stop before the next step and check `az aks show -g <RG> -n aks-<prefix> --query networkProfile` and `az network lb outbound-rule list -g <RG>-aks-nodes --lb-name kubernetes`. A subnet NAT takes precedence over LB rules. Finally, use request logs on your own server to compare the public source IPs from AKS and the Dashboard; don't mix the two up. After an `infra` switch, go by its outputs and Azure; the old `dashboard` state only reflects the new egress after that stage is updated.
2. Confirm that `/health`, `base` creation, template builds, private Redis/Blob, Dashboard sign-in, ClickHouse queries and the Database path work. Under representative concurrent downloads, check the LB's `Used SNAT Ports`, `Allocated SNAT Ports`, `SNAT Connection Count` and failed connections in Azure Monitor. Tests that depend on the NAT egress identity only apply in the original NAT mode.
3. One [static outbound IP](https://learn.microsoft.com/azure/aks/configure-load-balancer-standard) provides 64000 SNAT ports. The default is 4096 per node; for the maximum of 2+3+1 system, orch and build nodes plus 1+1+1 upgrade surge, 9 nodes in total, 36864 are reserved. Extra nodes such as test pools are counted separately. `0` means automatic allocation, which in small clusters is usually only 1024 per node, so watch for concurrent connection exhaustion. If you can't reserve enough ports, keep the NAT.
4. To roll back before finishing: keep `EGRESS_MIGRATION=true`, first switch back to `userAssignedNATGateway`, verify the original address and both subnet associations, then turn off the migration switch to release the LB egress. After finishing, the original address can't be guaranteed to be recoverable: keep `loadBalancer` and first turn on the migration switch, take the newly created `nat_egress_ip` and allow it again, then fall back in the order above. If the original IP has been released, revoke the old authorizations promptly.

## Rotating the orch VM size

New clusters default to `ORCH_POOL_VM_SIZE=Standard_D4s_v6` and keep `BUILD_POOL_VM_SIZE=Standard_D4ds_v6`. Before switching an existing D4ds_v6 sandbox pool, first verify resume in both directions and sustained reads and writes with the [temporary verification pool](../terraform/d4s-test/README.md). **An AzureRM 5.15 `vm_size` update, even when shown as `update in-place`, creates a temporary pool, deletes the original pool, recreates the pool with the same name and then deletes the temporary pool, without waiting for Firecracker draining.** See the [provider documentation](https://registry.terraform.io/providers/hashicorp/azurerm/5.15.0/docs/resources/kubernetes_cluster_node_pool).

1. In an isolated maintenance window, suspend external create, resume and build requests. Check the target VM size quota, subnet and SNAT ports, counting capacity as if the original and temporary pools may exist at the same time. Confirm there is no pool named `orchtmp`; if there is, first investigate whether the last rotation was interrupted.
2. Record the current replica counts of the API, the autoscaling controller and the placeholder Deployment. Pause the autoscaling controller with `kubectl -n e2b scale deploy/orch-autoscaler --replicas=0` (only if enabled). Following [Node maintenance](#node-maintenance-draining-a-sandbox-node), first set all original orch nodes to stop accepting work, wait for sandboxes, starting tasks and unfinished work to reach zero, and check the host processes. After confirming there is no workload, temporarily scale `api` and `orch-capacity` to 0 during the maintenance window, so that traffic doesn't enter the temporary pool and old placeholders don't trigger scale-out. **This suspends the API service.** Don't delete nodes manually.
3. Change `ORCH_POOL_VM_SIZE`, and in this maintenance session run `ORCH_POOL_ROTATION_ENABLED=true scripts/deploy.sh infra-plan` and `ORCH_POOL_ROTATION_ENABLED=true scripts/deploy.sh infra`. Check that only orch is being rotated. Don't leave `ORCH_POOL_ROTATION_ENABLED` on long term. If it fails, keep requests stopped, check the actual state of both pools and restore enough healthy nodes; never blindly delete a pool that still has sandboxes.
4. Confirm that `orchtmp` has been deleted and at least two nodes of the target size are Ready under the original pool name. Restore the original placeholder replicas, wait for `orchestrator` on the new nodes to be ready, then restore `api` and the previously paused controller. Check API registration, scale-down protection and that temporary maintenance states are cleared. After turning off `ORCH_POOL_ROTATION_ENABLED`, review the plan again; removing the temporary pool name setting itself shouldn't change the VM size again. Run the [multi-node verification](verification.md) before accepting work again. Rollback also requires draining and rotation; you can't restore running sandboxes just by changing `.env` back.

**Build pool:** changing `BUILD_POOL_VM_SIZE` makes the `infra` stage rotate the pool through a temporary `buildtmp` pool. There is no confirmation prompt, and running builds are interrupted. Stop new builds and wait for active ones to finish first, allow vCPU quota for both pools, and keep the build pool started. After the rotation, check that `buildtmp` is gone and build a test template.

## Upgrades

### Choosing the upgrade path by component

A component's [code origin and hosting location](architecture.md#component-ownership) determine the upgrade path. When changing one component, first confirm the resources in the Terraform plan and any rolling updates it may trigger, then run the corresponding stage.

| Component to update | Where to change versions or configuration | Deployment and verification |
|---|---|---|
| **Official E2B runtime, migrators and tools** | E2B `images` and `artifacts` in [`charts/e2b/values.yaml`](../charts/e2b/values.yaml), and `appVersion` in [`Chart.yaml`](../charts/e2b/Chart.yaml) | `scripts/deploy.sh platform`; recreate `orchestrator` node by node as below, update `template-manager` after builds finish, and rerun the [multi-node verification](verification.md) |
| **E2B SDK / CLI** | Official SDK/CLI release version in the user's environment; adjust fixed dependencies of verification scripts in the scripts themselves. The SDK bundled in the upstream `node-e2b` image updates with the image version | Re-verify create, commands, files, ports, pause and resume with the new SDK. When only the client is updated, server images don't need to be redeployed |
| **Azure infrastructure** | `.env` and `terraform/infra/`; resource group, storage and related permissions for Terraform state are in `terraform/bootstrap/` | `scripts/deploy.sh infra` (`bootstrap` for state resources only). Upgrade existing AKS Kubernetes and node images with the [maintenance procedure](#aks-and-node-images); if Terraform outputs or Secrets that downstream depends on change, then update `infra → platform → dashboard` |
| **Your own PostgreSQL** | The database owner maintains the server version, backups, extensions and network; this project connects through `PG_CONNECTION` in `.env` | Verify E2B data migrations in pre-production. Only when connection details change, update `platform` and `dashboard` and confirm applications use the new connection |
| **Third-party ClickHouse, Vector, OpenTelemetry Collector, psql client** | Third-party `images` in `charts/e2b/values.yaml`; integration configuration in `charts/e2b/files/` and `templates/` | `scripts/deploy.sh platform`; verify that migrations, official metrics, the three custom metrics and logs are each written to ClickHouse, and check Dashboard queries |
| **Third-party Envoy Gateway, cert-manager** | `envoy_gateway_version` and `cert_manager_version` in [`terraform/platform/variables.tf`](../terraform/platform/variables.tf); Helm parameters in `terraform/platform/main.tf`, Gateway and routes in [`charts/e2b/templates/gateway.yaml`](../charts/e2b/templates/gateway.yaml) | Update the CRDs before upgrading Envoy Gateway (see [Third-party open source dependency versions](#third-party-open-source-dependency-versions)), then `scripts/deploy.sh platform`; verify the E2B API, sandbox port routing and the HTTPS certificate (when a domain is configured) |
| **This project's node adaptation and sandbox node collector** | `charts/e2b/templates/node-prep.yaml`, [`sandbox-node-collector.yaml`](../charts/e2b/templates/sandbox-node-collector.yaml); metrics and egress audit scripts in `charts/e2b/files/` | `scripts/deploy.sh platform`; check one collector Pod per `orch` node, all containers ready, and [metrics and audit data stored](#sandbox-node-collector-sandbox-node-collector). Do changes involving kubelet or node configuration in a maintenance window |
| **This project's Dashboard, sandbox abuse monitoring and Azure hosting resources** | `dashboard/src/lib/server/abuse-monitoring.ts` combines the two kinds of signals; mining determination and scoring are in `mining-rule.ts`, `mining-score.ts` and `mining-assessment.ts`; scan queries are in `egress-review.ts`; all thresholds of both rule types are centralized in `dashboard/src/lib/abuse-rules.ts`. ACR, Container Apps and Log Analytics are in `terraform/dashboard/` | `scripts/deploy.sh dashboard`; use the [module verification samples](abuse-monitoring.md#verification-samples-and-measurements) to check both signal types in the list and detail views and the historical scan evidence in `Egress review`. Update `platform` together when the collection protocol changes |
| **This project's offline mining simulation template** | `scripts/mining-simulation.py`, `scripts/lib/mining-simulation-workload.py` | Rebuild with the [test template command](dashboard.md#verifying-with-an-offline-workload) plus `--rebuild` to update the template through the E2B API; no need to redeploy AKS workloads |
| **This project's scan simulation template** | `scripts/scan-simulation.py` | Following the [block record verification](abuse-monitoring.md#verifying-suspected-scans-with-real-block-records), check `Suspected scan`, target count and block count for each test ID; rebuild the template after this deployment's NAT address changes |
| **This project's legitimate workload control templates** | `scripts/abuse-control-templates.py`, `scripts/lib/video-processing-workload.sh`, `scripts/lib/actuarial-workload.py` | Build and run `video-processing` and `actuarial-batch` with the [verification commands](abuse-monitoring.md#verification-samples-and-measurements), checking both workload outputs and alert state |

Terraform and provider constraints are in each module's `versions.tf`, and the actual provider versions are locked by `.terraform.lock.hcl`. Documentation-only changes need no deployment. A Helm chart change reruns the existing migration, seed and template build hooks; this is separate from the `OnDelete` instance updates of `orchestrator` / `template-manager`.

### E2B version

2026-12-25: compared runtime `124f055cb6` and E2B `3b5bddd7d9` with the published packages. Embed remains `v0.32.0` with envd `v0.10.0`. The verification scripts now pin Python SDK `2.68.1`. The JavaScript SDK and CLI targets are `2.68.0` and `2.26.2`. Check [release readiness](release.md) for the distinction between selected and field-tested versions.

E2B service images and artifacts are pinned in `images` and `artifacts` in `charts/e2b/values.yaml`. To upgrade, first compare the upstream [Embed configuration on `main`](https://github.com/e2b-dev/runtime/blob/main/embed/kubernetes/kustomization.yaml) and the [release history](https://github.com/e2b-dev/runtime/releases), going by Embed's actual release tag, and check whether `E2B_VALUES` in `.env` overrides image versions. Check the new version's environment variables, migrations, template artifacts, Azure storage integration, and the APIs and metric definitions the Dashboard depends on, then update the version. Don't use a `main` commit hash as a release image tag.

Currently pinned to E2B Embed **v0.32.0**, verified on 2026-12-13 against the deployment configuration on `main` (`08b89af151`) of `e2b-dev/runtime`. Rechecked on 2026-12-21: there is still no release newer than v0.32.0; the Embed configuration on `main` (`1c804f3d`) points tools / node-e2b / seed to the unreleased build `v0.32.202612170507-3ca1ef235dc`, which adds a daily usage report enabled by default (`E2B_USAGE_REPORT`); this will be followed once officially released, deciding then whether to disable the report. Rechecked on 2026-12-23: the conclusion is unchanged (`main` is `304090c7`, and the latest Embed release is still 0.32.0). The table below distinguishes images released by E2B from artifacts chosen by Embed:

| Component | Version |
|---|---|
| api / db-migrator / client-proxy / clickhouse-migrator | `v0.32.0` |
| tools / node-e2b / seed | `v0.32.0` |
| orchestrator (including template-manager) | `v0.32.0` |
| envd | `v0.10.0` |
| firecracker | `v1.17-0.5.0` (passed to the orchestrator through `DEFAULT_FIRECRACKER_VERSIONS`) |
| Kernel | `vmlinux-6.1.177_5008931` |
| busybox | `1.36.1` |

Since v0.30.0 the orchestrator enables `CREATE_HUGEPAGE_ADMISSION` (rejecting before start or resume when the hugepage pool is insufficient), consistent with upstream. The per-node sandbox limit, concurrent start count and network slot pool can be adjusted with `sandboxNode.maxSandboxesPerNode`, `maxStartingInstancesPerNode` and `networkReusedSlotsPoolSize`; leave them empty to use the defaults.

1. Before updating `artifacts.orchestratorVersion`, generate the egress audit profile for the new version and commit it together:

   ```bash
   uv run scripts/derive-egress-profile.py <new version> --write
   ```

   The script downloads the orchestrator released upstream and writes it into `charts/e2b/files/egress-profiles.json` keyed by SHA-256. Old and new versions coexist during the node-by-node rollout, so keep the old version's profile until all nodes are upgraded. If derivation fails, upstream has changed the firewall implementation; adapt `charts/e2b/files/egress-verdict.c` first, otherwise `tracer` on new nodes won't become ready and egress auditing is interrupted (sandboxes are not affected).
2. After updating versions, run `scripts/deploy.sh platform`. `db-migrator` runs the migrations first as a pre-upgrade hook, then api/client-proxy roll; `clickhouse-migrator` is a post-upgrade hook. Database migrations may not be reversible along with the image version, so for upgrades involving migrations, verify backup and restore first.
3. The DaemonSets on sandbox nodes use `OnDelete` and need to be rolled node by node: mark the node draining as in the previous section and wait for sandboxes to end, then delete the node's Pod.

   ```bash
   kubectl -n e2b delete pod -l app.kubernetes.io/name=orchestrator --field-selector spec.nodeName=$NODE
   ```

   The new Pod's `fetch-artifacts` downloads the new versions of orchestrator, envd and the kernel. Old kernel and firecracker versions remain on the node for existing templates.
4. Update `template-manager` after build tasks finish. Retest template builds, sandbox distribution and cross-node pause/resume following the [verification document](verification.md), then confirm the Dashboard charts and alert data, and record the actually verified version.

### Third-party open source dependency versions

These are images or Helm charts released by their respective projects and deployed on AKS. E2B's migrators belong to the previous section; the ClickHouse database itself belongs here; changing its version requires checking the compatibility of the two.

| Dependency | Currently pinned version | Upgrade focus |
|---|---|---|
| ClickHouse | `26.8.71.3` (26.8 LTS) | Back up data first, re-verify E2B migrations and queries, the PVC and `otel` tables. Verified locally that the v0.32.0 `clickhouse-migrator` completes all migrations on `26.8.71.3`; don't base a recovery plan on downgrading ClickHouse in place |
| Vector | `0.64.0-alpine` (upstream `embed/compose` is still 0.62.0) | The incompatibilities in 0.63/0.64 (boolean shorthand, source-level `acknowledgements`, VRL reading metric values) aren't used by this project's configuration. Check decoding, framing and the Secret backend in `charts/e2b/files/vector.toml`, and confirm logs are actually written to ClickHouse, not just the HTTP status code |
| OpenTelemetry Collector Contrib | `0.167.0` (upstream `embed/compose` is still 0.166.0) | 0.167.0 removed the `include`/`exclude` syntax of the filter processor (the old configuration fails at startup with `'metrics' has invalid keys: include`); `otel-collector.yaml` now uses OTTL `metric_conditions` with the same semantics (unanchored regex). At startup it warns that the batch processor is deprecated and duplicates the exporter's own batching; these are only warnings, and we stay consistent with upstream for now. Check the OTLP receiver, filtering and ClickHouse exporter in `charts/e2b/files/otel-collector.yaml`; verify `e2b.*`, `sandbox.host.*` and other service metrics separately |
| psql client | `postgres:19.0-alpine` | Only affects the `db-migrator` init container; verify PostgreSQL TLS and roles. Doesn't upgrade the external PostgreSQL server |
| Envoy Gateway chart | `1.10.1` (`oci://docker.io/envoyproxy/gateway-helm`) | Helm only creates CRDs on first install; before upgrading run `helm template eg oci://docker.io/envoyproxy/gateway-helm --version <new version> --include-crds \| kubectl apply --server-side --force-conflicts -f -` (applying only the CRDs from the output also works). Then re-verify the fixed public IP binding, the `Gateway` `Programmed` status, API and sandbox routes, and long-lived WebSocket connections |
| Ubuntu (egress audit) | `24.04` (`images.auditUbuntu`, pinned by digest) | Only used by the `tracer` container to install BCC and by the `egress-audit-db` configuration Job; after upgrading confirm the probes can still attach |
| cert-manager chart | `v1.22.0` | With a domain, re-verify CRDs, Workload Identity and DNS-01 issuance with Azure DNS. The incompatibilities in 1.22 (ECDSA default P-384, stricter validation, wildcard CNAME) don't affect this project: certificates use the default RSA keys, and DNS-01 writes directly to the Azure DNS zone |

The Vector configuration uses `decoding`/`framing` to handle HTTP logs, and the ClickHouse password is read through a mounted `directory` Secret backend (`SECRET[k8s.CLICKHOUSE_PASSWORD]`). The OpenTelemetry Collector sets `create_schema: false` for E2B metrics, with table schemas maintained by E2B's `clickhouse-migrator`; the `otel` database used by the Dashboard has its tables created by the exporter. These are integration configurations of this project and must be re-verified when images are upgraded.

Terraform requires `>= 1.11`; verified with `1.17.3`. For the actual provider versions of each module, see its `.terraform.lock.hcl`.

### Metrics collection (otel-collector)

- Switch: `otelCollector.enabled` in `charts/e2b/values.yaml` (default `true`). When off, services no longer set `OTEL_COLLECTOR_GRPC_ENDPOINT`, so no metrics are reported and the charts on the Dashboard's Observability page and sandbox detail page have no data (logs are still available, since logs go through Vector).
- After enabling, disabling or changing the collector address, api and client-proxy roll with `helm upgrade`; orchestrator and template-manager are `OnDelete`, so delete Pods node by node as in the previous section for the new environment variables to take effect.
- Check that data is being written:

  ```bash
  kubectl -n e2b logs deploy/otel-collector --tail=50
  # metrics_gauge / metrics_sum are Null engine entry tables; data is in the materialized view target tables
  kubectl -n e2b exec clickhouse-0 -- sh -c 'clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" \
    -q "SELECT metric_name, count(), max(timestamp) FROM sandbox_metrics_gauge GROUP BY metric_name"'
  # Other service metrics (Dashboard Observability → Services) are in the otel database, kept for 7 days
  kubectl -n e2b exec clickhouse-0 -- sh -c 'clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" \
    -q "SELECT ServiceName, uniq(MetricName), max(TimeUnix) FROM otel.otel_metrics_sum GROUP BY ServiceName"'
  ```

- Retention of the `otel` database is determined by the `ttl` of the collector's `clickhouse/otel` exporter (`charts/e2b/files/otel-collector.yaml`, default `168h`). The exporter only writes the TTL when creating tables; after changing it, run `ALTER TABLE otel.<table> MODIFY TTL ...` on existing tables, or drop the `otel` database and let the collector recreate it. Space usage is shown in the Dashboard under Observability → Storage.
- The data disk (PVC `data-clickhouse-0`, default 32Gi Standard SSD) is dynamically provisioned by the StorageClass `e2b-disk` created by platform, and the disk carries all the tags output by infra (AKS's built-in `managed-csi` doesn't tag disks). A StatefulSet's `volumeClaimTemplates` can't be modified after creation, and the chart keeps the existing StatefulSet's StorageClass, so environments deployed before 2026-12-13 still use `managed-csi`, and that disk needs to be tagged once: `az tag update --resource-id <disk ID> --operation Merge --tags $(terraform -chdir=terraform/infra output -json tags | jq -r 'to_entries[] | "\(.key)=\(.value)"')`, where the disk ID can be obtained with `kubectl get pv $(kubectl -n e2b get pvc data-clickhouse-0 -o jsonpath='{.spec.volumeName}') -o jsonpath='{.spec.csi.volumeHandle}'`. Likewise, `clickhouse.storageSize` only takes effect on first creation; to expand, increase the PVC directly: `kubectl -n e2b patch pvc data-clickhouse-0 -p '{"spec":{"resources":{"requests":{"storage":"64Gi"}}}}'`. Both StorageClasses allow online expansion.
- The read-only account `dashboard` that the Dashboard uses to read ClickHouse is defined in `charts/e2b/files/clickhouse-dashboard-user.xml`, and its password is in the platform Terraform state (output `clickhouse_dashboard_password`). After changing this file, the ClickHouse StatefulSet rolls on `helm upgrade` (the Pod template carries a configuration checksum); during the restart, metrics and logs written by E2B are briefly buffered in the collector / Vector.
- ClickHouse's own `system.*_log` tables are kept forever by default. `charts/e2b/files/clickhouse-config.xml` disables profiling and per-second metric logs, and keeps `query_log`, `part_log` and `error_log` for 7 days. **In environments deployed before this change**, old tables aren't deleted automatically (disabled tables stay as they are; for the three kept ones, the next write renames the old table to `*_0`, `*_1` and so on and creates a new one). After upgrading, run this once to drop disabled tables, renamed historical tables and the `error_log` that has no TTL yet:

  ```bash
  kubectl -n e2b exec -i statefulset/clickhouse -- sh <<'SH'
  ch() { clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" -q "$1"; }
  off='asynchronous_metric_log|background_schedule_pool_log|instrumentation_trace_log|metric_log|opentelemetry_span_log|processors_profile_log|query_metric_log|query_thread_log|query_views_log|text_log|trace_log'
  for t in $(ch "SELECT name FROM system.tables WHERE database = 'system' AND (match(name, '^($off)\$') OR match(name, '_log_[0-9]+\$') OR (name = 'error_log' AND engine_full NOT LIKE '% TTL %'))"); do
    echo "drop system.$t"
    ch "DROP TABLE IF EXISTS system.$t SYNC"
  done
  SH
  ```

### Sandbox node collector (sandbox-node-collector)

One Pod per `orch` node. `sandboxNodeCollector.metrics.enabled` in `charts/e2b/values.yaml` controls `metrics` (requires OTel); `sandboxNodeCollector.egressAudit.enabled` independently controls `tracer` and `writer`. Both are on by default; when both pipelines are off, this DaemonSet isn't created. Updating either enabled module rolls the whole collector Pod.

`kubectl -n e2b describe pod <collector Pod name>` shows container states separately. `metrics` is ready when the most recent sample was reported successfully or the node is idle; `tracer` is ready after attaching its probes successfully. When the orchestrator process exits (restart, upgrade, Pod recreation on the node), `tracer` exits with code 0 and attaches to the new process after kubelet restarts it, so it is normal for `tracer`'s `RESTARTS` to grow with the number of orchestrator restarts and for the last state to be `Completed`; `writer` checks that the local queue is accessible, and on delivery failure keeps the batch and logs it. Credentials for writing to ClickHouse are injected only into `writer`. For storage verification of the audit pipeline and log commands, see [Always-on collection coverage and operations](abuse-monitoring.md#always-on-collection-coverage-and-operations).

- Sampling interval: `sandboxNodeCollector.metrics.intervalSeconds`, default 5 seconds.
- The script is `charts/e2b/files/metrics.sh`, running in the upstream `tools` image (which ships bash, jq and curl). Each round scans `/proc` for firecracker processes whose command line contains `fc-<sandboxID>-<executionID>.sock`, reads `/proc/<pid>/io`, `/sys/block/nbdN/stat` and the `eth0` byte counters in `/proc/<pid>/net/dev`, and pushes them as OTLP/HTTP JSON to `http://otel-collector:4318/v1/metrics`.
- Metrics container privileges: `hostPID: true`, root, non-privileged, with only `SYS_PTRACE` additionally retained (needed to read `/proc/<pid>/io` and `fd` of other processes), AppArmor `Unconfined`; the host `/sys` is mounted read-only, the root filesystem is read-only, and no ServiceAccount token is mounted.
- Check that it is working:

  ```bash
  kubectl -n e2b get pods -l app.kubernetes.io/name=sandbox-node-collector -o wide
  kubectl -n e2b logs ds/sandbox-node-collector -c metrics --tail=20
  # Collect once and print the OTLP JSON without pushing
  kubectl -n e2b exec <pod> -c metrics -- env DRY_RUN=1 bash /collector/metrics.sh | jq .
  # Latest cumulative values of a sandbox in ClickHouse
  SID=<sandboxID>
  Q="SELECT MetricName, Attributes['direction'] AS dir, argMax(Value, TimeUnix) AS total, max(TimeUnix) AS last
     FROM otel.otel_metrics_sum
      WHERE ServiceName = 'sandbox-node-collector' AND Attributes['sandbox_id'] = {sid:String}
     GROUP BY MetricName, dir"
  kubectl -n e2b exec clickhouse-0 -- sh -c \
    'clickhouse-client --user clickhouse --password "$CLICKHOUSE_PASSWORD" --param_sid="$0" -q "$1"' "$SID" "$Q"
  ```

- Data meaning and limitations:
  - Byte counts are the reads and writes by the firecracker process that actually reach the storage layer. Reads that hit the host page cache aren't counted, and reads and writes absorbed by the guest page cache inside the sandbox don't appear either, so the values are usually smaller than what `/proc/diskstats` shows inside the sandbox.
  - Request counts come from the NBD device and include the probe reads made when the kernel attaches nbd, so read counts are slightly higher than what the sandbox actually issued.
  - Only the rootfs (NBD) is counted. Resuming after a pause starts a new firecracker process (a new `execution_id`), and counting restarts from 0; the Dashboard computes increments per `execution_id` segment, so there are no negative values or spikes.
  - Retention is the same as other service metrics (`otel` database, 7 days).

### AKS and node images

The Kubernetes version isn't upgraded automatically (`automatic_upgrade_channel = null`). The node OS uses `node_os_upgrade_channel = NodeImage` and reimages nodes only within the weekly maintenance window `maintenance_window_node_os`, by default 4 hours starting Sunday 18:00 UTC (Monday 02:00 China Standard Time), adjustable with the Terraform variable `node_os_maintenance_window`. Reimaging ends the sandboxes on the node, so long-running sandboxes should avoid this window; it isn't performed while AKS is stopped. View the schedule: `az aks maintenanceconfiguration show -g e2b-on-aks --cluster-name aks-e2b -n aksManagedNodeOSUpgradeSchedule`. `kubernetes_version` and the node pools' `orchestrator_version` are ignored by Terraform, so changing `KUBERNETES_VERSION` in `.env` only affects newly created clusters; upgrade existing clusters with the commands below. AKS only allows upgrading one minor version at a time (for example 1.34 → 1.35 → 1.36 → 1.37). Steps within a maintenance window:

```bash
az aks upgrade -g e2b-on-aks -n aks-e2b --control-plane-only -k <version>
az aks nodepool upgrade -g e2b-on-aks --cluster-name aks-e2b -n system -k <version>
# Sandbox node pool: first mark all nodes draining and wait until empty, then upgrade (max_surge=1, drain timeout 30 minutes)
az aks nodepool upgrade -g e2b-on-aks --cluster-name aks-e2b -n orch -k <version>
# Upgrade the build pool after build tasks finish
az aks nodepool upgrade -g e2b-on-aks --cluster-name aks-e2b -n build -k <version>
```

After changing the node image or kernel, confirm that the upstream preflight still passes: `kubectl -n e2b logs <orchestrator-pod> -c preflight`.

## Secret rotation

Regular `apply` and `scripts/deploy.sh output` hide operator credentials. In a private terminal, `scripts/deploy.sh output --show-secrets` displays the SDK environment and, in token mode only, the Dashboard token. Keep terminal recordings, state and JSON outputs private. The E2B admin token requires a separate explicit Terraform query. Apply `platform` and `dashboard` once to mark legacy outputs sensitive.

The Dashboard template includes an opaque `CONFIG_REVISION` value. Changing a referenced secret creates a new Container Apps revision without rebuilding the image. Check that the latest revision is ready, sign in and verify the affected data source. A secret change made outside Terraform still requires a revision restart or deployment.

Passwords and tokens are generated by the `random_*` resources in `terraform/platform/main.tf`, written to Secrets in the `e2b` namespace, and injected into Pods as environment variables. Rotate with the deploy script, which reads all configuration from `.env`; **don't run `terraform apply -replace` directly**, which may revert `E2B_VALUES`, the team concurrency limit and so on to their defaults.

```bash
scripts/deploy.sh platform -replace=random_password.admin_token   # multiple -replace options can be given
```

After a Secret changes, one `helm upgrade` runs (with hooks such as migrations, seed, template build and audit accounts), and `statefulset/clickhouse` restarts automatically when its own password changes. Other Pods don't restart automatically; handle them as in the table below. `orchestrator` and `template-manager` are `OnDelete`: drain and delete Pods node by node using the method in [upgrades](#e2b-version).

| Secret | `-replace=` resource address or action | After rotation |
|---|---|---|
| Team API key | `random_id.team_api_key` | Run `scripts/deploy.sh dashboard` and update SDK clients. The seed Job writes the new key and **deletes the old seed key**, so the old key stops working immediately (keys created separately through the admin API are not affected) |
| Admin token | `random_password.admin_token` | `kubectl -n e2b rollout restart deploy/api deploy/orch-autoscaler` (omitting the latter stalls autoscaling with 401), then run `scripts/deploy.sh dashboard` |
| Sandbox access token hash seed | `random_password.hash_seed` | `kubectl -n e2b rollout restart deploy/api`. Issued sandbox access tokens become invalid, so do this when there are no running sandboxes |
| ClickHouse main password | `random_password.clickhouse` | `kubectl -n e2b rollout restart deploy/api deploy/otel-collector deploy/vector ds/sandbox-node-collector`, then delete orchestrator and template-manager Pods node by node |
| ClickHouse read-only account `dashboard` | `random_password.clickhouse_dashboard` | Run `scripts/deploy.sh dashboard` |
| ClickHouse audit account `egress_audit_writer` | `random_password.clickhouse_egress` | `kubectl -n e2b rollout restart ds/sandbox-node-collector` |
| PostgreSQL password | Change the password on your own PostgreSQL, update `PG_CONNECTION` in `.env`, and run `scripts/deploy.sh platform` | `kubectl -n e2b rollout restart deploy/api`; the Dashboard's database page also reads this connection string, so also run `scripts/deploy.sh dashboard` |
| Dashboard token | Change `DASHBOARD_TOKEN` in `.env` | Run `scripts/deploy.sh dashboard` |
| Redis access key | `az redisenterprise database regenerate-key`, then run `scripts/deploy.sh infra` and `scripts/deploy.sh platform` | `kubectl -n e2b rollout restart deploy/api deploy/client-proxy`, then delete orchestrator and template-manager Pods node by node |

## Cost (eastus2, approximate on-demand prices)

For 730 hours, four VMs with 128 GiB Premium OS disks and 30 hours of Dashboard activity, budget **$795.28/month** with the default two private endpoints, **$817.68** with five, or **$643.38** with five and just 30 hours of build pool runtime. Add external PostgreSQL, traffic, logs and other usage. See [the cost model](cost.md#azure-usage-cost-estimate).

For a new production deployment, review the [production overrides](../examples/production.env.example). With multiple replicas, API, client-proxy and Vector use host spread preferences and a disruption budget of one available replica. Verify actual pod placement on separate system nodes. The scheduler can still colocate replicas. These budgets cover voluntary evictions; ClickHouse remains single-replica.

| Trade-off | Impact | Production recommendation |
|---|---|---|
| AKS Free tier | No control plane SLA | `AKS_SKU_TIER="Standard"` (+$73) |
| Single replicas of api / client-proxy / Vector | Brief interruption of API and sandbox traffic during node maintenance or Pod restarts | Raise to 2 replicas with `E2B_VALUES`, `SYSTEM_POOL_MIN_COUNT="2"` |
| Redis B0 without HA | No replica; API briefly unavailable during Redis maintenance | `REDIS_SKU="Balanced_B1"`, `REDIS_HIGH_AVAILABILITY="true"` |
| orch on D4s_v6 with 6 GiB hugepages | About 12 sandboxes of 512 MiB per node | Add nodes, or verify a larger size and rotate following the maintenance procedure |
| LRS storage | Single datacenter redundancy | `STORAGE_REPLICATION="ZRS"` |

When not in use at all, you can stop the whole cluster (Redis, NAT and so on are still billed). Running sandboxes on Spot is not recommended, since eviction ends the sandboxes.

### Pause the build pool when only running existing templates

When `base` and the required templates are already in Blob, there are no in-progress or queued builds, and new build requests have been suspended, you can pause `build` with [AKS user node pool stop/start](https://learn.microsoft.com/azure/aks/start-stop-nodepools). With the minimum configuration this keeps 1 system and 2 orch nodes and runs one fewer D4ds_v6. This mode requires manual restore and can't be woken by build requests. Don't change `BUILD_POOL_MIN_COUNT` to 0: `template-manager` is a DaemonSet and can't trigger scale-from-zero, and `node-prep` also sets scale-down protection.

Run with Bash from the repository root. `scripts/build-pool.sh` obtains a temporary kubeconfig using the subscription, resource group and cluster name in `.env`; it doesn't change your current context and doesn't start the whole cluster. It requires `az`, `kubelogin`, `kubectl`, `jq` and permission to create, read and delete the check Job in `e2b`. Only for clusters without NAP enabled.

```bash
bash scripts/build-pool.sh status
```

**First suspend build requests from CI, users and deployment scripts, then confirm with `--builds-paused`.** The script uses a temporary Job in the cluster to check `public.active_template_builds` read-only, and refuses to stop the pool if there are active records or the check fails. This check can't block subsequent requests. Stopping the pool interrupts all workloads in it, and resources such as disks may still be billed. After stopping, verify that existing templates can create sandboxes, run commands and resume across nodes; if this fails, restore the build pool immediately.

```bash
bash scripts/build-pool.sh stop --builds-paused
```

Restore before builds, deployment upgrades (including the `base-template` hook) and full verification. Starting resumes compute charges; the script waits for the build Pod to be Ready, and you submit builds after the API completes service discovery.

```bash
bash scripts/build-pool.sh start
```

If waiting for startup times out, check `status` first, then rerun `start`; a pool already running is only checked for readiness. AKS pauses the pool's Cluster Autoscaler when stopping it and restores it on start. Don't operate on the VMSS directly. Measured on 2026-12-18, stopping the pool took about 93 seconds and starting until the Pod was ready about 120 seconds; reserve startup time before the build window. You can verify the build pipeline with `scripts/verify-build-window.py` as described in the [verification document](verification.md).

### Automatic build pool reaping

The following describes CLI leases. Enabling [Dashboard build windows](advanced.md#build-windows) adds an independent lease and a second check before stopping. An active Dashboard window also blocks manual `stop --builds-paused`. Only explicit requests can start the build pool.

After setting `BUILD_POOL_AUTO_STOP_MINUTES` (≥15, for example `60`) in `.env` and redeploying `infra` and `platform`, the following are created:

- a managed identity `id-<prefix>-build-reaper`, a custom role with only cluster read and node pool read/write, and a federated credential for `system:serviceaccount:e2b:build-pool-reaper` (none of them billed);
- a CronJob `build-pool-reaper`: every 5 minutes on system nodes, it queries active builds read-only and reads the expiry time (Unix seconds) of ConfigMap `build-pool-lease` through the Kubernetes API (granted permission to read only this one ConfigMap). When the lease has expired and there are no active builds, it initiates an AKS stop of the `build` pool; after signing in to Azure and before initiating the stop, it reads the lease again, to avoid conflicting with a `start` just run.
- Active builds are builds in `active_template_builds` that started within the last day (`in_progress`), and builds not yet started (`pending`, the client is still uploading files) within the last 30 minutes. Upstream only voids old `pending` records when the same template and tag are built again, so abandoned builds (for example, a 503 during upload) stay in the table forever and are therefore not counted.

Upstream returns 503 directly when there is no builder, and a DaemonSet doesn't trigger scale-from-zero, so **automatic wake-up on request is not possible**. Before builds, upgrades (including the `base-template` hook) and verification, run as usual:

```bash
bash scripts/build-pool.sh start            # writes the lease first (defaults to BUILD_POOL_AUTO_STOP_MINUTES), then starts and waits for the Pod to be Ready
bash scripts/build-pool.sh start --hold 180 # long build window
bash scripts/build-pool.sh release          # end the window early; the pool stops in the next round if there are no active builds
```

Note:

- If builds are still running when the lease expires, reaping waits for the next round after the builds end; from the end of a build to the pool stopping takes at most about 5 minutes plus the AKS pool stop time.
- A pool started directly through the portal or `az` has no new lease and may be stopped as early as the next round; always use the script.
- `start` reports 「节点池状态不稳定」 ("node pool state is unstable") when the pool is in `Stopping`; wait for the stop to complete and retry.
- After `start` returns, the API usually needs another 1–2 minutes to discover the build node; submitting a build during this time returns 503 `Error when getting available build client`; retry a little later.
- Reaping only checks active builds in the database and can't block requests submitted after the check; the lease is the window reserved for this, so build requests should be submitted within the lease.
- Setting it back to `0` and redeploying removes the CronJob and identity; a stopped pool must be started manually with `start`.
- While the pool is stopped, AKS reports `build` as autoscaling off with 0 nodes, and `terraform plan` shows it wants to change back to `min_count=1`. `scripts/deploy.sh infra` refuses to run when it detects this; first run `bash scripts/build-pool.sh start` (optionally with `--hold 15`), then deploy.
- When the whole cluster is started again after a stop, a stopped `build` pool may also be started, but without a new lease, so the reaper stops it again in the next round.
- View logs: `kubectl -n e2b logs -l app.kubernetes.io/name=build-pool-reaper -c reaper --tail=20`.

## Offline checks

`REQUIRE_BUILD_TOOLS=1 scripts/check.sh` runs the CI checks without an Azure account: the public file list, ShellCheck, a gitleaks secret scan of the Git history and current files, Python tests (including documentation links), Terraform formatting, validation and mock tests, Helm lint and rendering, Dashboard lint, type checks, unit tests and the production Next.js build. Dependency installation can require internet access. Without the flag, missing Helm, Bun, ShellCheck or gitleaks skips the corresponding checks.

## Alerts

The [operational webhook](advanced.md#operational-webhook) is independent of Azure Monitor. It reads E2B, autoscaler and ClickHouse signals in the cluster. Leave `OPS_ALERT_WEBHOOK_URL` empty to disable it.

`ALERT_EMAIL` in `.env` is empty by default and no resources are created. After filling in an email address and running `scripts/deploy.sh infra`, one Action Group and the following alerts are created:

| Alert | Condition |
|---|---|
| Redis memory | Above 80% (the eviction policy is NoEviction; the API fails when full) |
| Node NotReady | AKS reports any node NotReady (15-minute window) |
| SNAT failures | The outbound load balancer has failed SNAT connections (LB egress mode only) |
| Cluster stopped, storage account deleted, Redis deleted | Resource group activity log |

Metric alerts are billed per time series (about $0.1 per alert per month); activity log alerts and email are free. You are also notified of a deliberate cluster stop (`az aks stop`). Not covered: API health probing (requires a separate availability test, billed separately) and ClickHouse disk usage.

## Node metadata access restriction

The kubelet managed identity can read and write templates and snapshots, and is attached to all nodes. The `imds-guard` DaemonSet drops traffic from the Pod CIDR to `169.254.169.254` and `168.63.129.16:80,32526` in the `mangle/FORWARD` chain on every node; hostNetwork Pods such as the orchestrator are not affected. When an ordinary Pod needs to access Azure, use Workload Identity. Verify:

```bash
kubectl -n e2b exec deploy/api -- wget -qT5 -O- --header Metadata:true \
  'http://169.254.169.254/metadata/instance?api-version=2021-02-01'   # should time out
```

After the DaemonSet is deleted, rules already written remain until the node restarts.

## Destroy

```bash
scripts/destroy.sh          # dashboard → platform → infra, keeps the state account
scripts/destroy.sh --all    # also deletes the state account
```

The script checks the group, reads all three remote states and compares the subscription with nonempty infra state before the first deletion. `--all` also requires local bootstrap state. Confirm the resource group name. Any stage failure stops further deletions; completed deletions cannot be rolled back. For a **permanently unreachable** cluster, `--skip-unreachable-platform` skips Kubernetes cleanup after a second confirmation (`skip-<resource-group>`). State checks still apply. This leaves stale platform state if you keep the backend; reconcile it before reuse.

This deletes all sandboxes, templates and snapshots, and they can't be recovered. Your own PostgreSQL isn't deleted; E2B's tables and data remain in it. When redeploying into the same database, migrations skip what has already run; if you need a brand new environment, empty the database manually first. The Azure DNS zone is deleted with infra; clean up the NS records in the parent domain manually.
