# Agent Import Contract (NCK1)

本文是导题操作入口，负责状态恢复、生产、验证、提交与返工，不另定义视觉数值。
试卷规范总入口是[试卷格式标准](../product/exam-paper-format-standards.md)，
数据产品要求见[NCK1标准](../product/nck1-paper-standard.md)；机器结构遵循
适用版本的manifest闭包。源角色/答案正确与实际三面排版正确是两类证据，
schema/digest通过不能替代源对照，合成HTML测试不能替代真实产物验收。

## 退回返修：已确认图片改原生表格

此声明用于既有 feedback-fix 返修事务。修改工作 Materialization，
封存 OCR evidence、confirmation 和 Agent receipt 原样保留，无需重新
`plan-ocr-generation`。

在对应 `sourceCoverage.visuals[]` 上添加 `ocrReclassification`：

```js
{
  regionId: "question-source-1:page-3:figure-1",
  confirmationDigest: digestJson(confirmation),
  basis: "原 PDF 第 3 页阅读 A：第 2、4 行前两格各纵向跨 2 行",
  rows: [{ header: true, cells: [
    [{ itemId: "question-source-1:item-66", start: 0, end: 19 }],
    // 其余单元格及数据行按原页完整填写
  ] }],
  merges: [1, 3].flatMap(row => [0, 1].map(column =>
    ({ row, column, rowSpan: 2, columnSpan: 1 })))
}
```

`rows` 和 `merges` 复用现有 semantic_table 网格；`cells` 改为原确认文本的
UTF-16 `[start, end)` 片段数组。同一个 OCR item 可拆到多格；每个非空白字符
必须保留且只用一次，多片段之间用 LF 连接。不得添加文本、改答案或把其他区域
文字搬入表格。`basis` 写明原页、行列和合并依据，不能只写“通过”。
片段按 `(keyRow, column)` 检查源顺序：普通格的 `keyRow` 为所在行，跨行合并格可在 merge 上声明零基 `readAtRow`（仅限 `[row, row + rowSpan - 1]`，默认起始行），格内片段和普通格仍须单调递增。

用 `server/paper-import/ocrVisualTableReclassification.mjs` 的
`buildOcrVisualTable({ declaration, confirmation, source, blockId })` 生成表格，
替换该 Reading 组原 figure；`source` 取 evidence 中该 `regionId` 的完整封存区域
（旧图片若做过顶边裁切，不沿用裁切边界），`blockId` 可保留原块 ID。
该 visual 保留原 `visualId`，把 `disposition` 设为 `semantic_table`、
`targetId` 设为表格 `blockId`、`region` 设为封存区域；从工作 `media` 移除旧图片。
其余 visual、组归属和相邻锚点必须原样保留。声明随新 Candidate 的
Materialization digest 封存，旧 revision 不变。修改后运行既有
`fast-import.mjs finish <paperId> --feedback-fix <issueId> --redo-from spelling`；
若已进入该事务，继续 `finish` 即可。完成 Screen/PDF 检查后，使用既有
`submit --resolves <issueId>` 送新 revision 给 Owner 审阅。

已发布的卷用 `repair-from-walk.mjs` 改，走查项的规则号写 `V1.table-image`，`detail` 写
`mediaId`、中文 `reason`、`rows`（每格是文字，或 `[{ text, marks }]`），按需写 `merges`、`columnWidths`。
图里的文字导题时没有逐字校对，所以这条返修会先把该区域的确认稿改成表格的文字（每个 OCR 词仍归在原区域），
再由命令生成上面的声明。确认稿和 OCR 都没读到的字要写进 `added`，不属于表格的字（水印、误读）写进 `dropped`，
只有 OCR 读到、对过原页是误读的写进 `misread`，对不上就拒收；清单都留在 `basis` 里。标点、小数点和符号也算字。
封存的 OCR evidence 和 Agent receipt 不变。带框的文字按单列表格录；框里的文字和后面正文连成一篇的，
改写 `paragraphs`（确认稿的每一行，一字不差）和 `summaries`（每段一句中文大意），图框归为 furniture，各行成为正文段落。
要再改新表格里的字，等这一版上传后另跑一轮；不支持 `readAtRow` 的合并格。
改表格会换整份确认稿的摘要。答案册「配图不是范文」的判断和 v2 选项图标注，只在各自看过的那部分（答案册、选项图所在页）
确认稿内容不变时才跟着换绑，变了就拒收，要重新确认；v1 选项图标注照旧直接换绑，由服务端重验。补行、错排行也按这条走。

原卷的表格被存成了几段正文的，规则号写 `V3.table-text`，`detail` 写 `blockIds`（同一页上连着的整段）、中文 `reason`、`rows`，
按需写 `merges`、`columnWidths`。只收阅读题。封存的识别稿、确认稿和回执都不变：材料里写明表格由确认稿的哪几行、每格取哪一段字组成，
服务端照确认稿重算一遍来核对：字一个不多、一个不少，一格只能在空白或中文处断开；每一列在整张表里是一条竖带，按每个词的识别框核对左右，合并格的上下也核对；
折行的字归上一行还是下一行，机器分不出来，要对着原页截图看；
原来的段落不许再留在正文里。行里折行的格子从下一行接着取，原卷真换行才在格里写 `\n`；行末连字符和中文折行照合段的规则直接接上。
讲评、大意以外的记录指着这几段，或讲评引用的话（夹在中文里的也算）跨了两格，就拒收。这几行的 OCR 认错更正退出更正报告，
原样留在返修收据里；改过原卷印错的字则拒收，因为那条说明要给人看。
以前在这几行里改过的字，整处落在一格里的跟着进那一格，跨格的拒收。确认稿把表格竖线录成「|」的，命令自动写进声明的 `rules`：
只认前后都有空白、左右两边是同一行两个格子的「|」，它不进表格。第 2、3 版确认稿都收，服务端都重算核对。
有错字先另跑一轮改字，不和改表格同一轮。

换成表格后大字版按默认页数排不下的（BUB-138：全卷最多 13 页、无听力最多 11 页），先不带参数跑一次，确认是排不下，
再加 `--large-complete-page-limit 13`、`--large-no-listening-page-limit 11` 重跑。命令仍先按默认页数排，排不下才用放宽的上限，
多出的页数和依据写进收据的 `extraPages`；再多要另问 Owner。

答案里一个词中间印多了空格（`has fuel(l) ed`），Owner 点头后和这一轮别的改动一起改：规则号写 `A2.reviewed-answer-space`，
`detail` 写 `questionNo`、`officialAnswer`、`suggested`、`ownerRef`、`ownerAt`。只能去空格，一个字母也不能变；讲评里的答案、
补全原文和引文自动跟着改，说明文字里还写着旧答案就停下。

听力段原录音读两遍、片段只剩第二遍的（18 份卷，BUB-674），规则号写 `L4.first-reading-cut-off`，`detail` 写 `segmentId`、`startSeconds`
（对照录音定的新起点：在安静处，在「Text 6」之后，离第一个识别词不超过 1.5 秒），有听力讲评的加 `sentencesZh`（`{ "listening-text-6:1": "这一句的译文" }`，
编号按返修后的分句）。命令用卷里封存的识别稿离线重放切分规则，不重新识别；终点和别的段不动（老切点比新规则宽出 1 秒以上的，收到 1 秒），
逐句时间按两遍重算。能和听力原文的改动同一轮做，不能和 `L1`–`L3` 同一轮。同卷别的段也漏了一遍却没写的、起点落在第一遍中间的、译文没逐句写全的都拒收。
识别稿看不出前面还有一遍的，或原来是对照录音听审的，也拒收，要重新导听力。

听力有一段没有播放范围（网页上那几题旁边没有耳机），或能放但旧识别稿太差、排不出逐句时间的（BUB-682）、起止点切在人声上的（BUB-731），规则号写 `L5.no-playback`，`detail` 写
`segmentId`、`readings`（逐遍的 `[起点, 终点]`，都在安静处、不含题号）、`recognition`（绝对路径，Whisper large-v3 正好从第一遍起点听到最后一遍终点的记录，
字段同下一段）和 `sentencesZh`（逐句写全，要能拼回整段译文）。别的段逐字节不变；带 v2 切分规则记录的卷，规则记录会用新识别稿重放一遍，别的段只可能收到规则允许的宽度，回执 `recutClips` 列出动过的段。
这种卷 `readings` 的首尾不能比规则自己切出的范围窄；旧规则把两遍记成两个区间的，重放后照现行规则记成一个，播放起止点不变。
别的段旧切点落在人声上、又比规则切点窄的，重放时放宽到规则切点，最多 1.5 秒；超过、压到邻段，或那一段 Owner 听过，都停。
有一遍的首词、末词和原文对不上，补不出逐句时间，或那一段 Owner 听过，都停。不能和 `L1`–`L4` 同一轮。
原文有一句两遍录音里都没念的，会停在「逐句时间补不出」：`detail` 加 `notSpoken`（`{ "照抄这一句": "两遍各听到什么" }`），先补播放范围，下一步用 `repair-listening-transcript.mjs` 删掉这一句；回执 `notSpoken` 列着还没删的，没删完 `repair.mjs` 的软发布会停；`review.mjs`、`fast-import.mjs` 的软发布不查这个，删完之前不许用，卷交给别的线程发时也要告诉它。有一遍对得上就拒收。
新卷有一段没有播放范围就不能送审：补出来，或在 `fast/done-decisions.json` 的 `noPlayback` 写 `segmentId`、`questionNumbers` 和 `reason`，完工单照样写出来。改已上线的卷不拦。

听力里有几段的切点是 Owner 听着定的（那几段引用 `owner-listening-*.json`，或引用的笔记里写着 Owner），别的段要改起点时，照旧写 `L1`、`L2` 规则号，
`detail` 加两项（BUB-682）：`startSeconds`（对照录音定的新起点，在安静处，后面第一个词是正文）和 `recognition`
（绝对路径，本机 Whisper 把新起点到原止点这一段重新识别一遍的记录：`engine`、`language`、`audioSha256`、`startSeconds`、`endSeconds`、`result.segments`，带逐词时间）。
没点名的段和旧证据逐字节不变，重切的段理由写「重新识别，没有人听过」。点名的段是 Owner 听过的就停，要先问他；逐句时间补不出也停。
一段有没有人听过，看它引用的是不是听核记录，不看整份的 `method`。笔记只是提到 Owner 的也先停，停单会写明，看过笔记再定；
笔记是合法 JSON，`claimsOwnerListened`、`claimsOwnerApprovedCuts` 两个字段都有、每次出现都是 `false` 的，不算 Owner 听过（BUB-731）。文件名带 owner 的照旧算听过。
带 v2 切分规则记录，或别的段带着识别稿首末词依据的卷，服务端不收这样混着写，命令会停下说明，还不能这样重切。

返修改了听力原文或切点的段，要重新对录音才能送审（BUB-687）；没碰过的段不要求，旧卷没有记录也照样能返修别处。
`repair-from-walk.mjs` 和 `repair-listening-transcript.mjs` 改完会自己对，对不上就停，按停单改原文，或在停单写明的
`recording-check-reasons.json` 写中文理由后重跑。已经用 `listening-recording-check.mjs <卷目录> --work <目录>` 对好的，
用 `--recording-check <记录文件>` 带进去，就不用重听。记录随卷封存在 `listening-recording-check-v1.json`，只有审核账号读得到。

听力原文末尾错接了后面的答案解析（黄冈 2026-03 第 10 段），规则号写 `O2.transcript-tail`，`detail` 写 `segmentId`、
`keepEnd`（录音最后几个词）、`translationKeepEnd`（译文保留到哪里）和中文 `reason`。先听录音、对原页。要删的每一行必须就是确认稿里
紧接着的那几行，对不上就拒收；讲评里的原文、译文和分句跟着截断，切好的录音不动。

听力题干里留着播放提示、短文开头错接了考试说明的末尾（2022 新高考 I 卷第 1–5 题、常州 2026-01 完形），规则号写 `O4.stray-text`，
`detail` 写 `jsonPointer`、`edge`（`start` 或 `end`）、`remove`（要删的原字）和中文 `reason`。只删纯中文，带英文的拒收；短文只能删正文第一段开头，
独占一段的整段去掉；写作题的中文是题目，拒收。讲评引用了这一段或已接过段的也拒收。

听力原文首尾混进考试指令、「（第 2 题为推断题）」「◆ 词注」「【原文】」，或参考范文首尾混进评分说明、答案解析，规则号写
`O3.spliced-text`，`detail` 写 `jsonPointer`（`/listening/transcript/N/text` 或 `/groups/N/writingTask/officialModelAnswer`）、
`edge`（`start` 截开头，`end` 截末尾）、`keep`（留下部分的头几个词或末几个词，全文只能有一处）和中文 `reason`；有听力讲评的加
`translationKeep`（译文留下部分的头几个字或末几个字，译文不用改也要写）。听力段中整个带中文的括注用 `edge: "inside"`、
`note`、`translationNote`；页眉图案被识别成字、换页时夹进对话的（巴蜀 2026-10「Lee ee ee」），也这样写，
`note` 必须独占一行，并且在确认稿里至少三页都是页首第一行，其中一页紧接着的就是对话的下一行。范文算答案，要写 `ownerRef`（Owner 批准）；协调定的写 `coordinatorRef`，不要记成 Owner 批准。
同一段两头都要截就写两条。要删的行必须和确认稿逐行相同、紧挨着留下的那一行；多删一行正文、少删一行杂字都拒收，
范文里英文行只有排在「听力原文」「答案」这类标题之后、又在听力原文或短文里印过的才删。讲评的原文、译文、分句和听力更正跟着移动，对不上就停。
段中的停顿、播报括注（「（停10秒）」「（播报结束22:29）」）和词注记号（①、◆）也用 `edge: "inside"`；译文里没有这个括注的，`translationNote` 写 `null`。
同一个记号在一段里不止一处时，用 `near`（译文用 `translationNear`）写出含它的一小段原字来定位。
每段开头印着自己的题号的（天域 2026-m4「1. W: Hey…」，BUB-730），用 `edge: "start"`，`keep` 从题号后面第一个字母写起；只删等于本段序号的那个数，
别的数当台词，拒收。我们自己加的「【由录音转写，非官方；未逐词听核】」（2020 全国Ⅱ、Ⅲ 第 1 段）也这样删，它不在确认稿里，所以只认这一句原话、独占首行。
同一段有几处的，先删行内括注，再截末尾，最后删记号（截掉末尾的「①本句中…」以后，正文里的 ① 才只剩一处）。
听力原文由服务器照确认稿重放的卷（源稿带 `listeningSourceDecision`，2026-12-27，BUB-675）写法一样，做法不同：源稿原样留着作证据，
返修在 `spelling-review-v1.json` 里记一条 `not_recorded` 更正，学生看到的原文、讲评和分句去掉这些字。只删得掉整行的中文说明、词注、
连读说明，行内的停顿、播报括注、词注记号，和段首自己的题号；句子里的词义括注（「flyers（传单）」）和任何英文句子都拒收。这样的卷 `O2` 仍拒收，改用 `O3`。
带 `not_recorded` 的卷软发布以后，旧代码读不了：要回滚网站，先回滚这些卷，再回滚代码。

一道写作题的参考范文放成了另一道写作题那篇（柯桥 2026-05），规则号写 `O5.misplaced-essay`，`detail` 写 `jsonPointer`、原卷范文在确认稿里的
首行和末行（`firstItemId`、`lastItemId`）、中文 `reason` 和 `ownerRef` 或 `coordinatorRef`。确认稿这几行必须和 `source-references-v1.json` 登记的范文一致；不是放重的拒收。

答案册印了参考范文、旧卷却没收或只收了一部分的（BUB-693），规则号写 `O6.recapture-essays`，`detail` 写 `declarations`（逐条：`itemId`、`role`、
`taskType`、中文 `reason`，写法和导题的 `source-reference-roles.json` 一样，要对过原页）、`reason`，和 `ownerRef` 或 `coordinatorRef`。命令用封存的识别文字重放参考范文这一步：
照原样重放必须和封存的一致，补完还有写作内容没归处的也拒收。已有的范文更正跟着原来的段落走。`sourceKept: true` 只补 `source-references-v1.json`、源稿不动，
只给源稿一动就会让旧合段重审不过的卷用。补了范文常会加页，和改字的条目分两轮：先补范文和合段，再改字。
收多了的也走这条（BUB-597）：答案册把同一篇印了两遍、两遍都收了的，把重复那遍的行声明成 `commentary`，再加 `duplicates: true`，只许少掉重复的那篇；
页面标记被认进范文末尾的（南开 2026-01「…the cold air. LAI English」），写 `tails: [{ paragraphId, remove }]`，源稿存的范文必须正好不带这几个字，否则拒收；只去标记时可以不写 `declarations`。

校对写错了行、OCR 其实读对的，规则号写 `O1.line-overwritten`，`detail` 写 `lines: [{ itemId, before, after }]`（整行的字）和中文 `reason`，改后必须就是 OCR 读到的字。
只是一个词被校对改错的（2021 全国乙短文改错，原卷印 more thinking，存成 more thing），加 `misread: true`：别的字一个不能差。短文改错正文不进文字复核，只有这条能改它（BUB-597）。

一行正文存到了别处的（BUB-693），规则号写 `O7.misplaced-line`，`detail` 写
`blockId`（挪的那段）、`afterBlockId`（放到它后面）和中文 `reason`。原页上两段要在同一印刷行才收；确认稿的次序、段意、复核记录一起跟着动。
讲评提到这一篇、已在合段复核里的，交人工。挪好后要接成一段的，再用 `S1`、`S2`。

篇名或小标题漏标成正文，或篇名标成了小标题的（BUB-640），规则号写 `S9.heading-role`，`detail` 写 `groupId`、`text`（整行原文，和封存的源稿一样）、
`role`（`title` 或 `subtitle`）和中文 `reason`（对过原卷第几页、怎么印的）。只改这一行的角色，文字不动；这一行的段意跟着去掉。篇名只能是一篇的第一段，
一篇一个。只收阅读和七选五：别的题型的段落角色到不了成品，标了也显示不出来；已接过段的拒收。

原卷本来就是图、但截图里带着别的公众号标记或裁掉了边的，规则号写 `V2.clean-picture`，`detail` 写 `mediaId`、
中文 `reason`，加 `region`（重截范围，占整页的比例）或 `eraseMark: true`。重截要包住原图（每边最多让出一条边，总共不超过宽、高的 5%；让出更多时，让出的地方在原卷页上必须全白（红绿蓝都在 246 以上，扫描噪点的下限），浅色底也算墨迹，命令自己查像素），多带进来、
去掉的 OCR 字写进 `added`、`dropped`；标记由命令在封存 OCR 里自己找，只盖那几个字，找不到就拒收。命令从封存的原卷 PDF
按该页扫描图自己的分辨率（矢量页 300，上限 600 ppi）重截一张作 `displayVariant`（`generator: "page-crop"`），原截图留作证据；
已有人工核对过的重画版的图不再重截。只想变清楚的，`region` 照抄这张图原来的范围。
盖标记是「禁止擦水印」的例外：Owner 2026-12-23 批准了泉州 2025-09、九五 2026-10、县域 2025-12、嵊州 2025-12 v2 各一张图；
别的图要盖，先给 Owner 看前后对照，点头了再用 `eraseMark`。
用 `eraseMark` 必须在 `ownerRef` 写明 Owner 点头的依据，没有就拒收。
Owner 看过前后对照、同意用的重画图，也走这条规则：`detail` 写 `mediaId`、中文 `reason`、`ownerRef` 和
`redrawn: { file, sha256 }`（本机 PNG 的绝对路径，和 Owner 看过的那份的哈希，写成 `sha256:` 加 64 位十六进制）。命令原样放进 `displayVariant`（`generator: "codex-cli"`，
指由工具重画），原截图留作证据；文件对不上、长宽比差 2% 以上、比原图小或超过 5 MB 就拒收；图已经重截过（再截也一样；导题照原框自动重截的不算），或讲评按位置指着图里的字，也交人工。
重画图照放宽后的范围画的，加 `region`，多带进来、去掉的 OCR 字同样写进 `added`、`dropped`，形状按新范围比。图里的字要先逐个对过原页。

题图只有两条路（Owner 2026-12-24）：能原生做的（表格、日历、流程图）原生做，做不了的变高清；从原卷重截不算处理完。原生做的规则号写 `V3.figure-block`，
`detail` 写 `mediaId`、中文 `reason`、`block`（图形块，或它的 JSON 绝对路径；格式见 `docs/architecture/figure-block.md`）和 `textChecked: true`
（每个字、数字和深浅都对着原页逐个核过）。原截图留作证据。题目要看图作答的，加
`evidence: [{ questionId, answer: [部件], wrong: { A: [部件] } }]`，讲评的依据就连到图上的部件；讲评的话不动，译文高亮保留。
只收正文里的图；选项图、讲评已按位置指着图里字的，交人工。重画一次不能丢掉讲评指着的部件。这张图以前重截放宽过、形状和封存原图不同的，加 `padRecut: true`，工具给重截图的下边或右边补白，画面一个像素不动，最多加宽或加高 10%。
再写一次 `evidence` 时，没写到的错项保留原来的标记。换图后把 `signals/figure-decisions.json` 里这张图的 `method`（`figure-block`）和 `figureBlockDigest` 一起改，不然完工单对不上；用了 `padRecut` 的，`shownSha256` 也改成 materialization 里新的 `displayVariant.sha256`。

普通文章里画着线、却没有一题考它的，多半是出卷时从网页带来的链接，不属于任何题型规范（Owner 2026-12-24），规则号写 `M1.stray-underline`，
`detail` 写 `itemId`（确认稿里的行）、`text`（画线的原文，一字不差）和中文 `reason`。只去掉画线，字和加粗不动。题目考的画线拒收；
阅读 A 这类网页、通知里的链接，续写给定的画线词，答案和解析里的画线，也都保留，写了会拒收。
只有一种例外：通知里的小标签（如「Open:」）只有一处画了线，同一篇里另外至少两处同样的标签都没画，那是原卷误画，照样去掉（2025 八省联考，Owner 2026-12-29）。

原页是粗体、卷面上没加粗的，规则号写 `M2.missing-bold`，`detail` 写 `itemId`、`text`（原页加粗的字，一字不差）和中文 `reason`，要对过原页。
只收阅读、七选五正文里单独成段的一行；已有标记的、标题（本来就是粗体）拒收。同样的字在一行里不止一处时，加 `occurrence` 写明第几处（BUB-787）。
题目问的词句没画线、或只加了粗的，规则号写 `M3.missing-underline`，`detail` 写法相同：猜词一律只画线、不加粗（Owner 2026-12-29）。
文章里能补线，题干里只能把加粗换成画线或给引用的词补线；没有题问的词，和表格、带空位或跨几行识别的段落，拒收交人工。原页没印出线、题干却写明 underlined 的，按题干引用的词补，`reason` 写清楚。
原页不是粗体、我们多加了粗的，规则号写 `M4.added-bold`，只去掉单独加粗的一处；文章里题目问的词要用 M3 换成画线，不能只去粗。

原卷自己印错了字、要补词、删词或换几个词的，用 `X1.reviewed-text-edit`，`detail` 除 `context`、`edits`、中文 `reason` 外写
`ownerRef`（Owner 批准这一处的依据）。既不是标点也不是单词拼写的，记成 `owner_edit`；空位、括号、答案和范文不收，听力原文有依据才收。
只有两种括号能改，都不用 `ownerRef`。一种是写作题落款整行就是一个人名，识别时名字后多出一个右括号（原卷 Li Hua，存成 `Li Hua)`），`before` 写 `Hua)`、`after` 写 `Hua`。
另一种是阅读正文段首那一截或写作材料里，一句话中间孤零零多出来的右括号：两边都是空格，前面整段没有等它的左括号
（「the same corner ） — the one」），`before` 写 `corner ）`、`after` 写 `corner`（BUB-767）。题号标签、空位和有配对的照旧拒收；左括号开在上一段的，程序看不到，写之前自己看原卷。
英文词后面的中文注释印错了，可以带着括号整个写：`venue（宴会）` 改 `venue（场地）`，英文和括号不能动，要 `ownerRef`；`(wo) man’s` 这类词头括号后的空格也收（BUB-597）。
整行没有英文的中文（「（2）询求建议。」）平时不在文字复核里，`jsonPointer` 写明这一行才会加进去，要 `ownerRef`。
同一处以前已经改过、要换个改法的，加 `replaces: true`：`before` 写原卷的字，要把旧更正整个包住（`mirror—We` 改 `mirror – we`）；听力原文不收，用 `withdraw`。
听力原文改了断句，一句变两句或两句并一句的，`detail` 加 `sentencesZh`：`{ "listening-text-9:3": "这一句的译文" }`，编号按改后的顺序；
拆开的每一句都要写，没拆没并的不许写，只并句的写 `{}` 就照原来的接起来。译文只能拆、并原来的字，断句的标点可以改；整段译文跟着改（两份本来就写得不同的，整段不动）。改动尽量写小（`,` 改 `.`、`in` 改 `In` 分成两条），引文才跟得上。
这一段有句子缺逐句译文的，前后两句在整段译文里都对得上就自动补上；连着缺两句的停下，先补齐（BUB-750）。
听力原文以前按录音改过的一处其实印得对，用 `withdraw: true` 撤回：`context` 写学生现在看到的那几个词，`edits` 只写一条（`before` 是现在的字，`after` 是原卷印的），要 `ownerRef`。
印在词前、录音没念的英文括注，可以连括号带空格删掉：`before` 写 `(Instagram) famous`、`after` 写 `famous`，要 `ownerRef`。

卷面改了一处事实或名字，译文、讲评说明、段意、大意里跟着说错的中文，规则号写 `N1.reviewed-note`，可以和改字同一轮。
`detail` 写 `file`（`analysis-*.json`、`paragraph-summaries-v1.json` 或 `public-search-metadata-v1.json`）、`before`、`after`、
`places`（这句话在文件里一共几处，译文和引它的段落、标注各算一处，对不上就拒收）、中文 `reason`，和 `ownerRef` 或 `coordinatorRef`。
译文段落和标注的起止由命令跟着挪。讲评里引的卷面原文由 `X1` 自动带过去，写在这里会拒收。有一条改不成，整轮停下，不送半份。

语法填空的考点标签标错了，用 `K1.grammar-label`：`detail` 写题号 `q`、`from: { metadata, lecture }`（检索元数据和讲评里现在的标签，
没有讲评写 `null`）、改后标签 `to`、中文 `reason` 和 `ownerRef`。标签写全 `{ facetKey, role, route, features }`。两边一起改，任何一边现在的标签
对不上就都不动并报出来；讲评里有一句话和新标签矛盾的，加 `lectureReason: { before, after }`。只有检索元数据变的，PDF 原样沿用。
整份卷没有检索元数据的，用 `K2.search-metadata-missing`，`detail` 写 `authored`（整份人工写的元数据，过导题同一套校验）、`reason`、`ownerRef`。
第一次给这份卷补语法填空讲评的，同一份清单用 `lecture-redo.mjs merge --labels FILE` 带上，讲评和检索元数据一次发完；讲评里写的标签和清单不同，以清单为准并打印出来。

## Current isolated rehearsal agreement

The Owner's 2026-09-20 agreement is recorded in
`docs/cuts/full-import-rehearsal/plan.md`. In this local experimental candidate,
new `public-paper-v1` scanned imports use Agent proofreading, not intermediate
Owner OCR work. After genuine page-by-page source comparison and `push-ocr`, run
`review.mjs proofread-ocr <paperId> --revision <exact-revision> --input <review.json>`.
Input contains the existing evidence-bound `confirmation` and `correctionNotes`:
each note has `itemId`, `kind` (`ocr_repair`, `source_typo`, or `uncertain`),
`sourceText` (faithful PDF transcription) and `reason`. Every changed ordered
item needs a note. For OCR repairs/uncertainty, confirmed text must equal the
source transcription; only clear source typos permit a different final text.
Do not polish unidiomatic language, solve questions or silently change answers.
Run the returned exact `pull-ocr-confirmation` command; the server records the
real Agent identity and returns a source-bound correction report. No Owner
receipt is authored by the worker. Final Candidate approval stays Owner-only.

If a printed region has no OCR words, run `ocr-proofread.mjs evidence <paperId>
--work <work> --regions <requests.json>` against the existing v2 trace. The JSON is
an array of `{ "page": "official-answers-2-p04", "bbox": { "x": 170, "y": 610,
"width": 310, "height": 40 } }` in original 144 dpi page pixels; only page and bbox
fields are accepted, never text. The same Tesseract version runs `chi_sim+eng`,
PSM 6 by default at 3x scale on the immutable source raster. For a region
requiring single-line recognition, explicitly add `--region-psm 13` (or
`--region-psm 6` for the default); other values and use without `--regions`
are rejected. Original observations, word
numbers and draft references stay intact; words overlapping earlier observations
are discarded. New word numbers append to the worksheet. The trace's
`regionReobservations` ledger links each new observation to engine parameters,
source PDF/raster digests and retained raw TSV; trace words mark
`source: "region-reobserve"`. Canonical observations retain their existing closed
schema. Assign new word ranges only after comparing the source, then use the
unchanged compile, push-ocr, proofread-ocr and pull-ocr-confirmation gates to
produce fresh evidence and receipt bindings. Never hand-author observations.

After pulling that immutable receipt, author only the publishable correction entries and run
`review.mjs finalize-ocr-correction-report <paperId> --input <entries.json>`. Each entry has
`ocrItemId`, `before`, `after`, `sourceLocator: { documentId, page }`,
`materializationTarget: { jsonPointer }`, `reason`, and exactly one category:
`ocr_misrecognition`, `source_spelling_error`, or `source_layout_error`. The latter two require
positive source evidence; never infer a source error from a text delta and never include grammar,
style, or other editorial corrections. The v2 sidecar is outside Materialization, is included in
the Candidate bundle identity, binds the exact server-held OCR receipt/original source digest set,
and verifies `after` against current Materialization so later layout edits cannot impersonate the
historical OCR confirmation. Missing means no report exists; an empty `entries` array is a present,
bound report. Legacy `source_typo` receipts remain historical evidence and are not reclassified.

The CLI finalizer and server use the same historical-item binding check. For
`ocr_misrecognition`, `before` remains the exact historical OCR text. `after`
must equal the confirmed text, except for the proved projections below:
an exact `<source question number>. ` prefix may move out of a question's
`stem` into its number field; or one LF may separate two complete, consecutive
confirmed items represented by adjacent text runs in the same table cell.
Both projections require the target's source document/page to match the
historical item, and the table's next run must equal the next confirmed item.
These are not source errors. No general whitespace trimming, fuzzy text match,
receipt rewrite, or deletion of correction entries is permitted.

New `agent-ocr-correction-report-v3` reports additionally permit the versioned
`chinese-context-numbering-fullwidth-v1` projection: only the enclosing ASCII
parentheses of Chinese-context numbered entries become `（` / `）`. The CLI
finalizer records `standardizationProjection` with the exact receipt identity,
historical confirmed text, target JSON pointer and UTF-16 change ranges; CLI
and server recompute it from the receipt and source-backed target context using
the submission gate's language rules. English clauses, English quotations and
English sentences with Chinese word glosses remain excluded. The complete OCR
item must map to one text run; unprovable cross-run mappings fail closed.
Digits, spaces and all other characters remain exact. Historical `before` and
category remain unchanged, v2 reports retain their original rules, and the
compatible sidecar filename remains `agent-ocr-correction-report-v2.json`.
This is not a source error or a `source-text-review-v3` punctuation correction.

### Source-text preprocessing, without intermediate Owner approval

New raw-source workspaces carry `config.spellingReview: "source-text-review-v5"` (v3 before 2026-12-08).
Historical `spelling-only-v1` and `source-text-review-v2` records retain their exact replay rules.
For an Owner-requested correction of an existing paper, preserve its finalized
report/revision, set the working config to the current default (v5) and author a new complete review;
never relabel an old attestation as a new review. CLI names and the sidecar filename
remain compatible; `schemaVersion` identifies the applicable policy.
After faithful materialization and before answer checks, summaries and metadata:

1. Run `review.mjs prepare-spelling <paperId> --output <request.json>`.
2. The import agent reviews every supplied target in source/group context and
   completes the request's `report` object. This is a real spelling review, not
   a blanket generated pass. No implicit model invocation or Owner checklist.
3. Run `review.mjs finalize-spelling <paperId> --input <authored-report.json>`,
   then `review.mjs verify-spelling <paperId>` and continue the normal import
   through the complete Screen/PDF preview.

Correct unambiguous misspellings, obvious grammar errors and repeated ordinary
spaces between words using the existing source-text review. Apply obvious spelling and grammar
corrections in stems and options and list each in the report (Owner 2026-12-04 定,
[BUB-341](https://linear.app/bubububu/issue/BUB-341)). For changes to an effective
answer, follow the [Owner approval rule](../../AGENTS.md#product-and-import-boundaries). A real dictionary word can still be an evidenced typo in context.
There is no presumed deliberate-misspelling exemption for distractors. Record
categories `spelling`, `grammar`, `whitespace`, or `punctuation` with Chinese contextual reasons.
Use whole-word spelling edits, minimal whole-word/phrase grammar edits, and only
reduce internal runs of two or more ASCII spaces to one in `whitespace` edits.
The v3 `punctuation` category permits only context-confirmed English dash typography
(en dash with one ASCII space on each side), spacing between an exterior curly
double quote and an English word, and removal of ordinary spaces inside curly
double quotes. Keep closing quotes adjacent to punctuation, such as `In”?`.
Use nonempty exact original spans; preserve letters, digits, other punctuation,
meaning and answer identity. Do not normalize hyphens, numeric ranges, Chinese
punctuation or ambiguous quote/dash usage. Do not polish awkward English, substitute uncertain
word choices, spelling variants, unfamiliar names, or technical terms. Retain
raw authoritative answers and separately show any applied correction; answer
checks must compare against the evidence-backed corrected projection, not pretend
the corrected answer is byte-identical to the original source.
**Uncertainty is not a blocker:** preserve the doubtful word, mark `uncertain`
with a brief note, and finish importing. A target may also contain independent,
clear corrections. Send `nonBlockingDoubts` only with the final preview for the
Owner to glance at; never pause midway for these judgments. No doubts means no
extra Owner task. Approval/publication retain their existing separate boundary.
The successful `push` result includes `spellingReview` with the retained doubts
for this exact Candidate. Relay these with the preview in the working conversation;
do not create another website review page or require an extra approval. On
resume, `verify-spelling` reconstructs the handoff from the retained report.

### One final Owner report

Deliver one **校正报告与预处理完成表**, containing all selected product PDF links, the exact
Screen link, preprocessing statuses, applied corrections and retained doubts.
Do not make the Owner reconstruct the handoff from multiple progress messages.
Write all Owner-facing explanations in Chinese, including spelling notes,
correction reasons and evidence `checks.*.detail`; retain the exact English
source excerpts, identifiers and commands. Explain each retained observation's
meaning, category and reason for leaving it unchanged, rather than presenting
every observation as an error or an Owner confirmation task. Translating a
historical handoff is presentation-only: retain the original bound evidence and
spelling sidecar, and do not create a new Candidate or rerender PDFs for prose.
Generate it with `review.mjs preprocessing-report <paperId> --evidence <evidence.json>
--output <report.md>` after current Candidate/summary/metadata checks and preview QA.
The output is a local Markdown artifact, not another website or an approval gate.

Current four-product reports use `preprocessing-handoff-evidence-v4` with
`largeComplete`, `largeNoListening`, `economy8`, and `answerOnly`. The first
three retain their bound pagination policies; answerOnly has natural positive
page counts, not a fixed page target. Complete delivery requires content and
visual evidence for all four exact files. v4 also accepts HTTP Screen links
only on `127.0.0.1`, `::1`, or `localhost`, visibly labelled local-only; all
other hosts require HTTPS. Credentials, extra query parameters, fragments and
paper/revision mismatches remain invalid. A local link does not establish
remote Owner access or completed Screen QA. Do not relabel historical reports.
When v4 includes Screen, the report CLI reads authenticated status from the
configured Review API and resolves that revision's paper/source/Candidate
binding. Supply the existing Review origin and Agent credential; an unavailable
or mismatched revision fails closed. Reports without Screen remain offline.

For a source explicitly lacking listening by exam design, set the sealed
`config.json` field `listening: "absent-by-exam-design"` before building products.
Do not infer this declaration from absent audio. New PDF-product workspaces
require zero Canonical listening groups with this declaration, or exactly two
without it; disagreement fails closed. Preserve the existing Materialization
`not_supplied` source evidence. Freeze uses `paper-pdf-products-v3` at the stable
manifest path and exactly `largeNoListening`, `economy8`, `answerOnly` in that
order. Its explicit `economyPageLimit` follows the bound plan (8 by default).
Use `preprocessing-handoff-evidence-v5` for this three-product handoff; all three
files need the same exact-byte content/visual evidence and Screen revision
binding as v4. v1/v2 product manifests and v1–v4 reports retain their original
contracts. Historical analyzed packages without PDF-product commitments retain
their separate source contract. Raw-source and product workspaces check the
declaration; freezing new products always checks it.

New source-faithful directions and listening examples use Materialization v4
under the v62 authority. Its `sourcePresentation.instructions` has one
`{slotId, text, source}` for each of `reading.a`, `seven-choices`, `cloze`,
`grammar-fill`, and both listening slots when supplied. Preserve the source
directions, including the stated playback count; do not copy profile defaults.
`sourcePresentation.listeningExample` is `null` without listening, otherwise
`{state: "not_supplied", source}` after inspecting the question source, or
`{state: "provided", source, stem, options: [{label, text}], answer}` with A–C
options and the actual example answer. This is not a formal Question answer.
Screen and Print/PDF share this projection. Historical v1–v3 inputs keep their
old opening; do not silently relabel a stored Candidate or confirmation.
The default consumers are Screen v46 and Print/PDF v47. Earlier consumers can
still replay historical input, but cannot consume sourcePresentation-bearing
publications: they would otherwise discard the source example/directions.

OCR confirmation v3 adds explicit `semantic_table` and `content_media` visual
classifications. A table supplies rectangular `rows: [{header, cells}]`, each
cell containing confirmed `itemId`s, not rewritten text. An image supplies
`itemIds` for all OCR text inside its region and `afterItemId` for a surviving
preceding item; its immutable PDF region is cropped, never regenerated. An
explicit `afterItemId: null` in this closed v3 image shape instead denotes the
unique page-top boundary, only for a separate PDF `question_source`. Its text
items must start at index 0 (or be empty for an imageOnly crop), and no
unaccounted content may precede or sit beside the crop; confirmed furniture
above it is allowed. Missing or unknown string anchors never imply page top.
This capability selects OCR producer v29; confirmations without it retain
their existing producer version, bytes and image IDs. Answer figures still
require their exact same-page preceding text anchor. An
image may also follow the exact final confirmed item of a surviving semantic
table, meaning the boundary after that whole table; interior table cells and
items consumed by another image cannot anchor it. Every observation inside a
visual must be accounted for exactly once. Images and tables
retain the source-parser's question group and neighboring source anchors;
moving intact visuals between groups does not preserve their binding.
Images currently require a separate PDF question source; tables require separate question
and answer sources. Merged/nested tables and emphasized
cell text remain blocked rather than flattened silently. Answer-source tables
stay answer evidence: capture scoring references against those answer locators
in the existing source-references sidecar; never insert them into student groups.
明确的命题细目表头（题号／题型／分值／考查的主要内容及知识点／难度）结束写作参考
采集，其附录与续表保留在原件、OCR evidence 和 confirmation 中，并在 references review
记录排除原因；不把它们当作评分，也不据此把真实评分标为 `not_supplied`。
精确的两行客观答案网格（“题号”＋递增题号／“答案”＋逐题 A–G）同样只保留为源答案证据，
排除于写作参考并逐表记录。详解结束写作参考采集后，仅独立的完整评分总标题紧邻完整的任务
评分标题才可重新开启评分采集，复用原有范文；详解正文提到“评分”不构成重新开启的依据。
The v8 OCR producer receipt binds this new confirmation; preserve older output
and receipts before starting a new source-input revision, and rebind sidecars.

Evidence uses `schemaVersion: "preprocessing-handoff-evidence-v1"` and exact
`paperId`, `sourceDigest`, `candidateDigest`. `pdfs` is an array of
`{edition, path, sha256}` with editions `cover8`, `cover10`, `no-cover8`,
`no-cover10`. File paths resolve relative to the evidence JSON. `screen` contains
`url` and `revisionId`; never put credentials in the URL.
For the Owner-selected three-product line, use `preprocessing-handoff-evidence-v3`
with `economy8` (exactly 8 pages), `largeNoListening` (at most 10), and
`largeComplete` (at most 12). Complete delivery requires `pdfContent` and
`pdfVisual` PASS records listing every delivered PDF's distinct bytes, path and
SHA, as for v2 below. Report each selected font/line height explicitly, especially
the economy fallback. Preserve separate QA evidence matching the selected plan,
renderer and fresh revision to the protected PDF response; this Source/Candidate
report does not by itself establish that binding or Owner approval. Historical
v1/v2 reports and their edition meanings remain unchanged.
For an explicitly selected long paper, use `preprocessing-handoff-evidence-v2`
and editions `cover-long10`, `cover-long12`, `no-cover-long10`,
`no-cover-long12` instead. The 10/12 counts are ceilings, not exact counts;
report the real page count and do not pad. The four PDFs still require actual
visual/content QA: the entire application prompt, including numbered notices,
and the complete answer box must occupy one page. A diagnostic PDF that splits
the prompt across pages is not an accepted edition even if its last fragment
shares the answer-box page.
For a complete v2 four-PDF handoff, `pdfContent` and `pdfVisual` must both be
`pass` and list each distinct PDF's exact path and SHA among their retained
files. The generator checks these bindings and page ceilings; the Agent's
visual/content attestations still require real inspection and are not machine
proof of listening completeness or same-page layout.
The legacy v1 four-edition evidence is not reinterpreted or migrated.
Optional `checks` keys are `sourceExtraction`, `answerTranscription`,
`listeningPlayback`, `screenVisual`, `pdfContent`, `pdfVisual`, and `ocr`.
Each has `status` (`pass`, `not_performed`, `not_applicable`) and truthful `detail`.
`pass` additionally needs `checkedAt` and retained `files: [{path, sha256}]`.
The generator validates current bindings, evidence bytes and actual PDF page
counts; it labels source/visual checks as Agent attestations, not independently
proved semantics. Missing checks remain explicitly incomplete. Spelling,
summaries and metadata status comes from the validated current projection, never
from a claim that generic code was implemented. Do not silently carry old PDF,
Screen, answer-check or summary evidence across a changed Candidate.

The original source bytes and faithful Materialization remain unchanged.
`spelling-review-v1.json` records full target coverage, exact UTF-16 word ranges,
before/after, source locators, reasons and retained doubts. Candidate derivation
first verifies original source fidelity, then applies the bound spelling overlay;
Review, summaries and metadata consume the same corrected view. The report is
included in bundle/source identity and canonical evidence, including replay.
Changing it invalidates downstream digest-bound checks and sidecars. The earlier
OCR report still describes pre-overlay Materialization and must be finalized
against the resulting Candidate, rather than relabeling spelling as OCR repair.
Code verifies coverage, bindings and exact category-constrained edits; semantic
spelling/grammar judgment is an import-agent attestation, not something these checks prove.
`source-text-review-v4` is an explicit, opt-in extension of v3: only a complete
terminal run of ASCII spaces/tabs in a Question option may be removed. Its
`terminal_whitespace` correction records the actual native DOCX option paragraph
in `sourceParagraphLocator`, since the inherited target locator can refer to
the question stem. The validator checks the exact option path, original UTF-16
span, entire terminal run and Chinese reason. The Candidate/Review replayer also
opens the digest-bound original DOCX, checks the stated option paragraph exists
and is the sole matching option line after the inherited question-stem paragraph
(at most four paragraphs later); it rejects prose, a stem paragraph, a repeated
match or absent/mismatched DOCX. The Agent still confirms the source
meaning and explains the edit in Chinese. v3
reports remain v3 and cannot use this deletion. Preserve the old sidecar in
review history and rebuild Candidate-bound evidence under a new Review revision.
Missing review or stale/corrupt evidence is an agent-side technical repair, not
an Owner spelling-approval step. Historical workspaces without the policy remain
compatible; adding a report explicitly opts their current Candidate into the
overlay. Do not rewrite an existing finalized revision or claim it was reviewed.
`source-text-review-v5` (Owner 2026-12-08: 自动改，每处留原文和理由) extends v4 with
category `golden_typography`: straight double quotes, straight apostrophes and hyphens
used as dashes between English words become the golden-paper “ ” ‘ ’ and spaced en dash.
`shared/paper-qa/goldenTypography.mjs` proposes them and `text-review-parts.mjs auto`
writes them with the exact original span and a Chinese reason; finalize re-derives the
proposals from the original target and admits only an identical edit, so an Agent may
drop a proposal (measurements such as 5'6", code) but never alter one. Ambiguous marks
are not proposed and stay for paper QA (`paper-qa.json`) to report.

### 当前送审、网页发布（Owner 2026-12-04 定）

在本机准备和校对。Owner 一次授权该批送审，涵盖同批后续 revision。Agent 在授权范围内
提交 Candidate，Owner 在 [现行审卷页](https://eqbank.cc/?view=ops-review) 查看精确 revision
的 Screen 与 PDF、确认返修问题，按需点「仅向管理账号发布」或「发布到题库」（公开）。
OCR 准备和隔离预览可先在本地进行。Agent 只送审，发布由 Owner 在网页执行。
见 [根规则](../../AGENTS.md#goal-authorization)。（Owner 2026-12-04 定。）

页面直接调用 Owner 会话的 revision publish 接口，服务端核验同源、revision、bundle、
renderer、未解决问题和不可变文件，复用原子 publisher。相同目标的重读以现有回执为准；
失败或 UNKNOWN 先只读对账。历史 CLI promote 及默认关闭的 scoped publication
请求与兑换接口均已退役为操作入口，保留代码。旧 `/ops/` 是旧审卷页。
发布可见性有 `staff`、`public` 及数据模型保留的 `withdrawn`；当前没有下架入口。
（Owner 2026-12-04 定，[BUB-343](https://linear.app/bubububu/issue/BUB-343)。）

Deliver the direct exact-revision website Screen preview and OCR report in the
working conversation: source
location, original recognition, corrected text and reason; distinguish OCR
repairs from evidenced source spelling/layout errors. For long reports, give
a concise summary and attach the full details. A separate report portal is not
required. Keep current-version and historical OCR records distinct, and do not
claim a complete or clean report when evidence is missing. Existing login,
immutable Review records and Owner-only approval/publication gates remain;
changing the preview entrypoint does not approve or publish the paper.

Imports and their summary/metadata workers run locally, with one writer per paper.
Owner 在 Droid 明确发起的扫描 PDF＋听力导入使用 `importing-nck1-papers-droid`；云端会话从 Drive 收件时使用 `importing-papers-cloud`（按 `fast/next.json` 队列推进，Owner 2026-12-07；Owner 授权这张卷或这一批后，同一 skill 第 5 节接着送生产、软发布、走查，Owner 2026-12-10）；已有卷按本合同从实际状态恢复。
生产送审、批次修订和 Owner 网页发布见[当前规则](#当前送审网页发布owner-2026-12-04-定)。
Before any Review network access, bind the exact authorized API origin in the
local `.amp/import-review-origin` file (one HTTP(S) origin, no credentials).
Dedicated import-profile Orbs refuse Review access without this disk binding;
any bound workspace refuses an environment origin that differs, before sending
a request. For isolated rehearsal, bind only the verified local API origin,
never infer the binding from inherited environment variables or replace it to
make a mismatch pass. Production binding requires a production-scoped Goal.
Do not wrap credential overrides in `bash -l`: login startup can replace them.
Use a non-login process and fail-fast command chaining. Review rejects redirects.
This guards accidental target changes; it does not grant authorization or stop
a local writer from deliberately changing the binding. Source-intake and direct
HTTP tools are separate surfaces and remain subject to the same Goal boundary.

External analyzed-package audio is checked by the Agent. Owner gives ordinary
Screen/PDF approval without playing the entire MP3 (Owner 2026-12-04 定). New approvals persist `external-listening-owner-review-v2` with
`reviewMethod: owner_screen_pdf_approval`, exact counts/audio identity, actor, and time; there is no
separate playback/cohesion/safety checklist. Historical v1 receipts remain valid and exact. Raw-source
Listening evidence and quick-check gates are unchanged.

For this rehearsal use `source-intake.mjs continue <submissionId> --signal-only`
and the signal-only staging path, never ASR. Historical ASR/Owner-OCR instructions
below describe the retained legacy paths, not a requirement to run them here.
Finish all summaries and compact search metadata and deliver the real playable
Paper, original PDF comparison and correction report before Owner review.
These local changes have not been deployed or activated in the live controller.

> 新 raw-source 导入的当前主合同是 `public-paper-v1`。本分支已接线完整源卷和逐段摘要，
> AI OCR/提取校对和源答案抄录检查仍是硬门禁。结构化检索 metadata 是软项，缺失时只标注，
> CLI 对不合格的 metadata 发出告警并剔除，送审照常。无 profile 的历史工作区和
> external `analyzed_package` 继续原九份分析合同，恢复时不得迁移身份。

新卷由 Owner 发起，按本机 off-ledger 文件流程初始化。临时修复导题工具按
[根交付规则](../../AGENTS.md#ship-to-main)执行，包括适用的保护路径审批和审查。
（Owner 2026-12-04 定。）

正式私有文件存储及网站年月／产品访问已有本地候选，尚未部署；私有R2未配置，
本地源副本仍保留。按[四产品存储合同](../product/paper-pdf-products-v1.md)执行，
不把普通导题授权当成生产配置、R2 写入或部署授权。
恢复已有卷时按实际状态选择入口。台账 submission 先运行只读
`node scripts/import-pipeline/source-intake.mjs status <submissionId>`，无需 paperId。
已有 off-ledger 卷或 handoff 后运行 `review.mjs preflight <paperId>`，
再从返回的唯一状态恢复。

所有新 NCK1 卷默认走统一入口，不再先判断格式①/②/③。`init` 为新 raw source 写入
`config.importProfile: "public-paper-v1"`；listening supplement hydration、历史工作区和
analyzed package 保留已有 config/profile：

- 数据产品要求：`docs/product/nck1-paper-standard.md`（导题过程中不改；owner 拍板修订后以新文本为准）；可执行结构按规范总入口的适用机器绑定。
- 统一入口：先运行 `node scripts/import-pipeline/universal-nck1.mjs preflight`。`materialize`
  从不可变源生成 `nck1-source-materialization-v1`，完整保存题面、源答案、题号映射、
  source locators、表格与媒体。源冲突、缺答案或视觉待审仍失败关闭，摘要不能补题或改答案。
  材料确认后运行 `review.mjs prepare-summaries`；请求在摘要不存在时即可生成，内含精确
  paper/source/candidate IDs、输出 schema、版本化 prompt、全部目标 group、权威答案及每个
  paragraph ID/content。生成后用 `verify-summaries` 检查绑定、严格 schema 和完整且唯一覆盖。
  `review.mjs push` 上传原始 bytes、summary sidecar 和 digest 进入不可变 Review revision。
  Owner 从现行审卷页发布。摘要是
  AI-derived 辅助信息，不是源权威、教学解析或语义准确性认证。

### 当前公共卷增量与消费者

新卷在进入 Review revision 前还必须完成 compact search metadata 与既有自动事实门禁。
metadata sidecar 已贯穿不可变 revision、Review store、promotion、发布存储和公共检索消费；
写作相似题 UI 仍未实现。具体字段、生产者/消费者和阶段见计划。核心边界如下：

- 每套新导卷的讲评写好、复核并装回后才送生产，线上只出一版；模拟卷一位复核，真题双审，听力讲解一律两位
  （Owner 2026-12-23，BUB-625；此前先发无讲评版再补一版）。`fast-import.mjs lecture` 装回，`submit`
  按本卷实际题组逐组核对，缺一组就停；短文改错没有讲评合同，单列不算缺。讲评装回后用 `fast-import.mjs cards` 写阅读小卡
  （BUB-694）：不进 Candidate、不挡送审，软发布后走自己的接口上传，缺了由完工单列出。投影仍是五类 sidecar，
  有听力的卷另有听力讲评。已上线卷改讲评见
  [讲评双审](https://github.com/Buqisir/english-question-bank/blob/main/docs/agents/cloud-lecture-review.md)。
  有讲评的新批准用 `layout_and_analysis`，仅版式沿用 `layout_only`。Print HTML 仍是 PDF
  内部步骤。答案等源事实由前置门禁检查。（Owner 2026-12-04 定。）
  已送审无讲评 revision 继续有效，旧批准不升格；讲评不进入三款题卷或 answerOnly。
- OCR/提取、proofreading、source-answer transcription check 及自动 source/schema/coverage/
  answer validation 仍由既有程序/AI 导入路径完成。缺失或冲突来源通过既有 Materialization
  issues、source-answer checks 和 validation gates 失败关闭，不得塞进 layout review，也不新增
  factual-exception schema/receipt/workflow。源答案 variants 保持既有权威文本，不另造 alternative
  schema；其 provenance 与平台人工 review 分离。
- 摘要继续逐正文段落生产；另存多值 `topicLabels`，每个值都是受控 taxonomy 的 canonical
  label，publisher 按表解析为 `theme/themeGroup/subtopic`（一级仅人与自我/人与社会/人与自然），
  并写入真实 genre（记叙/说明/议论/应用/新闻）。genre 不是题型。
  题型检索字段严格复用 `similar-question-dimensions.md` 和现有 schema 的 reading
  family/subtype/detailScope/technique + 程序 A–D 篇位、七选五 position/role/primary mechanism、
  完形 pos/signatureFacet、语法 hint/source facts + facet/role/route/features 与程序答案形式、
  应用文 form/function/theme、续写最小 situation/conflict/relationships。
- 公共路径不把受控的多值 `topicLabels` 当作“额外标签”禁止。仍禁止产生新 difficulty/CEFR、
  翻译、教学 prose、证据 coordinate spans、Embedding/Jev、范文或虚构续写结局。不得把段落
  摘要复制成长 emotion/event 表；写作相似题 UI 的缺口必须如实报告。
- `wordCount` 由程序统计指定正文 paragraph IDs 中匹配 `[A-Za-z]+(?:['’-][A-Za-z]+)*` 的
  英文 lexical tokens（缩写或连字符形式各计一个），
  排除题号/空号、提示词、选项、chrome、答案和范文；`paragraphCount` 只数合格正文结构 ID；
  `questionCount` 数该组 question IDs；写作是 `questionCount: 0`、`taskCount: 1`。保存算法版本和 scope IDs。
  所有归属使用结构 ID，不使用高亮坐标。语法 `contextParagraphIds` 被 sidecar 保留和校验；
  当前不宣称 standalone renderer 已消费它。
- 语法单空练习提供所在完整段；确有跨段依赖时只加入最小、按源顺序且有据的上下文，不能
  盲取上一段。分值由程序按 §1 现行 NCK1 标准派生，源写作字数/格式/段首约束原样保留。
- revision 必须绑定 source/candidate/summary/metadata/validation/render digests。发布按
  [Owner 网页流程](#当前送审网页发布owner-2026-12-04-定)执行，旧 reviewed 资产保持原绑定。
  （Owner 2026-12-04 定。）

```bash
node scripts/import-pipeline/review.mjs prepare-summaries <paperId> --output /abs/summary-request.json
# 本机 Agent 只读取上述摘要请求（Owner 2026-12-04 定）
node scripts/import-pipeline/review.mjs verify-summaries <paperId>
node scripts/import-pipeline/review.mjs prepare-search-metadata <paperId> --output /abs/metadata-request.json
# 本机 Agent 只读取 metadata request（Owner 2026-12-04 定）
node scripts/import-pipeline/review.mjs finalize-search-metadata <paperId> --input /abs/authored-metadata.json
node scripts/import-pipeline/review.mjs verify-search-metadata <paperId>
```

每套新导真题按[本节讲评规则](#当前公共卷增量与消费者)完成讲评和双审处置。
完整 NCK1 真题运行以下讲评校验，通过后在批次授权内送审。已送审的无讲评历史
revision 保持原绑定。（Owner 2026-12-04 定。）

```bash
node scripts/import-pipeline/review.mjs verify-analyses <paperId> --with-teaching-analyses
node scripts/import-pipeline/review.mjs push <paperId>
```

摘要只覆盖 prose body paragraphs（含 continuation 的来源叙事正文及结构化列中的阅读正文）；
不覆盖标题、选项、说明、听力稿、表格/媒体或续写给定段首。七选五/完形/语法填空可用
权威答案理解补全语篇，但不得修改公开源。通常一至两句中文；不得添加教学策略、逐题解释、
高亮、Embedding、taxonomy 外标签，或虚构性别、动机、因果和后续情节。
同一摘要 worker 顺手给每组写 6–8 个中文关键词，并给应用文写一句中文大意（写谁、给谁、为什么写），
`fast-import` 合并时逐条检查后写入 `public-search-metadata-v1` 组上的可选字段 `keywords`、`gist`；
不合格停单退回该 worker，不静默丢弃。关键词只作解释标签和检索辅助，不参与相似度计算；
没有这两个字段的旧卷照常有效（Owner 2026-12-07 定，要求见 `prompts/group-keywords-v1.md`）。
大意和检索 metadata 定稿后，两个互不相干的小模型 worker 只读每组的画像文本（大意 + 话题 + 体裁，不给英文原文、题目和答案），
各写 8 条中文「可能的搜法」和 1–2 条小写英文关键词（BUB-382，要求见 `prompts/group-search-phrases-v1.md`，请求
`fast/search-phrases-request.json`，产出 `fast/search-phrases-authored-1.json`、`-2.json`，检查 `scripts/search-phrases/check-authored.mjs`，
各退改一次）。覆盖四类篇章和读后续写，应用文暂不写。清理只去掉重复、题型词和年份，两次取并集（最多 16 条中文、2 条英文）；
清理后不足 4 条的组不收。它不进 `public-search-metadata-v1`：`fast-import` 按画像文本哈希写进 `fast/search-phrases-v1.json`，
送审后 `PUT /api/search-phrases/:paperId` 上传到侧库，服务器只用画像仍对得上的组。缺了只告警，旧卷之后回补。
- 阅读 Word 细线框（框里只有能打的字和矩形表）：写成 Canonical `framed_columns`（nck1 §8）；观感见 `docs/product/exam-paper-format-standards.md` §3c。不要截整图当 Canonical 正文，不要为单卷改 CSS。下一卷步骤见 `docs/cuts/reading-framed-columns/spec.md`「下一卷怎么干」。
- 旧格式①/②/③脚本只保留已接入存量卷回退；新卷不得向旧脚本添加 `paperId`、CONTENT 登记或 shape association 特例。

以下仅用于 Owner 在 Amp 明确要求继续的历史台账任务，不能由旧 webhook 通知触发。
原绑定 worker 只凭 submission ID 运行只读 `source-intake.mjs status <submissionId>`，
不搜索、猜测或向 Owner 索要 paperId。按返回的 `nextCommand` 显式运行 continue。
claim 后从不可变 snapshot 确定身份：原始新卷固定使用 `paper-<submission UUID>`；
补充/纠错使用 `targetPaperId`；新 analyzed_package 下载并校验归档后读取 `package.json.paperId`，
仍需完整包准备器校验，不把身份发现当作内容验收。已有 progress 的 paperId 必须保留；
`--paper-id` 仅用于兼容明确的既有工作区，不得用占位 ID 或覆盖 target/package 身份。
程序串行完成并恢复
claim、download、init 及普通源 materialize/preflight，只复用摘要绑定的完整收据；返回
`source_ready` 或确切 blocker 后停止。不要用模型手工复制下载、摘要校验、文档提取、OCR
或音频检查。`init` 返回歧义、缺件或 `needs_owner` 时即停并报告确切待办；除非当前任务
明确涵盖且语义已经确认，不执行远端 `needs-owner`；不得猜源文件角色。`analyzed_package` 只走
`init` 的确定性完整包准备器，禁止 OCR、提取或模型 fallback。普通 raw source 才继续使用
`universal-nck1.mjs` 的 preflight/materialize 及既有 OCR、媒体和听力程序。
只读 status 不安装、不 heartbeat、不写 receipt。未知 claim/远端结果、半成品、源漂移、
paper/thread 错绑或 lease 丢失都失败关闭且不自动重放；continue 自身不发送 needs-owner、
handoff 或任何 Review 终态。`next` 保留阶段名，`nextCommand` 才是可执行的下一步。
本标准接卷任务包括 status 验证 initialization receipt 后提供的显式 `handoffCommand`：
它必须在 Review push 和等待摘要/metadata 生成之前执行。handoff 仅结束领取租约并关联工作区，
不是源审查通过、Review 认可或上线；即使尚有 source_review 待办也必须继续完成那些门禁。
成功后 status/continue 返回 `handed_off` 和 Review preflight 命令，不重新 claim。
handoff 响应丢失保留 started/unknown 证据，不重放，不通过删除记录恢复。
领取期间 `lease` 返回 expiresAt 与 renewalCommand；在源/音频审阅前及每 10 分钟续租，
暂停或过期后先核对，不自动重新领取。summary/metadata 与 Owner Review 在 handoff 后进行，
不保持 source-intake 租约。听力尚未形成初始化收据前仍需有限租约；不得为提前 handoff 伪造审查。
仅对已显式运行旧 `--opening-check` 的历史 source-intake 接卷，听力内容检查由
导题 Agent 审阅绑定的首段 ASR 与源材料证据，提交真实的
`listening-audio-content-review-v1`（`reviewedBy: import_agent`），再显式运行
`source-intake.mjs finalize-listening <submissionId> --paper-id <paperId> --review <review.json>`。
`status.tasks` 提供 ASR/源材料路径、真实内容审阅输出路径、finalize 命令和复查命令。
程序负责比对与门禁；失败不能改写为 pass，也不因 CLI 暂停就把常规听力检查交给 Owner。
当前默认信号准备与全题组导航复核按[听力准备与导航复核](listening-review.md)执行，
不调用旧 finalizer、不把首段收据提升为全卷认可。
以下 Owner OCR 权限限制只描述旧流程；当前隔离演练按本节顶部的 Agent OCR receipt 与
Candidate-bound v2 correction report 执行。不得冒充 Owner、伪造收据；源缺失或冲突须报告具体缺件。

本地先检查 Node 24、锁定依赖及当前所需 OCR/音频/渲染工具。不要在 macOS 执行 Linux
Orb setup，也不要在导题中途安装或升级依赖掩盖失败。`.agents/setup --import-tools-only`
仅保留为历史 Linux 环境准备入口，不是当前默认启动步骤。隔离 Review 使用新的运行库
副本、本地凭据和实核 loopback origin；不可原地启动备份或执行旧 Orb launcher/PID。

导题审核使用独立 Review DB 与文件目录作为 QA 事实源；Candidate 不进入正式题库。
网站提供管理、审卷和发布，导题在本机执行。现行审卷入口为 `/?view=ops-review`。（Owner 2026-12-04 定。）

## 开局（Owner 给源材料，Agent 提取卷号和考试年月）

模型从源文件夹名或首页提取卷号和考试年月，找不到或证据冲突才问 Owner。正式卷名仍以
试卷首页题头为准。（Owner 2026-12-04 定。）
Agent下载或定位源文件，确定绝对路径，按实际内容识别 `question_source`、`official_answers`
或 `question_and_answers`，不按临时文件名猜角色。正常导入至少一份完整试题源和一份
权威答案源；若暂时只有题卷，走下述source-only暂存，不进入普通导入状态机。

完整source set才分配`paperId`（真题如 `paper-2026-ii`；模拟卷如 `paper-mock-gd-2026-m1`）。
只有题卷时先使用通用`sourceSetId`，不为单卷造paperId特例。所有卷一律以扫入题卷的
正式卷名为准，真题、模拟卷、B/C区及其他卷不设例外；保留原字词与位置，不另起卷名。
如实出处和其余导题字段由Agent按源及固定NCK1合同生成，不要求Owner
重新录入，不用文件名或答案册标题代替卷名。实际缺源、题头歧义、明确日期冲突才报具体异常。

考试年月独立于卷名，供题目沿所属 Source 按时间索引。用开局提取的考试年月，
不以导入时间替代，不虚构日。新卷缺年月不能冒称准备完成。（Owner 2026-12-04 定。）本地init和attach-answers
接受`--year`／`--month`并封存到config与source manifest；raw-source intake 的
`source-intake.mjs init`或首次`continue`也须传这两个参数，续跑不得丢失或推断年月。
已有初始化的续跑、音频补充和 analyzed-package 沿用各自已封存的身份与日期。
Review、publisher和网站查询
已有接线候选；尚未在生产执行。完整规则及当前限制见[产品合同](../product/paper-pdf-products-v1.md)。历史Revision不原地覆盖，
名称后续校正也按源题头核对并走版本变更，不继续以旧Owner命名替代来源。B/C三卷已有
本地源卷名候选，未改原Review绑定或发布记录；自动处理不授权自动审核、批准或发布。
长名通过PDF题头缩字号适配，不缩写源卷名；候选数值与Screen边界见产品合同。

不匹配 `nck1-paper-standard.md` 固定 NCK1 九题组 → **停**。缺完整权威答案时只允许
source-only暂存后停；不得Materialize、上传Review、AI解题或发布。源载体和普通版式变化
不是新格式，也不新增格式刀。

```bash
node scripts/import-pipeline/universal-nck1.mjs preflight
node scripts/import-pipeline/universal-nck1.mjs init <paperId> \
  --paper-name '<卷名>' --provenance '<出处>' \
  --year <从源提取的年份> --month <从源提取的月份> \
  --source question_source=/abs/questions.docx \
  --source official_answers=/abs/answers.pdf
```

若题卷和答案确实在同一个DOCX/PDF中，改用一个
`--source question_and_answers=/abs/paper-with-answers.pdf`。producer只在完整写作题后找到
恰好一个明确答案heading时拆分；无heading、双heading或位置不明返回
`NCK1_COMBINED_SOURCE_BOUNDARY_AMBIGUOUS`并停，禁止按“后半文件大概是答案”猜。

权威答案文件可以是纯答案键，也可以附带逐题详解/写作范文；两者都只生成同一套完整
21–65答案值。Owner 2026-10-06 已确认新增独立纯答案版，目标产品及阶段见
[四款 PDF 产品合同](../product/paper-pdf-products-v1.md)：写作源范文与评分参考改为
独立版本化 source-references，不混入客观答案、AI analysis 或旧材料化 schema。
原文件bytes/digest仍作为Source Capture证据保留。源参考及固定产品已有本地不可变
Review／发布接线候选，正式验收待Ship；不把 scratch sidecar 当成已审补件，不改历史 Candidate。
逐题详解不进入纯答案版，Student/Teacher 不再是目标产品选择。
评分参考含表格时，`answer-products.mjs prepare --structured-scoring` 输出
`source-references-v2` 请求；落盘文件名仍为 `source-references-v1.json`。
essays 沿用 v1 paragraphs，scoring 使用按源顺序排列的 paragraph/table blocks；
表格逐单元格保存原文、独立 locator 与文档 SHA，保留空格子，不压成范文段落。
v1 侧件继续读取，不静默迁移。原生 DOCX 须重放完整未合并表格，PDF 须逐格核源；
只有既有 `includeScoring` 展示才渲染评分表，默认 answerOnly 不增加评分内容。
同一 `official_answers` PDF 的评分表末行末格需要相邻页续接时，使用
`source-references-v6` / capture-v27 / producer-v27；文件名不变，旧 content-v1–v6
及 capture-v17–v26 字节与 sealed replay 规则不变，旧 producer 不能首次准入。
producer-v27 继承 v26 的来源分区、retained-v1 OCR、跨页续格及已审整文缺省能力。
仅新增完整来源标题「【听力录音稿】」「英语听力原文」：两者必须在原始 confirmed
items 中同文档、同页紧邻完整 `Text 1`，不能跳过页眉、正文或被视觉消费的 item。
已开始写作后的新听力边界关闭范文捕获；只有既有完整评分附录相邻证据可恢复
scoring-only，之后出现写作 task／范文必须拒绝。前置听力不阻止其后首次真实写作。
答案配图（figure raster）不再内嵌 base64：finalize／冻结 PDF／送审前自动拆成
`source-references/figures/<sha256>.png`，raster 只留描述和 `path`，送审清单自动带上这些图
（BUB-493，ADR-0028）。不要手工把 base64 写回 sidecar；已封存的旧内嵌版照读不改。
「参考范文（略）」仅在已有明确 current task 时声明该 task 的 essays 缺省，
不能推断 task 或整文缺省，不能与该 task 的真实范文并存，评分继续完整保留。
「评分细则（格式错扣1分）：」仅在已有 task 内作评分标签，完整括号和原文定位保留。
匹配仅做 NFKC 与首尾 trim，不删内部空白或任意括号；v27 普通 OCR references
在公开准入重放全部 groups，拒绝删评分、改 task、改标签或源定位。
继承的 v26 分区规则只对一个独立 `official_answers` PDF 内唯一完整的
「备选试题参考答案」至完整听力标题（原始 orderedItems 紧邻 `Text 1`）推导
`alternateAnswerScope`。正卷应用文及续写范文、评分须在备选标题前已经成立；
备选区不得有表格/图片或跨界视觉，区内写作及评分归属均为空，听力标题后继续扫描。
范围记录绑定文档与精确 OCR evidence/confirmation 字节及全部有序 itemIds；
它不是作者授予的排除权限，不能与整文缺省声明组合。既有 references 命令
自动生成该记录，finalize/API 独立重建全部主卷范文、评分、表格、图片及顺序，
包括无图片情况；不得手删备选原文、改 OCR 或仅交一个 v2 空模板绕过。
先运行 `answer-products.mjs prepare --paper-dir <workspace>
--adjacent-cell-continuations <selectors.json> --output <new-request.json>`。
selectors 是数组，每项仅含 `groupId`、`referenceId`、`tableId`、`cellId`、
`documentId`、`page`、`itemIds`、`authorSessionId`。这些身份须来自原确认表和
严格下一页的完整首段；不能自造格、跳页、跨文档/栏/入口、选非末格、漏 item 或串链。
prepare 从封存 OCR 与确定的完整段落重放 proposal，保留基础 `cell.source`，
续片另存 locator、items/observations/geometry、PDF/OCR 摘要及双页 raster；
格文唯一为基础 items 与续片 items 的原文按 LF 拼接，不做 NFKC 或删空白。
续片从独立 paragraph 中消费一次，后表保持独立；暂不组合图片或 figure exclusions。

新 request 的 `adjacentPageCellContinuationRequest` 必须待审。独立核读两页原图后，
填写 proposal 内每项关系的真实 `review`：`reviewedBy: "import_agent"`、
实际 `reviewerSessionId`、request 的 `subjectDigest` 作为 `reviewedSubjectDigest`、
`verdict: "confirmed_continuation"`，以及两页准确的 document/page/rasterSha256/finding。
subject 绑定 producer/rule、paper/source/candidate/materialization、目标表格/格、
基础表、续片、before/after 与全侧件消费顺序。Transformation Record 只属于
source references，不改 Canonical ledger。审核 session 仅审计，不认证审核者；
离线 finalize 不认证提交 actor、不证明 QA 实际发生，记录不是签名或服务端回执，
也不是旧 OCR 对跨页关系的确认。既有服务端提交认证与 Owner 批准/发布仍独立。
不要为真实试卷生成模拟审核 finding。

保存已填 review 的 proposal 到新的 input，再运行既有 finalize。缺审核、
subject/源/目标/文本/几何/消费漂移均在 finalize 和首次 API admission 拒绝。
`prepare --adjacent-cell-sidecar <draft.json>` 重算同一关系；仅 subject 完全一致
才可复用已有记录，否则回到待审，绝不自动改审核摘要。
fast-import 遇到待审关系必须停止 finalize/freeze，不能把待审标成完成；
审核后的 proposal 保存为工作副本的 `source-references-draft.json` 后恢复。
保留旧 refs/PDF/审核证据；返修使用隔离副本和新输出路径，不覆盖已审版本。
细节见[本地版本迁移说明](../cuts/import-format-capabilities/manifest-v64-migration.md)。
只有ABCD而缺56–65文本答案仍不完整；
答案值与解释边界不清时必须停。听力原文继续按独立listening contract处理。

新raw-source工作区在所有非产品输入稳定后运行
`node scripts/import-pipeline/freeze-products.mjs --paper-dir <workspace>`，生成四个
`products/<edition>.pdf`及绑定输入字节、卷名、年月的manifest，再正常提交Review。
产品目录已存在时命令拒绝覆盖；输入或产品返修须用新工作副本、新revision，不回写旧批准。
原卷的网页PDF预览／下载只读该精确已审版本的固定文件，不点击时重排。

听力按[听力准备与导航复核](listening-review.md)执行。默认准备整文件解码、完整
normalized playback 与信号候选，不隐式运行旧180秒首题ASR。导题Agent负责
所有源对话的身份、顺序、完整性、实际遍数及可用播放范围；优先复用同音频的本地
ASR，只定点处理未决范围，不因漏识别报题就报“录音不符”或重跑全卷。候选段数量
相等不能证明题组对应。`prepare/finalize/verify-listening-review` 保存源/Candidate/
音频绑定的导航复核，逐组区分usable、review_required、blocked；非实质疑点保留，
实质疑点仅阻断受影响用途。不得冒称逐字、直接听审或全录音内容安全认证。
旧首段检查仅显式`--opening-check`运行，历史v1/v2收据按原范围验证、不回写。
仅导航复核与其精确证据可复用原冻结PDF；任何题卷说明校正必须使打印输入失效。

题卷与录音的播放遍数冲突按 Owner 已确认的
[听力遍数规则](../product/nck1-paper-standard.md#4-听力条款)处理：核实实际播放次数后，
修正新题卷说明以匹配录音，记录原文、修正及音频依据；保留源文件和旧 revision，
不修改录音，也不将该修正伪装成 OCR 错误。此项不再逐卷请求同样的决定，
但不授权把识别重复当真实重复、放行其他内容疑点或批准发布。

Screen 听力播放器使用分段进度线；音频准备和发布不再生成波形、采样峰值或
波形图像，也不再提供 `prepare-listening-waveform` 命令。题段起止时间、实际遍数、
题号映射和导航复核保持原合同，独立于波形数据。信号分段中的 PCM 重复检测用于
定位候选与实际遍数，不是播放器波形绘制，不因此删除。
第一节只有在已有时间段完整覆盖1–5题时显示整体耳机入口，保留题间停顿；
缺失、不完整或越界时间段不猜。信号分段仍为候选，不声称语义已核验。

历史兼容：旧工作副本可继续携带 `materialization/listening-audio/waveform-v1.json`；
有音频且文件存在时仍按原路径、角色及独立文件摘要封存，保持历史 Review bundle
和固定 PDF 输入摘要，不再解释或校验其中峰值。服务端同时接受带此文件和不带此文件
的新 Candidate，不修改已封存 revision、批准 receipt、schema 或 Canonical 身份。
新发布的 `listening/playback-ui-v1.json` 只含播放 SHA、时长、题段和自身摘要。
旧发布文件仍按包含波形字段的完整原始对象验证摘要，并保留原音频 SHA／时长绑定；
通过后只消费题段，忽略波形。缺失或损坏的派生文件不阻止已验证音频和卷面读取，
也不提供未校验的时间段。Print／PDF不显示波形，旧固定 PDF 不重新生成。

只有题卷时，先安全保留来源；图片页改用重复的
`--source-page question_source:<页码>=/abs/page.png`：

```bash
node scripts/import-pipeline/universal-nck1.mjs capture-source-only <sourceSetId> \
  --paper-name '<卷名>' --provenance '<题卷出处>' \
  --source question_source=/abs/questions.pdf
node scripts/import-pipeline/universal-nck1.mjs source-only-status <sourceSetId>
node scripts/import-pipeline/universal-nck1.mjs list-source-only
```

它写入gitignored `imports/source-only/`，保留原bytes、页序和digest，但不生成config、
Materialization、Candidate或Review revision。以后找到权威答案，再显式绑定status给出的
`questionSetDigest`并创建新的完整source set；旧`capture.json`和题卷bytes不修改：

```bash
node scripts/import-pipeline/universal-nck1.mjs attach-answers \
  <sourceSetId> <newPaperId> \
  --question-set-digest 'sha256:…' --answer-provenance '<答案出处>' \
  --source official_answers=/abs/answers.pdf
```

该命令只确认“调用方把这份答案绑定到哪份不可变题卷”，不猜答案是否属于该卷；新的
complete set仍必须通过正常Materialization、答案覆盖检查和Owner Review。

## 单 writer

可在同一工作树并行多卷，每卷一个 writer，仅写该卷的 papers 和 OCR 工作目录。
同一 `paperId` 已有人写时停止并协调，生产上传遵循串行护栏。（Owner 2026-12-04 定。）
当 source-intake snapshot 的 mode 为 `analyzed_package` 时，必须改走
`source-intake.mjs init` 内的确定性完整包准备器，并遵循
`docs/import/analyzed-package-contract.md`；不得把 ZIP 作为 universal `--source`，不得
调用 OCR、逐页提取或 Sol/AI 回退。修正版只使用 snapshot 的 `targetPaperId`。修正包先在
该 submission 的 `source-intake-inbox/<submissionId>/prepared-workspace` 完整校验，再以
Import Agent 凭据读取目标 Paper，核对 snapshot 的 `baseRevisionId` 仍是当前 revision；
两者均通过后才替换本地 workspace。原 workspace 移到同一 inbox 的
`previous-workspace`，成功后也保留作恢复备份；初始化 receipt 记录 ZIP 字节 identity、
实际 prepared projection digests、base revision 和备份路径。同一 submission 重跑 init
只核对 receipt 与当前 workspace，不再次替换。后续 Review upload 把 receipt 的 base
revision 纳入 bundle identity，服务端再次以当前 revision 比对，冲突即拒绝。
历史 absent-profile 和 external `analyzed_package` 仍按各自分析合同恢复。
新导真题讲评按[当前讲评规则](#当前公共卷增量与消费者)执行，其他既有派生字段合同不变。
（Owner 2026-12-04 定。）

九份教学分析必须按 staged contract 拆给聚焦任务：阅读 A—D 各自独立，七选五、完形、语法填空、应用文、读后续写各自独立；不要让一个模型上下文包办整卷。该卷唯一 writer 负责汇总，同一工作树内默认逐份写入；并行只能做纯读取，或使用独立工作树和不重叠写面。九份齐全后统一跑确定性 projection，再由一个只验不写的任务检查串题、非精确证据、答案/ID 漂移、模板化复读和不恰当篇幅。不得以多 writer 绕过 Materialization、revision 或认可合同。

### 现行本机执行（Owner 2026-12-04 定）

新导题在本机按 [Droid 快速路径](droid-fast-path.md)与素材适用的工序执行。旧 Amp 内置
Low、`create_thread`、`features: []` 和 Low 不可用即停止的约束属于历史 Amp 流程。
已绑定 coordinator 或 lease 保持原身份，远端旧任务保留证据。

### 已退休的自动接卷与历史恢复

自动通知、reserve/bind 和派单入口已退休，不得按 ADR-0019 的历史激活步骤重启。
`node scripts/import-pipeline/source-intake-dispatch.mjs status <submissionId>` 仅供原
controller 只读核对历史绑定，永远不返回可自动启动状态。旧任务仅在 Owner 于 Amp
明确要求继续时，按既有 identity/claim/lease 规则恢复；不转移 lease 或替换绑定。
本地源码退休不证明远端 capability 已注销。远端 controller 已停止自动派单；
旧 handler/生产通知配置是否撤销，须独立核实，不能用 reload 或卸载推断注销成功。

journal 位于 `.scratch/source-intake-dispatch/<submissionId>/`，目录 0700、记录 0600，
含 reservation token，禁止输出、入 Git 或转移；更新 controller 时保留。失去该 Orb/journal
不构成在新 controller 重建任务的授权。数据库的唯一绑定和 claim/lease 校验仍为最终权威。

### 历史解析模式

以下 Low + fast 属于旧 Amp 解析合同的历史记录。
旧解析或校对若使用 Medium，使用普通速度，不启用
fast。通过 `create_thread` 派发 Medium 时显式传 `features: []`，避免继承父线程的
fast；这不是切换默认生成模式、项目路由或迁移既有 coordinator/lease 的授权。

协调者用 `create_thread`，显式设置 `agent_mode: low`、`features: [fast]`、
`executor: runner`、本机 `runner_id` 及允许的独立 `working_directory`。
历史解析也遵守本地执行要求，不传 `project` 或 `orb_size`，不创建任何 Orb。
Low 是模式与路由选择，不是 Terra 的不可变模型保证；
实际 model/provider/usage 另行核验，不能从线程标题推断。失败不自动升档或换模型。

新线程只接收该组不可变请求（`group`、`sourceGroup`、`authoritativeAnswers`、
`outputContract`、`teachingDoctrine`），不得接收整卷、submission inbox、claim receipt
或其他组结果。明确本机只读输入与独立输出路径，不假定不同工作树共享未提交代码或本地 main。
两边必须具有同版合同和校验代码；尚未进入 origin/main 的代码须明确传递，不能仅发送 SHA。
协调者在文件就绪后才发开始消息，并记录任务起点。

Worker 在接收题组开始生成前，先确认本机 Node 24 和项目 Ajv 可用。缺依赖时停在环境
准备阶段，不运行 Linux Orb setup，不写共享 node_modules 或改锁文件。准备后重新确认
依赖，再接收开始指令。十个单组均使用同一个正式校验入口：

```bash
node scripts/import-pipeline/validate-analysis.mjs request.json analysis-reading-b.json
```

文件名按题组替换；支持 `reading-a` 至 `reading-d`、`seven`、`cloze`、`grammar`、
`application`、`continuation`、`listening-unit`。它只读输入，不写文件；语法填空仅在
内存副本上执行既有 `stampGrammarFillDerivedFields`，再正式校验，与全卷路径一致。
非零退出就是 FAIL，禁止用自编基本检查或 `jq` 替代。请求格式见
`scripts/import-pipeline/README.md`；必须保留同一单组源材料和答案权威。
阅读只有数值坐标错误时，允许另行输出新文件：

```bash
node scripts/import-pipeline/derive-reading-ranges.mjs request.json raw-analysis.json prepared-analysis.json
```

必须保留原稿；阅读修复程序只依据唯一精确引文派生位置，不能改文字、答案或关联，
不适用于其他题型。全卷写入后，协调者必须运行 `review.mjs verify-analyses <paperId>`；
任何单组 PASS 都不代替它。应用文校验还检查题目给定格式和字数，续写检查材料证据；
程序不判断教学质量，也不替代 Owner Review。

Worker 完成或失败都主动回报文件路径、字节数、SHA256、正式校验结果与限制，然后 final
结束，不等确认、不无限打磨；回报工具不可用时在 final 给出交付信息并停止。协调者取回
文件核对摘要、复跑校验后串行接纳；出现阻断保留证据，不自动重试或恢复旧失败线程。
没有请求时不加顾问或第二遍模型润色。教师内容审核与 Owner Review 继续保留。

项目 `.agents/setup` 使用 `npm ci --prefix server` 安装锁文件中的 Ajv；必须检查实际安装
结果，不能仅凭脚本存在认定成功。不另装 Python jsonschema。缺依赖时报告环境阻断，
由环境准备阶段修复，不在解析生成中途安装或改 validator。

## 本地算力边界

导题、摘要、metadata、OCR、音频处理与渲染均在本机执行；旧 Import Project 不再是
默认路由，自动派单仍退休。本地 runner 不可用就停止，不回退到 Orb。
扫描/OCR、ASR 与渲染前记录实际 CPU、内存、
可用磁盘和耗时；资源不足先降低并发，不自动转云端、放宽门禁、转移 claim 或重复导入。

多卷可在不重叠的卷目录并行处理；同卷只并行互不写同一状态、输出路径唯一的工作。并发有界并留系统余量。（Owner 2026-12-04 定。）Materialization、`verify`、`build`、revision、lease 和 handoff
继续由该卷唯一 writer 按序提交。CPU 只加速本地文档处理，不提高 AI
答案权威，也不替代扫描件逐页视觉复核。

## 文件夹接口（agent ↔ 导题后台）

根目录：`scripts/import-pipeline/papers/<paperId>/`。后台只读下列探针。

| 信号 | 路径 | 含义 |
| --- | --- | --- |
| 进入 `materializing` | `config.json` | 已开局 |
| 公共卷逐段摘要中 | `paragraph-summaries-v1.json` | `public-paper-v1` 的 `review.mjs push` 硬前置；须逐正文段落完整覆盖并绑定 source/candidate digest |
| 讲评处理中 | 4× `analysis-reading-{a,b,c,d}.json` + `analysis-seven.json` + `analysis-cloze.json` + `analysis-grammar.json` + `analysis-application.json` + `analysis-continuation.json` | 历史 absent-profile / external `analyzed_package` 按原合同交讲评。新导真题必交讲评并过双审（Owner 2026-12-04 定）。有讲评时九份齐全，原始 bytes 进入不可变 revision；已送审的无讲评历史 revision 保持兼容 |
| 答案复核过 | `signals/ai-answer-check.json` | AI Answer Transcription Check 已过 |
| 题图有结论 | `signals/figure-decisions.json` | 每张题图怎么处理、清晰度多少、是否定稿；完工单读它（格式见 `lib-figure-recut.mjs` 的 `figureDecisions`）。只重截的图不算定稿（[题图做法](figure-drawing.md)）。模型重出的图、可能盖过标记的图、破例保留的重截图要 Owner 的出处，写在 `signals/figure-owner-refs.json` |
| 卡死 | `signals/blocked.json` | 硬停；见原因码 |
| 要人裁决（非例行 QA） | `signals/help-needed.json` | 例如非记叙型续写、格式不在白名单 |
| 网页 QA 已过 | `signals/qa-accepted.json` | 仅由 `review.mjs accept` 按认可摘要写 |
| 旧本地 publish（兼容） | `signals/locally-published.json` + 同版本 `latest/` | 仅供离线验证/存量恢复；不再是 Review-backed 生产上线前置 |
| 已发布 | Review API `promotion.state=published` | 服务端绑定 approval/revision/digests/vN 的正式审计收据 |

`signals/` 下是小 JSON 收据，不要把答案表或全文写进去。

### 收据形状

`signals/ai-answer-check.json`：

```json
{ "ok": true, "checkedAt": "<ISO-8601>", "method": "source-markings-vs-answerKey" }
```

`signals/blocked.json`：

```json
{ "code": "canonical_unavailable", "at": "<ISO-8601>", "note": "<one line>" }
```

`signals/help-needed.json`：

```json
{ "question": "<owner must decide>", "at": "<ISO-8601>" }
```

`signals/qa-accepted.json`：

```json
{
  "schemaVersion": "web-import-review-qa-accepted-v1",
  "acceptedAt": "<ISO-8601>",
  "by": "<owner account>",
  "approvalId": "approval-…",
  "revisionId": "rev-…",
  "sourceDigest": "sha256:…",
  "candidateDigest": "sha256:…",
  "visibleStructureDigest": "sha256:…",
  "analysisDigest": "sha256:…",
  "bundleDigest": "sha256:…"
}
```

`signals/locally-published.json`：

```json
{
  "schemaVersion": "universal-nck1-local-publication-v1",
  "publishedAt": "<ISO-8601>",
  "approvalId": "approval-…",
  "revisionId": "rev-…",
  "sourceDigest": "sha256:…",
  "candidateDigest": "sha256:…",
  "visibleStructureDigest": "sha256:…",
  "analysisDigest": "sha256:…",
  "bundleDigest": "sha256:…",
  "assetVersion": 1,
  "versionName": "v1",
  "canonicalPublicationDigest": "sha256:…"
}
```

`signals/shipped.json`：

```json
{
  "schemaVersion": "nck1-import-shipped-v1",
  "paperId": "<paperId>",
  "shippedAt": "<ISO-8601>",
  "command": "node scripts/pull-run-push.mjs push <paperId> --owner-said-ship",
  "approvalId": "<approvalId>",
  "revisionId": "<revisionId>",
  "sourceDigest": "sha256:…",
  "candidateDigest": "sha256:…",
  "visibleStructureDigest": "sha256:…",
  "analysisDigest": "sha256:…",
  "bundleDigest": "sha256:…",
  "assetVersion": 1,
  "versionName": "v1",
  "canonicalPublicationDigest": "sha256:…"
}
```

已知 `blocked.json` 原因码：`source_incomplete`（统一材料化缺页、缺权威答案、冲突或不闭合）、`canonical_unavailable`（旧入口 producer / compile 仍 fail-closed 时）、`gate_failed`（同一门禁自动修 2 次仍红）、`continuation_non_narrative`、`ship_failed`（整库 push 失败）。

## 状态

线上权威状态：`materializing` → `awaiting_review` ↔ `changes_requested` →
`approved` → `publishing` → `published`，已知拒绝或明确中止为 `failed`。
Owner 点击「发布到题库」同时表达认可与公开意图；服务端分别保存 approval 与 promotion，
无需另说“上线”。聊天里的送审授权不等于发布授权。

下面的 `locally_published` / `ready_to_ship` / `shipped` 只描述旧本地探针兼容，
不授权、也不再驱动 Review-backed 生产上线。

`preflight` 合并本地文件探针与 Review API 当前 revision；不看进程 exit code，
也不把旧的本地认可收据当成当前认可：

| 状态 | 判定 |
| --- | --- |
| `materializing` | 尚未提交可审核 revision，继续不可变源、Materialization、Candidate 与答案复核 |
| `awaiting_review` | Review API 当前 revision 为 `awaiting_review` |
| `changes_requested` | Review API 当前 revision 有未决问题，或 renderer 已更新需重提 revision |
| `approved` | Review API 当前 revision 已认可；本地 QA 收据或本地发布尚未与其闭合 |
| `locally_published` | 当前认可已有精确本地发布收据，但 `latest` / 答案复核闭合不完整，停下检查 |
| `ready_to_ship` | 当前 web approval、`qa-accepted`、`locally-published`、同版本 `latest/`、SQLite published asset、Canonical current publication 和答案复核精确闭合 |
| `shipped` | `signals/shipped.json` 与当前 Review approval 和本地发布身份精确闭合 |
| `failed` | 有 `signals/blocked.json`、收据损坏，或进入审核阶段后未能核对 Review API |

`help-needed.json` 不是独立状态，叠在当前态上等人。

只读 preflight：

```bash
node scripts/import-pipeline/review.mjs preflight <paperId>
```

它返回 `state`、本地/Review 探针、`blockers` 和 `next.action`。它不上传 revision、
不 accept、不 publish、不取得 shipping guard，并固定返回
`production.pushAllowed: false`。日常发布由 Owner 点击「发布到题库」；
下述历史 CLI promotion 仍须对应事务的明确授权，preflight 本身不提供授权。

## 硬门禁

新卷先走统一材料化缝。导题过程中**不改** `nck1-paper-standard.md` 来过闸（标准修订须 owner 另拍板后落档）。不绕闸。同一门禁最多自动修 **2** 次，仍红 → 写 `signals/blocked.json`（`gate_failed`）并停。

0. 先运行环境 `preflight`，再生成 `materialization/nck1-source-materialization-v1.json`。已知 NCK1 结构的 DOCX pair 运行 `node scripts/import-pipeline/universal-nck1.mjs materialize <paperId>`：producer 确定性解析段落、表格、题号、section、blank 与权威答案，生成逐段 locator、候选骨架和 `nck1-docx-materialization-review-v1.json`。它绝不解题补答案；语义不唯一时 `disposition` 为 `needs_agent_review`，只在 `review.required` 留结构化异常，Materialization `issues` 非空并失败关闭。Agent 审这些异常；`public-paper-v1` 随后生产逐正文段落摘要，每套新导真题须随卷交双审讲评（Owner 2026-12-04 定）；历史 absent-profile / external `analyzed_package` 仍按既有合同必需九份教学分析。任何派生内容中的正确项只能抄自该 Materialization 的权威答案；AI 绝不解题补答案。producer receipt 绑定版本与全部 source digest；源未变时直接 resume，若 Agent 已编辑 Materialization 则标记 `agent_modified` 且不覆盖。源字节漂移必须新建 Source Capture。PDF 有文本层直接转录；扫描 PDF 先 OCR 后逐页视觉复核；其他载体按原规则处理。DOCX 正文每个源 `<w:p>` 必须一对一生成独立 `paragraph` block，并用指向该段的 `docx_part` locator；禁止把相邻段落合并，也不要把阅读 A/B/C/D 等独立篇目标记写进正文。两篇写作必须保留源顺序：题干 →（续写标题与逐段材料）→ 独立 `注意` 结构 → 框内给定标题/称呼或两条续写开头语；`注意` 保留源本来的组合段，或保留“注意：”及其后一个或多个编号段，不得为了统一视觉而合段；必须含词数且与 `wordCountTarget` 一致，源有答题格式或其他编号说明时一字不漏。续写 `material` 每项一对一对应一个源段落，给定标题、称呼和开头语不得混进题干或材料。DOCX 初始化时自动产生不可变 PDF rendition，形状绘图从 rendition 按页裁。语义表格必须为 `table`，整表截图只能作 `visual_proof`。当前媒体助手只允许确定性提取/裁剪；清晰图只裁准和摆准。未来低清图若启用AI辅助候选，必须保留原图、禁止擦水印，绑定原图/候选digest，经审卷页并排及 overlay/闪烁逐项人工确认后，才可由三面共同引用同一候选；该确认gate实现前仍不得生成式重画。用 `universal-nck1.mjs extract-docx-media` 或 `crop-pdf` 确定性生成媒体。
   应用文在「注意」后还有素材/图片、末尾另有给定语时，producer 不得仅凭单格表格自动判为答题框。Agent 逐页确认后，可在 finalize OCR 报告 / spelling / Candidate 摘要之前运行 `node scripts/import-pipeline/ocr-proofread.mjs writing-givens <paperId> --group <groupId> --refs <blockId1,blockId2,...> --agent-confirmed`。按 `givenSkeleton` 顺序显式列出全部源 block ID，命令只升级为 v7 并写入 `writingTask.givenBlockRefs`，不推断、移动或改写原文字/角色；它会清掉 producer 对该应用文报的 `*_WRITING_SKELETON_AMBIGUOUS` issue（确认本身就是对它的回答），不清除其他 issues，其他 issue 仍在时照旧拒绝落盘（2026-12-10，太原 2025 二模实跑发现停单与命令互相卡死）。校验不通过则不落盘。它沿用既有 Agent 编辑 Materialization 的机制：producer receipt/review 不变，inspect 显示 `agent_modified`，随后仍走 verify/build 和 digest-bound Teacher Confirmation。预览可加 `--output <path>`；读取树外只读输入时使用 `--input <materialization.json> --output <different-path>`，不会覆盖来源。
   「注意」说框里印有题目、首句、结束语或格式，写作框却是空的，`after-proofread` 在摘要绑定之前停单（质检 G1），不得当成原卷空框。先找原文：试题页、答案、答题卡，再找同一份卷的其他版本（莆田 2026-03 的 PDF 版本本身就漏了这块）。找不到时按 Owner 2026-12-21 的规则：写信、写邮件且题干写明收信人的，运行 `node scripts/import-pipeline/writing-prompt-givens.mjs <paperDir> --letter-to "<收信人>" --reason "<依据>" --write`，印「Dear X,」「Yours,」「Li Hua」；题干写明题目的，把 `--letter-to` 换成 `--title "<题干里的题目>"`；题干定不下来的命令会拒绝，框留空并列给 Owner 定，不自己编；Owner 给了原文、截图或题目的，用 `--owner-part "role=<英文>"`（可重复）加 `--owner-ref "<消息时间和链接，是原卷截图还是拟的>"`。命令写 `writing-givens-review-v1.json` 并记来源，不改 Materialization。仍缺的项在质检 G1 记 source-as-is，写明缺什么、查过哪些材料。任何出口都不印「未收录」之类的说明（ADR-0032，BUB-558）。
   写作框里每行的上下位置按原页。producer 先看行与行之间的空档（不小于 3 个行高就是留给学生写的地方，上面是题目、称呼、开头句，下面是结束语、落款），再看文字；文字和位置都定不下来的照旧报 `*_WRITING_SKELETON_AMBIGUOUS`。`after-proofread` 再核一遍（质检 G2）：结束语或落款放在了上面、几行粘成一项、没写完的首句当成题目，都停单。对照原页运行 `node scripts/import-pipeline/writing-given-places.mjs <paperDir> --roles "<每行的角色，逗号分隔>" --reason "<原页怎么印的>" --write`，写进 `writing-givens-review-v1.json` 的 `placed`，只记源段落和角色，不存文字，不改 Materialization。日记日期可能本来就印在上面，不要一律往下挪（BUB-615）。原页印在「注意」下面、不在框里的一行（参考词汇之类）角色写 `prompt`，整段移回题目（BUB-655）。
   独立 question_source PDF 中 Reading、cloze 或 grammar-fill 的同一自然段跨页时，保留两份封存 item、原文字和 Materialization block，不在 OCR 中重打整段、不合并或删除历史 correction entry。Agent 对照相邻原页确认同段、续行不缩进后，先运行 `node scripts/import-pipeline/ocr-proofread.mjs paragraph-join-plan <paperId> --group <groupId> --items <completeItemId1,completeItemId2> --reason "<原图核读事实>" --output <new-plan.json>`。计划绑定当前 Materialization、原 source bytes、evidence、confirmation 和 receipt 摘要，展示完整源片段及唯一连接空格；命令完整 replay 源与 validator，通过才写计划。核对后运行 `node scripts/import-pipeline/ocr-proofread.mjs paragraph-join-apply <paperId> --plan <new-plan.json> --agent-confirmed`。新计划为 plan-v2，apply 仅升级为 Materialization-v12 并增加 relation-v2 `paragraphJoins`（authority-v78 / adapter-v16）；Canonical 将两片段编成一个自然段，保留两个来源及原 correction 指针。仅接受同文档相邻页、同一源派生 family/slot/group、相邻正文 item/block，期间只能有已确认家具；跳页、夹图、跨组、重复消费、摘要漂移和其他未决 issues 均失败关闭。该入口不自动扫描、推断或批量应用。`--paper-dir <read-only-paper-dir> --output <new-file>` 可生成树外输入的计划/预览，输出须在源目录外，且不得覆盖已有文件。
   新关系接受原封存 confirmation-v2 或 v3，按真实版本完整重放；旧 relation-v1 保留 v3-only 语义。不改 confirmation/evidence/receipt/PDF 字节，不做 v2→v3 重标或同 evidence 重封。Reading 仍只含 text；cloze/grammar-fill 保留原 text/blank_ref 顺序、原题号与 question/blank 映射。每处关系依次重新 plan/apply，后续计划必须绑定上次 apply 后的 Materialization，不共用旧摘要。跨页拆 blank token、多页链、裁空格、删连字符或自动找关系均不支持。本地 receipt 仅证明本地原件闭包；远端 registered revision/confirmation、Teacher Confirmation 及 Review 准入仍按原流程核验。此兼容不放开新 source references 的 producer-version 门禁（PR #613）；新派生产物继续使用 current producer，不能自报旧版本。
   原地应用复用 fast 的 `spelling` 起点 redo：保留旧 Materialization，归档旧 spelling、OCR 更正报告、summaries、metadata、听核 sidecar、references、分页/PDF 与本地 Canonical 派生文件，清除相应完成标记；原 OCR evidence/confirmation/receipt 与 producer receipt 不变。已存在 Candidate/push/preview 或 UNKNOWN 本地证据时拒绝应用，先按原事务只读对账。然后运行 `fast-import.mjs after-proofread <paperId>` 和 `finish`，重做报告绑定、摘要及 Screen/Print/四款 PDF 检查；旧摘要不能直接改 digest 复用。`--agent-confirmed` 是来源关系的作者确认，不是 Teacher Confirmation、Owner approval 或发布授权。
   答案 PDF 中确属讲解、且不属于存活范文或明确评分入口的图，Agent 必须先核读原页，再显式运行 `node scripts/import-pipeline/ocr-proofread.mjs exclude-explanation-figure <paperId> --figure <sourceRegionId> --figure-sha256 <sha256:figureIdentity> --anchor <completeItemId> --reason "<原页与讲解归属事实>" --agent-confirmed`。图身份使用 `sourceReferenceFigureIdentity()`，不是 PNG 文件 SHA。声明绑定原 PDF SHA、crop 身份、锚 item、完整 evidence/confirmation 摘要与核读理由，记录在既有 `source-references-draft.json`，随后进入封闭的 `source-references-v5` sidecar；旧 v1–v4 schema 和无声明输出不变。producer/admission 共用核验，不按文字或位置自动分类；原图及被图消费的 OCR items 完整保留于 source evidence，只排除于 writing references，不能重新作为正文塞回。漂移、重复、缺失确认或试图排除范文/评分图均拒绝。`--paper-dir <read-only-paper-dir> --output <new-file>` 仅生成源目录外预览，拒绝覆盖。已有本地 Candidate/push/preview、未闭合 OCR operation/UNKNOWN 时失败关闭，先只读对账。原地应用归档旧 references sidecar、draft/request/input、分页计划和全部 PDF，并清除 references 及后续完成标记；源与上游摘要、听核、报告不变，不把旧参考内容重新绑定新 digest。接着运行 `fast-import.mjs finish <paperId>` 并重新检查 PDF；来源角色的 `--agent-confirmed` 不是 Teacher Confirmation 或发布授权。
1. `node scripts/import-pipeline/universal-nck1.mjs verify <paperId>`。缺页、缺答案、答案冲突、未闭合表格、重复/漂移媒体或 Materialization `issues` 非空均写 `signals/blocked.json` 并停。
2. `node scripts/import-pipeline/universal-nck1.mjs build <paperId>`，产生 digest-bound Candidate 摘要与 `confirmed: false` 的 Teacher Confirmation 模板。
3. `public-paper-v1` 依次运行 `prepare-summaries` / `verify-summaries` 与 `prepare-search-metadata` / `finalize-search-metadata` / `verify-search-metadata`，得到 `paragraph-summaries-v1.json` 和 `public-search-metadata-v1.json`。既有 Materialization issues、source-answer checks 或 validation gates 有未决项即失败关闭，不新增独立 factual-exception receipt。历史 absent-profile / external `analyzed_package` 仍必需九份 staged analysis；新导真题须交双审讲评（Owner 2026-12-04 定），完整 NCK1 public 卷使用 `review.mjs verify-analyses <paperId> --with-teaching-analyses`。各 profile 门禁缺项、冲突或绑定不完整即失败关闭。
4. 设置 `QUESTION_BANK_IMPORT_OPS_ORIGIN` 与 Agent token，运行 `node scripts/import-pipeline/review.mjs push <paperId>`。push 复用既有讲评投影、校验和文件清单，并将 metadata 与可选 analysisDigest 绑定不可变 revision/store。网页 revision finalize 后不可修改；无讲评的 public 卷批准为 `layout_only`，附带讲评的新批准为 `layout_and_analysis`。旧 revision 不会因后来补文件而获得新 sidecar。
5. 有问题：Agent 用 `review.mjs status` 或自己的 `import_agent` 网页待办箱读取反馈并回复；修好 Materialization 或当前 profile 的派生文件后重新 `verify` / `build` 与对应摘要/分析门禁，再用 `review.mjs push <paperId> --resolves <issueId>[,<issueId>]` 提交新 revision。不得覆盖旧 revision。
   若问题仅属于 `pdf` 的 `friendly8` 或 `friendly10` edition，不改 Source、Materialization、
   题目或分析。运行 `review.mjs pagination-qa <paperId> --edition <edition> --auto`
   获取真实 PDF、逐页 PNG、slot/page 报告与有界建议；只用 `--break-slots` 和允许的
   `--cover-gaps` 试修，精确页数通过后显式 `--save-plan`。可选
   `pagination-plan.json` 绑定 source/Candidate 并进入 revision bundle；随后仍须
   `push --resolves <issueId>` 新建不可变 revision。上一版有的讲评、段落摘要、检索元数据、
   复核记录等 JSON 文件（名单见 `server/import-review/carriedFiles.mjs`），这一版缺了会被本机和
   服务器拦下；确实要去掉，用 `push --removed-files <JSON>` 交 `[{path, reason}]`。不得手写 CSS、改版心／字体／行高，
   不得为找“最优”继续扩大既有 24-render 上限。8/10 页自动方案若使用 PDF-only 的选项库
   fallback，会在 plan 中保存 `allowSplitOptionBank: true` 并由显式重放保持一致；单条选项仍不可拆。
   自动规划失败仍非零退出，但必须使用独立 diagnostic PDF/逐页图片和结构化失败报告继续
   修复，且不得保存 plan；`--auto` 不得与显式 break/cover 编辑参数混用。
6. Agent 完成送审与精确预览交付后停下。Owner 在网页点击「发布到题库」，服务端保存绑定 source/Candidate/visible structure、当前 profile 的摘要或分析、files/bundle 的 approval，并执行既有单卷 publisher；无需另说上线，也无需本地 QA/发布收据。Agent 不代点发布。

`materialize`、`verify` 与 `build` 都不会创建认可、approve、publish 或 ship。Teacher Confirmation、不可变 Review revision 与 Owner 网页发布边界保持不变。

以下旧格式编号步骤（包括分析、发布 dry-run 与 QA 门禁）仅供已经登记的存量入口继续复现；`public-paper-v1` 新卷不执行这些步骤：

1. 切卷：格式① `node scripts/import-pipeline/01-split.mjs papers/<id>/config.json`；格式② `node scripts/import-pipeline/pdf-extract.mjs <paperId>`（仅恢复既有 `CONTENT` 登记）；格式③ `node scripts/import-pipeline/03-split-docx-pair.mjs papers/<id>/config.json`（试题 DOCX + 答案解析 DOCX，从解析抄 `answerKey`）。
2. 7× `node scripts/import-pipeline/validate-one.mjs papers/<id>/config.json <key>`，key 同上。无子代理时**同一会话串行**写 7 组。禁止把别的 `paperId` 的分析 remap 当本卷交付。
3. **AI Answer Transcription Check**（必跑，替代人对答案）：以源答案为基准，核对题号与解析正确项，不自行补造答案。怀疑生效答案有误时，按[根规则](../../AGENTS.md#product-and-import-boundaries)取得 Owner 同意后更正（Owner 2026-12-04 定）。通过后写 `signals/ai-answer-check.json`。
4. 写作分析（新卷必交，见下节）。格式③缺这两份稿不得 `--publish`。
   `--publish` 成功后必须把它们写入 `latest/analyses/writing-analysis-v1.json`,
   不得只留在 `papers/` 或下一卷再丢。应用文卷面 chrome(注意块 + 框内给定
   标题、题干不粘词数)随格式③ producer 落地,见标准 §6 / 附录 A。
5. **仅格式②**：按 runbook 做 canonical 物化（`build-canonical-request.mjs` + `canonicalRequestPath`）。不要手写 Canonical Paper。格式① / 格式③本步跳过。
6. Dry-run：`node scripts/import-pipeline/02-publish.mjs papers/<id>/config.json`（**禁止** `--publish`）。
7. `node scripts/import-pipeline/verify-publish-gate.mjs <paperId>` → `"ok": true`。
8. `node scripts/import-pipeline/verify-nck1-standard.mjs <paperId>` PRE-PUBLISH → All green。
9. **格式①** 且 6–8 全绿：跑 trusted-DOCX producer，把 `config.canonicalRequestPath` 指到写出的 `canonical-import-request.json`：
   `node scripts/import-pipeline/build-trusted-docx-canonical-request.mjs <docxPath> --output-dir papers/<id>/canonical-evidence --expected-paper-id <paperId> --write`
   派生身份必须与开局 `paperId` 一致（全国一卷 `paper-YYYY-i`；浙江 1 月答案版 `paper-zj-YYYY-jan`）。不要手写 Canonical Paper，不要套用格式② PDF envelope。producer / compile 仍失败 → 写 `signals/blocked.json`，`code` = `canonical_unavailable`，停。**不得发明临时映射。**
   **格式③** 且 6–8 全绿：跑 DOCX-pair producer（开局 `paperId` 必填；不得占用 `paper-YYYY-i` / `paper-zj-YYYY-jan`）：
   `node scripts/import-pipeline/build-docx-pair-canonical-request.mjs <试题.docx> <答案解析.docx> --output-dir papers/<id>/canonical-evidence --expected-paper-id <paperId> --write`
   身份以开局 `paperId` 为准，不按标题派生。不要手写 Canonical Paper，不要套用格式① trusted-DOCX 或格式② PDF envelope。producer / compile 仍失败 → 写 `signals/blocked.json`，`code` = `canonical_unavailable`，停。
10. 6–8 全绿且 `canonicalRequestPath` 可被 `loadCanonicalImportRequest` 加载：按 runbook 停本地 API → `--publish` → 重启 API →（格式②）`attach-paper-assets-extras` → POST `verify-nck1` → ledger。缺该 request 时不得把该卷当成已 publish。此处只描述存量入口复现；不得把它的 `latest/` 先发布顺序套到通用入口。
11. 本地 publish 成功后 **停**。不替人点 QA，不自动 push，不跑 `scripts/pull-run-push.mjs`。

## 停点

- **答案。** Agent 通过 Answer Transcription Check 核对来源与映射。怀疑生效答案有误时，
  先走[根规则的 Owner 批准](../../AGENTS.md#product-and-import-boundaries)。（Owner 2026-12-04 定。）
- **网页 QA 和发布。** Owner 查看精确 revision 的真实 Screen 与 PDF，发布按
  [当前规则](#当前送审网页发布owner-2026-12-04-定)。Agent 送审后停。

## 历史 CLI 发布与恢复（已退役）

以下技术细节仅供历史记录和失败回执对账。CLI promote 及口头要求 Agent 发布的路线
已退役，代码保留。Owner 从现行审卷页发布。（Owner 2026-12-04 定。）

<details>
<summary>历史 CLI、保护锁和回执说明</summary>

### 硬前置

服务端在第一笔正式内容写入前，以 Review DB `BEGIN IMMEDIATE` 重新确认：最新 revision
仍是 renderer-current Candidate、已认可、无未决问题、所有不可变文件 bytes/digest
完整，并与请求的 approval/source/Candidate/visibleStructure/analysis/bundle identity
逐项一致。随后同一控制事务创建 shipping guard 与 `publishing` 回执。任何新 revision、
问题、重新认可或摘要漂移都失败关闭。

服务端 publisher 在任何 DB/asset 写入前，把目标 `assetVersion`、`versionName` 和
Canonical publication digest 写回 promotion。正式 question-bank rows、Canonical
current、五份 analysis、`versions/vN`、`latest` 和该卷媒体由既有 publisher 的
staging/journal/事务/补偿边界提交；不会上传或替换整库。成功后 Review 事务写
`published` 回执并释放 guard。本地新四产品候选在内容事务前归档全部已审文件，
成功发布记录绑定该清单；R2配置及生产启用尚未执行。现有定时R2灾备仍独立，
文件归档不表示数据库／整站备份已经完成。

重试：只有同一 exact approval 的状态为 `failed` 或 `publishing`，且 Owner 当前另说
`重试上线 <paperId>`，才运行：

```bash
node scripts/import-pipeline/review.mjs promote <paperId> --owner-said-retry-ship
```

口令“上线”不能当“重试上线”。已提交但回执缺失时，服务端核验预先绑定的 vN 与
Canonical digest，直接补全同一回执，不创建 vN+1；pre-commit 失败则恢复旧 DB/current/
latest 并复用同一目标。已知 admission 失败记 `failed` 并解锁；未知异常保留
`publishing`+guard。

若无法自动恢复，确认旧进程不存在并人工检查生产 DB/current/latest 后，只有 Owner
当前明确说“解除上线锁”才可运行：

```bash
node scripts/import-pipeline/review.mjs release-ship-guard <paperId> <guardId> --owner-said-abort-ship
```

该命令用 ship token 将 active promotion 明确记为 `failed/ABORTED` 后解锁；不得为继续
导题而盲目执行。若正式内容其实已提交，后续 exact retry 会先核验同一 vN，再补
`published` 回执。

### 授权

QA 之后 Owner 必须另说“上线”（当前口头，不是历史聊天里的旧句）。导题后台只读
展示 `上线 paper-<id>` 或失败后的 `重试上线 paper-<id>`，永远没有执行按钮。没有
当前直接授权就不要运行 promotion。

`--owner-said-ship` / `--owner-said-retry-ship` 只表示 agent 已听到**这一次**口头授权。不得在 owner 没说时自行加上。

### 跑前必须摊开

1. 目标是生产 `eqbank.cc` 的 Review-backed 单卷 promotion；先读 go-live record。
2. 精确 `paperId`、approvalId、revisionId 与六个 digest。
3. 只改这一卷；不传 SQLite，不同步 broad assets，不包含 Orb 其他本地改动。
4. publisher 会写目标 vN、正式 rows、Canonical current、当前 profile 的摘要或五份分析 sidecar、latest 与媒体；旧
   immutable version 保留供 rollback。
5. 正式文件存储按部署时的固定配置执行，新产品文件先归档并验证；R2启用需明确环境授权。
   定时整站灾备仍由独立快照覆盖，本次promotion不声称整站备份完成或本地副本已减容。

### 收据

- `promotion.state=publishing`：guard 已持有；目标 vN 可能尚未写或正在恢复。
- `promotion.state=published`：精确 Review identity、vN、Canonical digest、当前 profile 的摘要或分析 digest
  与时间已落 Review DB。
- `promotion.state=failed`：已知拒绝或明确 abort；重试仍需新 Owner 口令。

</details>

## 写作分析

新写真题讲评使用下面的写作版本。历史工作区按原合同和既有产物版本恢复。
（Owner 2026-12-04 定。）

- **应用文**：生产提示词是 `prompts/application-writing-model-answer-v4.md`（2026-11-24 起，规范 `docs/cuts/application-writing-v4/spec.md`；agent 入口：`prompts/application-writing-agent-entrypoint.md`）。运行时只给 V4 加完整题面，不附共享教学心法。落盘 `modelAnswer`（= 标准版 `standard.essay`，逐字相同）+ `applicationAnalysis`（`application-analysis-v4`：`taskCard`、`standard`、`advanced`）+ 源有则 `officialModelAnswer`；新写不再生成 ReviewCard。形状和规则闸：`node scripts/verify-application-analysis-v4.mjs`。V3 时代落盘的 `modelAnswer` + ReviewCard 仍合法，原样展示。完整 payload 时点击答题框打开讲评，不新增 tab，不按 2022-i / 2024-i 白名单决定入口；V4 的展示见同一规范的工单 03。
- **读后续写**：生产提示词是 `prompts/continuation-writing-model-answer-v3.md`（2026-11-24 起，规范 `docs/cuts/continuation-writing-v3/spec.md`；agent 入口：`prompts/continuation-writing-agent-entrypoint.md`）。运行时只给 V3 正文加结构化题面，不附共享教学心法。落盘 `modelAnswer`（= 标准版 `standard.essay`，逐字相同）+ `continuationAnalysis`（`continuation-analysis-v3`：`reading`、`taskCard`、`standard`、`advanced`）+ 源有则 `officialModelAnswer`。形状和规则闸：`node scripts/verify-continuation-analysis-v3.mjs`。回填路线另需独立审稿 `<key>.review.json` 为 `PASS` 才落盘。V1 / V2 时代落盘的 `continuationAnalysis` 和旧 `continuationDesign` 仍合法，原样展示；V3 的展示见同一规范的工单 03、04。

## 导题后台

生产入口为 [现行审卷页](https://eqbank.cc/?view=ops-review)，`/ops/` 是旧页。
Owner 可以提问题、验证修复并从现行页发布；`import_agent` 可读待办和回报修订。
发布授权见 [根规则](../../AGENTS.md#goal-authorization)。（Owner 2026-12-04 定。）

## 禁止

在消费端恢复导入动作或复制审核渲染器；后台直连 LLM API；从 Orb 上传/替换整库或 broad assets；导题时为过闸改 nck1 标准；格式①临时 canonical 映射；Review-backed 纸卷走 `pull-run-push push`；Agent 代 Owner 发布试卷或运行历史 CLI promote（Owner 2026-12-04 定）；把 ship token 装成日常 worker secret；为下一道同类 Word 细线框改 PaperSurface / print-renderer。
