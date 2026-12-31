import { useState, type ReactNode } from 'react'
import type { VocabularyEntry } from '../../domain/vocabulary'
import { discardFileSaveTarget, prepareFileSaveTarget, type FileSaveTarget } from '../../services/fileDownload.ts'
import { downloadVocabularyWeekMaterials, type VocabularyPdfKind, type VocabularySetDto } from '../../services/vocabulary'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { Dialog } from '../../shared-ui/Dialog'
import { SelectField } from '../../shared-ui/Field.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { describeError } from '../shared/errorCopy.ts'
import { WordCountField } from '../vocabulary-dictation-workbench/WordCountField.tsx'
import { planVocabularyWeeks, weekDayHeading } from './weekPlan.ts'

/** 把一组词分到一周，勾好资料直接下载（Owner 2026-12-30：不要复制，直接出词卡）。 */
export function VocabularyWeekPlanDialog({ open, onClose, vocabularySet, entries, accent, accentControl, materials }: {
  open: boolean
  onClose: () => void
  vocabularySet: VocabularySetDto
  entries: VocabularyEntry[]
  accent: 'american' | 'british'
  accentControl: ReactNode
  materials: ReadonlyArray<{ kind: VocabularyPdfKind; label: string }>
}) {
  const [perDay, setPerDay] = useState(10)
  const [weekIndex, setWeekIndex] = useState(0)
  const [kinds, setKinds] = useState<VocabularyPdfKind[]>(['cards'])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const weeks = planVocabularyWeeks(entries, perDay, vocabularySet.id)
  const shownWeek = Math.min(weekIndex, weeks.length - 1)
  const days = (weeks[shownWeek] ?? []).filter((day) => day.entries.length)

  async function download() {
    setBusy(true)
    setError('')
    let target: FileSaveTarget | null = null
    try {
      const weekTitle = weeks.length > 1 ? `第 ${shownWeek + 1} 周` : ''
      target = await prepareFileSaveTarget({ mode: 'download', suggestedName: `${vocabularySet.title}-一周词卡.${kinds.length > 1 ? 'zip' : 'pdf'}`, mimeType: kinds.length > 1 ? 'application/zip' : 'application/pdf' })
      if (!target) return
      await downloadVocabularyWeekMaterials(vocabularySet.id, {
        accent,
        kinds,
        weekTitle,
        days: days.map((day) => ({ title: weekDayHeading(day), entryIds: day.entries.map((entry) => entry.id), review: day.kind === 'review' })),
      }, target)
    } catch (nextError) {
      await discardFileSaveTarget(target)
      setError(describeError('一周词卡下载', nextError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onClose={onClose} size="lg" title="分到一周" closeLabel="关闭" busy={busy}
      cancel={{ label: '关闭' }}
      confirm={{ label: '下载', onClick: () => void download(), disabled: !days.length || !kinds.length, busy }}>
      <div className="vocabulary-week-options">
        <WordCountField className="vocabulary-week-count" label="每天新背" size="md" value={perDay} max={50} disabled={busy}
          onValueChange={(value) => { setPerDay(value); setWeekIndex(0) }} />
        {weeks.length > 1 && (
          <SelectField label={`共 ${weeks.length} 周`} size="md" value={String(shownWeek)} disabled={busy}
            onChange={(event) => setWeekIndex(Number(event.target.value))}
            options={weeks.map((_, index) => ({ value: String(index), label: `第 ${index + 1} 周` }))} />
        )}
        {accentControl}
      </div>
      <fieldset className="vocabulary-week-materials" disabled={busy}>
        <legend>要哪几种</legend>
        {materials.map(({ kind, label }) => (
          <Checkbox key={kind} checked={kinds.includes(kind)}
            onChange={(event) => setKinds((current) => event.target.checked ? [...current, kind] : current.filter((item) => item !== kind))}>
            {label}
          </Checkbox>
        ))}
      </fieldset>
      <ol className="vocabulary-week-days">
        {days.map((day) => (
          <li key={day.key}>
            <strong>{weekDayHeading(day)}</strong>
            <span lang="en">{day.entries.map((entry) => entry.headword).join(', ')}</span>
          </li>
        ))}
      </ol>
      {error ? <Notice kind="error">{error}</Notice>
        : busy && <Notice kind="waiting">正在生成，词多时要等一会儿</Notice>}
    </Dialog>
  )
}
