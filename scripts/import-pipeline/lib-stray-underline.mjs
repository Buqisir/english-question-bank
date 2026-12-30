// An underline the page prints but no question uses: the publisher pasted the passage from a web page and a
// link kept its line. It belongs to no exam format, so it comes off (Owner 2026-12-24). A passage that is itself
// a web page or a notice (reading A, or a web address anywhere) keeps its links, words given for a continuation
// keep theirs, and words a question asks about always keep their line. One line in a notice is not a link: a
// label (「Open:」) underlined once while the same label elsewhere in that notice has no line (2025 八省联考,
// Owner 2026-12-29); there the printed paper slipped, and the line comes off too.
export const STRAY_UNDERLINE_RULE = 'M1.stray-underline'

const isText = value => typeof value === 'string' && value.trim().length > 0
const bare = value => String(value ?? '').normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase()
export const wordsOf = value => String(value ?? '').normalize('NFKC').toLowerCase().match(/[a-z]+(?:['’][a-z]+)*|\d+/gu) ?? []
const ASKS_FOR_LINE = /underlin|[画划]线/iu
const WEB_ADDRESS = /https?:|www\.|\b[a-z0-9-]+\.(?:com|org|net|edu|gov|uk|co|io|info)\b/iu
const ANSWER_TEXT = /故选|答案|解析|详解|题。/u

export function* texts(value) {
  if (value === null || typeof value !== 'object') return
  if (typeof value.text === 'string') yield value.text
  for (const [key, child] of Object.entries(value)) if (key !== 'source') yield* texts(child)
}
export const stemOf = question => typeof question.stem === 'string' ? question.stem : [...texts(question.stem)].join('')

export const asksForLine = stem => ASKS_FOR_LINE.test(stem)
export const quotedIn = stem => [...stem.matchAll(/[“"「]([^”"」]+)[”"」]|‘([^’]+)’/gu)].map(match => match[1] ?? match[2]).filter(entry => wordsOf(entry).length)

/** The group whose passage prints this range; null when it stands in a question or cannot be placed. */
export function groupOf(materialization, text, { start, end }) {
  const line = bare(text.slice(start, end))
  const near = bare(text.slice(0, start)).slice(-10) + line + bare(text.slice(end)).slice(0, 10)
  return materialization.groups.find(group => bare([...texts(group.blocks ?? [])].join('')).includes(near)) ?? null
}

// 「sidestep」 in the stem, 「sidesteps」 in the passage.
export const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) > 3 && (a.startsWith(b) || b.startsWith(a)))

/** The question that asks about these words: it says 「underlined」, or it repeats them (「the memorial pin」, 「take … up a notch」). */
function askedBy(questions, text) {
  const line = wordsOf(text)
  return questions.find(question => {
    const stem = stemOf(question)
    const quoted = quotedIn(stem).map(wordsOf)
    if (quoted.some(entry => entry.every(word => line.some(own => sameWord(own, word))) || bare(entry.join('')).includes(bare(line.join(''))))) return true
    if (asksForLine(stem) && !quoted.length) return true
    const asked = wordsOf(stem)
    const run = Math.min(2, line.length)
    return line.some((_, at) => {
      const part = line.slice(at, at + run)
      return part.length === run && part.some(word => word.length > 3) && asked.some((__, from) => part.every((word, step) => sameWord(asked[from + step] ?? '', word)))
    })
  }) ?? null
}

export const underlined = item => (item.sourceEmphasis ?? []).filter(range => range.marks.includes('underline') && /\p{L}/u.test(item.text.slice(range.start, range.end)))

const LABEL = /^\s*(\p{L}[\p{L}\p{N} &'’/-]{0,40}?)\s*[:：]/u
const labelOf = text => LABEL.exec(text ?? '')?.[1].toLowerCase() ?? null

/** A label underlined here alone: it opens at least two more lines of this passage, none of them underlined.
 *  One bare twin cannot tell a slip from a link, and a second underlined one means the line is meant. */
function slippedLabel(materialization, document, item, range, group) {
  const label = labelOf(item.text)
  if (!label || bare(item.text.slice(range.start, range.end)) !== bare(label) || item.text.slice(0, range.start).trim()) return false
  const twins = document.pages.flatMap(page => page.orderedItems ?? []).filter(other => other !== item && labelOf(other.text) === label
    && groupOf(materialization, other.text, { start: 0, end: other.text.length }) === group)
  return twins.length > 1 && twins.every(other => !underlined(other).some(({ start }) => start < LABEL.exec(other.text)[0].length))
}

/** Why this underline stays, in words for the person repairing it; null when nothing on the paper needs it. */
function keptBecause(materialization, document, item, range) {
  if (/answer/u.test(document.documentId) || ANSWER_TEXT.test(item.text ?? '')) return '这一行在答案或解析里，不是文章'
  const text = item.text.slice(range.start, range.end)
  const group = groupOf(materialization, item.text, range)
  if (!group) return '这处画线不在文章里，或找不到是哪一篇，交人工'
  if (group.writingTask || /writing/u.test(`${group.family} ${group.slotId}`)) return '写作题给定的词画着线，不能去掉'
  if ((group.slotId === 'reading.a' || WEB_ADDRESS.test(text)) && !slippedLabel(materialization, document, item, range, group)) return '网页或通知自己的链接，线要留着'
  const asked = askedBy(group.questions ?? [], text)
  return asked ? `第 ${asked.canonicalNumber} 题考这处画线，不能去掉` : null
}

/** Underlines in ordinary passages that no question asks about: [{ itemId, text }]. */
export function strayUnderlines(materialization, confirmation) {
  return (confirmation?.documents ?? []).flatMap(document => (document.pages ?? []).flatMap(page => page.orderedItems ?? [])
    .flatMap(item => underlined(item).filter(range => !keptBecause(materialization, document, item, range))
      .map(range => ({ itemId: item.itemId, text: item.text.slice(range.start, range.end) }))))
}

/** detail: { itemId, text, reason }: the OCR line the mark is on and exactly the words under it. */
export function planStrayUnderline({ materialization, confirmation }, { detail = {} }) {
  const { itemId, text, reason } = detail
  if (!isText(itemId) || !isText(text) || !isText(reason) || !/\p{Script=Han}/u.test(reason)) return { reason: '要写 itemId、画线的原文 text 和中文 reason' }
  const next = structuredClone(confirmation)
  const lines = next.documents.flatMap(document => document.pages.flatMap(page => page.orderedItems.map(item => ({ document, item })))).filter(({ item }) => item.itemId === itemId)
  if (lines.length !== 1) return { reason: '确认稿里没有这一行' }
  const [{ document, item }] = lines
  const hits = underlined(item).filter(range => item.text.slice(range.start, range.end) === text)
  if (hits.length !== 1) return { reason: hits.length ? '这一行有几处一样的画线，定不了是哪一处' : '这一行没有画着这几个字' }
  const [range] = hits
  const kept = keptBecause(materialization, document, item, range)
  if (kept) return { reason: kept }
  const marks = range.marks.filter(mark => mark !== 'underline')
  item.sourceEmphasis = item.sourceEmphasis.flatMap(entry => (entry !== range ? [entry] : marks.length ? [{ ...entry, marks }] : []))
  if (!item.sourceEmphasis.length) delete item.sourceEmphasis
  return { confirmation: next, target: itemId }
}
