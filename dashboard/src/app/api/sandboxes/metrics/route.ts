import { latestSandboxMetrics, listSandboxes } from "@/lib/server/e2b";
import { handle } from "@/lib/server/http";

// Latest CPU / memory / disk sample of every running sandbox (GET /sandboxes/metrics).
export const GET = handle(async () => {
  const running = await listSandboxes(["running"]);
  return latestSandboxMetrics(running.map((s) => s.sandboxID));
});
