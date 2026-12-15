#!/usr/bin/env bash
# Report which validateActions.mts workarounds a given @actions/workflow-parser release still needs.
# Usage: .agents/skills/workflow-validator/check-upgrade.sh [version]   (default: latest)
# Read-only: downloads the tarball to a temp dir, never touches node_modules or package.json.
set -euo pipefail

VERSION="${1:-$(npm view @actions/workflow-parser version)}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
(cd "$TMP" && npm pack --silent "@actions/workflow-parser@$VERSION" >/dev/null && tar xzf ./*.tgz)
PKG="$TMP/package"
DIST="$PKG/dist"

echo "@actions/workflow-parser@$VERSION"
echo "deps: $(jq -c '.dependencies // {}' "$PKG/package.json")"
echo

status() { printf '%-44s %s\n' "$1" "$2"; }

# 1. JSON import attribute (loader hook in validateActions.mts)
if grep -qE 'import [A-Za-z]+ from "[^"]+\.json";' "$DIST/workflows/workflow-schema.js" "$DIST/actions/action-schema.js" 2>/dev/null; then
  status "1. loader hook (bare JSON import)" "STILL NEEDED"
elif grep -qE '\.json" with \{ *type: *"json" *\}' "$DIST/workflows/workflow-schema.js" "$DIST/actions/action-schema.js" 2>/dev/null; then
  status "1. loader hook (bare JSON import)" "REMOVABLE: imports use with { type: \"json\" }"
else
  status "1. loader hook (bare JSON import)" "CHANGED: schema files moved or no longer imported, inspect dist/"
fi

# 2. ErrorPolicy enum exported from the package root (TRY_CONVERSION = 1 constant)
if grep -q ErrorPolicy "$DIST/index.d.ts"; then
  status "2. TRY_CONVERSION magic number" "REMOVABLE: import { ErrorPolicy } from root"
else
  status "2. TRY_CONVERSION magic number" "STILL NEEDED"
fi

# 3. Deep imports (parseAction, parseFileReference)
for sym in parseAction parseFileReference; do
  if grep -q "$sym" "$DIST/index.d.ts"; then
    status "3. deep import of $sym" "REMOVABLE: exported from root"
  else
    status "3. deep import of $sym" "STILL NEEDED"
  fi
done
[ -f "$DIST/actions/index.js" ] || status "   actions/index.js" "MISSING: deep import path broke"
[ -f "$DIST/workflows/file-reference.js" ] || status "   workflows/file-reference.js" "MISSING: deep import path broke"

# 4. Message text used to skip unresolved external reusable workflows
if grep -q '"Unable to find reusable workflow"' "$DIST/model/convert.js"; then
  status "4. UNRESOLVED message match" "UNCHANGED (filter still works)"
else
  status "4. UNRESOLVED message match" "CHANGED: update UNRESOLVED in validateActions.mts"
fi

# 5. Reusable workflow fetch depth
if grep -q "Currently only a fetch depth of 0 or 1" "$DIST/model/convert.d.ts"; then
  status "5. fetchReusableWorkflowDepth" "max 1 (nested calls not followed)"
else
  status "5. fetchReusableWorkflowDepth" "CHANGED: read WorkflowTemplateConverterOptions docs"
fi

# 6. Exports map (deep imports rely on "./*")
status "6. exports map" "$(jq -c .exports "$PKG/package.json")"
