---
layout: home
hero:
  name: E2B on AKS
  text: 在 Azure 上运行多节点 E2B 沙箱
  tagline: 用 Terraform 在 Azure Kubernetes Service 上部署自托管 E2B。本项目是社区示例，不是 Microsoft 或 E2B 的官方产品。
  actions:
    - theme: brand
      text: 快速开始
      link: /zh/quickstart
    - theme: alt
      text: 架构
      link: /zh/architecture
features:
  - title: 多节点沙箱
    details: Firecracker 微虚机分布在多个 AKS 节点上，沙箱节点池自动伸缩。
    link: /zh/architecture
  - title: 任意节点恢复
    details: 模板和快照存放在 Azure Blob，暂停的沙箱可以在其他节点恢复。
    link: /zh/verification
  - title: Azure 托管服务
    details: AKS、Azure Managed Redis、Blob、Workload Identity，PostgreSQL 由使用者提供。
    link: /zh/deployment
  - title: 成本优先
    details: 低成本默认配置，附估算依据和进一步降本的方法。
    link: /zh/cost
---
