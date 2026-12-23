# 可选：外部 PostgreSQL Flexible Server 的私有终结点。组织策略关闭数据库公网后，API、db-migrator 和 Dashboard
# 仍能经本 VNet 私网访问。连接串主机名不变：链接到本 VNet 的 privatelink 区域会把它解析成私网 IP。
# 服务器本身的公网设置不变，也不影响其他使用方。
locals {
  postgres_private = var.postgres_server_id != ""
}

resource "azurerm_private_dns_zone" "postgres" {
  count               = local.postgres_private ? 1 : 0
  name                = "privatelink.postgres.database.azure.com"
  resource_group_name = data.azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_private_dns_zone_virtual_network_link" "postgres" {
  count               = local.postgres_private ? 1 : 0
  name                = "postgres"
  private_dns_zone_id = azurerm_private_dns_zone.postgres[0].id
  virtual_network_id  = azurerm_virtual_network.main.id
  tags                = local.tags
}

resource "azurerm_private_endpoint" "postgres" {
  count               = local.postgres_private ? 1 : 0
  name                = "pe-${var.name}-postgres"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  subnet_id           = azurerm_subnet.private_endpoint.id
  tags                = local.tags

  private_service_connection {
    name                           = "postgres"
    private_connection_resource_id = var.postgres_server_id
    subresource_names              = ["postgresqlServer"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "postgres"
    private_dns_zone_ids = [azurerm_private_dns_zone.postgres[0].id]
  }
}
