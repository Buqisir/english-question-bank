import { coursePlace, groupName, hasOwnName } from './coursePlace.ts'
import { ArrowLeft } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { SelectField } from '../../shared-ui/Field'
import { useState, type RefObject } from 'react'
import type { VocabularyEntry, VocabularyProgram, VocabularyStage } from '../../domain/vocabulary'
import { StickyActionBar } from '../../shared-ui/StickyActionBar'

type VocabularyProgressExplorerProps = {
  program: VocabularyProgram
  cursor: number
  selectedWeek: number
  selectedEntryId: string | null
  hasUnfinishedRun: boolean
  busy: boolean
  statusMessage: string
  errorMessage: string
  closeLabel: string
  currentPositionRef: RefObject<HTMLDivElement | null>
  onWeekChange: (week: number) => void
  onEntrySelect: (entryId: string | null) => void
  onConfirm: (entry: VocabularyEntry) => void
  onClose: () => void
}

function stageLabel(program: VocabularyProgram, stage: VocabularyStage | undefined): string {
  const configured = program.structure?.stages?.find((candidate) => candidate.key === stage)
  if (configured) return configured.label
  if (stage === 'core') return '核心掌握词'
  if (stage === 'basic') return '基础识记词'
  return '认识拓展词'
}

function curriculumTagLabel(tag: NonNullable<VocabularyEntry['source']['metadata']>['curriculumTag']): string {
  if (tag === 'initial') return '初中已学'
  if (tag === 'required') return '高中必修'
  if (tag === 'elective') return '高中选择性必修'
  return ''
}

export function VocabularyProgressExplorer({
  program,
  cursor,
  selectedWeek,
  selectedEntryId,
  hasUnfinishedRun,
  busy,
  statusMessage,
  errorMessage,
  closeLabel,
  currentPositionRef,
  onWeekChange,
  onEntrySelect,
  onConfirm,
  onClose,
}: VocabularyProgressExplorerProps) {
  const currentEntry = program.entries[cursor] ?? null
  const selectedEntry = program.entries.find((entry) => entry.id === selectedEntryId) ?? null
  const weeks = [...new Set(program.groups.map((group) => group.week))].sort((left, right) => left - right)
  const groups = program.groups
    .filter((group) => group.week === selectedWeek)
    .sort((left, right) => left.startOrder - right.startOrder)
  const [dayId, setDayId] = useState<string | null>(null)
  const group = groups.find((item) => item.id === dayId)
    ?? groups.find((item) => currentEntry && item.startOrder <= currentEntry.source.globalOrder && currentEntry.source.globalOrder <= item.endOrder)
    ?? groups[0]
  const entries = group ? program.entries.filter((entry) =>
    entry.source.week === group.week && entry.source.group === group.group && (!group.stage || entry.source.stage === group.stage)) : []
  // 按课本分组的词表：第一格选册，第二格选单元；别的照旧选周次和天次。
  const byBook = hasOwnName(group?.sourceLabel)
  const byRank = byBook && /名$/.test(group?.stage ?? '') // 獭獭 3000 词按名次分段，不是册和单元
  const weekLabel = (week: number) => (byBook && stageLabel(program, program.groups.find((item) => item.week === week)?.stage)) || `第 ${week} 周`
  const groupLabel = (item: (typeof groups)[number]) => {
    const name = groupName(item)
    const stage = stageLabel(program, item.stage)
    if (byBook) return (stage && name.startsWith(stage) && name.slice(stage.length).trim()) || name
    return name.startsWith(stage) ? name : `${name} · ${stage}`
  }
  const selectedCursor = selectedEntry ? selectedEntry.source.globalOrder - 1 : null
  const selectionIsCurrent = selectedCursor === cursor

  return (
    <section className="vocabulary-progress-explorer" aria-labelledby="vocabulary-progress-explorer-title">
      <div className="vocabulary-progress-explorer-heading">
        <h2 id="vocabulary-progress-explorer-title">选择下一词</h2>
        <Button tone="quiet" size="sm" disabled={busy} icon={<ArrowLeft size={14} />} onClick={onClose}>{closeLabel}</Button>
      </div>
      <div className="vocabulary-progress-current" ref={currentPositionRef} tabIndex={-1} aria-live="polite">
        {currentEntry ? `当前位置：${currentEntry.headword}（第 ${currentEntry.source.globalOrder} 词）` : `已到词库末尾（${program.entries.length} 词）`}
      </div>
      {statusMessage && <Notice kind="success" className="vocabulary-progress-status">{statusMessage}</Notice>}
      <div className="vocabulary-progress-fields">
        <SelectField disabled={busy} label={byRank ? '名次' : byBook ? '册' : '周次'} value={String(selectedWeek)} layout="inline"
          options={weeks.map((week) => ({ value: String(week), label: weekLabel(week) }))}
          onChange={(event) => {
            setDayId(null)
            onWeekChange(Number(event.target.value))
          }} />
        {group && <SelectField disabled={busy} label={byRank ? '组' : byBook ? '单元' : '天次'} value={group.id} layout="inline"
          options={groups.map((item) => ({ value: item.id, label: groupLabel(item) }))}
          onChange={(event) => {
            setDayId(event.target.value)
            onEntrySelect(null)
          }} />}
      </div>
      <div className="vocabulary-progress-words" role="group" aria-label="选择单词">
        {entries.map((entry) => {
          const order = entry.source.globalOrder
          const current = order === cursor + 1
          const selected = entry.id === selectedEntryId
          return (
            <Button key={entry.id} tone={selected || current ? 'strong' : 'subtle'} disabled={busy} size="lg" className="vocabulary-progress-word"
              aria-current={current ? 'step' : undefined} aria-pressed={selected} title={entry.headword} onClick={() => onEntrySelect(entry.id)}>
              <span className="visually-hidden">第 {order} 词 {entry.headword}</span>
              <span aria-hidden="true"><small>{order}</small> {entry.headword}{selected ? ' · 已选' : current ? ' · 当前' : ''}</span>
            </Button>
          )
        })}
      </div>

      {selectedEntry && (
        <StickyActionBar className="vocabulary-progress-selection">
          <div>
            <strong>下一次将从 {selectedEntry.headword}（第 {selectedEntry.source.globalOrder} 词）开始</strong>
            <span>{coursePlace(selectedEntry.source)}</span>
            {selectedEntry.source.metadata && (
              <span>
                {/* 空的项（没有频序、没有课标标签）不留「频序 · · 」这样的空位。 */}
                {[
                  selectedEntry.source.metadata.frequencyRank ? `频序 ${selectedEntry.source.metadata.frequencyRank}` : '',
                  selectedEntry.source.metadata.frequencyStage ? stageLabel(program, selectedEntry.source.metadata.frequencyStage) : '',
                  curriculumTagLabel(selectedEntry.source.metadata.curriculumTag),
                  (selectedEntry.teachingSenses?.length ? selectedEntry.teachingSenses : [selectedEntry.teachingSense]).filter(Boolean).join('；'),
                ].filter(Boolean).join(' · ')}
              </span>
            )}
            {hasUnfinishedRun && (
              <small>确认后会放弃当前未结束轮次及本轮判断；已生成的生词组不受影响。</small>
            )}
          </div>
          <Button
            tone="primary"
            size="lg"
            disabled={busy || selectionIsCurrent}
            onClick={() => onConfirm(selectedEntry)}
          >
            {selectionIsCurrent
              ? '这里已是下一词'
              : hasUnfinishedRun
                ? '放弃当前轮并从这里开始'
                : '确认从这里开始'}
          </Button>
        </StickyActionBar>
      )}

      {errorMessage && <Notice kind="error" className="vocabulary-request-error">{errorMessage}</Notice>}
    </section>
  )
}
