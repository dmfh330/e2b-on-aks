---
layout: home
hero:
  name: E2B on AKS
  text: Multi-node E2B sandboxes on Azure
  tagline: Terraform deployment of the self-hosted E2B runtime on Azure Kubernetes Service. A community project, not an official Microsoft or E2B product.
  actions:
    - theme: brand
      text: Quickstart
      link: /quickstart
    - theme: alt
      text: Architecture
      link: /architecture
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
    details: Low-cost defaults with a documented estimate and ways to reduce it further.
    link: /cost
---
