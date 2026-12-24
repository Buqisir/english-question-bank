import type { NotebookEntry, ReadyEntry, SharedNotebookEntry } from './api'

/** revealed：已经看过讲评再重做的，做对不算练会。当天刷新也还算，过了当天重新听就不算看过了。 */
export type AnswerState = { choice: string | null; checked: boolean; revealed?: boolean }
/** 分享页：交这段作答，从服务器取回答案、原文和讲评（体检 S13）。失败时抛错。 */
export type UnlockAnswers = (attempts: { entry: SharedNotebookEntry; optionId: string | null }[]) => Promise<void>
export type PracticeItem = SharedNotebookEntry | Extract<NotebookEntry, { availability: 'unavailable' }>
export type MaterialEntry = ReadyEntry & { audio: NonNullable<ReadyEntry['audio']> }

export function materialHeading(entries: readonly ReadyEntry[]) {
  return segmentHeading(entries[0]?.audio?.segmentId, entries.map(entry => entry.question.questionNo))
}

export function segmentHeading(segmentId: string | undefined, numbers: readonly number[]) {
  const segment = segmentId?.match(/^listening-text-(\d+)$/)?.[1]
  const range = numbers.length > 1 && numbers.every((no, index) => no === numbers[0] + index)
    ? `${numbers[0]}–${numbers.at(-1)}` : numbers.join('、')
  return [segment && `第 ${segment} 段材料`, `第 ${range} 题`].filter(Boolean).join(' · ')
}

function entryTitle(item: PracticeItem) {
  return item.availability === 'unavailable' ? '原题暂不可用' : `第 ${item.question.questionNo} 题`
}

export const isMaterialEntry = (item: PracticeItem): item is MaterialEntry =>
  item.availability === 'ready' && item.audio !== null

/** 题本里的一段材料：同一卷、同一段录音的题放一起练（第 6 节第 2 步，按材料练）。 */
export type PracticeUnit = { id: string; items: PracticeItem[]; title: string }

export function practiceUnits(items: readonly PracticeItem[]): PracticeUnit[] {
  const units = new Map<string, PracticeItem[]>()
  for (const item of items) {
    const key = isMaterialEntry(item) ? JSON.stringify([item.source.paperId, item.audio.segmentId]) : item.id
    units.set(key, [...units.get(key) ?? [], item])
  }
  return [...units.values()].map(group => {
    const sorted = group.every(isMaterialEntry)
      ? [...group].sort((a, b) => (a as MaterialEntry).question.questionNo - (b as MaterialEntry).question.questionNo) : group
    return { id: sorted[0].id, items: sorted,
      title: sorted.every(isMaterialEntry) ? materialHeading(sorted as MaterialEntry[]) : entryTitle(sorted[0]) }
  })
}
