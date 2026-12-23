// Test support for lib-lecture-quotes: real lectures of the five objective families with the newer fields
// filled in, the submission check of each, and an oracle that knows no field names. BUB-637.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { validateReadingAnalysisShape } from '../../server/paper-import-ai/analyzeReading.mjs'
import { validateSevenChoicesShape } from '../../server/paper-import-ai/analyzeSevenChoices.mjs'
import { validateClozeShape } from '../../server/paper-import-ai/analyzeCloze.mjs'
import { validateGrammarFillShape } from '../../server/paper-import-ai/analyzeGrammarFill.mjs'
import { locateSevenChoicesBlank } from '../../server/paper-import-ai/sevenChoicesTeaching.mjs'
import { passageSentences } from '../../shared/analysis/readingProse.mjs'
import { buildObjectiveTeachingFixture } from '../lib/objective-teaching-fixture.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const readJson = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'))
const PAPER = 'app/public/paper-assets/paper-mock-gd-2026-m1/latest'
const FAMILIES = {
  reading: ['reading-choice', 'questions', validateReadingAnalysisShape],
  sevenChoices: ['seven-choices', 'questions', validateSevenChoicesShape],
  cloze: ['cloze', 'blanks', validateClozeShape],
  grammarFill: ['grammar-fill', 'blanks', validateGrammarFillShape],
}

// A quote the page shows beside the blank, cut to a few words.
const words = (text, count, fromEnd) => {
  const list = text.trim().split(/\s+/u)
  return (fromEnd ? list.slice(-count) : list.slice(0, count)).join(' ')
}

function addSevenLines(document, group) {
  for (const question of group.questions) {
    const item = document.questions[question.id]
    const paragraph = group.paragraphs.find(({ text }) => text.includes(`__${question.stem}__`))
    const located = locateSevenChoicesBlank(group.paragraphs, Number(question.stem), paragraph.id)
    const [before, after] = [located.before, located.after].map((text, index) => (/\p{L}/u.test(text ?? '') ? words(text, 5, index === 0) : ''))
    Object.assign(item.contextEvidence, { beforeQuote: before, afterQuote: after })
    const quote = before || after
    const answer = group.optionBank.find(({ label }) => label === question.answerKey).text
    item.lock = [words(quote, 2), words(answer, 2)]
    item.find = { text: `空边的 "${quote}" 和选项的 "${words(answer, 3)}" 能接上。`, quotes: [quote, words(answer, 3)] }
    item.explain = '空前铺开话题，答案补上要点，空后接着收束。'
    const other = group.questions.find(entry => entry !== question)
    item.distractors = [{ label: other.answerKey, text: `这一项接不上 "${quote}"。`, quotes: [quote] }]
    item.optionFit.fitSummary = item.explain
    item.keyDistractors = [{ optionLabel: other.answerKey, reason: item.distractors[0].text }]
  }
  const answers = group.questions.map(question => question.answerKey)
  const passage = group.paragraphs.at(-1).text
  document.groups[group.groupId].extraOptions = Object.fromEntries(group.optionBank.filter(({ label }) => !answers.includes(label)).map(({ label, text }) => {
    const quotes = [words(passage, 4, true), words(text, 3)]
    return [label, { target: null, secondary: null, kind: 'topic', shadowOf: null, shared: [], text: `它说 "${quotes[1]}"，接不上 "${quotes[0]}"。`, quotes }]
  }))
}

// The locating word of a stem and its sentence: the same word on both sides where the passage has it,
// otherwise a word of the passage with a gloss on each side.
function addLocates(document, group) {
  const passage = group.paragraphs.flatMap(({ id, text }) => passageSentences(text).map(sentence => ({ id, text: sentence.text.trim() })))
  for (const question of group.questions) {
    const item = document.questions[question.id]
    const quote = item.optionAnalysis.find(({ status }) => status === 'correct').evidence[0].quote
    const stemWords = question.stem.match(/[A-Za-z]{4,}/gu).sort((a, b) => b.length - a.length)
    const shared = stemWords.flatMap(word => passage.filter(({ text }) => new RegExp(`\\b${word}\\b`, 'iu').test(text)).map(sentence => ({ word, sentence })))[0]
    const { word, sentence } = shared ?? { word: stemWords.at(-1), sentence: passage[0] }
    const inside = sentence.text.includes(quote)
    item.locateBy = 'stem'
    item.locationParaphrases.push({ sourceText: word, sourceRole: 'stem', targetText: sentence.text, targetParagraphId: sentence.id, relationType: 'locationCue', answerText: quote,
      ...(shared ? {} : { targetCue: sentence.text.match(/[A-Za-z]{4,}/u)[0], sourceZh: '题干的意思', targetCueZh: '原文的意思' }), ...(inside ? {} : { bridgeZh: '答案在别的句子里' }), note: '从题干的词找到这一句。' })
  }
}

function addClozeLines(document, group) {
  const theme = words(group.paragraphs[0].text, 4)
  document.groups[group.groupId].mainLine = { theme: { text: `从 ${theme} 写起。`, quote: theme }, emotion: '',
    paragraphs: group.paragraphs.map(({ id }) => ({ paragraphId: id, text: '一段里发生的事。' })) }
  for (const question of group.questions) {
    const item = document.blanks[question.id]
    const quote = item.evidence.find(entry => entry.signalSide !== 'option')?.signalText ?? theme
    Object.assign(item, { role: 'main', context: '这里写人物接着做的事。', find: { check: 'collocation', text: `空边有 ${quote}。`, quotes: [quote] } })
    Object.assign(item.correctFit, { dictMeaning: '意思', reason: `这里写人物接着做的事。空边有 ${quote}。` })
    for (const gloss of item.distractorGlosses) Object.assign(gloss, { meaning: `意思不对；原文是 ${quote}。`, quote })
  }
}

/** [{ name, family, document, group, paper, validate(document, group) }] — every lecture passes as it is. */
export function lectureFixtures() {
  const asset = readJson(`${PAPER}/paper-asset.json`)
  const { groups, questions } = asset.content
  return Object.values(groups).filter(group => FAMILIES[group.groupType]).map(source => {
    const [file, collection, validator] = FAMILIES[source.groupType]
    const all = readJson(`${PAPER}/analyses/${file}-analysis-v1.json`)
    const reading = source.groupType === 'reading'
    const group = { ...source,
      paragraphs: source.passage.paragraphs.map(({ paragraphId, text }) => ({ id: paragraphId, text })),
      questions: source.questionIds.map(id => ({ ...questions[id], id, stem: reading ? questions[id].stem : String(questions[id].questionNo),
        prompt: asset.content.blanks?.[questions[id].blankId]?.prompt ?? null, answerKey: asset.answerKey.answers[id].answer,
        options: questions[id].options && Object.fromEntries(questions[id].options.map(({ label, text }) => [label, text])) })) }
    const document = { ...all, targetGroups: [source.groupId], groups: { [source.groupId]: all.groups[source.groupId] },
      [collection]: Object.fromEntries(source.questionIds.map(id => [id, all[collection][id]])) }
    Object.assign(document.groups[source.groupId], buildObjectiveTeachingFixture(group, { sourceAssetVersion: document.sourceAssetVersion }))
    if (reading) addLocates(document, group)
    if (source.groupType === 'sevenChoices') addSevenLines(document, group)
    if (source.groupType === 'cloze') addClozeLines(document, group)
    const paper = { ...asset.paper, paperId: all.paperId }
    const validate = (candidate, passage) => validator(candidate, { paper, group: passage, requireFullTranslation: true, requireSelectedLongSentences: true, requireTeachingContent: true })
    return { name: source.groupId.replace(/^group-mock-gd-2026-m1-/u, ''), family: source.groupType, document, group, paper, validate }
  })
}

const strings = function* (value, where = '') {
  if (typeof value === 'string') yield [where, value]
  else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) yield* strings(child, `${where}/${key}`)
}
const identifier = where => /^\/meta\/|(?:Id|Ids\/\d+|Label|label|Facet|schemaVersion|skill\/primary|optionEntity|optionHighlight|characters\/\d+\/name)$/u.test(where)

// Every copy of the edited words, whatever field holds it: English text that stood in the old passage over the
// edited place, and stands nowhere in the new one, must have changed or be named in a report.
// `options` hold the same words by right (options, and with them the words filled into the blanks).
// `edges`: a copy of the whole old text also has to take what was added at its end.
export function lostQuotes(before, after, reports, { oldText, newText, start, end, options = [], edges = false }) {
  const now = new Map(strings(after))
  const lost = []
  let followed = 0
  for (const [where, quote] of strings(before)) {
    if (quote.length < 4 || identifier(where) || !/\p{L}{2}/u.test(quote) || (newText.includes(quote) && !(edges && quote === oldText)) || options.some(text => text.includes(quote))) continue
    let touched = false
    for (let at = oldText.indexOf(quote); at >= 0 && !touched; at = oldText.indexOf(quote, at + 1)) touched = at < end && at + quote.length > start || (start === end && at < start && at + quote.length > start) || (edges && quote === oldText)
    if (!touched) continue
    if (now.get(where) !== quote) followed += 1
    else if (newText.includes(quote) && where.endsWith('/heading')) continue // the heading still reads as printed
    else if (!reports.some(entry => entry.includes(quote.slice(0, 57)))) lost.push(`${where}：${quote}`)
  }
  return { lost, followed }
}

/** One word misspelt in the middle, one mark added at a word's end, for every word of a text. */
export function* smallEdits(text) {
  for (const { 0: word, index } of text.matchAll(/[A-Za-z]{3,}/gu)) {
    const middle = index + (word.length >> 1)
    yield { start: middle, end: middle, after: 'x' }
    yield { start: index + word.length, end: index + word.length, after: 's' }
    yield { start: index, end: index + word.length, after: `${word},` }
  }
}

/** Every mark that ends or parts a sentence, written as the other kind: sentences run together or fall apart. */
export function* sentenceEdits(text) {
  for (const { 0: mark, index } of text.matchAll(/[.,;!?](?=\s|$)/gu)) yield { start: index, end: index + 1, after: mark === '.' ? ',' : '.' }
}
