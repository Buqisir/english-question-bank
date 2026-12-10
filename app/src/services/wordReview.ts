import { requestJson } from './httpClient.ts'

// 单词复习接口（server/word-review）。作答先进本地待传队列，再批量上传，断网也能做完今天的卡。

export type IntervalLabel = { unit: 'minute' | 'hour' | 'day'; value: number }

export type WordReviewCard = {
  id: string
  kind: 'recognize' | 'cloze' | 'dictation'
  headword: string
  ipa: string | null
  sentence: string
  target: { start: number; end: number }
  source: { label: string; kind: string; anchor: { paperId?: string; groupId?: string } & Record<string, unknown> }
  glosses: Record<string, string>
  isNew: boolean
  next: { again: IntervalLabel; good: IntervalLabel }
}

export type WordReviewSummary = {
  today: number
  due: number
  newToday: number
  mastery: { fresh: number; learning: number; known: number }
  total: number
  reviewedToday: number
}

export type WordReviewAnswer = {
  clientMutationId: string
  cardId: string
  rating: 'again' | 'good'
  reviewedAt: string
  durationMs?: number
}

function timeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    return ''
  }
}

export function fetchWordReviewQueue() {
  return requestJson<{ asOf: string; cards: WordReviewCard[] }>(`/api/word-review/queue?tz=${encodeURIComponent(timeZone())}`)
}

export function fetchWordReviewSummary() {
  return requestJson<WordReviewSummary>(`/api/word-review/summary?tz=${encodeURIComponent(timeZone())}`)
}

// 待传队列按账号分开：同一台设备换账号，上一个人的作答留在他自己的队列里，不会传到新账号下。
export function wordReviewOutboxKey(userId: string) {
  return `eqb-word-review-outbox:${userId}`
}

function readOutbox(userId: string): WordReviewAnswer[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(wordReviewOutboxKey(userId)) || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeOutbox(userId: string, answers: WordReviewAnswer[]) {
  try {
    if (answers.length) localStorage.setItem(wordReviewOutboxKey(userId), JSON.stringify(answers.slice(-500)))
    else localStorage.removeItem(wordReviewOutboxKey(userId))
  } catch {
    // 存不进本地（隐私模式）也照常上传，只是断网时会丢。
  }
}

export function queueWordReviewAnswer(userId: string, answer: WordReviewAnswer) {
  writeOutbox(userId, [...readOutbox(userId), answer])
}

const flushing = new Map<string, Promise<number>>()

/** 把待传的作答批量交给服务器；返回还没传上的条数。服务器按 clientMutationId 防重，重传无害。 */
export function flushWordReviewAnswers(userId: string): Promise<number> {
  const running = flushing.get(userId)
  if (running) return running
  const job = (async () => {
    const pending = readOutbox(userId)
    if (pending.length === 0) return 0
    const batch = pending.slice(0, 200)
    try {
      await requestJson('/api/word-review/answers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers: batch }),
      })
      const sent = new Set(batch.map((answer) => answer.clientMutationId))
      const rest = readOutbox(userId).filter((answer) => !sent.has(answer.clientMutationId))
      writeOutbox(userId, rest)
      return rest.length
    } catch {
      return readOutbox(userId).length
    }
  })().finally(() => { flushing.delete(userId) })
  flushing.set(userId, job)
  return job
}
