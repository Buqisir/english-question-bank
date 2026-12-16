/**
 * 拆词卡（BUB-518）：獭獭词典没有词条的派生词（unhappiness、reconsider），查词落空时不再只说「该词暂未加入」，
 * 改给拆解（前缀 + 课标词 + 后缀，词根能点到它的词条，每个词缀一句说明）和通用词典的常用义；
 * 合成词（breakthrough、well-known）给两个部件的链接，有对应短语词条（break through）时先指过去。
 * 只拆意思能从字面推出来的词；拆法不可信或意思看不出来的只给释义（数据侧已经筛过，这里有什么显示什么）。
 * 查词框、词条页、点词卡（卷面和听力原文）共用；quick 是点词卡里的紧凑版。
 */
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { Chip } from '../../shared-ui/Chip'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { fetchWordBreakdown, type WordBreakdown as Breakdown } from '../../services/paperDictionary'

const wordHref = (entryId: string) => `?${new URLSearchParams({ view: 'word', w: entryId })}`
const partLabel = ({ text, kind }: { text: string; kind: string }) => kind === 'prefix' ? `${text}-` : kind === 'suffix' ? `-${text}` : text

export function WordBreakdown({ word, density, notFound, context = '' }: {
  word: string
  density: 'quick' | 'full'
  context?: string
  /** 拆词表里也没有时显示的（通常是「该词暂未加入」）。 */
  notFound: ReactNode
}) {
  const [state, setState] = useState<{ word: string; result: Breakdown | null } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    fetchWordBreakdown(word, controller.signal, context)
      .then(result => { if (!controller.signal.aborted) setState({ word, result }) })
      // 拆词卡是锦上添花：接口出错就当没有，照旧说「暂未加入」。
      .catch(() => { if (!controller.signal.aborted) setState({ word, result: null }) })
    return () => controller.abort()
  }, [word, context])

  if (state?.word !== word) {
    return <SkeletonGate pending label="正在查词典" skeleton={<><Skeleton height={12} /><Skeleton width="68%" height={12} /></>} />
  }
  const { result } = state
  if (!result) return <>{notFound}</>
  const quick = density === 'quick'
  const senses = quick ? result.senses.slice(0, 2) : result.senses
  const compound = result.kind === 'compound'
  return (
    <section className={`otter-breakdown otter-breakdown--${density}`} aria-label="构词">
      {result.parts && <>
        <p className="otter-breakdown-formula" lang="en">
          <Chip>{compound ? '合成词' : '派生词'}</Chip>{' '}
          {result.parts.map((part, index) => <Fragment key={index}>
            {index > 0 && <span className="otter-breakdown-plus" aria-hidden="true">+</span>}
            {(part.kind === 'base' || part.kind === 'part') && part.entryId
              ? <a className="otter-breakdown-base" href={wordHref(part.entryId)}>{part.text}</a>
              : <span className={`otter-breakdown-affix otter-breakdown-affix--${part.kind}`}>{partLabel(part)}</span>}
          </Fragment>)}
        </p>
        {/* 现场拆的词（guessed）没有整词释义，词根和每个部件也各列一条常用义。 */}
        <dl className="otter-breakdown-notes">
          {result.parts.filter(part => part.zh && (result.guessed || part.kind === 'prefix' || part.kind === 'suffix')).map((part, index) => <div key={index}>
            <dt lang="en">{partLabel(part)}</dt>
            <dd>{part.zh}{!quick && part.examples?.length ? <span className="otter-breakdown-examples" lang="en">
              {part.examples.join(', ')}</span> : null}</dd>
          </div>)}
        </dl>
        {result.phrase && <p className="otter-breakdown-phrase">
          短语 <a lang="en" href={wordHref(result.phrase.entryId)}>{result.phrase.headword}</a>
        </p>}
      </>}
      {result.related && <p className="otter-breakdown-formula">
        <Chip>相关词</Chip> <a className="otter-breakdown-base" lang="en" href={wordHref(result.related.entryId)}>{result.related.headword}</a>
      </p>}
      {senses.length > 0 && <ul className="otter-breakdown-senses">
        {senses.map((sense, index) => <li key={index} className="otter-gloss">
          {sense.inContext && <Chip>本文</Chip>} <i lang="en">{sense.pos}</i> {sense.zh}</li>)}
      </ul>}
    </section>
  )
}
