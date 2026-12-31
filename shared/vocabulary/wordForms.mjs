const PHRASE_PARTICLE = /^(?:to|for|at|on|of|with|from|up|down|out|in|off|over|after|before|into)$/iu

export function getOptionalVocabularySpellings(headword) {
  const match = /^(\p{L}+)(\s*)\((\s*)([a-z]+)\s*\)\s*(\p{L}*)$/iu.exec(headword.trim())
  if (!match || /^(?:sb|sth)$/u.test(match[4])) return null // turn (sth) into 的 sth 是占位，不是可省的字母
  const [, before, gap, padding, optional, after] = match
  if (gap && !padding && !after) return null
  return [before + after, before + optional + after]
}

export function getVocabularyHeadwordForms(headword) {
  const optional = getOptionalVocabularySpellings(headword)
  if (optional) return optional
  // 「go with sb/sth」「the more …, the more …」是一个短语，不是两个词形
  if (/\b(?:sb|sth)\/|…/u.test(headword.replace(/\([^)]*\)/gu, ''))) return [headword.replace(/\s*\([^)]*\)/gu, '').trim()]

  const forms = headword
    .replace(/\s*\(([^)]*)\)\s*/gu, (_, inner) => PHRASE_PARTICLE.test(inner.trim()) ? ` ${inner.trim()} ` : ' ')
    .split(/[/,;，；]/u)
    .map((form) => form.trim().replace(/\s*-\s*/gu, '-').replace(/(?<=\.)\s+(?=\p{L}\.)/gu, '').replace(/\s+/gu, ' '))
    .filter(Boolean)
  return forms.length ? forms : [headword]
}

export function getVocabularyDictationAnswer(headword, mode, firstSpelling) {
  if (mode === 'syllables' && !/[(,;，；]/u.test(headword)) return headword
  const forms = getVocabularyHeadwordForms(headword)
  if (firstSpelling) {
    const spelling = firstSpelling.replace(/\s*\([^)]*\)\s*$/u, '').trim()
    const directForm = forms.find((form) => form.toLowerCase() === spelling.toLowerCase())
    if (directForm) return spelling
    // The guide also uses hyphens and middle dots as syllable separators.
    const joined = spelling.replace(/[-·]/gu, '').toLowerCase()
    const joinedForm = forms.find((form) => form.replace(/-/gu, '').toLowerCase() === joined)
    if (joinedForm) return joinedForm
  }
  return forms[0]
}
