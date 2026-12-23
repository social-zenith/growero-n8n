#!/usr/bin/env bash
# On a push to develop, every new first-parent commit must be a pull-request
# merge, or carry the trailer `Deploy-Direct: yes`.
#
# Older history is not re-judged: direct commits already on develop stay there.
# A failed run fails CI, and CD deploys only after CI succeeds, so a direct push
# does not go live. GitHub Free cannot require a pull request; this is the
# check that still runs. workflow_dispatch of CD stays the emergency deploy.
#
# Pass when each new first-parent commit has at least two parents, or its
# subject starts with "Merge pull request #" or "Merge branch ", or the body
# contains a `Deploy-Direct: yes` trailer. An empty range passes. A new branch
# (before = all zeros) passes. If `before` is not in the clone, fail: the
# checkout's fetch-depth must be 0.
set -euo pipefail

if [[ "${GITHUB_EVENT_NAME:-}" != push ]]; then
  echo "not a push; pull-request gate skipped"
  exit 0
fi
if [[ "${GITHUB_REF:-}" != refs/heads/develop ]]; then
  echo "not develop; pull-request gate skipped"
  exit 0
fi

before="${PUSH_BEFORE:-}"
sha="${PUSH_SHA:-${GITHUB_SHA:-}}"

if [[ -z "$before" || "$before" == 0000000000000000000000000000000000000000 ]]; then
  echo "new branch or empty before; pull-request gate skipped"
  exit 0
fi

if ! git cat-file -e "${before}^{commit}" 2>/dev/null; then
  echo "::error::fetch-depth must be 0; before commit ${before} is not in this clone"
  exit 1
fi

commits=()
while IFS= read -r line; do
  [[ -n "$line" ]] && commits+=("$line")
done < <(git log --first-parent --format='%H' "${before}..${sha}")
if [[ ${#commits[@]} -eq 0 ]]; then
  echo "empty range; pull-request gate passed"
  exit 0
fi

fail=0
for commit in "${commits[@]}"; do
  parents="$(git rev-list --parents -n 1 "$commit")"
  # shellcheck disable=SC2086
  set -- $parents
  shift
  parent_count=$#
  subject="$(git log -1 --format='%s' "$commit")"
  body="$(git log -1 --format='%b' "$commit")"
  if [[ "$parent_count" -ge 2 ]]; then
    echo "ok ${commit} merge (${parent_count} parents)"
    continue
  fi
  if [[ "$subject" == "Merge pull request #"* || "$subject" == "Merge branch "* ]]; then
    echo "ok ${commit} subject"
    continue
  fi
  if grep -q '^Deploy-Direct: yes$' <<<"$body"; then
    echo "ok ${commit} Deploy-Direct"
    continue
  fi
  echo "::error::${commit:0:8} landed on develop without a pull request. Open a PR and merge it (Create a merge commit). A squash or a direct push needs the trailer line 'Deploy-Direct: yes' and still has to pass the rest of CI."
  fail=1
done

exit "$fail"
