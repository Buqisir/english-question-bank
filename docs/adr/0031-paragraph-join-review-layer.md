# ADR-0031: 合段覆盖层（和材料版本无关的段落合并）

- Status: Accepted（2026-12-18 Fable 验收方向和实现；实现和原决策的差异见文末「实现记录」）
- 修订：跨页合段关系 `cross-page-paragraph-join-v1/v2`（`shared/paper-canonical/crossPageParagraphJoin.mjs`）的适用范围
- 上游：BUB-530 全量重出 PDF 的硬换行检测；返修命令 repair-from-walk 的 S1.paragraph-split

## 背景

导题时 OCR 把一个自然段拆成了几段，有两种情况：
1. **跨页**：段落在页尾断开，下一页顶格续写。数据把续写当成新段落，渲染时又加了段首缩进（2021、2022 浙江 6 月等）。
2. **同页逐行**：整篇每一行都被当成一个条目（巴蜀 2026-10 第二次、常州 2026-01 期末）。

全量重出线程在 323 份卷里扫出 61 份有断行（PDF 检测）。本机 97 份封存卷的检测结果：跨页 26 处，同页 195 处。

现有的修法是在材料里写 `paragraphJoins`，但这条路修不了这批卷：
- 只有 v8–v16 材料信封能带这个字段。本机 97 份里，v4 有 62 份、v7 有 3 份、v10 有 21 份，都带不了。
- adapter 只在 confirmation v3 或材料 v12/v16 时才核验并执行合段。v14 加 confirmation v2 的卷（两份浙江真题都是），在 canonical 这边不合段，讲评投影（`joinedAnalysisGroup` 直接读材料里的 `paragraphJoins`）那边却合了段。两边对不上，冻结 PDF 时报 `Analysis paragraphs cannot resolve the Canonical join`。
- 每个关系固定两个片段，而同页那种一段被拆成了 2 到 7 行。

## 决策

### 1. 合段写进单独的覆盖层文件，不改材料
新的边车文件 `paragraph-join-review-v1.json`，和 `spelling-review-v1.json` 一样是「对封存原文的审核结论」，挂在任何版本的材料上：

```json
{
  "schemaVersion": "paragraph-join-review-v1",
  "materializationSha256": "sha256:…",
  "evidenceDigest": "sha256:…", "confirmationSha256": "sha256:…",
  "reviewedBy": "import_agent",
  "joins": [{
    "joinId": "join:…", "groupId": "group:…", "kind": "cross_page" | "same_page",
    "fragments": [{ "blockId": "…", "itemId": "…" }, …],   // 2 到 N 个，按原卷顺序
    "reason": "中文：原卷证据"
  }]
}
```

材料字节一个都不改，原块、报告指针、OCR 证据全部保留，所以能回放，删掉这个文件就等于撤销。

### 2. 核验以原卷版面为准，adapter 对任何材料版本都同样执行
adapter 读到覆盖层就逐条核验，有一条不过整份拒收，不会只合一部分：
- 所有片段都是同一题组里依次相邻的 `paragraph/body` 块，单段文字（遇到空格号，要求断点前后三个词内没有空格号，合并后空格号的个数、顺序、编号都和原来一致）。
- 每个块的 `source` 都和 confirmation 里唯一一个条目的定位逐字相同；条目文字和块文字一致（已有更正的按更正后的文字比）。
- `cross_page`：上一个片段是上一页最后一个有内容的条目，下一个片段是下一页第一个有内容的条目，下段首行不缩进。规则就是现在的 `verifyParagraphJoin`，包括放宽的那条：上段停在逗号或虚词上、或者下段以数字开头，都放行。
- `same_page`：两个条目在同一页的 `orderedItems` 里紧挨着，下段首行不比上段左边界靠右，上段末行写到 80% 以上；排除规则同检测脚本（标题、冒号结尾、列表、选项字母、书信、通知类分行）。

覆盖层和材料自带的 `paragraphJoins` 碰到同一个块时拒收，不做叠加。

### 3. canonical 和讲评投影只认一个来源
adapter 把「材料自带的合段（按原有条件）」和「覆盖层的合段」合成一份合段关系清单，放进推导结果。canonical 合并段落、讲评投影 `joinedAnalysisGroup`、PDF 冻结都只读这一份清单，不再各自去读材料。这样覆盖层的合段不会出现一边合了、一边没合（材料自带合段的例外见文末「已知没做的事」）。
canonical 的合并改成支持 N 个片段：依次把后面的片段接到第一个片段上，中间加一个空格，每个片段都留下自己的 source span 引用。

### 4. 讲评跟着合段走
返修时，讲评里指向后面片段的引用（paragraphId、targetParagraphId、sourceParagraphIds、带偏移的范围）都改到第一个片段。偏移加上前面那些片段的有效长度和空格，改完后每处 quote 都要和合并后的原文逐字对上；按段落记的条目（篇章结构摘要等）合成一条。有一处对不上就不合这一段，交 Owner。代码在 `lib-structure-repair.mjs` 的 `remapLecturesForJoin`。

### 5. 标准版本和回放
- 新增一个 authority，名为 `paragraph-join-review-v1`，标准 manifest 升一版。只有带这份覆盖层的卷才用到它。
- 没有覆盖层的卷，推导结果和冻结产物要逐字节不变。回归时用现有的冻结 fixture 和本机缓存的封存卷重放，逐份比较 canonical digest 和四个学生版 PDF 的哈希。

### 6. 工具
- `detect-line-wrap-splits.mjs`：只检测，出清单。
- repair-from-walk：S1（跨页）不管材料是哪个版本，都改写覆盖层；新增 S2.line-wrap-split（同页），也写覆盖层。
- 上线后先试 2 份（一份浙江真题、一份 v4 模拟卷），软发布并核对 PDF 没问题，再批量做。真题的硬发布由 Owner 点。

## 不采用的做法
- **给每个旧信封分别升级**：v4、v7、v10、v14 各要一条升级路径和一套核验，面太大，以后还会出新版本。
- **重新导题，产出新材料**：约 61 份卷都要重新核对，等于小规模重导，而且旧讲评要整体迁移。
- **渲染层按规则推断合段**：数据和讲评引用对不上，以后也查不清，不采用。

## 影响
- 改动面：`server/paper-canonical/nck1MaterializationAdapter.mjs`（输入、digest、推导、合段执行）、`server/import-review/nck1AnalysisProjection.mjs`、`server/import-review/revisionProjection.mjs`（读取边车文件）、`finalizeComputation.mjs`、导入审核的文件白名单、`scripts/import-pipeline/review.mjs`、`freeze-products.mjs`、schema 文件、authority 生成脚本和标准 manifest。
- 风险：属于标准层改动，按高风险处理。要过 eqb-reviewer，并做第 5 条的逐字节回放。

## 实现记录（2026-12-18，和上面决策不同的地方）
实现在分支 `claude/bub-536-merge-paragraphs`。下面几处和原决策不一样，Fable 12-18 已认可：

1. **第 5 条不新增 authority，也不升标准 manifest。** authority 是按材料版本一条链选的，有十来处按版本列名单比对 manifest digest；如果做一个跨版本的 authority，这些名单都要改，风险比收益大。覆盖层改照 `spelling-review-v1` 的先例处理：作为可选输入进 `sourceDigest`、候选的 source 摘要和编译证据文档（inputKey `paragraph_join_review`），回放时由 `compiler.mjs` 按这个 inputKey 还原。没有覆盖层的卷，这几处都不出现，所以逐字节不变。
2. **第 2 条的核验分了两层。** 服务端（`server/paper-import/paragraphJoinReview.mjs`）只做结构核验，每条拒收都写明 join、片段和规则号：
   - R1–R3 信封和三个 digest；
   - F1–F9 片段：是同组顶层的 body 段落、只有一段文字、`source` 和 confirmation 里的条目定位逐字相同、不属于图表、没被材料自带的合段占用；
   - A1–A5 相邻关系：组内相邻、同一文档、按阅读顺序在同一页或相邻两页、`kind` 和实际页码一致、两半之间的 OCR 条目没有被任何块读成内容。
   缩进、末行写满、列表和标题排除这些版面判断，在写入覆盖层时由工具做（S1 用 `verifyParagraphJoin`，S2 用检测脚本），服务端不重算。
   **约束（Fable 12-18 验收时加）**：覆盖层只能由 repair-from-walk 的 S1 / S2 写入，不手写、不用别的脚本生成，因为版面判断只在这两个工具里做，服务端不重查。
3. **第 3 条的执行顺序。** 材料自带的两段合并保持原样不动，以保证没有覆盖层的卷不变。覆盖层的合并在 emphasis 和注释等逐段处理之后单独执行，支持 N 段，片段原有的 source span 引用都并到保留块上。讲评投影 `joinedAnalysisGroup` 改读 `effectiveParagraphJoins`，也就是材料自带的加覆盖层的，作为唯一的清单。
4. **第 4 条补了两类引用。** 一类是讲评正文里的 `[[blockId]]` 和 `[[blockId|引文]]`。另一类是被断点切开的定位句：原来停在上半段末尾或从下半段开头起，合段后补成完整的句子（浙江 2022 第 27 题）。
5. **工具层。** 完形和语法填空的段落一律跳过，原因写 BUB-537，不让整份失败。同一段落被拆成多行的多处，合成一条 N 段 join。

6. **eqb-reviewer 后补的四处（12-18）。**
   - 讲评 remap 只把「每段一条、字段全是文字」的条目合成一条（段落大意、补全原文）。长难句这类自带编号、题号和划线的条目，只把 paragraphId 改到保留段，不合并。
   - 工具算合并后文字时，段间空格的规则和服务端一致：边界上已有空白就不加。
   - 上段以「字母-」结尾（行末连字符断词）的这一版不合，跳过并写 BUB-537，避免合成 `well- known`。
   - A5 不再只比单个条目的定位：两半之间的 OCR 条目，只要中心落在任何正文块、题目（题干加选项）、写作任务或说明的区域里，就算内容，拒收。

已知没做的事：
- 来源引用边车没有 `producerVersion` 的旧模拟卷，候选 digest 一变就过不了现在的准入（`SOURCE_REFERENCES_PRODUCER_VERSION_INVALID`）。本机缓存的 15 份跨页目标里有 4 份这样。这次不修，准入也不放宽（Fable 定的），等以后补上 producerVersion 再处理。BUB-538。
- Agent API 的自然段编号只认材料自带的合段，覆盖层的合段在那里不合并。这和 compat paperAsset 一样，不影响学生页面和 PDF。BUB-539。
- 第 3 条说的「唯一清单」只对覆盖层成立。材料自带的合段仍按原条件执行（confirmation v3 或材料 v12/v16），讲评那边却不看这个条件，所以 v14 加 confirmation v2、又自带合段的卷，两边仍可能对不上；F2 也不让覆盖层去碰这些块。这次不改，是为了让没有覆盖层的卷逐字节不变。本机缓存里没有这样的卷；以后遇到要另开单，把材料自带合段的执行条件也放进 `effectiveParagraphJoins`。
- 合段后段落文字带强调标记的，服务端在编译时才拒收（C3），会整份失败；工具写入前只跑结构核验。批量时按单份处理，失败的单独看。

## 第二步：带空格号的段落（BUB-537，2026-12-19 Fable 定）

起因：Owner 12-19 指出巴蜀 2026-10 第二次的完形逐行断段。第一版合段批跳过了 18 份卷约 73 处完形、语法填空（和七选五）断行。

1. **服务端 F5/C3 放开空格号。** 段落只许有文字和空格号（`blank_ref`），至少一段非空文字；强调标记、图等照旧拒收。空格号原样搬进保留段，新加 C6：合并前后整个题组段落里空格号的个数、顺序、blankId 逐个相同。断点处的空文字片段跳过，按前面的文字判断要不要补空格（和讲评投影一致）。题号、答案不动（它们按 blankId 关联，不按段落）。
2. **断点贴着空格号也能合。** 去掉检测里「断点三个词内没有空格号」这条：空格号的下划线 OCR 多半不进行框，只会让末行显得更短、首行显得更靠右，版面检测只会更保守。断点在空格号一侧时，服务端把空格号当作没有空白的边界，补一个空格（「were ⏎ 47」→「were 47」）。
3. **下段以「(」开头可以合**（「£17.50 ⏎ ($23.20)」「(农产品)」）；(1)、(a)、(A)、(ii)、(一) 这类编号照旧不合。
4. **行末连字符保留，不加空格**（「AI- ⏎ generated」→「AI-generated」）。join 上新增可选字段 `noSpaceBefore`（片段序号），服务端只在标了的断点不加空格，并核验那里确实是「字母-」接小写（J4、C7）；没标的照旧，所以已上线的覆盖层逐字不变。工具对它合的每个连字符断点都标上，算讲评偏移用同一规则。下段只是后缀（「beauti- ⏎ ful」）的像断词，不自动合，交人工。命中的都写进合段理由，供抽查。
5. **讲评偏移按讲评投影的段落文字算**：空格号写成 `__N__`（语法填空按 `nck1AnalysisParagraphText` 加空格），每处 quote 逐字对上才合。
6. **接上早先的合段。** 早先一次返修合过的链，这次在它首尾接上新片段时，工具把两条链合成一条，替换掉旧的 join（沿用旧 joinId），不再因为「已在合段复核里」跳过。
