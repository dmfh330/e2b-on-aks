import { config } from "@/lib/server/config";
import { health, listNodes, listSandboxes, listTemplates } from "@/lib/server/e2b";
import { handle } from "@/lib/server/http";
import type { Overview } from "@/lib/types";

export const GET = handle(async (): Promise<Overview> => {
  const { publicApiUrl: apiUrl, domain } = config().e2b;
  const [healthy, nodes, sandboxes, templates] = await Promise.all([
    health(),
    listNodes(),
    listSandboxes(),
    listTemplates(),
  ]);
  return {
    apiUrl,
    domain,
    healthy,
    nodes,
    sandboxes: {
      running: sandboxes.filter((s) => s.state === "running").length,
      paused: sandboxes.filter((s) => s.state === "paused").length,
    },
    templates: templates.length,
  };
});
