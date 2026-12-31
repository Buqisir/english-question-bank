import { abbreviationAt } from './abbreviations.mjs'
import { MAX_WORD_UTF16 } from './constants.mjs'

// 字母认带重音的（café、résumé、Galápagos）。
const WORD = /^\p{Script=Latin}+(?:['’-]\p{Script=Latin}+)*['’]?$/u
// 带连字符的词可以有数字段（10-minute、19th-century、3D-printed、COVID-19），起码一段有字母。
const HYPHENATED = /^(?=.*\p{Script=Latin})[\p{Script=Latin}\d]+(?:['’]\p{Script=Latin}+)*(?:-[\p{Script=Latin}\d]+(?:['’]\p{Script=Latin}+)*)+['’]?$/u
// 序数词和年代：20th、1980s、80s。
const NUMERAL = /^(?:\d{1,4}(?:st|nd|rd|th)|(?:\d{2})?\d0s)$/iu

function isLetter(char) {
  return /^\p{Script=Latin}$/u.test(char ?? '')
}

function isDigit(char) {
  return char >= '0' && char <= '9'
}

function isApostrophe(char) {
  return char === "'" || char === '’'
}

function isEdgeJunk(char) {
  if (!char || isLetter(char) || isApostrophe(char) || char === '-') return false
  return /[\s\p{P}\p{S}]/u.test(char)
}

// 选区这一侧还连着同一个词：紧挨字母、连字号，或者撇号另一侧还是字母（author|’s、it|’s）。
// 撇号外面不是字母的是所有格结尾或引号（players’、‘hidden’、rock ’n’ roll），双击时浏览器不把它选进来，算选全了。
// 带重音的字母也算（d’être）；中文字紧挨着不算。
// 连字符另一侧是字母或数字才算连着（two|-week、19th|-century）；short- and long-term、said--then 的 short、said 是整词。
function continuesWord(text, at, step) {
  const latin = char => /\p{Script=Latin}/u.test(char ?? '')
  const char = text[at] ?? ''
  if (isApostrophe(char)) return latin(text[at + step])
  if (char === '-') return latin(text[at + step]) || isDigit(text[at + step])
  return latin(char)
}

const tokenOf = abbreviation => ({ surface: abbreviation.surface, start: abbreviation.start, end: abbreviation.end, abbreviation,
  ...(abbreviation.number ? { number: true } : {}) })

/**
 * A selection is one complete English word when, after stripping outer
 * punctuation, it matches word-token-v1 and is not a slice of a longer token.
 * Offsets move with the trim. This never expands a partial token.
 * number：带数字、只有释义的（2.5 m、20th、1980s），不给「加入生词本」。
 * 正好选中一个缩写（a.m.、U. S.、10 am 的 am）时带 abbreviation（BUB-595 收尾）。
 */
export function classifyCompleteEnglishWord(text, start, end) {
  if (typeof text !== 'string' || !Number.isInteger(start) || !Number.isInteger(end)) return null
  if (start < 0 || end > text.length || end <= start) return null
  if (end - start > MAX_WORD_UTF16 + 32) return null
  const abbreviation = abbreviationAt(text, start, end)
  if (abbreviation?.start === start && abbreviation.end === end) return tokenOf(abbreviation)

  let relStart = 0
  let relEnd = end - start
  const raw = text.slice(start, end)
  while (relStart < relEnd && isEdgeJunk(raw[relStart])) relStart += 1
  while (relEnd > relStart && isEdgeJunk(raw[relEnd - 1])) relEnd -= 1
  while (relStart < relEnd && (isApostrophe(raw[relStart]) || raw[relStart] === '-')) relStart += 1
  while (relEnd > relStart && raw[relEnd - 1] === '-') relEnd -= 1
  // 词尾的撇号只有跟在 s 后面才可能是所有格（players’），别的是引号，连着选进来也去掉（‘hidden’）。
  while (relEnd > relStart && isApostrophe(raw[relEnd - 1]) && !/s/iu.test(raw[relEnd - 2] ?? '')) relEnd -= 1
  if (relEnd <= relStart) return null
  // 连着标点选进来的（10 am, 选了 am,）去掉标点再认一次。
  const inside = abbreviationAt(text, start + relStart, start + relEnd)
  if (inside && inside.start >= start && inside.end <= end) return tokenOf(inside)

  const surface = raw.slice(relStart, relEnd)
  if (surface.length === 0 || surface.length > MAX_WORD_UTF16 || !(WORD.test(surface) || HYPHENATED.test(surface) || NUMERAL.test(surface))) return null

  const absStart = start + relStart
  const absEnd = start + relEnd
  if (continuesWord(text, absStart - 1, -1) || continuesWord(text, absEnd, 1)) return null
  if (NUMERAL.test(surface) && /[\d.,$£€¥]/u.test(text[absStart - 1] ?? '')) return null
  // 19th-century 只选到 th-century：数字紧挨着带连字符的词也是同一个词。
  if (surface.includes('-') && (isDigit(text[absStart - 1]) || isDigit(text[absEnd]))) return null
  return { surface, start: absStart, end: absEnd, ...(NUMERAL.test(surface) ? { number: true } : {}) }
}

const tokenChar = char => isLetter(char) || isDigit(char) || isApostrophe(char) || char === '-'

/**
 * 页面上选中的是哪个词（BUB-595）：选全了的照 classifyCompleteEnglishWord；双击连字符词浏览器只选中其中一段
 * （two-week 只选 two 或 week），选区正好是一段或几段时算选中整个词；缩写同理（p. m. 只选 m）。段里的一截（twe）、author’s 里的 author 仍不算。
 * 服务端不扩，只认扩好的完整位置。
 */
export function wordAtSelection(text, start, end) {
  const abbreviation = abbreviationAt(text, start, end)
  if (abbreviation) return tokenOf(abbreviation)
  const whole = classifyCompleteEnglishWord(text, start, end)
  if (whole) return whole
  if (typeof text !== 'string' || !Number.isInteger(start) || !Number.isInteger(end)) return null
  if (start < 0 || end > text.length || end <= start || end - start > MAX_WORD_UTF16 + 32) return null
  let from = start
  let to = end
  while (from < to && !(isLetter(text[from]) || isDigit(text[from]))) from += 1
  while (to > from && !(isLetter(text[to - 1]) || isDigit(text[to - 1]))) to -= 1
  if (from === to) return null
  let tokenStart = from
  let tokenEnd = to
  while (tokenStart > 0 && from - tokenStart <= MAX_WORD_UTF16 && tokenChar(text[tokenStart - 1])) tokenStart -= 1
  while (tokenEnd < text.length && tokenEnd - to <= MAX_WORD_UTF16 && tokenChar(text[tokenEnd])) tokenEnd += 1
  const word = classifyCompleteEnglishWord(text, tokenStart, tokenEnd)
  if (!word?.surface.includes('-') || from < word.start || to > word.end) return null
  const pieceStart = from === word.start || text[from - 1] === '-'
  const pieceEnd = to === word.end || text[to] === '-' || (to === word.end - 1 && isApostrophe(text[to]))
  return pieceStart && pieceEnd ? word : null
}

// Mr.、Dr. 后面的点不是句号；单个字母加点，前面还有大写词才是名字缩写（Samuel L. Jackson、J. K. Rowling），不然是选项标号（A.）。
const TITLE_DOT = /(?:^|[^A-Za-z])(?:Mr|Mrs|Ms|Dr|Prof|St|Mt|[A-Z](?:[a-z]+|\.) ?[A-Z])\.$/u

/**
 * 一个词在句中却大写（James、Beijing），多半是人名地名（BUB-595）。句首、段首题号、说话人冒号、引号和破折号后面的大写分不清，
 * 算不是；全大写的缩写（FDA）也不是。
 */
export function capitalisedMidSentence(text, start, end) {
  const word = String(text).slice(start, end)
  if (!/^\p{Lu}/u.test(word) || /^[\p{Lu}\d-]{2,}$/u.test(word)) return false
  const line = String(text).slice(Math.max(0, start - 60), start).split('\n').at(-1).trimEnd()
  if (/^\s*\d+$/u.test(line)) return false
  return TITLE_DOT.test(line) || (/[\p{Script=Latin}\d,;’'&]$/u.test(line) && !/(?:^|\s)['’]$/u.test(line))
}
