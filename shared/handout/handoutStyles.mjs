// 讲义台纸面的样式：屏幕和服务端 PDF 用同一份（打印样式和排版脚本放在一起管，小试第四节）。
// 版心、格和色板沿用獭石讲义 v2（分支 yps0yn handout-v2-styles.mjs）：A4，版心 170 × 250.3 mm，
// 基线单位 2.75pt（「格」），雾薄荷色板。
// 字：这一版正文和编者话都用卷面字（Termes + 思源宋体），站里已有、屏幕和 PDF 字形一致；
// v2 的思源黑体还没进仓库（要 Owner 点头），换字时只改 --zh。
//
// 片段 = .hd-frag（定位）> .hd-clip（截出块的一截）> .hd-block。
// 所有规则都挂在 .hd-doc 下面，不碰页面其他地方。块之间的间距用块自己的 padding-bottom，
// 不用 margin（外边距会和相邻块折叠，量出来的高度就不是摆上去的高度）。

export const HANDOUT_PAGE = Object.freeze({
  widthMm: 210,
  heightMm: 297,
  bodyTopMm: 22,
  bodyLeftMm: 20,
  bodyWidthMm: 170,
  bodyHeightMm: 250.3,
})

export const MM_TO_PX = 96 / 25.4
export const HANDOUT_BODY_HEIGHT_PX = HANDOUT_PAGE.bodyHeightMm * MM_TO_PX

export const HANDOUT_THEME_TOKENS = Object.freeze({
  // 雾薄荷（默认）：v2 色板原值。
  mist: {
    ink: '#191D18', muted: '#5D6B66', deep: '#2C6E56', mid: '#A8D9C6', soft: '#DDF1E8', hit: '#F2FAF6', line: '#BFE2D3',
    analysis: '#FCF0D2', caution: '#FBE3DA', cautionText: '#AD432C', answer: '#29424D', paper: '#FFFFFF',
  },
  // 黑白复印：所有浅底去掉、深色换墨色（四步做全）。
  mono: {
    ink: '#111111', muted: '#555555', deep: '#111111', mid: '#BBBBBB', soft: '#FFFFFF', hit: '#FFFFFF', line: '#999999',
    analysis: '#FFFFFF', caution: '#FFFFFF', cautionText: '#111111', answer: '#111111', paper: '#FFFFFF',
  },
  // 大字版：颜色同雾薄荷，字号另换（四步做全）。
  large: {
    ink: '#191D18', muted: '#4A5753', deep: '#2C6E56', mid: '#A8D9C6', soft: '#DDF1E8', hit: '#F2FAF6', line: '#BFE2D3',
    analysis: '#FCF0D2', caution: '#FBE3DA', cautionText: '#AD432C', answer: '#29424D', paper: '#FFFFFF',
  },
})

export function handoutThemeVars(theme = 'mist') {
  const c = HANDOUT_THEME_TOKENS[theme] || HANDOUT_THEME_TOKENS.mist
  return `--hd-ink: ${c.ink}; --hd-muted: ${c.muted}; --hd-deep: ${c.deep}; --hd-mid: ${c.mid}; --hd-soft: ${c.soft}; --hd-hit: ${c.hit}; --hd-line: ${c.line}; --hd-analysis: ${c.analysis}; --hd-caution: ${c.caution}; --hd-caution-text: ${c.cautionText}; --hd-answer: ${c.answer}; --hd-paper: ${c.paper};`
}

export const HANDOUT_CSS = `
.hd-doc {
  --g: 2.75pt;
  --zh: "EQB Termes", "EQB Source Han Serif", serif;
  --corpus: "EQB Termes", "EQB Source Han Serif", serif;
  color: var(--hd-ink);
  font: 400 10.5pt/16.5pt var(--zh);
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
  font-kerning: normal;
  text-rendering: geometricPrecision;
}
.hd-doc *, .hd-doc *::before, .hd-doc *::after { box-sizing: border-box; }
.hd-doc h1, .hd-doc h2, .hd-doc p { margin: 0; padding: 0; }

.hd-sheet {
  position: relative;
  width: ${HANDOUT_PAGE.widthMm}mm;
  height: ${HANDOUT_PAGE.heightMm}mm;
  overflow: hidden;
  background: var(--hd-paper);
}
.hd-sheet-body {
  position: absolute;
  top: ${HANDOUT_PAGE.bodyTopMm}mm;
  left: ${HANDOUT_PAGE.bodyLeftMm}mm;
  width: ${HANDOUT_PAGE.bodyWidthMm}mm;
  height: ${HANDOUT_PAGE.bodyHeightMm}mm;
}
.hd-doc .hd-frag {
  position: absolute;
  left: 0;
  right: 0;
}
/* overflow: clip 不让浏览器为了露出光标去滚这个框（hidden 会滚，截出来的那一截就错位了）。 */
.hd-clip { position: relative; height: 100%; overflow: hidden; overflow: clip; }
.hd-clip > .hd-block { position: relative; }

/* 页脚：页码居中；第一页右上角班级姓名行。 */
.hd-folio {
  position: absolute;
  bottom: 10mm;
  left: 0;
  right: 0;
  text-align: center;
  color: var(--hd-muted);
  font: 400 9pt/13.75pt var(--zh);
}
.hd-nameline {
  position: absolute;
  top: 12mm;
  right: 20mm;
  color: var(--hd-muted);
  font: 400 9pt/13.75pt var(--zh);
  white-space: pre;
}

/* 块：外层 .hd-block 管间距，里层 .hd-pm 对应编辑器的 ProseMirror 根。 */
.hd-block { display: flow-root; }
.hd-pm { white-space: pre-wrap; word-wrap: break-word; overflow-wrap: break-word; outline: none; }
.hd-block--text { padding-bottom: calc(2 * var(--g)); }
.hd-block--h1 { padding-bottom: calc(4 * var(--g)); }
.hd-block--h2 { padding-top: calc(2 * var(--g)); padding-bottom: calc(2 * var(--g)); }

.hd-p { font: 400 10.5pt/16.5pt var(--zh); text-align: justify; }
.hd-h1 { font: 700 18pt/27.5pt var(--zh); color: var(--hd-ink); letter-spacing: 0.02em; }
.hd-h2 { font: 700 12pt/19.25pt var(--zh); color: var(--hd-deep); }

/* 记号 */
.hd-doc strong { font-weight: 700; }
.hd-doc u { text-decoration: underline; text-decoration-thickness: 0.6pt; text-underline-offset: 2.5pt; }
.hd-doc em.hd-dot { font-style: normal; text-emphasis: filled dot var(--hd-deep); text-emphasis-position: under right; -webkit-text-emphasis: filled dot var(--hd-deep); -webkit-text-emphasis-position: under right; }
.hd-doc mark.hd-hl { background: var(--hd-soft); color: inherit; }
.hd-doc .hd-blank { border-bottom: 0.75pt solid var(--hd-ink); }

@media print {
  .hd-doc .hd-sheet { break-after: page; }
}
`
