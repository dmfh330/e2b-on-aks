import { connection } from "next/server";

// Health probe (no token): only reports that the process is alive; never calls upstream.
export async function GET() {
  await connection();
  return Response.json({ ok: true });
}
