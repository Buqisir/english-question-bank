/**
 * 整卷加入草稿卷（BUB-326，Owner 2026-12-03 定）：把一套卷的各组按卷面先后加到当前草稿卷最后，
 * 已经在卷里的跳过，一次请求；底部提示说加了几组，「撤销」把这一次加的一起移出。
 *
 * - WholePaperDraftButton：那个键。首页展开的卷、整卷页顶栏用同一个。正在加时键忙（Button 的 busy）。
 * - WholePaperDraftProvider：放在页面外层，动作由 App 给；提示条画在这里，不画在键旁边，
 *   因为首页把卷收起来键就没了，「撤销」要还在。
 * 没有 Provider 的地方（草稿卷里的加题面板）不出这个键。
 */
import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FolderPlus, RotateCcw } from '../icons'
import type { QuestionGroupCard } from '../domain/questionBank'
import { compactPassageTitle } from '../concierge/passageText.ts'
import { describeError } from '../features/shared/errorCopy'
import { usePrepareDraftPaper } from '../services/draftPaperPrepare.ts'
import { Button, type ButtonSize, type ButtonTone } from './Button.tsx'
import { Toast, type ToastKind } from './Toast.tsx'
import { WholePaperDraftContext, type DraftAddPaperActions, type DraftAddPaperReceipt, type WholePaperDraft } from './draftAddContext.ts'

const ADDED_MS = 10_000
const NOTE_MS = 6_000

type Note = { kind: ToastKind; text: string; receipt?: DraftAddPaperReceipt; openDraftId?: string | null }

/** 提示里点名没法组卷的那几组；多了只说几组，一行放得下。 */
function blockedText(groups: readonly QuestionGroupCard[]): string {
  if (!groups.length) return ''
  return groups.length <= 2 ? `${groups.map(compactPassageTitle).join('、')}暂不可组卷` : `${groups.length} 组暂不可组卷`
}

export function WholePaperDraftProvider({ actions, children }: { actions: DraftAddPaperActions; children: ReactNode }): ReactNode {
  const [note, setNote] = useState<Note | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [undoing, setUndoing] = useState(false)
  const busyRef = useRef(false)
  const actionsRef = useRef(actions)
  useLayoutEffect(() => { actionsRef.current = actions })

  const value = useMemo<WholePaperDraft>(() => ({
    busyKey,
    addPaper: async (key, groups) => {
      if (busyRef.current) return
      const inDraft = groups.filter(group => group.draftPaperButtonState === 'in_current_draft')
      const addable = groups.filter(group => group.draftPaperButtonState === 'add' && group.canAddToDraftPaper)
      const blocked = blockedText(groups.filter(group => !inDraft.includes(group) && !addable.includes(group)))
      if (!addable.length) {
        setNote(inDraft.length
          ? { kind: 'info', text: blocked ? `能加的都已在草稿卷，${blocked}` : '整卷都已在草稿卷', openDraftId: inDraft[0].currentDraftPaperId ?? null }
          // 刚写过草稿卷、还没确认哪几组在卷里时，各组都先停着，不是排不出。
          : { kind: 'info', text: groups.every(group => group.printUnavailableReason) ? '这套卷暂不可组卷' : '草稿卷正在更新，稍后再试' })
        return
      }
      busyRef.current = true
      setBusyKey(key)
      try {
        const receipt = await actionsRef.current.add(addable.map(group => group.id))
        setNote(receipt.addedCount === null
          ? { kind: 'success', text: ['整卷已在草稿卷', blocked].filter(Boolean).join('，') }
          : receipt.addedCount
          ? { kind: 'undo', text: [`已加入 ${receipt.addedCount} 组`, blocked].filter(Boolean).join('，'), receipt }
          : { kind: 'info', text: '整卷都已在草稿卷', openDraftId: receipt.draftPaperId })
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
        setNote({ kind: 'error', text: describeError('整卷加入', error, { subject: '这套卷里的题组' }) })
      } finally {
        busyRef.current = false
        setBusyKey(null)
      }
    },
  }), [busyKey])

  async function undo(receipt: DraftAddPaperReceipt) {
    // 正在加另一套时不撤：撤完的提示会盖掉那一套的「撤销」。
    if (undoing || busyRef.current) return
    setUndoing(true)
    try {
      const removed = await actionsRef.current.undo(receipt)
      setNote({ kind: 'success', text: removed === null ? '已撤销' : `已移出 ${removed} 组` })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      setNote({ kind: 'error', text: describeError('撤销', error, { subject: '这份草稿卷' }) })
    } finally {
      setUndoing(false)
    }
  }

  const receipt = note?.receipt
  const action = receipt?.itemIds.length
    ? { label: '撤销', icon: <RotateCcw size={16} aria-hidden="true" />, busy: undoing || busyKey !== null, onClick: () => void undo(receipt) }
    : note?.openDraftId !== undefined
      ? { label: '打开草稿卷', onClick: () => { const id = note?.openDraftId ?? null; setNote(null); actionsRef.current.openDraft(id) } }
      : undefined
  return (
    <WholePaperDraftContext.Provider value={value}>
      {children}
      <Toast
        className="whole-paper-draft-toast"
        message={note?.text ?? null}
        token={note}
        kind={note?.kind}
        duration={undoing ? null : receipt || note?.kind === 'error' ? ADDED_MS : NOTE_MS}
        action={action}
        onClose={() => setNote(null)}
      />
    </WholePaperDraftContext.Provider>
  )
}

/** 眼前这套卷还有能加的，就先请服务器备着（draftPaperPrepare.ts）。 */
function useWholePaperPrepared(paperId: string, groups: readonly QuestionGroupCard[]): void {
  const draft = useContext(WholePaperDraftContext)
  usePrepareDraftPaper(draft && groups.some(group => group.draftPaperButtonState === 'add') ? paperId : null)
}

/** 键收进「⋯」菜单、没画出来的地方（窄屏整卷页）放这个，照样先备好。什么都不画。 */
export function WholePaperDraftPrepare({ paperId, groups }: { paperId: string; groups: readonly QuestionGroupCard[] }): ReactNode {
  useWholePaperPrepared(paperId, groups)
  return null
}

export type WholePaperDraftButtonProps = {
  paperId: string
  /** 整套卷的题组，按卷面先后。 */
  groups: readonly QuestionGroupCard[]
  tone?: ButtonTone
  size?: ButtonSize
  className?: string
}

export function WholePaperDraftButton({ paperId, groups, tone = 'strong', size = 'sm', className }: WholePaperDraftButtonProps): ReactNode {
  const draft = useContext(WholePaperDraftContext)
  useWholePaperPrepared(paperId, groups)
  if (!draft || !groups.length) return null
  return (
    <Button
      tone={tone}
      size={size}
      className={className ? `whole-paper-draft-add ${className}` : 'whole-paper-draft-add'}
      icon={<FolderPlus size={16} aria-hidden="true" />}
      busy={draft.busyKey === paperId}
      onClick={() => void draft.addPaper(paperId, groups)}
    >
      整卷加入草稿卷
    </Button>
  )
}
