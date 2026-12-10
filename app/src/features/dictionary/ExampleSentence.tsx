import { Fragment } from 'react'
import { ButtonLink } from '../../shared-ui/Button'
import type { OtterExample } from '../../services/paperDictionary'

function highlightedText(example: OtterExample, forms: string[]) {
  if (example.highlightRanges?.length) {
    const points = [...example.text]
    const ranges = example.highlightRanges
    const slice = (start: number, end?: number) => points.slice(start, end).join('')
    return <>
      {ranges.map(([start, end], index) => (
        <Fragment key={start}>{slice(ranges[index - 1]?.[1] ?? 0, start)}<strong>{slice(start, end)}</strong></Fragment>
      ))}
      {slice(ranges.at(-1)![1])}
    </>
  }
  const pattern = [...forms].sort((a, b) => b.length - a.length)
    .map(form => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const match = new RegExp(`(?<![\\p{L}\\p{M}])(?:${pattern})(?![\\p{L}\\p{M}])`, 'iu').exec(example.text)
  return match ? <>{example.text.slice(0, match.index)}<strong>{match[0]}</strong>{example.text.slice(match.index + match[0].length)}</> : example.text
}

/** 例句里那个词的句内 code point 区间：有 highlightRanges 用它，没有就按词形找第一处。 */
export function exampleWordSpan(example: OtterExample, forms: string[]): [number, number] | null {
  if (example.highlightRanges?.length) return [example.highlightRanges[0][0], example.highlightRanges[0][1]]
  const pattern = [...forms].sort((a, b) => b.length - a.length)
    .map(form => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  if (!pattern) return null
  const match = new RegExp(`(?<![\\p{L}\\p{M}])(?:${pattern})(?![\\p{L}\\p{M}])`, 'iu').exec(example.text)
  if (!match) return null
  const start = [...example.text.slice(0, match.index)].length
  return [start, start + [...match[0]].length]
}

/** 回到卷子的地址：段落级定位，再带上句序和句内起止，卷面用它标出那个词（focusWord.ts）。 */
export function exampleSourceHref(example: OtterExample, forms: string[]) {
  const { paperId, groupId, locator } = example.source
  const params = new URLSearchParams({ view: 'paper-browse', paperId, focusGroupId: groupId })
  const questionId = locator.questionId?.split('#')[0]
  if (locator.paragraphId) params.set('focusParagraphId', locator.paragraphId)
  if (questionId) params.set('questionId', questionId)
  const span = locator.paragraphId && locator.sentence ? exampleWordSpan(example, forms) : null
  if (span) {
    params.set('focusSentence', String(locator.sentence))
    params.set('focusStart', String(span[0]))
    params.set('focusEnd', String(span[1]))
    params.set('focusWord', [...example.text].slice(span[0], span[1]).join(''))
  }
  return `?${params}`
}

export function ExampleSentence({ example, forms }: { example: OtterExample; forms: string[] }) {
  const { label } = example.source
  return (
    <div className="otter-example">
      <p lang="en">{highlightedText(example, forms)}</p>
      {example.zh && <p>{example.zh}</p>}
      <ButtonLink size="sm" href={exampleSourceHref(example, forms)} className="otter-source">
        {label}
      </ButtonLink>
    </div>
  )
}
