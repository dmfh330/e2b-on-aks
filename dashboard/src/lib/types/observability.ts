// Observability: team metrics the E2B API serves, and the series queried directly from ClickHouse.

// ---- Served by the E2B API (backed by ClickHouse) ----

/** openapi: TeamMetric (sandboxStartRate is sandboxes started per second). */
export type TeamMetric = { timestampUnix: number; concurrentSandboxes: number; sandboxStartRate: number };

/** openapi: MaxTeamMetric; timestampUnix is 0 when the range has no data. */
export type MaxTeamMetric = { timestampUnix: number; value: number };

export const METRIC_RANGES = ["1h", "6h", "24h", "7d", "30d"] as const;
export type MetricRange = (typeof METRIC_RANGES)[number];

export type TeamMetrics = {
  teamID: string;
  range: MetricRange;
  /** unix seconds */
  start: number;
  end: number;
  series: TeamMetric[];
  peakConcurrent: MaxTeamMetric;
  peakStartRate: MaxTeamMetric;
};

// ---- Observability: queried directly from ClickHouse (read-only user "dashboard") ----

/**
 * One time bucket: `t` is its start (unix seconds), the other keys are the series values. A missing key is a gap
 * (nothing measured in that bucket); count series are zero-filled instead.
 */
export type Bucket = { t: number } & Record<string, number | undefined>;

export type Count = { key: string; label?: string; value: number };

type ObsRange = { range: MetricRange; start: number; end: number; /** bucket width in seconds */ step: number };

export type ObsOptions = {
  enabled: boolean;
  templates: Count[];
  sandboxes: string[];
  services: string[];
  hosts: string[];
  logServices: string[];
};

/** Aggregations across sandboxes of each e2b.sandbox.* gauge, keyed `${metric}|avg`, `|max`, `|sum`. */
export type ObsSandboxes = ObsRange & {
  metrics: string[];
  series: Bucket[];
  sandboxCount: number;
  top: {
    sandboxID: string;
    templateID: string;
    samples: number;
    cpuAvg: number;
    cpuMax: number;
    cpuCount: number;
    ramMax: number;
    ramTotal: number;
    diskMax: number;
    diskTotal: number;
    lastSeen: number;
  }[];
};

export type ObsLifecycle = ObsRange & {
  types: string[];
  series: Bucket[];
  totals: Record<string, number>;
  killReasons: Count[];
  pauseModes: Count[];
  byTemplate: Count[];
  shapes: Count[];
  execution: { avg: number; p50: number; p95: number; max: number; count: number };
  executionHistogram: Count[];
  recent: { t: number; type: string; sandboxID: string; templateID: string; detail: string }[];
};

export type ObsHost = ObsRange & {
  series: Bucket[];
  byType: Count[];
  top: {
    sandboxID: string;
    type: string;
    templateID: string;
    vcpu: number;
    memoryMB: number;
    cpuAvg: number;
    cpuMax: number;
    memPeak: number;
    rssMax: number;
    samples: number;
  }[];
};

export type ObsLogs = ObsRange & {
  levels: string[];
  series: Bucket[];
  total: number;
  byService: ({ service: string } & Record<string, number | string>)[];
  topMessages: { service: string; level: string; message: string; count: number; last: number }[];
};

export type ObsNetwork = ObsRange & {
  decisions: string[];
  egressSeries: Bucket[];
  egressTotal: number;
  topDestinations: { destination: string; port: number; protocol: string; decision: string; connections: number; sandboxes: number }[];
  byProtocol: Count[];
  statuses: string[];
  webhookSeries: Bucket[];
  webhookLatency: Bucket[];
  webhookTotal: number;
  byEventType: Count[];
  errorClasses: Count[];
};

export type ObsStorage = {
  tables: {
    database: string;
    table: string;
    rows: number;
    bytesOnDisk: number;
    uncompressed: number;
    parts: number;
    minTime: number | null;
    maxTime: number | null;
  }[];
};

export type OtelKind = "gauge" | "sum" | "histogram";

/**
 * One OpenTelemetry service metric (database otel). Points by kind:
 * gauge → sum / avg / max across series; sum → rate (per second, monotonic) or value (up-down);
 * histogram → p50 / p95 / p99 (from merged bucket deltas), avg and rate (observations per second).
 */
export type OtelMetric = {
  name: string;
  kind: OtelKind;
  unit: string;
  description: string;
  monotonic: boolean;
  services: string[];
  seriesCount: number;
  points: Bucket[];
  last: number | null;
};

export type ObsServices = ObsRange & { metrics: OtelMetric[] };

/** One metric split by an attribute (top 7 values, the rest folded into "Other"). */
export type OtelBreakdown = ObsRange & {
  name: string;
  kind: OtelKind;
  unit: string;
  keys: string[];
  by: string;
  groups: string[];
  series: Bucket[];
};
