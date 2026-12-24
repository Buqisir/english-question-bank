// 听力作答和听写存进学习记录待发箱（services/studyOutbox.ts）：存本机、去重、补发都归它，这里只管写成服务器要的样子。
// 未登录的分享页不存；未核对的选项草稿不在这里（归个人空间 learner_resume_items）。
import { randomId } from '../../services/randomId.ts'
import { record, type PracticeSession } from '../../services/studyOutbox.ts'
import type { AttemptItem, DictationCauseInfo, DictationSave, DictationSaveState } from './api'

export type { PracticeEntry, PracticeSession } from '../../services/studyOutbox.ts'

/** 核对后记一批作答：每题配一个客户端 id，服务器按它去重。不等结果、不打扰学生。 */
export function sendAttempts(userId: string | null | undefined, body: { items: AttemptItem[]; session?: PracticeSession }) {
  if (!userId || !body.items.length) return
  record(userId, 'attempts', randomId(), {
    ...body, occurredAt: new Date().toISOString(), items: body.items.map(item => ({ ...item, clientId: item.clientId ?? randomId() })),
  })
}

/**
 * 记一次听写。一次对照一个 clientId；对照后点「不认识」用同一个再存一次，改的是同一条，断网时也一样。
 * 带 sentenceId 时，发到后待发箱接着把这句放进复习（今日听力的到期听写）。
 */
export function saveDictation(userId: string | null | undefined, dictation: DictationSave, onUpdate?: (state: DictationSaveState) => void) {
  if (!userId) return
  record(userId, 'dictation', dictation.clientId, { ...dictation, occurredAt: new Date().toISOString() }, state => onUpdate?.(
    state.status === 'saved' ? { status: 'saved', cause: (state.response as { cause?: DictationCauseInfo } | null)?.cause ?? null } : state))
}
