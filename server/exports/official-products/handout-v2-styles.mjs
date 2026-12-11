// 獭石讲义 v2 样式（规划线程 12-11《獭石讲义 v2 改版说明》）。
// 不变的：A4、版心 170 × 250.3 mm、12 栏、块宽 54/83/112/170 mm、基线单位 2.75pt（「格」）、左对齐不断词。
// 变的：两种声音（编者 = 思源黑体，语料 = EQB Termes），页首英文大写标题用 Inter Light；
// 颜色换成雾薄荷色板（BRAND.md §1.5）加晨黄解析、珊瑚易错、石板墨答案；构件各有形状。
// 色板可换：palette 'mist'（默认）或 'reference'（Owner 参考件原色板，只出对照图，不进默认）。
import { paperFontFaces } from '../../../shared/papersurface/paperFonts.mjs'

// 暂定色值由门禁实测对比度后报规划线程定，这里不自己改数。易错标签字 12-11 规划线程定为 #AD432C（对底 4.73）。
export const HANDOUT_V2_PALETTES = Object.freeze({
  mist: {
    ink: '#191D18', muted: '#5D6B66', deep: '#2C6E56', mid: '#A8D9C6', soft: '#DDF1E8', hit: '#F2FAF6', line: '#BFE2D3',
    analysis: '#FCF0D2', analysisTop: '#EBD9A0', star: '#F2C14E', caution: '#FBE3DA', cautionText: '#AD432C',
    answer: '#29424D', answerText: '#29424D', term: '#2C6E56', paper: '#FFFFFF',
  },
  reference: {
    ink: '#11181C', muted: '#5F7077', deep: '#20736E', mid: '#A3DAD0', soft: '#E8F6F3', hit: '#EFF9F7', line: '#C3E4DD',
    analysis: '#FDEBA8', analysisTop: '#F2D77E', star: '#F7C918', caution: '#F6C8DE', cautionText: '#9E3065',
    answer: '#E76856', answerText: '#CE4532', term: '#0064A6', paper: '#FFFFFF',
  },
})

export const HANDOUT_V2 = Object.freeze({
  gridPt: 2.75,
  sizesPt: [9, 9.5, 10.5, 11.5, 12, 14, 22],
  widthsMm: [54, 83, 112, 170],
  stemMaxMm: 141,
  stemMaxChars: 80,
  borderPt: [0.5, 0.75],
  // 浅底：讲解页 ≤ 55%，练习页和答案页 ≤ 15%
  tintKeys: ['soft', 'hit', 'mid', 'analysis', 'caution'],
  tintShareMax: { study: 0.55, practice: 0.15, answers: 0.15 },
  fillMin: 0.7,
  contrastMin: 4.5,
  body: { topMm: 22, leftMm: 20, widthMm: 170, heightMm: 250.3 },
})

// 大字版（规划线程 12-11《獭石讲义大字版排版说明》、规格 v2「大字版」一节）：同一份配方，换一套尺寸。
// 页面、页边、格、颜色令牌、构件名字都不变；字号只许 16/18/20/26pt，全部构件单栏，连续文字只用 ink，线不细于 1pt。
export const HANDOUT_V2_LARGE = Object.freeze({
  ...HANDOUT_V2,
  profile: 'large',
  sizesPt: [16, 18, 20, 26],
  minPt: 16,
  widthsMm: [170, 159],
  stemMaxMm: 159,
  stemMaxChars: 70,
  borderPt: [1, 1.5],
  svgStrokeMinPt: 1.5,
  // 12-11 规划线程定：非末页下限 55%（标准版 70%）
  fillMin: 0.55,
  xHeightMinMm: 2.8,
  continuousContrastMin: 7,
})

// 12pt 试排档（规划线程 12-11：核 GB 40070-2021 用，据报道高中教科书正文 ≥ 12pt、行空 ≥ 3.0 mm）：
// 构件和标准版相同（两栏不改），编者正文 12pt / 8 格，英文语料和题干 12.5pt / 8 格，小字仍 9pt（多行的行距 7 格，行空 3.6 mm），标题不变。只出 PDF 和总览，不加新门禁。
export const HANDOUT_V2_GB12 = Object.freeze({ ...HANDOUT_V2, profile: 'gb12', minPt: 9, sizesPt: [9, 9.5, 12, 12.5, 14, 22] })

export const HANDOUT_V2_PROFILES = Object.freeze({ standard: { ...HANDOUT_V2, profile: 'standard', minPt: 9 }, large: HANDOUT_V2_LARGE, gb12: HANDOUT_V2_GB12 })

const SANS_FACES = [['400', 'SourceHanSansCN-Regular.otf'], ['500', 'SourceHanSansCN-Medium.otf'], ['700', 'SourceHanSansCN-Bold.otf']]

export function handoutV2Styles({ fontBase, sansBase, interBase, palette = 'mist', profile = 'standard' }) {
  const c = HANDOUT_V2_PALETTES[palette]
  return `${paperFontFaces.filter(({ family }) => family === 'EQB Termes').map(({ family, style, weight, path }) => `@font-face { font-family: '${family}'; font-style: ${style}; font-weight: ${weight}; src: url("${fontBase}${path}") format('opentype'); }`).join('\n')}
${SANS_FACES.map(([weight, file]) => `@font-face { font-family: 'EQB Source Han Sans'; font-style: normal; font-weight: ${weight}; src: url("${sansBase}${file}") format('opentype'); }`).join('\n')}
@font-face { font-family: 'EQB Inter'; font-style: normal; font-weight: 300; src: url("${interBase}Inter-Light.woff2") format('woff2'); }
@font-face { font-family: 'EQB Inter'; font-style: normal; font-weight: 400; src: url("${interBase}Inter-Regular.woff2") format('woff2'); }

:root {
  --g: 2.75pt;
  --ink: ${c.ink};
  --muted: ${c.muted};
  --deep: ${c.deep};
  --mid: ${c.mid};
  --soft: ${c.soft};
  --hit: ${c.hit};
  --line: ${c.line};
  --analysis: ${c.analysis};
  --analysis-top: ${c.analysisTop};
  --star: ${c.star};
  --caution: ${c.caution};
  --caution-text: ${c.cautionText};
  --answer: ${c.answer};
  --answer-text: ${c.answerText};
  --term: ${c.term};
  --paper: ${c.paper};
  --zh: "EQB Source Han Sans", sans-serif;
  --corpus: "EQB Termes", "EQB Source Han Sans", serif;
  --display: "EQB Inter", "EQB Source Han Sans", sans-serif;
}

@page { size: A4 portrait; margin: 0; }

* { box-sizing: border-box; margin: 0; padding: 0; }

html {
  color: var(--ink);
  background: var(--paper);
  font: 400 10.5pt/16.5pt var(--zh);
  text-align: start;
  hyphens: manual;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

ol, ul { list-style: none; }

b, strong { font-weight: 700; }

[lang="en"] { font-family: var(--corpus); }

.h2-flows { display: none; }

/* ---- 页面：A4，版心 170 × 250.3 mm ---- */
.h2-page {
  position: relative;
  width: 210mm;
  height: 297mm;
  overflow: hidden;
  break-after: page;
  background: var(--paper);
}

.h2-body {
  position: absolute;
  top: 22mm;
  left: 20mm;
  display: flex;
  flex-direction: column;
  width: 170mm;
  height: 250.3mm;
}

.h2-body > * { flex-shrink: 0; }

/* 顶签：贴纸顶出血，左对齐版心左线，深色底白字，底圆角 6pt；文字离纸边 ≥ 6 mm。大字版并排多一枚「大字版」签。 */
.h2-tabs { position: absolute; top: 0; left: 20mm; display: flex; align-items: flex-start; gap: 3mm; }

.h2-tab {
  padding: calc(7 * var(--g)) 11pt calc(2 * var(--g));
  border-radius: 0 0 6pt 6pt;
  background: var(--deep);
  color: var(--paper);
  font: 700 9pt/13.75pt var(--zh);
}

.h2-page--answers .h2-tab { background: var(--answer); }

/* 页脚：左页码和书名，右英文专题名和页型 */
.h2-foot {
  position: absolute;
  bottom: 10mm;
  left: 20mm;
  display: flex;
  justify-content: space-between;
  width: 170mm;
  color: var(--muted);
  font: 400 9pt/13.75pt var(--zh);
}

.h2-foot-type { color: var(--deep); }
.h2-page--answers .h2-foot-type { color: var(--answer-text); }

/* 右缘边条：满高 9 mm。练习页 45° 斜纹，答案页实条。 */
.h2-edge { position: absolute; top: 0; right: 0; width: 9mm; height: 297mm; }
.h2-edge--stripe { background: repeating-linear-gradient(45deg, var(--deep) 0 5pt, var(--soft) 5pt 10pt); }
.h2-edge--solid { background: var(--answer); }

/* ---- 页首：英文大写细体标题 + 同一行中文副题；下一行一句导语 ---- */
.h2-header { margin-bottom: calc(5 * var(--g)); }

.h2-title { display: flex; align-items: baseline; gap: 4mm; }

.h2-title-en { color: var(--ink); font: 300 22pt/27.5pt var(--display); letter-spacing: 0.06em; text-transform: uppercase; }

.h2-title-zh { color: var(--deep); font: 500 14pt/22pt var(--zh); }
.h2-page--answers .h2-title-zh { color: var(--answer-text); }

.h2-lead { margin-top: var(--g); font: 500 10.5pt/16.5pt var(--zh); }

/* ---- 考情表：通栏无竖线，表头浅薄荷底 ---- */
.h2-freq { margin-bottom: calc(4 * var(--g)); }

.h2-freq-table { width: 100%; border-collapse: collapse; table-layout: fixed; }

.h2-freq-table th, .h2-freq-table td { padding: var(--g) 2mm; text-align: start; vertical-align: top; }

.h2-freq-table thead th { background: var(--soft); color: var(--deep); font: 700 9.5pt/13.75pt var(--zh); }

.h2-freq-table tbody td, .h2-freq-table tbody th { border-bottom: 0.5pt solid var(--line); font: 400 10.5pt/16.5pt var(--zh); }

.h2-freq-table tbody th { font: 700 11.5pt/16.5pt var(--corpus); }

.h2-freq-table th:nth-child(1) { width: 27mm; }
.h2-freq-table th:nth-child(2) { width: 22mm; }
.h2-freq-table th:nth-child(4) { width: 52mm; }

.h2-freq-count { font-family: var(--corpus); font-weight: 700; }

.h2-freq-caption { margin-top: var(--g); color: var(--muted); font: 400 9pt/13.75pt var(--zh); }

/* ---- 知识组：知识框 → 例题叠盒 → 对比卡 → 易错提醒 ---- */
.h2-unit { flex-shrink: 0; }

.h2-unit--kbox { margin-top: calc(6 * var(--g)); }
.h2-unit--first { margin-top: calc(4 * var(--g)); }

/* 知识框：通栏浅薄荷圆角框，顶沿骑一个标签胶囊；框内左右两张白子卡 */
.h2-kbox {
  position: relative;
  padding: calc(6 * var(--g)) 3mm calc(3 * var(--g));
  border: 0.75pt solid var(--line);
  border-radius: 10pt;
  background: var(--soft);
}

.h2-kbox-tab {
  position: absolute;
  top: calc(-4 * var(--g));
  left: 3mm;
  padding: 0 4mm;
  border-radius: calc(4 * var(--g));
  background: var(--mid);
  color: var(--ink);
  font: 700 14pt/22pt var(--zh);
}

.h2-kbox-tab [lang="en"] { font-family: var(--corpus); }

.h2-kbox-legend {
  position: absolute;
  top: var(--g);
  right: 3mm;
  display: flex;
  align-items: center;
  gap: 1.5mm;
  color: var(--muted);
  font: 400 9pt/13.75pt var(--zh);
}

.h2-subcards { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 6mm; }

.h2-subcard { padding: calc(3 * var(--g)) 3mm; border-radius: 7pt; background: var(--paper); }

.h2-subcard-label { margin-bottom: var(--g); color: var(--deep); font: 700 9pt/13.75pt var(--zh); }

.h2-entry { padding: 0 1.5mm; border-radius: 5pt; }

.h2-entry + .h2-entry { margin-top: calc(2 * var(--g)); }

.h2-entry--real { background: var(--hit); }

.h2-entry-skel { font: 500 10.5pt/16.5pt var(--zh); }

.h2-entry-snip { padding-left: 1mm; font: 400 11.5pt/16.5pt var(--corpus); white-space: nowrap; }

.h2-entry b { color: var(--term); }

/* 「真题」「常见」小标：真题深色底白字，常见白底细边 */
.h2-mark {
  display: inline-block;
  margin-right: 1.5mm;
  padding: 0 1.2mm;
  border-radius: 3pt;
  font: 700 9pt/13.75pt var(--zh);
  vertical-align: 0.1em;
}

.h2-mark--real { background: var(--deep); color: var(--paper); }

.h2-mark--std { background: var(--paper); color: var(--muted); border: 0.5pt solid var(--muted); }

/* 图解：时间轴，深色加易错标签字两色；图内字 ≥ 9pt */
.h2-diagram { display: block; width: 100%; height: auto; }

.h2-dg-axis, .h2-dg-tick { fill: none; stroke: var(--ink); stroke-width: 0.75; }
.h2-dg-arrow { fill: var(--ink); }
.h2-dg-dot, .h2-dg-span { fill: var(--deep); }
.h2-dg-now { fill: var(--caution); }
.h2-dg-now-text { fill: var(--caution-text); font: 700 9pt var(--zh); }
.h2-dg-text { fill: var(--ink); font: 700 9.5pt var(--corpus); }
.h2-dg-small { fill: var(--muted); font: 400 9pt var(--zh); }

.h2-caption { margin-top: var(--g); color: var(--muted); font: 400 9pt/13.75pt var(--zh); }

/* 图解第二种样式：判定表。列头垫 mint-hit，线 0.5pt mint-line，关系词 Termes Bold，空格子印「—」 */
.h2-subcard--wide { grid-column: 1 / -1; }
.h2-dtable { width: 100%; border-collapse: collapse; table-layout: fixed; }
.h2-dtable th, .h2-dtable td { padding: var(--g) 2mm; border-bottom: 0.5pt solid var(--line); text-align: start; vertical-align: top; }
.h2-dtable thead th { background: var(--hit); color: var(--deep); font: 700 9.5pt/13.75pt var(--zh); }
.h2-dtable tbody th { color: var(--ink); font: 700 10.5pt/16.5pt var(--zh); }
.h2-dtable tbody th[lang="en"] { font: 700 11.5pt/16.5pt var(--corpus); }
.h2-dtable td { font: 700 11.5pt/16.5pt var(--corpus); }
.h2-dtable th:first-child { width: 22mm; }
.h2-dtable-wrap + .h2-entries { margin-top: calc(2 * var(--g)); }

/* 例题叠盒：上白题面，下晨黄解析；整盒圆角 8pt、细边 */
.h2-unit--example { margin-top: calc(3 * var(--g)); }

.h2-example { overflow: hidden; border: 0.75pt solid var(--line); border-radius: 8pt; }

.h2-example-top { padding: calc(2 * var(--g)) 4mm; background: var(--paper); }

.h2-example-meta { display: flex; align-items: baseline; gap: 2mm; }

.h2-example-no { color: var(--deep); font: 700 10.5pt/16.5pt var(--zh); }

.h2-src { color: var(--muted); font: 400 9pt/13.75pt var(--zh); white-space: nowrap; }

.h2-example-stem { max-width: 130mm; font: 400 11.5pt/16.5pt var(--corpus); }

.h2-example-ana { padding: calc(3 * var(--g)) 4mm; border-top: 0.75pt solid var(--analysis-top); background: var(--analysis); }

.h2-ana-tag {
  display: inline-block;
  margin-right: 2mm;
  padding: 0 1.2mm;
  border-radius: 3pt;
  background: var(--paper);
  font: 700 9pt/13.75pt var(--zh);
  vertical-align: 0.1em;
}

.h2-exp b { color: var(--term); }

.h2-exp .h2-ana-word { margin-right: 1mm; color: var(--ink); font: 700 11.5pt/16.5pt var(--corpus); }

.h2-arrow { color: var(--term); font-weight: 700; }

/* 段内的小标、答案词、答案和解析：行内盒不计行高（line-height: 0），行高只由段落定，带它们的那一行不会被撑高 */
.h2-ana-tag { display: inline; line-height: 0; }
.h2-exp .h2-ana-word, .h2-ans-key, .h2-ans-exp { line-height: 0; }

/* 对比卡：一行两张白卡，同一位置的不同答案深色加粗 */
.h2-contrast { display: grid; grid-template-columns: 83mm 83mm; column-gap: 4mm; margin-top: calc(3 * var(--g)); }

.h2-ccard { padding: calc(2 * var(--g)) 3mm; border: 0.75pt solid var(--line); border-radius: 7pt; background: var(--paper); }

.h2-ccard-head { display: flex; align-items: baseline; gap: 2mm; }

.h2-ccard-label { color: var(--deep); font: 700 9.5pt/16.5pt var(--zh); }

.h2-ccard-stem { font: 400 11.5pt/16.5pt var(--corpus); }

.answer-fill { color: var(--term); font-weight: 700; }

.h2-ccard .answer-fill { padding: 0 0.6mm; border-radius: 2pt; background: var(--hit); }

.source-underline { background: none; }

/* 易错提醒：右端伸到纸边、左端圆角 10pt，宽为版心的 82%，靠右；文字留在版心里 */
.h2-caution {
  width: calc(170mm * 0.82 + 20mm);
  margin: calc(3 * var(--g)) -20mm 0 auto;
  padding: calc(2 * var(--g)) 20mm calc(2 * var(--g)) 4mm;
  border-radius: 10pt 0 0 10pt;
  background: var(--caution);
}

.h2-caution-label { margin-right: 2mm; color: var(--caution-text); font-weight: 700; }

.h2-caution b { color: var(--ink); }

/* 星标归纳：白底细边，左上角骑一个 20pt 星标圆 */
.h2-unit--star { margin-top: calc(6 * var(--g)); }

.h2-star { position: relative; padding: calc(3 * var(--g)) 4mm calc(3 * var(--g)) 8mm; border: 0.75pt solid var(--line); border-radius: 7pt; }

.h2-star-icon { position: absolute; top: -10pt; left: 1.5mm; width: 20pt; height: 20pt; }

.h2-star-icon circle { fill: var(--star); }
.h2-star-icon polygon { fill: var(--paper); }

.h2-star-title { color: var(--deep); font: 700 10.5pt/16.5pt var(--zh); }

.h2-star-title span { margin-left: 3mm; color: var(--ink); }

/* 四步 2×2：每格一行「序号 步骤名」（深薄荷粗体），一行规则（黑体 Regular，关键词深薄荷加粗） */
.h2-steps { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 6mm; row-gap: calc(2 * var(--g)); margin-top: calc(2 * var(--g)); }

.h2-step-head { color: var(--deep); font: 700 10.5pt/16.5pt var(--zh); }

.h2-step-no { display: inline-block; width: 4mm; font-family: var(--corpus); font-size: 11.5pt; }

.h2-step-rule { font: 400 10.5pt/16.5pt var(--zh); }

.h2-star b { color: var(--term); }

/* ---- 老师版：只加不改分页的三样 ---- */
/* 顶签同一条带里，顶签右边到版心右缘：「老师版」和本页讲法提示，9pt muted，最多两行 */
.h2--teacher .h2-tabs { width: 170mm; }
.h2-teach { flex: 1 1 auto; min-width: 0; padding-top: calc(7 * var(--g)); color: var(--muted); font: 400 9pt/13.75pt var(--zh); }
.h2-teach b { margin-right: 2mm; font-weight: 700; }
.h2-teach span + span::before { margin: 0 2mm; content: '·'; }
.h2--teacher .h2-tab { flex: none; }
/* 练习空位里的答案：石板墨 Termes Bold，和题干同字号，居中压在横线上方 */
.h2--teacher .practice-blank { position: relative; }
.h2-blank-key { position: absolute; right: 0; bottom: 0; left: 0; color: var(--answer); font-family: var(--corpus); font-weight: 700; line-height: calc(5 * var(--g)); text-align: center; white-space: nowrap; }
/* 出处行右端的考点短标：9pt mint-deep */
.h2--teacher .h2-qbody { position: relative; }
.h2-qtag { position: absolute; top: var(--g); right: 0; color: var(--deep); font: 700 9pt/13.75pt var(--zh); }

/* ---- 练习：题组标、左悬挂题号、题前独行出处、题干 11.5 / 19.25 ---- */
.h2-gbar { display: flex; align-items: center; gap: 3mm; margin-bottom: var(--g); }

.h2-unit--group { margin-top: calc(5 * var(--g)); }
.h2-unit--group.h2-unit--first { margin-top: 0; }

.h2-gpill { padding: 0 3mm; border-radius: 6pt; background: var(--soft); color: var(--deep); font: 700 10.5pt/16.5pt var(--zh); }

.h2-gline { flex: 1 1 auto; height: 0; border-top: 0.75pt solid var(--line); }

.h2-q { display: grid; grid-template-columns: 7mm minmax(0, 1fr); }

.h2-unit--q { margin-top: calc(3 * var(--g)); }
.h2-unit--group + .h2-unit--q { margin-top: var(--g); }

.h2-qno { color: var(--deep); font: 700 11.5pt/19.25pt var(--zh); }

.h2-qbody .h2-src { display: block; margin-top: calc(1 * var(--g)); }

/* 练习单句用满版心（题号栏之外 163 mm）：一行放得下就不折；要折行时各行匀开，末行不短于整行三分之一 */
.h2-qstem { font: 400 11.5pt/19.25pt var(--corpus); text-wrap: balance; }

/* 空格不撑高行：高度取 0.8em（低于字的上伸部），底边压在基线上，同一段里各行行距相等 */
.practice-blank { display: inline-block; height: 0.8em; border-bottom: 0.75pt solid var(--muted); vertical-align: baseline; }
.h2-blank-pair { white-space: nowrap; }
.h2-blank--s { width: 54pt; }
.h2-blank--m { width: 72pt; }
.h2-blank--l { width: 116pt; }

.practice-hint { margin-left: 0.2em; }

/* 练习页尾：得分条、写四步和我的错题、版本行和二维码（沉到页底） */
.h2-unit--tail { margin-top: auto; padding-top: calc(5 * var(--g)); }

.h2-score { display: flex; justify-content: flex-end; gap: 1mm; font: 400 10.5pt/16.5pt var(--zh); }

.h2-fill { display: inline-block; width: 12mm; border-bottom: 0.5pt solid var(--ink); }

.h2-recall-row { display: grid; grid-template-columns: 83mm 83mm; column-gap: 4mm; margin-top: calc(3 * var(--g)); }

.h2-recall-title { color: var(--deep); font: 700 10.5pt/16.5pt var(--zh); }

.h2-recall-item { display: grid; grid-template-columns: calc(4 * var(--g)) minmax(0, 1fr); align-items: end; }

.h2-recall-no { color: var(--deep); font: 700 9.5pt/13.75pt var(--corpus); }

.h2-line { display: block; height: calc(8 * var(--g)); border-bottom: 0.5pt solid var(--muted); }

.h2-mistakes-head, .h2-mistakes-row { display: grid; grid-template-columns: 18mm minmax(0, 1fr); column-gap: 3mm; }

.h2-mistakes-head { color: var(--muted); font: 400 9pt/13.75pt var(--zh); }

.h2-colophon { display: grid; grid-template-columns: 112mm 54mm; column-gap: 4mm; align-items: end; margin-top: calc(5 * var(--g)); color: var(--muted); font: 400 9pt/13.75pt var(--zh); }

.h2-qr { display: flex; align-items: center; gap: 2.5mm; }

.h2-qr-box { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 18mm; height: 18mm; border-radius: 5pt; background: var(--soft); color: var(--deep); }

/* ---- 答案流：单栏；分节条；每条题号、答案粗体、句内线索 → 结论；条间细线 ---- */
.h2-unit--banner { margin-top: calc(5 * var(--g)); }
.h2-unit--banner.h2-unit--first { margin-top: 0; }

.h2-ans-banner { padding: var(--g) 4mm; border-radius: 6pt; background: var(--answer); color: var(--paper); font: 700 10.5pt/16.5pt var(--zh); }

.h2-ans-item { display: grid; grid-template-columns: 7mm minmax(0, 1fr); padding: calc(3 * var(--g)) 0; border-bottom: 0.5pt solid var(--line); }

.h2-ans-no { color: var(--answer-text); font: 700 11.5pt/16.5pt var(--zh); }

.h2-ans-key { margin-right: 3mm; font: 700 11.5pt/16.5pt var(--corpus); }

.h2-ans-exp { font: 400 10.5pt/16.5pt var(--zh); }

/* 答案条整条用满版心；要折行时各行匀开，末行不剩一两个词 */
.h2-ans-body { text-wrap: balance; }

@media screen {
  html { background: #e9e9e4; }
  .h2-page { margin: 24px auto; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15); }
}

/* ---- 手机屏幕版：不分页，一条流；出血构件收回版心 ---- */
@media screen and (max-width: 640px) {
  html { background: var(--paper); }
  .h2 { zoom: 1.15; }
  .h2-page { width: auto; height: auto; margin: 0; overflow: visible; box-shadow: none; }
  .h2-body { position: static; width: auto; height: auto; padding: 68px 14px 24px; }
  .h2-kbox-legend { position: static; justify-content: flex-end; margin-bottom: 6px; }
  .h2-tabs { left: 14px; }
  .h2-foot, .h2-edge { display: none; }
  .h2-title { flex-wrap: wrap; row-gap: 0; }
  .h2-subcards, .h2-contrast, .h2-recall-row, .h2-colophon { grid-template-columns: minmax(0, 1fr); row-gap: 8px; }
  .h2-freq-table th:nth-child(n) { width: auto; }
  .h2-freq-table th:nth-child(3), .h2-freq-table td:nth-child(3) { display: none; }
  .h2-caution { width: auto; margin-right: -14px; padding-right: 14px; }
  .h2-unit--tail { margin-top: 24px; }
  .h2-entry-snip, .h2-src { white-space: normal; }
  .h2-dtable th, .h2-dtable td { padding: 4px 3px; overflow-wrap: anywhere; }
  .h2-dtable th:first-child { width: 17%; }
}
${profile === 'large' ? LARGE_CSS : ''}${profile === 'gb12' ? GB12_CSS : ''}
`
}

// 线一律 1.5pt：Chromium 把 1pt（1.33px）的边吸附成 1px = 0.75pt，PDF 里也是 0.75pt，取 2px = 1.5pt 才真的不细于 1pt。
// ---- 大字版覆盖层：间距 = 标准版格数 × 1.5 向上取整；字号 16 / 18 / 20 / 26pt；行距 9 / 10 / 11 / 13 格 ----
const LARGE_CSS = `
/* ===== 大字版 ===== */
.h2--large { --term: var(--ink); }
html.h2--large { font: 400 16pt/24.75pt var(--zh); }
/* 顶签上内距不按 1.5 倍放：11 格时签底到 22.3 mm，压进版心；取 7 格（同标准版），签底 18.4 mm，字离纸边 6.8 mm */
.h2--large .h2-tab { padding: calc(7 * var(--g)) 11pt calc(3 * var(--g)); font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-tab--extra { background: var(--soft); color: var(--deep); }
.h2--large .h2-foot { color: var(--ink); font: 400 16pt/24.75pt var(--zh); }
.h2--large .h2-edge--stripe { background: var(--mid); }
.h2--large .h2-header { margin-bottom: calc(8 * var(--g)); }
.h2--large .h2-title-en { font: 400 26pt/35.75pt var(--display); }
.h2--large .h2-title-zh { font: 700 20pt/30.25pt var(--zh); }
.h2--large .h2-lead { margin-top: calc(2 * var(--g)); font: 500 16pt/24.75pt var(--zh); }
.h2--large .h2-src, .h2--large .h2-caption, .h2--large .h2-freq-caption { color: var(--ink); font: 400 16pt/24.75pt var(--zh); }
.h2--large .h2-caption, .h2--large .h2-freq-caption { margin-top: calc(2 * var(--g)); }

/* 考情表：一条考点一段，考点名 / 代表真题 / 常见位置各一行，段间 1pt 线 */
.h2--large .h2-freq { margin-bottom: calc(6 * var(--g)); }
.h2--large .h2-freq-item { padding: calc(2 * var(--g)) 0; border-bottom: 1.5pt solid var(--line); }
.h2--large .h2-freq-item:first-child { border-top: 1.5pt solid var(--line); }
.h2--large .h2-freq-form { font: 400 16pt/27.5pt var(--zh); }
.h2--large .h2-freq-name { margin-right: 4mm; font: 700 18pt/27.5pt var(--corpus); }
.h2--large .h2-freq-count { font: 700 18pt/27.5pt var(--corpus); }
.h2--large .h2-freq-line { font: 400 16pt/24.75pt var(--zh); }
.h2--large .h2-freq-key { margin-right: 3mm; color: var(--deep); font-weight: 700; }

/* 知识框：子卡上下叠，通栏；可以在两张子卡之间断页，续页重印骑沿标签加「（续）」 */
.h2--large .h2-unit--first { margin-top: calc(6 * var(--g)); }
.h2--large .h2-unit--kbox { margin-top: calc(9 * var(--g)); }
.h2--large .h2-kbox { padding: calc(9 * var(--g)) 4.5mm calc(5 * var(--g)); border-width: 1.5pt; }
.h2--large .h2-kbox-tab { top: calc(-5.5 * var(--g)); left: 4.5mm; padding: 0 6mm; border-radius: calc(5.5 * var(--g)); font: 700 20pt/30.25pt var(--zh); }
.h2--large .h2-kbox-legend { position: static; display: block; margin-bottom: calc(2 * var(--g)); color: var(--ink); font: 400 16pt/24.75pt var(--zh); }
.h2--large .h2-kbox-legend .h2-mark { margin-right: 2mm; }
.h2--large .h2-subcards { grid-template-columns: minmax(0, 1fr); row-gap: calc(5 * var(--g)); }
.h2--large .h2-subcard { padding: calc(5 * var(--g)) 4.5mm; }
.h2--large .h2-subcard-label { margin-bottom: calc(2 * var(--g)); font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-entry { padding: 0 2.25mm; }
.h2--large .h2-entry + .h2-entry { margin-top: calc(3 * var(--g)); }
.h2--large .h2-entry-skel { font: 500 16pt/24.75pt var(--zh); }
.h2--large .h2-entry-snip { padding-left: 1.5mm; font: 400 18pt/27.5pt var(--corpus); }
.h2--large .h2-mark { margin-right: 2mm; padding: 0 1.8mm; font: 700 16pt/24.75pt var(--zh); vertical-align: 0; }
.h2--large .h2-mark--std { border: 1.5pt solid var(--muted); color: var(--ink); }
.h2--large .h2-kbox--cont-tab { display: none; }
/* 上半段：不画底边；下半段：不画顶边，和上半段接成一个框 */
.h2--large .h2-unit--kbox .h2-kbox { padding-bottom: 0; border-bottom: 0; border-radius: 10pt 10pt 0 0; }
.h2--large .h2-unit--kbox.h2-unit--cut .h2-kbox { padding-bottom: calc(5 * var(--g)); border-bottom: 1.5pt solid var(--line); border-radius: 10pt; }
.h2--large .h2-unit--kboxcont { margin-top: 0; }
.h2--large .h2-unit--kboxcont .h2-kbox { padding-top: calc(5 * var(--g)); border-top: 0; border-radius: 0 0 10pt 10pt; }
.h2--large .h2-unit--kboxcont.h2-unit--first { margin-top: calc(6 * var(--g)); }
.h2--large .h2-unit--kboxcont.h2-unit--first .h2-kbox { padding-top: calc(9 * var(--g)); border-top: 1.5pt solid var(--line); border-radius: 10pt; }
.h2--large .h2-unit--kboxcont.h2-unit--first .h2-kbox--cont-tab { display: block; }

/* 图解：字 16pt，线不细于 1.5pt */
.h2--large .h2-dg-axis, .h2--large .h2-dg-tick { stroke-width: 2; }
.h2--large .h2-dg-now-text { font: 700 16pt var(--zh); }
.h2--large .h2-dg-text { font: 700 16pt var(--corpus); }
.h2--large .h2-dg-small { fill: var(--ink); font: 400 16pt var(--zh); }

/* 例题叠盒：题面 18pt，解析 16pt */
.h2--large .h2-unit--example { margin-top: calc(5 * var(--g)); }
.h2--large .h2-example { border-width: 1.5pt; }
.h2--large .h2-example-top { padding: calc(3 * var(--g)) 6mm; }
.h2--large .h2-example-meta { gap: 3mm; }
.h2--large .h2-example-no { font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-example-stem { max-width: 159mm; font: 400 18pt/27.5pt var(--corpus); }
.h2--large .h2-example-ana { padding: calc(5 * var(--g)) 6mm; border-top-width: 1.5pt; }
.h2--large .h2-ana-tag { margin-right: 3mm; padding: 0 1.8mm; font: 700 16pt/24.75pt var(--zh); vertical-align: 0; }
.h2--large .h2-exp .h2-ana-word { margin-right: 1.5mm; font: 700 18pt/24.75pt var(--corpus); }

/* 对比卡：上下排，同一个外框，中间 1pt 分隔线 */
.h2--large .h2-contrast { grid-template-columns: minmax(0, 1fr); margin-top: calc(5 * var(--g)); border: 1.5pt solid var(--line); border-radius: 7pt; background: var(--paper); }
.h2--large .h2-ccard { padding: calc(3 * var(--g)) 4.5mm; border: 0; border-radius: 0; background: none; }
.h2--large .h2-ccard + .h2-ccard { border-top: 1.5pt solid var(--line); }
.h2--large .h2-ccard-head { gap: 3mm; }
.h2--large .h2-ccard-label { font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-ccard-stem { max-width: 159mm; font: 400 18pt/27.5pt var(--corpus); }
.h2--large .h2-ccard .answer-fill { padding: 0 0.9mm; }

/* 易错提醒：通栏，保留右出血 */
.h2--large .h2-caution { width: calc(170mm + 20mm); margin: calc(5 * var(--g)) -20mm 0 0; padding: calc(3 * var(--g)) 20mm calc(3 * var(--g)) 6mm; }
.h2--large .h2-caution-label { margin-right: 3mm; }

/* 考法归纳：四格竖排，每格通栏 */
.h2--large .h2-unit--star { margin-top: calc(9 * var(--g)); }
.h2--large .h2-star { padding: calc(5 * var(--g)) 6mm calc(5 * var(--g)) 12mm; border-width: 1.5pt; }
.h2--large .h2-star-icon { top: -15pt; left: 2.25mm; width: 30pt; height: 30pt; }
.h2--large .h2-star-title { font: 700 20pt/30.25pt var(--zh); }
.h2--large .h2-star-title span { margin-left: 4.5mm; }
.h2--large .h2-steps { grid-template-columns: minmax(0, 1fr); row-gap: calc(3 * var(--g)); margin-top: calc(3 * var(--g)); }
.h2--large .h2-step-head { font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-step-no { width: 6mm; font-size: 16pt; }
.h2--large .h2-step-rule { font: 400 16pt/24.75pt var(--zh); }

/* 练习：题组标 16pt Bold；题号栏 11 mm，题干 159 mm、18pt / 11 格；空位宽是标准版的 1.5 倍 */
.h2--large .h2-gbar { gap: 4.5mm; margin-bottom: calc(2 * var(--g)); }
.h2--large .h2-unit--group { margin-top: calc(8 * var(--g)); }
.h2--large .h2-gpill { padding: 0 4.5mm; font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-gline { border-top-width: 1.5pt; }
.h2--large .h2-q { grid-template-columns: 11mm minmax(0, 1fr); }
.h2--large .h2-unit--q { margin-top: calc(5 * var(--g)); }
.h2--large .h2-unit--group + .h2-unit--q { margin-top: calc(2 * var(--g)); }
.h2--large .h2-qno { font: 700 16pt/30.25pt var(--zh); }
.h2--large .h2-qbody .h2-src { margin-top: calc(2 * var(--g)); }
.h2--large .h2-qstem { font: 400 18pt/30.25pt var(--corpus); text-wrap: pretty; }
/* 大字版练习题干、答案条自然折行；末行太短（少于 2 个英文词且少于 4 个汉字）的那一条才退回 balance */
.h2--large .h2-ans-body { text-wrap: pretty; }
.h2--large .h2-qstem.h2-wrap-balance, .h2--large .h2-ans-body.h2-wrap-balance { text-wrap: balance; }
.h2--large .practice-blank { border-bottom-width: 1.5pt; }
.h2--large .h2-blank--s { width: 81pt; }
.h2--large .h2-blank--m { width: 108pt; }
.h2--large .h2-blank--l { width: 174pt; }

/* 页尾块：得分条、写四步、我的错题、版本行各自通栏竖排；书写线 1pt、行距 13 格；二维码 30 mm */
.h2--large .h2-unit--tail { padding-top: calc(8 * var(--g)); }
.h2--large .h2-unit--tail2 { margin-top: calc(5 * var(--g)); }
.h2--large .h2-unit--tail2.h2-unit--first { margin-top: 0; }
.h2--large .h2-score { justify-content: flex-start; font: 400 16pt/24.75pt var(--zh); }
.h2--large .h2-fill { width: 18mm; border-bottom-width: 1.5pt; }
.h2--large .h2-recall-row { grid-template-columns: minmax(0, 1fr); row-gap: calc(5 * var(--g)); margin-top: calc(5 * var(--g)); }
.h2--large .h2-recall-title { font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-recall-item { grid-template-columns: calc(6 * var(--g)) minmax(0, 1fr); }
.h2--large .h2-recall-no { font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-line { height: calc(13 * var(--g)); border-bottom: 1.5pt solid var(--muted); }
.h2--large .h2-mistakes-head { display: block; color: var(--ink); font: 400 16pt/24.75pt var(--zh); }
.h2--large .h2-mistakes-head span + span { margin-left: 4.5mm; }
.h2--large .h2-mistakes-head, .h2--large .h2-mistakes-row { column-gap: 4.5mm; grid-template-columns: 27mm minmax(0, 1fr); }
.h2--large .h2-colophon { grid-template-columns: minmax(0, 1fr); row-gap: calc(5 * var(--g)); margin-top: calc(8 * var(--g)); color: var(--ink); font: 400 16pt/24.75pt var(--zh); }
.h2--large .h2-qr { gap: 4.5mm; }
.h2--large .h2-qr-box { flex-basis: 30mm; height: 30mm; color: var(--deep); font-weight: 700; }

/* 答案流：单栏；答案 18pt，解析 16pt */
.h2--large .h2-unit--banner { margin-top: calc(8 * var(--g)); }
.h2--large .h2-ans-banner { padding: calc(2 * var(--g)) 6mm; font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-ans-item { grid-template-columns: 11mm minmax(0, 1fr); padding: calc(4 * var(--g)) 0; border-bottom-width: 1.5pt; }
.h2--large .h2-ans-no { font: 700 16pt/27.5pt var(--zh); }
.h2--large .h2-ans-body { line-height: 27.5pt; }
.h2--large .h2-ans-key { margin-right: 4.5mm; font: 700 18pt/27.5pt var(--corpus); }
.h2--large .h2-ans-exp { font: 400 16pt/27.5pt var(--zh); }

/* 段内小标、答案词、答案和解析不撑高行（大字版的 font 简写会重设行高，这里放最后再压一次） */
.h2--large .h2-ana-tag { display: inline; line-height: 0; }
.h2--large .h2-exp .h2-ana-word, .h2--large .h2-ans-key, .h2--large .h2-ans-exp { line-height: 0; }
`

// ---- 12pt 试排档覆盖层：只换字号和行高，构件、间距、栏宽都同标准版 ----
const GB12_CSS = `
/* ===== 12pt 试排档 ===== */
html.h2--gb12 { font: 400 12pt/22pt var(--zh); }
.h2--gb12 .h2-lead { font: 500 12pt/22pt var(--zh); }
.h2--gb12 .h2-freq-table tbody td { font: 400 12pt/22pt var(--zh); }
.h2--gb12 .h2-freq-table tbody th { font: 700 12.5pt/22pt var(--corpus); }
.h2--gb12 .h2-entry-skel { font: 500 12pt/22pt var(--zh); }
.h2--gb12 .h2-entry-snip { font: 400 12.5pt/22pt var(--corpus); }
.h2--gb12 .h2-example-no { font: 700 12pt/22pt var(--zh); }
.h2--gb12 .h2-example-stem, .h2--gb12 .h2-ccard-stem { font: 400 12.5pt/22pt var(--corpus); }
.h2--gb12 .h2-exp .h2-ana-word { font-size: 12.5pt; }
.h2--gb12 .h2-star-title, .h2--gb12 .h2-step-head { font: 700 12pt/22pt var(--zh); }
.h2--gb12 .h2-step-rule { font: 400 12pt/22pt var(--zh); }
.h2--gb12 .h2-step-no { font-size: 12.5pt; }
.h2--gb12 .h2-gpill { font: 700 12pt/22pt var(--zh); }
.h2--gb12 .h2-qno { font: 700 12.5pt/22pt var(--zh); }
.h2--gb12 .h2-qstem { font: 400 12.5pt/22pt var(--corpus); }
.h2--gb12 .h2-score, .h2--gb12 .h2-recall-title { font-size: 12pt; line-height: 22pt; }
.h2--gb12 .h2-ans-banner { font: 700 12pt/22pt var(--zh); }
.h2--gb12 .h2-ans-no { font: 700 12.5pt/22pt var(--zh); }
.h2--gb12 .h2-ans-key { font-size: 12.5pt; }
.h2--gb12 .h2-ans-exp { font-size: 12pt; }
/* 小字仍 9pt；会折行的（图注、统计范围、版本行）行距 7 格，行空 10.25pt = 3.6 mm */
.h2--gb12 .h2-caption, .h2--gb12 .h2-freq-caption, .h2--gb12 .h2-colophon { line-height: 19.25pt; }

/* 判定表（大字版）：列头 16pt Bold，关系词 18pt */
.h2--large .h2-dtable th, .h2--large .h2-dtable td { padding: calc(2 * var(--g)) 3mm; border-bottom-width: 1.5pt; }
.h2--large .h2-dtable thead th { font: 700 16pt/24.75pt var(--zh); }
.h2--large .h2-dtable tbody th { font: 700 16pt/27.5pt var(--zh); }
.h2--large .h2-dtable tbody th[lang="en"], .h2--large .h2-dtable td { font: 700 18pt/27.5pt var(--corpus); }
.h2--large .h2-dtable th:first-child { width: 33mm; }
`
