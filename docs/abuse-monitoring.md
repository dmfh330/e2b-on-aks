# Sandbox abuse monitoring

**English** | [简体中文](zh/abuse-monitoring.md)

**Sandboxes → Abuse monitoring** shows two independent kinds of abuse signals side by side per Sandbox ID: suspected mining (`Suspected mining`) comes from resource telemetry; suspected public network scanning (`Suspected scan`) comes from egress firewall verdicts. One sandbox can match both kinds of rules. Click a Sandbox ID to view the evidence for each; after a sandbox has ended, you can select the original time range in **Observability → Egress review** to review the retained scan evidence. Both signals are reviewed manually by operators; sandboxes are never paused or terminated automatically.

The [Dashboard screenshots](dashboard.md#screenshots) use synthetic cases to illustrate review labels. Use the recorded field reports to evaluate the rules. Overview capacity warnings and [operational notifications](advanced.md#operational-webhook) have no effect on abuse scores. In Entra mode, Viewer can inspect evidence, Operator can pause a sandbox, and only Administrator can terminate it.

## Relationship to upstream E2B Embed

Upstream [E2B Embed](https://github.com/e2b-dev/runtime/blob/983fd58b18c834f18900722b1f9dc3b450bb4429/embed/kubernetes/statefulset.yaml) provides sandbox resource telemetry, logs (such as [`CPU usage threshold exceeded`](https://github.com/e2b-dev/runtime/blob/983fd58b18c834f18900722b1f9dc3b450bb4429/packages/orchestrator/pkg/metrics/sandboxes.go#L305-L322)) and the orchestrator's TCP firewall. This project adds per-sandbox disk and network throughput on the host for mining assessment, and separately collects the firewall's allow and block verdicts for scan assessment. Both sets of detection rules and the Dashboard review interface are maintained by this project, with no need to modify E2B source code or install a monitoring program inside sandboxes.

## How the module works

| Stage | What is implemented | Code and deployment location |
|---|---|---|
| Mining evidence collection | Keeps the official E2B CPU, memory and disk usage metrics; a self-built collector reads each sandbox's disk read/write throughput, IOPS and network traffic from the host, read-only. Data is written to ClickHouse through the OpenTelemetry Collector. | The [`metrics` container](../charts/e2b/files/metrics.sh) of `sandbox-node-collector` |
| Early detection | Buckets the last **50 seconds** into 5-second intervals and checks for sustained high CPU, stable memory and disk usage, and low disk I/O; `Suspected mining` is shown only when samples are fresh enough, coverage is sufficient and the conditions are met. | [`mining-assessment.ts`](../dashboard/src/lib/server/mining-assessment.ts), [`mining-rule.ts`](../dashboard/src/lib/server/mining-rule.ts); [threshold configuration](../dashboard/src/lib/abuse-rules.ts) |
| Long-term scoring | Combines CPU intensity and stability, disk, network and persistence into a 0–100 score. At least 25 valid CPU minutes are needed to produce a score; `Review` additionally requires disk, network and persistence evidence. | [`mining-score.ts`](../dashboard/src/lib/server/mining-score.ts) and `mining-rule.ts`, deployed with `dashboard` |
| Scan evidence collection | The always-on collector on every orchestrator node writes TCP firewall verdicts, together with sandbox ID, destination IP and port, to ClickHouse; network throughput plays no part in scan assessment. | The `tracer` and `writer` containers of [`sandbox-node-collector`](../charts/e2b/templates/sandbox-node-collector.yaml) |
| Public network scan detection | Deduplicates destinations per sandbox within fixed UTC 5-minute buckets and matches horizontal IP sweeps or vertical port scans. The list, details and historical investigation use the same rule. | [`egress-review.ts`](../dashboard/src/lib/server/egress-review.ts) queries `default.sandbox_egress`; see [rules and interpretation](#suspected-public-network-scan) |
| Display and review | **Abuse monitoring** shows mining and scan results side by side in the sandbox list and details; **Egress review** lets you look back at scan evidence. | [`abuse-monitoring.ts`](../dashboard/src/lib/server/abuse-monitoring.ts) provides the two independent fields `miningAssessment` and `scanAssessment` for `/api/sandboxes` and `/api/sandboxes/{id}` |

For both detection paths and component ownership, see the [architecture diagram](architecture.md#sandbox-abuse-monitoring).

## Reviewing suspected mining

The early mining signal and the long-term score are computed independently: `Suspected mining` can appear before the long-term score, and `Watch` may also be observed first. For the exact thresholds, see [Dashboard suspected mining alerts](dashboard.md#suspected-mining-alerts).

1. Look at **Mining detection** in **Sandboxes**. `Collecting telemetry` means there is not yet enough evidence, `Telemetry unavailable` means the data source cannot be read, and `No signal detected` means the current window does not match. On `Suspected mining`, the list row and the alert card in the details turn red; `Watch` alone is amber.
2. Open the sandbox details and compare the alert window, the latest evidence, and the CPU, memory, disk read/write and network curves. `Review` means it should be reviewed manually. After confirming the workload, team and business purpose, operators can use **Pause** or **Kill** in the list according to their existing permissions.
3. When the workload ends, the live indication may disappear; after the sandbox ends, raw metrics and logs can still be viewed within the ClickHouse retention period. Assessment is currently triggered by Dashboard list and detail requests; no separate alert events are stored, and no automatic notification or action is configured.

Monitoring results are risk signals. Legitimate CPU-intensive jobs may also match, and low-usage or intermittent mining may be missed. The network traffic collected on the node only indicates volume and cannot be used to determine protocol, destination address or mining pool.

## Suspected public network scan

- **Suspected scan**: within one fixed UTC 5-minute bucket, the same sandbox attempts **≥32 distinct public IPs** on the same port (horizontal), or **≥32 distinct ports** on the same public IP (vertical); matching either condition shows a red `Suspected scan`. Both allowed and blocked attempts count; repeated access to the same IP and port does not increase the number of distinct destinations. Normal asset inventory, CI or CDN downloads may also match, so check what the sandbox is for; this rule does not cover private networks, and slow or cross-bucket activity may be missed.
- **Where to look**: **Sandboxes → Scan detection (1h)** always looks at the last hour and highlights list rows; the details page shows the window with the most matches, the destinations and allowed/total attempt counts. `No scan pattern` means there is public egress audit but no match, `No public egress recorded` means no assessable records were observed, and `Audit unavailable` means it cannot be read. **Egress review** uses the selected time range; clear the destination to view up to 50 matching patterns. After filtering by domain or IP, the indication next to a participating sandbox is still based on **all of its public destinations** in that range and does not mean that the selected domain itself was scanned.
- **Counting and coverage**: the [upstream table](https://github.com/e2b-dev/runtime/blob/983fd58b18c834f18900722b1f9dc3b450bb4429/packages/clickhouse/migrations/20260818120000_add_sandbox_egress.sql) counts at firewall verdict time and assigns a whole batch of `connections` to one bucket by `last_seen`; it does not indicate successful remote connections, HTTP request counts or `429`s. Domain names come from visible TLS SNI / HTTP Host and are not inferred from IPs. The table's default retention is 30 days after ingestion. The page distinguishes between a failed query, no audit in the time range, and audit in the range with no matching destination; even when there is a match, coverage may be incomplete.
- **Data source**: `sandbox-node-collector` runs permanently on every orchestrator node and automatically collects the allow and block verdicts of the upstream TCP firewall; ordinary sandboxes need no special metadata or test script. Nodes write to `default.sandbox_egress_local`, and the panel queries across nodes, read-only, through `default.sandbox_egress`. Traffic from before deployment cannot be backfilled from byte counts.

## Investigating egress IP complaints

In **Observability → Egress review**, enter the exact domain or destination IP named in the complaint, convert the complainant's time zone and fill in the UTC start and end times, then click **Apply**. Example: to investigate traffic from 09:00–09:30, use 09:30 as the exclusive end time. Results are aggregated by team across nodes, listing each team's share of the site's audited allowed attempts, the number of sandboxes, the first and last observation times, and the 100 sandboxes with the largest contribution. Ended sandboxes do not need to be online; just copy the ID from the table to review it. Querying a single IP includes records on that IP that have a domain name, but a shared CDN address alone cannot prove which domain was accessed.

**Concentrated site access** is assessed per team, separately from the per-sandbox `Suspected scan`: across three consecutive complete 5-minute buckets, if in every bucket the same team has at least 2 sandboxes with allowed attempts, with ≥100 allowed attempts making up ≥80% of the site's audited allowed attempts, it is marked `Review`, showing the end time of the most recent matching window. Dependency installation and authorized batch processing may also match; the thresholds are initial review conditions and have not been calibrated against customers' historical load.

### Always-on collection coverage and operations

- **What can be queried**: sandbox ID, execution ID, team, node, IPv4 destination address/port, rule match type and verdict. Queries by domain work for 443/TCP with visible TLS SNI and 80/TCP with a visible HTTP Host. For direct IP access, no visible service name or other ports, query by IP. URL paths, response codes and TLS-encrypted content are not visible; the destination address is the original address requested by the sandbox, and the proxy may re-resolve the address after a domain is allowed.
- **Scope**: only connections that reach the orchestrator TCP firewall and produce a verdict are covered. UDP (including QUIC), packets dropped earlier by the kernel and template build nodes are not in the always-on data. The UDP script below is for standalone testing only and is marked with a different source. When there have been no new audited connections in the last hour, the page naturally goes empty; you can choose a historical UTC time to view records within the retention period.
- **Deployment**: `scripts/deploy.sh platform` installs the DaemonSet and a write-only ClickHouse account by default. The `tracer` container loads a read-only eBPF probe using the BCC and kernel headers that ship with the Ubuntu node, and needs host PID visibility, `SYS_ADMIN`/BPF and similar capabilities; `writer` has no extra capabilities and only `INSERT` on the target table. `sandboxNodeCollector.egressAudit.enabled=false` stops egress collection. The probe attaches to the upstream orchestrator's firewall verdict function; function addresses, call sites and struct layouts change between versions and are recorded by binary SHA-256 in [`charts/e2b/files/egress-profiles.json`](../charts/e2b/files/egress-profiles.json). These profiles are derived automatically by [`scripts/derive-egress-profile.py`](../scripts/derive-egress-profile.py) from the DWARF debug information of the upstream release binaries; they currently cover Embed `v0.31.0` and `v0.32.0` and target AKS Ubuntu 24.04 amd64. For a binary without a profile, the collector does not attach the probe and keeps waiting (`tracer` stays not ready and does not restart repeatedly), avoiding wrong attribution. For upgrade steps, see the [operations guide](operations.md#e2b-version).
- **Latency and loss**: verdicts for the same sandbox, destination and outcome are aggregated about every 2 seconds; failed sends are kept in `/var/lib/e2b/egress-audit-queue` on the node and can continue to be sent after the Pod is rebuilt. Batches are deduplicated by a unique token within the latest 65,536 written blocks of the local MergeTree. Records may be lost if the node is destroyed, the 256 MiB queue is exhausted, the kernel buffer overflows or team attribution is missing. Check during deployment or troubleshooting:

  ```bash
  kubectl -n e2b get ds sandbox-node-collector
  kubectl -n e2b logs -l app.kubernetes.io/name=sandbox-node-collector -c tracer --prefix --tail=20
  kubectl -n e2b logs -l app.kubernetes.io/name=sandbox-node-collector -c writer --prefix --tail=20
  ```

  `READY` should equal the number of orchestrator nodes. End-to-end verification should access an authorized HTTPS site from a sandbox and then query the corresponding Sandbox ID by its domain; Pod readiness or HTTP 200 alone is not enough to prove that the record was stored.

### Generating verifiable audit records within the last hour

On a deployment machine with `kubectl` and Terraform configured for the target cluster, run from the repository root:

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
uv run scripts/verify-egress-audit.py
```

The command creates a 5-minute `base` sandbox that only allows the Dashboard domain. To reuse a live test sandbox with the same configuration, append its Sandbox ID (it must carry the `purpose=egress-review-smoke` label). You need operational permission to run `kubectl exec` against the orchestrator and ClickHouse in the `e2b` namespace; the Dashboard and sandboxes need no database write permission.

The script first accesses the Dashboard's `/api/healthz` over HTTPS, then sends a DNS query to the sandbox's IPv4 resolver and a UDP datagram to port 443 of the public IP returned by the health check. `nft monitor trace` is enabled briefly, only in the corresponding Firecracker network namespace, for these two test flows; the explicit accept/drop verdicts of the existing `slot-firewall` are each stored with `router_id=nft-slot-firewall-test`. The trace rule is removed automatically, and the collector side does not save packet contents. If there are not two verifiable verdicts, the script writes nothing. Click the IP link printed by the command and check the ID under **Sandboxes for this destination**. Neither DNS nor UDP has TLS SNI, so filtering by the Dashboard domain will not find these two records.

This script only writes the verdicts of this UDP test. Measured at 2026-12-08 07:23 UTC on `aks-e2b`: DNS `8.8.8.8:53/UDP` was allowed and `74.157.157.147:443/UDP` was blocked; both can be traced in the panel to `ifmj0ifkcyln8qggot6t9`. For the HTTPS results from always-on collection, see [multi-node verification](verification.md).

## Verification samples and measurements

| Template | Verification role |
|---|---|
| `base` | Idle control: should show `No signal detected` once there are enough samples |
| `mining-simulation` | Synthetic load: continuously consumes CPU and reads and writes fixed-size memory, for regression testing of early detection; the repository provides [build and start scripts](dashboard.md#verifying-with-an-offline-workload) |
| `mining-test` | Private offline verification template: runs the official RandomX benchmark to verify the CPU and memory characteristics of a real hashing algorithm |
| `xmrig-mining-test` | Private offline verification template: runs the built-in RandomX benchmark of the official XMRig program to verify program execution, alerting, result validation and the state change after the load ends |
| `video-processing` (video processing) | Legitimate business control: FFmpeg scales and H.264-transcodes a synthetic 1080p video and outputs a 180-second 720p MP4 |
| `actuarial-batch` (large-scale actuarial computation) | Legitimate business control: simulates 16 million annual claim scenarios across 24 risk groups and outputs mean loss, VaR and tail expected loss |
| `scan-simulation` | Vertical scan rule control: each instance produces 32 callback connections that the node TCP firewall should block, for checking the **Suspected scan** evidence and Sandbox ID |

These verification templates are created separately through the E2B API and are not part of the default Terraform installation. Template names and metadata play no part in mining or scan assessment; the legitimate business templates are for observing false positives and are not an allowlist.

### Verifying suspected scans with real block records

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
uv run scripts/scan-simulation.py build
uv run scripts/scan-simulation.py run --count 2 --timeout 1800
```

The private template has this deployment's `nat_egress_ip` built in. The script checks that the address still belongs to the egress NAT gateway of this resource group, and after creating an instance checks the deny-all IPv4 egress policy returned by the API. Inside the sandbox it asks the operating system for 32 different ephemeral listening ports and uses them as callback samples; the test destination address is fixed, no third-party hosts are probed and nothing is written to ClickHouse. Creating a sandbox directly from the template does not trigger this automatically; use `run` above to execute the load with policy checks. If the NAT address changes, update the template with `build --rebuild`.

Review in **Sandboxes → Scan detection (1h)** or **Egress review** using the IDs printed by the script. Each instance should show `Suspected scan` on its own, based on 32 distinct ports on the same public IP with 0 allowed attempts. This only proves that the node observed this set of blocked attempts and that the rule matched; it does not mean the remote ports are open.

Live field test: the simulation instances on two nodes each produced 32 block records and both matched; 12 instances of another 6 templates all showed `No scan pattern`. For instance IDs and UTC times, see [sandbox abuse monitoring verification](reports/multinode-eastus2.md#sandbox-abuse-monitoring-verification).

### Reviewing mining signals against legitimate business workloads

Both legitimate business templates have 2 vCPU and 2 GiB of memory. After loading the E2B SDK environment of the current deployment, build and run them from the repository root:

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
uv run scripts/abuse-control-templates.py build
uv run scripts/abuse-control-templates.py run video-processing
uv run scripts/abuse-control-templates.py run actuarial-batch
```

`run` disables public network access and public entry points for the test sandbox. The sandbox runs automatically after it starts; `/tmp/abuse-control` contains `result.json`, `workload.log` and the exit status `status`, and the video output is `output.mp4`. Open the corresponding Sandbox ID in the Dashboard to compare resource curves with `Mining detection`.

In the verification with E2B Embed `v0.31.0` in East US 2, `xmrig-mining-test` completed 250,000 hashes with a result matching the upstream checksum. After adopting the 50-second window, another run triggered a red alert about **79 seconds** after sandbox start, while an idle `base` started at the same time showed `No signal detected` after about **46 seconds**. This is one measurement from start to first display; the duration is affected by workload initialization and sampling delay. See the [verification record](reports/multinode-eastus2.md#sandbox-abuse-monitoring-verification).

Under the same rules, both the video transcoding and the 16-million-scenario actuarial run completed, and neither triggered `Suspected mining` during observation. The actuarial run peaked at 100% CPU with 10 consecutive five-second samples at 90% or higher, verifying one case of a legitimate load with sustained high CPU.

## Future plans

1. **Traceable alerts**: extend assessment into a separate periodic task that records trigger, update and recovery times, along with Sandbox ID, rule version and an evidence summary, so that events can be traced even if nobody opens the Dashboard.
2. **Manual handling and notification**: on top of alert history, add acknowledge, dismiss and review records, then connect configurable notifications; actions are still carried out by operators with explicit authorization.
3. **False positive calibration**: keep adding mining controls with different resource sizes and I/O-intensive workloads; for egress rules, compare audited customer complaints with normal CI, dependency downloads and browser tests.
