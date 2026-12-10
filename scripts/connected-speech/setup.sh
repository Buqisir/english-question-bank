#!/usr/bin/env bash
# Connected-speech (连读标注) model stack for import machines. Idempotent; about 1 GB of
# Python packages (CPU-only torch) plus 3.6 GB of pinned models in ~/.cache/huggingface.
#   bash scripts/connected-speech/setup.sh
# KoelLabs/xlsr-english-01 is gated on Hugging Face (agree once on the model page); the
# download needs a read token: HF_TOKEN, or the cloud environment's huggingface.co secret.
# KoelLabs is AGPL and espeak-ng is GPL: both run only here, offline, never in the website
# (Owner 2026-12-08 04:21 PT).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

home="${EQB_CONNECTED_SPEECH_HOME:-$HOME/.local/share/eqb-connected-speech}"
python="$home/bin/python"
torch_version="2.15.0"
transformers_version="5.27.0"
numpy_version="2.5.5"
hub_version="2.6.0"

if ! command -v espeak-ng >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    sudo_cmd=""; [[ $(id -u) -ne 0 ]] && sudo_cmd="sudo"
    $sudo_cmd apt-get install -y -q espeak-ng >/dev/null 2>&1 || { $sudo_cmd apt-get update -q >/dev/null && $sudo_cmd apt-get install -y -q espeak-ng >/dev/null; }
  elif command -v brew >/dev/null 2>&1; then
    brew install espeak-ng
  else
    echo "[connected-speech] install espeak-ng first" >&2; exit 1
  fi
fi
command -v ffmpeg >/dev/null 2>&1 || { echo "[connected-speech] ffmpeg is required" >&2; exit 1; }

if ! "$python" -c "import importlib.metadata as m; assert m.version('torch').split('+')[0] == '$torch_version'; assert m.version('transformers') == '$transformers_version'; assert m.version('numpy') == '$numpy_version'; assert m.version('huggingface_hub') == '$hub_version'" >/dev/null 2>&1; then
  rm -rf "$home"
  python3 -m venv "$home"
  if [[ "$(uname -s)" == Linux ]]; then
    "$home/bin/pip" install --disable-pip-version-check -q --index-url https://download.pytorch.org/whl/cpu "torch==$torch_version"
  else
    "$home/bin/pip" install --disable-pip-version-check -q "torch==$torch_version"
  fi
  "$home/bin/pip" install --disable-pip-version-check -q "transformers==$transformers_version" "numpy==$numpy_version" "huggingface_hub==$hub_version"
fi

# Pinned revisions live in label.py (MODELS); the cache keeps them across runs.
"$python" - <<'PY'
import os, sys
sys.path.insert(0, 'scripts/connected-speech')
from huggingface_hub import snapshot_download
from label import MODELS
for repo, revision in MODELS.values():
    snapshot_download(repo, revision=revision, allow_patterns=['*.json', '*.safetensors', '*.bin', '*.txt'])
print('[connected-speech] models cached')
PY
echo "[connected-speech] ready: $python"
