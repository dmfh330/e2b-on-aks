output "dashboard_url" {
  value = "https://${azurerm_container_app.dashboard.ingress[0].fqdn}"
}

# 登录 dashboard 时输入。明文输出，terraform output / scripts/deploy.sh output 直接打印。
output "dashboard_token" {
  value = nonsensitive(local.dashboard_token)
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
