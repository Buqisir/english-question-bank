# 走查后自动返修命令 规格

Status: Draft（2026-12-10）。第一阶段（答案更正）已实现：`scripts/import-pipeline/repair.mjs`。
第二、三阶段（走查条目直接返修）已实现：`scripts/import-pipeline/repair-from-walk.mjs`，听力重切和结构类除外。
Owner 决定来源：2026-12-10 09:02–09:04 UTC 走查线程原话「以后，一道题导完之后，就接着有人走查」「对应返修呢？能不能要接通返修？就是自动化一点。」
相关：[Agent 软发布](../agent-soft-publish/spec.md)、[试卷远端接管](../paper-remote-handoff/spec.md)、
[免原材料改卷评估](https://claude.ai/artifact/UXNVmC5GSWaVKAJP2AkvHV)。

## Problem

走查查出问题后，返修现在要人手拼：取回、写声明、同步讲评、重新冻结、送新版、软发布。
2026-12-09 修 3 处语法填空大小写时，这一串是用临时脚本完成的（结果：2020 浙江 1 月 v2、2021 浙江 1 月 v2，staff）。
仓库里没有一条命令能从「取回的卷」起步：

- `fast-import.mjs` 的状态和第二轮作者稿只在导题机器的 `imports/ocr-proofread/<id>/fast/`，取回的卷没有，`after-proofread` 会从 OCR 第一步重来。
- `lecture-redo.mjs merge` 要求题目、答案和四款题卷 PDF 不变，管不了答案更正。
- `finish --feedback-fix` 要求线上有 Owner 提的反馈 issue，走查发现的问题没有 issue。
- `freeze-products --replay-references-from-revision` 只重出解析 PDF；答案变了会拒绝，要删掉 `products/` 全量重冻。

## User outcome

- 走查把去向为「返修」的条目交给一条命令：`node scripts/import-pipeline/repair.mjs run --request <request.json> --work <dir>`。
  也可分步：`prepare`（取回）→ `apply`（改、同步讲评、重冻、本地 finalize）→ `push`（送新版）→ `soft-publish`。
- 命令取回该卷最新版本，按条目改，同步讲评，重新冻结，送新版本，再软发布（只 staff），最后用 Owner 视角读线上核对每条改动。
- 需要 Owner 判断或需要重写讲评的条目，命令停下并说明原因，不猜。
- 硬发布仍只由 Owner 做。

## 条目类别

| 类别 | 改法（复用的现有通道） | 候选是否变 | 讲评 | 是否要 Owner 先同意 |
| --- | --- | --- | --- | --- |
| `answer_correction` | `answer-corrections.json`（生效答案，原官方答案保留） | 不变（overlay） | 只改大小写：自动同步补全句、引文和答案字段；其他改动：停下，转讲评重写 | 是（AGENTS.md 根规则）。条目必须带 Owner 同意的出处 |
| `text_correction` | 新一版原文审查（`spelling-review-v1.json` 的 targets），沿用封存的已有判定，再加新更正 | 变 | 讲评引文命中改动处时停下 | 按走查线程卡片的 Owner 选择 |
| `listening_edit` | 原文审查的 `listeningEdits`（要两路 ASR 证据，现有校验） | 变 | 听力讲评引文命中时停下 | 按 Owner 选择 |

不在本命令范围：排版和渲染代码问题（改代码，一类问题一张工单）、图片和音频字节、听力切点（用 `listening-redo`）。

## 输入：`repair-request-v1`

```json
{
  "schemaVersion": "repair-request-v1",
  "paperId": "paper-gaokao-2020-zhejiang-jan",
  "baseRevisionId": "rev-…",
  "items": [
    { "id": "walk-…", "kind": "answer_correction", "questionId": "question:paper-gaokao-2020-zhejiang-jan:60",
      "officialAnswer": "Compared", "correctedAnswer": "compared", "reason": "句中小写",
      "approval": { "by": "owner", "ref": "cmsg_…", "at": "2026-12-09T15:16:44Z" } }
  ],
  "lectureTextEdits": [
    { "file": "analysis-grammar.json", "pointer": "/blanks/question:…:60/reason",
      "before": "…源答案为 Compared，…沿用官方词形不改答案。", "after": "…源答案印作 Compared；空位在句中，生效答案为小写 compared。" }
  ]
}
```

- `questionId` 用题目的精确 ID（听力是 `question:listening:<号>`）。
- `lectureTextEdits` 是讲评说明的精确改写（JSON Pointer + 原文 + 新文）。大小写同步后，讲评说明里还提到旧答案的地方必须逐处给出改写，
  否则命令停下并列出这些位置。说明文字由 Agent 写，命令只做确定性替换。
- `listeningLecture` 是按新答案重写好的整份 `analysis-listening.json` 的路径（相对请求文件）。改听力答案时，线上已有听力讲评就必须带它，
  和答案进同一版；合稿按新答案重新校验整份讲评，错项讲解要齐。
  只能改题目讲解，原文句子和译文要和线上一致；要同时写 `baseRevisionId`，改了讲评就换新工作目录。其他题型的讲评仍按原规则停下。

- `baseRevisionId` 可省；给了就必须等于线上最新 Candidate，否则停（防止覆盖别人刚送的版本）。
- 走查线程的 `walk-findings.json` 由适配器转换成这个格式；适配器只收去向为「返修」的条目。

## 流程

1. `hydrate` 到独立工作区（一卷一个，已存在就停）。
2. 按类别应用条目，记 `repair/receipt.json`（每条：改前、改后、通道、证据）。
3. 同步讲评（只做确定性的大小写同步），跑 `verify-analyses`。
4. 候选变了的（文字、听力）：重建绑定候选的附属文件。第二阶段实现，见下。
5. 删 `products/` 后 `freeze-products --parallel` 全量重冻；对比新旧 PDF 页数和文字差异，写进回执。
6. `prepareReviewPush({ expectedBaseRevisionId })` + 上传；只允许回执里列出的文件变化。
7. 软发布（`POST …/soft-publish`）。
8. 用 `agent-cloud` 读线上 `paper-browse/open` 和纯答案 PDF，逐条核对（第一阶段手动做，第三阶段并入命令）。

每步留回执：`request.json`、`ready/repair-receipt.json`（改前改后、讲评改动位置、PDF 页数前后）、
`upload-receipt.json`、`soft-publish.json`。已有回执时不重放；结果不明时只读对账。

## 分阶段

1. **答案更正**（已实现）：上面流程 1–3、5–7。讲评自动同步只做语法填空大小写（答案、补全原文、引文、长难句展示句）；
   其他讲评依赖答案的更正（完形、阅读、听力选项等）停下，要先重写讲评。
   实测（2026-12-10）：取回 2020 浙江 1 月 v1，按 12-09 的两处更正跑 `apply`，产出的讲评与线上 v2 逐字节相同，页数 10/8/8/5/16 不变，纯答案 PDF 显示 60. compared、65. and。
2. **文字和听力原文稿**：从取回的封存附属文件重建 `fast/` 状态和第二轮作者稿（摘要、metadata、听力句、讲评按 ID 复用），
   再走现有 `finish` 从 `spelling` 往后的步骤，不需要 Owner 反馈 issue。
3. **接走查**：`walk-findings.json` 适配器，按 Owner 选的自动类别放行，其余条目汇总给 Owner。

## 第二阶段实验结论（2026-12-10，已实测，未进代码）

在 2020 浙江 1 月 v1 的取回包上做了一处同长度的文字更正（只做实验，没有上传）：
- 新一版原文审查 `spelling-review-v1.json` 的 target 改成 `correct` 后，本地投影先报讲评引文对不上原文（讲评要同步）。
- 讲评同步后，绑定候选的附属文件只差摘要（`sourceDigest`/`candidateDigest`）：段落摘要、搜索元数据、源参考（另有 `materializationDigest`）、分页计划、听力复核（另有规则证据文件的哈希）、OCR 更正报告。
- 只改这些绑定值、全量重冻后，本地 finalize 通过，页数不变。

所以第二阶段不必重跑整条导题流程：拼写级更正 = 原文审查加更正 + 讲评引文同步（含偏移平移）+ 附属文件换绑 + 重冻。
换绑要限在拼写级（参照 agent-hard-publish 的拼写界限：同词数、每串 ≤2 词、编辑距离 ≤3、无数字），超出就停，因为摘要、搜索关键词和分页可能真的要重做。

## 走查接入（repair-from-walk.mjs）

走查线程（自动走查，`shared/paper-qa/walkFindings.mjs`）调用：

```
node scripts/import-pipeline/repair-from-walk.mjs <paperId> <walk-findings.json> --round <1|2> [--work DIR] [--dry-run]
```

- 只取 `route=repair` 的条目；基于 `revisionId`（被走查的版本，必须仍是线上最新 Candidate）改，送新版后只软发布 staff。
- stdout 最后一行：`{paperId, fromRevisionId, revisionId, softPublished, operationId?, fixed[], skipped[{key,reason}], owner[{key,reason}]}`；失败非零退出。
- 同一输入（卷、版本、文件摘要、轮次）落在同一工作目录，已有结果直接返回；上传中断后重跑沿用已备好的包，由上传工具对账。

| 规则 | 修法 | 通道 |
| --- | --- | --- |
| T1 引号、T2 连字符当破折号 | 代码提议的金样排印（`shared/paper-qa/goldenTypography.mjs`），整卷同类一起改 | `golden_typography`（原文审查升到 v5，config 同步） |
| T2 em-dash、en-dash 空格，T3 标点空格、% 和项目符号空格，T6 中文标点、不可见字符 | 规则对应的确定改法，改动扩到相邻单词，字母和数字必须不变 | `source_mark` |
| W4 选项句号 | 按同题多数补或删；票数相同不改 | `source_mark` |
| T8 识别错字（词典） | 只有一个建议、整词替换、字母差 ≤2、源稿里只有一处（多处用前后文挑）；答案和听力原文不改 | `spelling` |
| T8 大写开头识别错字（`T8.unknown-capitalized-word`，走查候选级） | 两边都是首字母大写、其余小写，首字母相同，只差一个字母（Ilustrated→Illustrated）；其余同上，不符的交人工 | `spelling` |
| A1 语法填空句中大写 | Owner 2026-12-09 已批规则；讲评说明要改写时交 Owner | `answer-corrections.json` |
| L1–L3 听力切点、W12 标题、其余 S* 结构类 | 这一版不改，放 skipped 并写原因（S1、W8 见第三阶段） | — |

改完后：讲评按段落逐处跟随改动（每处编辑单独平移），引文偏移平移、包住改动的引文重切，补全原文和长难句用上下文唯一定位；
标注或划线切进改动处、长难句定位不唯一就停。不带偏移的说明文字不改（只是排印差异，改错的风险更大）。
重冻后 PDF 款式和页数必须不变；只放行实际换绑过的附属文件。
绑定候选的附属文件只换摘要。全量重冻，本地 finalize（含 OCR 收据校验）通过才上传。

离线实测（2026-12-10，2020 浙江 1 月 v1 取回包，`--dry-run`）：3 条走查条目修好、2 条跳过（听力切点；空位编号后的空格源稿里没有）；
整卷改 1 处标点空格和 5 处连字符破折号，讲评两份同步，PDF 页数不变，本地 finalize 通过。

## 第三阶段：听力和段落（2026-12-10，Owner「应该要返修的」）

走查派来的 `level=candidate` 条目也进返修：**核实得了就改，核实不了放 skipped**（走查线程 87634d89 改分派）。

调研（开源做法，借鉴什么）：

- 段落：Google「Post-OCR Paragraph Recognition by Graph Convolutional Networks」（[arXiv 2101.12741](https://arxiv.org/abs/2101.12741)）
  只用 OCR 行的几何（行首缩进、行尾留白、行距）判段落，不看语义；[Surya](https://github.com/VikParuchuri/surya) 版面分析同样按行框聚段。
  我们借鉴「只用行框几何核实」：仓库里已封存每个词的 OCR 框，足够判断，不需要再跑模型。
- 听力切点：[WhisperX](https://github.com/m-bain/whisperX)、[ctc-forced-aligner](https://github.com/MahmoudAshraf97/ctc-forced-aligner)、
  [NeMo Forced Aligner](https://docs.nvidia.com/nemo/speech/nightly/tools/nemo_forced_aligner.html) 都是「先拿词级时间，再把边界放进词间静音」。
  切点规则和「录音定稿原文」归「听力原文改由录音定稿并修切点」线程（`lib-listening-cut-snap.mjs` 的 `snapListeningCut`、
  `listening-recut.mjs`），返修只消费它的输出。原文改动按 [ROVER](https://raw.githubusercontent.com/usnistgov/SCTK/master/doc/rover.htm)
  的思路由两引擎投票，格式沿用 `spelling-review-v1.json` 的 `listeningEdits`（现成的 `repair-listening-transcript.mjs` 已能消费）。

| 条目 | 核实 | 改法 |
| --- | --- | --- |
| S1 段落误拆（跨页） | 两段在相邻两页、上段在上页末、下段在下页首；上段末行无句末标点或下段以小写开头；下段首行顶格（OCR 行框 x 与页左边距一致） | 现成的跨页合段关系 `paragraphJoins`（`materialization-paragraph-joins.mjs`），材料文件新增关系、OCR 证据不动 |
| W8 未分段 | 看这段 OCR 行框：除首行外有没有缩进的行 | 都不缩进 → 原卷本来就是一段，skipped「走查误报」；有缩进 → 交 Owner（拆段关系还没有，后续单做） |
| L1–L3 切点 | 切点线程的 `recutListeningSegment` 给出 `changed` 的新切点；装进去后听力审查校验器单独过一遍 | 听力审查改 `agent_asr_comparison`，这一段 `playback` 和首遍起点、末遍终点移到新切点，加 `boundaryJudgment`（首末词取自封存的 ASR 证据）；不变或校验不过的放 skipped 写原因 |

合段后的跟随：合段关系只改 Candidate 的版面（网页和 PDF 按一段排，保留上段 ID、中间插一个空格），
讲评和摘要用的段落列表仍是两段，所以讲评偏移不用动。讲评引用了下半段的不合，交 Owner（合段后讲评要重写）。
上段摘要接上下段摘要（去掉「接上段：」），原文审查只换材料摘要，其余附属文件只换绑。
全量重冻；PDF 款式不变，页数允许变（段落重排）；本地 finalize 和 OCR 收据校验通过才上传。

实测（太原 2025 二模 v1 取回包，`--dry-run`，已实测）：三处 S1 全是跨页（第 2→3、3→4、6→7 页），全部合上；
PDF 里三处都成了一段，四款页数不变，本地 finalize 通过。W8 那段 933 字只有首行缩进，判走查误报。
顺带扫全卷：完形第 1 段第 4 行（"Of course I do."）原卷缩进，是真漏分段，走查规则没报（W8 只看长度）。

听力实测（同一取回包 + 切点线程 43871454，`--dry-run`，已实测）：第 8 段起点 624.674→625.225（去掉「Text 8」后的提示音），
装进去后本地 finalize 通过；第 10 段新规则不改（走查 L2 是 Whisper 词时误报）；第 4 段新终点 229.185 被校验器拒
（「widened range contains other speech」：加宽区间里的词只有 Parakeet 一份证据），放 skipped。
后续：对加宽区间补一份 Whisper 窗口作 supplemental asr_window 再引用（校验器已留这条路），单做。
只算走查指出的那一侧：L1/L2 要起点挪了、L3 要终点挪了才记已修；首末遍和片段边缘之间原有的间隙保持不变。

发布后的连读标注怎么查、怎么补，批量发卷要做什么：[connected-speech.md](connected-speech.md)。

## 已知限制

- 命令核实不了 `approval` 是否真是 Owner 同意的；出处由走查或返修线程填写，回执会原样记录。
- 讲评说明的检查只看旧答案原词是否还出现，「句首故大写」这类不含原词的说法拦不住；改答案的条目由 Agent 写 `lectureTextEdits` 时一并看说明。
- `run` 送新版后直接软发布，没有单独的 Screen 核对；软发布只到 staff，Owner 转正前看，线上核对在第三阶段并入命令。

## 约束

- 一次一卷，卷间串行；只请求本卷。Verify 或 Deploy 在跑时不上传。
- 不改封存的 OCR 证据、确认和收据；不改官方答案原文。
- UNKNOWN 结果先只读对账，不重放上传。

## 待定

1. 文字、排版、听力稿是否免问 Owner 直接改：等走查线程卡片的 Owner 选择。
2. 重冻会带出渲染器更新（2026-12-09 实测：题卷首行变成「英 语」，解析 PDF 多了「篇章结构」）。默认接受并写进回执，Owner 转正前看一眼。
