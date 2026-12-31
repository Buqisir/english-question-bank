// 例句填空（过生词资料，BUB-793）：例句里挖掉要背的词，给中文，让学生填。
// 短语只挖介词、副词小品词（focus ___），留下实词当线索；没有小品词的挖最容易用错的那个词，给首字母；单词整个挖掉，给首字母。
const PARTICLES = new Set(`about above across after against ahead along apart around aside as at away back before behind beyond but by down for forth forward
  from if in into of off on onto out over since than that through to together under until up upon with within without`.split(/\s+/u))
const LIGHT_VERBS = new Set('break bring catch come do draw get give go have hold keep let lose make meet pay place play put raise run set take tell'.split(' '))
const WORD = /[\p{L}\p{M}\p{N}]+(?:[’'.-][\p{L}\p{M}\p{N}]+)*/gu

function phraseWords(headword) {
  const words = headword.toLowerCase().replace(/\bto do\b/gu, 'to').replace(/\bdoing\b/gu, '').match(WORD) ?? []
  return words.filter((word) => word !== 'sb' && word !== 'sth' && word !== "sb's")
}

/** 高亮里挖哪几个词（下标），要不要给首字母。 */
function pickBlanks(headword, highlighted) {
  const words = phraseWords(headword)
  if (words.length < 2) return { blanks: highlighted.map((_, index) => index), hint: true }
  const wanted = words.filter((word) => PARTICLES.has(word))
  const blanks = []
  highlighted.forEach((word, index) => {
    const at = wanted.indexOf(word.toLowerCase())
    if (at < 0) return
    wanted.splice(at, 1)
    blanks.push(index)
  })
  if (blanks.length) return { blanks, hint: false }
  return { blanks: [LIGHT_VERBS.has(words[0]) ? 0 : highlighted.length - 1], hint: true }
}

/** 例句切成原文和空：[{ text }, { answer, hint }, …]，拼起来就是原句。找不到高亮时整句原样返回。 */
export function buildExampleCloze(headword, { english, highlight }) {
  const escaped = String(highlight ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const start = escaped ? english.search(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, 'u')) : -1
  if (start < 0) return [{ text: english }]
  const found = [...highlight.matchAll(WORD)]
  const { blanks, hint } = pickBlanks(headword, found.map(([word]) => word))
  const parts = []
  let cursor = 0
  for (const index of blanks) {
    const from = start + found[index].index
    const answer = found[index][0]
    if (from > cursor) parts.push({ text: english.slice(cursor, from) })
    parts.push({ answer, hint: hint ? answer[0] : '' })
    cursor = from + answer.length
  }
  if (cursor < english.length) parts.push({ text: english.slice(cursor) })
  return parts
}
