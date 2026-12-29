# Droid 快速导题操作卡（扫描版 PDF + 听力）

本卡是 `agent-contract.md` 的执行顺序摘要，不替代合同。所有 CLI 门禁保留；省掉的是
重复计算、串行等待和多余的子 Agent 轮次。编排脚本是
`scripts/import-pipeline/fast-import.mjs`，状态在 `imports/ocr-proofread/<id>/fast/state.json`，
每条 CLI 的完整输出在 `fast/logs/<步骤>.log`，耗时在 `fast/timeline.txt`。

Review 目标由 worktree 的 `.amp/import-review-origin` 决定：回环地址走本地 Review（脚本按需
重启它）；其他地址就是那个 Review，用 import_agent 账号登录（见下文“送生产”）。

实测：温州二模首跑（逐条手动）1 小时 52 分；杭州二模用本卡流程 40.5 分钟到本地
`awaiting_review`，其中机器步骤合计 198 秒，其余是两轮子 Agent 和途中修工具。

## 前置

- Node 24：每条命令前缀 `PATH="/opt/homebrew/opt/node@24/bin:$PATH"`。
- 听力引擎（Owner 2026-12-07 定，云端与 Mac 相同）：主引擎 Parakeet TDT 0.6B v2
  （onnx-asr 0.12 int8，CPU，`transcribe-listening-parakeet.py`），失败组用 faster-whisper
  large-v3-turbo（int8）单次复核。两者都装在 `~/.local/share/eqbank-listening-asr`，模型按固定
  revision 放在 HF 缓存，由 `.agents/setup --import-tools-only` 安装，运行时不下载。
  可用 `EQB_ASR_VENV`、`EQB_ASR_MODEL`、`EQB_PARAKEET_MODEL` 覆盖。Apple SpeechAnalyzer
  只在 macOS 26 用 `EQB_LISTENING_PRIMARY_ASR=apple` 重放旧证据时使用。
  严格规则和本地产物见 [listening-segment-rule-v2.md](listening-segment-rule-v2.md)。
- 原文稿核对引擎：Parakeet TDT v2 与 Whisper large-v3-turbo 两台本地引擎各自独立听录音，
  不拿原文稿当提示；两台一致即按录音更正原文稿。有分歧的那几秒交 OpenAI `gpt-transcribe`
  三取二，没有配置（云端网络策略不放行）时分歧不改原文，记进报告。
  旧的 Apple + FluidAudio Parakeet 组合（BUB-237）只在 `EQB_TRANSCRIPT_ENGINES=apple` 时使用。
  听力原文一律据录音整理（Owner 2026-12-10，印刷稿只参考人名、说话人与标点）：`after-proofread` 用整卷 Parakeet 词时找「Text N」报题、按开头几词重复找首遍结束，切点吸附进实测安静（`listening-draft-cuts.mjs`），写 `fast/listening-draft-cuts/review.json` 后直接转写；拿不准会停单，改该文件后加 `--audio-transcript <review.json>` 续跑，已物化的卷另加 `--redo-from materialize`。十段均须有已判定可用的一次完整播放。
  拼写修订后和 `finish` 都会拿定稿再和两套识别逐词比，对不上又没写原因就停（BUB-687，`listening-recording-check.mjs`）；没有录音稿也停，不退回印刷稿。
  2024 全国甲卷实测（云端 4 核，约 1364 秒整卷录音）：Parakeet 整卷 94 秒、峰值约 1.7 GB；
  十段首遍约 6 分钟片段上 Whisper turbo 约 5 分钟。Parakeet 词时比能量包络晚约 0.3 秒，
  切点时间以能量为准。
- 收件（云端）：`scripts/import-pipeline/drive-inbox.py ls|find|get`，Drive 只读服务账号，
  密钥是 `EQB_DRIVE_SA_JSON_B64`（原始 JSON 或 base64 都可），脚本自己会读；云端会话的环境变量里看不到它（BUB-661）。
- ASR（包括 VAD / 非 VAD 和 `asr-extra`）跨卷、跨 worktree 共用 `~/.cache/eqbank/asr-slots` 系统文件锁，整机默认同时只转写 1 个，其余后台排队，进程退出或崩溃自动释放；所有调用统一设置 `EQB_ASR_CONCURRENCY` 可调并发，`EQB_ASR_LOCK_DIR` 可覆盖锁目录（同机调用须保持一致）。
- `tesseract`（chi_sim+eng）、`magick`、`pdftoppm`、`pdftotext`、`ffmpeg`。
- 页面重放缓存：`EQB_OCR_RASTER_CACHE_DIR`（编排脚本默认 `~/.cache/eqbank/ocr-raster-v1`），
  键含 PDF sha256、页码、144 DPI 和 pdftoppm/magick 版本。只存每页的像素摘要和宽高，一份卷二十多个程序
  合用头一个画出来的结果（BUB-745：先导卷原来每份多等约 4 分半）。文件坏了、目录写不了就照旧重画；整个目录可以随时删。
  本机审卷站也用这份缓存，所以把关的是送审后线上服务器那次重画：线上和 CI 的配置里都没有这个变量。

## 流程（主 Agent 共 6 次命令 + 2 轮并行子 Agent）

| # | 命令 / 动作 | 内容 | 杭州二模实测 |
| --- | --- | --- | --- |
| 1 | `fast-import.mjs prep <id> --audio <mp3> --proofreaders N --general-workers -- <init 参数>` | init；并行 OCR evidence、（本地目标时）重启本地 Review、stage 音频；后台 Apple 整文件 ASR；生成 worksheets；按字数分页并打印第一轮提示词 | 旧流程历史实测 34 s |
| 2 | 第一轮：N 个校对 worker 并行 | 每人 1–3 页 `drafts/`，规则 `ocr-proofread-rules.md`；同时顺带记录 `source-flags/<首页>.json`（原卷语法错、答案、篇名、小标题、水印） | 约 3 分 |
| 3 | `fast-import.mjs after-proofread <id>` | compile → push/proofread/pull OCR → materialize →（issues 停下）→ presentation → 图宽还原 → 题图按原卷分辨率重截（有图就停一次让人看）→ 题图做成原生或高清（没做好就停，做好再看一遍）→ 小标题与水印 → 漏标的标题（像篇名或小标题、没人说明的行停下）→ 拼写审查自动生成并 finalize → 应用文框给定内容核对（G1 缺、G2 放错位置，停单）→ 正文段落、断词、破折号、标点核对（和 finish 同一套规则）→ verify → 答案核对 → build → 请求 → Apple 规则判定、失败组 Whisper 单次复核；打印第二轮提示词。互不依赖的检查一次跑完、合成一张停单，写明还有哪几项没查到（组卷问题、题图没做完或没看过、小标题找不到会让后面的步骤重做，在当处先停）；全部过了才派第二轮（BUB-667） | 新引擎待批量实测 |
| 4 | 第二轮：5 个 worker 并行 | 摘要 3 片、metadata 1 份、独立做题 1 份（看不到官方答案，BUB-624）；听力由版本化机器规则判定 | 新流程待批量实测 |
| 5 | `fast-import.mjs finish <id>` | 装摘要/metadata/听力审查 → OCR 更正报告 → 后台三版分页（三个进程）同时建写作源参考 → 合并分页计划 → 四款并行冻结 → 缩略总览与 pdftotext；独立做题和官方答案不一样的题组排一个强档 worker 重做 | 约 4 分（分页 168 s） |
| 6 | 主 Agent 目检 PDF | 四款缩略总览逐页、写作源参考分段 | 约 2 分 |
| 7 | 送生产前先在本机跑完 `preview-local` → `report --local-only` → `lecture`；`fast-import.mjs submit <id> [--resolves <ids>]` | 讲评缺一组就停；听力音频与题段归属核对；上传前把整份卷按题组拆开再装回，装不回一模一样就停（只是少登记一个字段的，在 `scripts/loose-leaf/ownership-table.mjs` 补一行后重跑这条命令，不重做 PDF）；匹配的非 usable 组标记待听核，中文半角编号只提示；独立做题没做完、没归类或还有题等 Owner 定就停（本机预览不等 Owner）→ push Candidate → 登录 Review 截 Screen | 约 1 分 |
| 8 | 主 Agent 抽查 Screen 截图后 `fast-import.mjs report <id> --screen "…" --pdf "…"` | 写 evidence v4 与 `校正报告与预处理完成表.md` | 数秒 |
| 9 | 生产送审时 `fast-import.mjs soft-publish <id>` | 导题账号把这次送审的 Candidate 软发布（只对 Owner 可见）；公开发布由 Owner 在卷详情页转正。结果不是 published 时报 operationId 给 Owner，不重发（[BUB-379](https://linear.app/bubububu/issue/BUB-379)，Owner 2026-12-07 定） | 待实测 |

脚本遇到需要判断的情况以退出码 2 停下并说明（Materialization issues、答案不一致等），
处理后加 `--issues-resolved` 重跑同一命令；已完成步骤自动跳过。

识别问题（标题归属、分区、范文/评分归属、听力起止）默认由 Agent 对照原页，
用现有声明通道处理：`source-reference-roles.json`（#646）、`listening-source` plan/apply、
OCR 文本修订（#647）。缺失软项可留空并标注（#648）。
范文的标签和正文印在同一行时（如「【答案】Dear Michael,」），`references` 会停下并给出要补的 `labelText`：
只抄标签，后面的归正文首段；没有标签写 `""`；对过原页、整行都是标签就照抄整行。
声明「Para 2」只为接着收同一篇范文时，写 `continuesSample: true`，不会另起一篇；真是另一篇写 `false`。
范文标签里还像有正文、或范文以小写字母开头，数据检查 E1 会拦，对原页后再定；声明了范文却一篇没收进来，E3 会拦；材料化之后才改这两项，要从 `materialize` 重做，否则 E4 会拦（BUB-689）。
写作题一篇范文都没收到时，`references` 也停下（BUB-691）：答案册里有一行认不出，整题的范文和评分就会一起放弃，停单写明是哪一行、在第几页；没有任何提示就没收的，停单指到那段英文从哪里开始。
对原页声明那一行：范文上面的标签写 `sample-heading`，写作指导一类写 `commentary`，和写作无关的（听力原文、别的题的表格）写 `not-writing`。
原卷真没印范文的，在同一目录的 `source-reference-absences.json` 写 `{"entries":[{"taskType":"application","reason":"原页依据"}]}`；答案册自己印了「略」、写作部分又没有成段英文的不用写。不能为了过这一步写「没有」。
导卷硬门是题文、题号、选项、官方答案及其与题号的对应、音频和图片。
发现卷面或 PDF 显示错误、硬门失败时先诊断。导题中可修工具，按
[根交付规则](../../AGENTS.md#ship-to-main)审查与交付。受保护文件照常执行审批。
（Owner 2026-12-04 定。）

### 真题讲评（Owner 2026-12-04 定）

每套新导真题须写讲评并双审，见 [导题合同](agent-contract.md#当前公共卷增量与消费者)。
新卷（真题和模拟卷）一律先写讲评再送审，线上只出一版（Owner 2026-12-23，BUB-625）：本机绑定下
`preview-local`、`report --local-only` 之后运行 `fast-import.mjs lecture <id>`，写稿、合稿、复核（模拟卷 1 位、真题 2 位，听力讲解一律 2 位）、
目检解析 PDF，最后自动装回卷目录；换生产绑定后 `submit` 按本卷实际题组核对，缺一组就停。
不用设 `config.withTeachingAnalyses`，题卷 PDF 也不用重冻，沿用目检过的那几份。

旧做法只用于已有无讲评 Candidate 的卷：在 paper 工作目录设置 `config.withTeachingAnalyses: true`，放齐本卷各题组的 staged 输入
（完整 NCK1 卷是 reading A–D、seven、cloze、grammar、application、continuation 九份）；听力讲评可选，有则校验。
先由 Owner 退回，随后安装文件并运行
`fast-import.mjs finish <id> --feedback-fix <issueId> --redo-from freeze`。
重新目检 PDF 后运行 `review.mjs verify-analyses <id>`，再 `fast-import.mjs submit <id> --resolves <issueId>`；
新 revision 的 Screen 打开“讲评”检查。复用现有打包逻辑，不覆盖旧 revision。
改了 config 就要重冻 products；不要手工补 staged 文件后沿用旧清单，用 `lecture` 装回。
新批准为 `layout_and_analysis`；无讲评仍 `layout_only`，旧凭据不升格。四款 PDF 内容边界不变。

### 原卷设计无听力与本地交付

已经核对原卷设计无听力时，用 `prep <id> --listening absent-by-exam-design -- <init 参数>`，
不传 `--audio`。这会写入 `config.json` 顶层来源声明；不能用缺音频代替声明。
后续以 Canonical 听力题组独立核对，只分页 `largeNoListening` / `economy8`，并冻结这两款
及 `answerOnly`，清单为 `paper-pdf-products-v3`，交接证据为 `preprocessing-handoff-evidence-v5`。
有听力来源仍走原四产品与 v1/v2 清单、v4 交接证据。

Owner 仅授权本地完成时，必须先把 Review 绑定到已核实的隔离 loopback 服务；
`after-proofread` 的 OCR 确认也只能发往本机。完成 `finish` 与全部 PDF 页目检后，
运行 `preview-local <id>` 建立本机 Candidate Screen，抽查实际截图，再运行
`report <id> --local-only --screen "…" --pdf "…"`，成功记为 `local_ready`。
这两个命令拒绝生产绑定，预览使用独立的 `local-preview` / `local-screen` 步骤，
不把生产 `push` 标为完成。此状态不是送审；换到生产须从 OCR 确认重新建立绑定，
不能沿用本地收据。广东批次明确决定见 `scripts/import-pipeline/guangdong-source-decisions-20261019.json`。
本机预览封存后需改卷时，运行 `fast-import.mjs reopen <id>`，将旧封存归档到本卷 `superseded/`，再走 `after-proofread` 和 `finish`。
已有生产 Candidate 送审记录或缺少匹配的本机上传收据时，走现有 redo / 新 revision 流程。

### 批量节奏（2026-11-26）

- 逐页校对时对照原页处理跨页续段、七选五断段、范文与听力卷头交界，直接写现有声明，无需等声明清单提醒。
- 声明、摘要和 metadata 齐后只跑一次 `finish`。预览后发现问题用 `reopen`。
- 每批 3 套并行，`finish` 错峰，每次只跑 1 套。ASR 只跑 1 路，生产 `after-proofread`、`submit`、`report` 串行。
- 交云端写解析后继续导下一批，无需等回推。一卷一分支，保留完整交接包。
- 剩余磁盘 <5 GB 或待回推积压 ≥6 套时，暂停新批。

## 送生产

- 绑定写 `https://eqbank.cc`；账号 `droid-import`（import_agent，member），密码只在钥匙串
  服务 `eqbank-import-agent`，`review.mjs` 登录后用会话 Cookie。可用
  `QUESTION_BANK_IMPORT_OPS_AGENT_USERNAME` 换账号。上传 Candidate 只针对 Owner 当前批次授权里的卷；
  发布始终由 Owner 在网页操作。
- OCR 确认绑定服务端 revision，本地确认过的卷换到生产要从 OCR 确认起重做（没有 fast 状态的旧卷
  直接整卷重导）。
- 生产是 2 GB 内存的单进程服务；`GET /api/import-agent-reviews/papers/<id>` 每次都在请求线程上
  哈希该修订全部文件并做投影。连续请求大卷会把进程挤进 swap，整站 API 卡住几分钟
  （2026-10-17 实测约 30 分钟）。因此：prep 可多卷同时跑；after-proofread、submit、report 一次只跑一卷；
  不批量读别的卷的状态，读慢了不重试。
  返回里的 OCR 确认不带 `confirmation.documents` 和 `correctionReport.entries`（标 `documentsOmitted`／`entriesOmitted`），
  全文按修订读 `GET /api/import-agent-reviews/revisions/<id>/ocr-confirmation`。
- 卷列表 `GET /api/import-agent-reviews`（以及 Owner 的 `/api/import-reviews`）对每套 Candidate 卷
  同步重算一次 renderer 源码树哈希（生产未设 `QUESTION_BANK_BUILD_ID`），2026-10-17 实测超过 15 秒
  不返回。release e8f4f5e8（#513）起每次列表只算一次，2026-10-17 部署后实测 2.7 秒。批量编排仍不调用它，
  只有 `batch-run.mjs snapshot` 在确认生产 release 包含该修复后读一次；卷不存在时 `papers/<id>`
  只查一张表并返回 404，可以当作轻量的卷号探测。
- Node 24 自带的 OpenSSL 默认发后量子混合密钥交换，本机代理会重置大部分这类握手；`review.mjs`
  已限定经典曲线，截图用的 Chromium 也关掉了同一特性。

### 辅助命令

范文流传版的明显错字可写入 `imports/ocr-proofread/<id>/source-reference-text-corrections.json`：
`{"entries":[{"paragraphId":"<原范文 paragraphId>","before":"popcom","after":"popcorn","reason":"2020 新高考 II 续写：上下文为爆米花，流传版 rn 误印为 m"}]}`。
从本卷 `source-references-v1.json` 的 essays 段落复制稳定 `paragraphId`，每段单独声明；
`before` 必须在原段恰好出现一次，before/after 各不超过 80 字符，reason 写明原文→改后及依据。
同一段所有 before 的长度之和不得超过 `min(80, 原段长度 × 20%)`，不能拆成多条绕过。
只用于 essays，不改评分表、题文或答案；不与整卷缺失声明、跨页单元格续接混用。
声明随 source references 封存并受既有摘要绑定，声明变化使缓存失效；不要修改封存 OCR。
Screen 的官方范文来自 `groups[*].writingTask.officialModelAnswer`。改官方范文字母时，spelling-review
和 source-reference-text-corrections 两处都要写；只改 spelling 漏写声明不由代码拦截。
在 `source-flags/<页码>.json` 添加 `{"flags":[{"quote":"popcom","after":"popcorn","category":"spelling","reason":"流传版 rn 误印为 m"}]}`；
多处命中同一 target 时分别用 context/occurrence 定位，语法漏词用 category `grammar`。
`after-proofread <id> --redo-from spelling` 会生成并 finalize 拼写审查，修正 materialization 的范文投影。
构建与 admission 只检查写了声明的段落与 Screen 官方范文对应文字一致；未声明段落保持原有行为，
`officialModelAnswer` 为 null 时跳过两面一致性检查，只更正 sidecar。非官方补充范文（v7）不支持此声明入口，本 PR 不扩展。
已送审卷先用下述 `finish --feedback-fix ... --redo-from source-references` 对账并归档；
若尚未同步 spelling，首次 finish 会停在上述一致性检查。完成 spelling 重做后用普通 `finish <id>` 续跑，
重新目检 Screen/PDF，再 `submit --resolves ...`；保留反馈事务，不重复启动 feedback-fix。

- 网页退回后在原 paperId 修复：`fast-import.mjs finish <id> --feedback-fix <issueId[,issueId]> --redo-from <步骤>`。
  先只读确认生产最新 revision 正是本地送审的 `changes_requested`，且 issue 均未解决，再归档旧送审证据并重做。
  PDF 目检后用 `submit <id> --resolves <同一组issueId>` 重送；缺少或多出 issue 均拒绝。
  未完成或 UNKNOWN push 仍须先只读对账；重做中断后用普通 `finish <id>` 续跑。
- `fast-import.mjs status <id>`：各步骤耗时与后台任务。
- `fast-import.mjs asr-extra <id> --start <s> --end <s> --tag <名>`：错开窗口边界重转一段
  （开/关 VAD 各一遍），证据写成 `listening-review-evidence/{vad,novad}-<名>-window-NNN.json`。
  仅保留作人工诊断，不替代 v2 判定，也不绕过送审门禁。重做规则用
  `after-proofread <id> --redo-from asr-apple-rule-v2`；旧 attempt 保留。
- 题图重截（`figure-recut`，BUB-635）：证据截图固定 144 ppi，这一步按该页扫描图自己的分辨率（矢量页 300，上限 600）
  照原框重截，写成 `displayVariant`，原截图留底；已有重画版或人工批准过的截图不动。随后停一次，`next.json` 给出
  `fast/figure-recut/sheet-N.png`（左边原页带红框，右边学生看到的图）和续跑命令。逐张看完用
  `after-proofread <id> --figures-checked`：确认只对看过的这一批框和图有效，任何一张变了会再停。
  重截图只是底图（Owner 2026-12-24），记 `pending`，拦住完工和送审。
- 题图做成原生或高清（`figure-block`）：按 [题图做法](figure-drawing.md) 每张图交一个文件，程序核对后停一次给人看，看完用
  `after-proofread <id> --drawings-checked`。要改已装好的图：改 `imports/ocr-proofread/<id>/figure-drawings/` 里的文件，再用 `--redo-from figure-block`。
  听力重做和退回修复的重送不等题图，完工单仍会列出来。
- `verify` 之后写 `signals/figure-decisions.json`，每张题图一条结论。
  模型重出的图，和批准过、所在页又有公众号标记的截图（记 `markErased: true`），没有 Owner 的出处也记 `waiting-owner`。
  出处手写在 `signals/figure-owner-refs.json`：`{"schemaVersion":"figure-owner-refs-v1","figures":[{"mediaId":"…","shownSha256":"sha256:…","ownerRef":"cmsg_…"}]}`，
  写完重跑 `after-proofread`，已送审的卷也会更新结论。`ownerRef` 只写 Owner 本人那条消息的编号或链接，别的 Claude 的转述不算；图换了要重新问。
  批准过的图如果没记下在原页上的范围，边线量不出来，`edgesChecked` 是 `false`：对着原页看过四边，在同一条里加
  `"edges":"看到什么"`（可以不带 `ownerRef`）再重跑。不要手改 `figure-decisions.json`，送审前重跑会覆盖。
- `--redo-from <步骤>`：忘掉该步骤及之后所有步骤，并把对应已装 sidecar 和 `products/` 挪进
  `superseded/`。上游改了 Materialization 后从 `figure-sizes` 或更早重做；第二轮作者稿按 ID
  复用，不需要重派 worker。中文编号后处理位于 materialize 之后、拼写和下游 digest 之前，
  只改现有投影能证明的完整源 paragraph/table run。已有 Materialization（包括已有 finalized
  OCR 报告）用 `after-proofread <id> --redo-from chinese-numbering` 正式归档下游并重建，
  不重跑 producer、不修改封存 OCR；规则执行和实际变换分别记录在该步骤结果中。
  已发布版本不迁移，未命中时不重写 Materialization。
  OCR 已确认后又改了校对草稿（例如补漏标的图）用 `--redo-from compile`：
  旧 OCR 证据、确认和回执一并挪入 `superseded/`，compile 形成新 staged evidence。
  普通 resume 遇到远端旧 approved OCR 仍会以 `SEALED_OCR_PULL_REQUIRED` 停止，不自动推断重封意图。

### 出听核包

首尾先由 Agent 判到 0.01 秒（Owner 2026-11-28）：边界前后各约 3 秒的 Apple 词级 ASR、
faster-whisper 词级时间和 ffmpeg 能量包络；两引擎分歧时词以原文为准、时间以能量为准；
末词被切就延长尾点，讲评句级时标跟着重对齐，不为保住时标或打包门禁退回切词的旧切点。
两引擎分歧、窗口漂移、讲评时标对不上都不算判不了。只有录音本身无静音可切（语音重叠、
音乐压词）时才出听核包，由 Agent 用它复切、核验并记录依据。物理上仍无法判断的
切点写明原因及缺口。（Owner 2026-12-04 定。）

```sh
node scripts/import-pipeline/listening-owner-review-pack.mjs <id> [另一个id] \
  --output /absolute/path/outside-the-repository/new-listening-pack
```

默认选最新已完成规则判定 attempt 的不确定段；`--select <id>:listening-text-3:1`
可重复指定段/遍，`all` 指该段全部遍，`--attempt <id=/absolute/attempt>` 固定已有证据。
每遍按词边界各加 0.8 秒且不跨相邻停顿中点，另附精切前后各 3 秒上下文，原速。
保留整个 `index.html + clips/ + manifest.json`。Agent 按卷、段、遍记录
首尾、正文和整录音时间，报告证据与未解决的缺口。包只读，不装结论、不改 producer，
保留 `ownerReviewed=false`。有播放音频且审查记录的 segmentId、题号与原文匹配时，
非 usable 组保留实际状态并在报告注明技术核验结果，可按现有门禁送审。缺音频或归属不匹配仍阻塞。
（Owner 2026-12-04 定。）

### 显式创建下一代 OCR（源文件字节不变）

仅适用于已完成上述 compile、远端最新仍为 approved OCR 且从未存在 Candidate 的卷。
先核实已有锁与原事务已闭合，再生成只读计划：

```sh
node scripts/import-pipeline/fast-import.mjs plan-ocr-generation <id> \
  --reason "对照原图补充漏识别区域；原 source bytes 不变" --output <plan.json>
```

检查计划中的 paperId、Review origin、expectedBaseRevisionId、旧 bundle/evidence/receipt/confirmation
摘要、原 sourceSet、新 evidence/structure/proofread-input 摘要及理由。计划不上传、不确认修订。
源字节改变、远端状态不明、存在任何 Candidate 或并发上传时均拒绝；新旧 evidence 相同须带文字更正声明。
显式执行审查后的计划：

```sh
node scripts/import-pipeline/fast-import.mjs after-proofread <id> --ocr-generation-plan <plan.json>
```

不能与 `--redo-from` 同用。执行前再次只读校验计划，使用既有归档/redo 机制保留旧安装、entries、
Canonical 确认和第二轮作者稿，重建全部下游；旧听核 attempt 保留在原目录，不改绑。
服务端在注册和 finalize 两处检查同一精确 base，禁止默默替代 Candidate。
新 exact OCR revision 才能 proofread/pull；完成后不再传新代参数，用普通 `after-proofread`、`finish` 继续。

`fast/ocr-generation-operation.json` 与 `fast/ocr-generation.lock` 保留操作身份和未知结果。
失败、断连或崩溃后先用 `review.mjs status <id>` 只读对账；不得删除锁、手填 fast state 或重放上传。
已送审或已发布卷使用已有明确修订事务，不属于本入口。未选择本模式的请求不增加 manifest 字段、
不迁移、不重封，历史 digest 与普通 resume 行为保持不变。

同 evidence 的纯文字修订：在 `scripts/import-pipeline/papers/<id>/ocr-revision-declaration.json`
写 `{baseRevisionId,baseConfirmationDigest,entries:[{page,itemId,before,after,basis}]}`；before/after 必须是条目全文。
保留旧回执及同一 evidence，先跑 `ocr-proofread.mjs compile <id>`，它只克隆旧确认并替换声明文字。
再跑 `review.mjs plan-ocr-generation <id> --reason "原页文字更正" --output <plan.json>`，
然后 `fast-import.mjs after-proofread <id> --ocr-generation-plan <plan.json>`，接原有 finish/submit；已有 Candidate 仍拒绝。

## 批量编排（batch-run.mjs）

在已授权的导题 worktree 内使用 Node 24：

```sh
export PATH="/opt/homebrew/opt/node@24/bin:$PATH"
node scripts/import-pipeline/batch-run.mjs intake --batch 浙江十月 --keys '["浙江模拟题/目录名一","浙江模拟题/目录名二"]'
node scripts/import-pipeline/batch-run.mjs run --batch 浙江十月 --dry-run --submit
node scripts/import-pipeline/batch-run.mjs run --batch 浙江十月 --local-only
node scripts/import-pipeline/batch-run.mjs run --batch 浙江十月 --parallel 3 --max-agents 8
node scripts/import-pipeline/batch-run.mjs run --batch 浙江十月 --submit
node scripts/import-pipeline/batch-run.mjs status --batch 浙江十月
```

`--keys` 接受 inventory 的显式 key 或 `prov/paper`，支持 JSON 字符串数组、逗号或换行分隔。
intake 优先选 10 页题卷、原速音频，自己渲染首页；Luna 提取卷名、考试年月、slug。
不明确项写入 `needsReview`，临时卷号用 `paper-mock-pending-*`，不会进入导入。
确认后可修改尚未开跑的 queue JSON（改卷号时同时改文件名）；已开跑队列禁止静默改源。
`--local-only` 只跑 prep 和第一轮逐页校对，停在 `local_ready`：`after-proofread` 的 OCR 上传会在
Review 建卷，所以卷单未经 Owner 确认时只用这个模式；确认后去掉它再跑即从校对后继续。

模型分工：Sol / medium 做逐页校对、摘要、听力、PDF 与 Screen 初筛，以及 `after-proofread`
退出码 2 的本卷修复（每个停点修一次，最多 3 个停点；编排器以 `needs_code_fix` 交回主写者按根规则修工具）；Luna / medium 做 intake 和 metadata。Astra / high 是省着用的高档模型，只在
Sol 修过的同一停点再次停下时复修一次，每卷至多一次，再停即 blocked。
模型可用 `EQB_BATCH_SOL`、`EQB_BATCH_LUNA`、`EQB_BATCH_ASTRA` 覆盖；
另有 `EQB_BATCH_DROID`、`EQB_BATCH_INVENTORY`、`EQB_BATCH_SOURCE_ROOT`。
两轮按 `fast/round1.json`、`fast/round2.json` 的期望产出派发；每个 worker 最长 25 分钟，
失败重试一次，产出 JSON 与哈希收据齐全才记完成。修复员不重试。
子 Agent 没有执行工具，校对员交稿后由编排器跑 `ocr-proofread.mjs compile --pages`
（只检查不写），不通过就带着报错返工一次，仍不通过则该卷 blocked。

`--parallel` 限制同时处理的卷数，`--max-agents` 限制本次运行中所有 Agent 的总并发。
同 worktree 只允许一个 run；修复期间其他卷照常运行。修复员结束后比较 `git status --porcelain`
和文件哈希（包含已有脏文件，排除其他卷目录与 `imports/batch/`），越界保留现场并暂停整批，绝不自动回滚。
`after-proofread` 只有 OCR 上传/确认步骤开始后未完成才算生产结果未知（暂停整批）；
其前后的本地步骤失败只阻塞本卷。
修复只能落在本卷 OCR 工作目录和 papers 数据目录，每处写入 `materialization-edits.json`；
批处理修复员不能改代码、源文件、生产收据或 fast 状态。题干、选项明显错字用正常
源文本审校并列入报告；疑似生效答案错误交 Owner。代码缺陷报 `needs_code_fix`，由主写者
按根规则接手，剩余判断和 PDF/Screen 硬约束问题报 `needs_main_review`。（Owner 2026-12-04 定。）

生产护栏：

- `after-proofread`、`submit`、`report` 共用 `imports/batch/production.lock`，带 PID、
  活跃阶段与死锁检测，相邻步骤至少隔 30 秒。首次 OCR 上传前也做查重。
- 查重只对照本地：`imports/batch/submitted.json`（每卷在首次 OCR 上传前记 `ocr`，送审时记
  `submitting`）和手工维护的生产快照 `imports/batch/production-sources.json`（绑定 origin，
  `papers.<paperId>` 写 `paperName` 与源 `sha256`；run 只读不刷新）。`batch-run.mjs snapshot` 读一次
  生产卷列表合并进快照：保留已有哈希与备注，新卷只有卷号、卷名和状态。列表不带源哈希，所以条目可手工写
  `inventoryKeys`（确认的目录 key）或 `possibleInventoryKeys`（待 Owner 确认）；intake 跳过这些目录，
  送审守卫分别报 `duplicate_production` / `needs_owner`，`progress` 列出没有对上目录的生产卷。
  intake 不联网，按归一化卷名和卷号预先标出待核对项；没有快照时只覆盖本地 ledger，卷单需 Owner 确认后才 `--submit`。
- 首次 OCR 上传前探测一次 `papers/<id>`：只有返回 `IMPORT_REVIEW_NOT_FOUND` 才放行；卷已存在就
  blocked，因为 OCR 上传会给已有卷追加 revision。卷存在时不读响应体。fast-import 既有单卷调用
  仍由生产锁串行包住。
- 同 paperId、任意同源 sha256 都会拒绝；归一化卷名相同（可能是早先 DOCX 导入的同场考试）报
  `needs_owner`。唯一正常过渡是本卷自己 ledger 里的 `ocr` 记录 → 首次 Candidate；不允许批量重送。
- 送审前后检查 `/api/health`。超过 5 秒，或相对本批基线超过 3 倍且超过 2 秒，
  暂停整批且不重试。生产请求超时也暂停；结果未知、死进程活跃锁均保留证据，人工
  只读核对后才能恢复，禁止清掉记录直接重放。
- 脚本只调白名单 fast 阶段。子 Agent 只开放 Read/Grep/Glob/LS/ApplyPatch，
  禁用执行命令与联网工具；所有提示词禁止联网、发布、Git 提交与越界写入。

finish 后以 `pdfinfo`、`pdftotext`、`pdffonts` 校验页数、空白页、字体嵌入、题号顺序和
答案号覆盖，再渲染全部页面为 100 dpi 图片交 Sol 初筛。无听力产品按分页计划校验
21 起的原题号；省纸默认固定 8 页，排不下自动改用最多 9 页。听力原文疑似 OCR 折行只记 warning。低分辨率初筛
不等于逐字或直接听审认证；硬约束拿不准时升级，不把版式偏好当阻塞。

不加 `--submit` 停在 `ready_to_submit`，**但 after-proofread 仍会访问生产 Review**。
只有 `run --dry-run` 完全不启动 Agent、不访问 Review、不写状态。加 `--submit` 后
Sol 必须看实际 Screen 图，并引用 PDF 检查结果生成如实说明，才能调用 report。
主 Agent 读 `imports/batch/<名>/status.json` 和 `escalations.md`；完整日志、提示词、
图片与检查 JSON 都在 `logs/`。正常中断重跑同一 run 即续跑，已完成 worker 复用哈希
收据；blocked 与批次 paused 不自动清除。人工处理后用 `run --retry <paperId,…>` 重排 blocked 卷，
补完完工单缺项后用 `run --submit --recheck-done <paperId,…>` 重查点名的卷（会查生产并补传；不点名只读已存的完工单），
只读核对生产结果后用 `run --clear-pause` 解除暂停（释放无活进程的生产锁、清 pending 标记，
原记录留在 history）。不能删除提交 ledger 来“重试”。本地做完、但要换卷号重导的卷，用
`withdraw --batch <名> --papers <paperId,…> --reason <原因>` 标成 blocked（`withdrawn`），
保留本地产出、不再送审；已有生产动作的卷拒绝撤回，`run --retry` 可以撤销。退出码 0 表示本轮正常结束，2 表示有阻塞卷，3 表示整批暂停。

### 省纸自动九页规则（Owner 2026-10-18）

省纸版不缩字排不进 8 页、且分页明确返回 `PAPER_FIXED_PAGE_IMPOSSIBLE` 时，`finish` 自动按 9 页上限重跑一次；9 页仍排不下照旧失败，其他硬约束不变。fast state 记录实际页数规则与 8 页失败证据，批次 PDF 检查核对它与分页计划一致；每次批次状态表标注「省纸 9 页」，并在 `economy-pages-report.json` 列出这些卷。

显式 `finish --economy-page-limit 9` 与队列 `economyPageLimit: 9` 继续兼容，等价于直接使用 9 页上限，不再按 paperId 逐套授权。

## 为什么更快

- **Candidate 推导不再重放全卷 OCR 页图**：`nck1OcrSourceEvidence.mjs` 的页面光栅化按内容
  缓存，`stable.mjs` 在 Node 下用原生 sha256；`verify` 37 s → 3 s，Candidate 摘要不变。
- **进程级并行**：Chromium 池在单进程内串行，所以三版分页和四款冻结各开独立进程
  （`freeze-products.mjs --parallel`，每个子进程自验输入摘要）；合并后的分页计划与串行逐字节相同。
- **4 轮子 Agent 并成 2 轮**：拼写审查、答案抄录、篇名、小标题和水印由校对 worker 顺带记录，
  `text-review-parts.mjs auto` 复刻服务端标点规范化后生成审查报告（温州二模 340 条 0 差异）。
- **ASR 一开始就跑**：绑定不可变的 `source/listening-audio.*`，不等 Materialization。

## PDF 目检口径

格式标准（`docs/product/exam-paper-format-standards.md` §3b 与整卷重排）的精神是规范内的 friendly：
硬约束很少，其余是可退让的偏好。目检先查硬约束，偏好只在明显难看时提，不当缺陷报。

- **硬约束**：页数（省纸默认恰好 8，排不下自动改用最多 9、大字不超上限）；不缩字、不删改、不裁图；单道小题、挖空横线、
  写作作答框不拆；七选五选项库不跨页；无溢出、叠字；OCR 物理折行已合并。插图只查整体完整、
  不压字、尺寸相称；图内小字清晰度取决于原卷扫描，不算硬约束。
- **偏好**：题组完整、少翻面、标题随后文（部/节标题留页尾明确允许）、篇章不跨页；作答框优先
  65/57 mm，压缩后尽量恢复（下限应用文 24 mm、续写 24/27 mm）。

- **和原卷并排看**（BUB-627）：`finish` 另出一组「左原卷、右我们的 PDF」页图（`handoff/qa/source-compare/`，约 10 秒），
  逐张对断段、漏行、图、写作框和落款；问什么写在 `lib-source-compare.mjs` 的 `SOURCE_COMPARE_ASK`，命令输出和 `next.json` 都带着。
  试过三份修前的卷（BUB-558、605、615），已知问题都看得出来。原卷不是扫描 PDF 时没有这组图，自己打开原卷对。

## 已踩过的坑

- **分页必须在摘要、metadata、听力审查装好之后。** Candidate 要求这些 sidecar；源参考
  可以和分页同时建，合并时用 `candidateDigest` 拒绝过期报告。
- **OCR producer 把所有图都设成 `widthRatio: 1`。** 杭州二模阅读 C 的流程图原卷只占正文宽 36%，
  按 1 渲染多出一页，三版分页全部失败。`figure-sizes` 按“裁图宽 ÷ 该页正文宽”还原并记入
  `materialization-edits.json`。
- **答案卷写作范文可能只有裸标题。** “第四部分 写作”下只有“第一节（满分15分）”“第二节（满分25分）”、
  没有 Possible Version 时，producer 报 `NCK1_ANSWER_WRITING_SAMPLE_BOUNDARY_AMBIGUOUS`：
  主 Agent 按原页顺序从已确认 OCR 文本填两篇 `officialModelAnswer` 并记录；`references`
  已识别这种裸标题。
- **source-flags 只记文字 item。** 整图保留的流程图里的文字不审校（grammar 片段也只能是英文词和空格）。
- **先改 Materialization，再做拼写审查。** 拼写审查绑定 `materializationSha256`；之后的改动
  要用 `--redo-from` 重绑。
- **CLI 输出拒绝覆盖。** 重做时旧文件挪到 `imports/ocr-proofread/<id>/superseded/`，不删除。
- **ASR 窗口时间是相对时间**，要加窗口的 `startSeconds`；窗口重叠只有 5 秒，跨边界的首遍
  容易漂移，用 `asr-extra` 错开边界。
- **OCR 更正报告只收能精确定位的条目**；其余列为 skipped，已体现在确认文本里。
- **听力原文折行在 `compile` 合并。** 答案文档仍逐行校对；同页内下一行不以说话人标签起首、且上一行
  排满本栏（下一行首词放不进上一行行尾）时并成一段，独白的段落因此保留。输出里 `transcriptJoins`
  是合并数。不改 DOCX 路径，旧草稿重新 compile 即生效。
- **写作源参考**：小写字母开头的行接续上一句，即使上一行提前折行；跨页仍拆成两个带定位的段。
  “One possible version”“Possible version:”是范文标签；“评分原则：”“【评分说明】”“【各档次的给分…】”
  单独捕获为评分（不印）；【审题重点】这类讲解和范文后中文起首的行跳过到下一标签或英文行，并写进
  `review`。finish 末尾的分段总览要看一眼：范文里不该有中文段，评分不该混进范文。
- **改了 producer 要用 `--redo-from materialize`。** producer 缓存按输入摘要命中、不看代码，
  redo 会把产物、receipt、review 和媒体挪开；之前手工补过的 Materialization 改动要重新补。
- **作答框最小高度可能放不下源给的开头。** 五档规划都失败时，规划器按实测最小可渲染高度二分重试
  （湖丽衢：大字版应用文 40 mm、经济版 35 mm），并在汇报里写明框高。
- **七选五空可能占小标题位。** worker 会把它记成 `__39__`，小标题匹配按同样写法渲染空。
- **生产 Screen 字体加载慢。** `submit` 截图等到字体就绪且正文出现后再截；只重拍截图时删掉
  `state.json` 里的 `screen` 步骤再跑 `submit`，`push` 已完成不会重推。
- **后台跑 finish/submit 要用真正脱离会话的方式**（Droid 用 fireAndForget）；`nohup … &` 随调用
  shell 退出会被一起结束，时间线里没有新步骤、日志为空。

## 已知未修（另立任务）

- OCR producer 默认图宽应在 producer 内按源几何计算（目前由 `figure-sizes` 补）。
- producer 的范文边界解析不认无标记的裸节标题（目前由主 Agent 处理 issue）。
- 续写材料的故事标题按正文段渲染；
  producer 的续写 `officialModelAnswer` 遇到“考场作文”时取错（四款产品读源参考，不受影响）。
- OCR 听力原文跨页接续的一轮话仍断成两段：`compile` 的 item 不能跨页，只合并同页折行。
  要修得在 OCR producer 里把小写起首的原文行接到上一行，需改服务端并部署。
- 源参考的范文标题按正文段输出，没有标成 `title`。
- 部/节标题留在页尾是格式标准明确允许的（Owner 2026-09-21），不算缺陷。
