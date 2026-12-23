import "server-only";
import { chQueryOptional } from "./clickhouse";
import { miningScoreConfig } from "@/lib/abuse-rules";
import { COUNTER_INTERVALS, COUNTER_LOOKBACK_SECONDS, DISK_BYTES_METRIC, NETWORK_BYTES_METRIC } from "./host-counters";
import { scoreMining, type MinuteBytes, type MinuteCpu } from "./mining-rule";
import type { MiningScore } from "@/lib/types";

// Reuse a completed minute across list/detail refreshes, including overlapping requests.
let scoredMinute = 0;
const scores = new Map<string, Promise<MiningScore | undefined>>();

export async function miningScores(ids: string[], now: number) {
  const end = Math.floor((now - miningScoreConfig.ingestDelaySeconds) / 60) * 60;
  if (end !== scoredMinute) {
    scoredMinute = end;
    scores.clear();
  }
  const pending = ids.filter((id) => !scores.has(id));
  if (pending.length) {
    const batch = scoreBatch(pending, end);
    for (const id of pending) scores.set(id, batch.then((rows) => rows.get(id)));
  }
  return new Map(await Promise.all(ids.map(async (id) => [id, await scores.get(id)] as const)));
}

async function scoreBatch(ids: string[], end: number) {
  const scores = new Map<string, MiningScore | undefined>();
  const c = miningScoreConfig;
  try {
    const start = end - c.windowMinutes * 60;
    const cpu = await chQueryOptional<MinuteCpu>(`
      SELECT id, intDiv(bucket, 60) * 60 AS t, avg(value) AS cpu
      FROM (
        SELECT sandbox_id AS id, intDiv(toUnixTimestamp(timestamp), ${c.sampleSeconds}) * ${c.sampleSeconds} AS bucket,
          avg(value) AS value
        FROM default.sandbox_metrics_gauge
        WHERE sandbox_id IN {ids:Array(String)} AND metric_name = 'e2b.sandbox.cpu.used'
          AND timestamp >= toDateTime({cpuStart:UInt32}) AND timestamp < toDateTime({end:UInt32})
        GROUP BY id, bucket
      ) GROUP BY id, t HAVING count() >= ${c.minCpuSamplesPerMinute}`,
    { ids, end, cpuStart: end - c.persistenceMinutes * 60 });
    const history = new Map<string, MinuteCpu[]>();
    for (const row of cpu) {
      const points = history.get(row.id) ?? [];
      points.push(row);
      history.set(row.id, points);
    }
    const candidates = ids.filter((id) => (history.get(id) ?? []).filter((row) => row.t >= start).length >= c.minSamples);
    if (!candidates.length) return scores;

    // Apportion intervals that cross a minute boundary and require minCoverageSeconds in both directions. Intervals
    // ending up to COUNTER_LOOKBACK_SECONDS after the last minute can still overlap it.
    const bytes = await chQueryOptional<MinuteBytes>(`
      SELECT id, metric, t, sum(minute_bytes) AS total
      FROM (
        SELECT id, metric, t, direction, sum(delta * overlap / seconds) AS minute_bytes, sum(overlap) AS covered
        FROM (
          SELECT *, arrayJoin(arrayDistinct([intDiv(toUInt32(ts - seconds), 60) * 60, intDiv(toUInt32(ts), 60) * 60])) AS t,
            least(ts, toFloat64(t + 60)) - greatest(ts - seconds, toFloat64(t)) AS overlap
          FROM (${COUNTER_INTERVALS})
          WHERE (metric = '${NETWORK_BYTES_METRIC}' AND direction IN ('rx', 'tx')) OR
            (metric = '${DISK_BYTES_METRIC}' AND direction IN ('read', 'write'))
        ) WHERE t >= {start:UInt32} AND t < {minuteEnd:UInt32} AND overlap > 0
        GROUP BY id, metric, t, direction HAVING covered >= ${c.minCoverageSeconds}
      ) GROUP BY id, metric, t HAVING count() = 2`,
    { ids: candidates, metrics: [DISK_BYTES_METRIC, NETWORK_BYTES_METRIC], start, end: end + COUNTER_LOOKBACK_SECONDS, minuteEnd: end });
    for (const id of candidates) scores.set(id, scoreMining(history.get(id) ?? [],
      bytes.filter((row) => row.id === id && row.metric === DISK_BYTES_METRIC),
      bytes.filter((row) => row.id === id && row.metric === NETWORK_BYTES_METRIC), end));
  } catch (error) {
    console.error("Sandbox minute-based mining score failed", error);
  }
  return scores;
}
