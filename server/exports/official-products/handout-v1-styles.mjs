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

/* 练习页边条：宽 3 mm，距纸右边 9 mm，和版心等高。 */
.hv-edge {
  position: absolute;
  top: 22mm;
  right: 9mm;
  width: 3mm;
  height: 250.3mm;
  background: var(--green);
}

/* ---- 网格：12 栏，块宽只有 54 / 83 / 112 / 170 mm ---- */
.hv-row { display: grid; column-gap: 4mm; align-items: start; }
.hv-row--12 { grid-template-columns: 170mm; }
.hv-row--8-4 { grid-template-columns: 112mm 54mm; }
.hv-row--6-6 { grid-template-columns: 83mm 83mm; }

/* ---- 考点标签、题名区（固定 48 格）---- */
.hv-tag-row { height: calc(6 * var(--g)); margin-bottom: calc(2 * var(--g)); }

.hv-tag, .hv-no, .hv-qno, .hv-step-no, .hv-panel-label {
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

/* ---- 考点卡 ---- */
.hv-topic {
  display: grid;
  grid-template-columns: 83mm minmax(0, 1fr);
  column-gap: 4mm;
  max-height: calc(30 * var(--g));
  margin-bottom: calc(6 * var(--g));
  padding: calc(3 * var(--g)) 4mm;
  border-radius: 1.5mm;
  background: var(--tint);
}

.hv-figures { display: flex; gap: 6mm; }

.hv-figure { display: flex; flex-direction: column; }

.hv-figure-value { font: 700 22pt/33pt var(--en); }

.hv-figure-label, .hv-scope, .hv-forms-title { color: var(--muted); font: 400 8pt/11pt var(--sans); }

.hv-form { display: grid; grid-template-columns: 20mm minmax(0, 1fr) 7mm; column-gap: 2mm; align-items: center; font: 400 9pt/13.75pt var(--sans); }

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

.hv-cards { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: calc(2 * var(--g)) 2.5mm; }

.hv-card { padding: calc(2 * var(--g)) 2.5mm; border-radius: 1mm; background: var(--paper); }

.hv-card-label { font: 700 9.5pt/13.75pt var(--sans); }

/* ---- 快测 ---- */
.hv-quiz { margin-bottom: calc(4 * var(--g)); }

.hv-quiz-title, .hv-terms-title, .hv-note-label, .hv-caution-label { font: 700 9.5pt/16.5pt var(--sans); }

.hv-quiz-item { display: flex; gap: 1.5mm; font: 400 9pt/13.75pt var(--sans); }

.hv-quiz-item + .hv-quiz-item { margin-top: calc(2 * var(--g)); }

.hv-quiz-no { font-family: var(--en); font-weight: 700; color: var(--green); }

/* ---- 步骤：步号块 6 格见方；步与步之间 3 格 ---- */
.hv-steps { margin-bottom: calc(3 * var(--g)); }

.hv-step { display: grid; grid-template-columns: calc(6 * var(--g)) minmax(0, 1fr); column-gap: 2.5mm; }

.hv-step-no { width: calc(6 * var(--g)); font-family: var(--en); }

.hv-step-example { font-family: var(--serif); }

.hv-source { color: var(--muted); font: 400 8pt/11pt var(--sans); white-space: nowrap; }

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

.hv-terms { margin-bottom: calc(4 * var(--g)); }

.hv-term + .hv-term { margin-top: var(--g); }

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

/* ---- 侧栏一叠：边注对齐它说的那一步，术语和二维码沉底（位置由页面脚本 alignSide 算）---- */
.hv-side-stack { position: relative; align-self: stretch; }

.hv-align, .hv-side-foot { position: absolute; right: 0; left: 0; }

.hv-side-foot .hv-terms { margin-bottom: calc(3 * var(--g)); }

/* ---- 书写线：线距 9 格 ---- */
.hv-lines { display: block; }

.hv-line { display: block; height: calc(9 * var(--g)); border-bottom: 0.5pt solid var(--muted); }

.hv-write { margin-bottom: calc(2 * var(--g)); }

/* ---- 例题卡（浅绿底上的白卡片）和怎么答，上沿对齐；例题之间 6 格 ---- */
.hv-row--example { margin-bottom: calc(6 * var(--g)); }

.hv-example { padding: calc(2 * var(--g)) 2.5mm; border-radius: 1.5mm; background: var(--tint); }

.hv-example-card { padding: calc(2 * var(--g)) 2.5mm; border-radius: 1mm; background: var(--paper); }

.hv-example-head { display: flex; align-items: center; gap: 2.5mm; margin-bottom: var(--g); }

.hv-example-hint { color: var(--muted); font: 400 9pt/13.75pt var(--sans); }

.hv-example-hint [lang="en"] { font-family: var(--en); }

.hv-example-source { display: flex; justify-content: flex-end; }

.hv-qno { min-width: calc(6 * var(--g)); padding: 0 1.5mm; font-family: var(--sans); }

.hv-howto-item + .hv-howto-item { margin-top: calc(2 * var(--g)); }

/* ---- 练习：题号块同卷面；题间 3 格；空的长度同卷面 ---- */
.hv-practice-item { display: grid; grid-template-columns: calc(9 * var(--g)) minmax(0, 1fr); column-gap: 2mm; }

.hv-practice-item + .hv-practice-item { margin-top: calc(3 * var(--g)); }

.practice-blank {
  display: inline-block;
  width: 22mm;
  height: 13.75pt;
  border-bottom: 0.6pt solid var(--ink);
  vertical-align: baseline;
}

.practice-hint { margin-left: 0.2em; }

.hv-inline-answer { margin-left: 2mm; color: var(--green); font: 700 9pt/13.75pt var(--sans); }

.hv-inline-answer b { font-family: var(--en); }

.answer-fill { color: var(--green); font-weight: 700; }

.source-underline { background: var(--tint); }

.hv-score { display: flex; justify-content: flex-end; gap: 1mm; margin-top: calc(3 * var(--g)); font: 400 9pt/13.75pt var(--sans); }

.hv-fill { display: inline-block; width: 10mm; border-bottom: 0.5pt solid var(--ink); }

/* ---- 易错辨析：浅赭底、左侧 1.5 mm 深赭实条；组间 4 格 ---- */
.hv-row--8-4 + .hv-row--8-4 { margin-top: 0; }

.hv-caution { margin-bottom: calc(4 * var(--g)); padding: calc(2 * var(--g)) 3mm calc(3 * var(--g)) 4.5mm; }

.hv-caution-no { margin-right: 1.5mm; color: var(--ochre); font: 700 9.5pt/16.5pt var(--sans); }

.hv-caution-point { font-weight: 700; }

/* ---- 自评条、版本行 ---- */
.hv-self { display: flex; align-items: center; gap: 6mm; margin-top: calc(6 * var(--g)); font: 400 9pt/13.75pt var(--sans); }

.hv-self-title { font-weight: 700; }

.hv-self-item { display: inline-flex; align-items: center; gap: 1.5mm; }

.hv-box { display: inline-block; width: 4mm; height: 4mm; border: 0.6pt solid var(--ink); }

.hv-colophon { margin-top: calc(6 * var(--g)); color: var(--muted); font: 400 8pt/11pt var(--sans); }

/* ---- 答案页：6 栏加 6 栏；每题两行；题间 1 格 ---- */
.hv-answers { column-count: 2; column-gap: 4mm; }

.hv-answer { break-inside: avoid; padding-bottom: var(--g); }

.hv-answer-head { display: flex; align-items: center; gap: 2mm; font: 400 9pt/16.5pt var(--sans); }

.hv-answer-word { font: 700 10.5pt/16.5pt var(--en); }

.hv-answer-ref { margin-left: auto; color: var(--muted); font: 400 8pt/11pt var(--sans); }

/* ---- 图解（全彩对照页用）：线宽 0.75pt 墨色，只用浅绿填充；图注在图下，前 1 格，后 4 格 ---- */
.hv-figure-diagram { margin-bottom: calc(4 * var(--g)); }

.hv-diagram { display: block; width: 100%; height: auto; }

.hv-dg-axis, .hv-dg-tick { stroke: var(--ink); stroke-width: 0.75; }

.hv-dg-arrow { fill: var(--ink); }

.hv-dg-now { fill: var(--tint); }

.hv-dg-span { fill: var(--green); }

.hv-dg-text { fill: var(--ink); font: 700 9px var(--en); }

.hv-dg-small { fill: var(--muted); font: 400 8px var(--sans); }

.hv-caption { margin-top: var(--g); color: var(--muted); font: 400 8pt/11pt var(--sans); }

/* ---- 全彩对照页：每段一色、面板更饱满（不受克制版颜色门禁约束）---- */
.hv--vivid .hv-tag, .hv--vivid .hv-no { background: #1F5C8B; }
.hv--vivid .hv-topic { background: #D7E8F6; }
.hv--vivid .hv-form-bar { background: #1F5C8B; }
.hv--vivid .hv-panel { background: #FBE3B4; }
.hv--vivid .hv-panel-label { background: #B5650D; }
.hv--vivid .hv-card-label { color: #B5650D; }
.hv--vivid .hv-step-no { background: #2E7D4F; }
.hv--vivid .hv-head:has(.hv-no) .hv-no { background: #1F5C8B; }
.hv--vivid .hv-note--tip { background: #D9F0E1; }
.hv--vivid .source-underline { background: #FFE58A; }
.hv--vivid .answer-fill { color: #B5650D; }
.hv--vivid .hv-dg-now { fill: #FFE58A; }
.hv--vivid .hv-dg-span { fill: #2E7D4F; }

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
  .hv-row, .hv-row--12, .hv-row--8-4, .hv-row--6-6 { display: block; }
  .hv-title-area, .hv-lede { height: auto; }
  .hv-topic { display: block; max-height: none; }
  .hv-figures { margin-bottom: 8px; }
  .hv-cards { grid-template-columns: minmax(0, 1fr); }
  .hv-side > * { margin-top: 8px; }
  .hv-align, .hv-side-foot { position: static; }
  .hv-howto { margin-top: 8px; }
  .hv-answers { column-count: 1; }
  .hv-source { white-space: normal; }
}
`
}
