# 语法单空题库入口一：找题页「语法考点」+ 草稿卷「单句语法填空」块（交付说明）

线程 B 实现，规划线程验收（2026-12-10 PT）。和单空题库接口（api-v1.md）一样，都在开关 `QUESTION_BANK_GRAMMAR_SINGLE_BLANK` 后面，默认关。

## 打开开关的前置条件（三条齐了才向 Owner 申请开）

1. 草稿卷工作台能显示和操作这种块：移动、移除、撤销、前置分页、分页建议、移除已下线的题。这一步要等草稿卷新骨架进 main 后再补。在那之前，只放了块的草稿卷，工作台会显示「还没有题组」，导出却会印出块。
2. 生产上 600 个空的质检写完（`qc-v1.json` 里没有成批的待质检）。
3. 规划线程和 Owner 在真机上看过：电脑和手机的找题页、现在练，还有草稿卷导出的学生卷和答案。

开关关着时，学生接口返回 404，块里的题全部按「已下线」处理：导出跳过，不占题号。块的存储接口不看开关。

## 有什么

- 找题页「语法考点」视图（`?view=grammar-points&node=`），左栏是四层考点树，用共享组件 TreeNav。手机上逐层点进去看。
- 「现在练」：一组最多 10 道，两步揭晓，不记作答。
- 「做成练习纸」→ 预览 →「放进草稿卷」：存成一个块，放进 `draft_paper_blocks`，kind 是 `grammar-single-blank`，payload 为 `{ itemIds ≤ 50, answersAtEnd, showFacetHeadings }`。
- 讲评栏「同考点的空」：老链接带 facet 和 route，进来后自动换成考点树上的节点。

## 导出规则（规划线程 12-10 定）

- 块自成一部分，部分序号和题组一起排；标题下印一行作答说明。
  - 整张卷只有这一个块时，不印部分标题。
  - 单卷草稿卷保留原卷的部分标题，块的标题只印「单句语法填空」，不带「第X部分」。
- 题号接着全卷连续编号；已下线的题跳过，不占号。
- 块里只有一个考点时，考点名接在部分标题后面。有多个考点时，按考点印小标题（showFacetHeadings）；关掉后照勾的顺序排。
- 学生卷：answersAtEnd 的答案页放在全卷最后，另起一页。每道题给答案（多个答案用「/」连）、思考点，下面一行小字「考点 · 路线 · 出处」。
- 教师卷：答案和思考点印在每道题下面。答案 PDF：按题号把这一节插在对应位置。
- 带上文的题不拆页；超过约半页（1500 字符）的才允许断开。实测数见 `contentBlockPrint.mjs`。
- 出处一行由 `shared/grammar-single-blank/sourceLine.mjs` 给出（找题页和导出共用）：卷名用单空题库 sources[].title，也就是全站共用的 `shared/paper-title/shortPaperTitle` 短名，这里只拼「第 N 题」「等 N 套」。

## 代码

- 渲染：`server/draft-paper/contentBlockPrint.mjs`。题面那一节必须正好是 `<section class="question-group">`，分页 DOM 契约靠这个标签数题组。
- 存储和顺序：`server/draft-paper/draftPaperBlocks.mjs`，`draftPaperStore.mjs` 里的 resolveDraftContentBlocks 和 spliceContentBlocks。
- 检查：`scripts/verify-draft-paper-blocks.mjs`（存储和 HTML），`scripts/verify-draft-paper-numbering.mjs`（真分页渲染：题号、DOM 契约、答案 PDF、块前分页）。
