# Contributing

**English** | [简体中文](CONTRIBUTING.zh-CN.md)

Start with an issue describing the user impact, expected outcome and a minimal, sanitized reproduction. For confidential reports, use [the private reporting process](SECURITY.md). Never upload `.env`, state, plans, raw CLI output containing credentials, account identifiers or customer data.

## Local checks

Use Bash, Python 3.10+, Terraform 1.11+, Helm, Bun 1.5.0, ShellCheck and gitleaks. On Linux x86-64, `scripts/install-check-tools.sh <directory>` downloads the last two at the versions CI uses; add that directory to `PATH`. Run these checks from the repository root. They need package downloads on a fresh machine and do not require an Azure login.

```bash
REQUIRE_BUILD_TOOLS=1 scripts/check.sh
bun install --cwd docs --frozen-lockfile
bun run --cwd docs build
```

To refresh the screenshots, build the Dashboard first with the command above, install Chrome or Chromium, and run `uv run scripts/capture-dashboard.py`. It serves a temporary local copy of the standalone build and supplies synthetic API responses. Review the images before submission.

## Pull requests

- Keep the minimum of two sandbox nodes, safe draining and cross-node recovery. Use published E2B artifacts. Explain any change to recurring costs or required Azure permissions.
- Add regression coverage for the changed behavior. Keep English and Simplified Chinese documentation in sync. Use English for Dashboard UI, comments and API errors.
- Use a short English commit subject such as `fix: keep sandbox nodes protected during recovery`. Include test results, known gaps, migration requirements and rollback notes in the PR.
- For live verification, use a separately authorized deployment and follow the [release checklist](docs/release.md). Include only redacted field results and confirm cleanup.
