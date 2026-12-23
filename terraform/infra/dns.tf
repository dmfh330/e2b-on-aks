# 仅在提供了域名时创建：Azure DNS 区域 + cert-manager 的 Workload Identity（DNS-01 签发通配符证书）。
# 创建后需要在上级域名注册商处把 NS 委派到 output.dns_name_servers。

locals {
  dns_enabled = var.domain != ""
}

resource "azurerm_dns_zone" "main" {
  count               = local.dns_enabled ? 1 : 0
  name                = var.domain
  resource_group_name = data.azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_dns_a_record" "api" {
  count               = local.dns_enabled ? 1 : 0
  name                = "api"
  zone_name           = azurerm_dns_zone.main[0].name
  resource_group_name = data.azurerm_resource_group.main.name
  ttl                 = 300
  target_resource_id  = azurerm_public_ip.ingress.id
  tags                = local.tags
}

# 沙箱流量：<port>-<sandboxID>.<domain>
resource "azurerm_dns_a_record" "wildcard" {
  count               = local.dns_enabled ? 1 : 0
  name                = "*"
  zone_name           = azurerm_dns_zone.main[0].name
  resource_group_name = data.azurerm_resource_group.main.name
  ttl                 = 300
  target_resource_id  = azurerm_public_ip.ingress.id
  tags                = local.tags
}

resource "azurerm_user_assigned_identity" "cert_manager" {
  count               = local.dns_enabled ? 1 : 0
  name                = "id-${var.name}-cert-manager"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  tags                = local.tags
}

resource "azurerm_role_assignment" "cert_manager_dns" {
  count                = local.dns_enabled ? 1 : 0
  scope                = azurerm_dns_zone.main[0].id
  role_definition_name = "DNS Zone Contributor"
  principal_id         = azurerm_user_assigned_identity.cert_manager[0].principal_id
}

resource "azurerm_federated_identity_credential" "cert_manager" {
  count                     = local.dns_enabled ? 1 : 0
  name                      = "cert-manager"
  user_assigned_identity_id = azurerm_user_assigned_identity.cert_manager[0].id
  audience                  = ["api://AzureADTokenExchange"]
  issuer                    = azurerm_kubernetes_cluster.main.oidc_issuer_url
  subject                   = "system:serviceaccount:cert-manager:cert-manager"
}
