# Dashboard：Next.js 应用，部署为 Azure Container Apps（公网 HTTPS）。
# 镜像由 ../../dashboard/Dockerfile 在 ACR 中构建（az acr build，部署机不需要 Docker）；
# 应用通过用户分配托管身份拉取镜像、只读访问资源组，E2B 的 admin token / API key、ClickHouse 只读密码和 PostgreSQL 连接串以 Container App secret 注入。
# Container Apps 通过独立子网访问 ClickHouse 内部负载均衡器；AKS 的 LB 不处理这个子网的出站。

data "terraform_remote_state" "infra" {
  backend = "azurerm"
  config = {
    resource_group_name  = var.state_resource_group_name
    storage_account_name = var.state_storage_account_name
    container_name       = "tfstate"
    key                  = "infra.tfstate"
    use_azuread_auth     = true
  }
}

data "terraform_remote_state" "platform" {
  backend = "azurerm"
  config = {
    resource_group_name  = var.state_resource_group_name
    storage_account_name = var.state_storage_account_name
    container_name       = "tfstate"
    key                  = "platform.tfstate"
    use_azuread_auth     = true
  }
}

data "azurerm_resource_group" "main" {
  name = local.infra.resource_group_name
}

resource "random_string" "suffix" {
  length  = 5
  special = false
  upper   = false
}

resource "random_password" "dashboard_token" {
  length  = 40
  special = false
}

locals {
  infra    = data.terraform_remote_state.infra.outputs
  platform = data.terraform_remote_state.platform.outputs

  # 组织要求所有 Azure 资源必须带这三个标签，放在 merge 最后，不允许被 var.tags 覆盖。
  required_tags = {
    Cogscontrol     = "Ignore"
    CostControl     = "Ignore"
    SecurityControl = "Ignore"
  }
  tags = merge(var.tags, { "e2b-deployment" = var.name, "e2b-component" = "dashboard" }, local.required_tags)

  location        = local.infra.location
  dashboard_token = local.use_entra ? null : (var.dashboard_token != "" ? var.dashboard_token : random_password.dashboard_token.result)
  auth_secret     = local.use_entra ? random_password.session[0].result : local.dashboard_token
  auth_variables = local.use_entra ? {
    DASHBOARD_ENTRA_TENANT_ID = local.infra.tenant_id
    DASHBOARD_ENTRA_CLIENT_ID = azuread_application.dashboard[0].client_id
    DASHBOARD_ORIGIN          = local.origin
  } : {}
  nat_egress_ip = try(local.infra.nat_egress_ip, null)
  pg_enabled    = var.dashboard_postgres_mode != "disabled" && var.postgres_connection_string != ""

  # 镜像 tag = 构建输入的内容哈希：源码不变就不重新构建、不产生新 revision。
  app_dir = abspath("${path.module}/../../dashboard")
  app_files = sort(distinct(concat(
    tolist(fileset(local.app_dir, "src/**")),
    tolist(fileset(local.app_dir, "public/**")),
    tolist(fileset(local.app_dir, "test/**")),
    tolist(fileset(local.app_dir, "{package.json,bun.lock,bunfig.toml,Dockerfile,.dockerignore,next.config.ts,tsconfig.json,components.json}")),
  )))
  app_hash = substr(sha1(join("", [for f in local.app_files : "${f}:${filesha1("${local.app_dir}/${f}")}"])), 0, 12)
  image    = "${azurerm_container_registry.main.login_server}/e2b-dashboard:${local.app_hash}"
}

# 仅修改 Container App 的 secret 不会更新正在运行的副本。给模板注入一个与密钥值
# 无关的修订标识；指纹只参与 Terraform 的替换判断，不写进容器或镜像标签。
resource "terraform_data" "secret_revision" {
  triggers_replace = sensitive(sha256(jsonencode([
    local.auth_secret,
    local.platform.admin_token,
    local.platform.team_api_key,
    local.platform.clickhouse_dashboard_password,
    local.pg_enabled ? var.postgres_connection_string : null,
    var.dashboard_build_control ? local.infra.cluster_ca_certificate : null,
  ])))
}

# ---- 镜像 ----

resource "azurerm_container_registry" "main" {
  name                = "${var.name}dash${random_string.suffix.result}"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = local.location
  sku                 = "Basic"
  admin_enabled       = false
  tags                = local.tags
}

resource "terraform_data" "image" {
  triggers_replace = [local.image]

  provisioner "local-exec" {
    command     = "az acr build --subscription \"$SUB\" -r \"$ACR\" -t \"$TAG\" -f Dockerfile ."
    working_dir = local.app_dir
    environment = {
      SUB = var.subscription_id
      ACR = azurerm_container_registry.main.name
      TAG = "e2b-dashboard:${local.app_hash}"
    }
  }

  # 构建耗时数分钟，顺便等待 AcrPull 授权生效，避免 Container App 首次拉取镜像失败。
  depends_on = [azurerm_role_assignment.acr_pull]
}

# ---- 身份 ----

resource "azurerm_user_assigned_identity" "dashboard" {
  name                = "${var.name}-dashboard"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = local.location
  tags                = local.tags
}

resource "azurerm_role_assignment" "acr_pull" {
  scope                = azurerm_container_registry.main.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.dashboard.principal_id
  principal_type       = "ServicePrincipal"
}

# Azure 资源视图只需要读：资源组内的资源列表、AKS 集群与节点池。
resource "azurerm_role_assignment" "rg_reader" {
  scope                = data.azurerm_resource_group.main.id
  role_definition_name = "Reader"
  principal_id         = azurerm_user_assigned_identity.dashboard.principal_id
  principal_type       = "ServicePrincipal"
}

# ---- Container Apps ----

resource "azurerm_log_analytics_workspace" "main" {
  name                = "${var.name}-dashboard-logs"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = local.location
  sku                 = "PerGB2018"
  retention_in_days   = 30
  tags                = local.tags
}

resource "azurerm_container_app_environment" "main" {
  name                = "${var.name}-dashboard"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = local.location
  # azurerm 5.x 要求显式声明日志目的地，才能关联 Log Analytics 工作区。
  logs_destination           = "log-analytics"
  log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id
  tags                       = local.tags

  # 加入 VNet（infra 的 snet-dashboard 子网）：dashboard 通过 ClickHouse 的内部负载均衡器读取指标。
  # 应用入口仍是公网 HTTPS（internal_load_balancer_enabled = false）。更换子网会重建环境，应用 FQDN 随之改变。
  infrastructure_subnet_id       = local.infra.dashboard_subnet_id
  internal_load_balancer_enabled = false

  # Azure 默认给环境加上 Consumption 工作负载配置文件；显式声明，避免每次 plan 都出现漂移。
  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

resource "azurerm_container_app" "dashboard" {
  name                         = "${var.name}-dashboard"
  resource_group_name          = data.azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"
  tags                         = local.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.dashboard.id]
  }

  registry {
    server   = azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.dashboard.id
  }

  secret {
    name  = local.use_entra ? "dashboard-session" : "dashboard-token"
    value = local.auth_secret
  }
  secret {
    name  = "e2b-admin-token"
    value = local.platform.admin_token
  }
  secret {
    name  = "e2b-api-key"
    value = local.platform.team_api_key
  }
  secret {
    name  = "clickhouse-password"
    value = local.platform.clickhouse_dashboard_password
  }
  dynamic "secret" {
    for_each = var.dashboard_build_control ? [1] : []
    content {
      name  = "aks-ca"
      value = local.infra.cluster_ca_certificate
    }
  }
  # Container App secret 不允许空值：未配置 PostgreSQL 时不创建该 secret 和对应环境变量。
  dynamic "secret" {
    for_each = local.pg_enabled ? [1] : []
    content {
      name  = "postgres-connection-string"
      value = var.postgres_connection_string
    }
  }

  ingress {
    external_enabled = true
    target_port      = 3000
    transport        = "auto"

    traffic_weight {
      latest_revision = true
      percentage      = 100
    }

    dynamic "ip_security_restriction" {
      for_each = var.allowed_ip_ranges
      content {
        name             = "allow-${replace(replace(ip_security_restriction.value, ".", "-"), "/", "_")}"
        action           = "Allow"
        ip_address_range = ip_security_restriction.value
      }
    }
  }

  template {
    # HTTP ingress uses the built-in scaling rule to wake the app on demand.
    min_replicas = var.dashboard_min_replicas
    max_replicas = 1

    container {
      name   = "dashboard"
      image  = local.image
      cpu    = 0.25
      memory = "0.5Gi"

      env {
        name  = "CONFIG_REVISION"
        value = terraform_data.secret_revision.id
      }
      env {
        name  = "DASHBOARD_AUTH_MODE"
        value = var.dashboard_auth_mode
      }
      env {
        name        = local.use_entra ? "DASHBOARD_SESSION_KEY" : "DASHBOARD_TOKEN"
        secret_name = local.use_entra ? "dashboard-session" : "dashboard-token"
      }
      dynamic "env" {
        for_each = local.auth_variables
        content {
          name  = env.key
          value = env.value
        }
      }
      # 服务端经 VNet 调用 API（管理员令牌不走公网）；公网地址只用于页面展示和示例。
      env {
        name  = "E2B_API_URL"
        value = local.platform.api_internal_url
      }
      env {
        name  = "E2B_PUBLIC_API_URL"
        value = local.platform.api_url
      }
      env {
        name  = "E2B_DOMAIN"
        value = local.platform.domain
      }
      # 无域名模式（纯 HTTP）下 SDK 需要 E2B_SANDBOX_URL，Quickstart 页面据此生成示例；有域名时为空，不注入。
      dynamic "env" {
        for_each = local.platform.sandbox_url != "" ? [1] : []
        content {
          name  = "E2B_SANDBOX_URL"
          value = local.platform.sandbox_url
        }
      }
      env {
        name        = "E2B_ADMIN_TOKEN"
        secret_name = "e2b-admin-token"
      }
      env {
        name        = "E2B_API_KEY"
        secret_name = "e2b-api-key"
      }
      # Database 页面（只读）使用的 E2B PostgreSQL 连接串。
      dynamic "env" {
        for_each = local.pg_enabled ? [1] : []
        content {
          name        = "POSTGRES_CONNECTION_STRING"
          secret_name = "postgres-connection-string"
        }
      }
      # Observability 页面：经 VNet 访问 ClickHouse 内部负载均衡器，只读账号 dashboard。
      env {
        name  = "CLICKHOUSE_URL"
        value = local.platform.clickhouse_url
      }
      env {
        name  = "CLICKHOUSE_USER"
        value = local.platform.clickhouse_dashboard_user
      }
      env {
        name        = "CLICKHOUSE_PASSWORD"
        secret_name = "clickhouse-password"
      }
      # DefaultAzureCredential 通过 AZURE_CLIENT_ID 选择用户分配托管身份。
      env {
        name  = "AZURE_CLIENT_ID"
        value = azurerm_user_assigned_identity.dashboard.client_id
      }
      env {
        name  = "AZURE_SUBSCRIPTION_ID"
        value = var.subscription_id
      }
      env {
        name  = "AZURE_RESOURCE_GROUP"
        value = data.azurerm_resource_group.main.name
      }
      env {
        name  = "AKS_CLUSTER_NAME"
        value = local.infra.cluster_name
      }
      env {
        name  = "DASHBOARD_BUILD_CONTROL"
        value = tostring(var.dashboard_build_control)
      }
      dynamic "env" {
        for_each = var.dashboard_build_control ? [1] : []
        content {
          name  = "AKS_SERVER"
          value = local.infra.cluster_host
        }
      }
      dynamic "env" {
        for_each = var.dashboard_build_control ? [1] : []
        content {
          name        = "AKS_CA_B64"
          secret_name = "aks-ca"
        }
      }

      # Probe every second while starting so a cold start (scale from zero) is served as soon as the app listens;
      # 30 failures still give the app 30 s to start. The defaults (10 s period, 3 readiness successes) added ~30 s.
      startup_probe {
        transport               = "HTTP"
        port                    = 3000
        path                    = "/api/healthz"
        interval_seconds        = 1
        failure_count_threshold = 30
      }
      liveness_probe {
        transport = "HTTP"
        port      = 3000
        path      = "/api/healthz"
      }
      readiness_probe {
        transport               = "HTTP"
        port                    = 3000
        path                    = "/api/healthz"
        success_count_threshold = 1
      }
    }
  }

  lifecycle {
    precondition {
      condition     = !var.dashboard_build_control || try(local.platform.build_control_enabled, false)
      error_message = "Deploy platform with the build window controller before enabling it in Dashboard."
    }
    precondition {
      condition     = !local.use_entra || var.dashboard_token == ""
      error_message = "Leave DASHBOARD_TOKEN empty for Entra sign-in."
    }
    precondition {
      condition     = !local.pg_enabled || var.dashboard_postgres_mode != "nat" || local.nat_egress_ip != null
      error_message = "infra 未提供 Dashboard 固定 NAT 出口。请验证 PostgreSQL 私网连接后选择 private，或设为 disabled。"
    }
  }

  # 拉取镜像依赖 AcrPull；镜像必须先构建好。
  depends_on = [terraform_data.image, azurerm_role_assignment.acr_pull, azuread_app_role_assignment.dashboard, azuread_application_federated_identity_credential.dashboard]
}
