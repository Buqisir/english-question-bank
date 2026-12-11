// 獭石讲义 v1 样式：只用规格里的数。格 = 2.75pt；字号只有 8/9/9.5/10.5/12/14/22pt；
// 颜色只有墨、淡墨、松烟绿深和浅底、暖赭深和浅底、白；不画实线边框（书写线、勾选框、易错左条、图解线除外）。
// 讲义不再引解析 PDF 的样式表：那份表的颜色和间距不在本规格的取值里，会让门禁报错；
// 解析 PDF 的线索底色（source-underline）和答案字（answer-fill）两个构件在这里按本规格的取值重写。
import { paperFontFaces } from '../../../shared/papersurface/paperFonts.mjs'

export const HANDOUT_V1 = Object.freeze({
  gridPt: 2.75,
  sizesPt: [8, 9, 9.5, 10.5, 12, 14, 22],
  widthsMm: [54, 83, 112, 170],
  colors: { ink: '#1E1E1C', muted: '#5D5D58', green: '#3B4E3D', tint: '#E2E7DF', ochre: '#7A4A1E', ochreTint: '#F1E6D6', paper: '#FFFFFF' },
  tints: ['#E2E7DF', '#F1E6D6'],
  tintShareMax: 0.4,
  contrastMin: 4.5,
  body: { topMm: 22, leftMm: 20, widthMm: 170, heightMm: 250.3 },
})

const SANS_FACES = [['400', 'SourceHanSansCN-Regular.otf'], ['700', 'SourceHanSansCN-Bold.otf']]

export function handoutV1Styles({ fontBase, sansBase }) {
  const c = HANDOUT_V1.colors
  return `${paperFontFaces.map(({ family, style, weight, path }) => `@font-face { font-family: '${family}'; font-style: ${style}; font-weight: ${weight}; src: url("${fontBase}${path}") format('opentype'); }`).join('\n')}
${SANS_FACES.map(([weight, file]) => `@font-face { font-family: 'EQB Source Han Sans'; font-style: normal; font-weight: ${weight}; src: url("${sansBase}${file}") format('opentype'); }`).join('\n')}

:root {
  --g: 2.75pt;
  --ink: ${c.ink};
  --muted: ${c.muted};
  --green: ${c.green};
  --tint: ${c.tint};
  --ochre: ${c.ochre};
  --ochre-tint: ${c.ochreTint};
  --paper: ${c.paper};
  --serif: "EQB Termes", "EQB Source Han Serif", serif;
  --sans: "EQB Termes", "EQB Source Han Sans", sans-serif;
  --en: "EQB Termes", serif;
}

@page { size: A4 portrait; margin: 0; }

* { box-sizing: border-box; margin: 0; padding: 0; }

html {
  color: var(--ink);
  background: var(--paper);
  font: 400 10.5pt/16.5pt var(--serif);
  text-align: start;
  hyphens: manual;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

ol { list-style: none; }

b, strong { font-weight: 700; }

/* ---- 页面：A4，版心 170 × 250.3 mm；页眉基线距纸顶 13 mm，页码基线距纸底 12 mm ---- */
.hv-page {
  position: relative;
  width: 210mm;
  height: 297mm;
  overflow: hidden;
  break-after: page;
  background: var(--paper);
}

.hv-body {
  position: absolute;
  top: 22mm;
  left: 20mm;
  display: flex;
  flex-direction: column;
  width: 170mm;
  height: 250.3mm;
}

.hv-body > * { flex-shrink: 0; }

.hv-spacer { flex: 1 1 0; }

.hv-running {
  position: absolute;
  top: calc(13mm - 8.5pt);
  left: 20mm;
  display: flex;
  justify-content: space-between;
  width: 170mm;
  color: var(--ink);
  font: 400 8pt/11pt var(--sans);
}

.hv-running-mark { color: var(--green); font-weight: 700; }

.hv-folio {
  position: absolute;
  right: 20mm;
  bottom: calc(12mm - 3.4pt);
  font: 700 9pt/13.75pt var(--en);
}

/* 练习页边条：宽 3 mm，距纸右边 9 mm（版心右沿外 8 mm），只和练习段等高。 */
.hv-practice-section { position: relative; }

.hv-edge {
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(100% + 8mm);
  width: 3mm;
  background: var(--green);
}

/* ---- 网格：12 栏，块宽只有 54 / 83 / 112 / 170 mm ---- */
.hv-row { display: grid; column-gap: 4mm; align-items: start; }
.hv-row--12 { grid-template-columns: 170mm; }
.hv-row--8-4 { grid-template-columns: 112mm 54mm; }
.hv-row--6-6 { grid-template-columns: 83mm 83mm; }
.hv-row--4-4-4 { grid-template-columns: 54mm 54mm 54mm; }
.hv-row--stretch { align-items: stretch; margin-bottom: calc(6 * var(--g)); }

/* ---- 考点标签、题名区（固定 48 格）---- */
.hv-tag-row { height: calc(6 * var(--g)); margin-bottom: calc(2 * var(--g)); }

.hv-tag, .hv-no, .hv-qno, .hv-step-no, .hv-panel-label, .hv-table-title {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: calc(6 * var(--g));
  background: var(--green);
  color: var(--paper);
  font: 700 9.5pt/16.5pt var(--sans);
}

.hv-tag { padding: 0 2.5mm; }

.hv-title-area { height: calc(40 * var(--g)); }

.hv-title { font: 700 22pt/33pt var(--serif); margin-bottom: calc(2 * var(--g)); }

.hv-lede { height: calc(14 * var(--g)); margin-bottom: calc(2 * var(--g)); font: 400 12pt/19.25pt var(--serif); }

.hv-info { margin-bottom: calc(2 * var(--g)); color: var(--muted); font: 400 8pt/11pt var(--sans); }

.hv-title-rule {
  width: 18mm;
  height: var(--g);
  margin-bottom: calc(3 * var(--g));
  background: linear-gradient(var(--green) 0 1.2pt, transparent 1.2pt);
}

/* ---- 段标题：段号块 6 格见方；前 8 格，后 3 格；页首前 0 ---- */
.hv-head {
  display: flex;
  align-items: center;
  gap: 2.5mm;
  margin: calc(8 * var(--g)) 0 calc(3 * var(--g));
  font: 700 14pt/22pt var(--sans);
}

.hv-head--top { margin-top: 0; }

.hv-no { width: calc(6 * var(--g)); }

.hv-time { margin-left: auto; color: var(--muted); font: 400 8pt/11pt var(--sans); }

.hv-section-lede { margin-bottom: calc(3 * var(--g)); }

/* ---- 考点卡（首页「考什么」左半，83 mm 面板）：上面三个数，下面三条形 ---- */
.hv-topic {
  padding: calc(3 * var(--g)) 4mm;
  border-radius: 1.5mm;
  background: var(--tint);
}

.hv-figures { display: flex; gap: 5mm; margin-bottom: var(--g); }

.hv-figure { display: flex; flex-direction: column; }

.hv-figure-value { font: 700 22pt/33pt var(--en); }

.hv-figure-label, .hv-scope { color: var(--muted); font: 400 8pt/11pt var(--sans); }

.hv-form { display: grid; grid-template-columns: 18mm minmax(0, 1fr) 6mm; column-gap: 2mm; align-items: center; font: 400 9pt/13.75pt var(--sans); }

.hv-form-name { font-family: var(--en); font-weight: 700; }

.hv-form-bar { display: block; height: 2.4mm; background: var(--green); }

/* ---- 面板和卡片：圆角 1.5 / 1 mm；标签贴左上角 ---- */
.hv-panel {
  margin-bottom: calc(4 * var(--g));
  padding: 0 3mm calc(3 * var(--g));
  border-radius: 1.5mm;
  background: var(--tint);
}

.hv-panel-label {
  margin: 0 0 calc(2 * var(--g)) -3mm;
  padding: 0 2.5mm;
  border-radius: 1.5mm 0 1.5mm 0;
}

.hv-cards { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: calc(2 * var(--g)) 3mm; }

.hv-card { padding: calc(2 * var(--g)) 2.5mm; border-radius: 1mm; background: var(--paper); }

.hv-card-label { font: 700 9.5pt/13.75pt var(--sans); }

/* ---- 快测：三问横排，各 54 mm，问下一条书写线（老师版印答案）---- */
.hv-quiz { margin-bottom: 0; }

.hv-quiz-list { display: grid; grid-template-columns: 54mm 54mm 54mm; column-gap: 4mm; }

.hv-quiz-q { display: flex; gap: 1.5mm; font: 400 9pt/13.75pt var(--sans); }

.hv-quiz-a { color: var(--green); font: 700 9pt/13.75pt var(--sans); }

.hv-quiz-title, .hv-terms-title, .hv-note-label, .hv-caution-label { font: 700 9.5pt/16.5pt var(--sans); }

.hv-quiz-no { font-family: var(--en); font-weight: 700; color: var(--green); }

/* ---- 怎么想：浅绿面板里 2×2 白卡片，每张：步号块和步名、一句规则、一句带标注的真题和出处 ---- */
.hv-panel--steps { margin-bottom: 0; }

.hv-step-head { display: flex; align-items: center; gap: 2mm; margin-bottom: var(--g); font: 700 10.5pt/16.5pt var(--sans); }

.hv-step-no { width: calc(6 * var(--g)); font-family: var(--en); }

.hv-step-text { margin-bottom: var(--g); font: 400 9pt/13.75pt var(--sans); }

.hv-step-example { font-family: var(--serif); }

.hv-row--tips { margin-top: calc(3 * var(--g)); }

.hv-row--tips .hv-note { margin-bottom: 0; }

.hv-note--inline .hv-note-label { color: var(--green); font: 700 9pt/13.75pt var(--sans); }

/* 出处紧跟题尾同一行，放不下才在出处里折行，不单独占一行（题尾和出处之间是不断行空格）。 */
.hv-source { color: var(--muted); font: 400 8pt/11pt var(--sans); }

/* ---- 边注：「提示」浅绿底；「易错」浅赭底加左条。上沿和它说的那一块第一行对齐（同一行网格）---- */
.hv-note { margin-bottom: calc(2 * var(--g)); padding: calc(2 * var(--g)) 2.5mm; }
.hv-note--caution { padding-left: 4mm; }

.hv-note--tip { background: var(--tint); border-radius: 1.5mm; }

/* 左条用底色画，不用边框：Chromium 把边框宽度取整到整像素，1.5 mm 会变成 1.32 mm。 */
.hv-note--caution, .hv-caution {
  padding-left: 4mm;
  background: linear-gradient(to right, var(--ochre) 0 1.5mm, var(--ochre-tint) 1.5mm);
  border-radius: 0 1.5mm 1.5mm 0;
}

.hv-note--caution .hv-note-label, .hv-caution-label { color: var(--ochre); }

.hv-note-text, .hv-term, .hv-answer-reason { font: 400 9pt/13.75pt var(--sans); }

.hv-terms { margin-bottom: 0; }

.hv-terms-grid { display: grid; grid-template-columns: 83mm 83mm; gap: var(--g) 4mm; }

.hv-side .hv-terms-grid { display: block; }

.hv-side .hv-term + .hv-term { margin-top: var(--g); }

.hv-term b { font-weight: 700; }

.hv-term [lang="en"] { font-family: var(--en); }

.hv-qr { display: flex; align-items: center; gap: 2.5mm; color: var(--muted); font: 400 8pt/11pt var(--sans); }

.hv-qr-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 18mm;
  height: 18mm;
  border-radius: 1mm;
  background: var(--tint);
  color: var(--green);
}

/* ---- 书写线：线距 9 格 ---- */
.hv-lines { display: block; }

.hv-line { display: block; height: calc(9 * var(--g)); border-bottom: 0.5pt solid var(--muted); }

.hv-write { margin-bottom: calc(2 * var(--g)); }

/* ---- 对照表：通栏，表头和单数行浅绿底，不画格线 ---- */
.hv-table { margin-bottom: calc(4 * var(--g)); }

.hv-table-title { padding: 0 2.5mm; margin-bottom: var(--g); }

.hv-table-grid { width: 100%; border-collapse: collapse; table-layout: fixed; font: 400 9pt/13.75pt var(--sans); }

.hv-table-grid col, .hv-table-grid th, .hv-table-grid td { text-align: start; vertical-align: top; }

.hv-table-grid th, .hv-table-grid td { padding: var(--g) 2mm; }

.hv-table-grid thead th { color: var(--green); font-weight: 700; background: var(--tint); }

.hv-table-grid tbody tr:nth-child(even) { background: var(--tint); }

.hv-table-grid th:nth-child(1) { width: 26mm; }
.hv-table-grid th:nth-child(2) { width: 38mm; }
.hv-table-grid th:nth-child(3) { width: 46mm; }
.hv-table-grid--3 th:nth-child(3) { width: auto; }

.hv-table-grid tbody th { font: 700 10.5pt/13.75pt var(--en); }

.hv-table-snippet { font: 400 10.5pt/13.75pt var(--en); }

/* ---- 例题卡（浅绿底上的白卡片）和怎么答，上沿对齐、等高；例题之间 6 格 ---- */
.hv-row--example { align-items: stretch; margin-bottom: calc(6 * var(--g)); }

.hv-example { display: flex; padding: calc(2 * var(--g)) 2.5mm; border-radius: 1.5mm; background: var(--tint); }

.hv-example-card { flex: 1 1 auto; padding: calc(2 * var(--g)) 2.5mm; border-radius: 1mm; background: var(--paper); }

.hv-example-head { display: flex; align-items: center; gap: 2.5mm; margin-bottom: var(--g); }

.hv-example-hint { color: var(--muted); font: 400 9pt/13.75pt var(--sans); }

.hv-example-hint [lang="en"] { font-family: var(--en); }

.hv-qno { min-width: calc(6 * var(--g)); padding: 0 1.5mm; font-family: var(--sans); }

.hv-howto-item + .hv-howto-item { margin-top: calc(2 * var(--g)); }

/* 学生版怎么答：四行，每行左步名、右一条书写线，行高 8 格。 */
.hv-howto--write .hv-howto-item { display: grid; grid-template-columns: 30mm minmax(0, 1fr); align-items: end; height: calc(8 * var(--g)); }

.hv-howto--write .hv-howto-item + .hv-howto-item { margin-top: 0; }

.hv-howto-step { font: 700 9pt/13.75pt var(--sans); }

.hv-howto--write .hv-line { height: calc(8 * var(--g)); }

/* ---- 练习：题号是深绿黑体数字（不用深色方块）；题间 3 格；空的长度同卷面 ---- */
.hv-practice-item { display: grid; grid-template-columns: calc(4 * var(--g)) minmax(0, 1fr); column-gap: 2mm; }

.hv-practice-no { color: var(--green); font: 700 10.5pt/16.5pt var(--sans); }

.hv-practice-item + .hv-practice-item { margin-top: calc(3 * var(--g)); }

.practice-blank {
  display: inline-block;
  width: 22mm;
  height: 13.75pt;
  border-bottom: 0.6pt solid var(--ink);
  vertical-align: baseline;
}

.practice-hint { margin-left: 0.2em; }

.hv-inline-answer { margin-left: 2mm; white-space: nowrap; color: var(--green); font: 700 9pt/13.75pt var(--sans); }

.hv-inline-answer b { font-family: var(--en); }

.answer-fill { color: var(--green); font-weight: 700; }

.source-underline { background: var(--tint); }

.hv-score { display: flex; justify-content: flex-end; gap: 1mm; margin-top: calc(3 * var(--g)); font: 400 9pt/13.75pt var(--sans); }

.hv-fill { display: inline-block; width: 10mm; border-bottom: 0.5pt solid var(--ink); }

/* ---- 易错辨析：浅赭底、左侧 1.5 mm 深赭实条；组间 4 格 ---- */
.hv-row--8-4 + .hv-row--8-4 { margin-top: 0; }

.hv-caution { margin-bottom: calc(4 * var(--g)); padding: calc(2 * var(--g)) 3mm calc(3 * var(--g)) 4.5mm; }

.hv-caution-no { margin-right: 1.5mm; color: var(--ochre); font: 700 9.5pt/16.5pt var(--sans); }

.hv-caution-point b { font-weight: 700; }

/* ---- 合上讲义写四步、我的错题（6+6）：标题加编号书写线，线距 9 格 ---- */
.hv-row--recall { margin-top: calc(6 * var(--g)); }

.hv-recall-title { font: 700 9.5pt/16.5pt var(--sans); }

.hv-recall-item { display: grid; grid-template-columns: calc(4 * var(--g)) minmax(0, 1fr); align-items: end; }

.hv-recall-no { color: var(--green); font: 700 9pt/13.75pt var(--en); }

.hv-recall-item .hv-line, .hv-mistakes-row .hv-line { height: calc(9 * var(--g)); }

.hv-mistakes-head, .hv-mistakes-row { display: grid; grid-template-columns: 18mm minmax(0, 1fr); column-gap: 3mm; }

.hv-mistakes-head { color: var(--muted); font: 400 8pt/11pt var(--sans); }

/* ---- 自评条、版本行 ---- */
.hv-self { display: flex; align-items: center; gap: 6mm; margin-top: calc(6 * var(--g)); font: 400 9pt/13.75pt var(--sans); }

.hv-self-title { font-weight: 700; }

.hv-self-item { display: inline-flex; align-items: center; gap: 1.5mm; }

.hv-box { display: inline-block; width: 4mm; height: 4mm; border: 0.6pt solid var(--ink); }

.hv-colophon { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 6mm; align-items: end; margin-top: calc(6 * var(--g)); color: var(--muted); font: 400 8pt/11pt var(--sans); }

/* ---- 答案页：6 栏加 6 栏；每题左题号块，右答案行和理由，理由和答案左对齐；题间 1 格 ---- */
.hv-answers { column-count: 2; column-gap: 4mm; }

.hv-answer { display: grid; grid-template-columns: 11mm minmax(0, 1fr); column-gap: 2mm; align-items: start; break-inside: avoid; padding-bottom: var(--g); }

.hv-answer .hv-qno { justify-self: start; }

.hv-answer-head { display: flex; align-items: center; gap: 2mm; min-height: calc(6 * var(--g)); font: 400 9pt/16.5pt var(--sans); }

.hv-answer-word { font: 700 10.5pt/16.5pt var(--en); }

.hv-answer-ref { margin-left: auto; color: var(--muted); font: 400 8pt/11pt var(--sans); }

/* ---- 图解：线宽 0.75pt 墨色；只用松烟绿和暖赭（「谓语动作」浅赭底深赭字）；图注在图下 ---- */
.hv-figure-diagram { display: flex; flex-direction: column; justify-content: space-between; }

.hv-diagram { display: block; width: 100%; height: auto; }

.hv-dg-axis, .hv-dg-tick { fill: none; stroke: var(--ink); stroke-width: 0.75; }

.hv-dg-arrow { fill: var(--ink); }

.hv-dg-now { fill: var(--ochre-tint); }

.hv-dg-now-text { fill: var(--ochre); font: 700 9pt var(--sans); }

.hv-dg-span, .hv-dg-dot { fill: var(--green); }

.hv-dg-text { fill: var(--ink); font: 700 9pt var(--en); }

.hv-dg-small { fill: var(--muted); font: 400 8pt var(--sans); }

.hv-caption { margin-top: var(--g); color: var(--muted); font: 400 8pt/11pt var(--sans); }

@media screen {
  html { background: #e9e9e4; }
  .hv-page { margin: 24px auto; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15); }
}

/* ---- 手机屏幕版：不分页；侧栏内容跟在它对应的那一块后面 ---- */
@media screen and (max-width: 640px) {
  html { background: var(--paper); }
  .hv { zoom: 1.2; }
  .hv-page { width: auto; height: auto; margin: 0; overflow: visible; box-shadow: none; }
  .hv-body { position: static; width: auto; height: auto; padding: 14px 14px 24px; }
  .hv-running, .hv-folio, .hv-edge, .hv-spacer, .hv-write { display: none; }
  .hv-row, .hv-row--12, .hv-row--8-4, .hv-row--6-6, .hv-row--4-4-4 { display: block; }
  .hv-row > * + * { margin-top: 8px; }
  .hv-title-area, .hv-lede { height: auto; }
  .hv-cards, .hv-quiz-list, .hv-terms-grid { grid-template-columns: minmax(0, 1fr); }
  .hv-quiz-list { row-gap: 8px; }
  .hv-table-grid { table-layout: auto; }
  .hv-table-grid th:nth-child(n) { width: auto; }
  .hv-table-grid th:nth-child(3), .hv-table-grid td:nth-child(3) { display: none; }
  .hv-howto--write .hv-howto-item { grid-template-columns: 26mm minmax(0, 1fr); }
  .hv-colophon { grid-template-columns: minmax(0, 1fr); row-gap: 8px; }
  .hv-answers { column-count: 1; }
}
`
}
