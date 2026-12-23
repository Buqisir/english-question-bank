// A practice answer sheet (练习用答题卡) for one paper: A4, printable, laid out
// after the gaokao English sheets (全国式 with listening, 广东式 without).
// The model comes from shared/answer-sheet/answerSheetModel.mjs; this file
// packs it onto pages and draws HTML, which Chromium prints to PDF.
//
// The fill-in boxes and marks only look like a scanner sheet: nothing promises
// machine reading, and the sheet carries no official wording (no 监制, no
// barcode box). Colours are ink and grey, not the scanner red (DESIGN.md: no
// new hues).

import { ANSWER_SHEET_LAYOUTS, GENERIC_WRITING_LINES } from '../../shared/answer-sheet/answerSheetLayout.mjs'
import { buildAnswerSheetModel } from '../../shared/answer-sheet/answerSheetModel.mjs'
import { applicationDrawingAreaPolicy } from '../../shared/paper-canonical/applicationDrawingArea.mjs'
import { withChromiumPage } from '../draft-paper/chromiumPool.mjs'
import { rendererPaperFontCss, setPaperContent } from '../paper-fonts.mjs'
import { glyphBoxSvg, textWidthMm } from './centeredGlyphs.mjs'

const esc = value => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const BANNER_HEIGHT = 6
const BLOCK_GAP = 2.5
const SECTION_TITLE = 7
const NUMBER_WIDTH = 6.5
const MIN_SPLIT_LINES = 3
const MIN_ZONE = 18

const BOX_SIDE = 4 // .box side padding
const CORRECTION_INDENT = 8
const CORRECTION_TOP = 1.5

const NOTICES = [
  '答题前，在上方写好姓名、班级和考生号。',
  '选择题用 2B 铅笔把所选字母的方框涂满；改答先擦干净。',
  '非选择题用黑色签字笔写在对应框内，写在框外的不算。',
  '保持卡面整洁，不要折叠、不要弄破。',
]

// ── Choice area ──────────────────────────────────────────────────────────

function chunk(items, size) {
  const chunks = []
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size))
  return chunks
}

// 全国式: listening in its own band; the rest in five-question groups, four
// groups to a band. 广东式: columns of at most nine, and each 大题 (reading,
// 七选五, 完形 …) starts its own column.
function choiceGeometry(model, layout) {
  const bubble = layout.choiceBubble
  const columnWidth = group => NUMBER_WIDTH + Math.max(...group.map(choice => choice.options.length)) * (bubble.width + bubble.gap)
  if (layout.id === 'national') {
    const listening = model.choices.filter(choice => choice.kind === 'listening')
    const rest = model.choices.filter(choice => choice.kind !== 'listening')
    const bands = [...chunk(chunk(listening, layout.choiceGroupSize), layout.choiceGroupsPerBand),
      ...chunk(chunk(rest, layout.choiceGroupSize), layout.choiceGroupsPerBand)]
    const rows = bands.reduce((sum, band) => sum + Math.max(...band.map(group => group.length)), 0)
    return { bands, rows, height: rows * layout.choiceRowPitch + Math.max(0, bands.length - 1) * layout.choiceBandGap + 2 * layout.boxPad, columnWidth }
  }
  const columns = []
  let current = []
  for (const choice of model.choices) {
    const newSection = current.length && current.at(-1).kind !== choice.kind
    if (current.length === layout.choiceColumnSize || newSection) {
      columns.push(current)
      current = []
    }
    current.push(choice)
  }
  if (current.length) columns.push(current)
  const rows = Math.max(0, ...columns.map(column => column.length))
  return { columns, rows, height: rows * layout.choiceRowPitch + 2 * layout.boxPad, columnWidth }
}

// One fill-in box: frame and letter in one SVG, the letter centred on its ink
// (centeredGlyphs.mjs says why not HTML text in a bordered span).
const BUBBLE_STROKE = 0.2
const BUBBLE_FONT_PT = 5.6
const bubble = (layout, label, filled = false) => glyphBoxSvg({
  label, filled, width: layout.choiceBubble.width, height: layout.choiceBubble.height,
  stroke: BUBBLE_STROKE, fontSizePt: BUBBLE_FONT_PT, className: 'bubble',
})

function choiceRow(choice, layout) {
  const bubbles = choice.options.map(label => bubble(layout, label)).join('')
  return `<div class="choice" style="height:${layout.choiceRowPitch}mm"><span class="qno">${choice.number}</span>${bubbles}</div>`
}

function renderChoices(geometry, layout) {
  const width = items => layout.id === 'national' ? layout.choiceGroupWidth : geometry.columnWidth(items) + 1
  const group = items => `<div class="choice-group" style="width:${width(items)}mm">${items.map(choice => choiceRow(choice, layout)).join('')}</div>`
  const body = layout.id === 'national'
    ? geometry.bands.map((band, index) => `<div class="choice-band"${index ? ` style="margin-top:${layout.choiceBandGap}mm"` : ''}>${band.map(group).join('')}</div>`).join('')
    : `<div class="choice-band" style="gap:${layout.choiceColumnGap}mm">${geometry.columns.map(group).join('')}</div>`
  const bars = Array.from({ length: geometry.rows }, (_, index) =>
    `<i class="sync" style="top:${layout.boxPad + (index + 0.5) * layout.choiceRowPitch - 0.6}mm"></i>`).join('')
  return `<section class="box choices" style="height:${geometry.height}mm">
    <div class="choice-label">选择题</div><div class="choice-body">${body}</div>
    <div class="sync-col left">${bars}</div>${layout.id === 'guangdong' ? `<div class="sync-col right">${bars}</div>` : ''}
  </section>`
}

// ── Packing ──────────────────────────────────────────────────────────────
// Every block has a fixed height in mm. Writing blocks are rows of lines and
// may continue on the next page; everything else moves whole.

function blankRows(numbers, layout) {
  return chunk(numbers, layout.grammarFillPerRow)
}

// The 短文改错 passage, broken into printed lines here (not by the browser), so
// the block's height is known when the pages are packed.
export function correctionLines(paragraphs, layout) {
  const { fontPt, wordSpacing } = layout.correction
  // 2 mm kept free: kerning and frame strokes never push a line out.
  const width = layout.contentWidth - 2 * BOX_SIDE - 2
  const space = textWidthMm(' ', fontPt) + wordSpacing
  const lines = []
  for (const paragraph of paragraphs) {
    let line = []
    let used = CORRECTION_INDENT
    let first = true
    const flush = () => {
      lines.push({ text: line.join(' '), first })
      line = []
      used = 0
      first = false
    }
    for (const word of paragraph.split(/\s+/u).filter(Boolean)) {
      const size = textWidthMm(word, fontPt)
      if (line.length && used + space + size > width) flush()
      used += (line.length ? space : 0) + size
      line.push(word)
    }
    if (line.length) flush()
  }
  return lines
}

function writingRows(section, layout) {
  const pitch = layout.linePitch
  const rows = []
  if (section.kind === 'continuation') {
    section.starters.forEach((starter, paragraph) => {
      for (let line = 0; line < layout.continuationLinesPerParagraph; line += 1) {
        rows.push({ type: 'line', pitch, text: line === 0 ? starter : '', starter: line === 0, gapBefore: paragraph > 0 && line === 0 })
      }
    })
    return rows
  }
  for (const heading of section.headings ?? []) rows.push({ type: 'heading', pitch, text: heading })
  if (section.salutation) rows.push({ type: 'plain', pitch, text: section.salutation })
  // The paper's drawing box (做图处): same width share and shape as on the
  // paper, at the top right over the first writing lines (they stop at its
  // edge), so it takes no lines away and the sheet stays two faces.
  if (section.drawing) {
    const side = Math.round(layout.contentWidth * applicationDrawingAreaPolicy.widthRatio / applicationDrawingAreaPolicy.aspectRatio)
    rows.push({ type: 'drawing', pitch: 0, text: section.drawing, side })
  }
  const count = section.kind === 'application' ? layout.applicationLines : GENERIC_WRITING_LINES
  for (let line = 0; line < count; line += 1) rows.push({ type: 'line', pitch, text: line === 0 ? section.opening : '', starter: line === 0 && !!section.opening })
  for (const closing of section.closing) rows.push({ type: 'closing', pitch: layout.closingRowHeight, text: closing, align: section.closingAlign })
  return rows
}

const rowHeight = row => row.pitch + (row.gapBefore ? 2 : 0)

function sectionLabel(index, total) {
  if (total === 1) return '写作'
  return `写作 第${['一', '二', '三', '四'][index] || index + 1}节`
}

const BASE = Object.freeze({ boxPad: 3, headerHeight: 37 })

// Fit two faces without dropping a line: first at full pitch, then with the
// non-writing parts compacted (layout.compact), then each narrower writing
// pitch in layout.linePitchSteps. The result records which step it took
// (`fit`), so a sheet can be traced later.
export function packAnswerSheet(model) {
  const base = ANSWER_SHEET_LAYOUTS[model.layout]
  const attempts = [{ compact: false, linePitch: base.linePitchSteps[0] }]
  if (base.compact) for (const linePitch of base.linePitchSteps) attempts.push({ compact: true, linePitch })
  let packed
  for (const fit of attempts) {
    const layout = { ...base, ...BASE, ...(fit.compact ? base.compact : {}), linePitch: fit.linePitch }
    packed = { ...packPages(model, layout), fit }
    if (packed.pages.length <= base.maxPages) break
  }
  return packed
}

function packPages(model, layout) {
  const pageHeight = layout.contentBottom - layout.contentTop
  const pages = [{ blocks: [], used: layout.headerHeight }]
  const page = () => pages.at(-1)
  const room = () => pageHeight - page().used
  const place = (block) => {
    const needed = block.height + (page().blocks.length || pages.length === 1 ? BLOCK_GAP : 0)
    if (needed > room() && page().blocks.length) pages.push({ blocks: [], used: 0 })
    const gap = page().blocks.length || pages.length === 1 ? BLOCK_GAP : 0
    page().blocks.push(block)
    page().used += block.height + gap
  }

  if (model.choices.length) {
    const geometry = choiceGeometry(model, layout)
    place({ kind: 'choices', geometry, height: geometry.height })
  }
  place({ kind: 'banner', height: BANNER_HEIGHT })
  if (model.blanks.length) {
    const rows = blankRows(model.blanks, layout)
    place({ kind: 'blanks', rows, height: rows.length * layout.grammarFillRowPitch + 2 * layout.boxPad })
  }
  const fallbackGroups = [...new Set(model.fallbacks.map(item => item.title))]
  for (const title of fallbackGroups) {
    const numbers = model.fallbacks.filter(item => item.title === title).map(item => item.number)
    const rows = blankRows(numbers, layout)
    place({ kind: 'blanks', title, rows, height: SECTION_TITLE + rows.length * layout.grammarFillRowPitch + 2 * layout.boxPad })
  }

  // Old national papers: 写作 第一节 短文改错, then 第二节 书面表达.
  const sections = model.corrections.length + model.writing.length
  model.corrections.forEach((section, index) => {
    const lines = correctionLines(section.paragraphs, layout)
    place({ kind: 'correction', label: `${sectionLabel(index, sections)}　${section.title}`, lines,
      height: SECTION_TITLE + CORRECTION_TOP + lines.length * layout.correction.linePitch + 2 * layout.boxPad })
  })

  model.writing.forEach((section, index) => {
    const label = sectionLabel(model.corrections.length + index, sections)
    let rows = writingRows(section, layout)
    let continued = false
    while (rows.length) {
      const frame = SECTION_TITLE + 2 * layout.boxPad + (page().blocks.length ? BLOCK_GAP : 0)
      let space = room() - frame
      const taken = []
      while (rows.length && rowHeight(rows[0]) <= space) {
        space -= rowHeight(rows[0])
        taken.push(rows.shift())
      }
      // The drawing box (row height 0) keeps enough lines under it on its page.
      const drawingAt = taken.findIndex(row => row.type === 'drawing')
      if (drawingAt >= 0 && rows.length && page().blocks.length
        && taken.slice(drawingAt + 1).reduce((sum, row) => sum + rowHeight(row), 0) < taken[drawingAt].side + 1) {
        rows.unshift(...taken.splice(drawingAt))
      }
      // A sign-off never starts a page: it keeps the last line with it.
      while (taken.length && rows.length && rows[0].type === 'closing') rows.unshift(taken.pop())
      // 续写 breaks only between paragraphs; other writing keeps at least
      // MIN_SPLIT_LINES on each side of a break. An empty page takes what fits.
      if (rows.length && page().blocks.length) {
        if (section.kind === 'continuation') {
          while (taken.length && !rows[0].gapBefore) rows.unshift(taken.pop())
        } else if (taken.filter(row => row.type === 'line').length < MIN_SPLIT_LINES) {
          rows.unshift(...taken.splice(0))
        }
      }
      if (!taken.length || (taken.every(row => row.type !== 'line') && rows.length)) {
        rows = [...taken, ...rows]
        pages.push({ blocks: [], used: 0 })
        continue
      }
      const height = SECTION_TITLE + 2 * layout.boxPad + taken.reduce((sum, row) => sum + rowHeight(row), 0)
      place({ kind: 'writing', label: continued ? `${label}（续）` : label, section, rows: taken, height })
      continued = true
      if (rows.length) pages.push({ blocks: [], used: 0 })
    }
  })

  // As on the Guangdong sheet, the unused part of the last face becomes a
  // 「请勿作答」 zone just above its final block (Owner 2026-12-10). The ink
  // version draws it as an outline only, so a school printer spends no ink
  // on it; the red version fills it pink like the original.
  const last = page()
  const spare = room() - BLOCK_GAP
  if (pages.length > 1 && spare >= MIN_ZONE && last.blocks.length) {
    last.blocks.splice(last.blocks.length - 1, 0, { kind: 'zone', height: spare })
    last.used += spare + BLOCK_GAP
  }
  return { layout, pages }
}

// ── Drawing ──────────────────────────────────────────────────────────────

function renderHeader(model, layout) {
  const grid = count => `<span class="grid">${'<i></i>'.repeat(count)}</span>`
  return `<header class="sheet-head" style="height:${layout.headerHeight}mm">
    <h1><span class="paper-name">${esc(model.title)}</span><span class="sheet-name">英语答题卡</span></h1>
    <div class="info">
      <div class="notice"><b>注意事项</b><ol>${NOTICES.map(item => `<li>${esc(item)}</li>`).join('')}</ol>
        <div class="sample">填涂样例　正确 ${bubble(layout, '', true)}　错误 ${bubble(layout, '√')} ${bubble(layout, '×')}</div></div>
      <div class="fields">
        <div class="field"><span class="field-label">姓　名</span><span class="field-line"></span></div>
        <div class="field"><span class="field-label">考生号</span>${grid(10)}</div>
        <div class="field"><span class="field-label">考场号</span>${grid(2)}<span class="field-label second">座位号</span>${grid(2)}</div>
      </div>
      <div class="class-box"><div><span>班级</span><span class="field-line"></span></div><div><span>学号</span><span class="field-line"></span></div></div>
    </div>
  </header>`
}

function renderBlanks(block, layout) {
  const rows = block.rows.map(row => `<div class="blank-row" style="height:${layout.grammarFillRowPitch}mm">${row.map(number =>
    `<span class="blank"><span class="blank-no">${number}.</span><span class="blank-line" style="width:${layout.grammarFillLineLength}mm"></span></span>`).join('')}</div>`).join('')
  return `<section class="box blanks" style="height:${block.height}mm">${block.title ? `<div class="section-title">${esc(block.title)}</div>` : ''}${rows}</section>`
}

function renderCorrection(block, layout) {
  const { linePitch } = layout.correction
  const rows = block.lines.map(line =>
    `<div class="correction-line${line.first ? ' first' : ''}" style="height:${linePitch}mm">${esc(line.text)}</div>`).join('')
  return `<section class="box correction" style="height:${block.height}mm"><div class="section-title">${esc(block.label)}</div>${rows}</section>`
}

function renderWriting(block, layout) {
  const continuation = block.section.kind === 'continuation'
  const rows = block.rows.map((row) => {
    const style = `height:${row.pitch}mm${row.gapBefore ? ';margin-top:2mm' : ''}`
    if (row.type === 'drawing') return `<div class="w-row drawing" style="${style}"><div class="drawing-box" style="width:${row.side}mm;height:${row.side}mm">${esc(row.text)}</div></div>`
    if (row.type === 'heading') return `<div class="w-row heading" style="${style}">${esc(row.text)}</div>`
    if (row.type === 'plain') return `<div class="w-row plain" style="${style}">${esc(row.text)}</div>`
    // A signed letter ends on the right; a lone "Thank you!" sits left, two characters in.
    if (row.type === 'closing') return `<div class="w-row closing ${row.align}" style="${style}">${esc(row.text)}</div>`
    const text = row.text ? `<span class="${continuation ? 'starter' : 'opening'}">${esc(row.text)}</span>` : ''
    return `<div class="w-row line${row.starter ? ' first' : ''}" style="${style}">${text}</div>`
  }).join('')
  return `<section class="box writing ${layout.id}" style="height:${block.height}mm"><div class="section-title">${esc(block.label)}</div>${rows}</section>`
}

function renderBlock(block, layout) {
  switch (block.kind) {
    case 'choices': return renderChoices(block.geometry, layout)
    case 'banner': return `<div class="banner" style="height:${BANNER_HEIGHT}mm">以下为非选择题答题区，请用黑色签字笔在各题框内作答，超出框外的答案无效。</div>`
    case 'blanks': return renderBlanks(block, layout)
    case 'correction': return renderCorrection(block, layout)
    case 'writing': return renderWriting(block, layout)
    case 'zone': return `<div class="zone" style="height:${block.height}mm">请勿在此处作任何标记或作答</div>`
    default: return ''
  }
}

function styles(layout) {
  const { cornerMark, cornerMarkInset, contentLeft, contentWidth, contentTop, choiceBubble } = layout
  return `
@page { size: A4; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { background: #fff; }
body { font-family: 'EQB Termes', 'EQB Source Han Serif', serif; color: #1f1d1a; font-size: 9pt;
  --title: #1f1d1a; --frame: #1f1d1a; --label: #3b3832; --quiet: #5b5750; --soft: #8d8a83; --bubble-text: #6d6961;
  --banner-bg: #ecebe8; --banner-fg: #3b3832; --zone-bg: transparent; --zone-fg: #a29e96; --zone-border: #b9b5ad; }
/* 原卡红粉（Owner 2026-12-10：给想彩色打印的人选；默认墨色加灰）。定位块、作答线仍是黑灰。
   小字（注意事项、选项字母、题号）用深一档的红，白底对比 5.9:1；粉底提示条字 5.5:1（都不低于 4.5:1）。 */
body.color-red { --title: #d6303a; --frame: #e03a3e; --label: #c0262f; --quiet: #c0262f; --soft: #e8636a; --bubble-text: #c0262f;
  --banner-bg: #f8c6de; --banner-fg: #9a1842; --zone-bg: #f9c8e6; --zone-fg: #d48aae; --zone-border: transparent; }
.sheet-page { position: relative; width: 210mm; height: 297mm; overflow: hidden; break-after: page; }
.sheet-page:last-child { break-after: auto; }
.mark { position: absolute; width: ${cornerMark.width}mm; height: ${cornerMark.height}mm; background: #1f1d1a; }
.mark.tl { left: ${contentLeft}mm; top: ${cornerMarkInset - 4}mm; } .mark.tr { right: ${contentLeft}mm; top: ${cornerMarkInset - 4}mm; }
.mark.bl { left: ${contentLeft}mm; bottom: ${cornerMarkInset - 4}mm; } .mark.br { right: ${contentLeft}mm; bottom: ${cornerMarkInset - 4}mm; }
.top-bars { position: absolute; left: ${contentLeft + cornerMark.width + 4}mm; right: ${contentLeft + cornerMark.width + 4}mm; top: ${cornerMarkInset - 3}mm; height: 2mm;
  background: repeating-linear-gradient(90deg, #1f1d1a 0 3.2mm, transparent 3.2mm 5.6mm); }
.content { position: absolute; left: ${contentLeft}mm; top: ${contentTop}mm; width: ${contentWidth}mm; display: flex; flex-direction: column; gap: ${BLOCK_GAP}mm; }
.footer { position: absolute; left: 0; right: 0; bottom: ${cornerMarkInset - 4}mm; text-align: center; font-size: 8pt; color: var(--quiet); line-height: ${cornerMark.height}mm; }
.sheet-head h1 { color: var(--title); text-align: center; font-weight: 600; font-size: 14pt; line-height: ${layout.headerHeight - 28}mm; letter-spacing: 0.02em; }
.sheet-head h1 .sheet-name { margin-left: 3mm; }
.info { display: flex; gap: 3mm; height: 26mm; margin-top: 1mm; }
.notice { flex: 0 0 74mm; color: var(--label); border: 0.25mm solid var(--soft); padding: 1.2mm 2mm; font-size: 6.6pt; line-height: 1.4; }
.notice b { font-size: 7.5pt; }
.notice ol { padding-left: 3.4mm; }
.notice .sample { margin-top: 0.6mm; }
.fields { flex: 1; display: flex; flex-direction: column; justify-content: space-between; color: var(--label); border: 0.25mm solid var(--soft); padding: 1.6mm 2mm; }
.field { display: flex; align-items: center; gap: 1.6mm; height: 6.5mm; font-size: 9pt; }
.field-label { flex: 0 0 auto; width: 11mm; }
.field-label.second { margin-left: 4mm; }
.field-line { flex: 1; border-bottom: 0.25mm solid #1f1d1a; height: 5mm; }
.grid { display: inline-flex; } .grid i { width: 5mm; height: 5.6mm; border: 0.25mm solid var(--soft); margin-left: -0.25mm; }
.class-box { flex: 0 0 40mm; color: var(--label); border: 0.25mm dashed var(--soft); padding: 3mm 2.5mm; display: flex; flex-direction: column; justify-content: space-around; font-size: 9pt; }
.class-box div { display: flex; align-items: flex-end; gap: 2mm; height: 7mm; }
.box { position: relative; border: 0.3mm solid var(--frame); padding: ${layout.boxPad}mm ${BOX_SIDE}mm; flex: 0 0 auto; }
.choices { display: flex; padding-left: 2mm; border-left: 0; border-right: 0; }
.choice-label { writing-mode: vertical-rl; letter-spacing: 0.5em; font-size: 8pt; color: var(--quiet); width: 5mm; align-self: center; }
.choice-body { flex: 1; padding-left: 2mm; }
.choice-band { display: flex; }
.choice { display: flex; align-items: center; font-family: 'EQB Termes', serif; }
.qno { color: var(--label); width: ${NUMBER_WIDTH}mm; text-align: right; padding-right: 1.4mm; font-size: 7.5pt;
  /* Centre the digits, not the font's ascent/descent, on the box row. */
  text-box: trim-both cap alphabetic; }
.bubble { display: inline-block; flex: 0 0 auto; margin-right: ${choiceBubble.gap}mm; overflow: visible; }
.bubble .glyph-box-frame { fill: none; stroke: var(--soft); }
.bubble .glyph-box-letter { fill: var(--bubble-text); }
.bubble.filled .glyph-box-frame { fill: #1f1d1a; stroke: #1f1d1a; }
.notice .bubble { vertical-align: -0.4mm; margin-right: 0.6mm; }
.sync-col { position: absolute; top: 0; bottom: 0; width: 4mm; } .sync-col.left { left: -10mm; } .sync-col.right { right: -10mm; }
.sync { position: absolute; left: 0; width: 4mm; height: 1.2mm; background: #1f1d1a; }
.zone { background: var(--zone-bg); color: var(--zone-fg); border: 0.3mm dashed var(--zone-border); display: flex; align-items: center;
  justify-content: center; font-size: 16pt; letter-spacing: 0.15em; flex: 0 0 auto; }
.banner { background: var(--banner-bg); color: var(--banner-fg); font-size: 8pt; display: flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.section-title { height: ${SECTION_TITLE}mm; line-height: ${SECTION_TITLE - 1.5}mm; font-size: 9pt; color: var(--label); }
.blank-row { display: flex; align-items: flex-end; padding-bottom: 1.5mm; }
.blank { flex: 1; display: flex; align-items: flex-end; font-size: 10pt; }
.blank-no { width: 8mm; }
.blank-line { border-bottom: 0.25mm solid #1f1d1a; height: 5mm; }
.correction .section-title { margin-bottom: ${CORRECTION_TOP}mm; }
.correction-line { font-size: ${layout.correction.fontPt}pt; line-height: 6mm; word-spacing: ${layout.correction.wordSpacing}mm; white-space: nowrap; }
.correction-line.first { padding-left: ${CORRECTION_INDENT}mm; }
.w-row { display: flex; align-items: flex-end; font-size: 11pt; padding-bottom: 0.8mm; }
.w-row.line { border-bottom: 0.25mm solid #77736b; }
.w-row.plain, .w-row.heading { padding-left: 1mm; }
.w-row.heading { justify-content: center; font-weight: 600; }
.w-row.drawing { position: relative; padding: 0; }
.drawing-box { position: absolute; right: 0; top: 1mm; z-index: 1; background: #fff; border: 0.25mm solid #1f1d1a; padding: 1mm; font-size: 9pt; color: var(--label); }
.w-row.closing.right { justify-content: flex-end; padding-right: 8mm; }
.w-row.closing.left { padding-left: 8mm; }
.w-row .opening, .w-row .starter { padding-left: 8mm; }
.writing.guangdong .starter { font-style: italic; }
`
}

// Renderer form (BUB-554): the sheet only ever becomes a PDF, so its fonts are
// named by the render origin (a few KB) instead of ~32 MB of embedded base64
// that setPaperContent would at once swap back out on the main thread (about
// 200 ms per render, plus building the base64 once per process).
export function buildAnswerSheetHtml(model) {
  const { layout, pages, fit } = packAnswerSheet(model)
  const total = pages.length
  const body = pages.map((page, index) => `<div class="sheet-page">
    <i class="mark tl"></i><i class="mark tr"></i><i class="mark bl"></i><i class="mark br"></i>
    ${layout.id === 'national' ? '<i class="top-bars"></i>' : ''}
    <div class="content">${index === 0 ? renderHeader(model, layout) : ''}${page.blocks.map(block => renderBlock(block, layout)).join('')}</div>
    <div class="footer">练习用答题卡 · ${esc(model.title)} · 第 ${index + 1} 面（共 ${total} 面）</div>
  </div>`).join('')
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(model.title)} 英语答题卡</title>
<style>${rendererPaperFontCss()}${styles(layout)}</style></head><body class="color-${model.color === 'red' ? 'red' : 'ink'}" data-layout="${layout.id}" data-listening="${model.listening}" data-line-pitch="${fit.linePitch}" data-compact="${fit.compact}">${body}</body></html>`
}

export function answerSheetFileName(model) {
  return `${model.title.replace(/[\\/:*?"<>|]/gu, '-')}-英语答题卡${model.color === 'red' ? '-红色版' : ''}.pdf`
}

export async function renderAnswerSheetPdf(asset, options = {}) {
  const model = buildAnswerSheetModel(asset, options)
  if (!model.choices.length && !model.blanks.length && !model.fallbacks.length && !model.corrections.length && !model.writing.length) {
    throw Object.assign(new Error('这份卷子没有可作答的题目'), { code: 'ANSWER_SHEET_EMPTY' })
  }
  const html = buildAnswerSheetHtml(model)
  const { fit } = packAnswerSheet(model)
  const pdfBytes = await withChromiumPage(async (page) => {
    await setPaperContent(page, html, { subset: true })
    return page.pdf({ printBackground: true, preferCSSPageSize: true })
  })
  return { model, fit, pdfBytes: Buffer.from(pdfBytes), fileName: answerSheetFileName(model) }
}
