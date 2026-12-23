/**
 * 全站给人看的日期只在这里写成字（BUB-523 第二组，Owner 2026-12-23 同意）。规则见 DESIGN.md §9「日期」：
 *   12月4日          今年的不写年份
 *   2025年12月4日     不是今年的带年份
 *   2026年4月        只到月份
 *   12月4日 18:36    要看几点几分时（管理台、送审）
 *   3 分钟前 / 今天 / 昨天 / 5 天前   最近动过的东西；满 7 天写日期
 * 数字和「年月日」之间不留空格，不写 2026/12/4、2026.12.04。读不出的日期返回空字。
 */

export type DateInput = string | number | Date | null | undefined

/** 'YYYY-MM-DD' 开头、没有钟点的是日历上的一天，按那一天写，不随时区挪；其余是一个时刻，按本机时区写。 */
function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null
  const day = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function dayLabel(value: DateInput, now = new Date()): string {
  const date = toDate(value)
  if (!date) return ''
  const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}年`
  return `${year}${date.getMonth() + 1}月${date.getDate()}日`
}

export function monthLabel(year: number, month: number): string {
  return `${year}年${month}月`
}

function clock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function dayTimeLabel(value: DateInput, now = new Date()): string {
  const date = toDate(value)
  return date ? `${dayLabel(date, now)} ${clock(date)}` : ''
}

/** 粗略的「多久以前」：行尾用来认出最近动过哪个，不是时间戳。 */
export function relativeTimeLabel(value: DateInput, now = new Date()): string {
  const date = toDate(value)
  if (!date) return ''
  const diffMs = now.getTime() - date.getTime()
  if (diffMs < 60_000) return '刚刚'
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} 分钟前`
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (date.getTime() >= startOfToday) return '今天'
  if (date.getTime() >= startOfToday - 86_400_000) return '昨天'
  const days = Math.floor((startOfToday - date.getTime()) / 86_400_000) + 1
  return days < 7 ? `${days} 天前` : dayLabel(date, now)
}

/** 今天、昨天带上几点：「今天 18:36」；更早照 relativeTimeLabel。 */
export function relativeTimeClockLabel(value: DateInput, now = new Date()): string {
  const relative = relativeTimeLabel(value, now)
  const date = toDate(value)
  return date && (relative === '今天' || relative === '昨天') ? `${relative} ${clock(date)}` : relative
}
