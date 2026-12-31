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

/**
 * 每个新背日 perDay 个；先排满前面的日子，词不够后面就空着；词多排成几轮。
 * 复习日收上次复习以后新背的词；最后一天，或者紧跟着又是复习日，就是到这天为止的总复习。
 */
export function planVocabularyDays<T>(entries: readonly T[], perDay: number, kinds: readonly DayKind[], seed: string): PlanDay<T>[][] {
  const newDays = kinds.filter((kind) => kind === 'new').length
  const perRound = perDay * newDays
  const rounds: PlanDay<T>[][] = []
  for (let start = 0; perRound > 0 && start < entries.length; start += perRound) {
    const round = entries.slice(start, start + perRound)
    let from = 0
    let reviewedTo = 0
    rounds.push(kinds.map((kind, index) => {
      if (kind === 'new') {
        const part = round.slice(from, from + perDay)
        from += part.length
        return { index, kind, total: false, entries: part }
      }
      const total = index === kinds.length - 1 || kinds[index - 1] === 'review'
      const part = round.slice(total ? 0 : reviewedTo, from)
      reviewedTo = from
      return { index, kind, total, entries: shuffled(part, `${seed}:${rounds.length}:${index}`) }
    }))
  }
  return rounds
}

/** 这个计划一共要背几个；上次的错词先占名额，剩下的才是要新过的。 */
export function planNewWords({ perDay, kinds }: PlanChoice, wrongCount: number) {
  const newDays = kinds.filter((kind) => kind === 'new').length
  return { newDays, total: perDay * newDays, fresh: Math.max(0, perDay * newDays - wrongCount) }
}

/** 一周以内写周几，再长就写第几天。 */
export function planDayName(index: number, dayCount: number, startWeekday: number): string {
  return dayCount <= WEEKDAYS.length ? WEEKDAYS[(startWeekday + index) % 7] : `第 ${index + 1} 天`
}

/** 新背那天排进了上次的错词，就分开写几个是错词、几个是新词。 */
export function planDayTask(day: PlanDay<unknown>, wrongCount = 0): string {
  const count = day.entries.length
  if (!count) return day.kind === 'new' ? '没有新词了' : '不用复习'
  if (day.kind === 'review') return `${day.total ? '总复习' : '复习'} ${count} 个`
  if (!wrongCount) return `新背 ${count} 个`
  return `错词 ${wrongCount} 个${count > wrongCount ? ` 新背 ${count - wrongCount} 个` : ''}`
}

export const START_WEEKDAY_OPTIONS = WEEKDAYS.map((label, index) => ({ value: String(index), label }))

/** 每个学生上次怎么排的，下次打开照旧。只是方便，存不了、读不出都不影响用。 */
export type PlanChoice = { perDay: number; kinds: DayKind[]; startWeekday: number }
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
  return { perDay: 10, kinds: defaultDayKinds(7), startWeekday: 0 }
}

export function savePlanChoice(studentId: string, choice: PlanChoice) {
  choices.set(studentId, choice)
  try {
    window.localStorage.setItem(choiceKey(studentId), JSON.stringify(choice))
  } catch { /* 无痕模式存不了 */ }
}
