# Multi-node field test report (eastus2)

**English** | [简体中文](../zh/reports/multinode-eastus2.md)

This report collects the deployment and verification results of this project on Azure `eastus2`. Public IPs and database and storage account names have been replaced with placeholders; VM sizes, versions and measured values are unchanged. For the steps to run today, see [multi-node verification](../verification.md).

## VM size comparison

The tests differ in date, software version and load; the numbers only describe what was observed each time and are not a controlled performance comparison.

| Sandbox node VM size | Test date | Multi-node scheduling and recovery | Other observations |
|---|---|---|---|
| `Standard_D8ds_v6` | 2026-10-29 | 7 of 8 sandboxes succeeded, spread across 2 nodes; pause and resume passed | The 1 failure was because only 4 GiB of hugepages was reserved at the time and leftover sandboxes occupied part of it |
| `Standard_D4ds_v6` | 2026-12-07 to 12-16 | All 16 sandboxes succeeded (8+8) | Scale-out 2→3: about 106 seconds from trigger until the API discovered the new node |
| `Standard_D4s_v6` | Since 2026-12-18 | Passed; cross-size recovery in both directions with `D4ds_v6` passed | Scale-out 2→3 about 117 seconds from trigger until the API confirmed ready; 120 seconds of rate-limited reads and writes, write + fsync P95 2.10 ms (1.56 ms on `D4ds_v6`) |

Template builds on `Standard_D4s_v6` are unverified. There are no measurements yet for AMD or Arm VM sizes.

The verification runs are recorded below in reverse chronological order, with some earlier sections at the end.

## Redeployment verification (eastus2, 2026-12-23)

E2B Embed v0.32.0, AKS 1.34.12, orch pool 2 × `Standard_D4s_v6`. After starting the cluster from Stopped, ran `deploy.sh all`: infra 0 added, 17 changed in place, 0 destroyed; platform unchanged; dashboard rebuilt the image and released it. `verify-multinode.py --count 8 --force-cross-node` created and verified 8 sandboxes in 5.4 seconds, 4 on each of the two nodes; cross-node recovery after pause passed.

## Security and operations hardening deployment (eastus2, 2026-12-22)

E2B is still Embed v0.32.0. Contents: Pod metadata access restriction (`imds-guard`), admin APIs moved to the internal load balancer, Dashboard hardening and sensitive column redaction, data deletion protection, autoscaling and reaper fixes, ClickHouse system log limits, optional alerts (not enabled in this environment). Environment: AKS 1.34.12, orch pool 2 × `Standard_D4s_v6`.

- **Deployment**: the cluster was Stopped; after `az aks start`, started the build pool and ran `infra` (0 added, 17 changed in place, 0 destroyed), `platform` (only `helm_release.e2b` updated) and `dashboard` in order. Before deployment there were 11 paused sandboxes and no running sandboxes.
- **Metadata restriction**: before deployment, an ordinary Pod accessing IMDS got 200; after deployment, access from `api`, `client-proxy`, `orch-autoscaler` and `clickhouse` timed out, and DNS resolution was normal. `clickhouse` to WireServer port 32526 also timed out. The Microsoft Defender sensor (not hostNetwork) reported no errors in heartbeat or uploads.
- **Admin APIs**: accessing `/nodes` with `X-Admin-Token` through the public entry point returned 401 (`/health` 200), while via `port-forward` it returned the node list; the Dashboard read nodes normally through `api-internal` (`10.40.3.249`).
- **Multi-node**: `verify-multinode.py --count 8 --force-cross-node` created 8 sandboxes in 6.5 seconds, 4 on each of the two nodes, all checks passed, and cross-node recovery after pause passed.
- **Dashboard**: visiting 8 pages in a browser against the live site produced no CSP or API errors; `team_api_keys.api_key_hash` shows `[redacted]`. Rate limiting was verified only on a local production build (the 21st wrong token returned 429).
- **ClickHouse**: after cleaning up old system log tables, data disk usage dropped from 7.2 GiB to 119 MiB.
- **Not verified live**: scale-out compensation on node failure, data deletion refusal, restart on secret rotation, alert resources; only offline tests or code review.

## Peripheral component upgrade verification (eastus2, 2026-12-21)

E2B is still Embed v0.32.0 (upstream has no newer release, runtime main `1c804f3d`); this round upgraded peripheral components only: ClickHouse `26.8.71.3`, Vector `0.64.0`, OTel Collector `0.167.0` (filter switched to OTTL conditions), azurerm provider `5.16.0`, kubernetes provider `3.6.0`, and the Dashboard's TypeScript `6.0.3`, `@types/node` 26 and shiki `4.6.2`. The default cert-manager version moved to `v1.22.0`, but this environment runs without a domain, so cert-manager is not installed. Environment: AKS 1.34.12, orch pool 2 × `Standard_D4s_v6`.

- **Preparation**: the cluster was Stopped; after `az aks start` all Pods recovered automatically. Before upgrading, created an incremental snapshot `snap-clickhouse-pre-26-8-71` of the ClickHouse data disk (resource group `e2b-on-aks`, with the required tags); it can be deleted once no rollback is needed. Started the build pool with `build-pool.sh start --hold 60` before deploying, and ran `release` afterwards.
- **Deployment**: the platform plan only updated `helm_release.e2b`. During the ClickHouse restart, otel-collector connections were refused and it recovered after 4 restarts, caused by startup ordering; the `db-migrator`, `clickhouse-migrator`, `seed` and `base-template` hooks all completed.
- **Multi-node**: `verify-multinode.py --count 8` created 8 sandboxes in 5.5 seconds, 4 on each of the two nodes, all checks passed, and pause and resume passed; `--count 4 --force-cross-node` cross-node recovery (`vmss00000e` → `vmss00000f`) passed. The `verify-build-window.py --copy` build took 21.6 seconds and the content matched.
- **Logs and metrics**: within 15 minutes, `sandbox_logs` had 304 rows, `sandbox_metrics_gauge_local` 792 rows and `team_metrics_gauge_local` 12 rows. The `otel` database kept receiving service metrics and `sandbox.host.*`, with no `e2b.*` metrics in the `otel` database, showing that the filtering semantics are the same as before the upgrade.
- **Dashboard**: rebuilt the image and deployed. `/api/healthz`, `session`, `nodes`, `sandboxes`, `templates`, `db` and all Observability sections were normal. During verification, `/api/metrics/team` was found to return 404: the team's first sandbox was paused, upstream `/admin/sandboxes/{id}` returns 404 for paused sandboxes, and the original code did not fall back to template lookup after the error. Changed to look up using running sandboxes only and fall back to template lookup on failure; it returned 200 after redeployment.

## Dependency upgrade deployment (eastus2, 2026-12-21)

Deployed `535c928`: ClickHouse 26.8.71.3, Vector 0.64.0, OTel Collector 0.167.0, azurerm 5.16.0, Dashboard dependency upgrades. E2B is still Embed v0.32.0.

- **Backup**: before deployment, created an incremental snapshot `clickhouse-pre-26-8-71-202612211327` (32 GiB) of the ClickHouse data disk, kept for rollback.
- **Deployment**: `deploy.sh all`. infra only restored tags (azurerm 5.16 brought no actual changes). platform unchanged: chart 0.3.1 had already been released at 10:31 the same day (revision 27), and all three components were already on the new versions. The Dashboard image `705b37e0119e` matches the code hash computed by Terraform. cert-manager is installed only when a domain is configured, which does not apply to this deployment.
- **Observability pipeline**: in the last 10 minutes ClickHouse received 9728 rows into `otel_metrics_gauge` and 8924 rows into `otel_metrics_sum`, with new data parts being generated continuously.
- **Functionality**: 9 Dashboard APIs returned 200 or 204; 8 sandboxes distributed 4+4, cross-node recovery passed; the `verify-build-window.py --copy` build took 22.2 seconds and the content matched.

## Replacing NAT with LB egress (eastus2, 2026-12-19)

Followed the three steps of [Switching AKS egress](../operations.md#switching-aks-egress). Confirmed before starting: the database firewall had no rule for the NAT IP (the existing rule allows everything), `API_SERVER_AUTHORIZED_IP_RANGES` was empty, and the Dashboard already reached the database through a private endpoint, so no allow rule depended on the old IP `<old egress IP>`.

- **Reserve**: `EGRESS_MIGRATION=true`, only adding `pip-e2b-lb-egress` (`<new egress IP>`).
- **Cut over**: `AKS_OUTBOUND_TYPE=loadBalancer`; AKS updated in place in about 2 minutes 51 seconds and the NAT associations of the system and sandbox subnets were removed. `check-egress` showed a matching configuration; the two orch nodes and the build node accessing `api.ipify.org` got `<new egress IP>`. 8 sandboxes distributed 4+4, cross-node recovery passed; the `verify-build-window.py --copy` build took 21.0 seconds and the content matched; the egress IP inside a sandbox was `<new egress IP>`, and accessing PyPI returned 200.
- **Wrap-up**: `EGRESS_MIGRATION=false`, deleted the NAT gateway, its public IP and the Dashboard subnet association. `check-egress` showed that the Dashboard now uses the dynamic egress of Container Apps. After redeploying dashboard, a cold-start access to `/api/healthz` took 47 seconds; `session`, `nodes`, `sandboxes`, `templates`, `overview`, `db` and `observability` all returned 200 or 204.
- **Cost**: with the existing HDD and four VMs running a full month, about $784.77/month, $32.85 less than before the switch.

## Fully private access (eastus2, 2026-12-19)

Goal: corporate policy may disable public access to the storage account or database at any time, and this solution must not depend on an external scheduled task to restore public access.

- **New private endpoints**: for the template storage account, added `pe-e2b-blob-client` in the deployment machine's VNet (the subnet of `STATE_PE_*`), so the deployment machine resolves `<storage-account>.blob.core.windows.net` to `<private IP in the deployment machine VNet>`. For PostgreSQL (`POSTGRES_SERVER_ID`), added `pe-e2b-postgres` in `snet-private-endpoints`; the connection was auto-approved, and `<pg-server>` in `privatelink.postgres.database.azure.com` is `10.40.9.6`.
- **Database**: both the Dashboard container and the API Pod resolve `<pg-server>.postgres.database.azure.com` to `10.40.9.6`; Dashboard `/api/db` returned 200 and the API connected to the database at startup. `DASHBOARD_POSTGRES_MODE` was changed to `private`.
- **COPY build**: at 15:38:13 set the storage account to public access disabled and shared key disabled, then immediately ran `verify-build-window.py --copy`. The API issued an upload URL at 15:38:16 (201, meaning an upload is needed); public access was still disabled when rechecked at 15:38:22; the build took 21.3 seconds and the file content in the sandbox matched. Only at 15:38:39 did external automation in the subscription re-enable public access.
- **Reaper race**: a catch-up reaper job run after cluster startup read an old lease and still initiated a pool stop after `build-pool.sh start` had written a new lease. Changed to read the lease through the Kubernetes API and to read it once more before stopping the pool.
- **Abandoned builds**: two builds that got 503 during the upload stage remained permanently in `active_template_builds` in `pending` state. The reaping check was changed to count only builds that are `in_progress` within 1 day or `pending` within 30 minutes.
- **Reaping retest**: at 08:00 UTC, after the two records were more than 30 minutes old, ran `release`; the reaper job logged `active_template_builds=0`, both lease reads before and after login showed it expired, a pool stop was initiated, and about 2 minutes later `build` was `Stopped (Succeeded)`.
- 8 sandboxes distributed 4+4, cross-node recovery passed.

## Automatic build pool reaping (eastus2, 2026-12-19)

Upstream check: runtime main `1b9813e9a8`, release `2026.30`, Embed images still `v0.32.0`. With `BUILD_POOL_AUTO_STOP_MINUTES=15`, ran a targeted apply of infra (managed identity, custom role, federated credential, and restoring tags on other resources; keeping the live `NodeImage` channel), then applied platform to deploy the CronJob `build-pool-reaper`, triggering it manually each time with `kubectl create job --from=cronjob/build-pool-reaper`:

- **Within the lease**: after `build-pool.sh start --hold 30`, `active_template_builds=0`, 1779 seconds remaining, log `keep build pool`.
- **During a build**: ran `release` about 75 seconds into `verify-build-window.py --sleep 240`; `active_template_builds=1`, the build pool was kept; the build completed in 288.6 seconds, and the temporary template could be started and its content matched.
- **Idle and lease expired**: `stop requested for build` was issued, and about 150 seconds later `build` was `Stopped (Succeeded)`.
- **Permission issue**: the first pool stop failed with `LinkedAuthorizationFailed`. A PUT on the node pool checks `subnets/join/action` on `snet-sandbox`; that permission was added to the custom role and assigned at subnet scope.

After verification `.env` was set to 60 minutes, and AKS has been stopped.

**2026-12-19 addendum (Dashboard release and threshold sync)**:

- Dashboard released revision 18 (image `404b7ffabef1`), containing the changes in `29df840..HEAD` plus two fixes: scan assessment caching and less frequent refresh for long time ranges. `/api/healthz`, `session`, `nodes`, `sandboxes`, `templates`, `overview`, `db`, `observability/options` and `egress-review` returned 200 or 204 with latency of 0.7–2.0 seconds; access without a token returned 401.
- Finding: after the `build` pool was first stopped by the reaper job and then the whole cluster was stopped and started, AKS restored the pool as "running, autoscaling off, 0 nodes". After the reaper job stopped the pool again, `nodepool start` still gave 0 nodes and the template Pod timed out waiting. Fixed: when `build-pool.sh start` detects that autoscaling is off, it restores 1–1 nodes according to `.env`; measured about 1 minute until the Pod was ready. `infra_plan.py` refuses to deploy infra while the pool is in this state.
- infra restored the tags and output the 60-minute threshold; after platform synced, the reaper job log showed 1326 seconds left on the lease and kept the build pool. `verify-multinode.py` distributed 8 sandboxes 4+4, cross-node recovery passed. Stopped after verification.

## Production sandbox pool rotation and Dashboard scale-to-zero (eastus2, 2026-12-18)

This round migrated the production `orch` pool and the Dashboard's scaling configuration. Kept AKS 1.34.12, E2B Embed v0.32.0, `system` D4as_v6, `build` D4ds_v6, the shared NAT and the database firewall. Upstream check: runtime `109fc2dbc0`, E2B `75a7d66463`, Python SDK 2.68.0.

- **Drain**: each of the two original D4ds_v6 nodes had one placeholder Pod, 7 templates were ready, and `active_template_builds` was 0. Paused the autoscaler and set `standby` with a maintenance owner on both original nodes; after confirming 0 sandboxes, starting tasks and unfinished work, temporarily scaled the API and placeholders to 0 and checked again that there were no Firecracker sandboxes on the hosts.
- **Rotation**: Terraform used a one-off `orchtmp`; updating the `orch` node pool took 3 minutes 51 seconds. After rotation, turned off the rotation switch and confirmed `temporary_name_for_rotation=null` in Terraform state; the actual VMSS is `aks-orch-24976943-vmss`, two `Standard_D4s_v6` nodes, autoscaling range 2–3. Both nodes passed the KVM and NBD checks, with 3072 2 MiB hugepages each and 101 GiB free on the root partition. The live `NodeImage` channel was kept; the `None` declared in the repository was not released along with it.
- **Verification**: restored two placeholders, one API and one `orch-autoscaler`; `uv run scripts/verify-multinode.py --count 8 --timeout 360 --min-nodes 2 --force-cross-node` created and verified 8 `base` sandboxes in 5.3 seconds, 4 on each of the two new nodes, with commands, files and HTTP ports all passing. `im0z6nvx40zzi7t69duxy` was paused on `…000000` and resumed on `…000001`, the marker content matched, and the source node was restored to `ready`.
- **Dashboard**: only `min_replicas` was adjusted, reusing the original ACR image `e28557deca21`; other application changes in the working tree were not released. `e2b-dashboard--0000017` received all traffic; replicas were measured going 0 → 1, and a cold-start access to `/api/healthz` returned 200 in 51.21 seconds; a warm request in the same round took 0.69 seconds. `/api/session` returned 204, and the node, sandbox, template, database and observability options APIs all returned 200. Single-request timings are for assessment only and cannot be taken as an SLA.
- **Independent configuration drift**: at 13:25:09 UTC Terraform restored public access and shared key on the runtime storage to disabled; at 13:25:21 UTC, Resource Graph showed that automation in the subscription had enabled both again. Anonymous Blob access remained forbidden, and state storage still had public access and shared key disabled. See the [troubleshooting record](../troubleshooting.md#deployment).
- **Wrap-up**: Azure Monitor recorded a per-minute maximum of 0 Dashboard replicas from 13:21 to 13:25 UTC, waking to 1 at 13:26 UTC. Before stopping, neither new node had sandboxes, starting tasks or unfinished work, and 7 templates were ready. After stopping, rechecked that AKS was `Stopped/Succeeded`, the original three pools were all `Stopped` with VMSS capacity 0, and the node resource group had no leftover `orchtmp` or `d4stest`. The Dashboard scales on requests independently; sandbox services are unavailable while AKS is stopped.

## Build pool stop/start and D4s_v6 verification (eastus2, 2026-12-18)

AKS 1.34.12, E2B API v0.32.0, Python SDK 2.68.0. After cluster startup, confirmed both orch nodes ready, 7 existing templates ready and no active builds. Tested according to the [build pool operations](../operations.md#pause-the-build-pool-when-only-running-existing-templates).

- The read-only Job check of `stop --builds-paused` passed, and the whole command took about 93 seconds. After stopping the pool, `template-manager` had 0 desired and ready replicas, and the cluster had only 1 × D4as_v6 and 2 × D4ds_v6 left.
- `verify-multinode.py --count 4 --timeout 180`: 4 `base` sandboxes all passed the command, file and HTTP port checks; creation and checks took 4.8 seconds, 2 on each of the two orch nodes. After pause the Firecracker process exited, and after resume the marker file was correct. This time it resumed on the original node `…000007`.
- The 5 sandboxes of another concurrent test also all resumed on their original nodes. To verify cross-node recovery, then paused test sandbox `ivimrkzs51n5fr6uwo8tp` and confirmed the process was gone, temporarily set source node `…000008` to `standby`, read the original file back on `…000007` after resume, and restored the source node to `ready`. There was no build node during the test.
- `bash scripts/build-pool.sh start` returned in about 120 seconds, and `template-manager` on the new node was Ready. The first build from `base` took 19.3 seconds, and the build marker in `/tmp` was not found after start. Retested writing `/home/user/verified-build`; the build took 12.1 seconds, a sandbox started successfully from the new template and the marker was read back. Both test templates have been deleted, and `base` was not replaced. These are single observations and do not guarantee the time of every cold start.
- The [standalone Terraform test pool](../../terraform/d4s-test/README.md) added 1 `Standard_D4s_v6` node, created in about 107 seconds. Ubuntu 24.04, 128 GiB managed OS disk, 101 GiB free on the root partition, `/dev/kvm` and `nbd` checks passed, 3072 2 MiB hugepages. The API discovered the test node and the original two `D4ds_v6` nodes.
- `--count 6 --min-nodes 3 --require-node-prefix aks-d4stest- --force-cross-node`: all 6 sandboxes passed; command, file and port checks took 4.4 seconds in total, 2 on each of the three nodes. Sandbox `ic5es4jys0zv04sxfw03u` was paused on `aks-d4stest-35471880-vmss000000`, the process exited, the source node was temporarily `standby`, it resumed on `aks-orch-69130377-vmss000007` and `survived-pause` was read back. This verified **D4s_v6 → D4ds_v6**; the reverse direction, D4s_v6 builds and long-term high load were not tested.
- **Impact of the temporary pool**: the test pool used the same role as orch. At 11:28:50 UTC the autoscaler raised placeholder replicas from 2 to 3; a Pending `orch-capacity` triggered the original pool to scale from 2 to 3, and at 11:30:11 placeholder replicas rose to 4 while computed demand was still 2. While the extra `…000009` was initializing, the original verification script failed to parse an unscheduled Pod; it was changed to check Running Pods only. None of the 6 sandboxes above were scheduled to the extra node. A retest needs to leave quota and cost headroom for the original pool.

- Wrap-up: confirmed 0 sandboxes and unfinished work on all nodes; after Terraform deleted `d4stest`, the local resource list was empty. AKS and the original three pools returned to `Stopped`, and Azure confirmed `sku.capacity` 0 on all three VMSS. The original pools' VM sizes were not changed.

For a retest, use `uv run scripts/verify-multinode.py --count 4 --force-cross-node`. This option briefly changes scheduling state; use it only in an isolated window with no parallel maintenance, automatic draining or other users submitting tasks. If the process is forcibly terminated, check `/nodes` and manually restore the nodes changed by the test. Ordinary verification does not change node state.

After restoring the build pool, load the SDK environment above and run `uv run scripts/verify-build-window.py`. The script creates a randomly named temporary template, checks file content with a separate sandbox, and finally cleans up the sandbox and the built template. If it is interrupted during a build, check for leftovers by the printed name.

## Autoscaler upgrade and egress rehearsal (eastus2, 2026-12-18)

- This round actually deployed `platform` only. The Terraform plan was an in-place update of `helm_release.e2b`, with `chartHash` as the only values change. Server-side rendering and the Helm revision 21 → 22 comparison both involved only the `orch-autoscaler` ConfigMap, the Deployment of the same name and the `orch-capacity` Deployment. The regular hooks succeeded and ClickHouse kept using the original PVC. No infra or Dashboard changes were applied.
- At 11:55:02 UTC, the 3 placeholder replicas that existed before the upgrade triggered the regular pool to scale from 2 to 3 on restart. At 12:00:59 UTC the new controller started with `pool=orch`, business demand 0 and target 2, keeping 3 replicas while waiting for a safe scale-down. The `nodeSelector` of `orch-capacity` includes `agentpool=orch`, with rolling update `maxSurge=0`.
- **Regression and natural scale-down**: 4 `base` sandboxes all passed; creation and functional checks took 4.2 seconds, and the sandbox on `…00c` resumed on `…00b`. At 12:16:02 UTC the controller set the idle `…00a` to `standby`; at 12:16:42, after two consecutive rounds confirming no load, it handed it over to AKS, and replicas dropped from 3 to 2. A Kubernetes deletion event at 12:28:18 confirmed that the original pool had only `…00b` and `…00c` left, each with one placeholder Pod. The 15-minute scale-down delay and the AKS 10-minute idle threshold applied throughout.
- After the node was deleted, the old `orchestrator` Pod briefly showed as `Running/Ready`, and on the first host process check `kubectl exec` failed because the Node had been reclaimed. The verification script now compares against the Node list and skips nodes that are clearly deleted. For nodes that still exist, execution errors still fail the verification.
- **Temporary pool isolation**: at 12:29 UTC created `d4stest` on a baseline of two regular nodes. The API discovered 3 nodes; the first 6 sandboxes were split evenly, and creation and functional checks took 4.6 seconds. After the test pool joined, the original pool stayed at 2 nodes with both placeholder Pods in it, the controller stayed at `active=2`, `target=2`, `replicas=2`, and the test pool joining produced no new `TriggeredScaleUp`.
- **Interruption of the first round trip**: 475 MiB was written and read back on D4s_v6; after resuming on D4ds_v6 the file digest was correct, and 476 MiB was then written and read back. Before the second pause, the SDK got `permission denied` overwriting `/tmp/pause-marker`, and the return leg was not executed. Each check now uses a different random file name to avoid rewriting the original marker.
- **Full round trip passed**: retested with 6 `base` sandboxes, 2 on each of three nodes; creation, command, file and HTTP checks completed in 2.9 seconds. Sandbox `iixnmq30bg0trr7j2k36r` resumed from `aks-d4stest-20927325-vmss000000` to `aks-orch-69130377-vmss00000c` and then back to the original test node. Both times confirmed that the original process exited on pause, the resume VM size was correct, and the marker file and SHA-256 matched. All nodes returned to `ready`, and the original pool's placeholder count was still 2.

| Write VM size | Read/write duration | Looped write and read-back | Write + fsync P95 | VM size verifying after resume |
|---|---:|---:|---:|---|
| `Standard_D4s_v6` | 120.21 s | 475 MiB | 2.10 ms | `Standard_D4ds_v6` |
| `Standard_D4ds_v6` | 120.24 s | 476 MiB | 1.56 ms | `Standard_D4s_v6` |

This round verified low-rate sustained writing and resume consistency; long-term peak or concurrent write performance cannot be inferred from it. Template build capability on D4s_v6 is still unverified.

### Scale-out under real load

At 12:43 UTC, after draining `d4stest`, destroyed the temporary pool with Terraform and confirmed that the regular pool had only two nodes. Ran `uv run scripts/verify-multinode.py --expect-scale-up --count 14`, without directly changing the VM count or placeholder replicas to trigger scale-out.

| UTC time | Observation |
|---|---|
| 12:43:57–12:44:06 | All 14 `base` sandboxes passed the command, file and port checks in 9.1 seconds; 7 on each of the two nodes |
| 12:44:07 | The controller logged `demandGiB=7.0`, per-node capacity 6 GiB, plus 6 GiB headroom, target `ceil(13/6)=3`; placeholder replicas went from 2 to 3 |
| 12:44:15 | AKS logged `TriggeredScaleUp`, and the regular `orch` VMSS scaled from 2 to 3 |
| 12:46:12 | 134.5 seconds after sandbox creation started, the original 14 sandboxes were still running and the API confirmed `…00d` ready |
| 12:46:26 | The 15th sandbox, `iswx2qigo7f35nhycnnxj`, actually landed on the new node and passed the functional checks; the script cleaned up the test sandboxes |
| 12:46:47 | The controller observed `demandGiB=0.0`, `target=2`; the API and hosts confirmed no running sandboxes and no work in progress |

Result: the addition of the temporary pool did not wrongly trigger a regular scale-out; when real demand increased, the new controller could still trigger an AKS scale-out and provide usable sandbox capacity.

**Wrap-up of this round**: confirmed that all sandboxes had exited, unfinished work was zero, the controller target was back to 2 and scale-down protection was in effect on all three orch nodes. To avoid leftover placeholder replicas triggering a paid scale-out early at the next startup, manually reset `orch-capacity` from 3 to 2 before stopping; this step is not counted as part of the natural scale-down result. Azure confirmed the cluster `Stopped/Succeeded`, with only the three stopped pools system, orch and build remaining and VMSS capacity 0. The test pool's Terraform state is empty, the node resource group has no `d4stest` leftovers, and the original VM sizes and `userAssignedNATGateway` egress are unchanged.

### Egress rehearsal

- `scripts/deploy.sh check-egress` confirmed read-only that the three workload subnets share the original NAT and that the public and internal LBs each have 1 load balancing rule and 0 outbound rules. A `-refresh=false` rehearsal based on saved state made no Azure resource additions, deletions or changes by default, and reserving the LB egress added only 1 public IP. After refreshing from Azure, the default configuration would also change the live `nodeOsUpgradeChannel=NodeImage` back to the `None` declared in the repository, which must be checked separately during maintenance. The AKS plan of the LB migration is an in-place update; no egress switch was executed this round, and the LB's actual source address and concurrency capacity were not tested.

## Field test results (eastus2, 2026-10-29)

Environment: AKS 1.34, orch pool 2 × Standard_D8ds_v6 (Ubuntu 24.04, kernel 6.8), no-domain mode (`<ingress IP>.sslip.io`).

```
api discovered 2 ready nodes: ['aks-orch-40234510-vmss000000', 'aks-orch-40234510-vmss000001']
Creating 8 sandboxes concurrently (template base)
Created and verified 7, failed 1, took 2.0s
  Failed: 500: Failed to place sandbox: this node cannot map 512 MiB of guest memory: its memory pool is too small ...
  idwupprrrx22mtl6eoxdi → aks-orch-40234510-vmss000000
  ioyegmewcm3570glz8n21 → aks-orch-40234510-vmss000000
  im87ubf5q4k6ue5j1npbx → aks-orch-40234510-vmss000000
  incaf8ccyr6d9287jugg6 → aks-orch-40234510-vmss000001
  i5k0or1d7zdjt4wrqsmx0 → aks-orch-40234510-vmss000001
  i4aog3notrwmysv4u99nv → aks-orch-40234510-vmss000001
  i1vksthduy5otq6i0c2hy → aks-orch-40234510-vmss000000
Sandboxes per node: {'aks-orch-40234510-vmss000000': 4, 'aks-orch-40234510-vmss000001': 3}
Pausing idwupprrrx22mtl6eoxdi (on aks-orch-40234510-vmss000000)
firecracker process exited after pause
Marker file read after resume: 'survived-pause'
```

Conclusions:

- **Multi-node scheduling works**: 7 sandboxes were spread across 2 nodes (4 + 3), and command, file and port access passed for each sandbox.
- **Pause/resume works**: the Firecracker process exited after pause, and the file written before the pause was read back after resume.
- **The 1 failure** was a capacity problem, not a scheduling problem. At the time each node reserved only 4 GiB of hugepages (about 7 sandboxes of 512 MiB), and sandboxes left over from earlier test rounds occupied part of it. node-prep was later changed to restart kubelet when the value reported by kubelet differs from the host. **This change has not been verified on a cluster yet**.

## Metrics and logs (2026-11-25, upstream runtime main 30723ed / v0.30.0)

After enabling otel-collector (`0.165.0`) and rebuilding the orchestrator and template-manager Pods:

- ClickHouse `sandbox_metrics_gauge` gets one `e2b.sandbox.cpu/ram/disk.*` record per sandbox about every 5 seconds, and `team_metrics_gauge` has `e2b.team.sandbox.running`.
- `GET /teams/{teamID}/metrics` returned a concurrency of 3 (matching the 3 sandboxes actually running), and `/metrics/max?metric=sandbox_start_rate` was 0.6/s.
- In one sandbox, used `e2b sandbox exec` to saturate 2 vCPUs, write 300 MB to disk and use 150 MB of memory; CPU in `GET /sandboxes/{id}/metrics` rose to 100%, with memory and disk rising accordingly; `/v2/sandboxes/{id}/logs?level=warn` returned the orchestrator's `CPU usage threshold exceeded`.
- The Dashboard's Observability page and sandbox detail page showed the data above, with no overflow in light / dark themes at 1400px / 390px widths.

## Re-verification after the Dashboard Observability redesign (2026-11-27, upstream runtime main 86cb503 / v0.30.0)

After infra added `snet-dashboard` and platform added the ClickHouse internal load balancer and the `otel` service metrics database, reran `verify-multinode.py --count 8`:

- api discovered 2 ready nodes (`aks-orch-69130377-vmss000000` / `000001`).
- All 8 sandboxes were created and passed the checks in 4.7 seconds, 4 on each of the two nodes.
- After pause the Firecracker process exited, and `survived-pause` was read back after resume.
- The 8 Observability tabs had no horizontal overflow at 1400px in light / dark themes and at 390px in light theme. The Services tab listed 139 service metrics (22 groups). The Network tab showed an empty state because no egress rules or webhooks were configured (as expected).

## Host-side sandbox disk I/O (2026-12-04, upstream runtime main 6820fbe / v0.30.0)

After deploying this project's sandbox metrics collector for the first time and enabling OTLP/HTTP :4318 on otel-collector:

- One Pod ran on each of the two orch nodes (`aks-orch-69130377-vmss000000` / `000001`); unprivileged (only `SYS_PTRACE`), it could read `/proc/<pid>/io` and fds of the firecracker processes, with each Pod using about 1–2m CPU and 1 MiB of memory. Only during the first deployment, while otel-collector was rolling, did one push fail; there was no `push failed` afterwards.
- After creating a sandbox, wrote 200 MiB with `dd` inside it (`conv=fsync`). `sandbox.host.disk.io{direction=write}` for that sandbox in `otel.otel_metrics_sum` was 210,968,576 B (the extra 1 MiB or so is file system metadata and journal), the write count of `sandbox.host.disk.operations` was 1663, `device=nbd6`, and `host.name` matched the sandbox's node.
- Dashboard `GET /api/sandboxes/{id}/disk-io` returned `enabled: true`, a 30-second step and total writes matching ClickHouse; an invalid ID returned 400.
- Resume after pause (`POST /sandboxes/{id}/pause` → `/connect`): a new `execution_id` appeared, `StartTimeUnix` was the start time of the new firecracker process, and counting started from 0; the 19 buckets of the Dashboard API had no negative values, and the total was the sum of the two segments. Reading the 200 MiB file inside the sandbox after resume added only 8 KiB of reads on the host side, because the data came from the guest page cache in the memory snapshot (consistent with the limitation described in operations.md).

## E2B Embed v0.31.0 upgrade verification (eastus2, 2026-12-07)

Upstream `e2b-dev/runtime` commit `4b30857`, Python SDK `2.67.1`. Before upgrading, restored a backup in an isolated PostgreSQL instance and rehearsed the official migrations, and also created a snapshot of the ClickHouse data disk. After going live, the PostgreSQL and ClickHouse migrations and initialization jobs all completed; the host binaries of the two orchestrators and one template-manager passed the upstream SHA-256 check.

- Both `Standard_D4ds_v6` sandbox nodes were `ready`. Created 8 `base` sandboxes concurrently with `verify-multinode.py --count 8`, each node hosting 4; command, file read/write and port access all passed. After pause the Firecracker process exited, and the original file was read back after resume.
- Built and started a temporary template with the new template-manager, and read back the file written during the build. Also paused a `base` sandbox, drained the source node, resumed it on the other node and read back the marker written before the pause. Verification resources have been cleaned up, and the three templates `base`, `mining-simulation` and `mining-test` are still `ready`.

### Sandbox abuse monitoring verification

The mining and public network scan verifications of [sandbox abuse monitoring](../abuse-monitoring.md) are recorded separately below.

**Dual-signal display regression** (2026-12-08, local production build): verified the 390px browser view using an API sample in which one sandbox matches both kinds of rules. In **Abuse monitoring**, the mining and scan counts were each 1, and both labels were kept in the same list row and the same detail area; the **Egress review** link in the list pointed to the historical investigation entry point.

#### Suspected mining: early signal and legitimate business controls

Short offline workloads verify early alerting and evidence display, not the long-term `Review`.

- Ran RandomX offline with `mining-test`; `Suspected mining` appeared about 141 seconds after start, and 132,000 hashes completed normally (752.3 H/s). Both the list row and the detail alert card of the live Dashboard showed red; the browser also verified, in light and dark themes, that collecting is a neutral color and `Watch` alone is amber.
- Ran XMRig `v6.27.0` offline with `xmrig-mining-test`, completing 250,000 hashes at a measured 1,142.2 H/s, with a result matching the upstream checksum.
- After shortening the early alert window to 50 seconds, `xmrig-mining-test` took about 79 seconds from start to the first `Suspected mining` (previously about 148 seconds with the same template); an idle `base` started at the same time showed `No signal detected` after about 46 seconds. The new list, detail cards and rule description were verified live.
- The legitimate business control `video-processing` completed its task in about 130 seconds, outputting a 180-second, 5,400-frame 720p H.264 video (about 54 MiB), with CPU peaking at about 86.8%. `actuarial-batch` completed 16 million annual claim scenarios in about 74 seconds, outputting mean loss, VaR and tail expected loss, with CPU peaking at 100% and 10 consecutive five-second samples at 90% or higher. During their tasks both went from `Collecting telemetry` to `No signal detected`, and no suspected mining alert was observed.

#### Suspected public network scan: rule boundaries and multi-node field test

- **Isolated replay** (2026-12-08): replayed synthetic verdicts in an isolated ClickHouse and checked the list, details and `Egress review` with actual Dashboard queries and a browser. 32 distinct public IPs on the same port (all allowed) and 32 distinct ports on the same public IP (all blocked) both showed `Suspected scan`; 31 destinations, the same destination repeated 1,000 times, activity split across two buckets with each below the threshold, private addresses only and empty audit were not highlighted. When the audit table was unavailable, the sandbox list remained usable and showed `Audit unavailable`. Synthetic data was not written to the production audit table.
- **Live verification** (2026-12-08 08:59:14 UTC): the two instances of the private `scan-simulation` (`14bhuegaf43fc3kbq1sg`) were `inbxdas8x8nh76qlub4p5` on `vmss000001` and `i37r2bpqzjmyl7enyhfp3` on `vmss000000`. Each instance produced 32 real `aks-tcp-firewall` verdicts against this deployment's NAT address `<old egress IP>`, covering 32 distinct ports, all blocked. **Sandboxes** and **Egress review** both returned two `Suspected scan`. The other 6 templates, 2 instances each, all had public egress audit and showed `No scan pattern`. Both batches of evidence can be checked in **Egress review** by selecting 08:55–09:00 UTC.

### Egress audit panel (2026-12-08, isolated verification)

Verified with the same ClickHouse `26.8.46.6` as deployed, a local Dashboard production build and synthetic audit rows. Two sandboxes of one team each contributed 120/150 allowed attempts in three consecutive 5-minute buckets; the page marked `Review`, and the reverse lookup of the site gave 360/450 attempts; controls with a gap in the middle bucket or incomplete first and last buckets did not match. Attempts on the same port across 32 addresses and on 32 ports of the same address each prompted review, and private network samples did not match. In a 390px browser, verified destination drill-down, UTC time filtering, and the two empty states "audit but no match" and "no audit in the time range".

### Unified node collector (2026-12-08, aks-e2b)

`sandbox-node-collector` had one Pod on each of the two `orch` nodes, with `metrics`, `tracer` and `writer` all ready. Helm rendering verified all 8 on/off combinations of `sandboxNodeCollector.metrics.enabled`, `sandboxNodeCollector.egressAudit.enabled` and `otelCollector.enabled`.

- **Resource metrics**: at 09:33 UTC, two `base` test sandboxes were on `vmss000000` (`iqajgf6x22pqydgq2rtfh`) and `vmss000001` (`iagx6a7yfqy800ne4n1lo`). ClickHouse, queried with `ServiceName='sandbox-node-collector'`, returned disk bytes, disk operations and network bytes for each of the two sandboxes, all three sampled continuously.
- **Egress audit**: the two test sandboxes accessed `/health` of this deployment's API; at 09:33:27–28 UTC, `default.sandbox_egress` showed the latest allow verdicts for the corresponding Sandbox IDs and nodes. Both temporary sandboxes were destroyed after verification.
- **Live APIs**: Helm revision 14 was deployed; Dashboard `e2b-dashboard--0000015` took 100% of traffic. The `disk-io` and `network-io` APIs of both sandboxes returned data points matching ClickHouse's latest sample times; `Egress review` for the same period returned the two sandboxes' allowed records to this deployment's API.

## E2B Embed v0.32.0 + Envoy Gateway upgrade verification (eastus2, 2026-12-13)

Upstream `e2b-dev/runtime` main `08b89af151` (release v0.32.0); orchestrator and template-manager self-reported `0.32.0` / `8ac02f8947`, Firecracker `v1.17-0.5.0`, envd `0.10.0`. Ingress moved from ingress-nginx to Envoy Gateway `1.10.1`, still using the original fixed public IP `<ingress IP>` (no-domain mode). Environment: AKS 1.34.12, orch pool 2 × `Standard_D4ds_v6` (Ubuntu 24.04.5, kernel `6.8.0-1073-azure`, 6 GiB hugepages per node), Redis `Balanced_B0` with high availability off.

- **Ingress compatibility issue**: after the switch, the SDK's `Sandbox.create` threw `JSONDecodeError`. The cause is that the E2B SDK sends request headers with underscores such as `lang_version`, `package_version` and `sdk_runtime`, which Envoy Gateway rejects by default with a plain-text `400 Bad Request` (ingress-nginx silently drops such headers). Setting `headers.withUnderscoresAction: Allow` in the `ClientTrafficPolicy` fixed it; see `charts/e2b/templates/gateway.yaml`.
- **Routing and timeouts**: api `/health` returned 200; direct access to the bare IP got `400 missing header` from client-proxy; a nonexistent sandbox returned 502 JSON. In the effective Envoy configuration, `stream_idle_timeout` is 3600s, the route timeout is 0 (unlimited) and WebSocket upgrade is enabled. The rendering of certificate mode (HTTPS listener, HTTP→HTTPS redirect) passed a server-side dry-run check.
- **Multi-node**: api discovered 2 `ready` nodes. `verify-multinode.py --count 8` concurrently created 8 `base` sandboxes in 4.5 seconds, 4 each on `vmss000002` and `vmss000003`; command, file read/write and port access all passed. After pause the Firecracker process exited, and `survived-pause` was read back after resume.
- **Drain**: after setting `vmss000002` to `draining`, created 4 new sandboxes, all of which landed on `vmss000003`; both nodes were restored to `ready` after verification.
- **Dashboard Quickstart**: generated the examples of the four tabs curl, CLI, Python and JavaScript from `dashboard/src/lib/examples.ts` and ran each of them; all passed (`@e2b/cli` 2.26.1, `e2b` SDK 2.67.1, Node 22; the CLI skipped the interactive `sandbox connect`).
- **Egress audit**: `verify-egress-audit.py` passed. Sandbox `icno38uip0uapnc5ul1yn` accessed the Dashboard over HTTPS and got 200; `8.8.8.8:53/UDP` was allowed and `443/UDP` of the Dashboard IP was blocked, and both verdicts can be found in the Dashboard's **Egress review**.
- **`--count 16` failed**: after creating 9, the other 7 returned 429. This is the team concurrency limit (`public.default_limits.concurrent_sandboxes = 10`, with 1 audit sandbox also running at the time), not a node capacity problem. The 9 created were still spread across two nodes (4 + 5), and pause and resume were normal. For how to raise the limit, see [Team concurrency limit](../operations.md#team-concurrency-limit).

## Team concurrency limit 24 verification (eastus2, 2026-12-16)

- **Versions**: E2B Embed v0.32.0 (the latest release of upstream runtime `main` unchanged), Envoy Gateway 1.10.1, AKS 1.34.12, 2 × `Standard_D4ds_v6` sandbox nodes (3072 hugepages = 6 GiB per node).
- **Configuration**: added `TEAM_CONCURRENT_SANDBOXES="24"` to `.env`. After `scripts/deploy.sh platform`, the `team-limits` hook succeeded (Helm rev 19) and logged two `UPDATE 0` lines: the database had already been changed to 24 with the same SQL from the deployment machine while the cluster was stopped. Before the change, `default_limits.concurrent_sandboxes = 10` and the override for `system@e2b.dev` in `project_limits` was 20; after the change, the effective value for both teams is 24.
- **Cluster**: before verification the cluster was Stopped (stopped by automation in the subscription at 2026-12-13 16:08 UTC); `az aks start` took about 6 minutes, nodes were rebuilt as `vmss000004` and `vmss000005`, and all Pods recovered automatically.
- **Multi-node**: `verify-multinode.py --count 16` concurrently created 16 `base` sandboxes in 7.2 seconds with 0 failures, 8 on each of the two nodes; command, file read/write and port access all passed; no 429 appeared again. After pause the Firecracker process exited, and `survived-pause` was read back after resume. All 16 sandboxes were destroyed afterwards.

## Sandbox node autoscaling verification (eastus2, 2026-12-16)

- **Versions and configuration**: E2B Embed v0.32.0, AKS 1.34.12, orch pool `Standard_D4ds_v6` 2–3 nodes (6 GiB hugepages per node). `orch-autoscaler` default parameters: 6 GiB headroom, 15-minute scale-down wait, 75-minute drain timeout; infra's `scale_down_unneeded` changed from 30m to 10m.
- **Scale-out 2 → 3**: at 08:05:21 UTC `verify-multinode.py --count 14 --keep` created 14 sandboxes in 4.0 seconds (7 per node). At 08:05:42 the controller computed demand of 7.0 GiB and a target of 3 nodes, and `orch-capacity` went to 3 replicas; cluster-autoscaler immediately logged `TriggeredScaleUp`. At 08:06:24 the new node `vmss000006` registered, at 08:07:02 it was Ready (node-prep restarted kubelet), and at 08:07:28 api discovered it as `ready`. **About 1 minute 46 seconds from trigger to being able to accept sandboxes**. The 4 sandboxes of a following `--count 4` all landed on the new node (the emptiest node).
- **Scale-down 3 → 2**: at 08:08:56 reduced each node to 1 sandbox. At 08:24:05 (demand below 3 nodes for a full 15 minutes) the controller selected `vmss000004`; its E2B status became `standby` (owner `orch-autoscaler`) and the node annotation `draining`.
  - After a controller restart (08:24:56), it read `draining=1` from the node annotation and continued processing.
  - At 08:25:41 created 6 new sandboxes; api discovered only 2 ready nodes, and all 6 landed on `vmss000005`/`vmss000006`; the existing sandbox on `vmss000004` kept running.
  - At 08:26:07 deleted the last sandbox on `vmss000004`; at 08:26:36, after the controller saw the node empty twice in a row, it removed scale-down protection, cordoned it, reduced placeholder replicas to 2 and changed the annotation to `removing`.
  - At 08:41:20 cluster-autoscaler deleted `vmss000004` with `ScaleDownEmpty` (the redeployment described below had node-prep add the protection annotation again at about 08:29, restarting the 10-minute idle timer), the orch pool returned to 2 nodes, and api then no longer listed the node. About 17 minutes from the start of scale-down to node deletion, with no sandboxes interrupted during that time.
  - "Reclaiming draining/removing nodes when demand rises again" and "revoking on drain timeout" were not rehearsed on the cluster; these two paths are covered by offline simulation.
- **Problem found and fixed**: on `vmss000004` and `vmss000005`, rebuilt at cluster startup at 06:32, node-prep's PATCH setting `scale-down-disabled` failed with no retry, so neither node had the annotation (they were protected meanwhile by `safe-to-evict: "false"` on the placeholder Pods). Changed so that node-prep retries, and the controller adds it each round for active/draining nodes and removes it for removing nodes; after redeployment, the annotation node-prep re-added on `vmss000004` was removed by the controller in the next round.
