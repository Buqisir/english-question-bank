/**
 * 拆词卡（BUB-518）：獭獭词典没有词条的派生词（unhappiness、reconsider），查词落空时不再只说「该词暂未加入」，
 * 改给拆解（前缀 + 课标词 + 后缀，词根能点到它的词条，每个词缀一句说明）和通用词典的常用义。
 * 只拆意思能从字面推出来的词；拆法不可信的只给释义（数据侧已经筛过，这里有什么显示什么）。
 * 查词框、词条页、点词卡（卷面和听力原文）共用；quick 是点词卡里的紧凑版。
 */
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { Chip } from '../../shared-ui/Chip'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { fetchWordBreakdown, type WordBreakdown as Breakdown } from '../../services/paperDictionary'

const wordHref = (entryId: string) => `?${new URLSearchParams({ view: 'word', w: entryId })}`
const partLabel = ({ text, kind }: { text: string; kind: string }) => kind === 'prefix' ? `${text}-` : kind === 'suffix' ? `-${text}` : text

export function WordBreakdown({ word, density, notFound }: {
  word: string
  density: 'quick' | 'full'
  /** 拆词表里也没有时显示的（通常是「该词暂未加入」）。 */
  notFound: ReactNode
}) {
  const [state, setState] = useState<{ word: string; result: Breakdown | null } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    fetchWordBreakdown(word, controller.signal)
      .then(result => { if (!controller.signal.aborted) setState({ word, result }) })
      // 拆词卡是锦上添花：接口出错就当没有，照旧说「暂未加入」。
      .catch(() => { if (!controller.signal.aborted) setState({ word, result: null }) })
    return () => controller.abort()
  }, [word])

  if (state?.word !== word) {
    return <SkeletonGate pending label="正在查词典" skeleton={<><Skeleton height={12} /><Skeleton width="68%" height={12} /></>} />
  }
  const { result } = state
  if (!result) return <>{notFound}</>
  const quick = density === 'quick'
  const senses = quick ? result.senses.slice(0, 2) : result.senses
  return (
    <section className={`otter-breakdown otter-breakdown--${density}`} aria-label="构词">
      {result.parts && <>
        <p className="otter-breakdown-formula" lang="en">
          <Chip>派生词</Chip>{' '}
          {result.parts.map((part, index) => <Fragment key={index}>
            {index > 0 && <span className="otter-breakdown-plus" aria-hidden="true">+</span>}
            {part.kind === 'base' && part.entryId
              ? <a className="otter-breakdown-base" href={wordHref(part.entryId)}>{part.text}</a>
              : <span className={`otter-breakdown-affix otter-breakdown-affix--${part.kind}`}>{partLabel(part)}</span>}
          </Fragment>)}
        </p>
        <dl className="otter-breakdown-notes">
          {result.parts.filter(part => part.kind !== 'base' && part.zh).map((part, index) => <div key={index}>
            <dt lang="en">{partLabel(part)}</dt>
            <dd>{part.zh}{!quick && part.examples?.length ? <span className="otter-breakdown-examples" lang="en">
              {part.examples.join(', ')}</span> : null}</dd>
          </div>)}
        </dl>
      </>}
      <ul className="otter-breakdown-senses">
        {senses.map((sense, index) => <li key={index} className="otter-gloss"><i lang="en">{sense.pos}</i> {sense.zh}</li>)}
      </ul>
      <p className="otter-breakdown-source">
        {result.base
          ? <>由 <a lang="en" href={wordHref(result.base.entryId)}>{result.base.headword}</a> 派生，不单独立词条。</>
          : <>这个词还没有收进獭獭词典。</>}
        {!quick && <>释义来自通用词典。</>}
      </p>
    </section>
  )
}
