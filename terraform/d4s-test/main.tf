# 临时验收池。独立本地状态，仅管理这一台节点；测试结束后必须 destroy。
terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.15"
    }
  }
}

variable "subscription_id" { type = string }
variable "resource_group_name" { type = string }
variable "name" { type = string }

provider "azurerm" {
  features {}
  subscription_id                 = var.subscription_id
  resource_provider_registrations = "none"
}

locals {
  required_tags = {
    Cogscontrol     = "Ignore"
    CostControl     = "Ignore"
    SecurityControl = "Ignore"
  }
  tags = merge({ "e2b-deployment" = var.name, purpose = "d4s-test" }, local.required_tags)
  base = "/subscriptions/${var.subscription_id}/resourceGroups/${var.resource_group_name}/providers"
}

resource "azurerm_kubernetes_cluster_node_pool" "test" {
  name                  = "d4stest"
  kubernetes_cluster_id = "${local.base}/Microsoft.ContainerService/managedClusters/aks-${var.name}"
  vnet_subnet_id        = "${local.base}/Microsoft.Network/virtualNetworks/vnet-${var.name}/subnets/snet-sandbox"
  vm_size               = "Standard_D4s_v6"
  node_count            = 1
  os_sku                = "Ubuntu2404"
  os_disk_type          = "Managed"
  os_disk_size_gb       = 128
  max_pods              = 50
  node_labels           = { "e2b.dev/role" = "orchestrator" }
  node_taints           = ["e2b.dev/role=orchestrator:NoSchedule"]
  tags                  = local.tags
}
