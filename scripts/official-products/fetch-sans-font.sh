#!/usr/bin/env bash
# 獭石讲义卷面的第三款字：思源黑体 CN（Source Han Sans CN 2.005，Adobe，SIL OFL 1.1），只用于标签、边注、表格。
# 取上游官方仓库固定提交的 SubsetOTF/CN 原文件，不改字表；校验值不对就失败。
# 来源：https://github.com/adobe-fonts/source-han-sans ，release 分支 2026-12-11 指向的提交：
#   a4f7cf94edfb9d7ffbdfc4841de276358bd7e0f2
# 样张阶段放在 data/official-fonts/（data/* 不进 git）；进 main 前要按 app/public/fonts/paper/README.md 的规矩
# 补出处说明并入 SHA256SUMS，那一步要 Owner 点头。
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
dir="$root/data/official-fonts/source-han-sans"
commit=a4f7cf94edfb9d7ffbdfc4841de276358bd7e0f2
base="https://raw.githubusercontent.com/adobe-fonts/source-han-sans/$commit"
mkdir -p "$dir"
fetch() { [ -f "$dir/$2" ] || curl -fsSL --retry 3 -o "$dir/$2" "$base/$1"; }
fetch SubsetOTF/CN/SourceHanSansCN-Regular.otf SourceHanSansCN-Regular.otf
fetch SubsetOTF/CN/SourceHanSansCN-Bold.otf SourceHanSansCN-Bold.otf
fetch LICENSE.txt LICENSE.txt
cd "$dir"
sha256sum -c - <<'SUMS'
e2bc8a2e7f37474b774fff8db758681ece40bb6947a90d571bce9dd60671a8e4  SourceHanSansCN-Regular.otf
62383707c086a32f3afd5e293f34c7eff64c7fea31f579fdc6cbe34d920519a6  SourceHanSansCN-Bold.otf
fcac737e761ec63dbfbdce11030a1780161920d80315edba9c8beff1c2bac5a2  LICENSE.txt
SUMS
