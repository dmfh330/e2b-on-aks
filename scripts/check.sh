#!/usr/bin/env bash
# 全部离线检查：不需要 az login、集群或 .env。改动提交或部署前运行。
# 缺少 helm、bun、shellcheck、gitleaks 时跳过对应部分并提示。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF="${TF:-terraform}"
cd "$ROOT"

step() { printf '\n==> %s\n' "$*"; }

if [[ ${REQUIRE_BUILD_TOOLS:-0} == 1 ]]; then
  for tool in helm bun shellcheck gitleaks; do
    command -v "$tool" >/dev/null || { echo "Missing required tool: $tool" >&2; exit 1; }
  done
fi

step "Public sources"
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  tracked=$(git ls-files -- references/)
  if [[ -n $tracked ]]; then
    echo 'Keep internal reference material out of the public repository.' >&2
    exit 1
  fi
fi

step "Shell syntax"
for f in scripts/*.sh scripts/lib/*.sh charts/e2b/files/*.sh; do bash -n "$f"; done
if command -v shellcheck >/dev/null; then
  shellcheck -x -S warning scripts/*.sh scripts/lib/*.sh charts/e2b/files/*.sh
else
  echo "Skipping ShellCheck: shellcheck is unavailable"
fi

step "Secrets"
if ! command -v gitleaks >/dev/null; then
  echo "Skipping secret scan: gitleaks is unavailable"
elif ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Skipping secret scan: not a Git checkout"
else
  gitleaks git --redact --no-banner --verbose .
  # 再查当前文件（含未提交、未跟踪的）。先复制一份，避免扫到 .gitignore 排除的 .env 和 state。
  (
    snapshot=$(mktemp -d)
    trap 'rm -rf "$snapshot"' EXIT
    git ls-files -z --cached --others --exclude-standard |
      while IFS= read -r -d '' f; do if [[ -f $f ]]; then printf '%s\0' "$f"; fi; done |
      tar --null -T - -cf - | tar -xf - -C "$snapshot"
    cd "$snapshot"
    gitleaks dir --redact --no-banner --verbose .
  )
fi

step "Python tests"
python3 -B -m unittest discover -s tests

step "Terraform"
"$TF" fmt -check -recursive terraform
# 单独的数据目录，不影响 deploy.sh 在 .terraform 中配置的远程 state。
for module in bootstrap infra platform dashboard; do
  export TF_DATA_DIR="$ROOT/terraform/$module/.terraform/check"
  "$TF" -chdir="terraform/$module" init -backend=false -input=false -lockfile=readonly >/dev/null
  "$TF" -chdir="terraform/$module" validate
  if [ -d "terraform/$module/tests" ]; then "$TF" -chdir="terraform/$module" test; fi
  unset TF_DATA_DIR
done

if command -v helm >/dev/null; then
  step "Helm chart"
  helm lint charts/e2b --quiet --set storage.accountName=a --set kubeletClientId=x --set ingressIP=192.0.2.1 \
    --set ingress.publicIP.name=p --set ingress.publicIP.resourceGroup=r
else
  echo "Skipping Helm: helm is unavailable"
fi

if command -v bun >/dev/null; then
  step "Dashboard"
  (
    cd dashboard
    bun install --frozen-lockfile
    bun lint
    # Use the same type generation, checks, tests and production build as ACR.
    NEXT_TELEMETRY_DISABLED=1 bun run --bun build
  )
else
  echo "Skipping Dashboard: bun is unavailable"
fi

step "All enabled checks passed"
