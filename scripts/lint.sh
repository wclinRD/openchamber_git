#!/usr/bin/env bash
# Validate the Git Graph extension: typecheck the TypeScript sources and confirm
# the three committed bundles are syntactically valid. There is no test runner
# (see AGENTS.md), so this is the verification floor before a commit.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== typecheck =="
bun run typecheck

echo "== bundle syntax =="
for bundle in panel/main.js status/main.js service/main.js; do
  node --check "$bundle"
  echo "  ok $bundle"
done

echo "lint.sh: all checks passed"