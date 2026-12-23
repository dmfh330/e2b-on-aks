resource "azurerm_virtual_network" "main" {
  name                = "vnet-${var.name}"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  address_space       = [var.vnet_cidr]
  tags                = local.tags
}

resource "azurerm_subnet" "system" {
  name                 = "snet-system"
  resource_group_name  = data.azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = [var.subnet_cidrs.system]
  # 只写参数：NSG 名称固定、ID 不变；更换 NSG 时递增 _wo_version。
  network_security_group_id_wo         = azurerm_network_security_group.system.id
  network_security_group_id_wo_version = 1
}

# orchestrator 与 template-manager 节点。Blob 与 Redis 走 snet-private-endpoints 中的私有终结点。
resource "azurerm_subnet" "sandbox" {
  name                 = "snet-sandbox"
  resource_group_name  = data.azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = [var.subnet_cidrs.sandbox]
  # 只写参数：NSG 名称固定、ID 不变；更换 NSG 时递增 _wo_version。
  network_security_group_id_wo         = azurerm_network_security_group.sandbox.id
  network_security_group_id_wo_version = 1
}

resource "azurerm_subnet" "private_endpoint" {
  name                 = "snet-private-endpoints"
  resource_group_name  = data.azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = [var.subnet_cidrs.private_endpoint]
  # 只写参数：NSG 名称固定、ID 不变；更换 NSG 时递增 _wo_version。
  network_security_group_id_wo         = azurerm_network_security_group.private_endpoint.id
  network_security_group_id_wo_version = 1
}

# Dashboard（Azure Container Apps 环境）专用子网：环境加入 VNet 后，dashboard 通过 ClickHouse 的内部负载均衡器
# 读取指标（ClickHouse 不暴露到公网）。Container Apps 工作负载配置文件环境要求子网至少 /27，并委派给 Microsoft.App/environments。
resource "azurerm_subnet" "dashboard" {
  name                 = "snet-dashboard"
  resource_group_name  = data.azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = [var.subnet_cidrs.dashboard]
  # 只写参数：NSG 名称固定、ID 不变；更换 NSG 时递增 _wo_version。
  network_security_group_id_wo         = azurerm_network_security_group.dashboard.id
  network_security_group_id_wo_version = 1

  delegation {
    name = "container-apps"
    service_delegation {
      name    = "Microsoft.App/environments"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

locals {
  # ClickHouse 内部负载均衡器的固定私有 IP：system 子网倒数第 6 个地址，创建后由负载均衡器静态持有，不会再分给节点。
  clickhouse_internal_ip = cidrhost(var.subnet_cidrs.system, -6)
  # API 内部负载均衡器的固定私有 IP，Dashboard 经 VNet 访问。
  api_internal_ip = cidrhost(var.subnet_cidrs.system, -7)
}

# ---- 子网 NSG ----
# 每个子网显式关联由 Terraform 管理的 NSG。有些租户的策略会给没有 NSG 的子网自动挂一个空 NSG，
# 其默认规则 DenyAllInbound 会挡住来自公网的 ingress 流量（LB 只放行健康探针），
# 表现为 API / 沙箱地址从公网（包括 dashboard）访问超时。显式关联后该策略不再生效。
# VNet 内部流量与 AzureLoadBalancer 探针由 NSG 默认规则放行。

resource "azurerm_network_security_group" "system" {
  name                = "nsg-${var.name}-system"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  tags                = local.tags

  # Envoy 代理只运行在 system 节点（externalTrafficPolicy=Local），LB 浮动 IP 下目的地址是入站公网 IP。
  security_rule {
    name                       = "allow-ingress-http-https"
    priority                   = 100
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_address_prefix      = "Internet"
    source_port_range          = "*"
    destination_address_prefix = azurerm_public_ip.ingress.ip_address
    destination_port_ranges    = ["80", "443"]
  }
}

# 沙箱节点、私有终结点与 dashboard 子网不接受公网入站，只保留默认规则
#（dashboard 的公网入口由 Container Apps 托管，不经过该 NSG）。
resource "azurerm_network_security_group" "sandbox" {
  name                = "nsg-${var.name}-sandbox"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  tags                = local.tags
}

resource "azurerm_network_security_group" "dashboard" {
  name                = "nsg-${var.name}-dashboard"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  tags                = local.tags
}

resource "azurerm_network_security_group" "private_endpoint" {
  name                = "nsg-${var.name}-private-endpoints"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  tags                = local.tags
}

locals {
  aks_uses_lb = var.aks_outbound_type == "loadBalancer"
  retain_nat  = !local.aks_uses_lb || var.egress_migration
  # 预留 system 33%、orch 和 build 各 1 台的升级容量。
  lb_peak_nodes = var.system_pool.max_count + ceil(var.system_pool.max_count * 0.33) + var.orchestrator_pool.max_count + var.builder_pool.max_count + 2
}

# 迁移时新旧出口必须是不同的 IP，才能在切换前放行和验证新地址。
resource "azurerm_public_ip" "lb_egress" {
  count               = local.aks_uses_lb || var.egress_migration ? 1 : 0
  name                = "pip-${var.name}-lb-egress"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  allocation_method   = "Static"
  sku                 = "Standard"
  tags                = local.tags

  lifecycle {
    ignore_changes = [ip_tags, zones]
  }
}

resource "azurerm_public_ip" "nat" {
  count               = local.retain_nat ? 1 : 0
  name                = "pip-${var.name}-nat"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  allocation_method   = "Static"
  sku                 = "Standard"
  tags                = local.tags

  # Azure 平台会自动添加 FirstPartyUsage ip_tag，该属性变更会强制重建 IP。
  lifecycle {
    ignore_changes = [ip_tags, zones]
  }
}

resource "azurerm_nat_gateway" "main" {
  count                   = local.retain_nat ? 1 : 0
  name                    = "ng-${var.name}"
  resource_group_name     = data.azurerm_resource_group.main.name
  location                = var.location
  sku_name                = "Standard"
  idle_timeout_in_minutes = 10
  tags                    = local.tags
}

resource "azurerm_nat_gateway_public_ip_association" "main" {
  count                = local.retain_nat ? 1 : 0
  nat_gateway_id       = azurerm_nat_gateway.main[0].id
  public_ip_address_id = azurerm_public_ip.nat[0].id
}

# 子网 NAT 优先于 LB 出站规则。切换后只在迁移窗口为 Dashboard 保留 NAT。
resource "azurerm_subnet_nat_gateway_association" "main" {
  for_each = merge(
    local.aks_uses_lb ? {} : { system = azurerm_subnet.system.id, sandbox = azurerm_subnet.sandbox.id },
    local.retain_nat ? { dashboard = azurerm_subnet.dashboard.id } : {},
  )
  subnet_id      = each.value
  nat_gateway_id = azurerm_nat_gateway.main[0].id
  depends_on     = [azurerm_nat_gateway_public_ip_association.main]
}

# 入口（Envoy Gateway）的静态公网 IP，放在主资源组，集群重建时地址不变。
resource "azurerm_public_ip" "ingress" {
  name                = "pip-${var.name}-ingress"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = var.location
  allocation_method   = "Static"
  sku                 = "Standard"
  tags                = local.tags

  # Azure 平台会自动添加 FirstPartyUsage ip_tag，该属性变更会强制重建 IP。
  lifecycle {
    ignore_changes = [ip_tags, zones]
  }
}
