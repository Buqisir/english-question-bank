#!/usr/bin/env bash
# 獭石讲义卷面的黑体：思源黑体 CN（Source Han Sans CN 2.005，Adobe，SIL OFL 1.1）。v1 只用于标签、边注、表格；v2 是「编者」那一种声音，加 Medium。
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
fetch SubsetOTF/CN/SourceHanSansCN-Medium.otf SourceHanSansCN-Medium.otf
fetch LICENSE.txt LICENSE.txt
( cd "$dir" && sha256sum -c - <<'SUMS'
e2bc8a2e7f37474b774fff8db758681ece40bb6947a90d571bce9dd60671a8e4  SourceHanSansCN-Regular.otf
62383707c086a32f3afd5e293f34c7eff64c7fea31f579fdc6cbe34d920519a6  SourceHanSansCN-Bold.otf
a94e558a2fe972bee4f46bce0843abff37063fd68c33f1e7d9058f6f09432b01  SourceHanSansCN-Medium.otf
fcac737e761ec63dbfbdce11030a1780161920d80315edba9c8beff1c2bac5a2  LICENSE.txt
SUMS
)

# 讲义 v2 页首英文大写标题：Inter Light（Rasmus Andersson，SIL OFL 1.1），上游 rsms/inter 标签 v4.1 的 docs/font-files。
# 界面用的 Inter 由系统字体提供，仓库里没有字体文件，所以按同样规矩取官方文件并钉校验值。
inter="$root/data/official-fonts/inter"
ibase="https://raw.githubusercontent.com/rsms/inter/v4.1"
mkdir -p "$inter"
[ -f "$inter/Inter-Light.woff2" ] || curl -fsSL --retry 3 -o "$inter/Inter-Light.woff2" "$ibase/docs/font-files/Inter-Light.woff2"
# 大字版（12-11）页首标题改用 Inter Regular：全册不用 Light
[ -f "$inter/Inter-Regular.woff2" ] || curl -fsSL --retry 3 -o "$inter/Inter-Regular.woff2" "$ibase/docs/font-files/Inter-Regular.woff2"
[ -f "$inter/LICENSE.txt" ] || curl -fsSL --retry 3 -o "$inter/LICENSE.txt" "$ibase/LICENSE.txt"
( cd "$inter" && sha256sum -c - <<'SUMS'
e111a1e2ad914ccda9179b95e83fb10234dd52a1932e0b93c480476227983fd9  Inter-Light.woff2
e06f6b1bc553aaea4e4668023ed0ab0a147129c3107f511bc7d03d361b0ae085  Inter-Regular.woff2
262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a  LICENSE.txt
SUMS
)
