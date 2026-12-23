import { describe, expect, test } from "bun:test";
import { earlyMiningCheck, miningScoreConfig as c } from "@/lib/abuse-rules";
import { assessMining, scoreMining, type DiskEvidence, type MinuteBytes, type MinuteCpu, type ResourceEvidence } from "./mining-rule";

const END = 1_800_000_000; // a whole minute
const KiB = 1024;
const MiB = 1024 ** 2;

/** One row per minute, newest first: minute k (1-based) ends k minutes before END. */
function cpuMinutes(count: number, cpu: (k: number) => number, skip = 0): MinuteCpu[] {
  return Array.from({ length: count }, (_, i) => ({ id: "sbx", t: END - 60 * (i + 1 + skip), cpu: cpu(i + 1 + skip) }));
}

function byteMinutes(count: number, total: (k: number) => number, metric = "m"): MinuteBytes[] {
  return Array.from({ length: count }, (_, i) => ({ id: "sbx", t: END - 60 * (i + 1), metric, total: total(i + 1) }));
}

// Steady, fully loaded CPU for the whole persistence window, little disk I/O, a thin but constant network trickle.
const steadyCpu = cpuMinutes(c.persistenceMinutes, () => 95);
const quietDisk = byteMinutes(c.windowMinutes, () => 100 * KiB);
const trickle = byteMinutes(c.windowMinutes, () => 20 * KiB);

describe("scoreMining", () => {
  test("a steady, quiet, long-running CPU burner scores 100 and reaches review", () => {
    const score = scoreMining(steadyCpu, quietDisk, trickle, END)!;
    expect(score.value).toBe(100);
    expect(score.level).toBe("review");
    expect(score.cpuMedian).toBe(95);
    expect(score.cpuCv).toBe(0);
    expect(score.observedMinutes).toBe(c.windowMinutes);
    expect(score.busyMinutes).toBe(c.persistenceMinutes);
    expect(score.networkActiveShare).toBe(1);
  });

  test("without network data the score stays at watch, however high", () => {
    const score = scoreMining(steadyCpu, quietDisk, [], END)!;
    expect(score.value).toBe(100 - c.weights.network);
    expect(score.value).toBeGreaterThanOrEqual(c.review);
    expect(score.level).toBe("watch");
  });

  test("network data for too few of the CPU minutes cannot corroborate a review", () => {
    const sparse = trickle.slice(0, Math.floor(c.windowMinutes * c.minNetworkCoverage) - 1);
    expect(sparse.length).toBeGreaterThanOrEqual(c.minNetworkMinutes);
    const score = scoreMining(steadyCpu, quietDisk, sparse, END)!;
    expect(score.value).toBeGreaterThanOrEqual(c.review);
    expect(score.level).toBe("watch");
  });

  test("heavy disk or network traffic removes those points", () => {
    const busyDisk = byteMinutes(c.windowMinutes, () => 50 * MiB);
    const busyNetwork = byteMinutes(c.windowMinutes, () => 5 * MiB);
    expect(scoreMining(steadyCpu, busyDisk, trickle, END)!.value).toBe(100 - c.weights.disk);
    const noisy = scoreMining(steadyCpu, quietDisk, busyNetwork, END)!;
    expect(noisy.value).toBe(100 - c.weights.network);
    // A busy network is not the quiet pattern of a miner, so it cannot corroborate a review.
    expect(noisy.level).toBe("watch");
  });

  test("fluctuating CPU loses the flatness points", () => {
    const bursty = cpuMinutes(c.persistenceMinutes, (k) => (k % 2 ? 95 : 35));
    const score = scoreMining(bursty, quietDisk, trickle, END)!;
    expect(score.cpuCv).toBeGreaterThan(c.flatZero);
    expect(score.value).toBeLessThan(scoreMining(steadyCpu, quietDisk, trickle, END)!.value - c.weights.flatness + 1);
  });

  test("an idle sandbox scores zero", () => {
    const score = scoreMining(cpuMinutes(c.persistenceMinutes, () => 5), quietDisk, trickle, END)!;
    expect(score.value).toBe(0);
    expect(score.level).toBe("low");
  });

  test("a sandbox that stopped working in the latest minutes scores zero", () => {
    const stopped = cpuMinutes(c.persistenceMinutes, (k) => (k <= c.stillBusyWindowMinutes ? 5 : 95));
    const score = scoreMining(stopped, quietDisk, trickle, END)!;
    expect(score.cpuMedian).toBe(95);
    expect(score.value).toBe(0);
  });

  test("a short busy run does not reach review", () => {
    const shortRun = cpuMinutes(c.minSamples + 2, () => 95);
    const score = scoreMining(shortRun, quietDisk, trickle, END)!;
    expect(score.busyMinutes).toBeLessThan(c.persistLow);
    expect(score.level).not.toBe("review");
  });

  test("returns nothing without enough valid minutes or a recent one", () => {
    expect(scoreMining(cpuMinutes(c.minSamples - 1, () => 95), quietDisk, trickle, END)).toBeUndefined();
    expect(scoreMining(cpuMinutes(c.windowMinutes, () => 95, c.latestMinutes), quietDisk, trickle, END)).toBeUndefined();
  });

  test("only counts disk and network minutes that have a CPU minute", () => {
    const halfCpu = cpuMinutes(c.persistenceMinutes, () => 95).filter((_, i) => i % 2 === 0);
    const score = scoreMining(halfCpu, quietDisk, trickle, END)!;
    expect(score.observedMinutes).toBe(c.windowMinutes / 2);
    expect(score.networkMinutes).toBe(c.windowMinutes / 2);
  });
});

describe("assessMining", () => {
  const e = earlyMiningCheck;
  const now = 1_000_000;
  const resources: ResourceEvidence = {
    id: "sbx", first: now - 45, last: now - 5, cpuSamples: 10, cpuAvg: 98, highCpu: 10,
    memorySamples: 10, memoryTotal: 1024 * MiB, memoryVariation: MiB, diskSamples: 10, diskVariation: 0,
  };
  const disk: DiskEvidence = { id: "sbx", samples: 10, first: now - 45, last: now - 10, diskBps: 1000, diskOpsPerSecond: 1 };

  test("flags flat, saturated CPU with steady memory and almost no disk I/O", () => {
    const result = assessMining(resources, disk, now);
    expect(result.status).toBe("suspected");
    if (result.status !== "suspected") return;
    expect(result.observedAt).toBe(disk.last);
    expect(result.highCpuPct).toBe(100);
    expect(result.windowSeconds).toBe(e.windowSeconds);
  });

  test("needs enough fresh samples", () => {
    expect(assessMining(undefined, disk, now).status).toBe("insufficient-data");
    expect(assessMining({ ...resources, cpuSamples: e.minSamples - 1 }, disk, now).status).toBe("insufficient-data");
    expect(assessMining({ ...resources, first: resources.last - e.minSpanSeconds + 1 }, disk, now).status).toBe("insufficient-data");
    expect(assessMining(resources, disk, resources.last + e.freshnessSeconds + 1).status).toBe("insufficient-data");
  });

  test("reports no signal for CPU below the thresholds", () => {
    expect(assessMining({ ...resources, cpuAvg: e.minCpuPercent - 1 }, disk, now).status).toBe("no-signal");
    expect(assessMining({ ...resources, highCpu: 8 }, disk, now).status).toBe("no-signal");
  });

  test("high CPU without disk evidence is insufficient, not suspected", () => {
    expect(assessMining(resources, undefined, now).status).toBe("insufficient-data");
    expect(assessMining({ ...resources, memoryTotal: 0 }, disk, now).status).toBe("insufficient-data");
    expect(assessMining(resources, { ...disk, last: now - e.freshnessSeconds - 1 }, now).status).toBe("insufficient-data");
  });

  test("memory or disk activity clears the suspicion", () => {
    // Variation is allowed up to the larger of the fixed size and the share of total memory.
    expect(assessMining({ ...resources, memoryVariation: 64 * MiB }, disk, now).status).toBe("suspected");
    expect(assessMining({ ...resources, memoryVariation: 200 * MiB }, disk, now).status).toBe("no-signal");
    expect(assessMining({ ...resources, diskVariation: 64 * MiB }, disk, now).status).toBe("no-signal");
    expect(assessMining(resources, { ...disk, diskBps: e.maxDiskBytesPerSecond + 1 }, now).status).toBe("no-signal");
    expect(assessMining(resources, { ...disk, diskOpsPerSecond: e.maxDiskOpsPerSecond + 1 }, now).status).toBe("no-signal");
  });
});
