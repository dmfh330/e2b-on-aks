import { dbOverview } from "@/lib/server/db";
import { handle } from "@/lib/server/http";

// ?counts=false lists tables with estimated row counts only (the sidebar).
export const GET = handle((req) => dbOverview({ counts: new URL(req.url).searchParams.get("counts") !== "false" }), "Administrator");
