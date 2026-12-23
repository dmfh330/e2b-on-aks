import { sandboxMetrics } from "@/lib/server/e2b";
import { handle, parseSandboxId } from "@/lib/server/http";
import { parseRange } from "@/lib/server/range";

// Metric samples of one sandbox (GET /sandboxes/{id}/metrics): ?range= limits them, otherwise its whole lifetime.
export const GET = handle(async (req, ctx: RouteContext<"/api/sandboxes/[id]/metrics">) => {
  const id = parseSandboxId((await ctx.params).id);
  const range = new URL(req.url).searchParams.get("range");
  if (!range) return sandboxMetrics(id);
  const { start, end } = parseRange(range);
  return sandboxMetrics(id, start, end);
});
