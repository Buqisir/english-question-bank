/**
 * 加入键（DraftAddButton）用的几件事：加入、撤回、打开草稿卷。由 App 提供（它管着题组列表上的草稿卷状态），
 * 各处的加入键从这里拿，不再一层层往下传 onAdd。
 */
import { createContext } from 'react'
import type { QuestionGroupCard } from '../domain/questionBank'

/** 加入成功后服务器给回的凭据。撤回靠它找到刚加的那一条；itemId 为 null 时撤不了，键上不出「撤回」。 */
export type DraftAddReceipt = {
  groupId: string
  draftPaperId: string
  itemId: string | null
}

/** 整卷加入的凭据：撤销靠它把这一次加的几条一起移出。itemIds 空着时撤不了，不出「撤销」。 */
export type DraftAddPaperReceipt = {
  draftPaperId: string
  /** 这一次加了几组；回信丢了、读回来分不清是不是这一次加的，是 null。 */
  addedCount: number | null
  itemIds: string[]
}

export type DraftAddActions = {
  /** 把题组加入当前草稿卷。失败时抛出，加入键说一句「没成功，可以再试一次」，原始报错进 console。 */
  add: (groupId: string) => Promise<DraftAddReceipt>
  /** 把刚加的那一条从草稿卷移除。失败时抛出，加入键说一句「没成功，可以再试一次」，原始报错进 console。 */
  undo: (receipt: DraftAddReceipt) => Promise<void>
  /** 打开草稿卷工作台并定位到这一组（「已加入」点了去这里；和改之前「再点一下」走的是同一条路）。 */
  openDraft: (draftPaperId: string | null, groupId: string) => void
  /** 上面那一下要去的地址，给「已加入」链接的 href，能中键开新标签、能复制地址。 */
  draftHref: (draftPaperId: string | null, groupId: string) => string
}

/** 整卷加入（WholePaperDraftButton.tsx）要 App 给的几件事。 */
export type DraftAddPaperActions = {
  /** 按给的先后把这些题组加到当前草稿卷最后，一次请求；失败时抛出，一组都没加。 */
  add: (groupIds: string[]) => Promise<DraftAddPaperReceipt>
  /** 给回真正移出了几组；回信丢了说不准时是 null。 */
  undo: (receipt: DraftAddPaperReceipt) => Promise<number | null>
  openDraft: (draftPaperId: string | null) => void
}

export type WholePaperDraft = {
  /** 正在加的那套卷。 */
  busyKey: string | null
  addPaper: (paperId: string, groups: readonly QuestionGroupCard[]) => Promise<void>
}

/** WholePaperDraftProvider 给的；没有的地方（草稿卷的加题面板）不出整卷加入键。 */
export const WholePaperDraftContext = createContext<WholePaperDraft | null>(null)

export const DraftAddContext = createContext<DraftAddActions | null>(null)
