import "server-only";
import { chQueryOptional, clickhouseEnabled } from "./clickhouse";
import {
  COUNTER_BUCKET,
  COUNTER_INTERVALS,
  NETWORK_BYTES_METRIC,
  counterLifetime,
  counterSeries,
  counterStep,
} from "./host-counters";
import type { SandboxNetworkIO } from "@/lib/types";

// Host-side network bytes per sandbox (rx / tx), from the counters described in host-counters.ts.
// Rates are delta / covered seconds per bucket.

const METRICS = [NETWORK_BYTES_METRIC];

/** Traffic of one sandbox in [start, end]; without bounds the whole retained lifetime. */
export async function sandboxNetworkIO(id: string, bounds?: { start: number; end: number }): Promise<SandboxNetworkIO> {
  const enabled = clickhouseEnabled();
  const empty = { enabled, step: 0, points: [], totals: { rxBytes: 0, txBytes: 0 } };
  if (!enabled) return empty;
  const window = bounds ?? (await counterLifetime(id, METRICS));
  if (!window) return empty;
  const { start, end } = window;
  const step = counterStep(start, end);

  const rows = await chQueryOptional<{ t: number; direction: string; bytes: number; seconds: number }>(`
    SELECT ${COUNTER_BUCKET} AS t, direction, sum(delta) AS bytes, sum(seconds) AS seconds
    FROM (${COUNTER_INTERVALS}) WHERE direction IN ('rx', 'tx')
    GROUP BY t, direction ORDER BY t`, { ids: [id], metrics: METRICS, start, end: end + 1, step });
  if (!rows.length) return empty;

  const points = new Map<number, SandboxNetworkIO["points"][number]>();
  const totals = { rxBytes: 0, txBytes: 0 };
  for (const row of rows) {
    if (row.direction !== "rx" && row.direction !== "tx") continue;
    const point = points.get(row.t) ?? { t: row.t };
    point[`${row.direction}Bps`] = row.bytes / row.seconds;
    totals[`${row.direction}Bytes`] += row.bytes;
    points.set(row.t, point);
  }
  return { enabled, step, points: counterSeries(start, end, step, points), totals };
}
