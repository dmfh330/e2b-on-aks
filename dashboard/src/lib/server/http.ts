import "server-only";
import { connection } from "next/server";
import { permits, type Role } from "@/lib/access";
import { principal, type Principal } from "./session";
import { audit, clientIp } from "./throttle";

// Error returned by upstream (E2B API, Azure ARM); keeps the status code; handle() turns it into a JSON response.
export class UpstreamError extends Error {
  constructor(
    readonly source: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** A 400 for an invalid request parameter; handle() returns it as { error } with that status. */
export function badRequest(message: string): UpstreamError {
  return new UpstreamError("Request", 400, message);
}

const SANDBOX_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Validates a sandbox ID route parameter (E2B IDs, optionally with a "-clientID" suffix); throws a 400 otherwise. */
export function parseSandboxId(id: string): string {
  if (!SANDBOX_ID.test(id)) throw badRequest("invalid sandbox ID");
  return id;
}

type Handler<C> = (req: Request, ctx: C, user: Principal) => Promise<Response | unknown>;

export function allowed(user: Principal, req: Request, minimum?: Role) {
  const read = req.method === "GET" || req.method === "HEAD";
  if (!read && user.mode === "entra" && req.headers.get("origin") !== process.env.DASHBOARD_ORIGIN) return false;
  return permits(user.role, minimum ?? (read ? "Viewer" : "Administrator"));
}

// Common wrapper for all Route Handlers: serializes the result as JSON and turns exceptions into { error } with a suitable status.
// Check credentials at the data boundary. New writes default to Administrator.
export function handle<C>(fn: Handler<C>, minimum?: Role) {
  return async (req: Request, ctx: C): Promise<Response> => {
    await connection();
    const user = await principal(req);
    if (!user) return Response.json({ error: "Sign-in required" }, { status: 401 });
    const ip = clientIp(req.headers.get("x-forwarded-for"));
    const path = new URL(req.url).pathname;
    if (!allowed(user, req, minimum)) {
      audit("forbidden", ip, req.method, path, user, 403);
      return Response.json({ error: "Insufficient permissions for this action" }, { status: 403 });
    }
    let status = 500;
    try {
      const out = await fn(req, ctx, user);
      status = out instanceof Response ? out.status : out === undefined ? 204 : 200;
      if (out instanceof Response) return out;
      if (out === undefined) return new Response(null, { status: 204 });
      return Response.json(out);
    } catch (e) {
      if (e instanceof UpstreamError) {
        // Upstream 4xx and 503 (not configured / unavailable) are passed through; other 5xx and network errors become 502.
        status = (e.status >= 400 && e.status < 500) || e.status === 503 ? e.status : 502;
        return Response.json({ error: `${e.source}: ${e.message}` }, { status });
      }
      console.error("Dashboard handler failed", path, e instanceof Error ? e.name : "UnknownError");
      return Response.json({ error: "Internal Dashboard error" }, { status: 500 });
    } finally {
      if (!["GET", "HEAD"].includes(req.method)) audit("write", ip, req.method, path, user, status);
    }
  };
}
