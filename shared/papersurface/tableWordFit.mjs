// 表格只在词间换行（BUB-697）。整词放在一起比栏还宽时，浏览器会把表撑出栏外，单靠样式拦不住，
// 所以在这里按 Times 字宽先算出来，这样的表才许断词。网页和 PDF 用同一个结果。
import { displaysBold } from './sourceMarks.mjs'

// Advance widths of ! to ~ in thousandths of an em, the wider of upright and italic.
const REGULAR = [333, 420, 500, 500, 833, 778, 214, 333, 333, 500, 675, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333, 675, 675, 675, 500, 921, 722, 667, 667, 722, 611, 611, 722, 722, 333, 444, 722, 611, 889, 722, 722, 611, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 389, 278, 389, 469, 500, 333, 500, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500, 500, 500, 389, 389, 278, 500, 500, 722, 500, 500, 444, 480, 275, 480, 541]
const BOLD = [389, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333, 570, 570, 570, 500, 930, 722, 667, 722, 722, 667, 667, 778, 778, 389, 500, 778, 667, 944, 722, 778, 611, 778, 722, 556, 667, 722, 722, 1000, 722, 722, 667, 333, 278, 333, 581, 500, 333, 500, 556, 444, 556, 444, 333, 500, 556, 278, 333, 556, 278, 833, 556, 500, 556, 556, 444, 389, 333, 556, 500, 722, 500, 500, 444, 394, 220, 394, 570]
const SPACE = /[\t\n\r \u2000-\u200b\u3000]/
const DASH = /[-\u2010\u2012-\u2014]/
const WORD = /[\p{L}\p{N}]/u
const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/
const OPENING = /[\u3008\u300a\u300c\u300e\u3010\u3014\uff08]/
const CLOSING = /[\u3001\u3002\u3009\u300b\u300d\u300f\u3011\u3015\uff01\uff09\uff0c\uff0e\uff1a\uff1b\uff1f]/

// The narrowest place a table is laid out at full size: 536px of 16px type when the page is printed
// from the browser. A screen column below 576px fits its tables itself (useNarrowTableFit.ts).
const COLUMN_EM = 33
// One of two framed columns: half of that, less its gap and padding, and 92% of the rest.
const FRAMED_COLUMN_EM = 13
const CELL_PADDING_EM = 0.8

function charEm(char, bold) {
  const listed = (bold ? BOLD : REGULAR)[char.codePointAt(0) - 33]
  if (listed) return listed / 1000
  if (/[\u2018\u2019]/.test(char)) return 0.34
  if (/[\u201c\u201d\u2013]/.test(char)) return 0.56
  // Accented letters; anything else (arrows, long dashes, circled numbers) counts as a full em.
  return /[\u00a0-\u024f]/.test(char) && !/[\u00c6\u0152]/.test(char) ? 0.8 : 1
}

// Whether a line may end between two neighbours of the same word. Unsure cases say no: that only
// makes the estimate wider.
function breaksBetween(before, char, after) {
  if (CJK.test(char) || CJK.test(after)) return !CLOSING.test(after) && !OPENING.test(char) && (WORD.test(after) || OPENING.test(after)) && (WORD.test(char) || CLOSING.test(char))
  return DASH.test(char) && WORD.test(after) && WORD.test(before)
}

/** Width of the longest word of a cell, in em. A word may run across several marked runs. */
export function longestWordEm(inlines) {
  let longest = 0
  let word = 0
  const end = () => { longest = Math.max(longest, word); word = 0 }
  const chars = inlines.flatMap(({ text, marks }) => typeof text === 'string'
    ? Array.from(text, (char) => ({ char, bold: displaysBold(marks) })) : [{ char: ' ', bold: false }])
  for (const [index, { char, bold }] of chars.entries()) {
    if (SPACE.test(char)) { end(); continue }
    word += charEm(char, bold)
    if (breaksBetween(chars[index - 1]?.char ?? ' ', char, chars[index + 1]?.char ?? ' ')) end()
  }
  end()
  return longest
}

/** Whether the longest words of the columns, side by side, are wider than the column of text. */
export function tableWordsOverflow({ rows, columnCount }, { framed = false } = {}) {
  const columns = Array(columnCount).fill(0)
  const cells = rows.flatMap(row => row.cells)
    .map(cell => ({ start: cell.columnStart, span: cell.columnSpan, need: longestWordEm(cell.inlines) + CELL_PADDING_EM }))
    .sort((a, b) => a.span - b.span)
  for (const { start, span, need } of cells) {
    const own = columns.slice(start, start + span)
    const short = need - own.reduce((sum, width) => sum + width, 0)
    if (short > 0) own.forEach((width, index) => { columns[start + index] = width + short / own.length })
  }
  return columns.reduce((sum, width) => sum + width, 0) > (framed ? FRAMED_COLUMN_EM : COLUMN_EM)
}
