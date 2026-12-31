#!/usr/bin/env bash
# 下载 scripts/check.sh 使用的 ShellCheck 和 gitleaks（Linux x86-64），校验 sha256 后放入指定目录。
# 用法：scripts/install-check-tools.sh <目录>
set -euo pipefail

SHELLCHECK_VERSION=0.12.0
SHELLCHECK_SHA256=11b3672390576d2dc9d7172d52d51a90f917100b07e0f840a1a96bcc6bc9294e
GITLEAKS_VERSION=8.30.1
GITLEAKS_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb

[[ $# == 1 && -n $1 ]] || { echo "Usage: $0 <directory>" >&2; exit 2; }
[[ $(uname -sm) == "Linux x86_64" ]] || { echo "Linux x86-64 only. Install ShellCheck and gitleaks with your package manager." >&2; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fetch() {
  curl -fsSL --retry 3 -o "$tmp/$3" "$1"
  echo "$2  $tmp/$3" | sha256sum -c --quiet -
}
fetch "https://github.com/koalaman/shellcheck/releases/download/v$SHELLCHECK_VERSION/shellcheck-v$SHELLCHECK_VERSION.linux.x86_64.tar.gz" \
  "$SHELLCHECK_SHA256" shellcheck.tar.gz
fetch "https://github.com/gitleaks/gitleaks/releases/download/v$GITLEAKS_VERSION/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
  "$GITLEAKS_SHA256" gitleaks.tar.gz

tar -xzf "$tmp/shellcheck.tar.gz" -C "$tmp" --strip-components=1 "shellcheck-v$SHELLCHECK_VERSION/shellcheck"
tar -xzf "$tmp/gitleaks.tar.gz" -C "$tmp" gitleaks
mkdir -p "$1"
install -m 0755 "$tmp/shellcheck" "$tmp/gitleaks" "$1/"
echo "Installed ShellCheck $SHELLCHECK_VERSION and gitleaks $GITLEAKS_VERSION in $1"
