import "server-only";
import { request } from "node:https";
import { ManagedIdentityCredential } from "@azure/identity";
import { windows, type BuildReport, type BuildWindow } from "@/lib/build-window";
import { badRequest, UpstreamError } from "./http";

type ConfigMap = { metadata: { resourceVersion: string }; data?: Record<string, string> };
let identity: ManagedIdentityCredential | undefined;

// Fixed endpoints and namespace. The console has no node pool, deployment or secret write access.
async function configMap(name: "build-request" | "build-report", body?: object): Promise<ConfigMap> {
  const { AKS_SERVER: server, AKS_CA_B64: ca, AZURE_CLIENT_ID: clientId } = process.env;
  if (!server || !server.startsWith("https://") || !ca || !clientId) {
    throw new UpstreamError("Build pool", 503, "AKS connection is not configured");
  }
  identity ??= new ManagedIdentityCredential({ clientId });
  const token = await identity.getToken("6dae42f8-4368-4678-94ff-3960e28e3630/.default");
  const url = new URL(`/api/v1/namespaces/e2b-build-control/configmaps/${name}`, server);
  const data = body && JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const failed = () => reject(new UpstreamError("Build pool", 503, "Check AKS connectivity and namespace permissions"));
    const req = request(url, {
      method: data ? "PATCH" : "GET", ca: Buffer.from(ca, "base64"), signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token.token}`, ...(data && {
        "Content-Type": "application/merge-patch+json", "Content-Length": Buffer.byteLength(data),
      }) },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        if (res.statusCode === 409) reject(new UpstreamError("Build pool", 409, "Window changed. Refresh and retry."));
        else failed();
        return;
      }
      let text = "";
      res.setEncoding("utf8");
      res.on("error", failed);
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        try { resolve(JSON.parse(text)); } catch { failed(); }
      });
    });
    req.on("error", failed);
    req.end(data);
  });
}

export function buildStatus(lease: ConfigMap, state: ConfigMap, now: number): BuildWindow {
  const report = state.data?.report ? JSON.parse(state.data.report) as BuildReport : null;
  const until = Number(lease.data?.until ?? 0);
  if (!Number.isSafeInteger(until) || until < 0 || !lease.metadata.resourceVersion || (report && (
    ![report.observedAt, report.nodeSeconds, report.coveredSeconds, report.nodes, report.activeBuilds, report.cliUntil]
      .every((x) => Number.isSafeInteger(x) && x >= 0) || typeof report.region !== "string" || typeof report.sku !== "string"
  ))) throw new UpstreamError("Build pool", 503, "Invalid controller status");
  return { version: lease.metadata.resourceVersion, until, report,
    stale: !report || now - report.observedAt > 720 || report.observedAt > now + 30 };
}

export function windowRequest(input: unknown, status: BuildWindow, now: number) {
  const { version, minutes } = (input ?? {}) as { version?: string; minutes?: number };
  if (typeof minutes !== "number" || (minutes !== 0 && !windows.some((m) => m === minutes))) {
    throw badRequest("Select an available build window or release the current one");
  }
  if (!version || version !== status.version) throw new UpstreamError("Build pool", 409, "Window changed. Refresh and retry.");
  if (status.stale && minutes) throw new UpstreamError("Build pool", 503, "Wait for a fresh controller report");
  const until = minutes === 0 ? 0 : now + minutes * 60;
  if (minutes && until < status.until) throw badRequest("Select a window longer than the remaining time");
  return { metadata: { resourceVersion: version }, data: { issuedAt: String(now), until: String(until) } };
}

export async function buildWindow() {
  const [lease, state] = await Promise.all([configMap("build-request"), configMap("build-report")]);
  return buildStatus(lease, state, Math.floor(Date.now() / 1000));
}

export async function changeWindow(input: unknown) {
  const status = await buildWindow();
  const patch = windowRequest(input, status, Math.floor(Date.now() / 1000));
  await configMap("build-request", patch);
}
