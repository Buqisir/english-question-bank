#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Cloud environment setup script for import (导题) threads. Idempotent: every step
# checks before it installs, and models stay in ~/.cache/huggingface between runs.
# Paste into the environment's setup script:
#   bash .agents/cloud-import-setup.sh
# (Owner 2026-12-07: a new import thread starts ready instead of reusing one thread.)

# OCR (Tesseract chi_sim+eng), ImageMagick, ffmpeg, poppler, signal Python, Node 24,
# Parakeet TDT v2 (onnx-asr int8) + Whisper large-v3-turbo with pinned snapshots.
bash .agents/setup --import-tools-only
export PATH="$HOME/.local/node-24/bin:$PATH"

# Website for the isolated local Review (local-review.mjs) and Screen captures.
corepack enable >/dev/null 2>&1 || true
# Installs server/ and app/ from their lock files and stamps them, so the session-start hook
# (.claude/hooks/session-start.sh) only reinstalls after the lock files change (缺口 #7).
node scripts/ensure-deps.mjs --no-restart
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-/opt/pw-browsers}"
if ! node -e 'const { chromium } = require("./server/node_modules/playwright-core"); require("node:fs").accessSync(chromium.executablePath(), require("node:fs").constants.X_OK)'; then
  pnpm -C app exec playwright install --no-shell chromium
fi

# Local Review copies these databases; user-data.sqlite is created empty and migrated by the server.
bash scripts/init-db.sh
[[ -e data/user-data.sqlite ]] || : > data/user-data.sqlite

# Paper dictionary for cloud walks' T8 typo check: pinned Open Dictionary v2.0 (CC BY-SA 4.0 data),
# downloaded and built under git-ignored data/paper-dictionary/ (~217 MB download, 126 MB built).
bash scripts/fetch-paper-dictionary.sh

# Drive inbox reader (scripts/import-pipeline/drive-inbox.py, key in EQB_DRIVE_SA_JSON_B64).
if ! python3 -c 'import google.oauth2.service_account, requests' >/dev/null 2>&1; then
  python3 -m pip install --disable-pip-version-check --quiet google-auth==2.63.3 requests==2.34.2 \
    || python3 -m pip install --disable-pip-version-check --quiet --break-system-packages google-auth==2.63.3 requests==2.34.2
fi
echo "[cloud-import-setup] ready"
