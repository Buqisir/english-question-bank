import { useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from '../../shared-ui/Dialog'
import { Notice } from '../../shared-ui/Notice'
import { notebookErrorCopy, recordListeningAttempts, type AddQuestion } from './api'
import './listeningNotebook.css'

/**
 * 考完在整卷页自己记错题（Spec v2 第二刀，Owner 2026-12-08「这一刀一起做」）：
 * 先勾错了的题；勾上才展开这道的选项（带原文），默认「不记得」——填了字母才能按坑分组、推同坑新题，
 * 不填也能记（考完常记不清，不逼学生乱填）。页面上不给正确答案；选到正确答案的服务器不记，回来告诉学生。
 */

export type MistakeSelection = Omit<AddQuestion, 'questionId'> & {
  questions: { questionId: string; questionNo: string; stem: string; options: { label: string; text: string }[] }[]
  trigger: HTMLButtonElement | null
}

const FORGOT = ''

export function MarkMistakesDialog({ selection, onClose, onSaved }: {
  selection: MistakeSelection
  onClose: () => void
  /** recorded：记进去的题，按题号顺序；第一道可直接去听。 */
  onSaved: (message: string, recorded: { questionId: string }[]) => void
}) {
  // questionId → 选的字母，'' 是「不记得」；不在里面 = 没勾。
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const chosen = selection.questions.filter(question => question.questionId in picked)
  const set = (questionId: string, value: string | null) => setPicked(current => {
    const rest = Object.fromEntries(Object.entries(current).filter(([id]) => id !== questionId))
    return value === null ? rest : { ...rest, [questionId]: value }
  })

  async function submit() {
    if (!chosen.length || busy) return
    setBusy(true)
    setError(null)
    const { paperId, groupId, sourceAssetVersion, publicationDigest } = selection
    try {
      const { recorded, answeredCorrectly = [] } = await recordListeningAttempts(chosen.map(question => ({
        paperId, groupId, sourceAssetVersion, publicationDigest, questionId: question.questionId, marked: true,
        choice: picked[question.questionId] || null, clientId: crypto.randomUUID(),
      })))
      if (!active.current) return
      const correct = chosen.filter(question => answeredCorrectly.includes(question.questionId)).map(question => question.questionNo)
      onSaved([recorded ? `已记入错题 ${recorded} 道` : '', correct.length ? `第 ${correct.join('、')} 题选对了，未记` : '']
        .filter(Boolean).join('；'), chosen.filter(question => !answeredCorrectly.includes(question.questionId)))
      onClose()
    } catch (reason) {
      if (active.current) setError(reason)
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return <Dialog open onClose={onClose} returnFocus={() => selection.trigger} title="记错题" size="lg" busy={busy}
    description="勾上考试时错的题，记进「我的错题」。"
    cancel={{ label: '取消' }}
    confirm={{ label: chosen.length ? `记入 ${chosen.length} 道` : '记入错题', busy, disabled: !chosen.length }}
    onSubmit={event => { event.preventDefault(); void submit() }}
  >
    <div className="notebook-dialog-fields mark-mistakes-list">
      {selection.questions.map(question => {
        const checked = question.questionId in picked
        return <div key={question.questionId} className="mark-mistakes-question">
          <label className="notebook-choice">
            <input type="checkbox" checked={checked} disabled={busy}
              onChange={event => set(question.questionId, event.target.checked ? FORGOT : null)} />
            <span>第 {question.questionNo} 题</span>
            <span className="notebook-paper" lang="en">{question.stem}</span>
          </label>
          {checked && <fieldset className="mark-mistakes-options" disabled={busy}>
            <legend>考试时选了</legend>
            <label className="notebook-choice">
              <input type="radio" name={`mark-${question.questionId}`} checked={picked[question.questionId] === FORGOT}
                onChange={() => set(question.questionId, FORGOT)} />
              <span>不记得</span>
            </label>
            {question.options.map(option => <label className="notebook-choice" key={option.label}>
              <input type="radio" name={`mark-${question.questionId}`} checked={picked[question.questionId] === option.label}
                onChange={() => set(question.questionId, option.label)} />
              <span className="notebook-paper" lang="en">{option.label}. {option.text}</span>
            </label>)}
          </fieldset>}
        </div>
      })}
      {error != null && <Notice kind="error" danger>{notebookErrorCopy(error, '记错题')}</Notice>}
    </div>
  </Dialog>
}
