import { coverage, mainFocus, trunkTokenIndexes } from '../../../../../../shared/sentence-analysis/derive.mjs'
import { isLayerForm } from '../../../../../../shared/sentence-analysis/enums.mjs'
import type { FocusState, SentenceAnalysisV1, TextRange, Unit } from '../../../../../../shared/sentence-analysis/types.d.mts'
import { filteredUnits } from './sentencePresentation.ts'
import { tokenStates } from './sentencePaint.ts'
import type { GrammarFilter } from './underlines'

/** hits：译文里划黄的几段；kept：留着墨色的几段，别处变淡（null = 全句都不淡）。 */
export type TranslationMarks = { hits: TextRange[]; kept: TextRange[] | null }

/** 译文里的断口最多补这么长：「应该任由〔它们〕自己生长」「…，〔而不该〕受制于」。再长就是数据自己漏了，不猜。 */
const MAX_JOIN = 8

const piece = (text: string, start: number, end: number): TextRange => ({ start, end, quote: text.slice(start, end) })

function tidy(text: string, ranges: TextRange[]) {
  const merged: TextRange[] = []
  for (const range of [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = merged.at(-1)
    if (last && range.start <= last.end) merged[merged.length - 1] = piece(text, last.start, Math.max(last.end, range.end))
    else merged.push(range)
  }
  return merged
}

const contains = (outer: Set<number>, inner: Set<number>) => [...inner].every(index => outer.has(index))

// The Chinese for a unit without its own: the largest parts inside it stand in,
// and the words between them that no other unit claims (它们, 而不该) join in, so
// the highlight reads as one phrase instead of a row of holes.
function innerRanges(analysis: SentenceAnalysisV1, unit: Unit, text: string) {
  const own = coverage(analysis, unit.id)
  const taken = new Set<number>()
  const found: TextRange[] = []
  const others: TextRange[] = []
  for (const { item, covered } of analysis.units
    .filter(item => item.id !== unit.id && item.translationRanges.length > 0)
    .map(item => ({ item, covered: coverage(analysis, item.id) }))
    .sort((a, b) => b.covered.size - a.covered.size)) {
    if (!covered.size) continue
    if (!contains(own, covered)) {
      if (!contains(covered, own)) others.push(...item.translationRanges)
      continue
    }
    if ([...covered].every(index => taken.has(index))) continue
    covered.forEach(index => taken.add(index))
    found.push(...item.translationRanges)
  }
  const ranges = tidy(text, found)
  const joins = ranges.slice(1).map((range, index) => piece(text, ranges[index].end, range.start))
    .filter(gap => gap.quote.length <= MAX_JOIN && !/[。；！？]/.test(gap.quote)
      && !others.some(other => other.start < gap.end && other.end > gap.start))
  return tidy(text, [...ranges, ...joins])
}

function unitRanges(analysis: SentenceAnalysisV1, unit: Unit, text: string) {
  return unit.translationRanges.length > 0 ? tidy(text, unit.translationRanges) : innerRanges(analysis, unit, text)
}

function subtract(text: string, ranges: TextRange[], cuts: TextRange[]) {
  let rest = ranges
  for (const cut of cuts) {
    rest = rest.flatMap(range => cut.start >= range.end || cut.end <= range.start ? [range]
      : [piece(text, range.start, Math.max(range.start, cut.start)), piece(text, Math.min(range.end, cut.end), range.end)])
  }
  return rest
}

// 划黄的几段两头不带标点。
function without(text: string, ranges: TextRange[], cuts: TextRange[]) {
  return subtract(text, ranges, cuts).flatMap(range => {
    const head = range.quote.length - range.quote.replace(/^[\p{P}\s]+/u, '').length
    const body = range.quote.slice(head).replace(/[\p{P}\s]+$/u, '')
    return body ? [piece(text, range.start + head, range.start + head + body.length)] : []
  })
}

// 主干的译文：每个主干成分的译文，去掉挂在它里面的从句和非谓语。
function mainRanges(analysis: SentenceAnalysisV1, text: string) {
  return tidy(text, mainFocus(analysis).primary.flatMap(unit => {
    const trunk = new Set(trunkTokenIndexes(analysis, unit))
    const own = coverage(analysis, unit.id)
    const ranges = unitRanges(analysis, unit, text)
    if (contains(trunk, own)) return ranges
    const layers = analysis.units.filter(item => item.id !== unit.id && isLayerForm(item.form)
      && contains(own, coverage(analysis, item.id)))
    return without(text, ranges, layers.flatMap(item => unitRanges(analysis, item, text)))
  }))
}

export function translationMarks(analysis: SentenceAnalysisV1, view: {
  focus: FocusState; scopeId: string | null; mainActive: boolean; selectedRole: GrammarFilter | null; logicalSubjectActive?: boolean
}, hiddenIds: string[] = []): TranslationMarks {
  const text = analysis.translation?.textZh
  if (!text) return { hits: [], kept: null }
  if (hiddenIds.length) {
    // 收短：收起来的成分，译文里对应的那几段也变淡，不划黄。
    const gone = analysis.units.filter(unit => hiddenIds.includes(unit.id)).flatMap(unit => unitRanges(analysis, unit, text))
    const { hits, kept } = translationMarks(analysis, view)
    return { hits: without(text, hits, gone), kept: subtract(text, kept || [piece(text, 0, text.length)], gone) }
  }
  const { focus, scopeId, mainActive, selectedRole } = view
  if (mainActive) {
    const hits = mainRanges(analysis, text)
    return { hits, kept: hits.length ? hits : null }
  }
  const scope = analysis.units.find(unit => unit.id === scopeId)
  const layer = scope ? unitRanges(analysis, scope, text) : []
  const units = focus.kind === 'unit' ? analysis.units.filter(unit => unit.id === focus.unitId)
    : selectedRole ? filteredUnits(analysis, scopeId, selectedRole) : []
  const hits = tidy(text, units.flatMap(unit => unitRanges(analysis, unit, text)))
  // 点亮的有译文就只留它；没有译文可对，留这一层，不把整段都淡掉。
  if (!hits.length) return { hits, kept: layer.length ? layer : null }
  // 原句里跟着亮的那一处（定语说的是谁、谁做的动作），它的译文不划黄，也不退。
  const lit = new Set([...tokenStates(analysis, focus, null, selectedRole, mainActive, scopeId, Boolean(view.logicalSubjectActive)).values()].map(({ block }) => block))
  const partners = analysis.units.filter(unit => lit.has(unit.id) && !units.includes(unit))
  return { hits, kept: tidy(text, [...hits, ...partners.flatMap(unit => unitRanges(analysis, unit, text))]) }
}
