/**
 * 一组生词分到一周（Owner 2026-12-30 定的排法，BUB-793）：
 * 周一、周二新背，周三把前两天的打乱合并；周四、周五新背，周六把这两天的打乱合并；周日总复习。
 * 只排词，不存库。打乱按 seed 定死：同一组词哪天打开、复制几次，顺序都一样，和已经发给学生的对得上。
 */
export type WeekDay<T> = { key: string; label: string; kind: 'new' | 'review'; entries: T[] }

const NEW_DAYS = 4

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

/** 每天新背 perDay 个，一周 4 天；词多就排成几周。最后一周不够数时，四天尽量一样多。 */
export function planVocabularyWeeks<T>(entries: readonly T[], perDay: number, seed: string): WeekDay<T>[][] {
  const perWeek = perDay * NEW_DAYS
  const weeks: WeekDay<T>[][] = []
  for (let start = 0; start < entries.length; start += perWeek) {
    const week = entries.slice(start, start + perWeek)
    const base = Math.floor(week.length / NEW_DAYS)
    const extra = week.length % NEW_DAYS
    let from = 0
    const parts = Array.from({ length: NEW_DAYS }, (_, index) => {
      const part = week.slice(from, from + base + (index < extra ? 1 : 0))
      from += part.length
      return part
    })
    const mix = (values: readonly T[], day: string) => shuffled(values, `${seed}:${weeks.length}:${day}`)
    weeks.push([
      { key: 'mon', label: '周一', kind: 'new', entries: parts[0] },
      { key: 'tue', label: '周二', kind: 'new', entries: parts[1] },
      { key: 'wed', label: '周三', kind: 'review', entries: mix([...parts[0], ...parts[1]], 'wed') },
      { key: 'thu', label: '周四', kind: 'new', entries: parts[2] },
      { key: 'fri', label: '周五', kind: 'new', entries: parts[3] },
      { key: 'sat', label: '周六', kind: 'review', entries: mix([...parts[2], ...parts[3]], 'sat') },
      { key: 'sun', label: '周日', kind: 'review', entries: mix(week, 'sun') },
    ])
  }
  return weeks
}

export function weekDayHeading(day: WeekDay<unknown>): string {
  const what = day.key === 'sun' ? '总复习' : day.kind === 'new' ? '新背' : '复习'
  return `${day.label} ${what} ${day.entries.length} 个`
}

/** 发给学生的字：每天一段，词前带序号。没有词的那天不写。 */
export function formatWeekPlan<T>(days: readonly WeekDay<T>[], line: (entry: T) => string): string {
  return days.filter((day) => day.entries.length)
    .map((day) => [weekDayHeading(day), ...day.entries.map((entry, index) => `${index + 1}. ${line(entry)}`)].join('\n'))
    .join('\n\n')
}
