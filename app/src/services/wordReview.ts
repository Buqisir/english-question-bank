import { requestJson } from './httpClient.ts'
import { randomId } from './randomId.ts'
import { flushStudyOutbox, pendingRecords, record } from './studyOutbox.ts'

// 单词复习接口（server/word-review）。作答进学习记录待发箱（studyOutbox.ts），断网也能做完今天的卡。

export type IntervalLabel = { unit: 'minute' | 'hour' | 'day'; value: number }

export type WordReviewCard = {
  id: string
  kind: 'recognize' | 'cloze' | 'dictation'
  headword: string
  ipa: string | null
  sentence: string
  target: { start: number; end: number }
  source: { label: string; kind: string; anchor: { paperId?: string; groupId?: string } & Record<string, unknown> }
  /** 词性，写法和词条页一样（n.、v.、短语）；早先存的释义没有。 */
  pos: string | null
  glosses: Record<string, string>
  isNew: boolean
  next: { again: IntervalLabel; good: IntervalLabel }
  /** 这一轮里「忘了」以后再出时，两个键上的间隔。 */
  nextAfterAgain?: { again: IntervalLabel; good: IntervalLabel }
}

export type WordReviewSummary = {
  today: number
  due: number
  newToday: number
  mastery: { fresh: number; learning: number; known: number }
  total: number
  reviewedToday: number
}

function timeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    return ''
  }
}

/** 今天要复习的卡。上次没传上的先补发；还没传上的卡最后答的是「记得」就不再出；「忘了」的照样出。 */
export async function fetchWordReviewQueue(userId: string) {
  await flushStudyOutbox(userId)
  // 读之前和读之后都看一眼：读的这会儿刚传上的，服务器排这份队列时可能还没有。
  const answered = pendingRecords(userId)
  const result = await requestJson<{ asOf: string; cards: WordReviewCard[] }>(`/api/word-review/queue?tz=${encodeURIComponent(timeZone())}`)
  const lastRating = new Map([...answered, ...pendingRecords(userId)].flatMap((item) => item.kind === 'review' ? [[item.cardId, item.rating] as const] : []))
  return { ...result, cards: result.cards.filter((card) => lastRating.get(card.id) !== 'good') }
}

export function fetchWordReviewSummary() {
  return requestJson<WordReviewSummary>(`/api/word-review/summary?tz=${encodeURIComponent(timeZone())}`)
}

/** 答一张卡（单词复习和今日听力的听写卡同一个接口、同一个排程）。不等结果。 */
export function answerReviewCard(userId: string | null | undefined, answer: { cardId: string; rating: 'again' | 'good'; durationMs?: number }) {
  if (!userId) return
  const clientMutationId = randomId()
  record(userId, 'review', clientMutationId, { clientMutationId, reviewedAt: new Date().toISOString(), ...answer })
}
