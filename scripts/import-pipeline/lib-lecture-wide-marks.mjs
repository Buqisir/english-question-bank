import { readFileSync } from 'node:fs'

// Marks that take in a whole paragraph or most of it (BUB-824): on the page the evidence of a question, or the place of its
// answer, then lights up every sentence, and nobody can see which one decides. DeepSeek does this often; the
// quote is on the page, so no other check objects.

const TAIL = /[\s。！？.!?，,；;：:”’」』）)"']+$/u
const bare = text => text.trim().replace(TAIL, '')
const SPEECH = /^[^。！？，,]{0,12}(?:说|问|道|喊|叫|答|写)/u
const ABBREVIATION = /(?:^|[\s(“"‘])(?:Mr|Mrs|Ms|Dr|St|Prof|vs|No|[A-Z]|[ap]\.m|[AP]\.M|e\.g|i\.e)\.$/u

/** How many sentences a paragraph holds, Chinese or English. What someone says and the "he said" after it are one. */
export function sentenceCount(text) {
  let count = 0, from = 0
  for (const match of text.matchAll(/[。！？!?.]+(["”’」』）)]*)/gu)) {
    const end = match.index + match[0].length
    const rest = text.slice(end)
    if (!/[。！？]/u.test(match[0]) && rest && !/^\s+["“‘(]?[\p{Lu}\d_]/u.test(rest)) continue
    if (ABBREVIATION.test(text.slice(from, match.index + 1))) continue
    if (match[1] && SPEECH.test(rest)) continue
    if (/[\p{L}\p{N}]/u.test(text.slice(from, end))) count += 1
    from = end
  }
  return count + (/[\p{L}\p{N}]/u.test(text.slice(from)) ? 1 : 0)
}

const KIND = { 'answer-evidence': '证据', 'answer-insertion': '答案位置', 'sentence-structure': '长难句' }
const list = (value, type = 'object') => Array.isArray(value) ? value.filter(item => item && typeof item === type) : []

// A question about the text or a paragraph as a whole rests on all of it. So does any question that points at a paragraph,
// unless it asks for one word there or why one example is there. Too little is better caught than a right mark refused:
// there is no way past this check but to narrow the mark.
const WHOLE = /\b(?:main(?:ly)?|title|purpose|topic|theme|summar\w*|text|passage|article)\b|主旨|大意|标题/iu
const IN_PASSING = /\baccording to (?:the|this) (?:text|passage|article)\b/giu
const PARAGRAPH = /\bpara(?:graph)?s?\b|第\s?[\d一二三四五六七八九十、—–-]+\s?段|[首末尾]段|最后[一两]?段/iu
const ONE_PLACE = /\bunderlined\b|\b(?:closest|similar) in meaning\b|\bexplains? the (?:word|phrase)\b|一词|\b(?:word|phrase|sentence)s?\b.*\b(?:mean|refer)|\brefers? to\b|\bwhy\b.*\b(?:mention|cite|quote|example|refer)|画线|划线|指代|为什么.*(?:提到|举)/iu
export const asksWhole = stem => WHOLE.test(stem.replace(IN_PASSING, ' ')) || (PARAGRAPH.test(stem) && !ONE_PLACE.test(stem))
const letters = text => text.replace(/\s+/gu, ' ').trim().length

/**
 * Every mark of this draft that takes in far more than it stands for, in words the writer can act on:
 * - a translation of two sentences or more beside much shorter English (Chinese characters against English letters:
 *   a translation runs to about a third, half leaves room), or that is the whole paragraph where the English is not;
 * - English evidence that is a whole paragraph of three sentences or more, unless the question asks about the whole.
 */
export function wideMarks(request, draft) {
  const material = request?.sourceGroup?.material?.group
  const source = new Map((material?.paragraphs ?? []).map(({ id, text }) => [id, text]))
  const stems = new Map((material?.questions ?? []).map(({ id, stem }) => [id, String(stem ?? '')]))
  const numbers = ids => [...new Set((ids ?? []).map(id => String(id).split(':').at(-1)))].join('、')
  const found = []
  for (const group of Object.values(draft?.groups ?? {})) {
    const teaching = group?.teachingContent
    if (!teaching) continue
    const translated = new Map(list(teaching.translation?.paragraphs).filter(({ quote }) => typeof quote === 'string').map(({ paragraphId, quote }) => [paragraphId, quote]))
    const completed = new Map(list(teaching.completedSourceTexts).filter(({ text }) => typeof text === 'string').map(({ textId, text }) => [textId, text]))
    for (const note of list(teaching.annotations)) {
      const english = list(note.sourceRanges).filter(({ quote }) => typeof quote === 'string')
      const gist = list(note.questionIds, 'string').some(id => asksWhole(stems.get(id) ?? ''))
      const wide = note.kind !== 'answer-evidence' || gist ? [] : english.filter(({ paragraphId, quote }) => {
        const text = source.get(paragraphId)
        return typeof text === 'string' && bare(quote) === bare(text) && sentenceCount(text) > 2
      })
      const allowed = english.filter(range => !wide.includes(range)).reduce((sum, { quote }) => sum + letters(quote), 0) * 0.5 + 6
      const partial = english.every(({ textId, paragraphId, quote }) => sentenceCount(quote) < sentenceCount(completed.get(textId) ?? source.get(paragraphId) ?? ''))
      const chinese = list(note.translationRanges).filter(({ paragraphId, quote }) => typeof quote === 'string' && sentenceCount(quote) > 1
        && (letters(quote) > allowed || (partial && bare(quote) === bare(translated.get(paragraphId) ?? ''))))
      for (const [side, ranges] of [['原文', wide], ['译文', chinese]]) {
        for (const { quote } of ranges) {
          found.push({ annotationId: note.annotationId, side, quote,
            text: `${note.kind === 'sentence-structure' ? '' : `第 ${numbers(list(note.questionIds, 'string'))} 题的`}${KIND[note.kind] ?? note.kind}标注（annotationId ${note.annotationId}，${side}）划得太宽：「${quote.slice(0, 30)}…」。${
              side === '原文' ? '只划能推出答案的那一句或半句，译文跟着改' : `只划和原文标注「${english.map(range => range.quote.slice(0, 60)).join('／')}」对应的那几个字`}` })
        }
      }
    }
  }
  return found
}

/** The groups whose draft on disk has such marks. A draft that cannot be read is left to the merge, which names it. */
export function wideGroups(groups) {
  return groups.map(group => {
    let pair
    try { pair = [group.request, group.draft].map(file => JSON.parse(readFileSync(file, 'utf8'))) } catch { return { group, marks: [] } }
    return { group, marks: wideMarks(...pair) }
  }).filter(({ marks }) => marks.length)
}
