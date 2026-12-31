import { NextResponse } from "next/server";
import { handle } from "@/lib/server/http";
import { cookieOptions, SESSION } from "@/lib/server/session";

export const GET = handle(async (req, _ctx, user) => {
  if (!new URL(req.url).searchParams.has("details")) return;
  return Response.json({ mode: user.mode, role: user.role,
    buildControl: user.mode === "entra" && process.env.DASHBOARD_BUILD_CONTROL === "true" },
  { headers: { "Cache-Control": "no-store" } });
});

export const DELETE = handle(async () => {
  const response = new NextResponse(null, { status: 204 });
  response.cookies.set(SESSION, "", { ...cookieOptions, maxAge: 0 });
  return response;
}, "Viewer");
