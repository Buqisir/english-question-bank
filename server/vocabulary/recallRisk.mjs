// 过生词「现在还记得的可能」（BUB-793）。从已有的认词和听写记录倒推，不存新状态、不改旧记录。
// 2026-12-30 用线上 3,617 次复测比过：FSRS 默认参数排先后 0.80，原来按「忘过几天」分档 0.71（0.5 是乱猜）。
// 一周左右才上一次课，所以关掉当天内的重学步骤，一天只记一次：当天错过就算错，后来再对是刚看过答案。
import { createEmptyCard, fsrs, generatorParameters, Rating } from 'ts-fsrs'

const DAY_MS = 86_400_000
const scheduler = fsrs(generatorParameters({ enable_fuzz: false, enable_short_term: false }))
const dayOf = (date) => new Date(`${date}T00:00:00.000Z`)

/** 记得的可能低于这个数，就算快忘了。 */
export const RECALL_DUE_BELOW = 0.85

/** 隔几天上一次课：看最近三次间隔的中间那个，连着天天上就是 1；没有记录按一周算。挑词要看能不能撑到下次课。 */
export function classGapDays(dates) {
  const days = [...new Set(dates)].sort().slice(-4).map((date) => dayOf(date).getTime() / DAY_MS)
  const gaps = days.slice(1).map((day, index) => day - days[index]).sort((left, right) => left - right)
  return gaps.length ? Math.min(14, gaps[Math.floor(gaps.length / 2)]) : 7
}

/** 到下次课那天还记得的可能。 */
export function nextClassRecallProbability(history, today, gapDays) {
  return recallProbability(history, new Date(dayOf(today).getTime() + gapDays * DAY_MS).toISOString().slice(0, 10))
}

/** 按时间排好的记录并成一天一条，当天有错就是错；mistake 是错在哪，跟着错的那次走。 */
export function dailyResults(history) {
  const days = []
  for (const { date, result, mistake } of history) {
    const last = days.at(-1)
    if (last?.date !== date) days.push({ date, result, mistake })
    else if (result === 'wrong') Object.assign(last, { result, mistake })
  }
  return days
}

/**
 * history：按时间排好的 [{ date: 'YYYY-MM-DD', result: 'correct' | 'wrong' }]。没有记录时返回 null。
 * 返回 0–1；today 早于最后一次记录时按最后一次那天算。
 */
export function recallProbability(history, today) {
  let card = null
  let lastDate = null
  for (const { date, result } of dailyResults(history)) {
    card = scheduler.next(card ?? createEmptyCard(dayOf(date)), dayOf(date), result === 'correct' ? Rating.Good : Rating.Again).card
    lastDate = date
  }
  if (!card) return null
  return scheduler.get_retrievability(card, dayOf(today > lastDate ? today : lastDate), false)
}
