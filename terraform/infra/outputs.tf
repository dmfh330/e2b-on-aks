# platform 根模块通过 terraform_remote_state 读取这些输出。

output "subscription_id" {
  value = var.subscription_id
}

output "tenant_id" {
  value = data.azurerm_client_config.current.tenant_id
}

output "resource_group_name" {
  value = data.azurerm_resource_group.main.name
}

output "location" {
  value = var.location
}

output "cluster_name" {
  value = azurerm_kubernetes_cluster.main.name
}

output "cluster_id" {
  value = azurerm_kubernetes_cluster.main.id
}

output "cluster_host" {
  value = "https://${azurerm_kubernetes_cluster.main.fqdn}:443"
}

output "cluster_ca_certificate" {
  value     = azurerm_kubernetes_cluster.main.kube_config[0].cluster_ca_certificate
  sensitive = true
}

output "service_cidr" {
  value = var.service_cidr
}

output "dns_service_ip" {
  value = var.dns_service_ip
}

output "kubelet_client_id" {
  value = azurerm_user_assigned_identity.kubelet.client_id
}

output "ingress_ip" {
  value = azurerm_public_ip.ingress.ip_address
}

output "ingress_ip_name" {
  value = azurerm_public_ip.ingress.name
}

output "aks_outbound_type" {
  value = var.aks_outbound_type
}

output "aks_egress_ip" {
  description = "AKS 节点和沙箱的目标公网出口 IP，用于 PostgreSQL 等依赖的访问控制。"
  value       = local.aks_uses_lb ? azurerm_public_ip.lb_egress[0].ip_address : azurerm_public_ip.nat[0].ip_address
}

output "lb_egress_ip" {
  description = "LB 静态出口 IP；迁移时可在 AKS 切换之前预先放行。"
  value       = one(azurerm_public_ip.lb_egress[*].ip_address)
}

output "nat_egress_ip" {
  description = "仅在保留 NAT 时存在。切到 LB 的迁移窗口中此 IP 仅用于 Dashboard。"
  value       = one(azurerm_public_ip.nat[*].ip_address)
}

output "domain" {
  value = var.domain
}

output "dns_zone_name" {
  value = local.dns_enabled ? azurerm_dns_zone.main[0].name : ""
}

output "dns_name_servers" {
  description = "在上级域名处把 NS 委派到这些服务器。"
  value       = local.dns_enabled ? azurerm_dns_zone.main[0].name_servers : []
}

output "cert_manager_client_id" {
  value = local.dns_enabled ? azurerm_user_assigned_identity.cert_manager[0].client_id : ""
}

output "storage_account_name" {
  value = azurerm_storage_account.main.name
}

output "templates_container" {
  value = azurerm_storage_container.templates.name
}

output "build_cache_container" {
  value = azurerm_storage_container.build_cache.name
}

output "redis_host" {
  value = azurerm_managed_redis.main.hostname
}

output "redis_port" {
  value = azurerm_managed_redis.main.default_database[0].port
}

output "redis_password" {
  value     = azurerm_managed_redis.main.default_database[0].primary_access_key
  sensitive = true
}

output "dashboard_subnet_id" {
  value = azurerm_subnet.dashboard.id
}

# ClickHouse 内部负载均衡器（HTTP 8123）的私有 IP，dashboard 经 VNet 访问。
output "clickhouse_internal_ip" {
  value = local.clickhouse_internal_ip
}

output "api_internal_ip" {
  value = local.api_internal_ip
}

output "pod_cidr" {
  value = var.pod_cidr
}

output "system_subnet_name" {
  value = azurerm_subnet.system.name
}

# 本部署 Azure 资源的统一标签（含组织要求的三个标签）。platform 用它给 CSI 动态创建的磁盘打标签。
output "tags" {
  value = local.tags
}

# platform 把节点数范围传给 chart 的 orch-autoscaler，与节点池 min/max 保持一致。
output "orchestrator_pool" {
  value = {
    min_count = var.orchestrator_pool.min_count
    max_count = var.orchestrator_pool.max_count
  }
}

output "build_reaper" {
  value = {
    idle_minutes = var.build_pool_auto_stop_minutes
    client_id    = local.build_reaper_enabled ? azurerm_user_assigned_identity.build_reaper[0].client_id : ""
    cluster_name = azurerm_kubernetes_cluster.main.name
    min_count    = var.builder_pool.min_count
    max_count    = var.builder_pool.max_count
  }
}
