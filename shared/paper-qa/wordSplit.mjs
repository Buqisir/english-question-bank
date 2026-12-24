// Broken words in English text (2026-12-10, 太原 2025 二模 import: 「struc k」 and
// 「problems. leaving」 reached the soft-published paper because the proofreader marked them
// uncertain and nothing else looked). Pure: the caller supplies the word test.
//
//   WS1.split-word: two letter runs separated by one space join into a word, and at least one
//      run is not a word by itself ("struc k" → struck). Two real words ("a part") stay, and so
//      does the tail of a number ("28th in").
//   WS2.period-before-lowercase: a sentence period followed by a lowercase word
//      ("problems. leaving"), except abbreviations (e.g., etc., a.m., Mr.) and ellipses.

// Until BUB-679 these were W1 and W2, the numbers of two layout rules of the web walk. A decision
// recorded under an old name still holds.
export const WORD_SPLIT_OLD_IDS = { 'WS1.split-word': 'W1.split-word', 'WS2.period-before-lowercase': 'W2.period-before-lowercase' }

export const WORD_SPLIT_RULES_VERSION = 'word-split-rules-v2'

const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'a.m', 'p.m', 'mr', 'mrs', 'ms', 'dr', 'st', 'no', 'vs', 'approx',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'fig', 'ft', 'km', 'cm', 'kg',
  'min', 'max', 'mt', 'jr', 'sr', 'prof', 'co', 'inc', 'ltd', 'u.s', 'u.k', 'esp', 'ca', 'cf', 'ed', 'vol', 'p', 'pp',
  // dictionary part-of-speech labels, weekdays, street names
  'adj', 'adv', 'prep', 'conj', 'pron', 'n', 'v', 'vt', 'vi', 'sb', 'sth', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur',
  'thurs', 'fri', 'sat', 'sun', 'ave', 'rd', 'blvd', 'dept', 'gov', 'univ', 'tel', 'ext', 'bros', 'colo'])

function excerpt(text, index, length) {
  return text.slice(Math.max(0, index - 16), index + length + 16).replace(/\s+/gu, ' ')
}

export function checkWordSplits(text, isWord) {
  const value = String(text ?? '')
  const findings = []
  // The right run sits in a lookahead so every adjacent pair is tried (an odd-position split
  // word is not swallowed by the pair before it).
  for (const match of value.matchAll(/(?<![A-Za-z0-9'’-])([A-Za-z]+) (?=([a-z]+)(?![A-Za-z'’-]))/gu)) {
    const [, left, right] = match
    const whole = `${left} ${right}`
    const joined = (left + right).toLowerCase()
    // An abbreviation in capitals (「an MA in physiotherapy」) is no fragment.
    if (joined.length < 4 || !isWord(joined) || /^[A-Z]{2,}$/u.test(left)) continue
    if (isWord(left.toLowerCase()) && isWord(right)) continue
    findings.push({ ruleId: 'WS1.split-word', level: 'fail', index: match.index, length: whole.length,
      excerpt: excerpt(value, match.index, whole.length), suggested: left + right, halves: [left, right],
      message: `「${whole}」疑为被空格拆开的「${left + right}」` })
  }
  for (const match of value.matchAll(/(?<=([A-Za-z.]+))\. ([a-z]+)(?![A-Z])/gu)) {
    const before = match[1]
    // Ellipses, abbreviations, single letters, and dotted tokens (a.m., U.S., www.abc.com).
    if (before.endsWith('.') || ABBREVIATIONS.has(before.toLowerCase()) || /^[A-Za-z]$/u.test(before)
      || before.includes('.')) continue
    findings.push({ ruleId: 'WS2.period-before-lowercase', level: 'fail', index: match.index, length: match[0].length,
      excerpt: excerpt(value, match.index, match[0].length),
      message: `「${before}. ${match[2]}」句号后接小写词，疑为逗号误识或断句错误` })
  }
  return findings.sort((a, b) => a.index - b.index)
}
