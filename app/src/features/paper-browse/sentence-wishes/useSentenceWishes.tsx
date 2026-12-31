// 「想看某句的分析」（BUB-739）：没有分析的句子，记一句「我想看」，写稿的人照单写。
// 两个入口：题组「⋯」里点了去卷面上选一句；选中一句时工具条上直接点。已经有分析的句子不记，直接打开。
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { PaperSelectionSource } from '../../../../../shared/paper-selection/sourceProjection.mjs'
import { sentenceKey, shownText, type LongSentence, type PlacedLongSentence } from '../../../../../shared/sentence-analysis/premade.mjs'
import { pickableSentences, type PickableSentence } from '../../../../../shared/sentence-analysis/wishes.mjs'
import { ApiError } from '../../../services/httpClient.ts'
import { Toast, type ToastAction } from '../../../shared-ui/Toast.tsx'
import { useDelayedBusy } from '../../../shared-ui/useDelayedBusy.ts'
import { errorCopy } from '../../shared/errorCopy'
import { paintRange } from '../selection/focusWord'
import { domRangeLocator, type MappedSegment } from '../selection/mapDomSelection'
import { addWish, markWishSeen, readMyWishes, removeWish } from './sentenceWishesApi.ts'
import { useSentencePick } from './useSentencePick.ts'
import './sentenceWishes.css'

const NOTE_MS = 5000
const MARK_MS = 2500
const NONE: readonly PickableSentence[] = []

type Note = { message: string; kind: 'success' | 'info' | 'error'; action?: ToastAction }
export type WishState = 'ask' | 'saving' | 'done'

export function useSentenceWishes({ paperId, source, hostRef, enabled, analyses, stored, openAnalysis, showAnswers, labelOf, onPickStart, hold, release, linkedId = null, onLinkedOpen }: {
  paperId: string
  /** 选区来源：和查词同一份，服务器核对时切出来的句子也一样。 */
  source: PaperSelectionSource | null
  hostRef: RefObject<HTMLElement | null>
  enabled: boolean
  /** 这份卷有分析的句子。答案还没显、暂时不能看的也在里面。 */
  analyses: readonly PlacedLongSentence[]
  /** 这份卷写好的全部句子，卷面改过字、对不上的也在里面。undefined 是还在取，null 是没取到。 */
  stored: readonly LongSentence[] | null | undefined
  /** 打开那一句的分析；答案没显、现在不能看时返回 false。 */
  openAnalysis: (id: string) => boolean
  /** 把这一组的讲评打开，答案显出来以后分析才能看。 */
  showAnswers: (groupId: string) => void
  /** 回信里写的「卷名 阅读 D」。 */
  labelOf: (groupId: string) => string
  /** 开始选句：收起开着的卡和选区。 */
  onPickStart: () => void
  hold?: (who: 'pick') => void
  release?: (who: 'pick') => void
  /** 地址里带来的那一句（个人空间「你想看的那句写好了」）。 */
  linkedId?: string | null
  onLinkedOpen?: () => void
}) {
  // 我提过的句子。没登录、没取到就是 null，两个入口都不出：记不下来的，不摆出来让人点。
  const [mine, setMine] = useState<ReadonlySet<string> | null>(null)
  const ready = enabled && Boolean(source)
  useEffect(() => {
    if (!ready) return undefined
    const controller = new AbortController()
    readMyWishes(controller.signal).then(({ keys }) => {
      if (!controller.signal.aborted) setMine(new Set(keys))
    }).catch(() => { /* 入口不出 */ })
    return () => controller.abort()
  }, [ready])
  const on = ready && mine !== null
  const sentences = useMemo(() => (on && source ? pickableSentences(source) : NONE), [on, source])

  const [picking, setPicking] = useState<{ groupId: string; sentences: readonly PickableSentence[] } | null>(null)
  // 换了卷、卷面换了版本：不接着选。
  if (picking && picking.sentences !== sentences) setPicking(null)
  const [saving, setSaving] = useState<{ key: string; quiet: boolean } | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  // 工具条上点的，进度就写在那个键上，不另出底部提示。
  const slow = useDelayedBusy(saving !== null && !saving.quiet) !== 'idle'
  // 只认最后一次点的：前一句回来得晚，不盖掉后一句的提示。
  const turnRef = useRef(0)

  const save = useCallback(async function attempt(sentence: PickableSentence, quiet = false): Promise<void> {
    const turn = ++turnRef.current
    const known = (keep: boolean) => setMine(old => {
      const next = new Set(old)
      if (keep) next.add(sentence.key)
      else next.delete(sentence.key)
      return next
    })
    const failed = (error: unknown, what: string, retry: () => void) => {
      if (turnRef.current !== turn) return
      // 提满了、这一句卷里没有了：服务器说得清楚，照登，也不用再试。
      const final = error instanceof ApiError && (error.status === 429 || error.status === 404) && error.serverMessage
      const { text, retryable } = errorCopy(error)
      setNote(final ? { kind: 'error', message: final.replace(/。$/, '') }
        : { kind: 'error', message: `${what}：${text}`, action: retryable ? { label: '重试', onClick: retry } : undefined })
    }
    const undo = async () => {
      setNote(null)
      try {
        await removeWish(sentence.key)
        known(false)
      } catch (error) { failed(error, '没撤销成', () => { void undo() }) }
    }
    setNote(null)
    setSaving({ key: sentence.key, quiet })
    try {
      await addWish({ paperId, groupId: sentence.groupId, key: sentence.key, label: labelOf(sentence.groupId) })
      known(true)
      if (!quiet && turnRef.current === turn) setNote({ kind: 'success', message: '记下了，写好会告诉你', action: { label: '撤销', onClick: () => { void undo() } } })
    } catch (error) {
      failed(error, '没记下来', () => { void attempt(sentence, quiet) })
    } finally {
      setSaving(now => (now?.key === sentence.key ? null : now))
    }
  }, [labelOf, paperId])

  const analysisOf = useCallback((sentence: PickableSentence) => analyses.find(placed => (
    placed.streamId === sentence.streamId && placed.start < sentence.end && placed.end > sentence.start)), [analyses])

  const [waiting, setWaiting] = useState<string | null>(null)
  const show = useCallback((placed: PlacedLongSentence) => {
    if (openAnalysis(placed.sentence.id)) return
    // 带空的句子，分析里写着答案：先开这一组的讲评，答案显出来再开卡。别的是卷面还没挂上，挂上再开。
    setWaiting(placed.sentence.id)
    if (placed.sentence.shown !== undefined) showAnswers(placed.groupId)
  }, [openAnalysis, showAnswers])
  // 不写依赖：等的是卷面挂上，每次渲染后试一次；开了就不再试。
  useEffect(() => {
    if (waiting !== null && openAnalysis(waiting)) queueMicrotask(() => setWaiting(null))
  })
  // 等的时候他又去点了别的，就不等了：过后才显答案的话，卡会突然冒出来（投屏时正对着全班）。
  const waits = waiting !== null
  useEffect(() => {
    if (!waits) return undefined
    const stop = () => setWaiting(null)
    window.addEventListener('pointerdown', stop, true)
    window.addEventListener('keydown', stop, true)
    return () => {
      window.removeEventListener('pointerdown', stop, true)
      window.removeEventListener('keydown', stop, true)
    }
  }, [waits])

  // 从个人空间的回信进来：分析取到了就打开那一句，只开一次。
  const [linked, setLinked] = useState(linkedId)
  const openLinked = useEffectEvent(() => {
    if (linked === null || stored === undefined) return
    setLinked(null)
    onLinkedOpen?.()
    const placed = analyses.find(({ sentence }) => sentence.id === linked)
    const sentence = placed?.sentence ?? stored?.find(({ id }) => id === linked)
    if (placed) show(placed)
    // 写好以后卷面又改过字，对不上了：说一声，也算看过，不然个人空间那一行永远收不走。
    else setNote(stored ? { kind: 'info', message: '这句的原文后来改过，分析暂时看不了' } : { kind: 'error', message: '没取到这句的分析，回个人空间再点一次' })
    // 没记上也不打扰：下次那一行还在，再点一次就是。
    if (sentence) markWishSeen(sentenceKey(shownText(sentence))).catch(() => {})
  })
  const arrived = linked !== null && stored !== undefined
  useEffect(() => { if (arrived) queueMicrotask(() => openLinked()) }, [arrived])

  const spoken = useSentencePick({
    from: picking?.groupId ?? null, sentences, source, hostRef,
    onCancel: () => setPicking(null),
    onPick: sentence => {
      setPicking(null)
      const written = analysisOf(sentence)
      if (written) show(written)
      else if (mine?.has(sentence.key)) setNote({ kind: 'info', message: '这句你已经提过了' })
      else void save(sentence)
    },
  })
  // 工具条上选中的可能只是句中几个词，记的是整句：把整句亮一会儿，看得出记的是哪一句。
  const [marked, setMarked] = useState<PickableSentence | null>(null)
  useEffect(() => {
    const host = hostRef.current
    if (!marked || !host || !source) return undefined
    const range = domRangeLocator(source, host)(marked.streamId, marked.start, marked.end)
    const clear = range && paintRange('sentence-pick', range)
    const timer = window.setTimeout(() => setMarked(null), MARK_MS)
    return () => {
      window.clearTimeout(timer)
      clear?.()
    }
  }, [hostRef, marked, source])
  const active = picking !== null
  useEffect(() => {
    if (!active) return undefined
    hold?.('pick')
    return () => release?.('pick')
  }, [active, hold, release])

  const sentenceOf = useCallback((segments: readonly MappedSegment[]) => {
    const [segment] = segments
    if (segments.length !== 1 || !segment) return undefined
    const text = segment.selectedText
    const start = segment.start + text.length - text.trimStart().length
    const end = segment.start + text.trimEnd().length
    const sentence = sentences.find(item => item.streamId === segment.streamId && item.start <= start && item.end >= end)
    return sentence && !analysisOf(sentence) ? sentence : undefined
  }, [analysisOf, sentences])

  const ui: ReactNode = <>
    <span className="visually-hidden" role="status" lang="en">{spoken}</span>
    <Toast kind="info" message={active ? '点一下想看的那句' : null} duration={null} onClose={() => setPicking(null)}
      action={{ label: '取消', onClick: () => setPicking(null) }} className="sentence-pick-hint" />
    <Toast kind={slow ? 'info' : note?.kind ?? 'info'} message={slow ? '正在记下这一句' : note?.message ?? null} token={note} duration={slow ? null : NOTE_MS}
      action={slow ? undefined : note?.action} onClose={() => setNote(null)} className="sentence-wish-note" />
  </>
  return {
    ui,
    ready: sentences.length > 0,
    /** 这一组有没有能选的句子；没有就不出「想看某句的分析」。 */
    canPick: (groupId: string) => sentences.some(sentence => sentence.groupId === groupId),
    startPick: (groupId: string) => {
      onPickStart()
      setNote(null)
      setPicking({ groupId, sentences })
    },
    /** 选中的这一段落在一句还没有分析的话里：能提、正在记、提过了。选的不是一句、已经有分析，是 null。 */
    stateOf: (segments: readonly MappedSegment[]): WishState | null => {
      const sentence = sentenceOf(segments)
      if (!sentence) return null
      return mine?.has(sentence.key) ? 'done' : saving?.key === sentence.key ? 'saving' : 'ask'
    },
    ask: (segments: readonly MappedSegment[]) => {
      const sentence = sentenceOf(segments)
      if (!sentence) return
      setMarked(sentence)
      void save(sentence, true)
    },
  }
}
