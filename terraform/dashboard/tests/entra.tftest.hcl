mock_provider "azurerm" {
  mock_data "azurerm_resource_group" {
    defaults = { id = "/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/e2b-on-aks" }
  }
}
mock_provider "azuread" {
  mock_data "azuread_client_config" {
    defaults = { object_id = "44444444-4444-4444-8444-444444444444" }
  }
}
mock_provider "random" {}
variables {
  subscription_id            = "00000000-0000-4000-8000-000000000000"
  state_storage_account_name = "teststate"
  dashboard_postgres_mode    = "disabled"
  dashboard_auth_mode        = "entra"
  dashboard_entra_roles = {
    "11111111-1111-4111-8111-111111111111" = "Administrator"
    "22222222-2222-4222-8222-222222222222" = "Viewer"
  }
}
override_data {
  target = data.terraform_remote_state.infra
  values = {
    outputs = {
      tenant_id              = "33333333-3333-4333-8333-333333333333"
      location               = "eastus2"
      resource_group_name    = "e2b-on-aks"
      dashboard_subnet_id    = "/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/e2b-on-aks/providers/Microsoft.Network/virtualNetworks/vnet-e2b/subnets/snet-dashboard"
      cluster_name           = "aks-e2b"
      cluster_id             = "/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/e2b-on-aks/providers/Microsoft.ContainerService/managedClusters/aks-e2b"
      cluster_host           = "https://example.invalid"
      cluster_ca_certificate = "test"
    }
  }
}
override_data {
  target = data.terraform_remote_state.platform
  values = {
    outputs = {
      api_url                       = "https://api.example.invalid"
      api_internal_url              = "http://10.40.3.249"
      domain                        = "example.invalid"
      sandbox_url                   = ""
      admin_token                   = "test"
      team_api_key                  = "test"
      clickhouse_dashboard_password = "test"
      clickhouse_dashboard_user     = "dashboard"
      clickhouse_url                = "http://10.40.3.250:8123"
      build_control_enabled         = true
    }
  }
}

run "single_tenant_uses_federation" {
  command = plan
  assert {
    condition = (
      azuread_application.dashboard[0].sign_in_audience == "AzureADMyOrg" &&
      length(azuread_application.dashboard[0].app_role) == 3 &&
      azuread_service_principal.dashboard[0].app_role_assignment_required &&
      length(azuread_app_role_assignment.dashboard) == 2 &&
      length(azuread_application_federated_identity_credential.dashboard) == 1 &&
      output.dashboard_token == null &&
      !contains(azurerm_container_app.dashboard.template[0].container[0].env[*].name, "DASHBOARD_TOKEN") &&
      contains(azurerm_container_app.dashboard.template[0].container[0].env[*].name, "DASHBOARD_SESSION_KEY")
    )
    error_message = "Entra requires assigned app roles and must not accept the shared credential."
  }
}

run "require_administrator" {
  command = plan
  variables { dashboard_entra_roles = {} }
  expect_failures = [var.dashboard_entra_roles]
}

run "reject_dual_mode" {
  command = plan
  variables { dashboard_token = "test-token-for-validation" }
  expect_failures = [azurerm_container_app.dashboard]
}

run "limited_build_control" {
  command = plan
  variables { dashboard_build_control = true }
  assert {
    condition = (
      endswith(azurerm_role_assignment.build_control[0].scope, "/namespaces/e2b-build-control") &&
      length(azurerm_role_definition.build_control[0].permissions[0].data_actions) == 2 &&
      contains(azurerm_container_app.dashboard.template[0].container[0].env[*].name, "AKS_CA_B64")
    )
    error_message = "Restrict all Dashboard build actions to the dedicated ConfigMap namespace."
  }
}
