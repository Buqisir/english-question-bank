// Copybook layout: recipe → pages of absolutely placed items, in millimetres.
//
// One pure function for the editor's paper and the server PDF. Lines are
// broken with the fonts' advance widths (copybookMetrics.mjs), never by a
// browser, so both sides break and paginate identically; the HTML renderer
// only places what this returns.
//
// Four-line guide (planning thread 2026-12-10, checked against the real
// fonts): row pitch P, hand font size F = 0.666P, baseline ≈ 0.711P below the
// row top, one guide step z = P/3.2; lines at baseline −1.7z, −z (x-height),
// baseline, +0.7z. Only the baseline is solid (Owner 2026-12-10 07:43 PT).
// A single rule sits 0.08P below the baseline.

import {
  ANSWER_SHEET_LAYOUTS,
  APPLICATION_LINES_GUANGDONG,
  APPLICATION_LINES_NATIONAL,
  GUANGDONG_LINE_PITCH,
  NATIONAL_LINE_PITCH,
} from '../answer-sheet/answerSheetLayout.mjs'
import { COPYBOOK_FONT_METRICS } from './copybookMetrics.mjs'
import { copybookSentences, copybookWords, validateCopybookRecipe } from './copybookRecipe.mjs'

const sheetColumn = ANSWER_SHEET_LAYOUTS.guangdong

export const COPYBOOK_PAGE = Object.freeze({
  width: 210,
  height: 297,
  // Same column as the answer sheet: 12 mm sides give its 186 mm writing line.
  contentLeft: sheetColumn.contentLeft,
  contentWidth: sheetColumn.contentWidth,
  top: 13,
  headerHeight: 13,
  bodyTop: 30,
  bodyBottom: 280,
  footerBaseline: 288,
  blockGap: 6,
  // Printed (serif) text: 3.7 mm ≈ 10.5 pt, the paper body size.
  serifSize: 3.7,
  serifLineHeight: 5.9,
  serifToRows: 1.5,
  // 限时抄写: the strip under the header on a session's first page.
  timerStrip: 9,
  // Gap between two sentences' groups in 好句逐句练 and 渐隐.
  sentenceGap: 2.5,
  // Margin numbers (sentence ①, word-count ticks) and their size.
  marginSize: 2.6,
  blankNumberSize: 2.1,
  // 答案页: block heading and answer lines.
  answerGap: 4,
})

// 挖空: a blank is wider than the printed word, since a student's hand runs
// wider than the model's; never narrower than BLANK_MIN mm.
export const BLANK_STRETCH = 1.3
export const BLANK_MIN = 9

// Row pitch (mm) per size step; 答题卡默写 takes the answer sheet's pitch.
export const COPYBOOK_PITCH = Object.freeze({ exam: GUANGDONG_LINE_PITCH, standard: 10, large: 13 })
export const COPYBOOK_SHEET_PITCH = Object.freeze({ guangdong: GUANGDONG_LINE_PITCH, national: NATIONAL_LINE_PITCH })
export const COPYBOOK_SHEET_LINES = Object.freeze({ guangdong: APPLICATION_LINES_GUANGDONG, national: APPLICATION_LINES_NATIONAL })
export const HAND_SIZE_RATIO = 0.666

function parseAdvances(table) {
  const map = new Map()
  for (const pair of table.advances.split(',')) {
    const [cp, width] = pair.split(':')
    map.set(Number.parseInt(cp, 16), Number.parseInt(width, 16))
  }
  return { unitsPerEm: table.unitsPerEm, ascender: table.ascender, descender: table.descender, map }
}

const FACES = {
  hand: parseAdvances(COPYBOOK_FONT_METRICS.hand),
  serif: parseAdvances(COPYBOOK_FONT_METRICS.serif),
  serifItalic: parseAdvances(COPYBOOK_FONT_METRICS.serifItalic),
}

const isWide = cp => cp >= 0x2e80 && cp <= 0xffef

// Width in em of text set in one face. Characters the face lacks fall back to
// another font in the browser: CJK counts 1 em, anything else 0.6 em, which
// errs wide so a fallback glyph never runs past the line.
export function textWidthEm(text, face = 'hand') {
  const { unitsPerEm, map } = FACES[face]
  let units = 0
  for (const char of text) {
    const cp = char.codePointAt(0)
    const width = map.get(cp)
    units += width ?? (isWide(cp) ? unitsPerEm : unitsPerEm * 0.6)
  }
  return units / unitsPerEm
}

// Baseline below the top of a line box of height lineHeight (CSS half-leading
// with the face's ascender and descender, as Chromium places it).
export function baselineOffset(face, size, lineHeight) {
  const { unitsPerEm, ascender, descender } = FACES[face]
  const content = ((ascender - descender) / unitsPerEm) * size
  return (lineHeight - content) / 2 + (ascender / unitsPerEm) * size
}

function splitLongWord(word, maxWidth, measure) {
  const pieces = []
  let piece = ''
  for (const char of word) {
    if (piece && measure(piece + char) > maxWidth) {
      pieces.push(piece)
      piece = char
    } else {
      piece += char
    }
  }
  if (piece) pieces.push(piece)
  return pieces
}

// Greedy word wrap; each input line is its own paragraph. CJK runs may break
// between any two characters.
export function wrapText(text, maxWidth, measure) {
  const lines = []
  for (const paragraph of String(text).split('\n')) {
    if (!paragraph.trim()) continue
    const start = lines.length
    const words = paragraph.split(' ').filter(Boolean).flatMap(word =>
      /[⺀-￯]/u.test(word) ? word.split(/(?<=[⺀-￯])|(?=[⺀-￯])/u).filter(Boolean) : [word])
    let line = ''
    for (const word of words) {
      const joiner = line && !(/[⺀-￯]$/u.test(line) && /^[⺀-￯]/u.test(word)) ? ' ' : ''
      const candidate = line + joiner + word
      if (!line || measure(candidate) <= maxWidth) {
        if (!line && measure(word) > maxWidth) {
          const pieces = splitLongWord(word, maxWidth, measure)
          lines.push(...pieces.slice(0, -1))
          line = pieces.at(-1) ?? ''
        } else {
          line = candidate
        }
      } else {
        lines.push(line)
        if (measure(word) > maxWidth) {
          const pieces = splitLongWord(word, maxWidth, measure)
          lines.push(...pieces.slice(0, -1))
          line = pieces.at(-1) ?? ''
        } else {
          line = word
        }
      }
    }
    if (line) lines.push(line)
    // No widow: a paragraph never ends on a line holding one lone word
    // (February 1., art.); the word before it comes down too when it fits.
    const last = lines.length - 1
    if (last > start && !/[⺀-￯]/u.test(lines[last]) && !lines[last].includes(' ')) {
      const words = lines[last - 1].split(' ')
      const moved = `${words.at(-1)} ${lines[last]}`
      if (words.length >= 3 && measure(moved) <= maxWidth) {
        lines[last - 1] = words.slice(0, -1).join(' ')
        lines[last] = moved
      }
    }
  }
  return lines
}

export function blockPitch(block) {
  return block.layout === 'recall' ? COPYBOOK_SHEET_PITCH[block.sheet] : COPYBOOK_PITCH[block.size]
}

export function blockRule(block) {
  return block.layout === 'recall' ? 'single' : block.rule
}

// Guide line offsets (mm below the row top) for one row.
export function guideLines(rule, pitch) {
  const size = pitch * HAND_SIZE_RATIO
  const base = baselineOffset('hand', size, pitch)
  if (rule === 'single') return { solid: [base + 0.08 * pitch], dashed: [] }
  const z = pitch / 3.2
  return { solid: [base], dashed: [base - 1.7 * z, base - z, base + 0.7 * z] }
}

const HAND_INSET = 1
const handWidth = () => COPYBOOK_PAGE.contentWidth - 2 * HAND_INSET
const serifWidth = () => COPYBOOK_PAGE.contentWidth * 0.98

function handLines(text, pitch) {
  const size = pitch * HAND_SIZE_RATIO
  return wrapText(text, handWidth(), value => textWidthEm(value, 'hand') * size)
}

function serifLines(text, italic = false) {
  const face = italic ? 'serifItalic' : 'serif'
  return wrapText(text, serifWidth(), value => textWidthEm(value, face) * COPYBOOK_PAGE.serifSize)
}

// Rows a 抄写 or 默写 block gets when the teacher has not set a number: as
// many as the text needs in the hand at that pitch (at least 2), or the
// answer sheet's application-letter count when there is no text.
export function autoLineCount(block) {
  if (block.layout === 'recall' && !block.text) return COPYBOOK_SHEET_LINES[block.sheet]
  const pitch = blockPitch(block)
  return Math.min(40, Math.max(2, handLines(block.text, pitch).length))
}

export function blockLineCount(block) {
  return block.lines ?? autoLineCount(block)
}

// Words that open a sense group (意群): a long sentence in 好句逐句练 or 渐隐
// prefers to break before one of these, or after , ; : , rather than
// wherever the line happens to fill.
const GROUP_OPENERS = new Set(['and', 'but', 'or', 'so', 'yet', 'because', 'although', 'though', 'while', 'when', 'whenever', 'where', 'which', 'who', 'whom', 'whose', 'that', 'if', 'unless', 'since', 'as', 'before', 'after', 'until', 'than', 'whether', 'to', 'not'])
// Breaking earlier than this share of the line is worse than a plain break.
const GROUP_MIN_FILL = 0.6

export function wrapSenseGroups(text, maxWidth, measure) {
  const greedy = wrapText(text, maxWidth, measure)
  if (greedy.length < 2) return greedy
  const words = String(text).split(/\s+/u).filter(Boolean)
  if (words.some(word => /[⺀-￯]/u.test(word) || measure(word) > maxWidth)) return greedy
  const lines = []
  let at = 0
  while (at < words.length) {
    let end = at
    while (end < words.length && measure(words.slice(at, end + 1).join(' ')) <= maxWidth) end += 1
    if (end >= words.length) {
      lines.push(words.slice(at).join(' '))
      break
    }
    // Look back from the fill point for a sense-group edge.
    let cut = end
    for (let k = end; k > at + 1; k -= 1) {
      if (measure(words.slice(at, k).join(' ')) < GROUP_MIN_FILL * maxWidth) break
      const prev = words[k - 1]
      const next = words[k].replace(/^[^A-Za-z]+/u, '').toLowerCase()
      if (/[,;:]["”’)]*$/u.test(prev) || GROUP_OPENERS.has(next)) {
        cut = k
        break
      }
    }
    lines.push(words.slice(at, cut).join(' '))
    at = cut
  }
  // Same no-widow rule as wrapText: a lone last word takes the one before it along.
  const last = lines.length - 1
  if (last > 0 && !lines[last].includes(' ')) {
    const before = lines[last - 1].split(' ')
    const moved = `${before.at(-1)} ${lines[last]}`
    if (before.length >= 3 && measure(moved) <= maxWidth) {
      lines[last - 1] = before.slice(0, -1).join(' ')
      lines[last] = moved
    }
  }
  return lines
}

// Tokens of one line of hand text with their x offsets (mm from the line
// start), each word marked with its copybookWords index.
const CORE = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/su

function tokenize(text, firstIndex = 0) {
  const tokens = []
  let index = firstIndex
  for (const token of String(text).split(' ').filter(Boolean)) {
    const [, lead, core, trail] = CORE.exec(token)
    tokens.push({ token, lead, core, trail, index: core ? index : null })
    if (core) index += 1
  }
  return tokens
}

// A wrapped line as runs of visible text and hidden words. hide(token)
// says whether a word's core is hidden; hidden cores get width(token) mm.
// Returns { runs: [{ x, text }], holes: [{ x, width, token }], words: [{ x, width, index }] }.
function placeTokens(tokens, size, hide, holeWidth) {
  const em = value => textWidthEm(value, 'hand') * size
  const runs = []
  const holes = []
  const words = []
  let x = 0
  let run = null
  const write = (text) => {
    if (!text) return
    if (!run) {
      // A run never starts with a space: it starts where its first glyph does.
      const lead = text.match(/^ +/u)?.[0] ?? ''
      x += em(lead)
      text = text.slice(lead.length)
      if (!text) return
      run = { x, text: '' }
      runs.push(run)
    }
    run.text += text
    x += em(text)
  }
  tokens.forEach((token, position) => {
    if (position > 0) write(' ')
    write(token.lead)
    if (token.index !== null && hide(token)) {
      const width = holeWidth(token)
      holes.push({ x, width, token })
      words.push({ x, width, index: token.index, text: token.core })
      x += width
      run = null
    } else if (token.core) {
      const start = x
      write(token.core)
      if (token.index !== null) words.push({ x: start, width: x - start, index: token.index, text: token.core })
    }
    write(token.trail)
  })
  for (const each of runs) each.text = each.text.trimEnd()
  return { runs, holes, words, width: x }
}

// Lines of 挖空 text: tokens wrapped with blanks at their stretched width.
function clozeLines(text, size, isBlank, maxWidth) {
  const em = value => textWidthEm(value, 'hand') * size
  // A blank never outgrows the line (a pasted URL or a run of CJK is one "word").
  const blankWidth = token => Math.min(Math.max(em(token.core) * BLANK_STRETCH, BLANK_MIN), Math.max(BLANK_MIN, maxWidth - em(token.lead) - em(token.trail)))
  const widthOf = token => em(token.lead) + em(token.trail) + (token.index !== null && isBlank(token.index) ? blankWidth(token) : em(token.core))
  const lines = []
  let index = 0
  for (const paragraph of String(text).split('\n')) {
    if (!paragraph.trim()) continue
    const words = tokenize(paragraph.trim().replace(/\s+/gu, ' '), index)
    index += words.filter(token => token.index !== null).length
    // A printed token wider than the line splits like wrapText splits a long
    // word: the first piece keeps the word (and its pick box), the rest print.
    const tokens = words.flatMap((token) => {
      if (widthOf(token) <= maxWidth || (token.index !== null && isBlank(token.index))) return [token]
      const pieces = splitLongWord(token.token, maxWidth, em)
      return pieces.map((piece, at) => (at === 0 && token.index !== null
        ? { token: piece, lead: '', core: piece, trail: '', index: token.index }
        : { token: piece, lead: piece, core: '', trail: '', index: null }))
    })
    let line = []
    let width = 0
    for (const token of tokens) {
      const w = widthOf(token)
      const next = line.length ? width + em(' ') + w : w
      if (line.length && next > maxWidth) {
        lines.push(line)
        line = [token]
        width = w
      } else {
        line.push(token)
        width = next
      }
    }
    if (line.length) lines.push(line)
  }
  return { lines, blankWidth }
}

// A unit is the smallest piece that never splits across pages.
function blockUnits(block, context = {}) {
  const pitch = blockPitch(block)
  const rule = blockRule(block)
  const size = pitch * HAND_SIZE_RATIO
  const x = COPYBOOK_PAGE.contentLeft
  const ruleRow = (dy, extra = []) => [{ type: 'rule', dy, x, width: COPYBOOK_PAGE.contentWidth, pitch, rule }, ...extra]
  const handText = (dy, text, ink) => ({ type: 'hand', dy, x: x + HAND_INSET, text, size, lineHeight: pitch, ink })
  const serifText = (dy, text, italic = false) => ({
    type: 'serif', dy, x, text, italic, size: COPYBOOK_PAGE.serifSize, lineHeight: COPYBOOK_PAGE.serifLineHeight,
  })
  const units = []

  const tick = (dy, count) => context.ticks ? [{
    type: 'serif', dy: dy + guideLines(rule, pitch).solid[0] - baselineOffset('serif', COPYBOOK_PAGE.marginSize, COPYBOOK_PAGE.marginSize),
    x: x + COPYBOOK_PAGE.contentWidth + 1.2, text: String(count), italic: false,
    size: COPYBOOK_PAGE.marginSize, lineHeight: COPYBOOK_PAGE.marginSize, role: 'tick',
  }] : []
  const countWords = text => copybookWords(text).length
  const tally = context.tally ?? { words: 0 }

  if (block.layout === 'cloze') {
    // 挖空默写: the text in dark hand with the chosen words left as blanks
    // on the guide (a darker stroke on the baseline); 首字母 prints the
    // word's first letter in trace ink at the blank's start.
    const blanks = new Set(block.blanks)
    const { lines, blankWidth } = clozeLines(block.text, size, index => blanks.has(index), handWidth())
    const baseline = guideLines(rule, pitch).solid[0]
    const numberSize = COPYBOOK_PAGE.blankNumberSize
    let number = 0
    lines.forEach((tokens, line) => {
      const placed = placeTokens(tokens, size, token => blanks.has(token.index), blankWidth)
      const items = ruleRow(0, placed.runs.map(run => ({ ...handText(0, run.text, 'dark'), x: x + HAND_INSET + run.x })))
      for (const hole of placed.holes) {
        number += 1
        items.push({ type: 'gap', dy: baseline, x: x + HAND_INSET + hole.x, width: hole.width, tone: 'blank' })
        // The blank's number (答案页 lists answers by it), small, just under the stroke at its right end.
        const label = String(number)
        items.push({
          type: 'serif', dy: baseline + 0.35, x: x + HAND_INSET + hole.x + hole.width - textWidthEm(label, 'serif') * numberSize,
          text: label, italic: false, size: numberSize, lineHeight: numberSize, role: 'blank-number',
        })
        // 首字母 is read, not traced: printed in the muted ink so it stays legible (≥ 4.5:1).
        if (block.hint === 'first') items.push({ ...handText(0, Array.from(hole.token.core)[0], 'hint'), x: x + HAND_INSET + hole.x + 0.6 })
      }
      if (line === 0 && block.variant) {
        items.push({
          type: 'serif', dy: baseline - baselineOffset('serif', COPYBOOK_PAGE.marginSize, COPYBOOK_PAGE.marginSize),
          x: x - 6, text: `${block.variant}卷`, italic: false, size: COPYBOOK_PAGE.marginSize, lineHeight: COPYBOOK_PAGE.marginSize, role: 'number',
        })
      }
      for (const word of placed.words) {
        items.push({ type: 'word', dy: 0, x: x + HAND_INSET + word.x, width: word.width, height: pitch, index: word.index, text: word.text, blank: blanks.has(word.index) })
      }
      units.push({ height: pitch, items })
    })
    if (!lines.length) units.push({ height: pitch, items: ruleRow(0) })
    return units
  }

  if (block.layout === 'sentences' || block.layout === 'fade') {
    const sentences = copybookSentences(block.text)
    // picks lists the sentences to practise; none (null or empty) means all.
    const picked = block.picks?.length ? new Set(block.picks) : null
    const chosen = sentences.map((text, index) => ({ text, index })).filter(each => !picked || picked.has(each.index))
    const measure = value => textWidthEm(value, 'hand') * size
    const baseline = guideLines(rule, pitch).solid[0]
    chosen.forEach((sentence, order) => {
      const lines = wrapSenseGroups(sentence.text, handWidth(), measure)
      const rows = []
      const row = (extra = []) => rows.push(ruleRow(rows.length * pitch, extra))
      if (block.layout === 'sentences') {
        // 好句逐句练: 范字 (dark), optionally 描一遍, then as many blank rows.
        lines.forEach((text, line) => {
          tally.words += countWords(text)
          row([handText(rows.length * pitch, text, 'dark'), ...(line === lines.length - 1 ? tick(rows.length * pitch, tally.words) : [])])
        })
        if (block.steps === 'modelTrace') for (const text of lines) row([handText(rows.length * pitch, text, block.ink)])
        for (const _ of lines) row()
      } else {
        // 渐隐: 全描, then every other word (淡一档) with the rest left as
        // gaps at the same place, then blank rows: the scaffold comes off.
        for (const text of lines) row([handText(rows.length * pitch, text, block.ink)])
        let index = 0
        for (const text of lines) {
          const tokens = tokenize(text, index)
          index += tokens.filter(token => token.index !== null).length
          const placed = placeTokens(tokens, size, token => token.index % 2 === 1, token => textWidthEm(token.core, 'hand') * size)
          const dy = rows.length * pitch
          row([
            ...placed.runs.map(run => ({ ...handText(dy, run.text, `${block.ink}Faint`), x: x + HAND_INSET + run.x })),
            ...placed.holes.map(hole => ({ type: 'gap', dy: dy + baseline, x: x + HAND_INSET + hole.x, width: hole.width, tone: 'faint' })),
          ])
        }
        for (const _ of lines) row()
      }
      const items = rows.flat()
      items.push({
        type: 'serif', dy: baseline - baselineOffset('serif', COPYBOOK_PAGE.marginSize, COPYBOOK_PAGE.marginSize),
        x: x - 6, text: String(order + 1), italic: false, size: COPYBOOK_PAGE.marginSize, lineHeight: COPYBOOK_PAGE.marginSize, role: 'number',
      })
      const height = rows.length * pitch
      const gap = order < chosen.length - 1 ? COPYBOOK_PAGE.sentenceGap : 0
      // One sentence's rows stay together unless they alone outgrow a page.
      if (height <= COPYBOOK_PAGE.bodyBottom - COPYBOOK_PAGE.bodyTop - COPYBOOK_PAGE.timerStrip) {
        units.push({ height: height + gap, items })
      } else {
        rows.forEach((each, at) => units.push({ height: pitch, items: each.map(item => ({ ...item, dy: item.dy - at * pitch })) }))
      }
    })
    if (!chosen.length) units.push({ height: pitch, items: ruleRow(0) })
    return units
  }

  if (block.layout === 'trace' || block.layout === 'copy') {
    const ink = block.layout === 'trace' ? block.ink : 'dark'
    const lines = handLines(block.text, pitch)
    for (const text of lines) {
      if (block.layout === 'trace') units.push({ height: pitch, items: ruleRow(0, [handText(0, text, ink)]) })
      else {
        tally.words += countWords(text)
        units.push({ height: 2 * pitch, items: [...ruleRow(0, [handText(0, text, ink), ...tick(0, tally.words)]), ...ruleRow(pitch)] })
      }
    }
    if (!lines.length) units.push({ height: pitch, items: ruleRow(0) })
    return units
  }

  // 抄写: the printed text, then blank rows. 默写: the prompt, then answer-sheet
  // rows with the opening words (续写 starter) printed on the first rows.
  const printed = block.layout === 'write' ? serifLines(block.text) : block.prompt ? serifLines(block.prompt) : []
  for (const text of printed) {
    const items = [serifText(0, text)]
    if (block.layout === 'write' && context.ticks) {
      tally.words += countWords(text)
      items.push({
        type: 'serif', dy: baselineOffset('serif', COPYBOOK_PAGE.serifSize, COPYBOOK_PAGE.serifLineHeight) - baselineOffset('serif', COPYBOOK_PAGE.marginSize, COPYBOOK_PAGE.marginSize),
        x: x + COPYBOOK_PAGE.contentWidth + 1.2, text: String(tally.words), italic: false,
        size: COPYBOOK_PAGE.marginSize, lineHeight: COPYBOOK_PAGE.marginSize, role: 'tick',
      })
    }
    units.push({ height: COPYBOOK_PAGE.serifLineHeight, items })
  }
  const starter = block.layout === 'recall' && block.starter ? serifLines(block.starter, true) : []
  const count = Math.max(blockLineCount(block), starter.length)
  const serifBase = baselineOffset('serifItalic', COPYBOOK_PAGE.serifSize, COPYBOOK_PAGE.serifSize)
  const ruleY = guideLines(rule, pitch).solid[0]
  for (let row = 0; row < count; row += 1) {
    const items = ruleRow(0)
    if (starter[row]) {
      items.push({
        type: 'serif', dy: ruleY - 0.9 - serifBase, x: x + HAND_INSET, text: starter[row], italic: true,
        size: COPYBOOK_PAGE.serifSize, lineHeight: COPYBOOK_PAGE.serifSize,
      })
    }
    units.push({ height: pitch, items })
  }
  // Keep the last printed line with the first row.
  if (printed.length && count) {
    const last = units[printed.length - 1]
    const first = units[printed.length]
    const gap = COPYBOOK_PAGE.serifToRows
    units.splice(printed.length - 1, 2, {
      height: last.height + gap + first.height,
      items: [...last.items, ...first.items.map(item => ({ ...item, dy: item.dy + last.height + gap }))],
    })
  }
  return units
}

// layoutCopybook(recipe) → { recipe, pages: [{ number, items, blocks }], pageCount, errors }.
// Items carry page coordinates (mm): rule { x, y, width, pitch, rule },
// hand { x, y, text, size, lineHeight, ink }, serif { x, y, text, italic,
// size, lineHeight }; each item has blockId. pages[].blocks lists each block's
// extent on that page, { blockId, top, bottom }, for the editor's selection.
//
// An invalid recipe (over a limit, bad field) throws CopybookRecipeError: what
// prints is never silently cut short. The editor passes { preview: true } to
// keep drawing while the teacher fixes it; then errors says why and the
// over-long text shows cut at the limit on screen only.
export class CopybookRecipeError extends Error {
  constructor(errors) {
    super(`字帖配方不合规：${errors.join('；')}`)
    this.name = 'CopybookRecipeError'
    this.code = 'COPYBOOK_RECIPE_INVALID'
    this.errors = errors
  }
}

// Words a student copies in a timed session (限时抄写's 共 N 词): the text of
// the blocks whose job is copying it out (抄写, 临摹, 好句逐句练).
function copiedWords(block) {
  if (block.layout === 'write' || block.layout === 'copy') return copybookWords(block.text).length
  if (block.layout === 'sentences') {
    const picked = block.picks?.length ? new Set(block.picks) : null
    return copybookSentences(block.text).filter((_, index) => !picked || picked.has(index))
      .reduce((sum, text) => sum + copybookWords(text).length, 0)
  }
  return 0
}

// 一周练字册: each block's day; a block without one stays on the day before.
export function blockDays(recipe) {
  let day = 1
  return recipe.blocks.map((block) => {
    if (recipe.paper.week && block.day) day = block.day
    return recipe.paper.week ? day : null
  })
}

// A3 对折小册 (saddle stitch): the copy's A4 pages, padded with blank pages
// at the end to a multiple of four, go two to an A3 side. Sheet i carries
// (n−2i, 2i+1) on its front and (2i+2, n−2i−1) on its back, 1-based; print
// both sides, flipping on the short edge, then fold the stack in half.
export function bookletSides(pageCount) {
  const total = Math.max(4, Math.ceil(pageCount / 4) * 4)
  const sides = []
  for (let sheet = 0; sheet < total / 4; sheet += 1) {
    sides.push([total - 2 * sheet, 2 * sheet + 1])
    sides.push([2 * sheet + 2, total - 2 * sheet - 1])
  }
  return { total, sides }
}

export function layoutCopybook(input, { preview = false } = {}) {
  const { recipe, errors } = validateCopybookRecipe(input)
  if (errors.length && !preview) throw new CopybookRecipeError(errors)
  const { paper } = recipe
  const days = blockDays(recipe)
  const pages = []
  let page = null
  let y = 0
  // A session is what one sitting covers: the whole copybook, or one day of
  // 一周练字册. Its first page carries the day and the 限时 strip.
  const newPage = (sessionStart = false, day = null, words = 0) => {
    page = { number: pages.length + 1, items: [], blocks: [], day, timer: null }
    pages.push(page)
    y = COPYBOOK_PAGE.bodyTop
    if (sessionStart && paper.timer) {
      page.timer = { minutes: paper.timer.minutes, words }
      y += COPYBOOK_PAGE.timerStrip
    }
  }
  let currentDay
  // Running word count of the session, for the margin ticks (写到这里的词数).
  const tally = { words: 0 }
  recipe.blocks.forEach((block, index) => {
    const day = days[index]
    if (!page || day !== currentDay) {
      currentDay = day
      // The session is this run of blocks on the same day (周一 again later is a new sitting).
      let end = index
      while (end < recipe.blocks.length && days[end] === day) end += 1
      const words = recipe.blocks.slice(index, end).reduce((sum, each) => sum + copiedWords(each), 0)
      tally.words = 0
      newPage(true, day, words)
    }
    const units = blockUnits(block, { ticks: Boolean(paper.timer), tally })
    let extent = null
    if (page.items.length) y += COPYBOOK_PAGE.blockGap
    for (const unit of units) {
      if (y + unit.height > COPYBOOK_PAGE.bodyBottom + 0.01 && page.items.length) {
        newPage(false, day)
        extent = null
      }
      if (!extent) {
        extent = { blockId: block.id, top: y, bottom: y }
        page.blocks.push(extent)
      }
      for (const item of unit.items) {
        const { dy, ...rest } = item
        page.items.push({ ...rest, y: y + dy, blockId: block.id })
      }
      y += unit.height
      extent.bottom = y
    }
  })
  if (!page) newPage(true, paper.week ? 1 : null, 0)
  for (const each of pages) each.count = pages.length
  const printPageCount = paper.fold === 'a3' ? bookletSides(pages.length).total : pages.length
  const answerPages = paper.answerKey ? layoutAnswers(recipe) : []
  // Answer pages print once after every copy; in A3 they pair up on a side.
  const answerPrintCount = paper.fold === 'a3' ? Math.ceil(answerPages.length / 2) * 2 : answerPages.length
  return { recipe, pages, pageCount: pages.length, printPageCount, answerPages, answerPrintCount, errors }
}

// 答案页 for 挖空: per 挖空 block with blanks, 「第 N 段 · A 卷」 then the
// answers in blank order, 「1 However   2 First …」, in the printed serif.
export function answerEntries(recipe) {
  return recipe.blocks.flatMap((block, position) => {
    if (block.layout !== 'cloze' || !block.blanks.length) return []
    const words = copybookWords(block.text)
    const label = [`第 ${position + 1} 段`, block.variant ? `${block.variant} 卷` : '', block.source?.kind === 'bank' ? block.source.label : '']
      .filter(Boolean).join(' · ')
    return [{ blockId: block.id, label, answers: block.blanks.map(index => words[index]?.core).filter(Boolean) }]
  })
}

function layoutAnswers(recipe) {
  const entries = answerEntries(recipe)
  if (!entries.length) return []
  const pages = []
  let page = null
  let y = 0
  const newPage = () => {
    page = { number: pages.length + 1, items: [], blocks: [], day: null, timer: null, answer: true }
    pages.push(page)
    y = COPYBOOK_PAGE.bodyTop
  }
  newPage()
  const line = COPYBOOK_PAGE.serifLineHeight
  for (const entry of entries) {
    // A number stays with its word and the dot with the answer before it.
    const body = serifLines(entry.answers.map((answer, index) => `${index + 1}\u00a0${answer}`).join('\u00a0· '))
    const height = line * (1 + body.length)
    if (y + Math.min(height, 3 * line) > COPYBOOK_PAGE.bodyBottom && page.items.length) newPage()
    if (page.items.length) y += COPYBOOK_PAGE.answerGap
    const rows = [{ text: entry.label, role: 'answer-heading' }, ...body.map(text => ({ text, role: 'answer' }))]
    for (const row of rows) {
      if (y + line > COPYBOOK_PAGE.bodyBottom) newPage()
      page.items.push({
        type: 'serif', x: COPYBOOK_PAGE.contentLeft, y, text: row.text, italic: false,
        size: COPYBOOK_PAGE.serifSize, lineHeight: line, role: row.role, blockId: entry.blockId,
      })
      y += line
    }
  }
  for (const each of pages) each.count = pages.length
  return pages
}
