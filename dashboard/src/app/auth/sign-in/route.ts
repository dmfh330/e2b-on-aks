import { connection, NextResponse } from "next/server";
import { startLogin } from "@/lib/server/entra";
import { authMode, cookieOptions, FLOW } from "@/lib/server/session";

export async function GET() {
  await connection();
  if (authMode() !== "entra") return new Response(null, { status: 404 });
  try {
    const login = await startLogin();
    const response = NextResponse.redirect(login.url, 303);
    response.headers.set("Cache-Control", "no-store");
    response.cookies.set(FLOW, login.cookie, { ...cookieOptions, maxAge: 600 });
    return response;
  } catch {
    return new Response("Microsoft sign-in is temporarily unavailable. Contact your administrator.", { status: 503 });
  }
}
