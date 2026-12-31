export const PRACTICE_QUESTION_CORRECTIONS_FILE = 'practice-question-corrections-v1.json'

const digest = /^sha256:[a-f0-9]{64}$/u
const text = value => typeof value === 'string' && value.trim().length > 0
const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))

function reject(message) {
  throw Object.assign(new Error(`Practice question corrections: ${message}`), {
    code: 'PRACTICE_QUESTION_CORRECTIONS_INVALID', status: 409,
  })
}

export function validatePracticeQuestionCorrections(value, identity) {
  if (!exactKeys(value, ['schemaVersion', 'paperId', 'sourceDigest', 'candidateDigest', 'corrections'])
    || value.schemaVersion !== 'practice-question-corrections-v1'
    || value.paperId !== identity.paperId
    || typeof value.sourceDigest !== 'string' || !digest.test(value.sourceDigest)
    || typeof value.candidateDigest !== 'string' || !digest.test(value.candidateDigest)
    || (identity.sourceDigest !== undefined && value.sourceDigest !== identity.sourceDigest)
    || (identity.candidateDigest !== undefined && value.candidateDigest !== identity.candidateDigest)
    || !Array.isArray(value.corrections) || value.corrections.length === 0) reject('exact Candidate identity required')

  const seen = new Set()
  for (const item of value.corrections) {
    const option = item?.target === 'option'
    if (!exactKeys(item, ['questionId', 'target', 'expectedOriginalText', 'practiceText', 'reason',
      ...(option ? ['optionLabel'] : [])])
      || (!option && item.target !== 'stem') || (option && (typeof item.optionLabel !== 'string' || !/^[A-D]$/u.test(item.optionLabel)))
      || ![item.questionId, item.expectedOriginalText, item.practiceText, item.reason].every(text)
      || item.practiceText !== item.practiceText.trim() || /[\u0000-\u001f\u007f]/u.test(item.practiceText)
      || item.practiceText === item.expectedOriginalText) reject('invalid correction entry')
    const key = JSON.stringify([item.questionId, item.target, item.optionLabel])
    if (seen.has(key)) reject(`duplicate target ${key}`)
    seen.add(key)
  }
  return value
}

function unique(items, matches, target) {
  const found = items.filter(matches)
  if (found.length !== 1) reject(`target must resolve exactly once: ${target}`)
  return found[0]
}

export function projectPracticeMaterialization(original, declaration) {
  if (declaration === undefined) return original
  const effective = structuredClone(original)
  const questions = [
    ...effective.groups.filter(group => group.family === 'reading')
      .flatMap(group => group.questions.map(question => [question.questionId, question])),
    ...(effective.listening?.questions || []).map(question => [`question:listening:${question.canonicalNumber}`, question]),
  ]
  for (const item of declaration.corrections) {
    const [, question] = unique(questions, ([id]) => id === item.questionId, item.questionId)
    const isStem = item.target === 'stem'
    const target = isStem ? question : unique(question.options ?? [], option =>
      option.label === item.optionLabel, `${item.questionId}:${item.optionLabel}`)
    const field = isStem ? 'stem' : 'text'
    if (target[field] !== item.expectedOriginalText) reject(`original text differs: ${item.questionId}`)
    target[field] = item.practiceText
  }
  return effective
}

export function projectPracticeQuestionNodes(original, declaration) {
  if (declaration === undefined) return original
  const nodes = structuredClone(original)
  const questions = nodes.filter(node => ['reading', 'listening'].includes(node.familyContractId) && node.kind === 'group')
    .flatMap(group => group.questions.map(question => ({ group, question })))
  for (const item of declaration.corrections) {
    const { questionId, target, optionLabel, expectedOriginalText, practiceText } = item
    const { group, question } = unique(questions, entry => entry.question.questionId === questionId, questionId)
    if (question.figureLayout || question.stemFigures?.length) reject(`illustrated question: ${questionId}`)
    const replace = content => {
      const node = content?.[0]
      if (content?.length !== 1 || node?.kind !== 'text' || node.marks?.length
        || node.text !== expectedOriginalText) reject(`target must be original plain text: ${questionId}`)
      node.text = practiceText
    }
    if (target === 'stem') {
      replace(question.stem)
    } else {
      const optionId = `option:${questionId}:${optionLabel}`
      const matches = option => option.optionId === optionId && option.label === optionLabel
      const set = unique(group.choices.sets, set => set.questionId === questionId, questionId)
      replace(unique(question.options, matches, optionId).content)
      replace(unique(set.options, matches, optionId).content)
    }
  }
  return nodes
}
