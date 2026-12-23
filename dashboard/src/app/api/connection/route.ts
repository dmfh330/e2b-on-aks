import { config } from "@/lib/server/config";
import { handle } from "@/lib/server/http";
import type { ConnectionInfo } from "@/lib/types";

// Public connection settings for the Quickstart examples. Never returns the team API key or admin token.
export const GET = handle(async (): Promise<ConnectionInfo> => {
  const { publicApiUrl: apiUrl, domain, sandboxUrl } = config().e2b;
  const url = new URL(apiUrl);
  const scheme = url.protocol === "http:" ? "http" : "https";
  // Fall back to the API host without its "api." prefix when E2B_DOMAIN is unset.
  const resolvedDomain = domain ?? url.hostname.replace(/^api\./, "");
  return {
    apiUrl,
    domain: resolvedDomain,
    sandboxUrl: sandboxUrl ?? noDomainSandboxUrl(scheme, resolvedDomain),
    scheme,
  };
});

// No-domain mode serves the API at http://api.<ingressIP>.sslip.io and envd at http://<ingressIP>
// (terraform/platform output sandbox_url). Derive it when E2B_SANDBOX_URL was not injected.
function noDomainSandboxUrl(scheme: string, domain: string): string | undefined {
  const ip = /^(\d{1,3}(?:\.\d{1,3}){3})\.sslip\.io$/.exec(domain)?.[1];
  return scheme === "http" && ip ? `http://${ip}` : undefined;
}
