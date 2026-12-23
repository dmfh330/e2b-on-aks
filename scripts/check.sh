#!/usr/bin/env bash
# 全部离线检查：不需要 az login、集群或 .env。改动提交或部署前运行。
# 缺少 helm、bun 时跳过对应部分并提示。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF="${TF:-terraform}"
cd "$ROOT"

step() { printf '\n==> %s\n' "$*"; }

step "shell 语法"
for f in scripts/*.sh scripts/lib/*.sh; do bash -n "$f"; done

step "Python 测试"
python3 -B -m unittest discover -s tests

step "Terraform"
"$TF" fmt -check -recursive terraform
# 单独的数据目录，不影响 deploy.sh 在 .terraform 中配置的远程 state。
for module in bootstrap infra platform dashboard; do
  export TF_DATA_DIR="$ROOT/terraform/$module/.terraform/check"
  "$TF" -chdir="terraform/$module" init -backend=false -input=false >/dev/null
  "$TF" -chdir="terraform/$module" validate
  if [ -d "terraform/$module/tests" ]; then "$TF" -chdir="terraform/$module" test; fi
  unset TF_DATA_DIR
done

if command -v helm >/dev/null; then
  step "Helm chart"
  helm lint charts/e2b --quiet --set storage.accountName=a --set kubeletClientId=x --set ingressIP=192.0.2.1 \
    --set ingress.publicIP.name=p --set ingress.publicIP.resourceGroup=r
else
  echo "跳过 Helm：未安装 helm"
fi

if command -v bun >/dev/null; then
  step "Dashboard"
  (
    cd dashboard
    bun install --frozen-lockfile
    bunx next typegen
    bun check
    bun lint
    bun test
  )
else
  echo "跳过 Dashboard：未安装 bun"
fi

step "全部通过"
