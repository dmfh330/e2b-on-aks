# 可选告警：设置 alert_email（.env 的 ALERT_EMAIL）后创建。活动日志告警和邮件通知免费，
# 指标告警按监控的时间序列计费，约每条每月 0.1 美元。

locals {
  alerts_enabled = var.alert_email != ""

  metric_alerts = !local.alerts_enabled ? {} : merge(
    {
      redis-memory = {
        description = "Redis 内存超过 80%：淘汰策略为 NoEviction，写满后 API 会失败。"
        scope       = azurerm_managed_redis.main.id
        namespace   = "Microsoft.Cache/redisEnterprise"
        metric      = "usedmemorypercentage"
        aggregation = "Maximum"
        threshold   = 80
        dimensions  = {}
      }
      node-not-ready = {
        description = "有 AKS 节点处于 NotReady。"
        scope       = azurerm_kubernetes_cluster.main.id
        namespace   = "Microsoft.ContainerService/managedClusters"
        metric      = "kube_node_status_condition"
        aggregation = "Average"
        threshold   = 0
        dimensions  = { status2 = "NotReady" }
      }
    },
    # AKS 的出站负载均衡器随集群创建；NAT 模式下首次部署时它还不存在。
    local.aks_uses_lb ? {
      snat-failed = {
        description = "出站 SNAT 连接失败，端口可能不足。"
        scope       = "/subscriptions/${var.subscription_id}/resourceGroups/${azurerm_kubernetes_cluster.main.node_resource_group}/providers/Microsoft.Network/loadBalancers/kubernetes"
        namespace   = "Microsoft.Network/loadBalancers"
        metric      = "SnatConnectionCount"
        aggregation = "Total"
        threshold   = 0
        dimensions  = { ConnectionState = "Failed" }
      }
    } : {},
  )

  activity_alerts = !local.alerts_enabled ? {} : {
    cluster-stopped = "Microsoft.ContainerService/managedClusters/stop/action"
    storage-deleted = "Microsoft.Storage/storageAccounts/delete"
    redis-deleted   = "Microsoft.Cache/redisEnterprise/delete"
  }
}

resource "azurerm_monitor_action_group" "main" {
  count               = local.alerts_enabled ? 1 : 0
  name                = "ag-${var.name}"
  resource_group_name = data.azurerm_resource_group.main.name
  short_name          = substr(var.name, 0, 12)
  tags                = local.tags

  email_receiver {
    name          = "ops"
    email_address = var.alert_email
  }
}

resource "azurerm_monitor_metric_alert" "main" {
  for_each            = local.metric_alerts
  name                = "alert-${var.name}-${each.key}"
  resource_group_name = data.azurerm_resource_group.main.name
  scopes              = [each.value.scope]
  description         = each.value.description
  frequency           = "PT5M"
  window_size         = "PT15M"
  tags                = local.tags

  criteria {
    metric_namespace = each.value.namespace
    metric_name      = each.value.metric
    aggregation      = each.value.aggregation
    operator         = "GreaterThan"
    threshold        = each.value.threshold

    dynamic "dimension" {
      for_each = each.value.dimensions
      content {
        name     = dimension.key
        operator = "Include"
        values   = [dimension.value]
      }
    }
  }

  action {
    action_group_id = azurerm_monitor_action_group.main[0].id
  }
}

resource "azurerm_monitor_activity_log_alert" "main" {
  for_each            = local.activity_alerts
  name                = "alert-${var.name}-${each.key}"
  resource_group_name = data.azurerm_resource_group.main.name
  location            = "global"
  scopes              = [data.azurerm_resource_group.main.id]
  tags                = local.tags

  criteria {
    category       = "Administrative"
    operation_name = each.value
  }

  action {
    action_group_id = azurerm_monitor_action_group.main[0].id
  }
}
