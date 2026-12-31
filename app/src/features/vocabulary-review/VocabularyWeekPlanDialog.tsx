import { useEffect, useState, type ReactNode } from 'react'
import type { VocabularyEntry } from '../../domain/vocabulary'
import { discardFileSaveTarget, prepareFileSaveTarget, type FileSaveTarget } from '../../services/fileDownload.ts'
import { downloadVocabularyWeekMaterials, getVocabularyMarkStates, type VocabularyMarkStatesDto, type VocabularyPdfKind, type VocabularySetDto } from '../../services/vocabulary'
import { Button } from '../../shared-ui/Button.tsx'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { Dialog } from '../../shared-ui/Dialog'
import { SelectField } from '../../shared-ui/Field.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { describeError } from '../shared/errorCopy.ts'
import { WordCountField } from '../vocabulary-dictation-workbench/WordCountField.tsx'
import {
  PLAN_MAX_DAYS,
  START_WEEKDAY_OPTIONS,
  defaultDayKinds,
  planDayName,
  planDayTask,
  planVocabularyDays,
  readPlanChoice,
  savePlanChoice,
  type PlanChoice,
} from './weekPlan.ts'

/** 把一组词分到几天，哪天复习由老师点，勾好资料直接下载（Owner 2026-12-30：不要复制，直接出词卡）。 */
export function VocabularyWeekPlanDialog({ open, onClose, vocabularySet, entries, accent, accentControl, materials }: {
  open: boolean
  onClose: () => void
  vocabularySet: VocabularySetDto
  entries: VocabularyEntry[]
  accent: 'american' | 'british'
  accentControl: ReactNode
  materials: ReadonlyArray<{ kind: VocabularyPdfKind; label: string }>
}) {
  const [choice, setChoice] = useState(() => readPlanChoice(vocabularySet.studentId))
  const { perDay, kinds: dayKinds, startWeekday } = choice
  const [weekIndex, setWeekIndex] = useState(0)
  const [kinds, setKinds] = useState<VocabularyPdfKind[]>(['cards'])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [marks, setMarks] = useState<VocabularyMarkStatesDto | null>(null)
  const [continueFromMarks, setContinueFromMarks] = useState(true)
  const { studentId, programId } = vocabularySet
  useEffect(() => {
    if (!open) return
    let cancelled = false
    getVocabularyMarkStates(studentId, programId)
      .then((next) => { if (!cancelled) setMarks(next) })
      .catch((nextError: unknown) => { if (!cancelled) setError(describeError('读取上次的错词', nextError)) })
    return () => { cancelled = true }
  }, [open, studentId, programId])
  // 还错着的排最前面，写对的不再出；每天的个数不变，新词自然就少了。
  const wrong = marks?.wrong ?? []
  const passed = new Set(marks?.passedEntryIds)
  const passedCount = entries.filter((entry) => passed.has(entry.id)).length
  const hasMarks = wrong.length > 0 || passedCount > 0
  const wrongIds = new Set(wrong.map((state) => state.entryId))
  const allWords = entries.map(({ id, headword }) => ({ id, headword }))
  const continuing = hasMarks && continueFromMarks
  const words = continuing
    ? [...wrong.map((state) => ({ id: state.entryId, headword: state.headword })), ...allWords.filter(({ id }) => !passed.has(id) && !wrongIds.has(id))]
    : allWords
  const weeks = planVocabularyDays(words, perDay, dayKinds, vocabularySet.id)
  const roundName = (index: number) => `第 ${index + 1} ${dayKinds.length === 7 ? '周' : '轮'}`
  // 一轮就分完要每天背几个；多到一天背不完就不提。
  const perDayForOneRound = Math.ceil(words.length / dayKinds.filter((kind) => kind === 'new').length)
  const changeChoice = (patch: Partial<PlanChoice>) => {
    const next = { ...choice, ...patch }
    setChoice(next)
    savePlanChoice(studentId, next)
    setWeekIndex(0)
  }
  const shownWeek = Math.min(weekIndex, weeks.length - 1)
  const days = (weeks[shownWeek] ?? []).filter((day) => day.entries.length)
  const dayName = (index: number) => planDayName(index, dayKinds.length, startWeekday)
  const task = (day: (typeof days)[number]) => planDayTask(day, continuing ? day.entries.filter(({ id }) => wrongIds.has(id)).length : 0)

  async function download() {
    setBusy(true)
    setError('')
    let target: FileSaveTarget | null = null
    try {
      const weekTitle = weeks.length > 1 ? roundName(shownWeek) : ''
      target = await prepareFileSaveTarget({ mode: 'download', suggestedName: `${vocabularySet.title}-按天词卡.${kinds.length > 1 ? 'zip' : 'pdf'}`, mimeType: kinds.length > 1 ? 'application/zip' : 'application/pdf' })
      if (!target) return
      await downloadVocabularyWeekMaterials(vocabularySet.id, {
        accent,
        kinds,
        weekTitle,
        days: days.map((day) => ({ title: `${dayName(day.index)} ${task(day)}`, entryIds: day.entries.map((entry) => entry.id), review: day.kind === 'review' })),
      }, target)
    } catch (nextError) {
      await discardFileSaveTarget(target)
      setError(describeError('按天词卡下载', nextError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onClose={onClose} size="lg" title="分到几天" closeLabel="关闭" busy={busy}
      cancel={{ label: '关闭' }}
      confirm={{ label: '下载', onClick: () => void download(), disabled: !days.length || !kinds.length || (!marks && !error), busy }}>
      <div className="vocabulary-week-options">
        <WordCountField className="vocabulary-week-count" label="分到几天" size="md" value={dayKinds.length} max={PLAN_MAX_DAYS} disabled={busy}
          onValueChange={(value) => { if (value !== dayKinds.length) changeChoice({ kinds: defaultDayKinds(value) }) }} />
        {dayKinds.length <= START_WEEKDAY_OPTIONS.length && (
          <SelectField label="从哪天开始" size="md" value={String(startWeekday)} disabled={busy}
            onChange={(event) => changeChoice({ startWeekday: Number(event.target.value) })} options={START_WEEKDAY_OPTIONS} />
        )}
        <WordCountField className="vocabulary-week-count" label="每天新背" size="md" value={perDay} max={100} disabled={busy}
          onValueChange={(value) => changeChoice({ perDay: value })} />
        {weeks.length > 1 && (
          <SelectField label={`共 ${weeks.length} ${dayKinds.length === 7 ? '周' : '轮'}`} size="md" value={String(shownWeek)} disabled={busy}
            onChange={(event) => setWeekIndex(Number(event.target.value))}
            options={weeks.map((_, index) => ({ value: String(index), label: roundName(index) }))} />
        )}
        {weeks.length > 1 && perDayForOneRound <= 100 && (
          <Button tone="quiet" size="md" disabled={busy} onClick={() => changeChoice({ perDay: perDayForOneRound })}>一轮分完，每天 {perDayForOneRound} 个</Button>
        )}
        {accentControl}
      </div>
      {hasMarks && (<div className="vocabulary-week-marks">
        <Checkbox checked={continueFromMarks} disabled={busy} onChange={(event) => { setContinueFromMarks(event.target.checked); setWeekIndex(0) }}>
          {`接着上次听写排：错的 ${wrong.length} 个放最前面，写对的 ${passedCount} 个不再出`}
        </Checkbox>
      </div>)}
      {continuing && !days.length && <Notice kind="success">这组词听写都写对了</Notice>}
      <ol className="vocabulary-week-days">
        {days.map((day) => (
          <li key={day.index}>
            <strong>{dayName(day.index)}</strong>
            <ChipToggle pressed={day.kind === 'review'} disabled={busy || day.index === 0} aria-label={`${dayName(day.index)}复习`}
              onClick={() => changeChoice({ kinds: dayKinds.map((kind, index) => index !== day.index ? kind : kind === 'new' ? 'review' : 'new') })}>
              复习
            </ChipToggle>
            <span>{task(day)}</span>
            <span lang="en">{day.entries.map((entry) => entry.headword).join(', ')}</span>
          </li>
        ))}
      </ol>
      <fieldset className="vocabulary-week-materials" disabled={busy}>
        <legend>要哪几种</legend>
        {materials.map(({ kind, label }) => (
          <Checkbox key={kind} checked={kinds.includes(kind)}
            onChange={(event) => setKinds((current) => event.target.checked ? [...current, kind] : current.filter((item) => item !== kind))}>
            {label}
          </Checkbox>
        ))}
      </fieldset>
      {continuing && wrong.length > 0 && (
          <ul className="vocabulary-week-wrong" aria-label="上次写错的词">
            {wrong.map((state) => (
              <li key={state.entryId}>
                {state.crop && <img src={state.crop} alt={`学生写的 ${state.headword}`} />}
                <strong lang="en">{state.headword}</strong>
                <span>{[state.wrongSpelling && `写成 ${state.wrongSpelling}`, state.meaningWrong && '意思错', state.wrongTimes > 1 && `错过 ${state.wrongTimes} 次`].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        )}
      {error ? <Notice kind="error">{error}</Notice>
        : busy && <Notice kind="waiting">正在生成，词多时要等一会儿</Notice>}
    </Dialog>
  )
}
