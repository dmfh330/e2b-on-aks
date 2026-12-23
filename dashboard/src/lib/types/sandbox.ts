// Sandboxes and their per-sandbox telemetry (metrics, disk and network I/O, logs).
import type { SandboxMiningAssessment, SandboxScanAssessment } from "./abuse";

export type SandboxState = "running" | "paused";

/**
 * openapi: ListedSandbox (GET /v2/sandboxes) or SandboxDetail without secrets (GET /sandboxes/{id}, envdAccessToken
 * dropped); both carry the same fields here. nodeID comes from /nodes/{nodeID}/sandboxes (paused sandboxes have no node).
 */
export type Sandbox = {
  sandboxID: string;
  templateID: string;
  alias?: string;
  state: SandboxState;
  startedAt: string;
  endAt: string;
  cpuCount: number;
  memoryMB: number;
  diskSizeMB: number;
  envdVersion: string;
  metadata?: Record<string, string>;
  nodeID?: string;
  miningAssessment?: SandboxMiningAssessment;
  scanAssessment?: SandboxScanAssessment;
};

/** The detail page reads the same shape as the list. */
export type SandboxDetail = Sandbox;

/** openapi: SandboxMetric (memory and disk in bytes). */
export type SandboxMetric = {
  timestampUnix: number;
  cpuCount: number;
  cpuUsedPct: number;
  memUsed: number;
  memTotal: number;
  memCache: number;
  diskUsed: number;
  diskTotal: number;
};

/** Latest metric sample of every running sandbox, keyed by sandbox ID (sandboxes without a sample are absent). */
export type SandboxMetricsMap = Record<string, SandboxMetric>;

/**
 * Host-side disk I/O of one sandbox (sandbox-node-collector → otel.otel_metrics_sum). Each point holds per-second
 * rates over its bucket: readBps / writeBps (bytes) and readOps / writeOps (requests); totals cover the window.
 */
export type SandboxDiskIO = {
  /** false when CLICKHOUSE_URL is not set */
  enabled: boolean;
  /** unix seconds; 0 when the window has no samples */
  start: number;
  end: number;
  step: number;
  points: { t: number; readBps?: number; writeBps?: number; readOps?: number; writeOps?: number }[];
  totals: { readBytes: number; writeBytes: number; readOps: number; writeOps: number };
};

export type SandboxNetworkIO = {
  enabled: boolean;
  step: number;
  points: { t: number; rxBps?: number; txBps?: number }[];
  totals: { rxBytes: number; txBytes: number };
};

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogDirection = "forward" | "backward";

/** openapi: SandboxLogEntry */
export type SandboxLogEntry = { timestamp: string; level: LogLevel; message: string; fields: Record<string, string> };
