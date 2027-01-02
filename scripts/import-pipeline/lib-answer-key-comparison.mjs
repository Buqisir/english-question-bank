const normalize = value => String(value ?? '').replace(/（/gu, '(').replace(/）/gu, ')').replace(/／/gu, '/')
  .replace(/’/gu, "'").replace(/\s+/gu, ' ').trim().toLowerCase()

// Recognize Chinese separators only when the entire value consists of English
// alternatives; leave every other value to the existing literal/slash rules.
function normalizeChineseAlternatives(value) {
  if (!value.includes('或')) return value
  const parts = value.split(/或者?|\//u).map(part => part.trim())
  const englishPhrase = /^[a-z]+(?:['-][a-z]+)*(?: [a-z]+(?:['-][a-z]+)*)*(?:\([a-z]+\)[a-z]*)?$/u
  if (!parts.every(part => englishPhrase.test(part))) return value
  return parts.join('/')
}

function acceptedAnswers(value) {
  const parts = normalizeChineseAlternatives(normalize(value)).split('/').map(part => part.trim())
  if (parts.length > 1 && parts.some(part => !part)) return null
  return new Set(parts.flatMap(part => {
    // wealth(y) at the end, or an optional spelling letter inside one word: model(l)ing.
    const optional = /^(.*[a-z])\(([a-z]+)\)([a-z]*)$/u.exec(part)
    return optional ? [optional[1] + optional[3], optional[1] + optional[2] + optional[3]] : [part]
  }))
}

export function answerKeyValuesMatch(transcribed, answerKey) {
  const left = acceptedAnswers(transcribed)
  const right = acceptedAnswers(answerKey)
  return Boolean(left && right && left.size === right.size && [...left].every(part => right.has(part)))
}

// One given answer against a key that may list several acceptable ones.
export function answerKeyAccepts(answerKey, answer) {
  return Boolean(acceptedAnswers(answerKey)?.has(normalize(answer)))
}

export function comparePageAnswers(materialization, flags) {
  const transcriptions = new Map()
  const conflicts = []
  for (const { name, pages, answers } of flags) {
    for (const [key, value] of Object.entries(answers || {})) {
      const current = { value, name, pages }
      const first = transcriptions.get(key)
      if (!first) transcriptions.set(key, current)
      else if (!answerKeyValuesMatch(first.value, value)) conflicts.push({ key, first, current })
    }
  }
  const expected = [...(materialization.listening?.answers || []), ...(materialization.answers || [])]
  const legacy = materialization.profileId === 'national-legacy'
  const keys = new Set()
  const entries = expected.map(answer => {
    const key = legacy ? answer.questionId ?? `listening:${answer.canonicalNumber}` : String(answer.canonicalNumber)
    keys.add(key)
    return {
      ...(legacy ? { questionId: key } : {}),
      number: answer.canonicalNumber,
      answerKey: answer.value,
      transcribed: transcriptions.get(key)?.value ?? null,
    }
  })
  const missing = entries.filter(entry => entry.transcribed === null).map(entry => entry.questionId ?? entry.number)
  const mismatches = entries.filter(entry => entry.transcribed !== null
    && !answerKeyValuesMatch(entry.transcribed, entry.answerKey))
  const omitted = [...transcriptions.keys()].filter(key => !keys.has(key))
  return { compared: entries.length, conflicts, missing, mismatches, omitted, entries }
}
