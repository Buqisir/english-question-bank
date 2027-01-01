/**
 * 背几份、复习一份（BUB-797，Owner 2026-12-31）：背几份由老师给每个学生选，复习那份默认只重背这一轮的错词，想多背再补快忘的。
 * 只从已有的词组和检测记录算，不存新状态。按发过几次算，不按日历，学生缺课就顺延。
 */
import { isOncePlan, onceWords, planNewWords, type PlanChoice } from './weekPlan.ts'

export const REVIEW_EVERY_MAX = 10
export const REVIEW_EVERY_OPTIONS = [
  { value: '0', label: '不专门复习' },
  ...Array.from({ length: REVIEW_EVERY_MAX }, (_, index) => ({ value: String(index + 1), label: `背 ${index + 1} 份，复习 1 份` })),
]

/** 复习那份靠名字认，换一台设备也认得；改掉开头这三个字就当普通词组。 */
const REVIEW_TITLE = '复习周'
export const reviewSetTitle = (count: number) => `${REVIEW_TITLE} · ${count}词`
export const isReviewSet = (set: { title: string }) => set.title.startsWith(REVIEW_TITLE)

type CycleSet = { title: string; createdAt: string; entries: ReadonlyArray<{ id: string }> }

export const localDay = (time: string | Date) => {
  const date = new Date(time)
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

/** 复习份前面那一轮发过的词组；没复习过就取最近 every 次。同一天收的几组算一份。before 是复习份自己的时间。 */
function cycleSets<T extends CycleSet>(sets: readonly T[], every: number, before = '\uffff') {
  const earlier = sets.filter(({ createdAt }) => createdAt < before)
  const lastReview = earlier.filter(isReviewSet).reduce((latest, { createdAt }) => createdAt > latest ? createdAt : latest, '')
  const learned = earlier.filter((set) => !isReviewSet(set) && set.createdAt > lastReview)
  const days = [...new Set(learned.map(({ createdAt }) => localDay(createdAt)))].sort()
  if (lastReview) return { days, learned }
  const recent = days.slice(-every)
  return { days: recent, learned: learned.filter(({ createdAt }) => recent.includes(localDay(createdAt))) }
}

/** 这一轮背了几份、这次该不该复习。今天已经发过词的，下次来再说。 */
export function reviewCycle<T extends CycleSet>(sets: readonly T[], every: number, today: string) {
  const { days, learned } = cycleSets(sets, every)
  const reached = days.length >= every
  return { done: days.length, sets: learned, reached, due: reached && days.at(-1)! < today }
}

type ReviewWord = {
  id: string
  lastCheckedDate: string | null
  lastForgottenDate: string | null
  recallProbability: number | null
}

/**
 * 复习份放哪些：默认就是这一轮里错过的（上次还错着的在最前）；老师把个数调大，再补没查过的和最快忘的。
 * 一个都没错过时，按平时一份的量给快忘的。发下去以后还没查过的算 unchecked：先查完，才知道哪些是错词。
 */
export function pickReviewWords<T extends ReviewWord>({ words, sets, wrongIds, choice }: {
  words: readonly T[]
  sets: readonly CycleSet[]
  wrongIds: readonly string[]
  choice: PlanChoice
}) {
  const inCycle = new Set(sets.flatMap(({ entries }) => entries.map(({ id }) => id)))
  const start = sets.map(({ createdAt }) => localDay(createdAt)).sort()[0] ?? ''
  const stillWrong = new Set(wrongIds)
  // 上一轮留下来、到现在还错着的，也跟着复习。
  const pool = words.filter(({ id }) => inCycle.has(id) || stillWrong.has(id))
  const byRisk = (left: T, right: T) => (left.recallProbability ?? 0) - (right.recallProbability ?? 0)
  const wrong = pool.filter(({ id }) => stillWrong.has(id)).sort(byRisk)
  const slipped = pool.filter(({ id, lastForgottenDate }) => !stillWrong.has(id) && lastForgottenDate !== null && lastForgottenDate >= start).sort(byRisk)
  const missed = [...wrong, ...slipped]
  const taken = new Set(missed.map(({ id }) => id))
  const rest = pool.filter(({ id }) => !taken.has(id))
  const givenOn = new Map<string, string>()
  for (const { createdAt, entries } of sets) for (const { id } of entries) if (localDay(createdAt) > (givenOn.get(id) ?? '')) givenOn.set(id, localDay(createdAt))
  const unchecked = rest.filter(({ id, lastCheckedDate }) => !lastCheckedDate || lastCheckedDate <= (givenOn.get(id) ?? ''))
  const fading = rest.filter((word) => !unchecked.includes(word)).sort(byRisk)
  const usual = isOncePlan(choice) ? onceWords(choice) : planNewWords(choice, 0).total
  const ordered = [...missed, ...unchecked, ...fading]
  return { ordered, missed: missed.length, unchecked: unchecked.length, suggested: missed.length || Math.min(ordered.length, usual) }
}

/** 复习份之后那次课，这一轮没重背的也要查一遍；查过的不重来。 */
export function restOfCycle<T extends { id: string; lastRecallDate: string | null }>(words: readonly T[], sets: readonly CycleSet[], every: number, today: string) {
  const latest = sets.filter(({ createdAt }) => localDay(createdAt) < today)
    .reduce<CycleSet | null>((newest, set) => !newest || set.createdAt > newest.createdAt ? set : newest, null)
  if (!latest || !isReviewSet(latest)) return []
  const reviewed = new Set(latest.entries.map(({ id }) => id))
  const inCycle = new Set(cycleSets(sets, Math.max(1, every), latest.createdAt).learned.flatMap(({ entries }) => entries.map(({ id }) => id)))
  const since = localDay(latest.createdAt)
  return words.filter(({ id, lastRecallDate }) => inCycle.has(id) && !reviewed.has(id) && (!lastRecallDate || lastRecallDate <= since))
}
