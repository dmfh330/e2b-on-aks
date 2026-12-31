mock_provider "kubernetes" {}
mock_provider "helm" {}
mock_provider "random" {}

variables {
  state_storage_account_name = "teststate"
  postgres_connection_string = "postgresql://example@example.invalid/e2b"
}

override_data {
  target = data.terraform_remote_state.infra
  values = {
    outputs = {
      cluster_host           = "https://example.invalid"
      cluster_ca_certificate = ""
      domain                 = ""
      service_cidr           = "10.98.0.0/16"
      dns_service_ip         = "10.98.0.10"
      pod_cidr               = "10.244.0.0/16"
      ingress_ip             = "192.0.2.1"
      api_internal_ip        = "10.40.3.249"
      clickhouse_internal_ip = "10.40.3.250"
      system_subnet_name     = "system"
      orchestrator_pool      = { min_count = 2, max_count = 3 }
      kubelet_client_id      = "test"
      cert_manager_client_id = ""
      resource_group_name    = "test"
      ingress_ip_name        = "ingress"
      subscription_id        = "test"
      tags                   = {}
      storage_account_name   = "test"
      templates_container    = "templates"
      build_cache_container  = "build-cache"
      redis_password         = "test"
      redis_host             = "redis.example.invalid"
      redis_port             = 10000
    }
  }
}

run "custom_service_cidr" {
  command = plan
  assert {
    condition = (
      local.fixed_cluster_ips.vector == "10.98.0.200" &&
      local.fixed_cluster_ips.clickhouse == "10.98.0.201" &&
      local.fixed_cluster_ips.otelCollector == "10.98.0.202"
    )
    error_message = "All three fixed IPs should follow the AKS service range."
  }
}

run "valid_manual_override" {
  command = plan
  variables { e2b_values = { fixedClusterIPs = { vector = "10.98.0.220" } } }
  assert {
    condition     = local.fixed_cluster_ips.vector == "10.98.0.220" && local.fixed_cluster_ips.clickhouse == "10.98.0.201"
    error_message = "Keep explicit addresses when they are valid."
  }
}

run "reject_dns_collision" {
  command = plan
  variables { e2b_values = { fixedClusterIPs = { vector = "10.98.0.10" } } }
  expect_failures = [helm_release.e2b]
}

run "reject_outside_range" {
  command = plan
  variables { e2b_values = { fixedClusterIPs = { vector = "10.96.0.200" } } }
  expect_failures = [helm_release.e2b]
}

run "require_reaper_before_build_controls" {
  command = plan
  variables { dashboard_build_control = true }
  expect_failures = [helm_release.e2b]
}

run "optional_operational_alerts" {
  command = plan
  variables { ops_alert_webhook_url = "https://example.invalid/notifications" }
  assert {
    condition     = length(kubernetes_secret_v1.ops_alerts) == 1 && length(kubernetes_namespace_v1.build_control) == 0
    error_message = "Alerts use a dedicated secret without enabling build controls."
  }
}
