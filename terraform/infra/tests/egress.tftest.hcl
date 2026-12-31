# terraform -chdir=terraform/infra test，所有提供程序均为 mock，不访问 Azure。
mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = {
      tenant_id = "11111111-1111-4111-8111-111111111111"
      object_id = "22222222-2222-4222-8222-222222222222"
    }
  }
  mock_data "azurerm_resource_group" {
    defaults = { id = "/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/e2b-on-aks" }
  }
}
mock_provider "random" {}

variables {
  subscription_id = "00000000-0000-4000-8000-000000000000"
}

override_resource {
  target          = azurerm_public_ip.nat
  override_during = plan
  values = {
    id         = "/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/e2b-on-aks/providers/Microsoft.Network/publicIPAddresses/pip-e2b-nat"
    ip_address = "192.0.2.10"
  }
}

override_resource {
  target          = azurerm_public_ip.lb_egress
  override_during = plan
  values = {
    id         = "/subscriptions/00000000-0000-4000-8000-000000000000/resourceGroups/e2b-on-aks/providers/Microsoft.Network/publicIPAddresses/pip-e2b-lb-egress"
    ip_address = "192.0.2.11"
  }
}

run "default_nat" {
  command = plan
  assert {
    condition = (
      azurerm_kubernetes_cluster.main.network_profile[0].outbound_type == "userAssignedNATGateway" &&
      keys(azurerm_subnet_nat_gateway_association.main) == ["dashboard", "sandbox", "system"] &&
      length(azurerm_nat_gateway_public_ip_association.main) == 1 &&
      output.aks_egress_ip == "192.0.2.10" && output.lb_egress_ip == null &&
      azurerm_kubernetes_cluster_node_pool.orchestrator.vm_size == "Standard_D4s_v6" &&
      azurerm_kubernetes_cluster_node_pool.orchestrator.min_count >= 2 &&
      azurerm_kubernetes_cluster_node_pool.builder.vm_size == "Standard_D4ds_v6" &&
      azurerm_kubernetes_cluster_node_pool.orchestrator.temporary_name_for_rotation == null
    )
    error_message = "默认配置应保留原有 NAT 出口及三个子网关联，不轮换 orch。"
  }
}

run "zonal_cluster" {
  command = plan
  variables {
    aks_availability_zones = ["1", "2", "3"]
    system_pool            = { vm_size = "Standard_D4as_v6", min_count = 3, max_count = 4 }
    orchestrator_pool      = { vm_size = "Standard_D4s_v6", min_count = 3, max_count = 4 }
  }
  assert {
    condition = alltrue([
      for zones in [azurerm_kubernetes_cluster.main.default_node_pool[0].zones,
        azurerm_kubernetes_cluster_node_pool.orchestrator.zones,
      azurerm_kubernetes_cluster_node_pool.builder.zones] : toset(zones) == toset(["1", "2", "3"])
    ])
    error_message = "Apply the declared availability zones to all pools."
  }
}

run "reject_insufficient_zone_coverage" {
  command = plan
  variables { aks_availability_zones = ["1", "2", "3"] }
  expect_failures = [var.aks_availability_zones]
}

run "reserve_lb_ip" {
  command = plan
  variables { egress_migration = true }
  assert {
    condition     = output.aks_egress_ip == "192.0.2.10" && output.lb_egress_ip == "192.0.2.11" && length(azurerm_subnet_nat_gateway_association.main) == 3
    error_message = "预留地址不应影响现有出站。"
  }
}

run "lb_with_dashboard_nat" {
  command = plan
  variables {
    aks_outbound_type = "loadBalancer"
    egress_migration  = true
  }
  assert {
    condition     = output.aks_egress_ip == "192.0.2.11" && output.nat_egress_ip == "192.0.2.10" && keys(azurerm_subnet_nat_gateway_association.main) == ["dashboard"]
    error_message = "切换期间，应仅为 Dashboard 保留 NAT。"
  }
}

run "lb_only" {
  command = plan
  variables { aks_outbound_type = "loadBalancer" }
  assert {
    condition = (
      output.nat_egress_ip == null && output.aks_egress_ip == "192.0.2.11" &&
      length(azurerm_nat_gateway.main) == 0 && length(azurerm_nat_gateway_public_ip_association.main) == 0 &&
      length(azurerm_subnet_nat_gateway_association.main) == 0 &&
      azurerm_kubernetes_cluster.main.network_profile[0].outbound_type == "loadBalancer" &&
      azurerm_kubernetes_cluster.main.network_profile[0].load_balancer_profile[0].outbound_ports_allocated == 4096 &&
      one(azurerm_kubernetes_cluster.main.network_profile[0].load_balancer_profile[0].outbound_ip_address_ids) == azurerm_public_ip.lb_egress[0].id &&
      azurerm_public_ip.lb_egress[0].tags["CostControl"] == "Ignore"
    )
    error_message = "纯 LB 出口应使用指定的独立静态地址，不保留 NAT。"
  }
}

run "invalid_port_multiple" {
  command = plan
  variables { aks_lb_outbound_ports = 4097 }
  expect_failures = [var.aks_lb_outbound_ports]
}

run "reserve_surge_ports" {
  command = plan
  variables {
    aks_outbound_type     = "loadBalancer"
    aks_lb_outbound_ports = 8192
  }
  expect_failures = [azurerm_kubernetes_cluster.main]
}

run "alerts_are_off_by_default" {
  command = plan
  assert {
    condition     = length(azurerm_monitor_action_group.main) == 0 && length(azurerm_monitor_metric_alert.main) == 0
    error_message = "未设置邮箱时不应创建告警。"
  }
}

run "alerts_with_email" {
  command = plan
  variables { alert_email = "ops@example.invalid" }
  assert {
    condition     = length(azurerm_monitor_metric_alert.main) >= 2 && length(azurerm_monitor_activity_log_alert.main) == 3
    error_message = "设置邮箱后应创建指标告警和活动日志告警。"
  }
}
