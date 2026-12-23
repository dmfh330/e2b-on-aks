import { sandboxNetworkIO } from "@/lib/server/network-io";
import { handle, parseSandboxId } from "@/lib/server/http";
import { parseRange } from "@/lib/server/range";

export const GET = handle(async (req, ctx: RouteContext<"/api/sandboxes/[id]/network-io">) => {
  const id = parseSandboxId((await ctx.params).id);
  const range = new URL(req.url).searchParams.get("range");
  return sandboxNetworkIO(id, range ? parseRange(range) : undefined);
});
