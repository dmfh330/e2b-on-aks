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

locals {
  # 本地 chart 的模板变更不会被 helm provider 感知（chart 版本不变），用文件哈希触发升级。
  chart_dir  = "${path.module}/../../charts/e2b"
  chart_hash = sha1(join("", [for f in sort(fileset(local.chart_dir, "**")) : filesha1("${local.chart_dir}/${f}")]))

  domain      = local.infra.domain
  tls_enabled = local.domain != ""
  # 无域名时退化为 sslip.io（与 chart 中 e2b.domain 一致）。
  public_domain = local.tls_enabled ? local.domain : "${local.infra.ingress_ip}.sslip.io"
  scheme        = local.tls_enabled ? "https" : "http"

  # 控制面组件只放在 system 节点池（标签见 terraform/infra/aks.tf）。
  system_node_selector = { "e2b.dev/role" = "system" }

  # Host processes use these addresses directly. Keep the original offsets on existing clusters.
  service_cidr = local.infra.service_cidr
  fixed_cluster_ips = {
    for name, offset in { vector = 200, clickhouse = 201, otelCollector = 202 } :
    name => try(var.e2b_values.fixedClusterIPs[name], cidrhost(local.service_cidr, offset))
  }
  reserved_service_ips = compact([
    cidrhost(local.service_cidr, 0), cidrhost(local.service_cidr, 1), cidrhost(local.service_cidr, -1),
    try(local.infra.dns_service_ip, null),
  ])
}

# ---- 密钥 ----

resource "random_password" "admin_token" {
  length  = 48
  special = false
}

resource "random_password" "hash_seed" {
  length  = 48
  special = false
}

# 出现在连接串中，只用字母数字避免 URL 转义。
resource "random_password" "clickhouse" {
  length  = 32
  special = false
}

# Dashboard 使用的 ClickHouse 只读账号（dashboard）密码。
resource "random_password" "clickhouse_dashboard" {
  length  = 32
  special = false
}

resource "random_password" "clickhouse_egress" {
  length  = 32
  special = false
}

# SDK 使用的团队 API key：e2b_ + 40 位十六进制，由 seed Job 写入数据库。
resource "random_id" "team_api_key" {
  byte_length = 20
}

resource "kubernetes_namespace_v1" "e2b" {
  metadata {
    name = var.namespace
  }
}

# Only two operational ConfigMaps live here. The Dashboard identity never writes to the E2B namespace.
resource "kubernetes_namespace_v1" "build_control" {
  count = var.dashboard_build_control ? 1 : 0
  metadata {
    name = "e2b-build-control"
  }
}

locals {
  ops_alerts_enabled = nonsensitive(var.ops_alert_webhook_url != "")
}

resource "kubernetes_secret_v1" "ops_alerts" {
  count = local.ops_alerts_enabled ? 1 : 0
  metadata {
    name      = "e2b-ops-alerts"
    namespace = kubernetes_namespace_v1.e2b.metadata[0].name
  }
  data = { WEBHOOK_URL = var.ops_alert_webhook_url }
}

resource "kubernetes_secret_v1" "e2b" {
  metadata {
    name      = "e2b-secrets"
    namespace = kubernetes_namespace_v1.e2b.metadata[0].name
  }

  data = {
    ADMIN_TOKEN                    = random_password.admin_token.result
    SANDBOX_ACCESS_TOKEN_HASH_SEED = random_password.hash_seed.result
    POSTGRES_CONNECTION_STRING     = var.postgres_connection_string
    REDIS_PASSWORD                 = local.infra.redis_password
    CLICKHOUSE_PASSWORD            = random_password.clickhouse.result
    CLICKHOUSE_DASHBOARD_PASSWORD  = random_password.clickhouse_dashboard.result
    CLICKHOUSE_EGRESS_PASSWORD     = random_password.clickhouse_egress.result
    TEAM_API_KEY                   = "e2b_${random_id.team_api_key.hex}"
  }
}

# ---- Envoy Gateway：Gateway API 控制器（含 Gateway API CRD）----
# Envoy 代理、Gateway 和路由在 E2B chart 的 templates/gateway.yaml 中定义，代理 Service 绑定 infra 的静态公网 IP。
# Helm 只在首次安装时创建 CRD，升级版本时要先更新 CRD，见 docs/zh/operations.md。

resource "helm_release" "envoy_gateway" {
  name             = "envoy-gateway"
  repository       = "oci://docker.io/envoyproxy"
  chart            = "gateway-helm"
  version          = var.envoy_gateway_version
  namespace        = "envoy-gateway-system"
  create_namespace = true
  wait             = true
  timeout          = 900

  values = [yamlencode({
    deployment = {
      pod = { nodeSelector = local.system_node_selector }
    }
    certgen = {
      job = { nodeSelector = local.system_node_selector }
    }
  })]
}

# ---- cert-manager（仅在提供域名时）：Workload Identity 写 Azure DNS 完成 DNS-01 ----

resource "helm_release" "cert_manager" {
  count            = local.tls_enabled ? 1 : 0
  name             = "cert-manager"
  repository       = "https://charts.jetstack.io"
  chart            = "cert-manager"
  version          = var.cert_manager_version
  namespace        = "cert-manager"
  create_namespace = true
  wait             = true
  timeout          = 900

  values = [yamlencode({
    crds         = { enabled = true }
    nodeSelector = local.system_node_selector
    podLabels    = { "azure.workload.identity/use" = "true" }
    serviceAccount = {
      labels = { "azure.workload.identity/use" = "true" }
    }
    # DNS-01 自检走公网递归解析器，避免集群 DNS 缓存导致长时间 pending。
    extraArgs = ["--dns01-recursive-nameservers-only", "--dns01-recursive-nameservers=1.1.1.1:53,8.8.8.8:53"]
  })]
}

# CSI 动态创建的托管磁盘不继承 AKS 集群标签，只能由 StorageClass 的 tags 参数声明。
# StorageClass 的参数不可修改，标签变化时 Terraform 会替换它；已有 PV 不受影响。
resource "kubernetes_storage_class_v1" "disk" {
  metadata {
    name = "e2b-disk"
  }
  storage_provisioner    = "disk.csi.azure.com"
  reclaim_policy         = "Delete"
  volume_binding_mode    = "WaitForFirstConsumer"
  allow_volume_expansion = true
  parameters = {
    skuname = "StandardSSD_LRS"
    tags    = join(",", [for k, v in local.infra.tags : "${k}=${v}"])
  }
}

# ---- E2B ----

resource "helm_release" "e2b" {
  name      = "e2b"
  chart     = local.chart_dir
  namespace = kubernetes_namespace_v1.e2b.metadata[0].name
  wait      = true
  # 首次安装包含 base 模板构建。
  timeout = 3600

  values = [
    yamlencode({
      chartHash       = local.chart_hash
      domain          = local.domain
      ingressIP       = local.infra.ingress_ip
      existingSecret  = kubernetes_secret_v1.e2b.metadata[0].name
      fixedClusterIPs = local.fixed_cluster_ips
      # 轮换密钥只改 Secret 内容。校验值让 helm 随之升级，执行 seed、egress-audit-db 等 hook；
      # ClickHouse 带新密码重启后，post-upgrade 的迁移 Job 才能登录。
      secretsChecksum           = nonsensitive(sha1(jsonencode(kubernetes_secret_v1.e2b.data)))
      clickhouseSecretsChecksum = nonsensitive(sha1(join("", [random_password.clickhouse.result, random_password.clickhouse_dashboard.result])))
      redis = {
        host = local.infra.redis_host
        port = local.infra.redis_port
      }
      storage = {
        accountName         = local.infra.storage_account_name
        templatesContainer  = local.infra.templates_container
        buildCacheContainer = local.infra.build_cache_container
      }
      kubeletClientId = local.infra.kubelet_client_id
      clickhouse = {
        storageClass = kubernetes_storage_class_v1.disk.metadata[0].name
        # 内部负载均衡器：dashboard（Container Apps，已加入 VNet）用只读账号读取指标，ClickHouse 不暴露到公网。
        internalLoadBalancer = {
          ip     = local.infra.clickhouse_internal_ip
          subnet = local.infra.system_subnet_name
        }
      }
      # 与 clickhouse 一样走内部负载均衡器：Dashboard 的管理请求不经公网。
      api = {
        internalLoadBalancer = {
          ip     = local.infra.api_internal_ip
          subnet = local.infra.system_subnet_name
        }
      }
      podMetadataBlock = {
        podCidr = local.infra.pod_cidr
      }
      sandboxNode = {
        hugepages = var.sandbox_hugepages
      }
      teamLimits = {
        concurrentSandboxes = var.team_concurrent_sandboxes
      }
      orchAutoscaler = {
        enabled     = var.orch_autoscaler.enabled
        minNodes    = local.infra.orchestrator_pool.min_count
        maxNodes    = local.infra.orchestrator_pool.max_count
        headroomGiB = var.orch_autoscaler.headroom_gib
        scaleDown = {
          delayMinutes        = var.orch_autoscaler.scale_down_delay_minutes
          drainTimeoutMinutes = var.orch_autoscaler.drain_timeout_minutes
        }
      }
      buildReaper = {
        enabled        = try(local.infra.build_reaper.client_id, "") != ""
        idleMinutes    = try(local.infra.build_reaper.idle_minutes, 0)
        clientId       = try(local.infra.build_reaper.client_id, "")
        subscriptionId = local.infra.subscription_id
        resourceGroup  = local.infra.resource_group_name
        clusterName    = try(local.infra.build_reaper.cluster_name, "")
      }
      ingress = {
        publicIP = {
          name          = local.infra.ingress_ip_name
          resourceGroup = local.infra.resource_group_name
        }
        tls = {
          acmeEmail               = var.acme_email
          acmeServer              = var.acme_server
          subscriptionId          = local.infra.subscription_id
          resourceGroup           = local.infra.resource_group_name
          managedIdentityClientId = local.infra.cert_manager_client_id
        }
      }
    }),
    yamlencode(var.e2b_values),
    # These features depend on Terraform-managed permissions and secrets.
    yamlencode({
      buildReaper = {
        dashboardControl = var.dashboard_build_control
        location         = try(local.infra.location, "")
        minCount         = try(local.infra.build_reaper.min_count, 1)
        maxCount         = try(local.infra.build_reaper.max_count, 1)
      }
      opsAlerts = { enabled = local.ops_alerts_enabled }
    }),
  ]

  depends_on = [helm_release.envoy_gateway, helm_release.cert_manager, kubernetes_namespace_v1.build_control, kubernetes_secret_v1.ops_alerts]

  lifecycle {
    precondition {
      condition = !var.dashboard_build_control || (
        try(local.infra.build_reaper.client_id, "") != "" && can(local.infra.build_reaper.max_count)
      )
      error_message = "First apply infra with BUILD_POOL_AUTO_STOP_MINUTES >= 15."
    }
    precondition {
      condition = length(distinct(values(local.fixed_cluster_ips))) == 3 && alltrue([
        for ip in values(local.fixed_cluster_ips) : try(
          cidrhost("${ip}/${split("/", local.service_cidr)[1]}", 0) == cidrhost(local.service_cidr, 0) &&
          !contains(local.reserved_service_ips, ip), false
        )
      ])
      error_message = "Use three distinct fixedClusterIPs in the AKS service CIDR, excluding network, broadcast, Kubernetes and DNS addresses."
    }
  }
}
