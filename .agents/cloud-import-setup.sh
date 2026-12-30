#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Cloud environment setup script for import (导题) threads. Idempotent: every step
# checks before it installs, and models stay in ~/.cache/huggingface between runs.
# Paste into the environment's setup script:
#   bash .agents/cloud-import-setup.sh
# (Owner 2026-12-07: a new import thread starts ready instead of reusing one thread.)

# Keeps secrets out of what commands can print; BASH_ENV in the environment settings points here (BUB-661).
install -D -m 644 .agents/hide-env.sh /usr/local/lib/eqb/hide-env.sh
# A bash whose stdin is a socket reads bash.bashrc instead of BASH_ENV.
if ! grep -q 'eqb hide-env' /etc/bash.bashrc; then
  sed -i '1i [ ! -r "${BASH_ENV:-}" ] || . "$BASH_ENV" # eqb hide-env' /etc/bash.bashrc
fi

# OCR (Tesseract chi_sim+eng), ImageMagick, ffmpeg, poppler, signal Python, Node 24,
# Parakeet TDT v2 (onnx-asr int8) + Whisper large-v3-turbo with pinned snapshots.
bash .agents/setup --import-tools-only
export PATH="$HOME/.local/node-24/bin:$PATH"

# Website for the isolated local Review (local-review.mjs) and Screen captures.
corepack enable >/dev/null 2>&1 || true
# Without this a bare `pnpm` is the latest one, which refuses app's lock file; same version as CI.
corepack prepare pnpm@10.34.9 --activate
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
# Production submit needs the similar-passage embedding model deps (scripts/similar, ~600 MB first time).
# Owner 2026-12-10: cloud import must be able to go on to production; submit refuses without them.
similar_lock="$(sha256sum scripts/similar/package-lock.json | cut -d' ' -f1)"
if [[ "$(cat scripts/similar/node_modules/.eqb-lock-sha256 2>/dev/null)" != "$similar_lock" ]]; then
  npm ci --prefix scripts/similar --no-audit --no-fund
  echo "$similar_lock" > scripts/similar/node_modules/.eqb-lock-sha256
fi
# Second reading of the answer pages (BUB-784), its own Python so nothing else moves. Optional: without it
# `prep --dual-answers` says so and the proofreaders read every answer page.
second_home="$HOME/.local/share/eqbank-second-reading"
second_lock="$(sha256sum scripts/import-pipeline/second-reading-requirements.txt | cut -d' ' -f1)"
if [[ "$(cat "$second_home/.eqb-lock-sha256" 2>/dev/null)" != "$second_lock" ]]; then
  if python3 -m venv --clear "$second_home" \
    && "$second_home/bin/pip" install --disable-pip-version-check --quiet --no-deps -r scripts/import-pipeline/second-reading-requirements.txt \
    && "$second_home/bin/python" -c 'import cv2; from rapidocr import RapidOCR; RapidOCR()' >/dev/null 2>&1; then
    echo "$second_lock" > "$second_home/.eqb-lock-sha256"
  else
    rm -rf "$second_home"
    echo "[cloud-import-setup] second reading not installed; answer pages stay with the proofreaders"
  fi
fi
# Connected-speech marks (连读标注): CPU torch + three pinned phoneme models (~4.6 GB). Optional:
# finish only warns without it and the paper is backfilled later, so a failure must not stop setup.
bash scripts/connected-speech/setup.sh \
  || echo "[cloud-import-setup] connected-speech setup failed; imports continue without 连读标注"

echo "[cloud-import-setup] ready"
