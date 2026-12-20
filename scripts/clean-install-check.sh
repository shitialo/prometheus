#!/usr/bin/env bash
# PROMETHEUS — clean-install check from the committed tree.
# Archives HEAD into a temp dir, installs locked deps, runs tests, rebuilds evidence
# and proves it is byte-identical, builds, and verifies.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d /tmp/prometheus-clean-XXXXXX)"
MANIFEST="$(mktemp /tmp/prometheus-evidence-XXXXXX)"
trap 'rm -rf "$TMP" "$MANIFEST"' EXIT

echo "== clean checkout of HEAD -> $TMP"
git -C "$ROOT" archive HEAD | tar -x -C "$TMP"
cd "$TMP"
test -f package-lock.json
test -f LICENSE
test -f GOALCUP.md
test -f src/data/exhibit.json

echo "== npm ci"
npm ci --no-audit --no-fund

echo "== npm test"
npm test

echo "== rebuild evidence and check it is byte-identical"
sha256sum evidence/search.json evidence/validation.json evidence/survey.json src/data/exhibit.json > "$MANIFEST"
npm run search >/dev/null
npm run freeze >/dev/null
npm run exhibit >/dev/null
npm run survey >/dev/null
sha256sum -c "$MANIFEST"

echo "== npm run build"
npm run build

echo "== npm run verify"
npm run verify

test -f dist/index.html
test -n "$(ls dist/assets/*.js 2>/dev/null || true)"
echo "CLEAN INSTALL CHECK PASSED (temp dir removed)"
