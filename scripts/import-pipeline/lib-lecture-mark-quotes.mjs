// A question whose evidence is marked on one phrase while its lecture quotes others (BUB-825). The reader clicks the
// blank, sees words light up, and the lecture never mentions them. Each half is right by itself, so no other check
// objects; the web walk found it only after the paper was out (D5.highlight-elsewhere).
import { readFileSync } from 'node:fs'
import { lectureItems, marksElsewhere } from '../../shared/paper-qa/lecturePanel.mjs'

// Reading is not here: its page marks the quotes of the correct option themselves, so they cannot differ.
const FAMILY = { seven: ['seven-choices', 'sevenChoices'], cloze: ['cloze', 'cloze'], grammar: ['grammar-fill', 'grammarFill'] }
const list = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : []
const quoted = quotes => quotes.map(quote => `「${quote.slice(0, 80)}」`).join('、')

/** One draft in the shape the walk's rules read: the lecture file of its family, and the group as printed. */
export function draftPaper(request, draft) {
  const { group } = request.sourceGroup.material
  const [stem, groupType] = FAMILY[request.group] ?? ['reading-choice', 'reading']
  return { analyses: { [stem]: draft },
    groups: { [group.groupId]: { ...group, groupType, questionIds: group.questions.map(({ id }) => id), passage: { paragraphs: group.paragraphs.map(({ id, ...rest }) => ({ ...rest, paragraphId: id })) } } },
    questions: Object.fromEntries(group.questions.map(question => [question.id, { ...question, options: Object.values(question.options ?? {}).map(text => ({ text })) }])) }
}

/**
 * The mark the page lights up for a question: only its first range on the printed passage, whatever the kind
 * (PaperBrowsePage takes the first ':source:' evidence). Completed texts and figure regions are not on the passage.
 */
function litMark(draft, questionId) {
  for (const { teachingContent: teaching } of list(Object.values(draft?.groups ?? {}))) {
    for (const { annotationId, questionIds, sourceRanges } of list(teaching?.annotations)) {
      if (!Array.isArray(questionIds) || !questionIds.includes(questionId)) continue
      const range = list(sourceRanges).find(({ textId, regionId, quote }) => textId === teaching.sourceTextId && !regionId && typeof quote === 'string')
      if (range) return { annotationId, quote: range.quote }
    }
  }
  return null
}

// The page draws a blank, with its hint, as a mark of its own: 「always __41__ being」 is three marks.
const pieces = quote => quote.split(/_{2,}\s*(\d{1,3})\s*_{2,}(?:\s*(\([^()]*\)))?/u).filter(Boolean)
// ‘so slow’ and so slow are the same words; the apostrophe in don't stays.
const unquoted = text => text.replace(/[’‘]/gu, "'").replace(/(?<![\p{L}\p{N}])'|'(?![\p{L}\p{N}])/gu, ' ').replace(/\s+/gu, ' ').trim()

// Two running words in common, one of them not a small word: the quote skips something (not only … but also), or the two
// overlap. The walk only asks a person to look; a draft is stopped here, so this much counts as the same place.
function overlaps(mark, quotes) {
  const words = text => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
  const pairs = text => words(text).slice(1).map((word, index) => [words(text)[index], word]).filter(pair => pair.some(word => word.length > 3)).map(pair => pair.join(' '))
  const marked = new Set(pairs(mark))
  return quotes.some(quote => pairs(quote).some(pair => marked.has(pair)))
}

/**
 * Every question whose lit mark touches nothing its lecture quotes, in words the writer can act on.
 * Takes the draft as written; one broken beyond reading is left for the merge to name.
 */
export function strayMarks(request, draft) {
  if (!FAMILY[request?.group]) return []
  let items
  try { ({ items } = lectureItems(draftPaper(request, draft))) } catch { return [] }
  return items.flatMap(({ questionId, no, needsMark, quotes }) => {
    const lit = needsMark ? litMark(draft, questionId) : null
    if (!lit) return []
    const mark = unquoted(lit.quote), said = quotes.map(unquoted)
    if (!marksElsewhere(said, pieces(mark)) || overlaps(mark, said)) return []
    return [{ no, questionId, annotationId: lit.annotationId, quote: lit.quote, text: `第 ${no} 题点开后，原文里标亮的是这道题排在最前的标注「${lit.quote.slice(0, 80)}」（annotationId ${lit.annotationId}），解析引用的却是${quoted(quotes)}，一处也对不上。先看哪边才是推出答案的依据：标错了就改这条标注，原文和译文一起改；标的没错就把这句引进解析` }]
  })
}

/** The groups with such marks; a file that is not JSON is left for the merge to name. */
export function strayGroups(groups) {
  return groups.map(group => {
    let pair
    try { pair = [group.request, group.draft].map(file => JSON.parse(readFileSync(file, 'utf8'))) } catch { return { group, marks: [] } }
    return { group, marks: strayMarks(...pair) }
  }).filter(({ marks }) => marks.length)
}
