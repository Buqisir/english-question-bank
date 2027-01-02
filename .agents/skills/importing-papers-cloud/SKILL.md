---
name: importing-papers-cloud
description: "Cloud import (导题) of one NCK1 paper from the Drive inbox to a local Review preview, driven by fast-import.mjs and its fast/next.json queue, and — only when the Owner authorized sending that paper or batch — on to production submit, soft-publish and the online walk with auto-repair. Use in a cloud session when the Owner asks to 导题/试导 papers from Drive. For a Mac/Droid run use importing-nck1-papers-droid."
---

# 云端导题（精简版）

脚本把能做的机器步骤一次跑完，`prep`、`after-proofread`、`finish`、`preview-local`、`report` 结束时写
`imports/ocr-proofread/<id>/fast/next.json`（`asr-extra`、`listening-redo` 不写）。先核对其中 `command` 和 `writtenAt`
是刚跑的那条，命令在加锁前就失败时文件不会更新。
你只读 next.json，按其中 `queue` 逐条处理，再运行 `next`。不读整份日志、合同和操作卡；
`status` 为 `failed` 时只读 `log` 指向的那份日志末尾。用中文回报 Owner，先说结论。

权威仍是 [AGENTS.md](../../../AGENTS.md) 和 [导题合同](../../../docs/import/agent-contract.md)；
本文件只写云端跑通一卷要用的步骤。遇到这里没写的停单，按合同目录查对应一节。

## 0. 环境与边界

- 主线程也用 `medium`（Owner 2026-12-29）。`echo $CLAUDE_EFFORT` 不是 `medium` 就先换（`set_effort_level`，依据是 Owner 当天的「主的也要medium」），不换 `prep` 会停。
- 一份卷开一个新会话，不在一个会话里连着导几份：前一份的内容会一直带着，每一步都重新读一遍。
- 新线程先确认依赖：`command -v tesseract magick && test -x ~/.local/share/eqbank-listening-asr/bin/python`。
  缺就运行 `bash .agents/cloud-import-setup.sh`（幂等，首装约 1 分钟，模型约 2 GB 进 `~/.cache/huggingface`）。
- `server/`、`app/` 依赖由会话启动钩子比对锁文件，过期自动重装并重启本机 Review
  （`node scripts/ensure-deps.mjs`，`local-review.mjs up` 也会先跑）。本机 Review 报 500 先跑它（2026-12-10 缺口 #7）。
- `export PATH="$HOME/.local/node-24/bin:$PATH"`；Review 绑定必须是 loopback
  （`cat .amp/import-review-origin` 为 `http://127.0.0.1:…`）。
- 默认只做本机预览：用 `preview-local` 和 `report --local-only`。送生产只在 Owner 对这张卷或这一批授权后做，
  按第 5 节；任何时候都不批量请求生产接口（2026-12-07 事故：串行读 348 卷详情把生产拖到 502）。
- 跑测试时去掉生产 origin：`env -u QUESTION_BANK_IMPORT_OPS_ORIGIN node --test …`。

## 1. 收件

```bash
python3 scripts/import-pipeline/drive-inbox.py find <卷名片段>      # 找文件夹 ID
python3 scripts/import-pipeline/drive-inbox.py get <folderId> <工作目录>   # 试题.pdf / 答案.pdf / 听力.mp3，md5 校验
```

## 2. 循环

```bash
node scripts/import-pipeline/fast-import.mjs prep <id> --profile <nck1|national-legacy> \
  --audio <听力.mp3> --proofreaders <N> -- --paper-name "<卷名>" --provenance "<来源>" \
  --year <年> --month <月> --source question_source=<试题.pdf> --source official_answers=<答案.pdf>
cat imports/ocr-proofread/<id>/fast/next.json
```

按 `queue[].kind` 处理，全部处理完再运行 `next`：

| kind | 做什么 |
|---|---|
| `worker` | 原样把 `prompt` 派给子代理，开头加“先读 `.agents/worker.md`”。同一 `round` 的全部并行派发。`tier`：`small` 用 haiku，`medium` 用 sonnet，`strong` 用 opus。worker 只写 `outputs` 里的文件。haiku worker 可能不交回报：以 `outputs` 和自检 compile 为准；它弱在段落边界（首行缩进才是新段），after-proofread 前抽看一页。 |
| `lecture-review` | 讲评复核，原样把 `prompt` 派给 opus 子代理，互不看结果；模拟卷 1 位，真题 2 位，听力讲解不论什么卷都是 2 位。只写 `outputs`。`finish` 排的「听力讲解复核」和 PDF 目检一起派，不用等目检完。 |
| `lecture` | 一组一条，原样把 `prompt` 派给 opus 子代理（Owner 2026-12-07 定讲评全用 Opus），全部并行；只写 `outputs`。 |
| `reading-cards`、`reading-cards-check` | 写阅读小卡（opus）、另一个模型联网核对（sonnet），各一位，先写后核。原样把 `prompt` 派出去，只写 `outputs`。 |
| `judgement` | 你自己做。读 `message` 和其中的证据路径，对照原页处理，写进 `writeTo`（缺省时按 message 指的文件）。`next` 有值就运行它（已带续跑参数）；为 null 时按 message 里写的命令续跑。一次停可能有几条：按顺序全部处理完，只运行一次 `next`；改过校对底稿或题图框的，给 `next` 加上 `--redo-from compile`，原来带着别的 `--redo-from` 就换掉。message 末尾的「还没查到」是要等这些处理完才能查的项。 |
| `judgement`（题图要看一遍） | 打开 `evidence` 里每张图：框有没有漏掉画面、标签，有没有带进别的字。都对才运行 `next`（带 `--figures-checked`）；框不对就改草稿 `figureRegion`，用 `--redo-from compile` 重跑。 |
| `judgement`（题图要做成原生或高清） | 照 `docs/import/figure-drawing.md` 给每张图做一个文件，写进 `writeTo`。有对不上的地方逐处改图或写理由，再运行 `next`。要花积分的图写 `waiting`，攒成一批问 Owner。 |
| `judgement`（新题图要看一遍） | 派一个没画这些图的子代理（opus，`effort` 写 `medium`）看 `evidence` 里每张对照图，逐张报字、数字、形状、位置和理由对不对。都对才运行 `next`（带 `--drawings-checked`）。 |
| `inspect` | 你自己做。目检 `files`（PDF 缩略总览、文字版、和原卷并排的页图、Screen 截图；并排图按 `sourceCompare` 写的五样对），把看了什么记下，report 要用。 |

派 `worker`、`lecture`、`lecture-review`、`reading-cards`、`reading-cards-check` 时，`subagent_type` 照抄该项的 `agent`，`model` 照 `tier` 填，`effort` 照抄（现在都是 `medium`，不随主线程变）。轻装角色 `import-proofreader`、
`import-writer`、`import-reviewer` 定义在 `.claude/agents/`，只带几样工具，开工背景约 5 千 token，通用子代理约 5 万（BUB-678，2026-12-24 实测）。
角色在会话启动时读入。`prep` 之前先看 Agent 工具的角色名单：三个都在就照常跑；缺任何一个，给 `prep` 加 `--general-workers`，整份卷用通用子代理。
用哪一套由 `prep` 记进 `fast/state.json`（`workerRoles`，`next.json` 里也有），中途压缩或换会话也照它走，同一份卷不混用。
例外只有听力讲解：实测轻装写的错更多，轻装的卷也派通用子代理，`next.json` 已经这样写。
核对小卡的角色 `import-fact-checker` 多带联网工具；只缺它时照样走轻装，核对那一项改派通用子代理。
只退一类活时写 `--general-workers 校对` 或 `--general-workers 讲评`（两样都退写 `校对,讲评`；「讲评」只管写稿，复核不退）。新写的整体替换旧的，不累加：两条线都过了要写 `校对,讲评`。校对派出后不能再改，所以「讲评」这条线只管还没派校对的卷，已派的照原样做完。
每一批的头一份卷要核（2026-12-24 定）：答案页全看、题目页抽一半，逐字对原页，校对实错超过 2 处，后面的卷加 `校对`；讲评复核后采纳的意见超过 3 条，后面的卷加 `讲评`。
返工、补写重派时 `effort` 也写 `medium`。要重派而找不到原小工时，看 `workerRoles`：`light` 就用原来那类活的角色（校对 `import-proofreader`，摘要、检索、做题、讲评改稿 `import-writer`，
复核 `import-reviewer`；听力讲解仍用通用子代理），`general` 用通用子代理，`light-except-` 后面点名的那类用通用子代理（`proofread` 校对，`lecture` 讲评写稿和改稿，`proofread+lecture` 两样）。记着 `light` 开头而本会话角色名单里没有它们时，换一个认得到的会话接着做。

### 答案页两套识别（BUB-784，默认关）

只在派工词写明要用时，给第一次 `prep` 加 `--dual-answers`（`nck1` 卷型）。校对已经派出去的卷再加没有用，会照旧。

- `--dual-answers check`：小工照旧校对每一页答案，另让 RapidOCR 再读一遍。`after-proofread` 把两套一致的行和校对稿比，不同的列在 `fast/dual-answers/against-drafts.json`，逐处对原页，把谁对谁错记进报告。只要有一处是两套一起认错，就不能改用 `on`。
- `--dual-answers on`：两套一致的行直接进草稿，剩下的行由一个「答案页拿不准的行」worker 看截图定，写 `fast/dual-answers/answers.json`。有表格、有图、漏行、分栏或多半对不上的页照旧整页校对，`prep` 会逐页说原因。

字和标点要一样才算一致；空格、引号样式、中英文标点宽窄按规则统一，不算不同；这些由后面的正文检查（T1–T3、T6）和拼写审查拦，两套在英文词间空格上不一样的行仍交小工。
一致的行不再有人通读：范文里原卷自己印错的语法、多出的标点不会有人记，这是已知的代价。没装第二套识别或没有词典时，`prep` 说一声就照旧整页校对。
退回老办法：下一份卷不加这个参数。

### 讲评短稿（BUB-784，默认关）

只在派工词写明要用时，给 `prep` 或 `lecture` 加 `--short-lectures on`，之后这份卷一直照这个办，`--short-lectures off` 退回写全稿：已补齐的全稿照用，短稿收进 `fast/lecture/short-off-…`。
打开后写稿小工读 `fast/lecture/short/<题组>.md`，只写 `fast/lecture/short/<题组>.json`（自己的判断和中文），`lecture-short.mjs check` 补齐编号、原文和坐标，过了检查才写出原来的全稿，合稿、复核、装回都不变。写法在 `docs/agents/lecture-short-form.md`。
合稿报错和复核意见都改短稿（报错里的 `drafts` 会指到它），再跑 `lecture`，程序重新补齐。有人直接改过全稿时会停下，不会盖掉。听力讲解和沿用旧讲评的题组照旧。

### 讲评由 DeepSeek 写（BUB-798，默认关）

只在派工词写明要用时，给 `prep` 或 `lecture` 加 `--lecture-writer go`，这份卷的讲评就由 OpenCode Go 的 DeepSeek 写和改，之后一直照这个办；`--lecture-writer claude` 随时改回，写好的稿子照用。头几份卷用 `go-check`，同 `go`，只多派一位独立复核。不能和讲评短稿同时开。

1. 写：`lecture` 让各组同时写，程序重算引文坐标、跑讲评检查，没过的只退改动，最多五次；还不过的那一组照旧排给写稿 worker，以后也归 worker 改。
2. 挑错：派复核和逐条定采纳都不变，理由写清楚，DeepSeek 会看到。
3. 改：再跑 `lecture`，DeepSeek 按采纳的意见只改那几处，程序停下来列出改前改后。逐处对着原文看：改对的在 `decisions.json` 该条写 `changed`；没改对的把 `reason` 写清楚再跑，只重改那一条，或自己改草稿。
4. 听力讲解、PDF 目检、装回、送审照旧。已上线卷改讲评不走这条路。

发出去的只有题面、答案、题图和写法说明，不带密钥；凭据由云端代理加，只能在配了 opencode.ai 的云端环境跑。`DeepSeek 没连上` 时好了的组都留着，重跑只补没做的。用量记在 `fast/lecture/go/usage.jsonl`；北京时间周一到周五 9–12 点、14–18 点是双倍价。
不要让 DeepSeek 自己复核自己：2026-12-31 试过，12 处已知的错只查出 1 处。

### 独立做题（BUB-624）

第二轮里标着「做题」的 worker 看不到官方答案，自己做听力、阅读、七选五、完形和语法填空。脚本拿它和生效答案比；
不一样的题组由 `finish` 再排一个 `strong` worker 重做。两遍的 prompt 完全相同，派发时原样发，不加「上次有题不对」之类的话，也不给答案。

两遍都和官方不同的题，送审前停单，让你逐题对照原卷图和答案页，在 `fast/blind-solve/decisions.json` 写 `verdict` 和 `reason`：

- `transcription_error`：我们录错了题面或答案，回校对改正，改过的题组会重做；只换破折号、连字符、引号写法或空格的不重做，改逗号、句号或分段照样重做。
- `official_suspect`、`multiple_answers`：汇总给 Owner 定。本机预览照走，送生产要等他定完。
- `solver_wrong`：官方答案说得通，做题人漏看或选了次优项。不拦送审，但 report 会逐题列出，写解析时要讲清为什么不选那个答案（`commonMistakes`）。

不自动改答案。Owner 定改的走答案更正；定不改的把他的原话写进该题的 `owner`。结果在 `signals/blind-solve.json`，report 会写实际数字。

做题的 worker 读完整卷，顺手报「原文读不通」的地方；摘要 worker 只报读后续写和应用文里的英文短文；校对记的 `spelling`、`grammar` 也进这张清单，不再直接改题面。他们只报不改（BUB-754）。
`finish` 在装摘要前停单，让你逐条核对，在 `fast/blind-solve/unreadable.json` 写 `verdict`、`reason`。报什么、怎么归类，都照 `prompts/misprint-rules-v1.md`；听力原文对录音稿，听力题目和笔试对原页图。

- `our_error`（我们录错）：写 `now`、`fixed`，重跑后按停单说的改校对底稿，听力原文改录音定稿。
- `source_misprint`（原卷印错，是手滑）：也写 `now`、`fixed`。底稿照原页不动，程序把能改的写进 `source-flags/unreadable.json`，重跑时改。一个词只归一条：要再改，改原来那条。
  标点、空格、大小写直接改。动字母或词的先联网搜原句，出处链接写进 `origin`，找不到写「没找到出处」；等 Owner 点头后把他的原话写进 `owner`、那条消息的编号写进 `ownerRef`。
- `author_level`（出题人或改编者的水平）：照原卷留，写原因；`now` 写原卷那几个词，台账要用。
- `no_change`（不是错，报错了）：写原因，不进台账。确实有毛病、只是不改的，写 `author_level`，不写这个。

`source_misprint` 和 `author_level` 都要写 `kind`（错误类型），从准则最后那份名单里选。

题干或选项里的短词，`at` 写它在哪（题干 `Q41`，选项 `Q41.A`，正文 `text`），免得和别处同样的字混。
同一处写了两次程序仍不认的，照原卷留：`verdict` 写 `no_change`，`reason` 写「程序改不进去：原词 → 改后」。不为它反复重跑，也不现场改工具；列给 Owner 时把这几条手工加进待点单，写明程序改不进去（`waiting` 不会列它们）。
范文里动了字母或词的，还要照 `docs/import/droid-fast-path.md` 写 `source-reference-text-corrections.json`。

等 Owner 的不挡导题。一批卷导完，运行 `node scripts/import-pipeline/blind-solve.mjs waiting <卷> [<卷>…]`，照它排好的分次列给他：一次最多 10 处，每处附原页截图、改前改后、出处，拿不准的在最前，请他按编号回。
他没回的不改；他说留的，`verdict` 改成 `author_level`。写完先 `reopen <卷>`（本卷已封存才要），再跑 `finish`，照停单说的重跑；已经改了又定为留的，程序也会改回原卷。全部定完，运行 `… blind-solve.mjs ledger <卷> /mnt/project-files/source-misprints/改编水平和错误台账.tsv`，把打出来的行追加到台账末尾（先重读台账，别的线程也在写）。

照清单改的字，没碰到题干、选项、填空处旁和答案依据的，独立做题不重做，摘要也不重写；另改了清单外的字，那一组照样重做、那一份摘要照样重写。

`next` 依次是 `after-proofread` → `finish` → `preview-local` → `report --local-only …` → `lecture` → `cards`。
report 后本卷已 `local_ready`。每张卷都要讲评（Owner 2026-12-10：没有讲评，题组大意会显示成 `cloze`、`reading.a` 这类占位）。
`lecture` 每次做下一段：准备请求并派写稿 → 合稿 → 派复核 → 逐条定采纳或不采纳 → 目检解析 PDF → 传本机 Review → 装回本卷。
合稿前先看标注宽窄：一小段原文配了两句以上的译文、或证据把整段英文都划进去（主旨题除外），就停下列出是哪几处；DeepSeek 写的稿在交稿前已经照这条退回重改过。
合稿没过时把报错交回写该组的子代理改它的草稿，再运行 `lecture`。复核意见写进停单指的 `decisions.json`，每条都要理由；
采纳的由写稿子代理改草稿，再在该条 `changed` 写明改了哪句、改成什么（缺了不放行），不用再送复核，别的改动会自动重新派复核。`status: done` 即讲评已装回，可以送生产。
送生产只出一版（Owner 2026-12-23，BUB-625；起因：以前先发没讲评的一版，再补讲评发第二版）：`submit` 发现缺任何一组讲评，
或讲评写好后题面、答案变过，就停下并列出题组。改过题面的卷重跑 `preview-local` 和 `lecture`，没变的组沿用旧稿和旧复核。
有题在等 Owner 定答案时，那几组先不写，本卷停在这里，同批其他卷照常走。短文改错没有讲评格式，报告里写明，不算缺。

`cards` 写阅读小卡（BUB-694，Owner 2026-12-24 要求；卡讲文章里跨学科、文化背景、俗语、百科的说法）：派写稿 → 派核对 → 停下让你逐条定 → 出 `fast/reading-cards-v1.json`。
它不挡送审和软发布：没写完照样往下走，软发布后再写也行，完工单会算缺。
核对说要改、要删的，在停单指的 `decisions.json` 里写采纳或不采纳和理由，采纳的把改后的字段写进 `card`；每条照抄停单里的 `of`，卡或意见变过，旧决定就作废要重定。
「等 Owner 审」的卡（可能违反 `prompts/reading-cards-limits-v1.md` 第 1 到 6 条的，带条号和理由）先不放，也不删，**一批卷攒成一次给他审**；他定了再写 `owner`、他那条消息的编号 `ownerRef` 和 `ownerOf`，重跑 `cards`；他看过以后又改了字的会重新等他审。
要改全站共用条目的，不自己改，交小卡指导线程。
题面或答案后来改过，重跑 `cards` 只重写那几篇；只改标点不用重写，卡会自己跟着原句走。

摘要 worker 同时写每组 6–8 个中文关键词、给应用文写一句中文大意（`groupNotes`，Owner 2026-12-07 定，
要求见 `prompts/group-keywords-v1.md`）。`finish` 报“关键词或应用文大意不合格”时，把报错原样交回写该分片的 worker，
只改 `groupNotes`，不重写摘要。

`finish` 在检索 metadata 之后按每组画像文本（大意 + 话题 + 体裁）写 `fast/search-phrases-request.json`，并在 next.json 里排两个
「写搜法」small worker（BUB-382，要求见 `prompts/group-search-phrases-v1.md`），和 PDF 目检一起派，两个各写各的，不要合成一个。
它们分别写 `fast/search-phrases-authored-1.json`、`-2.json`（每组 8 条中文 + 1–2 条英文关键词），自己跑
`scripts/search-phrases/check-authored.mjs` 退改一次。`submit` 把两份清理、取并集后按画像哈希写成 `fast/search-phrases-v1.json`，
送生产后上传侧库；缺了或不合格只告警，不挡送审，之后回补。画像改过的组下次 `finish` 会再派 worker 补写。

`finish` 按卷名和 paperId 判断模拟卷该不该进找题页的「特色分类」（BUB-570），有结果就在 next.json 排一条「特色分类」judgement：
卷名写明的，把 paperId 加进 `shared/paper-series/paper-series-v1.json` 对应那一项；只有迹象的（南开、康德的卷名多半不写校名）对照原卷确认，
确认不了的不写标签、不猜，一批卷攒成一次列给 Owner，不要一卷问一次；没答复前照常送审。改完跑 `node scripts/verify-paper-series.mjs`，和本次导题的其他仓库改动一起提交；标签随下一次推 main 上线。
几张卷并行导题时，由主 Agent 最后统一加，避免同时改一个文件。不挡送审。

`finish` 在检索 metadata 之后算相似篇章向量（本机模型，写 `fast/similar-vectors-v1.json`）。没装依赖时只告警：
`npm ci --prefix scripts/similar` 后重跑 `finish`（首次下载约 600 MB；没改的组直接复用，不重算）。送生产时 `submit` 也会就地补算。送生产前必须有当前版本的向量文件；送生产后脚本自动上传，失败只告警；本机预览不上传。

有听力的卷，`finish` 在听力句时之后自动标连读弱读（三个音素模型，写 `fast/listening-connected-speech-v1.json`，日志 `fast/logs/connected-speech.log`，每套约几分钟 CPU；没改的段直接复用）。没装依赖时只告警，不挡导题和送审：
`bash scripts/connected-speech/setup.sh` 后重跑 `finish`。送生产后自动上传，失败只告警；本机预览不上传。`finish` 报「连读标注偏少」时先查听力切点。不要手改这份文件。

听力讲解也要独立复核（BUB-680），每份卷 2 位，互不看结果（一位会漏：同一份有 3 处错的稿，五遍里三遍只查出 1 处）：`finish` 装好讲解稿后排「听力讲解复核」，`preview-local` 等它写完才放行。停单时在
`fast/listening-lecture-review/decisions.json` 逐条写采纳或不采纳和理由，先在草稿里找到意见说的那句，找不到就不采纳（实测 6 份复核里有 1 条引了草稿里没有的句子）；采纳的改 `fast/listening-analysis-authored.json` 的 `analysis`，写 `changed`，
重跑 `finish` 装上新稿，只重看解析 PDF，再 `preview-local`。只改 `recLabels` 不用重新复核。
听力讲解真有两位读过的头 10 份卷，每份在 BUB-680 评论里记一笔：只有第二位查出、而且采纳了的有几条。跨批次接着数，满 10 份再定第二位留不留。

听力讲解 worker 在同一个回复里按 `prompts/listening-rec-labels-v1.md` 并列写 `recLabels`（每个错项的陷阱类型、正确选项换说法时的证据词组对应）。`finish` 把它按内容指纹换成 `fast/listening-rec-labels-v2.json`，送生产后自动上传，失败或缺了只告警，不挡导题；设问类型由服务器读卷时现算，不用标。`finish` 报「听力推荐标签有 N 处不合格」时，交回听力讲解 worker 只改 `recLabels` 再重跑 `finish`。

上游修好后用 `--redo-from <step>` 重跑；第二轮产物按 ID 复用，不要重派 worker。

## 3. 判断规则（只摘要，细节见原 skill 的 Rules）

- 传阅版里的标点、粘连、多空格直接改；拼写、漏词这类动字母或词的照 `prompts/misprint-rules-v1.md`，先列给 Owner。生效答案要改，先问 Owner。
- 听力原文稿一律由录音定稿（Owner 2026-12-10）：不论答案卷印没印原文，`after-proofread` 都自动切十段首遍
  （`fast/listening-draft-cuts/review.json`），两引擎转写后你对照题目选项和官方答案写定稿；印刷稿只参考人名、
  说话人（男/女）和标点。两引擎都听成别的词时按录音改（Owner 2026-12-08）。自动切段拿不准会停单，按提示改
  该文件里的 playback/occurrences 后用 `--audio-transcript` 续跑。听核包只在机器无法判定、又影响题目或答案时才出。
- 听力原文定稿后要再对一次录音（Owner 2026-12-24，BUB-687）：`after-proofread` 在拼写修订后、`finish` 和 `listening-redo` 在切点定下后，
  拿生效原文和两套识别逐词比。两套都没听到的词、两套都听到而原文没写的词、男女整段标反，都会停；否定词、数字、时间、金额和题目用词，
  只有一套听到也停。默认以录音为准改原文；听过、确认原文没错的，在 `fast/recording-check-reasons.json` 按停单给的编号写中文理由，
  听不清的走听核停单给 Owner，不要写理由放过去。只差 a/the/their 或同音的所有格、复数的，两遍录音都一致才停，否则只提醒，先不改。
  报「大范围对不上」的先查切点，写理由也不放行。
  结果记在卷目录的 `listening-recording-check-v1.json`，绑住录音、原文和切点，改了哪样都要重跑；不要手改这个文件。
  卷里没有录音稿时 `after-proofread` 停下，不会退回印刷稿；新卷送审也只收由录音定稿的原文。
- 听力切点（规则 v9）：起点必须在首词前的实测安静里、不含“Text N”和提示音，终点在末词尾音降到 -50 dB 之后；
  机器切点已满足就原样用。证据窗口漂移用 `asr-extra` 重跑。
- 永远不为保住旧时间轴、旧绑定或门禁而保留夹词的切点；工具输出错了就修工具并报告。
- 听力切句不再把印刷折行当句界（BUB-478，2026-12-11）：上一行没有句末标点、下一行不是说话人的换行算折行。
  这之前导入、还没封存、原文里有折行的候选，句子数会变：fast-import 会在第二轮听力讲解处停下，审卷投影或返修会报
  `sentences must match the program alignment`。这不是新故障，按停单提示重跑该卷的听力讲解即可（已存译文按原文区间带过去，不会错位）。
  已封存的旧卷返修不会再报：旧句子按折行合起来和现行断句完全一致就照原样放行，句子编号不变（BUB-558）。
- 应用文「注意」写了「已写好 / 已给出 / 按如下格式」，写作框却空着（Owner 2026-12-21，BUB-558，起因是 11 份卷漏了题目、称呼或落款）：
  `after-proofread` 当场停单（质检规则 G1），不能当成原卷本来就空。按停单里的命令处理：
  1. 先找原文：试题页、答案、答题卡，再找同一份卷的其他版本。手上的 PDF 可能本身就漏了这块（莆田 2026 二模就是）。
  2. 找不到原文：书信、邮件按题干拟「Dear 收信人,」和「Yours,」「Li Hua」；题干写明题目的印题目。
  3. 题干也定不下来的，留空并列给 Owner 定，不自己编。
  来源由命令记：原文、按题干拟的、Owner 给的（带出处）。卷面、PDF、答题卡都不印「未收录」这类说明。
- 应用文框里印了几行时，每行印在横线上面还是下面要和原页一致（BUB-615，起因是 5 份卷的「Thank you!」被放到称呼下面）：
  导题按行与行之间的空档分上下，分不出的才按文字猜。`after-proofread` 发现放错、或几行粘成一项，当场停单（质检规则 G2）。
  打开原页逐行写角色：`writing-given-places.mjs <paperDir> --roles "salutation,closing" --reason "<原页怎么印的>" --write`。
  日记的日期可能本来就印在上面（大连 2025-07），照原页，不要一律往下挪。
- 应用文题干第一段只有题号（如「72.」）时，页面和 PDF 会自动跳过这一段，不用改源稿，也不要用空段顶替。
- 每个 CLI 门禁保留，不编辑产物绕门禁。

## 4. 交付（本机）

用中文报告：本机 Screen 链接、四份 PDF 路径和页数、预处理报告路径、revision id（有讲评时加讲评版 revision 和解析 PDF）、
保留的疑点、总耗时（机器秒数取 report 输出的 `machineSeconds`），每项检查标“已做 / 跳过 / 受限”。

## 5. 送生产 → 软发布 → 走查（Owner 授权后）

Owner 2026-12-10 定：云端导题要能一路送到生产（起因：同日太原 2025 二模实跑时只能手改绑定文件）。
本机 `lecture` 走到 `status: done`（讲评已复核并装回）后再做；软发布只对 Owner 可见，转正只由 Owner 做。

```bash
# 0. 先看 main 上没有运行中的 Verify/Deploy（部署重启时登录会 502，走查会白跑）
gh api "repos/Buqisir/english-question-bank/actions/runs?branch=main&per_page=3" --jq '.workflow_runs[]|[.name,.status]|@tsv'
# 1. 送生产要相似篇章向量依赖（首次约 600 MB；脚本按锁文件哈希判断，已装就跳过）
bash .agents/cloud-import-setup.sh
# 2. 绑定生产：本 worktree 的 Review 命令从此全部发往生产
cp .amp/import-review-origin /tmp/import-review-origin.local && echo https://eqbank.cc > .amp/import-review-origin
node scripts/import-pipeline/fast-import.mjs submit <id>          # 送审，约 3 分钟
node scripts/import-pipeline/fast-import.mjs report <id> --screen "<抽查了什么>" --pdf "<看了什么>"
node scripts/import-pipeline/fast-import.mjs soft-publish <id>    # 仅 Owner 可见
node scripts/import-pipeline/fast-import.mjs walk <id>            # 线上只读走查；有返修项自动返修、再走查，最多 2 轮；末尾出完工单
node scripts/import-pipeline/fast-import.mjs done-check <id>      # 补完缺项后重查完工单；加 --no-fix 只查不补
# 3. 换回本机绑定，再做下一张卷的本机预览
cp /tmp/import-review-origin.local .amp/import-review-origin
```

- 需要环境变量 `QUESTION_BANK_IMPORT_OPS_AGENT_USERNAME/PASSWORD`（导题账号）和走查用的 `EQBANK_AGENT_CLOUD_PASSWORD`。
  密码由脚本自己读，环境变量里看不到；查有没有用 `scripts/cloud-env.sh names`（BUB-661）。
  fast-import 以绑定文件为准（覆盖 `QUESTION_BANK_IMPORT_OPS_ORIGIN`）；绑定是生产时本机命令（preview-local、local-review）会拒绝，
  中途断掉也不会误发生产，但要记得换回。
- 新三款 PDF 默认不自动出，完工单报「等批量补」并给出 `pdf-upgrade-pack.mjs` 命令，把卷号交给 PDF 线程按批补；批量出完后对这批卷逐份重跑 `done-check`
  （它会顺带核查新出的三款，没核查、有问题、有「要看」的还没写结论，都不算齐），都齐了批次汇总才算完。
  `EQB_AUTO_PDF_PACK=1` 才在软发布后自动出，而且只对第一次上线的 v1；返修出的版本不自动出，由 PDF 线程按批补
  （新版本出的包直接启用，会把扣住的卷没经核查就放出来）。内存验收 2026-12-28 已过（BUB-553），开关由 PDF 指导线程定什么时候开，头 5 份要盯着，跑稳了再改默认。
  - 自动出完当场核查（`scripts/paper-walk/check-pack.md` 第 1 部分）。不过，或核查自己没跑成，都立刻停用，读者看旧款；原因写在完工单的 PDF 一项。
    不挡走查，但不要直接重出：同一份卷出来还是一样，把原因报给 PDF 线程。说「没停用成」的，马上照提示手动停用。
  - 服务器正在出别的卷时会自己等，最多 10 分钟；等不到就按缺报，之后补。
- 走查按部分写「跑成 / 没跑成 / 本卷不需要」（网页、手机、解析栏、PDF、新三款 PDF、答案、听力、Agent 看截图）。
  有一部分没跑成就不算通过，修好后重跑 `walk`。新三款还没出包写「还没有」，结论会点名，不算查过。
- 走查截完图会在 `next.json` 放一项「走查截图」：逐张打开，照 `look-request.json` 写 `look-result.json`，再跑一次 `walk`；
  只差看图时它只合并结果，不重走。讲得对不对、答案对不对不用判。
- 报告分两张表：「这张卷的问题」要处理；「全站的问题」已登记代码工单，不用逐卷修，但仍挡转正。
- 完工单（BUB-626，Owner 2026-12-23 定，起因：向量、连读、搜法没补上时只告警，卷子照样算导完）：`done-check` 查线上真实结果，
  存 `fast/done-sheet.md`。状态有齐了、缺、过期、本卷不需要（写原因）、等 Owner、等批量补；查不到就是缺。**有缺或过期就不算导完**，命令退出码 1。
  - 「等批量补」只用于判义、语法单空质检、新三款 PDF 从来没做过的卷：这三项攒批补，不挡这份卷收尾（2026-12-24 定，起因：第一份新卷按「缺」算，
    一批 50 份都会写「没导完」，真缺的看不出来）。做过但和线上版本对不上的仍算过期或缺。批次汇总按三项列出卷号，交给补的线程，补完逐份重跑 `done-check`。
    **转公开之前判义和新三款 PDF 必须补齐**；单空质检在单空题库打开前补齐。
    2026-12-25 前首次上传的旧卷，「对过录音」没有记录也写「等批量补」（由 BUB-682 补）；之后的新卷没有记录照样算缺。
  - 「词汇报告」说哪几篇没判过词、哪几篇返修后字变了。判断表随代码上线，所以总写「等批量补」，不挡这份卷；缺的篇自动记进待判清单，
    由词汇报告的线程补判（步骤见 `docs/cuts/otter-index/contract.md` 第 9 节，判完必跑 `cls.mjs` 和 `names-check.mjs`）。写着「没查」的，重跑一次 `done-check`。
  - 「阅读小卡」看线上：没写、没传成、和本机定稿不是同一份、答案改过而卡没跟上，都不算齐；定稿还对得上题面的自动补传（线上还是这台机器上次传的那份才换；别处改过的会停下，看过再给 `push-reading-cards` 加 `--replace`）。改掉了原句的卡会列出是哪几张，重跑 `cards`。
    2026-12-25 前首次上传的旧卷没有小卡写「等批量补」。小卡在软发布后用 `review.mjs push-reading-cards` 单独上传，不出新版。
  - 向量、搜法、连读、推荐标签、省流量音轨缺了会自动补一次再查（新三款 PDF 见上）；其余要人处理。绑定要是生产，否则只查不补。
    音轨传过、只是线上开关没开的算齐，写明「已上传，线上开关还没开」；依据是本机 `fast/state.json` 的上传记录。
  - 存疑字、不属于任何系列、对不齐的听力段，结论写进 `fast/done-decisions.json`（`text` 照抄完工单里「」中的全文，字变了会变回过期）：
    `{"schemaVersion":"import-done-decisions-v1","uncertain":[{"id":"校对 p1-3","text":"…","conclusion":"changed|kept|waiting_owner","reason":"…"}],"series":{"none":true,"reason":"…"},"wholeSegments":[{"segmentId":"listening-text-3","reason":"…"}]}`；
    新三款核查有「要看」的，看过页图（`fast/pack-check/sheet.png`，走查时查的在 `fast/walk/<修订>/block-pdf/sheet.png`）后加 `"packWarnings":[{"packSha256":"…","reason":"看到什么"}]`（包重出后要重看；退到 3 张 A3 的还要列给 Owner）
  - 有图的卷要有 `signals/figure-decisions.json`（`after-proofread` 重截题图后写，加了图形块要重跑 verify；每张图查过四边没裁掉画面才写 `edgesChecked: true`，没写按缺算；`figureBlockDigest` 要和线上那个图形块一致），「系列」看 `shared/paper-series/paper-series-v1.json`，模拟卷没归也没写明不属于的报缺，真题不分系列。
    走查返修换过题图的，这张图的结论会报过期：看过新图四边后，把 `figure-decisions.json` 里那一条的 `originalSha256`、`shownSha256`、`shownPpi`、`edgesChecked` 改成新图的。每批导完，系列表的改动要报协调推上 main，这一批才算收尾。
    不要为了过关写假结论。
  - 「解析」一项只证明每组都有解析文件，页面显不显示由走查看。`repair.mjs` 软发布后会自动重查，缺的照上面自动补传。
- 已上线的卷改讲评仍用 `lecture-redo.mjs`（[云端讲评](../../../docs/agents/cloud-lecture-review.md)），会出新一版。
- 送审前 `submit` 会重跑导题检查；未表态的失败项要先处理或写 `fast/paper-qa-decisions.json`。
  X1–X3 查听力原文和范文里有没有接进答案解析、评分说明或别的部分，以及长段听力是不是只切进了一遍：多出来的删掉（听力原文里原卷印的停顿、词注、题型说明，在 `source-flags` 记 `not_recorded` 后重跑拼写审查，写法见 `ocr-proofread-rules.md`），少一遍的重切；原卷就这样印的才写 `source-as-is`。
- 讲评写稿子代理的要求：先读 `.agents/skills/importing-nck1-papers/reference/teaching-analysis-style-v1.md`
  和 `docs/agents/lecture-review-standard.md`；答案、原文、ID 一律不改；校验
  `node scripts/import-pipeline/validate-analysis.mjs <request> <draft>`。阅读只有区间偏移出错时用
  `derive-reading-ranges.mjs`，完形和语法用 `prepare-objective-analysis.mjs` 补完整句和区间；七选五、完形里
  合同说由服务器补的字段（`fitSummary`、`correctFit.reason`）用 `deriveSevenChoicesLegacyFields`、
  `deriveClozeLegacyFields` 补，不要手写。草稿目录里只放草稿，中间文件放 `fast/lecture/raw/`。
  首次实跑：太原 2025 二模 9 组约 10 分钟写完（三个子代理各三组），复核无实质错误、采纳两处措辞，软发布 v3。
- 导的是真题（新高考、浙江、几省联考）时，转正、词典判完词以后更新一次词汇报告的真题区间：`node scripts/paper-dictionary/vocab-report/update-reference.mjs --index <otter.sqlite>` 先看哪一项变了，确认不是漏表格、缺正文造成的，再加 `--write`，随下一次推 main 提交（规则见 `docs/cuts/otter-index/contract.md` 第 9 节）。
- 交付时补报：生产 revision id、软发布版本号、走查结论（挡发布/排版失败/返修轮数）、`fast/walk/<revision>/summary.md` 和完工单 `fast/done-sheet.md`。
  走查不合格不要自己改代码绕过，按报告去向交 Owner 或对应线程。去向写「返修线程对原卷改」的（看截图报出的单卷问题）自动返修改不了，
  由返修线程对着原卷改完再走查；原卷本身也看不清、或要取舍的，才列给 Owner。
