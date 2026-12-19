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
  // 半宽并排：两块各 82mm，中间空 6mm。
  halfWidthMm: 82,
  colGapMm: 6,
})

export const MM_TO_PX = 96 / 25.4
export const HANDOUT_BODY_HEIGHT_PX = HANDOUT_PAGE.bodyHeightMm * MM_TO_PX
export const HANDOUT_HALF_WIDTH_PX = HANDOUT_PAGE.halfWidthMm * MM_TO_PX
export const HANDOUT_COL2_X_PX = (HANDOUT_PAGE.halfWidthMm + HANDOUT_PAGE.colGapMm) * MM_TO_PX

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

// 标题字（宋体 / 黑体）：黑体字体文件不进仓库，只在演示站放（Fable 2026-12-18：做成标题字档给 Owner 对着选）。
// 字体在 /fonts/handout/handout-sans.woff2（演示站有），PDF 时由服务端按环境变量给的文件内联。没有文件就回退系统黑体。
export const HANDOUT_SANS_FAMILY = 'EQB Handout Sans'

export const HANDOUT_CSS = `
.hd-doc { ${handoutThemeVars('mist')} }
.hd-doc[data-hd-theme='mono'] { ${handoutThemeVars('mono')} }
.hd-doc[data-hd-theme='large'] { ${handoutThemeVars('large')} }
.hd-doc {
  --g: 2.75pt;
  --zh: "EQB Termes", "EQB Source Han Serif", serif;
  --corpus: "EQB Termes", "EQB Source Han Serif", serif;
  --head: var(--zh);
  color: var(--hd-ink);
  font: 400 10.5pt/16.5pt var(--zh);
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
  font-kerning: normal;
  text-rendering: geometricPrecision;
}
.hd-doc[data-hd-head='sans'] { --head: "EQB Termes", "${HANDOUT_SANS_FAMILY}", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif; }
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
.hd-chrome { position: absolute; inset: 0; pointer-events: none; }
.hd-header, .hd-footer {
  position: absolute;
  left: ${HANDOUT_PAGE.bodyLeftMm}mm;
  max-width: 110mm;
  overflow: hidden;
  color: var(--hd-muted);
  font: 400 9pt/13.75pt var(--zh);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.hd-header { top: 12mm; }
.hd-footer { bottom: 10mm; }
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
.hd-h1 { font: 700 18pt/27.5pt var(--head); color: var(--hd-ink); letter-spacing: 0.02em; }
.hd-h2 { font: 700 12pt/19.25pt var(--head); color: var(--hd-deep); }

/* 记号 */
.hd-doc strong { font-weight: 700; }
.hd-doc u { text-decoration: underline; text-decoration-thickness: 0.6pt; text-underline-offset: 2.5pt; }
.hd-doc em.hd-dot { font-style: normal; text-emphasis: filled dot var(--hd-deep); text-emphasis-position: under right; -webkit-text-emphasis: filled dot var(--hd-deep); -webkit-text-emphasis-position: under right; }
.hd-doc mark.hd-hl { background: var(--hd-soft); color: inherit; }
.hd-doc .hd-blank { border-bottom: 0.75pt solid var(--hd-ink); }


/* ---------- 第 2 步：列表、构件、文本框 ---------- */

/* 间距档位：块自己的 padding-bottom。文字块 紧 1 格 / 标准 2 格 / 松 4 格；构件 紧 2 / 标准 4 / 松 6。 */
.hd-block--text.hd-sp-tight { padding-bottom: var(--g); }
.hd-block--text.hd-sp-loose { padding-bottom: calc(4 * var(--g)); }
.hd-block--box, .hd-block--example, .hd-block--table, .hd-block--writing { padding-bottom: calc(4 * var(--g)); }
.hd-block.hd-sp-tight:not(.hd-block--text) { padding-bottom: calc(2 * var(--g)); }
.hd-block.hd-sp-loose:not(.hd-block--text) { padding-bottom: calc(6 * var(--g)); }
.hd-block.hd-half { width: ${HANDOUT_PAGE.halfWidthMm}mm; }

/* 列表：圆点和编号挂在左边 5mm 里。号由排版数好写在 data-n 上（片段是分开定位的，CSS 计数器数不对）。 */
.hd-li { position: relative; padding-left: 5mm; }
.hd-li::before { position: absolute; left: 0; top: 0; width: 5mm; color: var(--hd-deep); font: 700 10.5pt/16.5pt var(--corpus); }
.hd-li--bullet::before { content: '•'; padding-left: 1mm; }
.hd-li--number::before { content: attr(data-n); }

/* 颜色档位 → 构件用的三种色。 */
.hd-block { --bx-deep: var(--hd-deep); --bx-soft: var(--hd-soft); --bx-line: var(--hd-line); --bx-hit: var(--hd-hit); }
.hd-c-amber { --bx-deep: #8A5A12; --bx-soft: #FCF0D2; --bx-line: #EFD9A2; --bx-hit: #FEF8EA; }
.hd-c-coral { --bx-deep: #AD432C; --bx-soft: #FBE3DA; --bx-line: #F2C3B3; --bx-hit: #FDF2EE; }
.hd-c-slate { --bx-deep: #29424D; --bx-soft: #E2ECF0; --bx-line: #BACCD4; --bx-hit: #F2F7F9; }
.hd-c-gray { --bx-deep: #3F4743; --bx-soft: #EEF0EF; --bx-line: #CDD2CF; --bx-hit: #F7F8F7; }

/* 能改的一栏 */
.hd-f { min-height: 16.5pt; }
.hd-f .hd-p + .hd-p { margin-top: var(--g); }
/* 框里整段加粗的小标题（听力段标题、解析题号行）和上一段分开：多留出一段间距（规划 12-19 第二轮复验 2）。 */
.hd-box-body .hd-p + .hd-p--label { margin-top: calc(3 * var(--g)); }

/* 盒子：知识框、易错提醒、色块面板 */
.hd-box { position: relative; padding: calc(3 * var(--g)) 4mm; border-radius: 7pt; }
.hd-box-title .hd-p { font-weight: 700; font-family: var(--head); color: var(--bx-deep); text-align: start; }
.hd-box-title { margin-bottom: var(--g); }
.hd-box--kbox.hd-st-soft .hd-box { background: var(--bx-soft); border: 0.75pt solid var(--bx-line); }
.hd-box--kbox.hd-st-line .hd-box { background: var(--hd-paper); border: 0.75pt solid var(--bx-deep); }
.hd-box--kbox.hd-st-tab { padding-top: 8pt; }
.hd-box--kbox.hd-st-tab .hd-box { padding-top: calc(4 * var(--g)); border: 0.75pt solid var(--bx-line); background: var(--bx-hit); }
/* 标签式：标题压在上边框上，底色只是把边框断开（上半纸色、下半框色），不是实心色块。 */
.hd-box--kbox.hd-st-tab .hd-box-title { position: absolute; top: -8pt; left: 4mm; margin: 0; padding: 0 1.5mm; background: linear-gradient(var(--hd-paper) 50%, var(--bx-hit) 50%); }
.hd-box--kbox.hd-st-tab .hd-box-title .hd-p { color: var(--bx-deep); font: 700 9.5pt/16pt var(--zh); }
.hd-box--caution .hd-box { border-left: 3pt solid var(--hd-caution-text); border-radius: 0 7pt 7pt 0; }
.hd-box--caution.hd-st-soft .hd-box { background: var(--hd-caution); }
.hd-box--caution.hd-st-bar .hd-box { padding-top: var(--g); padding-bottom: var(--g); }
.hd-box--caution .hd-box-title .hd-p { color: var(--hd-caution-text); }
.hd-box--panel.hd-st-soft .hd-box { background: var(--bx-soft); }
.hd-box--panel.hd-st-solid .hd-box { background: var(--bx-deep); color: var(--hd-paper); }
.hd-box--panel.hd-st-solid .hd-box-title .hd-p { color: var(--hd-paper); }
.hd-box--panel.hd-st-solid mark.hd-hl { background: rgb(255 255 255 / 0.22); }

/* 例题卡：题面在上，解析在下（v2 的例题卡）。 */
.hd-ex { overflow: hidden; border: 0.75pt solid var(--hd-line); border-radius: 8pt; }
.hd-ex-top { padding: calc(2 * var(--g)) 4mm; }
.hd-ex-meta { display: flex; align-items: baseline; gap: 2mm; }
.hd-ex-label .hd-p { color: var(--hd-deep); font-weight: 700; text-align: start; }
.hd-ex-source { flex: 1 1 auto; }
.hd-ex-source .hd-p { color: var(--hd-muted); font: 400 9pt/16.5pt var(--zh); }
.hd-ex-label { flex: none; min-width: 6mm; }
.hd-ex-ana { padding: calc(2 * var(--g)) 4mm calc(3 * var(--g)); border-top: 0.75pt solid #EFD9A2; background: var(--hd-analysis); }
/* 「解析」：不带底的加重字（Owner：实心色块标签不上卷面）。 */
.hd-ex-tag { display: block; margin-bottom: calc(0.5 * var(--g)); color: #8A5A12; font: 700 9.5pt/16pt var(--zh); user-select: none; }
.hd-block--example.hd-st-plain .hd-ex { border: 0; border-radius: 0; }
.hd-block--example.hd-st-plain .hd-ex-top { padding: 0; }
.hd-block--example.hd-st-plain .hd-ex-ana { margin-top: var(--g); padding: var(--g) 0 var(--g) 4mm; border-top: 0; border-left: 2pt solid #E2B95A; background: none; }

/* 表格 */
.hd-tb { width: 100%; border-collapse: collapse; table-layout: fixed; }
.hd-tb td { padding: var(--g) 2mm; border-bottom: 0.5pt solid var(--bx-line); vertical-align: top; }
.hd-tb .hd-tb-head td { background: var(--bx-soft); }
.hd-tb .hd-tb-head .hd-p { color: var(--bx-deep); font-weight: 700; font-size: 9.5pt; }
.hd-tb .hd-p { text-align: start; }
.hd-block--table.hd-st-grid .hd-tb td { border: 0.5pt solid var(--bx-line); }

/* 站内资源块（第 3 步）：引用原题的快照，样子跟正文一路，按行跨页（不画外框，拆开不会断框）。 */
.hd-block--res { padding-bottom: calc(3 * var(--g)); }
.hd-res-head { display: flex; align-items: baseline; gap: 3mm; padding-bottom: var(--g); }
.hd-res-title { color: var(--hd-deep); font: 700 10.5pt/16.5pt var(--head); }
.hd-res-source { color: var(--hd-muted); font: 400 9pt/16.5pt var(--zh); }
.hd-rp { margin: 0; font: 400 10.5pt/16.5pt var(--zh); text-align: justify; white-space: pre-wrap; }
.hd-rp:empty::before { content: '\\200b'; }
.hd-res-p { text-indent: 1.5em; }
.hd-res-q { margin-top: var(--g); text-indent: 0; }
.hd-res-q:first-of-type { margin-top: 0; }
.hd-res-p + .hd-res-q, .hd-res-o + .hd-res-q { margin-top: calc(2 * var(--g)); }
.hd-res .hd-res-o { padding-left: 5mm; text-indent: 0; text-align: start; }
.hd-res .hd-res-w { padding-left: 5mm; text-indent: -5mm; text-align: start; }
.hd-res-wgrid { display: grid; grid-template-columns: 1fr 1fr; column-gap: 8mm; }
.hd-res-h { margin-top: calc(2 * var(--g)); color: var(--hd-deep); font-weight: 700; text-indent: 0; text-align: start; }
.hd-res-h:first-of-type { margin-top: 0; }
.hd-res-a { text-indent: 0; text-align: start; }
.hd-res--answers .hd-res-title { color: var(--hd-ink); font: 700 14pt/22pt var(--head); }
.hd-res--answers .hd-res-head { padding-bottom: calc(2 * var(--g)); }

/* 书写区 */
.hd-block { --hd-wr-line: 9mm; }
.hd-wr-line { height: var(--hd-wr-line); border-bottom: 0.6pt solid var(--hd-mid); }
.hd-wr--grid {
  border: 0.6pt solid var(--hd-mid);
  background-image: linear-gradient(var(--hd-mid) 0.6pt, transparent 0.6pt), linear-gradient(90deg, var(--hd-mid) 0.6pt, transparent 0.6pt);
  background-size: var(--hd-wr-line) var(--hd-wr-line);
  background-position: -0.6pt -0.6pt;
}

/* 加注：字后面一个小号的注，不撑高行（line-height 0）。 */
.hd-doc .hd-note { border-bottom: 0.6pt dotted var(--hd-deep); }
.hd-doc .hd-note::after { content: '（' attr(data-note) '）'; margin-left: 0.5mm; color: var(--hd-deep); font: 400 7.5pt/0 var(--zh); vertical-align: 0.6em; }

/* 文本框（浮动层，不占版面、不参与分页）。 */
.hd-floats { position: absolute; inset: 0; pointer-events: none; }
.hd-float { position: absolute; pointer-events: auto; }
.hd-float--note { padding: calc(2 * var(--g)) 3mm; border: 0.75pt solid var(--hd-line); border-radius: 6pt; background: var(--hd-hit); }
.hd-float .hd-p { font-size: 10pt; line-height: 15pt; text-align: start; }

/* ---------- 第 4 步：学生版、黑白复印、大字版 ---------- */

/* 学生版：例题卡的解析不印（「只印在老师版」的块和答案页由排版直接不排）。 */
.hd-doc[data-hd-edition='student'] .hd-ex-ana { display: none; }

/* 黑白复印：浅底全去掉、颜色都换墨色；深底色块换成描边加粗字（复印机印不好大片深底）。 */
.hd-doc[data-hd-theme='mono'] .hd-block { --bx-deep: #111111; --bx-soft: #FFFFFF; --bx-line: #888888; --bx-hit: #FFFFFF; }
.hd-doc[data-hd-theme='mono'] .hd-box--panel.hd-st-solid .hd-box { background: none; border: 1.5pt solid #111111; color: #111111; }
.hd-doc[data-hd-theme='mono'] .hd-box--panel.hd-st-solid .hd-box-title .hd-p { color: #111111; }
.hd-doc[data-hd-theme='mono'] .hd-box--panel.hd-st-solid .hd-box-body .hd-p { font-weight: 700; }
.hd-doc[data-hd-theme='mono'] .hd-box--panel.hd-st-soft .hd-box,
.hd-doc[data-hd-theme='mono'] .hd-box--kbox.hd-st-soft .hd-box { border: 0.75pt solid #888888; }
.hd-doc[data-hd-theme='mono'] .hd-box--caution .hd-box { border: 0.75pt solid #888888; border-left: 3pt solid #111111; }
.hd-doc[data-hd-theme='mono'] .hd-ex-ana { border-top: 0.75pt dashed #888888; }
.hd-doc[data-hd-theme='mono'] .hd-ex-tag { color: #111111; }
.hd-doc[data-hd-theme='mono'] .hd-block--example.hd-st-plain .hd-ex-ana { border-left-color: #111111; }
.hd-doc[data-hd-theme='mono'] mark.hd-hl { background: none; text-decoration: underline 1.2pt #111111; text-underline-offset: 2.5pt; }
.hd-doc[data-hd-theme='mono'] .hd-float--note { border-color: #888888; }

/* 大字版：正文 13pt（约大四分之一），标题、小字、格子同比放大；颜色同雾薄荷。 */
.hd-doc[data-hd-theme='large'] { --g: 3.4pt; font-size: 13pt; line-height: 20.4pt; }
.hd-doc[data-hd-theme='large'] .hd-p,
.hd-doc[data-hd-theme='large'] .hd-rp,
.hd-doc[data-hd-theme='large'] .hd-res-title,
.hd-doc[data-hd-theme='large'] .hd-li::before { font-size: 13pt; line-height: 20.4pt; }
.hd-doc[data-hd-theme='large'] .hd-f { min-height: 20.4pt; }
.hd-doc[data-hd-theme='large'] .hd-h1 { font-size: 22pt; line-height: 34pt; }
.hd-doc[data-hd-theme='large'] .hd-h2 { font-size: 15pt; line-height: 23.8pt; }
.hd-doc[data-hd-theme='large'] .hd-res-source,
.hd-doc[data-hd-theme='large'] .hd-ex-source .hd-p { font-size: 11pt; line-height: 20.4pt; }
.hd-doc[data-hd-theme='large'] .hd-ex-tag,
.hd-doc[data-hd-theme='large'] .hd-box--kbox.hd-st-tab .hd-box-title .hd-p,
.hd-doc[data-hd-theme='large'] .hd-tb .hd-tb-head .hd-p { font-size: 11.5pt; line-height: 19pt; }
.hd-doc[data-hd-theme='large'] .hd-res--answers .hd-res-title { font-size: 17pt; line-height: 27pt; }
.hd-doc[data-hd-theme='large'] .hd-float .hd-p { font-size: 12pt; line-height: 18pt; }
.hd-doc[data-hd-theme='large'] .hd-block { --hd-wr-line: 11mm; }

@media print {
  .hd-doc .hd-sheet { break-after: page; }
}
`
