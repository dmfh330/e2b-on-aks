import { buildWindow, changeWindow } from "@/lib/server/build-window";
import { handle, UpstreamError } from "@/lib/server/http";

function enabled() {
  if (process.env.DASHBOARD_AUTH_MODE !== "entra" || process.env.DASHBOARD_BUILD_CONTROL !== "true") {
    throw new UpstreamError("Build pool", 404, "Dashboard build control is disabled");
  }
}

export const GET = handle(async () => {
  enabled();
  return buildWindow();
});

export const POST = handle(async (req) => {
  enabled();
  await changeWindow(await req.json().catch(() => null));
}, "Administrator");
