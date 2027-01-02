/**
 * 拆词卡（BUB-518）：獭獭词典没有词条的派生词（unhappiness、reconsider），查词落空时不再只说「该词暂未加入」，
 * 改给拆解（前缀 + 课标词 + 后缀，词根能点到它的词条，每个词缀一句说明）和通用词典的常用义；
 * 合成词（breakthrough、well-known）给两个部件的链接，有对应短语词条（break through）时先指过去。
 * 缩写（don't → do + not）逐词给链接，一种以上的读法都列（BUB-595）。
 * 只拆意思能从字面推出来的词；拆法不可信或意思看不出来的只给释义（数据侧已经筛过，这里有什么显示什么）。
 * 查词框、词条页、点词卡（卷面和听力原文）共用；quick 是点词卡里的紧凑版。
 */
import { Fragment, useContext, useEffect, useState, type ReactNode } from 'react'
import { Chip } from '../../shared-ui/Chip'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { fetchWordBreakdown, type OtterEntryLink, type WordBreakdown as Breakdown } from '../../services/paperDictionary'
import { EntryBodySkeleton } from './EntrySkeleton'
import { LookupStartContext } from './lookupStart'

const wordHref = (entryId: string) => `?${new URLSearchParams({ view: 'word', w: entryId })}`
const partLabel = ({ text, kind }: { text: string; kind: string }) => kind === 'prefix' ? `${text}-` : kind === 'suffix' ? `-${text}` : text

/**
 * 构词公式行（「派生词 re- + think」「合成词 wild + life」「相关词 equipment」）：拆词卡和词条页（升了词条的派生词、
 * 合成词，BUB-518 12-17）共用。词根、部件能点到它的词条。
 */
export function BreakdownFormula({ parts, compound, label = compound ? '合成词' : '派生词', related }: {
  parts?: Breakdown['parts']
  compound?: boolean
  /** 行首的标签；默认按 compound 写「合成词」或「派生词」。 */
  label?: string
  related?: OtterEntryLink | null
}) {
  return <>
    {parts && <p className="otter-breakdown-formula" lang="en">
      <Chip>{label}</Chip>{' '}
      {parts.map((part, index) => <Fragment key={index}>
        {index > 0 && <span className="otter-breakdown-plus" aria-hidden="true">+</span>}
        {(part.kind === 'base' || part.kind === 'part') && part.entryId
          ? <a className="otter-breakdown-base" href={wordHref(part.entryId)}>{part.text}</a>
          : <span className={`otter-breakdown-affix otter-breakdown-affix--${part.kind}`}>{partLabel(part)}</span>}
      </Fragment>)}
    </p>}
    {related && <p className="otter-breakdown-formula">
      <Chip>相关词</Chip> <a className="otter-breakdown-base" lang="en" href={wordHref(related.entryId)}>{related.headword}</a>
    </p>}
  </>
}

export function WordBreakdown({ word, density, notFound, context = '', markContext = true }: {
  word: string
  density: 'quick' | 'full'
  context?: string
  /** false：点的是完形、七选五、语法选择的选项，侧表义项照样排第一，但不标「本文」（BUB-594）。 */
  markContext?: boolean
  /** 拆词表里也没有时显示的（通常是「该词暂未加入」）。 */
  notFound: ReactNode
}) {
  const [state, setState] = useState<{ word: string; result: Breakdown | null } | null>(null)
  // 接着查词条那一段等：灰块不断、不重新数 300ms。
  const phase = useDelayedBusy(state?.word !== word, { pendingSince: useContext(LookupStartContext).current })
  useEffect(() => {
    const controller = new AbortController()
    fetchWordBreakdown(word, controller.signal, context)
      .then(result => { if (!controller.signal.aborted) setState({ word, result }) })
      // 拆词卡是锦上添花：接口出错就当没有，照旧说「暂未加入」。
      .catch(() => { if (!controller.signal.aborted) setState({ word, result: null }) })
    return () => controller.abort()
  }, [word, context])

  // 整页的灰块出了就留满 500ms；小卡等完就换（DESIGN.md §5 Waiting）。
  if (state?.word !== word || (density === 'full' && phase === 'waiting')) {
    return <EntryBodySkeleton density={density} reserved={phase !== 'waiting'} />
  }
  const { result } = state
  if (!result) return <>{notFound}</>
  const quick = density === 'quick'
  const senses = quick ? result.senses.slice(0, 2) : result.senses
  const compound = result.kind === 'compound'
  return (
    <section className={`otter-breakdown otter-breakdown--${density}`} aria-label="构词">
      {result.parts && <>
        <BreakdownFormula parts={result.parts} compound={compound}
          label={result.kind === 'contraction' ? '缩写' : result.kind === 'possessive' ? '所有格' : undefined} />
        {result.alsoParts?.map((parts, index) => <BreakdownFormula key={index} parts={parts} label="也可能是" />)}
        {/* 现场拆的派生词（guessed）没有整词释义，词根也列一条常用义；现场拆的合成词（ground-level）部件不列义：
            常用义第一条常常不是这里的意思（level 取成「程度」，Owner 12-17），只留部件链接；
            在开头、结尾固定是另一个意思的（student-led 的 -led），释义是人工定的，像词缀一样列（BUB-552）。 */}
        <dl className="otter-breakdown-notes">
          {result.parts.filter(part => part.zh && (part.fixed || (result.guessed && part.kind !== 'part') || part.kind === 'prefix' || part.kind === 'suffix')).map((part, index) => <div key={index}>
            <dt lang="en">{partLabel(part.fixed ? { text: part.text, kind: part.fixed === 'head' ? 'prefix' : 'suffix' } : part)}</dt>
            <dd>{part.zh}{!quick && part.examples?.length ? <span className="otter-breakdown-examples" lang="en">
              {part.examples.join(', ')}</span> : null}</dd>
          </div>)}
        </dl>
        {result.phrase && <p className="otter-breakdown-phrase">
          短语 <a lang="en" href={wordHref(result.phrase.entryId)}>{result.phrase.headword}</a>
        </p>}
      </>}
      {result.related && <BreakdownFormula related={result.related} />}
      {senses.length > 0 && <ul className="otter-breakdown-senses">
        {senses.map((sense, index) => <li key={index} className="otter-gloss">
          {markContext && sense.inContext && <Chip>本文</Chip>} <i lang="en">{sense.pos}</i> {sense.zh}</li>)}
      </ul>}
    </section>
  )
}
