// 查词小卡主行的两条规则（BUB-765），服务器判好随点词回包给前端：
//   leadPhrase    点到的词是句中短语里的词，这条短语在这里判过本文义：主行先给短语。
//   blankLeaks    这个词条的哪些义会把旁边那个空的答案写出来：轮到它当主行时，这一题的讲评没开就先不列。
//   phraseLeaks   短语的释义会写出哪些空：主行的短语和「本句短语」都要过。
// 这里只说会露哪几个空，不管讲评开没开（那是前端的事），回包和缓存不随它变。
// 露不露答案只有一条规则，和判义共用 blankLeak.mjs，这里不另写。
import { indexSentences } from '../../shared/paper-selection/indexSentences.mjs'
import { blankLeak } from '../../scripts/paper-dictionary/sense-judge/blankLeak.mjs'

const BLANK_TEXT = /[_＿]{2,}/u
const NUMBERED_BLANK = /__(\d+)__/gu
const plain = text => String(text ?? '').normalize('NFC').toLowerCase().replaceAll('’', '\'')

/**
 * 选中的词（或短语）所在的一句，空写回导题的写法（卷面上「taken 62 account」→「taken __62__ account」），blankLeak 认得出是空。
 * 返回 { sentenceText, start, end }，起止是句内 code point；这一段没有空时返回 null，不往下算。
 */
export function blankSentence(stream, word) {
  const leaf = stream.leaves.find(item => item.start <= word.start && item.end >= word.end)
  if (!leaf) return null
  const text = stream.text.slice(leaf.start, leaf.end)
  if (!leaf.blanks?.length && !BLANK_TEXT.test(text)) return null
  let written = ''
  let at = 0
  let start = word.start - leaf.start
  for (const blank of leaf.blanks ?? []) {
    const mark = `__${blank.no}__`
    written += text.slice(at, blank.start) + mark
    at = blank.end
    if (blank.end <= word.start - leaf.start) start += mark.length - (blank.end - blank.start)
  }
  written += text.slice(at)
  const end = start + word.end - word.start
  const sentence = indexSentences(written).find(item => item.start <= start && item.end >= end)
  if (!sentence || !BLANK_TEXT.test(sentence.text)) return null
  const points = to => [...written.slice(sentence.start, to)].length
  return { sentenceText: sentence.text, start: points(start), end: points(end) }
}

/**
 * leaks(句) 会露答案时，露的是哪几个空（题号）；不露是 null。逐个空单独看：别的空先当成没有。
 * 单独看都不露、合起来才露的，算这一句的全部空。空上没有题号（只印横线）时是空数组，前端按整篇算。
 */
function leakedBlanks(place, leaks) {
  if (!leaks(place)) return null
  const nos = [...new Set([...place.sentenceText.matchAll(NUMBERED_BLANK)].map(([, no]) => no))]
  if (nos.length < 2) return nos
  const alone = nos.filter(no => leaks({ ...place, ...onlyBlank(place, no) }))
  return alone.length ? alone : nos
}

/** 只留 no 这一个空，别的空换成同样长的占位符号，起止不变。 */
const onlyBlank = (place, no) => ({ sentenceText: place.sentenceText.replace(NUMBERED_BLANK, (text, other) => other === no ? text : '¤'.repeat(text.length)) })

/** 词条里会给出旁边空的答案的义项（原形那一节的也算）：[{ senseId, nos }]。 */
export function blankLeaks(place, entry, { base = null, lemmas } = {}) {
  if (!place || !entry) return []
  return [entry, ...(base ? [base] : [])].flatMap(({ headword, senses }) => senses.flatMap(({ senseId, glossZh }) => {
    const nos = leakedBlanks(place, at => blankLeak(at, { headword, glossZh, lemmas }) !== null)
    return nos ? [{ senseId, nos }] : []
  }))
}

/** 短语的释义会写出这一句里哪几个空的答案（题号），不露是 null。释义带的英文短语不一定绕着点到的那个词转，所以句里每个词都当一回起点。 */
export function phraseLeaks(place, glossZh, lemmas) {
  if (!place || !/[A-Za-z]/u.test(glossZh ?? '')) return null
  return leakedBlanks(place, ({ sentenceText }) => [...sentenceText.matchAll(/\p{L}+(?:[’'-]\p{L}+)*/gu)].some(({ 0: word, index }) => {
    const start = [...sentenceText.slice(0, index)].length
    return blankLeak({ sentenceText, start, end: start + [...word].length }, { headword: word, glossZh, lemmas }) !== null
  }))
}

/**
 * 主行先给哪条短语：在 phrases（回包里的那一列）里的下标，没有是 -1。
 * 只认这里判过本文义的，而且点到的词要是短语自己的词：take … into account 中间夹着的 cost 不算。
 * 几条都合格时给词最多的那条，其余照旧列在「本句短语」。
 * headword 可以是函数：每条短语各算点到的是它的哪个词（left behind 的 left 是 leave）。
 */
export function leadPhrase(phrases, { surface, headword }) {
  const own = new Set([plain(surface).replace(/'s?$/u, ''), plain(surface)])
  const headwordOf = typeof headword === 'function' ? headword : () => headword
  let best = -1
  let size = 0
  for (const [at, phrase] of phrases.entries()) {
    if (!phrase.inText) continue
    const words = plain(phrase.headword).split(/[\s-]+/u)
    if (words.length <= size || !words.some(item => own.has(item) || item === plain(headwordOf(phrase)))) continue
    best = at
    size = words.length
  }
  return best
}
