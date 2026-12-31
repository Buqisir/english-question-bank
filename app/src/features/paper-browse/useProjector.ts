// 整卷页投屏：开关和显过答案的题（useProjector）；切题、滚到位、键盘（useProjectorSteps）。
// 分成两个是为了让 effect 留在原来的先后：开关和视口在页面前段，滚到位要排在卷面放大之后。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { PaperAssetV1 } from '../../domain/paperAsset.ts'
import { cssAttr } from './cssAttr.ts'
import type { LectureSelection } from './lectureSelection.ts'

// 投屏开关（K1，2026-12-10）：只在 ≥1024px 视口给；更窄的屏（手机、小平板）不出开关，URL 带了也不生效。
const PROJECTOR_MIN_WIDTH = 1024

function readProjectorParam(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return new URL(window.location.href).searchParams.get('projector') === '1'
  } catch {
    return false
  }
}

/** 投屏切题键不抢这些地方的键：能打字的、下拉、滑杆（播放器进度条）、对话框和查词卡里。 */
function projectorKeyBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="slider"], [role="dialog"], audio, video')) return true
  return false
}

/** 空格 / Enter 落在按钮、链接、展开条上时交给它们自己（按下那个键），不当成「显示答案」。 */
function projectorKeyActivatesTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('button, a[href], summary, [role="button"], [role="menuitem"], [role="tab"]'))
}

export function useProjector({ lectureOpen, asset }: { lectureOpen: boolean; asset: PaperAssetV1 | null }) {
  // 投屏（K1，2026-12-10）：讲评态的放大并排模式，URL projector=1。显过答案的题记在本页会话里，切回来仍显着。
  const [projector, setProjector] = useState(() => readProjectorParam())
  const [revealedAnswerIds, setRevealedAnswerIds] = useState<ReadonlySet<string>>(() => new Set())
  const [projectorViewport, setProjectorViewport] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(`(min-width: ${PROJECTOR_MIN_WIDTH}px)`).matches,
  )
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${PROJECTOR_MIN_WIDTH}px)`)
    const sync = (): void => setProjectorViewport(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  const projectorActive = projector && lectureOpen && projectorViewport
  /** 投屏时这道题的答案还藏着吗（写作没有单一答案，不藏）。 */
  const answerHidden = (questionId: string | null | undefined): boolean => {
    if (!projectorActive || !questionId) return false
    if (revealedAnswerIds.has(questionId)) return false
    const groupId = asset?.content.questions[questionId]?.groupId
    return asset?.content.groups[groupId ?? '']?.groupType !== 'writing'
  }
  function setAnswerRevealed(questionId: string, revealed: boolean): void {
    setRevealedAnswerIds((previous) => {
      if (previous.has(questionId) === revealed) return previous
      const next = new Set(previous)
      if (revealed) next.add(questionId)
      else next.delete(questionId)
      return next
    })
  }

  /** 从查词小卡开讲评：下一次选中题组不带动滚动，点到的词留在原处（BUB-765）。用一次就清。 */
  const keepPlaceRef = useRef(false)

  return { projector, setProjector, projectorViewport, projectorActive, answerHidden, setAnswerRevealed, keepPlaceRef }
}

export function useProjectorSteps({ projectorActive, keepPlaceRef, asset, lectureSelection, currentGroupId, dictionaryOpen, scrollerRef, answerHidden, setAnswerRevealed,
  selectLectureQuestion, setActiveAnchor, suppressScrollspyClear }: {
  projectorActive: boolean
  keepPlaceRef: RefObject<boolean>
  asset: PaperAssetV1 | null
  lectureSelection: LectureSelection | null
  /** 停在黑板、没选题时，正在看的那一组；还在卷头就是 null。 */
  currentGroupId: string | null
  dictionaryOpen: boolean
  scrollerRef: RefObject<HTMLDivElement | null>
  answerHidden: (questionId: string | null | undefined) => boolean
  setAnswerRevealed: (questionId: string, revealed: boolean) => void
  selectLectureQuestion: (groupId: string, questionId: string) => void
  /** 换到一题时把目录的高亮也带过去（goToProjectorStop）。 */
  setActiveAnchor: (anchor: string) => void
  suppressScrollspyClear: () => void
}): void {
  // 投屏切题顺序：照卷面从上到下，每道小题一站（写作每篇一站）。
  const projectorStops = useMemo(() => {
    if (!asset) return []
    const stops: { groupId: string; questionId: string }[] = []
    const seen = new Set<string>()
    for (const block of asset.content.blocks) {
      if (block.type !== 'group' || seen.has(block.groupId)) continue
      seen.add(block.groupId)
      const group = asset.content.groups[block.groupId]
      if (!group) continue
      const questionIds = group.questionIds
        .filter((questionId) => asset.content.questions[questionId])
        .sort((a, b) => asset.content.questions[a].questionNo - asset.content.questions[b].questionNo)
      for (const questionId of group.groupType === 'writing' ? questionIds.slice(0, 1) : questionIds) {
        stops.push({ groupId: block.groupId, questionId })
      }
    }
    return stops
  }, [asset])

  function scrollProjectorQuestionIntoView(groupId: string, questionId: string | null): void {
    const scroller = scrollerRef.current
    // 完形、七选五、语法填空先找文中的空（blank:…，和题号同尾），其次题干，都没有就到题组开头。
    const blankId = questionId?.replace(/^question:/, 'blank:')
    const target = (blankId ? scroller?.querySelector<HTMLElement>(`[data-paper-blank-id="${cssAttr(blankId)}"]`) : null)
      ?? (questionId ? scroller?.querySelector<HTMLElement>(`[data-paper-question-id="${cssAttr(questionId)}"]`) : null)
    // 不做平滑滚动：投屏上一跳到位最清楚，也照顾 prefers-reduced-motion。
    if (target) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' })
    else scroller?.querySelector<HTMLElement>(`[data-paper-browse-anchor="${cssAttr(groupId)}"]`)
      ?.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'auto' })
  }

  // 开关投屏会把卷面放大一倍，原来看的那道题被挤走；放大量好以后滚回当前题，停在黑板没选题时滚回正在看的那一组（深链带 projector=1 进来也走这里）。
  const projectorScrollRef = useRef({ projectorActive, selectionKey: '' })
  useLayoutEffect(() => {
    const previous = projectorScrollRef.current
    const selectionKey = lectureSelection ? `${lectureSelection.groupId}|${lectureSelection.questionId ?? ''}` : ''
    projectorScrollRef.current = { projectorActive, selectionKey }
    const keepPlace = keepPlaceRef.current
    keepPlaceRef.current = false
    const toggled = previous.projectorActive !== projectorActive
    const firstSelection = projectorActive && previous.selectionKey === '' && selectionKey !== ''
    if (!toggled && (!firstSelection || keepPlace)) return
    const target = lectureSelection ?? (currentGroupId ? { groupId: currentGroupId, questionId: null } : null)
    if (!target) return
    // 等这一轮里新的放大倍数提交（放大倍数的 layout effect 在同一次提交里 setState）再量位置。
    window.requestAnimationFrame(() => {
      suppressScrollspyClear()
      scrollProjectorQuestionIntoView(target.groupId, target.questionId)
    })
  }, [projectorActive, lectureSelection])

  function goToProjectorStop(step: 1 | -1): void {
    if (projectorStops.length === 0) return
    const current = lectureSelection?.questionId
      ? projectorStops.findIndex((stop) => stop.questionId === lectureSelection.questionId)
      : -1
    let index: number
    if (current >= 0) index = current + step
    else if (lectureSelection?.groupId) {
      // 只选了题组（没选小题）：→ 到这组第一题，← 到上一组最后一题。
      const first = projectorStops.findIndex((stop) => stop.groupId === lectureSelection.groupId)
      index = first < 0 ? 0 : step === 1 ? first : first - 1
    } else index = step === 1 ? 0 : projectorStops.length - 1
    const stop = projectorStops[index]
    if (!stop) return
    suppressScrollspyClear()
    selectLectureQuestion(stop.groupId, stop.questionId)
    setActiveAnchor(stop.groupId)
    scrollProjectorQuestionIntoView(stop.groupId, stop.questionId)
  }

  // 投屏键位（调研见 projector-lecture/plan.md）：← → 换题；空格 / Enter 显示或收起本题答案；
  // 翻页笔只有 PageUp / PageDown 两个键，所以 PageDown 先显答案、再按才到下一题，PageUp 反过来先收答案、再回上一题。
  const projectorKeyRef = useRef<(event: KeyboardEvent) => void>(() => {})
  projectorKeyRef.current = (event: KeyboardEvent) => {
    if (!projectorActive || dictionaryOpen || event.defaultPrevented) return
    if (event.ctrlKey || event.altKey || event.metaKey) return
    if (projectorKeyBlockedTarget(event.target)) return
    const questionId = lectureSelection?.questionId ?? null
    const canHide = Boolean(questionId) && asset?.content.groups[lectureSelection?.groupId ?? '']?.groupType !== 'writing'
    const hidden = answerHidden(questionId)
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault()
        goToProjectorStop(1)
        return
      case 'ArrowLeft':
        event.preventDefault()
        goToProjectorStop(-1)
        return
      case 'PageDown':
        event.preventDefault()
        if (questionId && hidden) setAnswerRevealed(questionId, true)
        else goToProjectorStop(1)
        return
      case 'PageUp':
        event.preventDefault()
        if (questionId && canHide && !hidden) setAnswerRevealed(questionId, false)
        else goToProjectorStop(-1)
        return
      case ' ':
      case 'Enter':
        if (event.shiftKey || projectorKeyActivatesTarget(event.target)) return
        if (!questionId || !canHide) return
        event.preventDefault()
        setAnswerRevealed(questionId, hidden)
        return
      default:
    }
  }
  useEffect(() => {
    if (!projectorActive) return
    const onKeyDown = (event: KeyboardEvent): void => projectorKeyRef.current(event)
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [projectorActive])
}
