import "server-only";
import { config } from "./config";
import { UpstreamError } from "./http";
import { ttlCache } from "./ttl-cache";
import type {
  E2BNode,
  LogDirection,
  LogLevel,
  MaxTeamMetric,
  NodeStatus,
  Sandbox,
  SandboxDetail,
  SandboxLogEntry,
  SandboxMetric,
  SandboxMetricsMap,
  SandboxState,
  Template,
  TeamMetric,
} from "@/lib/types";

// E2B API client (endpoints per upstream e2b-dev/runtime spec/openapi.yml).
// - admin: X-Admin-Token, for cluster-level endpoints such as /nodes
// - team:  X-API-Key (team API key written by seed), for sandboxes and templates
type Auth = "admin" | "team";

type RequestOptions = {
  auth: Auth;
  method?: string;
  query?: Record<string, string | undefined>;
  body?: unknown;
};

async function request(path: string, opts: RequestOptions): Promise<Response> {
  const { apiUrl, adminToken, apiKey } = config().e2b;
  const url = new URL(apiUrl + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);

  const headers: Record<string, string> =
    opts.auth === "admin" ? { "X-Admin-Token": adminToken } : { "X-API-Key": apiKey };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new UpstreamError("E2B API", 502, e instanceof Error ? e.message : String(e));
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let msg = text || res.statusText;
    try {
      msg = (JSON.parse(text) as { message?: string }).message ?? msg;
    } catch {}
    throw new UpstreamError("E2B API", res.status, `${opts.method ?? "GET"} ${path} → ${res.status} ${msg}`);
  }
  return res;
}

const json = async <T>(path: string, opts: RequestOptions) => (await request(path, opts)).json() as Promise<T>;

// v2 list endpoints paginate with X-Next-Token; capped to avoid infinite loops on bad data.
async function paginate<T>(path: string, opts: RequestOptions, maxPages = 50): Promise<T[]> {
  const items: T[] = [];
  let nextToken: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const res = await request(path, { ...opts, query: { ...opts.query, limit: "100", nextToken } });
    items.push(...((await res.json()) as T[]));
    nextToken = res.headers.get("X-Next-Token") || undefined;
    if (!nextToken) break;
  }
  return items;
}

export async function health(): Promise<boolean> {
  try {
    await request("/health", { auth: "team" });
    return true;
  } catch {
    return false;
  }
}

export const listNodes = () => json<E2BNode[]>("/nodes", { auth: "admin" });

export const setNodeStatus = (nodeID: string, status: NodeStatus) =>
  request(`/nodes/${encodeURIComponent(nodeID)}`, { auth: "admin", method: "POST", body: { status } });

/**
 * Sandbox IDs the API reports as running on a node. Cached for 15 s: placement only changes when a sandbox starts or
 * resumes, and the sandbox list and detail pages would otherwise query every node on each poll. A new or resumed
 * sandbox can therefore show no node, or its previous node, for up to 15 s.
 */
const listNodeSandboxIDs = ttlCache(15_000, async (nodeID) => {
  const r = await json<{ items: { sandboxID: string }[] }>(`/nodes/${encodeURIComponent(nodeID)}/sandboxes`, {
    auth: "admin",
  });
  return r.items.map((s) => s.sandboxID);
});

export const listSandboxes = (states: SandboxState[] = ["running", "paused"]) =>
  paginate<Sandbox>("/v2/sandboxes", { auth: "team", query: { state: states.join(",") } });

/** Sandbox list with node placement and source template names, including sandboxes created by ID. */
export async function listSandboxesWithNodes(): Promise<Sandbox[]> {
  const [sandboxes, nodes] = await Promise.all([listSandboxes(), listNodes()]);
  const placement = new Map<string, string>();
  const missingAliases = sandboxes.some((s) => !s.alias || s.alias === s.templateID);
  const [perNode, aliases] = await Promise.all([
    Promise.allSettled(nodes.map(async (n) => [n.id, await listNodeSandboxIDs(n.id)] as const)),
    missingAliases ? templateAliases() : undefined,
  ]);
  for (const r of perNode) {
    if (r.status === "fulfilled") for (const id of r.value[1]) placement.set(id, r.value[0]);
  }
  return sandboxes.map((s) => ({
    ...s,
    alias: s.alias && s.alias !== s.templateID ? s.alias : aliases?.get(s.templateID),
    nodeID: placement.get(s.sandboxID),
  }));
}

export const killSandbox = (id: string) =>
  request(`/sandboxes/${encodeURIComponent(id)}`, { auth: "team", method: "DELETE" });

export const pauseSandbox = (id: string) =>
  request(`/sandboxes/${encodeURIComponent(id)}/pause`, { auth: "team", method: "POST" });

export const listTemplates = () => paginate<Template>("/v2/templates", { auth: "team" });

/** Template ID → display name, cached for 30 s (lookups only; the Templates page still lists live data). */
const cachedTemplateAliases = ttlCache(30_000, async () => {
  const list = await listTemplates();
  return new Map(list.map((t) => [t.templateID, t.aliases?.[0] || t.names?.[0] || t.templateID]));
});

/** Template display names; an empty map when the API is unavailable (that failure is not cached). */
export function templateAliases(): Promise<Map<string, string>> {
  return cachedTemplateAliases().catch(() => new Map<string, string>());
}

// ---- Observability: the API's own metrics and logs endpoints (backed by ClickHouse) ----

let teamIdCache: Promise<string> | undefined;

/**
 * ID of the team the API key belongs to; /teams/{teamID}/metrics needs it and the API has no "current team" endpoint
 * for API keys. Resolved from a running sandbox (GET /admin/sandboxes/{id}) or a template
 * (GET /unstable/admin/templates/lookup), then cached for the process lifetime.
 */
export function teamId(): Promise<string> {
  teamIdCache ??= (async () => {
    // The admin sandbox endpoint answers 404 for paused sandboxes, so only a running one is tried,
    // and any failure falls through to the template lookup.
    const [sandbox] = await json<Sandbox[]>("/v2/sandboxes", {
      auth: "team",
      query: { state: "running", limit: "1" },
    });
    if (sandbox) {
      const r = await json<{ teamID?: string }>(`/admin/sandboxes/${encodeURIComponent(sandbox.sandboxID)}`, {
        auth: "admin",
      }).catch(() => undefined);
      if (r?.teamID) return r.teamID;
    }
    for (const t of await listTemplates()) {
      const r = await json<{ team?: { id: string } }>("/unstable/admin/templates/lookup", {
        auth: "admin",
        query: { query: t.templateID },
      }).catch(() => undefined);
      if (r?.team?.id) return r.team.id;
    }
    throw new UpstreamError("E2B API", 404, "cannot resolve the team ID: the team has no sandboxes or templates");
  })();
  teamIdCache.catch(() => (teamIdCache = undefined));
  return teamIdCache;
}

const unix = (n?: number) => (n === undefined ? undefined : String(Math.floor(n)));

/** Concurrent sandboxes and start rate over [start, end] (unix seconds); the API picks the step from the range. */
export async function teamMetrics(start: number, end: number): Promise<TeamMetric[]> {
  const id = await teamId();
  const rows = await json<TeamMetric[]>(`/teams/${encodeURIComponent(id)}/metrics`, {
    auth: "team",
    query: { start: unix(start), end: unix(end) },
  });
  return rows.map(({ timestampUnix, concurrentSandboxes, sandboxStartRate }) => ({
    timestampUnix,
    concurrentSandboxes,
    sandboxStartRate,
  }));
}

export async function teamMetricMax(
  metric: "concurrent_sandboxes" | "sandbox_start_rate",
  start: number,
  end: number,
): Promise<MaxTeamMetric> {
  const id = await teamId();
  const r = await json<MaxTeamMetric>(`/teams/${encodeURIComponent(id)}/metrics/max`, {
    auth: "team",
    query: { metric, start: unix(start), end: unix(end) },
  });
  return { timestampUnix: r.timestampUnix, value: r.value };
}

const pickMetric = (m: SandboxMetric): SandboxMetric => ({
  timestampUnix: m.timestampUnix,
  cpuCount: m.cpuCount,
  cpuUsedPct: m.cpuUsedPct,
  memUsed: m.memUsed,
  memTotal: m.memTotal,
  memCache: m.memCache,
  diskUsed: m.diskUsed,
  diskTotal: m.diskTotal,
});

/** Metric samples of one sandbox; without a range the API returns its whole lifetime. */
export async function sandboxMetrics(id: string, start?: number, end?: number): Promise<SandboxMetric[]> {
  const rows = await json<SandboxMetric[]>(`/sandboxes/${encodeURIComponent(id)}/metrics`, {
    auth: "team",
    query: { start: unix(start), end: unix(end) },
  });
  return rows.map(pickMetric);
}

/** Latest sample of each sandbox (GET /sandboxes/metrics accepts up to 100 IDs per call). */
export async function latestSandboxMetrics(ids: string[]): Promise<SandboxMetricsMap> {
  const out: SandboxMetricsMap = {};
  for (let i = 0; i < ids.length; i += 100) {
    const r = await json<{ sandboxes: Record<string, SandboxMetric> }>("/sandboxes/metrics", {
      auth: "team",
      query: { sandbox_ids: ids.slice(i, i + 100).join(",") },
    });
    for (const [id, m] of Object.entries(r.sandboxes ?? {})) out[id] = pickMetric(m);
  }
  return out;
}

/** GET /sandboxes/{id}, without envdAccessToken; null when the sandbox no longer exists (killed or expired). */
export async function getSandbox(id: string): Promise<SandboxDetail | null> {
  let d: SandboxDetail;
  try {
    d = await json<SandboxDetail>(`/sandboxes/${encodeURIComponent(id)}`, { auth: "team" });
  } catch (e) {
    if (e instanceof UpstreamError && e.status === 404) return null;
    throw e;
  }
  const detail: SandboxDetail = {
    sandboxID: d.sandboxID,
    templateID: d.templateID,
    alias: d.alias,
    state: d.state,
    startedAt: d.startedAt,
    endAt: d.endAt,
    cpuCount: d.cpuCount,
    memoryMB: d.memoryMB,
    diskSizeMB: d.diskSizeMB,
    envdVersion: d.envdVersion,
    metadata: d.metadata,
  };
  if (d.state === "running") {
    const nodes = await listNodes().catch(() => []);
    const hits = await Promise.all(
      nodes.map((n) => listNodeSandboxIDs(n.id).then((ids) => (ids.includes(id) ? n.id : undefined), () => undefined)),
    );
    detail.nodeID = hits.find(Boolean);
  }
  return detail;
}

type LogQuery = {
  /** unix milliseconds; the page starts here and walks in `direction` */
  cursor?: number;
  limit?: number;
  direction?: LogDirection;
  /** minimum level */
  level?: LogLevel;
  search?: string;
};

/** Sandbox logs (GET /v2/sandboxes/{id}/logs; collected by Vector into ClickHouse). */
export async function sandboxLogs(id: string, q: LogQuery): Promise<SandboxLogEntry[]> {
  const r = await json<{ logs: SandboxLogEntry[] }>(`/v2/sandboxes/${encodeURIComponent(id)}/logs`, {
    auth: "team",
    query: {
      cursor: q.cursor === undefined ? undefined : String(q.cursor),
      limit: q.limit === undefined ? undefined : String(q.limit),
      direction: q.direction,
      level: q.level,
      search: q.search || undefined,
    },
  });
  return r.logs ?? [];
}
