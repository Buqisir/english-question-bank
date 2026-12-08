import type { ListeningMaterialAnalysis, ListeningQuestionAnalysis } from '../../domain/listeningAnalysis'
import { questionMarkRuns, quoteRanges, rangesInPiece } from '../../../../shared/analysis/questionMarks.mjs'

/** 听力讲评和听力题本共用：证据原句在哪一句、原文里怎么标题号。 */

export function spokenWords(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[’‘'ʼ]/g, '').match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''
}

export function findQuoteStart(quote: string, sentences: string[]) {
  if (!quote) return undefined
  const matches = sentences.flatMap((sentence, index) => {
    if (` ${sentence} `.includes(` ${quote} `)) return [index]
    // A multi-sentence quote can still have a unique, verbatim first sentence.
    if (sentence && quote.startsWith(`${sentence} `)
      && `${sentences.slice(index).join(' ')} `.startsWith(`${quote} `)) return [index]
    return []
  })
  return matches.length === 1 ? matches[0] : undefined
}

export const evidenceMarkOptions = { questionNo: (id: string) => id.split(':').at(-1), answersInText: false }

/** Each question's quote, marked by the shared rule: listening answers are
 * option letters, so the quote is where the question is answered and takes
 * its bracketed number in front ([3]); a quote over several sentences is
 * numbered once, where it starts. Also used by the listening notebook. */
export function listeningEvidenceMarks(material: ListeningMaterialAnalysis,
  questions: readonly Pick<ListeningQuestionAnalysis, 'questionId' | 'evidence'>[]) {
  const ranges = quoteRanges(material.transcript, questions.map((question) =>
    ({ quote: question.evidence.quote, questionIds: [question.questionId] })))
  const codePoint = (utf16: number) => Array.from(material.transcript.slice(0, utf16)).length
  const sentenceMarks = material.sentences?.map(({ en, utf16Start, utf16End }) => questionMarkRuns(en,
    rangesInPiece(material.transcript, ranges, codePoint(utf16Start), codePoint(utf16End)), evidenceMarkOptions))
  return { ranges, sentenceMarks }
}
