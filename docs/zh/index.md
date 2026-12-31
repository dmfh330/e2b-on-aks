---
layout: home
hero:
  name: E2B on AKS
  text: 在 Azure 上运行多节点 E2B 沙箱
  tagline: 用 Terraform 在 AKS 上部署 Firecracker 沙箱，按负载伸缩，在另一台主机恢复已暂停的任务。本项目由社区独立维护，与 Microsoft 和 E2B 无官方隶属关系。
  actions:
    - theme: brand
      text: 快速开始
      link: /zh/quickstart
    - theme: alt
      text: 架构
      link: /zh/architecture
    - theme: alt
      text: 已验证版本
      link: /zh/release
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
    details: 默认四台节点约 $795/月，另计 PostgreSQL 和浮动用量。可按构建窗口和私有终结点配置比较成本。
    link: /zh/cost
---
