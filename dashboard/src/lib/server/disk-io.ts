import "server-only";
import { chQueryOptional, clickhouseEnabled } from "./clickhouse";
import {
  COUNTER_BUCKET,
  COUNTER_INTERVALS,
  DISK_BYTES_METRIC,
  DISK_OPS_METRIC,
  counterLifetime,
  counterSeries,
  counterStep,
} from "./host-counters";
import type { SandboxDiskIO } from "@/lib/types";

// Host-side disk I/O per sandbox (bytes and operations, read / write), from the counters described in host-counters.ts.
// Rates are delta / covered seconds per bucket.

const METRICS = [DISK_BYTES_METRIC, DISK_OPS_METRIC];

type Row = { m: string; d: string; b: number; dv: number; dt: number };

const empty = (enabled: boolean): SandboxDiskIO => ({
  enabled,
  start: 0,
  end: 0,
  step: 0,
  points: [],
  totals: { readBytes: 0, writeBytes: 0, readOps: 0, writeOps: 0 },
});

/** I/O of one sandbox in [start, end]; without bounds the whole retained lifetime. */
export async function sandboxDiskIO(sid: string, bounds?: { start: number; end: number }): Promise<SandboxDiskIO> {
  if (!clickhouseEnabled()) return empty(false);
  const window = bounds ?? (await counterLifetime(sid, METRICS));
  if (!window) return empty(true);
  const { end } = window;
  const step = counterStep(window.start, end);
  const start = Math.floor(window.start / step) * step;

  const rows = await chQueryOptional<Row>(
    `SELECT metric AS m, direction AS d, ${COUNTER_BUCKET} AS b, sum(delta) AS dv, sum(seconds) AS dt
     FROM (${COUNTER_INTERVALS}) WHERE direction IN ('read', 'write')
     GROUP BY m, d, b ORDER BY b`,
    { ids: [sid], metrics: METRICS, start, end: end + 1, step },
  );

  const byT = new Map<number, SandboxDiskIO["points"][number]>();
  const totals = { readBytes: 0, writeBytes: 0, readOps: 0, writeOps: 0 };
  for (const r of rows) {
    if (r.d !== "read" && r.d !== "write") continue;
    const d = r.d;
    const p = byT.get(r.b) ?? { t: r.b };
    byT.set(r.b, p);
    if (r.dt > 0) p[`${d}${r.m === DISK_BYTES_METRIC ? "Bps" : "Ops"}`] = r.dv / r.dt;
    totals[`${d}${r.m === DISK_BYTES_METRIC ? "Bytes" : "Ops"}`] += r.dv;
  }
  if (!byT.size) return empty(true);
  return { enabled: true, start, end, step, points: counterSeries(start, end, step, byT), totals };
}
