import { dbRows, parseFilters } from "@/lib/server/db";
import { handle } from "@/lib/server/http";

// GET /api/db/{schema}/{table}/rows?limit=50&offset=0&sort=col&dir=asc&q=text&filters=[{"column","op","value"}]
export const GET = handle(async (req, ctx: RouteContext<"/api/db/[schema]/[table]/rows">) => {
  const { schema, table } = await ctx.params;
  const p = new URL(req.url).searchParams;
  const filters = parseFilters(p.get("filters"));
  return dbRows(schema, table, {
    limit: Number(p.get("limit") ?? 50),
    offset: Number(p.get("offset") ?? 0),
    sort: p.get("sort") ?? undefined,
    dir: p.get("dir") === "desc" ? "desc" : "asc",
    search: p.get("q") ?? undefined,
    filters,
  });
}, "Administrator");
