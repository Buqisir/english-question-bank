import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { wordAtSelection } from '../../../../../shared/paper-dictionary/wordToken.mjs'
import { SENSE_DEBOUNCE_MS } from '../../../../../shared/paper-dictionary/constants.mjs'
import { createLectureFocusGate } from '../../../../../shared/paper-selection/lectureFocusGate.mjs'
import { buildSelectionSourceFromConsumption } from '../../../../../shared/paper-selection/sourceProjection.mjs'
import type { WholePaperConsumption } from '../../paper-intelligence/canonicalConsumptionClient.ts'
import {
  fetchPaperDictionaryStatus,
  isExtraEntry,
  requestPaperDictionaryLookup,
  requestPaperDictionarySense,
  type OtterEntry,
  type OtterPhraseHit,
  type PaperVocabReport,
  type PaperDictionaryResponse,
  type PaperDictionaryStatus,
} from '../../../services/paperDictionary.ts'
import {
  fetchPaperTranslationStatus,
  requestPaperTranslation,
  type PaperTranslationResultItem,
  type PaperTranslationStatus,
} from '../../../services/paperTranslation.ts'
import { BlankLeakNote, DictionaryFallback, SentencePhrases, dictionaryCopyText, type DictionarySenseState } from './DictionaryCard'
import { isNameOnly, nameSurfaceOf } from '../../dictionary/nameCard'
import { usualSenseOf } from '../../dictionary/usualSense'
import { NAME_KIND_LABELS, WORD_ALONE_LABEL, WORD_HERE_LABEL, type BlankAnswerState } from '../../dictionary/otterLabels'
import { DictionaryEntry } from '../../dictionary/DictionaryEntry'
import { breakdownContextOf, notFoundText, precedingWordOf } from '../../dictionary/breakdownContext'
import { WordBreakdown } from '../../dictionary/WordBreakdown'
import { Button } from '../../../shared-ui/Button'
import { Menu } from '../../../shared-ui/Menu'
import { Notice } from '../../../shared-ui/Notice'
import { DockedSheet, type DockedSheetSnap } from '../../../shared-ui/DockedSheet'
import { useClipboardCopy } from '../../../hooks/useClipboardCopy'
import { stopDictionaryAudio } from './dictionaryAudio'
import { backOriginState } from '../../../components/backOrigin'
import { createPageTranslationCache } from './pageCache'
import { sentenceKey, unpackAnalysis, type LongSentence } from '../../../../../shared/sentence-analysis/premade.mjs'
import { validateSentenceAnalysis } from '../../../../../shared/sentence-analysis/validate.mjs'
import type { SentenceAnalysisV1, SentenceTarget } from '../../../../../shared/sentence-analysis/types.d.mts'
import { mapDomRangeToSegments, selectionRange, streamRangeToDomRange } from './mapDomSelection'
import { SelectionOverlay, type SelectionOverlayPhase } from './SelectionOverlay'
import { litWordAt, paintAnchors, paintLookupWord, paintVocabMarks, readFocusWordTarget, scrollWordIntoBand, showFocusWord, type FocusWordTarget } from './focusWord'
import { vocabMarksOf, vocabVerdictAt, type VocabLit } from './vocabMarks'
import { NotebookAddButton } from '../../vocabulary-notebook/NotebookAddButton.tsx'
import { SENTENCE_ANALYSIS_ENABLED, SENTENCE_ANALYSIS_MODE } from './sentence-analysis/flag'
import { paperTextSize } from './sentence-analysis/paperTextSize'
import { createSentenceAnalysisProvider, SentenceAnalysisRequestError } from './sentence-analysis/provider'
import { analysisButtonEligible, resolveTarget } from './sentence-analysis/resolveTarget'
import { SentenceAnalysisCard, type SentenceAnalysisCardStatus } from './sentence-analysis/SentenceAnalysisCard'
import { focusCardAnchor, liftAboveSheet } from '../reading-cards/cardAnchor.ts'
import { useSentenceWishes } from '../sentence-wishes/useSentenceWishes.tsx'
import type { TranscriptLongSentences } from '../long-sentences/TranscriptLongSentence.tsx'
import { useLongSentences } from '../long-sentences/useLongSentences.tsx'
import { CARD_MARK_SELECTOR } from '../../../shared-ui/cardMarkHost'
import './selectionOverlay.css'
import './sentence-analysis/sentenceAnalysis.css'
import { errorText } from '../../shared/errorCopy'

const sentenceAnalysisProvider = createSentenceAnalysisProvider(SENTENCE_ANALYSIS_MODE)

type SelectionSenseState = DictionarySenseState | { status: 'otter'; senseId: string }

let translationStatusCache: PaperTranslationStatus | 'unavailable' | null = null
let translationStatusInflight: Promise<PaperTranslationStatus | 'unavailable'> | null = null
let dictionaryStatusCache: PaperDictionaryStatus | 'unavailable' | null = null
let dictionaryStatusInflight: Promise<PaperDictionaryStatus | 'unavailable'> | null = null

function loadTranslationStatus() {
  if (translationStatusCache) return Promise.resolve(translationStatusCache)
  if (translationStatusInflight) return translationStatusInflight
  translationStatusInflight = fetchPaperTranslationStatus()
    .then((status) => {
      translationStatusCache = status
      return status
    })
    .catch(() => {
      translationStatusCache = 'unavailable'
      return 'unavailable' as const
    })
    .finally(() => {
      translationStatusInflight = null
    })
  return translationStatusInflight
}

function loadDictionaryStatus() {
  if (dictionaryStatusCache) return Promise.resolve(dictionaryStatusCache)
  if (dictionaryStatusInflight) return dictionaryStatusInflight
  dictionaryStatusInflight = fetchPaperDictionaryStatus()
    .then((status) => {
      dictionaryStatusCache = status
      return status
    })
    .catch(() => {
      dictionaryStatusCache = 'unavailable'
      return 'unavailable' as const
    })
    .finally(() => {
      dictionaryStatusInflight = null
    })
  return dictionaryStatusInflight
}

// BUB-332：报错一律交给 errorCopy 换成中文，不显示 error.message（not_authenticated、Failed to fetch、服务器英文原话）。
function teacherFacingError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return ''
  if (error instanceof Error && error.name === 'AbortError') return ''
  return errorText(error)
}

// 手机上词条卡改成底部抽屉（獭獭词典第 3 期）：和听力题本的 DockedSheet 同一个构件，不挡卷面、不锁焦点。
const SHEET_QUERY = '(max-width: 640px)'
function subscribeNarrow(onChange: () => void) {
  const query = window.matchMedia(SHEET_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const narrowSnapshot = () => window.matchMedia(SHEET_QUERY).matches

const LONG_PRESS_MS = 400
const noAnswers = () => false
const noLecture = (): BlankAnswerState => 'none'
const noop = () => {}
const noLabel = () => ''

function isSameRange(a: Range | null, b: Range | null): boolean {
  return Boolean(a && b && a.startContainer === b.startContainer && a.startOffset === b.startOffset
    && a.endContainer === b.endContainer && a.endOffset === b.endOffset)
}

type SelectionAction = 'dictionary' | 'lookup' | 'toolbar'

type Snapshot = {
  generation: number
  action: SelectionAction
  range: Range
  sourceRevision: string
  paperId: string
  policyKey: string
  promptVersion: string
  segments: Array<{ streamId: string; start: number; end: number; selectedText: string }>
  anchor: { x: number; y: number } | null
  word: boolean
  /** 认出的词比选中的两头各多几个字（p. m. 只选中 m）。 */
  extend?: { before: number; after: number }
  /** 2.5 m、20th：只有释义，不给「加入生词本」。 */
  number?: boolean
  phraseProbe?: boolean
  analysisEligible: boolean
  input: 'pointer' | 'keyboard'
  /** 选中单词后直接打开的词条卡：Esc 直接关掉，没有「查词」键可退回。 */
  direct?: boolean
}

function translationCacheKey(current: Snapshot, segment: Snapshot['segments'][number]) {
  return JSON.stringify({
    paperId: current.paperId,
    sourceRevision: current.sourceRevision,
    policyKey: current.policyKey,
    segment,
  })
}

function chooseAction({
  word,
  translationEnabled,
  dictionaryAvailable,
  analysisEligible,
}: {
  word: boolean
  translationEnabled: boolean
  dictionaryAvailable: boolean
  analysisEligible: boolean
}): SelectionAction | 'none' {
  if (word && dictionaryAvailable) return 'lookup'
  if (translationEnabled) return 'toolbar'
  if (!word && analysisEligible) return 'toolbar'
  return 'none'
}

export function usePaperSelectionTranslation({
  paperId,
  consumption,
  hostRef,
  onReport,
  vocabReport,
  vocabLit = null,
  onLookup,
  longOn,
  answersShown = noAnswers,
  blankAnswers = noLecture,
  holdPaper,
  releasePaper,
  wishLabel,
  onShowAnswers,
  onShowBlankAnswer,
  linkedSentence,
  onLinkedSentenceOpen,
}: {
  paperId: string
  consumption: WholePaperConsumption | null
  hostRef: { current: HTMLElement | null }
  /** 「报告这里有错」（成员纠错，T3）：带上选中的原文和它所在的题组。不给就不放这一项。 */
  onReport?: (input: { groupId: string; quote: string; trigger: HTMLElement | null }) => void
  /** 词汇报告：读到了才有。查词卡按选中的那一处取身份，不等它。 */
  vocabReport?: PaperVocabReport | null
  /** 「词汇显色」开着哪一类；null 是关着。 */
  vocabLit?: VocabLit | null
  /** 第一次出词卡：去取词汇报告。 */
  onLookup?: () => void
  /** 「长难句」开关：开着才在句尾放荧光笔。不给就整件不做，也不去取。 */
  longOn?: boolean
  /** 这一篇的答案显出来没有：带空的长难句，分析里写着答案，显了才给看。 */
  answersShown?: (groupId: string) => boolean
  /** 这几个空（题号；空数组是整篇）的答案在讲评里露出来没有（BUB-765）：露了，小卡才列会写出答案的释义。不给就当没有讲评可开。 */
  blankAnswers?: (groupId: string, nos: readonly string[]) => BlankAnswerState
  /** 句子分析卡开着时占着卷面（词汇显色先不画），关了放开。 */
  holdPaper?: (who: 'analysis' | 'pick') => void
  releasePaper?: (who: 'analysis' | 'pick') => void
  /** 「想看某句的分析」（BUB-739）回信里写的「卷名 阅读 D」。不给就没有这件事。 */
  wishLabel?: (groupId: string) => string
  /** 打开这一组的讲评，让答案显出来：带空的句子显了答案才能看分析。 */
  onShowAnswers?: (groupId: string) => void
  /** 点小卡里「打开讲评……」「显示答案后……」那一句（BUB-765）。 */
  onShowBlankAnswer?: (groupId: string, nos: readonly string[]) => void
  /** 地址里带来的那一句（个人空间「你想看的那句写好了」）：分析取到了就打开。 */
  linkedSentence?: string | null
  onLinkedSentenceOpen?: () => void
}) {
  const [status, setStatus] = useState<PaperTranslationStatus | null | undefined>(undefined)
  const [dictionaryStatus, setDictionaryStatus] = useState<PaperDictionaryStatus | null | undefined>(undefined)
  const [phase, setPhase] = useState<SelectionOverlayPhase | 'idle'>('idle')
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [translation, setTranslation] = useState('')
  const [results, setResults] = useState<PaperTranslationResultItem[]>([])
  const [taskMode, setTaskMode] = useState<'contextual-fragment' | 'selected-text'>('contextual-fragment')
  const [errorMessage, setErrorMessage] = useState('')
  const [liveMessage, setLiveMessage] = useState('')
  const [dictionaryResult, setDictionaryResult] = useState<PaperDictionaryResponse | null>(null)
  const [lookupState, setLookupState] = useState<'loading' | 'ready'>('loading')
  const [lookupError, setLookupError] = useState('')
  const [fullEntryOpen, setFullEntryOpen] = useState(false)
  const [restoreQuickFocus, setRestoreQuickFocus] = useState(false)
  const [sense, setSense] = useState<SelectionSenseState>({ status: 'loading' })
  const narrow = useSyncExternalStore(subscribeNarrow, narrowSnapshot, () => false)
  const [sheetSnap, setSheetSnap] = useState<DockedSheetSnap>('peek')
  const [playErrorId, setPlayErrorId] = useState('')
  const { state: copyState, copied, error: copyError, copy, reset: resetCopy } = useClipboardCopy()
  const [analysisState, setAnalysisState] = useState<SentenceAnalysisCardStatus>('loading')
  const [analysisResult, setAnalysisResult] = useState<SentenceAnalysisV1 | null>(null)
  const [analysisTarget, setAnalysisTarget] = useState<SentenceTarget | null>(null)
  const [analysisExpanded, setAnalysisExpanded] = useState(false)
  const [analysisError, setAnalysisError] = useState('')
  const [analysisReject, setAnalysisReject] = useState<'cross-sentence' | 'too-long'>('cross-sentence')
  const generationRef = useRef(0)
  const openedPhraseRef = useRef<number | null>(null)
  const snapshotRef = useRef<Snapshot | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const lookupAbortRef = useRef<AbortController | null>(null)
  const senseAbortRef = useRef<AbortController | null>(null)
  const analysisAbortRef = useRef<AbortController | null>(null)
  const [analysisRange, setAnalysisRange] = useState<Range | null>(null)
  /** 开着的是哪一句预制的分析；null 是没开，或者开的是现算的。 */
  const [analysisId, setAnalysisId] = useState<string | null>(null)
  const analysisMarkRef = useRef<HTMLElement | null>(null)
  /** 开着的分析卡讲的是讲评栏录音稿里的一句，不在卷面上。 */
  const [analysisOffPaper, setAnalysisOffPaper] = useState(false)
  const analysisEscapeRef = useRef<(() => boolean) | null>(null)
  const phaseRef = useRef<SelectionOverlayPhase | 'idle'>('idle')
  const senseTimerRef = useRef<number | null>(null)
  const pointerInsideRef = useRef(false)
  const pointerSelectingRef = useRef(false)
  const pendingAnchorRef = useRef<{ x: number; y: number } | null>(null)
  const lastInputRef = useRef<'pointer' | 'keyboard'>('pointer')
  const pointerKindRef = useRef('')
  const dismissedRangeRef = useRef<Range | null>(null)
  const pressRef = useRef<{ at: number; range: Range | null }>({ at: 0, range: null })
  const closedByPressRef = useRef(false)
  // 选中是替老师点出来的（点了亮着的词）：关掉词卡就清掉。自己拖出来、双击出来的选中照旧留着。
  const litPickRef = useRef(false)
  const pageCacheRef = useRef(createPageTranslationCache())
  const source = useMemo(() => {
    if (!consumption) return null
    try {
      return buildSelectionSourceFromConsumption(consumption)
    } catch {
      return null
    }
  }, [consumption])

  useEffect(() => {
    phaseRef.current = phase
  }, [phase])

  const vocabMarks = useMemo(() => (vocabReport && source ? vocabMarksOf(vocabReport, source) : null), [vocabReport, source])
  const askForReport = useEffectEvent(() => onLookup?.())
  const cardOpen = phase === 'dictionary'
  useEffect(() => { if (cardOpen) askForReport() }, [cardOpen])
  // 换卷时卷面容器会先卸掉、过一会儿才挂回来，报告可能先到：每次渲染后认一遍，挂回来就补画。
  const [paper, setPaper] = useState<HTMLElement | null>(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 就是要每次渲染后比一次；认到同一个就不再更新
  useLayoutEffect(() => {
    if (hostRef.current !== paper) setPaper(hostRef.current)
  })
  // 标色：卷面重画（开合讲评、换手机布局、字体到了重新分页）后原来的 Range 会落空，正文节点一变就重画一次。
  useEffect(() => {
    if (!vocabLit || !vocabMarks || !source || !paper) return
    let clear = paintVocabMarks(vocabMarks, vocabLit, source, paper)
    let frame = 0
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => { clear(); clear = paintVocabMarks(vocabMarks, vocabLit, source, paper) })
    })
    observer.observe(paper, { childList: true, subtree: true, characterData: true })
    return () => { observer.disconnect(); cancelAnimationFrame(frame); clear() }
  }, [paper, source, vocabLit, vocabMarks])
  // 亮着颜色的词单击就查（BUB-739，Owner 2026-12-28），等于替老师选中它；没颜色的照旧双击。
  // 拖选、连点、按着修饰键不插手。在捕获阶段拦下，同一下不再去点题、开讲评。
  useEffect(() => {
    const host = paper
    if (!vocabLit || !vocabMarks || !host) return undefined
    let down: PointerEvent | null = null
    let frame = 0
    let hot: Element | null = null
    const wordUnder = (event: MouseEvent) => {
      const target = event.target
      return target instanceof Element && !target.closest(`${CARD_MARK_SELECTOR}, a, button`) ? litWordAt(vocabLit, target, event.clientX, event.clientY) : null
    }
    const cool = () => { hot?.removeAttribute('data-vocab-hot'); hot = null }
    const onDown = (event: PointerEvent) => { down = event; litPickRef.current = false }
    const onClick = (event: MouseEvent) => {
      const from = down
      down = null
      if (!from || event.detail !== 1 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
        || Math.hypot(event.clientX - from.clientX, event.clientY - from.clientY) > 4) return
      const range = wordUnder(event)
      const selection = window.getSelection()
      if (!range || !selection) return
      event.preventDefault()
      event.stopPropagation()
      selection.removeAllRanges()
      selection.addRange(range.cloneRange())
      litPickRef.current = true
    }
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const next = event.buttons === 0 && wordUnder(event) ? event.target as Element : null
        if (next === hot) return
        cool()
        hot = next
        hot?.setAttribute('data-vocab-hot', '')
      })
    }
    const onLeave = () => { cancelAnimationFrame(frame); cool() }
    host.addEventListener('pointerdown', onDown, true)
    host.addEventListener('click', onClick, true)
    host.addEventListener('pointermove', onMove)
    host.addEventListener('pointerleave', onLeave)
    return () => {
      onLeave()
      host.removeEventListener('pointerdown', onDown, true)
      host.removeEventListener('click', onClick, true)
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
    }
  }, [paper, vocabLit, vocabMarks])
  // 点 p. m. 的 m：整个缩写都标出来，词卡关掉就清。
  const lookedUp = phase === 'dictionary' ? snapshot : null
  useEffect(() => (lookedUp?.extend
    && paintLookupWord(lookedUp.range, lookedUp.extend.before, lookedUp.extend.after, lookedUp.segments[0].selectedText)) || undefined, [lookedUp])

  // 从词条页跳回来时标出那个词（focusWord.ts）。卷面分页可能比选区投影晚到，最多等 4 秒。
  const focusWordKey = source ? `${paperId}\n${source.sourceRevision}` : ''
  useEffect(() => {
    const target = readFocusWordTarget(new URLSearchParams(window.location.search))
    if (!source || !target) return undefined
    let clear: (() => void) | null = null
    let frame = 0
    const deadline = performance.now() + 4000
    const attempt = () => {
      const host = hostRef.current
      clear = host ? showFocusWord(source, host, target) : null
      if (!clear && performance.now() < deadline) frame = window.setTimeout(attempt, 120)
    }
    frame = window.setTimeout(attempt, 60)
    return () => {
      window.clearTimeout(frame)
      clear?.()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 每份卷每个版本只标一次
  }, [focusWordKey])

  const [gate] = useState(() => createLectureFocusGate({
    isNonCollapsedSelection: () => {
      const selection = window.getSelection()
      return Boolean(selection && !selection.isCollapsed)
    },
  }))

  const clearSenseTimer = useCallback(() => {
    if (senseTimerRef.current != null) {
      window.clearTimeout(senseTimerRef.current)
      senseTimerRef.current = null
    }
  }, [])

  const cancelPendingWork = useCallback(() => {
    generationRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    lookupAbortRef.current?.abort()
    lookupAbortRef.current = null
    senseAbortRef.current?.abort()
    senseAbortRef.current = null
    analysisAbortRef.current?.abort()
    analysisAbortRef.current = null
    clearSenseTimer()
    stopDictionaryAudio()
    snapshotRef.current = null
    pointerInsideRef.current = false
    resetCopy()
  }, [clearSenseTimer, resetCopy])

  // Pure state setters only: also runs during render when the reset key changes.
  const clearOverlayState = useCallback(() => {
    setAnalysisRange(null)
    setAnalysisId(null)
    setAnalysisOffPaper(false)
    setResults([])
    setPhase('idle')
    setSnapshot(null)
    setTranslation('')
    setErrorMessage('')
    setLiveMessage('')
    setDictionaryResult(null)
    setFullEntryOpen(false)
    setRestoreQuickFocus(false)
    setLookupError('')
    setPlayErrorId('')
    setAnalysisResult(null)
    setAnalysisTarget(null)
    setAnalysisError('')
    setAnalysisExpanded(false)
  }, [])

  const lastInputSource = useCallback(() => lastInputRef.current, [])

  const close = useCallback(() => {
    cancelPendingWork()
    clearOverlayState()
  }, [cancelPendingWork, clearOverlayState])

  const dismissSelection = useCallback(() => {
    if (litPickRef.current) window.getSelection()?.removeAllRanges()
    litPickRef.current = false
    const liveRange = selectionRange()
    dismissedRangeRef.current = liveRange ? liveRange.cloneRange() : null
    close()
  }, [close])

  const resetKey = JSON.stringify([paperId, source?.sourceRevision ?? null, status?.enabled ?? null, status?.promptVersion ?? null, status?.contextPolicy ?? null])
  const [settledResetKey, setSettledResetKey] = useState(resetKey)
  const paperKey = `${paperId}\n${source?.sourceRevision ?? ''}`
  const [settledPaperKey, setSettledPaperKey] = useState(paperKey)
  if (settledResetKey !== resetKey) {
    setSettledResetKey(resetKey)
    setSettledPaperKey(paperKey)
    // 翻译状态是第一次碰卷面才去取的，到得晚：预制的分析不靠它，点开的卡不跟着收。
    if (!analysisId || settledPaperKey !== paperKey) clearOverlayState()
  }
  useLayoutEffect(() => {
    pageCacheRef.current.clear()
    cancelPendingWork()
  }, [cancelPendingWork, resetKey])
  // 等双击窗口的那次点题只在换卷或换版本时作废，不跟着划词状态一起清：翻译状态是第一次碰卷面才去取的，
  // 到了就会重置划词，以前顺手把触屏上第一次点题也取消了（BUB-622）。
  useLayoutEffect(() => () => gate.cancelPending(), [gate, paperId, source?.sourceRevision])

  useEffect(() => {
    return () => {
      generationRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
      lookupAbortRef.current?.abort()
      lookupAbortRef.current = null
      senseAbortRef.current?.abort()
      senseAbortRef.current = null
      analysisAbortRef.current?.abort()
      analysisAbortRef.current = null
      clearSenseTimer()
      stopDictionaryAudio()
      snapshotRef.current = null
      gate.cancelPending()
    }
  }, [clearSenseTimer, gate])

  const runTranslate = useCallback(async (current: Snapshot) => {
    const generation = current.generation
    if (snapshotRef.current !== current || generationRef.current !== generation) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const isCurrent = () => !controller.signal.aborted
      && generationRef.current === generation && abortRef.current === controller
    const cacheKeys = current.segments.map((segment) => translationCacheKey(current, segment))
    const items: PaperTranslationResultItem[] = current.segments.map((segment, segmentIndex) => {
      const cached = pageCacheRef.current.get<PaperTranslationResultItem>(cacheKeys[segmentIndex])
      return cached?.status === 'ok'
        ? { ...cached, segmentIndex, selectedText: segment.selectedText }
        : { segmentIndex, status: 'error', selectedText: segment.selectedText, retryable: true }
    })
    const pending = items.filter((item) => item.status !== 'ok').map((item) => item.segmentIndex)
    const finish = () => {
      if (!isCurrent()) return
      const ok = items.filter((item) => item.status === 'ok')
      const failed = items.filter((item) => item.status === 'error')
      setResults(items.slice())
      setTranslation(ok.map((item) => item.translation).join('\n'))
      setTaskMode(ok.some((item) => item.taskMode === 'selected-text') ? 'selected-text' : 'contextual-fragment')
      setErrorMessage(failed[0]?.message || '')
      setPhase(ok.length > 0 ? 'result' : 'error')
      setLiveMessage(failed.length === 0 ? '翻译完成' : (ok.length > 0 ? '部分翻译完成' : '翻译失败'))
    }
    if (pending.length === 0) {
      finish()
      abortRef.current = null
      return
    }
    setResults(items.filter((item) => item.status === 'ok'))
    setPhase('loading')
    setLiveMessage('正在翻译')
    try {
      const response = await requestPaperTranslation({
        paperId: current.paperId,
        sourceRevision: current.sourceRevision,
        segments: pending.map((index) => current.segments[index]),
      }, undefined, controller.signal)
      if (!isCurrent()) return
      if (response.sourceRevision !== current.sourceRevision || !Array.isArray(response.results)) {
        throw new Error('试卷来源或翻译响应已变化，请重新选择后再翻译')
      }
      for (const [requestIndex, segmentIndex] of pending.entries()) {
        const matches = response.results.filter((item) => item.segmentIndex === requestIndex)
        const item = matches.length === 1 ? matches[0] : undefined
        const valid = item?.status === 'ok' && typeof item.translation === 'string' && item.translation.trim() !== ''
        items[segmentIndex] = valid ? {
          ...item,
          status: 'ok',
          segmentIndex,
          selectedText: current.segments[segmentIndex].selectedText,
        } : {
          segmentIndex,
          status: 'error',
          selectedText: current.segments[segmentIndex].selectedText,
          code: item?.code || 'TRANSLATION_INCOMPLETE',
          message: item?.message || '这段文字暂时未能正确翻译，请重试或重新选择',
          retryable: item?.retryable ?? true,
        }
        if (valid && response.promptVersion === current.promptVersion) {
          pageCacheRef.current.set(cacheKeys[segmentIndex], items[segmentIndex])
        }
      }
      finish()
    } catch (error) {
      if (!isCurrent()) return
      for (const segmentIndex of pending) {
        items[segmentIndex] = {
          ...items[segmentIndex],
          status: 'error',
          message: teacherFacingError(error),
          retryable: true,
        }
      }
      finish()
    } finally {
      if (abortRef.current === controller) abortRef.current = null
    }
  }, [])

  const runLookup = useCallback(async (current: Snapshot) => {
    const generation = current.generation
    lookupAbortRef.current?.abort()
    const controller = new AbortController()
    lookupAbortRef.current = controller
    const segment = current.segments[0]
    const isCurrent = () => !controller.signal.aborted && snapshotRef.current?.generation === generation
    const cacheKey = JSON.stringify({
      kind: 'dictionary',
      version: dictionaryStatus?.dictionaryVersion || '',
      paperId: current.paperId,
      sourceRevision: current.sourceRevision,
      segments: current.segments,
    })
    const announce = (message: string) => {
      if (snapshotRef.current?.action === 'dictionary') setLiveMessage(message)
    }
    const cached = pageCacheRef.current.get<PaperDictionaryResponse>(cacheKey)
    if (cached?.selectedText === segment?.selectedText) {
      if (!isCurrent()) return
      setDictionaryResult(cached)
      setLookupError('')
      setLookupState('ready')
      announce(cached.status === 'not-found' ? '词典未收录这个词' : '词典已打开')
      return
    }
    setLookupState('loading')
    setLookupError('')
    setDictionaryResult(null)
    try {
      const response = await requestPaperDictionaryLookup({
        paperId: current.paperId,
        sourceRevision: current.sourceRevision,
        segments: current.segments,
      }, undefined, controller.signal)
      if (!isCurrent()) return
      if (response.selectedText !== segment.selectedText || response.sourceRevision !== current.sourceRevision) {
        throw new Error('试卷来源已更新，请重新选择')
      }
      // 这一处没查完的不留：下次点同一个词再查。
      if (!response.placePending) pageCacheRef.current.set(cacheKey, response)
      setDictionaryResult(response)
      setLookupState('ready')
      announce(response.status === 'not-found' ? '词典未收录这个词' : '词典已打开')
    } catch (error) {
      if (!isCurrent()) return
      const message = teacherFacingError(error)
      if (!message) return
      setLookupState('ready')
      setLookupError(message === '这段文字暂时未能正确翻译，请重试或重新选择' ? '词典暂时无法查询' : message)
    } finally {
      if (lookupAbortRef.current === controller) lookupAbortRef.current = null
    }
  }, [dictionaryStatus?.dictionaryVersion])

  const runSense = useCallback(async (current: Snapshot, entry?: OtterEntry | null) => {
    if (!dictionaryStatus?.sensePick?.enabled) {
      setSense({ status: 'unavailable', message: '本文义暂不可用' })
      return
    }
    const generation = current.generation
    senseAbortRef.current?.abort()
    const controller = new AbortController()
    senseAbortRef.current = controller
    const segment = current.segments[0]
    const isCurrent = () => !controller.signal.aborted && generationRef.current === generation
    if (!segment) return
    const cacheKey = JSON.stringify({
      kind: 'sense',
      version: dictionaryStatus.dictionaryVersion || '',
      paperId: current.paperId,
      sourceRevision: current.sourceRevision,
      segment,
      otter: entry ? [entry.entryId, entry.version] : undefined,
    })
    const cached = pageCacheRef.current.get<SelectionSenseState>(cacheKey)
    if (cached?.status === 'ok' || cached?.status === 'unavailable' || cached?.status === 'otter') {
      if (!isCurrent()) return
      setSense(cached)
      return
    }
    setSense({ status: 'loading' })
    try {
      const response = await requestPaperDictionarySense({
        paperId: current.paperId,
        sourceRevision: current.sourceRevision,
        segments: [segment],
      }, undefined, controller.signal)
      if (!isCurrent()) return
      if (response.selectedText !== segment.selectedText || response.sourceRevision !== current.sourceRevision) {
        throw new Error('试卷来源已更新，请重新选择')
      }
      if (entry) {
        const picked = entry.senses.find(item => item.senseId === response.otterSenseId)
        if (response.status === 'ok' && picked) {
          const next = { status: 'otter', senseId: picked.senseId } as const
          pageCacheRef.current.set(cacheKey, next)
          setSense(next)
        }
        return
      }
      let next: DictionarySenseState
      if (response.status === 'ok' && response.phrase) {
        next = { status: 'ok', text: `${response.phrase.text}：${response.phrase.gloss}`, matchKey: null }
      } else if (response.status === 'ok' && response.match) {
        const { entryId, posGroupIndex, senseId } = response.match
        next = { status: 'ok', text: response.match.gloss, matchKey: `${entryId}\n${posGroupIndex}\n${senseId}` }
      } else {
        next = { status: 'unavailable', message: '这句话里的意思暂未能确定' }
      }
      pageCacheRef.current.set(cacheKey, next)
      setSense(next)
    } catch (error) {
      if (!isCurrent() || entry) return
      const code = (error as { code?: string }).code
      const message = teacherFacingError(error)
      if (!message) return
      if (code === 'SENSE_UNAVAILABLE' || code === 'not_authenticated') {
        setSense({ status: 'unavailable', message: code === 'not_authenticated' ? '请先登录后再查词' : message })
        return
      }
      setSense({ status: 'error', message })
    } finally {
      if (senseAbortRef.current === controller) senseAbortRef.current = null
    }
  }, [dictionaryStatus])

  const scheduleSense = useCallback((current: Snapshot, entry?: OtterEntry | null) => {
    clearSenseTimer()
    if (!dictionaryStatus?.sensePick?.enabled) return
    senseTimerRef.current = window.setTimeout(() => {
      senseTimerRef.current = null
      if (generationRef.current !== current.generation) return
      void runSense(current, entry)
    }, SENSE_DEBOUNCE_MS)
  }, [clearSenseTimer, dictionaryStatus, runSense])

  const { located: writtenSentences, shown: longSentences, marks: longSentenceMarks, stored: storedSentences } = useLongSentences({
    paperId, source, hostRef, enabled: longOn !== undefined, marksShown: Boolean(longOn), answersShown, openId: analysisId,
    onToggle: ({ id, host, keyboard, openAtPress }) => {
      if (openAtPress === id) {
        dismissSelection()
        return
      }
      openAnalysis(id, { mark: host, keyboard })
    },
  })
  const hasLongSentences = longSentences.length > 0
  // 讲评收起，带空的那一句又不能看了；换了讲评、换了卷也一样。
  if (analysisId && !analysisOffPaper && !longSentences.some(({ placed }) => placed.sentence.id === analysisId)) clearOverlayState()
  const analysisOf = useCallback((segments: Snapshot['segments']): string | null => {
    const [segment] = segments
    if (segments.length !== 1 || !segment) return null
    return longSentences.find(({ placed }) => placed.streamId === segment.streamId && placed.start <= segment.start && placed.end >= segment.end)
      ?.placed.sentence.id ?? null
  }, [longSentences])
  /** 开一张预制的分析卡。不发请求：分析已经跟着卷子取回来了。 */
  const showAnalysis = useCallback(({ sentence, streamId, start, end, range, mark, keyboard, offPaper = false }: {
    sentence: LongSentence; streamId: string; start: number; end: number; range: Range; mark: HTMLElement | null; keyboard: boolean; offPaper?: boolean
  }) => {
    if (!source) return false
    cancelPendingWork()
    window.getSelection()?.removeAllRanges()
    const target: SentenceTarget = { paperId, sourceRevision: source.sourceRevision, streamId, start, end, sentenceText: sentence.text }
    const next: Snapshot = {
      generation: generationRef.current, action: 'toolbar', range, sourceRevision: source.sourceRevision, paperId, policyKey: '', promptVersion: '',
      segments: [{ streamId, start, end, selectedText: sentence.text }], anchor: null, word: false, analysisEligible: true, input: keyboard ? 'keyboard' : 'pointer',
    }
    clearOverlayState()
    snapshotRef.current = next
    analysisMarkRef.current = mark
    setSnapshot(next)
    setAnalysisId(sentence.id)
    setAnalysisOffPaper(offPaper)
    setAnalysisRange(range)
    setAnalysisTarget(target)
    setAnalysisResult(unpackAnalysis(sentence, target))
    setAnalysisState('ok')
    setPhase('sentence-analysis')
    setLiveMessage('句子分析已打开')
    return true
  }, [cancelPendingWork, clearOverlayState, paperId, source])
  /** 打开卷面上这一句的分析。 */
  const openAnalysis = useCallback((id: string, { mark = null, keyboard = false }: { mark?: HTMLElement | null; keyboard?: boolean } = {}) => {
    const placed = longSentences.find(spot => spot.placed.sentence.id === id)?.placed
    const host = hostRef.current
    const range = placed && source && host ? streamRangeToDomRange(source, host, placed.streamId, placed.start, placed.end) : null
    if (!placed || !range) return false
    return showAnalysis({ ...placed, range, mark, keyboard })
  }, [hostRef, longSentences, showAnalysis, source])
  // 讲评栏录音稿里的句子：听力原文不在卷面上，按整句文字认，卡和卷面同一张。
  const transcriptByKey = useMemo(() => {
    const placed = new Set(writtenSentences.map(({ placed: { sentence } }) => sentence.id))
    return new Map((storedSentences ?? []).filter(sentence => sentence.shown === undefined && !placed.has(sentence.id))
      .map(sentence => [sentenceKey(sentence.text), sentence]))
  }, [storedSentences, writtenSentences])
  const findTranscriptSentence = useCallback((text: string) => transcriptByKey.get(sentenceKey(text)) ?? null, [transcriptByKey])
  const written = useMemo(() => writtenSentences.map(({ placed }) => placed), [writtenSentences])
  const showSentence = useCallback((id: string) => {
    const placed = longSentences.find(spot => spot.placed.sentence.id === id)?.placed
    const host = hostRef.current
    const range = placed && source && host ? streamRangeToDomRange(source, host, placed.streamId, placed.start, placed.end) : null
    if (!range) return false
    scrollWordIntoBand(range)
    return openAnalysis(id)
  }, [hostRef, longSentences, openAnalysis, source])
  const wishes = useSentenceWishes({
    paperId, source, hostRef, enabled: Boolean(wishLabel), analyses: written, stored: storedSentences, openAnalysis: showSentence,
    showAnswers: onShowAnswers ?? noop, labelOf: wishLabel ?? noLabel, onPickStart: () => {
      window.getSelection()?.removeAllRanges()
      close()
    }, hold: holdPaper, release: releasePaper, linkedId: linkedSentence, onLinkedOpen: onLinkedSentenceOpen,
  })
  const closeAnalysis = () => {
    const mark = analysisMarkRef.current
    dismissSelection()
    if (mark?.isConnected) focusCardAnchor(mark, lastInputRef.current === 'keyboard')
  }
  // 分析卡开着：占住卷面，词汇显色先不画；关了放开。
  const analysisOpen = phase === 'sentence-analysis'
  useEffect(() => {
    if (!analysisOpen) return undefined
    holdPaper?.('analysis')
    return () => releasePaper?.('analysis')
  }, [analysisOpen, holdPaper, releasePaper])
  // 键盘从荧光笔打开的：卡挂在页面最后，Tab 走不到，焦点直接送进去。
  const openedByKeyboard = analysisId !== null && snapshot?.input === 'keyboard'
  useEffect(() => {
    if (openedByKeyboard) document.querySelector<HTMLElement>('.paper-sentence-analysis button')?.focus({ preventScroll: true })
  }, [openedByKeyboard, analysisId])

  const updateFromSelection = useCallback(() => {
    const host = hostRef.current
    if (!host || !source) {
      if (phase !== 'idle') close()
      return
    }
    if (status === undefined) {
      void loadTranslationStatus().then((next) => {
        setStatus(next === 'unavailable' ? null : next)
      })
    }
    if (dictionaryStatus === undefined) {
      void loadDictionaryStatus().then((next) => {
        setDictionaryStatus(next === 'unavailable' ? null : next)
      })
    }
    const translationEnabled = Boolean(status && status.enabled)
    const dictionaryAvailable = Boolean(dictionaryStatus?.available)
    const analysisOffered = SENTENCE_ANALYSIS_ENABLED || hasLongSentences || wishes.ready
    if (!analysisOffered && status === undefined && dictionaryStatus === undefined) return
    if (!analysisOffered && !translationEnabled && !dictionaryAvailable) {
      if (status === undefined || dictionaryStatus === undefined) return
      if (phase !== 'idle') close()
      return
    }
    const range = selectionRange()
    const overlay = document.querySelector('.paper-selection-overlay')
    if (range && overlay?.contains(range.commonAncestorContainer)) return
    if (range && document.querySelector('.otter-sheet')?.contains(range.commonAncestorContainer)) return
    if (isSameRange(dismissedRangeRef.current, range)) return
    dismissedRangeRef.current = null
    if (!range || !host.contains(range.commonAncestorContainer)) {
      const focusInside = Boolean(overlay?.contains(document.activeElement))
      if (!pointerInsideRef.current && !focusInside && (phase === 'toolbar' || phase === 'lookup')) close()
      return
    }
    const mapped = mapDomRangeToSegments(range, source, host)
    if (!mapped) {
      if (phase !== 'idle') close()
      return
    }
    let segments = mapped
    let word = false
    let extend: Snapshot['extend']
    let number = false
    if (mapped.length === 1) {
      const stream = source.streams.find((item) => item.streamId === mapped[0].streamId)
      const classified = stream
        ? wordAtSelection(stream.text, mapped[0].start, mapped[0].end)
        : null
      if (classified) {
        word = true
        number = Boolean(classified.number)
        extend = { before: mapped[0].start - classified.start, after: classified.end - mapped[0].end }
        segments = [{
          streamId: mapped[0].streamId,
          start: classified.start,
          end: classified.end,
          selectedText: classified.surface,
        }]
      }
    }
    const analysisEligible = analysisOf(segments) !== null || (SENTENCE_ANALYSIS_ENABLED && analysisButtonEligible(source, consumption, segments))
    const phraseProbe = !word && Boolean(dictionaryStatus?.phrasesAvailable)
      && (segments.length > 1 || /\S\s+\S/.test(segments[0].selectedText))
    const preferredAction = chooseAction({
      word,
      translationEnabled,
      dictionaryAvailable,
      analysisEligible: analysisEligible || (!word && wishes.stateOf(segments) !== null),
    })
    const action = preferredAction === 'none' && phraseProbe ? 'toolbar' : preferredAction
    if (action === 'lookup' && status === undefined) return
    if (action === 'none') {
      if (phase !== 'idle') close()
      return
    }
    const previous = snapshotRef.current
    const sameRange = Boolean(previous?.paperId === paperId && previous.sourceRevision === source.sourceRevision
      && previous.range.startContainer === range.startContainer && previous.range.startOffset === range.startOffset
      && previous.range.endContainer === range.endContainer && previous.range.endOffset === range.endOffset)
    const translationInFlight = phase === 'loading' || phase === 'result' || phase === 'error' || phase === 'dictionary' || phase === 'sentence-analysis'
    if (sameRange && previous && (previous.action === action || translationInFlight)
      && !(phase === 'toolbar' && phraseProbe && !previous.phraseProbe)) {
      pendingAnchorRef.current = null
      return
    }
    generationRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    lookupAbortRef.current?.abort()
    lookupAbortRef.current = null
    senseAbortRef.current?.abort()
    senseAbortRef.current = null
    analysisAbortRef.current?.abort()
    analysisAbortRef.current = null
    clearSenseTimer()
    stopDictionaryAudio()
    const next: Snapshot = {
      generation: generationRef.current,
      action,
      range: range.cloneRange(),
      sourceRevision: source.sourceRevision,
      paperId,
      policyKey: status
        ? JSON.stringify([status.promptVersion, status.contextPolicy, status.sourceProjectionVersion])
        : '',
      promptVersion: status?.promptVersion || '',
      segments,
      anchor: pendingAnchorRef.current,
      word,
      extend,
      number,
      phraseProbe,
      analysisEligible,
      input: lastInputRef.current,
    }
    pendingAnchorRef.current = null
    snapshotRef.current = next
    setSnapshot(next)
    setResults([])
    setTranslation('')
    setErrorMessage('')
    setDictionaryResult(null)
    setFullEntryOpen(false)
    setRestoreQuickFocus(false)
    setLookupError('')
    setPlayErrorId('')
    resetCopy()
    if (next.action === 'toolbar') {
      setPhase('toolbar')
      setLiveMessage(translationEnabled ? '已选中文字，可翻译' : '')
      if (phraseProbe) void runLookup(next)
      return
    }
    if (action === 'lookup') {
      // 选中即查（獭獭词典第 3 期）：选中一个完整单词直接出词条卡，不再经过「查词」键。
      const opened: Snapshot = { ...next, action: 'dictionary', direct: true }
      setSheetSnap('peek')
      snapshotRef.current = opened
      setSnapshot(opened)
      setSense({ status: 'loading' })
      setLookupState('loading')
      setPhase('dictionary')
      setLiveMessage('正在查词')
      void runLookup(opened)
      return
    }
  }, [analysisOf, clearSenseTimer, close, consumption, dictionaryStatus, hasLongSentences, hostRef, paperId, phase, runLookup, source, status, resetCopy, wishes])

  const shownSense = useMemo<DictionarySenseState>(() => {
    if (dictionaryResult?.optionClass) return { status: 'unavailable', message: '' }
    if (dictionaryStatus === undefined || sense.status === 'otter') return { status: 'loading' }
    if (!dictionaryStatus?.sensePick?.enabled) return { status: 'unavailable', message: '本文义暂不可用' }
    return sense
  }, [dictionaryResult, dictionaryStatus, sense])

  useEffect(() => {
    if (phase === 'toolbar' && snapshot && dictionaryResult?.otter?.kind === 'phrase'
      && openedPhraseRef.current !== snapshot.generation) {
      openedPhraseRef.current = snapshot.generation
      setPhase('dictionary')
      setLiveMessage('短语词典已打开')
    }
  }, [dictionaryResult, phase, snapshot])

  // Re-read the live DOM selection once the policies arrive, as if a selectionchange had fired.
  const refreshFromSelection = useEffectEvent(() => updateFromSelection())
  useEffect(() => {
    if (!SENTENCE_ANALYSIS_ENABLED && status === undefined && dictionaryStatus === undefined) return undefined
    let live = true
    queueMicrotask(() => {
      if (live) refreshFromSelection()
    })
    return () => {
      live = false
    }
  }, [dictionaryStatus, status])

  useEffect(() => {
    if (phase !== 'dictionary' || !snapshot?.word || !dictionaryResult || dictionaryResult.otterSenseId || dictionaryResult.optionClass || dictionaryResult.nameMark
      || (dictionaryResult.otter && isExtraEntry(dictionaryResult.otter))
      || (!dictionaryResult.otter && !dictionaryResult.entries.length)) return undefined
    // 主行已经给了判过的短语：里面的词不再现场判（BUB-765）。这一处没查完的也不判：可能就在短语里。
    if (!dictionaryResult.phrases?.some(phrase => phrase.lead) && !(dictionaryResult.otter && dictionaryResult.placePending)) scheduleSense(snapshot, dictionaryResult.otter)
    return () => clearSenseTimer()
  }, [clearSenseTimer, dictionaryResult, phase, scheduleSense, snapshot])

  useEffect(() => {
    function onSelectionChange() {
      gate.selectionChanged()
      if (pointerSelectingRef.current) return
      dismissedRangeRef.current = null
      updateFromSelection()
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [gate, updateFromSelection])

  useEffect(() => {
    const host = hostRef.current
    const onDown = (event: PointerEvent) => {
      // 正文里的小卡标记不是字：按它不算开始选词，也不算点题。
      if (event.target instanceof Element && event.target.closest(CARD_MARK_SELECTOR)) return
      lastInputRef.current = 'pointer'
      pointerKindRef.current = event.pointerType || 'mouse'
      gate.pointerDown(event)
      pressRef.current = { at: event.timeStamp, range: selectionRange()?.cloneRange() ?? null }
      if (event.button === 0) pointerSelectingRef.current = true
    }
    const finishSelecting = (event: PointerEvent) => {
      const swipedWithCard = event.type === 'pointercancel' && closedByPressRef.current
      closedByPressRef.current = false
      if (!pointerSelectingRef.current) return
      pointerSelectingRef.current = false
      pendingAnchorRef.current = { x: event.clientX, y: event.clientY }
      // 触屏上手指抬起时旧选区还没清，点一下别处不能把刚关掉的词卡又弹出来；长按同一个词照样重开（BUB-622）。
      // 手指滑动滚屏收到的是 pointercancel：词卡原来开着就留着，原来已关就不弹。
      const press = pressRef.current
      const tapped = event.pointerType === 'touch' && event.timeStamp - press.at < LONG_PRESS_MS
        && isSameRange(press.range, selectionRange())
      if (!tapped || swipedWithCard) dismissedRangeRef.current = null
      updateFromSelection()
    }
    const onMove = (event: PointerEvent) => gate.pointerMove(event)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (document.querySelector('[role="menu"].otter-menu')) return
        if (fullEntryOpen) {
          event.stopPropagation()
          setFullEntryOpen(false)
          setRestoreQuickFocus(true)
          return
        }
        if (phaseRef.current === 'sentence-analysis' && analysisEscapeRef.current?.()) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        const current = snapshotRef.current
        if (phaseRef.current === 'dictionary' && current && !current.direct) {
          event.stopPropagation()
          const backTo = current.action === 'toolbar' ? 'toolbar' : 'lookup'
          const restored: Snapshot = { ...current, action: backTo, input: 'keyboard' }
          snapshotRef.current = restored
          setSnapshot(restored)
          setPhase(backTo)
          stopDictionaryAudio()
          return
        }
        gate.cancelPending()
        // 从句尾的荧光笔打开的，关了焦点还给它。
        const mark = phaseRef.current === 'sentence-analysis' ? analysisMarkRef.current : null
        dismissSelection()
        if (mark?.isConnected) focusCardAnchor(mark, true)
      }
      if (
        event.key === 'Enter'
        || event.key === ' '
        || event.key === 'Shift'
        || event.key.startsWith('Arrow')
        || event.key === 'Home'
        || event.key === 'End'
      ) {
        lastInputRef.current = 'keyboard'
      }
    }
    host?.addEventListener('pointerdown', onDown, true)
    host?.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', finishSelecting, true)
    window.addEventListener('pointercancel', finishSelecting, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      host?.removeEventListener('pointerdown', onDown, true)
      host?.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', finishSelecting, true)
      window.removeEventListener('pointercancel', finishSelecting, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [dismissSelection, fullEntryOpen, gate, hostRef, paperId, source?.sourceRevision, updateFromSelection])

  useEffect(() => {
    const host = hostRef.current
    if (!host || phase === 'idle' || fullEntryOpen) return undefined
    const anchorRange = () => (phase === 'sentence-analysis' && analysisRange) || snapshot?.range || null
    const onScroll = () => {
      const range = anchorRange()
      if (!range) return
      if (!range.startContainer.isConnected || !range.endContainer.isConnected) {
        dismissSelection()
        return
      }
      const rects = range.getClientRects()
      if (rects.length === 0) {
        dismissSelection()
        return
      }
      const box = range.getBoundingClientRect()
      if (box.bottom < -200 || box.top > window.innerHeight + 200) dismissSelection()
    }
    const onResize = () => {
      const range = anchorRange()
      if (!range || range.getClientRects().length === 0) dismissSelection()
    }
    const onPointerDown = (event: PointerEvent) => {
      const overlay = document.querySelector('.paper-selection-overlay')
      // 译文卡里 ⓘ 和「第一次用到」提示的弹层挂在 body 上（eqb-info-popover），点它不算点外面。
      if (event.target instanceof Element && (overlay?.contains(event.target) || event.target.closest('.otter-menu, .eqb-info-popover, .otter-sheet'))) return
      closedByPressRef.current = true
      dismissSelection()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [analysisRange, dismissSelection, fullEntryOpen, hostRef, phase, snapshot])

  const openLookup = useCallback(() => {
    const current = snapshotRef.current
    if (!current) return
    const opened = { ...current, action: 'dictionary' as const }
    snapshotRef.current = opened
    setSnapshot(opened)
    setPhase('dictionary')
    setSense({ status: 'loading' })
    if (lookupAbortRef.current || dictionaryResult || lookupError) {
      setLiveMessage(lookupError ? '查词失败' : (dictionaryResult ? '词典已打开' : '正在查词'))
      return
    }
    setLookupState('loading')
    setLiveMessage('正在查词')
    void runLookup(opened)
  }, [dictionaryResult, lookupError, runLookup])

  const openSentenceAnalysis = useCallback(() => {
    const current = snapshotRef.current
    if (!current || !source) return
    const premade = analysisOf(current.segments)
    if (premade !== null) {
      openAnalysis(premade)
      return
    }
    analysisMarkRef.current = null
    const generation = generationRef.current + 1
    generationRef.current = generation
    analysisAbortRef.current?.abort()
    const resolved = resolveTarget(source, consumption, current.segments)
    setPhase('sentence-analysis')
    setAnalysisError('')
    if (!resolved.ok) {
      setAnalysisRange(null)
      setAnalysisState('rejected')
      setAnalysisReject(resolved.reason === 'too-long' ? 'too-long' : 'cross-sentence')
      setAnalysisResult(null)
      setAnalysisTarget(null)
      setAnalysisExpanded(false)
      setLiveMessage(resolved.reason === 'too-long' ? '句子过长，暂不分析' : '请只选一句')
      return
    }
    const host = hostRef.current
    setAnalysisRange(host
      ? streamRangeToDomRange(source, host, resolved.target.streamId, resolved.target.start, resolved.target.end)
      : null)
    setAnalysisTarget(resolved.target)
    setAnalysisExpanded(resolved.expanded)
    setAnalysisState('loading')
    setAnalysisResult(null)
    setLiveMessage('分析中')
    const controller = new AbortController()
    analysisAbortRef.current = controller
    void sentenceAnalysisProvider.analyze(resolved.target, { signal: controller.signal }).then((result) => {
      if (generationRef.current !== generation || controller.signal.aborted) return
      const validated = validateSentenceAnalysis(result)
      if (!validated.ok) {
        setAnalysisState('invalid')
        setLiveMessage('分析数据无效')
        return
      }
      const value = validated.value
      const same = value.source.paperId === resolved.target.paperId
        && value.source.streamId === resolved.target.streamId
        && value.source.start === resolved.target.start
        && value.source.end === resolved.target.end
        && value.source.sentenceText === resolved.target.sentenceText
      if (!same) {
        setAnalysisState('invalid')
        setLiveMessage('分析数据无效')
        return
      }
      setAnalysisResult(value)
      if (value.status === 'unavailable') {
        setAnalysisState('unavailable')
        setLiveMessage(value.unavailableReason || '该句暂无分析数据')
      } else if (value.status === 'partial') {
        setAnalysisState('partial')
        setLiveMessage('部分结构未能分析')
      } else {
        setAnalysisState('ok')
        setLiveMessage('句子分析已打开')
      }
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (generationRef.current !== generation) return
      setAnalysisState('error')
      setAnalysisError(error instanceof SentenceAnalysisRequestError ? error.message : '分析失败：模拟数据加载出错。点重试再试一次')
      setLiveMessage('分析失败')
    })
  }, [analysisOf, consumption, hostRef, openAnalysis, source])

  const otter = dictionaryResult?.otter
  const otterSenseId = dictionaryResult?.otterSenseId ?? (sense.status === 'otter' ? sense.senseId : null)
  const leadSenseId = dictionaryResult?.leadSenseId
  const surface = snapshot?.segments[0]?.selectedText ?? ''
  const fallback = !otter && dictionaryResult?.entries.length ? dictionaryResult : null
  const selectedSourceUrl = () => {
    const url = new URL(window.location.href)
    const segment = snapshot?.segments[0]
    const stream = source?.streams.find(item => item.streamId === segment?.streamId)
    const leaf = segment && stream?.leaves.find(item => item.start <= segment.start && item.end >= segment.end)
    if (stream?.groupId) url.searchParams.set('focusGroupId', stream.groupId)
    if (leaf?.kind === 'paragraph') url.searchParams.set('focusParagraphId', leaf.id)
    return url
  }
  const phraseHref = ({ entryId, senseId, source, inText }: OtterPhraseHit) => {
    const url = new URL(window.location.href)
    for (const [param, value] of [
      ['focusGroupId', source.groupId],
      ['focusParagraphId', source.paragraphId],
      ['questionId', source.questionId],
    ] as const) {
      if (value) url.searchParams.set(param, value)
      else url.searchParams.delete(param)
    }
    url.searchParams.set('view', 'word')
    url.searchParams.set('w', entryId)
    if (inText === false) url.searchParams.delete('wordSense')
    else url.searchParams.set('wordSense', senseId)
    return `${url.pathname}${url.search}${url.hash}`
  }
  // 短语在这里判过：主行一律先给短语，单词自己的本文义排第二行（BUB-765）。
  const leadPhrase = otter ? dictionaryResult?.phrases?.find(phrase => phrase.lead) ?? null : null
  const lectureGroupId = snapshot ? source?.streams.find(item => item.streamId === snapshot.segments[0]?.streamId)?.groupId ?? null : null
  // 会写出旁边空答案的释义：答案在讲评里露出来了就照常列，没露就换成一句说明（Owner 12-29 定）。服务器只标哪几个空，不管讲评开没开。
  const leakNote = (nos: readonly string[] | undefined) => {
    if (!nos) return null
    const state = lectureGroupId ? blankAnswers(lectureGroupId, nos) : 'none'
    return state === 'shown' ? null
      : (about?: string) => <BlankLeakNote state={state} about={about} onOpenLecture={onShowBlankAnswer && lectureGroupId ? () => onShowBlankAnswer(lectureGroupId, nos) : undefined} />
  }
  const blankLeaks = new Map(dictionaryResult?.blankLeaks?.flatMap(({ senseId, nos }) => {
    const note = leakNote(nos)
    return note ? [[senseId, note] as const] : []
  }))
  const leadPhraseNote = leakNote(leadPhrase?.leak)
  const leadLine = leadPhrase && { headword: leadPhrase.headword, glossZh: leadPhrase.glossZh, href: phraseHref(leadPhrase), leakNote: leadPhraseNote, word: leadPhrase.word }
  const otherPhrases = dictionaryResult?.phrases?.filter(phrase => phrase !== leadPhrase) ?? []
  const sentencePhrases = otherPhrases.length ? <SentencePhrases phrases={otherPhrases} href={phraseHref} leakNote={phrase => leakNote(phrase.leak)?.()} /> : null
  const useSheet = narrow && phase === 'dictionary'
  // 手机上点到靠下的词：卷面往上让，词露在面板上面。从小卡开了讲评，讲评面板更高，再让一次；
  // 查到以后、判出本句义以后面板也会变高，同样再让。老师已经拉高的面板不管，不然卷面会跟着跑。
  const sheetRange = useSheet ? snapshot?.range ?? null : null
  const leakCount = blankLeaks.size
  const keepWordAboveSheet = useEffectEvent(() => {
    if (!sheetRange || sheetSnap !== 'peek') return
    const sheets = [...document.querySelectorAll<HTMLElement>('.eqb-docked-sheet')]
    liftAboveSheet(sheetRange, sheets.reduce<HTMLElement | null>((tall, sheet) => sheet.offsetHeight > (tall?.offsetHeight ?? 0) ? sheet : tall, null))
  })
  useEffect(() => { keepWordAboveSheet() }, [sheetRange, leakCount, dictionaryResult, otterSenseId])
  const openFullEntry = () => {
    if (!otter || !snapshot) return
    if (useSheet) {
      setSheetSnap('full')
      // 名字的卡展开后那个键就收走了，焦点移到下面词条的词头，免得掉出面板。
      if (nameOnly) requestAnimationFrame(() => document.querySelector<HTMLElement>('.otter-sheet .otter-entry--full h2')?.focus({ preventScroll: true }))
      return
    }
    if (window.matchMedia('(width > 980px)').matches) {
      setRestoreQuickFocus(false)
      setFullEntryOpen(true)
      return
    }
    const sourceUrl = selectedSourceUrl()
    window.history.replaceState(window.history.state, '', sourceUrl)
    const origin = backOriginState(sourceUrl.search)
    sourceUrl.searchParams.set('view', 'word')
    sourceUrl.searchParams.set('w', otter.entryId)
    if (otterSenseId) sourceUrl.searchParams.set('wordSense', otterSenseId)
    window.history.pushState({ otterFromSelection: true, ...origin }, '', sourceUrl)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }
  // 选中文字所在的题组（报告这里有错用）。
  const reportGroupId = (() => {
    const segment = snapshot?.segments[0]
    return source?.streams.find(item => item.streamId === segment?.streamId)?.groupId ?? null
  })()
  // 多词选区：工具条上直接放「报告这里有错」（单词走查词卡 ⋯ 里那一项）。
  const canReportSelection = Boolean(onReport && reportGroupId && snapshot && !snapshot.word)
  // 选中的是一句还没有分析的话：工具条上可以直接说想看。
  const wishState = snapshot && !snapshot.word && !snapshot.analysisEligible ? wishes.stateOf(snapshot.segments) : null
  const reportSelection = () => {
    if (!snapshot || !onReport || !reportGroupId) return
    const quote = snapshot.segments.map(segment => segment.selectedText).join(' ').trim()
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dismissSelection()
    onReport({ groupId: reportGroupId, quote, trigger })
  }
  // 正文里按报告判的那一处；题干、选项没有那一行，「超纲」标签按服务器给的词的归类（entry.offSyllabus）。
  const verdict = snapshot?.word && vocabMarks ? vocabVerdictAt(vocabMarks, snapshot.segments[0], otterSenseId) : null
  const notebook = snapshot?.word && !snapshot.number ? (
    <NotebookAddButton paperId={snapshot.paperId} sourceRevision={snapshot.sourceRevision} segment={snapshot.segments[0]} />
  ) : null
  // 人名 Fuller 查到的是 full：小卡只说这是人名，去词条的键写明是哪个词，也不收进生词本（BUB-564）。
  const nameMark = otter && !otterSenseId ? dictionaryResult?.nameMark : null
  const nameSurface = nameMark ? nameSurfaceOf(surface) : ''
  const nameOnly = Boolean(nameMark) && isNameOnly(surface, otter?.headword)
  const quickCard = snapshot && phase === 'dictionary' ? (
          <DictionaryEntry
            density="quick" entry={otter} verdict={verdict} senseId={otterSenseId} leadSenseId={leadSenseId} nameMark={nameMark} onClose={dismissSelection}
            surface={fallback?.entries.length === 1 ? fallback.entries[0].headword : surface}
            before={precedingWordOf(snapshot.range)}
            alternatives={dictionaryResult?.alternatives}
            pending={lookupState === 'loading'}
            placeUnknown={dictionaryResult?.placePending && !dictionaryResult.optionClass}
            notice={<>
              {lookupError && <Notice kind="error" action={{ label: '重试', onClick: () => { void runLookup(snapshot) } }}>{lookupError}</Notice>}
              {dictionaryResult?.status === 'not-found' && (snapshot.word
                ? <WordBreakdown word={surface} density="quick" context={breakdownContextOf(snapshot.range)} markContext={!dictionaryResult.optionClass} notFound={<Notice kind="info">{notFoundText(snapshot.range)}</Notice>} />
                : <Notice kind="info">该词暂未加入</Notice>)}
              {copyError && <Notice kind="error">{copyError}</Notice>}
            </>}
            fallback={fallback && (
              <DictionaryFallback surface={surface} result={fallback} playErrorId={playErrorId} sense={shownSense}
                onRetrySense={() => { void runSense(snapshot) }} onPlayError={setPlayErrorId} />
            )}
            phrases={sentencePhrases}
            leadPhrase={leadLine}
            blankLeaks={blankLeaks}
            actions={otter ? nameOnly && useSheet && sheetSnap !== 'peek' ? null : <>
              <Button size="sm" tone="strong" autoFocus={restoreQuickFocus || (snapshot.input === 'keyboard' && !snapshot.direct)} onClick={openFullEntry}>{nameOnly ? <>看 <span lang="en">{otter.headword}</span> 的词条</> : '完整词条'}</Button>
              {otter.kind === 'phrase' && status?.enabled && (
                <Button size="sm" onClick={() => { void runTranslate(snapshot) }}>翻译</Button>
              )}
              {!nameOnly && notebook}
            </> : notebook}
            menu={<Menu label="更多查词操作" className="otter-menu" triggerSize="sm" items={[
              ...(snapshot.analysisEligible
                ? [{ key: 'analyze', label: '分析所在句', onSelect: openSentenceAnalysis, restoreFocus: false }] : []),
              ...(onReport && reportGroupId ? [{ key: 'report', label: '报告这里有错', restoreFocus: false,
                onSelect: (_event: unknown, trigger: HTMLButtonElement | null) => {
                  const quote = snapshot.segments.map(segment => segment.selectedText).join(' ').trim()
                  dismissSelection()
                  onReport({ groupId: reportGroupId, quote, trigger })
                } }] : []),
              { key: 'copy', label: copied ? '已复制词条' : '复制词条', disabled: copyState === 'pending', onSelect: () => {
                if (!otter) {
                  void copy(dictionaryCopyText(surface, dictionaryResult, shownSense))
                  return
                }
                const match = otter.senses.find(item => item.senseId === otterSenseId)
                  ?? (leadPhrase ? usualSenseOf(otter, { leadSenseId, surface, before: precedingWordOf(snapshot.range), word: leadPhrase.word }) : undefined)
                if (nameMark) {
                  void copy([nameSurface, `本文 ${NAME_KIND_LABELS[nameMark.kind]}${nameMark.text ? ` ${nameMark.text}` : ''}`].join('\n'))
                  return
                }
                void copy([otter.headword, leadPhrase && `本文义 ${leadPhrase.headword}${leadPhraseNote ? '' : ` ${leadPhrase.glossZh}`}`,
                  match && !blankLeaks.has(match.senseId) && `${!leadPhrase ? '本文义' : match.senseId === otterSenseId ? WORD_HERE_LABEL : WORD_ALONE_LABEL} ${leadPhrase ? `${otter.headword} ` : ''}${match.pos} ${match.glossZh}`].filter(Boolean).join('\n'))
              } },
            ]} />}
          />
  ) : null
  const overlay = !fullEntryOpen && snapshot && phase !== 'idle' && !useSheet && (
    phase === 'dictionary' || phase === 'lookup' || phase === 'sentence-analysis' || status?.enabled
    || (phase === 'toolbar' && (snapshot.analysisEligible || sentencePhrases || canReportSelection || wishState))
  )
    ? createPortal(
      <SelectionOverlay
        phase={phase}
        range={(phase === 'sentence-analysis' && analysisRange) || snapshot.range}
        anchor={snapshot.anchor}
        taskMode={taskMode}
        translation={translation}
        results={results}
        errorMessage={errorMessage}
        liveMessage={liveMessage}
        focusLookup={snapshot.input === 'keyboard' && (phase !== 'toolbar' || openedPhraseRef.current === snapshot.generation)}
        onTranslate={() => {
          void runTranslate(snapshot)
        }}
        onLookup={openLookup}
        phrases={sentencePhrases}
        showTranslate={Boolean(status?.enabled)}
        showAnalyze={snapshot.analysisEligible && (phase === 'toolbar' || phase === 'lookup')}
        analyzeLabel={snapshot.word ? '分析所在句' : '分析此句'}
        onAnalyze={openSentenceAnalysis}
        wish={wishState && snapshot ? { state: wishState, onAsk: () => wishes.ask(snapshot.segments) } : undefined}
        onReport={canReportSelection ? reportSelection : undefined}
        analysis={phase === 'sentence-analysis' ? (
          <SentenceAnalysisCard
            key={`${analysisTarget?.sentenceText || 'selection'}:${analysisState}`}
            status={analysisState}
            analysis={analysisResult}
            sentenceText={analysisTarget?.sentenceText || ''}
            expanded={analysisExpanded}
            rejectReason={analysisReject}
            errorMessage={analysisError}
            onRetry={openSentenceAnalysis}
            onClose={closeAnalysis}
            onAnnounce={setLiveMessage}
            bindEscapeRef={analysisEscapeRef}
            textSize={paperTextSize(analysisRange || snapshot.range)}
            phrases={sentencePhrases}
          />
        ) : null}
        onRetry={() => {
          void runTranslate(snapshot)
        }}
        onClose={dismissSelection}
        onPointerInsideChange={(inside) => {
          pointerInsideRef.current = inside
        }}
        dictionary={phase === 'dictionary' ? quickCard : null}
      />,
      document.body,
    )
    : null

  const paintOnPaper = useCallback((name: string, anchors: readonly FocusWordTarget[]) => {
    const host = hostRef.current
    return source && host ? paintAnchors(name, anchors, { source, host }) : null
  }, [hostRef, source])
  // 手机：词条卡放进底部抽屉。收起档露出词头、读音、本文义和两个键；上拉就是完整词条，不用离开卷面。
  const sheet = useSheet && snapshot ? createPortal(
    <DockedSheet label="查词" snap={sheetSnap} onSnapChange={setSheetSnap} className="otter-sheet"
      hints={{ peek: '', half: '', full: '' }}
      peek={quickCard}>
      {otter ? <DictionaryEntry density="full" headless={!nameOnly} entry={otter} verdict={verdict} senseId={otterSenseId} leadSenseId={leadSenseId} nameMark={nameMark} leadPhrase={leadLine} blankLeaks={blankLeaks} surface={surface} before={precedingWordOf(snapshot.range)} /> : null}
    </DockedSheet>,
    document.body,
  ) : null
  return {
    overlay: <>{overlay}{sheet}{longSentenceMarks}{wishes.ui}</>,
    dictionaryPanel: fullEntryOpen && otter ? (
      <aside className="paper-browse-lecture-panel otter-panel" aria-label="完整词条">
        <DictionaryEntry density="full" entry={otter} verdict={verdict} senseId={otterSenseId} leadSenseId={leadSenseId} nameMark={nameMark} leadPhrase={leadLine} blankLeaks={blankLeaks} surface={surface} before={snapshot ? precedingWordOf(snapshot.range) : undefined} onClose={() => {
          setRestoreQuickFocus(true)
          setFullEntryOpen(false)
        }} />
      </aside>
    ) : null,
    closeDictionaryPanel: () => dismissSelection(),
    /** 这一篇现在能看分析的长难句有几句；0 就不出「长难句」开关。 */
    longSentenceCount: (groupId: string) => longSentences.filter(({ placed }) => placed.groupId === groupId).length,
    /** 这一处落在哪一句有分析的长难句里；没有就是 null。 */
    analysisAt: (range: Range) => {
      const host = hostRef.current
      const segments = source && host ? mapDomRangeToSegments(range, source, host) : null
      return segments ? analysisOf(segments) : null
    },
    /** 讲评栏录音稿用的那一套；这份卷没有开长难句时不给。 */
    transcriptLongSentences: longOn === undefined ? undefined : {
      find: findTranscriptSentence, marksShown: longOn, openId: analysisOffPaper ? analysisId : null,
      onToggle: ({ sentence, range, host, keyboard, openAtPress }) => {
        if (openAtPress === sentence.id) dismissSelection()
        else showAnalysis({ sentence, streamId: `transcript:${sentence.id}`, start: 0, end: sentence.text.length, range, mark: host, keyboard, offPaper: true })
      },
      onGone: () => dismissSelection(),
    } satisfies TranscriptLongSentences,
    /** 打开那一句的分析卡；打不开（换了卷、答案还没显）返回 false。 */
    openAnalysis: (id: string) => openAnalysis(id),
    /** 「想看某句的分析」：这一组有没有能选的句子，和开始选。 */
    canPickSentence: wishes.canPick,
    pickSentence: wishes.startPick,
    /** 词卡、译文、工具条有一样开着。 */
    cardOpen: phase !== 'idle',
    /** 选区来源：小卡对位和查词用同一份叶子。 */
    source,
    lectureFocusGate: gate,
    /** 卷面常驻标记（生词本已收词等）：卷面投影还没好时返回 null，调用方等 source 变了再画。 */
    paintAnchors: paintOnPaper,
    lastInputSource,
    enabled: Boolean(status && status.enabled),
  }
}
