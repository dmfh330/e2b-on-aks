variable "subscription_id" {
  description = "部署所在的 Azure 订阅 ID。"
  type        = string
}

variable "location" {
  description = "资源组和 state 存储账号所在区域，建议与 infra 的 location 一致。"
  type        = string
  default     = "eastus2"
}

variable "resource_group_name" {
  description = "所有 Azure 资源（state 存储账号以及 infra 创建的全部资源）所在的同一个资源组，由本模块创建。scripts/deploy.sh 从仓库根目录 .env 的 RESOURCE_GROUP 读取，并通过 TF_VAR_resource_group_name 传入。"
  type        = string
  default     = "e2b-on-aks"

  validation {
    condition     = can(regex("^[-\\w.()]{1,80}$", var.resource_group_name)) && !endswith(var.resource_group_name, ".")
    error_message = "resource_group_name 只能包含字母、数字、-_.()，长度 1-80，且不能以 . 结尾。"
  }
}

variable "tags" {
  description = "附加标签。Cogscontrol/CostControl/SecurityControl = Ignore 为强制标签，始终会加上且不可覆盖。"
  type        = map(string)
  default     = { project = "e2b-on-aks" }
}

# 组织策略可能强制存储账号 publicNetworkAccess=Disabled，此时部署机需经私有终结点访问 state。
variable "private_endpoint" {
  description = "可选：在部署机所在 VNet 为 state 账号创建 blob 私有终结点。location 必须与该子网所在 VNet 区域一致。"
  type = object({
    subnet_id           = string
    location            = string
    private_dns_zone_id = string # privatelink.blob.core.windows.net，且已链接到该 VNet
  })
  default = null
}
