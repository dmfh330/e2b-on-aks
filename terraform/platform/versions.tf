terraform {
  required_version = ">= 1.11"

  required_providers {
    helm = {
      source  = "hashicorp/helm"
      version = "~> 3.3"
    }
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 3.5"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }

  # 与 infra 相同的 state 账号，key=platform.tfstate；参数见 ../backend.hcl。
  backend "azurerm" {}
}

locals {
  infra = data.terraform_remote_state.infra.outputs

  # AKS 关闭了本地账号，使用 Entra ID 令牌（kubelogin，复用 az login 会话）。
  # 6dae42f8-... 是 AKS AAD Server 的固定应用 ID。
  kube_exec = {
    api_version = "client.authentication.k8s.io/v1beta1"
    command     = "kubelogin"
    args        = ["get-token", "--login", "azurecli", "--server-id", "6dae42f8-4368-4678-94ff-3960e28e3630"]
  }
}

provider "kubernetes" {
  host                   = local.infra.cluster_host
  cluster_ca_certificate = base64decode(local.infra.cluster_ca_certificate)

  exec {
    api_version = local.kube_exec.api_version
    command     = local.kube_exec.command
    args        = local.kube_exec.args
  }
}

provider "helm" {
  kubernetes = {
    host                   = local.infra.cluster_host
    cluster_ca_certificate = base64decode(local.infra.cluster_ca_certificate)
    exec                   = local.kube_exec
  }
}
