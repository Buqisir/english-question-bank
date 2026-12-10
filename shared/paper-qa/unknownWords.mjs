// Misread words in English text (2026-12-10, 獭獭词典第二档「导题质检反哺」). OCR usually
// misreads one letter: "needz", "beacuse", "rnore". Pure: the caller supplies both word tests.
//
//   W3.unknown-word: a lowercase letter-only word of 4+ letters that the full dictionary does not
//      know, within one edit (substitute, insert, delete, swap two neighbours) of a common form.
//      A reminder only (level candidate), never a Stop.
//
// The caller must pass a full dictionary (the base Open Dictionary SQLite, about 1M forms). With
// only the ~10k site words the check flags real words such as "ranger" and "users" (650 hits in
// 34 gaokao papers), so without it the caller skips the check instead of running it weaker.

export const UNKNOWN_WORD_RULES_VERSION = 'unknown-word-rules-v1'

// Same-length candidates first: a misread letter keeps the length.
export function formIndex(forms) {
  const byLength = new Map()
  for (const raw of forms) {
    const form = String(raw).toLowerCase()
    if (!/^[a-z]+$/u.test(form)) continue
    if (!byLength.has(form.length)) byLength.set(form.length, new Set())
    byLength.get(form.length).add(form)
  }
  return byLength
}

/** Edit distance at most 1, counting a swap of two neighbouring letters as one edit. */
export function withinOneEdit(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)
}

function excerpt(text, index, length) {
  return text.slice(Math.max(0, index - 16), index + length + 16).replace(/\s+/gu, ' ')
}

/**
 * isKnown(word): the full dictionary, plus whatever the caller also trusts (words seen twice in
 * the paper). commonForms: formIndex() of the site dictionary's headwords and forms.
 */
export function checkUnknownWords(text, { isKnown, commonForms, maxSuggestions = 3 } = {}) {
  if (typeof isKnown !== 'function' || !commonForms) throw new Error('checkUnknownWords needs isKnown and commonForms')
  const value = String(text ?? '')
  const findings = []
  // Whole lowercase tokens only: capitalized words are names or sentence starts, and pieces of
  // hyphenated, apostrophe or digit tokens are left to other rules.
  for (const match of value.matchAll(/(?<![\p{L}\p{N}'’-])[a-z]{4,}(?![\p{L}\p{N}'’-])/gu)) {
    const word = match[0]
    if (isKnown(word)) continue
    const suggestions = []
    for (const length of [word.length, word.length - 1, word.length + 1]) {
      for (const form of commonForms.get(length) ?? []) if (withinOneEdit(word, form)) suggestions.push(form)
    }
    if (!suggestions.length) continue
    findings.push({ ruleId: 'W3.unknown-word', level: 'candidate', index: match.index, length: word.length,
      excerpt: excerpt(value, match.index, word.length), word, suggestions: suggestions.slice(0, maxSuggestions),
      message: `「${word}」词典里没有，疑为「${suggestions.slice(0, maxSuggestions).join('」或「')}」的识别错字` })
  }
  return findings
}
