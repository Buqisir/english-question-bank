import type { CSSProperties } from 'react'
import type { TextRange } from '../../../../../../shared/sentence-analysis/types.d.mts'
import { strokeTimes } from './highlighter'
import type { TranslationMarks } from './translationHighlight'

function pieces(text: string, { hits, kept }: TranslationMarks) {
  const cuts = new Set<number>([0, text.length, ...[...hits, ...(kept || [])].flatMap(range => [range.start, range.end])])
  const points = [...cuts].sort((a, b) => a - b)
  const inside = (ranges: TextRange[], start: number, end: number) => ranges.some(range => range.start <= start && range.end >= end)
  return points.slice(0, -1).map((start, index) => {
    const end = points[index + 1]
    return { text: text.slice(start, end), hit: inside(hits, start, end), quiet: Boolean(kept) && !inside(kept || [], start, end) }
  }).filter(part => part.text)
}

/** marksKey：换了一处读的地方就换一个值，荧光笔从头再划一遍。 */
export function TranslationBlock({ text, marks, marksKey }: { text: string; marks: TranslationMarks; marksKey: string }) {
  const parts = pieces(text, marks)
  const strokes = strokeTimes(parts.map(part => part.hit ? part.text.length * 17 : 0))
  return (
    <section className="sa-translation">
      <p className="sa-translation-body">
        <span className="sa-translation-label">参考译文</span>
        {parts.map((part, index) => (
          part.hit
            ? <mark key={`${marksKey}-${index}`} className="sa-zh-hit" data-quiet={part.quiet ? '' : undefined}
              style={strokes[index] as CSSProperties}>{part.text}</mark>
            : <span key={index} data-quiet={part.quiet ? '' : undefined}>{part.text}</span>
        ))}
      </p>
    </section>
  )
}
