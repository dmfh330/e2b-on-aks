# 出站方式可选后，保留既有 NAT、静态 IP 及子网关联的资源身份。
moved {
  from = azurerm_public_ip.nat
  to   = azurerm_public_ip.nat[0]
}

moved {
  from = azurerm_nat_gateway.main
  to   = azurerm_nat_gateway.main[0]
}

moved {
  from = azurerm_nat_gateway_public_ip_association.main
  to   = azurerm_nat_gateway_public_ip_association.main[0]
}

moved {
  from = azurerm_subnet_nat_gateway_association.system
  to   = azurerm_subnet_nat_gateway_association.main["system"]
}

moved {
  from = azurerm_subnet_nat_gateway_association.sandbox
  to   = azurerm_subnet_nat_gateway_association.main["sandbox"]
}

moved {
  from = azurerm_subnet_nat_gateway_association.dashboard
  to   = azurerm_subnet_nat_gateway_association.main["dashboard"]
}
