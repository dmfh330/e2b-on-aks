# 全部由 scripts/deploy.sh 从仓库根目录 .env 转换为 TF_VAR_* 传入。

variable "subscription_id" {
  description = "Azure 订阅 ID（.env 的 AZURE_SUBSCRIPTION_ID）。"
  type        = string
}

variable "state_resource_group_name" {
  description = "Terraform state 所在资源组（.env 的 RESOURCE_GROUP）。"
  type        = string
  default     = "e2b-on-aks"
}

variable "state_storage_account_name" {
  description = "Terraform state 存储账号（bootstrap 输出）。"
  type        = string
}

variable "name" {
  description = "资源名前缀（.env 的 NAME_PREFIX），与 infra 保持一致。"
  type        = string
  default     = "e2b"

  validation {
    condition     = can(regex("^[a-z][a-z0-9]{2,11}$", var.name))
    error_message = "name 必须是 3-12 个小写字母或数字，并以字母开头。"
  }
}

variable "tags" {
  description = "附加标签。Cogscontrol/CostControl/SecurityControl = Ignore 为强制标签，始终会加上且不可覆盖。"
  type        = map(string)
  default     = { project = "e2b-on-aks" }
}

variable "dashboard_min_replicas" {
  description = "Minimum running dashboard replicas: 0 for HTTP activation or 1 to keep warm."
  type        = number
  default     = 0
  validation {
    condition     = contains([0, 1], var.dashboard_min_replicas)
    error_message = "dashboard_min_replicas must be 0 or 1."
  }
}

variable "dashboard_token" {
  description = "浏览器访问 dashboard API 的 token（.env 的 DASHBOARD_TOKEN）。为空时自动生成，用 scripts/deploy.sh output --show-secrets 查看。"
  type        = string
  default     = ""
  sensitive   = true

  validation {
    condition     = var.dashboard_token == "" || can(regex("^[!-~]{16,}$", var.dashboard_token))
    error_message = "dashboard_token 必须为空或至少 16 个可见 ASCII 字符（不含空白）。"
  }
}

variable "dashboard_auth_mode" {
  description = "token (shared operator credential) or entra (single-tenant web application)."
  type        = string
  default     = "token"
  validation {
    condition     = contains(["token", "entra"], var.dashboard_auth_mode)
    error_message = "DASHBOARD_AUTH_MODE must be token or entra."
  }
}

variable "dashboard_entra_roles" {
  description = "Entra user or group object IDs mapped to Dashboard application roles."
  type        = map(string)
  default     = {}
  validation {
    condition = var.dashboard_auth_mode == "token" ? length(var.dashboard_entra_roles) == 0 : (
      contains(values(var.dashboard_entra_roles), "Administrator") && alltrue([
        for principal, role in var.dashboard_entra_roles :
        can(regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", principal)) &&
        contains(["Viewer", "Operator", "Administrator"], role)
      ])
    )
    error_message = "DASHBOARD_ENTRA_ROLES must be empty for token mode. Entra needs a GUID-to-role map with at least one Administrator."
  }
}

variable "dashboard_build_control" {
  description = "Let Entra administrators request a bounded build window using the in-cluster reaper."
  type        = bool
  default     = false
  validation {
    condition     = !var.dashboard_build_control || var.dashboard_auth_mode == "entra"
    error_message = "Build controls require DASHBOARD_AUTH_MODE=entra."
  }
}

variable "allowed_ip_ranges" {
  description = "允许访问 dashboard 的公网 IPv4 CIDR。为空表示不限制来源（仍需 token）。"
  type        = list(string)
  default     = []
}

variable "dashboard_postgres_mode" {
  description = "Dashboard Database 直连策略：nat 依赖固定出口，private 由部署者确认私网已连通，disabled 不注入连接串。"
  type        = string
  default     = "nat"

  validation {
    condition     = contains(["nat", "private", "disabled"], var.dashboard_postgres_mode)
    error_message = "dashboard_postgres_mode 只能是 nat、private 或 disabled。"
  }
}

variable "postgres_connection_string" {
  description = <<-EOT
    E2B 使用的 PostgreSQL 连接串（.env 的 PG_CONNECTION），供 dashboard 的 Database 页面只读浏览表数据。
    scripts/deploy.sh 通过 TF_VAR_postgres_connection_string 传入；为空时不注入，Database 页面显示未配置。
    NAT 模式下放行 dashboard_outbound_ip；没有 NAT 时请确认私网可达或关闭 Dashboard 直连。
  EOT
  type        = string
  default     = ""
  sensitive   = true
}
