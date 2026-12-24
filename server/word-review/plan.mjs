// 背词每天排什么（BUB-698）。这里只有算法，不碰数据库；runtime.mjs 取好数据再来问。
// 规则出处：开工版 https://claude.ai/artifact/WPAcboPTShqheYuyvupqqg ，接口 docs 在工单 BUB-698。
import { createHash } from 'node:crypto'

export const DAY_MS = 24 * 60 * 60 * 1000

const clockIn = (timeZone) => new Intl.DateTimeFormat('en-US', {
  timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
})
// 新建一个要 0.3 毫秒，一次请求要用好几回：留着上一个。
let lastClock = { timeZone: null, format: null }
function clockFor(timeZone) {
  if (lastClock.timeZone !== timeZone) lastClock = { timeZone, format: clockIn(timeZone) }
  return lastClock.format
}

/** 复习对象所在时区今天 0 点（UTC ISO）。时区名不认识就按北京时间。 */
export function startOfLocalDay(now, timeZone) {
  let format
  try {
    format = clockFor(timeZone || 'Asia/Shanghai')
  } catch {
    format = clockFor('Asia/Shanghai')
  }
  const wallClock = (time) => {
    const parts = Object.fromEntries(format.formatToParts(time).map((part) => [part.type, part.value]))
    const day = Date.UTC(+parts.year, +parts.month - 1, +parts.day)
    return { day, offset: day + (+parts.hour * 3600 + +parts.minute * 60 + +parts.second) * 1000 - Math.floor(time.getTime() / 1000) * 1000 }
  }
  const { day, offset } = wallClock(now)
  // 夏令时切换的那天，0 点和现在差的不一样：按 0 点那一刻再算一次。
  const start = day - wallClock(new Date(day - offset)).offset
  // 有的地方（哈瓦那）半夜往回拨，0 点有两次：算头一次。
  const hourBefore = new Date(start - 60 * 60 * 1000)
  return (wallClock(hourBefore).day === day ? hourBefore : new Date(start)).toISOString()
}

/** dayStart 之后第 n 个自然日的 0 点（夏令时切换的那天也对）。 */
export const localDayAfter = (dayStart, days, timeZone) => startOfLocalDay(new Date(Date.parse(dayStart) + (days + 0.5) * DAY_MS), timeZone)

export const PLAN = Object.freeze({
  /** 复习一张、学一个新词大约几秒。 */
  reviewSeconds: 8,
  newWordSeconds: 40,
  /** 作答攒够这么多次，复习改用这个学生自己的中位用时；太快太慢的夹住。 */
  ownPaceAnswers: 50,
  ownPaceSeconds: [4, 20],
  /** 中位数只看最近这么多次，学生变快了跟得上。 */
  ownPaceWindow: 200,
  newWordsPerDay: 10,
  groupSize: 5,
  /** 两边都有词时，一组里生词本最多几个。 */
  notebookPerGroup: 3,
  /** 中间空了几个整天算「停了几天回来」。周五背、周一回来空两天，不算。 */
  backAfterIdleDays: 3,
  /** 停了几天，还要到期不少于一天量的这么多，才算。 */
  backWhenDueShare: 0.5,
  /** 到期超过一天量的几倍，也按回来处理。 */
  backWhenDueTimes: 2,
  /** 间隔到这个天数，auto 从三选一改成自己想再翻。 */
  selfFromDays: 7,
  leechLapses: 4,
})

/** 这个学生复习一张要几秒。durationsMs：最近几次复习的用时。 */
export function secondsPerReview(durationsMs) {
  if (durationsMs.length < PLAN.ownPaceAnswers) return PLAN.reviewSeconds
  const sorted = [...durationsMs].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  const [fastest, slowest] = PLAN.ownPaceSeconds
  return Math.min(slowest, Math.max(fastest, median / 1000))
}

/** 一天能复习几张。 */
export const dailyCapacity = (minutes, secondsEach) => Math.floor((minutes * 60) / secondsEach)

/** idleDays：今天之前中间空了几个整天，从没背过是 0。dueToday：今天零点时，今天该复习几张。
 * 停了几天、但到期的不到半天的量，照平常：几下就背完了，不该挡着新词；一张都没有时更会天天打开都是空的。 */
export function dayMode({ idleDays, dueToday, capacity }) {
  return (idleDays >= PLAN.backAfterIdleDays && dueToday >= Math.max(1, capacity * PLAN.backWhenDueShare)) || dueToday > capacity * PLAN.backWhenDueTimes ? 'back' : 'normal'
}

/** 今天还能复习几张、学几个新词。reviewed、learned：今天已经做了多少；due：还有几张等着。 */
export function portion({ minutes, secondsEach, reviewed, learned, due, mode }) {
  const left = Math.max(0, minutes * 60 - reviewed * secondsEach - learned * PLAN.newWordSeconds)
  const reviews = Math.min(due, Math.floor(left / secondsEach))
  // 该复习的没排完，就没有时间给新词。
  if (mode === 'back' || reviews < due) return { reviews, newWords: 0 }
  const fits = Math.floor((left - reviews * secondsEach) / PLAN.newWordSeconds)
  const words = Math.min(PLAN.newWordsPerDay - learned, fits)
  return { reviews, newWords: Math.max(0, Math.floor(words / PLAN.groupSize) * PLAN.groupSize) }
}

export const minutesFor = ({ reviews, newWords, secondsEach }) => Math.ceil((reviews * secondsEach + newWords * PLAN.newWordSeconds) / 60)

/** 新词两边搭配着出：每组里生词本最多 3 个，一边不够另一边补。 */
export function mixNewWords(notebook, course, count) {
  const own = [...notebook]
  const book = [...course]
  const picked = []
  while (picked.length < count && own.length + book.length > 0) {
    const size = Math.min(PLAN.groupSize, count - picked.length)
    const fromBook = Math.min(book.length, Math.max(size - PLAN.notebookPerGroup, size - own.length))
    picked.push(...own.splice(0, size - fromBook), ...book.splice(0, fromBook))
  }
  return picked
}

const hash = (text) => createHash('sha256').update(text).digest('hex')

/** 选项的次序：同一张卡同一天不变，换一天就换。 */
export function orderChoices(choices, senseKey, day) {
  return choices.map((choice) => ({ choice, rank: hash(`${senseKey}|${day}|${choice.text}`) }))
    .sort((a, b) => (a.rank < b.rank ? -1 : 1)).map(({ choice }) => choice)
}

/** 到期日可以挪几天：满 3 天的前后 1 天，满 3 周的 5%。 */
export const spreadDays = (days) => (days < 3 ? 0 : days < 21 ? 1 : Math.floor(days * 0.05))

/**
 * 到期日错开：在能挪的几天里挑到期最少的一天，一样少的按卡编号定，同样的输入总是同一天。
 * loadAround(ms)：以这一刻为中心的 24 小时里已经排了几张。
 */
export function spreadDue(card, { cardId, from, loadAround, maximumDays }) {
  const days = card.scheduled_days
  const reach = spreadDays(days)
  if (card.state !== 2 || reach === 0) return card
  let best = null
  for (let day = days - reach; day <= Math.min(days + reach, maximumDays); day += 1) {
    const due = from.getTime() + day * DAY_MS
    const option = { day, due, load: loadAround(due), rank: hash(`${cardId}|${card.reps}|${day}`) }
    if (!best || option.load < best.load || (option.load === best.load && option.rank < best.rank)) best = option
  }
  return best ? { ...card, scheduled_days: best.day, due: new Date(best.due) } : card
}

/** sortedDues：升序的到期时刻。 */
export function loadCounter(sortedDues) {
  const firstAtOrAfter = (value) => {
    let low = 0
    let high = sortedDues.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (sortedDues[middle] < value) low = middle + 1
      else high = middle
    }
    return low
  }
  return (ms) => firstAtOrAfter(ms + DAY_MS / 2) - firstAtOrAfter(ms - DAY_MS / 2)
}
