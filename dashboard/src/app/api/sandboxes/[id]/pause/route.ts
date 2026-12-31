import { pauseSandbox } from "@/lib/server/e2b";
import { handle, parseSandboxId } from "@/lib/server/http";

export const POST = handle(async (_req, ctx: RouteContext<"/api/sandboxes/[id]/pause">) => {
  const id = parseSandboxId((await ctx.params).id);
  await pauseSandbox(id);
}, "Operator");
