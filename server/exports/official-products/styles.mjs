// Print and screen styles for official products. The analysis print's
// stylesheet comes first, so its tokens (pine green, tint, ink) and the
// components reused from it (题号块、接排标签、线索底色、长难句方括号) look the
// same; the rules below only add the official components and the two paper
// layouts. One stylesheet serves the A4 PDF and the phone screen.
import { paperFontFaces } from '../../../shared/papersurface/paperFonts.mjs'
import { companionAnalysisStyles } from '../companion-analysis/styles.mjs'

const fontFaces = (base) => paperFontFaces.map(({ family, style, weight, path }) =>
  `@font-face { font-family: '${family}'; font-style: ${style}; font-weight: ${weight}; src: url("${base}${path}") format('opentype'); }`).join('\n')

// 讲义和周读共用的构件：词汇栏（一行一词：词、音标、本文义、课标外标记）。
const SHARED = `
.glossary {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 6mm;
  row-gap: 0.4mm;
  margin: 0;
  font-size: var(--small);
  line-height: 1.5;
}

.glossary-item {
  break-inside: avoid;
}

.glossary-word,
.glossary-gloss {
  display: inline;
  margin: 0;
}

.glossary-word {
  font-family: var(--en);
  font-weight: 700;
}

.glossary-ipa {
  margin: 0 0.4em;
  color: var(--muted);
  font-family: var(--en);
  font-weight: 400;
}

.glossary-off {
  color: var(--green-deep);
}

.glossary-legend {
  margin-top: 0.6mm;
  color: var(--muted);
  font-size: var(--small);
}

@media screen and (max-width: 640px) {
  .glossary {
    grid-template-columns: minmax(0, 1fr);
  }
}
`

const cssString = (value) => `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`

export function handoutStyles({ fontBase, runningLeft, runningRight }) {
  return `${fontFaces(fontBase)}
${companionAnalysisStyles({ houseMark: runningLeft, paginated: false })}
${SHARED}

:root {
  --fs: 10.5pt;
  --lh: 16.5pt;
  --small: 9pt;
  --side: 9pt;
  --side-lh: 13.5pt;
}

:root.handout--large {
  --fs: 12pt;
  --lh: 19.5pt;
  --small: 10.5pt;
  --side: 10.5pt;
  --side-lh: 15.75pt;
}

@page {
  size: A4 portrait;
  margin: 21mm 20mm 24mm 20mm;
  @top-left { content: ${cssString(runningLeft)}; color: var(--green-deep); font: 700 8.5pt/1 var(--zh); letter-spacing: 0.04em; vertical-align: bottom; padding-bottom: 4mm; }
  @top-right { content: ${cssString(runningRight)}; color: var(--ink); font: 700 8.5pt/1 var(--zh); vertical-align: bottom; padding-bottom: 4mm; }
  @bottom-left { content: none; }
  @bottom-right { content: counter(page); color: var(--ink); font: 700 9pt/1 var(--en); vertical-align: top; padding-top: 4mm; }
}

@page:left {
  margin: 21mm 20mm 24mm 20mm;
  @top-left { content: ${cssString(runningLeft)}; color: var(--green-deep); font: 700 8.5pt/1 var(--zh); letter-spacing: 0.04em; }
  @top-right { content: ${cssString(runningRight)}; color: var(--ink); font: 700 8.5pt/1 var(--zh); }
  @bottom-left { content: none; }
  @bottom-right { content: counter(page); color: var(--ink); font: 700 9pt/1 var(--en); }
}

@page:first {
  @top-left { content: none; }
  @top-right { content: none; }
}

html {
  font-size: var(--fs);
  line-height: var(--lh);
}

.handout {
  text-align: start;
}

.handout .frontmatter h1 {
  font-size: 20pt;
  line-height: 28pt;
}

.handout-meta {
  margin-top: 1.5mm;
  color: var(--muted);
  font: 400 var(--small)/var(--lh) var(--zh);
}

/* 讲义版：正文栏加侧栏，约 2:1。侧栏在每一行和它讲的那一块并排。 */
.handout-row {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  column-gap: 7mm;
  break-inside: avoid;
}

.handout-row + .handout-row {
  margin-top: calc(var(--lh) / 3);
}

.handout-section {
  margin-top: var(--lh);
}

.section-head {
  display: flex;
  align-items: baseline;
  gap: 0.5em;
  margin-bottom: calc(var(--lh) / 2);
  color: var(--ink);
  font: 700 13pt/18pt var(--zh);
  break-after: avoid;
}

.section-no {
  color: var(--green-deep);
  font: 700 15pt/18pt var(--en);
}

.section-time {
  color: var(--muted);
  font: 400 var(--small)/18pt var(--zh);
}

.section-lede {
  margin-bottom: calc(var(--lh) / 3);
}

/* 考点卡：三个数，再加各形式的条。 */
.topic-figures {
  display: grid;
  grid-template-columns: repeat(3, max-content);
  column-gap: 9mm;
  margin-bottom: calc(var(--lh) / 2);
}

.topic-figure-value {
  display: block;
  color: var(--green-deep);
  font: 700 20pt/24pt var(--en);
  font-variant-numeric: lining-nums tabular-nums;
}

.topic-figure-label {
  color: var(--muted);
  font: 400 var(--small)/1.3 var(--zh);
}

.topic-forms {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr) max-content;
  column-gap: 3mm;
  row-gap: 0.6mm;
  align-items: center;
  line-height: 1.3;
}

.topic-form {
  font-family: var(--en);
  font-weight: 700;
}

.topic-form-bar {
  height: 6pt;
  border-radius: 0 1.5pt 1.5pt 0;
  background: var(--green);
}

.topic-scope {
  margin-top: calc(var(--lh) / 2);
  color: var(--muted);
  font-size: var(--small);
}

/* 方法步骤：步号、一句话、一个真题短例。 */
.steps {
  margin: 0;
  padding: 0;
  list-style: none;
}

.step {
  display: grid;
  grid-template-columns: 1.6em minmax(0, 1fr);
}

.step-no {
  color: var(--green-deep);
  font: 700 var(--fs)/var(--lh) var(--en);
}

.step-example {
  margin-top: 0.6mm;
}

.step-why {
  color: var(--muted);
}

/* 练习：空的长度同卷面，出处淡墨小字。 */
.practice {
  margin: 0;
  padding: 0;
  list-style: none;
}

.practice-item {
  display: grid;
  grid-template-columns: 1.6em minmax(0, 1fr);
}

.practice-no {
  color: var(--green-deep);
  font: 700 var(--fs)/var(--lh) var(--en);
}

.practice-blank {
  display: inline-block;
  width: 6.5em;
  height: 1em;
  margin: 0 0.15em;
  border-bottom: 0.6pt solid var(--ink);
  vertical-align: -0.15em;
}

.practice-hint {
  white-space: nowrap;
}

.practice-source {
  display: block;
  color: var(--muted);
  font: 400 var(--small)/1.4 var(--zh);
}

.contrast-pair + .contrast-pair {
  margin-top: calc(var(--lh) / 3);
}

.contrast-line {
  display: grid;
  grid-template-columns: 1.6em minmax(0, 1fr);
}

.contrast-point {
  margin-top: 0.6mm;
  padding-left: 1.6em;
}

/* 侧注：老师版印答案和讲法，学生版留白。 */
.side-note {
  color: var(--ink);
  font: 400 var(--side)/var(--side-lh) var(--zh);
}

.side-label {
  display: block;
  color: var(--green-deep);
  font-weight: 700;
}

.side-answer {
  color: var(--green-deep);
  font: 700 calc(var(--side) + 1pt)/var(--side-lh) var(--en);
  margin-right: 0.4em;
}

.handout--student .side-note--empty .side-label {
  color: var(--line);
  font-weight: 400;
}

.answer-page {
  break-before: page;
  font-size: 9.5pt;
  line-height: 14pt;
}

:root.handout--large .answer-page {
  font-size: var(--fs);
  line-height: var(--lh);
}

.answer-page .question-answer,
.answer-page .analysis-prose {
  font-size: inherit;
  line-height: inherit;
}

.answer-list {
  column-count: 2;
  column-gap: 7mm;
}

.answer-item .question-number {
  align-self: start;
}

.section-open {
  break-inside: avoid;
}

.answer-item {
  display: grid;
  grid-template-columns: 2.6em minmax(0, 1fr);
  break-inside: avoid;
}

.answer-item + .answer-item {
  margin-top: calc(var(--lh) / 2);
}

.colophon {
  margin-top: calc(var(--lh) * 2);
  color: var(--muted);
  font: 400 8.5pt/13pt var(--zh);
}

@media screen {
  html {
    background: #efefea;
  }

  .handout {
    width: 210mm;
    margin: 24px auto;
    padding: 21mm 20mm 24mm;
    background: var(--paper);
  }
}

/* 手机屏幕版：同一份配方，单栏连续阅读，侧栏折到段后。 */
@media screen and (max-width: 640px) {
  :root,
  :root.handout--large {
    --fs: 16px;
    --lh: 26px;
    --small: 13.5px;
    --side: 14.5px;
    --side-lh: 22px;
  }

  html {
    background: var(--paper);
  }

  .handout {
    width: auto;
    margin: 0;
    padding: 20px 18px 40px;
  }

  .handout .frontmatter h1 {
    font-size: 24px;
    line-height: 32px;
  }

  .handout-row {
    display: block;
  }

  .side-note {
    margin-top: 8px;
    padding: 10px 12px;
    border-radius: 6px;
    background: var(--tint);
  }

  .side-note--empty {
    display: none;
  }

  .topic-figures {
    column-gap: 22px;
  }

  .answer-page {
    margin-top: 40px;
  }

  .answer-list {
    column-count: 1;
  }

  .glossary {
    grid-template-columns: minmax(0, 1fr);
  }
}
`
}

export function readerStyles({ fontBase, a3 }) {
  return `${fontFaces(fontBase)}
${companionAnalysisStyles({ houseMark: '獭石周读', paginated: false })}
${SHARED}

:root {
  --fs: 11pt;
  --lh: 16.5pt;
  --small: 9pt;
}

@page {
  size: ${a3 ? 'A3 landscape' : 'A4 portrait'};
  margin: 0;
}

@page:first {
  margin: 0;
}

@page:left {
  margin: 0;
}

html {
  font-size: var(--fs);
  line-height: var(--lh);
}

.reader {
  text-align: start;
  text-align-last: start;
}

.a3-sheet {
  display: flex;
  width: 420mm;
  height: 297mm;
  break-after: page;
}

.reader-page > * {
  flex-shrink: 0;
}

.reader-page {
  display: flex;
  flex-direction: column;
  width: 210mm;
  height: 297mm;
  padding: 12mm 15mm 14mm;
  overflow: hidden;
  break-after: page;
  background: var(--paper);
}

.reader--a3 .reader-page {
  break-after: auto;
}

.reader-running {
  display: flex;
  justify-content: space-between;
  margin-bottom: 5mm;
  color: var(--green-deep);
  font: 700 8pt/1 var(--zh);
  letter-spacing: 0.04em;
}

.reader-folio {
  margin-top: auto;
  padding-top: 3mm;
  color: var(--ink);
  font: 700 9pt/1 var(--en);
  text-align: center;
  text-align-last: center;
}

.reader-masthead {
  margin-bottom: 2mm;
}

.reader-title {
  color: var(--ink);
  font: 700 38pt/44pt var(--zh);
  letter-spacing: 0.06em;
}

.reader-issue {
  margin-top: 1.5mm;
  color: var(--muted);
  font: 400 9pt/1.4 var(--zh);
}

.reader-tier {
  margin-left: 1em;
  color: var(--green-deep);
  font-weight: 700;
}

.reader .title-rule {
  margin: 3.5mm 0 5mm;
}

.reader-article + .reader-article,
.reader-article + .reader-chart,
.reader-exercise + .reader-exercise {
  margin-top: 5mm;
}

.reader-kicker {
  color: var(--green-deep);
  font: 700 8.5pt/1.4 var(--zh);
  letter-spacing: 0.04em;
}

.reader-headline {
  margin: 1mm 0 1.5mm;
  color: var(--ink);
  font: 700 21pt/25pt var(--en);
}

.reader-article--short .reader-headline {
  font-size: 14pt;
  line-height: 18pt;
}

.reader-chart .reader-headline {
  font-size: 13pt;
  line-height: 17pt;
}

.reader-standfirst {
  margin-bottom: 3mm;
  color: var(--muted);
  font: 400 11pt/15pt var(--en);
}

/* 现版留作对照：导语仍是斜体。三个新版型导语一律正体（读写障碍排版指南：不用斜体）。 */
.reader--v0 .reader-standfirst {
  font-style: italic;
}

.reader-columns {
  column-count: 2;
  column-gap: 7mm;
  column-rule: 0.35pt solid var(--line);
  column-fill: balance;
}

/* 两篇短文一栏一篇，各自不跨栏；栏间那条发丝线就是双栏的栏线。 */
.reader-pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  column-gap: 0;
}

.reader-pair > * {
  padding-right: 3.5mm;
}

.reader-pair > * + * {
  padding: 0 0 0 3.5mm;
  border-left: 0.35pt solid var(--line);
}

.reader-pair .reader-article + .reader-article {
  margin-top: 0;
}

.reader-pair .glossary {
  grid-template-columns: minmax(0, 1fr);
}

.reader-body p {
  font-family: var(--en);
  text-indent: 1.4em;
  /* 学习者读物不断词，接受右边不齐。 */
  hyphens: manual;
}

.reader-body p:first-child {
  text-indent: 0;
}

.reader-words {
  color: var(--muted);
  font: 400 var(--small)/1.6 var(--zh);
}

.reader-think {
  margin-top: 1.5mm;
  font-size: 9.5pt;
  line-height: 14pt;
}

.reader .glossary {
  margin-top: 3mm;
}

.reader .long-sentences {
  margin-top: 4mm;
  font-size: 10pt;
  line-height: 15pt;
}

.reader .long-sentence-source {
  font-family: var(--en);
}

.reader-chart {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  column-gap: 7mm;
  align-items: start;
}

.chart-svg {
  width: 100%;
  height: auto;
}

/* SVG 一个单位约 0.95pt（图宽约 100mm、viewBox 300），坐标字 8.5 单位约 8pt。 */
.chart-axis,
.chart-label {
  fill: var(--muted);
  font: 400 8.5px var(--en);
}

.chart-grid {
  stroke: var(--line-soft);
  stroke-width: 0.5;
}

.chart-line {
  fill: none;
  stroke: var(--green-deep);
  stroke-width: 1.6;
}

.chart-dot {
  fill: var(--green-deep);
}

.chart-note {
  fill: var(--muted);
  font: italic 400 8px var(--en);
}

.chart-caption {
  font-family: var(--en);
  font-size: 10.5pt;
  line-height: 15.5pt;
}

.reader-kicker {
  break-after: avoid;
}

.exercise-passage {
  font-family: var(--en);
}

.exercise-blank {
  display: inline-block;
  min-width: 4.6em;
  border-bottom: 0.6pt solid var(--ink);
  text-align: center;
  text-align-last: center;
  font-weight: 700;
  color: var(--green-deep);
}

.chunk-list {
  break-inside: avoid;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  margin: 0;
  padding: 0;
  list-style: none;
}

.chunk-item b {
  font-family: var(--en);
}

.writing-task {
  font-size: 10pt;
}

.reader-answers {
  color: var(--ink);
  font-size: 9pt;
  line-height: 13.5pt;
}

.reader-answers b {
  font-family: var(--en);
}

.reader-qr {
  display: flex;
  align-items: center;
  gap: 4mm;
  margin-top: auto;
  color: var(--muted);
  font: 400 9pt/1.5 var(--zh);
}

.reader-qr-box {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22mm;
  height: 22mm;
  border-radius: 2pt;
  background: var(--tint);
  color: var(--green-deep);
  font-size: 8pt;
}

.credits {
  margin-top: 5mm;
  font-size: 8pt;
  line-height: 11.5pt;
}

.reader-contents {
  margin-top: 1mm;
  color: var(--ink);
  font: 400 9pt/1.5 var(--zh);
}

.reader .reading-discourse {
  margin-top: 4mm;
  font-size: 10pt;
  line-height: 15pt;
}

.credit-item {
  break-inside: avoid;
}

.credit-item + .credit-item {
  margin-top: 1.4mm;
}

.credit-license {
  color: var(--green-deep);
  font-weight: 700;
}

/* ---- 三个版型共用的新增：难度星和词数、中文导读、文中加粗的表达 ---- */
.reader-meta {
  margin-left: 1em;
  color: var(--muted);
  font-weight: 400;
  letter-spacing: 0;
}

.reader-stars {
  color: var(--green-deep);
  letter-spacing: 0.06em;
}

.reader-standfirst:has(+ .reader-lede) {
  margin-bottom: 1.5mm;
}

.reader-lede {
  margin: 0 0 2mm;
  padding-left: 2.4mm;
  border-left: 1.2pt solid var(--green);
  color: var(--ink);
  font: 400 9.5pt/1.55 var(--zh);
}

.reader-term {
  font-weight: 700;
}

.reader:not(.reader--v0) .reader-qr-box {
  width: 18mm;
  height: 18mm;
}

/* ---- A 报纸式：三栏，栏宽约 55 mm，栏距 4 mm，栏间发丝线；正文 9.5/13.5 ---- */
.reader-page--news {
  padding-right: 18mm;
  padding-left: 18mm;
  font-size: 9.5pt;
  line-height: 13.5pt;
  --small: 8.5pt;
}

.reader-columns--3 {
  column-count: 3;
  column-gap: 4mm;
}

.reader-page--news .reader-standfirst {
  font-size: 10.5pt;
  line-height: 14pt;
}

.reader-page--news .reader-columns--3 .reader-article + .reader-article {
  margin-top: 4mm;
}

.reader-page--news .reader-article--short .reader-headline {
  font-size: 13pt;
  line-height: 16.5pt;
}

.reader-page--news .reader-think {
  font-size: 9pt;
  line-height: 13pt;
}

.reader .glossary--run {
  display: block;
  margin-top: 2mm;
  font-size: var(--small);
  line-height: 1.45;
}

.glossary-run-item .glossary-ipa {
  margin: 0 0.3em;
}

/* ---- B 读本式：正文单栏 112 mm（10.5/17，约 62 字符一行），右侧 50 mm 侧栏放词注 ---- */
.reader-page--book {
  padding-right: 20mm;
  padding-left: 20mm;
  font-size: 10.5pt;
  line-height: 17pt;
  --small: 8.5pt;
}

.reader-book {
  display: grid;
  grid-template-columns: 112mm 50mm;
  column-gap: 8mm;
  align-items: start;
}

.reader-book > :not(.reader-book-main, .reader-side) {
  grid-column: 1 / -1;
}

.reader-side {
  position: relative;
  align-self: stretch;
}

.reader .glossary--side {
  display: block;
  margin: 0;
  line-height: 1.25;
}

.glossary--side .glossary-item,
.reader-side .glossary-legend {
  position: absolute;
  right: 0;
  left: 0;
  margin: 0;
}

/* 词、音标、释义接排，放不下再折行，侧栏不至于比正文长。 */
.glossary--side .glossary-gloss {
  margin-left: 0.3em;
}

.reader-after {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  column-gap: 8mm;
}

.reader-after > * {
  margin-top: 4mm;
}

.reader-page--book .reader-think {
  font-size: 9.5pt;
  line-height: 14pt;
}

/* 收版选项：行距收到 16pt；纸面不印长难句译文（手机上照印）；篇章结构挪走后长难句占满一行；侧栏小图。 */
.reader--leading16 .reader-page--book {
  line-height: 16pt;
}

/* v1（现版双栏 + 新做法）第 1 页放不下时先收行距。 */
.reader--leading-16 .reader-page--below {
  line-height: 16pt;
}

.reader--leading-15 .reader-page--below {
  line-height: 15.5pt;
}

@media print {
  .reader--no-print-translation .reader-translation {
    display: none;
  }
}

.reader-after--single {
  grid-template-columns: minmax(0, 1fr);
}

.reader-chart--side .reader-side .reader-words {
  margin-top: 1mm;
  font-size: 7.5pt;
  line-height: 1.35;
}

.reader-chart--side .chart-caption {
  font-size: 10pt;
  line-height: 15pt;
}

@media screen {
  html {
    background: #efefea;
  }

  .reader-page {
    margin: 24px auto;
  }

  .a3-sheet {
    margin: 24px auto;
  }

  .reader--a3 .reader-page {
    margin: 0;
  }
}

@media screen and (max-width: 640px) {
  :root {
    --fs: 17px;
    --lh: 27px;
    --small: 13.5px;
  }

  html {
    background: var(--paper);
  }

  .reader-page {
    width: auto;
    height: auto;
    margin: 0;
    padding: 18px 18px 28px;
    overflow: visible;
  }

  .reader-columns {
    column-count: 1;
  }

  .reader-pair {
    display: block;
  }

  .reader-pair > *,
  .reader-pair > * + * {
    padding: 0;
    border-left: 0;
  }

  .reader-pair .reader-article + .reader-article {
    margin-top: 28px;
  }

  .reader-folio {
    display: none;
  }

  .reader-title {
    font-size: 40px;
    line-height: 48px;
  }

  .reader-headline {
    font-size: 25px;
    line-height: 31px;
  }

  .reader-article--short .reader-headline {
    font-size: 21px;
    line-height: 27px;
  }

  .reader-standfirst {
    font-size: 17px;
    line-height: 24px;
  }

  .reader .glossary,
  .chunk-list,
  .reader-chart {
    grid-template-columns: minmax(0, 1fr);
  }

  .reader-think,
  .reader .long-sentences,
  .chart-caption,
  .writing-task,
  .reader-answers {
    font-size: 15.5px;
    line-height: 24px;
  }

  .credits {
    font-size: 13px;
    line-height: 19px;
  }

  .reader-columns--3 {
    column-count: 1;
  }

  .reader-page--news,
  .reader-page--book {
    padding: 18px 18px 28px;
    font-size: var(--fs);
    line-height: var(--lh);
  }

  .reader-book,
  .reader-after {
    display: block;
  }

  .glossary--side .glossary-item,
  .reader-side .glossary-legend {
    position: static;
  }

  .reader .glossary--side {
    margin-top: 12px;
  }

  .reader-lede {
    font-size: 15.5px;
    line-height: 24px;
  }
}
`
}
