import { withAbuseAssessments } from "@/lib/server/abuse-monitoring";
import { getSandbox, killSandbox } from "@/lib/server/e2b";
import { handle, parseSandboxId } from "@/lib/server/http";

// Sandbox details without secrets; null once the sandbox is gone (its metrics and logs stay readable).
export const GET = handle(async (_req, ctx: RouteContext<"/api/sandboxes/[id]">) => {
  const id = parseSandboxId((await ctx.params).id);
  const sandbox = await getSandbox(id);
  if (!sandbox) return { sandbox: null };
  const [assessed] = await withAbuseAssessments([sandbox]);
  return { sandbox: assessed };
});

export const DELETE = handle(async (_req, ctx: RouteContext<"/api/sandboxes/[id]">) => {
  const id = parseSandboxId((await ctx.params).id);
  await killSandbox(id);
});
