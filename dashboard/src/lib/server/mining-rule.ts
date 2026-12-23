import { earlyMiningCheck, miningScoreConfig } from "@/lib/abuse-rules";
import type { MiningScore, SandboxMiningAssessment } from "@/lib/types";

export type MinuteCpu = { id: string; t: number; cpu: number };
export type MinuteBytes = { id: string; t: number; metric: string; total: number };

function ramp(value: number, low: number, high: number) {
  return Math.max(0, Math.min(1, (value - low) / (high - low)));
}

function p90(values: number[]) {
  return values.length ? [...values].sort((a, b) => a - b)[Math.ceil(0.9 * values.length) - 1] : null;
}

export function scoreMining(
  cpu: MinuteCpu[], disk: MinuteBytes[], network: MinuteBytes[], end: number,
): MiningScore | undefined {
  const c = miningScoreConfig;
  const w = c.weights;
  const start = end - c.windowMinutes * 60;
  const recent = cpu.filter((row) => row.t >= start);
  if (recent.length < c.minSamples || !recent.some((row) => row.t >= end - c.latestMinutes * 60)) return undefined;
  const covered = new Set(recent.map((row) => row.t));
  const values = recent.map((row) => row.cpu).sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const cpuMedian = (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const cpuCv = mean > 0 ? Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length) / mean : 0;
  const diskValues = disk.filter((row) => covered.has(row.t)).map((row) => row.total);
  const diskP90Bytes = diskValues.length >= c.minSamples ? p90(diskValues) : null;
  const networkValues = network.filter((row) => covered.has(row.t)).map((row) => row.total);
  const networkMinutes = networkValues.length;
  const networkP90Bytes = p90(networkValues);
  const networkActiveShare = networkMinutes ? networkValues.filter((value) => value > c.networkFloor).length / networkMinutes : null;
  const busyMinutes = cpu.filter((row) => row.cpu >= c.busyGate).length;

  let value = 0;
  const stillBusy = recent.filter((row) => row.t >= end - c.stillBusyWindowMinutes * 60 && row.cpu >= c.busyGate).length
    >= c.stillBusyMinutes;
  if (cpuMedian >= c.busyGate && stillBusy) {
    value = w.cpuLevel * ramp(cpuMedian, c.levelLow, c.levelHigh) + w.flatness * (1 - ramp(cpuCv, c.flatFull, c.flatZero)) +
      (diskP90Bytes === null ? 0 : w.disk * (1 - ramp(diskP90Bytes, c.diskFull, c.diskZero))) +
      (networkP90Bytes === null || networkMinutes < c.minNetworkMinutes ? 0 :
        w.network * ramp(networkActiveShare ?? 0, c.networkActiveLow, c.networkActiveHigh) *
        (1 - ramp(networkP90Bytes, c.networkFull, c.networkZero))) +
      w.persistence * ramp(busyMinutes, c.persistLow, c.persistHigh);
  }
  // Do not advance to review on sparse network data, zeros, or a short CPU-only run.
  const corroborated = diskP90Bytes !== null && networkP90Bytes !== null && networkMinutes >= c.minNetworkMinutes &&
    networkMinutes >= recent.length * c.minNetworkCoverage && (networkActiveShare ?? 0) > c.networkActiveLow &&
    networkP90Bytes < c.networkZero && busyMinutes >= c.persistLow;
  const level = value >= c.review && corroborated ? "review" : value >= c.watch ? "watch" : "low";
  return {
    value: Math.round(value * 10) / 10, level, cpuMedian, cpuCv, diskP90Bytes, networkP90Bytes,
    networkActiveShare, networkMinutes, observedMinutes: recent.length, busyMinutes,
  };
}

export type ResourceEvidence = {
  id: string;
  first: number;
  last: number;
  cpuSamples: number;
  cpuAvg: number;
  highCpu: number;
  memorySamples: number;
  memoryTotal: number;
  memoryVariation: number;
  diskSamples: number;
  diskVariation: number;
};

export type DiskEvidence = {
  id: string;
  samples: number;
  first: number;
  last: number;
  diskBps: number;
  diskOpsPerSecond: number;
};

export function assessMining(
  resources: ResourceEvidence | undefined,
  disk: DiskEvidence | undefined,
  now: number,
): SandboxMiningAssessment {
  const {
    minSamples, minSpanSeconds, freshnessSeconds, minCpuPercent, minHighCpuSamplePercent, windowSeconds,
    maxMemoryVariationBytes, maxMemoryVariationShare, maxDiskVariationBytes, maxDiskBytesPerSecond, maxDiskOpsPerSecond,
  } = earlyMiningCheck;
  if (!resources || resources.cpuSamples < minSamples || resources.last - resources.first < minSpanSeconds ||
      now - resources.last > freshnessSeconds) return { status: "insufficient-data" };

  const { cpuAvg, cpuSamples, highCpu, memoryVariation, memoryTotal, diskVariation } = resources;
  const highCpuPct = (100 * highCpu) / cpuSamples;
  const window = { windowSeconds, observedAt: resources.last };
  const noSignal = { status: "no-signal", ...window } as const;
  if (cpuAvg < minCpuPercent || highCpuPct < minHighCpuSamplePercent) return noSignal;

  // Low I/O is evidence only when both read/write counters and both operation counters are present.
  if (resources.memorySamples < minSamples || memoryTotal <= 0 || resources.diskSamples < minSamples ||
      !disk || disk.samples < minSamples || disk.last - disk.first < minSpanSeconds ||
      now - disk.last > freshnessSeconds) return { status: "insufficient-data" };

  if (memoryVariation > Math.max(maxMemoryVariationBytes, memoryTotal * maxMemoryVariationShare) ||
      diskVariation > maxDiskVariationBytes || disk.diskBps > maxDiskBytesPerSecond ||
      disk.diskOpsPerSecond > maxDiskOpsPerSecond) return noSignal;

  return {
    status: "suspected",
    ...window,
    observedAt: Math.min(resources.last, disk.last),
    cpuAvgPct: cpuAvg,
    highCpuPct,
    memoryVariationBytes: memoryVariation,
    diskVariationBytes: diskVariation,
    diskBps: disk.diskBps,
    diskOpsPerSecond: disk.diskOpsPerSecond,
  };
}
