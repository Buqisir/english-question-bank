// Reading-analysis prose for every consumer: the companion PDF (server/exports/companion-analysis/reading.mjs)
// and the Screen lecture panel (app paperAssetSurfaceAdapter). The analysis names paragraphs as
// [[paragraphId]] or [[paragraphId|words copied from one sentence]] and never counts them; the page
// prints each the way this passage labels it (第 3 段, a section head, 第 3 段首句).
// Moved here unchanged from server/paper-import-ai/readingLocate.mjs (sentence splitting) and
// companion-analysis/reading.mjs (passage places) so the Screen can read the same labels
// (投屏实测 2026-12-10: the panel printed the raw [[block:…|…]] marks).
import { splitSentences } from '../paper-selection/segmentation.mjs'

const array = value => Array.isArray(value) ? value : []
const nonEmptyString = value => typeof value === 'string' && value.trim() ? value.trim() : ''
// Passages carry no-break spaces where the stem and the agent write plain
// ones; compare with every no-break space read as a space.
const plain = value => value.replace(/\u00a0/gu, ' ')
const text = value => (typeof value === 'string' ? plain(value).trim() : '')

// A text that starts in lower case goes on from the one before it, unless its first word is a
// name written that way (rPET, iPhone, eBay).
export const startsLowerCase = value => /^[“"‘']?[a-z](?!\p{Ll}*\p{Lu})/u.test(value)

export const PARAGRAPH_TOKEN = /\[\[([^\]\s|]+)(?:\|([^\]|]+))?\]\]/gu

const ABBREVIATION = /\b(?:Dr|Mr|Mrs|Ms|St|Prof|Ph|Jr|Sr|Mt|vs|etc|No|Co|Inc|Ltd|Figs?|e\.g|i\.e)\.\s*$/u

const TIME_ABBREVIATION = /\b[ap]\.\s*m\.\s*$/iu

const TIME_CONTINUATION = /^(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|UTC|GMT|[ECMP][SD]T)\b|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d)/u

// "from Jan. 25 to 28" goes on; "in Jan. The …" does not.
const MONTH_ABBREVIATION = /\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.\s*$/u

// A full stop with the space after it missing in print: "the powwows.It was an opportunity".
// Titles (Ms.Cho) are joined again below; a site name (Booking.Com) never splits.
const MISSING_SPACE = /(?<=(?:\p{Ll}|\)|\d\d)[.?!][”"’]?)(?=(?!(?:Com|Net|Org)\b)\p{Lu}[\p{Ll}’']*[\s,])/gu

const INITIAL_END = /(?:^|[\s(])((?:\p{Lu}\.)+)\s*$/u
const FIGURE_LABEL_END = /\bFigs?\.\s+[A-Z](?:[,\s]+(?:and\s+)?[A-Z])*\.\s*$/u
const QUOTATION = /[“"][^“”"]*[”"]/gu

const SPEECH_VERB = [
  'ask(?:s|ed)?', 'answer(?:s|ed)?', 'repl(?:y|ies|ied)', 'respond(?:s|ed)?', 'add(?:s|ed)?', 'explain(?:s|ed)?',
  'say|says|said', 'tell|tells|told', 'write|writes|wrote', 'recall(?:s|ed)?', 'note(?:s|d)?',
  'admit(?:s|ted)?', 'insist(?:s|ed)?', 'suggest(?:s|ed)?', 'agree(?:s|d)?', 'argue(?:s|d)?',
  'claim(?:s|ed)?', 'complain(?:s|ed)?', 'cr(?:y|ies|ied)', 'shout(?:s|ed)?', 'scream(?:s|ed)?',
  'whisper(?:s|ed)?', 'murmur(?:s|ed)?', 'mutter(?:s|ed)?',
  'joke(?:s|d)?', 'warn(?:s|ed)?', 'promise(?:s|d)?', 'continue(?:s|d)?',
  'remember(?:s|ed)?', 'think|thinks|thought', 'wonder(?:s|ed)?', 'ponder(?:s|ed)?', 'guess(?:es|ed)?',
  'observe(?:s|d)?', 'remark(?:s|ed)?', 'comment(?:s|ed)?', 'state(?:s|d)?', 'declare(?:s|d)?',
  'announce(?:s|d)?', 'report(?:s|ed)?', 'describe(?:s|d)?', 'exclaim(?:s|ed)?', 'confess(?:es|ed)?', 'conclude(?:s|d)?',
].join('|')
const SPEAKER_NAME = String.raw`\p{Lu}[\p{L}’'-]*(?:\s+\p{Lu}[\p{L}’'-]*)*`
const SPEAKER = String.raw`(?:(?:Dr|Mr|Mrs|Ms|Prof)\.\s+)?${SPEAKER_NAME}|he|she|they|we|you|(?:[Tt]he|[Mm]y|[Hh]is|[Hh]er|[Tt]heir)\s+\p{Ll}+(?:\s+\p{Ll}+)?`
const SPEECH_ATTRIBUTION = new RegExp(
  String.raw`^(?:(?:${SPEAKER})\s+(?:${SPEECH_VERB})|(?:${SPEECH_VERB})\s+(?:${SPEAKER}))\b`, 'u',
)
const SPEECH_INTRODUCTION = new RegExp(String.raw`\b(?:${SPEECH_VERB})\s*[:,]\s*$`, 'iu')

function segmentedSentences(paragraphText) {
  return splitSentences(paragraphText).flatMap(({ start, text: sentence }) => {
    const cuts = [0, ...Array.from(sentence.matchAll(MISSING_SPACE), match => match.index), sentence.length]
    return cuts.slice(1).map((end, index) =>
      ({ start: start + cuts[index], end: start + end, text: sentence.slice(cuts[index], end) }))
  })
}

// Repair Intl.Segmenter's breaks at abbreviations and within quoted speech.
// A complete quotation counts with its following speech tag unless a tag
// already introduces it. A single dotted capital before a capitalized word
// is treated as a name initial unless it labels a figure. After a time
// abbreviation, keep a capitalized continuation only for a day, date or time zone.
// `{ quotedSpeech: false }` splits the sentences inside quoted speech too, for
// the 定位句 check of analyses that quote one of them (BUB-534); every other
// repair stays.
export function passageSentences(paragraphText, { quotedSpeech = true } = {}) {
  const pieces = segmentedSentences(paragraphText)
  if (pieces.length < 2) return pieces
  const quotations = paragraphText.matchAll(QUOTATION)
  let quotation = quotations.next().value
  const sentences = []
  for (const piece of pieces) {
    let closedQuotation
    while (quotation && quotation.index + quotation[0].length <= piece.start) {
      closedQuotation = quotation
      quotation = quotations.next().value
    }
    const previous = sentences.at(-1)
    // Intl can attach the opening quote to the preceding sentence in `says.“And`.
    if (previous && quotation && quotation.index > previous.start && quotation.index < piece.start
      && !paragraphText.slice(quotation.index + 1, piece.start).trim()) {
      previous.end = quotation.index
      previous.text = paragraphText.slice(previous.start, previous.end)
      piece.start = quotation.index
      piece.text = paragraphText.slice(piece.start, piece.end)
    }
    const initials = previous?.text.match(INITIAL_END)?.[1]
    const continuesInitials = initials && (initials.length > 2
      || (/^\p{Lu}/u.test(piece.text) && !FIGURE_LABEL_END.test(previous.text)))
    const continuesAbbreviation = previous && (TIME_ABBREVIATION.test(previous.text)
      ? TIME_CONTINUATION.test(piece.text)
      : ABBREVIATION.test(previous.text) || continuesInitials
        || (MONTH_ABBREVIATION.test(previous.text) && /^\d/u.test(piece.text)))
    const insideQuotation = quotedSpeech && quotation && quotation.index < piece.start
    const introducedSpeechEnded = previous && closedQuotation && closedQuotation.index >= previous.start
      && closedQuotation.index + closedQuotation[0].length === previous.start + previous.text.trimEnd().length
      && SPEECH_INTRODUCTION.test(paragraphText.slice(previous.start, closedQuotation.index))
    const speechTag = !introducedSpeechEnded && previous && /[”"]\s*$/u.test(previous.text)
      && SPEECH_ATTRIBUTION.test(paragraphText.slice(piece.start))
    const lowercaseContinuation = !introducedSpeechEnded && /^[a-z]/u.test(piece.text)
    if (previous && (continuesAbbreviation || insideQuotation || speechTag || lowercaseContinuation)) {
      previous.end = piece.end
      previous.text = paragraphText.slice(previous.start, previous.end)
    } else {
      sentences.push({ start: piece.start, end: piece.end, text: piece.text })
    }
  }
  return sentences
}

// The sentence of one paragraph that holds `words`, or -1.
export function sentenceOfWords(paragraphText, words) {
  const source = typeof paragraphText === 'string' ? plain(paragraphText) : ''
  const needle = text(words)
  if (!source || !needle) return -1
  return passageSentences(source).findIndex(sentence => sentence.text.includes(needle))
}

function isShortHeading(text) {
  return text.length > 0 && !/^(?:[-•\u00b7●]|\d+[.)])\s/u.test(text)
    && !/[.!?。！？"”’)）:：]$/u.test(text) && text.split(/\s+/u).length <= 12
}

// One label per paragraph: 「第 N 段」 in a plain passage; the section head in
// a passage of headed sections (with 「第 k 段」 when a section has several);
// 「标题」 and 「小标题」 for the heads themselves. A table cell is named by its
// section alone (「表格」 without sections): no reader can count cells as paragraphs.
// Cells come in as cell:<paper>:<slot>:… (Word import) or <block>:cell-<row>-<column> (OCR tables).
const TABLE_CELL = /^cell:|:cell-\d+-\d+$/u
export const isTableCell = paragraphId => typeof paragraphId === 'string' && TABLE_CELL.test(paragraphId)

// Lettered clauses (A. Over eight weeks, … | B. The essay must … | • Causes … | C. …) where at least one
// runs too long to be a head: each is named by its letter with the bullets under it, so that a short
// one does not become the head of the clauses after it (BUB-655). Three or more in order from A.
function letteredItems(texts, short) {
  const items = new Map()
  const letters = [...texts.keys()].filter(index => /^[A-Z][.．]\s+\S/u.test(texts[index]))
  const start = letters.findIndex(index => texts[index][0] === 'A')
  const run = start < 0 ? [] : letters.slice(start)
    .filter((index, order) => texts[index].charCodeAt(0) === 65 + order)
  if (run.length < 3 || run.every(index => short[index])) return items
  for (const index of run) {
    const name = `${texts[index][0]} 条`
    items.set(index, name)
    for (let next = index + 1; /^[-•\u00b7●]\s/u.test(texts[next] ?? ''); next += 1) items.set(next, name)
  }
  return items
}

export function passagePlace(group, paragraphId) {
  const paragraphs = array(group?.passage?.paragraphs)
  const texts = paragraphs.map(paragraph => nonEmptyString(paragraph?.text).trim())
  // Short lines in a row that share one shape (Week 1 | July 8 -- 12,
  // Week 2 | July 15 -- 19: the same first two words once digits are set
  // aside) are a list, not section heads; a marked subtitle stays a head.
  // Neither a table cell nor a line with a blank is guessed to be a head; a first line with one is still the title.
  const short = texts.map((line, index) => isShortHeading(line)
    && !isTableCell(paragraphs[index].paragraphId) && (index === 0 || !/__\d+__/u.test(line)))
  const shape = index => texts[index].replace(/\d+/gu, '#').split(/\s+/u).slice(0, 2).join(' ')
  const listed = index => index > 0 && ((index > 1 && short[index - 1] && shape(index - 1) === shape(index))
    || (short[index + 1] && shape(index + 1) === shape(index)))
  // A short "Label: value" line whose label comes back elsewhere in the
  // passage (Walk Duration: 6 hours, Walk Duration: 1.5 hours) is an info
  // line under a section, not a head; Walk 1: The Natural World stays a head.
  // A line with the next head glued on (Tickets: £12–£96Jodie’s Fitness
  // Summer Classes) still opens the next section.
  const label = index => {
    const text = texts[index]
    return /[a-z0-9][A-Z][a-z]/u.test(text) ? undefined : (text.match(/^([^:：]{2,30})[:：]\s*\S/u) || [])[1]?.trim()
  }
  const labels = paragraphs.map((_, index) => short[index] ? label(index) : undefined)
  const field = index => labels[index] !== undefined && labels.filter(other => other === labels[index]).length >= 2
  // Two or more short lines right after a line that ends in a colon are its
  // list (Please bring: Warm clothes, A strong torch), not heads.
  const items = new Set()
  for (const [index, line] of texts.entries()) {
    if (!/[:：]$/u.test(line)) continue
    let end = index + 1
    while (short[end]) end += 1
    if (end - index > 2) for (let item = index + 1; item < end; item += 1) items.add(item)
  }
  // A short last line heads nothing (Park Place, Cardiff CF10 3LN under the
  // last venue), nor does a source credit (©2026 The Pew Charitable Trusts):
  // both stay in the section above.
  // A passage whose import marks its section heads has only those: its other
  // short lines are table cells, dates, addresses or bylines (BUB-288, BUB-640).
  const marked = paragraphs.some(paragraph => paragraph?.role === 'subtitle')
  const hasTitle = paragraphs.some(paragraph => paragraph?.role === 'title')
  // Rows of a ranking the import kept as lines (1 Bath, UK 94% …, 2 Chicago, USA 89% …), with the
  // short line of column names above them: a table, not section heads (BUB-655).
  const rank = index => {
    const text = texts[index] ?? ''
    return text.split(/\s+/u).length <= 14 && !/[.!?]["”’]?$/u.test(text) ? Number(text.match(/^(\d{1,2})\s+\p{L}/u)?.[1] ?? NaN) : NaN
  }
  const ranked = new Set([...texts.keys()].filter(index =>
    rank(index) === rank(index - 1) + 1 || rank(index) === rank(index + 1) - 1))
  for (const index of [...ranked]) if (index > 1 && short[index - 1] && !ranked.has(index - 1)) ranked.add(index - 1)
  const itemAt = letteredItems(texts, short)
  const headingRoles = paragraphs.map((paragraph, index) => {
    if (paragraph?.role === 'title' || paragraph?.role === 'subtitle') return paragraph.role
    if (!short[index] || ranked.has(index) || itemAt.has(index) || /^[©◎]/u.test(texts[index])) return null
    if (index === 0) return hasTitle ? null : 'title'
    return !marked && index < paragraphs.length - 1 && !listed(index) && !items.has(index) && !field(index) ? 'subtitle' : null
  })
  // On such a glued line the head is the part after the join (New Theatre in
  // Senghennydd Road, Cardiff CF24 4YEwww. shermancymru. co. ukNew Theatre);
  // the address before it is still the last line of the section above.
  const glued = index => {
    if (paragraphs[index].role === 'subtitle') return undefined
    const text = texts[index]
    const join = [...text.matchAll(/[a-z0-9](?=[A-Z][a-z])/gu)].at(-1)
    return index > 0 && join && /\d/u.test(text.slice(0, join.index)) ? text.slice(join.index + 1).trim() : undefined
  }
  const sections = []
  for (const [index, paragraph] of paragraphs.entries()) {
    const role = headingRoles[index]
    if (role === 'title') continue
    if (role === 'subtitle') {
      const tail = glued(index)
      if (tail) {
        if (sections.length === 0) sections.push({ heading: '', ids: [] })
        sections.at(-1).ids.push(paragraph.paragraphId)
      }
      sections.push({ heading: tail || texts[index], ids: [] })
      continue
    }
    if (itemAt.has(index)) {
      if (itemAt.get(index) !== itemAt.get(index - 1)) sections.push({ heading: itemAt.get(index), ids: [] })
      sections.at(-1).cells = [...array(sections.at(-1).cells), paragraph.paragraphId]
      continue
    }
    if (sections.length === 0) sections.push({ heading: '', ids: [] })
    if (isTableCell(paragraph.paragraphId) || ranked.has(index)) {
      sections.at(-1).cells = [...array(sections.at(-1).cells), paragraph.paragraphId]
      continue
    }
    const ids = sections.at(-1).ids
    // A paragraph cut at a page break comes in as two; the second half starts
    // in lower case and still counts as the paragraph it continues.
    // A postposed name and initial after a standalone quote shares its location.
    const signedQuote = /^["“].*["”]$/su.test(texts[index - 1] ?? '')
      && /^\p{Lu}[\p{L}’'-]*(?: \p{Lu}[\p{L}’'-]*)* \p{Lu}\.$/u.test(texts[index])
    if (ids.length > 0 && (signedQuote || startsLowerCase(texts[index]))) ids.push([ids.pop(), paragraph.paragraphId].flat())
    else ids.push(paragraph.paragraphId)
  }
  // Under numbered heads (3. The Eastman Quad | 2. Fauver Stadium | 1. The Boats …) the paragraph the last
  // section has over the others, which all have as many as each other, closes the whole passage (BUB-655).
  const heads = sections.filter(section => section.heading)
  const last = heads.at(-1)
  const each = heads[0]?.ids.length
  if (heads.length > 2 && each && last.ids.length === each + 1 && heads.every(section => /^\d{1,2}[.．、)]\s*\S/u.test(section.heading)
    && (section === last || section.ids.length === each))) sections.push({ heading: '结尾', ids: [last.ids.pop()] })
  const headingIndex = paragraphs.findIndex(paragraph => paragraph.paragraphId === paragraphId)
  const role = headingRoles[headingIndex]
  if (role === 'title') return '标题'
  if (role === 'subtitle' && !glued(headingIndex)) return '小标题'
  const headed = marked
    || sections.filter(section => section.heading).length >= 2
  const table = sections.find(section => section.cells?.includes(paragraphId))
  if (table) return table.heading || (headed ? '开头' : '表格')
  if (!headed) {
    const index = sections.flatMap(section => section.ids).findIndex(id => [id].flat().includes(paragraphId))
    return index >= 0 ? `第 ${index + 1} 段` : ''
  }
  for (const section of sections) {
    const index = section.ids.findIndex(id => [id].flat().includes(paragraphId))
    if (index < 0) continue
    if (!section.heading) return section.ids.length > 1 ? `开头第 ${index + 1} 段` : '开头'
    return section.ids.length > 1 ? `${section.heading} 第 ${index + 1} 段` : section.heading
  }
  return ''
}

function paragraphTexts(group) {
  return new Map(array(group?.passage?.paragraphs).map(paragraph => [paragraph.paragraphId, paragraph.text]))
}

// 句位 of the 定位句, counted the way a teacher points on the paper: 首句,
// 末句, 第 M 句. A one-sentence paragraph needs none, nor does a table cell. Quoted speech counts
// as one sentence here; where a reader who counts inside it gets another number, none is printed.
export function sentencePlace(group, paragraphId, index) {
  if (isTableCell(paragraphId)) return ''
  const paragraphText = paragraphTexts(group).get(paragraphId)
  const sentences = passageSentences(paragraphText)
  const count = sentences.length
  if (!Number.isInteger(index) || count < 2 || index < 0 || index >= count) return ''
  if (index === 0) return '首句'
  if (index === count - 1) return '末句'
  const counted = passageSentences(paragraphText, { quotedSpeech: false }).findIndex(({ start }) => start >= sentences[index].start)
  return counted === index ? `第 ${index + 1} 句` : ''
}

// The prose split into plain text and the labels its marks stand for, in order. A mark naming a
// paragraph this passage does not have reads 「原文」.
export function readingProseParts(value, group) {
  const source = nonEmptyString(value)
  const texts = paragraphTexts(group)
  const parts = []
  let last = 0
  for (const match of source.matchAll(PARAGRAPH_TOKEN)) {
    const place = passagePlace(group, match[1])
    const index = match[2] === undefined ? -1 : sentenceOfWords(texts.get(match[1]), match[2])
    const sentence = place && index >= 0 ? sentencePlace(group, match[1], index) : ''
    const label = !place ? '原文' : !sentence ? place : /段$/u.test(place) ? `${place}${sentence}` : `${place} ${sentence}`
    parts.push({ text: source.slice(last, match.index) }, { text: label, label: true })
    last = match.index + match[0].length
  }
  parts.push({ text: source.slice(last) })
  return parts
}

// The same prose as plain text, for the Screen.
export function readingProseText(value, group) {
  return readingProseParts(value, group).map(part => part.text).join('')
}
