/**
 * 背几份、复习一份（BUB-797，Owner 2026-12-31）：背几份由老师给每个学生选，复习那份默认只重背这一轮的错词，想多背再补快忘的。
 * 只从已有的词组和检测记录算，不存新状态。按发过几次算，不按日历，学生缺课就顺延。
 */
import { STUBBORN_PER_DAY, isOncePlan, onceWords, planNewWords, type PlanChoice } from './weekPlan.ts'

export const REVIEW_EVERY_MAX = 10
export const REVIEW_EVERY_OPTIONS = [
  { value: '0', label: '不专门复习' },
  ...Array.from({ length: REVIEW_EVERY_MAX }, (_, index) => ({ value: String(index + 1), label: `背 ${index + 1} 份，复习 1 份` })),
]

/** 复习那份靠名字认，换一台设备也认得；改掉开头这三个字就当普通词组。 */
export const REVIEW_TITLE = '复习周'
export const reviewSetTitle = (count: number) => `${REVIEW_TITLE} · ${count}词`
export const isReviewSet = (set: { title: string }) => set.title.startsWith(REVIEW_TITLE)

type CycleSet = { title: string; createdAt: string; entries: ReadonlyArray<{ id: string }> }

export const localDay = (time: string | Date) => {
  const date = new Date(time)
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

/** 上次复习以后发过的词组；没复习过就从 since 那天起取最近 every 次。同一天收的几组算一份。 */
function cycleSets<T extends CycleSet>(sets: readonly T[], every: number, since: string) {
  const lastReview = sets.filter(isReviewSet).reduce((latest, { createdAt }) => createdAt > latest ? createdAt : latest, '')
  const learned = sets.filter((set) => !isReviewSet(set) && set.createdAt > lastReview && (lastReview || localDay(set.createdAt) >= since))
  const days = [...new Set(learned.map(({ createdAt }) => localDay(createdAt)))].sort()
  if (lastReview) return { days, learned }
  const recent = days.slice(-every)
  return { days: recent, learned: learned.filter(({ createdAt }) => recent.includes(localDay(createdAt))) }
}

/** 最近词组一次只读到这么多；这一轮已经占满就数不全了，直接算到了复习的时候。 */
const RECENT_SETS = 20

/** 这一轮背了几份、这次该不该复习。今天已经发过词的，下次来再说。 */
export function reviewCycle<T extends CycleSet>(sets: readonly T[], every: number, today: string, since = '') {
  const { days, learned } = cycleSets(sets, every, since)
  const reached = days.length >= every || learned.length >= RECENT_SETS
  return { done: days.length, sets: learned, first: !sets.some(isReviewSet), reached, due: reached && days.at(-1)! < today }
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
export function pickReviewWords<T extends ReviewWord>({ words, sets, first = false, wrongIds, choice }: {
  words: readonly T[]
  sets: readonly CycleSet[]
  /** 这个学生还没复习过：这几份期间查错的旧词也一起带上，不然换成这种背法时它们就没人管了。 */
  first?: boolean
  wrongIds: readonly string[]
  choice: PlanChoice
}) {
  const inCycle = new Set(sets.flatMap(({ entries }) => entries.map(({ id }) => id)))
  const start = sets.map(({ createdAt }) => localDay(createdAt)).sort()[0] ?? ''
  const stillWrong = new Set(wrongIds)
  const pool = words.filter(({ id, lastCheckedDate, lastForgottenDate }) => inCycle.has(id)
    || (first && lastCheckedDate !== null && lastCheckedDate >= start && (stillWrong.has(id) || lastForgottenDate === lastCheckedDate)))
  const byRisk = (left: T, right: T) => (left.recallProbability ?? 0) - (right.recallProbability ?? 0)
  const wrong = pool.filter(({ id }) => stillWrong.has(id)).sort(byRisk)
  const firstGiven = new Map<string, string>()
  for (const { createdAt, entries } of sets) for (const { id } of entries) if (localDay(createdAt) < (firstGiven.get(id) ?? '9')) firstGiven.set(id, localDay(createdAt))
  // 发词那天先查的是上一轮的，错了不算这一轮；发下去以后查错的才算。
  const slipped = pool.filter(({ id, lastForgottenDate }) => !stillWrong.has(id) && lastForgottenDate !== null
    && (firstGiven.has(id) ? lastForgottenDate > firstGiven.get(id)! : lastForgottenDate >= start)).sort(byRisk)
  const missed = [...wrong, ...slipped]
  const taken = new Set(missed.map(({ id }) => id))
  const rest = pool.filter(({ id }) => !taken.has(id))
  const givenOn = new Map<string, string>()
  for (const { createdAt, entries } of sets) for (const { id } of entries) if (localDay(createdAt) > (givenOn.get(id) ?? '')) givenOn.set(id, localDay(createdAt))
  const unchecked = rest.filter(({ id, lastCheckedDate }) => !lastCheckedDate || lastCheckedDate <= (givenOn.get(id) ?? ''))
  const fading = rest.filter((word) => !unchecked.includes(word)).sort(byRisk)
  const usual = usualCount(choice)
  const ordered = [...missed, ...unchecked, ...fading]
  return { ordered, missed: missed.length, unchecked: unchecked.length, suggested: missed.length || Math.min(ordered.length, usual) }
}

type StubbornWord = {
  id: string
  sourceSetIds: readonly string[]
  lastCheckedDate: string | null
  lastForgottenDate: string | null
  meaningStatus: string
}

/** 平时一份是几个：整份背就是那个数，分到每天就是几天加起来。 */
const usualCount = (choice: PlanChoice) => isOncePlan(choice) ? onceWords(choice) : planNewWords(choice, 0).total

/** 一份里最多另外带几个顽固生词：分到每天的，每个新背日两个；整份背一周的，五个词带一个。都不占新词。 */
export const stubbornLimit = (choice: PlanChoice, carriedToday = 0) => Math.max(0, (isOncePlan(choice)
  ? Math.floor(onceWords(choice) / 5)
  : planNewWords(choice, 0).newDays * STUBBORN_PER_DAY) - carriedToday)

/** 词组里另外带的顽固生词：以前的复习份里有过的。复习份自己不算。 */
export function stubbornInSet(set: CycleSet, reviews: readonly CycleSet[]) {
  if (isReviewSet(set)) return new Set<string>()
  const reviewed = new Set(reviews.filter((review) => isReviewSet(review) && review.createdAt < set.createdAt).flatMap(({ entries }) => entries.map(({ id }) => id)))
  return new Set(set.entries.map(({ id }) => id).filter((id) => reviewed.has(id)))
}

/**
 * 顽固生词：复习份背完再查还错的（Owner 2026-12-31：一个周期内没背下来的就是顽固生词）。
 * 下一轮每份另外带几个（stubbornLimit）；上一份刚放过的隔一份再来。之后隔天连对两次（improved）就不算了。
 * ready 按最久没查的排；同一天收几组算一份，今天已经带了 carriedToday 个，用的时候从 stubbornLimit 里扣掉。
 */
export function pickStubbornWords<T extends StubbornWord>({ words, reviews, sets, wrongIds, today }: {
  words: readonly T[]
  reviews: ReadonlyArray<{ id: string; createdAt: string }>
  sets: readonly CycleSet[]
  wrongIds: readonly string[]
  today: string
}) {
  const reviewDays = new Map(reviews.map(({ id, createdAt }) => [id, localDay(createdAt)]))
  const wrong = new Set(wrongIds)
  const all = words.filter(({ id, sourceSetIds, lastCheckedDate, lastForgottenDate, meaningStatus }) => sourceSetIds.some((setId) => {
    const day = reviewDays.get(setId)
    if (!day) return false
    return (meaningStatus !== 'improved' && (lastForgottenDate ?? '') > day) || (wrong.has(id) && (lastCheckedDate ?? '') > day)
  }))
  const lastDay = sets.map(({ createdAt }) => localDay(createdAt)).filter((day) => day < today).sort().at(-1)
  const givenOn = (day?: string) => new Set(sets.filter((set) => !isReviewSet(set) && localDay(set.createdAt) === day).flatMap(({ entries }) => entries.map(({ id }) => id)))
  const justGiven = givenOn(lastDay)
  const givenToday = givenOn(today)
  const ready = all.filter(({ id }) => !justGiven.has(id) && !givenToday.has(id))
    .sort((left, right) => (left.lastCheckedDate ?? '').localeCompare(right.lastCheckedDate ?? ''))
  return { all, ready, carriedToday: all.filter(({ id }) => givenToday.has(id)).length }
}
