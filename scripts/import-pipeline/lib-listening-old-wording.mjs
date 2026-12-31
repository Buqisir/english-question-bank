// A transcript corrected from the recording leaves the lecture's notes quoting the words it no longer has (BUB-700):
// 2021 新高考Ⅰ kept 「smelt the flowers」 after the text said smelled. Every note of a changed segment is read again.
import { lemmaCandidates } from '../../shared/listening-rec/dictation.mjs'
import { quotes } from './lib-listening-text-edits.mjs'

// 5,000 is one figure, 「9:45,10:30」 are two; 「7点30」 is 7:30.
const FIGURE = /\d+(?:,\d{3}(?!\d))*(?:[:.]\d+)*/u.source
const plain = value => String(value ?? '').normalize('NFKC').replace(/(\d)点(?=\d\d(?!\d))/gu, '$1:')
const wordsOf = value => (plain(value).replace(/[’‘]/gu, "'").toLowerCase()
  .match(new RegExp(`${FIGURE}|\\p{L}+(?:'\\p{L}+)*`, 'gu')) ?? []).map(word => word.replace(/(?<=\d),/gu, ''))

// A note may write 「leave」 where the speaker says leaves.
const formsOf = word => [word, ...lemmaCandidates(word.replace(/'s$/u, ''))]
const same = (a, b) => a === b
const akin = (a, b) => formsOf(a).some(form => formsOf(b).includes(form))
const says = (source, words, equal) => source.some((_, at) => at + words.length <= source.length && words.every((word, n) => equal(word, source[at + n])))

// Ids and speaker marks are not notes, and the transcript is what they are compared with.
const NOT_NOTES = /^(?:transcript|speaker|.*Ids?|id)$/u
function* notes(value, at) {
  if (typeof value === 'string') yield [at, value]
  else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) if (!NOT_NOTES.test(key)) yield* notes(child, `${at}/${key}`)
}

/**
 * Notes that still quote what only the old transcript said, as { at, quote }. `printed` is { questionId: [stem, option texts] }:
 * the paper's own words stay (an option prints 9:45 where the speaker says a quarter to ten).
 */
export function oldWording(before, after, printed = {}) {
  return Object.entries(after?.materials ?? {}).flatMap(([segment, material]) => {
    const was = before?.materials?.[segment]?.transcript
    if (was === undefined || was === material.transcript) return []
    const spoken = text => wordsOf(String(text).replace(/^\s*\d{1,2}[.．、]\s*(?=[A-Z“"‘])/u, '').replace(/^\s*(?:[MW]|Man|Woman)\s*[:：]/gmu, ''))
    const old = spoken(was)
    const now = [spoken(material.transcript), ...(material.questionIds ?? []).flatMap(id => printed[id] ?? []).map(wordsOf)]
    const gone = words => [same, akin].some(equal => says(old, words, equal) && !now.some(source => says(source, words, equal)))
    const read = [...notes(material, segment), ...(material.questionIds ?? []).flatMap(id => [...notes(after.questions?.[id], id)])]
    return read.flatMap(([at, value]) => {
      const found = [...new Set(quotes(value))].filter(quote => {
        // 「选 B」 names an option.
        if (/^[A-H]$/u.test(quote)) return false
        const parts = [/\.{3}|[…/]/u, /\.{3}|[…/;?!]|\.\s|(?<!\p{L})[MW]:/u].flatMap(ends => quote.split(ends)).map(wordsOf).filter(words => words.length)
        // A quote may join its words freely; then a word of it that is gone still tells.
        return parts.some(words => gone(words) || words.some(word => /\p{L}{4}|\d/u.test(word) && gone([word])))
      })
      // A figure also stands alone in the Chinese: 「火车 9:45 出发」.
      const chinese = plain(quotes(value).reduce((left, quote) => left.replace(quote, ' '), value))
      const figures = [...new Set(chinese.match(new RegExp(`(?<![\\p{Script=Latin}\\d])${FIGURE}`, 'gu')) ?? [])]
      return [...found, ...figures.filter(figure => gone(wordsOf(figure)))].map(quote => ({ at, quote }))
    })
  })
}

/** Stops on them. `kept` is a person's list of { at, quote, reason } for those that are right as they stand. */
export function assertNoOldWording(before, after, printed, kept = []) {
  const found = oldWording(before, after, printed)
  const is = (a, b) => a.at === b.at && a.quote === b.quote
  if (!Array.isArray(kept) || kept.some(entry => typeof entry?.reason !== 'string' || !/\p{Script=Han}/u.test(entry.reason))) throw new Error('旧写法放行要写成 [{at, quote, reason}]，理由写中文')
  const unused = kept.filter(entry => !found.some(item => is(item, entry)))
  if (unused.length) throw new Error(`这几条旧写法放行对不上现在的讲评，请删掉或改对：\n${unused.map(({ at, quote }) => `${at}「${quote}」`).join('\n')}`)
  const left = found.filter(item => !kept.some(entry => is(item, entry)))
  if (left.length) throw new Error(`听力原文改了，讲评里这 ${left.length} 处还引着旧写法，请在 --analysis 的讲评里改好；确认不用改的写进 --old-wording：\n${left.map(item => JSON.stringify(item)).join('\n')}`)
  return kept
}
