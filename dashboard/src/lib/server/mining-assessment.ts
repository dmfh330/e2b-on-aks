import "server-only";
import { earlyMiningCheck } from "@/lib/abuse-rules";
import { chQueryOptional, clickhouseEnabled } from "./clickhouse";
import { COUNTER_BUCKET, COUNTER_INTERVALS, DISK_BYTES_METRIC, DISK_OPS_METRIC } from "./host-counters";
import { assessMining, type DiskEvidence, type ResourceEvidence } from "./mining-rule";
import { miningScores } from "./mining-score";
import type { Sandbox, SandboxMiningAssessment } from "@/lib/types";

const BATCH_SIZE = 100;
const CPU = "e2b.sandbox.cpu.used";
const RAM = "e2b.sandbox.ram.used";
const RAM_TOTAL = "e2b.sandbox.ram.total";
const DISK = "e2b.sandbox.disk.used";

/** Score only active, authorized sandboxes, in batches rather than issuing two queries per sandbox. */
export async function miningAssessments(sandboxes: Pick<Sandbox, "sandboxID" | "state">[]) {
  const result = new Map<string, SandboxMiningAssessment>();
  const running = sandboxes.filter((s) => s.state === "running").map((s) => s.sandboxID);
  for (const { sandboxID, state } of sandboxes) {
    if (state !== "running") result.set(sandboxID, { status: "not-running" });
  }
  if (!running.length) return result;
  if (!clickhouseEnabled()) {
    for (const id of running) result.set(id, { status: "unavailable" });
    return result;
  }

  const now = Math.floor(Date.now() / 1000);
  const { sampleSeconds, windowSeconds, minCpuPercent } = earlyMiningCheck;
  // Ignore the partially populated current five-second bucket in both sources.
  const end = Math.floor(now / sampleSeconds) * sampleSeconds;
  for (let i = 0; i < running.length; i += BATCH_SIZE) {
    const ids = running.slice(i, i + BATCH_SIZE);
    const params = { ids, start: end - windowSeconds, end, step: sampleSeconds };
    try {
      const [resources, disks, scores] = await Promise.all([
        chQueryOptional<ResourceEvidence>(`
          SELECT id, minIf(t, m = '${CPU}') AS first, maxIf(t, m = '${CPU}') AS last,
            countIf(m = '${CPU}') AS cpuSamples, avgIf(v, m = '${CPU}') AS cpuAvg,
            countIf(m = '${CPU}' AND v >= ${minCpuPercent}) AS highCpu,
            countIf(m = '${RAM}') AS memorySamples, maxIf(v, m = '${RAM_TOTAL}') AS memoryTotal,
            maxIf(v, m = '${RAM}') - minIf(v, m = '${RAM}') AS memoryVariation,
            countIf(m = '${DISK}') AS diskSamples,
            maxIf(v, m = '${DISK}') - minIf(v, m = '${DISK}') AS diskVariation
          FROM (
            SELECT sandbox_id AS id, metric_name AS m,
              intDiv(toUnixTimestamp(timestamp), {step:UInt32}) * {step:UInt32} AS t,
              avg(value) AS v
            FROM default.sandbox_metrics_gauge
            WHERE sandbox_id IN {ids:Array(String)} AND metric_name IN ('${CPU}', '${RAM}', '${RAM_TOTAL}', '${DISK}')
              AND timestamp >= toDateTime({start:UInt32}) AND timestamp < toDateTime({end:UInt32})
            GROUP BY id, m, t
          ) GROUP BY id`, params),
        chQueryOptional<DiskEvidence>(`
          SELECT id, count() AS samples, min(t) AS first, max(t) AS last,
            avg(bytes_per_second) AS diskBps, avg(ops_per_second) AS diskOpsPerSecond
          FROM (
            SELECT id, t, sumIf(rate, metric = '${DISK_BYTES_METRIC}') AS bytes_per_second,
              sumIf(rate, metric = '${DISK_OPS_METRIC}') AS ops_per_second
            FROM (
              SELECT id, metric, direction, ${COUNTER_BUCKET} AS t, sum(delta) / sum(seconds) AS rate
              FROM (${COUNTER_INTERVALS}) WHERE direction IN ('read', 'write')
              GROUP BY id, metric, direction, t
            ) GROUP BY id, t HAVING count() = 4
          ) GROUP BY id`, { ...params, metrics: [DISK_BYTES_METRIC, DISK_OPS_METRIC] }),
        miningScores(ids, now),
      ]);
      const byId = new Map(resources.map((row) => [row.id, row]));
      const diskById = new Map(disks.map((row) => [row.id, row]));
      for (const id of ids) result.set(id, { ...assessMining(byId.get(id), diskById.get(id), now), score: scores.get(id) });
    } catch (error) {
      console.error("Sandbox mining assessment failed", error);
      for (const id of ids) result.set(id, { status: "unavailable" });
    }
  }
  return result;
}
