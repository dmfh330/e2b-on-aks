variable "state_resource_group_name" {
  description = "Terraform state 所在资源组（即 .env 中 RESOURCE_GROUP 指定的统一资源组，bootstrap 输出）。"
  type        = string
  default     = "e2b-on-aks"
}

variable "state_storage_account_name" {
  description = "Terraform state 存储账号（bootstrap 输出）。"
  type        = string
}

variable "postgres_connection_string" {
  description = <<-EOT
    用户自备 PostgreSQL 的连接串（本方案不再创建 PostgreSQL），写入 Secret 的 POSTGRES_CONNECTION_STRING。
    例如 postgresql://user:password@host:5432/e2b?sslmode=verify-full。密码中的特殊字符需要 URL 编码。
    scripts/deploy.sh 会从仓库根目录 .env 的 PG_CONNECTION 读取，并通过 TF_VAR_postgres_connection_string 传入。
  EOT
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^postgres(ql)?://[^@/]+@[^/]+/[^?]+", var.postgres_connection_string))
    error_message = "postgres_connection_string 必须形如 postgresql://user:password@host:5432/database?sslmode=verify-full。"
  }
}

variable "namespace" {
  type    = string
  default = "e2b"
}

variable "dashboard_build_control" {
  type    = bool
  default = false
}

variable "ops_alert_webhook_url" {
  type        = string
  sensitive   = true
  default     = ""
  description = "Optional HTTPS receiver for aggregated operational alerts."
  validation {
    condition     = var.ops_alert_webhook_url == "" || can(regex("^https://[^[:space:]#]+$", var.ops_alert_webhook_url))
    error_message = "OPS_ALERT_WEBHOOK_URL must use HTTPS."
  }
}

variable "acme_email" {
  description = "Let's Encrypt 账号邮箱（可选，用于到期提醒）。"
  type        = string
  default     = ""
}

variable "acme_server" {
  description = "ACME 目录。调试时可改为 staging：https://acme-staging-v02.api.letsencrypt.org/directory"
  type        = string
  default     = "https://acme-v02.api.letsencrypt.org/directory"
}

variable "envoy_gateway_version" {
  description = "Envoy Gateway Helm chart（oci://docker.io/envoyproxy/gateway-helm）版本。"
  type        = string
  default     = "1.10.1"
}

variable "cert_manager_version" {
  type    = string
  default = "v1.22.0"
}

variable "sandbox_hugepages" {
  description = "沙箱/构建节点预留的 2 MiB hugepages 页数（沙箱内存全部来自这里）。默认 3072（6 GiB）适配 16 GiB 的 D4s_v6 和 D4ds_v6，约可容纳 12 个 512 MiB 沙箱。"
  type        = number
  default     = 3072

  validation {
    condition     = var.sandbox_hugepages >= 512 && floor(var.sandbox_hugepages) == var.sandbox_hugepages
    error_message = "sandbox_hugepages 必须是不小于 512（1 GiB）的整数。"
  }
}

variable "team_concurrent_sandboxes" {
  description = "每个团队同时运行的沙箱上限（已暂停的不计入），写入 E2B 数据库的 default_limits / project_limits。默认 24，约等于 2 个 Standard_D4s_v6 沙箱节点能容纳的 512 MiB 沙箱数；上游默认只有 10。"
  type        = number
  default     = 24

  validation {
    condition     = var.team_concurrent_sandboxes >= 1 && floor(var.team_concurrent_sandboxes) == var.team_concurrent_sandboxes
    error_message = "team_concurrent_sandboxes 必须是不小于 1 的整数。"
  }
}

variable "orch_autoscaler" {
  description = "沙箱节点自动伸缩（chart 的 orch-autoscaler）：是否启用、预留余量（GiB）、开始缩容前的等待时间与 standby 节点等待沙箱结束的上限（分钟）。节点数范围取 infra 的 orchestrator_pool。"
  type = object({
    enabled                  = bool
    headroom_gib             = number
    scale_down_delay_minutes = number
    drain_timeout_minutes    = number
  })
  default = {
    enabled                  = true
    headroom_gib             = 6
    scale_down_delay_minutes = 15
    drain_timeout_minutes    = 75
  }

  validation {
    condition = alltrue([
      for v in [var.orch_autoscaler.headroom_gib, var.orch_autoscaler.scale_down_delay_minutes, var.orch_autoscaler.drain_timeout_minutes] :
      v >= 1 && floor(v) == v
    ])
    error_message = "orch_autoscaler 的 headroom_gib、scale_down_delay_minutes、drain_timeout_minutes 必须是不小于 1 的整数。"
  }
}

variable "e2b_values" {
  description = "附加的 e2b chart values（覆盖默认值，例如镜像版本、副本数）。"
  type        = any
  default     = {}
}
