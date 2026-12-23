import { NextResponse, type NextRequest } from "next/server";
import { extractBearer, isValidToken } from "@/lib/server/auth";
import { audit, clientIp, isBlocked, recordFailure } from "@/lib/server/throttle";

// Every /api/* request is authenticated here: it must carry Authorization: Bearer <DASHBOARD_TOKEN>.
// The only exception is /api/healthz (Container Apps health probe). Pages hold no data; all data goes through /api/*.
const PUBLIC_API = new Set(["/api/healthz"]);

export function proxy(req: NextRequest) {
  if (PUBLIC_API.has(req.nextUrl.pathname)) return NextResponse.next();
  const ip = clientIp(req.headers.get("x-forwarded-for"));
  if (isBlocked(ip)) {
    return NextResponse.json({ error: "Too many failed attempts, try again in a few minutes" }, { status: 429 });
  }
  const token = extractBearer(req.headers.get("authorization"));
  if (isValidToken(token)) {
    if (req.method !== "GET" && req.method !== "HEAD") audit("write", ip, req.method, req.nextUrl.pathname);
    return NextResponse.next();
  }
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
