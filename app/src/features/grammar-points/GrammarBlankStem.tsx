/**
 * 一道单空题的题面：before + 空 + (提示词) + after。跨段处是 \n，分成几段。
 * 空画成卷面那种细横线（宽 3.3em，同 shared/papersurface/blankRuling 的短空）；给了 number 就把题号写在横线上方正中，
 * 给了 filled 就把填好的字写在横线上（对答案后用）。依据词用 HighlightText 标出（只在对过答案之后）。
 */
import type { ReactNode } from 'react'
import { HighlightText } from '../../shared-ui/HighlightText.tsx'
import type { GrammarBlankStem as Stem } from '../../services/grammarSingleBlank.ts'

type Props = {
  stem: Stem
  number?: number
  filled?: string
  /** 依据词：对过答案后标出。 */
  evidence?: readonly string[]
  className?: string
}

function Text({ text, evidence }: { text: string; evidence?: readonly string[] }) {
  return evidence?.length ? <HighlightText text={text} terms={evidence} /> : <>{text}</>
}

/** 按 \n 分段：空落在哪一段，那一段里画空。 */
export function GrammarBlankStem({ stem, number, filled, evidence, className }: Props): ReactNode {
  const beforeParts = stem.before.split('\n')
  const afterParts = stem.after.split('\n')
  const lead = beforeParts.slice(0, -1)
  const tail = afterParts.slice(1)
  const blank = (
    <span className="gp-blank" data-filled={filled ? '' : undefined}>
      <span className="gp-blank-rule" aria-hidden={filled ? undefined : true}>{filled ?? (number ?? '')}</span>
      {!filled && <span className="visually-hidden">空</span>}
      {stem.hint && <span className="gp-blank-hint">({stem.hint})</span>}
    </span>
  )
  return (
    <div className={className ? `gp-stem ${className}` : 'gp-stem'}>
      {lead.map((text, index) => <p key={`b${index}`}><Text text={text} evidence={evidence} /></p>)}
      <p>
        <Text text={beforeParts.at(-1) ?? ''} evidence={evidence} />
        {blank}
        <Text text={afterParts[0] ?? ''} evidence={evidence} />
      </p>
      {tail.map((text, index) => <p key={`a${index}`}><Text text={text} evidence={evidence} /></p>)}
    </div>
  )
}
