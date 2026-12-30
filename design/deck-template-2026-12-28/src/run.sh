#!/usr/bin/env bash
# 用法：bash run.sh <输出目录>。生成 13 页画布源文件，并截成 1600×900 的 o-*.png。要 playwright。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; mkdir -p "$1"; out="$(cd "$1" && pwd)"
node "$here/build.mjs" "$out"
node "$here/shots.cjs" "$out" Spec1 Spec2 Spec3 Main Map2 Map3 Passage Q25a Q25 Q26 Swap Fill End
