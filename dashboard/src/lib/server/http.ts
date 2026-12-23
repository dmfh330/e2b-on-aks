import "server-only";
import { connection } from "next/server";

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

type Handler<C> = (req: Request, ctx: C) => Promise<Response | unknown>;

// Common wrapper for all Route Handlers: serializes the result as JSON and turns exceptions into { error } with a suitable status.
// connection() ensures it runs at request time only (never prerendered at build). Auth is not done here; see src/proxy.ts.
export function handle<C>(fn: Handler<C>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    await connection();
    try {
      const out = await fn(req, ctx);
      if (out instanceof Response) return out;
      if (out === undefined) return new Response(null, { status: 204 });
      return Response.json(out);
    } catch (e) {
      if (e instanceof UpstreamError) {
        // Upstream 4xx and 503 (not configured / unavailable) are passed through; other 5xx and network errors become 502.
        const status = (e.status >= 400 && e.status < 500) || e.status === 503 ? e.status : 502;
        return Response.json({ error: `${e.source}: ${e.message}` }, { status });
      }
      console.error(e);
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
  };
}
