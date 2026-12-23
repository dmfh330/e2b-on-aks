import "server-only";
import { DefaultAzureCredential } from "@azure/identity";
import { ResourceManagementClient } from "@azure/arm-resources";
import { ContainerServiceClient } from "@azure/arm-containerservice";
import { config } from "./config";
import { UpstreamError } from "./http";
import type { AzureResource, AzureSummary, NodePool } from "@/lib/types";

// Reads resources and AKS node pools in the deployment resource group via Azure Resource Manager.
// The Container App uses a user-assigned managed identity (AZURE_CLIENT_ID) with Reader on that resource group only;
// for local dev, DefaultAzureCredential reuses az login.
let credential: DefaultAzureCredential | undefined;
const cred = () => (credential ??= new DefaultAzureCredential());

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

function wrap(e: unknown): never {
  const status = (e as { statusCode?: number }).statusCode ?? 502;
  throw new UpstreamError("Azure", status, e instanceof Error ? e.message : String(e));
}

export async function azureSummary(): Promise<AzureSummary> {
  const { subscriptionId, resourceGroup, aksCluster } = config().azure;
  if (!subscriptionId || !resourceGroup) {
    return { enabled: false, reason: "AZURE_SUBSCRIPTION_ID / AZURE_RESOURCE_GROUP not configured" };
  }

  const arm = new ResourceManagementClient(cred(), subscriptionId);
  const resources: AzureResource[] = await collect(
    arm.resources.listByResourceGroup(resourceGroup, { expand: "provisioningState" }),
  )
    .then((list) =>
      list.map((r) => ({
        id: r.id ?? "",
        name: r.name ?? "",
        type: r.type ?? "",
        location: r.location,
        sku: r.sku?.name,
        provisioningState: r.provisioningState,
        tags: r.tags ?? {},
      })),
    )
    .catch(wrap);
  resources.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));

  let cluster: Extract<AzureSummary, { enabled: true }>["cluster"];
  if (aksCluster) {
    const aks = new ContainerServiceClient(cred(), subscriptionId);
    const [mc, pools] = await Promise.all([
      aks.managedClusters.get(resourceGroup, aksCluster),
      collect(aks.agentPools.list(resourceGroup, aksCluster)),
    ]).catch(wrap);
    cluster = {
      name: aksCluster,
      kubernetesVersion: mc.currentKubernetesVersion ?? mc.kubernetesVersion,
      provisioningState: mc.provisioningState,
      powerState: mc.powerState?.code,
      nodePools: pools.map(
        (p): NodePool => ({
          name: p.name ?? "",
          mode: p.mode,
          vmSize: p.vmSize,
          count: p.count,
          minCount: p.minCount,
          maxCount: p.maxCount,
          autoScaling: p.enableAutoScaling,
          powerState: p.powerState?.code,
          provisioningState: p.provisioningState,
          orchestratorVersion: p.currentOrchestratorVersion ?? p.orchestratorVersion,
        }),
      ),
    };
  }

  return { enabled: true, subscriptionId, resourceGroup, resources, cluster };
}
