// 听力的词汇显色（BUB-776）：题干、选项标在卷面上，录音稿标在讲评栏里，都来自词汇报告的 listening 一项。
// 同一个词、同一个用法，左边每一节标第一处，右边每一段录音标第一处（一次只放一段，上一段标过的这一段看不见）。
import type { ListeningVocabReport, PaperVocabReport } from '../../services/paperDictionary.ts'
import { firstOfEach, senseLine, tokenLine, vocabWordKey, type VocabLit, type VocabMark, type VocabVerdict } from './selection/vocabMarks.ts'

/** 录音稿里要标的一处：第几句里第几个这样写的词。 */
export type TranscriptVocabSpot = { sentenceId: string; word: string; nth: number | null; colour: NonNullable<VocabMark['colour']>; verdict: VocabVerdict }
/** 讲评栏录音稿用的那一套。 */
export type TranscriptVocab = { lit: VocabLit | null; spotsOf: (segmentId: string) => TranscriptVocabSpot[]; paperId: string }

function spotsOf(listening: ListeningVocabReport) {
  return [
    ...listening.tokens.flatMap(token => token.colour ? [{ block: token.block, start: token.start, word: token.word, nth: token.nth, colour: token.colour, key: vocabWordKey(token), senseId: token.senseId,
      verdict: { line: tokenLine(token), ...(token.colour === 'red' ? { off: true as const } : {}) } satisfies VocabVerdict }] : []),
    ...listening.senses.map(sense => ({ block: sense.block, start: sense.start, word: sense.word, nth: sense.nth, colour: 'blue' as const, key: sense.senseId, senseId: sense.senseId,
      verdict: { line: senseLine(sense), senseId: sense.senseId } satisfies VocabVerdict })),
  ].map(spot => ({ ...spot, at: listening.blocks[spot.block] }))
}

type Locate = (target: { groupId: string; question: number | null; option?: string; word: string; nth: number | null }) => { streamId: string; start: number; end: number } | null

/** 题干、选项：第一处上色，后面的只留词卡里那句话。 */
export function listeningMarks(listening: ListeningVocabReport, locate: Locate): VocabMark[] {
  const spots = spotsOf(listening).flatMap(spot => {
    if (!('question' in spot.at)) return []
    const span = locate({ ...spot.at, word: spot.word, nth: spot.nth })
    return span ? [{ ...spot, span, scope: spot.at.groupId }] : []
  })
  const first = firstOfEach(spots)
  return spots.map(spot => ({ ...spot.span, verdict: spot.verdict, ...(first.has(spot) ? { colour: spot.colour } : {}) }))
}

/** 一段录音稿里上色的几处。 */
export function transcriptVocabSpots(listening: ListeningVocabReport, segmentId: string): TranscriptVocabSpot[] {
  const spots = spotsOf(listening).flatMap(spot => 'segmentId' in spot.at && spot.at.segmentId === segmentId ? [{ ...spot, sentenceId: spot.at.sentenceId, scope: segmentId }] : [])
  const first = firstOfEach(spots)
  return spots.filter(spot => first.has(spot)).map(({ sentenceId, word, nth, colour, verdict, senseId }) => ({ sentenceId, word, nth, colour, verdict: senseId ? { ...verdict, senseId } : verdict }))
}

/** 这一节有几个词：total 左右合起来不重复，paper 是题里的。不是听力、没核完是 null。 */
export function listeningVocabCounts(report: PaperVocabReport | null | undefined, groupId: string) {
  const { listening } = report ?? {}
  if (listening?.status !== 'ready' || !listening.blocks.some(block => block.groupId === groupId)) return null
  const spots = spotsOf(listening).filter(({ at }) => at.groupId === groupId)
  const count = (colour: VocabMark['colour']) => {
    const keys = (side: typeof spots) => new Set(side.filter(spot => spot.colour === colour).map(({ key }) => key)).size
    return { total: keys(spots), paper: keys(spots.filter(({ at }) => 'question' in at)) }
  }
  return { off: count('red'), late: count('yellow'), sense: count('blue') }
}
