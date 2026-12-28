import type { SentenceAnalysisV1, TextRange } from '../../../../../../shared/sentence-analysis/types.d.mts'
import type { TranslationMarks } from './translationHighlight'

// Cut once at every place a highlight can start or end (unit edges, punctuation), whatever is
// selected now: the same pieces stay on the page and only change colour, so one highlight fades
// into the next.
function pieces(analysis: SentenceAnalysisV1, text: string, { hits, kept }: TranslationMarks) {
  const cuts = new Set<number>([0, text.length,
    ...[...analysis.units.flatMap(unit => unit.translationRanges), ...hits, ...(kept || [])].flatMap(range => [range.start, range.end]),
    ...[...text.matchAll(/[\p{P}\s]+/gu)].flatMap(match => [match.index, match.index + match[0].length])])
  const points = [...cuts].sort((a, b) => a - b)
  const inside = (ranges: TextRange[], start: number, end: number) => ranges.some(range => range.start <= start && range.end >= end)
  return points.slice(0, -1).map((start, index) => {
    const end = points[index + 1]
    return { start, text: text.slice(start, end), hit: inside(hits, start, end), quiet: Boolean(kept) && !inside(kept || [], start, end) }
  })
}

export function TranslationBlock({ analysis, text, marks }: { analysis: SentenceAnalysisV1; text: string; marks: TranslationMarks }) {
  return (
    <section className="sa-translation">
      <p className="sa-translation-body">
        <span className="sa-translation-label">参考译文</span>
        {pieces(analysis, text, marks).map((part, index, all) => (
          <span key={part.start} className={part.hit ? 'sa-translation-part sa-zh-hit' : 'sa-translation-part'}
            data-from={part.hit && !all[index - 1]?.hit ? '' : undefined} data-to={part.hit && !all[index + 1]?.hit ? '' : undefined}
            data-quiet={part.quiet && !part.hit ? '' : undefined}>{part.text}</span>
        ))}
      </p>
    </section>
  )
}
