import type { ReactNode } from 'react'
import { missingQuotes } from '../../../shared/paper-dictionary/halfQuotes.mjs'
import { Surface } from './Surface.tsx'
import { clozeBlank } from './reviewCardBlank.ts'
import './reviewCard.css'

/**
 * 复习卡（共享组件，Owner 2026-12-10 定样式：线程「做学生复习和多语言释义」）。
 *
 * 一张纸（Surface sheet）：上面一句真题原句，目标词加粗加一道雾薄荷下划线；填空卡把目标词换成首字母加空格。
 * 原句下一行小字出处。翻面后 back 放在一条细分隔线下面（词头、释义、回原卷由页面自己给）。
 * 卡面只画在复习类页面里，不进卷面、打印和 PDF。两个评分键不在卡里，由页面放在拇指区。
 */
export function ReviewCard({
  sentence,
  target,
  hideTarget = false,
  cue,
  source,
  back,
  label,
}: {
  sentence: string
  target: { start: number; end: number }
  /** 填空卡正面：目标词只留首字母。 */
  hideTarget?: boolean
  /** 原句上面的一行提示（填空卡给释义）。 */
  cue?: ReactNode
  source: string
  /** 翻面后的内容；没有就是正面。 */
  back?: ReactNode
  /** 读屏名字，如「第 3 张」。 */
  label: string
}) {
  // 只剩半边引号的句子，缺的那半只在这里画，target 不用挪（BUB-572）。
  const quotes = missingQuotes(sentence)
  const before = quotes.before + sentence.slice(0, target.start)
  const word = sentence.slice(target.start, target.end)
  const after = sentence.slice(target.end) + quotes.after
  const blank = clozeBlank(word)
  return (
    <Surface as="article" variant="sheet" padding="md" className="eqb-review-card" aria-label={label} data-flipped={back ? '' : undefined}>
      {cue ? <p className="eqb-review-card-cue">{cue}</p> : null}
      <p className="eqb-review-card-sentence" lang="en">
        {before}
        {hideTarget
          ? (
            <span className="eqb-review-card-blank" aria-label={`空格，首字母 ${blank.first}，共 ${Array.from(word).length} 个字母`}>
              {blank.first}<span aria-hidden="true">{blank.dashes}</span>
              {blank.letters ? <span className="eqb-review-card-letters" aria-hidden="true">（{blank.letters} 个字母）</span> : null}
            </span>
          )
          : <strong className="eqb-review-card-target">{word}</strong>}
        {after}
      </p>
      <p className="eqb-review-card-source">{source}</p>
      {back ? <div className="eqb-review-card-back">{back}</div> : null}
    </Surface>
  )
}
