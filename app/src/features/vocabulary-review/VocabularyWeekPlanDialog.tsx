import { useState } from 'react'
import { formatCoreMeanings, getCoreMeanings, type VocabularyEntry } from '../../domain/vocabulary'
import { useClipboardCopy } from '../../hooks/useClipboardCopy'
import { CopyFeedbackIcon } from '../../icons/MotionIcons'
import { Button } from '../../shared-ui/Button.tsx'
import { Dialog } from '../../shared-ui/Dialog'
import { SelectField } from '../../shared-ui/Field.tsx'
import { SegmentedField, type ChoiceOption } from '../../shared-ui/OptionField.tsx'
import { WordCountField } from '../vocabulary-dictation-workbench/WordCountField.tsx'
import { formatWeekPlan, planVocabularyWeeks, weekDayHeading, type WeekDay } from './weekPlan.ts'

type CopyContent = 'both' | 'english'

const CONTENT_OPTIONS: ChoiceOption<CopyContent>[] = [
  { value: 'both', label: '英文加中文' },
  { value: 'english', label: '只要英文' },
]

/** 把一组词分到一周，按天复制给学生。 */
export function VocabularyWeekPlanDialog({ open, onClose, setId, entries }: {
  open: boolean
  onClose: () => void
  setId: string
  entries: VocabularyEntry[]
}) {
  const [perDay, setPerDay] = useState(10)
  const [weekIndex, setWeekIndex] = useState(0)
  const [content, setContent] = useState<CopyContent>('both')
  const [copiedKey, setCopiedKey] = useState('')
  const clipboard = useClipboardCopy()
  const weeks = planVocabularyWeeks(entries, perDay, setId)
  const week = weeks[Math.min(weekIndex, weeks.length - 1)] ?? []

  const copy = (key: string, days: WeekDay<VocabularyEntry>[]) => {
    setCopiedKey(key)
    void clipboard.copy(formatWeekPlan(days, (entry) => content === 'english' ? entry.headword : `${entry.headword} ${formatCoreMeanings(entry)}`))
  }
  const feedback = (key: string, idle: string) => copiedKey !== key ? idle
    : clipboard.copied ? '已复制' : clipboard.error ? '复制失败' : idle

  return (
    <Dialog open={open} onClose={onClose} size="lg" title="分到一周" closeLabel="关闭"
      description="周一二、周四五新背，周三、周六打乱复习，周日总复习。"
      cancel={{ label: '关闭' }}
      confirm={{ label: feedback('week', weeks.length > 1 ? '复制这一周' : '复制整周'), onClick: () => copy('week', week), disabled: !week.length }}>
      <div className="vocabulary-week-options">
        <WordCountField className="vocabulary-week-count" label="每天新背" size="md" value={perDay} max={100}
          onValueChange={(value) => { setPerDay(value); setWeekIndex(0) }} />
        {weeks.length > 1 && (
          <SelectField label={`共 ${weeks.length} 周`} size="md" value={String(Math.min(weekIndex, weeks.length - 1))}
            onChange={(event) => setWeekIndex(Number(event.target.value))}
            options={weeks.map((_, index) => ({ value: String(index), label: `第 ${index + 1} 周` }))} />
        )}
        <SegmentedField label="复制内容" value={content} options={CONTENT_OPTIONS} onChange={setContent} />
      </div>
      <ol className="vocabulary-week-days">
        {week.filter((day) => day.entries.length).map((day) => (
          <li key={day.key} data-day={day.key}>
            <div className="vocabulary-week-day-heading">
              <h3>{weekDayHeading(day)}</h3>
              <Button tone="quiet" size="sm" aria-label={`复制${day.label}`} onClick={() => copy(day.key, [day])}
                icon={<CopyFeedbackIcon size={14} state={copiedKey === day.key ? clipboard.state : 'idle'} />}>
                {feedback(day.key, '复制')}
              </Button>
            </div>
            <p>{day.entries.map((entry) => (
              <span key={entry.id}><b lang="en">{entry.headword}</b>{content === 'both' && ` ${getCoreMeanings(entry)[0] ?? ''}`}</span>
            ))}</p>
          </li>
        ))}
      </ol>
    </Dialog>
  )
}
