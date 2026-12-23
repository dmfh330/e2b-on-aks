// Azure resources of the deployment (Azure Resource Manager, read-only).

export type AzureResource = {
  id: string;
  name: string;
  type: string;
  location?: string;
  sku?: string;
  provisioningState?: string;
  tags: Record<string, string>;
};

export type NodePool = {
  name: string;
  mode?: string;
  vmSize?: string;
  count?: number;
  minCount?: number;
  maxCount?: number;
  autoScaling?: boolean;
  powerState?: string;
  provisioningState?: string;
  orchestratorVersion?: string;
};

export type AzureSummary =
  | { enabled: false; reason: string }
  | {
      enabled: true;
      subscriptionId: string;
      resourceGroup: string;
      resources: AzureResource[];
      cluster?: {
        name: string;
        kubernetesVersion?: string;
        provisioningState?: string;
        powerState?: string;
        nodePools: NodePool[];
      };
    };
