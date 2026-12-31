# Dashboard

**English** | [简体中文](zh/dashboard.md)

This is the management console built for E2B on AKS. The code is in `dashboard/`, and it is hosted on Azure Container Apps. It manages sandboxes and nodes through the official E2B API, and reads resource metrics, host disk I/O and network throughput, and per-sandbox egress firewall verdicts from ClickHouse, providing the entry point for reviewing mining and public network scans in [sandbox abuse monitoring](abuse-monitoring.md). It is a different application from the Dashboard bundled with E2B Embed, and this repository versions it independently. See [Component ownership](architecture.md#component-ownership).

| Page | Content | Actions |
|---|---|---|
| Overview | API health, ready nodes, estimated sandbox headroom, running/paused counts, templates, per-node usage and the last hour of team concurrency and start rate | — |
| Quickstart | Examples for calling this deployment with curl, E2B CLI, the Python SDK and the JavaScript SDK: first the environment variables (API URL, domain, plus `E2B_SANDBOX_URL` in no-domain mode, filled in automatically for the current deployment; the API key is a placeholder), then code in tabs for steps such as create, list, query, extend timeout, read and write files, pause/resume and destroy. The template can be switched in the upper right corner (default `base`), and the template name in the examples changes with it. Code blocks have syntax highlighting (following the light/dark theme) and can be copied with one click. See [Quickstart page](#quickstart-page) below | Read-only |
| Sandboxes | All running and paused sandboxes. The **Source template** column shows the name and ID of the source template and can be searched by either; the ID is still shown when the name cannot be resolved. The list also shows the node, size and start/expiry time, and highlights suspected mining and suspected public network scans separately. Click a Sandbox ID to see the evidence that triggered it. | Pause, kill |
| Sandbox detail | State, template, node, envd version, start/expiry time, disk size, metadata; **Abuse monitoring** shows the independent verdicts and evidence for mining and public network scans; three time-series charts for CPU, memory (Used / Cache, with Total as a dashed reference line) and disk (over the sandbox's whole lifetime); three host-side time-series charts for disk throughput (Disk throughput), disk request count (Disk operations) and network throughput (Network throughput); sandbox logs (filter by level, keyword search, page backward, refreshed every 10 seconds while running). See [Observability page and sandbox detail page](#observability-page-and-sandbox-detail-page) below | Read-only |
| Observability | Overview, Sandboxes, Lifecycle, Host, Services, Logs, Network, Egress review, Storage. View sandbox and service telemetry, and trace egress audit records by destination and complaint time; filter conditions are kept in the URL. See [Observability page and sandbox detail page](#observability-page-and-sandbox-detail-page) below | Read-only |
| Nodes | Orchestrator state, standby owner, outstanding work, version, creation counts and resource usage | Set ready / standby / draining on nodes without a standby owner |
| Templates | Templates available to the team, build status, size, spawn count | — |
| Azure Resources | The AKS cluster and each node pool (VM size, node count, autoscaling range, power state), and all resources in the resource group: filtered in groups by resource type (default "All"), with the official Azure icon for each type; the external-link icon after a resource name opens that resource's Azure portal page in a new window | — |
| Database | The "Database" menu group in the sidebar lists all tables and views in the E2B PostgreSQL by schema; the "All tables" page shows the type, column count, row count and comment for each table. Opening a table gives two tabs, Data and Structure. See [Database page](#database-page) below | Read-only: search, filter, sort, page, view row details |

Data refreshes automatically every 10 seconds by default (5 seconds for the metrics of a running sandbox on its detail page, 30 seconds for templates, 60 seconds for Azure resources; database table data does not refresh automatically, the table list every 30 seconds). All UI text is in English (see the language requirements in `AGENTS.md` at the repository root).

## Screenshots

The following screens use synthetic data from the [local capture script](../scripts/capture-dashboard.py). See the [field reports](reports/README.md) for measurements.

![Overview with two ready hosts, remaining sandbox memory and the last hour of usage](/screens/overview.png)

<details>
<summary>Nodes, Sandboxes, Observability and Sandbox detail</summary>

![Orchestrators and available hugepages](/screens/nodes.png)

![Sandboxes and abuse monitoring](/screens/sandboxes.png)

![Team activity and per-sandbox metrics](/screens/observability.png)

![Sandbox resource history](/screens/detail.png)

![Entra administrator build controls](/screens/build-window.png)

</details>

### Reading sandbox capacity

**Est. headroom** sums the remaining hugepage capacity across `ready` orchestrators. For each node the Dashboard subtracts the larger of allocated sandbox memory and used plus reserved hugepages. The smaller caption shows the largest single-node remainder, since a sandbox must fit on one host. An incomplete sample displays **Unknown**. The estimate excludes CPU, concurrency and placement constraints. It covers all nodes discovered by E2B, including any temporary pools.

Overview warns when fewer than two nodes are ready or no ready node has room for 512 MiB. These are live indicators in the UI. The separate Azure Monitor alerts are described in [Operations](operations.md#alerts). Team charts update every 30 seconds; the capacity table updates every 10 seconds. **Nodes** disables changes for a standby with a recorded owner. The server rechecks the node before writing and returns HTTP 409 on a conflicting standby. Allow the controller or operator that initiated maintenance to release it.

## Architecture

```
Browser ──HTTPS──► Azure Container Apps (Next.js, public ingress)
  │  Shared credential or Entra session             │
  │                                                 ├─ Proxy and route-level permission checks
  │                                                 ├─ E2B API (via the VNet internal LB; X-Admin-Token: /nodes…; X-API-Key: /v2/sandboxes…)
  │                                                 ├─ Azure Resource Manager (managed identity, resource group Reader)
  │                                                 ├─ E2B PostgreSQL (read-only session, Database page)
  │                                                 └─ ClickHouse (read-only account dashboard, internal LB reached over the VNet, Observability page)
```

- **Frontend and backend are one Next.js application** (App Router), with the code in `dashboard/`. **Bun** is used for dependency management and as the runtime; the UI uses **shadcn/ui** (base-nova style, based on Base UI) + Tailwind CSS 4.
- **BFF pattern**: the browser only accesses the same-origin `/api/*`, and the server then calls the E2B API and Azure ARM. The E2B admin token, team API key and Azure credentials exist only on the server (Container App secrets and managed identity) and are never sent to the browser.
- Sandbox and node administration use the public E2B API. The optional **Build window** uses only the ConfigMaps in a dedicated namespace through the AKS API. Database browsing is read-only and restricted to administrators.

### Authentication

Choose one mode. [Microsoft Entra sign-in](advanced.md#microsoft-entra-sign-in) uses assigned Viewer, Operator and Administrator roles and a server-issued session cookie. Entra mode disables the shared credential. Writes are checked against the configured HTTPS origin. The server rechecks authentication and role in the API route wrapper before accessing data.

In the default **shared-token mode** (`DASHBOARD_AUTH_MODE=token`), anyone holding `DASHBOARD_TOKEN` has Administrator access to the enabled features. Build control requires Entra.

1. Opening the dashboard takes you to `/login`, where you enter the token. The frontend first uses it to request `/api/session` for validation, and stores it in the browser's localStorage if that succeeds.
2. After that, `src/lib/client/api.ts` adds `Authorization: Bearer <token>` to every frontend API request.
3. `src/proxy.ts` checks the shared token with a constant-time comparison. Only `/api/healthz` and `/api/auth-mode` are public API routes.
4. On a 401 the frontend clears the token and returns to the login page; "Sign out" in the sidebar also clears the token.
5. After the same source IP submits a wrong token 20 times within 5 minutes, 429 is returned. Failed logins and write operations (pause, kill, node state) are logged as JSON lines (`audit` field, including source IP and path, not the token) and can be queried in Log Analytics. The counter is in memory and is cleared after the app scales to zero or restarts.

All responses carry CSP, HSTS, `X-Frame-Options: DENY`, `nosniff` and `Referrer-Policy` headers (`next.config.ts`). Referencing resources from external origins in a page requires a matching CSP change.

The pages themselves contain no deployment data. The browser retrieves data through authenticated `/api/*` requests. Entra sign-in uses `/auth/sign-in` and `/auth/callback`.

### API

| Method | Path | Upstream calls |
|---|---|---|
| GET | `/api/healthz` | — (no token required) |
| GET | `/api/auth-mode` | Returns the configured login method, no credentials |
| GET / DELETE | `/api/session` | Validate (204), return role and mode with `?details=1`, or clear the local session |
| GET / POST | `/api/build-window` | Read controller reports; Entra administrators can submit time-limited requests with a resource version. See [build windows](advanced.md#build-windows). |
| GET | `/api/overview` | `GET /health`, `/nodes`, `/v2/sandboxes`, `/v2/templates` |
| GET | `/api/sandboxes` | `GET /v2/sandboxes?state=running,paused` (paged) + `GET /nodes/{id}/sandboxes` for each node to label the node (each node's result is cached for 15 seconds, template aliases for 30 seconds); adds `miningAssessment` and `scanAssessment` |
| POST | `/api/sandboxes/{id}/pause` | `POST /sandboxes/{id}/pause` |
| DELETE | `/api/sandboxes/{id}` | `DELETE /sandboxes/{id}` |
| GET | `/api/nodes` | `GET /nodes` |
| POST | `/api/nodes/{id}` `{"status":"ready\|standby\|draining"}` | `POST /nodes/{id}` |
| GET | `/api/templates` | `GET /v2/templates` (paged) |
| GET | `/api/sandboxes/{id}` | `GET /sandboxes/{id}` (with fields such as `envdAccessToken` removed) + queries `/nodes/{id}/sandboxes` to label the node while running; adds `miningAssessment` and `scanAssessment`; returns `{"sandbox": null}` when it does not exist |
| GET | `/api/sandboxes/{id}/metrics?range=` | `GET /sandboxes/{id}/metrics` (without `range`, the sandbox's whole lifetime) |
| GET | `/api/sandboxes/{id}/disk-io?range=` | Queries `sandbox.host.disk.io` / `sandbox.host.disk.operations` with metric service name `sandbox-node-collector` directly in ClickHouse `otel.otel_metrics_sum`, returning read/write rates per bucket (`readBps`, `writeBps`, `readOps`, `writeOps`) and totals over the interval; the corresponding rate fields are omitted when samples are missing. Without `range`, the whole interval for which the sandbox has data. Returns `enabled: false` when ClickHouse is not configured |
| GET | `/api/sandboxes/{id}/network-io?range=` | Queries `sandbox.host.network.io` in the same table and returns receive/transmit byte rates (`rxBps`, `txBps`) of the uplink interface and cumulative amounts; the corresponding rate fields are omitted when samples are missing |
| GET | `/api/sandboxes/{id}/logs` | `GET /v2/sandboxes/{id}/logs`. Parameters `cursor` (millisecond timestamp), `limit` (1–1000, default 200), `direction=forward\|backward`, `level=debug\|info\|warn\|error` (minimum level), `search` (≤ 256 characters) |
| GET | `/api/sandboxes/metrics` | `GET /sandboxes/metrics?sandbox_ids=` (running sandboxes, batches of 100): the latest sample for each sandbox |
| GET | `/api/metrics/team?range=1h\|6h\|24h\|7d\|30d` | `GET /teams/{teamID}/metrics` + `GET /teams/{teamID}/metrics/max` (`concurrent_sandboxes`, `sandbox_start_rate`) |
| GET | `/api/observability/{section}` | ClickHouse: `options`, `sandboxes`, `lifecycle`, `host`, `logs`, `network`, `services`, `breakdown` (requires `metric`), `egress-review`, `storage`, matching the tabs below. Common parameters `range`, `template`, `sandbox`, `service`, `host`, `level`, `type` |
| GET | `/api/connection` | — (returns `apiUrl`, `domain`, `sandboxUrl`, `scheme` for the Quickstart page to generate examples; does not include the API key or admin token) |
| GET | `/api/azure` | ARM: resource list of the resource group, AKS cluster and node pools |
| GET | `/api/db` | PostgreSQL: tables and views in all schemas (`pg_catalog`), column count, row count |
| GET | `/api/db/{schema}/{table}` | PostgreSQL: table structure (columns, types, defaults, comments, primary key, unique constraints, foreign keys, indexes) |
| GET | `/api/db/{schema}/{table}/rows` | PostgreSQL: paged data query. Parameters `limit` (≤ 500), `offset`, `sort`, `dir=asc\|desc`, `q` (fuzzy search across all columns), `filters` (JSON array, for example `[{"column":"status","op":"eq","value":"uploaded"}]`) |

Invalid request parameters (for example, a Sandbox ID that is not 1–64 letters, digits or `-`) return 400. Upstream 4xx responses are returned as is (PostgreSQL input errors, such as a filter value that is not a valid date, also return 400). A data source that is not configured or temporarily unavailable (`CLICKHOUSE_URL` / `POSTGRES_CONNECTION_STRING` not set, PostgreSQL connection failure, connection timeout or restarting) returns 503; other 5xx and network errors return 502. The error message is in `{"error": "..."}`, which the frontend shows in a toast or error bar.

## Quickstart page

The example code is generated by `src/lib/examples.ts`. The steps in each tab run in order, and the sandbox created in the first step is reused in later steps, so putting all the steps together gives a script that runs as is.

- **curl**: calls the E2B REST API directly (requires `curl` and `jq`). Sandboxes are created with `POST /v2/sandboxes` and resumed with `POST /v2/sandboxes/{id}/connect`, consistent with the latest SDK. Files are read and written by accessing envd inside the sandbox directly (`<scheme>://49983-<sandboxID>.<domain>/files`, with the sandbox's `envdAccessToken` in the `X-Access-Token` request header). Running commands goes through envd's Connect streaming RPC, which is not suited to curl, so the page suggests using the CLI or SDK instead.
- **E2B CLI** (`@e2b/cli`): the `sandbox` family of commands and `template list` only need `E2B_API_KEY`, not `e2b auth login`.
- **Python SDK**, **JavaScript SDK** (`e2b` on PyPI / npm): create, run commands, read and write files, list, port access, extend timeout, pause/resume, destroy.

The environment variables match the output of `terraform -chdir=terraform/platform output -raw sdk_env`. Following the BFF principle, the team API key is not sent to the browser; the examples use the placeholder `<your-team-api-key>`, which you can get with `terraform -chdir=terraform/platform output -raw team_api_key`. In no-domain mode, `E2B_SANDBOX_URL` is taken from the Container App environment variable; if it is not injected and the API is HTTP with a domain of the form `<IP>.sslip.io`, it is derived as `http://<IP>`.

Syntax highlighting in code blocks uses [Shiki](https://shiki.style/) (`src/lib/client/highlight.ts`): only the bash, Python and JavaScript languages and the `github-light` / `github-dark` themes are bundled, with the JavaScript regular expression engine (no WASM loaded), loaded on demand in the browser; plain text is shown until loading completes. Each token carries the colors of both themes (CSS variables `--shiki-light` / `--shiki-dark`), and `globals.css` picks one based on the `.dark` class, so switching themes does not require re-highlighting. `pip install` / `npm install` in the SDK tabs are highlighted as bash.

The examples have been checked against the latest upstream code (`e2b-dev/runtime` `spec/openapi.yml`, `@e2b/cli` 2.26.1, `e2b` SDK 2.67.1 (PyPI and npm)), and on 2026-12-13 all steps in all four tabs (except the interactive `e2b sandbox connect`) were actually run successfully on an E2B v0.32.0 deployment in no-domain mode with an Envoy Gateway entry point. When the upstream API or SDKs change, re-verify after modifying `examples.ts`.

## Sandbox abuse monitoring

**Sandboxes → Abuse monitoring** shows **Mining detection** and **Scan detection (1h)** side by side. The two counts each count the sandboxes they match, and the same instance can be counted in both. Click a Sandbox ID to see the evidence.

### Suspected public network scan alerts

`Suspected scan` means that within one fixed UTC 5-minute bucket, the same sandbox attempted at least 32 different public IPs on the same port, or at least 32 different ports on the same public IP. The list and detail pages look at the last hour; a successful connection is not required, and blocked attempts also trigger it. To investigate an earlier period or an instance that has ended, open **Egress review** from the list, choose UTC start and end times and check by Sandbox ID. See [Scan evidence, states and collection scope](abuse-monitoring.md#suspected-public-network-scan).

### Suspected mining alerts

**Mining detection** shows the current state; click the info icon to see the rules. When an early signal matches, the list row and detail card turn red, and the detail page lists the evidence for manual review.

The Dashboard backend queries ClickHouse and evaluates running sandboxes in two layers. The first layer is the `Suspected mining` early signal over the last 50 seconds with one bucket every 5 seconds; the detail page shows the evidence. It is raised only when all of the following conditions are met:

- Average CPU utilization is at least 90%, and at least 90% of CPU samples reach 90%.
- Used memory fluctuates by no more than `max(32 MiB, 10% of total memory)`, and used disk space by no more than 32 MiB.
- Average combined host reads and writes do not exceed 256 KiB/s, and combined reads and writes do not exceed 50 IOPS.
- CPU and complete disk I/O each have at least 8 valid time buckets, with at least 35 seconds between first and last and the latest sample no more than 15 seconds old; used memory and used disk space also each need at least 8 valid buckets. Missing evidence shows `Collecting telemetry`, and an unavailable query shows `Telemetry unavailable`.

The second layer computes a 0–100 score from the valid minutes over the past 1 hour, and computes persistence from the busy minutes over the past 6 hours. Each CPU minute has at least 9 five-second buckets, with at least 25 valid minutes in total; disk and network use only minutes in which both directions cover at least 50 seconds. The weights below are the initial configuration and can be calibrated with real comparison data:

| Feature | Max points | Threshold |
|---|---:|---|
| CPU intensity | 25 | Increases linearly as the median goes from 50% to 90%; below 30% the whole score is 0, and there must also be at least 3 busy minutes in the last 5 minutes |
| CPU steadiness | 20 | Decreases as `standard deviation / mean` goes from 0.05 to 0.15 |
| Low disk traffic | 15 | Decreases as the P90 of combined reads and writes goes from 1 to 10 MiB/minute |
| Small, frequent network traffic | 15 | Increases as the share of active minutes (combined send and receive > 200 B) goes from 60% to 90%, multiplied by a score that decreases as the network P90 goes from 100 to 1000 KiB/minute |
| Persistence | 25 | Increases as the number of valid minutes with CPU ≥ 30% in the last 6 hours goes from 30 to 180 |

`Watch` starts at 50 points; `Review` starts at 75 points and also requires disk evidence (at least 25 valid disk minutes), at least 30 busy minutes and network data that can be cross-checked (at least 10 minutes, covering at least 80% of recent valid CPU minutes, an active share above 60% and a P90 below 1000 KiB/minute). No data does not count as zero traffic; with insufficient evidence it does not move to `Review`. `Review` means manual review; sandboxes are not automatically paused or destroyed. The rules do not look at template names or self-reported metadata. Legitimate CPU-intensive jobs may also trigger them, and low-usage or intermittent mining may be missed; this is not a historical alert store.

#### Verifying with an offline workload

From the repository root, run the following in the E2B SDK environment of the current deployment:

```bash
eval "$(terraform -chdir=terraform/platform output -raw sdk_env)"
uv run scripts/mining-simulation.py build
uv run scripts/mining-simulation.py run --count 2 --timeout 300
```

`build` creates or reuses the private `mining-simulation` template; `--rebuild` updates it. `run` only creates the explicitly specified number of sandboxes, with public internet access and public entry disabled. The start command keeps the vCPUs busy and repeatedly reads and writes a fixed amount of memory; it does no real mining, needs no mining pool connection and does not keep writing to disk; each sandbox ends on expiry. When sampling is healthy, the early alert is visible in the **Sandboxes** list or the sandbox detail page about one minute after the load stabilizes.

For the purpose and results of the idle control, RandomX and XMRig offline benchmarks, see [Verification samples and measurements](abuse-monitoring.md#verification-samples-and-measurements).

## Observability page and sandbox detail page

The data has two sources:

- **E2B API**: team metrics on the Overview tab (`GET /teams/{teamID}/metrics`), the latest usage of running sandboxes (`GET /sandboxes/metrics`), and metrics and logs on the sandbox detail page (`/sandboxes/{id}/metrics`, `/v2/sandboxes/{id}/logs`). This requires `otelCollector.enabled` to be on in the chart (on by default).
- **ClickHouse** (read-only account `dashboard`): the other tabs query the tables E2B writes to ClickHouse directly, plus the service metrics that the OTel Collector additionally writes to the `otel` database. For the data path see "Observability data flow" in `docs/architecture.md`. When `CLICKHOUSE_URL` is not configured, these tabs show a not-configured notice; Overview is not affected.

### Tabs

| Tab | Data table | Content | Available filters |
|---|---|---|---|
| Overview | E2B API | Running and paused counts, peak concurrency, peak start rate; "Concurrent sandboxes" and "Sandbox start rate" time-series charts; a table of the latest CPU / memory / disk usage of running sandboxes (click to open sandbox detail) | Time range |
| Sandboxes | `sandbox_metrics_gauge` | Sandbox resources reported by envd: time-series charts for CPU (average and busiest sandbox), vCPU, memory (Used / Cache / Total) and disk (Used / Total), and a usage table summarized by sandbox | Time range, template, sandbox |
| Lifecycle | `sandbox_events` | Stacked bar chart of event counts by event type, kill reasons, pause modes, distribution by template and size, quantiles and histogram of run duration, the latest 100 events | Time range, template, sandbox |
| Host | `sandbox_host_stats` | Host-side cgroup / Firecracker statistics: Host CPU (user / system), CPU of the busiest VM, allocated and actually used memory, cgroup memory peak, Firecracker virtual memory, vCPU and VM counts, distribution by VM type, per-VM usage table | Time range, template, sandbox, VM type (sandbox / build) |
| Services | `otel.otel_metrics_*` | All OTel metrics reported by the API, orchestrator, client-proxy, template-manager and others (excluding `e2b.*`), grouped by name prefix, one card per metric: counters plot the per-second rate, histograms plot p50 / p95 / p99, gauges and up-down counters plot the sum of all series. Searchable by name and filterable by type (Gauge / Counter / Up-down / Histogram); clicking a card opens its detail on the right, where you can group by any attribute (attribute / resource attribute) and choose the statistic (p50 / p95 / p99 / Average / Observations/s, or Sum / Average / Max) | Time range, service, node |
| Logs | `sandbox_logs` | Log volume stacked by level, distribution by service and level, log list | Time range, sandbox, service, level |
| Network | `sandbox_egress`, `webhook_deliveries` | Audited egress connections (by firewall decision, protocol, Top destinations) and lifecycle webhook deliveries (by status, latency, event type, error category) | Time range, template, sandbox |
| Egress review | `sandbox_egress` | Look back at the sandboxes, targets and matched windows of [suspected public network scans](abuse-monitoring.md#suspected-public-network-scan); when [investigating egress IP complaints](abuse-monitoring.md#investigating-egress-ip-complaints), look up teams and sandboxes by site | Time range or custom UTC start and end times, visible TLS SNI / HTTP Host or destination IP |
| Storage | `system.parts` | On-disk size, uncompressed size, compression ratio, row count, part count, and earliest/latest data time of each table in the `default` and `otel` databases | — |

- **Filters**: all filters are in one row below the tabs, showing only those the current tab can use; "Reset filters" clears them. Switching tabs drops conditions the new tab does not use. Filter conditions are written to the URL (`/observability?tab=host&range=6h&template=base`), so they can be bookmarked or shared.
- **Time buckets**: the server picks the bucket width from the time range (1 minute / 5 minutes / 15 minutes / 1 hour / 4 hours for 1H / 6H / 24H / 7D / 30D), giving 60–180 buckets per chart. Empty buckets of count types (events, logs, egress connections, deliveries) are filled with zero; empty buckets of gauge types (resource usage) are left empty rather than drawn as a false 0.
- **Team ID**: the Overview metrics endpoints query by team. The server first takes any sandbox and reads `teamID` with `GET /admin/sandboxes/{id}`; if there is no sandbox, it uses `GET /unstable/admin/templates/lookup` to find the team by template. The result is cached in process.
- **Team metrics are sparse**: upstream returns only the time points that have data. Right after deployment or after a long period with no sandboxes the charts are empty, and the page says so. "Sandbox start rate" is the average per time step (per second), so it is lower than the peak in the card.
- **Logs**: the sandbox detail page uses the same endpoint as the SDK, `/v2/sandboxes/{id}/logs`, which includes the orchestrator's logs about the sandbox (for example `CPU usage threshold exceeded`) and the logs of envd inside the sandbox, written to ClickHouse via Vector. Newest first by default; "Load older" continues paging back using the timestamp of the oldest entry as the cursor.
- **Sandbox detail charts**: the six charts are linked on the same time axis, and hovering over one shows the value at the same time on the others. They refresh every 5 seconds while running, with the horizontal axis precise to the second; missing samples are shown as "—". When covering a longer history, disk and network I/O use a wider time window and the window size is labeled.
- **Sandbox network throughput**: "Network throughput" reads the cumulative received and transmitted bytes of the uplink `eth0` in the sandbox network namespace every 5 seconds. Differences are taken within the same `execution_id`, so the old cumulative value is not counted when a network slot is reused. It includes internal and external forwarded traffic passing through this interface and cannot identify destination IPs, protocols or mining pools; data exists from the moment collection is enabled.
- **Sandbox disk reads and writes**: "Disk throughput" and "Disk operations" on the sandbox detail page come from the `metrics` container of [`sandbox-node-collector`](operations.md#sandbox-node-collector-sandbox-node-collector), which collects host-side data every 5 seconds by default.
- **Differencing rules for cumulative counters**: the two kinds of cumulative counters, disk and network, are converted uniformly by `src/lib/server/host-counters.ts`, and `disk-io.ts`, `network-io.ts` and mining scoring share the same rules. Each `(sandbox_id, execution_id, metric, direction)` is one series; resuming after a pause starts a new process and produces a new series. The first sample of each series has no previous value and is discarded (when a network slot is reused, the counter may not start from 0). Each later sample is differenced against the previous sample of the same series; if the two are more than 8 seconds apart, it is treated as missing data and not counted. A smaller cumulative value is treated as a counter reset, and the difference takes the new value. The rate for each time bucket is the sum of differences divided by the number of seconds covered. These two metrics also appear in the `sandbox` group of the Services tab and can be grouped by `sandbox_id` and `host.name`. ClickHouse must be configured.
- **Service metrics are retained for 7 days**: the tables in the `otel` database are created automatically by the OTel Collector's ClickHouse exporter with a TTL of 168 hours, independent of E2B's own tables. So even when 30D is selected on the Services tab, there are at most 7 days of data.

### ClickHouse access

- **Read-only account**: `charts/e2b/files/clickhouse-dashboard-user.xml` defines the user `dashboard`, which has only SELECT permission on `default.*`, `otel.*`, `system.parts` and `system.tables`. Its profile is set to `readonly=1` (the client cannot change settings), with a limit per query of 30 seconds, 1 GB of memory and 200,000 rows. The password is randomly generated by platform (output `clickhouse_dashboard_password`).
- **Network**: ClickHouse is not exposed to the public internet. platform creates an internal load balancer Service `clickhouse-internal` with a fixed private IP in the system subnet (output `clickhouse_url`, for example `http://10.40.3.250:8123`). The Container Apps environment joins the `snet-dashboard` subnet of infra (default `10.40.10.0/27`, `SUBNET_DASHBOARD_CIDR` in `.env`) and reaches that address over the VNet.
- **SQL construction**: all queries are written on the server side in `src/lib/server/observability.ts` and `otel.ts`; request parameters are always passed as ClickHouse query parameters (`{name:Type}`), never concatenated into SQL; the grouping key in Services detail can only be taken from attribute names that actually exist for the metric.

### Charts

Charts use [Recharts](https://recharts.org/) 3 and the shadcn `chart` component. Time-series charts are wrapped in `src/components/time-series-chart.tsx`; the Observability cards, column charts, bar charts, histograms and legends are in `src/components/observability/obs-charts.tsx`; value formatting is in `obs-units.ts`:

- **Chart types**: line charts for continuous quantities that change over time; stacked column charts for discrete counts (events, logs, egress connections, webhook deliveries); horizontal bar charts for category rankings (kill reasons, templates, protocols, table sizes); histograms for run duration; stat cards for single values; a mini line chart per metric on the Services tab.
- **Conventions**: every chart has both a chart and a table view, and every chart has tooltips; a legend is shown only with two or more series; no dual vertical axes; vertical axes use round numbers (bytes in base 1024); on refresh the previous chart is kept and faded.
- **Colors**: category colors are taken in fixed order from `--chart-1` … `--chart-8` in `globals.css`; the same group value has the same color across charts, and groups beyond 7 are merged into a gray "Other". Light `#257de0` `#f47230` `#00b894` `#f2a600` `#ee7fac` `#008a17` `#6a4ce2` `#ec4647`, dark `#338ced` `#e76624` `#00a888` `#d28e05` `#e24d8b` `#0aac23` `#9887ef` `#eb6263`, verified for distinguishability of adjacent colors under color vision deficiencies and contrast against the background. Status colors such as error and warning are used only for status, and are always accompanied by an icon and text.

## Database page

The data source is `POSTGRES_CONNECTION_STRING`, the same database used by the E2B API (`PG_CONNECTION` in the root `.env`). When not configured, "Database" in the sidebar is empty and the page shows `POSTGRES_CONNECTION_STRING not configured`.

- **Table list**: discovered automatically through `pg_catalog`, with no need to register table names in advance. It includes all schemas (`public`, `auth`, `projection`, `river` and so on, excluding `pg_catalog` and `information_schema`), and regular tables, partitioned tables (only the parent table is shown), views, materialized views and foreign tables; tables on which the current user has no SELECT permission are not shown. Row counts are computed exactly with `count(*)` when the estimate is no more than 200,000; otherwise the `pg_class.reltuples` estimate is shown (marked with `~`). The sidebar only fetches table names (`?counts=false`) and does not trigger `count(*)`.
- **Data tab**:
  - "Search all columns": converts all columns to text and does a case-insensitive fuzzy match.
  - "Add filter": multiple conditions can be added (AND), each choosing a column, operator and value. The operators are `=`, `≠`, `contains`, `does not contain`; numeric and date columns also have `>`, `≥`, `<`, `≤`; nullable columns also have `is null` and `is not null`. Numeric, date, boolean, enum and network address columns are compared as their native types; others (text, uuid, json, arrays and so on) are compared as text.
  - Click a column header to sort (ascending → descending → none); sorted by primary key by default; 25/50/100/200 rows per page.
  - Values in foreign key columns are links; clicking jumps to the referenced table and automatically filters to the matching row.
  - Click a row to open row details on the right: every field is shown in full (JSON is formatted), individual fields or the whole row's JSON can be copied, and the filter icon ("Filter rows by this value") filters by that field's value.
  - Filter conditions are written in the URL (`/database?table=public.envs&where=[...]`), so links can be bookmarked or shared directly (opening them still requires the token).
- **Structure tab**: columns (type, nullability, default, PK/UNIQUE/FK, comment), index definitions, foreign keys.

**Read-only guarantee**:

- Every connection sets `default_transaction_read_only = on` and `statement_timeout = 15s` in its startup parameters (`application_name = e2b-dashboard`), and PostgreSQL rejects any write operation (`25006 read-only transaction`).
- All SQL is built on the server side by `src/lib/server/db.ts`: table names, column names and types are taken only from `pg_catalog` query results, and filter values in requests are always bound parameters, never concatenated into SQL.
- `bytea` shows only the first 64 bytes in hexadecimal.
- **Sensitive column redaction**: columns named `token`, `secret`, `password`, `api_key`, `access_token` or ending in `_hash` show `[redacted]` for the whole column; in JSON columns named `config` (such as `snapshots.config`), the values of keys containing password, secret, token, headers and so on are replaced. These columns do not participate in search or sorting and can only be filtered by whether they are empty.

**Network**: the Dashboard connects directly to PostgreSQL from Container Apps on `snet-dashboard`. The default `DASHBOARD_POSTGRES_MODE=nat` uses infra's `nat_egress_ip`. When AKS switches to LB with `EGRESS_MIGRATION=true`, the Dashboard still uses the original NAT while AKS has changed to a new IP. The single-address allow rule below applies only when the Dashboard keeps NAT:

```bash
terraform -chdir=terraform/dashboard output -raw dashboard_outbound_ip
az postgres flexible-server firewall-rule create -g <PG resource group> --server-name <PG server name> \
  --name dashboard --start-ip-address <IP> --end-ip-address <IP>
```

After NAT is removed, `dashboard_outbound_type` is `containerApps` and there is no fixed `dashboard_outbound_ip`. AKS outbound rules apply only to the cluster backend. According to the [Container Apps networking documentation](https://learn.microsoft.com/azure/container-apps/networking), the public egress provided by the platform may change, and you should not allow the whole list of candidate addresses. When Database is needed, use `private` and verify routing, DNS and database permissions in advance; if that is not possible, use `disabled`, which no longer injects the database connection string into the Dashboard. In either mode, ClickHouse is still queried through a separate private-network LB.

## Deployment

The dashboard is the 4th stage of `scripts/deploy.sh`, and `scripts/deploy.sh` (all) deploys it automatically; it can also be run on its own:

```bash
scripts/deploy.sh dashboard   # requires infra and platform to be deployed
scripts/deploy.sh output      # prints the Dashboard URL
terraform -chdir=terraform/dashboard output -raw dashboard_token  # token mode, private terminal only
```

`terraform/dashboard` reads the remote state of infra and platform (resource group, region, AKS name, E2B API address, admin token, team API key), as well as `PG_CONNECTION` from `.env` (passed in by `scripts/deploy.sh` through `TF_VAR_postgres_connection_string`), and creates:

| Resource | Description |
|---|---|
| `azurerm_container_registry` | Basic SKU, admin account disabled |
| `terraform_data.image` | `az acr build` builds the image in ACR with `dashboard/Dockerfile`; **the deployment machine does not need Docker or Bun** |
| `azurerm_user_assigned_identity` | AcrPull on ACR (to pull images), Reader on the resource group (Azure resources page) |
| `azurerm_log_analytics_workspace` | Container Apps logs, retained for 30 days |
| `azurerm_container_app_environment` | Consumption environment |
| `azurerm_container_app` | Public HTTPS ingress (Azure managed certificate, `*.azurecontainerapps.io`), 0.25 vCPU / 0.5 GiB (see [Container sizing](#container-sizing)), `/api/healthz` probe |

All resources are in the unified resource group and carry the tags `Cogscontrol`, `CostControl`, `SecurityControl` = `Ignore`.

**Image version**: the tag is a content hash of the build inputs under `dashboard/` (`src/`, `public/`, `package.json`, `bun.lock`, `Dockerfile` and so on). Re-running with unchanged source does not rebuild; after changing code, running `scripts/deploy.sh dashboard` again builds a new image and rolls out a new revision.

**Dockerfile**: a two-stage build based on `oven/bun:<version>-alpine`. The builder stage first runs `bun install --frozen-lockfile`, then `bun run --bun build` so that the Bun runtime executes `next typegen`, `bun check`, `bun test` and `next build` (`output: "standalone"`), with no separate Node installation. The runner stage copies only the standalone output and static assets and runs `bun run server.js` as a non-root user. The image contains no `.env`; all runtime configuration comes from the Container App's environment variables and secrets.

Bun 1.5 AOT compilation (`bun compile`) is not used for now. Measured on 2026-12-20, the AOT build reduced cold start from about 2 s to about 0.3 s and idle memory from 76 MiB to 20 MiB. However, AOT cannot install Next.js's `Date` extension (the log reports ``Failed to install `Date` class extension``), and this project enables `cacheComponents`, so code that reads the current time might not correctly trigger dynamic rendering. In addition, Bun still labels AOT as experimental. It will be re-evaluated once Next.js or Bun resolves this compatibility issue.

### Configuration (`.env`)

| Variable | Default | Description |
|---|---|---|
| `DASHBOARD_AUTH_MODE` / `DASHBOARD_ENTRA_ROLES` | `token` / `""` | Select `entra` and provide a GUID-to-role JSON map to enable single-tenant sign-in. See [directory permissions and rollback](advanced.md#microsoft-entra-sign-in). |
| `DASHBOARD_TOKEN` | `""` | In token mode Terraform generates a 40-character random string if empty. A custom value needs at least 16 visible ASCII characters. Leave empty for Entra. |
| `DASHBOARD_BUILD_CONTROL` | `false` | Optional, requires Entra and the in-cluster reaper. Starting or extending a window can incur compute charges. |
| `DASHBOARD_MIN_REPLICAS` | `0` | Allows scaling to zero when there are no HTTP requests; set to `1` to keep it always on |
| `DASHBOARD_POSTGRES_MODE` | `nat` | `nat` relies on a fixed NAT egress; `private` means private access has been verified; `disabled` turns off the direct Database connection. This option does not create a database private endpoint |
| `DASHBOARD_ALLOWED_IP_RANGES` | `""` | Comma-separated public IPv4 CIDRs; when set, only these sources can access (Container Apps ingress IP restrictions). Empty means sources are not restricted; the token is still required |

After changing them, run `scripts/deploy.sh dashboard` to apply. `terraform_data.secret_revision` changes the opaque `CONFIG_REVISION` value in the container template when an injected secret changes. This creates a new revision even with an unchanged image. See [secret rotation](operations.md#secret-rotation).

The Container App runs at most 1 replica and is woken by requests through the [Container Apps default HTTP scale rule](https://learn.microsoft.com/azure/container-apps/scale-app). Old `.env` files that do not set this also default to scale-to-zero, so the first visit after the next deployment may be a cold start, and short-lived in-process caches are rebuilt. Set it to `1` if you need to avoid cold starts. Continuous browser refreshes or external health checks extend the active time. For verification, close the page and external polling, wait for the replicas to drop to 0, then request `/api/healthz` to verify wake-up and log in to query sandboxes; scaling to zero does not affect AKS node collection.

Scale-to-zero and wake-up were verified on revision 17 on 2026-12-18. The Azure CLI may omit `minReplicas` or return `null`; use `az containerapp replica list -g <resource group> -n <app name> --revision <current revision name> --query 'length(@)'` to check the actual number of replicas. In this measurement a cold request took about 51 seconds and a warm request about 0.7 seconds; see the [production migration record](reports/multinode-eastus2.md#production-sandbox-pool-rotation-and-dashboard-scale-to-zero-eastus2-2026-12-18).

### Container sizing

The Container App uses 0.25 vCPU / 0.5 GiB (the smallest combination Consumption allows). It was reduced from 0.5 vCPU / 1 GiB on 2026-12-20; at 30 hours of on-demand use per month the cost went from about $1.62 to $0.81, and when always on from about $12.96 to $6.48. AKS was running normally during the evaluation, and the data came from the real E2B API, PostgreSQL and ClickHouse; each request from the test machine to eastus2 had a fixed network overhead of about 680 ms (including the TLS handshake), which is included in the table below.

| Test item | 0.5 vCPU / 1 GiB | 0.25 vCPU / 0.5 GiB |
|---|---|---|
| Lightweight requests such as pages and `/api/session` (median) | about 680 ms | about 680 ms |
| `/api/db`, `/api/azure` (median) | 1.32 s, 1.99 s | 1.33 s, 2.07 s |
| `/api/db/<schema>/<table>/rows?limit=500` (about 190 KB) | 1.57 s | 1.67 s |
| `/api/observability/services?range=7d` (about 250 KB) | 4.95 s | 5.09 s |
| All Observability sections × 2 ranges requested at once (18 requests) | 1.1–2.8 s | 0.8–1.7 s |
| 26 heavy requests sent at once (median wall clock over 8 rounds) | about 2.3 s | about 5 s |
| Peak container CPU (1-minute granularity) / peak memory working set | 47 mcore / 194 MiB | 51 mcore / 219 MiB |

Single requests are essentially the same with both sizes; the time is mainly spent upstream (ClickHouse, ARM, PostgreSQL). The page loads by tab, and a single user generally has no more than 4 requests in flight at once (the current tab, `options` and the sidebar's `/api/db`), so no difference is visible under this load. Only when several administrators open heavy pages at the same time does 0.25 vCPU make concurrent requests about twice as slow. Peak memory is about 43% of the limit. If you need better concurrency performance, change `cpu` and `memory` in `terraform/dashboard/main.tf` back to `0.5` and `"1Gi"`; the cost doubles accordingly.

**Cold start**: the startup probe checks once per second (up to 30 times), and traffic is accepted after 1 successful readiness probe. The default azurerm probe parameters are a 10 s period and 3 consecutive successes for readiness, which would leave a replica waiting about 30 s after the application has already started. After changing to the current parameters on 2026-12-20, the first request after waking from zero on 0.25 vCPU dropped from 56.6 s to 21.6–41.5 s (two rounds). Taking the 21.6 s round as an example: pulling the image (about 90 MB) 3.4 s, the platform creating the container about 10 s, container start until the application begins serving about 6 s; the rest of the time and the variation come from Container Apps scheduling.

### Container App environment variables

| Variable | Source |
|---|---|
| `DASHBOARD_TOKEN` | secret `dashboard-token` in token mode only |
| `DASHBOARD_AUTH_MODE`, `DASHBOARD_BUILD_CONTROL` | Terraform feature settings |
| `DASHBOARD_ENTRA_TENANT_ID`, `DASHBOARD_ENTRA_CLIENT_ID`, `DASHBOARD_ORIGIN`, `DASHBOARD_SESSION_KEY` | Entra only: AKS tenant, managed app registration, canonical HTTPS origin and session key secret |
| `AKS_SERVER`, `AKS_CA_B64` | Only with build control: cluster endpoint and CA for the managed identity client |
| `E2B_API_URL` | platform output `api_internal_url`: the API's internal load balancer; server-side calls go over the VNet |
| `E2B_PUBLIC_API_URL`, `E2B_DOMAIN` | platform outputs `api_url`, `domain`, used for page display and example code |
| `E2B_SANDBOX_URL` | platform output `sandbox_url`, injected only in no-domain mode, used when the Quickstart page generates examples |
| `E2B_ADMIN_TOKEN` | secret `e2b-admin-token` (platform output `admin_token`, that is `ADMIN_TOKEN` in `e2b-secrets`) |
| `E2B_API_KEY` | secret `e2b-api-key` (platform output `team_api_key`) |
| `POSTGRES_CONNECTION_STRING` | secret `postgres-connection-string` (`PG_CONNECTION` in `.env`; not injected when empty, and the Database page is unavailable) |
| `CLICKHOUSE_URL`, `CLICKHOUSE_USER` | platform outputs `clickhouse_url` (internal LB address), `clickhouse_dashboard_user` |
| `CLICKHOUSE_PASSWORD` | secret `clickhouse-password` (platform output `clickhouse_dashboard_password`) |
| `AZURE_CLIENT_ID` | User-assigned managed identity; `DefaultAzureCredential` uses it to select the identity |
| `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`, `AKS_CLUSTER_NAME` | Query scope of the Azure resources page |

## Local development

```bash
cd dashboard
bun install
cp .env.example .env.local     # fill in DASHBOARD_TOKEN, E2B_*, POSTGRES_CONNECTION_STRING, CLICKHOUSE_*; the Azure page uses your local az login identity
bun dev                        # http://localhost:3000
bun run lint && bun run build  # check before committing (build already includes type checking and unit tests)
bun test                       # run unit tests only (about 0.05 s)
```

`bun run lint` uses Bun's built-in `bun lint`, which reads `eslint.config.mjs` directly; its rules and errors match ESLint, and it is about 20 times faster. The rules from `@next/eslint-plugin-next` still run as JavaScript, so the `eslint` and `eslint-config-next` dependencies must be kept.

Type checking uses Bun's built-in `bun check` (based on TypeScript 7.1), which is much faster than the check built into `next build` (about 0.1 s versus 3.9 s for this project). `bun run build` runs `next typegen` (generates route types such as `LayoutProps` and `RouteContext`), `bun check`, `bun test` and `next build` in order; `typescript.ignoreBuildErrors` in `next.config.ts` turns off the check built into Next.js to avoid duplication. The build does not continue on a type error or test failure, so deployment is not possible either. Use `bun run typecheck` to only type check. Since TypeScript 6, `types` is empty by default, so `tsconfig.json` explicitly lists `node` and `bun` (`@types/bun` provides the types for `bun:test`).

**Unit tests** use Bun's built-in `bun test`. Test files sit next to the modules under test (`*.test.ts`) and do not connect to any external service. `server-only` throws as soon as it is imported outside a React Server environment, so `test/setup.ts` mocks it as an empty module through the preload in `bunfig.toml`. Coverage:

| Test file | Content |
|---|---|
| `src/lib/server/auth.test.ts` | Bearer header parsing, token validation (always rejected when no token is configured) |
| `src/lib/server/db.test.ts` | SQL construction for the Database page: identifiers come only from the catalog and are escaped, values only go through bound parameters, unknown columns, unknown operators and tables not in the catalog are rejected, page size limit, read-only session, mapping of PostgreSQL error codes to 400 / 502 / 503, `filters` parameter validation. Uses a fake `pg.Pool` to record the actual SQL |
| `src/lib/server/mining-rule.test.ts` | Mining early signal and minute-level scoring: typical full-load, fluctuating, idle, just-stopped and insufficient-data curves, and the disk and network corroboration needed to enter Review |
| `src/lib/server/request-validation.test.ts` | Time ranges, filter values, sandbox ID, destination addresses and time windows for egress review |

These tests were validated with mutation testing on 2026-12-21: 16 kinds of defects were injected into the source (for example, identifiers not escaped, values concatenated directly into SQL, read-only session disabled, Bearer prefix not anchored, Review not requiring network coverage), and every one of them made the tests fail.

Dependency upgrade limitations: the react, import and jsx-a11y plugins that `eslint-config-next` depends on have not yet declared support for ESLint 10, so ESLint stays on 9.x. The typescript-eslint it includes requires TypeScript `<6.1`, and with 7.x installed `bun lint` fails with "typescript-eslint does not support TS 7.0", so `package.json` locks it to the 6.0 patch line with `~6.0.3` (`bun check` ships its own TypeScript 7.1 and is not affected). After upgrading to TypeScript 6.0.3 and `@types/node` 26 on 2026-12-21, `tsc --noEmit`, `bun lint`, `eslint .`, `bun run build` and the image build all passed.

E2B-related values can be obtained from a deployed environment:

```bash
terraform -chdir=terraform/platform output -raw api_url
terraform -chdir=terraform/platform output -raw admin_token
terraform -chdir=terraform/platform output -raw team_api_key
```

For `POSTGRES_CONNECTION_STRING`, use `PG_CONNECTION` from the root `.env`; the PostgreSQL firewall must allow your machine's egress IP.

ClickHouse is reached from your machine through port-forward:

```bash
kubectl -n e2b port-forward svc/clickhouse 8123   # keep running in another terminal
# .env.local: CLICKHOUSE_URL=http://127.0.0.1:8123, CLICKHOUSE_USER=dashboard
terraform -chdir=terraform/platform output -raw clickhouse_dashboard_password
```

### Code structure

```
dashboard/
  Dockerfile, .dockerignore    image build (used by terraform/dashboard)
  src/proxy.ts                 token validation for /api/*
  src/lib/types/               data types shared by frontend and backend, split by domain (e2b, sandbox, abuse, observability, database, azure; fields taken from upstream openapi)
  src/lib/abuse-rules.ts       all thresholds for the mining and egress scan rules, shared by server queries, scoring and UI descriptions
  src/lib/server/              server only: config (environment variables), auth, http (unified error handling, parameter validation), e2b, azure, db (PostgreSQL read-only queries), clickhouse
  src/lib/server/host-counters.ts  unified differencing rules for host cumulative counters (disk, network); disk-io and network-io build on it
  src/lib/server/mining-*.ts   mining early signal (mining-rule), minute-level scoring (mining-score), aggregated into miningAssessment (mining-assessment)
  src/lib/server/egress-review.ts  egress audit review and scanAssessment
  src/lib/server/ttl-cache.ts  short-lived in-process cache (node sandbox lists, template aliases)
  src/lib/db.ts                shared by frontend and backend: Database page links (tableHref), filter operators
  src/lib/server/range.ts      time range parameter (1h…30d) → start / end (Unix seconds)
  src/lib/examples.ts          curl / CLI / SDK examples for the Quickstart page (pure functions)
  src/lib/azure-icons.ts       Azure resource type → official icon and display name
  src/lib/client/              browser only: token (localStorage), api (fetch with token + SWR), highlight (Shiki syntax highlighting)
  src/app/api/**/route.ts      BFF endpoints; each file only handles parameters and calls lib/server
  src/app/login/               login page
  src/app/(console)/           pages that require login (shared sidebar layout and AuthGate)
  src/components/              common page components (page-header, status-badge, stat-card, query-state, confirm-dialog, code-block, time-series-chart (time-series chart + table view), range-picker, sandbox-logs, abuse-ui (alert badges)…)
  src/components/observability/  Observability tabs, shared obs-ui (filtering and data fetching), obs-charts (charts), obs-units (unit formatting)
  src/components/database/     Database page: table list (database-view), table browser (table-browser)
  src/components/ui/           components generated by shadcn (add with bunx shadcn@latest add <name>)
  src/**/*.test.ts             unit tests (bun test), next to the modules under test
  test/setup.ts                test preload: mocks server-only (referenced by bunfig.toml)
  public/azure-icons/          official Azure service icons (SVG)
```

### Azure icons

The SVGs in `public/azure-icons/` come from Microsoft's official [Azure Architecture Icons](https://learn.microsoft.com/azure/architecture/icons/) (`Azure_Public_Service_Icons_V25.zip`), picked one by one by resource type and renamed to kebab-case file names, with the content unmodified. The mapping from resource type (such as `Microsoft.App/containerApps`) to icon file is in `src/lib/azure-icons.ts`; types without a matching icon show a generic icon. The console's own logo and favicon are simple graphics of this project (`public/logo.svg` and `src/app/icon.svg`, component `src/components/app-logo.tsx`) and do not use Microsoft product icons. When a new type appears in the resource group, find the corresponding SVG in the icon pack, copy it in, and add a line to `ICONS` (and `LABELS` if needed). Use of the icons must comply with Microsoft's terms of use in the icon pack (only for representing the corresponding Azure services in architecture diagrams, documentation and similar, without modification or use as the identity of your own product).

Adding a new page usually only requires:

1. Adding the upstream call in `src/lib/server/`;
2. Adding a route in `src/app/api/` (wrapped with `handle()`, which handles errors and dynamic rendering automatically);
3. Adding a page in `src/app/(console)/` that fetches data with `useApi()`;
4. Adding an entry to `NAV` in `src/components/app-sidebar.tsx`.

## Security notes

- The dashboard holds the E2B **admin token** (which can change node state) and the **team API key** (which can kill and pause the team's sandboxes). DASHBOARD_TOKEN is equivalent to these permissions, so keep it safe; also setting `DASHBOARD_ALLOWED_IP_RANGES` is recommended.
- To rotate the token: set `DASHBOARD_TOKEN` to a new value in `.env`, then run `scripts/deploy.sh dashboard`. Logged-in browsers get a 401 on their next request and return to the login page.
- The token is stored in the browser's localStorage; on a shared computer, click "Sign out" when you are done.
- The managed identity has only the Reader role on the resource group, so the Azure resources page is read-only.
- The Database page uses the account in `PG_CONNECTION` (usually E2B's database administrator account). Although the session is forced to be read-only, it **can see the data of all tables** (credential and hash columns are redacted, see [Database page](#database-page)), including user emails, sandbox metadata and so on. Redaction matches on column names and key names and is not guaranteed to cover all sensitive content. If you need to tighten this, create a read-only account (granted `SELECT` only on the required schemas/tables) and pass its connection string separately in `terraform/dashboard`; tables without SELECT permission do not appear in the list.
- After rotating the E2B admin token or team API key (see [Operations](operations.md#secret-rotation)), run `scripts/deploy.sh dashboard` again to update the secrets.

## Cost

| Resource | Monthly cost (USD, approximate) |
|---|---|
| Container Apps (Consumption, 0.25 vCPU / 0.5 GiB, assuming 30 active hours per month, free grants not deducted) | About 0.81 on demand; about 6.48 in total when always on with another 700 idle hours, see [cost basis](cost.md#azure-usage-cost-estimate) |
| Container Registry Basic | ~5 |
| Log Analytics | Depends on log volume, usually < 1 |

## Troubleshooting

| Symptom | What to check |
|---|---|
| `scripts/deploy.sh dashboard` reports `Unsupported attribute ... admin_token` | platform was deployed by an old version and has no `admin_token` output: run `scripts/deploy.sh platform` first |
| `az acr build` fails | Check the build log in the output; reproduce locally with `cd dashboard && bun install && bun run build` |
| Container App never becomes ready / image pull fails | `az containerapp logs show -g <RG> -n <NAME_PREFIX>-dashboard --type system`; on first deployment the AcrPull grant may not have taken effect yet, so re-run `scripts/deploy.sh dashboard` later |
| Page shows `E2B API: ...` or 502 | `az containerapp logs show -g <RG> -n <NAME_PREFIX>-dashboard`; confirm that `terraform -chdir=terraform/platform output api_url` is reachable from the public internet |
| Database page reports `PostgreSQL: ... timeout`, `ECONNREFUSED` or 502 | The PostgreSQL firewall does not allow the dashboard's egress IP: see "Network" in [Database page](#database-page) |
| Database page shows `POSTGRES_CONNECTION_STRING not configured` | `PG_CONNECTION` in `.env` is empty, or the deployment did not go through `scripts/deploy.sh` (`TF_VAR_postgres_connection_string` not set) |
| Observability tabs other than Overview say not configured | `CLICKHOUSE_URL` is empty: platform was deployed by an old version (no `clickhouse_url` output); run `scripts/deploy.sh platform` first, then deploy the dashboard |
| Observability reports `ClickHouse: ... timeout` or `ECONNREFUSED` | `kubectl -n e2b get svc clickhouse-internal` should show an EXTERNAL-IP (equal to the address in `clickhouse_url`); the Container Apps environment should be in the `snet-dashboard` subnet (`az containerapp env show ... --query properties.vnetConfiguration`) |
| Observability reports `ClickHouse: ... Authentication failed` | The ClickHouse Pod has not loaded the new user configuration: `kubectl -n e2b rollout restart statefulset/clickhouse` |
| Services tab is empty | Check `kubectl -n e2b logs deploy/otel-collector` for errors from the `clickhouse/otel` exporter; service metrics are reported about once a minute, so wait a few minutes right after deployment |
| Azure resources page reports 403 | Right after deployment the Reader role may still be taking effect (a few minutes) |
| Login always says `Invalid token` | Use the named `dashboard_token` output in a private terminal. After editing `.env`, run `scripts/deploy.sh dashboard` and check that the new revision is ready. |
