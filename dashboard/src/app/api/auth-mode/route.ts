import { connection } from "next/server";
import { authMode } from "@/lib/server/session";

export async function GET() {
  await connection();
  return Response.json({ mode: authMode() }, { headers: { "Cache-Control": "no-store" } });
}
