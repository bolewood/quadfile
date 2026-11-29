#!/usr/bin/env bash
# Exits 0 only when npm says <name>@<version> does not exist (E404).
# Fails when the version exists, and on any other error, so a registry
# outage can never look like "safe to publish". Used by npm-publish.yml.
set -uo pipefail

spec="${1:?usage: npm-version-absent.sh <name>@<version>}"
errfile=$(mktemp)
trap 'rm -f "$errfile"' EXIT
out=$(npm view "$spec" version --json --registry=https://registry.npmjs.org/ 2>"$errfile")
status=$?

if [ "$status" -eq 0 ]; then
  if [ -n "$out" ] && [ "$out" != "[]" ] && [ "$out" != '""' ]; then
    echo "::error::$spec is already on npm ($out). Bump the version first."
    exit 1
  fi
  # A real package and no matching version can print nothing and exit 0 on
  # some npm versions; that is "absent".
  echo "$spec is not on npm."
  exit 0
fi

code=$(printf '%s' "$out" | node -e '
  let s = ""; process.stdin.on("data", (d) => (s += d));
  process.stdin.on("end", () => { try { console.log(JSON.parse(s).error.code || ""); } catch { console.log(""); } });
')
if [ "$code" = "E404" ]; then
  echo "$spec is not on npm."
  exit 0
fi
echo "::error::Could not check $spec on npm (exit $status, code '${code:-none}'):"
printf '%s\n' "$out"
cat "$errfile"
exit 1
