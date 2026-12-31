// 断网时做的题还在本机待发箱里，服务器给的错题和进度还不知道：读回来以后先把它们算进去。
import type { PendingRecord } from '../../services/studyOutbox.ts'
import type { MistakeGroup } from './api'
import type { UnitProgress } from './unitProgress'

type PendingAttempt = Extract<PendingRecord, { kind: 'attempt' }>
type Question = { id: string; availability: string; source: { paperId: string; questionId: string }; question?: { answer?: string | null } }

const questionKey = (item: { paperId: string; questionId: string }) => `${item.paperId}|${item.questionId}`
/** 自己记的「考试错题」不算听过一遍。 */
const attemptsOf = (pending: readonly PendingRecord[]) =>
  pending.filter((item): item is PendingAttempt => item.kind === 'attempt' && !item.marked)

/** 重练过、还没传上的错题：今天不再叫学生重练。对错和「练会了」等服务器算，这里不猜。 */
export function withUnsentRedo(groups: readonly MistakeGroup[], pending: readonly PendingRecord[]): MistakeGroup[] {
  const redone = new Map<string, number>()
  for (const item of attemptsOf(pending)) {
    redone.set(questionKey(item), Math.max(redone.get(questionKey(item)) ?? 0, Date.parse(item.occurredAt)))
  }
  if (!redone.size) return [...groups]
  return groups.map(group => ({ ...group, items: group.items.map(item =>
    (redone.get(questionKey(item)) ?? 0) > Date.parse(item.attemptedAt) ? { ...item, due: false, unsent: true } : item) }))
}

/** 题本每段的进度加上还没传上的那几次。units：每段的题目条目。 */
export function withUnsentChecks(progress: ReadonlyMap<string, UnitProgress>, units: readonly { items: readonly Question[] }[],
  pending: readonly PendingRecord[]): Map<string, UnitProgress> {
  const result = new Map(progress)
  const attempts = attemptsOf(pending)
  if (!attempts.length) return result
  for (const { items } of units) {
    const answers = new Map(items.map(item => [questionKey(item.source), item.question?.answer]))
    // 一次核对的几题是同一条记录：同一次练习、同一个时刻。
    const checks = new Map<string, PendingAttempt[]>()
    for (const attempt of attempts) {
      if (!answers.has(questionKey(attempt))) continue
      const key = `${attempt.session?.id ?? ''}|${attempt.occurredAt}`
      checks.set(key, [...checks.get(key) ?? [], attempt])
    }
    let value = result.get(items[0]?.id ?? '')
    for (const check of checks.values()) {
      const wrongs = check.filter(item => {
        const answer = answers.get(questionKey(item))
        return Boolean(answer) && item.choice !== answer
      }).length
      value = { sessions: (value?.sessions ?? 0) + 1, lastAt: check[0].occurredAt, lastTotal: check.length, lastWrongs: wrongs }
    }
    if (checks.size && value) for (const item of items) result.set(item.id, value)
  }
  return result
}
