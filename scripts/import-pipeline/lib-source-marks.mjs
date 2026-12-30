// Marks the page prints and the paper lost, or the other way round (BUB-787). The marks sit in the OCR confirmation;
// these repairs change nothing else.
//   M2.missing-bold: words of a passage the page prints bold (「Admission Free」 beside a bold 「Prices:」, 2025 八省联考).
//     Nothing in the bundle shows it, so a person reads the page and names the words.
//   M3.missing-underline: words a question asks about carry a line and never a bold (Owner 2026-12-29). The stem says
//     which words, so missingUnderlines finds them; on 2026-12-29 the library had 80 such questions without a line.
//   M4.added-bold: a bold the page does not print.
import { groupOf, quotedIn, sameWord, stemOf, texts, wordsOf } from './lib-stray-underline.mjs'

export const MISSING_BOLD_RULE = 'M2.missing-bold'
export const MISSING_UNDERLINE_RULE = 'M3.missing-underline'
export const ADDED_BOLD_RULE = 'M4.added-bold'

const isText = value => typeof value === 'string' && value.trim().length > 0
const bare = value => String(value ?? '').normalize('NFKC').replace(/\s+/gu, '')
const blockText = block => block.content.map(run => run.text ?? '').join('')
const WORD = /[\p{L}\p{M}\p{N}]/u
const NUMBER = /^\s*\d+[.．、]\s*/u
const ASKS_MEANING = /\bmean|\brefer|\breplace|\bunderstand|\bclosest\b|\bstands? for\b|\bimpl(?:y|ies)\b/iu
// The participle only: 「Which statement underlines the main idea?」 asks for no line.
const asksForLine = stem => /\bunderlined\b|[画划]线/iu.test(stem)
const isAnswers = document => /answer/u.test(document.documentId)
const boldOnly = range => range.marks.includes('bold') && !range.marks.includes('underline')

/** The stem quotes exactly these words (「take … up a notch」 leaves some out). */
const quotes = (stem, text) => quotedIn(stem).some(quote => {
  const asked = wordsOf(quote), line = wordsOf(text)
  return asked.length > 0 && asked.every(word => line.some(own => sameWord(own, word))) && (line.length === asked.length || /…|\.{3}/u.test(quote))
})
/** The question asks what these words mean or refer to: they are the ones that carry the line. */
function asksAbout(question, text) {
  const stem = stemOf(question)
  return quotes(stem, text) ? asksForLine(stem) || (ASKS_MEANING.test(stem) && !/\bby mention/iu.test(stem)) : asksForLine(stem) && !quotedIn(stem).length
}

/** The question whose stem this line opens with, and where the stem stands on the line. */
function stemOn(groups, item) {
  const start = NUMBER.exec(item.text)?.[0].length
  if (start === undefined) return null
  // The printed number is not always the paper's own (2021 浙江 1 月 prints 29 as 9), so the words decide.
  const question = groups.flatMap(group => group.questions ?? []).find(entry => isText(stemOf(entry)) && item.text.startsWith(stemOf(entry), start))
  return question ? { question, start, end: start + stemOf(question).length } : null
}

/** Questions that ask about words with no line under them: [{ questionId, number, text, itemId }]; itemId when the words stand there in bold. */
export function missingUnderlines(materialization, confirmation) {
  const groups = (materialization?.groups ?? []).filter(group => !group.writingTask && !/writing/u.test(`${group.family} ${group.slotId}`))
  const items = (confirmation?.documents ?? []).filter(document => !isAnswers(document)).flatMap(document => (document.pages ?? []).flatMap(page => page.orderedItems ?? []))
  const marked = items.filter(item => item.sourceEmphasis?.length).flatMap(item => item.sourceEmphasis.map(range => ({ item, range, text: item.text.slice(range.start, range.end), group: groupOf(materialization, item.text, range), stem: stemOn(groups, item) })))
  return groups.flatMap(group => (group.questions ?? []).flatMap(question => {
    const stem = stemOf(question)
    const found = (text, itemId) => ({ questionId: question.questionId, number: question.canonicalNumber, text, itemId })
    const inStem = marked.filter(mark => mark.stem?.question === question && boldOnly(mark.range) && asksAbout(question, mark.text)).map(mark => found(mark.text, mark.item.itemId))
    // A word corrected beside the line leaves the mark in no passage; the words themselves still tell.
    const inPassage = marked.filter(mark => mark.group === group || (!mark.group && !mark.stem && (group.blocks ?? []).some(block => bare([...texts(block)].join('')).includes(bare(mark.text)))))
    // The stem quotes a title, not the words (「the underlined word in “Shop Talk”」): a line no other question quotes is this one's.
    const passage = bare([...texts(group.blocks ?? [])].join('')).toLowerCase()
    const named = quotedIn(stem).some(quote => passage.includes(bare(quote).replace(/[.,;:!?]+$/u, '').toLowerCase()))
    const others = group.questions.filter(entry => entry !== question)
    if (inPassage.some(({ range, text }) => range.marks.includes('underline') && (quotes(stem, text) || (!named && !others.some(entry => quotes(stemOf(entry), text)))))) return inStem
    const bold = inPassage.find(({ range, text }) => boldOnly(range) && quotes(stem, text) && asksAbout(question, text))
    if (bold) return [...inStem, found(bold.text, bold.item.itemId)]
    return asksForLine(stem) ? [...inStem, found(quotedIn(stem)[0] ?? '', null)] : inStem
  }))
}

/** Where the words stand on the line, whole words only. */
function placeOf(line, text, occurrence) {
  const places = []
  for (let at = line.indexOf(text); at >= 0; at = line.indexOf(text, at + 1)) {
    const end = at + text.length
    if (!(WORD.test(line[at - 1] ?? '') && WORD.test(text[0])) && !(WORD.test(line[end] ?? '') && WORD.test(text.at(-1)))) places.push({ start: at, end })
  }
  if (!places.length) return { reason: line.includes(text) ? '要从整词开始、到整词结束' : '这一行没有这几个字' }
  if (occurrence === undefined && places.length > 1) return { reason: `这几个字在这一行有 ${places.length} 处，用 occurrence 写明是第几处` }
  return places[(occurrence ?? 1) - 1] ?? { reason: 'occurrence 超出这一行的处数' }
}

/** detail: { itemId, text, reason, occurrence? }: the OCR line and exactly the words on it. */
export function planSourceMark({ materialization, confirmation }, { ruleId, detail = {} }) {
  const { itemId, text, reason, occurrence } = detail
  if (!isText(itemId) || !isText(text) || text !== text.trim() || !isText(reason) || !/\p{Script=Han}/u.test(reason)) return { reason: '要写 itemId、原文 text 和中文 reason' }
  if (occurrence !== undefined && !(Number.isInteger(occurrence) && occurrence > 0)) return { reason: 'occurrence 要写成从 1 起的整数' }
  const next = structuredClone(confirmation)
  const items = next.documents.filter(document => !isAnswers(document)).flatMap(document => document.pages.flatMap(page => page.orderedItems.map(item => ({ document, page, item }))))
  const lines = items.filter(({ item }) => item.itemId === itemId)
  if (lines.length !== 1) return { reason: '确认稿的试卷部分没有这一行' }
  const [{ document, page, item }] = lines
  const place = placeOf(item.text, text, occurrence)
  if (place.reason) return place
  const { start, end } = place
  const ranges = item.sourceEmphasis ?? []
  const touching = ranges.filter(range => range.start < end && range.end > start)
  const exact = touching.length === 1 && touching[0].start === start && touching[0].end === end ? touching[0] : null
  const done = marks => {
    item.sourceEmphasis = [...ranges.filter(range => range !== exact), ...(marks ? [{ start, end, marks }] : [])].sort((a, b) => a.start - b.start)
    if (!item.sourceEmphasis.length) delete item.sourceEmphasis
    return { confirmation: next, target: itemId }
  }
  const stem = stemOn(materialization.groups, item)
  if (ruleId === ADDED_BOLD_RULE) {
    if (!(exact && boldOnly(exact))) return { reason: '这几个字不是只标了加粗的一处' }
    const asking = !stem && (groupOf(materialization, item.text, place)?.questions ?? []).find(question => quotes(stemOf(question), text) && asksAbout(question, text))
    return asking ? { reason: `第 ${asking.canonicalNumber} 题问这几个字，要画线，改用 ${MISSING_UNDERLINE_RULE}` } : done(null)
  }
  if (ruleId === MISSING_UNDERLINE_RULE && stem && start >= stem.start && end <= stem.end) {
    if (!asksAbout(stem.question, text)) return { reason: `第 ${stem.question.canonicalNumber} 题没有问这几个字的意思，不画线` }
    if (touching.length && !(exact && boldOnly(exact))) return { reason: '这几个字已经画着线，或只和已有的标记重叠一部分' }
    return done(['underline'])
  }
  // The mark is read back by paragraph: a line that is only part of one could land on the wrong words.
  const blocks = materialization.groups.filter(group => group.family === 'reading' || group.family === 'seven-choices').flatMap(group => (group.blocks ?? []).map(block => ({ group, block })))
    .filter(({ block }) => block.kind === 'paragraph' && block.source?.documentId === document.documentId && block.source?.page === page.page
      && block.content.every(run => run.kind === 'text') && bare(blockText(block)) === bare(item.text))
  if (blocks.length !== 1) return { reason: '这一行不是阅读或七选五正文里单独的一段，交人工' }
  const [{ group, block }] = blocks
  const asking = (group.questions ?? []).find(question => asksAbout(question, text) && (quotedIn(stemOf(question)).length || ruleId === MISSING_UNDERLINE_RULE))
  if (ruleId === MISSING_UNDERLINE_RULE) {
    if (!asking) return { reason: '这一篇没有一题正好问这几个字，不画线；题干引的是整句、只问其中一词的，交人工' }
    if (!quotes(stemOf(asking), text) && items.some(({ item: other }) => (other.sourceEmphasis ?? []).some(range => range.marks.includes('underline') && groupOf(materialization, other.text, range) === group))) return { reason: '题干没引词，这一篇已经有画线，再画就分不清了，交人工' }
    if (touching.length && !(exact && boldOnly(exact))) return { reason: '这几个字已经画着线，或只和已有的标记重叠一部分' }
    return done(['underline'])
  }
  if (asking) return { reason: `第 ${asking.canonicalNumber} 题问这几个字，只画线、不加粗，改用 ${MISSING_UNDERLINE_RULE}` }
  if (block.role !== 'body') return { reason: '这一行是标题，本来就印成粗体' }
  return touching.length ? { reason: '这几个字已经有标记' } : done(['bold'])
}
