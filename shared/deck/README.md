# shared/deck：课件配方、页面生成、导出

课件台一期（Linear BUB-473，父单 BUB-394）。规格：项目文件 `openmaic-research/deck-phase1-spec.md`。
页面和交互在 `app/src/features/deck/`（BUB-474）。

## 文件

| 文件 | 内容 |
| --- | --- |
| `recipe.mjs` | 配方 v1 的常量、校验 `validateDeckRecipe`、元素 id 规则、答案点击步骤 `revealSteps` |
| `source.mjs` | `deckSourceFromPaper`：把卷子资产和讲评数据整理成生成函数吃的 `DeckSource`；`deckGroupKind` 判断这组题能不能做课件 |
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
