---
layout: home
hero:
  name: E2B on AKS
  text: Multi-node E2B sandboxes on Azure
  tagline: Deploy Firecracker sandboxes on AKS with Terraform. Scale with demand and resume paused workloads on another host. Community project maintained independently of Microsoft and E2B.
  actions:
    - theme: brand
      text: Quickstart
      link: /quickstart
    - theme: alt
      text: Architecture
      link: /architecture
    - theme: alt
      text: Tested versions
      link: /release
features:
  - title: Multi-node sandboxes
    details: Firecracker microVMs are scheduled across several AKS nodes, and the sandbox node pool scales automatically.
    link: /architecture
  - title: Resume on any node
    details: Templates and snapshots live in Azure Blob Storage, so a paused sandbox can resume on a different node.
    link: /verification
  - title: Azure managed services
    details: AKS, Azure Managed Redis, Blob Storage, Workload Identity and your own PostgreSQL.
    link: /deployment
  - title: Cost aware
    details: Four-node baseline around $795/month before PostgreSQL and variable usage. Compare build windows and private endpoints.
    link: /cost
---
