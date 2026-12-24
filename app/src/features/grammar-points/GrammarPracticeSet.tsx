/**
 * 手机「现在练」：当场做一组单空小题（最多 10 道）。每道填完点「对答案」，错了先提示、再给答案（见下）。规划线程 12-10 定：一期只对答案、看思考点，不记作答，
 * 页面上不出正确率、连对一类统计；不强制做完。
 */
import { useState, type FormEvent, type ReactNode } from 'react'
import '../../shared-ui/highlight.css'
import { Button } from '../../shared-ui/Button.tsx'
import { TextField } from '../../shared-ui/Field.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { describeError } from '../shared/errorCopy.ts'
import { checkGrammarBlank, type GrammarBlankCheck, type GrammarBlankItem } from '../../services/grammarSingleBlank.ts'
import { GrammarBlankStem } from './GrammarBlankStem.tsx'
import { grammarAnswerFacetLabel, grammarAnswerRouteLabel, sourceLine } from './grammarPointsModel.ts'

/**
 * 一道题的几步（规划线程 12-10 定）：
 * - 对了：直接给思考点（解析 + 依据）。
 * - 第一次错：只在题面里标亮依据词、给「考点 · 路线」一行，按钮「再填一次」「看答案」——先让学生自己再想。
 * - 第二次错，或点了「看答案」：给答案、解析和每条依据的关系。
 */
type Stage = 'answering' | 'right' | 'nudge' | 'revealed'
type Attempt = { response: string; busy: boolean; stage: Stage; wrongs: number; result: GrammarBlankCheck | null; error: string }
const START: Attempt = { response: '', busy: false, stage: 'answering', wrongs: 0, result: null, error: '' }

function Thinking({ result }: { result: GrammarBlankCheck }) {
  const related = result.evidence.filter((entry) => entry.relation)
  return <>
    {result.reason && <p className="gp-feedback-reason">{result.reason}</p>}
    {related.length > 0 && (
      <ul className="gp-feedback-evidence" aria-label="依据">
        {related.map((entry, index) => (
          <li key={index}><mark className="eqb-highlight" lang="en">{entry.text}</mark><span>{entry.relation}</span></li>
        ))}
      </ul>
    )}
  </>
}

function PointLine({ result }: { result: GrammarBlankCheck }) {
  return (
    <p className="gp-feedback-point">
      <span className="gp-feedback-label">考点</span>
      {grammarAnswerFacetLabel(result.facetKey, result.answers)}{result.route ? ` · ${grammarAnswerRouteLabel(result.facetKey, result.route, result.answers)}` : ''}
    </p>
  )
}

function PracticeItem({ item, number }: { item: GrammarBlankItem; number: number }) {
  const [attempt, setAttempt] = useState<Attempt>(START)
  const { result, stage } = attempt

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const response = attempt.response.trim()
    if (!response || attempt.busy || stage !== 'answering') return
    setAttempt((current) => ({ ...current, busy: true, error: '' }))
    try {
      const checked = await checkGrammarBlank(item.itemId, response)
      setAttempt((current) => {
        if (checked.correct) return { ...current, busy: false, result: checked, stage: 'right' }
        const wrongs = current.wrongs + 1
        return { ...current, busy: false, result: checked, wrongs, stage: wrongs >= 2 ? 'revealed' : 'nudge' }
      })
    } catch (error) {
      setAttempt((current) => ({ ...current, busy: false, error: describeError('对答案', error) }))
    }
  }

  // 依据词：错了以后（提示和揭晓两步）在题面里一直标着，再填时也看得见。
  const evidenceTerms = result && !result.correct ? result.evidence.map((entry) => entry.text).filter(Boolean) : undefined
  const locked = stage === 'right' || stage === 'revealed'
  return (
    <li className="gp-practice-item" data-result={stage === 'right' ? 'right' : stage === 'revealed' ? 'wrong' : undefined}>
      <div className="gp-practice-head">
        <span className="gp-practice-no">{number}</span>
        <span className="gp-practice-source">{sourceLine(item)}</span>
      </div>
      <GrammarBlankStem stem={item.stem} number={number} evidence={evidenceTerms} />
      <form className="gp-practice-form" onSubmit={submit}>
        <TextField label={`第 ${number} 题作答`} hideLabel size="md" value={attempt.response} autoComplete="off"
          autoCapitalize="off" spellCheck={false} maxLength={80} readOnly={stage !== 'answering'} placeholder="填这一空"
          onChange={(event) => setAttempt((current) => ({ ...current, response: event.target.value }))} />
        {stage === 'answering' && (
          <Button type="submit" tone="strong" busy={attempt.busy} disabled={!attempt.response.trim()}>对答案</Button>
        )}
      </form>
      {attempt.error && <Notice kind="error">{attempt.error}</Notice>}
      {result && stage === 'nudge' && (
        <div className="gp-feedback" role="status">
          <p className="gp-feedback-verdict">还不对，看看标亮的词</p>
          <PointLine result={result} />
          <div className="gp-feedback-actions">
            <Button tone="strong" onClick={() => setAttempt((current) => ({ ...current, response: '', stage: 'answering' }))}>再填一次</Button>
            <Button tone="quiet" onClick={() => setAttempt((current) => ({ ...current, stage: 'revealed' }))}>看答案</Button>
          </div>
        </div>
      )}
      {result && locked && (
        <div className="gp-feedback" role="status">
          <p className="gp-feedback-verdict">
            {stage === 'right' ? '对了' : <>答案是 <strong lang="en">{result.answers.join(' / ')}</strong></>}
          </p>
          <PointLine result={result} />
          <Thinking result={result} />
        </div>
      )}
    </li>
  )
}

type SetProps = {
  items: GrammarBlankItem[]
  /** 同一类再随机抽一组；没有（练的是已选的题）就不给这个按钮。 */
  onAgain?: () => void
  onDone: () => void
}

export function GrammarPracticeSet({ items, onAgain, onDone }: SetProps): ReactNode {
  return (
    <div className="gp-practice">
      <h1 className="gp-practice-title">现在练<span>{items.length} 道</span></h1>
      <ol className="gp-practice-list">
        {items.map((item, index) => <PracticeItem key={item.itemId} item={item} number={index + 1} />)}
      </ol>
      <div className="gp-practice-end">
        {onAgain && <Button tone="strong" onClick={onAgain}>再来一组</Button>}
        <Button tone={onAgain ? 'quiet' : 'strong'} onClick={onDone}>回到题目列表</Button>
      </div>
    </div>
  )
}
