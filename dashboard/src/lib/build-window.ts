export type BuildReport = {
  observedAt: number;
  activeBuilds: number;
  cliUntil: number;
  month: string;
  nodeSeconds: number;
  coveredSeconds: number;
  region: string;
  sku: string;
  nodes: number;
  action: string;
  power: string;
};

export type BuildWindow = {
  version: string;
  until: number;
  report: BuildReport | null;
  stale: boolean;
};

export const windows = [15, 30, 60, 120, 240] as const;

export function estimateBuildCompute(report: BuildReport): number | null {
  if (report.region.toLowerCase() !== "eastus2") return null;
  const rate = report.sku === "Standard_D4ds_v6" ? 0.249 : report.sku === "Standard_D4s_v6" ? 0.202 : null;
  return rate === null ? null : rate * report.nodeSeconds / 3600;
}
