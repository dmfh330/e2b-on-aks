# Optional single-tenant web sign-in. The Container App's user-assigned identity authenticates
# the confidential client with workload identity federation; there is no app password to store.
provider "azuread" {
  tenant_id = local.use_entra ? local.infra.tenant_id : null
}

locals {
  use_entra = var.dashboard_auth_mode == "entra"
  origin    = "https://${var.name}-dashboard.${azurerm_container_app_environment.main.default_domain}"
  app_roles = {
    Viewer        = "Read sandbox and service telemetry."
    Operator      = "View telemetry, pause sandboxes and manage unowned node states."
    Administrator = "Operate the console, terminate sandboxes and access enabled administrative features."
  }
  # Directory objects use string tags; Azure Resource Manager resources use local.tags directly.
  directory_tags = toset([for name, value in local.tags : "${name}=${value}"])
}

data "azuread_client_config" "current" {
  count = local.use_entra ? 1 : 0
}

resource "azuread_application" "dashboard" {
  count            = local.use_entra ? 1 : 0
  display_name     = "${var.name} dashboard (${local.infra.resource_group_name})"
  sign_in_audience = "AzureADMyOrg"
  owners           = [data.azuread_client_config.current[0].object_id]
  tags             = local.directory_tags

  web {
    redirect_uris = ["${local.origin}/auth/callback"]
  }

  dynamic "app_role" {
    for_each = local.app_roles
    content {
      allowed_member_types = ["User"]
      description          = app_role.value
      display_name         = app_role.key
      enabled              = true
      id                   = uuidv5("url", "urn:e2b-on-aks:dashboard:${app_role.key}")
      value                = app_role.key
    }
  }
}

resource "azuread_service_principal" "dashboard" {
  count                        = local.use_entra ? 1 : 0
  client_id                    = azuread_application.dashboard[0].client_id
  app_role_assignment_required = true
  owners                       = [data.azuread_client_config.current[0].object_id]
  tags                         = local.directory_tags
}

resource "azuread_application_federated_identity_credential" "dashboard" {
  count          = local.use_entra ? 1 : 0
  application_id = azuread_application.dashboard[0].id
  display_name   = "container-app"
  audiences      = ["api://AzureADTokenExchange"]
  issuer         = "https://login.microsoftonline.com/${local.infra.tenant_id}/v2.0"
  subject        = azurerm_user_assigned_identity.dashboard.principal_id
}

resource "azuread_app_role_assignment" "dashboard" {
  for_each            = local.use_entra ? var.dashboard_entra_roles : {}
  app_role_id         = uuidv5("url", "urn:e2b-on-aks:dashboard:${each.value}")
  principal_object_id = each.key
  resource_object_id  = azuread_service_principal.dashboard[0].object_id
}

resource "random_password" "session" {
  count   = local.use_entra ? 1 : 0
  length  = 48
  special = false
  # Applying a new assignment map signs out all current users.
  keepers = { assignment_version = sha256(jsonencode(var.dashboard_entra_roles)) }
}
