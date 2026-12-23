# ---- Azure Managed Redis（私有终结点，TLS，端口 10000） ----

resource "azurerm_managed_redis" "main" {
  name                      = "redis-${local.unique}"
  resource_group_name       = data.azurerm_resource_group.main.name
  location                  = coalesce(var.redis_location, var.location)
  sku_name                  = var.redis_sku
  high_availability_enabled = var.redis_high_availability
  public_network_access     = "Disabled"
  tags                      = local.tags

  default_database {
    # E2B 用单端点 REDIS_URL；NoCluster 避免多键命令的 CROSSSLOT 限制。
    clustering_policy                  = "NoCluster"
    client_protocol                    = "Encrypted"
    eviction_policy                    = "NoEviction"
    access_keys_authentication_enabled = true
  }
}

resource "azurerm_private_dns_zone" "redis" {
  name                = "privatelink.redis.azure.net"
  resource_group_name = data.azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_private_dns_zone_virtual_network_link" "redis" {
  name                = "redis"
  private_dns_zone_id = azurerm_private_dns_zone.redis.id
  virtual_network_id  = azurerm_virtual_network.main.id
  tags                = local.tags
}

resource "azurerm_private_endpoint" "redis" {
  name                = "pe-${var.name}-redis"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  subnet_id           = azurerm_subnet.private_endpoint.id
  tags                = local.tags

  private_service_connection {
    name                           = "redis"
    private_connection_resource_id = azurerm_managed_redis.main.id
    subresource_names              = ["redisEnterprise"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "redis"
    private_dns_zone_ids = [azurerm_private_dns_zone.redis.id]
  }
}
