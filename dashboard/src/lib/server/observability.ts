import "server-only";
import { chQuery, chQueryOptional, clickhouseEnabled } from "./clickhouse";
import { templateAliases } from "./e2b";
import { badRequest } from "./http";
import { parseRange } from "./range";
import type {
  Bucket,
  Count,
  MetricRange,
  ObsHost,
  ObsLifecycle,
  ObsLogs,
  ObsNetwork,
  ObsOptions,
  ObsSandboxes,
  ObsStorage,
} from "@/lib/types";

// Observability queries over the E2B ClickHouse tables (database default, written by the orchestrators, the API and
// the OTel collector). Every query is a read-only SELECT with typed parameters; filters equal to '' mean "all".

/** Bucket width per range: about 60–180 buckets per chart. */
const STEP: Record<MetricRange, number> = { "1h": 60, "6h": 300, "24h": 900, "7d": 3600, "30d": 14400 };

export type Window = { range: MetricRange; start: number; end: number; step: number };

export function timeWindow(search: URLSearchParams): Window {
  const { range, start, end } = parseRange(search.get("range"));
  const step = STEP[range];
  return { range, start: Math.floor(start / step) * step, end, step };
}

/** A filter value from the query string: identifiers only (IDs, names, levels), '' when absent. */
export function filter(search: URLSearchParams, name: string): string {
  const v = search.get(name)?.trim() ?? "";
  if (v.length > 200 || /[\u0000-\u001f]/.test(v)) throw badRequest(`invalid ${name}`);
  return v;
}

/** SQL condition: col within the window [start, end] (end inclusive to the second). Also used by otel.ts. */
export const inWindow = (col = "timestamp") =>
  `${col} >= toDateTime({start:UInt32}) AND ${col} < toDateTime({end:UInt32}) + 1`;
/** SQL expression: start of the window bucket (unix seconds) that col falls in. Also used by otel.ts. */
export const bucketOf = (col = "timestamp") => `intDiv(toUnixTimestamp(${col}), {step:UInt32}) * {step:UInt32}`;

/**
 * Emits one point per bucket of the window so every chart shares the same x grid.
 * - "zero": counts (events, log lines, verdicts, deliveries). No row means nothing happened, so the value is 0.
 * - "gap": gauges (resource samples). No row, or a null from nullIf, means nothing was measured; the key is left
 *   out so the chart draws a gap and the tooltip shows "—" instead of a fake zero.
 */
function fill(w: Window, rows: Bucket[], keys: string[], missing: "zero" | "gap"): Bucket[] {
  const byT = new Map(rows.map((r) => [r.t, r]));
  const out: Bucket[] = [];
  for (let t = w.start; t <= w.end; t += w.step) {
    const r = byT.get(t);
    const p: Bucket = { t };
    for (const k of keys) {
      const v = r?.[k] ?? (missing === "zero" ? 0 : undefined);
      if (v !== undefined) p[k] = v;
    }
    out.push(p);
  }
  return out;
}

/** Pivots long rows (t, key, value) into one bucket per t. */
function pivot(rows: { t: number; k: string; v: number }[]): { keys: string[]; buckets: Bucket[] } {
  const keys = [...new Set(rows.map((r) => r.k))];
  const byT = new Map<number, Bucket>();
  for (const r of rows) {
    const b = byT.get(r.t) ?? ({ t: r.t } as Bucket);
    b[r.k] = r.v;
    byT.set(r.t, b);
  }
  return { keys, buckets: [...byT.values()] };
}

/** Sandbox IDs of one template (sandbox_metrics_gauge has no template column), or undefined for "all". */
async function sandboxesOfTemplate(template: string): Promise<string[] | undefined> {
  if (!template) return undefined;
  const rows = await chQuery<{ id: string }>(
    "SELECT DISTINCT sandbox_id AS id FROM default.sandbox_events WHERE sandbox_template_id = {template:String} LIMIT 10000",
    { template },
  );
  return rows.map((r) => r.id);
}

// ---- Filter options ----

export async function options(w: Window): Promise<ObsOptions> {
  if (!clickhouseEnabled()) return { enabled: false, templates: [], sandboxes: [], services: [], hosts: [], logServices: [] };
  const p = { ...w };
  const [templates, sandboxes, resources, logServices, aliases] = await Promise.all([
    chQuery<{ key: string; value: number }>(
      `SELECT sandbox_template_id AS key, uniq(sandbox_id) AS value FROM default.sandbox_events
       WHERE ${inWindow()} AND sandbox_template_id != '' GROUP BY key ORDER BY value DESC LIMIT 200`,
      p,
    ),
    chQuery<{ id: string }>(
      `SELECT sandbox_id AS id FROM default.sandbox_metrics_gauge WHERE ${inWindow()}
       GROUP BY id ORDER BY max(timestamp) DESC LIMIT 500`,
      p,
    ),
    chQueryOptional<{ service: string; host: string }>(
      `SELECT DISTINCT ServiceName AS service, ResourceAttributes['host.name'] AS host
       FROM otel.otel_metrics_gauge WHERE ${inWindow("TimeUnix")}
       UNION DISTINCT
       SELECT DISTINCT ServiceName, ResourceAttributes['host.name'] FROM otel.otel_metrics_sum WHERE ${inWindow("TimeUnix")}`,
      p,
    ),
    chQuery<{ s: string }>(`SELECT DISTINCT service AS s FROM default.sandbox_logs WHERE ${inWindow()} ORDER BY s`, p),
    templateAliases(),
  ]);
  return {
    enabled: true,
    templates: templates.map((t) => ({ ...t, label: aliases.get(t.key) })),
    sandboxes: sandboxes.map((r) => r.id),
    services: [...new Set(resources.map((r) => r.service).filter(Boolean))].sort(),
    hosts: [...new Set(resources.map((r) => r.host).filter(Boolean))].sort(),
    logServices: logServices.map((r) => r.s),
  };
}

// ---- Sandbox resource gauges (e2b.sandbox.*, sampled by envd / the orchestrator) ----

export async function sandboxes(w: Window, template: string, sandbox: string): Promise<ObsSandboxes> {
  const ids = await sandboxesOfTemplate(template);
  const p = { ...w, sandbox, ids: ids ?? [], all: ids ? 0 : 1 };
  const where = `${inWindow()} AND ({sandbox:String} = '' OR sandbox_id = {sandbox:String})
    AND ({all:UInt8} = 1 OR sandbox_id IN {ids:Array(String)})`;
  const [rows, top, count, events] = await Promise.all([
    chQuery<{ t: number; m: string; avg: number; max: number; sum: number }>(
      `SELECT b AS t, metric_name AS m, avg(v) AS avg, max(v) AS max, sum(v) AS sum FROM (
         SELECT ${bucketOf()} AS b, sandbox_id, metric_name, avg(value) AS v
         FROM default.sandbox_metrics_gauge WHERE ${where} GROUP BY b, sandbox_id, metric_name
       ) GROUP BY t, m ORDER BY t`,
      p,
    ),
    chQuery<ObsSandboxes["top"][number]>(
      `SELECT sandbox_id AS sandboxID, '' AS templateID,
         countIf(metric_name = 'e2b.sandbox.cpu.used') AS samples,
         avgIf(value, metric_name = 'e2b.sandbox.cpu.used') AS cpuAvg,
         maxIf(value, metric_name = 'e2b.sandbox.cpu.used') AS cpuMax,
         maxIf(value, metric_name = 'e2b.sandbox.cpu.total') AS cpuCount,
         maxIf(value, metric_name = 'e2b.sandbox.ram.used') AS ramMax,
         maxIf(value, metric_name = 'e2b.sandbox.ram.total') AS ramTotal,
         maxIf(value, metric_name = 'e2b.sandbox.disk.used') AS diskMax,
         maxIf(value, metric_name = 'e2b.sandbox.disk.total') AS diskTotal,
         toUnixTimestamp(max(timestamp)) AS lastSeen
       FROM default.sandbox_metrics_gauge WHERE ${where}
       GROUP BY sandbox_id ORDER BY lastSeen DESC LIMIT 100`,
      p,
    ),
    chQuery<{ n: number }>(`SELECT uniq(sandbox_id) AS n FROM default.sandbox_metrics_gauge WHERE ${where}`, p),
    chQuery<{ id: string; tpl: string }>(
      `SELECT sandbox_id AS id, any(sandbox_template_id) AS tpl FROM default.sandbox_events
       WHERE ${inWindow()} GROUP BY id LIMIT 10000`,
      p,
    ),
  ]);
  const tpl = new Map(events.map((e) => [e.id, e.tpl]));
  const metrics = [...new Set(rows.map((r) => r.m))].sort();
  const long = rows.flatMap((r) => [
    { t: r.t, k: `${r.m}|avg`, v: r.avg },
    { t: r.t, k: `${r.m}|max`, v: r.max },
    { t: r.t, k: `${r.m}|sum`, v: r.sum },
  ]);
  const { keys, buckets } = pivot(long);
  // Gauges: a bucket without samples is a gap, not a zero.
  return {
    ...w,
    metrics,
    series: fill(w, buckets, keys, "gap"),
    sandboxCount: count[0]?.n ?? 0,
    top: top.map((s) => ({ ...s, templateID: tpl.get(s.sandboxID) ?? "" })),
  };
}

// ---- Lifecycle events (sandbox_events, written by the API / orchestrator) ----

const EXEC_EDGES_MS = [1_000, 5_000, 10_000, 30_000, 60_000, 300_000, 900_000, 1_800_000, 3_600_000, 21_600_000];
const EXEC_LABELS = ["< 1s", "1–5s", "5–10s", "10–30s", "30s–1m", "1–5m", "5–15m", "15–30m", "30m–1h", "1–6h", "≥ 6h"];

export async function lifecycle(w: Window, template: string, sandbox: string): Promise<ObsLifecycle> {
  const p = { ...w, template, sandbox };
  const where = `${inWindow()} AND ({template:String} = '' OR sandbox_template_id = {template:String})
    AND ({sandbox:String} = '' OR sandbox_id = {sandbox:String})`;
  const data = "ifNull(event_data, '')";
  const exec = `JSONExtractInt(${data}, 'execution', 'execution_time')`;
  const ended = "type IN ('sandbox.lifecycle.killed', 'sandbox.lifecycle.paused')";
  const [rows, reasons, modes, byTemplate, shapes, stats, hist, recent, aliases] = await Promise.all([
    chQuery<{ t: number; k: string; v: number }>(
      `SELECT ${bucketOf()} AS t, toString(type) AS k, count() AS v FROM default.sandbox_events WHERE ${where} GROUP BY t, k ORDER BY t`,
      p,
    ),
    chQuery<Count>(
      `SELECT if(r = '', 'unknown', r) AS key, count() AS value FROM (
         SELECT JSONExtractString(${data}, 'kill_reason') AS r FROM default.sandbox_events
         WHERE ${where} AND type = 'sandbox.lifecycle.killed') GROUP BY key ORDER BY value DESC`,
      p,
    ),
    chQuery<Count>(
      `SELECT if(m = '', 'unknown', m) AS key, count() AS value FROM (
         SELECT JSONExtractString(${data}, 'pause_mode') AS m FROM default.sandbox_events
         WHERE ${where} AND type = 'sandbox.lifecycle.paused') GROUP BY key ORDER BY value DESC`,
      p,
    ),
    chQuery<Count>(
      `SELECT sandbox_template_id AS key, count() AS value FROM default.sandbox_events
       WHERE ${where} AND type = 'sandbox.lifecycle.created' GROUP BY key ORDER BY value DESC LIMIT 20`,
      p,
    ),
    chQuery<Count>(
      `SELECT concat(toString(c), ' vCPU · ', toString(m), ' MiB') AS key, count() AS value FROM (
         SELECT JSONExtractInt(${data}, 'execution', 'vcpu_count') AS c, JSONExtractInt(${data}, 'execution', 'memory_mb') AS m
         FROM default.sandbox_events WHERE ${where} AND ${ended}) WHERE c > 0 GROUP BY key ORDER BY value DESC LIMIT 20`,
      p,
    ),
    chQuery<ObsLifecycle["execution"]>(
      `SELECT avg(e) AS avg, quantile(0.5)(e) AS p50, quantile(0.95)(e) AS p95, max(e) AS max, count() AS count FROM (
         SELECT ${exec} AS e FROM default.sandbox_events WHERE ${where} AND ${ended}) WHERE e > 0`,
      p,
    ),
    chQuery<{ bin: number; value: number }>(
      `SELECT arrayFirstIndex(x -> e < x, {edges:Array(UInt64)}) AS bin, count() AS value FROM (
         SELECT ${exec} AS e FROM default.sandbox_events WHERE ${where} AND ${ended}) WHERE e > 0 GROUP BY bin`,
      { ...p, edges: EXEC_EDGES_MS },
    ),
    chQuery<{ t: number; type: string; sandboxID: string; templateID: string; detail: string }>(
      `SELECT toUnixTimestamp(timestamp) AS t, toString(type) AS type, sandbox_id AS sandboxID,
         sandbox_template_id AS templateID, ${data} AS detail
       FROM default.sandbox_events WHERE ${where} ORDER BY timestamp DESC LIMIT 100`,
      p,
    ),
    templateAliases(),
  ]);
  const { keys, buckets } = pivot(rows);
  const order = ["created", "updated", "paused", "resumed", "killed"].map((s) => `sandbox.lifecycle.${s}`);
  const types = [...order.filter((k) => keys.includes(k)), ...keys.filter((k) => !order.includes(k)).sort()];
  const totals = Object.fromEntries(types.map((k) => [k, rows.filter((r) => r.k === k).reduce((a, r) => a + r.v, 0)]));
  const binCount = new Map(hist.map((h) => [h.bin === 0 ? EXEC_LABELS.length : h.bin, h.value]));
  return {
    ...w,
    types,
    series: fill(w, buckets, types, "zero"),
    totals,
    killReasons: reasons,
    pauseModes: modes,
    byTemplate: byTemplate.map((t) => ({ ...t, label: aliases.get(t.key) })),
    shapes,
    execution: stats[0] ?? { avg: 0, p50: 0, p95: 0, max: 0, count: 0 },
    executionHistogram: EXEC_LABELS.map((key, i) => ({ key, value: binCount.get(i + 1) ?? 0 })),
    recent,
  };
}

// ---- Host stats (sandbox_host_stats: Firecracker process and cgroup accounting per sandbox / build VM) ----

export async function host(w: Window, template: string, sandbox: string, type: string): Promise<ObsHost> {
  const p = { ...w, template, sandbox, type };
  const where = `${inWindow()} AND ({template:String} = '' OR sandbox_template_id = {template:String})
    AND ({sandbox:String} = '' OR sandbox_id = {sandbox:String}) AND ({type:String} = '' OR sandbox_type = {type:String})`;
  const [rows, byType, top] = await Promise.all([
    chQuery<Bucket>(
      `SELECT b AS t, sum(cu) AS cpuUser, sum(cs) AS cpuSystem, max(cu + cs) AS cpuMax,
         sum(mem) AS memUsage, sum(peak) AS memPeak, sum(rss) AS fcRss, sum(vms) AS fcVms,
         sum(vcpu) AS vcpuAlloc, sum(memAlloc) AS memAlloc, count() AS sandboxes
       FROM (
         SELECT ${bucketOf()} AS b, sandbox_id,
           sum(delta_cgroup_cpu_user_usec) / nullIf(sum(interval_us), 0) AS cu,
           sum(delta_cgroup_cpu_system_usec) / nullIf(sum(interval_us), 0) AS cs,
           avg(cgroup_memory_usage_bytes) AS mem, max(cgroup_memory_peak_bytes) AS peak,
           avg(firecracker_memory_rss) AS rss, avg(firecracker_memory_vms) AS vms,
           max(sandbox_vcpu_count) AS vcpu, max(sandbox_memory_mb) * 1048576 AS memAlloc
         FROM default.sandbox_host_stats WHERE ${where} GROUP BY b, sandbox_id
       ) GROUP BY t ORDER BY t`,
      p,
    ),
    chQuery<Count>(
      `SELECT toString(sandbox_type) AS key, uniq(sandbox_id) AS value FROM default.sandbox_host_stats
       WHERE ${where} GROUP BY key ORDER BY value DESC`,
      p,
    ),
    chQuery<ObsHost["top"][number]>(
      `SELECT sandbox_id AS sandboxID, toString(any(sandbox_type)) AS type, any(sandbox_template_id) AS templateID,
         max(sandbox_vcpu_count) AS vcpu, max(sandbox_memory_mb) AS memoryMB,
         sum(delta_cgroup_cpu_usage_usec) / nullIf(sum(interval_us), 0) AS cpuAvg,
         max(delta_cgroup_cpu_usage_usec / nullIf(interval_us, 0)) AS cpuMax,
         max(cgroup_memory_peak_bytes) AS memPeak, max(firecracker_memory_rss) AS rssMax, count() AS samples
       FROM default.sandbox_host_stats WHERE ${where}
       GROUP BY sandbox_id ORDER BY max(timestamp) DESC LIMIT 100`,
      p,
    ),
  ]);
  const keys = ["cpuUser", "cpuSystem", "cpuMax", "memUsage", "memPeak", "fcRss", "fcVms", "vcpuAlloc", "memAlloc", "sandboxes"];
  return { ...w, series: fill(w, rows, keys, "gap"), byType, top: top.map((s) => ({ ...s, cpuAvg: s.cpuAvg ?? 0, cpuMax: s.cpuMax ?? 0 })) };
}

// ---- Logs (sandbox_logs: envd, orchestrator, template-manager, API) ----

const LEVELS = ["error", "warn", "info", "debug"];

export async function logs(w: Window, service: string, level: string, sandbox: string): Promise<ObsLogs> {
  const p = { ...w, service, level, sandbox };
  const where = `${inWindow()} AND ({service:String} = '' OR service = {service:String})
    AND ({sandbox:String} = '' OR sandbox_id = {sandbox:String})`;
  const lvl = `({level:String} = '' OR level = {level:String})`;
  const [rows, byService, top] = await Promise.all([
    chQuery<{ t: number; k: string; v: number }>(
      `SELECT ${bucketOf()} AS t, toString(level) AS k, count() AS v FROM default.sandbox_logs WHERE ${where} AND ${lvl} GROUP BY t, k ORDER BY t`,
      p,
    ),
    chQuery<{ service: string; level: string; n: number }>(
      `SELECT toString(service) AS service, toString(level) AS level, count() AS n FROM default.sandbox_logs
       WHERE ${where} AND ${lvl} GROUP BY service, level`,
      p,
    ),
    chQuery<ObsLogs["topMessages"][number]>(
      `SELECT toString(service) AS service, toString(level) AS level, substring(message, 1, 300) AS message,
         count() AS count, toUnixTimestamp(max(timestamp)) AS last
       FROM default.sandbox_logs WHERE ${where} AND ${lvl}
       GROUP BY service, level, message
       ORDER BY indexOf(['error', 'warn', 'info', 'debug'], level) = 0, indexOf(['error', 'warn', 'info', 'debug'], level), count DESC
       LIMIT 100`,
      p,
    ),
  ]);
  const { keys, buckets } = pivot(rows);
  const levels = [...LEVELS.filter((l) => keys.includes(l)), ...keys.filter((k) => !LEVELS.includes(k)).sort()];
  const services = new Map<string, Record<string, number | string>>();
  for (const r of byService) {
    const s = services.get(r.service) ?? { service: r.service, total: 0 };
    s[r.level] = r.n;
    s.total = (s.total as number) + r.n;
    services.set(r.service, s);
  }
  return {
    ...w,
    levels,
    series: fill(w, buckets, levels, "zero"),
    total: rows.reduce((a, r) => a + r.v, 0),
    byService: [...services.values()].sort((a, b) => (b.total as number) - (a.total as number)) as ObsLogs["byService"],
    topMessages: top,
  };
}

// ---- Network: sandbox egress (firewall decisions) and webhook deliveries ----

export async function network(w: Window, template: string, sandbox: string): Promise<ObsNetwork> {
  const p = { ...w, template, sandbox };
  const eg = `${inWindow("last_seen")} AND ({template:String} = '' OR sandbox_template_id = {template:String})
    AND ({sandbox:String} = '' OR sandbox_id = {sandbox:String})`;
  const wh = `${inWindow()} AND ({sandbox:String} = '' OR sandbox_id = {sandbox:String})`;
  const [egress, dest, proto, hooks, latency, events, errors] = await Promise.all([
    chQuery<{ t: number; k: string; v: number }>(
      `SELECT ${bucketOf("last_seen")} AS t, toString(decision) AS k, sum(connections) AS v FROM default.sandbox_egress
       WHERE ${eg} GROUP BY t, k ORDER BY t`,
      p,
    ),
    chQuery<ObsNetwork["topDestinations"][number]>(
      `SELECT if(ifNull(server_name, '') = '', destination_ip, server_name) AS destination, destination_port AS port,
         toString(protocol) AS protocol, toString(decision) AS decision, sum(connections) AS connections, uniq(sandbox_id) AS sandboxes
       FROM default.sandbox_egress WHERE ${eg}
       GROUP BY destination, port, protocol, decision ORDER BY connections DESC LIMIT 50`,
      p,
    ),
    chQuery<Count>(
      `SELECT toString(protocol) AS key, sum(connections) AS value FROM default.sandbox_egress WHERE ${eg} GROUP BY key ORDER BY value DESC`,
      p,
    ),
    chQuery<{ t: number; k: string; v: number }>(
      `SELECT ${bucketOf()} AS t, toString(delivery_status) AS k, count() AS v FROM default.webhook_deliveries WHERE ${wh} GROUP BY t, k ORDER BY t`,
      p,
    ),
    chQuery<Bucket>(
      `SELECT ${bucketOf()} AS t, quantile(0.5)(duration_ms) AS p50, quantile(0.95)(duration_ms) AS p95, max(duration_ms) AS max
       FROM default.webhook_deliveries WHERE ${wh} GROUP BY t ORDER BY t`,
      p,
    ),
    chQuery<Count>(
      `SELECT toString(event_type) AS key, count() AS value FROM default.webhook_deliveries WHERE ${wh} GROUP BY key ORDER BY value DESC`,
      p,
    ),
    chQuery<Count>(
      `SELECT toString(error_class) AS key, count() AS value FROM default.webhook_deliveries
       WHERE ${wh} AND error_class != '' GROUP BY key ORDER BY value DESC`,
      p,
    ),
  ]);
  const e = pivot(egress);
  const h = pivot(hooks);
  return {
    ...w,
    decisions: e.keys.sort(),
    egressSeries: fill(w, e.buckets, e.keys, "zero"),
    egressTotal: egress.reduce((a, r) => a + r.v, 0),
    topDestinations: dest,
    byProtocol: proto,
    statuses: h.keys.sort(),
    webhookSeries: fill(w, h.buckets, h.keys, "zero"),
    webhookLatency: latency,
    webhookTotal: hooks.reduce((a, r) => a + r.v, 0),
    byEventType: events,
    errorClasses: errors,
  };
}

// ---- Storage (system.parts of the E2B and otel databases) ----

export async function storage(): Promise<ObsStorage> {
  const tables = await chQuery<ObsStorage["tables"][number]>(
    `SELECT database, table, sum(rows) AS rows, sum(bytes_on_disk) AS bytesOnDisk,
       sum(data_uncompressed_bytes) AS uncompressed, count() AS parts,
       toUnixTimestamp(min(min_time)) AS minTime, toUnixTimestamp(max(max_time)) AS maxTime
     FROM system.parts WHERE active AND database IN ('default', 'otel')
     GROUP BY database, table ORDER BY bytesOnDisk DESC`,
  );
  // min_time / max_time are 1970 for tables not partitioned by a date.
  return { tables: tables.map((t) => ({ ...t, minTime: t.minTime || null, maxTime: t.maxTime || null })) };
}
