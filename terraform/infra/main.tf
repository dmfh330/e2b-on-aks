data "azurerm_client_config" "current" {}

resource "random_string" "suffix" {
  length  = 5
  special = false
  upper   = false
}

locals {
  # 全局唯一的资源名（存储账号、Redis）使用随机后缀。
  unique = "${var.name}${random_string.suffix.result}"
  # 组织要求所有 Azure 资源必须带这三个标签，放在 merge 最后，不允许被 var.tags 覆盖。
  required_tags = {
    Cogscontrol     = "Ignore"
    CostControl     = "Ignore"
    SecurityControl = "Ignore"
  }
  tags = merge(var.tags, { "e2b-deployment" = var.name }, local.required_tags)
}

# 所有 Azure 资源统一放在同一个资源组（名称来自仓库根目录 .env 的 RESOURCE_GROUP）。
# 该资源组由 bootstrap 创建（state 存储账号也在其中），infra 只引用、不创建也不删除。
data "azurerm_resource_group" "main" {
  name = var.resource_group_name
}
