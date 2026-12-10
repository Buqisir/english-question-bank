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
import { validateCopybookRecipe } from './copybookRecipe.mjs'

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
})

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

// A unit is the smallest piece that never splits across pages.
function blockUnits(block) {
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

  if (block.layout === 'trace' || block.layout === 'copy') {
    const ink = block.layout === 'trace' ? block.ink : 'dark'
    const lines = handLines(block.text, pitch)
    for (const text of lines) {
      if (block.layout === 'trace') units.push({ height: pitch, items: ruleRow(0, [handText(0, text, ink)]) })
      else units.push({ height: 2 * pitch, items: [...ruleRow(0, [handText(0, text, ink)]), ...ruleRow(pitch)] })
    }
    if (!lines.length) units.push({ height: pitch, items: ruleRow(0) })
    return units
  }

  // 抄写: the printed text, then blank rows. 默写: the prompt, then answer-sheet
  // rows with the opening words (续写 starter) printed on the first rows.
  const printed = block.layout === 'write' ? serifLines(block.text) : block.prompt ? serifLines(block.prompt) : []
  for (const text of printed) {
    units.push({ height: COPYBOOK_PAGE.serifLineHeight, items: [serifText(0, text)] })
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

export function layoutCopybook(input, { preview = false } = {}) {
  const { recipe, errors } = validateCopybookRecipe(input)
  if (errors.length && !preview) throw new CopybookRecipeError(errors)
  const pages = []
  let page = null
  let y = 0
  const newPage = () => {
    page = { number: pages.length + 1, items: [], blocks: [] }
    pages.push(page)
    y = COPYBOOK_PAGE.bodyTop
  }
  newPage()
  for (const block of recipe.blocks) {
    const units = blockUnits(block)
    let extent = null
    if (page.items.length) y += COPYBOOK_PAGE.blockGap
    for (const unit of units) {
      if (y + unit.height > COPYBOOK_PAGE.bodyBottom + 0.01 && y > COPYBOOK_PAGE.bodyTop) {
        newPage()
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
  }
  for (const each of pages) each.count = pages.length
  return { recipe, pages, pageCount: pages.length, errors }
}
