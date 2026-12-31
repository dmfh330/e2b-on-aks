# The existing in-cluster reaper owns all Azure pool operations. The console only gets
# ConfigMap access in one dedicated namespace, never ARM write or cluster-admin permissions.
resource "azurerm_role_definition" "build_control" {
  count       = var.dashboard_build_control ? 1 : 0
  name        = "${var.name}-build-window-${substr(sha1(local.infra.cluster_id), 0, 8)}"
  scope       = data.azurerm_resource_group.main.id
  description = "Read build status and request a bounded build window."
  permissions {
    data_actions = [
      "Microsoft.ContainerService/managedClusters/configmaps/read",
      "Microsoft.ContainerService/managedClusters/configmaps/write",
    ]
  }
  assignable_scopes = [data.azurerm_resource_group.main.id]
}

resource "azurerm_role_assignment" "build_control" {
  count              = var.dashboard_build_control ? 1 : 0
  scope              = "${local.infra.cluster_id}/namespaces/e2b-build-control"
  role_definition_id = azurerm_role_definition.build_control[0].role_definition_resource_id
  principal_id       = azurerm_user_assigned_identity.dashboard.principal_id
  principal_type     = "ServicePrincipal"
}
