variable "subscription_id" {
  description = "部署所在的 Azure 订阅 ID。"
  type        = string
}

variable "resource_group_name" {
  description = "所有 Azure 资源所在的资源组（须已由 bootstrap 创建）。scripts/deploy.sh 从仓库根目录 .env 的 RESOURCE_GROUP 读取，并通过 TF_VAR_resource_group_name 传入。"
  type        = string
  default     = "e2b-on-aks"

  validation {
    # AKS 节点资源组名为 <resource_group_name>-aks-nodes，资源组名上限 90 字符。
    condition     = can(regex("^[-\\w.()]{1,80}$", var.resource_group_name)) && !endswith(var.resource_group_name, ".")
    error_message = "resource_group_name 只能包含字母、数字、-_.()，长度 1-80，且不能以 . 结尾。"
  }
}

variable "location" {
  description = "部署区域。默认需提供 Dsv6（orch）和 Ddsv6（build）系列的配额。"
  type        = string
  default     = "eastus2"
}

variable "name" {
  description = "资源名前缀，只能是小写字母和数字，3-12 个字符。"
  type        = string
  default     = "e2b"

  validation {
    condition     = can(regex("^[a-z][a-z0-9]{2,11}$", var.name))
    error_message = "name 必须是 3-12 个小写字母或数字，并以字母开头。"
  }
}

variable "domain" {
  description = "E2B 对外域名（例如 e2b.example.com）。为空时不创建 DNS 区域和证书身份，platform 会退回到 <IP>.sslip.io + HTTP。"
  type        = string
  default     = ""
}

variable "tags" {
  description = "附加标签。Cogscontrol/CostControl/SecurityControl = Ignore 为强制标签，始终会加上且不可覆盖。"
  type        = map(string)
  default     = { project = "e2b-on-aks" }
}

# ---- 网络 ----

variable "aks_outbound_type" {
  description = "AKS 出网方式。默认与 Dashboard 共享 NAT，也可使用 Standard LB 独立的静态出口 IP。"
  type        = string
  default     = "userAssignedNATGateway"

  validation {
    condition     = contains(["userAssignedNATGateway", "loadBalancer"], var.aks_outbound_type)
    error_message = "aks_outbound_type 只能是 userAssignedNATGateway 或 loadBalancer。"
  }
}

variable "egress_migration" {
  description = "迁移期间保留两套出口地址和 Dashboard 的 NAT，便于预放行和回退。"
  type        = bool
  default     = false
}

variable "aks_lb_outbound_ports" {
  description = "负载均衡器为每台 AKS 节点分配的 SNAT 端口数，0 表示由 Azure 自动分配。"
  type        = number
  default     = 4096

  validation {
    condition     = var.aks_lb_outbound_ports >= 0 && var.aks_lb_outbound_ports <= 64000 && var.aks_lb_outbound_ports % 8 == 0
    error_message = "aks_lb_outbound_ports 必须是 0 到 64000 之间的 8 的倍数。"
  }
}

variable "vnet_cidr" {
  description = "VNet 地址空间。不要与沙箱内部网段 10.11.0.0/16、10.12.0.0/16 重叠。"
  type        = string
  default     = "10.40.0.0/16"
}

variable "subnet_cidrs" {
  type = object({
    system           = string
    sandbox          = string
    private_endpoint = string
    # Dashboard 的 Container Apps 环境（至少 /27）
    dashboard = string
  })
  default = {
    system           = "10.40.0.0/22"
    sandbox          = "10.40.4.0/22"
    private_endpoint = "10.40.9.0/24"
    dashboard        = "10.40.10.0/27"
  }
}

variable "pod_cidr" {
  type    = string
  default = "10.244.0.0/16"
}

variable "service_cidr" {
  type    = string
  default = "10.96.0.0/16"
}

variable "dns_service_ip" {
  type    = string
  default = "10.96.0.10"
}

# ---- AKS ----

variable "kubernetes_version" {
  description = "AKS 版本（主.次 即可，补丁版本由 AKS 选择）。"
  type        = string
  default     = "1.37"
}

variable "aks_cilium_enabled" {
  description = "使用 Azure CNI Powered by Cilium 数据平面和网络策略。已有集群切换前需评估节点重建。"
  type        = bool
  default     = false
}

variable "aks_availability_zones" {
  description = "Optional zone selection shared by all three pools on new clusters."
  type        = list(string)
  default     = []
  validation {
    condition = length(var.aks_availability_zones) == 0 || (
      length(distinct(var.aks_availability_zones)) == length(var.aks_availability_zones) &&
      length(var.aks_availability_zones) >= 2 && alltrue([for z in var.aks_availability_zones : contains(["1", "2", "3"], z)]) &&
      var.system_pool.min_count >= length(var.aks_availability_zones) && var.orchestrator_pool.min_count >= length(var.aks_availability_zones)
    )
    error_message = "Choose distinct zones (1, 2, 3) and at least one system and sandbox node per selected zone."
  }
}

variable "aks_sku_tier" {
  description = "AKS 控制面档位。Free 不收控制面费用（无 SLA）；Standard 约 $73/月，提供 99.95% SLA，生产建议使用。"
  type        = string
  default     = "Free"

  validation {
    condition     = contains(["Free", "Standard", "Premium"], var.aks_sku_tier)
    error_message = "aks_sku_tier 只能是 Free、Standard 或 Premium。"
  }
}

variable "api_server_authorized_ip_ranges" {
  description = "允许访问 AKS API Server 的公网 CIDR。为空表示不限制。"
  type        = list(string)
  default     = []
}

variable "system_pool" {
  description = "系统节点池：CoreDNS、ingress、api、client-proxy、ClickHouse 等。默认按最低成本选型（AMD Dasv6，无需嵌套虚拟化）。"
  type = object({
    vm_size   = string
    min_count = number
    max_count = number
  })
  default = {
    vm_size   = "Standard_D4as_v6"
    min_count = 1
    max_count = 2
  }
}

variable "orchestrator_pool" {
  description = "沙箱节点池：每个节点运行一个 orchestrator（Firecracker）。VM 必须支持嵌套虚拟化。"
  type = object({
    vm_size          = string
    min_count        = number
    max_count        = number
    rotation_enabled = optional(bool, false)
  })
  default = {
    vm_size   = "Standard_D4s_v6"
    min_count = 2
    max_count = 3
  }

  validation {
    condition     = var.orchestrator_pool.min_count >= 2
    error_message = "多节点部署要求 orchestrator 节点池至少 2 个节点。"
  }
}

variable "builder_pool" {
  description = "模板构建节点池：运行 template-manager。与 orchestrator 共用 5008 端口，因此独立成池。"
  type = object({
    vm_size   = string
    min_count = number
    max_count = number
  })
  default = {
    vm_size   = "Standard_D4ds_v6"
    min_count = 1
    max_count = 1
  }
}

variable "admin_group_object_ids" {
  description = "获得 AKS 集群管理员（Azure RBAC）的 Entra 组 object ID。运行 Terraform 的身份总会被授权。"
  type        = list(string)
  default     = []
}

# ---- 数据服务 ----

variable "redis_sku" {
  description = "Azure Managed Redis SKU。NoCluster 策略要求不超过 25GB 的规格。默认最小的 Balanced_B0（0.5 GB），E2B 的用量很小。"
  type        = string
  default     = "Balanced_B0"
}

variable "redis_high_availability" {
  description = "Redis 是否启用高可用（主从两个实例，费用翻倍）。默认关闭以降低成本，生产建议开启。"
  type        = bool
  default     = false
}

variable "redis_location" {
  description = "Redis 所在区域，默认与集群相同。区域容量不足（CacheCapacityUnavailable）时可改到邻近区域，私有终结点仍建在集群 VNet 中。"
  type        = string
  default     = null
}

variable "storage_replication" {
  description = "模板存储账号的冗余方式。默认 LRS（最便宜）；需要可用区级容灾时用 ZRS。"
  type        = string
  default     = "LRS"

  validation {
    condition     = contains(["LRS", "ZRS", "GRS", "GZRS"], var.storage_replication)
    error_message = "storage_replication 只能是 LRS、ZRS、GRS 或 GZRS。"
  }
}

variable "storage_public_network_access" {
  description = "模板存储账号是否允许公网访问（仅 Entra ID/SAS）。SDK 上传本地文件构建模板需要开启；组织策略强制关闭时设为 false。"
  type        = bool
  default     = true
}

variable "build_pool_auto_stop_minutes" {
  description = "build 节点池空闲多少分钟后自动停止；0 表示不自动停止。启用后提交构建前需先用 scripts/build-pool.sh start 启动并续租。"
  type        = number
  default     = 0

  validation {
    condition     = var.build_pool_auto_stop_minutes == 0 || (var.build_pool_auto_stop_minutes >= 15 && floor(var.build_pool_auto_stop_minutes) == var.build_pool_auto_stop_minutes)
    error_message = "build_pool_auto_stop_minutes 必须为 0 或不小于 15 的整数。"
  }
}

variable "node_os_maintenance_window" {
  description = "节点 OS 镜像（NodeImage 通道）每周维护窗口，UTC。窗口内节点会被重镜像，运行中的沙箱会结束。默认周日 18:00 UTC（北京时间周一 02:00）起 4 小时。"
  type = object({
    day_of_week    = string
    start_time     = string
    duration_hours = number
  })
  default = {
    day_of_week    = "Sunday"
    start_time     = "18:00"
    duration_hours = 4
  }

  validation {
    condition = (
      contains(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"], var.node_os_maintenance_window.day_of_week) &&
      can(regex("^([01][0-9]|2[0-3]):[0-5][0-9]$", var.node_os_maintenance_window.start_time)) &&
      var.node_os_maintenance_window.duration_hours >= 4 && var.node_os_maintenance_window.duration_hours <= 24
    )
    error_message = "node_os_maintenance_window：day_of_week 为英文星期名，start_time 为 HH:mm，duration_hours 为 4–24。"
  }
}

variable "private_endpoint" {
  description = "可选：部署机/SDK 客户端所在 VNet 的子网与 privatelink.blob 区域（同 bootstrap，来自 .env 的 STATE_PE_*）。设置后为运行时存储账号创建私有终结点，客户端上传 COPY 文件不再需要公网。"
  type = object({
    subnet_id           = string
    location            = string
    private_dns_zone_id = string
  })
  default = null
}

variable "postgres_server_id" {
  description = "可选：PostgreSQL Flexible Server 的资源 ID。设置后在本 VNet 创建私有终结点和 privatelink.postgres 区域，数据库公网被关闭时仍可访问。空字符串表示不创建。"
  type        = string
  default     = ""

  validation {
    condition     = var.postgres_server_id == "" || can(regex("(?i)^/subscriptions/[^/]+/resourceGroups/[^/]+/providers/Microsoft\\.DBforPostgreSQL/flexibleServers/[^/]+$", var.postgres_server_id))
    error_message = "postgres_server_id 必须为空，或是 PostgreSQL Flexible Server 的完整资源 ID。"
  }
}

variable "alert_email" {
  description = "告警收件邮箱。为空时不创建任何告警资源。"
  type        = string
  default     = ""
}
