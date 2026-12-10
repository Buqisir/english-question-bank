/**
 * 手机「现在练」：当场做一组单空小题（默认 5 道）。每道填完点「对答案」，对了打勾，错了给答案和思考点
 * （解析 + 依据词在题面里标亮 + 每条依据一句说明）。规划线程 12-10 定：一期只对答案、看思考点，不记作答，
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
import { grammarFacetLabel, grammarRouteLabel, sourceLine } from './grammarPointsModel.ts'

type Attempt = { response: string; busy: boolean; result: GrammarBlankCheck | null; error: string }
const EMPTY: Attempt = { response: '', busy: false, result: null, error: '' }

function PracticeItem({ item, number }: { item: GrammarBlankItem; number: number }) {
  const [attempt, setAttempt] = useState<Attempt>(EMPTY)
  const result = attempt.result

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!attempt.response.trim() || attempt.busy) return
    setAttempt((current) => ({ ...current, busy: true, error: '' }))
    try {
      const checked = await checkGrammarBlank(item.itemId, attempt.response.trim())
      setAttempt((current) => ({ ...current, busy: false, result: checked }))
    } catch (error) {
      setAttempt((current) => ({ ...current, busy: false, error: describeError('对答案', error) }))
    }
  }

  const evidenceTerms = result && !result.correct ? result.evidence.map((entry) => entry.text).filter(Boolean) : undefined
  return (
    <li className="gp-practice-item" data-result={result ? (result.correct ? 'right' : 'wrong') : undefined}>
      <div className="gp-practice-head">
        <span className="gp-practice-no">{number}</span>
        <span className="gp-practice-source">{sourceLine(item)}</span>
      </div>
      <GrammarBlankStem stem={item.stem} number={number} evidence={evidenceTerms} />
      <form className="gp-practice-form" onSubmit={submit}>
        <TextField label={`第 ${number} 题作答`} hideLabel size="md" value={attempt.response} autoComplete="off"
          autoCapitalize="off" spellCheck={false} maxLength={80} readOnly={Boolean(result)} placeholder="填这一空"
          onChange={(event) => setAttempt((current) => ({ ...current, response: event.target.value }))} />
        {!result && <Button type="submit" tone="strong" busy={attempt.busy} disabled={!attempt.response.trim()}>对答案</Button>}
        {result && (
          <Button tone="quiet" onClick={() => setAttempt(EMPTY)}>再填一次</Button>
        )}
      </form>
      {attempt.error && <Notice kind="error">{attempt.error}</Notice>}
      {result && (
        <div className="gp-feedback" role="status">
          <p className="gp-feedback-verdict">
            {result.correct ? '对了' : <>答案是 <strong lang="en">{result.answers.join(' / ')}</strong></>}
          </p>
          {!result.correct && <>
            <p className="gp-feedback-point">
              <span className="gp-feedback-label">考点</span>
              {grammarFacetLabel(result.facetKey)}{result.route ? ` · ${grammarRouteLabel(result.facetKey, result.route)}` : ''}
            </p>
            {result.reason && <p className="gp-feedback-reason">{result.reason}</p>}
            {result.evidence.some((entry) => entry.relation) && (
              <ul className="gp-feedback-evidence" aria-label="依据">
                {result.evidence.filter((entry) => entry.relation).map((entry, index) => (
                  <li key={index}><mark className="eqb-highlight" lang="en">{entry.text}</mark><span>{entry.relation}</span></li>
                ))}
              </ul>
            )}
          </>}
        </div>
      )}
    </li>
  )
}

export function GrammarPracticeSet({ items, onDone }: { items: GrammarBlankItem[]; onDone: () => void }): ReactNode {
  return (
    <div className="gp-practice">
      <h1 className="gp-practice-title">现在练<span>{items.length} 道</span></h1>
      <ol className="gp-practice-list">
        {items.map((item, index) => <PracticeItem key={item.itemId} item={item} number={index + 1} />)}
      </ol>
      <div className="gp-practice-end">
        <Button tone="strong" onClick={onDone}>回到题目列表</Button>
      </div>
    </div>
  )
}
