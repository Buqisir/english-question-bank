# UI 协作

视觉规则见 [DESIGN.md](../../DESIGN.md)，验证和审查见 [AGENTS.md](../../AGENTS.md#verify-the-changed-risk)。

## 灰区文件

`SevenChoicesAnalysisPanel.tsx`、`DraftPaperWorkbench.tsx`、
`PaperIntelligencePaperSurfaceHarness.tsx` 可做纯展示调整。纯展示任务不得改 reducers、
状态契约、取数、URL 状态、适配器输入输出或跨组件同步。

## 改动与验证

- 普通 UI 由实现者自审并跑 UI pack。可见改动在准确页面实点，部署后交 Owner QA。
- 按实际影响核对交互、布局、滚动和响应式。涉及共享 PaperSurface、Print 或 PDF
  输出时按根规则审查，并查看真实三面产物。
- 同一 UI 工作树同时只设一个顶层写任务。

## 写 CSS 与 token 的纪律

- **禁止现场兜底**。缺 token 时在 [设计缺口](../design-gaps.md) 记下日期、位置、期望值
  和权宜方案，等 Owner 确认。权宜方案注明实际用值及所在行。
- **覆盖顺序显式化**。多个 class 在同一元素上出现非显而易见的覆盖时，在后写的
  规则注释中注明覆盖哪条规则以及原因。
- 改颜色 token 时同步更新钉死该颜色的 CI 断言。

## 写交互代码的纪律

- **监听用户输入要连卷面 iframe 一起挂**（Owner 2026-12-06 定）。在 `window` 上监听
  滚轮、触摸、指针、键盘来判断「用户自己在动」的代码，必须同时挂到所有卷面 iframe 的
  `contentWindow` 上，iframe 换掉时重新挂。起因：3a9d92a8 之前，草稿卷落地滚动只在
  `window` 上听滚轮，鼠标停在卷面上滚时事件进了 iframe，页面每 0.45 秒被拉回一次。
  修法是草稿卷的 `listenUserScrollIntent`（BUB-376 分支，3a9d92a8），以后抽成 shared-ui
  的共用钩子。
