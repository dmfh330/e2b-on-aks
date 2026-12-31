import { NextResponse, type NextRequest } from "next/server";
import { extractBearer, isValidToken } from "@/lib/server/auth";
import { audit, clientIp, isBlocked, recordFailure } from "@/lib/server/throttle";

// Cheap early checks. The route wrapper validates identity and permissions before reading any data.
const PUBLIC_API = new Set(["/api/healthz", "/api/auth-mode"]);

export function proxy(req: NextRequest) {
  if (PUBLIC_API.has(req.nextUrl.pathname)) return NextResponse.next();
  if (process.env.DASHBOARD_AUTH_MODE === "entra") {
    return req.cookies.has("__Host-e2b-console") ? NextResponse.next()
      : NextResponse.json({ error: "Sign in with Microsoft" }, { status: 401 });
  }
  const ip = clientIp(req.headers.get("x-forwarded-for"));
  if (isBlocked(ip)) {
    return NextResponse.json({ error: "Too many failed attempts, try again in a few minutes" }, { status: 429 });
  }
  const token = extractBearer(req.headers.get("authorization"));
  if (isValidToken(token)) return NextResponse.next();
  // A missing token is not a guess (signed-out tabs keep polling).
  if (token) {
    recordFailure(ip);
    audit("auth_failed", ip, req.method, req.nextUrl.pathname);
  }
  return NextResponse.json(
    { error: "Unauthorized: missing or invalid dashboard token" },
    { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
  );
}

export const config = {
  matcher: "/api/:path*",
};
