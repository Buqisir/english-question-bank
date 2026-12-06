# 导题规则

本地导题只认这一张规则表。入口是 skill
[`importing-nck1-papers-droid`](../../.agents/skills/importing-nck1-papers-droid/SKILL.md)，
命令细节在 [Droid 快速操作卡](droid-fast-path.md)，数据、状态和门禁细节在
[导题合同](agent-contract.md)。其他导题文档与本表不一致时，以本表为准，并按文末流程修正；AGENTS.md 仍高于本表。
（Owner 2026-12-06 同意先做此整理。起因：2026-10-15 以来导入管线、导入服务端和
`docs/import/` 共有约 370 个提交，同一条规则重复写进 4 处，已有 3 处互相矛盾。）

## 文档分工

| 要找什么 | 看哪里 |
| --- | --- |
| 从哪开始、按什么顺序做 | [skill](../../.agents/skills/importing-nck1-papers-droid/SKILL.md) |
| 规则、为什么、改了什么从哪重做 | 本文 |
| 每条命令的参数、辅助命令、批量编排、PDF 目检口径、已踩过的坑 | [Droid 快速操作卡](droid-fast-path.md) |
| 数据产品、硬门禁、状态、文件接口、返修声明格式 | [导题合同](agent-contract.md)、[NCK1 标准](../product/nck1-paper-standard.md) |
| 听力切段算法与证据 | [听力切段规则 v8](listening-segment-rule-v2.md)、[听力复核](listening-review.md) |
| 逐页校对写法 | [`ocr-proofread-rules.md`](../../scripts/import-pipeline/ocr-proofread-rules.md) |
| 旧 DOCX 管线和本地发布（已退役） | [Agent Runbook](agent-runbook.md)，只作历史参考 |

## 九条规则

每条写明：规则、怎么做、起因、由什么检查。新增规则用同样格式。

### R1 单卷例外写声明，通用问题改代码

- 怎么做：只出现在这一份卷子里的版式、标题归属、跨页续段、范文边界、听力卷头串入，用
  [声明](#声明放哪)处理，不改代码。同一种写法第 3 次出现、硬门误判、声明挂错地方、
  新题型，才改代码，按[根交付规则](../../AGENTS.md#ship-to-main)审查。
- 禁止：手改产物、删状态或收据去过门禁。
- 起因：BUB-270（Owner 2026-11-24）。该单统计 10-15 到 11-20 的 202 个导题提交，大多是“认出又一种写法”，
  写作标题的十几种写法各补一次代码（#569、#576、#614、#642）。
- 检查：批量修复员没有改代码的权限，遇代码缺陷报 `needs_code_fix` 交主写者。

### R2 声明带依据，绑定输入，换代即重写

- 怎么做：每条声明写清改哪里（页、item 或 paragraphId）、原文 → 改后、依据（原页哪一处），
  并在绑定的输入上生效。OCR 换代或 Materialization 变化后，旧声明对不上就拒用，由 Agent 看原页重写。
- 起因：BUB-270 收敛原则；声明散在多个文件，格式各不相同。
- 检查：`after-proofread` 写出 `pending-declarations.md`，列出当前诊断到、尚未声明的事项，
  并给出该用的声明入口。多数声明入口带校验器，拒收对不上原文的条目；`materialization-edits.json`
  只是修补日志，没有校验器，靠 Agent 自查。

### R3 改了上游，就从那一步重做

- 怎么做：查下面的[重做表](#改了什么从哪重做)，用 `--redo-from <步骤>`。旧产物自动移到
  `superseded/`，不删除、不覆盖。第二轮作者稿按 ID 复用，不重派 worker。
- 起因：分页早于摘要、拼写审查早于物化修改、改 producer 后用了缓存，都曾产出过期结果
  （操作卡“已踩过的坑”）。
- 检查：`fast-import.mjs` 的步骤顺序 `STEP_ORDER`；CLI 拒绝覆盖已有输出；
  Candidate 用 `candidateDigest` 拒收过期报告。

### R4 送出去的不改，只出新版；结果不明先只读对账

- 怎么做：已封存、已送审的版本不回写，修复走新 revision（`--feedback-fix`、`reopen`、
  `plan-ocr-generation`）。上传超时、断连、崩溃后，先 `review.mjs status <id>` 只读核对，
  不删锁、不手填 fast 状态、不重放上传。
- 起因：合肥一模两条残留上传记录卡住重送（BUB-270 2026-11-26）；AGENTS.md 的 UNKNOWN 规则。
- 检查：`fast/ocr-generation.lock`；服务端按精确 base revision 拒收；批量编排另有
  `imports/batch/production.lock` 与提交 ledger。

### R5 文字照原意改，答案先问

- 怎么做：流传版的明显错字、标点、粘连、拆词、漏词直接改，逐条记“原文 → 改后 + 理由”。
  改法真有歧义或可能改意思的照录，写明原因。认为生效答案错了，先问 Owner，得到明确同意才改。
- 起因：Owner 2026-11-11（#693）与 2026-12-04（BUB-341、BUB-343）。
- 检查：`answer-check` 步骤逐题核对官方答案；拼写审查报告列出每处更正。

### R6 听力边界由 Agent 判到 0.01 秒

- 怎么做：证据是边界前后各约 3 秒的 Apple 词级 ASR、faster-whisper 词级时间和 ffmpeg
  `silencedetect` 或 `astats` 能量包络；窗口漂移就用 `asr-extra` 错开重跑。
  起点在首词前的静音里，不含“Text N”口播；尾点在末词衰减后 0.15–0.3 秒的静音里，
  不含下一段口播。时间以能量为准。
  文本权威：印刷原文有时是错的，不能当对齐或判词的依据。权威文本是按录音校正过的原文稿：
  Apple SpeechAnalyzer 与 Parakeet TDT 0.6B v2 两台本地引擎各自独立转写（不拿原文稿当提示），
  两台一致即按录音改原文稿；不一致的那几秒交 OpenAI `gpt-transcribe`，三家有两家一致就改；
  都不一致进听核包。人名拼写、英美拼法、数字写法不自动改。每处更正记原文与理由，列进审卷摘要。
  以后做强制对齐，也只对这份校正文本做。引擎与路径见
  [droid-fast-path.md](droid-fast-path.md) 前置“原文稿核对引擎”。
  v8 机器切点已在静音里、不切词、不含口播就照用，不为贴近 0.15–0.3 秒去收窄。
  末词被切就延长尾点，讲评句级时标按新切点重对齐（文字不动）一起送审。
  每个边界记一行：词、时间、静音区间。
- 不为保住讲评句级时标、旧的拼写审查绑定或打包门禁而保留切词的切点。Agent 核过证据后，这类听力更正
  可以在新 revision 里替换已送审的切点。工具产出错误就修工具，门禁保留，并在报告里写明。
- 听核包（`listening-owner-review-pack.mjs`，在 `http://127.0.0.1:19080/` 提供）只用于录音本身
  没有静音可切（语音重叠、音乐压词），并写明原因。引擎分歧、窗口漂移、讲评时标对不上都不算。
- 起因：Owner 2026-11-28 与 2026-12-04；4 卷曾因门禁只许放宽而卡住，
  `055671c8d..864e71e25` 改为允许收进已核实的静音。文本权威为 Owner 2026-11-19 决定（BUB-237），2026-12-06 重申。依据：2024 全国甲卷试点，
  录音转写找出原文稿漏 1 句、错 4 处词，Owner 亲耳核对 4 处转写全对；本地两台引擎在 Owner 核对过的 5 处
  也都认对（见 droid-fast-path.md）。样本只有 1 套卷，全库排查结果尚未汇总进本表。
- 已知未改：v8 机器理由串仍写“原文为准”（`listening-segment.mjs:451`，
  `listening-sentence-align.mjs:371` 按此串解析），改字串要连解析一起改，另开工单。
  文本权威目前没有自动检查，按 R9 属待补门禁。
- 检查：`finish` 装好听力审查后自动跑切点体检
  [`listening-cut-check.mjs`](../../scripts/import-pipeline/listening-cut-check.mjs)，不论切点来自 v8 还是 Agent，
  对每个可用段的每个起止点查四件事：任一引擎的词被切（`CUT_CLIPS_WORD`）、不在测得的静音里
  （`CUT_OUTSIDE_SILENCE`）、片内含“Text N”口播（`CUT_INCLUDES_CUE`）、尾点离末词不足 0.15 秒
  （`CUT_TIGHT_TAIL`）。切点在静音里、只是某引擎把词时标拉进静音时，记为提示
  `CUT_ENGINE_EDGE_IN_SILENCE`，不要求改。结果写 `fast/listening-cut-check.json` 并打印；
  前四种每条都要按本条复核并在报告里交代。中文口播（“第N段”）目前不在体检范围。
  目前只报告、不拦截，先在已导卷上校准误报率，再决定是否改为送审门禁（Owner 2026-12-06 定做此项）。
  Agent 改过的切点另由 `shared/paper-canonical/listeningRuleEvidence.mjs` 的准入校验检查。
- 起因补充：同一份录音“偶尔切错、重切又对”。机器判为可用的切点原先没有独立复核，
  Apple 转写模型版本不可见、Whisper 裁窗随 Apple 结果变化，Agent 判边界也不稳定（2026-12-06 分析）。

### R7 生产一次一卷，慢了不重试

- 怎么做：`after-proofread`、`submit`、`report` 会写或读生产 Review，一次只跑一卷。
  不批量读别的卷的状态，读慢了不重试。
  查重通过 `GET /api/import-agent-reviews/revisions/<id>/files?path=…` 读
  `universal-source-manifest.json`，不读整卷状态。只在 Owner 当前批次授权内送审，不批准、不发布。
- 起因：生产是 2 GB 内存的单进程服务，2026-10-17 连续读大卷让整站卡了约 30 分钟。
- 检查：只有 `batch-run.mjs` 有门禁：`imports/batch/production.lock` 串行、相邻至少隔 30 秒、
  送审前后查 `/api/health`（超过 5 秒，或比本批基线慢 3 倍以上且超过 2 秒，整批暂停）。
  按 skill 直接跑 `fast-import.mjs` 时没有这些门禁，靠编排的 Agent 自己串行。

### R8 本机资源有底线

- 怎么做：ASR 全机同时只跑 1 路（`~/.cache/eqbank/asr-slots` 文件锁）。后台跑
  `finish`、`submit` 要用真正脱离会话的方式（Droid 用 fireAndForget），`nohup … &` 会随调用 shell 退出被收掉。
- 磁盘：剩余空间低于 8 GB 时，不开新卷、不开新批，听力处理也停（`LISTENING_DISK_PAUSE`）。
  待回推积压 ≥6 套时也不开新批。（Owner 2026-12-06 定统一成 8 GB，取代此前文档里的 5 GB 和 6 GB。）
- 检查：听力处理由 `listening-segment.mjs` 的 `assertListeningDiskSpace` 和
  `transcribe-listening-apple.py` 拦；开新卷、开新批目前靠编排的 Agent 自查。

### R9 写进文档的规则，要有门禁或测试跟它一致

- 怎么做：允许或禁止某件事的规则，写明由哪个门禁或测试检查（各条的“检查”）。
  改规则时，同一提交改对应门禁；只改文档、门禁还在拦的，规则不算生效。
- 起因：Owner 2026-11-28 让 Agent 把切点收进静音，门禁仍只许放宽，南昌、南开、湖南、安徽
  4 卷卡在 `usable adjustment must only widen`（BUB-270 2026-11-28）。

## 声明放哪

| 情况 | 文件 | 格式细节 |
| --- | --- | --- |
| 题号映射、答案缺题（改逐页草稿） | `imports/ocr-proofread/<id>/drafts/<页键>.json` | `pending-declarations.md` 给出的提示 |
| 原卷错字、语法、答案抄录、小标题、水印（逐页校对时顺带记） | `imports/ocr-proofread/<id>/source-flags/<页>.json` | 操作卡“辅助命令” |
| 物化后的修补（图宽、范文边界、选项重印）的日志 | `imports/ocr-proofread/<id>/materialization-edits.json` | 操作卡“已踩过的坑” |
| 图内选项字母 | `in-image-option-labels.mjs plan --selection` | `pending-declarations.md` 给出的命令 |
| 写作源参考里排除讲解图 | `source-reference-exclusion.mjs --agent-confirmed` | `pending-declarations.md` 给出的命令 |
| 范文、评分、听力原文的归属与排除 | `source-reference-roles.json` | 合同、#646 |
| 范文流传版错字 | `imports/ocr-proofread/<id>/source-reference-text-corrections.json` | 操作卡“辅助命令” |
| 封存 OCR 的纯文字修订 | `scripts/import-pipeline/papers/<id>/ocr-revision-declaration.json` | 操作卡“显式创建下一代 OCR” |
| 跨页续段 | `ocr-proofread.mjs paragraph-join-plan` / `paragraph-join-apply` | 合同“硬门禁” |
| 听力原文起止 | `listening-source.mjs plan` / `apply --agent-confirmed` | 脚本 `scripts/import-pipeline/listening-source.mjs` |
| 退回返修时把已确认图片改原生表格 | `sourceCoverage.visuals[].ocrReclassification` | 合同开头一节 |

## 改了什么，从哪重做

| 改了什么 | 命令 |
| --- | --- |
| OCR 确认后又改了校对草稿 | `after-proofread <id> --redo-from compile` |
| OCR producer 代码 | `after-proofread <id> --redo-from materialize`（之前手补的物化改动要重补） |
| 中文编号规则 | `after-proofread <id> --redo-from chinese-numbering` |
| Materialization 内容（拼写审查等下游绑定它） | `after-proofread <id> --redo-from figure-sizes` 或更早 |
| 听力规则版本 | `after-proofread <id> --redo-from asr-apple-rule-v2` |
| 范文更正声明、写作源参考 | `finish <id> --redo-from source-references` |
| `config.json` 或 staged 讲评文件 | `finish <id> --redo-from freeze` |
| 只重拍 Screen 截图 | 删 `fast/state.json` 里的 `screen` 步骤，再 `submit <id>` |
| 已送审卷被网页退回 | `finish <id> --feedback-fix <issueId> --redo-from <步骤>`，再 `submit <id> --resolves <issueId>` |

## 改规则的流程

1. 修一个导题问题时，先按 R1 判断是写声明还是改代码。
2. 改变导题行为（允许、禁止、顺序、阈值、声明入口）的提交，同时更新本文：改某条规则的
   “怎么做”或“检查”，或新增一条，写起因（日期、工单或事故）。不改变行为的纯 bug 修复不必改本文。
3. 同一内容不在别的文档重写，别处只放链接。
4. 审查时，改变导题行为却没有同步本文的提交记为 Must Fix。

（Owner 2026-12-06 同意。起因：补丁只留在提交和工单评论里，下一个 Agent 看不到为什么。）
