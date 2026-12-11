# shared/deck：课件配方、页面生成、导出

课件台一期（Linear BUB-473，父单 BUB-394）。规格：项目文件 `openmaic-research/deck-phase1-spec.md`。
页面和交互在 `app/src/features/deck/`（BUB-474）。

## 文件

| 文件 | 内容 |
| --- | --- |
| `recipe.mjs` | 配方 v1 的常量、校验 `validateDeckRecipe`、元素 id 规则、答案点击步骤 `revealSteps` |
| `groupKind.mjs` | `deckGroupKind`：这组题能不能做课件。不带依赖，整卷页静态引这个，别引 source.mjs |
| `source.mjs` | `deckSourceFromPaper`：把卷子资产和讲评数据整理成生成函数吃的 `DeckSource`（引了讲评分句 shared/analysis/readingProse.mjs，只在课件台的代码块里加载） |
| `generate.mjs` | 十种页面的生成：`deckPageKindOptions`（开始页列表）、`generateDeckRecipe`（一键生成）、`generatePagesOfKind`（加一页）、`regenerateDeckPage`（重新生成这一页）、文字页和空白页 |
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
- 原卷划线、加粗：资产的段落是纯文字，划线只在规范卷投影（canonicalGroup）里有；调用方给了才画。
  整段是图表记号 `[表:…]` / `[图:…]` 时印「〔表格：见原卷〕」「〔图：见原卷〕」。
- 「扫码回到题库」页只在给了 qrImage（先用 loadDeckQrImage 生成）时出；没图就不出这一页。
- 干扰项错因行多时分页，每页 ref 带 part。语法当堂练的页标题是「逐句填空」，「点一下显示答案」只写在备注里。

## 导出

- 页面尺寸默认宽屏 13.333 × 7.5 英寸（PowerPoint、WPS 新建演示的默认），老师把页复制进自己的课件不会缩小；
  `size: 'standard'` 是导出器原样 10 × 5.625。导出器 0.1.0 不能直接指定页面尺寸：传 ratioPx2Inch = 75，再改 presentation.xml。
- 导出器（pptxgenjs）给一段里每个 run 都写一个 `<a:pPr>`，不合 OOXML，PowerPoint 可能提示修复；重打包时每段只留段首那个。

## 接清华编辑器（app/src/features/deck/openmaic/）

| 文件 | 内容 |
| --- | --- |
| `DeckEditorCanvas.tsx` | 编辑画布（`EditableSlideCanvasWithUI`，受控；只开文本框、表格、线条、背景四种插入；设了 `elementIdPrefix`）。默认导出，页面用 `React.lazy` 加载 |
| `DeckSlideView.tsx` | 只读画一页（缩略图、放映、窄屏预览），可藏答案。默认导出，`React.lazy` 加载 |
| `history.ts` | 每页一份撤销历史：`createDeckPageHistory`、`applyDeckTransaction`、`undoDeck`、`redoDeck`、`currentDeckSlide` |
| `exportDeps.ts` | `loadDeckExportDeps()`：点导出时才加载三个库 |
| `deck-editor.css` | 只给编辑器的 Tailwind 工具类（无 preflight、`source(none)`），容器类 `.eqb-deck-scope`，主色变量 |

依赖版本写死（`app/package.json` 不带 `^`），升级单独开工单。不改 `node_modules`，不 fork。
不引 `@openmaic/renderer/fonts.css`（站外字体）。

- `@openmaic/renderer` 的 peer 依赖 `echarts`、`shiki` 不装：一期不插图表和代码块，两者只在画这两类元素时按需加载；
  构建没有未解析警告（BUB-473 实测）。以后开放图表、代码块时再装并写死版本。
- 画布选中框颜色 `--maic-editor-selection-color` 先写死全站选中线雾蓝 `#1F5A7A`；草稿卷新骨架的选中线令牌上 main 后换成令牌。
- 编辑画布、只读画页都撑满父元素（`width/height: 100%`），父元素要给出大小（如 `aspect-ratio: 16 / 9`）。
- 复制粘贴走编辑器自己的剪贴板：选中元素（不在文字编辑里）按 Ctrl/⌘+C、V；粘贴出的元素 id 经 `host.createElementId` 是 `u:`。
