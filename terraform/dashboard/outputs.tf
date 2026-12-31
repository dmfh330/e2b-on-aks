output "dashboard_url" {
  value = "https://${azurerm_container_app.dashboard.ingress[0].fqdn}"
}

output "dashboard_auth_mode" {
  value = var.dashboard_auth_mode
}

# 仅在受信任的终端用 terraform output -raw dashboard_token 显示。
output "dashboard_token" {
  value     = local.dashboard_token
  sensitive = true
}

output "image" {
  value = local.image
}

output "dashboard_outbound_ip" {
  description = "仅有 NAT 时输出固定 IP；不使用 AKS LB 的出站 IP 代表 Container Apps。"
  value       = local.nat_egress_ip
}

output "dashboard_outbound_type" {
  value = local.nat_egress_ip == null ? "containerApps" : "natGateway"
}
