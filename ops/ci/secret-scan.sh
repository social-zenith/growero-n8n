#!/usr/bin/env bash
# secret-scan.sh — fail CI when a credential is committed.
# Canonical copy: growero-backend/ops/ci/secret-scan.sh (ops/sync-repos.sh copies it).
#
# Two passes with gitleaks:
#   1. the tracked files of HEAD (a `git archive`, so node_modules, coverage and build
#      output are never read);
#   2. the commits in SECRET_SCAN_RANGE (`<base>..<head>`), when given: a key that was
#      added and removed again inside one push is still in the history.
# Matches are redacted in the output. Rules and exceptions: ops/gitleaks.toml when the
# repo has one, otherwise gitleaks' defaults.
#
# gitleaks is downloaded at a pinned version and checked against the release checksum
# (the gitleaks GitHub Action needs a paid licence for organisation repositories).
# Env: SECRET_SCAN_RANGE (optional), GITLEAKS_BIN (optional: use this binary instead).
set -euo pipefail

VERSION=8.30.1
root="$(git rev-parse --show-toplevel)"
# An array that is never empty: bash 3.2 (macOS) treats an empty one as unset under `set -u`.
scan=(--redact --no-banner)
if [[ -f "$root/ops/gitleaks.toml" ]]; then scan+=(--config "$root/ops/gitleaks.toml"); fi

install_gitleaks() {
  local asset sum dir
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) asset=linux_x64 sum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
    Darwin-arm64) asset=darwin_arm64 sum=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
    *)
      echo "✗ no pinned gitleaks ${VERSION} checksum for $(uname -s)-$(uname -m); set GITLEAKS_BIN" >&2
      exit 2
      ;;
  esac
  dir="$(mktemp -d)"
  curl -sSfL -o "$dir/gitleaks.tar.gz" \
    "https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/gitleaks_${VERSION}_${asset}.tar.gz"
  if command -v sha256sum >/dev/null; then
    echo "${sum}  $dir/gitleaks.tar.gz" | sha256sum -c - >/dev/null
  else
    echo "${sum}  $dir/gitleaks.tar.gz" | shasum -a 256 -c - >/dev/null
  fi
  tar -xzf "$dir/gitleaks.tar.gz" -C "$dir" gitleaks
  echo "$dir/gitleaks"
}

bin="${GITLEAKS_BIN:-}"
[[ -n "$bin" ]] || bin="$(install_gitleaks)"

tree="$(mktemp -d)"
trap 'rm -rf "$tree"' EXIT
git -C "$root" archive HEAD | tar -x -C "$tree"
echo "▶ gitleaks $("$bin" version): tracked files of $(git -C "$root" rev-parse --short HEAD)"
(cd "$tree" && "$bin" dir . "${scan[@]}")

range="${SECRET_SCAN_RANGE:-}"
# A new branch reports an all-zero "before"; a shallow clone may not hold the base.
if [[ -n "$range" && "$range" != 0000000* ]] && git -C "$root" rev-parse --quiet --verify "${range%%..*}^{commit}" >/dev/null; then
  echo "▶ gitleaks: commits ${range}"
  "$bin" git "$root" "${scan[@]}" --log-opts="$range"
else
  echo "ℹ no commit range to scan (SECRET_SCAN_RANGE is ${range:-unset} or its base is not in this clone)"
fi
echo "✓ no secrets found"
