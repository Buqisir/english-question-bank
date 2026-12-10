#!/bin/bash
# Cloud sessions only: the environment snapshot can hold server/app node_modules from an
# older lock file (缺口 #7, local Review answered 500). Reinstall what changed and restart a
# running local Review; a no-op in well under a second when everything is current.
set -euo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-.}"

# .agents/setup installs Node 24 here; the dependency trees are built with it.
if [ -x "$HOME/.local/node-24/bin/node" ]; then
  export PATH="$HOME/.local/node-24/bin:$PATH"
  if [ -n "${CLAUDE_ENV_FILE:-}" ] && ! grep -qs 'node-24/bin' "$CLAUDE_ENV_FILE"; then
    echo "export PATH=\"$HOME/.local/node-24/bin:\$PATH\"" >> "$CLAUDE_ENV_FILE"
  fi
fi
command -v pnpm >/dev/null 2>&1 || corepack enable >/dev/null 2>&1 || true

node scripts/ensure-deps.mjs
