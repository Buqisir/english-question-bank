// BUB-524: student PDF products counted in A3 sheets (one A3 printed on both
// sides = 4 A4 pages). Three products replace largeNoListening / economy8 /
// largeComplete for new versions; the historical planner stays for replay.
//
//   noListening8      12pt, 8 pages, one passage per page where it fits
//   listening8        10.5pt, listening included, one leading, target 8 pages
//   listeningComfort  12pt, listening pages + the noListening8 pages unchanged
//
// Typography, margins, notices and section chrome are the existing student
// product (applyStudentProductLayout). Only leading, page breaks between
// question groups and writing-box heights change. The algorithm measures every
// unit (a group with its preceding section chrome) at two leadings, solves the
// page split with dynamic programming (Mittelbach-style global optimisation
// rather than greedy Paged.js filling), then verifies with one Paged.js render
// and recalibrates on a spill. Spec: Claude Doc「学生卷 PDF 按 A3 纸页数分档：
// 正式改法」rev 27 and Linear BUB-524.
import { applicationDrawingAreaPolicy } from '../../shared/paper-canonical/applicationDrawingArea.mjs'
import { applyStudentProductLayout, HEADING_FIGURE_FIX_CSS } from './studentProductPdf.mjs'
import { applyPlannedGroupBreaks, inspectGroups } from './fixedPagePdfPlanner.mjs'
import { withRendererPaperFonts } from '../paper-fonts.mjs'

export const BLOCK_PDF_EDITIONS = Object.freeze(['noListening8', 'listening8', 'listeningComfort'])
export const BLOCK_PLANNER_VERSION = 'block-student-pdf-v1'
export const BLOCK_PDF_PROFILE = 'student-block-v1'

const STANDARD_BOX = Object.freeze({ application: 65, continuation: 57 })
const PX_PER_PT = 96 / 72
const MM_TO_PT = 72 / 25.4
const STEP = 0.25
// Safety per page plus 1.5 lines at each page break inside a block absorb the
// gaps left by atomic questions (measured on the 2024 I / 2023 four-province papers).
const PAGE_SLACK_PT = 6
const BREAK_SLACK_LINES = 1.5
const MAX_VERIFY_ROUNDS = 8
// A page counts as used when some group fragment on it is taller than this
// (about three lines); an emptier page is a blank page.
const BLANK_PAGE_PX = 60
// Fable 12-18 (巴蜀第六次): a whole-image figure that would leave more than a
// third of the page above it empty shrinks to fit there, never below 70% of
// its width (the text inside must stay readable); otherwise it moves on as before.
const FIGURE_MIN_SCALE = 0.7
const FIGURE_GAP_FRACTION = 1 / 3
const FIGURE_SCALE_ROUNDS = 8
// What a unit starting inside a block must bring onto its first page (Fable
// 12-18): strict-style tiers 20% of the page; flex and over (continuous
// setting) at least 3 body lines after any heading, or one full option line.
const START_RULE = Object.freeze({ strict: Object.freeze({ fraction: 0.2 }), flex: Object.freeze({ bodyLines: 3, optionLines: 1 }) })

// Owner 2026-12-17 (BUB-524): the no-listening ladder. Font size never drops.
// strict: one passage per page, every block 16–20pt, blocks of ≤4 groups / ≤3 pages.
// flex: long readings may run together in one block (any size), each block
//   ≥15 (then ≥14) pt; more blocks first, so cloze / grammar+application /
//   continuation keep a roomy page each; leading spread capped at 3pt.
// comfort12: three A3 sheets, ≤12 pages, strict rules, fewest pages.
export const NO_LISTENING_TIERS = Object.freeze([
  Object.freeze({ tier: 'strict', budget: 8, min: 16, good: 16, maxGroups: 4, maxSpan: 3, spread: null, fewestPages: false, startRule: START_RULE.strict }),
  Object.freeze({ tier: 'flex15', budget: 8, min: 15, good: 15, maxGroups: 12, maxSpan: 8, spread: 3, fewestPages: false, startRule: START_RULE.flex, clozeFirst: true }),
  Object.freeze({ tier: 'flex14', budget: 8, min: 14, good: 14, maxGroups: 12, maxSpan: 8, spread: 3, fewestPages: false, startRule: START_RULE.flex, clozeFirst: true }),
  Object.freeze({ tier: 'comfort12', budget: 12, min: 16, good: 16, maxGroups: 4, maxSpan: 3, spread: null, fewestPages: true, startRule: START_RULE.strict }),
  // Fable 12-18 (D): when the continuation cannot keep one page in comfort12,
  // the three sheets go flexible, never below 15pt (Owner 12-17).
  Object.freeze({ tier: 'comfort12flex', budget: 12, min: 15, good: 15, maxGroups: 12, maxSpan: 12, spread: 3, fewestPages: false, startRule: START_RULE.flex, clozeFirst: true }),
])
const LARGE = Object.freeze({ fontSizePt: 12, max: 20, comfort: 19.5, measure: [16, 22] })
// Guidance 12-23: an application box with printed given lines (salutation,
// opening, closing) keeps at least this much blank height to write in. Paid
// for with at most 0.5pt of leading within the same page count. Below 9mm the
// planner acts, and then restores the full 10.
const APPLICATION_ROOM_MM = 10
const APPLICATION_ROOM_TRIGGER_MM = 9
const APPLICATION_ROOM_MAX_LEADING_PT = 0.5
const SMALL = Object.freeze({ fontSizePt: 10.5, max: 17.5, min: 14, comfort: 16, enough: 17, boxPerStep: 50, measure: [14, 18], budget: 8 })
// Over 8 pages the paper already uses a third A3 sheet: leading may open up to 18pt.
const SMALL_OVER = Object.freeze({ ...SMALL, max: 18, comfort: 18 })
const LISTENING_COMFORT = Object.freeze({ max: 19.5, min: 16 })

// The same selector list the student product uses for its fixed leading.
const LEADING_SELECTORS = `.section-header,.canonical-reading-body,.canonical-reading-title,.canonical-reading-subtitle,.canonical-reading-passage-letter,.canonical-reading-column-heading,.reading-meta-instruction,.canonical-reading-figure figcaption,.canonical-reading-table td,.canonical-reading-table th,.canonical-option-bank-region[data-canonical-bank-heading-state],[data-canonical-writing-chrome-role],.question-group .passage p,.question-group .stem,.question-group .canonical-options,.question-group .canonical-options > span,.question-group .options-inline,.question-group .question,.canonical-option-bank-item,.canonical-option-bank-heading,.canonical-application-prompt,.canonical-application-prompt > p,.canonical-continuation-material,.canonical-continuation-material > p,.canonical-application-given,.canonical-application-given p,.writing-starter-line,.canonical-listening-chrome,.canonical-listening-chrome :is(h2,h3,p,span,div),.canonical-listening-segment-cue,.options-grid--listening,.options-grid--listening > span,p,li,div,span`

function planError(message, details = {}) {
  return Object.assign(new Error(message), { code: 'PAPER_BLOCK_PLAN_IMPOSSIBLE', status: 422, ...details })
}

export function blockEditionFont(edition) {
  if (!BLOCK_PDF_EDITIONS.includes(edition)) throw new Error(`Unknown block PDF edition ${edition}`)
  return edition === 'listening8' ? SMALL.fontSizePt : LARGE.fontSizePt
}

const roundStep = value => Math.round(value / STEP) * STEP

// ---------------------------------------------------------------------------
// HTML: units and per-block leading

// A line like 「General recommendations for daily water intake」 above its table is an
// ordinary paragraph in the source, so nothing kept it there (BUB-734). One printed
// line that is neither a sentence nor a list item stays with the table or figure
// right behind it. The PDF check (scripts/paper-walk/check-title-split.mjs) reads
// the same kind of line.
const CAPTION_MAX_CHARS = 80
// A source or a note belongs to the table above it, not to the one below.
const NOTE_LINE = /^(?:sources?|notes?)\s*[:：]|^(?:adapted from|based on)\b|^(?:来源|注|资料)/iu
const plainText = html => html.replace(/<[^>]+>/g, '').replace(/&(?:#\d+|[a-z]+);/g, '-').trim()
const isTitleLine = html => {
  const text = plainText(html)
  return text.length <= CAPTION_MAX_CHARS && /^[\p{L}\p{N}]/u.test(text) && !NOTE_LINE.test(text) && !/[.,:;?!…"”’。，：；？！、）]$/u.test(text)
}
const TABLE = /<table class="canonical-reading-table"[^>]*data-canonical-table-columns="(\d+)"[\s\S]*?<\/table>/g
// A row of one cell across the whole table.
const ONE_CELL_ROW = /<tr\b([^>]*>\s*<td colspan="(\d+)"(?:(?!<td)[\s\S])*?<\/tr>)/g
const LINE_ABOVE_GRAPHIC = /<p class="canonical-reading-body"((?:(?!<\/p>)[\s\S])*)<\/p>(?=\s*(?:<table class="canonical-reading-table"|<figure class="canonical-reading-figure"|<div class="canonical-reading-heading-figure"))/g
export function keepCaptionLines(html) {
  return html
    .replace(TABLE, (table, columns) => table.replace(ONE_CELL_ROW, (row, rest, span) => (Number(columns) > 1 && span === columns && isTitleLine(row) ? `<tr data-pdf-group-row${rest}` : row)))
    .replace(LINE_ABOVE_GRAPHIC, (line, rest) => (isTitleLine(line) ? `<p class="canonical-reading-body" data-pdf-caption-line${rest}</p>` : line))
}
const CAPTION_CSS = '\n[data-pdf-caption-line],tr[data-pdf-group-row]:not(:last-child){break-after:avoid;page-break-after:avoid}'

function styledBase(html, edition, box) {
  const fontSizePt = blockEditionFont(edition)
  // Reuse the student product typography verbatim. Its 10.5pt variant is only
  // legal under the economy8 id; layout validation is the same contract.
  return applyStudentProductLayout(keepCaptionLines(html), {
    profile: 'student-friendly-v1', fontSizePt, figureLayout: 'natural', answerBoxHeightsMm: box,
  }, fontSizePt === 12 ? 'largeNoListening' : 'economy8')
}

export function splitUnits(html) {
  const bodyStart = html.indexOf('</header>')
  const bodyEnd = html.lastIndexOf('</body>')
  if (bodyStart < 0 || bodyEnd < bodyStart || html.indexOf('<header class="canonical-paper-opening"') < 0) {
    throw planError('学生卷缺少卷头或正文，无法分块')
  }
  const start = bodyStart + '</header>'.length
  const body = html.slice(start, bodyEnd)
  const units = []
  let cursor = 0
  for (const match of body.matchAll(/<section class="question-group"[^>]*data-canonical-group-id="([^"]+)"[^>]*>/g)) {
    const end = body.indexOf('</section>', match.index) + '</section>'.length
    if (end < match.index + 10 || match.index < cursor) throw planError('题组 HTML 嵌套，无法分块')
    const chunk = body.slice(cursor, end)
    units.push({
      id: match[1],
      listening: /data-canonical-group-type="listening"/.test(match[0]),
      grammar: /data-canonical-group-type="grammarFill"/.test(match[0]),
      cloze: /data-canonical-group-type="cloze"/.test(match[0]),
      application: /canonical-application-response/.test(chunk),
      continuation: /canonical-continuation-response/.test(chunk),
      start: cursor, end,
    })
    cursor = end
  }
  if (!units.length) throw planError('学生卷没有题组')
  return { head: html.slice(0, start), headerStart: html.indexOf('<header class="canonical-paper-opening"'), body, units, tail: body.slice(cursor), closing: html.slice(bodyEnd) }
}

// Writing layouts shared by every edition (Owner's flexible rule, Fable
// 12-18): grammar fill + application share one page and the continuation has
// its own; when grammar + application overflow a page, the application takes
// a page alone. The last entry is the unconstrained fallback.
export function writingLayouts(units) {
  const application = units.findIndex(unit => unit.application)
  const continuation = units.findIndex(unit => unit.continuation)
  const pages = indexes => {
    const set = new Set(indexes.filter(index => index >= 0))
    return { starts: set, single: set }
  }
  const layouts = []
  if (application > 0 && units[application - 1].grammar && continuation === application + 1) {
    layouts.push({ writing: 'grammar+application', ...pages([application - 1, continuation]) })
  }
  if (application >= 0 || continuation >= 0) layouts.push({ writing: 'application', ...pages([application, continuation]) })
  layouts.push({ writing: 'free', starts: new Set(), single: new Set() })
  return layouts
}

export function leadingCss(blocks) {
  return blocks.map((block, index) => `[data-pdf-block="${index}"]{--paper-seven-baseline:${block.lh}pt;--paper-cloze-baseline:${block.lh}pt;--paper-grammar-fill-baseline:${block.lh}pt;--paper-heading-line-height:${block.lh}pt;line-height:${block.lh}pt!important}
[data-pdf-block="${index}"] :is(${LEADING_SELECTORS}){line-height:${block.lh}pt!important}`).join('\n')
}

// Scales multiply the figure's own width ratio (from the canonical HTML).
function figureCss(html, figureScales = {}) {
  return Object.entries(figureScales).map(([id, scale]) => {
    const quoted = id.replace(/["\\]/g, '\\$&')
    const at = html.indexOf(`data-canonical-block-id="${id}"`)
    const own = at < 0 ? 1 : Number(/--canonical-media-width-ratio:([0-9.]+)/.exec(html.slice(at, html.indexOf('>', at)))?.[1] ?? 1)
    return `\nfigure[data-canonical-block-id="${quoted}"],figure[data-canonical-block-id="${quoted}"] img{--canonical-media-width-ratio:${Math.round(own * scale * 1000) / 1000}!important}`
  }).join('')
}

// blocks: [{ from, to, lh }] over unit indexes; every block after the first
// starts on a new page. `isolated` drops the opening (measurement only).
function buildBlockHtml(parts, blocks, { isolated = false, extraCss = '' } = {}) {
  const { head, headerStart, body, units, tail, closing } = parts
  const opening = blocks[0].from === 0 && !isolated ? head : head.slice(0, headerStart)
  const inner = blocks.map((block, index) => units.slice(block.from, block.to + 1).map((unit, n) =>
    `<div class="pdf-block-unit" data-pdf-block="${index}" data-pdf-unit="${block.from + n}"${n === 0 && (index > 0 || opening !== head) ? ' data-pdf-planned-break' : ''}>${body.slice(unit.start, unit.end)}</div>`).join('')).join('')
  const lead = opening !== head ? '<div class="pdf-block-lead">&nbsp;</div>' : ''
  const css = `<style data-pdf-block-product="${BLOCK_PDF_PROFILE}">${HEADING_FIGURE_FIX_CSS}${CAPTION_CSS}\n${leadingCss(blocks)}${extraCss}</style></head>`
  return applyPlannedGroupBreaks((opening + lead + inner + tail + closing).replace('</head>', css), [])
}

// ---------------------------------------------------------------------------
// Measurement: every unit on its own page at two leadings. Line wrapping
// depends only on the measure (column width), so height = a + b × leading.

async function measureUnits(parts, at, render) {
  const blocks = parts.units.map((_, index) => ({ from: index, to: index, lh: at }))
  const html = buildBlockHtml(parts, blocks, { isolated: true, extraCss: '\n.pdf-block-unit{display:flow-root}' })
  const result = await render(html, { generatePdf: false, inspect: page => page.evaluate(() => {
    const heights = {}
    let area = 0
    for (const pageElement of document.querySelectorAll('.pagedjs_page')) {
      area = pageElement.querySelector('.pagedjs_area').getBoundingClientRect().height
      for (const element of pageElement.querySelectorAll('.pdf-block-unit')) {
        const key = element.dataset.pdfBlock
        heights[key] = (heights[key] || 0) + element.getBoundingClientRect().height
      }
    }
    return { heights, area }
  }) })
  return result.inspection
}

async function measureOpening(parts, lh, render) {
  const html = buildBlockHtml(parts, [{ from: 0, to: 0, lh }], { extraCss: '\n.pdf-block-unit{display:flow-root}' })
  const result = await render(html, { generatePdf: false, inspect: page => page.evaluate(() => {
    const pageElement = document.querySelector('.pagedjs_page')
    const area = pageElement.querySelector('.pagedjs_area').getBoundingClientRect()
    const unit = pageElement.querySelector('.pdf-block-unit')
    return unit ? unit.getBoundingClientRect().top - area.top : 0
  }) })
  return result.inspection
}

export async function measureBlockModel(parts, { render, at = LARGE.measure }) {
  const [low, high] = at
  const under = low - 2
  const [a, b, c, opening] = await Promise.all([
    measureUnits(parts, low, render), measureUnits(parts, high, render), measureUnits(parts, under, render), measureOpening(parts, low, render)])
  const areaPt = a.area / PX_PER_PT
  return {
    areaPt,
    openingPt: opening / PX_PER_PT,
    units: parts.units.map((unit, index) => {
      const hLow = (a.heights[index] || 0) / PX_PER_PT
      const hHigh = (b.heights[index] || 0) / PX_PER_PT
      // A unit that breaks across pages at the high leading picks up the
      // break's waste there (南开六质: a 400-word continuation read 20pt too
      // tall at 14pt); near one page its slope comes from the two low points.
      const [x0, h0, x1, h1] = hHigh > areaPt * 0.95 ? [under, (c.heights[index] || 0) / PX_PER_PT, low, hLow] : [low, hLow, high, hHigh]
      const slope = (h1 - h0) / (x1 - x0)
      return { id: unit.id, fixedPt: h1 - x1 * slope, perLeadingPt: slope }
    }),
  }
}

// ---------------------------------------------------------------------------
// Dynamic programming over unit ranges (pure; unit-tested without Chromium).

export function blockHeight(model, units, from, to, lh, box) {
  let height = from === 0 ? model.openingPt : 0
  for (let index = from; index <= to; index += 1) {
    height += model.units[index].fixedPt + model.units[index].perLeadingPt * lh
    if (units[index].application) height += (box.application - STANDARD_BOX.application) * MM_TO_PT
    if (units[index].continuation) height += (box.continuation - STANDARD_BOX.continuation) * MM_TO_PT
  }
  return height
}

function fits(model, units, from, to, span, lh, box) {
  return blockHeight(model, units, from, to, lh, box) + PAGE_SLACK_PT * span + (span - 1) * BREAK_SLACK_LINES * lh <= span * model.areaPt
}

function largestLeading(model, units, from, to, span, box, { min, max }) {
  for (let lh = max; lh >= min - 1e-9; lh -= STEP) if (fits(model, units, from, to, span, lh, box)) return lh
  return null
}

// Box yields before leading: keep the standard box when the block already
// reaches `target`; otherwise shrink by 5mm steps to the paper's floor.
function evaluateBlock(model, units, from, to, span, target, options) {
  const hasApplication = units.slice(from, to + 1).some(unit => unit.application)
  const hasContinuation = units.slice(from, to + 1).some(unit => unit.continuation)
  const box = { ...STANDARD_BOX }
  const leading = () => largestLeading(model, units, from, to, span, box, options)
    ?? (options.lastTry?.(from, to, span, box) ? options.min : null)
  const own = () => ({ ...(hasApplication ? { application: box.application } : {}), ...(hasContinuation ? { continuation: box.continuation } : {}) })
  if (!hasApplication && !hasContinuation) return { lh: leading(), box: {} }
  let best = null
  for (let step = 0; step < 12; step += 1) {
    const lh = leading()
    if (lh !== null && (!best || lh > best.lh)) best = { lh, box: own() }
    if (lh !== null && lh >= target) return { lh, box: own() }
    if (box.application <= options.floor.application && box.continuation <= options.floor.continuation) break
    if (hasApplication) box.application = Math.max(options.floor.application, box.application - 5)
    if (hasContinuation) box.continuation = Math.max(options.floor.continuation, box.continuation - 5)
  }
  return best ?? { lh: null, box: {} }
}

function solveOnce(model, units, options, target, good) {
  const { budget, maxGroups, maxSpan, comfort, fewestPages } = options
  const key = value => [Math.min(value.minL, good), value.blocks, fewestPages ? -value.pages : 0, value.minL, value.boxSum, value.sumL]
  const better = (a, b) => {
    if (!b) return true
    const ka = key(a); const kb = key(b)
    for (let index = 0; index < ka.length; index += 1) {
      if (ka[index] > kb[index] + 1e-9) return true
      if (ka[index] < kb[index] - 1e-9) return false
    }
    return false
  }
  const memo = new Map()
  const solve = (from, used) => {
    if (from === units.length) return { minL: Infinity, blocks: 0, pages: 0, boxSum: 0, sumL: 0, plan: [] }
    const memoKey = `${from},${used}`
    if (memo.has(memoKey)) return memo.get(memoKey)
    let best = null
    for (let to = from; to < Math.min(units.length, from + maxGroups); to += 1) {
      if (to > from && options.starts?.has(to)) break
      const spans = options.single?.has(from) ? 1 : maxSpan
      for (let span = 1; span <= spans && used + span <= budget; span += 1) {
        const block = evaluateBlock(model, units, from, to, span, target, options)
        if (block.lh === null) continue
        // Fable 12-20 (2021 浙江 1 月): a spare page is not spent stretching a
        // block that fits one page fewer into a mostly empty last page.
        if (span > 1 && blockHeight(model, units, from, to, block.lh, { ...STANDARD_BOX, ...block.box }) < (span - 0.5) * model.areaPt
          && (!options.halfRelaxed || evaluateBlock(model, units, from, to, span - 1, target, options).lh !== null)) continue
        const rest = solve(to + 1, used + span)
        if (!rest) continue
        const candidate = {
          minL: Math.min(rest.minL, Math.min(block.lh, comfort)), blocks: rest.blocks + 1, pages: rest.pages + span,
          boxSum: rest.boxSum + Object.values(block.box).reduce((sum, value) => sum + value, 0),
          sumL: rest.sumL + block.lh,
          plan: [{ from, to, span, lh: block.lh, box: block.box }, ...rest.plan],
        }
        if (better(candidate, best)) best = candidate
      }
    }
    memo.set(memoKey, best)
    return best
  }
  return solve(0, 0)
}

// Two passes: the first finds the tightest block with standard boxes; the
// second lets boxes shrink only where that raises a block towards it.
export function solveBlockPlan(model, units, options) {
  let good = options.good
  let solution = solveOnce(model, units, options, options.comfort, good)
  if (solution) solution = solveOnce(model, units, options, Math.min(options.comfort, solution.minL), good) ?? solution
  if (solution && solution.minL < good) {
    good = solution.minL
    solution = solveOnce(model, units, options, Math.min(options.comfort, solution.minL), good) ?? solution
  }
  if (!solution) return null
  if (options.spread !== null) {
    const cap = solution.minL + options.spread
    solution = { ...solution, plan: solution.plan.map(block => ({ ...block, lh: Math.min(block.lh, cap) })) }
  }
  return solution
}

// ---------------------------------------------------------------------------
// Verification against a real Paged.js render

export function combinedBox(plan) {
  const box = { ...STANDARD_BOX }
  for (const block of plan) Object.assign(box, block.box)
  return box
}

function blankPages(result) {
  const blank = []
  for (let page = 1; page <= result.pageCount; page += 1) {
    if (!result.inspection.some(group => group.fragments.some(fragment => fragment.page === page && fragment.height > BLANK_PAGE_PX))) blank.push(page)
  }
  return blank
}

// Checks each block starts on its planned page and stays within its span.
// Returns the first spill as { index, overPt } or null.
export function findSpill(plan, units, result) {
  const byId = new Map(result.inspection.map(group => [group.id, group]))
  let page = 1
  for (const [index, block] of plan.entries()) {
    const groups = units.slice(block.from, block.to + 1).map(unit => byId.get(unit.id))
    if (groups.some(group => !group)) return { index, overPt: 24 }
    const pages = [...new Set(groups.flatMap(group => group.pages))]
    const last = page + block.span - 1
    if (Math.min(...pages) !== page || Math.max(...pages) > last) {
      const over = groups.flatMap(group => group.fragments).filter(fragment => fragment.page > last)
        .reduce((sum, fragment) => sum + fragment.height, 0) / PX_PER_PT
      return { index, overPt: Math.max(over, 12) }
    }
    page = Math.max(...pages) + 1
  }
  return null
}

// Units whose writing prompt and box landed on different pages.
function splitWriting(result, units) {
  const split = []
  for (const group of result.inspection) {
    const index = units.findIndex(unit => unit.id === group.id)
    if (index < 0) continue
    if (group.applicationPresent && !(group.applicationPromptPages?.length === 1 && group.applicationAnswerPages?.length === 1
      && group.applicationPromptPage === group.applicationAnswerPage)) split.push(index)
    if (group.continuationAnswerPages && !(group.continuationAnswerPages.length === 1 && group.continuationMaterialPages?.length === 1
      && group.continuationMaterialPages[0] === group.continuationAnswerPages[0])) split.push(index)
  }
  return split
}

// For the planning log: where each writing family's parts landed.
function writingSplits(result) {
  return result.inspection.filter(group => group.applicationPresent || group.continuationAnswerPages || (group.optionBankPages?.length ?? 0) > 1)
    .map(group => ({ id: group.id, prompt: group.applicationPromptPages ?? group.continuationMaterialPages, answer: group.applicationAnswerPages ?? group.continuationAnswerPages, bank: group.optionBankPages }))
}

function writingIntact(result, units) {
  const application = result.inspection.filter(group => group.applicationPresent)
  const continuation = result.inspection.filter(group => group.continuationAnswerPages)
  if (application.length !== units.filter(unit => unit.application).length) return false
  if (continuation.length !== units.filter(unit => unit.continuation).length) return false
  return !result.inspection.some(group => (group.optionBankPages?.length ?? 0) > 1)
    && application.every(group => group.applicationPromptPages?.length === 1 && group.applicationAnswerPages?.length === 1
      && group.applicationPromptPage === group.applicationAnswerPage)
    // Fable 12-18 (D): the continuation's material and box share one page.
    && continuation.every(group => group.continuationAnswerPages.length === 1
      && group.continuationMaterialPages?.length === 1
      && group.continuationMaterialPages[0] === group.continuationAnswerPages[0])
}

// The largest blank between the box's top, its given lines and its foot; a box
// that prints only the closing has all its room above the first line.
export function blankInBox(measured) {
  if (!measured?.lines.length) return null
  const { box, lines } = measured
  let writable = 0
  let below = box.top
  for (const line of [...lines].sort((a, b) => a.top - b.top)) {
    writable = Math.max(writable, line.top - below)
    below = Math.max(below, line.bottom)
  }
  writable = Math.max(writable, box.bottom - below)
  return { writableMm: writable * 25.4 / 96, givenMm: (box.bottom - box.top - writable) * 25.4 / 96 }
}

// Hard check (BUB-524 acceptance): every given text in a writing box
// (Dear…/Yours…, the two continuation starters) shows in full inside its box.
// A box that clips or pushes out its given text is an overflow of that family.
// A unit that starts on the next page can leave an empty shell at the foot of
// this one (嘉兴 2025-12); nothing of it is printed there, so it is not counted.
// `shells` keeps counting them: 有听力小字 has its own layout rules, and guidance
// (12-24) wants its results unchanged.
export async function inspectBlockProduct(page, { shells = false } = {}) {
  const groups = await inspectGroups(page)
  const clipped = await page.evaluate(() => {
    const failures = []
    for (const box of document.querySelectorAll('.pagedjs_page :is(.canonical-application-response,.canonical-continuation-response)')) {
      const outer = box.getBoundingClientRect()
      const family = box.matches('.canonical-application-response') ? 'application' : 'continuation'
      if (box.scrollHeight > box.clientHeight + 1) { failures.push(family); continue }
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent.trim()) continue
        range.selectNodeContents(walker.currentNode)
        if ([...range.getClientRects()].some(rect => rect.width && (rect.top < outer.top - 1 || rect.bottom > outer.bottom + 1
          || rect.left < outer.left - 1 || rect.right > outer.right + 1))) { failures.push(family); break }
      }
    }
    return failures
  })
  // Blank height left in an application box that prints given lines.
  const applicationRoom = blankInBox(await page.evaluate(() => {
    const box = document.querySelector('.pagedjs_page .canonical-application-response')
    if (!box?.querySelector('.canonical-application-given')) return null
    const outer = box.getBoundingClientRect()
    const lines = []
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(walker.currentNode)
      for (const rect of range.getClientRects()) if (rect.width && rect.height) lines.push(rect)
    }
    return { box: { top: outer.top, bottom: outer.bottom }, lines: lines.map(({ top, bottom }) => ({ top, bottom })) }
  }))
  // Blank height at the foot of the page each writing box is on.
  const boxRoom = await page.evaluate(() => {
    const out = {}
    const pages = [...document.querySelectorAll('.pagedjs_page')]
    for (const [family, selector] of [['application', '.canonical-application-response'], ['continuation', '.canonical-continuation-response']]) {
      const found = document.querySelectorAll(`.pagedjs_page ${selector}`)
      if (found.length !== 1) continue
      const owner = found[0].closest('.pagedjs_page')
      const foot = owner.querySelector('.pagedjs_page_content').getBoundingClientRect().bottom
      const used = Math.max(...[...owner.querySelectorAll('[data-pdf-unit]')].map(unit => unit.getBoundingClientRect().bottom))
      if (Number.isFinite(used)) out[family] = { page: pages.indexOf(owner) + 1, freeMm: Math.max(0, foot - used) * 25.4 / 96 }
    }
    return out
  })
  const figureGaps = await page.evaluate((fraction) => {
    const pages = [...document.querySelectorAll('.pagedjs_page')]
    const free = content => {
      const area = content.getBoundingClientRect()
      let bottom = area.top
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent.trim() || walker.currentNode.parentElement.closest('style,script')) continue
        const range = document.createRange()
        range.selectNodeContents(walker.currentNode)
        for (const rect of range.getClientRects()) if (rect.width && rect.height) bottom = Math.max(bottom, rect.bottom)
      }
      for (const node of content.querySelectorAll('img,svg:not(.figure-block-weave svg),.figure-block,table,.canonical-application-response,.canonical-continuation-response')) {
        const rect = node.getBoundingClientRect()
        if (rect.width && rect.height) bottom = Math.max(bottom, rect.bottom)
      }
      return { free: area.bottom - bottom, height: area.height, top: area.top }
    }
    const gaps = []
    for (const figure of document.querySelectorAll('.pagedjs_page figure.canonical-reading-figure[data-canonical-block-id]')) {
      // Only a figure that is one whole image in the source (drawn as that image or as a figure block).
      if ((figure.querySelectorAll('img').length !== 1 && !figure.querySelector('.figure-block')) || figure.querySelector('figcaption')?.textContent.trim()) continue
      const index = pages.indexOf(figure.closest('.pagedjs_page'))
      if (index < 1) continue
      const content = pages[index].querySelector('.pagedjs_page_content')
      const before = pages[index - 1].querySelector('.pagedjs_page_content')
      const rect = figure.getBoundingClientRect()
      const here = free(content)
      // The figure opens its page and the page before belongs to the same group.
      if (rect.top - here.top > 24) continue
      const group = figure.closest('[data-canonical-group-id]')?.getAttribute('data-canonical-group-id')
      if (!group || !before.querySelector(`[data-canonical-group-id="${CSS.escape(group)}"]`)) continue
      const previous = free(before)
      if (previous.free < previous.height * fraction) continue
      gaps.push({ id: figure.getAttribute('data-canonical-block-id'), page: index + 1, figurePx: rect.height, freePx: previous.free })
    }
    return gaps
  }, FIGURE_GAP_FRACTION)
  // A whole-image figure near the top of a page whose unit's section chrome
  // ended the page before (rule A): the room left under that chrome.
  const orphanFigures = await page.evaluate(() => {
    const pages = [...document.querySelectorAll('.pagedjs_page')]
    const out = []
    for (const figure of document.querySelectorAll('.pagedjs_page figure.canonical-reading-figure[data-canonical-block-id]')) {
      if ((figure.querySelectorAll('img').length !== 1 && !figure.querySelector('.figure-block')) || figure.querySelector('figcaption')?.textContent.trim()) continue
      const index = pages.indexOf(figure.closest('.pagedjs_page'))
      const unit = figure.closest('[data-pdf-unit]')?.getAttribute('data-pdf-unit')
      if (index < 1 || !unit || out.some(entry => entry.unit === unit)) continue
      const before = pages[index - 1].querySelectorAll(`[data-pdf-unit="${CSS.escape(unit)}"]`)
      if (!before.length) continue
      const content = pages[index].querySelector('.pagedjs_page_content').getBoundingClientRect()
      const previous = pages[index - 1].querySelector('.pagedjs_page_content').getBoundingClientRect()
      const rect = figure.getBoundingClientRect()
      const lead = rect.top - content.top
      if (lead > 80) continue
      const used = Math.max(...[...before].map(element => element.getBoundingClientRect().bottom))
      out.push({ unit, id: figure.getAttribute('data-canonical-block-id'), figurePx: rect.height, leadPx: lead, freePx: previous.bottom - used })
    }
    return out
  })
  // Per unit (group plus its section chrome): the height it has on each page.
  const least = shells ? -1 : 1
  const unitPages = await page.evaluate(least => {
    const pages = [...document.querySelectorAll('.pagedjs_page')]
    const out = {}
    for (const element of document.querySelectorAll('.pagedjs_page [data-pdf-unit]')) {
      const unit = element.getAttribute('data-pdf-unit')
      const pageNumber = pages.indexOf(element.closest('.pagedjs_page')) + 1
      const rect = element.getBoundingClientRect()
      if (rect.height < least) continue
      ;(out[unit] ||= {})[pageNumber] = ((out[unit] ||= {})[pageNumber] || 0) + rect.height
    }
    return out
  }, least)
  // Lines a unit brings onto its first page, inside its group (not the section
  // chrome before it): body text lines (headings excluded) and option lines.
  const unitStartLines = await page.evaluate(least => {
    const pages = [...document.querySelectorAll('.pagedjs_page')]
    const heading = '.section-header,.canonical-reading-title,.canonical-reading-passage-letter,.canonical-reading-subtitle,.canonical-reading-column-heading,.reading-meta-instruction,[data-canonical-writing-chrome-role],h1,h2,h3,h4'
    const option = '.canonical-options,.options-inline,.options-grid--listening,.canonical-option-bank-item,.canonical-option-bank-region'
    const out = {}
    for (const element of document.querySelectorAll('.pagedjs_page [data-pdf-unit]')) {
      const unit = element.getAttribute('data-pdf-unit')
      const pageNumber = pages.indexOf(element.closest('.pagedjs_page')) + 1
      if ((out[unit] && out[unit].page <= pageNumber) || element.getBoundingClientRect().height < least) continue
      const body = new Set(); const options = new Set()
      for (const group of element.querySelectorAll('[data-canonical-group-id]')) {
        const walker = document.createTreeWalker(group, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (!node.textContent.trim() || node.parentElement.closest(heading)) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          const target = node.parentElement.closest(option) ? options : body
          for (const rect of range.getClientRects()) if (rect.width && rect.height) target.add(Math.round(rect.top / 4))
        }
      }
      const figures = [...element.querySelectorAll('[data-canonical-group-id] figure img')].filter(image => image.getBoundingClientRect().height > 0).length
      out[unit] = { page: pageNumber, bodyLines: body.size, optionLines: options.size, figures }
    }
    return out
  }, least)
  return { groups, clipped, applicationRoom, boxRoom, figureGaps, orphanFigures, unitPages, unitStartLines }
}

// Renders a plan; without fixed figure scales, shrinks whole-image figures
// that would leave a big gap (see FIGURE_MIN_SCALE) and renders again.
async function renderPlan(html, edition, plan, render, { generatePdf = true, figureScales = null, seedScales = {} } = {}) {
  const box = combinedBox(plan)
  const parts = splitUnits(styledBase(html, edition, box))
  const scales = { ...seedScales, ...(figureScales ?? {}) }
  const failedScales = {}
  let result
  for (let round = 0; ; round += 1) {
    result = await render(buildBlockHtml(parts, plan, { extraCss: figureCss(html, scales) }), { inspect: page => inspectBlockProduct(page, { shells: edition === 'listening8' }), generatePdf })
    if (result.inspection.clipped.length) {
      throw Object.assign(new Error(`写作框里给定的文字没有完整显示：${result.inspection.clipped.join(', ')}`), {
        code: 'PAPER_LAYOUT_OVERFLOW', answerBoxFamily: result.inspection.clipped[0],
      })
    }
    if (figureScales || round >= FIGURE_SCALE_ROUNDS) break
    // First guess from the measured room (margins and Paged.js need a little
    // more); a figure that still moves on shrinks 3% at a time down to 70%,
    // and one that cannot fit even then keeps its size.
    let changed = false
    for (const gap of result.inspection.figureGaps) {
      if (gap.id in failedScales) continue
      const next = gap.id in scales
        ? Math.round((scales[gap.id] - 0.03) * 100) / 100
        : Math.min(0.99, Math.floor(((gap.freePx - 24) / gap.figurePx) * 100) / 100)
      if (next < FIGURE_MIN_SCALE) {
        if (gap.id in scales) { delete scales[gap.id]; failedScales[gap.id] = true; changed = true }
        continue
      }
      scales[gap.id] = next
      changed = true
    }
    if (!changed) break
  }
  return { ...result, inspection: result.inspection.groups, unitPages: result.inspection.unitPages,
    unitStartLines: result.inspection.unitStartLines, orphanFigures: result.inspection.orphanFigures,
    applicationRoom: result.inspection.applicationRoom, boxRoom: result.inspection.boxRoom, figureScales: scales }
}

// Fable 12-18 (BUB-530 review, A/B): a unit that starts inside a block must
// bring enough of itself onto its first page: section chrome alone (or with a
// line or two) at a page foot is a defect everywhere; strict-style tiers also
// refuse a new group starting below 80% of the page. Returns unit indexes that
// must open their own block instead.
function lowStarts(plan, result, areaPt, rule) {
  const low = []
  for (const block of plan) {
    for (let unit = block.from + 1; unit <= block.to; unit += 1) {
      const pages = Object.entries(result.unitPages?.[unit] ?? {}).map(([page, px]) => [Number(page), px]).sort((a, b) => a[0] - b[0])
      if (pages.length < 2) continue
      if (rule.fraction !== undefined) {
        if (pages[0][1] < rule.fraction * areaPt * PX_PER_PT) low.push(unit)
      } else {
        const lines = result.unitStartLines?.[unit]
        // Fable 12-20 (n093): a figure of the group under the title also opens it.
        if (!lines || (lines.bodyLines < rule.bodyLines && lines.optionLines < rule.optionLines && !(lines.figures > 0))) low.push(unit)
      }
    }
  }
  return low
}

function floorFor(html, fontSizePt) {
  return {
    application: html.includes('data-canonical-drawing-area-id=') ? applicationDrawingAreaPolicy.minimumApplicationHeightMm : 24,
    continuation: fontSizePt === 12 ? 27 : 24,
  }
}

// The application box height a finished plan still needs (its printed given
// lines + 10mm), or null when it has about that room (≥9mm), prints none, or
// holds a drawing area.
export function applicationHeightNeeded(result, html, { below = APPLICATION_ROOM_TRIGGER_MM, room: target = APPLICATION_ROOM_MM } = {}) {
  const room = result.applicationRoom
  if (!room || room.writableMm >= below || html.includes('data-canonical-drawing-area-id=')) return null
  return Math.max(24, Math.ceil(room.givenMm + target))
}

// The same after the box took the blank under it (R3): growing is enough only
// when it brings the full 10mm; otherwise leading is given as before.
function heightStillNeeded(before, after, html) {
  return applicationHeightNeeded(before, html) === null ? null
    : applicationHeightNeeded(after, html, { below: APPLICATION_ROOM_MM, room: APPLICATION_ROOM_MM })
}

// Tries to give the application box `application` mm (given lines + 10mm; when
// that fits nowhere, the 9mm that would have been left alone): at the plan's leading,
// then up to 0.5pt lower (never below `min`). At each leading the continuation
// box yields first, down to `floor`, and keeps the largest size that fits.
// `attempt(lh, box, enough)` returns { plan }, { overflow: family } when given text
// overflows that box, { short: mm } when the layout holds but the box needs mm
// (a crowded box squeezes the gaps around its given lines, so they measure
// 2–3mm taller once it has room), or {}. Null: not possible.
export async function makeApplicationRoom({ application, attempt, ...options }) {
  for (const enough of [APPLICATION_ROOM_MM, APPLICATION_ROOM_TRIGGER_MM]) {
    const found = await makeRoom({ ...options, application: Math.max(24, application - APPLICATION_ROOM_MM + enough),
      attempt: (lh, box) => attempt(lh, box, enough) })
    if (found) return found
  }
  return null
}

async function makeRoom({ application, continuation, floor, lh: start, min, attempt }) {
  if (application > STANDARD_BOX.application) return null
  const sizes = []
  for (let size = continuation; size > floor; size -= 5) sizes.push(size)
  sizes.push(floor)
  for (let lh = start; lh >= Math.max(min, start - APPLICATION_ROOM_MAX_LEADING_PT) - 1e-9; lh = roundStep(lh - STEP)) {
    const open = sizes.slice() // a continuation box its own starters overflow is no candidate at this leading
    let least = await attempt(lh, { application, continuation: open.at(-1) })
    while (least.overflow === 'continuation' && open.length > 1) {
      open.pop()
      least = await attempt(lh, { application, continuation: open.at(-1) })
    }
    while (least.short > application && least.short <= STANDARD_BOX.application) {
      application = least.short
      least = await attempt(lh, { application, continuation: open.at(-1) })
    }
    let found = least.plan
    if (!found) continue
    for (let low = 0, high = open.length - 1; low < high;) {
      const probe = Math.floor((low + high) / 2)
      const { plan } = await attempt(lh, { application, continuation: open[probe] })
      if (plan) { found = plan; high = probe } else low = probe + 1
    }
    return found
  }
  return null
}

// Guidance 12-24 (R3): blank left at the foot of a finished plan's writing
// pages goes back to the boxes, 1mm at a time up to the standard sizes. When
// both boxes share a page, each mm goes to the one further from its standard.
// Returns the sizes on the way, smallest first; [] when there is nothing to give.
export function boxGrowth(box, room, families = ['application', 'continuation']) {
  const short = (size, family) => STANDARD_BOX[family] - size[family]
  const shared = room.application && room.continuation && room.application.page === room.continuation.page
  const free = { application: room.application?.freeMm ?? 0, continuation: room.continuation?.freeMm ?? 0 }
  const sizes = []
  let size = box
  for (;;) {
    const open = families.filter(family => short(size, family) > 0 && free[family] >= 1)
    if (!open.length) return sizes
    const next = open.reduce((a, b) => short(size, b) > short(size, a) ? b : a)
    size = { ...size, [next]: size[next] + 1 }
    for (const family of shared ? ['application', 'continuation'] : [next]) free[family] -= 1
    sizes.push(size)
  }
}

// Same pages for every unit, and nothing the plan did not already have.
export function sameLayout(before, after) {
  const pages = result => JSON.stringify(Object.entries(result.unitPages ?? {}).map(([unit, on]) => [unit, Object.keys(on)]))
  return after.pageCount === before.pageCount && pages(after) === pages(before)
}

// `attempt(box)` returns a finished plan with that box, or null when anything
// but the boxes would change. All the room is tried first; if that is too
// much, each box alone finds the most it can take. Null: nothing to give.
export async function growBoxes({ box, room, attempt }) {
  const all = boxGrowth(box, room)
  if (!all.length) return null
  const whole = await attempt(all.at(-1))
  if (whole) return whole
  let found = null
  let reached = box
  const shared = room.application?.page === room.continuation?.page
  for (const families of shared ? [['application', 'continuation']] : [['application'], ['continuation']]) {
    const sizes = boxGrowth(reached, room, families)
    let low = -1
    for (let high = sizes.length; low + 1 < high;) {
      const probe = Math.floor((low + high) / 2)
      const plan = await attempt(sizes[probe])
      if (plan) { found = plan; low = probe } else high = probe
    }
    if (low >= 0) reached = sizes[low]
  }
  return found
}

// Guidance 12-23: in the 12pt ladder the limit is how much leading the
// application block gives (≤0.5pt), not the tier's own minimum. It stops at the
// lowest minimum for that sheet count (8 pages 14pt, three sheets 15pt), and
// the record names the tier whose minimum still covers the result.
function laterTiers(tier) {
  const from = NO_LISTENING_TIERS.findIndex(entry => entry.tier === tier)
  return NO_LISTENING_TIERS.slice(from).filter(entry => entry.budget === NO_LISTENING_TIERS[from].budget)
}
export const lowestLeading = tier => Math.min(...laterTiers(tier).map(entry => entry.min))
export const tierForLeading = (tier, lowest) => laterTiers(tier).find(entry => entry.min <= lowest + 1e-9)?.tier ?? tier

// The block editions: only the block that holds the application changes; every
// other block and the page count stay as planned.
export async function roomInBlocks(options) {
  const open = await growInBlocks(options)
  if (heightStillNeeded(options.result, open.result, options.html) === null) return open
  const roomy = await applicationRoomInBlocks(options)
  return roomy.tight ? { ...open, tight: applicationHeightNeeded(open.result, options.html) !== null } : { ...roomy, ...await growInBlocks({ ...options, ...roomy }) }
}

async function growInBlocks({ html, edition, units, blocks, result, startRule, areaPt, render, log }) {
  const known = lowStarts(blocks, result, areaPt, startRule)
  const grown = await growBoxes({ box: combinedBox(blocks), room: result.boxRoom ?? {}, attempt: async box => {
    const next = blocks.map((block, at) => {
      const has = family => units.slice(block.from, block.to + 1).some(unit => unit[family]) || (at === blocks.length - 1 && block.box[family] !== undefined)
      return { ...block, box: { ...block.box, ...(has('application') ? { application: box.application } : {}), ...(has('continuation') ? { continuation: box.continuation } : {}) } }
    })
    let tried
    try { tried = await renderPlan(html, edition, next, render, { figureScales: result.figureScales ?? {} }) } catch (error) {
      if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
      return null
    }
    const kept = sameLayout(result, tried) && writingIntact(tried, units)
      && !lowStarts(next, tried, areaPt, startRule).some(unit => !known.includes(unit))
    log.push({ grow: box, pages: tried.pageCount, kept })
    return kept ? { blocks: next, result: tried } : null
  } })
  return grown ?? { blocks, result }
}

async function applicationRoomInBlocks({ html, edition, units, blocks, result, min, startRule, areaPt, floor, render, log }) {
  const application = applicationHeightNeeded(result, html)
  if (application === null) return { blocks, result }
  const index = blocks.findIndex(block => units.slice(block.from, block.to + 1).some(unit => unit.application))
  const block = blocks[index]
  const shared = units.slice(block.from, block.to + 1).some(unit => unit.continuation)
  const { continuation } = combinedBox(blocks)
  const known = lowStarts(blocks, result, areaPt, startRule)
  const found = await makeApplicationRoom({ application, continuation, floor: shared ? Math.min(floor, continuation) : continuation, lh: block.lh, min,
    attempt: async (lh, box, enough) => {
      const next = blocks.map((entry, at) => at === index ? { ...entry, lh, box: { ...entry.box, application: box.application, ...(shared ? { continuation: box.continuation } : {}) } } : entry)
      // 有听力大字 keeps all its boxes on the last block.
      if (blocks.at(-1).box.application !== undefined) next[next.length - 1] = { ...next.at(-1), box: { ...next.at(-1).box, ...box } }
      let tried
      try { tried = await renderPlan(html, edition, next, render) } catch (error) {
        if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
        log.push({ room: box, lh, overflow: error.answerBoxFamily || 'layout' })
        return { overflow: error.answerBoxFamily || 'layout' }
      }
      const failed = [
        ['pages', tried.pageCount !== result.pageCount],
        ['spill', findSpill(next, units, tried)],
        ['blankPage', blankPages(tried).length > 0],
        ['writingSplit', !writingIntact(tried, units)],
        ['lowStart', lowStarts(next, tried, areaPt, startRule).some(unit => !known.includes(unit))],
      ].filter(([, bad]) => bad).map(([name]) => name)
      const short = applicationHeightNeeded(tried, html, { below: enough, room: enough })
      log.push({ room: box, lh, pages: tried.pageCount, failed, ...(short ? { short } : {}) })
      if (short && !failed.length) return { short }
      return !failed.length ? { plan: { blocks: next, result: tried } } : {}
    } })
  return found ?? { blocks, result, tight: true }
}

// A spill adds its excess to the block's last unit as a fixed height, but the
// excess is mostly a question that could not be split and moved on whole, so it
// says little about a smaller leading (漳州 2026-05: 89pt over at 14.75pt, none
// at 14pt). A block that only those heights rule out, and that has not been
// rendered at the tier's smallest leading, may be rendered there once.
export function lastTryFor(measured, units, min) {
  const spilled = []
  const tried = new Set()
  const key = (from, to, span) => `${from}-${to}/${span}`
  return {
    spill(block) {
      spilled.push(block)
      if (block.lh <= min + 1e-9) tried.add(key(block.from, block.to, block.span))
    },
    allows: (from, to, span, box) => !tried.has(key(from, to, span))
      && spilled.some(block => block.to >= from && block.to <= to) && fits(measured, units, from, to, span, min, box),
    /** The lowest leading at which this block spilled, or null. */
    failedAt: block => spilled.filter(entry => key(entry.from, entry.to, entry.span) === key(block.from, block.to, block.span))
      .reduce((least, entry) => least === null ? entry.lh : Math.min(least, entry.lh), null),
  }
}

function withinSpread(plan, spread) {
  const leading = plan.map(block => block.lh)
  return spread === null || Math.max(...leading) - Math.min(...leading) <= spread + 1e-9
}

// Guidance 12-24: the same added height makes a block skip leadings that fit
// (青岛 2026-02: spilled at 15.75pt, planned at 15pt, fits at 15.5pt). A finished
// plan gets them back, up to one step under the spill, and then the blocks held
// down with it; boxes, page count and every unit's pages stay. `attempt(plan)`
// renders and returns the result, or null when anything else changed.
export async function raiseLeading({ plan, result, failedAt, spread, max, attempt }) {
  const start = plan
  let gained = 0
  const at = (index, lh) => plan.map((block, i) => i === index ? { ...block, lh } : block)
  for (let index = 0; index < plan.length; index += 1) {
    const failed = failedAt(plan[index])
    if (failed === null) continue
    for (let lh = roundStep(failed - STEP); lh > plan[index].lh + 1e-9; lh = roundStep(lh - STEP)) {
      const next = at(index, lh)
      const tried = withinSpread(next, spread) && await attempt(next)
      if (tried) { gained = Math.max(gained, lh - plan[index].lh); plan = next; result = tried; break }
    }
  }
  if (gained && spread !== null) {
    // Tightest first: it holds the others down.
    for (const index of plan.map((_, i) => i).sort((a, b) => plan[a].lh - plan[b].lh)) {
      if (plan[index].lh > start[index].lh) continue
      const lh = Math.min(max, roundStep(plan[index].lh + gained))
      const next = at(index, lh)
      const tried = lh > plan[index].lh && withinSpread(next, spread) && await attempt(next)
      if (tried) { plan = next; result = tried }
    }
  }
  return { plan, result }
}

// Plan + verify one tier. Spills add the measured excess to the block's last
// unit and replan (never below the tier's minimum leading); a box that its
// own given text overflows raises that family's floor by 5mm and replans.
async function planTier(html, edition, parts, model, tier, render, log, profile = LARGE) {
  const units = parts.units
  const options = { ...tier, comfort: profile.comfort, max: profile.max, floor: tier.floor ?? floorFor(html, profile.fontSizePt) }
  if (tier.forced?.size) options.starts = new Set([...(options.starts ?? []), ...tier.forced])
  const calibrated = structuredClone(model)
  const measured = structuredClone(model) // without what spills added
  const known = lastTryFor(measured, units, options.min)
  const solve = () => solveBlockPlan(calibrated, units, options)
    ?? (tier.afterSpill ? solveBlockPlan(calibrated, units, { ...options, lastTry: known.allows }) : null)
  let solution = solve()
  if (!solution) log.push({ tier: tier.tier, writing: tier.writing, clozeStart: tier.clozeStart, unsolvable: true })
  for (let round = 0; solution && round < MAX_VERIFY_ROUNDS; round += 1) {
    let result
    try {
      result = await renderPlan(html, edition, solution.plan, render)
    } catch (error) {
      if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
      log.push({ tier: tier.tier, writing: tier.writing, round, overflow: error.answerBoxFamily || error.splitGroupId || 'layout' })
      if (['application', 'continuation'].includes(error.answerBoxFamily)) {
        const used = combinedBox(solution.plan)[error.answerBoxFamily]
        if (used >= STANDARD_BOX[error.answerBoxFamily]) return null
        options.floor = { ...options.floor, [error.answerBoxFamily]: Math.min(STANDARD_BOX[error.answerBoxFamily], used + 5) }
      } else {
        const index = units.findIndex(unit => unit.id === error.splitGroupId)
        if (index < 0) return null
        calibrated.units[index].fixedPt += 24
        measured.units[index].fixedPt += 24
      }
      solution = solve()
      continue
    }
    const spill = findSpill(solution.plan, units, result)
    const blank = blankPages(result)
    const intact = writingIntact(result, units)
    const low = spill ? [] : lowStarts(solution.plan, result, model.areaPt, tier.startRule ?? START_RULE.flex)
    log.push({ tier: tier.tier, writing: tier.writing, clozeStart: tier.clozeStart, ...(tier.lowStartAccepted ? { lowStartOk: true } : {}), round, pages: result.pageCount,
      spill: spill ? units[solution.plan[spill.index].from].id : null, blank, lowStart: low.map(index => units[index].id), ...(intact ? {} : { writingSplit: writingSplits(result) }) })
    if (low.length) {
      options.starts = new Set([...(options.starts ?? []), ...low])
      solution = solve()
      continue
    }
    if (!spill && !blank.length && intact && result.pageCount <= tier.budget) {
      const raised = edition !== 'noListening8' ? { plan: solution.plan, result } : await raiseLeading({ plan: solution.plan, result, failedAt: known.failedAt, spread: options.spread, max: options.max,
        attempt: async plan => {
          let tried
          try { tried = await renderPlan(html, edition, plan, render, { figureScales: result.figureScales ?? {} }) } catch (error) {
            if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
            return null
          }
          const kept = sameLayout(result, tried) && writingIntact(tried, units) && !lowStarts(plan, tried, model.areaPt, tier.startRule ?? START_RULE.flex).length
          log.push({ tier: tier.tier, raise: plan.map(block => block.lh), pages: tried.pageCount, kept })
          return kept ? tried : null
        } })
      return { plan: solution.plan, result, rounds: round + 1, raised: raised.plan === solution.plan ? null : raised }
    }
    // Fable 12-18 (D): a writing prompt that left its box's page moves into a
    // one-page block of its own, where its box may yield to fit it.
    const split = spill || blank.length || intact ? [] : splitWriting(result, units)
      .filter(index => !(options.starts?.has(index) && options.single?.has(index)))
    if (split.length) {
      options.starts = new Set([...(options.starts ?? []), ...split])
      options.single = new Set([...(options.single ?? []), ...split])
      solution = solve()
      continue
    }
    if (!spill) return null
    known.spill(solution.plan[spill.index])
    calibrated.units[solution.plan[spill.index].to].fixedPt += spill.overPt + PAGE_SLACK_PT
    solution = solve()
  }
  if (!solution && !log.at(-1).unsolvable) log.push({ tier: tier.tier, writing: tier.writing, clozeStart: tier.clozeStart, unsolvable: true })
  return null
}

function planRecord(edition, tier, units, plan, result, rounds) {
  return {
    planner: BLOCK_PLANNER_VERSION, edition, tier, fontSizePt: blockEditionFont(edition),
    pageCount: result.pageCount, verifyRounds: rounds,
    answerBoxHeightsMm: combinedBox(plan),
    blocks: plan.map(block => ({ fromGroupId: units[block.from].id, toGroupId: units[block.to].id, pages: block.span, lineHeightPt: block.lh })),
    ...(Object.keys(result.figureScales ?? {}).length ? { figureScales: { ...result.figureScales } } : {}),
  }
}

function assertListening(parts, expected) {
  const listening = parts.units.filter(unit => unit.listening).length
  if (expected ? listening !== 2 : listening !== 0) {
    throw planError(expected ? '有听力版需要完整的两个听力题组' : '无听力大字的输入不能含听力题组', { code: 'LISTENING_PAIR_REQUIRED' })
  }
  return listening
}

// ---------------------------------------------------------------------------
// Products

// forcedIds: groups that must open a block (有听力大字 moves a section title
// that reached a page foot behind the listening pages; Fable 12-20, rule A).
async function planNoListening8(html, render, tiers = NO_LISTENING_TIERS, forcedIds = []) {
  const parts = splitUnits(styledBase(html, 'noListening8', STANDARD_BOX))
  assertListening(parts, false)
  const forced = new Set(forcedIds.map(id => parts.units.findIndex(unit => unit.id === id)).filter(index => index > 0))
  const model = await measureBlockModel(parts, { render })
  const log = []
  // Leading tier first (Fable 12-18): inside each tier the writing rule, then
  // the application alone, then unconstrained; only then the next tier.
  const layouts = writingLayouts(parts.units)
  // Fable 12-19 (B): in strict and comfort12 a group starting below 80% of a
  // page is a preference inside the tier, never a reason to drop a tier: for
  // each layout the 20% rule first, then the flex floor (≥3 body lines or one
  // option line), recorded as lowStartAccepted.
  const attempts = tiers.flatMap(tier => clozeLayouts(tier, layouts, parts.units).flatMap(layout => tier.startRule === START_RULE.strict
    ? [[tier, layout], [{ ...tier, startRule: START_RULE.flex, lowStartAccepted: true }, layout]]
    : [[tier, layout]]))
  // Before a third A3 sheet (or giving up), the tiers so far get one more pass in
  // which a spill alone rules nothing out (see lastTryFor). Papers that fit in
  // the first pass are planned as before.
  const threeSheets = tier => tier.tier.startsWith('comfort12')
  const passes = [false, true].flatMap(more => {
    const same = attempts.filter(([tier]) => threeSheets(tier) === more)
    return [...same, ...same.map(([tier, layout]) => [{ ...tier, afterSpill: true }, layout])]
  })
  const spilled = new Set() // attempts the first pass found unsolvable after a spill
  for (const [tier, layout] of passes) {
    const name = JSON.stringify([tier.tier, tier.budget, tier.floor, tier.lowStartAccepted, layout.writing, layout.clozeStart])
    if (tier.afterSpill && !spilled.has(name)) continue
    const from = log.length
    const fit = await planTier(html, 'noListening8', parts, model, { ...tier, ...layout, forced }, render, log)
    if (!fit && log.slice(from).some(entry => entry.spill) && log.at(-1).unsolvable) spilled.add(name)
    if (fit) {
      const room = ({ plan: planned, result: rendered }) => roomInBlocks({ html, edition: 'noListening8', units: parts.units, blocks: planned, result: rendered,
        min: lowestLeading(tier.tier), startRule: tier.startRule, areaPt: model.areaPt, floor: floorFor(html, LARGE.fontSizePt).continuation, render, log })
      let { raised } = fit
      let roomy = await room(raised ?? fit)
      // The raised leading must not cost the application box its room.
      if (raised && roomy.tight) {
        const plain = await room(fit)
        if (!plain.tight) { raised = null; roomy = plain }
      }
      const { blocks, result, tight } = roomy
      const recovered = [...(tier.afterSpill ? ['spill'] : []), ...(raised ? ['leading'] : [])]
      const record = (name, planned, rendered) => ({ ...planRecord('noListening8', name, parts.units, planned, rendered, fit.rounds),
        ...(layout.clozeStart === false ? { clozeStartInfeasible: true } : {}),
        ...(tier.lowStartAccepted && lowStarts(planned, rendered, model.areaPt, START_RULE.strict).length ? { lowStartAccepted: true } : {}) })
      return { pdfBytes: result.pdfBytes, pageCount: result.pageCount, inspection: result.inspection,
        writing: layout.writing, plan: { ...record(tierForLeading(tier.tier, Math.min(...blocks.map(block => block.lh))), blocks, result),
          ...(recovered.length ? { recovered } : {}), ...(tight ? { applicationGivenTight: true } : {}) },
        // Before the leading was raised and the boxes took their room:
        // 有听力大字 replans from here.
        ...(blocks === fit.plan ? {} : { basePlan: { ...record(tier.tier, fit.plan, fit.result), ...(tier.afterSpill ? { recovered: ['spill'] } : {}) } }), log }
    }
  }
  throw planError('无听力大字：四级阶梯都排不进（≤12 页、行距 ≥14pt），不降字号；列给 Owner', { log })
}

// Listening first, filled to whole pages (19.5 → 16pt), then the
// noListening8 blocks exactly as planned. Paged.js page counts are not
// monotone in leading, so every listening candidate is rendered.
// Fable 12-18 (BUB-530 review, C): flex tiers first try the cloze on a page
// of its own (with each writing layout), then the same tier without it; the
// plan then records that the cloze page was not possible in that tier.
function clozeLayouts(tier, layouts, units) {
  const cloze = units.findIndex(unit => unit.cloze && !unit.listening)
  if (!tier.clozeFirst || cloze <= 0) return layouts
  return [
    ...layouts.map(layout => ({ ...layout, clozeStart: true, starts: new Set([...layout.starts, cloze]) })),
    ...layouts.map(layout => ({ ...layout, clozeStart: false })),
  ]
}

// Fable 12-18 (巴蜀第二次): 有听力大字 stays within 12 pages. When listening
// plus the no-listening plan would pass 12, the body is planned again within
// 12 − listening pages: 16–20pt strict, then flex 15, flex 14 (a page ceiling,
// not a target). Only when all three fail does it keep the no-listening plan
// and run over 12 pages (reported to the Owner, never dropped).
const COMFORT_PAGE_LIMIT = 12
// Guidance 12-21 (R2): when the listening-comfort body has to leave the
// no-listening plan it keeps that plan's tier and never goes below its boxes,
// adding one page at a time up to the pages left; only then may the boxes
// shrink to the paper's floor (again from the fewest pages), and only then
// does the tier drop. Within one page count the solver trades as everywhere
// else: the box yields first, then the leading (Owner 12-17), but never below
// the kept boxes before the second step.
// Guidance 12-21 (R2, 黄冈二模): here pages are the lever, so the rule that a
// k-page block fills at least k − 0.5 pages applies only when the block would
// fit one page fewer at all (halfRelaxed); without that a group a little over
// one page could never take the extra page it needs.
function comfortYieldTiers(tiers, firstBudget, lastBudget, keepBox) {
  return tiers.flatMap(tier => {
    const first = Math.min(firstBudget(tier), lastBudget)
    const budgets = Array.from({ length: lastBudget - first + 1 }, (_, extra) => first + extra)
    const at = (budget, floor) => Object.freeze({ ...tier, budget, halfRelaxed: true, ...(floor ? { floor } : {}),
      maxSpan: tier.maxSpan === 3 ? Math.min(3, budget) : Math.min(tier.maxSpan, budget) })
    const kept = budgets.map(budget => at(budget, keepBox))
    return keepBox ? [...kept, ...budgets.map(budget => at(budget, null))] : kept
  })
}

// The boxes a no-listening plan used (standard where a family is absent).
function keptBox(plan) {
  return Object.freeze({ ...STANDARD_BOX, ...plan.answerBoxHeightsMm })
}

function comfortBodyTiers(budget, keepBox) {
  // Flexible tiers may span the whole budget here (as before R2).
  const tiers = NO_LISTENING_TIERS.slice(0, 3).map(tier => tier.maxSpan === 3 ? tier : { ...tier, maxSpan: budget })
  return comfortYieldTiers(tiers, () => budget, budget, keepBox)
}

// Behind the listening pages the body starts without the paper title, so a body
// planned again for this edition must not count the title's height either.
export function withoutOpeningTitle(html) {
  const start = html.indexOf('>', html.indexOf('<header class="canonical-paper-opening"')) + 1
  return html.slice(0, start) + html.slice(html.indexOf('</header>', start))
}

async function planListeningComfort(html, render, noListeningPlan, plainHtml = null, basePlan = null) {
  const bodyHtml = plainHtml && withoutOpeningTitle(plainHtml)
  const parts = splitUnits(styledBase(html, 'listeningComfort', STANDARD_BOX))
  assertListening(parts, true)
  if (noListeningPlan?.planner !== BLOCK_PLANNER_VERSION || noListeningPlan.edition !== 'noListening8') {
    throw planError('有听力大字需要本卷的无听力大字分页计划')
  }
  const index = new Map(parts.units.map((unit, at) => [unit.id, at]))
  const listeningEnd = parts.units.findLastIndex(unit => unit.listening)
  if (listeningEnd !== 1 || index.get(noListeningPlan.blocks[0].fromGroupId) !== 2) throw planError('听力题组须在卷首且紧接无听力部分')
  const model = await measureBlockModel({ ...parts, units: parts.units.slice(0, 2) }, { render })
  const units = parts.units
  const naturalPages = Math.ceil((blockHeight(model, units, 0, 1, LISTENING_COMFORT.max, STANDARD_BOX) + PAGE_SLACK_PT) / model.areaPt)
  const fewer = naturalPages > 1 ? largestLeading(model, units, 0, 1, naturalPages - 1, STANDARD_BOX, LISTENING_COMFORT) : null
  const target = fewer === null ? naturalPages : naturalPages - 1
  let lh = fewer === null ? LISTENING_COMFORT.max : Math.min(fewer, LISTENING_COMFORT.max)
  const log = []
  let body = noListeningPlan
  // The same body before its application box took its room. Tier, boxes and
  // page budget of any replanning come from it, so that giving leading to the
  // box never starts a later tier.
  let base = basePlan ?? noListeningPlan
  const kept = keptBox(base)
  let bodyBudget = COMFORT_PAGE_LIMIT - target
  if (target + noListeningPlan.pageCount > COMFORT_PAGE_LIMIT) {
    if (!bodyHtml) throw planError('有听力大字会超过 12 页，需要无听力正文重新规划')
    try {
      const replanned = await planNoListening8(bodyHtml, render, comfortBodyTiers(COMFORT_PAGE_LIMIT - target, kept))
      body = replanned.plan
      base = replanned.basePlan ?? body
      log.push({ tier: 'body', budget: COMFORT_PAGE_LIMIT - target, picked: body.tier, pages: body.pageCount })
    } catch (error) {
      if (error.code !== 'PAPER_BLOCK_PLAN_IMPOSSIBLE') throw error
      log.push({ tier: 'body', budget: COMFORT_PAGE_LIMIT - target, picked: null, over: true })
      bodyBudget = noListeningPlan.pageCount
    }
  }
  const restOf = plan => {
    const blocks = plan.blocks.map(block => ({ from: index.get(block.fromGroupId), to: index.get(block.toGroupId),
      span: block.pages, lh: block.lineHeightPt, box: {} }))
    if (blocks.some(block => block.from === undefined || block.to === undefined)) throw planError('无听力大字计划的题组不在本卷')
    blocks.at(-1).box = { ...plan.answerBoxHeightsMm }
    return blocks
  }
  let rest = restOf(body)
  // Fable 12-20 (rule A, 合肥 2026-02 一模): without the paper title on its
  // first page the body flows differently behind the listening pages, so a
  // section title can reach a page foot that the no-listening plan never had.
  // Such a group opens a block of its own and the body is planned again from
  // its own tier (then the later ones) within the pages left; A is never waived.
  const forced = []
  for (let round = 0, orphanRounds = 0; round < 16; round += 1) {
    const plan = [{ from: 0, to: 1, span: target, lh, box: {} }, ...rest]
    const result = await renderPlan(html, 'listeningComfort', plan, render)
    const spill = findSpill(plan, units, result)
    log.push({ tier: 'listening', round, lh, pages: result.pageCount, spill: spill ? units[plan[spill.index].from].id : null })
    const orphans = spill ? [] : lowStarts(plan, result, model.areaPt, START_RULE.flex).filter(at => at > listeningEnd)
    // A break only the roomier body causes: back to the body without it (its
    // box is tried again below, on this edition's own pages).
    const sound = !spill && !orphans.length && !blankPages(result).length && writingIntact(result, units)
    if (!sound && spill?.index !== 0 && body !== base) {
      body = base
      rest = restOf(body)
      continue
    }
    if (orphans.length) {
      if (!bodyHtml || orphanRounds >= 4) throw planError('有听力大字：节标题孤挂在页底，正文重排后仍去不掉（A 规则）', { log })
      orphanRounds += 1
      forced.push(...orphans.map(at => units[at].id).filter(id => !forced.includes(id)))
      const from = Math.max(0, NO_LISTENING_TIERS.findIndex(tier => tier.tier === base.tier))
      const tiers = comfortYieldTiers(NO_LISTENING_TIERS.slice(from), tier => tier.budget, bodyBudget, kept)
      try {
        const replanned = await planNoListening8(bodyHtml, render, tiers, forced)
        body = replanned.plan
        base = replanned.basePlan ?? body
      } catch (error) {
        if (error.code !== 'PAPER_BLOCK_PLAN_IMPOSSIBLE') throw error
        throw planError('有听力大字：节标题孤挂在页底，正文重排后仍去不掉（A 规则）', { log })
      }
      log.push({ tier: 'body', orphans: forced.slice(), picked: body.tier, pages: body.pageCount })
      rest = restOf(body)
      continue
    }
    if (sound) {
      const roomy = await roomInBlocks({ html, edition: 'listeningComfort', units, blocks: plan, result,
        min: lowestLeading(body.tier), startRule: START_RULE.flex, areaPt: model.areaPt,
        floor: floorFor(html, LARGE.fontSizePt).continuation, render, log })
      return { pdfBytes: roomy.result.pdfBytes, pageCount: roomy.result.pageCount, inspection: roomy.result.inspection,
        plan: { ...planRecord('listeningComfort', tierForLeading(body.tier, Math.min(...roomy.blocks.slice(1).map(block => block.lh))), units, roomy.blocks, roomy.result, round + 1),
          ...(body.recovered ? { recovered: body.recovered } : {}),
          ...(roomy.tight ? { applicationGivenTight: true } : {}) }, log }
    }
    if (!spill || spill.index !== 0 || lh - STEP < LISTENING_COMFORT.min - 1e-9) break
    lh -= STEP
  }
  throw planError('有听力大字：听力在 16pt 也排不进计划页数，或后面的块未按计划落页', { log })
}

// The search behind 有听力小字's continuous tier, over render(lh, box, cuts) →
// { result, leastPages, cuts, used } or { overflow }; boxes largest first.
// Guidance 12-22 (R1; Owner 12-17「框先让、行距后让」). Up to 8 pages is one
// class (two A3 sheets), so the page count does not compare. Candidates
// compare by leading up to 17pt, then box, then leading beyond 17pt: 17pt at
// 10.5pt is the 12pt/19.5pt ratio, and past it a box is worth more than leading.
// One step (0.25pt) of leading may cost at most 50mm of box, unless `grow` (R3)
// brings both boxes that far with the blank at the foot of their pages.
// A smaller box does not always allow a larger leading: it can leave the
// continuation across pages 7 and 8 or a title at a page foot. So a leading is
// given up only when even the smallest box is too long for 8 pages; otherwise
// larger boxes, and the continuation alone on its own last page (Fable 12-18),
// are tried at that same leading.
export async function searchSmallPrint({ boxes, floor, estimate, ownPage, fits, render, grow = async pick => pick }) {
  // Given text grows with the leading, so a box it overflows is out at that
  // leading and above, and stays a candidate below.
  const overflows = []
  const blocked = (box, lh) => overflows.some(entry => lh >= entry.lh
    && (entry.family === 'layout' ? box === entry.box : box[entry.family] <= entry.box[entry.family]))
  // Smallest first.
  const allowed = lh => boxes.filter(box => box.application >= floor.application
    && box.continuation >= floor.continuation && !blocked(box, lh)).reverse()
  const larger = (box, than) => box.application > than.application || box.continuation > than.continuation
  const tried = new Map()
  async function attempt(lh, box, cuts) {
    const key = JSON.stringify([lh, box, cuts])
    if (!tried.has(key)) tried.set(key, await render(lh, box, cuts))
    const outcome = tried.get(key)
    if (outcome.overflow) overflows.push({ lh, box, family: outcome.overflow })
    const { result, leastPages, cuts: kept, used } = outcome
    return { tooLong: leastPages > SMALL.budget,
      pick: result && fits(result) ? { box, lh, pages: result.pageCount, cuts: kept, used, result } : null }
  }
  // The smallest box the given text allows at this leading (an overflow raises the floor).
  async function smallest(lh, cuts) {
    for (let box = allowed(lh)[0]; box; box = allowed(lh)[0]) {
      const outcome = await attempt(lh, box, cuts)
      if (allowed(lh)[0] === box) return { ...outcome, box }
    }
    return null
  }
  // The largest box that fits at this leading, above `than` when given.
  async function largestBox(lh, cuts, than = null) {
    const least = await smallest(lh, cuts)
    if (!least || least.tooLong) return null
    const sizes = allowed(lh).filter(box => larger(box, than ?? least.box))
    // Bisect to the largest box that is not too long (the full size first), then walk down to one that fits.
    let low = -1
    for (let high = sizes.length, probe = high - 1; low + 1 < high; probe = Math.floor((low + high) / 2)) {
      if ((await attempt(lh, sizes[probe], cuts)).tooLong) high = probe
      else low = probe
    }
    for (; low >= 0; low -= 1) {
      const { pick } = await attempt(lh, sizes[low], cuts)
      if (pick) return pick
    }
    return than ? null : least.pick
  }
  // The largest leading (≤17pt) at which the smallest box is not too long.
  async function longestLeading() {
    const bias = 0.75 // the model ignores atomic-question gaps in natural flow
    const guess = estimate(allowed(SMALL.min)[0] ?? boxes.at(-1))
    let lh = Math.max(SMALL.min, Math.min(SMALL.enough, guess === null ? SMALL.min : roundStep(guess - bias + 0.5)))
    const room = async value => { const least = await smallest(value, []); return Boolean(least) && !least.tooLong }
    while (lh > SMALL.min + 1e-9 && !await room(lh)) lh -= STEP
    if (!await room(lh)) return null
    // An orphan break can cost a page at one leading and not at the next, so look one step past a miss.
    for (let next = lh + STEP; next <= SMALL.enough + 1e-9 && next <= lh + 2 * STEP + 1e-9; next += STEP) if (await room(next)) lh = next
    return lh
  }
  const ways = [[], ...(ownPage ? [ownPage] : [])]
  const top = await longestLeading()
  if (top === null) return null
  let pick = null
  for (let lh = top; !pick && lh >= SMALL.min - 1e-9; lh -= STEP) {
    for (const cuts of ways) {
      if (pick && !allowed(lh).some(box => larger(box, pick.box))) break
      pick = await largestBox(lh, cuts, pick?.box) ?? pick
    }
  }
  // One leading step is worth at most 50mm of box (both boxes together): the
  // last 0.25pt can cost far more when a writing prompt just misses a page
  // (武汉 2025-09: 68mm). One step only; nothing bigger fits when the first try is too long.
  const total = box => box.application + box.continuation
  const lower = pick && roundStep(pick.lh - STEP)
  const target = pick && lower >= SMALL.min && allowed(lower).find(box => total(box) >= total(pick.box) + SMALL.boxPerStep)
  let owed = null // the box a waived step would have bought
  for (const cuts of target ? ways : []) {
    const { tooLong, pick: roomier } = await attempt(lower, target, cuts)
    if (roomier) {
      const bigger = await largestBox(lower, cuts, target) ?? roomier
      // R3: no leading is paid for a box this leading gets for nothing.
      if (larger(bigger.box, (await grow(pick)).box)) pick = bigger
      else owed = bigger.box
      break
    }
    if (tooLong) break
  }
  // Room left at 17pt opens the leading, never at the cost of the box: up to
  // 17.5pt, or 18pt for a paper that ends before page 8 (Fable 12-18, 2022
  // 浙江 6 月) or has its continuation on its own page. Largest first: a
  // leading in between may fail where a larger one fits.
  if (pick?.lh === SMALL.enough) {
    for (let lh = SMALL_OVER.max; lh > SMALL.enough + 1e-9; lh -= STEP) {
      let opened = null
      for (const cuts of ways) {
        if (!cuts.length && lh > SMALL.max && pick.pages >= SMALL.budget) continue
        opened ??= (await attempt(lh, pick.box, cuts)).pick
      }
      // The blank that waived the step above must still be there for the box.
      if (opened && owed && larger(owed, (await grow(opened)).box)) opened = null
      if (opened) { pick = opened; break }
    }
  }
  return pick
}

// One leading for the whole paper, listening first, natural flow. Candidates
// within 8 pages compare by leading up to 17pt, then box, then leading beyond
// 17pt (R1, see searchSmallPrint).
async function planListening8(html, render) {
  const parts = splitUnits(styledBase(html, 'listening8', STANDARD_BOX))
  assertListening(parts, true)
  const units = parts.units
  const model = await measureBlockModel(parts, { render, at: SMALL.measure })
  const floor = floorFor(html, SMALL.fontSizePt)
  const boxes = []
  for (let application = 65, continuation = 57; ; application -= 5, continuation -= 5) {
    const box = { application: Math.max(application, floor.application), continuation: Math.max(continuation, floor.continuation) }
    if (boxes.some(entry => entry.application === box.application && entry.continuation === box.continuation)) break
    boxes.push(box)
  }
  const log = []
  const fits = result => result.pageCount <= SMALL.budget && !blankPages(result).length && writingIntact(result, units)
  // Natural flow cut into blocks only where a unit must open a page.
  const flow = (lh, box, cuts) => {
    const blocks = []
    let from = 0
    for (const cut of [...[...cuts].filter(index => index > 0).sort((x, y) => x - y), units.length]) {
      if (cut > from) blocks.push({ from, to: cut - 1, span: 1, lh, box })
      from = cut
    }
    return blocks
  }
  // Fable 12-20 (A in the continuous tier): a unit whose section chrome
  // reaches a page foot without ≥3 body lines (or an option line) after it
  // gets a planned page break before it, and the same leading is rendered
  // again; the page count is then checked as usual.
  // Fable 12-20: 8 pages (two A3 sheets) outrank rule A here. When no
  // leading or box fits 8 pages with the breaks, the flow keeps its orphan
  // in 8 pages (orphanAccepted); an orphan never sends the paper to over.
  // Fable 12-20 (n093): before a page break, a whole-image figure that opens
  // the next page may shrink (down to 70%, figureScales) to come up under
  // its title; when even 70% does not fit, the break is used.
  let fixOrphans = true
  const firstBox = units.findIndex(unit => unit.application || unit.continuation)
  async function renderFlow(lh, box, cuts, entry = {}) {
    let current = new Set(cuts)
    const scales = {}
    const failed = new Set()
    // Pages at this leading with the breaks no box can avoid (orphans before the
    // writing boxes): past 8 here, a larger box at this leading cannot fit either.
    let leastPages = null
    for (let round = 0, breaks = 0; round < 16 && breaks < 4; round += 1) {
      const plan = flow(lh, box, current)
      let result
      try { result = await renderPlan(html, 'listening8', plan, render, { generatePdf: false, seedScales: scales }) } catch (error) {
        if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
        log.push({ ...entry, box, lh, overflow: error.answerBoxFamily || 'layout' })
        return { overflow: error.answerBoxFamily || 'layout' }
      }
      if (leastPages === null || [...current].every(index => cuts.includes(index) || index < firstBox)) leastPages = result.pageCount
      const low = fixOrphans ? lowStarts(plan, result, model.areaPt, START_RULE.flex).filter(index => !current.has(index)) : []
      log.push({ ...entry, box, lh, pages: result.pageCount, ...(low.length ? { lowStart: low.map(index => units[index].id) } : {}),
        ...(Object.keys(scales).length ? { scales: { ...scales } } : {}) })
      // used: every figure scale of this render, fixed in the final render so it matches this one.
      if (!low.length) return { result, leastPages, cuts: current, used: { ...result.figureScales } }
      const cut = []
      let shrunk = false
      for (const index of low) {
        const figure = result.orphanFigures?.find(entry => entry.unit === String(index) && !failed.has(entry.id))
        if (figure) {
          const next = figure.id in scales ? Math.round((scales[figure.id] - 0.03) * 100) / 100
            : Math.min(0.99, Math.floor(((figure.freePx - figure.leadPx - 24) / figure.figurePx) * 100) / 100)
          if (next >= FIGURE_MIN_SCALE) { scales[figure.id] = next; shrunk = true; continue }
          failed.add(figure.id)
          delete scales[figure.id]
        }
        cut.push(index)
      }
      if (cut.length && !shrunk && result.pageCount > SMALL.budget) break // a break never saves a page
      if (cut.length) { breaks += 1; current = new Set([...current, ...cut]) }
    }
    return { leastPages }
  }
  const at = units.findIndex(unit => unit.continuation)
  const ownPage = at > 0 && at === units.length - 1 ? [at] : null
  const estimate = box => largestLeading(model, units, 0, units.length - 1, SMALL.budget, box, { min: SMALL.min - 4, max: SMALL.max + 4 })
  const grown = new Map() // the search and the finished plan ask about the same pick
  const grow = async pick => {
    if (!grown.has(pick.result)) grown.set(pick.result, await growPick(pick))
    return grown.get(pick.result)
  }
  const growPick = async pick => {
    const known = lowStarts(flow(pick.lh, pick.box, pick.cuts), pick.result, model.areaPt, START_RULE.flex)
    return await growBoxes({ box: pick.box, room: pick.result.boxRoom ?? {}, attempt: async box => {
      const plan = flow(pick.lh, box, pick.cuts)
      let result
      try { result = await renderPlan(html, 'listening8', plan, render, { generatePdf: false, figureScales: pick.used ?? {} }) } catch (error) {
        if (error.code !== 'PAPER_LAYOUT_OVERFLOW') throw error
        return null
      }
      const kept = sameLayout(pick.result, result) && fits(result)
        && !lowStarts(plan, result, model.areaPt, START_RULE.flex).some(unit => !known.includes(unit))
      log.push({ grow: box, lh: pick.lh, pages: result.pageCount, kept })
      return kept ? { ...pick, box, result } : null
    } }) ?? pick
  }
  const searchContinuous = () => searchSmallPrint({ boxes, floor, estimate, ownPage, fits, grow,
    render: (lh, box, cuts) => renderFlow(lh, box, cuts, cuts.length ? { fill: 'continuationPage' } : {}) })
  let pick = await searchContinuous()
  let orphanAccepted = false
  if (!pick) {
    fixOrphans = false
    pick = await searchContinuous()
    orphanAccepted = Boolean(pick)
  }
  let tight = false
  if (pick) {
    const { continuation } = pick.box
    const application = applicationHeightNeeded(pick.result, html)
    const planned = pick
    pick = await grow(pick)
    if (heightStillNeeded(planned.result, pick.result, html) !== null) {
      const { pages, lh: start } = pick
      const ways = [[], ...(ownPage ? [ownPage] : [])]
      const roomy = await makeApplicationRoom({ application, continuation, floor: floor.continuation, lh: start, min: SMALL.min,
        attempt: async (lh, tried, enough) => {
          for (const cuts of ways) {
            const { result, cuts: kept, used, overflow } = await renderFlow(lh, tried, cuts, { fill: 'applicationRoom' })
            if (overflow) return { overflow }
            if (result && fits(result) && result.pageCount === pages) {
              const short = applicationHeightNeeded(result, html, { below: enough, room: enough })
              if (short) return { short }
              return { plan: { lh, box: tried, pages: result.pageCount, cuts: kept, used, result } }
            }
          }
          return {}
        } })
      if (roomy) pick = await grow(roomy)
      else tight = applicationHeightNeeded(pick.result, html) !== null
    }
  }
  if (pick) {
    const plan = flow(pick.lh, pick.box, pick.cuts)
    const result = await renderPlan(html, 'listening8', plan, render, { figureScales: pick.used ?? {} })
    const firstPage = unit => Math.min(...Object.keys(result.unitPages?.[unit] ?? {}).map(Number))
    const lastPage = unit => Math.max(...Object.keys(result.unitPages?.[unit] ?? {}).map(Number))
    const sized = plan.map((block, index) => ({ ...block,
      span: plan.length === 1 ? result.pageCount : Math.max(1, lastPage(block.to) - firstPage(block.from) + 1) }))
    if (plan.length > 1 && sized.some(block => !Number.isFinite(block.span))) throw planError('有听力小字：分块落页无法读取')
    return { pdfBytes: result.pdfBytes, pageCount: result.pageCount, inspection: result.inspection,
      plan: { ...planRecord('listening8', 'continuous', units, sized, result, 1),
        ...(orphanAccepted && lowStarts(plan, result, model.areaPt, START_RULE.flex).length ? { orphanAccepted: true } : {}),
        ...(tight ? { applicationGivenTight: true } : {}) }, log }
  }
  // Owner 2026-12-17: always produced. When 8 pages failed even at 14pt with
  // the smallest boxes, plan for the real page count instead (BUB-524 Fable
  // 12-17/18): flexible blocks with the shared writing rule, leading up to
  // 18pt, standard boxes, top-aligned. Fewer pages win over the writing rule.
  // Fable 12-18 (D): the last page is a whole continuation page, so only
  // layouts that start it on its own page. A prompt too tall for the standard
  // box on one page (湖北新八校: a crossword in the application) then lets the
  // boxes yield to their floor.
  const layouts = writingLayouts(units).filter(layout => units.findIndex(unit => unit.continuation) < 0
    || layout.starts.has(units.findIndex(unit => unit.continuation)))
  // Fable 12-20: fewest pages first; within a page count the standard boxes,
  // then the boxes at their floor.
  const attempts = [9, 10, 11, 12].flatMap(budget => [STANDARD_BOX, floor].flatMap(boxFloor => layouts.map(layout => [budget, layout, boxFloor])))
  for (const [budget, layout, boxFloor] of attempts) {
    const tier = { tier: 'over', budget, min: SMALL.min, good: SMALL.min, maxGroups: 12, maxSpan: budget, spread: 3, fewestPages: false,
      floor: { ...boxFloor }, startRule: START_RULE.flex, ...layout }
    const fit = await planTier(html, 'listening8', parts, model, tier, render, log, SMALL_OVER)
    if (fit) {
      const { blocks, result, tight } = await roomInBlocks({ html, edition: 'listening8', units, blocks: fit.plan, result: fit.result,
        min: tier.min, startRule: tier.startRule, areaPt: model.areaPt, floor: floor.continuation, render, log })
      return { pdfBytes: result.pdfBytes, pageCount: result.pageCount, inspection: result.inspection,
        writing: layout.writing, plan: { ...planRecord('listening8', 'over', units, blocks, result, fit.rounds), ...(tight ? { applicationGivenTight: true } : {}) }, log }
    }
  }
  throw planError('有听力小字：12 页内也排不下', { log })
}

// BUB-553: ~33 MB of each print HTML is the embedded paper fonts, which the
// renderer swaps for routed URLs on every load anyway. Swapping them once here
// keeps every try's string work (block HTML, CSS, inspection) under ~1 MB;
// Chromium loads the identical document, so plans and PDFs do not change.
export async function planBlockStudentPdf(html, { edition, render, noListeningPlan = null, basePlan = null, bodyHtml = null }) {
  html = withRendererPaperFonts(html)
  if (bodyHtml) bodyHtml = withRendererPaperFonts(bodyHtml)
  if (edition === 'noListening8') return planNoListening8(html, render)
  if (edition === 'listening8') return planListening8(html, render)
  if (edition === 'listeningComfort') return planListeningComfort(html, render, noListeningPlan, bodyHtml, basePlan)
  throw new Error(`Unknown block PDF edition ${edition}`)
}

// ---------------------------------------------------------------------------
// Frozen plans: replay without planning; byte-identical for the same input.

export function validateBlockPlan(plan, edition) {
  const keys = ['planner', 'edition', 'tier', 'fontSizePt', 'pageCount', 'verifyRounds', 'answerBoxHeightsMm', 'blocks']
  const tiers = edition === 'listening8' ? ['continuous', 'over'] : NO_LISTENING_TIERS.map(tier => tier.tier)
  const lhRange = edition === 'listening8' ? [SMALL.min, SMALL_OVER.max] : [14, LARGE.max]
  const box = plan?.answerBoxHeightsMm
  const scales = plan?.figureScales
  if (!plan || Object.keys(plan).filter(key => !['figureScales', 'clozeStartInfeasible', 'lowStartAccepted', 'orphanAccepted', 'applicationGivenTight', 'recovered'].includes(key)).sort().join() !== [...keys].sort().join()
    || (plan.clozeStartInfeasible !== undefined && plan.clozeStartInfeasible !== true)
    || (plan.lowStartAccepted !== undefined && plan.lowStartAccepted !== true)
    || (plan.applicationGivenTight !== undefined && plan.applicationGivenTight !== true)
    || (plan.recovered !== undefined && (!Array.isArray(plan.recovered) || !plan.recovered.length || plan.recovered.some(entry => !['spill', 'leading'].includes(entry))))
    || (plan.orphanAccepted !== undefined && (plan.orphanAccepted !== true || plan.tier !== 'continuous'))
    || (scales !== undefined && (!scales || typeof scales !== 'object' || Array.isArray(scales) || !Object.keys(scales).length
      || Object.values(scales).some(scale => typeof scale !== 'number' || scale < FIGURE_MIN_SCALE || scale >= 1)))
    || plan.planner !== BLOCK_PLANNER_VERSION || plan.edition !== edition || !tiers.includes(plan.tier)
    || plan.fontSizePt !== blockEditionFont(edition)
    || !Number.isSafeInteger(plan.pageCount) || plan.pageCount < 1 || plan.pageCount > (edition === 'listeningComfort' ? 16 : 12)
    || !Number.isSafeInteger(plan.verifyRounds) || plan.verifyRounds < 1
    || !box || Object.keys(box).sort().join() !== 'application,continuation'
    || !Number.isInteger(box.application) || box.application < 24 || box.application > 65
    || !Number.isInteger(box.continuation) || box.continuation < (plan.fontSizePt === 12 ? 27 : 24) || box.continuation > 57
    || !Array.isArray(plan.blocks) || !plan.blocks.length
    || plan.blocks.some(block => Object.keys(block).sort().join() !== 'fromGroupId,lineHeightPt,pages,toGroupId'
      || typeof block.fromGroupId !== 'string' || typeof block.toGroupId !== 'string'
      || !Number.isSafeInteger(block.pages) || block.pages < 1 || block.pages > 12
      || typeof block.lineHeightPt !== 'number' || Math.abs(roundStep(block.lineHeightPt) - block.lineHeightPt) > 1e-9
      || block.lineHeightPt < (edition === 'listeningComfort' && block === plan.blocks[0] ? LISTENING_COMFORT.min : lhRange[0])
      || block.lineHeightPt > (edition === 'listeningComfort' && block === plan.blocks[0] ? LISTENING_COMFORT.max : lhRange[1]))) {
    throw Object.assign(new Error('分块分页计划无效'), { code: 'PAPER_BLOCK_PLAN_INVALID' })
  }
  return structuredClone(plan)
}

export async function renderExplicitBlockStudentPdf(html, { edition, plan, render }) {
  validateBlockPlan(plan, edition)
  html = withRendererPaperFonts(html)
  const parts = splitUnits(styledBase(html, edition, plan.answerBoxHeightsMm))
  const index = new Map(parts.units.map((unit, at) => [unit.id, at]))
  let expected = 0
  const blocks = plan.blocks.map(block => {
    const from = index.get(block.fromGroupId)
    const to = index.get(block.toGroupId)
    if (from !== expected || to === undefined || to < from) throw Object.assign(new Error('分块分页计划与卷面题组不一致'), { code: 'PAPER_BLOCK_PLAN_INVALID' })
    expected = to + 1
    return { from, to, span: block.pages, lh: block.lineHeightPt }
  })
  if (expected !== parts.units.length) throw Object.assign(new Error('分块分页计划漏了题组'), { code: 'PAPER_BLOCK_PLAN_INVALID' })
  const rendered = await render(buildBlockHtml(parts, blocks, { extraCss: figureCss(html, plan.figureScales) }), { inspect: inspectBlockProduct })
  const result = { ...rendered, inspection: rendered.inspection.groups }
  if (rendered.inspection.clipped.length || result.pageCount !== plan.pageCount
    || (plan.tier !== 'continuous' && findSpill(blocks, parts.units, result))) {
    throw Object.assign(new Error('按分块计划重排后页数或落页与计划不同'), { code: 'PAPER_BLOCK_PLAN_DRIFT', pageCount: result.pageCount })
  }
  return { ...result, edition, plan: structuredClone(plan), explicitPlan: true }
}
