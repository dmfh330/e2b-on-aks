import { sandboxDiskIO } from "@/lib/server/disk-io";
import { handle, parseSandboxId } from "@/lib/server/http";
import { parseRange } from "@/lib/server/range";

// Host-side disk I/O of one sandbox (ClickHouse, from sandbox-node-collector): ?range= limits it, otherwise its whole
// retained lifetime.
export const GET = handle(async (req, ctx: RouteContext<"/api/sandboxes/[id]/disk-io">) => {
  const id = parseSandboxId((await ctx.params).id);
  const range = new URL(req.url).searchParams.get("range");
  if (!range) return sandboxDiskIO(id);
  const { start, end } = parseRange(range);
  return sandboxDiskIO(id, { start, end });
});
