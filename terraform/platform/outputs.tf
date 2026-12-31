output "api_url" {
  value = "${local.scheme}://api.${local.public_domain}"
}

# Dashboard 在 VNet 内使用的 API 地址（内部负载均衡器）。
output "api_internal_url" {
  value = "http://${local.infra.api_internal_ip}"
}

output "domain" {
  value = local.public_domain
}

output "build_control_enabled" {
  value = var.dashboard_build_control
}

# 无域名模式下 SDK 需要 E2B_SANDBOX_URL；有域名时 SDK 通过 E2B_DOMAIN 拼出沙箱子域名。
output "sandbox_url" {
  value = local.tls_enabled ? "" : "http://${local.infra.ingress_ip}"
}

output "team_api_key" {
  value     = "e2b_${random_id.team_api_key.hex}"
  sensitive = true
}

output "sdk_env" {
  description = "eval \"$(terraform output -raw sdk_env)\""
  sensitive   = true
  value = join("\n", compact([
    "export E2B_API_URL=${local.scheme}://api.${local.public_domain}",
    "export E2B_DOMAIN=${local.public_domain}",
    local.tls_enabled ? "unset E2B_SANDBOX_URL" : "export E2B_SANDBOX_URL=http://${local.infra.ingress_ip}",
    "export E2B_API_KEY=e2b_${random_id.team_api_key.hex}",
  ]))
}

# E2B API 的管理 token（X-Admin-Token），供 dashboard 调用 /nodes 等管理接口。
output "admin_token" {
  value     = random_password.admin_token.result
  sensitive = true
}

# Dashboard 读取 ClickHouse（指标、沙箱事件、日志）：内部负载均衡器地址与只读账号。
output "clickhouse_url" {
  value = "http://${local.infra.clickhouse_internal_ip}:8123"
}

output "clickhouse_dashboard_user" {
  value = "dashboard"
}

output "clickhouse_dashboard_password" {
  value     = random_password.clickhouse_dashboard.result
  sensitive = true
}
