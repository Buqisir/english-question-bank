import { useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from '../../shared-ui/Dialog'
import { ChipToggle } from '../../shared-ui/Chip'
import { TextAreaField } from '../../shared-ui/Field'
import { Notice } from '../../shared-ui/Notice'
import { describeError } from '../shared/errorCopy'
import {
  MEMBER_REPORT_KIND_LABEL,
  reportLabel,
  submitMemberReport,
  type MemberReportKind,
  type MemberReportLocation,
  type MemberReportPart,
} from './memberReportsApi'
import './memberReports.css'

/**
 * 报告问题（社区共建 C3，T3，2026-12-10；方案「C3 纠错共建」，规划线程定的五处）：
 * 先点第几题（默认讲评里选中的那题，没选就是整组），再选问题类型，按类型给一行位置，
 * 最后可选写一句说明（只有编辑和核对的人看得到）。从选中文字的「报告这里有错」进来时，选中的原文自动带上。
 * 自动带的只有播放器时间（录音问题）、视图和屏宽（排版问题），不带别的设备信息。
 *
 * 调研（方案文档里写全）：Khan Academy 的「Report a problem」被用户叫作黑洞（只收不回）；OpenStax 题目角上一个三角
 * 打开勘误表、每一阶段邮件告知；OSM Notes 在地图上落点 + 一句话；MDN 页脚报告进 issue 模板、关闭时写原因；
 * AnkiHub「Suggest a change」先选类型再写理由。这里取「先类型、再位置、说明可选」，再补上回音。
 */

export type ReportQuestion = { questionId: string; questionNo: string | number; options?: string[] }

export type ReportTarget = {
  paperId: string
  groupId: string
  /** 卷名，拼进回音那一句（「2024 全国甲卷第 23 题」）。 */
  paperTitle: string
  groupTitle: string
  questions: ReportQuestion[]
  /** 默认选中的题（讲评里选中的那题）。 */
  questionId?: string | null
  /** 从选中文字进来时带的原文。 */
  quote?: string
  /** 听力题组才有「录音问题」。 */
  listening?: boolean
  /** 录音问题时读播放器当前时间（秒）；读不到给 null。 */
  audioSeconds?: () => number | null
  /** 排版问题时带上的视图名（paper / detail）。 */
  view: string
  trigger: HTMLElement | null
}

const KIND_ORDER: MemberReportKind[] = ['answer', 'text', 'audio', 'layout', 'analysis']
const TEXT_PARTS: { part: MemberReportPart; label: string }[] = [
  { part: 'stem', label: '题干' },
  { part: 'option', label: '选项' },
  { part: 'passage', label: '文章 / 原文' },
]
const NOTE_MAX = 200

function formatSeconds(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

export function ReportProblemDialog({ target, onClose, onSubmitted }: {
  target: ReportTarget
  onClose: () => void
  /** 提交成功：调用处关掉对话框、演致谢时刻。 */
  onSubmitted: (result: { id: string; merged: boolean; keepsake?: { kind: 'scallop' } | null; label: string }) => void
}) {
  const initialQuestion = target.questions.some(question => question.questionId === target.questionId)
    ? target.questionId ?? null
    : target.questions.length === 1 ? target.questions[0].questionId : null
  const [questionId, setQuestionId] = useState<string | null>(initialQuestion)
  const [kind, setKind] = useState<MemberReportKind | null>(target.quote ? 'text' : null)
  const [part, setPart] = useState<MemberReportPart | null>(null)
  const [option, setOption] = useState<string | null>(null)
  const [suggested, setSuggested] = useState<string | null>(null)
  // 选得太长时只带前 300 字（服务端上限 MEMBER_REPORT_QUOTE_MAX），够核对定位。
  const [quote, setQuote] = useState(() => [...(target.quote ?? '')].slice(0, 300).join('').trim())
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [seconds] = useState(() => target.audioSeconds?.() ?? null)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const kinds = KIND_ORDER.filter(entry => entry !== 'audio' || target.listening)
  const question = target.questions.find(entry => entry.questionId === questionId)
  const options = question?.options ?? []
  const viewportWidth = typeof window === 'undefined' ? null : Math.round(window.innerWidth)

  function location(): MemberReportLocation {
    if (kind === 'text') {
      return {
        ...(part && { part }),
        ...(part === 'option' && option && { option }),
        ...(quote && { quote }),
      }
    }
    if (kind === 'answer') return suggested ? { suggestedAnswer: suggested } : {}
    if (kind === 'audio') return seconds !== null ? { seconds } : {}
    if (kind === 'layout') return { view: target.view, ...(viewportWidth && { viewportWidth }) }
    return { ...(quote && { quote }) }
  }

  async function submit() {
    if (!kind || busy) return
    setBusy(true)
    setError('')
    const label = reportLabel(target, questionId)
    try {
      const result = await submitMemberReport({
        paperId: target.paperId, groupId: target.groupId, questionId, kind, location: location(), note: note.trim(), label,
        paperTitle: target.paperTitle,
      })
      if (!active.current) return
      onSubmitted({ ...result, label })
    } catch (reason) {
      if (active.current) setError(describeError('报告', reason))
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return <Dialog open onClose={onClose} returnFocus={() => target.trigger} title="报告问题" size="md" busy={busy}
    className="member-report-dialog"
    cancel={{ label: '取消' }}
    confirm={{ label: '提交', busy, disabled: !kind }}
    onSubmit={event => { event.preventDefault(); void submit() }}
  >
    <div className="member-report-fields">
      {target.questions.length > 1 && <fieldset className="member-report-group">
        <legend>哪一题</legend>
        <div className="member-report-chips">
          {target.questions.map(entry => <ChipToggle key={entry.questionId} pressed={questionId === entry.questionId}
            onClick={() => { setQuestionId(entry.questionId); setOption(null); setSuggested(null) }}>
            第 {entry.questionNo} 题
          </ChipToggle>)}
          <ChipToggle pressed={questionId === null} onClick={() => setQuestionId(null)}>整组</ChipToggle>
        </div>
      </fieldset>}

      <fieldset className="member-report-group">
        <legend>什么问题</legend>
        <div className="member-report-chips">
          {kinds.map(entry => <ChipToggle key={entry} pressed={kind === entry} onClick={() => setKind(entry)}>
            {MEMBER_REPORT_KIND_LABEL[entry]}
          </ChipToggle>)}
        </div>
      </fieldset>

      {kind === 'text' && <fieldset className="member-report-group">
        <legend>错在哪里<span className="member-report-optional">（可不选）</span></legend>
        <div className="member-report-chips">
          {TEXT_PARTS.map(entry => <ChipToggle key={entry.part} pressed={part === entry.part}
            onClick={() => setPart(part === entry.part ? null : entry.part)}>{entry.label}</ChipToggle>)}
        </div>
        {part === 'option' && options.length > 0 && <div className="member-report-chips">
          {options.map(label => <ChipToggle key={label} pressed={option === label}
            onClick={() => setOption(option === label ? null : label)}>{label}</ChipToggle>)}
        </div>}
      </fieldset>}

      {kind === 'answer' && options.length > 0 && <fieldset className="member-report-group">
        <legend>我认为应是<span className="member-report-optional">（可不选）</span></legend>
        <div className="member-report-chips">
          {options.map(label => <ChipToggle key={label} pressed={suggested === label}
            onClick={() => setSuggested(suggested === label ? null : label)}>{label}</ChipToggle>)}
        </div>
      </fieldset>}

      {quote && (kind === 'text' || kind === 'analysis') && <div className="member-report-quote">
        <span className="member-report-quote-label">选中的文字</span>
        <q lang="en">{quote}</q>
        <button type="button" className="member-report-quote-remove" onClick={() => setQuote('')}>不带上</button>
      </div>}

      {kind === 'audio' && seconds !== null && <p className="member-report-auto">会附上播放器的位置 {formatSeconds(seconds)}</p>}
      {kind === 'layout' && <p className="member-report-auto">会附上现在的页面和屏幕宽度</p>}

      <TextAreaField label="说明（可不填）" hint="只有编辑和核对的人看得到" rows={3} maxLength={NOTE_MAX}
        value={note} onChange={event => setNote(event.target.value)} disabled={busy} />

      {error && <Notice kind="error" danger>{error}</Notice>}
    </div>
  </Dialog>
}
