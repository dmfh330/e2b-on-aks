# 贡献指南

[English](CONTRIBUTING.md) | **简体中文**

请先通过 issue 说明用户影响、预期结果和最小脱敏复现步骤。保密问题使用[私下反馈渠道](SECURITY.zh-CN.md)。请勿上传 `.env`、state、计划、包含凭据的原始 CLI 输出、账号标识或客户数据。

## 本地检查

准备 Bash、Python 3.10+、Terraform 1.11+、Helm、Bun 1.5.0、ShellCheck 和 gitleaks。在 Linux x86-64 上可用 `scripts/install-check-tools.sh <目录>` 下载与 CI 版本相同的后两项，再把该目录加入 `PATH`。在仓库根目录执行以下检查。新机器需要下载依赖，无需登录 Azure。

```bash
REQUIRE_BUILD_TOOLS=1 scripts/check.sh
bun install --cwd docs --frozen-lockfile
bun run --cwd docs build
```

更新截图时请先用上述命令构建 Dashboard，安装 Chrome 或 Chromium，运行 `uv run scripts/capture-dashboard.py`。脚本临时启动本地 standalone 构建副本，使用模拟 API 响应。提交前请检查截图。

## 提交 PR

- 保留至少两个沙箱节点、安全排空和跨节点恢复。使用上游已发布的 E2B 制品。说明常驻费用和 Azure 权限的变化。
- 为变更行为添加回归测试。同步更新英文和简体中文文档。Dashboard 界面、注释和 API 错误提示使用英文。
- 提交标题使用简短英文，例如 `fix: keep sandbox nodes protected during recovery`。PR 中说明检查结果、待验证项、迁移要求和回退方法。
- 云上验收需使用单独授权的环境，按[发布清单](docs/zh/release.md)执行。只记录已脱敏的实测结果，并确认清理情况。
