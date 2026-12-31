mock_provider "azurerm" {
  mock_data "azurerm_resource_group" {
    defaults = { id = "/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/e2b-on-aks" }
  }
}
mock_provider "random" {}
mock_provider "azuread" {}

variables {
  subscription_id            = "00000000-0000-4000-8000-000000000000"
  state_storage_account_name = "teststate"
  postgres_connection_string = "postgresql://example.invalid/e2b"
}

override_data {
  target = data.terraform_remote_state.infra
  values = {
    outputs = {
      location            = "eastus2"
      resource_group_name = "e2b-on-aks"
      dashboard_subnet_id = "/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/e2b-on-aks/providers/Microsoft.Network/virtualNetworks/vnet-e2b/subnets/snet-dashboard"
      cluster_name        = "aks-e2b"
      aks_egress_ip       = "192.0.2.11"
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
    }
  }
}

run "no_implicit_aks_egress" {
  command         = plan
  expect_failures = [azurerm_container_app.dashboard]
}

run "disabled_database" {
  command = plan
  variables { dashboard_postgres_mode = "disabled" }
  assert {
    condition     = length(azuread_application.dashboard) == 0 && length(azuread_service_principal.dashboard) == 0 && output.dashboard_auth_mode == "token"
    error_message = "Legacy deployments do not provision Entra apps."
  }
  assert {
    condition = (
      output.dashboard_outbound_ip == null && output.dashboard_outbound_type == "containerApps" &&
      !contains(azurerm_container_app.dashboard.secret[*].name, "postgres-connection-string") &&
      !contains(azurerm_container_app.dashboard.template[0].container[0].env[*].name, "POSTGRES_CONNECTION_STRING")
    )
    error_message = "关闭直连后不应注入 PostgreSQL 凭据，也不能把 AKS 出口当作 Dashboard 的固定出口。"
  }
}

run "private_database" {
  command = plan
  variables { dashboard_postgres_mode = "private" }
  assert {
    condition     = output.dashboard_outbound_ip == null && contains(azurerm_container_app.dashboard.template[0].container[0].env[*].name, "POSTGRES_CONNECTION_STRING")
    error_message = "已确认私网连通时，Dashboard 应继续访问 PostgreSQL。"
  }
  assert {
    condition = (
      contains(azurerm_container_app.dashboard.template[0].container[0].env[*].name, "CONFIG_REVISION") &&
      issensitive(terraform_data.secret_revision.triggers_replace) && issensitive(output.dashboard_token)
    )
    error_message = "Dashboard secret changes must trigger a revision without printing secrets."
  }
}

run "retained_gateway_uses_its_own_ip" {
  command = plan
  override_data {
    target = data.terraform_remote_state.infra
    values = {
      outputs = {
        location            = "eastus2"
        resource_group_name = "e2b-on-aks"
        dashboard_subnet_id = "/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/e2b-on-aks/providers/Microsoft.Network/virtualNetworks/vnet-e2b/subnets/snet-dashboard"
        cluster_name        = "aks-e2b"
        aks_egress_ip       = "192.0.2.11"
        nat_egress_ip       = "192.0.2.10"
      }
    }
  }
  assert {
    condition     = output.dashboard_outbound_type == "natGateway" && output.dashboard_outbound_ip == "192.0.2.10"
    error_message = "AKS 切换到 LB 时，保留的 NAT 仍是 Dashboard 的出口。"
  }
  assert {
    condition     = azurerm_container_app.dashboard.template[0].min_replicas == 0 && azurerm_container_app.dashboard.template[0].max_replicas == 1 && azurerm_container_app.dashboard.ingress[0].external_enabled
    error_message = "Dashboard 默认应允许缩零并能通过 HTTP 入口唤醒，最大 1 个副本。"
  }
}
