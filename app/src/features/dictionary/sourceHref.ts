/** 词典里「回到卷子并标出那个词」的地址（参数口径见 paper-browse/selection/focusWord.ts）。 */
import type { OtterExample, OtterPassage, OtterPassageSentence } from '../../services/paperDictionary'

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
    const offset = example.textOffset ?? 0
    params.set('focusStart', String(span[0] + offset))
    params.set('focusEnd', String(span[1] + offset))
    params.set('focusWord', [...example.text].slice(span[0], span[1]).join(''))
  }
  return `?${params}`
}

/** 回到卷子并标出这个词的地址（参数口径见 focusWord.ts）。 */
export function passageSentenceHref(item: OtterPassage, sentence: OtterPassageSentence, span: [number, number] | null) {
  const params = new URLSearchParams({ view: 'paper-browse', paperId: item.paperId, focusGroupId: item.groupId })
  if (sentence.paragraphId) params.set('focusParagraphId', sentence.paragraphId)
  if (sentence.questionId) params.set('questionId', sentence.questionId.split('#')[0])
  if (sentence.paragraphId && sentence.sentence && span) {
    params.set('focusSentence', String(sentence.sentence))
    params.set('focusStart', String(span[0]))
    params.set('focusEnd', String(span[1]))
    params.set('focusWord', [...sentence.sentenceText].slice(span[0], span[1]).join(''))
  }
  return `?${params}`
}
