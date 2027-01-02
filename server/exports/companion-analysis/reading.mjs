import { resolveFigureTextRegion } from '../../../shared/paper-canonical/richContent.mjs'
import { renderDiscourseStructure, renderEvidenceQuote, renderFullTranslation, renderGroupHeading, renderHeadingLead, renderOverview, renderQuestionHeader, renderQuestionLead, renderSelectedLongSentences, renderUnderlinedText, uniqueQuotes } from './blocks.mjs'
import { answerData, answerOptionText, passageQuote, questionData } from './paper.mjs'
import { array, escapeHtml, exactTextRange, innerQuote, nonEmptyString, passageHtml, trimOuterQuotes, withoutClosingPunctuation } from './text.mjs'
import { stripTrapName } from '../../paper-import/trapNameTail.mjs'
import { hasReadingLocate, passageSentences, resolveReadingLocate, stemLocateItems } from '../../paper-import-ai/readingLocate.mjs'
import { isTableCell, passagePlace, readingProseParts, sentencePlace } from '../../../shared/analysis/readingProse.mjs'
import { figureEvidenceTexts, figureOnlyEvidence, isFigureEvidence } from '../../../shared/analysis/figureEvidence.mjs'

export { passagePlace }

// 「错在：」 then the sentence, without a trailing type label (trapNameTail.mjs).
function renderTrapReason(trap, group) {
  return `错在：${renderProse(stripTrapName(trap).text, group)}`
}

// Options that one condition rules out together carry the same sentence; they
// print as one line, 「A、B 项（…；…）错在：」, where the first of them stands.
function distractorRows(distractors) {
  const rows = new Map()
  for (const distractor of distractors) {
    const key = stripTrapName(distractor.trap).text.trim()
    if (!rows.has(key)) rows.set(key, [])
    rows.get(key).push(distractor)
  }
  return [...rows.values()]
}

export function readingDistractors(entry) {
  return array(entry?.optionAnalysis).filter((option) =>
    option?.status === 'wrong'
    && option?.trap?.suspension?.level !== 'row'
    && (nonEmptyString(option?.trap?.explanation) || nonEmptyString(option?.trap?.relationNote)))
}

// 定位: where a teacher sends the class to look. The stem words that also
// occur in the clue's paragraph are the locating words; the place is that
// paragraph counted the way a teacher counts on the exam paper (titles and
// section heads are not paragraphs), or its section head when the passage is
// split into headed sections. Both come from the paper and the analysis that
// is already frozen; nothing here is new authored content.
const locatorStopwords = new Set(`a about according after all also an and any are as at be been before best but by
can could did do does doing find for found from get give had has have he her his how i if in into is it its
know learn make may mean need saw say see show take think try use
mentioned might most much not of on one or our paragraph part passage purpose refer s says she should so
something suitable tell text that the their them these they this those title to underlined us was we were
what when where which who whom whose why will with word would you your`.split(/\s+/u))
const locatorWord = /[A-Za-z][A-Za-z’'-]*/gu

function locatorKey(word) {
  const key = word.toLowerCase().replace(/[’']s$/u, '').replace(/[’']/gu, '')
  return key.length > 4 ? key.replace(/ies$/u, 'y').replace(/(?:es|s|ed|ing)$/u, '') : key
}

export function stemLocators(stem, text) {
  const inText = new Set((nonEmptyString(text).match(locatorWord) || []).map(locatorKey))
  const source = nonEmptyString(stem)
  const phrases = []
  let run = null
  for (const match of [...source.matchAll(locatorWord), { 0: '', index: source.length }]) {
    const word = match[0]
    const key = locatorKey(word)
    if (word && !locatorStopwords.has(key) && inText.has(key)) {
      run = { start: run?.start ?? match.index, end: match.index + word.length }
      continue
    }
    if (run) phrases.push(source.slice(run.start, run.end).replace(/[’']s$/u, ''))
    run = null
  }
  // Names lead: a capitalised phrase is the word a teacher circles first.
  const named = phrase => /^[A-Z]/u.test(phrase) ? 0 : 1
  return [...new Set(phrases)].sort((a, b) => named(a) - named(b)).slice(0, 3)
}

// 定位 written by the analysis (BUB-255) takes the place of the matched words
// above when the analysis has it: the stem words it names, the 定位句, and
// the answer inside or around it.
function paragraphTexts(group) {
  return new Map(array(group?.passage?.paragraphs).map(paragraph => [paragraph.paragraphId, paragraph.text]))
}

function dataLocate(entry, question, group, correct) {
  if (!hasReadingLocate(entry)) return null
  return resolveReadingLocate({
    entry, stem: question?.stem, paragraphs: paragraphTexts(group), correctEvidence: correct?.evidence,
    options: question?.options, answer: correct?.label,
  }).locate
}

function markedHtml(text, marks) {
  const cuts = [...new Set([0, text.length, ...marks.flatMap(mark => [mark.start, mark.end])])]
    .filter(cut => cut >= 0 && cut <= text.length).sort((left, right) => left - right)
  let html = ''
  for (let index = 0; index + 1 < cuts.length; index += 1) {
    const [start, end] = [cuts[index], cuts[index + 1]]
    const inside = kind => marks.some(mark => mark.kind === kind && mark.start <= start && mark.end >= end)
    let piece = passageHtml(text.slice(start, end))
    if (inside('cue')) piece = `<b class="locate-cue">${piece}</b>`
    if (inside('answer')) piece = `<span class="source-underline">${piece}</span>`
    html += piece
  }
  return html
}

function sentenceIndices(sentences, span) {
  const indices = []
  for (const [index, sentence] of sentences.entries()) {
    if (sentence.end > span.start && sentence.start < span.end) indices.push(index)
  }
  return indices
}

// One excerpt in reading order: the 定位句 and the sentences that hold the
// answer, with the sentences between them kept when there is one and cut to
// "……" when there are more.
function locateExcerpt(locate, group) {
  const texts = paragraphTexts(group)
  const order = array(group?.passage?.paragraphs).map(paragraph => paragraph.paragraphId)
  const pieces = []
  const add = (paragraphId, sentences, indices) => {
    for (const index of indices) pieces.push({ paragraphId, index, ...sentences[index] })
  }
  const sameParagraph = locate.answer.paragraphId === locate.paragraphId
  const targetSentences = passageSentences(texts.get(locate.paragraphId))
  const answerSentences = sameParagraph ? targetSentences : passageSentences(texts.get(locate.answer.paragraphId))
  const targetIndices = sentenceIndices(targetSentences, locate.sentence)
  const answerIndices = sentenceIndices(answerSentences, locate.answer)
  if (sameParagraph) {
    const low = Math.min(targetIndices[0], answerIndices[0])
    const high = Math.max(targetIndices.at(-1), answerIndices.at(-1))
    const kept = new Set([...targetIndices, ...answerIndices])
    const between = []
    for (let index = low; index <= high; index += 1) if (!kept.has(index)) between.push(index)
    add(locate.paragraphId, targetSentences, between.length <= 1
      ? Array.from({ length: high - low + 1 }, (_, offset) => low + offset)
      : [...kept].sort((left, right) => left - right))
  } else {
    const first = order.indexOf(locate.paragraphId) <= order.indexOf(locate.answer.paragraphId)
    const target = [locate.paragraphId, targetSentences, targetIndices]
    const answer = [locate.answer.paragraphId, answerSentences, answerIndices]
    for (const selection of first ? [target, answer] : [answer, target]) add(...selection)
  }
  const cut = pieces.map(({ paragraphId, start, end }) => {
    const paragraph = texts.get(paragraphId)
    while (end > start && /\s/u.test(paragraph[end - 1])) end -= 1
    return paragraph.slice(start, end)
  })
  const whole = cut.join(' ')
  const outer = trimOuterQuotes(whole)
  let html = ''
  pieces.forEach((piece, position) => {
    const previous = pieces[position - 1]
    const joined = previous && previous.paragraphId === piece.paragraphId && previous.index + 1 === piece.index
    let { start, end } = piece
    const paragraph = texts.get(piece.paragraphId)
    end = start + cut[position].length
    if (position === 0) start += outer.start
    if (position === pieces.length - 1) end -= whole.length - outer.end
    const marks = []
    if (piece.paragraphId === locate.paragraphId) marks.push({ kind: 'cue', start: locate.cue.start - start, end: locate.cue.end - start })
    if (piece.paragraphId === locate.answer.paragraphId) marks.push({ kind: 'answer', start: locate.answer.start - start, end: locate.answer.end - start })
    // Two sentences in a row join with a space, or with a line break where
    // the paper starts a new line between them (a lecture's name, then its date).
    const gap = joined ? paragraph.slice(previous.start, piece.start) : ''
    const join = position === 0 ? '' : !joined ? ' …… ' : gap.includes('\u2028') ? '<br>' : ' '
    html += `${join}${markedHtml(innerQuote(paragraph.slice(start, end)), marks)}`
  })
  return { html, pieces }
}

function renderLocateQuote(locate, group, correct, underlineTexts) {
  const { html, pieces } = locateExcerpt(locate, group)
  const texts = paragraphTexts(group)
  const others = uniqueQuotes(array(correct?.evidence).filter((evidence) => {
    const paragraph = texts.get(evidence?.paragraphId)
    const start = paragraph?.indexOf(evidence?.quote ?? '') ?? -1
    if (start < 0) return false
    const end = start + evidence.quote.length
    return !pieces.some(piece => piece.paragraphId === evidence.paragraphId && piece.start < end && piece.end > start)
  }).map(evidence => evidence.quote))
  const quotes = [`<p lang="en">“${html}”</p>`, ...others.map(quote =>
    `<p lang="en">“${renderUnderlinedText(innerQuote(quote), underlineTexts.map(innerQuote))}”</p>`)]
  return `<div class="evidence-quote"><span class="micro-heading">原文依据</span>${quotes.join('；')}${locate.bridge
    ? `<p class="evidence-bridge">→ ${renderProse(locate.bridge, group)}</p>` : ''}</div>`
}

const SENTENCE_STEPS = ['', '一', '两']

function placeWithSentence(group, locate) {
  const place = passagePlace(group, locate.paragraphId)
  const sentence = sentencePlace(group, locate.paragraphId, locate.sentence?.index)
  if (!place || !sentence) return place
  return /段$/u.test(place) ? `${place}${sentence}` : `${place} ${sentence}`
}

// Where the answer is when the 定位句 does not hold it, worked out from
// positions: 「前一句」「后两句」「同段前文」「下一段」「第 4 段」.
function answerWhere(locate, group) {
  if (locate.same) return ''
  const place = passagePlace(group, locate.paragraphId)
  const answerPlace = passagePlace(group, locate.answer.paragraphId)
  if (locate.answer.paragraphId !== locate.paragraphId && answerPlace !== place) {
    const number = value => Number(/^第 (\d+) 段$/u.exec(value)?.[1])
    const step = number(answerPlace) - number(place)
    return step === 1 ? '下一段' : step === -1 ? '上一段' : answerPlace || '别段'
  }
  if (locate.answer.paragraphId !== locate.paragraphId) {
    const order = array(group?.passage?.paragraphs).map(paragraph => paragraph.paragraphId)
    const after = order.indexOf(locate.answer.paragraphId) > order.indexOf(locate.paragraphId)
    // Table cells and the text beside them share a section name without being one paragraph.
    if (isTableCell(locate.answer.paragraphId)) return isTableCell(locate.paragraphId) ? '表格另一格' : '表格里'
    if (isTableCell(locate.paragraphId)) return after ? '表格后文' : '表格前文'
    return after ? '同段后文' : '同段前文'
  }
  const sentences = passageSentences(paragraphTexts(group).get(locate.paragraphId))
  const targetIndices = sentenceIndices(sentences, locate.sentence)
  const answerIndices = sentenceIndices(sentences, locate.answer)
  // A 定位句 inside quoted speech (BUB-534) shares the quote's sentence with
  // an answer elsewhere in the same quote.
  if (answerIndices.includes(targetIndices[0]) && answerIndices.length === 1 && targetIndices.length === 1) {
    return `同一段引语的${locate.answer.start < locate.sentence.start ? '前' : '后'}文`
  }
  const before = answerIndices[0] < targetIndices[0]
  const step = before ? targetIndices[0] - answerIndices[0] : answerIndices.at(-1) - targetIndices.at(-1)
  if (!before && step === 1) return '下一句'
  return step <= 2 ? `${before ? '前' : '后'}${SENTENCE_STEPS[step]}句` : `同段${before ? '前' : '后'}文`
}

// Prose the analysis wrote (讲解, bridge, 错项 reasons, 找法), escaped, with
// each [[paragraphId]] printed the way this passage labels it (第 3 段, a
// section head) and each [[paragraphId|words]] with the sentence holding the
// words as well (第 3 段首句): the page counts, the analysis never does.
function renderProse(value, group) {
  return readingProseParts(value, group).map(part => escapeHtml(part.text)).join('')
}

// The analysis's own second line under the 定位 skeleton: one move from where
// the reader lands and what to look for.
function renderFind(find, group) {
  return find ? `<span class="locate-find">${renderProse(find, group)}</span>` : ''
}

// Skeleton + second line: the skeleton is printed the same way on every
// question so the reader can scan it (the 定位词 and the paragraph, or how
// the question is checked); the second line, under it, is this question's
// own move. Why the answer follows is the bridge under the quote.
// The 定位词 in bold; when the passage words differ, an arrow to them, each
// with its gloss in muted ink: Ho’s job（Ho 的工作）→ hospital teacher（医院里的老师）.
// Passage words that are the stem's own, whole or cut short (hospital school,
// School), are not printed again.
function locateSameWords(locate) {
  return locate.sameWords ?? locate.cue.text.toLowerCase() === locate.sourceText.toLowerCase()
}

function locateWords(locate) {
  const gloss = value => value ? `<span class="locate-gloss">（${escapeHtml(value)}）</span>` : ''
  return `<b lang="en">${escapeHtml(locate.sourceText)}</b>${locateSameWords(locate) ? ''
    : `${gloss(locate.sourceZh)} → <b lang="en">${escapeHtml(locate.cue.text)}</b>${gloss(locate.cueZh)}`}`
}

// 「见图」 (BUB-655): which picture answers the question, and where to look on it.
function renderFigureEvidence(evidence) {
  const texts = figureEvidenceTexts(evidence)
  return texts.length ? `<div class="evidence-quote"><span class="micro-heading">见图</span>${texts
    .map(text => `<p>${escapeHtml(text)}</p>`).join('')}</div>` : ''
}

function renderSkeletonLocate(locate, entry, group, evidence) {
  const note = value => `<span class="locate-note">${escapeHtml(value)}</span>`
  let find = locate.find
  let skeleton
  if (figureOnlyEvidence(evidence)) skeleton = '看图'
  else if (locate.by === 'options') skeleton = '核对选项'
  else if (locate.by === 'passage') {
    const named = entry?.similarityProfile?.subtype === 'paragraph-main-idea'
      ? [...new Set(array(evidence).map(item => passagePlace(group, item?.paragraphId)).filter(Boolean))] : []
    skeleton = named.length ? `看${escapeHtml(named.join('、'))}` : '看全文'
    // 看第 5 段, then a 找法 that opens on the same paragraph: say it once.
    const [only] = named.length === 1 ? array(evidence).map(item => item?.paragraphId).filter(Boolean) : []
    if (only && find.startsWith(`[[${only}]]`)) find = find.slice(`[[${only}]]`.length).replace(/^[\s，,：:]+/u, '')
  } else {
    const place = placeWithSentence(group, locate)
    // The arrow always leads on: to the passage's own words when they
    // differ, else straight to the paragraph.
    skeleton = `${locateWords(locate)}${locateSameWords(locate) && place ? ' →' : ''}${place ? note(place) : ''}`
  }
  return `<p class="evidence-locate"><span class="inline-label">定位</span>${skeleton}${renderFind(find, group)}</p>`
}

function renderDataLocate(locate, entry, question, group, evidence) {
  if (typeof locate.find === 'string') return renderSkeletonLocate(locate, entry, group, evidence)
  // Nothing to go back to the passage for: the 见图 lines say where to look.
  if (figureOnlyEvidence(evidence)) return ''
  if (locate.by === 'options') {
    // A method name alone tells the reader nothing: say where the correct
    // option comes from, in passage order, from its own evidence.
    const order = array(group?.passage?.paragraphs).map(paragraph => paragraph.paragraphId)
    const places = [...new Set(array(evidence).map(item => item?.paragraphId).filter(id => order.includes(id))
      .sort((left, right) => order.indexOf(left) - order.indexOf(right)).map(id => passagePlace(group, id)).filter(Boolean))]
    return `<p class="evidence-locate"><span class="inline-label">定位</span>按选项回原文${places.length
      ? `<span class="locate-where">正确项出自${escapeHtml(places.join('、'))}</span>` : ''}</p>`
  }
  if (locate.by === 'passage') {
    return entry?.similarityProfile?.subtype === 'paragraph-main-idea' ? renderLocate(entry, question, group, evidence) : ''
  }
  const place = placeWithSentence(group, locate)
  // Same words in the passage: write them once. Other words: stem → passage.
  const note = value => `<span class="locate-note">${escapeHtml(value)}</span>`
  const words = `${locateWords(locate)}${locateSameWords(locate) ? note('原词') : ''}${place ? note(place) : ''}`
  const where = answerWhere(locate, group)
  return `<p class="evidence-locate"><span class="inline-label">定位</span>${words}${where
    ? `<span class="locate-where">答案不在定位句，在${escapeHtml(where)}</span>` : ''}</p>`
}

// The English stem as printed on the paper, with the 定位词 in bold when the
// question is located from the stem, then the Chinese translation in muted
// ink: the reader sees the stem words that the 定位 line and the passage
// quote pick up again.
function renderReadingStem(question, entry, locate) {
  const english = nonEmptyString(question?.stem).trim()
  const chinese = nonEmptyString(entry?.stemTranslationZh)
  if (!english) return chinese ? `<p class="question-stem">${escapeHtml(chinese)}</p>` : ''
  const cueAt = locate?.by === 'stem' ? english.indexOf(locate.sourceText) : -1
  const stemHtml = cueAt < 0 ? escapeHtml(english)
    : `${escapeHtml(english.slice(0, cueAt))}<b class="locate-cue">${escapeHtml(locate.sourceText)}</b>${escapeHtml(english.slice(cueAt + locate.sourceText.length))}`
  return `<p class="question-stem question-stem--en" lang="en">${stemHtml}</p>${chinese
    ? `<p class="question-stem-zh">${escapeHtml(chinese)}</p>` : ''}`
}

function renderLocate(entry, question, group, evidence) {
  if (entry?.similarityProfile?.family === 'main-idea' && entry?.similarityProfile?.subtype !== 'paragraph-main-idea') return ''
  const paragraphIds = [...new Set(array(evidence).map(item => item?.paragraphId).filter(Boolean))]
  const places = [...new Set(paragraphIds.map(id => passagePlace(group, id)).filter(Boolean))]
  if (places.length === 0) return ''
  const paragraphText = paragraphIds.map(id => array(group?.passage?.paragraphs)
    .find(item => item.paragraphId === id)?.text).join(' ')
  const words = stemLocators(question?.stem, paragraphText)
  return `<p class="evidence-locate"><span class="inline-label">定位</span>${words.length
    ? `${words.map(word => `<b lang="en">${escapeHtml(word)}</b>`).join('、')} → ` : ''}${places.map(escapeHtml).join('、')}</p>`
}

// 正确选项 (Owner 2026-11-24): the correct option as printed, its translation
// in brackets. How it matches the passage (the same words, other words, a
// summary, two places put together, one step of inference) is the first
// sentence of the 讲解 below, in plain words, never a type label.
function renderCorrectOption(question, entry, answer, translation) {
  // A paper without option text falls back on the option words the analysis
  // matched to the passage.
  const english = (answerOptionText(question, answer) || array(entry?.locationParaphrases)
    .filter(relation => relation?.sourceRole === 'correctOption' && relation?.relationType === 'paraphrase')
    .map(relation => nonEmptyString(relation.sourceText)).find(Boolean) || '').trim()
  if (!english) return ''
  return `<p class="evidence-paraphrase"><span class="inline-label">正确选项</span><b>${escapeHtml(answer)} 项</b>${translation ? `（${escapeHtml(translation)}）` : ' '}<span lang="en">${escapeHtml(english)}</span></p>`
}

export function renderReadingDiscourse(discourse, group, overview) {
  const rows = array(discourse?.paragraphs).map((item) => ({ ...item, placeHtml: undefined, place: passagePlace(group, item?.paragraphId) }))
  return renderDiscourseStructure(discourse, rows, overview)
}

export function readingAnnexQuotes(groupAnalysis, questionId, group, figures) {
  const teaching = groupAnalysis.teachingContent
  return array(teaching?.annotations).filter(annotation => annotation.kind === 'answer-evidence'
    && annotation.questionIds.includes(questionId)).flatMap(annotation => annotation.sourceRanges.map(range => {
    if (range.regionId) {
      try {
        const region = resolveFigureTextRegion(range, figures)
        return range.quote ?? region.text
      } catch {
        return ''
      }
    }
    const paragraph = array(group.passage?.paragraphs).find(item => item.paragraphId === range.paragraphId)
    return range.textId === teaching.sourceTextId && exactTextRange(paragraph?.text, range) ? range.quote : ''
  }))
}

export function renderReadingGroup({ group, title, paperAsset, analysis, answers, figures, openingHeadings }) {
  const groupAnalysis = analysis?.groups?.[group.groupId] || {}
  const letter = nonEmptyString(title || group.title).match(/([A-D])\s*$/u)?.[1]
  const displayTitle = letter ? `阅读理解 ${letter} 篇` : (title || group.title || '阅读理解')
  const questions = array(group.questionIds).map((questionId) => {
    const question = questionData(paperAsset, questionId)
    const answer = answerData(paperAsset, questionId)?.answer
    const entry = analysis?.questions?.[questionId]
    if (!question || !answer || !entry) return ''
    const correct = array(entry.optionAnalysis).find((option) => option?.label === answer)
    const quotes = array(correct?.evidence).filter(item => !isFigureEvidence(item)).map(item => figures
      ? passageQuote(group, item.paragraphId, item.quote)
      : item.quote)
    if (figures) quotes.push(...readingAnnexQuotes(groupAnalysis, questionId, group, figures))
    const locate = dataLocate(entry, question, group, correct)
    const locateItems = new Set(locate ? stemLocateItems(entry) : [])
    const relations = array(entry.locationParaphrases).filter(relation => !locateItems.has(relation))
    const underlineTexts = relations
      .map((relation) => relation?.targetText)
    const reasoning = [...new Set(relations
      .map((relation) => nonEmptyString(relation?.note)).filter(Boolean))]
    if (reasoning.length === 0 && nonEmptyString(entry.questionFocus)) reasoning.push(entry.questionFocus)
    const distractors = readingDistractors(entry).map(option => ({
      ...option, optionTranslationZh: withoutClosingPunctuation(option.optionTranslationZh),
    }))
    const [first, ...details] = [
      renderReadingStem(question, entry, locate),
      locate ? renderDataLocate(locate, entry, question, group, correct?.evidence) : renderLocate(entry, question, group, correct?.evidence),
      locate?.by === 'stem' ? renderLocateQuote(locate, group, correct, underlineTexts) : renderEvidenceQuote(quotes, underlineTexts),
      renderFigureEvidence(correct?.evidence),
      renderCorrectOption(question, entry, answer, withoutClosingPunctuation(correct?.optionTranslationZh)),
      ...reasoning.map((item) => `<p class="analysis-prose">${renderProse(item, group)}</p>`),
      distractors.length > 0 ? `<div class="distractor distractor--reading"><div>${distractorRows(distractors).map((row) => `<p class="reading-distractor-item"><b>${row.map(item => escapeHtml(item.label)).join('、')} 项</b>${row.some(item => item.optionTranslationZh) ? `（${row.map(item => escapeHtml(item.optionTranslationZh || '')).join('；')}）` : ''}${renderTrapReason(row[0].trap, group)}</p>`).join('')}</div></div>` : '',
    ].filter(Boolean)
    return `<section class="question question--reading">
      ${renderQuestionLead(renderQuestionHeader(question.questionNo, answer), first)}
      ${details.join('')}
    </section>`
  }).join('')
  // Reading prints no passage of its own: each question quotes its clue in
  // 原文依据, and the full translation carries the same marks (Owner
  // 2026-11-21, docs/product/companion-analysis-components.md).
  return `<section class="analysis-group analysis-group--reading">
    ${renderHeadingLead(openingHeadings + renderGroupHeading(displayTitle, answers), renderOverview(groupAnalysis.overview))}
    ${openingHeadings && array(group.questionIds).some(questionId => hasReadingLocate(analysis?.questions?.[questionId]))
    ? '<p class="locate-legend"><b class="locate-cue">粗体</b>是定位词，<span class="source-underline">淡绿底</span>是答案所在</p>' : ''}
    ${renderReadingDiscourse(groupAnalysis.discourseStructure, group, groupAnalysis.overview)}
    ${renderFullTranslation(groupAnalysis, paperAsset, { answersInText: false })}
    ${questions}
    ${renderSelectedLongSentences(groupAnalysis.selectedLongSentences, paperAsset)}
  </section>`
}
