import { dbTable } from "@/lib/server/db";
import { handle } from "@/lib/server/http";

export const GET = handle(async (_req, ctx: RouteContext<"/api/db/[schema]/[table]">) => {
  const { schema, table } = await ctx.params;
  return dbTable(schema, table);
}, "Administrator");
