import { apiFetchKeepingNetworkErrors, requestJson } from './httpClient.ts'
import { randomId } from './randomId.ts'
import { REQUEST_TIMEOUT_MS, takeBackReview, flushStudyOutbox, OPEN_MODE_USER, pendingRecords, record, type ReviewAnswerMode, type ReviewRating } from './studyOutbox.ts'

// 单词复习接口（server/word-review）。作答进学习记录待发箱（studyOutbox.ts），断网也能做完今天的卡。

export type StudyPicture = { src: string; width: number | null; height: number | null; alt: string; en: string | null; zh: string | null; highlight: string | null; /** 目标词在 en 里的位置，标整个词。 */ target: { start: number; end: number } | null }
export type StudyExample = { en: string; zh: string | null; target: { start: number; end: number }; from: { label: string; anchor: Record<string, unknown> | null } | null }
export type StudyChoice = { text: string; right: boolean; fromHeadword: string | null }

/** 背词的一张卡。接口说明在 Linear BUB-698；字段名以服务端 server/word-review/session.mjs 为准。 */
export type StudyCard = {
  /** 课程新词还没有卡，是 null；作答时带 senseKey。 */
  cardId: string | null
  senseKey: string
  source: 'notebook' | 'course'
  headword: string
  pos: string | null
  ipa: { uk: string | null; us: string | null }
  audio: { uk: string | null; us: string | null } | null
  gloss: string
  glossFull: string
  ask: 'choice' | 'self'
  choices: StudyChoice[] | null
  image: StudyPicture | null
  altImage: StudyPicture | null
  example: StudyExample | null
  nextIfGood: string
  leech: boolean
}

export type StudyPrefs = {
  dailyMinutes: 8 | 12 | 20
  checkMode: 'auto' | 'choice' | 'self'
  accent: 'uk' | 'us'
  books: string[]
  autoFromNotebook: boolean
}

type Progress = { learned: number; known: number; total: number }

export type StudySession = {
  asOf: string
  /** back：停了几天或到期太多，今天不给新词。 */
  mode: 'normal' | 'back'
  prefs: StudyPrefs
  estimateMinutes: number
  doneToday: { reviewed: number; learned: number }
  reviews: StudyCard[]
  newWords: StudyCard[]
  /** 刚答完、还没按这些作答重算时是 null（本页置的，服务器总给）。 */
  tomorrow: { count: number; minutes: number } | null
  bookProgress: Progress
  notebookProgress: Progress
}

export type WordReviewSummary = {
  today: number
  due: number
  newToday: number
  mastery: { fresh: number; learning: number; known: number }
  total: number
  reviewedToday: number
  /** 背过没有：答过任何一次单词。 */
  started: boolean
  /** 背词页今天给几个，和 session 同一套算法；today、due、newToday 是旧算法，对不上。done：今天已经背了几个；bookWords：选了的词书一共几个词；firstWord：没背过的学生，词书第一个词。 */
  plan: { reviews: number; newWords: number; minutes: number; done: number; bookWords: number; firstWord: string | null }
}

function timeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch {
    return ''
  }
}

/** 认一张卡：有卡号的比卡号，课程新词比词义。 */
export const studyCardKey = (card: { cardId: string | null; senseKey: string | null }) => card.cardId ?? card.senseKey ?? ''

/** 取今天的一份。上次没传上的先补发；还没传上的，最后答对的不再出，答错的照样出。more：再学一组新词。 */
export async function fetchStudySession(userId: string, { more = false } = {}): Promise<StudySession> {
  await flushStudyOutbox(userId)
  // 读之前和读之后都看一眼：读的这会儿刚传上的，服务器排这一份时可能还没有。
  const answered = pendingRecords(userId)
  const session = await requestJson<StudySession>(`/api/word-review/session?tz=${encodeURIComponent(timeZone())}${more ? '&more=1' : ''}`)
  const last = new Map<string, ReviewRating>()
  for (const item of [...answered, ...pendingRecords(userId)]) {
    if (item.kind !== 'review') continue
    for (const key of [item.cardId, item.senseKey]) if (key) last.set(key, item.rating)
  }
  const waiting = (card: StudyCard) => (last.get(card.cardId ?? '') ?? last.get(card.senseKey) ?? 'again') === 'again'
  return { ...session, reviews: session.reviews.filter(waiting), newWords: session.newWords.filter(waiting) }
}

/** 改背词设置：只带要改的，返回改完的整份。 */
export function saveStudyPrefs(changes: Partial<StudyPrefs>) {
  return requestJson<StudyPrefs>('/api/word-review/prefs', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes),
  })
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
