# shared/deck：课件配方、页面生成、导出

课件台一期（Linear BUB-473，父单 BUB-394）。规格：项目文件 `openmaic-research/deck-phase1-spec.md`。
页面和交互在 `app/src/features/deck/`（BUB-474）。

## 文件

| 文件 | 内容 |
| --- | --- |
| `recipe.mjs` | 配方 v1 的常量、校验 `validateDeckRecipe`、元素 id 规则、答案点击步骤 `revealSteps`、放映到第几步藏哪些 `hiddenAtStep` |
| `groupKind.mjs` | `deckGroupKind`：这组题能不能做课件。不带依赖，整卷页静态引这个，别引 source.mjs |
| `source.mjs` | `deckSourceFromPaper`：把卷子资产和讲评数据整理成生成函数吃的 `DeckSource`（引了讲评分句 shared/analysis/readingProse.mjs，只在课件台的代码块里加载） |
| `generate.mjs` | 十种页面的生成：`deckPageKindOptions`（开始页列表）、`generateDeckRecipe`（一键生成）、`generatePagesOfKind`（加一页）、`regenerateDeckPage`（重新生成这一页）、文字页和空白页 |
| `flow.mjs` | `reflow`：改字让一个文本框变高时，下面的内容往下让 |
| `measure.mjs` | 文字测量（可注入）：Node 里用估算，浏览器里用 canvas |
| `export.mjs` | `exportDeckPptx`：@openmaic/exporter 出 pptx，补「点击出现」，DEFLATE 重新打包 |

每个 `.mjs` 旁边的 `.d.mts` 是类型和逐项说明。

## 约定

- 纯 ESM，不 import 第三方包。导出用到的 `@openmaic/exporter`、`@openmaic/dsl`、`jszip` 由调用方注入
  （浏览器：`app/src/features/deck/openmaic/exportDeps.ts`；Node 检查：从 `app/node_modules` 取）。
- 全站只有 `app/src/features/deck/openmaic/` 能 import `@openmaic/*`（`scripts/verify-deck.mjs` 检查）。
- 画布 1000 × 562.5，所有块绝对定位。生成的元素 id 是 `g:<角色>:<序号>`，老师加的是 `u:<随机串>`。
- 答案元素同一 `<序号>` 一次点击一起出现，序号小的先出现（`revealSteps`）。
- 运行时不调模型；数据只来自来源页面已有的只读接口。
- 语法填空的空还没有共享指纹规则（`shared/content-fingerprint` 里 grammar-fill 为 null），
  这里先用同样的规范化（`normalizeContentText`）加 sha256，等共享规则定了再换。
- 文本块内容是 HTML，一期只存本机。以后存服务器前必须在服务端清洗（另开工单）。

## 取数和版式规则（Fable 12-11 验收意见）

- 中英混排按字符切 run：英文、数字、半角标点用 Times New Roman，中文和全角标点用微软雅黑；测量用同一份切分。
  表格格子例外：导出器把格子文字压成纯文本，一格只能一种字体（按列定，英文列 Times）。
- 段落位置和讲评册同一套（shared/analysis/readingProse.mjs 的 passagePlace，讲评册和讲评屏也用它）：标题、小标题不算段，分节文章用小标题。
- 讲评文字里的段落记号 `[[paragraphId]]`、`[[paragraphId|原文词]]` 换成段落位置（再加「首句」等），不会印到页上和备注里
  （用 shared/analysis/readingProse.mjs 的 PARAGRAPH_TOKEN 和分句，和讲评册一致）。
- 原卷换页断开的段先按规范卷接上（ADR-0031，shared/analysis/joinedPassage.mjs），再整理题目、依据和结构；讲评写着后半段旧 id 的也认。
- 讲评和原文、答案对不上的地方（引文找不到、答案不一致、没有答案）记在 `DeckSource.unplaced`，
  开始页「讲评有 N 处要核对」列出来，取数层也打到控制台（`[deck-unplaced]`），不印到课件上。内容错只在讲评里改，改完重新生成就对。
  讲解手写的「第 N 段」和出处不同段不算错：12-28 查过线上 343 份卷，写错的 0 处，都是有意说另一段。
- 选项是图的题：四张图嵌进题目页，先用清晰版；太大或格式 PowerPoint 不认时写「〔图：见原卷〕」。指纹用图的编号，文字选项的指纹规则不变。
- 原卷划线、加粗：资产的段落是纯文字，划线只在规范卷投影（canonicalGroup）里有；调用方给了才画。
  整段是图表记号 `[表:…]` / `[图:…]` 时印「〔表格：见原卷〕」「〔图：见原卷〕」。
- 「扫码回到题库」页只在给了 qrImage（先用 loadDeckQrImage 生成）时出；没图就不出这一页。
- 每题一页（BUB-516，Owner 12-28 看过第十版）从上到下是原文、题干、选项 2×2（英文加中文）、讲解卡，全部来自已有讲评，不新造字：
  - 点击顺序：题干定位标黄（有才出）→ 依据标绿 → 答案和四个标签 → A–D 逐项讲。没有内容的步不占一次点击。
  - 讲解卡四张占同一个地方，讲到下一项时上一张连同箭头、错项标色一起收起（`isTransientRevealId`）；放映、PPT、「显示答案」都按 `hiddenAtStep` 这一条规矩。课件台显示答案时用「讲 A–讲 D」翻到那一张来改。
  - 依据在几段就摆几段，中间用省略号；字从 28 往下缩，还放不下才少摆依据前后的句子；依据长到怎么都放不下时只出题目和答案，不抛错。
  - 错项出处不在这页上时，讲解卡写「原文（第 N 段）」并带上那几个词；对照条两边的词要真在选项、原文里才出。
  - 答案栏和讲评说的不是同一个选项、或卷子没有答案时，这题不出讲解；考点那句话会点出答案，和答案一起出来。
- 标色块要对上字：原文、题干、选项三种框（`DECK_EXACT_LINE_ROLES`）在 PPT 里改成固定行距（`exactLineSpacing`），画布里中文字的行高收到 1。导出器原来写百分比，各字体行高不同，块会一行行错开。
- 老师把字改长、框自动变高时，下面的内容一行行往下让，不压字（`flow.mjs`，编辑器的 `history.ts` 调用；所有页型的生成文本框都一样）。
  放得下时行距不变，放不下先收行距；再不够就让最下面的伸出页底，由老师调小字号。每题一页本来就排满，多一行能放下，多两行以上讲解卡多半会伸出去。
  页脚不动，老师自己加的框不推别人。原来的位置记在这一页的 `slide.flowRest`（跟着撤销、保存走），字删回去就回到原处；老师拖过、加过、删过元素后以新位置为准。
  标色块按生成时的字摆，在标色的字前面加字，色块不会跟着挪。
- 干扰项错因默认不勾（错因已经在每题一页上），行多时分页，每页 ref 带 part。语法当堂练的页标题是「逐句填空」，「点一下显示答案」只写在备注里。

## 导出

- 页面尺寸默认宽屏 13.333 × 7.5 英寸（PowerPoint、WPS 新建演示的默认），老师把页复制进自己的课件不会缩小；
  `size: 'standard'` 是导出器原样 10 × 5.625。导出器 0.1.0 不能直接指定页面尺寸：传 ratioPx2Inch = 75，再改 presentation.xml。
- 导出器（pptxgenjs）给一段里每个 run 都写一个 `<a:pPr>`，不合 OOXML，PowerPoint 可能提示修复；重打包时每段只留段首那个。

## 导出代码块里的第三方包和许可证（做许可声明用）

点「导出 PPT」时才加载的代码块（exportDeps.ts 动态引入的 @openmaic/exporter/pptx、@openmaic/dsl、jszip）。
12-11 用 Vite 对这三个入口单独打包、按模块统计实际打进去的包（压缩前字节数，已实测）：

| 包 | 版本 | 许可证 | 打进去约 | 说明 |
|---|---|---|---|---|
| @openmaic/exporter | 0.1.0 | MIT | 468 KB | 含下面两份内嵌（vendored）代码 |
| ├ pptxgenjs（内嵌，dist/vendor/pptxgenjs.mjs） | 3.x | MIT | | 许可全文在 dist/vendor/pptxgenjs-LICENSE |
| └ mathml2omml（内嵌，dist/vendor/mathml2omml.mjs） | — | **LGPL-3.0-or-later** | | 公式转 Office 数学；pptx.js 静态引入，所以会进导出代码块。许可全文在 dist/vendor/mathml2omml-source/LICENSE，源码也在该目录 |
| temml | 0.13.5 | MIT | 329 KB | LaTeX → MathML |
| jszip | 3.10.2 | MIT 或 GPL-3.0-or-later（二选一，按 MIT 用） | 132 KB | 浏览器版本身已内嵌 pako 1.0.11（MIT AND Zlib）、lie 3.3.0（MIT）、immediate 3.0.6（MIT）、setimmediate 1.0.5（MIT） |
| svg-pathdata | 8.0.0 | MIT | 38 KB | |
| entities | 6.x / 9.x | BSD-2-Clause | 26 KB | |
| tinycolor2 | 1.6.0 | MIT | 25 KB | |
| uqr | 0.1.3 | MIT | 19 KB | 二维码 |
| @openmaic/geometry | 0.1.1 | MIT | 14 KB | |
| @openmaic/dsl | 0.14.0 | MIT | 10 KB | |
| svg-arc-to-cubic-bezier | 3.2.0 | ISC | 5 KB | |

Owner 12-10 定：mathml2omml 保留并附许可声明。许可声明放在 `app/public/licenses/deck-export/`（站点上是 `/licenses/deck-export/`）：
`THIRD-PARTY-NOTICES.txt`（上表各包的许可全文）、`LGPL-3.0.txt`、`GPL-3.0.txt`、`mathml2omml-source.tar.gz`（exporter 0.1.0 里随包的 mathml2omml 源码原样打包）。
升级 @openmaic/exporter 或导出代码块多打进新包时，要重新统计并更新这一节和那个目录；verify-deck 会核对目录里这几个文件都在、声明里列了上表每个包。
导出代码块是单独按需加载的模块，没有和站点其他代码合在一起。

## 接清华编辑器（app/src/features/deck/openmaic/）

| 文件 | 内容 |
| --- | --- |
| `DeckEditorCanvas.tsx` | 编辑画布（`EditableSlideCanvasWithUI`，受控；只开文本框、表格、线条、背景四种插入；设了 `elementIdPrefix`）。默认导出，页面用 `React.lazy` 加载 |
| `DeckSlideView.tsx` | 只读画一页（缩略图、放映、窄屏预览），可藏答案。默认导出，`React.lazy` 加载 |
| `history.ts` | 每页一份撤销历史，框变高时顺手把下面的内容往下推：`createDeckPageHistory`、`applyDeckTransaction`、`undoDeck`、`redoDeck`、`currentDeckSlide` |
| `exportDeps.ts` | `loadDeckExportDeps()`：点导出时才加载三个库 |
| `deck-editor.css` | 只给编辑器的 Tailwind 工具类（无 preflight、`source(none)`），容器类 `.eqb-deck-scope`，主色变量 |

依赖版本写死（`app/package.json` 不带 `^`），升级单独开工单。不改 `node_modules`，不 fork。
不引 `@openmaic/renderer/fonts.css`（站外字体）。

- `@openmaic/renderer` 的 peer 依赖 `echarts`、`shiki` 不装：一期不插图表和代码块，两者只在画这两类元素时按需加载；
  构建没有未解析警告（BUB-473 实测）。以后开放图表、代码块时再装并写死版本。
- 画布选中框颜色 `--maic-editor-selection-color` 先写死全站选中线雾蓝 `#1F5A7A`；草稿卷新骨架的选中线令牌上 main 后换成令牌。
- 编辑画布、只读画页都撑满父元素（`width/height: 100%`），父元素要给出大小（如 `aspect-ratio: 16 / 9`）。
- 复制粘贴走编辑器自己的剪贴板：选中元素（不在文字编辑里）按 Ctrl/⌘+C、V；粘贴出的元素 id 经 `host.createElementId` 是 `u:`。

## 课件台页面（app/src/features/deck/，BUB-474）

入口：整卷页题组操作条和题组详情的「做成课件」（只对 staff）→ `?view=deck&paperId=…&groupId=…`。
宽度 ≤ 900px 只给只读预览和导出，不下载编辑器。课件存在本机 IndexedDB（`eqb-deck`），不上服务器。
二维码只给 `https://` 地址做（本地 `http://127.0.0.1` 开发时开始页没有「扫码」页，属正常）。
检查：`scripts/verify-deck-workbench.mjs`（真浏览器走一遍）、`scripts/verify-deck-bundle.mjs`（代码块边界和体积）。

已知问题（编辑器内核的行为，一期不改内核，Fable 12-11 定）：

- 框选要从空白处慢慢拖才起效；一下子拖过去选不中。
- Shift 点选两个元素后按 Delete 只删掉一个。
- 从 Word 粘贴文字会带着 Word 的字体、颜色、字号（只去掉了 mso 类名）。
- 讲课备注在课件台里看不到也改不了，只在导出的 PPT 里有。
- 线上（https）每次打开课件台都会先加载导出代码块（约 100 KB gz）生成二维码，再出开始页：没有二维码图就不出「扫码」页，所以要先取。
- 本机保存的键只有 paperId + groupId，不分账号：共用电脑换账号仍能看到上一个人做的课件（一期只给 staff，先这样）。
