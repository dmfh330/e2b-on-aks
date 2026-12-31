import { connection, NextResponse, type NextRequest } from "next/server";
import { finishLogin } from "@/lib/server/entra";
import { authMode, cookieOptions, entraConfig, FLOW, SESSION } from "@/lib/server/session";
import { audit, clientIp } from "@/lib/server/throttle";

export async function GET(req: NextRequest) {
  await connection();
  if (authMode() !== "entra") return new Response(null, { status: 404 });
  const ip = clientIp(req.headers.get("x-forwarded-for"));
  const response = NextResponse.redirect(new URL("/", entraConfig().origin), 303);
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(FLOW, "", { ...cookieOptions, maxAge: 0 });
  try {
    const result = await finishLogin(req.nextUrl.search, req.cookies.get(FLOW)?.value);
    response.cookies.set(SESSION, result.cookie, { ...cookieOptions, maxAge: result.maxAge });
    audit("sign_in", ip, "GET", "/auth/callback", result.user);
  } catch {
    audit("auth_failed", ip, "GET", "/auth/callback");
    response.headers.set("Location", `${entraConfig().origin}/login?failed=1`);
    response.cookies.set(SESSION, "", { ...cookieOptions, maxAge: 0 });
  }
  return response;
}
