# Multi-node verification

**English** | [简体中文](zh/verification.md)

## Steps

Use `kubectl` with the intended AKS context, `jq`, `curl`, Python ≥ 3.10 and `uv`. The verification scripts pin Python SDK 2.68.1. The [release checklist](release.md) tracks fresh installation, HTTPS, scaling and teardown separately. Run the port forward below in a dedicated shell; stop it and unset the admin token when finished.

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
export E2B_ADMIN_TOKEN=$(kubectl -n e2b get secret e2b-secrets -o jsonpath='{.data.ADMIN_TOKEN}' | base64 -d)

# Without a domain the public entry point drops the admin token, so reach the management interface via port-forward
kubectl -n e2b port-forward svc/api 8080:80 >/dev/null &
forward_pid=$!
trap 'kill "$forward_pid" 2>/dev/null || true; unset E2B_ADMIN_TOKEN E2B_ADMIN_API_URL' EXIT
export E2B_ADMIN_API_URL=http://127.0.0.1:8080
curl -fsS --retry 8 --retry-connrefused --retry-delay 1 "$E2B_ADMIN_API_URL/health" >/dev/null

# 1. Sandbox nodes discovered by the api (there should be ≥ 2 ready)
curl -s "$E2B_ADMIN_API_URL/nodes" -H "X-Admin-Token: $E2B_ADMIN_TOKEN" | jq '.[] | {id, status}'

# 2. Create sandboxes concurrently, verify commands, files, and ports on each, confirm they are spread across ≥ 2 nodes; then verify pause/resume
uv run scripts/verify-multinode.py --count 8
```

The script uses kubectl to read the Firecracker processes on each sandbox node (`--api-sock /tmp/fc-<sandboxID>-*.sock`) to determine which node a sandbox is on. The `sandboxCount` returned by `/nodes` is a periodically synchronized metric and the sandbox `clientID` is a fixed compatibility value; neither can be used for an immediate determination.

Checks for each sandbox:

| Check | Path |
|---|---|
| `commands.run` | SDK → Envoy Gateway → client-proxy → node :5007 → envd |
| `files.write` / `files.read` | Same as above |
| `python3 -m http.server 8000` inside the sandbox, accessed from outside via `get_host(8000)` | `8000-<id>.<domain>` → client-proxy → node → sandbox port |
| `Sandbox.connect()` after `pause()`, reading back the file written before pausing | The snapshot is written to Blob, and the api reschedules it on resume |

### Read-only checks and benchmark reports

After preparing the environment above, run these checks at **different** points in a maintenance window. They never create or stop sandboxes. They check the Kubernetes inventory, API discovery, node readiness, scale-down protection, Firecracker placement, and the running, starting and outstanding work counters. The checks are snapshots: stop new intake separately and check active template builds before maintenance.

```bash
# Before the exercise, or after natural scale-in, expect exactly two idle, ready hosts.
uv run scripts/verify-multinode.py --check-idle --expect-nodes 2
# After the operator has manually drained the hosts:
uv run scripts/verify-multinode.py --check-drained
```

Use `--min-zones 2` with either a read-only check or the workload test to require observed AKS zone labels. In workload mode only hosts that actually received test sandboxes count. For the three-zone example, adapt the expected node count and require three zones. See [the zone rehearsal](advanced.md#availability-zones-and-maintenance).

For a benchmark in an authorized window, add `--report-json run.verification.json` to the eight-sandbox command. The path must be new. The file contains UTC time, SDK version, test mode, verified and failed counts, anonymous host counts, nearest-rank P50/P95/P99 for successful `create()` calls and successful create-plus-check paths, per-hop pause and connect timings and cleanup failures. The scale-out mode records the duration through the extra sandbox check separately. The report excludes deployment IDs, sandbox IDs, URLs, template names, raw errors and credentials. Terminal logs are more detailed; keep them private. Repeat with the same VM sizes, template, client location and concurrency. Do not infer a service-level objective from a small run.

### Optional: migration and scaling verification

Run only during an authorized maintenance window. Set up the SDK environment above first. Every test incurs Azure compute cost; the two-way resume temporarily restricts sandbox placement, and the load test may increase the node count.

1. Only when the original pool still uses D4ds_v6 and verification is needed before migration, create a single-node test pool following the [temporary pool steps](../terraform/d4s-test/README.md), and confirm it does not affect the regular pool's `orch-capacity`. Run `uv run scripts/verify-multinode.py --count 6 --min-nodes 3 --require-node-prefix aks-d4stest- --d4s-round-trip --io-seconds 120`. The same sandbox writes, syncs, and reads back data on D4s_v6 and D4ds_v6 in turn, and after each pause the SHA-256 is checked on the other VM size. Each segment defaults to 120 seconds, at most 300 seconds, repeatedly overwriting files of at most 16 MiB with at most 4 writes of 1 MiB per second; the P95 in the log is the guest write and `fsync` latency and does not represent the raw disk throughput limit. When the production pool already uses D4s_v6, just run `uv run scripts/verify-multinode.py --count 8 --force-cross-node`; no extra pool is needed.
2. Drain and destroy the test pool. Confirm that the regular orch pool has exactly 2 ready nodes with no running sandboxes, the autoscaling controller is enabled, the maximum node count is ≥ 3, and the team concurrency quota is ≥ 15. With the default 6 GiB of hugepages per node and 6 GiB of headroom, run `uv run scripts/verify-multinode.py --expect-scale-up --count 14`. 14 sandboxes of 512 MiB hold the load; after waiting for the placeholders to increase and the third node to become ready, one more sandbox is created to check actual placement, commands, files, and ports. The script does not scale out directly; it cleans up the test sandboxes when it finishes, and nodes still follow the normal scale-in delay. If you change template memory, headroom, or the pool range, adjust the count according to the [scale-out calculation](operations.md#sandbox-node-autoscaling-orch-pool).

For the results of past field tests, see the [field test and verification records](reports/multinode-eastus2.md).

## Historical verification

- [x] Look up dedicated test sandboxes by known IP, time range, and team: 2026-12-08 07:23–07:28 UTC, two sandboxes on `aks-e2b` each produced one DNS allow and one UDP/443 block; the live `Egress review` returned 2 Sandbox IDs for each IP. See the [on-demand verification commands](abuse-monitoring.md#generating-verifiable-audit-records-within-the-last-hour).
- [x] **Always-on collection, multi-node HTTPS** (2026-12-08 07:46 UTC): `sandbox-egress-audit` (a standalone DaemonSet at the time, now the `tracer` container of `sandbox-node-collector`) was ready on both orchestrator nodes. `ilvmorizz2q3wdwhxo19w` used the default network on `vmss000000`; `i48weainmh3qp6uwedduz` used a domain allowlist on `vmss000001`. Both got 200 from the Dashboard `/api/healthz`, and querying the live endpoint by domain returned both IDs (1 allow each). The latter also opened a connection to the same public IP with the SNI `blocked.audit.invalid`; it did not pass the allowlist, and querying by this domain found a `0 / 1` allowed/total decision for the same sandbox. All three records have `router_id=aks-tcp-firewall` and were produced by always-on collection on the nodes; the UDP ingestion script was not run to generate them.

- [x] On the previous low-cost defaults (2 × D4ds_v6, 3072 hugepages = 6 GiB per node), `--count 8` passed on 2026-12-07 (v0.31.0) and 2026-12-13 (v0.32.0). On the current D4s_v6 size, `--count 8 --force-cross-node` passed on an existing AKS 1.34.12 cluster on 2026-12-23.
- [x] `--count 16` fully succeeds with the same defaults (about 12 sandboxes of 512 MiB per node): passed on 2026-12-16 after raising the team concurrency limit to 24 (`TEAM_CONCURRENT_SANDBOXES` in `.env`); see [Team concurrency limit 24 verification](reports/multinode-eastus2.md#team-concurrency-limit-24-verification-eastus2-2026-12-16)
- [x] api and orchestrator work normally with non-HA Redis Balanced_B0 (the 2026-12-13 verification was completed on this configuration)
- [x] The orch pool scales out 2 → 3, and the new node is automatically discovered by the api and hosts sandboxes; it scales back to 2 when idle (2026-12-16, see [Sandbox node autoscaling verification](reports/multinode-eastus2.md#sandbox-node-autoscaling-verification-eastus2-2026-12-16))
- [x] After marking a node as `draining` (see operations.md), newly created sandboxes all land on other nodes (2026-12-13)
