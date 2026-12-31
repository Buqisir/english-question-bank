#!/bin/bash
# 单元包：生产服务器上的只读运行（Owner 决定卡逐次同意：12-10 18:01 PT 第一次、19:06 PT 补跑、19:20 PT 第三次按「真题优先、模拟卷补」重建；Fable 12-10 18:05 PT 定的五个条件）。
# 用法（用户 eqb）：bash prod-readonly-run.sh <临时目录>
#   临时目录由 mktemp -d 建（700、属主 eqb），里面已放好 repo/scripts/unit-pack、repo/data/vocabulary/unit-pack、work/ 加注和改编结果。
# 读：出现索引 otter.sqlite（readOnly + query_only）、题库库（readOnly，一条话题聚合查询）、当前发布版本的讲评文件（逐卷读）。
# 写：只写 <临时目录>/out 和 <临时目录>/out.tar.xz。不调接口，不建临时表，不 VACUUM，不改生产目录。
set -u
T=$(realpath -e "$1" 2>/dev/null) || { echo "bad temp dir: $1"; exit 2; }
case "$T" in /tmp/tmp.*/*) echo "bad temp dir: $T"; exit 2 ;; /tmp/tmp.[A-Za-z0-9]*) ;; *) echo "bad temp dir: $T"; exit 2 ;; esac
[ -d "$T/repo/scripts/unit-pack" ] || { echo "code missing"; exit 2; }
CUR=${EQB_CURRENT:-/opt/eqb/current}   # 只给本地演练用；生产上不设

# ---- 预检：忙就退出，什么都不读 ----
LOAD=$(cut -d' ' -f1 /proc/loadavg)
if awk -v l="$LOAD" 'BEGIN { exit !(l > 2) }'; then echo "PRECHECK busy: load $LOAD"; exit 3; fi
BUSY=$(pgrep -af 'paper-import|import-pipeline|ship-main|deploy|otter-index/backfill' | grep -v -e pgrep -e prod-readonly-run || true)
if [ -n "$BUSY" ]; then echo "PRECHECK busy:"; echo "$BUSY" | cut -c1-160; exit 4; fi
ENTRY_DIR="$CUR/server/paper-dictionary/otter-data/entries"
grep -l -m1 '"textbookLists"' "$ENTRY_DIR"/w-*.json >/dev/null 2>&1 || { echo "PRECHECK code: no textbookLists in prod entries"; exit 5; }
grep -l -m1 '"yiwuLists"' "$ENTRY_DIR"/w-*.json >/dev/null 2>&1 || { echo "PRECHECK code: no yiwuLists in prod entries"; exit 5; }

envv() { local v; v=$(cat /opt/eqb/shared/.env "$CUR/.env" 2>/dev/null | grep -E "^(export )?$1=" | tail -1 | cut -d= -f2- | tr -d '"'); echo "${v:-${!1:-}}"; }
OTTER=$(envv QUESTION_BANK_OTTER_INDEX_PATH); OTTER=${OTTER:-$CUR/data/paper-dictionary/otter.sqlite}
ASSETS=$(envv QUESTION_BANK_PAPER_ASSET_ROOT); ASSETS=${ASSETS:-$CUR/app/public/paper-assets}
DB=$(envv QUESTION_BANK_DB); DB=${DB:-$CUR/data/question-bank.sqlite}
for f in "$OTTER" "$DB"; do [ -f "$f" ] || { echo "PRECHECK missing $f"; exit 6; }; done
[ -d "$ASSETS" ] || { echo "PRECHECK missing $ASSETS"; exit 6; }
echo "otter=$OTTER"; echo "assets=$ASSETS"; echo "db=$DB"

export EQB_UNIT_PACK_TEXTBOOK="${EQB_UNIT_PACK_TEXTBOOK:-$T/work/pep-2019-units-v1.json}"   # 教材词表不在仓库里，随 work/ 一起送进临时目录
[ -s "$EQB_UNIT_PACK_TEXTBOOK" ] || { echo "PRECHECK missing textbook list"; exit 6; }
ln -sfn "$CUR/server" "$T/repo/server" && ln -sfn "$CUR/shared" "$T/repo/shared" || { echo "link failed"; exit 2; }
mkdir -p "$T/out/packs"
cd "$T/repo" || exit 2
# 每个 node 进程退出时把峰值内存写到 stderr（报告用）。
printf '%s\n' "process.on('exit', c => process.stderr.write('maxrss=' + Math.round(process.resourceUsage().maxRSS / 1024) + 'MB ' + require('path').basename(process.argv[1] || '-e') + ' code=' + c + '\\n'))" > "$T/rss.cjs"
NODE="nice -n 19 ionice -c3 node --max-old-space-size=768 --no-warnings -r $T/rss.cjs"
W="$T/work"; O="$T/out"
echo "start $(TZ=America/Los_Angeles date '+%F %T %Z')"
set -o pipefail
{
  # REUSE=1：译文和话题目录已在临时目录 work/ 里，只重跑 build，不读讲评文件和题库库。
  if [ "${REUSE:-0}" = 1 ] && [ -s "$W/translations.json" ] && [ -s "$W/topic-catalog.json" ]; then echo "reuse translations + topic catalog"; else
  $NODE scripts/unit-pack/extract-translations.mjs --index "$OTTER" --assets "$ASSETS" --out "$W/translations.json" &&
  $NODE scripts/unit-pack/topic-catalog.mjs --db "$DB" --out "$W/topic-catalog.json"; fi &&
  # 默认句子来源 gaokao-then-mock（Owner 12-10 19:20 PT）：模拟卷句只在真题可用句不足 2 句时补。
  $NODE scripts/unit-pack/build.mjs --index "$OTTER" --out "$O/packs" --all --audience staff --sentence-source "${SENTENCE_SOURCE:-gaokao-then-mock}" \
    --glosses "$W/all-glosses.jsonl" --adapted "$W/all-adapted.jsonl" --translations "$W/translations.json" --topic-catalog "$W/topic-catalog.json" \
    --gloss-tasks "$O/gloss-tasks.jsonl" > "$O/summary.txt"
} 2> "$O/stderr.txt"
RC=$?
echo "end $(TZ=America/Los_Angeles date '+%F %T %Z') rc=$RC"
# 包改成紧凑 JSON 再打包，少取回几次（取回后本地再格式化）。
$NODE -e '
  const fs = require("fs"), d = process.argv[1]
  for (const f of fs.readdirSync(d).filter(f => f.endsWith(".json"))) fs.writeFileSync(d + "/" + f, JSON.stringify(JSON.parse(fs.readFileSync(d + "/" + f))))
' "$O/packs"
grep -v '^$' "$O/stderr.txt" | tail -n 20 | cut -c1-300
tar cf - -C "$T" out | xz -6e > "$T/out.tar.xz"
ls -l "$T/out.tar.xz"; sha256sum "$T/out.tar.xz"
exit $RC
