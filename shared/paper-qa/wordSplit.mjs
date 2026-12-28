// Broken words in English text (2026-12-10, 太原 2025 二模 import: 「struc k」 and
// 「problems. leaving」 reached the soft-published paper because the proofreader marked them
// uncertain and nothing else looked). Pure: the caller supplies the word test.
//
//   WS1.split-word: two letter runs separated by one space join into a word, and at least one
//      run is not a word by itself ("struc k" → struck). Two real words ("a part") stay, and so
//      does the tail of a number ("28th in").
//   WS2.period-before-lowercase: a sentence period followed by a lowercase word
//      ("problems. leaving"), except abbreviations (e.g., etc., a.m., Mr.) and ellipses.
//   WS3.glued-words: 「onthe」, 「SHOTIS」: no word, but a short everyday word and another word
//      run together. Compounds (「sunbed」) are left alone: no list knows all of them. Two everyday words in
//      lowercase fail; 「inlaid」, 「Norton」, 「ATHENS」 and other capitals are only a reminder.
//   WS4.glued-number: a word and a number run together (「the18th」, 「3under 16s」, 「in1992」).
//   WS5.space-in-address: 「archaeological.org/ donate」.

// Until BUB-679 these were W1 and W2, the numbers of two layout rules of the web walk. A decision
// recorded under an old name still holds.
export const WORD_SPLIT_OLD_IDS = { 'WS1.split-word': 'W1.split-word', 'WS2.period-before-lowercase': 'W2.period-before-lowercase' }

export const WORD_SPLIT_RULES_VERSION = 'word-split-rules-v4'

const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'a.m', 'p.m', 'mr', 'mrs', 'ms', 'dr', 'st', 'no', 'vs', 'approx',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'fig', 'ft', 'km', 'cm', 'kg',
  'min', 'max', 'mt', 'jr', 'sr', 'prof', 'co', 'inc', 'ltd', 'u.s', 'u.k', 'esp', 'ca', 'cf', 'ed', 'vol', 'p', 'pp',
  // dictionary part-of-speech labels, weekdays, street names
  'adj', 'adv', 'prep', 'conj', 'pron', 'n', 'v', 'vt', 'vi', 'sb', 'sth', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur',
  'thurs', 'fri', 'sat', 'sun', 'ave', 'rd', 'blvd', 'dept', 'gov', 'univ', 'tel', 'ext', 'bros', 'colo',
  'lbs', 'nos', 'est', 'incl', 'assoc', 'temp', 'misc', 'calif', 'corp', 'capt', 'sgt', 'spp', 'hrs'])
// Short forms that are also everyday words count only with their capital: 「Boston, Mass. to」, not 「a critical mass. leaving」.
const CAPITAL_ABBREVIATIONS = new Set(['Conn', 'Mass', 'Penn', 'Wash', 'Ariz', 'Tenn', 'Mich', 'Minn', 'Miss', 'Gen', 'Sen', 'Rep', 'Rev'])

function excerpt(text, index, length) {
  return text.slice(Math.max(0, index - 16), index + length + 16).replace(/\s+/gu, ' ')
}

const GLUE = new Set(['the', 'to', 'of', 'in', 'on', 'at', 'is', 'and', 'for', 'with', 'from', 'that', 'was', 'are', 'by'])
// 38kHz, 300dpi, 5pm: a unit is printed right after its number.
const UNITS = /^(?:am|pm|st|nd|rd|th|s|k|m|g|kg|mg|km|cm|mm|ml|khz|mhz|ghz|hz|kwh|mph|kph|rpm|dpi|min|mins|sec|secs|hr|hrs|px|gb|mb|tb|usd|rmb|trn|bn|in|ft|lb|lbs|oz|kb|kw|cal|kcal)$/iu
const ADDRESS_NEAR = /https?:|www\.|[@/_=&]|\.(?:com|org|net|edu|gov|cn|uk|jpg)\b/iu
const inAddress = (value, index) => ADDRESS_NEAR.test(/\S*$/u.exec(value.slice(0, index))[0] + /^\S*/u.exec(value.slice(index))[0])

export function checkWordSplits(text, isWord) {
  const value = String(text ?? '')
  const findings = []
  // The right run sits in a lookahead so every adjacent pair is tried (an odd-position split
  // word is not swallowed by the pair before it).
  for (const match of value.matchAll(/(?<![\p{L}0-9'’-]|[A-Za-z][’'] )([A-Za-z]+) (?=([a-z]+)(?![\p{L}'’-]))/gu)) {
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
  // 「there s a university」, 「the fox’ s eyes」: the ending of a contraction or a possessive stands apart.
  for (const match of value.matchAll(/(?<![A-Za-z’'])(?:(?:[Ii]t|[Tt]hat|[Tt]here|[Hh]ere|[Ww]hat|[Ww]ho|[Ww]here|[Ss]?[Hh]e|[Ll]et) s|(?:I|[A-Za-z]*[a-z])[’'] (?:s|t|re|ve|ll|d|m))(?![A-Za-z’'-])/gu)) {
    findings.push({ ruleId: 'WS1.split-word', level: 'fail', index: match.index, length: match[0].length,
      excerpt: excerpt(value, match.index, match[0].length), message: `「${match[0]}」疑为被空格拆开的缩写或所有格` })
  }
  for (const match of value.matchAll(/(?<![\p{L}0-9'’-])[A-Za-z]{4,}(?![\p{L}0-9'’-])/gu)) {
    const word = match[0], lower = word.toLowerCase()
    if (isWord(lower) || !/^(?:[A-Z]?[a-z]+|[A-Z]+)$/u.test(word) || inAddress(value, match.index)) continue
    const cuts = [...lower].map((_, at) => [lower.slice(0, at), lower.slice(at)])
    const both = cuts.findIndex(([left, right]) => GLUE.has(left) && GLUE.has(right))
    const cut = both > 0 ? both : cuts.findIndex(([left, right]) => (GLUE.has(left) && right.length > 2 && isWord(right))
      || (GLUE.has(right) && left.length > 2 && isWord(left)))
    if (cut < 1) continue
    findings.push({ ruleId: 'WS3.glued-words', level: both > 0 && word === lower ? 'fail' : 'candidate', index: match.index, length: word.length,
      excerpt: excerpt(value, match.index, word.length), whole: lower, suggested: `${word.slice(0, cut)} ${word.slice(cut)}`,
      message: `「${word}」疑为「${word.slice(0, cut)} ${word.slice(cut)}」粘在一起` })
  }
  for (const match of value.matchAll(/(?<![A-Za-z0-9'’.-])([A-Za-z]?[a-z]+)(\d+)(?![A-Za-z]*\d)|(?<![A-Za-z.-])(\d+)([a-z]{2,})(?![A-Za-z0-9])/gu)) {
    const word = match[1] ?? match[4]
    if (word.length < 2 || !isWord(word.toLowerCase()) || (match[4] && UNITS.test(word)) || inAddress(value, match.index)) continue
    findings.push({ ruleId: 'WS4.glued-number', level: /^[A-Z]/u.test(word) ? 'candidate' : 'fail', index: match.index, length: match[0].length,
      excerpt: excerpt(value, match.index, match[0].length), message: `「${match[0]}」单词和数字粘在一起，疑缺空格` })
  }
  for (const match of value.matchAll(/\.(?:com|org|net|edu|gov|cn|uk)\/ (?!(?:for|to|and|or|is|are|on|in|at|by|with|from|if|where|which|as|before|after|now|today)\b)(?=[a-z0-9])/gu)) {
    findings.push({ ruleId: 'WS5.space-in-address', level: 'fail', index: match.index, length: match[0].length,
      excerpt: excerpt(value, match.index, match[0].length), message: '网址里多了空格' })
  }
  findings.push(...checkStopBeforeLowercase(value))
  return findings.sort((a, b) => a.index - b.index)
}

// WS2 alone, for the text the split-word rules do not read (the essays of source-references).
export function checkStopBeforeLowercase(text) {
  const value = String(text ?? '')
  const findings = []
  for (const match of value.matchAll(/(?<=([A-Za-z.]+))\. ([a-z]+)(?![A-Z])/gu)) {
    const before = match[1]
    // Ellipses, abbreviations, single letters, and dotted tokens (a.m., U.S., www.abc.com).
    if (before.endsWith('.') || ABBREVIATIONS.has(before.toLowerCase()) || CAPITAL_ABBREVIATIONS.has(before) || /^[A-Za-z]$/u.test(before)
      || before.includes('.')) continue
    // 「name@nps. gov」, 「zoom. us/j/」: T3.space-inside-address reports those.
    if (/^(?:gov|com|org|net|edu)$/u.test(match[2]) || (match[2].length === 2 && value[match.index + match[0].length] === '/')) continue
    findings.push({ ruleId: 'WS2.period-before-lowercase', level: 'fail', index: match.index, length: match[0].length,
      excerpt: excerpt(value, match.index, match[0].length),
      message: `「${before}. ${match[2]}」句号后接小写词，疑为逗号误识或断句错误` })
  }
  return findings
}
