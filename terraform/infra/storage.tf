# 模板与快照存储。多节点的前提：任意节点构建/暂停产生的文件，其他节点都能读取。
#
# 共享密钥禁用，所有访问都走 Entra ID。节点经 VNet 内的 blob 私有终结点访问。
# SDK 构建模板时上传本地文件（COPY）使用 template-manager 签发的用户委托 SAS，由客户端直接写 Blob。
# 客户端在 VNet 外时需要 storage_public_network_access=true；设置 private_endpoint（STATE_PE_*）后，
# 部署机 VNet 内的客户端经下方 blob_client 私有终结点上传，可关闭公网，见 docs/zh/deployment.md。
resource "azurerm_storage_account" "main" {
  name                            = "st${local.unique}"
  resource_group_name             = data.azurerm_resource_group.main.name
  location                        = var.location
  account_tier                    = "Standard"
  account_replication_type        = var.storage_replication
  account_kind                    = "StorageV2"
  min_tls_version                 = "TLS1_2"
  https_traffic_only_enabled      = true
  shared_access_key_enabled       = false
  local_user_enabled              = false
  allow_nested_items_to_be_public = false
  default_to_oauth_authentication = true
  public_network_access           = var.storage_public_network_access ? "Enabled" : "Disabled"
  tags                            = local.tags

  blob_properties {
    delete_retention_policy {
      days = 7
    }
    container_delete_retention_policy {
      days = 7
    }
  }
}

resource "azurerm_storage_container" "templates" {
  name                  = "templates"
  storage_account_id    = azurerm_storage_account.main.id
  container_access_type = "private"
}

resource "azurerm_storage_container" "build_cache" {
  name                  = "build-cache"
  storage_account_id    = azurerm_storage_account.main.id
  container_access_type = "private"
}

# 构建缓存可再生，30 天未修改即删除。
resource "azurerm_storage_management_policy" "main" {
  storage_account_id = azurerm_storage_account.main.id

  rule {
    name    = "expire-build-cache"
    enabled = true

    filters {
      blob_types   = ["blockBlob"]
      prefix_match = ["${azurerm_storage_container.build_cache.name}/"]
    }

    actions {
      base_blob {
        delete_after_days_since_modification_greater_than = 30
      }
    }
  }
}

# Storage Blob Data Contributor 包含 generateUserDelegationKey，orchestrator 用它签发上传 SAS。
resource "azurerm_role_assignment" "kubelet_blob" {
  scope                = azurerm_storage_account.main.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.kubelet.principal_id
}

# 运维排障用（az storage blob list --auth-mode login）。
resource "azurerm_role_assignment" "deployer_blob" {
  scope                = azurerm_storage_account.main.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = data.azurerm_client_config.current.object_id
}

# ---- 节点到 Blob 的私有链路 ----

resource "azurerm_private_dns_zone" "blob" {
  name                = "privatelink.blob.core.windows.net"
  resource_group_name = data.azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_private_dns_zone_virtual_network_link" "blob" {
  name                = "blob"
  private_dns_zone_id = azurerm_private_dns_zone.blob.id
  virtual_network_id  = azurerm_virtual_network.main.id
  tags                = local.tags
}

resource "azurerm_private_endpoint" "blob" {
  name                = "pe-${var.name}-blob"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  subnet_id           = azurerm_subnet.private_endpoint.id
  tags                = local.tags

  private_service_connection {
    name                           = "blob"
    private_connection_resource_id = azurerm_storage_account.main.id
    subresource_names              = ["blob"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "blob"
    private_dns_zone_ids = [azurerm_private_dns_zone.blob.id]
  }
}

# 部署机/SDK 客户端所在 VNet 的私有终结点（复用 .env 的 STATE_PE_*）。SDK 构建模板时由客户端直接把 COPY 文件
# 上传到 https://<账号>.blob.core.windows.net 的 SAS 地址；有了这个终结点，该 VNet 内的客户端走私网，
# 运行时账号不再依赖公网访问。VNet 之外的客户端仍需公网或 VPN。
resource "azurerm_private_endpoint" "blob_client" {
  count               = var.private_endpoint == null ? 0 : 1
  name                = "pe-${var.name}-blob-client"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.private_endpoint.location
  subnet_id           = var.private_endpoint.subnet_id
  tags                = local.tags

  private_service_connection {
    name                           = "blob"
    private_connection_resource_id = azurerm_storage_account.main.id
    subresource_names              = ["blob"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "blob"
    private_dns_zone_ids = [var.private_endpoint.private_dns_zone_id]
  }
}
