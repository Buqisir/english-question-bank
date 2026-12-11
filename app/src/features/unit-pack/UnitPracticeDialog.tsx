/**
 * 单元练习一键出纸的勾选面板（BUB-386）。单元页线程挂按钮打开它。
 *
 * 老师选三种练法各出几道、标题下印不印「班级、姓名」、答案印不印在背面、放进新草稿卷还是当前草稿卷；
 * 每改一次就让服务器 dryRun 挑一遍（服务器按真排版量一页放几道），说清「这个单元只够 N 道」「一页放不下，少出 N 道」。
 * 只用共享组件：Dialog（手机上同一个 Dialog 自己铺满）、SegmentedField、Checkbox、Notice。
 *
 * 题数用分段选几个常用数（0 / 3 / 5 / 7 / 10），不做自由输入：一页 A4 实测 20 道上下就满，
 * 老师要的是「多一点 / 少一点」，选项一眼看全比数字框快，手机上也好点。
 */

import { useEffect, useMemo, useState } from 'react'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { SegmentedField, type ChoiceOption } from '../../shared-ui/OptionField.tsx'
import {
  createUnitPractice,
  previewUnitPractice,
  type UnitPracticeCounts,
  type UnitPracticeSummary,
  type UnitPracticeType,
} from '../../services/draftPapers.ts'
import { describeError } from '../shared/errorCopy.ts'
import './unitPracticeDialog.css'

export type UnitPracticePackLabel = { unit?: { book?: string | null; unit?: string | null } | null }

export type UnitPracticeDone = { draftPaperId: string; target: 'new' | 'current'; picked: number }

type Props = {
  open: boolean
  unitKey: string
  /** 只用来写标题（册 + 单元）。 */
  pack?: UnitPracticePackLabel | null
  /** 给了就只在这些词里挑（单元页勾了词时）。 */
  wordKeys?: string[]
  onClose: () => void
  onDone: (result: UnitPracticeDone) => void
}

const TYPES: { type: UnitPracticeType; label: string; hint: string; options: number[] }[] = [
  { type: 'blank', label: '原句挖空', hint: '真题原句，给首字母', options: [0, 5, 7, 10] },
  { type: 'form', label: '用所给词的正确形式填空', hint: '括号里给原形', options: [0, 3, 5] },
  { type: 'zh', label: '根据中文写英文', hint: '上行中文，下行英文挖空', options: [0, 3, 5] },
]

const DEFAULT_COUNTS: UnitPracticeCounts = { blank: 7, form: 3, zh: 3 }

const TARGET_OPTIONS: ChoiceOption<'new' | 'current'>[] = [
  { value: 'new', label: '新建草稿卷' },
  { value: 'current', label: '加进当前草稿卷' },
]

function countOptions(values: number[]): ChoiceOption<string>[] {
  return values.map((value) => ({ value: String(value), label: value === 0 ? '不出' : `${value} 道` }))
}

/** dryRun 结果说成一句话。 */
function practiceSummaryText(summary: UnitPracticeSummary): { kind: 'info' | 'error'; text: string } {
  if (summary.picked === 0) return { kind: 'error', text: '这个单元暂时没有能出的题' }
  const short = TYPES.filter(({ type }) => (summary.shortBy[type] ?? 0) > 0)
    .map(({ type, label }) => `${label}只够 ${summary.counts[type] - (summary.shortBy[type] ?? 0)} 道`)
  const trimmed = TYPES.reduce((sum, { type }) => sum + (summary.trimmedForPage[type] ?? 0), 0)
  const parts = [`一页 A4，共 ${summary.picked} 道`]
  if (short.length) parts.push(`这个单元${short.join('，')}`)
  if (trimmed) parts.push(`一页放不下，少出 ${trimmed} 道`)
  return { kind: 'info', text: parts.join('。') }
}

export function UnitPracticeDialog({ open, unitKey, pack, wordKeys, onClose, onDone }: Props) {
  const [counts, setCounts] = useState<UnitPracticeCounts>(DEFAULT_COUNTS)
  const [answersAtEnd, setAnswersAtEnd] = useState(false)
  const [nameLine, setNameLine] = useState(true)
  const [target, setTarget] = useState<'new' | 'current'>('new')
  // dryRun 的结果连同它对应的请求一起存：请求变了旧结果就不算数，不必在 effect 里清空。
  const [preview, setPreview] = useState<{ key: string; summary: UnitPracticeSummary | null; error: string | null } | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const total = counts.blank + counts.form + counts.zh
  const unitLabel = [pack?.unit?.book, pack?.unit?.unit].filter(Boolean).join(' ')
  const wordKeysKey = useMemo(() => (wordKeys ? wordKeys.join('\n') : null), [wordKeys])
  const requestKey = `${unitKey}|${counts.blank}/${counts.form}/${counts.zh}|${nameLine}|${wordKeysKey ?? ''}`
  const current = preview?.key === requestKey ? preview : null
  const summary = current?.summary ?? null
  const previewError = current?.error ?? null

  useEffect(() => {
    if (!open || total === 0) return
    const controller = new AbortController()
    // 服务器要真排一遍才知道一页放几道（一两百毫秒），连点几下只算最后一次。
    const timer = window.setTimeout(() => previewUnitPractice(unitKey, { counts, nameLine, wordKeys: wordKeysKey ? wordKeysKey.split('\n') : undefined }, controller.signal)
      .then((result) => setPreview({ key: requestKey, summary: result, error: null }))
      .catch((error) => {
        if (controller.signal.aborted) return
        setPreview({ key: requestKey, summary: null, error: describeError('算题数', error) })
      }), 250)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [open, unitKey, counts, nameLine, total, wordKeysKey, requestKey])

  async function submit() {
    setBusy(true)
    setSubmitError(null)
    try {
      const result = await createUnitPractice(unitKey, {
        counts, answersAtEnd, nameLine, target, wordKeys: wordKeysKey ? wordKeysKey.split('\n') : undefined,
      })
      onDone({ draftPaperId: result.draftPaperId, target: result.target, picked: result.picked })
    } catch (error) {
      setSubmitError(describeError('做成草稿卷', error))
    } finally {
      setBusy(false)
    }
  }

  const status = total === 0
    ? { kind: 'error' as const, text: '至少选一种练法' }
    : previewError
      ? { kind: 'error' as const, text: previewError }
      : summary ? practiceSummaryText(summary) : null
  const empty = total === 0 || summary?.picked === 0

  return (
    <Dialog open={open} onClose={onClose} title="出一页单元练习" closeLabel="关闭" size="md"
      description={unitLabel ? `${unitLabel} · 按高考价值挑题，学生卷一页 A4` : '按高考价值挑题，学生卷一页 A4'}
      className="unit-practice-dialog"
      cancel={{ label: '取消' }}
      confirm={{ label: target === 'new' ? '做成草稿卷' : '加进草稿卷', onClick: submit, busy, disabled: empty || busy }}>
      <div className="unit-practice-fields">
        {TYPES.map(({ type, label, hint, options }) => (
          <SegmentedField key={type} label={label} hint={hint} size="sm"
            value={String(counts[type])} options={countOptions(options)}
            onChange={(value) => setCounts((prev) => ({ ...prev, [type]: Number(value) }))} />
        ))}
        <Checkbox checked={nameLine} onChange={(event) => setNameLine(event.currentTarget.checked)}>
          标题下印「班级、姓名」
        </Checkbox>
        <Checkbox checked={answersAtEnd} onChange={(event) => setAnswersAtEnd(event.currentTarget.checked)}>
          答案印在背面（多一页）
        </Checkbox>
        <SegmentedField label="放到" size="sm" value={target} options={TARGET_OPTIONS} onChange={setTarget} />
        {status && <Notice kind={status.kind} aria-live="polite">{status.text}</Notice>}
        {submitError && <Notice kind="error">{submitError}</Notice>}
      </div>
    </Dialog>
  )
}
