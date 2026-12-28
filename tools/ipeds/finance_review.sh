#!/usr/bin/env bash
# Prepare one review against this checkout. Never push, open issues or publish.
set -euo pipefail
out=${1:?refresh evidence directory}
branch=chore/ipeds-finance
files=(tools/ipeds/finance_{sources.sha256,cpi.csv} web/src/data/finance
       web/src/lib/finance-pilot-digests.ts)
test ! -e "$out/refresh.patch"
status=$(python -c 'import json,sys; print(json.load(open(sys.argv[1]))["status"])' "$out/summary.json")
git diff --cached --quiet
git diff --check HEAD
# Do not package unexpected changes, including untracked files.
git diff --quiet HEAD -- . "${files[@]/#/:(exclude)}"
test -z "$(git ls-files --others --exclude-standard)"
# A refresh only edits files. Adding or dropping a school is a roster change.
test -z "$(git diff --name-only --diff-filter=m HEAD)"
if [[ $status == unchanged ]]; then
  git diff --quiet HEAD
  echo "The approved snapshot reproduces. No new proposal."
  exit 0
fi
[[ $status == changed && -s "$out/summary.md" ]]
if git diff --quiet HEAD -- "${files[@]}"; then exit 1; fi
pending=$(git ls-remote --heads origin "refs/heads/$branch")
if [[ -n $pending ]]; then
  git fetch --quiet --no-tags --depth=1 origin "refs/heads/$branch"
  if git diff --quiet FETCH_HEAD -- "${files[@]}"; then
    echo "This proposal already exists on $branch."
    exit 0
  fi
  echo "Reconcile with $branch in the same review before replacing any pending work."
fi
git diff --binary --full-index HEAD -- "${files[@]}" > "$out/refresh.patch"
git apply --cached --check "$out/refresh.patch"
{
  printf 'Review against %s on the single branch `%s` into `main`.\n' "$(git rev-parse HEAD)" "$branch"
  echo
  cat "$out/summary.md"
} > "$out/review.md"
cat "$out/review.md"
