// Abuse-monitoring signals attached to sandboxes and the egress review. Thresholds live in @/lib/abuse-rules.

export type ScanPattern = {
  team: string; sandbox: string; bucket: number; pattern: "hosts" | "ports"; target: string;
  distinctTargets: number; attempts: number; allowed: number;
};

export type SandboxScanAssessment =
  | { status: "suspected"; evidence: ScanPattern }
  | { status: "no-signal" | "no-public-audit" | "unavailable" };

export type MiningScore = {
  value: number;
  level: "low" | "watch" | "review";
  cpuMedian: number;
  cpuCv: number;
  diskP90Bytes: number | null;
  networkP90Bytes: number | null;
  networkActiveShare: number | null;
  networkMinutes: number;
  observedMinutes: number;
  busyMinutes: number;
};

export type SandboxMiningAssessment = { score?: MiningScore } & (
  | { status: "insufficient-data" | "unavailable" | "not-running" }
  | { status: "no-signal"; windowSeconds: number; observedAt: number }
  | {
      status: "suspected";
      windowSeconds: number;
      observedAt: number;
      cpuAvgPct: number;
      highCpuPct: number;
      memoryVariationBytes: number;
      diskVariationBytes: number;
      diskBps: number;
      diskOpsPerSecond: number;
    });

export type EgressReview = {
  start: number;
  end: number;
  hasAudit: boolean;
  sites: {
    site: string; team: string; sandboxes: number; allowed: number; siteAllowed: number;
    attempts: number; first: number; last: number; reviewAt: number;
  }[];
  sandboxes: {
    team: string; sandbox: string; allowed: number; attempts: number; first: number; last: number;
    scanAssessment?: SandboxScanAssessment;
  }[];
  sweeps: ScanPattern[];
};
