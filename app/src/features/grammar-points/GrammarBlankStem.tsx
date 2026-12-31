/**
 * 一道单空题的题面：before + 空 + (提示词) + after。跨段处是 \n，分成几段。
 * 空和提示词直接用卷面语法填空那一套（PaperSurface.css 的 .ps-paper-blank-unit / .ps-paper-blank / .ps-paper-blank-hint，
 * 宽度和空与提示词的间距取 shared 的语法填空节奏表），给了 number 就把题号写在横线上。依据词用 HighlightText 标出。
 */
import type { CSSProperties, ReactNode } from 'react'
import '../../shared-ui/papersurface/PaperSurface.css'
import { grammarFillRhythm } from '../../../../shared/paper-canonical/grammarFillRhythm.mjs'
import { HighlightText } from '../../shared-ui/HighlightText.tsx'
import type { GrammarBlankStem as Stem } from '../../services/grammarSingleBlank.ts'

type Props = {
  stem: Stem
  number?: number
  /** 依据词：对过答案后标出。 */
  evidence?: readonly string[]
  className?: string
}

function Text({ text, evidence }: { text: string; evidence?: readonly string[] }) {
  return evidence?.length ? <HighlightText text={text} terms={evidence} /> : <>{text}</>
}

/** 按 \n 分段：空落在哪一段，那一段里画空。 */
const UNIT_STYLE = { '--ps-grammar-fill-prompt-gap': `${grammarFillRhythm.promptGeometry.gapEm}em` } as CSSProperties
const BLANK_STYLE = { '--ps-paper-blank-width': `${grammarFillRhythm.blankGeometry.widthEm}em` } as CSSProperties

export function GrammarBlankStem({ stem, number, evidence, className }: Props): ReactNode {
  const beforeParts = stem.before.split('\n')
  const afterParts = stem.after.split('\n')
  const lead = beforeParts.slice(0, -1)
  const tail = afterParts.slice(1)
  const blank = (
    <span className="ps-paper-blank-unit" data-canonical-grammar-fill-unit="" style={UNIT_STYLE}>
      <span className="ps-paper-blank ps-paper-blank--semantic" style={BLANK_STYLE}>
        {number ?? ''}<span className="visually-hidden">空</span>
      </span>
      {stem.hint && <span className="ps-paper-blank-hint">({stem.hint})</span>}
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
