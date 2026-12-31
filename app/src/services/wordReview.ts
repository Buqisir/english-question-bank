import { apiFetchKeepingNetworkErrors, requestJson } from './httpClient.ts'
import { randomId } from './randomId.ts'
import { REQUEST_TIMEOUT_MS, takeBackReview, flushStudyOutbox, OPEN_MODE_USER, pendingRecords, record, type ReviewAnswerMode, type ReviewRating } from './studyOutbox.ts'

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
  /** 背词页今天给几个，和 session 同一套算法；today、due、newToday 是旧算法，对不上。done：今天已经背了几个。 */
  plan: { reviews: number; newWords: number; minutes: number; done: number }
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
  return { ...result, cards: result.cards.filter((card) => (lastRating.get(card.id) ?? 'again') === 'again') }
}

export function fetchWordReviewSummary() {
  return requestJson<WordReviewSummary>(`/api/word-review/summary?tz=${encodeURIComponent(timeZone())}`)
}

/**
 * 答一张卡（单词复习和今日听力的听写卡同一个接口、同一个排程）。不等结果。
 * 词书的新词还没有卡：cardId 给 null，带上 senseKey。返回这次作答的编号，撤销时用；没登录返回 null。
 */
export function answerReviewCard(userId: string | null | undefined, answer: {
  cardId: string | null; senseKey?: string; rating: ReviewRating; answerMode?: ReviewAnswerMode; durationMs?: number
}) {
  if (!userId) return null
  const clientMutationId = randomId()
  record(userId, 'review', clientMutationId, { clientMutationId, reviewedAt: new Date().toISOString(), ...answer })
  return clientMutationId
}

/**
 * 撤销最近一次作答。没送出去过的从本机拿掉；送出去过的请服务器撤。
 * missing：哪边都没有，或已经撤过。refused：后面又答过别的，或那次没留下作答前的样子。failed：断网或服务器出错，没撤成，可以再点。
 */
export function undoReviewAnswer(userId: string, clientMutationId: string): Promise<'undone' | 'missing' | 'refused' | 'failed'> {
  return takeBackReview(userId, clientMutationId, () => undoOnServer(userId, clientMutationId))
}

async function undoOnServer(userId: string, clientMutationId: string) {
  // 撤销时待发箱停着等它，不能一直没有结果。
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await apiFetchKeepingNetworkErrors('/api/word-review/undo', {
      method: 'POST', cache: 'no-store', signal: controller.signal, body: JSON.stringify({ clientMutationId }),
      headers: { 'Content-Type': 'application/json', ...(userId === OPEN_MODE_USER ? {} : { 'x-eqb-owner': userId }) },
    })
    const result = await response.json().catch(() => null) as { status?: string; code?: string } | null
    if (response.ok && (result?.status === 'undone' || result?.status === 'missing')) return result.status
    return result?.code?.startsWith('WORD_REVIEW_UNDO_') ? 'refused' as const : 'failed' as const
  } catch {
    return 'failed' as const
  } finally {
    clearTimeout(timer)
  }
}
