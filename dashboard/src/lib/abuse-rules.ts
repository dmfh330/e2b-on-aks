// Thresholds of the sandbox abuse rules: mining detection and outbound egress review. The ClickHouse queries, the
// scoring code and the explanations shown in the UI all read these values, so the rule described is the rule applied.
// No server-only imports: client components import this module for their descriptions.

const KiB = 1024;
const MiB = 1024 ** 2;

/** Early mining signal: 5-second samples of the newest telemetry of a running sandbox. */
export const earlyMiningCheck = {
  windowSeconds: 50,
  sampleSeconds: 5,
  minSamples: 8,
  minSpanSeconds: 35,
  freshnessSeconds: 15,
  minCpuPercent: 90,
  minHighCpuSamplePercent: 90,
  /** Used memory may vary by at most the greater of these two: a fixed size or a share of total memory. */
  maxMemoryVariationBytes: 32 * MiB,
  maxMemoryVariationShare: 0.1,
  maxDiskVariationBytes: 32 * MiB,
  /** Combined reads and writes, averaged over the window. */
  maxDiskBytesPerSecond: 256 * KiB,
  maxDiskOpsPerSecond: 50,
} as const;

/** Minute-based mining score over the last hour, with busy minutes counted over a longer persistence window. */
export const miningScoreConfig = {
  /** Median CPU % that gates a nonzero score; also the CPU % of a busy minute. */
  busyGate: 30,
  /** CPU coefficient of variation: full points at or below flatFull, none at or above flatZero. */
  flatFull: 0.05, flatZero: 0.15,
  /** Median CPU %: no points at or below levelLow, full points at or above levelHigh. */
  levelLow: 50, levelHigh: 90,
  /** P90 disk bytes per minute: full points at or below diskFull, none at or above diskZero. */
  diskFull: MiB, diskZero: 10 * MiB,
  /** Bytes per minute above which a network minute counts as active. */
  networkFloor: 200,
  /** Share of active network minutes: no points at or below the low value, full points at or above the high value. */
  networkActiveLow: 0.6, networkActiveHigh: 0.9,
  /** P90 network bytes per minute: full points at or below networkFull, none at or above networkZero. */
  networkFull: 100 * KiB, networkZero: 1000 * KiB,
  /** Busy minutes in the persistence window: no points at or below persistLow, full points at or above persistHigh. */
  persistLow: 30, persistHigh: 180,
  /** Level thresholds of the 0–100 score. */
  watch: 50, review: 75,
  minNetworkMinutes: 10,
  /** Review needs network minutes for at least this share of the valid CPU minutes. */
  minNetworkCoverage: 0.8,
  /** Valid CPU minutes needed in the window (and valid disk minutes for Review). */
  minSamples: 25,
  windowMinutes: 60,
  persistenceMinutes: 360,
  /** One valid CPU minute must fall within this many latest minutes. */
  latestMinutes: 2,
  /** A nonzero score needs stillBusyMinutes busy minutes within the latest stillBusyWindowMinutes. */
  stillBusyMinutes: 3, stillBusyWindowMinutes: 5,
  /** A valid CPU minute has at least minCpuSamplesPerMinute samples of sampleSeconds each. */
  sampleSeconds: 5, minCpuSamplesPerMinute: 9,
  /** A valid disk or network minute needs this many seconds of counter coverage in both directions. */
  minCoverageSeconds: 50,
  /** Score only minutes that ended at least this long ago, so late telemetry has arrived. */
  ingestDelaySeconds: 15,
  /** Points per component; they add up to 100. */
  weights: { cpuLevel: 25, flatness: 20, disk: 15, network: 15, persistence: 25 },
} as const;

/** Egress review over audited firewall verdicts (default.sandbox_egress), in fixed UTC buckets. */
export const egressRules = {
  bucketSeconds: 300,
  /** Scan: distinct public IPs on one port, or distinct ports on one public IP, in one bucket. */
  scanDistinctTargets: 32,
  /** Site concentration: every one of siteConsecutiveBuckets full buckets must meet all three thresholds. */
  siteMinAllowed: 100,
  siteMinSandboxes: 2,
  siteMinShare: 0.8,
  siteConsecutiveBuckets: 3,
} as const;
