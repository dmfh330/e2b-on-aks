import "server-only";
import { chQueryOptional } from "./clickhouse";

// Host-side cumulative counters pushed every 5 seconds by the sandbox-node-collector DaemonSet into
// otel.otel_metrics_sum: disk bytes and operations (direction read / write) and network bytes (rx / tx) per
// Firecracker process. Every reader turns them into deltas with one semantics:
//  - A series is one (sandbox_id, execution_id, metric, direction); a resume starts a new process and a new series.
//  - The first sample of a series has no predecessor and is dropped: a counter can start nonzero (network slots are
//    reused), so its value is not activity of this sandbox.
//  - Each later sample yields the delta since the previous sample of its series, provided the two are at most
//    COUNTER_LOOKBACK_SECONDS apart. A longer gap is missing data, not activity, and yields nothing.
//  - A decrease is a counter reset: the delta is the new value, i.e. what was counted since the reset.
//  - Samples are read from COUNTER_LOOKBACK_SECONDS before the window, so the window's first sample has a predecessor.

export const DISK_BYTES_METRIC = "sandbox.host.disk.io";
export const DISK_OPS_METRIC = "sandbox.host.disk.operations";
export const NETWORK_BYTES_METRIC = "sandbox.host.network.io";
export const HOST_COLLECTOR_SCOPE = "ServiceName = 'sandbox-node-collector'";

/** Longest interval between two samples that is diffed, and how far before a window samples are read. */
export const COUNTER_LOOKBACK_SECONDS = 8;
/** Retained lifetime lookups: the otel TTL is 7 days, plus a day for TTL merges that have not run yet. */
const LIFETIME_DAYS = 8;
/** Keep 5-second resolution for an hour and use wider buckets for longer windows. */
const STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400];
const MAX_BUCKETS = 720;

/**
 * One row per counter interval in [start, end): id, metric, direction, ts (end of the interval, unix seconds),
 * seconds (its length) and delta. Parameters: ids Array(String), metrics Array(String), start and end UInt32.
 */
export const COUNTER_INTERVALS = `
  SELECT id, metric, direction, ts, ts - prev_time AS seconds,
    if(value >= prev_value, value - prev_value, value) AS delta
  FROM (
    SELECT id, metric, direction, ts, value,
      lagInFrame(ts, 1, 0) OVER w AS prev_time,
      lagInFrame(value, 1, 0) OVER w AS prev_value
    FROM (
      SELECT Attributes['sandbox_id'] AS id, Attributes['execution_id'] AS execution,
        MetricName AS metric, Attributes['direction'] AS direction,
        toFloat64(TimeUnix) AS ts, max(Value) AS value
      FROM otel.otel_metrics_sum
      WHERE ${HOST_COLLECTOR_SCOPE} AND MetricName IN {metrics:Array(String)}
        AND Attributes['sandbox_id'] IN {ids:Array(String)}
        AND TimeUnix >= toDateTime({start:UInt32}) - ${COUNTER_LOOKBACK_SECONDS} AND TimeUnix < toDateTime({end:UInt32})
      GROUP BY id, execution, metric, direction, ts
    )
    WINDOW w AS (PARTITION BY id, execution, metric, direction ORDER BY ts ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
  )
  WHERE ts >= {start:UInt32} AND prev_time > 0 AND ts - prev_time <= ${COUNTER_LOOKBACK_SECONDS}`;

/** Unix-second bucket of an interval's end for the given step parameter. */
export const COUNTER_BUCKET = "intDiv(toUInt32(ts), {step:UInt32}) * {step:UInt32}";

/** First and last sample time (inclusive) of a sandbox's counters within the retained lifetime, if any. */
export async function counterLifetime(id: string, metrics: string[]): Promise<{ start: number; end: number } | undefined> {
  const [r] = await chQueryOptional<{ first: number; last: number }>(
    `SELECT toUInt32(min(TimeUnix)) AS first, toUInt32(max(TimeUnix)) AS last FROM otel.otel_metrics_sum
     WHERE ${HOST_COLLECTOR_SCOPE} AND MetricName IN {metrics:Array(String)} AND Attributes['sandbox_id'] = {id:String}
       AND TimeUnix >= now() - INTERVAL ${LIFETIME_DAYS} DAY`,
    { id, metrics },
  );
  return r?.last ? { start: r.first, end: r.last } : undefined;
}

/** Bucket width for an inclusive window: the finest step that keeps the chart at most MAX_BUCKETS wide. */
export function counterStep(start: number, end: number): number {
  return STEPS.find((s) => (end - start) / s <= MAX_BUCKETS) ?? STEPS[STEPS.length - 1];
}

/**
 * Every bucket from start (aligned down to step) through end. A bucket without data (a paused sandbox, a collector
 * gap) is a bare { t }: a gap in the chart, not zero I/O. P's other fields must all be optional.
 */
export function counterSeries<P extends { t: number }>(start: number, end: number, step: number, points: Map<number, P>): P[] {
  const series: P[] = [];
  for (let t = Math.floor(start / step) * step; t <= end; t += step) series.push(points.get(t) ?? ({ t } as P));
  return series;
}
