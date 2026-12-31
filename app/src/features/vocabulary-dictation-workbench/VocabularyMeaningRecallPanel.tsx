import {
  Card,
  Check,
  Download,
  Eye,
  EyeOff,
  PaperCheck,
  PaperLined,
  PaperStudent,
  Play,
  QrCode,
  RotateCcw,
  Save,
  Shuffle,
  Sparkles,
  X,
} from '../../icons'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FluidHoverList } from '../../components/FluidHoverList'
import { useAudioIconState } from '../../hooks/useAudioIconState'
import { DisclosureIcon, DownloadFeedbackIcon, VolumeFeedbackIcon } from '../../icons/MotionIcons'
import { iconMotionInput } from '../../icons/motionInput'
import { Notice } from '../../shared-ui/Notice.tsx'
import { InfoButton } from '../../shared-ui/InfoButton.tsx'
import { FirstUseTip, firstUseTipBody } from '../../shared-ui/FirstUseTip.tsx'
import { FIRST_USE_TIPS } from '../../shared-ui/firstUseTips.ts'
import { InlineWaitDots } from '../../shared-ui/WaitDots.tsx'
import { TextField } from '../../shared-ui/Field.tsx'
import { WordCountField } from './WordCountField.tsx'
import { dictationBatchFailure } from './dictationBatch.ts'
import { SegmentedField, type ChoiceOption } from '../../shared-ui/OptionField.tsx'
import { formatCoreMeanings, type VocabularySetEntry } from '../../domain/vocabulary'
import {
  type createVocabularyDictationTask,
  createVocabularyMeaningRecallRecord,
  downloadVocabularyMeaningRecallRecordMaterialsZip,
  downloadVocabularyMeaningRecallRecordPdf,
  getSuggestedVocabularyMeaningRecall,
  getVocabularyMeaningRecallRecord,
  saveVocabularyMeaningRecallProgress,
  updateVocabularyMeaningRecallRecord,
  VOCABULARY_WORD_LIMIT,
  vocabularyMeaningRecallRecordMaterialFileName,
  type VocabularyDictationTaskDto,
  type VocabularyMeaningRecallRecordDto,
  type VocabularyMeaningSuggestionDto,
  type VocabularyMaterialKind,
  type VocabularySetLibraryItemDto,
} from '../../services/vocabulary'
import { prepareFileSaveTarget, type FileSaveMode } from '../../services/fileDownload.ts'
import { getVocabularyAudioPath } from '../vocabulary-listen/vocabularyAudioVariants'
import { failureText } from '../shared/errorCopy.ts'
import { dayLabel } from '../../domain/dateLabel.ts'
import { TodayCheck } from './TodayCheck'

const DICTATION_TASK_WORD_LIMIT = 60

type DictationTaskInput = Parameters<typeof createVocabularyDictationTask>[0]

/** 「随机抽 N 词」先打乱再取，不然每次都只抽到前 N 个。 */
function shuffled<T>(values: T[]): T[] {
  const result = [...values]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1))
    ;[result[index], result[other]] = [result[other], result[index]]
  }
  return result
}

const MEANING_SUGGESTION_TARGET_STORAGE_KEY = 'eqb-vocabulary-meaning-suggestion-target-v1'
// 「听写发音」两个选项（SegmentedField）。
const ACCENT_OPTIONS: ChoiceOption<'american' | 'british'>[] = [
  { value: 'american', label: '美音' },
  { value: 'british', label: '英音' },
]

type MeaningRecallPanelProps = {
  programId: string
  studentId: string
  selectedSets: VocabularySetLibraryItemDto[]
  records: VocabularyMeaningRecallRecordDto[]
  accent: 'american' | 'british'
  onAccentChange: (accent: 'american' | 'british') => void
  requestedRecordId: string | null
  onRequestedRecordHandled: () => void
  requestedReview: { requestId: string; entries: Array<VocabularySetEntry & { sourceSetIds: string[] }> } | null
  onRequestedReviewHandled: () => void
  onNeedSets: () => void
  onChanged: () => Promise<void>
  generateDictationBatch: (key: string, makeInputs: () => DictationTaskInput[]) => Promise<VocabularyDictationTaskDto[]>
  /** 只用来写失败提示：已经生成了几份。 */
  dictationBatchRef: { readonly current: { created: unknown[] } | null }
  onCreatedTasks: (tasks: VocabularyDictationTaskDto[]) => void
  onSessionActiveChange: (active: boolean) => void
  onSaveBarrierChange: (barrier: (() => Promise<boolean>) | null) => void
}

function dedupeSelectedEntries(sets: VocabularySetLibraryItemDto[]) {
  const seen = new Set<string>()
  return sets.flatMap((set) => set.entries).filter((entry) => {
    if (seen.has(entry.id)) return false
    seen.add(entry.id)
    return true
  })
}

function resultCounts(record: VocabularyMeaningRecallRecordDto) {
  return record.entries.reduce((counts, entry) => {
    counts[entry.result] += 1
    return counts
  }, { correct: 0, wrong: 0, untested: 0 })
}

function formatMeaning(entry: VocabularySetEntry) {
  return entry.sourceMeanings.length ? entry.sourceMeanings.join('；') : entry.teachingSense
}

function displayDate(value: string | null) {
  if (!value) return '—'
  return dayLabel(value.slice(0, 10))
}

function today() {
  const date = new Date()
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

export function VocabularyMeaningRecallPanel({
  programId,
  studentId,
  selectedSets,
  records,
  accent,
  onAccentChange,
  requestedRecordId,
  onRequestedRecordHandled,
  requestedReview,
  onRequestedReviewHandled,
  onNeedSets,
  onChanged,
  generateDictationBatch,
  dictationBatchRef,
  onCreatedTasks,
  onSessionActiveChange,
  onSaveBarrierChange,
}: MeaningRecallPanelProps) {
  const selectedEntries = useMemo(() => dedupeSelectedEntries(selectedSets), [selectedSets])
  const [activeRecord, setActiveRecord] = useState<VocabularyMeaningRecallRecordDto | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [orderMode, setOrderMode] = useState<'random' | 'source'>('random')
  // 没手动改过就是选中的全部词；换词组后重新算。
  const [chosenTarget, setTarget] = useState<number | null>(null)
  const target = Math.min(chosenTarget ?? Infinity, selectedEntries.length || 20)
  const [suggestionTarget, setSuggestionTarget] = useState(() => {
    const stored = Number(window.localStorage.getItem(MEANING_SUGGESTION_TARGET_STORAGE_KEY))
    return Math.max(1, Math.min(VOCABULARY_WORD_LIMIT, stored || 20))
  })
  const [suggestion, setSuggestion] = useState<VocabularyMeaningSuggestionDto[]>([])
  const [revealWrong, setRevealWrong] = useState(false)
  const [busy, setBusy] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const audioIcon = useAudioIconState()
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [error, setError] = useState('')
  const [dictationTitle, setDictationTitle] = useState('')
  const recordRef = useRef<VocabularyMeaningRecallRecordDto | null>(null)
  const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const saveRevisionRef = useRef(0)
  // 排在队里、还没发的最后一次保存；同一轮里更早的不用再发。
  const latestSaveRef = useRef<{ recordId: string; revision: number }>({ recordId: '', revision: 0 })
  // 服务器已经确认收到的作答。只发和它不同的词；存失败就清空，下次整轮重发。
  const confirmedResultsRef = useRef<{ recordId: string; results: Map<string, string> } | null>(null)
  const lastSaveSucceededRef = useRef(true)
  const savePendingRef = useRef(false)
  const shiftAloneRef = useRef(false)
  const retrySaveRef = useRef<() => Promise<unknown>>(() => Promise.resolve())
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const recallTitleRef = useRef<HTMLDivElement | null>(null)

  const flushPendingSaves = useCallback(async () => {
    await saveQueueRef.current.catch(() => undefined)
    // 上一次没存住：离开前自动再存一次，还不行才拦下来。
    if (!lastSaveSucceededRef.current) await retrySaveRef.current()
    return lastSaveSucceededRef.current
  }, [])

  useEffect(() => {
    recordRef.current = activeRecord
  }, [activeRecord])

  useEffect(() => {
    if (activeRecord?.status !== 'completed') return
    setDictationTitle(`${activeRecord.recallDate} 错词听写`)
  }, [activeRecord?.id, activeRecord?.recallDate, activeRecord?.status])

  useEffect(() => {
    const active = activeRecord?.status === 'draft'
    onSessionActiveChange(active)
    return () => onSessionActiveChange(false)
  }, [activeRecord?.status, onSessionActiveChange])

  useEffect(() => {
    onSaveBarrierChange(flushPendingSaves)
    return () => onSaveBarrierChange(null)
  }, [flushPendingSaves, onSaveBarrierChange])

  useEffect(() => {
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!savePendingRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [])

  useEffect(() => {
    setTarget(null)
  }, [selectedEntries])

  useEffect(() => {
    if (!requestedRecordId) return
    let cancelled = false
    setBusy(true)
    getVocabularyMeaningRecallRecord(requestedRecordId)
      .then((record) => {
        if (cancelled) return
        setActiveRecord(record)
        recordRef.current = record
        setActiveIndex(Math.max(0, record.entries.findIndex((entry) => entry.result === 'untested')))
        setRevealWrong(false)
        onRequestedRecordHandled()
      })
      .catch((nextError: unknown) => {
        if (!cancelled) setError(failureText('认词记录加载失败。', nextError))
      })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [onRequestedRecordHandled, requestedRecordId])

  useEffect(() => {
    audioRef.current?.pause()
    audioRef.current = null
    setActiveRecord(null)
    setSuggestion([])
    setError('')
  }, [programId, studentId])

  const queueSave = useCallback((record: VocabularyMeaningRecallRecordDto, status: 'draft' | 'completed' = 'draft') => {
    const revision = saveRevisionRef.current + 1
    saveRevisionRef.current = revision
    latestSaveRef.current = { recordId: record.id, revision }
    lastSaveSucceededRef.current = false
    savePendingRef.current = true
    setSaveState('saving')
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        const latest = latestSaveRef.current
        if (status === 'draft' && latest.recordId === record.id && latest.revision > revision) return null
        const confirmed = confirmedResultsRef.current?.recordId === record.id ? confirmedResultsRef.current.results : null
        const results = record.entries
          .filter((entry) => confirmed?.get(entry.id) !== entry.result)
          .map((entry) => ({ entryId: entry.id, result: entry.result }))
        confirmedResultsRef.current = null
        const saved = status === 'completed'
          ? await updateVocabularyMeaningRecallRecord(record.id, { status, recallDate: record.recallDate, results })
          : await saveVocabularyMeaningRecallProgress(record.id, { recallDate: record.recallDate, results }).then(() => null)
        confirmedResultsRef.current = {
          recordId: record.id,
          results: new Map(record.entries.map((entry) => [entry.id, entry.result])),
        }
        return saved
      })
      .then((saved) => {
        if (revision === saveRevisionRef.current) {
          lastSaveSucceededRef.current = true
          savePendingRef.current = false
          setSaveState('saved')
          setError('')
          if (saved) {
            setActiveRecord(saved)
            recordRef.current = saved
          }
        }
        return saved
      })
      .catch((nextError: unknown) => {
        if (revision === saveRevisionRef.current) {
          lastSaveSucceededRef.current = false
          setSaveState('error')
          setError(failureText('认词结果自动保存失败。', nextError))
        }
        return null
      })
    return saveQueueRef.current
  }, [])

  useEffect(() => {
    retrySaveRef.current = async () => {
      const current = recordRef.current
      if (current && current.status !== 'void') await queueSave(current, current.status)
    }
  }, [queueSave])

  const finishRecord = useCallback(async (record: VocabularyMeaningRecallRecordDto) => {
    if (!record.entries.some((entry) => entry.result !== 'untested')) return
    setBusy(true)
    setError('')
    try {
      await saveQueueRef.current.catch(() => undefined)
      const saved = await queueSave(record, 'completed')
      if (!saved) return
      await onChanged()
    } catch (nextError) {
      setError(failureText('本轮认词暂时无法完成。', nextError))
    } finally {
      setBusy(false)
    }
  }, [onChanged, queueSave])

  const advanceAfterAnswer = useCallback((record: VocabularyMeaningRecallRecordDto, index: number) => {
    const nextIndex = record.entries.findIndex((entry, entryIndex) => entryIndex > index && entry.result === 'untested')
    if (nextIndex >= 0) {
      setActiveIndex(nextIndex)
      setRevealWrong(false)
      return
    }
    const firstUntested = record.entries.findIndex((entry) => entry.result === 'untested')
    if (firstUntested >= 0) {
      setActiveIndex(firstUntested)
      setRevealWrong(false)
      return
    }
    setRevealWrong(false)
    void finishRecord(record)
  }, [finishRecord])

  const markCurrent = useCallback((result: 'correct' | 'wrong') => {
    const current = recordRef.current
    if (!current || current.status !== 'draft') return
    const entries = current.entries.map((entry, index) => index === activeIndex ? { ...entry, result } : entry)
    const nextRecord = { ...current, entries }
    recordRef.current = nextRecord
    setActiveRecord(nextRecord)
    void queueSave(nextRecord)
    if (result === 'wrong') {
      setRevealWrong(true)
    } else {
      advanceAfterAnswer(nextRecord, activeIndex)
    }
  }, [activeIndex, advanceAfterAnswer, queueSave])

  const continueAfterWrong = useCallback(() => {
    const current = recordRef.current
    if (current) advanceAfterAnswer(current, activeIndex)
  }, [activeIndex, advanceAfterAnswer])

  const undoPrevious = useCallback(() => {
    const current = recordRef.current
    if (!current || current.status !== 'draft') return
    const cursorAnswered = current.entries[activeIndex]?.result !== 'untested'
    const targetIndex = (revealWrong || cursorAnswered) ? activeIndex : Math.max(0, activeIndex - 1)
    const entries = current.entries.map((entry, index) => index === targetIndex ? { ...entry, result: 'untested' as const } : entry)
    const nextRecord = { ...current, entries }
    recordRef.current = nextRecord
    setActiveRecord(nextRecord)
    setActiveIndex(targetIndex)
    setRevealWrong(false)
    void queueSave(nextRecord)
  }, [activeIndex, queueSave, revealWrong])

  const currentEntry = activeRecord?.entries[activeIndex] ?? null
  const currentAudioPath = activeRecord?.status === 'draft' && currentEntry ? getVocabularyAudioPath(currentEntry, accent) : null
  const { play: playAudioIcon } = audioIcon
  const playAudio = useCallback((path: string, reportError: boolean) => {
    audioRef.current?.pause()
    const audio = new Audio(path)
    audioRef.current = audio
    void playAudioIcon(audio).catch(() => {
      if (audioRef.current === audio && reportError) setError('这个词的音频暂时无法播放。')
    })
  }, [playAudioIcon])

  // 每换一个词念一遍，和过词页一样；自动播放失败不报错，按「重播」再报。
  useEffect(() => {
    if (!currentAudioPath) return
    playAudio(currentAudioPath, false)
    return () => audioRef.current?.pause()
  }, [activeIndex, activeRecord?.id, currentAudioPath, playAudio])

  useEffect(() => {
    if (!activeRecord || activeRecord.status !== 'draft') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (busy) return
      const targetElement = event.target as HTMLElement | null
      if (targetElement?.closest('input, textarea, select, [role="menu"], dialog')
        || event.metaKey || event.ctrlKey || event.altKey) {
        shiftAloneRef.current = false
        return
      }
      if (event.key === 'Shift') {
        if (!event.repeat) shiftAloneRef.current = true
        return
      }
      shiftAloneRef.current = false
      // 按住不放只算一次，不然会一口气判掉好几个词。
      if (event.repeat) return
      if (event.key === 'Enter') {
        // 焦点在按钮上（Tab 过去的）时，回车由按钮自己处理。
        if (targetElement?.closest('button, a[href]')) return
        event.preventDefault()
        if (revealWrong) continueAfterWrong()
        else markCurrent('correct')
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        undoPrevious()
      } else if (event.key === ' ' && currentAudioPath) {
        if (targetElement?.closest('button, a[href]')) return
        event.preventDefault()
        playAudio(currentAudioPath, true)
      }
    }
    // Shift 松开才算答错：Shift 加别的键（截图、大写）不算。
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== 'Shift' || !shiftAloneRef.current) return
      shiftAloneRef.current = false
      if (!busy && !revealWrong) markCurrent('wrong')
    }
    const onBlur = () => { shiftAloneRef.current = false }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [activeRecord, busy, continueAfterWrong, currentAudioPath, markCurrent, playAudio, revealWrong, undoPrevious])

  async function startRecall(entries: VocabularySetEntry[], sourceSetIds: string[]) {
    if (!entries.length || !sourceSetIds.length) return
    setBusy(true)
    setError('')
    try {
      const record = await createVocabularyMeaningRecallRecord({
        programId,
        studentId,
        sourceSetIds,
        entryIds: entries.map((entry) => entry.id),
        orderMode,
        recallDate: today(),
      })
      setActiveRecord(record)
      recordRef.current = record
      setActiveIndex(0)
      setRevealWrong(false)
      setSuggestion([])
      // 列表在后台刷新，不挡住第一个词：等它时按键会被吞掉。
      void onChanged().catch(() => undefined)
    } catch (nextError) {
      setError(failureText('认词暂时无法开始。', nextError))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!requestedReview) return
    const sourceSetIds = [...new Set(requestedReview.entries.flatMap((entry) => entry.sourceSetIds))]
    void startRecall(requestedReview.entries, sourceSetIds).finally(onRequestedReviewHandled)
  // requestId is the stable event boundary; callbacks are intentionally not dependencies.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedReview?.requestId])

  async function loadSuggestion() {
    setBusy(true)
    setError('')
    try {
      window.localStorage.setItem(MEANING_SUGGESTION_TARGET_STORAGE_KEY, String(suggestionTarget))
      setSuggestion(await getSuggestedVocabularyMeaningRecall(studentId, suggestionTarget, today(), programId))
    } catch (nextError) {
      setError(failureText('复习建议生成失败。', nextError))
    } finally {
      setBusy(false)
    }
  }

  async function generateTask(entries: Array<VocabularySetEntry & { sourceSetIds?: string[] }>) {
    if (!entries.length) return
    const normalizedTitle = dictationTitle.trim().replace(/\s+/gu, ' ')
    if (!normalizedTitle) {
      setError('请先填写文件名。')
      return
    }
    const sourceSetIds = [...new Set(entries.flatMap((entry) => entry.sourceSetIds ?? []))]
    if (!sourceSetIds.length) {
      setError('这些词缺少来源词组，暂时无法生成听写。')
      return
    }
    setBusy(true)
    setError('')
    try {
      // 一份扫码听写最多 60 词，错词多就分成几份，一个都不丢。
      const created = await generateDictationBatch(
        JSON.stringify(['recall', studentId, activeRecord?.id, normalizedTitle, accent, entries.map((entry) => [entry.id, entry.sourceSetIds])]),
        () => {
          const chunkCount = Math.ceil(entries.length / DICTATION_TASK_WORD_LIMIT)
          return Array.from({ length: chunkCount }, (_, index) => {
            const chunk = entries.slice(index * DICTATION_TASK_WORD_LIMIT, (index + 1) * DICTATION_TASK_WORD_LIMIT)
            const suffix = chunkCount > 1 ? `（${index + 1}/${chunkCount}）` : ''
            return {
              programId,
              studentId,
              sourceSetIds: [...new Set(chunk.flatMap((entry) => entry.sourceSetIds ?? []))],
              entryIds: chunk.map((entry) => entry.id),
              taskDate: activeRecord?.recallDate ?? today(),
              title: `${Array.from(normalizedTitle).slice(0, 60 - suffix.length).join('')}${suffix}`,
              accent,
              share: true,
              ...(activeRecord ? { meaningRecallRecordId: activeRecord.id } : {}),
            }
          })
        },
      )
      onCreatedTasks(created)
      await onChanged()
    } catch (nextError) {
      setError(failureText(dictationBatchFailure(dictationBatchRef.current, '错词听写生成失败。'), nextError))
    } finally {
      setBusy(false)
    }
  }

  async function downloadRecordMaterial(
    record: VocabularyMeaningRecallRecordDto,
    kind: VocabularyMaterialKind | 'bundle',
    mode: FileSaveMode,
    handwritingMode: 'standard' | 'single' = 'standard',
  ) {
    setBusy(true)
    setError('')
    try {
      const target = await prepareFileSaveTarget({
        mode,
        suggestedName: vocabularyMeaningRecallRecordMaterialFileName(record, accent, kind, handwritingMode),
        mimeType: kind === 'bundle' ? 'application/zip' : 'application/pdf',
      })
      if (!target) return
      setDownloading(true)
      if (kind === 'bundle') await downloadVocabularyMeaningRecallRecordMaterialsZip(record.id, accent, target)
      else await downloadVocabularyMeaningRecallRecordPdf(record.id, accent, kind, target, handwritingMode)
    } catch (nextError) {
      setError(failureText('本轮错词资料下载失败。', nextError))
    } finally {
      setBusy(false)
      setDownloading(false)
    }
  }

  async function editCompletedResult(entryId: string, result: 'correct' | 'wrong' | 'untested') {
    const current = recordRef.current
    if (!current || current.status !== 'completed') return
    const nextRecord = {
      ...current,
      entries: current.entries.map((entry) => entry.id === entryId ? { ...entry, result } : entry),
    }
    setActiveRecord(nextRecord)
    recordRef.current = nextRecord
    const saved = await queueSave(nextRecord, 'completed')
    if (saved) await onChanged()
  }

  async function resumeRecord(recordId: string) {
    setBusy(true)
    setError('')
    try {
      const record = await getVocabularyMeaningRecallRecord(recordId)
      setActiveRecord(record)
      recordRef.current = record
      setActiveIndex(Math.max(0, record.entries.findIndex((entry) => entry.result === 'untested')))
      setRevealWrong(false)
    } catch (nextError) {
      setError(failureText('认词草稿加载失败。', nextError))
    } finally {
      setBusy(false)
    }
  }

  const counts = activeRecord ? resultCounts(activeRecord) : null
  const stageRecord = activeRecord

  if (stageRecord?.status === 'draft' && currentEntry) {
    return (
      <section className="meaning-recall-stage" aria-labelledby="meaning-recall-word" tabIndex={-1}>
        <header>
          <div>
            <strong>{stageRecord.title}</strong>
            <span>{activeIndex + 1} / {stageRecord.entryCount} · {saveState === 'saving' ? '正在自动保存' : saveState === 'error' ? '保存失败' : '已自动保存'}<InlineWaitDots pending={saveState === 'saving'} size="sm" /></span>
          </div>
          <button type="button" onClick={() => void finishRecord(stageRecord)} disabled={busy}>结束本轮</button>
        </header>
        <div className="meaning-recall-word" aria-live="polite">
          <h2 id="meaning-recall-word" lang="en">{currentEntry.headword}</h2>
          <button type="button" {...iconMotionInput} aria-keyshortcuts="Space" onClick={(event) => { event.currentTarget.blur(); if (currentAudioPath) playAudio(currentAudioPath, true) }}><VolumeFeedbackIcon size={16} state={audioIcon.state} />重播 <kbd>空格</kbd></button>
          {/* 原来每个词下面都有一句「学生说出中文意思后，老师判对错。」，和首页说明重复，2026-12-08 删（H5 已讲过）。 */}
          {!revealWrong ? null : (
            <div className="meaning-recall-reveal">
              <span lang="en-fonipa">{currentEntry.phonetics?.[accent] ?? currentEntry.phonetic}</span>
              <strong>{formatCoreMeanings(currentEntry)}</strong>
            </div>
          )}
        </div>
        {error && <Notice kind="error" className="meaning-recall-error" danger={saveState === 'error'} action={saveState === 'error' ? { label: '重试', onClick: () => void retrySaveRef.current() } : undefined}>{error}</Notice>}
        <footer>
          <button type="button" onClick={undoPrevious} disabled={busy}><RotateCcw size={16} />撤销 <kbd>Delete</kbd></button>
          {!revealWrong ? <>
            <button type="button" className="is-wrong" onClick={() => markCurrent('wrong')} disabled={busy}><X size={16} />答错 <kbd>Shift</kbd></button>
            <button type="button" className="is-correct" onClick={() => markCurrent('correct')} disabled={busy}><Check size={16} />答对 <kbd>Enter</kbd></button>
          </> : <button type="button" className="is-primary" onClick={continueAfterWrong} disabled={busy}>已讲清，继续 <kbd>Enter</kbd></button>}
        </footer>
      </section>
    )
  }

  if (activeRecord?.status === 'completed' && counts) {
    const forgotten = activeRecord.entries.filter((entry) => entry.result === 'wrong')
    return (
      <section className="meaning-recall-result" aria-labelledby="meaning-recall-result-title">
        <header>
          <div><h2 id="meaning-recall-result-title">本轮认词</h2><p>{displayDate(activeRecord.recallDate)} · 已保存</p></div>
          <button type="button" onClick={() => setActiveRecord(null)}>返回认词</button>
        </header>
        <div className="meaning-recall-result-summary">
          <strong>会 {counts.correct}</strong><strong>不会 {counts.wrong}</strong><span>未测 {counts.untested}</span>
        </div>
        {error && <Notice kind="error" className="meaning-recall-error" danger={saveState === 'error'}>{error}</Notice>}
        <div className="meaning-recall-result-actions">
          {/* 字段构件第二轮（2026-11-15）：换成 shared-ui/TextField，看得见的标签「文件名」照旧，读屏名字照旧是「错词听写文件名」。 */}
          <TextField
            className="meaning-recall-export-name"
            label="文件名"
            layout="inline"
            size="lg"
            type="text"
            aria-label="错词听写文件名"
            autoComplete="off"
            spellCheck={false}
            maxLength={60}
            value={dictationTitle}
            onChange={(event) => {
              setDictationTitle(event.target.value)
              setError('')
            }}
          />
          {/* 切换组那一轮（2026-11-15）：一排 aria-pressed 的键换成 SegmentedField（单选组，一个 Tab 位，方向键切换），字没改。 */}
          <SegmentedField
            className="meaning-recall-export-accent"
            label="听写发音"
            layout="inline"
            value={accent}
            options={ACCENT_OPTIONS}
            onChange={onAccentChange}
          />
          <details className="dictation-download-menu meaning-recall-download-menu">
            <summary {...iconMotionInput}><DownloadFeedbackIcon size={16} working={downloading} />下载本轮错词<DisclosureIcon size={14} /></summary>
            <FluidHoverList as="div" className="dictation-download-items" axis="y" itemSelector=".dictation-download-option">
              {([
                ['cards', '单词卡', <Card size={14} key="cards" />],
                ['dictation', '听写纸', <PaperStudent size={14} key="dictation" />],
                ['answer', '教师答案', <PaperCheck size={14} key="answer" />],
                ['handwriting', '衡水体字帖', <PaperLined size={14} key="handwriting" />],
              ] as const).map(([kind, label, icon]) => (
                <div className="dictation-download-option" key={kind}>
                  <button type="button" disabled={!forgotten.length || busy} onClick={() => void downloadRecordMaterial(activeRecord, kind, 'download')}>{icon}{label}</button>
                  <button type="button" className="dictation-save-as-button" aria-label={`${label}另存为`} disabled={!forgotten.length || busy} onClick={() => void downloadRecordMaterial(activeRecord, kind, 'save-as')}><Save size={12} />另存为…</button>
                </div>
              ))}
              <div className="dictation-download-option">
                <button type="button" disabled={!forgotten.length || busy} onClick={() => void downloadRecordMaterial(activeRecord, 'handwriting', 'download', 'single')}><PaperLined size={14} />字帖（每词写1遍）</button>
                <button type="button" className="dictation-save-as-button" aria-label="每词写1遍字帖另存为" disabled={!forgotten.length || busy} onClick={() => void downloadRecordMaterial(activeRecord, 'handwriting', 'save-as', 'single')}><Save size={12} />另存为…</button>
              </div>
              <div className="dictation-download-divider" />
              <div className="dictation-download-option">
                <button type="button" disabled={!forgotten.length || busy} onClick={() => void downloadRecordMaterial(activeRecord, 'bundle', 'download')}><Download size={14} />下载全套（4份）</button>
                <button type="button" className="dictation-save-as-button" aria-label="全套错词资料另存为" disabled={!forgotten.length || busy} onClick={() => void downloadRecordMaterial(activeRecord, 'bundle', 'save-as')}><Save size={12} />另存为…</button>
              </div>
            </FluidHoverList>
          </details>
          <button type="button" className="is-primary" onClick={() => void generateTask(forgotten)} disabled={!forgotten.length || !dictationTitle.trim() || busy}><QrCode size={16} />生成错词听写</button>
          <InfoButton question="下载和生成听写有什么区别？" topic="下载和生成听写的区别" placement="top-end">
            下载只是存下纸质资料，不会建听写任务。要学生扫码听写，再点「生成错词听写」。
          </InfoButton>
        </div>
        <div className="meaning-recall-result-list">
          {activeRecord.entries.map((entry) => (
            <article key={entry.id}>
              <div><strong>{entry.headword}</strong><span>{entry.partOfSpeech} {formatMeaning(entry)}</span></div>
              <fieldset aria-label={`${entry.headword} 的认词结果`}>
                <button type="button" className={entry.result === 'correct' ? 'is-selected' : ''} onClick={() => void editCompletedResult(entry.id, 'correct')}>对</button>
                <button type="button" className={entry.result === 'wrong' ? 'is-selected is-wrong' : ''} onClick={() => void editCompletedResult(entry.id, 'wrong')}>错</button>
                <button type="button" className={entry.result === 'untested' ? 'is-selected' : ''} onClick={() => void editCompletedResult(entry.id, 'untested')}>未测</button>
              </fieldset>
            </article>
          ))}
        </div>
      </section>
    )
  }

  const latestDraft = records.find((record) => record.status === 'draft')
  return (
    <section className="meaning-recall-home">
      <header className="meaning-recall-heading">
        {/* 玩法说明只有第一次需要（H5，docs/cuts/ui-hint-layers/spec.md 第 3 节 #6）：常驻那句收进标题旁的 ⓘ，第一次进来提示一次。 */}
        <div className="meaning-recall-title" ref={recallTitleRef}>
          <h2>看词说义</h2>
          <InfoButton question={FIRST_USE_TIPS['meaning-recall'].title} topic="看词说义玩法">{firstUseTipBody('meaning-recall')}</InfoButton>
          <FirstUseTip id="meaning-recall" anchorRef={recallTitleRef} when placement="right" />
        </div>
        {latestDraft && <button type="button" disabled={busy} onClick={() => void resumeRecord(latestDraft.id)}><Play size={16} />继续上次</button>}
      </header>
      {error && <Notice kind="error" className="meaning-recall-error" danger={saveState === 'error'}>{error}</Notice>}

      {!selectedSets.length && <TodayCheck programId={programId} studentId={studentId} records={records} busy={busy}
        onStart={(entries) => void startRecall(orderMode === 'random' ? shuffled(entries) : entries, [...new Set(entries.flatMap((entry) => entry.sourceSetIds))])} />}

      <div className="meaning-recall-start-row">
        <div>
          <strong>{selectedSets.length === 1 ? selectedSets[0].title : selectedSets.length > 1 ? `已选 ${selectedSets.length} 组` : '先选择词组'}</strong>
          {!selectedSets.length && <span>不会改动原词组。</span>}
        </div>
        {/* 字段构件第二轮（2026-11-15）：「抽 … 词」换成 TextField，「词」跟在框后面、挂进 aria-describedby。 */}
        <WordCountField
          className="meaning-recall-count"
          label="抽"
          layout="inline"
          size="lg"
          max={selectedEntries.length || VOCABULARY_WORD_LIMIT}
          value={target}
          aria-describedby="meaning-recall-count-unit"
          trailing={<span id="meaning-recall-count-unit" className="eqb-field-unit">词</span>}
          disabled={!selectedSets.length}
          onValueChange={setTarget}
        />
        {/* 切换组那一轮（2026-11-15）：「随机 / 原顺序」换成 SegmentedField；标签「顺序」照旧只给读屏，「随机」的图标放进构件的图标位。
            原来两个键都没有 aria-pressed，读屏听不出选了哪一个。 */}
        <SegmentedField
          className="meaning-recall-order"
          label="顺序"
          hideLabel
          value={orderMode}
          options={[
            { value: 'random', label: '随机', icon: <Shuffle size={16} /> },
            { value: 'source', label: '原顺序' },
          ]}
          onChange={setOrderMode}
        />
        {selectedSets.length
          ? <button type="button" className="is-primary" disabled={busy} onClick={() => void startRecall((orderMode === 'random' ? shuffled(selectedEntries) : selectedEntries).slice(0, target), selectedSets.map((set) => set.id))}><Eye size={16} />开始</button>
          : <button type="button" onClick={onNeedSets}><EyeOff size={16} />选择词组</button>}
      </div>

      {!selectedSets.length && <div className="meaning-recall-suggestion">
        <div><strong>直接推荐一轮<InfoButton question="按什么挑词？" topic="推荐挑词的规则">先挑标了重点的，再挑上次没认出、听写错了和撑不到下次课（按最近几次上课的间隔算）的，然后是还没查过的。应该还记得的排在最后。</InfoButton></strong></div>
        {/* 切换组那一轮（2026-11-15）：「[n] 词」换成 TextField。原来没有标签，读屏只念「数值 20」；
            加一个只给读屏的标签「推荐词数」（hideLabel，看得见的样子不变），「词」跟在框后面、挂进 aria-describedby。 */}
        <WordCountField
          className="meaning-recall-suggestion-count"
          label="推荐词数"
          hideLabel
          layout="inline"
          size="lg"
          max={VOCABULARY_WORD_LIMIT}
          value={suggestionTarget}
          aria-describedby="meaning-recall-suggestion-count-unit"
          trailing={<span id="meaning-recall-suggestion-count-unit" className="eqb-field-unit">词</span>}
          onValueChange={setSuggestionTarget}
        />
        <button type="button" onClick={() => void loadSuggestion()} disabled={busy}><Sparkles size={16} />选出单词</button>
      </div>}
      {!selectedSets.length && suggestion.length > 0 && <div className="meaning-recall-suggestion-result">
        <ol>{suggestion.map((entry) => <li key={entry.id}><strong>{entry.headword}</strong><span>{entry.reason}</span></li>)}</ol>
        <div><button type="button" className="is-primary" disabled={busy} onClick={() => void startRecall(suggestion, [...new Set(suggestion.flatMap((entry) => entry.sourceSetIds))])}><Play size={16} />开始这一轮</button><button type="button" onClick={() => setSuggestion([])}>收起</button></div>
      </div>}
    </section>
  )
}
