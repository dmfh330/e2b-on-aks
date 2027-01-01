# AGENTS.md

## 项目目标

本项目要解决的核心问题是：**把 E2B 以多节点方式部署到微软云（Azure）上，充分利用 AKS 的托管 Kubernetes 能力**（多节点池、弹性伸缩、托管控制面、Entra ID / Workload Identity 集成，以及 PostgreSQL、Redis、Blob 等 Azure 托管服务）。最终交付一套用 Terraform 部署的完整方案：

- 基于上游 [e2b-dev/runtime](https://github.com/e2b-dev/runtime)（原 e2b-dev/infra，已改名）的**最新版本**（要求见下文「上游版本要求」），全部基础设施和平台组件都用 Terraform 部署（`terraform/bootstrap` → `terraform/infra` → `terraform/platform` → `terraform/dashboard`，应用部分用 `charts/e2b`，管理控制台在 `dashboard/`，见 `docs/dashboard.md`）。
- 配套双语文档（`docs/`、`README.md`，默认英文、可切换中文），覆盖架构、部署、运维、故障排查和验收（见下文「文档维护」）。
- **沙箱必须多节点运行，不能是单节点**：orchestrator 分布在多个 AKS 节点上，API 自动发现这些节点并把沙箱调度到不同节点；模板和快照通过 Blob 共享，暂停后可以在任意节点恢复。验收方法见 `docs/verification.md`。
- **所有 Terraform 资源都在微软云（Azure）上创建，且每个支持标签的 Azure 资源都必须带以下标签**：

  ```json
  {
    "Cogscontrol": "Ignore",
    "CostControl": "Ignore",
    "SecurityControl": "Ignore"
  }
  ```

  这些标签定义在各根模块的 `local.required_tags` 中，并合并进 `local.tags`（放在 merge 最后，`var.tags` 无法覆盖）。新增 `azurerm_*` 资源时，只要资源支持 `tags` 参数，就必须设置 `tags = local.tags`。

## 架构与成本原则

`references/` 存放不属于本项目代码的参考资料，不参与部署，也不进文档站（见下文「文档维护」）。架构选型和变更前先读 [资源差异与低成本部署策略](./docs/zh/cost.md)。涉及资源、组件或默认规格变化时同步更新该文档。

- 在保留多节点沙箱和跨节点恢复的前提下，优先采用官方 BYOC 已核实的公开组件、设计模式及 AKS 原生能力。先查上游和现有开源实现；只有官方实现未公开、无法核实且现有组件不能满足需求时，才做最小必要的自建适配，并记录原因和替换条件。
- 成本优先：使用满足容量和兼容性要求的低价规格，尽量共享节点、减少常驻节点和固定费用。官方历史节点数不作为最低配置。新增专用池、高价 SKU、常驻服务前说明成本、启用条件和低成本替代方案。不要为省钱牺牲沙箱排空、隔离或双节点底线。

## 先调研再实现

遇到不熟悉的功能，不要立即自己重新实现：

- 先在 GitHub 上查找相关资料和开源包，检索同类开源项目，阅读其源码、文档和 issue。
- 比较不同项目的实现思路和取舍，优先复用成熟的开源包，或借鉴经过验证的设计；确认没有合适方案后再自己实现。
- 引入依赖或借鉴代码前，确认许可证兼容、项目仍在维护，并在改动说明中写明参考来源和选择理由。

## 浏览器使用

在 OpenCode 中需要使用浏览器时，只用内置的 `browser` 工具，不要调用外部浏览器；`scripts/capture-dashboard.py` 除外。

## 订阅治理自动化

部分订阅的组织策略会删除资源标签、停止 AKS 集群或改写存储账号的访问开关，这是外部漂移，不是本项目缺陷：不要为此改代码、加定时任务或删除 `required_tags`。集群被停时，启动会产生费用，先征得用户同意。

## 公开仓库与敏感信息

**本仓库按公开仓库对待。**

- 不要提交 `.env`、state、`backend.hcl`、密钥、令牌、连接串。
- 不要写入个人信息和账户标识：姓名、邮箱、订阅和租户 ID、公网 IP、资源账号名，以及任何第三方未公开的资料。
- 实测报告放在 `docs/reports/`，按 `docs/zh/reports/README.md` 的要求脱敏，机型和测量数据保留。

## 上游版本要求

**必须使用 E2B 相应代码库的最新代码和最新发布版本**，不允许沿用过时版本：

- 涉及的上游代码库：[e2b-dev/runtime](https://github.com/e2b-dev/runtime)（原 e2b-dev/infra；API、client-proxy、orchestrator、template-manager、db-migrator 及 `embed/kubernetes` 部署参考）、[e2b-dev/E2B](https://github.com/e2b-dev/E2B)（SDK、CLI，验收时使用）以及 envd 等相关组件。
- 开始任何改动前，先查看上游 `main` 分支的最新提交和最新发布，确认本仓库用的版本是不是最新的；如果不是，先升级到最新版本，再在此基础上工作。
- 版本固定在 `charts/e2b/values.yaml` 的 `images` 和 `artifacts` 中（`charts/e2b/Chart.yaml` 的 `appVersion` 要同步更新），以上游 `embed/kubernetes/kustomization.yaml` 等文件里的最新发布版本为准。升级后要核对上游的配置项、环境变量、数据库迁移、服务依赖有没有变化，并同步修改 chart、Terraform 和文档。
- 参考上游实现、排查问题或移植配置时，一律以上游最新代码为准，不要依据旧版本代码、过期文档或记忆中的实现。
- 坚持**不修改 E2B 代码**的原则：只使用上游发布的公开镜像和二进制，适配 Azure/AKS 的工作放在 Terraform、chart 和配置层完成。
- 升级后必须按 `docs/verification.md` 重新做多节点验收，并在文档中记录当前使用的上游版本。

## 语言要求

跟 coding agents 的交互要使用中文简体。大模型的输出过程要用中文简体。

**Git 提交默认使用英文**：提交标题和正文、PR 标题和描述都用英文，沿用 `docs:`、`feat:`、`fix:` 等类型前缀。

**公开文档默认英文，可切换中文**，具体要求见下文「文档维护」。

**Dashboard 界面必须全部使用英文**：`dashboard/` 中所有面向用户的文字（导航、标题、表头、按钮、占位符、toast、确认框、错误提示、`aria-label`、页面 metadata）以及 `/api/*` 返回的错误信息，一律使用英文，不得使用中文或其他语言；`<html lang="en">`，日期和数字格式化使用 `en-US`。`dashboard/` 下的代码注释和配置注释也用英文。中英文文档引用界面文字时都保留英文原文（例如「Sign out」）。

## 文档维护

`docs/` 由 coding agent 负责维护，经 VitePress 生成站点，推送后由 `.github/workflows/docs.yml` 发布到 GitHub Pages。

- **双语成对**：英文是默认版本（`docs/<名称>.md`、`README.md`、`SECURITY.md`），中文在 `docs/zh/<同名>.md`、`README.zh-CN.md`、`SECURITY.zh-CN.md`。新增、修改、删除或改名时两种语言在同一次提交中完成，内容保持一致。H1 下保留语言切换行（`**English** | [简体中文](…)` 或 `[English](…) | **简体中文**`）。
- **随代码更新**：改动代码或配置时，同一次提交中更新对应文档：

  | 改动位置 | 需要检查的文档 |
  |---|---|
  | `terraform/`、`scripts/deploy.sh`、`.env.example` | `deployment`、`architecture`、`operations`、`quickstart`、`cost` |
  | `charts/e2b/` | `architecture`、`operations`、`troubleshooting`；版本变化同时更新 `README` |
  | `dashboard/`、`terraform/dashboard/` | `dashboard`、`abuse-monitoring` |
  | 验收脚本与测试步骤 | `verification`、`reports/` |

- **README 引导到文档站**：两份主 `README` 中指向文档的链接用文档站完整地址（英文版指向英文页，中文版指向 `zh/` 页），不用仓库内相对路径；源码链接仍用相对路径。
- **新页面**要加到 `docs/.vitepress/config.mts` 的侧边栏。
- **不公开的内容**：`references/` 只是内部参考资料，不做成文档页面，不加入侧边栏，公开文档也不链接到它。
- **检查**：`scripts/check.sh` 检查链接、锚点和中英文配对；改动文档后再运行 `cd docs && bun install --frozen-lockfile && bun run build`。
