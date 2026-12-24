/**
 * 练习纸预览（原型）：勾选的单空小题排成「单句语法填空」块的样子——题面页 + 答案页。
 * 正式版「做成练习纸」是把这批题作为一个内容块放进草稿卷（draft_paper_blocks，等规划线程和 Owner 点头后再写），
 * 由草稿卷的共享排版层出 PDF；这里只给验收看版式：按考点分组、题号连续、带上文的题上文同字号不加灰、答案页给答案和思考点。
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { describeError } from '../shared/errorCopy.ts'
import { fetchGrammarBlankAnswers, type GrammarBlankFeedback, type GrammarBlankItem } from '../../services/grammarSingleBlank.ts'
import { GrammarBlankStem } from './GrammarBlankStem.tsx'
import { grammarAnswerFacetLabel, grammarAnswerRouteLabel, grammarFacetLabel, sourceLine } from './grammarPointsModel.ts'

type Props = {
  open: boolean
  items: GrammarBlankItem[]
  onClose: () => void
  /** 「放进草稿卷」：照预览的顺序和「印答案页」存成一个块；成功后由调用处关预览、给提示。 */
  onAddToDraft: (itemIds: string[], answersAtEnd: boolean) => Promise<void>
}

function groupsByFacet(items: GrammarBlankItem[]) {
  const groups: Array<{ facetKey: string; items: Array<{ item: GrammarBlankItem; number: number }> }> = []
  items.forEach((item, index) => {
    const last = groups.at(-1)
    if (last?.facetKey === item.facetKey) last.items.push({ item, number: index + 1 })
    else groups.push({ facetKey: item.facetKey, items: [{ item, number: index + 1 }] })
  })
  return groups
}

/** 答案下的小字一行：考点 · 路线 · 出处（不单列考点栏）。 */
function answerMeta(item: GrammarBlankItem, answers?: string[]): string {
  const route = item.route ? grammarAnswerRouteLabel(item.facetKey, item.route, answers) : ''
  return [grammarAnswerFacetLabel(item.facetKey, answers), route, sourceLine(item)].filter(Boolean).join(' · ')
}

export function GrammarSheetPreview({ open, items, onClose, onAddToDraft }: Props): ReactNode {
  const [answers, setAnswers] = useState<Map<string, GrammarBlankFeedback> | null>(null)
  const [error, setError] = useState('')
  // 印答案页：默认印（存进块里就是 answersAtEnd）。
  const [withAnswers, setWithAnswers] = useState(true)
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState('')

  async function addToDraft() {
    if (adding) return
    setAdding(true)
    setAddError('')
    try {
      await onAddToDraft(items.map((item) => item.itemId), withAnswers)
    } catch (cause) {
      setAddError(describeError('放进草稿卷', cause))
    } finally {
      setAdding(false)
    }
  }

  useEffect(() => {
    if (!open || items.length === 0) return
    let alive = true
    setAnswers(null)
    setError('')
    fetchGrammarBlankAnswers(items.map((item) => item.itemId))
      .then((body) => { if (alive) setAnswers(new Map(body.items.map((entry) => [entry.itemId, entry]))) })
      .catch((cause) => { if (alive) setError(describeError('取答案', cause)) })
    return () => { alive = false }
  }, [open, items])

  const groups = groupsByFacet(items)
  return (
    <Dialog open={open} onClose={onClose} title="练习纸预览" size="lg" closeLabel="关闭预览"
      description={`${items.length} 道 · 按考点分组，真题在前`} bodyClassName="gp-sheet-body"
      confirm={{ label: '放进草稿卷', onClick: () => { void addToDraft() }, busy: adding }} cancel={{ label: '再挑挑' }}
      footnote="放进去以后在草稿卷里排版、打印">
      {addError && <Notice kind="error">{addError}</Notice>}
      <Checkbox className="gp-sheet-option" checked={withAnswers} onChange={(event) => setWithAnswers(event.target.checked)}>印答案页</Checkbox>
      <article className="gp-sheet" aria-label="题面页">
        <h3 className="gp-sheet-title">语法填空 · 单句练习</h3>
        <p className="gp-sheet-direction">阅读下列句子，在空白处填入 1 个适当的单词或括号内单词的正确形式。</p>
        {groups.map((group) => (
          <section key={`${group.facetKey}-${group.items[0].number}`} className="gp-sheet-group">
            <h4>{grammarFacetLabel(group.facetKey)}</h4>
            <ol start={group.items[0].number}>
              {group.items.map(({ item, number }) => (
                <li key={item.itemId} value={number}><GrammarBlankStem stem={item.stem} number={number} /></li>
              ))}
            </ol>
          </section>
        ))}
      </article>
      {withAnswers && <article className="gp-sheet gp-sheet-answers" aria-label="答案页">
        <h3 className="gp-sheet-title">答案与思考点</h3>
        {error && <Notice kind="error">{error}</Notice>}
        <ol>
          {items.map((item, index) => {
            const entry = answers?.get(item.itemId)
            return (
              <li key={item.itemId} value={index + 1}>
                <span className="gp-sheet-answer-no">{index + 1}.</span>
                <strong lang="en">{entry ? entry.answers.join(' / ') : '…'}</strong>
                {entry?.reason && <span className="gp-sheet-reason">{entry.reason}</span>}
                <span className="gp-sheet-source">{answerMeta(item, entry?.answers)}</span>
              </li>
            )
          })}
        </ol>
      </article>}
    </Dialog>
  )
}
