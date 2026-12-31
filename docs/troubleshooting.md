# Troubleshooting

**English** | [简体中文](zh/troubleshooting.md)

Start with the global state (import `E2B_API_URL` and other environment variables with `eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"`):

```bash
kubectl -n e2b get pods -o wide
kubectl -n e2b get gateway,httproute
kubectl get nodes -L e2b.dev/role -o custom-columns='NAME:.metadata.name,ROLE:.metadata.labels.e2b\.dev/role,HUGEPAGES:.status.allocatable.hugepages-2Mi,READY:.status.conditions[-1].type'
ADMIN=$(kubectl -n e2b get secret e2b-secrets -o jsonpath='{.data.ADMIN_TOKEN}' | base64 -d)
kubectl -n e2b port-forward svc/api 8080:80 >/dev/null &   # without a domain, the public ingress drops the admin token
curl -s http://127.0.0.1:8080/nodes -H "X-Admin-Token: $ADMIN" | jq '.[] | {id, status, sandboxCount, version}'
```

## Deployment

For optional features, see [setup and rollback](advanced.md). If Microsoft sign-in fails, verify the web callback, the managed identity's federated credential, the tenant and the user's application role. If **Build window** is unavailable, verify the Container Apps network path to AKS, the namespace assignment and the last reaper job. For a stale webhook, inspect `kubectl -n e2b get cronjob ops-monitor` and its recent jobs. Do not include credentials, directory IDs or the receiver URL in public reports.

| Preflight or rollout issue | Action |
|---|---|
| `SERVICE_CIDR` or `fixedClusterIPs` error | Reserve offsets 200–202 and keep DNS separate. On upgrades, check the existing `vector`, `clickhouse` and `otel-collector` Service IPs before changing values. |
| A node stays in `restoring` | Check the E2B `statusOwner`, the autoscaler logs and the node's scale-down protection. Allow the owning operator to release a manual standby. Leave protection in place while resolving Kubernetes write failures. |
| A deployment stage exits nonzero | Stop there, resolve the error, then retry that stage. Old Terraform outputs may still describe a previous deployment. |
| Credentials missing from terminal output | Defaults hide them. Retrieve only the named output needed in a private terminal. See [rotation](operations.md#secret-rotation). |

Deployment prompts default to English. Run `E2B_LANG=zh scripts/deploy.sh check` for Chinese messages. Some Terraform and Helm diagnostics below include their original Chinese text.

| Symptom | Cause | Resolution |
|---|---|---|
| `terraform init` reports `403 AuthorizationFailure` | Organization policy forcibly disabled public access on the storage account, or a just-assigned data plane role hasn't taken effect yet | See "Organization policy disables public network access (fully private deployment)" in deployment.md; role propagation may take 5 minutes |
| API, orchestrator or Dashboard can't connect to PostgreSQL / Redis (authentication failure), and `deploy.sh check` says 「密码认证为 Disabled」 ("password authentication is Disabled") or 「访问密钥认证为 Disabled」 ("access key authentication is Disabled") | Organization policy disabled PostgreSQL password authentication or Redis access keys. Upstream E2B only supports the connection string password and the access key for these two, not managed identity, and private links don't get around it | Confirm whether a policy is the cause. For PostgreSQL, restore with `az postgres flexible-server update --ids <ID> --password-auth Enabled`; for Redis, redeploying infra restores it per the configuration. If the policy keeps applying, request an exemption for these two resources from your governance owner |
| `publicNetworkAccess` and `allowSharedKeyAccess` of the runtime Blob account are rewritten externally (organization policy or automation in the subscription) | External automation in the subscription, not part of this project | Nodes and the deployment machine both go through private endpoints and this solution doesn't use shared keys, so any value for these two settings doesn't affect functionality and needs no action. Drift on these two in `terraform plan` can be ignored; `COPY` file uploads by SDK clients outside the VNet depend on public access and fail when it is disabled, so they need to connect to the deployment machine's VNet |
| `terraform init` reports `403 AuthorizationPermissionMismatch` (Failed to get existing workspaces) | The Storage Blob Data Contributor just granted by bootstrap hasn't taken effect on the data plane yet (usually 1-10 minutes) | `scripts/deploy.sh` waits automatically before init; when running Terraform manually, wait a few minutes and retry |
| `InvalidTagNameCharacters` | A tag name contains characters such as `/` | Don't use `/`, `<`, `>`, `%`, `&`, `\`, `?` in tag names |
| SKU unavailable or insufficient quota when creating a node pool | Subscription restriction or region capacity (`deploy.sh check` can only query subscription restrictions and quota, not real-time capacity) | Switch in `.env` to another size that also supports nested virtualization, for example `Standard_D4ds_v6` → `Standard_D8ds_v6` / `Standard_E4ds_v6`, or change region; if quota is insufficient, request an increase in the portal |
| Redis reports `CacheCapacityUnavailable` | No capacity for that SKU in the region right now (common in popular regions) | Change `REDIS_SKU` in `.env`, or set `REDIS_LOCATION` to a nearby region. You can probe directly with `az rest --method put`; capacity errors are returned immediately |
| Every plan wants to recreate the public IPs (`ip_tags # forces replacement`) | Azure automatically adds the `FirstPartyUsage` tag to IPs | Already handled in code with `ignore_changes = [ip_tags, zones]`; keep it if you modify the code |
| `terraform plan` shows tag updates on many resources, adding `CostControl` and `SecurityControl` | Governance automation in some subscriptions periodically deletes these two tags, including from the VMSS and load balancers in the AKS node resource group. The next Terraform apply adds them back; this is external drift, not a configuration error | Use Resource Graph `resourcechanges` or the resource's activity log to confirm who deleted them. To keep these two tags long term, request an exemption from your governance owner; don't use a scheduled job to keep re-adding tags to get around governance |
| `kubectl` reports `no such host`, api `/health` times out, all nodes are gone | The AKS cluster was stopped. Governance automation in some subscriptions stops clusters on a schedule. Running `az aks stop` yourself has the same effect | When `az aks show -g <RESOURCE_GROUP> -n aks-e2b --query powerState.code` is `Stopped`, run `az aks start`; use `az monitor activity-log list -g <RESOURCE_GROUP> --offset 7d` to find the caller of `managedClusters/stop/action`. Sandboxes running at stop time end with the nodes and are not restored; snapshots of paused sandboxes are in Blob and are unaffected |
| Admin endpoints such as `/nodes` return 401 from the internet although the token is correct | In domainless mode the public ingress drops `X-Admin-Token`, to keep the token from crossing the internet in plain text | `kubectl -n e2b port-forward svc/api 8080:80` then access `http://127.0.0.1:8080`, or configure a domain to enable HTTPS |
| Dashboard sign-in returns 429 | 20 wrong tokens from the same source within 5 minutes | Wait 5 minutes; search for `auth_failed` in the Container Apps logs to find the source |
| Ordinary Pods time out accessing the Azure metadata service | Blocked by `imds-guard` by design | Use Workload Identity instead; see [Node metadata access restriction](operations.md#node-metadata-access-restriction) |
| platform reports `Unauthorized` / kubelogin errors | Not logged in with `az login`, or the deployer's AKS RBAC Cluster Admin role hasn't taken effect yet | Run `az login` again, wait a few minutes and retry |
| Envoy's LoadBalancer Service stays `<pending>`, and the `Gateway` has `Programmed` = `False` (`AddressNotAssigned`) | The control plane identity has no permission on the RG of the public IP, the RG/IP name in the annotation is wrong, or the IP is still used by another Service. `412 PreconditionFailed` occasionally appears while node pools scale; the cloud controller retries automatically | `kubectl -n envoy-gateway-system describe svc -l gateway.envoyproxy.io/owning-gateway-name=e2b` to view events, `kubectl -n e2b describe gateway e2b` to view status |
| db-migrator reports `role "postgres" does not exist` | The upstream migration runs `GRANT ... TO postgres`, and Azure Flexible doesn't have that role | The `ensure-postgres-role` init container in the chart creates a NOLOGIN `postgres` role; with an older chart, you need to run it manually once |
| `deploy.sh` reports `Missing .env` or a missing setting | There is no `.env`, or it was copied from an older `.env.example` | Copy `.env.example` only for a new deployment; for existing files add the missing keys (use `""` for optional values) |
| `deploy.sh` reports `发现 N 个问题，部署未开始` ("found N problems, deployment not started") and lists several `✗` | Values in `.env` are invalid (format, overlapping CIDRs, node counts, restricted sizes, insufficient quota and so on); each line gives the variable name and reason | Fix `.env` as indicated, run `scripts/deploy.sh check` again, and deploy after it passes. Items listed under 「警告」 ("Warnings") don't block deployment |
| `deploy.sh` reports `terraform/<module>/terraform.tfvars 会覆盖 .env 中的配置` ("... would override the configuration in .env") | tfvars left over from an old version would override the `.env` settings | Move the values into `.env`, then delete these files |
| `deploy.sh` reports that the resource group already exists but is not in the bootstrap state | `RESOURCE_GROUP` has the same name as a resource group of someone else or another project, or `terraform/bootstrap/terraform.tfstate` was lost | Use a different resource group name; if it really belongs to this deployment, restore `terraform/bootstrap/terraform.tfstate` and `terraform/backend.hcl` from backup, see [Taking over from a new machine](backup.md#taking-over-from-a-new-machine) |
| `deploy.sh` reports that the resource group in `backend.hcl` doesn't match `RESOURCE_GROUP` | `RESOURCE_GROUP` was changed after deployment | Change it back; if you really need to change it, see "Resource groups" in deployment.md |
| db-migrator reports `extension "btree_gin" is not allow-listed` | Your own Azure Flexible Server doesn't allow the required extensions | Append `BTREE_GIN,UNACCENT` to the server parameter `azure.extensions` (keep existing values); no restart is needed, then rerun platform |
| `ensure-postgres-role` reports `root certificate file "/root/.postgresql/root.crt" does not exist` | An old chart is in use: under `verify-full`, libpq looks for a local CA file by default | Upgrade to the current chart (which sets `PGSSLROOTCERT=system` when applicable), or add `sslrootcert=system` to the connection string |
| db-migrator / api time out connecting to PostgreSQL | The firewall of your own PostgreSQL doesn't allow the cluster egress IP, or the private network is not connected | For public access, check `terraform -chdir=terraform/infra output -raw aks_egress_ip` (older versions: `nat_egress_ip`); for private access, check VNet connectivity and private DNS links |
| db-migrator reports `password authentication failed` or a URL parsing error | Special characters in the connection string password are not URL encoded | URL encode the password, update `.env`, and rerun `scripts/deploy.sh platform` |
| platform reports `cannot re-use a name that is still in use` | The previous helm install failed, leaving a release record that isn't in the Terraform state | Confirm there are no workloads to keep in `kubectl -n e2b get pods`, then `helm -n e2b uninstall e2b` and run platform again |
| `Error acquiring the state lock` | The previous terraform process was interrupted and the Blob lease wasn't released | Confirm no other terraform is running, then run `terraform force-unlock <ID>` with the ID from the error message |
| helm install times out, stuck in a post-install hook | The base template build failed or template-manager is not ready | `kubectl -n e2b logs job/base-template`, `kubectl -n e2b logs ds/template-manager -c orchestrator` |

## Sandbox nodes

| Symptom | What to check |
|---|---|
| orchestrator Pod is `Pending` with event `Insufficient hugepages-2Mi` | hugepages in the node's allocatable is 0. Check `kubectl -n e2b logs -l app.kubernetes.io/name=node-prep --tail=20`; node-prep restarts kubelet. You can also run `kubectl debug node/<node> -it --image=busybox -- chroot /host systemctl restart kubelet` manually |
| `Init:Error`, container is preflight | `kubectl -n e2b logs <pod> -c preflight`: missing `/dev/kvm` (the VM size doesn't support nested virtualization), missing nbd module, insufficient disk space (`PF_MIN_FREE_GIB`) |
| `Init:Error`, container is fetch-artifacts | The node can't reach `storage.googleapis.com` (NAT Gateway or firewall), or sha256 verification failed (wrong version number) |
| `CrashLoopBackOff`, launcher reports orchestrator exited | `kubectl -n e2b logs <pod> -c orchestrator --previous`. Common causes: Redis connection failure (private endpoint DNS), Blob 403 (kubelet identity role not yet effective), ClickHouse connection failure |
| Pod is Running but api hasn't discovered the node | api only discovers Pods in Running state, and `/health` must be OK: `kubectl -n e2b logs deploy/api \| grep -i orchestrator`. Confirm that api's Role can list pods |
| Many sandboxes but the orch nodes don't scale out | Check `demandGiB` and `target` in `kubectl -n e2b logs deploy/orch-autoscaler --tail=20`; if `target` has reached `maxNodes`, increase `ORCH_POOL_MAX_COUNT`. If `kubectl -n e2b get pods -l app.kubernetes.io/name=orch-capacity` has Pending Pods but no new node, check `kubectl get events -A --field-selector reason=NotTriggerScaleUp` (commonly insufficient VM quota). See [Sandbox node autoscaling](operations.md#sandbox-node-autoscaling-orch-pool) |
| A node stays `standby` and accepts no new sandboxes | If the node has the annotation `e2b.dev/autoscaler-state=draining`, orch-autoscaler is waiting for the sandboxes on it to end; after `ORCH_AUTOSCALE_DRAIN_TIMEOUT_MINUTES` it is restored to `ready` automatically. If the annotation is absent and `statusOwner` is `orch-autoscaler`, the annotation was usually deleted by hand; change the status back to `ready` as described in [Node maintenance](operations.md#node-maintenance-draining-a-sandbox-node) |

Check in the host namespaces (from the orchestrator container):

```bash
POD=$(kubectl -n e2b get pod -l app.kubernetes.io/name=orchestrator -o name | head -1)
kubectl -n e2b exec $POD -c orchestrator -- nsenter -t 1 -m -n -- sh -c '
  getent hosts <redis-host> <storage>.blob.core.windows.net   # should resolve to 10.40.9.x
  curl -s -o /dev/null -w "%{http_code}\n" http://10.96.0.201:8123/ping  # ClickHouse fixed IP
  ls /sys/fs/cgroup/e2b                                       # sandboxes on this node
  cat /proc/meminfo | grep -i huge'
```

## Sandbox usage

| Symptom | What to check |
|---|---|
| `Sandbox.create` returns `429: Rate limit exceeded ... maximum number of concurrent E2B sandboxes (N)` | Team concurrency limit, not a node capacity problem. The limit is managed by `TEAM_CONCURRENT_SANDBOXES` in `.env` (default 24); after changing it run `scripts/deploy.sh platform`, effective within 5 minutes; restarting api doesn't help. See "Team concurrency limit" in operations.md |
| `Sandbox.create` returns 5xx `no nodes available` | No ready node in `/nodes`; check the orchestrator Pod and api logs |
| `Sandbox.create` raises `JSONDecodeError`, or the SDK / CLI receives a plain text `400 Bad Request` | Envoy Gateway rejects request headers with underscores by default, while the E2B SDK sends `lang_version`, `package_version`, `sdk_runtime`. Confirm that `kubectl -n e2b get clienttrafficpolicy e2b -o jsonpath='{.spec.headers}'` outputs `withUnderscoresAction: Allow` and that `Accepted` is `True` in `status`. Reproduce with `curl -i -H 'lang_version: x' $E2B_API_URL/health`; it should normally return 200 |
| Creation succeeds but commands time out / 502 | Check Envoy Gateway → client-proxy → node `:5007` in turn. client-proxy logs: `kubectl -n e2b logs deploy/client-proxy`; port 5007 must be open from system nodes to the sandbox subnet (open by default within the same VNet) |
| In domainless mode, accessing a sandbox returns `404` (the response has no client-proxy JSON or text error) | In domainless mode the request Host is a bare IP, and the `sandbox` route catches it and hands it to client-proxy; the route is only restricted to `*.<domain>` in TLS mode. Check that in `kubectl -n e2b get httproute sandbox -o yaml`, `hostnames` is empty and `status.parents` is `Accepted`. `curl -H "E2b-Sandbox-Id: x" http://<ingressIP>/` should return `400 missing header` from client-proxy, not `404` |
| In domainless mode the SDK fails to connect to `https://...` | `E2B_SANDBOX_URL=http://<ingressIP>` isn't set, or the API URL uses https |
| Certificate stays pending | `kubectl -n e2b describe certificate e2b-wildcard`, `kubectl -n cert-manager logs deploy/cert-manager`. Whether NS is delegated: `dig NS <domain> +short` |
| Pause/resume fails | Blob errors in the orchestrator logs; the kubelet identity needs the Storage Blob Data Contributor role |
| File upload during template build fails (403 / network error) | Public access is disabled on the storage account; see the security notes in the architecture document |

## Logs

```bash
kubectl -n e2b logs deploy/api -f
kubectl -n e2b logs ds/orchestrator -c orchestrator --all-pods=true --prefix -f
kubectl -n e2b exec sts/clickhouse -- clickhouse-client --user clickhouse --password "$(kubectl -n e2b get secret e2b-secrets -o jsonpath='{.data.CLICKHOUSE_PASSWORD}' | base64 -d)" -q 'SHOW TABLES'
```
