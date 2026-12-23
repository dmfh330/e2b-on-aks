import { connection } from "next/server";

// Used by the login page to validate a token: reaching here means the proxy accepted it.
export async function GET() {
  await connection();
  return new Response(null, { status: 204 });
}
