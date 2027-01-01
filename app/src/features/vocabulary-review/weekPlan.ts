/**
 * 一组生词分到几天（BUB-793）。分几天、哪天复习由老师定（Owner 2026-12-30）；默认一周：
 * 周一、周二新背，周三把前两天的打乱合并；周四、周五新背，周六把这两天的打乱合并；周日总复习。
 * 只排词，不存库。打乱按 seed 定死：同一组词哪天再下载，顺序都一样，和已经发给学生的对得上。
 */
export type DayKind = 'new' | 'review'
export type PlanDay<T> = { index: number; kind: DayKind; total: boolean; entries: T[] }

export const PLAN_MAX_DAYS = 30
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

/** 每两天新背接一天复习，最后一天总是复习；7 天正好是 Owner 的一周排法。 */
export function defaultDayKinds(count: number): DayKind[] {
  return Array.from({ length: count }, (_, index) => {
    if (index === 0) return 'new'
    if (index === count - 1) return 'review'
    return index % 3 === 2 && count !== 4 ? 'review' : 'new'
  })
}

/** 由 seed 定的 0 到 1 之间的数列（mulberry32）。 */
function seededRandom(seed: string) {
  let state = 2166136261
  for (const char of seed) state = Math.imul(state ^ char.codePointAt(0)!, 16777619)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(values: readonly T[], seed: string): T[] {
  const random = seededRandom(seed)
  const result = [...values]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1))
    ;[result[index], result[other]] = [result[other], result[index]]
  }
  return result
}

/** 背新词那天最多带几个顽固生词（Owner 2026-12-31：每天只带一两个）。 */
export const STUBBORN_PER_DAY = 2

/**
 * 每个新背日 perDay 个；先排满前面的日子，词不够后面就空着；词多排成几轮。
 * 复习日收上次复习以后新背的词；最后一天，或者紧跟着又是复习日，就是到这天为止的总复习。
 * stubborn 是另外带的顽固生词，每个新背日最多两个，不占 perDay。
 */
export function planVocabularyDays<T>(entries: readonly T[], perDay: number, kinds: readonly DayKind[], seed: string, stubborn: readonly T[] = []): PlanDay<T>[][] {
  const newDays = kinds.filter((kind) => kind === 'new').length
  const rounds: PlanDay<T>[][] = []
  if (perDay * newDays <= 0) return rounds
  let taken = 0
  let carried = 0
  while (taken < entries.length || carried < stubborn.length) {
    const learned: T[] = []
    let reviewedTo = 0
    rounds.push(kinds.map((kind, index) => {
      if (kind === 'new') {
        const part = [...stubborn.slice(carried, carried + STUBBORN_PER_DAY), ...entries.slice(taken, taken + perDay)]
        carried += STUBBORN_PER_DAY
        taken += perDay
        learned.push(...part)
        return { index, kind, total: false, entries: part }
      }
      const total = index === kinds.length - 1 || kinds[index - 1] === 'review'
      const part = learned.slice(total ? 0 : reviewedTo)
      reviewedTo = learned.length
      return { index, kind, total, entries: shuffled(part, `${seed}:${rounds.length}:${index}`) }
    }))
  }
  return rounds
}

/** 这个计划一共要背几个；上次的错词先占名额，最多占一半（Owner 2026-12-30），剩下的才是要新过的。 */
export function planNewWords({ perDay, kinds }: PlanChoice, wrongCount: number) {
  const newDays = kinds.filter((kind) => kind === 'new').length
  const total = perDay * newDays
  const carried = Math.min(wrongCount, Math.floor(total / 2))
  return { newDays, total, carried, fresh: total - carried }
}

const DAY_MS = 86_400_000
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS
const localDate = (time: string) => {
  const date = new Date(time)
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())).toISOString().slice(0, 10)
}

/** 收词那天排好计划，到今天上课为止背了几个新背日（今天的还没背）。 */
function learnedDays({ kinds, startWeekday }: PlanChoice, setDate: string, today: string) {
  const collected = dayNumber(setDate)
  // 1970-01-01 是周四；一周以内按周几开始，更长的从第二天开始；只背一天就是当天回去背，明天来查。
  const wait = kinds.length === 1 ? 0 : kinds.length <= WEEKDAYS.length ? (((startWeekday - (collected + 3)) % 7) + 7) % 7 : 1
  const elapsed = Math.max(0, dayNumber(today) - collected - wait)
  const newIn = (days: readonly DayKind[]) => days.filter((kind) => kind === 'new').length
  const newDays = Math.floor(elapsed / kinds.length) * newIn(kinds) + newIn(kinds.slice(0, elapsed % kinds.length))
  return { newDays, dayName: elapsed > 0 ? planDayName((elapsed - 1) % kinds.length, kinds.length, startWeekday) : '' }
}

type CheckWord = { id: string; due: boolean; lastRecallDate: string | null; lastCheckedDate: string | null }
const REFRESH_WORDS = 10

/**
 * 今天上课该查哪些，不用勾词组（Owner 2026-12-30）：最近一组里背到今天的、上次错的、再加几个快忘的旧词。
 * 天天上课就只查昨天为止背过的，查过的不重来；wholeSet 是老师说整组都查，整份背一周的本来就整组查。
 */
export function pickTodayCheck<T extends CheckWord>({ words, sets, wrongIds, choice, today, wholeSet = isOncePlan(choice), stubbornIds = new Set() }: {
  words: readonly T[]
  sets: ReadonlyArray<{ createdAt: string; entries: ReadonlyArray<{ id: string }> }>
  wrongIds: readonly string[]
  choice: PlanChoice
  today: string
  wholeSet?: boolean
  /** 最近一组里另外带的顽固生词，不占每天的名额。 */
  stubbornIds?: ReadonlySet<string>
}) {
  const dated = sets.map((set) => ({ date: localDate(set.createdAt), entries: set.entries })).filter(({ date }) => date < today)
  const setDate = dated.reduce((latest, { date }) => (date > latest ? date : latest), '')
  const setIds = [...new Set(dated.filter(({ date }) => date === setDate).flatMap(({ entries }) => entries.map(({ id }) => id)))]
  const byId = new Map(words.map((word) => [word.id, word]))
  const total = isOncePlan(choice) ? onceWords(choice) : planNewWords(choice, 0).total
  const { newDays, dayName } = setDate ? learnedDays(choice, setDate, today) : { newDays: 0, dayName: '' }
  // 定了几份一复习的，错词等到复习份，没有占名额（BUB-797）。
  // 错词排在最前面，所以前几个名额不是这组的词；这组比计划少几个，就是给错词留了几个。
  const carriedSlots = choice.reviewEvery ? 0 : Math.max(0, Math.min(Math.floor(total / 2), total - setIds.length))
  // 收词以后还没在课上查过的才算。
  const pending = (ids: readonly string[]) => ids.flatMap((id) => {
    const word = byId.get(id)
    return word && (!word.lastRecallDate || word.lastRecallDate <= setDate) ? [word] : []
  })
  // 缺了课、但新词照发：上次课以后收的那几组都还没查，一起补上，别只看最近一组。
  // 今天已经查了几个不算「上次课」，不然补查到一半就结束，剩下的会不见。
  const lastClass = words.reduce((latest, { lastRecallDate }) => (lastRecallDate && lastRecallDate <= setDate && lastRecallDate > latest ? lastRecallDate : latest), '')
  const missed = lastClass ? pending([...new Set(dated.filter(({ date }) => date >= lastClass && date < setDate).flatMap(({ entries }) => entries.map(({ id }) => id)))]
    .filter((id) => !setIds.includes(id))) : []
  const whole = pending(setIds)
  const setStubborn = setIds.filter((id) => stubbornIds.has(id))
  const learned = wholeSet ? whole : pending([
    ...setStubborn.slice(0, newDays * STUBBORN_PER_DAY),
    ...setIds.filter((id) => !stubbornIds.has(id)).slice(0, Math.max(0, newDays * choice.perDay - carriedSlots)),
  ])
  const taken = new Set([...missed, ...learned].map(({ id }) => id))
  const take = (candidates: readonly T[], limit: number) => {
    const picked = candidates.filter((word) => !taken.has(word.id) && word.lastRecallDate !== today).slice(0, limit)
    for (const { id } of picked) taken.add(id)
    return picked
  }
  // 定了几份一复习的，平时只查上一份；错词等复习份，再错的进顽固生词（Owner 2026-12-31）。
  if (choice.reviewEvery) return { missed, learned, wrong: [], fading: [], dayName, wholeCount: whole.length }
  const wrong = take(wrongIds.flatMap((id) => byId.get(id) ?? []), Math.floor(total / 2))
  const inSet = new Set(setIds)
  const wrongLeft = new Set(wrongIds) // 错词最多占一半，多出来的留到下次，不从快忘的里再混进来
  const fading = take(words.filter((word) => word.due && !inSet.has(word.id) && !wrongLeft.has(word.id)), REFRESH_WORDS)
  return { missed, learned, wrong, fading, dayName, wholeCount: whole.length }
}

/** 一周以内写周几，再长就写第几天。 */
export function planDayName(index: number, dayCount: number, startWeekday: number): string {
  return dayCount <= WEEKDAYS.length ? WEEKDAYS[(startWeekday + index) % 7] : `第 ${index + 1} 天`
}

/** 新背那天排进了上次的错词，就分开写几个是错词、几个是新词。 */
export function planDayTask(day: PlanDay<unknown>, wrongCount = 0, newLabel = '新背', wrongLabel = ''): string {
  const count = day.entries.length
  if (!count) return day.kind === 'new' ? '没有新词了' : '不用复习'
  if (day.kind === 'review') return `${day.total ? '总复习' : '复习'} ${count} 个`
  if (wrongLabel) return [count > wrongCount && `${newLabel} ${count - wrongCount} 个`, wrongCount > 0 && `${wrongLabel} ${wrongCount} 个`].filter(Boolean).join('，')
  if (!wrongCount) return `${newLabel} ${count} 个`
  return `错词 ${wrongCount} 个${count > wrongCount ? ` 新背 ${count - wrongCount} 个` : ''}`
}

export const START_WEEKDAY_OPTIONS = WEEKDAYS.map((label, index) => ({ value: String(index), label }))

/** 每个学生上次怎么排的，下次打开照旧。只是方便，存不了、读不出都不影响用。 */
export type PlanChoice = {
  perDay: number; kinds: DayKind[]; startWeekday: number
  /** once：整份带回去背一周，不分到每天（Owner 2026-12-31）；没存过的旧记录是 days。 */
  mode?: 'once' | 'days'
  onceCount?: number
  /** 背几份、复习一份；没有或 0 就是不专门复习（BUB-797）。 */
  reviewEvery?: number
  /** 还没复习过的学生说了「先不复习」：以前背的不算，从这天起重新数几份。 */
  reviewSince?: string
}
const ONCE_WORDS = 30
export const isOncePlan = (choice: PlanChoice) => choice.mode === 'once'
/** 一份要过几个；不分天，也不替错词留名额。 */
export const onceWords = (choice: PlanChoice) => choice.onceCount ?? ONCE_WORDS

export function toggleReviewDay(choice: PlanChoice, day: number): PlanChoice {
  return { ...choice, kinds: choice.kinds.map((kind, index) => index !== day ? kind : kind === 'new' ? 'review' : 'new') }
}

const choices = new Map<string, PlanChoice>()
const choiceKey = (studentId: string) => `eqb-vocabulary-day-plan:${studentId}`

export function readPlanChoice(studentId: string): PlanChoice {
  const current = choices.get(studentId)
  if (current) return current
  try {
    const saved = JSON.parse(window.localStorage.getItem(choiceKey(studentId)) ?? 'null') as PlanChoice | null
    if (saved && saved.perDay >= 1 && saved.perDay <= 100 && saved.startWeekday in WEEKDAYS
      && Array.isArray(saved.kinds) && saved.kinds.length <= PLAN_MAX_DAYS && saved.kinds[0] === 'new') return saved
  } catch { /* 存的东西坏了就用默认的 */ }
  return { perDay: 10, kinds: defaultDayKinds(7), startWeekday: 0, mode: 'once' }
}

export function savePlanChoice(studentId: string, choice: PlanChoice) {
  choices.set(studentId, choice)
  try {
    window.localStorage.setItem(choiceKey(studentId), JSON.stringify(choice))
  } catch { /* 无痕模式存不了 */ }
}
