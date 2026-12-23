import "server-only";

// Runtime config, all from environment variables (injected by terraform/dashboard on Container Apps; see .env.example for local dev).
// Read on the server only; E2B and Azure credentials are never sent to the browser.

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

function optional(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

type Config = {
  e2b: { apiUrl: string; publicApiUrl: string; domain?: string; sandboxUrl?: string; adminToken: string; apiKey: string };
  azure: { subscriptionId?: string; resourceGroup?: string; aksCluster?: string };
  postgres: { connectionString?: string };
  clickhouse: { url?: string; user: string; password?: string };
};

let cached: Config | undefined;

export function config(): Config {
  cached ??= {
    e2b: {
      apiUrl: required("E2B_API_URL").replace(/\/+$/, ""),
      // What clients outside the VNet use (shown in the console) when E2B_API_URL is a private address.
      publicApiUrl: (optional("E2B_PUBLIC_API_URL") ?? required("E2B_API_URL")).replace(/\/+$/, ""),
      domain: optional("E2B_DOMAIN"),
      // Only set in no-domain mode (plain HTTP): the SDK then reaches envd via the ingress IP.
      sandboxUrl: optional("E2B_SANDBOX_URL")?.replace(/\/+$/, ""),
      adminToken: required("E2B_ADMIN_TOKEN"),
      apiKey: required("E2B_API_KEY"),
    },
    // Azure settings are optional: when unset, the Azure Resources page shows it is disabled; everything else still works.
    azure: {
      subscriptionId: optional("AZURE_SUBSCRIPTION_ID"),
      resourceGroup: optional("AZURE_RESOURCE_GROUP"),
      aksCluster: optional("AKS_CLUSTER_NAME"),
    },
    // Optional: the E2B PostgreSQL database for the Database pages (read-only). When unset, those pages show it is disabled.
    postgres: { connectionString: optional("POSTGRES_CONNECTION_STRING") },
    // Optional: ClickHouse HTTP endpoint (the internal load balancer inside the VNet) for the Observability page,
    // read-only user "dashboard". When unset, the ClickHouse-backed sections show they are disabled.
    clickhouse: {
      url: optional("CLICKHOUSE_URL")?.replace(/\/+$/, ""),
      user: optional("CLICKHOUSE_USER") ?? "dashboard",
      password: optional("CLICKHOUSE_PASSWORD"),
    },
  };
  return cached;
}
