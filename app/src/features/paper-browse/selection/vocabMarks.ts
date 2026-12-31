/**
 * 词汇报告（BUB-634）在卷面上的两件事：标色（画法在 focusWord.ts），和查词卡下面那一行「这个词的身份」。
 * 判定全在接口里（server/paper-dictionary/vocabReport.mjs），这里只把块内位置换到卷面、换成一句话，不再判。
 * 待核太多的篇（status 不是 ready）不标色；身份行按每个词自己的判定给，待核的词不给。
 */
import { blockWordLocator, questionWordLocator } from '../../../../../shared/paper-selection/indexText.mjs'
import type { PaperVocabReport, VocabReportPassage } from '../../../services/paperDictionary.ts'
import { listeningMarks } from '../listeningVocab.ts'
import type { PaperSelectionSourceView } from './mapDomSelection.ts'

/** 查词卡里的一行；null 是普通词、派生词、有注释的词，不加。senseId：熟词生义说的是哪个义项。off：这一处算超纲。 */
export type VocabVerdict = { line: string | null; senseId?: string; off?: true }
type Span = { streamId: string; start: number; end: number }
/** colour：超纲红、只在 3100 黄、熟词生义蓝，一篇里同一个词、同一个用法只有第一处；没核完的篇没有颜色。 */
export type VocabMark = Span & { colour?: 'red' | 'yellow' | 'blue'; verdict: VocabVerdict }
/** 「词汇显色」一次只看一类（Owner 2026-12-28）：off 超纲（连同只在 3100 的），sense 熟词生义。 */
export type VocabLit = 'off' | 'sense'

/**
 * 词和它的课标词是什么关系：compound 由几个词合成；from 由它派生；kin 是倒推的（obvious 和 obviously），
 * 说「由它派生」就反了，只说同族。
 */
export function baseRelation(word: string, base: string): 'compound' | 'from' | 'kin' {
  if (base.includes(' + ')) return 'compound'
  const form = word.toLowerCase()
  const stem = form.replace(/ies$/, 'y').replace(/(?<=[^s])(?:s|ed|ing)$/, '')
  return stem.length <= base.length && !(form.length >= base.length && form.startsWith(base.slice(0, -1).toLowerCase())) ? 'kin' : 'from'
}

export function tokenLine({ colour, base, word }: VocabReportPassage['tokens'][number]): string | null {
  if (colour === 'red') return '超纲词，3000、3100 词表都没有'
  if (colour !== 'yellow') return null
  if (!base) return '只在 3100 词表里'
  const relation = baseRelation(word, base)
  if (relation === 'compound') return `由 ${base.replaceAll(' + ', '、')} 合成，其中有只在 3100 词表里的词`
  return relation === 'kin' ? `和 ${base} 同族，${base} 只在 3100 词表里` : `由 ${base} 派生，${base} 只在 3100 词表里`
}

export function senseLine({ by, taught }: VocabReportPassage['senses'][number]): string {
  if (by !== 'dictionary') return taught ? `熟词生义，人教课本教的是「${taught}」` : '熟词生义，和人教课本教的意思不同'
  return taught ? `熟词生义，常用的意思是「${taught}」` : '熟词生义'
}

/** 哪些算同一个词：接口给了是哪一家（kin）就按家算，超纲和只在 3100 的一样；报告页也这样并（vocabReportModel.ts）。 */
export function vocabWordKey({ kin, word }: Pick<VocabReportPassage['tokens'][number], 'kin' | 'word'>): string {
  return kin ?? word.toLowerCase()
}

/** 同一范围里同一颜色、同一个词，只留最前面那一处（Owner 2026-12-29）。 */
export function firstOfEach<Spot extends { scope: string; colour?: string; key: string; block: number; start: number }>(spots: readonly Spot[]): Set<Spot> {
  const first = new Map<string, Spot>()
  for (const spot of spots) {
    if (!spot.colour) continue
    const id = `${spot.scope} ${spot.colour} ${spot.key}`, known = first.get(id)
    if (!known || spot.block < known.block || (spot.block === known.block && spot.start < known.start)) first.set(id, spot)
  }
  return new Set(first.values())
}

export function vocabMarksOf(report: PaperVocabReport, source: PaperSelectionSourceView): VocabMark[] {
  const marks: VocabMark[] = []
  const locate = blockWordLocator(source)
  for (const passage of report.passages) {
    const spanOf = (spot: { block: number; word: string; nth: number | null }) =>
      locate({ word: spot.word, nth: spot.nth, paragraphId: passage.blocks[spot.block].paragraphId })
    const spots: { mark: Span & { verdict: VocabVerdict }; scope: string; block: number; start: number; colour?: VocabMark['colour']; key: string }[] = []
    for (const token of passage.tokens) {
      if (token.class === 'pending') continue
      const span = spanOf(token)
      if (span) spots.push({ mark: { ...span, verdict: { line: tokenLine(token), ...(token.colour === 'red' ? { off: true as const } : {}) } }, scope: '', block: token.block, start: span.start, colour: token.colour, key: vocabWordKey(token) })
    }
    // 生义排在后面找得到：课标词同一处已有一条不带话的。
    for (const sense of passage.senses) {
      const span = spanOf(sense)
      if (span) spots.push({ mark: { ...span, verdict: { line: senseLine(sense), senseId: sense.senseId } }, scope: '', block: sense.block, start: span.start, colour: 'blue', key: sense.senseId })
    }
    // 一篇里同一个超纲词（同一家算一个）、同一个生义用法只标第一次出现的那处（Owner 2026-12-29）；后面几处不上色，词卡里的话照旧。
    const first = passage.status === 'ready' ? firstOfEach(spots) : new Set()
    for (const spot of spots) marks.push({ ...spot.mark, ...(first.has(spot) ? { colour: spot.colour } : {}) })
  }
  if (report.listening?.status === 'ready') marks.push(...listeningMarks(report.listening, questionWordLocator(source)))
  return marks
}

/** 选中的那一处在报告里的判定；没判到（听力以外的选项、题干，待核的词）返回 null，词卡照旧。 */
export function vocabVerdictAt(marks: readonly VocabMark[], segment: Span, shownSenseId: string | null): VocabVerdict | null {
  const hits = marks.filter(mark => mark.streamId === segment.streamId && mark.start < segment.end && mark.end > segment.start)
  const verdict = (hits.find(mark => mark.verdict.line) ?? hits[0])?.verdict ?? null
  // 卡上没给出这一处的本文义，或给的是另一个义项时，不能说它是熟词生义。
  return verdict?.senseId && verdict.senseId !== shownSenseId ? { line: null } : verdict
}
