import { MAX_WORD_UTF16 } from './constants.mjs'

const WORD = /^[A-Za-z]+(?:['’-][A-Za-z]+)*['’]?$/u

function isLetter(char) {
  return char >= 'A' && char <= 'Z' || char >= 'a' && char <= 'z'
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
function continuesWord(text, at, step) {
  const latin = char => /\p{Script=Latin}/u.test(char ?? '')
  const char = text[at] ?? ''
  if (isApostrophe(char)) return latin(text[at + step])
  return latin(char) || char === '-'
}

/**
 * A selection is one complete English word when, after stripping outer
 * punctuation, it matches word-token-v1 and is not a slice of a longer token.
 * Offsets move with the trim. This never expands a partial token.
 */
export function classifyCompleteEnglishWord(text, start, end) {
  if (typeof text !== 'string' || !Number.isInteger(start) || !Number.isInteger(end)) return null
  if (start < 0 || end > text.length || end <= start) return null
  if (end - start > MAX_WORD_UTF16 + 32) return null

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

  const surface = raw.slice(relStart, relEnd)
  if (surface.length === 0 || surface.length > MAX_WORD_UTF16 || !WORD.test(surface)) return null

  const absStart = start + relStart
  const absEnd = start + relEnd
  if (continuesWord(text, absStart - 1, -1) || continuesWord(text, absEnd, 1)) return null
  return { surface, start: absStart, end: absEnd }
}
