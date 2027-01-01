# ---- 身份 ----

# 控制平面身份：管理 VNet 内的负载均衡器、使用静态入站 IP、为节点分配 kubelet 身份。
resource "azurerm_user_assigned_identity" "aks" {
  name                = "id-${var.name}-aks"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  tags                = local.tags
}

# kubelet 身份：挂在每个节点 VMSS 上，通过 IMDS 获取令牌。
# orchestrator 经 nsenter 在宿主机命名空间运行，拿不到 Workload Identity 投射的令牌文件，
# 因此它用这个身份（AZURE_CLIENT_ID）访问 Blob。
resource "azurerm_user_assigned_identity" "kubelet" {
  name                = "id-${var.name}-kubelet"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  tags                = local.tags
}

# 授权范围取主资源组而不是单个子网/公网 IP：云控制器绑定入口 IP 时按资源组列举公网 IP，
# 列举操作需要资源组级的读权限。
resource "azurerm_role_assignment" "aks_network" {
  scope                = data.azurerm_resource_group.main.id
  role_definition_name = "Network Contributor"
  principal_id         = azurerm_user_assigned_identity.aks.principal_id
}

resource "azurerm_role_assignment" "aks_kubelet_operator" {
  scope                = azurerm_user_assigned_identity.kubelet.id
  role_definition_name = "Managed Identity Operator"
  principal_id         = azurerm_user_assigned_identity.aks.principal_id
}

# ---- 集群 ----

locals {
  orchestrator_role = "orchestrator"
  builder_role      = "builder"
  pool_zones        = length(var.aks_availability_zones) == 0 ? null : sort(var.aks_availability_zones)
}

resource "azurerm_kubernetes_cluster" "main" {
  name                = "aks-${var.name}"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  # Azure 要求 AKS 节点资源组（VMSS、托管磁盘、节点 NIC 等）是 AKS 自己管理的独立资源组，不能与集群资源组相同；
  # 以主资源组名为前缀命名，便于识别归属。它随集群创建、随集群删除，不需要单独管理。
  node_resource_group = "${var.resource_group_name}-aks-nodes"
  dns_prefix          = "${var.name}-${random_string.suffix.result}"
  kubernetes_version  = var.kubernetes_version
  sku_tier            = var.aks_sku_tier
  tags                = local.tags

  oidc_issuer_enabled       = true
  workload_identity_enabled = true
  local_account_disabled    = true

  # azurerm 5 起必填。节点池全部由 Terraform 显式管理（system/orch/build），不启用 Node Auto Provisioning。
  node_provisioning_profile {
    mode = "Manual"
  }

  # Kubernetes 版本不自动升级（见 docs/zh/operations.md）。节点 OS 镜像按周自动更新以及时获得安全补丁；
  # 重镜像会结束节点上的沙箱，因此限定在维护窗口内（AKS 停机期间跳过）。
  automatic_upgrade_channel = null
  node_os_upgrade_channel   = "NodeImage"

  maintenance_window_node_os {
    frequency   = "Weekly"
    interval    = 1
    day_of_week = var.node_os_maintenance_window.day_of_week
    start_time  = var.node_os_maintenance_window.start_time
    utc_offset  = "+00:00"
    duration    = var.node_os_maintenance_window.duration_hours
  }

  azure_active_directory_role_based_access_control {
    tenant_id              = data.azurerm_client_config.current.tenant_id
    azure_rbac_enabled     = true
    admin_group_object_ids = var.admin_group_object_ids
  }

  dynamic "api_server_access_profile" {
    for_each = length(var.api_server_authorized_ip_ranges) > 0 ? [1] : []
    content {
      authorized_ip_ranges = var.api_server_authorized_ip_ranges
    }
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.aks.id]
  }

  kubelet_identity {
    client_id                 = azurerm_user_assigned_identity.kubelet.client_id
    object_id                 = azurerm_user_assigned_identity.kubelet.principal_id
    user_assigned_identity_id = azurerm_user_assigned_identity.kubelet.id
  }

  default_node_pool {
    name                         = "system"
    vm_size                      = var.system_pool.vm_size
    zones                        = local.pool_zones
    os_sku                       = "Ubuntu2404"
    vnet_subnet_id               = azurerm_subnet.system.id
    auto_scaling_enabled         = true
    min_count                    = var.system_pool.min_count
    max_count                    = var.system_pool.max_count
    max_pods                     = 110
    temporary_name_for_rotation  = "systemtmp"
    only_critical_addons_enabled = false
    node_labels                  = { "e2b.dev/role" = "system" }
    tags                         = local.tags

    upgrade_settings {
      max_surge = "33%"
    }
  }

  network_profile {
    network_plugin      = "azure"
    network_plugin_mode = "overlay"
    network_data_plane  = var.aks_cilium_enabled ? "cilium" : null
    network_policy      = var.aks_cilium_enabled ? "cilium" : null
    pod_cidr            = var.pod_cidr
    service_cidr        = var.service_cidr
    dns_service_ip      = var.dns_service_ip
    load_balancer_sku   = "standard"
    outbound_type       = var.aks_outbound_type

    dynamic "load_balancer_profile" {
      for_each = local.aks_uses_lb ? [1] : []
      content {
        outbound_ip_address_ids  = [azurerm_public_ip.lb_egress[0].id]
        outbound_ports_allocated = var.aks_lb_outbound_ports
        idle_timeout_in_minutes  = 10
      }
    }
  }

  auto_scaler_profile {
    # 沙箱节点由 chart 的 orch-autoscaler 决定何时缩容：node-prep 给每个节点加注解 scale-down-disabled，
    # 只有 orch-autoscaler 确认沙箱已清零的节点才会去掉注解（Firecracker 进程在宿主机上，直接缩容会终止沙箱）。
    # 因此这里可以缩短空闲判定时间，空节点约 10 分钟后被删除。
    scale_down_unneeded = "10m"
  }

  # 入口公网 IP 由集群负载均衡器上的 Envoy Service 绑定。销毁时先删集群（连同节点资源组里的负载均衡器），
  # 再删这个 IP，避免 Service 尚未回收时 IP 仍处于使用中而删除失败。
  depends_on = [
    azurerm_public_ip.ingress,
    azurerm_role_assignment.aks_network,
    azurerm_role_assignment.aks_kubelet_operator,
    azurerm_subnet_nat_gateway_association.main,
  ]

  lifecycle {
    precondition {
      condition     = !local.aks_uses_lb || local.lb_peak_nodes * var.aks_lb_outbound_ports <= 64000
      error_message = "单个 LB 出口 IP 的 64000 个 SNAT 端口无法覆盖 ${local.lb_peak_nodes} 台节点（含升级余量），请降低 aks_lb_outbound_ports 或保留 NAT。"
    }

    ignore_changes = [
      default_node_pool[0].node_count,
      kubernetes_version,
      # 有些租户的策略会为集群开启 Microsoft Defender（使用订阅默认工作区），不由本方案管理。
      microsoft_defender,
    ]
  }
}

# 沙箱节点池：每个节点一个 orchestrator（DaemonSet，hostNetwork 占用 5007/5008）。
resource "azurerm_kubernetes_cluster_node_pool" "orchestrator" {
  name                  = "orch"
  kubernetes_cluster_id = azurerm_kubernetes_cluster.main.id
  vm_size               = var.orchestrator_pool.vm_size
  zones                 = local.pool_zones
  os_sku                = "Ubuntu2404"
  vnet_subnet_id        = azurerm_subnet.sandbox.id
  auto_scaling_enabled  = true
  min_count             = var.orchestrator_pool.min_count
  max_count             = var.orchestrator_pool.max_count
  max_pods              = 50
  node_labels           = { "e2b.dev/role" = local.orchestrator_role }
  node_taints           = ["e2b.dev/role=${local.orchestrator_role}:NoSchedule"]
  tags                  = local.tags

  # AzureRM 更改 VM 规格时需临时轮换池；它不会等待宿主机沙箱排空。
  temporary_name_for_rotation = var.orchestrator_pool.rotation_enabled ? "orchtmp" : null

  upgrade_settings {
    max_surge                = "1"
    drain_timeout_in_minutes = 30
  }

  lifecycle {
    ignore_changes = [node_count, orchestrator_version]
  }
}

# 模板构建节点池：template-manager 同样需要 KVM、hugepages 与 5008 端口。
resource "azurerm_kubernetes_cluster_node_pool" "builder" {
  name                  = "build"
  kubernetes_cluster_id = azurerm_kubernetes_cluster.main.id
  vm_size               = var.builder_pool.vm_size
  zones                 = local.pool_zones
  os_sku                = "Ubuntu2404"
  vnet_subnet_id        = azurerm_subnet.sandbox.id
  auto_scaling_enabled  = true
  min_count             = var.builder_pool.min_count
  max_count             = var.builder_pool.max_count
  max_pods              = 50
  node_labels           = { "e2b.dev/role" = local.builder_role }
  node_taints           = ["e2b.dev/role=${local.builder_role}:NoSchedule"]
  tags                  = local.tags

  # 更改 VM 规格时 AzureRM 需要临时池名；轮换会中断进行中的构建。
  temporary_name_for_rotation = "buildtmp"

  upgrade_settings {
    max_surge = "1"
  }

  lifecycle {
    ignore_changes = [node_count, orchestrator_version]
  }
}

# 运行 Terraform 的身份获得集群管理员（Azure RBAC），platform 根模块以此安装 Helm chart。
resource "azurerm_role_assignment" "deployer_cluster_admin" {
  scope                = azurerm_kubernetes_cluster.main.id
  role_definition_name = "Azure Kubernetes Service RBAC Cluster Admin"
  principal_id         = data.azurerm_client_config.current.object_id
}
