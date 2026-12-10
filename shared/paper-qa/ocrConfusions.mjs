// OCR confusions the other text rules miss (2026-12-10, 2024 新课标 I 卷阅读 A「February l.」
// 「Ilustrated」). Pure: the caller supplies the word tests.
//
//   T9.letter-for-digit         a letter read for a digit: "February l." (1), "2O24", "l5".
//   T8.unknown-capitalized-word a capitalized word the full dictionary does not know whose lower
//                               case is one edit from a common word ("Ilustrated"). Names make
//                               this noisy, so it is a candidate and needs the full dictionary.
import { withinOneEdit } from './unknownWords.mjs'

const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)'
const DIGIT_OF = { l: '1', O: '0' }

function excerpt(text, index, length) {
  return text.slice(Math.max(0, index - 16), index + length + 16).replace(/\s+/gu, ' ')
}

export function checkLetterForDigit(text) {
  const value = String(text ?? '')
  const findings = []
  const seen = new Set()
  const push = (index, word) => {
    if (seen.has(index)) return
    seen.add(index)
    const suggestion = [...word].map((c) => DIGIT_OF[c] ?? c).join('')
    findings.push({ ruleId: 'T9.letter-for-digit', level: 'fail', index, length: word.length, excerpt: excerpt(value, index, word.length),
      word, suggestions: [suggestion], message: `「${word}」疑为数字「${suggestion}」（识别把数字认成字母）` })
  }
  // A month and then a lone l/O, or l/O inside a day number: "February l.", "May l5".
  // Not I: "September. I had" is the pronoun.
  for (const match of value.matchAll(new RegExp(`\\b${MONTH} ((?:[lO]|[lO]?\\d[lO]?|[lO]\\d))(?=[\\s.,;)]|$)`, 'gu'))) {
    const word = match[1]
    if (/[lO]/u.test(word)) push(match.index + match[0].length - word.length, word)
  }
  // Digit runs with an O or l inside: "2O24", "l9", "1O0" (not "3D", "10th", "I")
  for (const match of value.matchAll(/(?<![\p{L}\p{N}])(?=[\dlO]*\d)(?=[\dlO]*[lO])[\dlO]{2,}(?![\p{L}\p{N}])/gu)) push(match.index, match[0])
  return findings.sort((a, b) => a.index - b.index)
}

/**
 * isKnown(word): the full dictionary (proper nouns included) and the site words, given the
 * word as written and in lower case. commonForms: formIndex() of the site words.
 */
export function checkUnknownCapitalizedWords(text, { isKnown, commonForms, maxSuggestions = 3 } = {}) {
  if (typeof isKnown !== 'function' || !commonForms) throw new Error('checkUnknownCapitalizedWords needs isKnown and commonForms')
  const value = String(text ?? '')
  const findings = []
  for (const match of value.matchAll(/(?<![\p{L}\p{N}'’-])[A-Z][a-z]{4,}(?![\p{L}\p{N}'’-])/gu)) {
    const word = match[0]
    const lower = word.toLowerCase()
    if (isKnown(word) || isKnown(lower)) continue
    const suggestions = []
    for (const length of [lower.length, lower.length - 1, lower.length + 1]) {
      for (const form of commonForms.get(length) ?? []) if (form.length >= 5 && withinOneEdit(lower, form)) suggestions.push(form[0].toUpperCase() + form.slice(1))
    }
    if (!suggestions.length) continue
    findings.push({ ruleId: 'T8.unknown-capitalized-word', level: 'candidate', index: match.index, length: word.length,
      excerpt: excerpt(value, match.index, word.length), word, suggestions: suggestions.slice(0, maxSuggestions),
      message: `「${word}」词典里没有，疑为「${suggestions.slice(0, maxSuggestions).join('」或「')}」的识别错字（也可能是人名）` })
  }
  return findings
}
