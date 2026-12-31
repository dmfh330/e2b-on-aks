# Optional controls

**English** | [简体中文](zh/advanced.md)

Chart 0.4.0 adds opt-in features. Existing deployments keep shared-token sign-in, their current pool configuration and no operational webhook. The new features have local tests and need [Azure acceptance](release.md) before production use. Review [costs](cost.md), back up deployment files and change one feature at a time. Copy only the applicable settings from the examples into `.env`.

## Microsoft Entra sign-in

Use the [Entra example](../examples/entra.env.example) with the tenant that owns the AKS cluster. The deployment identity needs permission to create and own an app registration, an enterprise application and a federated credential, and to assign app roles to users or groups. Subscription Owner alone does not grant those directory permissions. Review [Microsoft's role assignment guidance](https://learn.microsoft.com/entra/identity-platform/howto-add-app-roles-in-apps) with the directory administrator. Check licensing for group assignments and Conditional Access.

```bash
DASHBOARD_AUTH_MODE="entra"
DASHBOARD_TOKEN=""
DASHBOARD_ENTRA_ROLES='{"<user-or-group-object-id>":"Administrator","<another-object-id>":"Viewer"}'
```

Use actual object IDs only in the private `.env`. Include at least one `Administrator`. Run `scripts/deploy.sh check`, then `scripts/deploy.sh dashboard`. This creates a single-tenant Microsoft Entra application with assignment required. The web callback is `https://<dashboard-fqdn>/auth/callback`. The user-assigned Container Apps identity authenticates the confidential client through [federation](https://learn.microsoft.com/entra/workload-id/workload-identity-federation-config-app-trust-managed-identity). No directory app password is required. Sign in at the generated HTTPS address. This flow depends on the managed identity in Azure; use token mode for local development.

| Role | Permissions |
|---|---|
| Viewer | Read operational pages, sandbox metadata, metrics, logs, events and Azure inventory. Limit membership to trusted operators who may view this data. |
| Operator | Viewer access plus pause and node state changes. An owned standby must first be released by its owner. |
| Administrator | Operator access plus termination, the Database browser if enabled, and optional build-window requests. |

The highest assigned role wins. The server validates the authorization code, PKCE, state, nonce, signature, issuer, tenant, audience and role. It issues a `Secure`, `HttpOnly`, `SameSite=Lax` cookie for at most 30 minutes, bounded by the ID token expiry. Write requests require the configured origin. **Sign out** clears the local session. Membership changes can take effect at the next sign-in; changing the Terraform role map rotates the session key on deployment. Audit events contain the role, pseudonymous actor, path and result for writes. Limit access to the Log Analytics workspace.

For rollback, release active Dashboard build windows and disable build control first. Set `DASHBOARD_AUTH_MODE=token`, clear `DASHBOARD_ENTRA_ROLES`, and run the `dashboard` stage interactively. Confirm the resource group only after reviewing the impact: Terraform deletes the managed Entra registration and assignments and brings back the shared credential. Keep directory permissions until teardown completes.

## Build windows

Prerequisites: Entra sign-in, `BUILD_POOL_AUTO_STOP_MINUTES` of at least 15, and network access from Container Apps to the AKS API. With API server authorized ranges, include the Dashboard's verified egress. Keep NAT if a stable Dashboard egress IP is required. `AKS_OUTBOUND_TYPE=loadBalancer` only covers AKS.

1. Enable and verify the [build pool reaper](operations.md#automatic-build-pool-reaping). Start a CLI lease for the upgrade if needed. Set `DASHBOARD_BUILD_CONTROL=true` and deploy `infra`, `platform`, then `dashboard`. The reaper reads the builder limits from infra. Role propagation can take several minutes.
2. The console identity receives ConfigMap read/write access scoped to `e2b-build-control`. Keep this namespace dedicated to `build-request` and `build-report`. The Dashboard has no Azure node-pool write role. The existing in-cluster `build-pool-reaper` performs operations on the `build` user pool only.
3. Open **Azure Resources → Build window**. Wait for a report. An Administrator can request **15, 30, 60, 120 or 240 minutes** or **Release**. Starting a node incurs Azure charges. Time counts from submission, including the next five-minute controller cycle and provisioning. Wait for `template-manager` readiness and API discovery before building. A submitted request confirms the lease change only.
4. A report older than 12 minutes prevents new requests. An unprocessed start older than 15 minutes cannot wake a stopped pool. Submit a fresh window after an outage. Version conflicts require a refresh. The controller can restore autoscaling to the configured bounds if AKS reports a running, zero-node pool with autoscaling disabled. It never starts the entire cluster.
5. **Release** clears the Dashboard window. The CLI lease is independent. Automatic stop waits for both leases to expire and for no active builds. Stay within a live window when submitting work; the database check cannot reserve a future build. Before disabling this feature, release the window, verify no active builds, deploy `dashboard` with control disabled and then `platform`. Removing the control namespace discards its samples.

Sampled node-hours use consecutive observations at most ten minutes apart in the same UTC month and VM size. Gaps are excluded. The displayed compute estimate uses the `eastus2` December 2026 snapshot for D4ds_v6 and D4s_v6 only. Refer to Azure Cost Management for actual charges.

![Azure Resources build window with synthetic data](/screens/build-window.png)

## Operational webhook

Set `OPS_ALERT_WEBHOOK_URL` to a private HTTPS receiver accepting JSON POSTs, then deploy `platform`. The receiver should return a 2xx status directly. The URL is held in a Kubernetes Secret and sensitive Terraform state. Do not post it in issues. Enabling this option changes the ClickHouse user configuration and can restart ClickHouse. Schedule the change accordingly. Clear the setting and redeploy `platform` to turn it off.

Every five minutes `ops-monitor` reads `/nodes`, the autoscaler heartbeat and ClickHouse using the read-only account. Only the `name`, `total_space` and `free_space` columns of `system.disks` are added to this account. Delivery occurs on the initial check, on signal changes, hourly while a problem persists and on recovery. Failed delivery is retried at the next scheduled run. The payload contains an epoch timestamp, `healthy` or `firing`, signal names and aggregate numeric measurements. It omits user, sandbox and node identifiers.

| Signal | Threshold |
|---|---|
| Ready orchestrators / memory | Fewer than 2 ready nodes or no ready node with 512 MiB estimated free |
| Autoscaler | Last successful loop heartbeat older than 180 seconds when enabled |
| ClickHouse | Default disk ≥ 80% used, or the disk query failed |
| Create, pause, resume and connect | HTTP 5xx fraction ≥ 5% for the operation in a 10-minute window. Connect is grouped with resume. A single failing request counts when traffic is sparse. |
| Creation latency | At least 20 creates and the P95 histogram bucket upper bound exceeds 5,000 ms or overflows |
| Template builds | At least one user or internal error in the build-result counter deltas |
| Collection | Node or service metrics query failed, or no recent OTel gauge samples |

Service checks require the OTel collector. Missing traffic produces no latency or error-rate verdict. Cumulative series need two samples. Confirm route labels and units after upgrading E2B. These signals describe HTTP operations and may include retries. Test delivery using a dedicated receiver, verify the CronJob logs and observe one recovery before relying on notifications. The monitor cannot report when AKS is stopped or the receiver is unreachable. Keep [Azure Monitor alerts](operations.md#alerts) and independent delivery monitoring.

## Availability zones and maintenance

Use the [multi-zone example](../examples/multi-zone.env.example) on **new clusters only**. It requests zones 1, 2 and 3 across all pools. The minimum becomes seven nodes (28 vCPUs); the maximum is nine (36 vCPUs), before surge. Check each VM family, all three zones, DNS, quotas, SNAT ports and real regional stock. The scripts refuse to rezone existing pools. AKS placement is best effort. Confirm it with `--min-zones` and `kubectl get nodes -L topology.kubernetes.io/zone`.

For an authorized rehearsal, use an isolated deployment. Stop intake and builds, pause test sandboxes, let outstanding work finish and follow [node maintenance](operations.md). Run `--check-drained` before changes and `--check-idle` after returning the hosts to service. Verify cross-node resume and a new template build. Simulate one unavailable zone by excluding its hosts from new placements under operator control; record the remaining capacity and restore the original states. Do not delete hosting VMs. This exercise checks scheduling; a real zone outage, PostgreSQL recovery and ClickHouse disk restoration require separate tests. The builder and ClickHouse remain single-replica; an LRS disk can be tied to one zone. See [backup and recovery](backup.md).
