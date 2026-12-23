import { sandboxLogs } from "@/lib/server/e2b";
import { badRequest, handle, parseSandboxId } from "@/lib/server/http";
import type { LogDirection, LogLevel } from "@/lib/types";

const LEVELS: LogLevel[] = ["debug", "info", "warn", "error"];
const DIRECTIONS: LogDirection[] = ["forward", "backward"];

// Sandbox logs (GET /v2/sandboxes/{id}/logs). Query: cursor (unix ms), limit (1-1000), direction, level, search.
export const GET = handle(async (req, ctx: RouteContext<"/api/sandboxes/[id]/logs">) => {
  const id = parseSandboxId((await ctx.params).id);
  const p = new URL(req.url).searchParams;
  const level = p.get("level") || undefined;
  const direction = p.get("direction") || undefined;
  const cursor = p.get("cursor") ? Number(p.get("cursor")) : undefined;
  const limit = p.get("limit") ? Number(p.get("limit")) : 200;
  if (level && !LEVELS.includes(level as LogLevel)) throw badRequest("invalid level");
  if (direction && !DIRECTIONS.includes(direction as LogDirection)) throw badRequest("invalid direction");
  if (cursor !== undefined && !Number.isFinite(cursor)) throw badRequest("invalid cursor");
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw badRequest("limit must be between 1 and 1000");
  return sandboxLogs(id, {
    cursor,
    limit,
    direction: direction as LogDirection | undefined,
    level: level as LogLevel | undefined,
    search: p.get("search")?.slice(0, 256),
  });
});
