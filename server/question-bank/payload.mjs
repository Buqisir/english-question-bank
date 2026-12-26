// 整理请求和模型返回里各字段的小函数。

export function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required`)
  }

  return value.trim()
}

export function optionalString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function requiredEnum(value, allowed, label) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`${label} is invalid`)
  }

  return value
}

export function nullableIntegerInRange(value, min, max, label) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${label} is invalid`)
  }
  return number
}

export function mapAiDifficultyScoreToFive(value) {
  const score = nullableIntegerInRange(value, 1, 10, 'AI difficulty score')
  if (score === null) return null
  if (score <= 2) return 1
  if (score <= 3) return 2
  if (score <= 6) return 3
  if (score <= 8) return 4
  return 5
}

export function normalizeAiDifficultyScore(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1 || number > 10) return null
  return number
}

function normalizeDraftText(text) {
  return String(text || '')
    .replace(/\\n/g, '\n')
    .replace(/\r\n?/g, '\n')
    .replace(/<\/?w:[^>]*>/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t]+/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function cleanDraftText(text) {
  return normalizeDraftText(text).replace(/[^\S\u3000]+\n/g, '\n').replace(/\n[^\S\u3000]+/g, '\n').trim()
}

export function normalizeAnswerValue(value) {
  return cleanDraftText(value)
    .replace(/^[：:，,。．.\s]+/, '')
    .replace(/[。．.\s]+$/, '')
    .trim()
}

export function clamp01(value) {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}
