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

/** 单词课的高亮可以带着前后的词（gave me useful advice），只挖和词头同形、变形的那个：开头相同的字母最多，至少一半。认不出就全挖。 */
function ownWord(headword, highlighted) {
  const shared = highlighted.map((word) => {
    const own = word.toLowerCase()
    let length = 0
    while (length < own.length && own[length] === headword[length]) length += 1
    return own === headword ? Infinity : length * 2 >= Math.max(headword.length, 3) ? length : 0
  })
  const best = Math.max(...shared)
  return best ? [shared.indexOf(best)] : highlighted.map((_, index) => index)
}

/** 高亮里挖哪几个词（下标），要不要给首字母。 */
function pickBlanks(headword, highlighted) {
  const either = headword.toLowerCase().split(/\s+\/\s+/u) // a / an、actor / actress 是两个写法，不是短语
  const own = either.length > 1 ? highlighted.findIndex((word) => either.includes(word.toLowerCase())) : -1
  if (own >= 0) return { blanks: [own], hint: true }
  const words = phraseWords(headword)
  if (words.length < 2) return { blanks: ownWord(words[0] ?? '', highlighted), hint: true }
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
  if (!escaped) return [{ text: english }]
  const letter = '[\\p{L}\\p{M}\\p{N}]'
  // 先找前后都断开的；高亮只标到词的一部分（drums 里的 drum）时挖整个词
  const match = english.match(new RegExp(`(?<!${letter})${escaped}(?!${letter})`, 'u'))
    ?? english.match(new RegExp(`${letter}*${escaped}${letter}*`, 'u'))
  if (!match) return [{ text: english }]
  const start = match.index
  const found = [...match[0].matchAll(WORD)]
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
