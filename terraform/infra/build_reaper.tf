# 构建池空闲回收：集群内 CronJob 通过 Workload Identity 停止 build 节点池（见 docs/zh/operations.md「构建池自动回收」）。
# 只授予读取集群、读写节点池及加入 sandbox 子网的最小权限；Workload Identity 和自定义角色不产生费用。
locals {
  build_reaper_enabled = var.build_pool_auto_stop_minutes > 0
}

resource "azurerm_user_assigned_identity" "build_reaper" {
  count               = local.build_reaper_enabled ? 1 : 0
  name                = "id-${var.name}-build-reaper"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  tags                = local.tags
}

resource "azurerm_role_definition" "build_reaper" {
  count       = local.build_reaper_enabled ? 1 : 0
  name        = "${var.name}-build-pool-stopper-${substr(sha1(azurerm_kubernetes_cluster.main.id), 0, 8)}"
  scope       = azurerm_kubernetes_cluster.main.id
  description = "Stop the E2B build node pool when idle."

  permissions {
    actions = [
      "Microsoft.ContainerService/managedClusters/read",
      "Microsoft.ContainerService/managedClusters/agentPools/read",
      "Microsoft.ContainerService/managedClusters/agentPools/write",
      # PUT 节点池时 ARM 会校验关联子网的加入权限。
      "Microsoft.Network/virtualNetworks/subnets/join/action",
    ]
  }

  assignable_scopes = [azurerm_kubernetes_cluster.main.id, azurerm_subnet.sandbox.id]
}

resource "azurerm_role_assignment" "build_reaper" {
  count              = local.build_reaper_enabled ? 1 : 0
  scope              = azurerm_kubernetes_cluster.main.id
  role_definition_id = azurerm_role_definition.build_reaper[0].role_definition_resource_id
  principal_id       = azurerm_user_assigned_identity.build_reaper[0].principal_id
}

resource "azurerm_role_assignment" "build_reaper_subnet" {
  count              = local.build_reaper_enabled ? 1 : 0
  scope              = azurerm_subnet.sandbox.id
  role_definition_id = azurerm_role_definition.build_reaper[0].role_definition_resource_id
  principal_id       = azurerm_user_assigned_identity.build_reaper[0].principal_id
}

resource "azurerm_federated_identity_credential" "build_reaper" {
  count                     = local.build_reaper_enabled ? 1 : 0
  name                      = "build-pool-reaper"
  user_assigned_identity_id = azurerm_user_assigned_identity.build_reaper[0].id
  audience                  = ["api://AzureADTokenExchange"]
  issuer                    = azurerm_kubernetes_cluster.main.oidc_issuer_url
  subject                   = "system:serviceaccount:e2b:build-pool-reaper"
}
