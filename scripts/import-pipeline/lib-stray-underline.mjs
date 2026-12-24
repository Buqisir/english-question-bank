// An underline the page prints but no question uses: the publisher pasted the passage from a web page and a
// link kept its line. It belongs to no exam format, so it comes off (Owner 2026-12-24). A passage that is itself
// a web page or a notice (reading A, or a web address anywhere) keeps its links, words given for a continuation
// keep theirs, and words a question asks about always keep their line.
export const STRAY_UNDERLINE_RULE = 'M1.stray-underline'

const isText = value => typeof value === 'string' && value.trim().length > 0
const bare = value => String(value ?? '').normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase()
const words = value => String(value ?? '').normalize('NFKC').toLowerCase().match(/[a-z]+(?:['’][a-z]+)*|\d+/gu) ?? []
const ASKS_FOR_LINE = /underlin|[画划]线/iu
const WEB_ADDRESS = /https?:|www\.|\b[a-z0-9-]+\.(?:com|org|net|edu|gov|uk|co|io|info)\b/iu
const ANSWER_TEXT = /故选|答案|解析|详解|题。/u

function* texts(value) {
  if (value === null || typeof value !== 'object') return
  if (typeof value.text === 'string') yield value.text
  for (const [key, child] of Object.entries(value)) if (key !== 'source') yield* texts(child)
}
const stemOf = question => typeof question.stem === 'string' ? question.stem : [...texts(question.stem)].join('')

/** The group whose passage prints this range; null when it stands in a question or cannot be placed. */
function groupOf(materialization, text, { start, end }) {
  const line = bare(text.slice(start, end))
  const near = bare(text.slice(0, start)).slice(-10) + line + bare(text.slice(end)).slice(0, 10)
  return materialization.groups.find(group => bare([...texts(group.blocks ?? [])].join('')).includes(near)) ?? null
}

// 「sidestep」 in the stem, 「sidesteps」 in the passage.
const same = (a, b) => a === b || (Math.min(a.length, b.length) > 3 && (a.startsWith(b) || b.startsWith(a)))

/** The question that asks about these words: it says 「underlined」, or it repeats them (「the memorial pin」, 「take … up a notch」). */
function askedBy(questions, text) {
  const line = words(text)
  return questions.find(question => {
    const stem = stemOf(question)
    const quoted = [...stem.matchAll(/[“"「]([^”"」]+)[”"」]|‘([^’]+)’/gu)].map(match => words(match[1] ?? match[2])).filter(entry => entry.length)
    if (quoted.some(entry => entry.every(word => line.some(own => same(own, word))) || bare(entry.join('')).includes(bare(line.join(''))))) return true
    if (ASKS_FOR_LINE.test(stem) && !quoted.length) return true
    const asked = words(stem)
    const run = Math.min(2, line.length)
    return line.some((_, at) => {
      const part = line.slice(at, at + run)
      return part.length === run && part.some(word => word.length > 3) && asked.some((__, from) => part.every((word, step) => same(asked[from + step] ?? '', word)))
    })
  }) ?? null
}

const underlined = item => (item.sourceEmphasis ?? []).filter(range => range.marks.includes('underline') && /\p{L}/u.test(item.text.slice(range.start, range.end)))

/** Underlines in ordinary passages that no question asks about: [{ itemId, text }]. */
export function strayUnderlines(materialization, confirmation) {
  const found = []
  for (const document of confirmation?.documents ?? []) {
    if (/answer/u.test(document.documentId)) continue
    for (const item of (document.pages ?? []).flatMap(page => page.orderedItems ?? [])) {
      if (ANSWER_TEXT.test(item.text ?? '')) continue
      for (const range of underlined(item)) {
        const text = item.text.slice(range.start, range.end)
        const group = groupOf(materialization, item.text, range)
        if (!group || group.writingTask || /writing/u.test(`${group.family} ${group.slotId}`) || group.slotId === 'reading.a' || WEB_ADDRESS.test(text)) continue
        if (!askedBy(group.questions ?? [], text)) found.push({ itemId: item.itemId, text })
      }
    }
  }
  return found
}

/** detail: { itemId, text, reason }: the OCR line the mark is on and exactly the words under it. */
export function planStrayUnderline({ materialization, confirmation }, { detail = {} }) {
  const { itemId, text, reason } = detail
  if (!isText(itemId) || !isText(text) || !isText(reason) || !/\p{Script=Han}/u.test(reason)) return { reason: '要写 itemId、画线的原文 text 和中文 reason' }
  const next = structuredClone(confirmation)
  const items = next.documents.flatMap(document => document.pages.flatMap(page => page.orderedItems)).filter(item => item.itemId === itemId)
  if (items.length !== 1) return { reason: '确认稿里没有这一行' }
  const [item] = items
  const hits = underlined(item).filter(range => item.text.slice(range.start, range.end) === text)
  if (hits.length !== 1) return { reason: hits.length ? '这一行有几处一样的画线，定不了是哪一处' : '这一行没有画着这几个字' }
  const [range] = hits
  const group = groupOf(materialization, item.text, range)
  if (!group) return { reason: '这处画线不在文章里，或找不到是哪一篇，交人工' }
  const asked = askedBy(group.questions ?? [], text)
  if (asked) return { reason: `第 ${asked.canonicalNumber} 题考这处画线，不能去掉` }
  const marks = range.marks.filter(mark => mark !== 'underline')
  item.sourceEmphasis = item.sourceEmphasis.flatMap(entry => (entry !== range ? [entry] : marks.length ? [{ ...entry, marks }] : []))
  if (!item.sourceEmphasis.length) delete item.sourceEmphasis
  return { confirmation: next, target: itemId }
}
