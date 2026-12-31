// Failed-login throttling and the audit trail, in memory: the dashboard runs as a single replica.

const WINDOW_MS = 5 * 60_000;
const MAX_FAILURES = 20;
const MAX_TRACKED = 10_000;

const failures = new Map<string, { count: number; until: number }>();

/** The address appended by the ingress (the last entry); earlier entries are whatever the client sent. */
export function clientIp(forwardedFor: string | null): string {
  return forwardedFor?.split(",").at(-1)?.trim() || "unknown";
}

export function isBlocked(ip: string, now = Date.now()): boolean {
  const f = failures.get(ip);
  return !!f && f.until > now && f.count >= MAX_FAILURES;
}

export function recordFailure(ip: string, now = Date.now()): void {
  const f = failures.get(ip);
  if (f && f.until > now) {
    f.count++;
    return;
  }
  if (failures.size >= MAX_TRACKED) failures.clear();
  failures.set(ip, { count: 1, until: now + WINDOW_MS });
}

/** One JSON line per event, collected by Log Analytics. Never includes the token. */
export function audit(event: "write" | "auth_failed" | "forbidden" | "sign_in", ip: string, method: string,
  path: string, user?: { actor: string; role: string }, status?: number): void {
  console.log(JSON.stringify({ audit: event, ip, method, path, actor: user?.actor, role: user?.role, status }));
}
