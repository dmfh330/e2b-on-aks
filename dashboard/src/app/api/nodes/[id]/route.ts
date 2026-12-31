import { listNodes, setNodeStatus } from "@/lib/server/e2b";
import { managedStandby } from "@/lib/node-capacity";
import { handle } from "@/lib/server/http";
import type { NodeStatus } from "@/lib/types";

// Only the three operational statuses are exposed: ready (accepts new sandboxes), standby (stops accepting, keeps existing), draining.
const SETTABLE: NodeStatus[] = ["ready", "standby", "draining"];

export const POST = handle(async (req, ctx: RouteContext<"/api/nodes/[id]">) => {
  const { id } = await ctx.params;
  const { status } = (await req.json().catch(() => ({}))) as { status?: NodeStatus };
  if (!status || !SETTABLE.includes(status)) {
    return Response.json({ error: `status must be one of ${SETTABLE.join(" / ")}` }, { status: 400 });
  }
  const node = (await listNodes()).find((n) => n.id === id);
  if (!node) return Response.json({ error: "Node not found" }, { status: 404 });
  if (managedStandby(node)) {
    return Response.json({ error: "The standby owner must release this node before its status can change." }, { status: 409 });
  }
  await setNodeStatus(id, status);
}, "Operator");
