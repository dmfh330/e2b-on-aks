// E2B cluster objects: nodes, templates, the overview summary and connection settings.
// Fields mirror the schemas of the same name in upstream e2b-dev/runtime spec/openapi.yml, keeping only what the
// dashboard uses.

export type NodeStatus =
  | "ready"
  | "draining"
  | "connecting"
  | "unhealthy"
  | "standby"
  | "shutting_down"
  | "not_ready";

/** openapi: Node */
export type E2BNode = {
  id: string;
  serviceInstanceID: string;
  clusterID: string;
  version: string;
  commit: string;
  status: NodeStatus;
  statusOwner?: string;
  outstandingWork?: number;
  statusChangedAt: string;
  sandboxCount: number;
  sandboxStartingCount: number;
  maxSandboxes: number;
  createSuccesses: number;
  createFails: number;
  machineInfo: { cpuModelName: string; cpuArchitecture: string };
  metrics: {
    cpuCount: number;
    cpuPercent: number;
    allocatedCPU: number;
    memoryTotalBytes: number;
    memoryUsedBytes: number;
    allocatedMemoryBytes: number;
    hugePagesTotal: number;
    hugePagesUsed: number;
    hugePagesReserved?: number;
    hugePageSizeBytes: number;
  };
};

/** openapi: Template */
export type Template = {
  templateID: string;
  buildID: string;
  names?: string[];
  aliases?: string[];
  buildStatus: "building" | "waiting" | "ready" | "error";
  cpuCount: number;
  memoryMB: number;
  diskSizeMB: number;
  public: boolean;
  spawnCount: number;
  buildCount: number;
  createdAt: string;
  updatedAt: string;
  lastSpawnedAt?: string | null;
  envdVersion: string;
};

export type Overview = {
  apiUrl: string;
  domain?: string;
  healthy: boolean;
  nodes: E2BNode[];
  sandboxes: { running: number; paused: number };
  templates: number;
};

// ---- Quickstart (connection settings shown in the curl / CLI / SDK examples) ----

export type ConnectionInfo = {
  apiUrl: string;
  domain: string;
  /** Set only in no-domain mode (plain HTTP); the SDK and CLI need it as E2B_SANDBOX_URL. */
  sandboxUrl?: string;
  /** Scheme for sandbox hosts such as `<port>-<sandboxID>.<domain>`. */
  scheme: "http" | "https";
};
