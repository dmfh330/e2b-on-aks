import "server-only";
import { chQueryOptional } from "./clickhouse";
import { bucketOf, inWindow, type Window } from "./observability";
import type { Bucket, ObsServices, OtelBreakdown, OtelKind, OtelMetric } from "@/lib/types";

// Service metrics of the E2B components (API, client-proxy, orchestrator, template-manager), stored by the OTel
// collector in database otel (tables created by the clickhouse exporter, 7-day TTL).
// Cumulative counters and histograms are turned into per-bucket deltas per series (attributes + resource), with
// counter resets handled, then merged across series. Series are optionally grouped by one attribute for breakdowns.

const B = bucketOf("TimeUnix");
const SCOPE = `${inWindow("TimeUnix")} AND ({service:String} = '' OR ServiceName = {service:String})
  AND ({host:String} = '' OR ResourceAttributes['host.name'] = {host:String})
  AND ({metric:String} = '' OR MetricName = {metric:String})`;
const SID = "sipHash64(Attributes, ResourceAttributes)";
// Group key: one data-point attribute, one resource attribute (host.name, service.name...), or nothing.
const G = `multiIf({rkey:String} != '', ResourceAttributes[{rkey:String}], {akey:String} != '', Attributes[{akey:String}], '')`;
const LAG = "WINDOW w AS (PARTITION BY m, sid ORDER BY b ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)";

type Scope = Window & { service: string; host: string; metric: string; akey: string; rkey: string };

type Meta = {
  name: string;
  kind: OtelKind;
  unit: string;
  description: string;
  monotonic: number;
  temporality: number;
  services: string[];
  seriesCount: number;
};

function catalog(s: Scope) {
  const cols = `MetricName AS name, any(MetricUnit) AS unit, any(MetricDescription) AS description,
    groupUniqArray(toString(ServiceName)) AS services, uniq(Attributes, ResourceAttributes) AS seriesCount`;
  return chQueryOptional<Meta>(
    `SELECT ${cols}, 'gauge' AS kind, 0 AS monotonic, 0 AS temporality FROM otel.otel_metrics_gauge WHERE ${SCOPE} GROUP BY name
     UNION ALL
     SELECT ${cols}, 'sum' AS kind, toUInt8(any(IsMonotonic)) AS monotonic, any(AggregationTemporality) AS temporality
       FROM otel.otel_metrics_sum WHERE ${SCOPE} GROUP BY name
     UNION ALL
     SELECT ${cols}, 'histogram' AS kind, 1 AS monotonic, any(AggregationTemporality) AS temporality
       FROM otel.otel_metrics_histogram WHERE ${SCOPE} GROUP BY name`,
    s,
  );
}

type ValueRow = { m: string; g: string; t: number; sum: number; avg: number; max: number };
type RateRow = { m: string; g: string; t: number; rate: number };
type HistRow = { m: string; g: string; t: number; bounds: number[]; counts: number[]; count: number; total: number };

/** Gauges and up-down counters: per-series average in the bucket, then sum / avg / max across series. */
function values(s: Scope) {
  const inner = (table: string, extra = "") =>
    `SELECT MetricName AS m, ${G} AS g, ${SID} AS sid, ${B} AS b, avg(Value) AS v FROM otel.${table}
     WHERE ${SCOPE} ${extra} GROUP BY m, g, sid, b`;
  return chQueryOptional<ValueRow>(
    `SELECT m, g, b AS t, sum(v) AS sum, avg(v) AS avg, max(v) AS max FROM (
       ${inner("otel_metrics_gauge")} UNION ALL ${inner("otel_metrics_sum", "AND NOT IsMonotonic")}
     ) GROUP BY m, g, t ORDER BY t`,
    s,
  );
}

/** Monotonic counters as a per-second rate: cumulative → delta to the previous bucket of the same series (resets count from 0). */
function rates(s: Scope) {
  return chQueryOptional<RateRow>(
    `SELECT m, g, t, sum(r) AS rate FROM (
       SELECT m, g, b AS t, if(pt = 0 OR tm <= pt, NULL, if(v >= pv, v - pv, v) / (tm - pt)) AS r FROM (
         SELECT m, g, sid, b, v, tm, lagInFrame(v, 1, 0) OVER w AS pv, lagInFrame(tm, 1, 0) OVER w AS pt FROM (
           SELECT MetricName AS m, ${G} AS g, ${SID} AS sid, ${B} AS b, argMax(Value, TimeUnix) AS v, toUInt32(max(TimeUnix)) AS tm
           FROM otel.otel_metrics_sum WHERE ${SCOPE} AND IsMonotonic AND AggregationTemporality = 2 GROUP BY m, g, sid, b)
         ${LAG})
       UNION ALL
       SELECT MetricName AS m, ${G} AS g, ${B} AS t, sum(Value) / {step:UInt32} AS r
       FROM otel.otel_metrics_sum WHERE ${SCOPE} AND IsMonotonic AND AggregationTemporality = 1 GROUP BY m, g, t
     ) WHERE r IS NOT NULL GROUP BY m, g, t ORDER BY t`,
    s,
  );
}

/** Histograms: bucket-count deltas per series (cumulative or delta temporality), merged across series per bounds. */
function histograms(s: Scope) {
  return chQueryOptional<HistRow>(
    `SELECT m, g, t, bounds, sumForEach(dc) AS counts, sum(dn) AS count, sum(ds) AS total FROM (
       SELECT m, g, b AS t, bounds,
         if(reset, CAST(c AS Array(Int64)), arrayMap((x, y) -> toInt64(x) - toInt64(y), c, pc)) AS dc, if(reset, toInt64(n), toInt64(n) - toInt64(pn)) AS dn, if(reset, sm, sm - ps) AS ds
       FROM (
         SELECT m, g, sid, b, bounds, c, n, sm, temporality,
           lagInFrame(c, 1, CAST([] AS Array(UInt64))) OVER w AS pc, lagInFrame(n, 1, 0) OVER w AS pn, lagInFrame(sm, 1, 0) OVER w AS ps,
           lagInFrame(b, 1, 0) OVER w AS pb,
           temporality = 1 OR n < pn OR length(pc) != length(c) AS reset
         FROM (
           SELECT MetricName AS m, ${G} AS g, ${SID} AS sid, ${B} AS b, any(AggregationTemporality) AS temporality,
             any(ExplicitBounds) AS bounds,
             if(temporality = 1, sumForEach(BucketCounts), argMax(BucketCounts, TimeUnix)) AS c,
             if(temporality = 1, sum(Count), argMax(Count, TimeUnix)) AS n,
             if(temporality = 1, sum(Sum), argMax(Sum, TimeUnix)) AS sm
           FROM otel.otel_metrics_histogram WHERE ${SCOPE} GROUP BY m, g, sid, b)
         ${LAG})
       WHERE temporality = 1 OR pb != 0
     ) GROUP BY m, g, t, bounds ORDER BY t`,
    s,
  );
}

/** Quantile from explicit-bucket counts, linear within the bucket (the open last bucket reports its lower bound). */
function quantile(bounds: number[], counts: number[], q: number): number {
  const total = counts.reduce((a, c) => a + c, 0);
  if (!total) return 0;
  const rank = q * total;
  let seen = 0;
  for (let i = 0; i < counts.length; i++) {
    if (seen + counts[i] >= rank && counts[i] > 0) {
      const lo = i === 0 ? Math.min(0, bounds[0] ?? 0) : bounds[i - 1];
      const hi = i < bounds.length ? bounds[i] : bounds[bounds.length - 1] ?? lo;
      return lo + (hi - lo) * ((rank - seen) / counts[i]);
    }
    seen += counts[i];
  }
  return bounds[bounds.length - 1] ?? 0;
}

type Hist = { bounds: number[]; counts: number[]; count: number; total: number };

function mergeHist(a: Hist | undefined, r: Hist): Hist {
  if (!a) return { bounds: r.bounds, counts: [...r.counts], count: r.count, total: r.total };
  // Different bounds for the same metric are rare (a deploy changing buckets): keep the larger population's bounds.
  if (a.bounds.length !== r.bounds.length) return a.count >= r.count ? a : mergeHist(undefined, r);
  return { bounds: a.bounds, counts: a.counts.map((c, i) => c + (r.counts[i] ?? 0)), count: a.count + r.count, total: a.total + r.total };
}

function histPoint(t: number, h: Hist, step: number): Bucket {
  return {
    t,
    p50: quantile(h.bounds, h.counts, 0.5),
    p95: quantile(h.bounds, h.counts, 0.95),
    p99: quantile(h.bounds, h.counts, 0.99),
    avg: h.count ? h.total / h.count : 0,
    rate: h.count / step,
  };
}

function scope(w: Window, p: { service: string; host: string; metric?: string; akey?: string; rkey?: string }): Scope {
  return { ...w, metric: "", akey: "", rkey: "", ...p };
}

/** Every service metric with its aggregate series (no grouping). */
export async function services(w: Window, service: string, host: string): Promise<ObsServices> {
  const s = scope(w, { service, host });
  const [meta, vals, rts, hists] = await Promise.all([catalog(s), values(s), rates(s), histograms(s)]);
  const points = new Map<string, Map<number, Bucket>>();
  const at = (m: string, t: number) => {
    const byT = points.get(m) ?? new Map<number, Bucket>();
    points.set(m, byT);
    const b = byT.get(t) ?? ({ t } as Bucket);
    byT.set(t, b);
    return b;
  };
  for (const r of vals) Object.assign(at(r.m, r.t), { sum: r.sum, avg: r.avg, max: r.max });
  for (const r of rts) at(r.m, r.t).rate = r.rate;
  const merged = new Map<string, Map<number, Hist>>();
  for (const r of hists) {
    const byT = merged.get(r.m) ?? new Map<number, Hist>();
    merged.set(r.m, byT);
    byT.set(r.t, mergeHist(byT.get(r.t), r));
  }
  for (const [m, byT] of merged) for (const [t, h] of byT) Object.assign(at(m, t), histPoint(t, h, w.step));

  // A metric can appear in two tables (e.g. a gauge renamed to an up-down counter between versions): keep one entry.
  const seen = new Set<string>();
  const metrics: OtelMetric[] = [];
  for (const m of meta.sort((a, b) => a.name.localeCompare(b.name))) {
    if (seen.has(m.name)) continue;
    seen.add(m.name);
    const pts = [...(points.get(m.name)?.values() ?? [])].sort((a, b) => a.t - b.t);
    const key = m.kind === "histogram" ? "p95" : m.kind === "sum" && m.monotonic ? "rate" : "sum";
    const lastPoint = [...pts].reverse().find((p) => p[key] !== undefined);
    metrics.push({
      name: m.name,
      kind: m.kind,
      unit: m.unit,
      description: m.description,
      monotonic: !!m.monotonic,
      services: m.services.sort(),
      seriesCount: m.seriesCount,
      points: pts,
      last: lastPoint?.[key] ?? null,
    });
  }
  return { ...w, metrics };
}

/** "attr:k.v" → ["attr", "k.v"] (split at the first colon only). */
const splitKey = (k: string): [string, string] => {
  const i = k.indexOf(":");
  return i < 0 ? [k, ""] : [k.slice(0, i), k.slice(i + 1)];
};

const MAX_GROUPS = 7;

/** One metric split by an attribute: data-point attribute `akey` or resource attribute `rkey`. */
export async function breakdown(
  w: Window,
  p: { service: string; host: string; metric: string; by: string; stat: string },
): Promise<OtelBreakdown> {
  const base = scope(w, { service: p.service, host: p.host, metric: p.metric });
  const [meta, keys] = await Promise.all([
    catalog(base),
    chQueryOptional<{ k: string; r: number }>(
      `SELECT DISTINCT arrayJoin(mapKeys(Attributes)) AS k, 0 AS r FROM (
         SELECT Attributes FROM otel.otel_metrics_gauge WHERE ${SCOPE} UNION ALL SELECT Attributes FROM otel.otel_metrics_sum WHERE ${SCOPE}
         UNION ALL SELECT Attributes FROM otel.otel_metrics_histogram WHERE ${SCOPE})`,
      base,
    ),
  ]);
  const m = meta[0];
  const attrKeys = keys.map((k) => `attr:${k.k}`).sort();
  const allKeys = ["resource:host.name", "resource:service.name", ...attrKeys];
  const by = allKeys.includes(p.by) ? p.by : attrKeys[0] ?? "resource:host.name";
  if (!m) return { ...w, name: p.metric, kind: "gauge", unit: "", keys: allKeys, by, groups: [], series: [] };

  const [kind, key] = splitKey(by);
  const s = scope(w, { service: p.service, host: p.host, metric: p.metric, [kind === "resource" ? "rkey" : "akey"]: key });
  const groups = new Map<string, Map<number, number | Hist>>();
  const put = (g: string, t: number, v: number) => {
    const byT = groups.get(g) ?? new Map();
    groups.set(g, byT);
    byT.set(t, v);
  };
  if (m.kind === "histogram") {
    for (const r of await histograms(s)) {
      const byT = groups.get(r.g) ?? new Map();
      groups.set(r.g, byT);
      byT.set(r.t, mergeHist(byT.get(r.t) as Hist | undefined, r));
    }
  } else if (m.kind === "sum" && m.monotonic) {
    for (const r of await rates(s)) put(r.g, r.t, r.rate);
  } else {
    const stat = (["sum", "avg", "max"].includes(p.stat) ? p.stat : "sum") as "sum" | "avg" | "max";
    for (const r of await values(s)) put(r.g, r.t, r[stat]);
  }

  // Rank groups by their total (histograms by observation count) and fold everything past the top 7 into "Other".
  const weight = (byT: Map<number, number | Hist>) =>
    [...byT.values()].reduce<number>((a, v) => a + Math.abs(typeof v === "number" ? v : v.count), 0);
  const ranked = [...groups.entries()].sort((a, b) => weight(b[1]) - weight(a[1]));
  const label = (g: string) => (g === "" ? "(none)" : g);
  const kept = ranked.slice(0, MAX_GROUPS).map(([g]) => label(g));
  const folded = new Map<number, number | Hist>();
  for (const [, byT] of ranked.slice(MAX_GROUPS)) {
    for (const [t, v] of byT) {
      const prev = folded.get(t);
      folded.set(
        t,
        typeof v === "number"
          ? (typeof prev === "number" ? prev : 0) + v
          : mergeHist(prev as Hist | undefined, v),
      );
    }
  }
  const final: [string, Map<number, number | Hist>][] = ranked.slice(0, MAX_GROUPS).map(([g, v]) => [label(g), v]);
  if (folded.size) final.push(["Other", folded]);

  const histStat = (["p50", "p95", "p99", "avg", "rate"].includes(p.stat) ? p.stat : "p95") as string;
  const byT = new Map<number, Bucket>();
  for (const [g, series] of final) {
    for (const [t, v] of series) {
      const b = byT.get(t) ?? ({ t } as Bucket);
      byT.set(t, b);
      b[g] = typeof v === "number" ? v : histPoint(t, v, w.step)[histStat];
    }
  }
  return {
    ...w,
    name: m.name,
    kind: m.kind,
    unit: m.unit,
    keys: allKeys,
    by,
    groups: [...kept, ...(folded.size ? ["Other"] : [])],
    series: [...byT.values()].sort((a, b) => a.t - b.t),
  };
}
