# 一次性创建统一资源组和 Terraform 远程 state 存储（本模块自身使用本地 state）。
# 本方案的所有 Azure 资源都放在这一个资源组中（名称来自仓库根目录 .env 的 RESOURCE_GROUP，默认 e2b-on-aks）：
# 资源组由本模块创建，infra 通过 data source 引用它并在其中创建其余全部资源。
# 共享密钥被禁用，infra/platform 两个根模块通过 Entra ID（use_azuread_auth）读写 state。

data "azurerm_client_config" "current" {}

locals {
  # 组织要求所有 Azure 资源必须带这三个标签，放在 merge 最后，不允许被 var.tags 覆盖。
  required_tags = {
    Cogscontrol     = "Ignore"
    CostControl     = "Ignore"
    SecurityControl = "Ignore"
  }
  tags = merge(var.tags, local.required_tags)
}

resource "random_string" "suffix" {
  length  = 6
  special = false
  upper   = false
}

resource "azurerm_resource_group" "main" {
  name     = var.resource_group_name
  location = var.location
  tags     = local.tags
}

resource "azurerm_storage_account" "state" {
  name                            = "e2btfstate${random_string.suffix.result}"
  resource_group_name             = azurerm_resource_group.main.name
  location                        = azurerm_resource_group.main.location
  account_tier                    = "Standard"
  account_replication_type        = "ZRS"
  min_tls_version                 = "TLS1_2"
  shared_access_key_enabled       = false
  public_network_access           = var.private_endpoint == null ? "Enabled" : "Disabled"
  allow_nested_items_to_be_public = false
  default_to_oauth_authentication = true
  tags                            = local.tags

  blob_properties {
    versioning_enabled = true

    delete_retention_policy {
      days = 14
    }

    container_delete_retention_policy {
      days = 14
    }
  }
}

# 运行 Terraform 的身份需要数据面权限才能读写 state blob。
resource "azurerm_role_assignment" "state_writer" {
  scope                = azurerm_storage_account.state.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = data.azurerm_client_config.current.object_id
}

resource "azurerm_storage_container" "state" {
  name                  = "tfstate"
  storage_account_id    = azurerm_storage_account.state.id
  container_access_type = "private"

  depends_on = [azurerm_role_assignment.state_writer]
}

resource "azurerm_private_endpoint" "state" {
  count               = var.private_endpoint == null ? 0 : 1
  name                = "pe-${azurerm_storage_account.state.name}-blob"
  resource_group_name = azurerm_resource_group.main.name
  location            = var.private_endpoint.location
  subnet_id           = var.private_endpoint.subnet_id
  tags                = local.tags

  private_service_connection {
    name                           = "blob"
    private_connection_resource_id = azurerm_storage_account.state.id
    subresource_names              = ["blob"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "blob"
    private_dns_zone_ids = [var.private_endpoint.private_dns_zone_id]
  }
}
