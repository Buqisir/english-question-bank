// Import-side paper QA (thread 「完善导题检查拦住排版问题」, 2026-12-08). Runs the rules shared with
// the online walk-through (shared/paper-qa) on the frozen PDF products, so the import catches
// what the walk-through found on soft-published papers: golden-text punctuation, stray question
// numbers, title orphans, split gloss brackets, stem/options page splits, identical products.
//
// Not a cached step: finish and submit both run it on the current products. A `fail` finding
// blocks submit until it is fixed (the next finish no longer reports it) or recorded in
// <fast>/paper-qa-decisions.json as { key, decision: 'source-as-is' | 'code-issue', reason }.
// Candidates are listed for the Agent and never block. Listening edge rules (L1–L3) report under
// product "listening" from the finish-time cache (lib-listening-edge-gate.mjs). Data rules (A1, shared/paper-qa/answerKey.mjs)
// run on the effective materialization and report under product "data"; so do the paragraph splits (S1/S2),
// spliced text (X1–X9) and the text rules shared with the walk (W4, W8, W12, S4; BUB-679). scan-library.mjs runs
// the same data rules over the published library.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { GOLDEN_TEXT_RULES_VERSION, checkBrackets, checkGoldenText, checkNearNames, checkParagraphSplits, checkQuoteDirection, checkSevenChoiceFill, checkStrayQuestionNumbers, unbalancedQuotes } from '../../shared/paper-qa/goldenText.mjs'
import { PDF_LAYOUT_RULES_VERSION, checkPdfLayout, parseBboxLayout } from '../../shared/paper-qa/pdfLayout.mjs'
import { ANSWER_KEY_RULES_VERSION, checkGrammarAnswerCase } from '../../shared/paper-qa/answerKey.mjs'
import { DATA_TEXT_RULES_VERSION, cutTurns, isLongParagraph, looksLikeTitle, optionPeriodsDiffer, pageMarksIn, sameSpeakerTwice, spacedDots, emptySpeakers, turnsInLines } from '../../shared/paper-qa/dataText.mjs'
import { MISSING_UNDERLINE_RULE } from './lib-source-marks.mjs'
import { STRAY_UNDERLINE_RULE } from './lib-stray-underline.mjs'
import { WORD_SPLIT_OLD_IDS, WORD_SPLIT_RULES_VERSION, checkStopBeforeLowercase, checkWordSplits } from '../../shared/paper-qa/wordSplit.mjs'
import { SPLICED_TEXT_RULES_VERSION, checkSplicedText } from '../../shared/paper-qa/splicedText.mjs'
import { LISTENING_ANALYSIS_RULES_VERSION, checkListeningAnalysis } from '../../shared/paper-qa/listeningAnalysis.mjs'
import { LISTENING_EDGE_RULES_VERSION } from '../../shared/paper-qa/listeningEdges.mjs'
import { PAPER_GLYPH_RULES_VERSION, checkPaperGlyphs } from '../../shared/paper-qa/paperGlyphs.mjs'
import { G1_RULE_ID, WRITING_GIVENS_RULES_VERSION, checkApplicationGivens } from '../../shared/paper-qa/writingGivens.mjs'
import { G2_RULE_ID, checkGivenPlaces, givenLines } from '../../shared/paper-qa/writingGivenRoles.mjs'
import { E3_RULE_ID, E4_RULE_ID, checkSourceEssays } from '../../shared/paper-qa/sourceEssays.mjs'
import { resolveWritingGivenBlocks } from '../../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { enumerateSpellingTargets } from '../../server/paper-import/spellingReview.mjs'
import { reviewedEssays, sourceReferenceBlocks } from '../../server/paper-import/sourceReferences.mjs'

const DICTIONARY_DIR = path.resolve(import.meta.dirname, '../../server/paper-dictionary/otter-data/entries')
let dictionary
// The site dictionary's headwords and inflected forms (about 10k), the word test for WS1.
export function dictionaryWords() {
  if (dictionary) return dictionary
  dictionary = new Set()
  // Without the dictionary WS1 would rest on in-paper counts alone and misfire: fail loudly.
  if (!existsSync(DICTIONARY_DIR)) throw new Error(`site dictionary missing: ${DICTIONARY_DIR}`)
  for (const file of readdirSync(DICTIONARY_DIR)) {
    if (!file.endsWith('.json')) continue
    const entry = JSON.parse(readFileSync(path.join(DICTIONARY_DIR, file), 'utf8'))
    if (entry.kind !== 'word') continue
    dictionary.add(String(entry.headword).toLowerCase())
    for (const form of entry.forms || []) dictionary.add(String(form.form).toLowerCase())
  }
  return dictionary
}

// The full base dictionary (about 160k forms), the second word test for WS1. null when this machine has none.
let fullDictionary
const FULL_DICTIONARY = () => process.env.QUESTION_BANK_PAPER_DICTIONARY_PATH
  || path.resolve(import.meta.dirname, '../../data/paper-dictionary/eqb-dictionary.sqlite')
export function openFullDictionary(file = FULL_DICTIONARY()) {
  if (fullDictionary !== undefined) return fullDictionary
  if (!existsSync(file)) return fullDictionary = null
  const db = new DatabaseSync(file, { readOnly: true })
  const query = db.prepare('SELECT EXISTS(SELECT 1 FROM forms WHERE form_fold = ?1) OR EXISTS(SELECT 1 FROM entries WHERE normalized_headword = ?1) AS known')
  const seen = new Map()
  return fullDictionary = (word) => {
    if (!seen.has(word)) seen.set(word, Boolean(query.get(word).known))
    return seen.get(word)
  }
}
import { blankNumberSpacedExcerpt } from '../../shared/paper-qa/walkFindings.mjs'

export const PAPER_QA_VERSION = 'import-paper-qa-v1'
export const PAPER_QA_REPORT = 'paper-qa.json'
export const PAPER_QA_DECISIONS = 'paper-qa-decisions.json'
const DECISIONS = new Set(['source-as-is', 'code-issue'])
// The lecture PDF gets no paper-product rules. The lecture rail on the page is walked for display and
// highlighting only (Owner 2026-12-23, replacing 「走查不查讲评」 of 2026-12-08): scripts/paper-walk/walk-lecture.mjs.
const SKIPPED_PRODUCTS = new Set(['analysis'])

// One key per issue, shared by every product that shows it: the same text problem in the Screen
// and three question PDFs is one repair (合格标准文档「网页和 PDF 同源」).
export function issueKey(finding, text) {
  // The spot itself with a little context, whitespace removed: PDF line breaks and columns
  // differ per product, a wider window would split one issue into several.
  const spot = text && Number.isInteger(finding.index)
    ? text.slice(Math.max(0, finding.index - 6), finding.index + (finding.length || 1) + 6)
    : String(finding.excerpt ?? finding.text ?? '')
  return createHash('sha256').update(`${finding.ruleId}\n${spot.replace(/\s+/gu, '')}`).digest('hex').slice(0, 16)
}

function textFindings(text) {
  // F1 (BUB-372): a character the paper fonts cannot draw.
  const findings = [...unbalancedQuotes(text), ...checkStrayQuestionNumbers(text), ...checkPaperGlyphs(text)]
  let offset = 0
  for (const paragraph of text.split(/(\n\s*\n)/u)) {
    if (/\S/u.test(paragraph)) {
      for (const finding of checkGoldenText(paragraph, { pairQuotes: false })) findings.push({ ...finding, index: finding.index + offset })
    }
    offset += paragraph.length
  }
  return findings
}

export function runPaperQa({ paperDir, products }) {
  const checked = products.filter((product) => !SKIPPED_PRODUCTS.has(product))
  const issues = new Map()
  const md5 = new Map()
  const skipped = []
  for (const product of checked) {
    const pdf = path.join(paperDir, 'products', `${product}.pdf`)
    // Missing or non-PDF products are the freeze/manifest gates' business (and test fixtures use
    // JSON stand-ins); they are listed as skipped, never silently passed.
    const bytes = existsSync(pdf) ? readFileSync(pdf) : null
    if (!bytes || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
      skipped.push(product)
      continue
    }
    const digest = createHash('md5').update(bytes).digest('hex')
    md5.set(digest, [...(md5.get(digest) || []), product])
    const text = execFileSync('pdftotext', [pdf, '-'], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8')
    const pages = parseBboxLayout(execFileSync('pdftotext', ['-bbox-layout', pdf, '-'], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8'))
    for (const finding of [...textFindings(text), ...checkPdfLayout(pages, { product })]) {
      const key = issueKey(finding, text)
      const issue = issues.get(key) || { key, ruleId: finding.ruleId, level: finding.level, message: finding.message,
        excerpt: finding.excerpt ?? finding.text, products: [] }
      if (!issue.products.some((entry) => entry.product === product && entry.page === finding.page)) {
        issue.products.push({ product, ...(finding.page ? { page: finding.page } : {}) })
      }
      issues.set(key, issue)
    }
  }
  for (const same of md5.values()) {
    if (same.length < 2) continue
    const finding = { ruleId: 'P4.identical-products', level: 'fail', message: `两份产品是同一个文件：${same.join('、')}`, excerpt: same.join(',') }
    const key = issueKey(finding)
    issues.set(key, { key, ...finding, products: same.map((product) => ({ product })) })
  }
  return { schemaVersion: PAPER_QA_VERSION, rules: [GOLDEN_TEXT_RULES_VERSION, PDF_LAYOUT_RULES_VERSION, PAPER_GLYPH_RULES_VERSION],
    products: checked.filter((product) => !skipped.includes(product)), skipped, issues: [...issues.values()].sort((a, b) => (a.level === b.level ? a.ruleId.localeCompare(b.ruleId) : a.level === 'fail' ? -1 : 1)) }
}

// Data rules on the Candidate's effective materialization (spelling overlay and answer corrections
// applied), reported in the same issue list as product "data". A1: a grammar-fill answer
// capitalized mid-sentence; repair with a lowercase answer correction, or record a decision.
// WS1/WS2 over every reviewable text target (error-correction passages excluded). A word is in the
// site dictionary or occurs at least twice in this paper (names, rare words); a fragment such as
// "struc" occurs once and is in neither.
// 「a lone boy」: after an article the full dictionary may know a rarer whole word; then the finding is only a
// reminder. Nowhere else: that dictionary also lists fragments such as inter, tele and gene.
// `doubt` is the word a finding rests on. Production has no full dictionary: the library scan runs there
// without one and asks afterwards.
const WHOLE_WORD = 4
// WS3 (glued words) rests on the whole token: a word the full dictionary knows is no finding.
const GLUED = 'WS3.glued-words'
export const settleWords = (issues, isKnown) => issues.filter((issue) => !(issue.ruleId === GLUED && isKnown(issue.doubt))).map((issue) => (issue.doubt?.length >= WHOLE_WORD && isKnown(issue.doubt) ? { ...issue, level: 'candidate' } : issue))
const STOP = 'WS2.period-before-lowercase'
// Our transcripts follow the recording, so their marks are ours to set, however the source prints them.
const stopAdvice = (jsonPointer) => /^\/listening\/transcript\//u.test(jsonPointer)
  ? '。听力原文照录音的停顿定：是两句就改大写，是一句就去掉句号；源卷这样印不算理由，不记 source-as-is'
  : '。对照原卷；原卷自己印错的进原卷印错的合并卡'
function wordSplitIssues(materialization, words, isKnown) {
  const targets = enumerateSpellingTargets(materialization)
  const counts = new Map()
  // Distinct texts only: a passage stored twice (duplicate representations) is one occurrence.
  for (const text of new Set(targets.map(({ before }) => before))) {
    for (const word of text.toLowerCase().match(/[a-z]+/gu) || []) counts.set(word, (counts.get(word) || 0) + 1)
  }
  const isWord = (word) => words.has(word.toLowerCase()) || (counts.get(word.toLowerCase()) || 0) >= 2
  const issues = new Map()
  for (const { jsonPointer, before } of targets) {
    for (const finding of checkWordSplits(before, isWord)) {
      const key = issueKey({ ruleId: finding.ruleId, excerpt: finding.excerpt })
      // Duplicate representations (option text in two places) are one repair.
      if (!issues.has(key)) issues.set(key, { key, oldKey: issueKey({ ruleId: WORD_SPLIT_OLD_IDS[finding.ruleId], excerpt: finding.excerpt }), ruleId: finding.ruleId, level: finding.level,
        message: `${finding.message}${finding.ruleId === STOP ? stopAdvice(jsonPointer) : ''}（${jsonPointer}；用 source-flags 的 source_mark 更正）`, ...(finding.ruleId === GLUED ? { doubt: finding.whole } : /^a$/iu.test(finding.halves?.[0] ?? '') ? { doubt: finding.halves[1] } : {}), excerpt: finding.excerpt, products: [{ product: 'data' }] })
    }
  }
  return isKnown ? settleWords([...issues.values()], isKnown) : [...issues.values()]
}

export function dataQaIssues(materialization, { words = dictionaryWords(), sourceReferences = null, materialized = null, writingGivens = [], paragraphJoins = [], lineWraps = [], overwritten = [], listeningSegments = [], listeningAnalysis = null, pageMarks = new Set(), underlines = [], unlined = [], isKnown = openFullDictionary() } = {}) {
  const answers = new Map((materialization?.answers || []).map((answer) => [answer.questionId, answer.value]))
  const issues = []
  for (const group of materialization?.groups || []) {
    if (group.family !== 'grammar-fill') continue
    const numberOf = new Map((group.questions || []).filter((question) => question.blankId)
      .map((question) => [question.blankId, question.canonicalNumber]))
    const paragraphs = (group.blocks || []).filter((block) => Array.isArray(block.content))
      .map((block) => block.content.map((item) => item.kind === 'blank_ref' ? ` __${numberOf.get(item.blankId)}__ ` : item.text).join(''))
    const byNumber = new Map((group.questions || []).map((question) => [question.canonicalNumber, answers.get(question.questionId)])
      .filter(([, value]) => typeof value === 'string'))
    // A capitalized prompt word (China, Europe) makes a proper adjective (Chinese, European):
    // the capital is right there, so it is only a candidate with no suggested change.
    const properPrompt = new Set((group.questions || []).filter((question) => /^[\s(（]*\p{Lu}/u.test(question.prompt ?? ''))
      .map((question) => question.canonicalNumber))
    for (const finding of checkGrammarAnswerCase({ paragraphs, answers: byNumber })) {
      const proper = properPrompt.has(finding.questionNo)
      const excerpt = `${finding.context} → ${finding.answer}`
      issues.push({ key: issueKey({ ruleId: finding.ruleId, excerpt: `${finding.questionNo}:${finding.answer}` }),
        ruleId: finding.ruleId, level: proper ? 'candidate' : finding.level,
        message: proper ? `${finding.message}；提示词首字母大写，可能是专有形容词，确认后不改`
          : `${finding.message}${finding.suggested ? `，应为「${finding.suggested}」（用答案更正改写，须 Owner 批准）` : ''}`,
        excerpt, products: [{ product: 'data' }] })
    }
  }
  return [...sourceEssayIssues(sourceReferences, materialized), ...issues, ...writingGivensIssues(materialization, writingGivens), ...wordSplitIssues(materialization, words, isKnown),
    ...paragraphSplitIssues(materialization, { paragraphJoins, lineWraps }), ...overwrittenLineIssues(overwritten),
    ...splicedTextIssues(materialization, listeningSegments), ...pageMarkIssues(materialization, pageMarks), ...spacedDotIssues(materialization), ...speakerIssues(materialization, pageMarks), ...underlines.map(strayUnderlineIssue), ...unlined.map(missingUnderlineIssue),
    ...nearNameIssues(materialization), ...bracketIssues(materialization), ...optionPeriodIssues(materialization), ...sevenChoiceIssues(materialization, answers), ...passageShapeIssues(materialization, paragraphJoins),
    ...checkListeningAnalysis(listeningAnalysis).map(({ ruleId, level, excerpt, message }) => dataIssue(ruleId, level, 'listening', excerpt, message))]
}

const dataIssue = (ruleId, level, spot, excerpt, message) => ({ key: issueKey({ ruleId, excerpt: `${spot}:${excerpt}` }), ruleId, level, message, excerpt, products: [{ product: 'data' }] })
const inlineText = (content) => content.map((item) => item.kind === 'blank_ref' ? ' ____ ' : item.text ?? '').join('')

// X4 (BUB-679): `pageMarks` are the lines that open page after page of the source (repeatedPageTops).
function pageMarkIssues(materialization, pageMarks) {
  return (materialization?.listening?.transcript || []).flatMap((segment) => [...new Set(pageMarksIn(segment.text, pageMarks))]
    .map((line) => dataIssue('X4.page-mark', 'fail', segment.segmentId, line,
      `听力原文（${segment.segmentId}）里夹了一行每页页首都有的字，是页眉或页边标记，不是录音里的话；对照原卷删掉`)))
}

// One passage at a time: a bracket may close in the next paragraph (S1 looks at a paragraph cut inside one).
function bracketIssues(materialization) {
  const texts = (materialization?.groups || []).flatMap((group) => [[group.groupId, blockLines(group.blocks).join('\n')],
    ...[...(group.questions || []), { questionId: group.groupId, options: group.optionBank }].flatMap((question) => [question.stem, ...(question.options || []).map((option) => option.text)].map((text) => [question.questionId, text]))])
  const issues = texts.flatMap(([spot, text]) => checkBrackets(text).map((finding) => dataIssue(finding.ruleId, finding.level, spot, finding.excerpt, finding.message)))
  return [...new Map(issues.map((issue) => [issue.key, issue])).values()]
}

function nearNameIssues(materialization) {
  return (materialization?.groups || []).filter((group) => !group.writingTask && group.family !== 'error-correction').flatMap((group) => {
    const texts = [...blockLines(group.blocks), ...(group.optionBank || []).map((option) => option.text),
      ...(group.questions || []).flatMap((question) => [question.stem, ...(question.options || []).map((option) => option.text)])]
    return checkNearNames(texts.filter(Boolean).join('\n')).map((finding) => dataIssue(finding.ruleId, finding.level, group.groupId, finding.excerpt, `${finding.message}；对照原卷`))
  })
}

// X8 (BUB-700)
function spacedDotIssues(materialization) {
  return (materialization?.listening?.transcript || []).flatMap((segment) => [...new Set(spacedDots(segment.text))]
    .map((found) => dataIssue('X8.spaced-dots', 'fail', segment.segmentId, found,
      `听力原文（${segment.segmentId}）里「${found}」中间多了空格，点句子播放时会从点号处断开；去掉空格`)))
}

// X5 (BUB-682's 38 真题): a wrong W or M prints and reads as the other person.
// X6 (BUB-679): the page prints one turn, the script shows two lines.
// X9 (BUB-679): the page prints one turn a line; one finding for the segment, since they are put right together.
// X7 (BUB-679): a label without words; until it is put right, X5 and X6 would point the wrong way in that segment.
function speakerIssues(materialization, pageMarks) {
  return (materialization?.listening?.transcript || []).flatMap((segment) => {
    const empty = emptySpeakers(segment.text).map((line) => dataIssue('X7.empty-speaker', 'fail', segment.segmentId, line,
      `听力原文（${segment.segmentId}）里有个说话人标签后面是空的，紧跟着又是一个标签；对原卷把标签放回各自那句，多出来的删掉`))
    if (empty.length) return empty
    const joined = turnsInLines(segment.text)
    return [...joined.slice(0, 1).map((line) => dataIssue('X9.turns-on-one-line', 'candidate', segment.segmentId, line.slice(0, 80),
      `听力原文（${segment.segmentId}）里有 ${joined.length} 处换了说话人却没换行；对原卷核过，在说话人标签前换行，字不改`)),
    ...sameSpeakerTwice(segment.text).map(({ before, line }) => dataIssue('X5.same-speaker-twice', 'candidate', segment.segmentId, `${before.length > 40 ? `…${before.slice(-40)}` : before} / ${line.slice(0, 80)}`,
      `听力原文（${segment.segmentId}）里同一个说话人连着说了两轮；听录音看是不是标错了人，还是本来就是一个人分两行`)),
    ...cutTurns(segment.text).filter((line) => !pageMarks.has(line)).map((line) => dataIssue('X6.turn-cut', 'candidate', segment.segmentId, line.slice(0, 80),
      `听力原文（${segment.segmentId}）里这一行没有说话人，上一行又已说完，多半是同一个人的话被拆成两行；对原卷核过就接回上一行，原卷自己另起一行的不用改`))]
  })
}

// M1: `underlines` are the lines under words of an ordinary passage that no question asks about (strayUnderlines).
const strayUnderlineIssue = ({ itemId, text }) => dataIssue(STRAY_UNDERLINE_RULE, 'fail', itemId, text,
  `文章里画着线（${itemId}），却没有一题考它，多半是出卷时从网页带来的链接：去掉这处画线，字不动；文章本身是网页或通知、画的是链接的保留，记 source-as-is；同样的小标签只有这处画了线的是原卷误画，照样去掉`)

// M3: `unlined` are the questions about words that carry no line (missingUnderlines).
const missingUnderlineIssue = ({ questionId, number, text, itemId }) => dataIssue(MISSING_UNDERLINE_RULE, 'fail', questionId, `${itemId ?? ''}${itemId ? ' ' : ''}${text}`,
  itemId ? `第 ${number} 题问的「${text}」只标了加粗（${itemId}）：猜词只画线、不加粗，把这处的标记改成 ["underline"]`
    : `第 ${number} 题说有画线的词句，文章里却没有画线：对照原页，在文章里给${text ? `「${text}」` : '那几个字'}标 ["underline"]；原页没印出来的，按题干引用的词标`)

// W4: the walk's rule, on the options as stored.
function optionPeriodIssues(materialization) {
  const questions = [...(materialization?.groups || []).filter((group) => group.family !== 'error-correction').flatMap((group) => group.questions || []),
    ...(materialization?.listening?.questions || [])]
  return questions.flatMap((question) => {
    const options = (question.options || []).filter((option) => option.text?.trim())
    if (!optionPeriodsDiffer(options.map((option) => option.text))) return []
    return [dataIssue('W4.option-period-mismatch', 'fail', question.questionId ?? question.canonicalNumber,
      options.map((option) => `${option.label}.${option.text.trim().slice(-12)}`).join(' | '),
      `第 ${question.canonicalNumber} 题的选项有的带句号、有的不带；对照原卷统一，原卷就这样印的写明原因`)]
  })
}

// S4: the right option read in its blank must close the sentence once.
function sevenChoiceIssues(materialization, answers) {
  const issues = []
  for (const group of materialization?.groups || []) {
    if (group.family !== 'seven-choices') continue
    const byBlank = new Map((group.questions || []).filter((question) => question.blankId).map((question) => [question.blankId, question]))
    const bank = new Map((group.optionBank || []).map((option) => [option.label, option.text]))
    for (const block of group.blocks || []) {
      if (!Array.isArray(block.content)) continue
      block.content.forEach((item, index) => {
        const question = item.kind === 'blank_ref' && byBlank.get(item.blankId)
        const answer = question && bank.get(answers.get(question.questionId))
        if (!answer) return
        const [before, after] = [inlineText(block.content.slice(0, index)), inlineText(block.content.slice(index + 1))]
        for (const finding of checkSevenChoiceFill({ before, after, answer })) {
          issues.push(dataIssue(finding.ruleId, finding.level, question.questionId, finding.excerpt, `第 ${question.canonicalNumber} 题：${finding.message}；对照原卷改`))
        }
      })
    }
  }
  return issues
}

// W8 and W12 on the passage as readers see it, reviewed joins applied. Reminders only.
function passageShapeIssues(materialization, paragraphJoins) {
  const next = new Map(paragraphJoins.flatMap((join) => join.fragments.slice(1).map((fragment, index) => [join.fragments[index].blockId, fragment.blockId])))
  const inner = new Set(next.values())
  const issues = []
  for (const group of materialization?.groups || []) {
    if (group.writingTask) continue
    const paragraphs = (group.blocks || []).filter((block) => block.kind === 'paragraph' && Array.isArray(block.content))
    const textOf = new Map(paragraphs.map((block) => [block.blockId, inlineText(block.content).trim()]))
    for (const block of paragraphs) {
      if (inner.has(block.blockId)) continue
      const parts = []
      for (let id = block.blockId; id; id = next.get(id)) parts.push(textOf.get(id) ?? '')
      const text = parts.join(' ')
      if (isLongParagraph(text)) issues.push(dataIssue('W8.paragraph-not-split', 'candidate', block.blockId, text.slice(0, 40), `这一段有 ${text.length} 个字符，看原卷是不是几段连在了一起`))
    }
    const [first] = paragraphs
    if (group.family === 'reading' && first?.role === 'body' && looksLikeTitle(textOf.get(first.blockId))) {
      issues.push(dataIssue('W12.title-as-body', 'candidate', first.blockId, textOf.get(first.blockId), '短文第一行像标题，却登记成正文；对照原卷'))
    }
  }
  return issues
}

/**
 * Golden text rules on the stored text, one paragraph or option at a time. The key is the one finish computes
 * for the products, so one decision serves both. Gloss brackets and headings (T4, T5) get their spacing when the
 * page is rendered, so only the products can judge those.
 */
export function storedTextIssues(materialization) {
  const issues = new Map()
  // A text stored twice (option text in two places) is one spot.
  const places = new Map()
  for (const { before, jsonPointer } of enumerateSpellingTargets(materialization)) if (!places.has(before)) places.set(before, jsonPointer)
  for (const [text, at] of places) {
    for (const finding of [...checkGoldenText(text, { rendered: false, pairQuotes: false }), ...checkQuoteDirection(text), ...checkPaperGlyphs(text)]) {
      if (/^T[45]\./u.test(finding.ruleId)) continue
      const key = issueKey(finding, text)
      if (!issues.has(key)) issues.set(key, { key, ruleId: finding.ruleId, level: finding.level, message: finding.message, excerpt: finding.excerpt, at, products: [{ product: 'data' }] })
    }
  }
  return [...issues.values()]
}

/**
 * The same rules on the essays and scoring notes of source-references (BUB-679): some papers print their model
 * answer only from there. The essays take their reviewed wording. Reminders only: what they hold is mostly printed
 * so, and no repair command changes this file yet. `known`: findings the stored text already gave.
 */
export function referenceTextIssues({ sourceReferences, materialization, spellingReview = null, known = new Set() }) {
  if (!sourceReferences) return []
  const { paragraphs } = reviewedEssays({ sourceReferences, materialization, spellingReview })
  const issues = new Map()
  for (const group of sourceReferences.groups) {
    for (const [kind, place] of [['essays', '参考范文'], ['scoring', '评分说明']]) {
      for (const block of group[kind].entries.flatMap(sourceReferenceBlocks)) {
        if (block.kind !== 'paragraph') continue
        const text = paragraphs[block.paragraph.paragraphId] ?? block.paragraph.text
        for (const finding of [...checkGoldenText(text, { rendered: false, pairQuotes: false }), ...checkStopBeforeLowercase(text)]) {
          if (/^T[45]\./u.test(finding.ruleId)) continue
          // The key wordSplitIssues gives, so an essay stored twice is one reminder.
          const key = finding.ruleId === STOP ? issueKey({ ruleId: STOP, excerpt: finding.excerpt }) : issueKey(finding, text)
          if (!known.has(key) && !issues.has(key)) issues.set(key, { key, ruleId: finding.ruleId, level: 'candidate', message: finding.message, excerpt: finding.excerpt, at: place, products: [{ product: 'data' }] })
        }
      }
    }
  }
  return [...issues.values()]
}

// X1–X3 (BUB-673): the extractor ends a transcript or a model answer at a heading it knows and runs on when the
// source prints none, so answers and analysis of the next section came through as listening text. `listeningSegments`
// are the reviewed cuts (listeningEdgeSubject); without them only the word-rate rule is silent.
// Every printed string of a block tree (tables, columns, nested blocks), one line each; blanks and ids left out.
function blockLines(value) {
  if (Array.isArray(value)) return value.flatMap(blockLines)
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value.content) && value.content.every((item) => !Array.isArray(item?.content))) {
    return [value.content.map((item) => item.kind === 'blank_ref' ? ' ____ ' : item.text ?? '').join('')]
  }
  return [...(typeof value.text === 'string' ? [value.text] : []),
    ...Object.values(value).flatMap((child) => child && typeof child === 'object' ? blockLines(child) : [])]
}

function splicedTextIssues(materialization, listeningSegments) {
  const secondsOf = new Map(listeningSegments.map((segment) => [segment.segmentId, segment.endSeconds - segment.startSeconds]))
  const listening = (materialization?.listening?.transcript || []).map((segment, index) => {
    const number = Number(String(segment.segmentId).match(/\d+/gu)?.at(-1) ?? index + 1)
    return { where: `听力第 ${number} 段`, number, text: segment.text, seconds: secondsOf.get(segment.segmentId) }
  })
  const samples = []
  const texts = []
  for (const group of materialization?.groups || []) {
    if (group.writingTask) {
      const { taskType, officialModelAnswer: text } = group.writingTask
      if (text) samples.push({ where: taskType === 'application' ? '应用文范文' : '续写范文', taskType, text })
      continue
    }
    // 短文改错 prints its Chinese directions inside the group; they belong there.
    if (group.family === 'error-correction') continue
    const numbers = (group.questions || []).map((question) => question.canonicalNumber)
    const passage = blockLines(group.blocks).filter(Boolean).join('\n')
    if (passage) texts.push({ where: `第 ${numbers[0]}–${numbers.at(-1)} 题的短文`, text: passage })
    for (const option of group.optionBank || []) {
      if (option.text) texts.push({ where: `第 ${numbers[0]}–${numbers.at(-1)} 题选项 ${option.label}`, text: option.text })
    }
    for (const question of group.questions || []) {
      if (question.stem) texts.push({ where: `第 ${question.canonicalNumber} 题题干`, text: question.stem })
      for (const option of question.options || []) {
        if (option.text) texts.push({ where: `第 ${question.canonicalNumber} 题选项 ${option.label}`, text: option.text })
      }
    }
  }
  for (const question of materialization?.listening?.questions || []) {
    texts.push({ where: `听力第 ${question.canonicalNumber} 题题干`, text: question.stem ?? '' })
    for (const option of question.options || []) texts.push({ where: `听力第 ${question.canonicalNumber} 题选项 ${option.label}`, text: option.text ?? '' })
  }
  const issues = checkSplicedText({ listening, samples, texts }).map((finding) => ({
    key: issueKey({ ruleId: finding.ruleId, excerpt: `${finding.where}:${finding.excerpt}` }), ruleId: finding.ruleId, level: finding.level,
    message: `${finding.message}；对照原卷，${finding.ruleId.startsWith('X3.') ? '看是哪一处多了内容，' : ''}多出来的删掉；原卷就这样印的写明原因`, excerpt: finding.excerpt, products: [{ product: 'data' }] }))
  // Two spots in a very short text can share one excerpt.
  return [...new Map(issues.map((issue) => [issue.key, issue])).values()]
}

// O1 (BUB-607): proofreading wrote a neighbouring line over this one, so one line prints twice and
// another is lost. `overwritten` comes from lib-line-restore.mjs overwrittenLines.
// Two lines that changed places keep their words; the order is still wrong.
function overwrittenLineIssues(overwritten) {
  return overwritten.map((row) => {
    const ruleId = row.kind === 'swapped' ? 'O2.lines-swapped' : 'O1.line-overwritten'
    const what = row.kind === 'swapped' ? '这一行和旁边一行前后颠倒了' : '这一行写成了旁边一行的字，原来的字丢了'
    return { key: issueKey({ ruleId, excerpt: `${row.itemId}:${row.text}` }), ruleId, level: 'fail', excerpt: row.text,
      message: `第 ${row.page} 页${what}，OCR 在这里读到的是「${row.ocrText}」；对照原卷改回`, products: [{ product: 'data' }] }
  })
}

// S1/S2 (BUB-605): one paragraph the OCR cut in two. `lineWraps` are the breaks the page itself proves
// (detect-line-wrap-splits.mjs lineWrapWalkRows); the text rule adds a half that stops without a full
// stop before a lowercase one. Both block until joined or decided (BUB-679): S2 named every one of the 585
// breaks that had been checked against the page, and the library holds 7 other hits of it in 344 papers.
// Breaks the paper already joins are left out.
function paragraphSplitIssues(materialization, { paragraphJoins, lineWraps }) {
  const pair = (upper, lower) => `${upper}\u0000${lower}`
  const settled = new Set(paragraphJoins.flatMap((join) => join.fragments.slice(1)
    .map((fragment, index) => pair(join.fragments[index].blockId, fragment.blockId))))
  const issues = []
  const add = (blockIds, ruleId, excerpt, message) => {
    if (settled.has(pair(...blockIds))) return
    settled.add(pair(...blockIds))
    issues.push({ key: issueKey({ ruleId, excerpt: `${blockIds.join('+')}:${excerpt}` }), ruleId, level: 'fail', blockIds,
      message: `${message}；对原卷核过，是同一段就用 repair-from-walk 合段，不重打原文`, excerpt, products: [{ product: 'data' }] })
  }
  for (const row of lineWraps) add(row.detail.blockIds, row.ruleId, row.excerpt, '原卷版面上是同一段，被拆成了两段')
  for (const group of materialization?.groups || []) {
    const blocks = group.blocks || []
    for (let index = 0; index + 1 < blocks.length; index += 1) {
      const halves = blocks.slice(index, index + 2)
      if (halves.some((block) => block.kind !== 'paragraph' || !Array.isArray(block.content))) continue
      const texts = halves.map((block) => block.content.map((item) => item.kind === 'blank_ref' ? ' ____ ' : item.text ?? '').join(''))
      for (const finding of checkParagraphSplits(texts)) add(halves.map((block) => block.blockId), finding.ruleId, finding.excerpt, finding.message)
    }
  }
  return issues
}

// G1 (BUB-558): the notice promises printed givens the writing box lacks. Repair by adding the
// original paper's givens, never by guessing them; `writingGivens` is the overlay of parts the prompt settles (ADR-0032).
// G2 (BUB-615): a given line the original prints below the writing room sits on top, or several lines are one part.
function writingGivensIssues(materialization, writingGivens) {
  const issues = []
  for (const group of materialization?.groups || []) {
    if (group.family !== 'application-writing' || !group.writingTask) continue
    const texts = [group.writingTask.prompt, ...(group.blocks || []).filter((block) => Array.isArray(block.content))
      .map((block) => block.content.map((item) => item.text ?? '').join(''))]
    const review = writingGivens.find((entry) => entry.groupId === group.groupId)
    const givenRoles = [...(review?.placed ?? group.writingTask.givenSkeleton ?? []), ...(review?.givens ?? [])].map((part) => part.role)
    const places = placedGivens(group, review)
    // A line given back to the prompt is no longer the box's.
    for (const finding of checkGivenPlaces(places.filter(({ role }) => role !== 'prompt'))) {
      issues.push({ key: issueKey({ ruleId: finding.ruleId, excerpt: `${group.groupId}:${finding.excerpt}` }), ruleId: finding.ruleId, level: finding.level,
        message: `${finding.message}；按行的位置看应为：${finding.roles.join('、')}`, excerpt: finding.excerpt, products: [{ product: 'data' }] })
    }
    if (review?.placed) {
      issues.push({ key: issueKey({ ruleId: G2_RULE_ID, excerpt: `${group.groupId}:改位置` }), ruleId: G2_RULE_ID, level: 'info',
        message: '写作框里各行的角色按原页改过，和导入的原稿不同', excerpt: places.map((part) => `${part.role === 'prompt' ? '移回题目' : part.role}：${part.text}`).join(' / '), products: [{ product: 'data' }] })
    }
    if (review?.givens) {
      const text = review.givens.map((part) => `${part.text}${part.ownerRef ? `（Owner 定：${part.ownerRef}）` : '（按题干拟）'}`).join(' / ')
      issues.push({ key: issueKey({ ruleId: G1_RULE_ID, excerpt: `${group.groupId}:补上:${text}` }), ruleId: G1_RULE_ID, level: 'info',
        message: '写作框里的这几项是补上的，导入的原稿里没有', excerpt: text, products: [{ product: 'data' }] })
    }
    for (const finding of checkApplicationGivens({ texts, givenRoles })) {
      // The key names what is missing: a decision on the first sentence alone never covers a lost title.
      issues.push({ key: issueKey({ ruleId: finding.ruleId, excerpt: `${group.groupId}:缺${finding.missing}:${finding.excerpt}` }),
        ruleId: finding.ruleId, level: finding.level, message: finding.message, excerpt: finding.excerpt, products: [{ product: 'data' }] })
    }
  }
  return issues
}

// The box's fixed text with its source places, after the reviewed roles (`placed`) if any.
function placedGivens(group, review) {
  const skeleton = group.writingTask.givenSkeleton ?? []
  if (!skeleton.length) return []
  const blocks = resolveWritingGivenBlocks(group.blocks ?? [], group.writingTask, group.family, { allowMultipleApplicationNotices: true })
  const givens = skeleton.map((part, index) => ({ text: part.text, role: part.role,
    source: blocks?.length === skeleton.length ? blocks[index].source : null }))
  const lines = givenLines(givens)
  return review?.placed?.length === lines.length ? lines.map((line, index) => ({ ...line, role: review.placed[index].role })) : givens
}

// The import asks at the first point where the answer can still go in cheaply: once the text is final
// and before anything binds the Candidate digest (fast-import after-proofread). `resume`: the command for
// each way out, { blocks, givens, decision }. Returns the Stop text, or null when every promised part is in the box or decided.
export function writingGivensStop(materialization, { writingGivens = [], decisions = new Map(), paperDir, decisionsFile, resume }) {
  const open = writingGivensIssues(materialization, writingGivens).filter((issue) => issue.level === 'fail' && !decided(issue, decisions))
  if (!open.length) return null
  const command = `node scripts/import-pipeline/writing-prompt-givens.mjs ${paperDir}`
  // A block named in the Materialization changes its bytes, so spelling is bound again; the overlay only
  // changes what verify seals; a decision changes neither.
  const list = (issues) => issues.map((issue) => `应用文：${issue.message}\n  ${issue.excerpt}\n  key: ${issue.key}`).join('\n')
  const misplaced = open.filter((issue) => issue.ruleId === G2_RULE_ID)
  const missing = open.filter((issue) => issue.ruleId !== G2_RULE_ID)
  const places = `${list(misplaced)}
打开原页看写作框：横线上面的是题目 title、称呼 salutation、开头句 opening，横线下面的是结束语 closing、落款和日期 signature。
日记的日期可能本来就印在上面，照原页，不要一律往下挪。按印刷顺序每行写一项：
  node scripts/import-pipeline/writing-given-places.mjs ${paperDir} --roles "<每行的角色，逗号分隔>" --reason "<原页第几页、怎么印的>" --write
改完运行：${resume.givens}
原页就是现在这样的，在 ${decisionsFile} 用上面的 key 写 source-as-is 和理由，然后运行：${resume.decision}`
  if (!missing.length) return places
  return `${misplaced.length ? `${places}\n\n` : ''}${list(missing)}
「注意」说框里印了内容，写作框却没有。这不是原卷本来就空，按顺序处理：
1. 找原文：先看试题页、答案、答题卡，再找同一份卷的其他版本（手上这份 PDF 可能漏了这块）。文字在本卷 block 里的，
   用 ocr-proofread.mjs writing-givens 指定，然后运行 ${resume.blocks}；在别的版本里找到的，列给 Owner 看过，用
   ${command} --owner-part "role=<英文>" --owner-ref "<出处>" --reason "<依据>" --write
2. 找不到原文：书信、邮件按题干拟称呼和落款 ${command} --letter-to "<收信人>" --reason "<依据>" --write；
   题干写明题目的 ${command} --title "<题干里的题目>" --reason "<依据>" --write
3. 题干也定不下来的，不自己编，框留空，列给 Owner 定。Owner 给了文字就用第 1 步的 --owner-part（已补的项会保留，只加还缺的）。
仍缺的项（例如首句）在 ${decisionsFile} 用上面的 key 写 source-as-is，写明缺什么、查过哪些材料。卷面、PDF、答题卡都不印「未收录」之类的说明。
写过补字文件的，处理完运行：${resume.givens}
只记了 source-as-is 的，处理完运行：${resume.decision}`
}

export function withDataQa(report, materialization, options = {}) {
  const issues = dataQaIssues(materialization, options)
  return { ...report, rules: [...report.rules, ANSWER_KEY_RULES_VERSION, WRITING_GIVENS_RULES_VERSION, WORD_SPLIT_RULES_VERSION, SPLICED_TEXT_RULES_VERSION, DATA_TEXT_RULES_VERSION, LISTENING_ANALYSIS_RULES_VERSION], issues: [...issues, ...report.issues] }
}

// E1–E4 (BUB-689): essay text kept inside its label, one essay stored as two, a declared essay dropped,
// and the materialized essay left behind by a corrected declaration.
// `materialized` is the materialization as written: the references keep the OCR words, so spelling corrections must stay out.
function sourceEssayIssues(sourceReferences, materialized) {
  const official = new Map((materialized?.groups ?? []).map((group) => [group.groupId, group.writingTask?.officialModelAnswer]))
  return checkSourceEssays(sourceReferences, official).map((finding) => ({
    key: issueKey({ ruleId: finding.ruleId, excerpt: `${finding.groupId}:${finding.excerpt}` }), ruleId: finding.ruleId, level: finding.level,
    message: finding.ruleId === E4_RULE_ID ? `${finding.message}；从 materialize 重做，确认两边本来就该不同的记 source-as-is 写明依据`
      : finding.ruleId === E3_RULE_ID ? `${finding.message}；看 references 输出的 review 里为什么放弃，修好再重跑`
      : `${finding.message}；对原页，在 source-reference-roles.json 那一条里写 labelText（只抄标签）或 continuesSample，再从 materialize 重做；原卷就是这样印的，记 source-as-is 写明依据`,
    excerpt: finding.excerpt, products: [{ product: 'data' }] }))
}

// What to do about one listening edge finding, written into the Stop message.
function listeningEdgeRemedy(ruleId) {
  const move = ruleId.startsWith('L1.') ? '把起点往后挪到首词前的安静段（v9 切点规则会自动落在 -50 dB 静音里）'
    : ruleId.startsWith('L2.') ? '把起点往前挪到首词之前的安静段'
      : ruleId === 'L3.sound-after-last-word' ? '把终点往前挪到末词之后的安静段'
        : '把终点往后挪到末词之后的安静段'
  return `处理：${move}。新卷重跑 after-proofread 的听力分段再 finish；已发布旧卷返修用 listening-redo 重切`
    + '（旧卷带提示音残留被拦是预期，听力重切上线后会自动过）。录音里确实没有可切的安静段才表态 source-as-is 并写明原因'
}

// Listening edge rules (L1–L3) on the import's final cuts, read from the finish-time cache
// (lib-listening-edge-gate.mjs). No subject = no reviewed listening = nothing to check.
// A missing, stale or failed result blocks: the gate never passes because the check did not run.
export function withListeningQa(report, subject, result) {
  if (!subject) return report
  const issue = (ruleId, level, message, excerpt, detail = null) => ({
    key: issueKey({ ruleId, excerpt }), ruleId, level, message, excerpt, detail, products: [{ product: 'listening' }] })
  let issues
  if (!result || result.key !== subject.key) {
    issues = [issue('L0.listening-edges-stale', 'fail', '听力切点、录音或原文稿在上次核对后变了（或从未核对）：重跑 finish（仅听力返修则重跑 listening-redo）重新核对开头结尾', 'listening')]
  } else if (result.error) {
    issues = [issue('L0.listening-edges-failed', 'fail', `听力开头结尾核对没跑成（${result.error}）：修好识别环境后重跑 finish`, 'listening')]
  } else {
    issues = result.findings.map((finding) => {
      const numbers = finding.questionNumbers.join('、')
      const where = `第 ${numbers} 题录音（${finding.segmentId}，${finding.startSeconds}–${finding.endSeconds} 秒）`
      return issue(finding.ruleId, finding.level, `${finding.message}。${finding.playedFrom ? `识别把首词拉长盖住了它，切点不能再往后挪；播放时会自动从 ${finding.playedFrom} 秒起，不用改，发布后完工单会核对` : listeningEdgeRemedy(finding.ruleId)}`,
        `${where}`, finding.detail)
    })
  }
  return { ...report, rules: [...report.rules, LISTENING_EDGE_RULES_VERSION], issues: [...report.issues, ...issues] }
}

// Whether the listening transcript was checked against the recording (BUB-687). Not decidable with
// source-as-is: a spot is settled by correcting the transcript or by a reason in the check itself.
export function withRecordingCheckQa(report, issues) {
  return { ...report, issues: [...report.issues, ...issues.map(({ code, segmentId, message }) => ({
    key: issueKey({ ruleId: 'L0.recording-check', excerpt: `${code}:${segmentId}:${message}` }), ruleId: 'L0.recording-check', level: 'fail',
    message: '听力原文要以录音为准。原因写在 fast/recording-check-reasons.json，或改原文，再重跑 finish（仅听力返修重跑 listening-redo）', excerpt: message, products: [{ product: 'listening' }] }))] }
}

// A segment without a playback range shows no play button beside its questions; 24 went online that way before
// anyone looked (BUB-682). Not decidable with source-as-is: it gets a clip, or a reason the done sheet repeats.
export function withPlaybackQa(report, { unplayable = [], reasons = [] }) {
  // The done sheet reads the question numbers, so a reason that names others would only fail after publishing.
  const explained = ({ segmentId, questionNumbers }) => reasons.some(item => item.segmentId === segmentId && item.reason?.trim()
    && questionNumbers.every(number => item.questionNumbers?.includes(number)))
  return { ...report, issues: [...report.issues, ...unplayable.filter(segment => !explained(segment)).map(({ segmentId, questionNumbers }) => ({
    key: issueKey({ ruleId: 'L0.no-playback', excerpt: segmentId }), ruleId: 'L0.no-playback', level: 'fail',
    message: `第 ${questionNumbers.join('、')} 题这一段没有播放范围，网页上放不出单段录音。用更大的识别模型重听这一段，把两遍的起止补上再重跑 finish；`
      + `补不出的，在 fast/done-decisions.json 的 noPlayback 里写 { "segmentId", "questionNumbers", "reason" }，完工单会照样写出来`,
    excerpt: segmentId, products: [{ product: 'listening' }] }))] }
}

export const withListeningChecks = (report, { subject, edges, recording, playback = {} }) => withPlaybackQa(withRecordingCheckQa(withListeningQa(report, subject, edges), recording), playback)

export function readPaperQaDecisions(file) {
  if (!existsSync(file)) return new Map()
  const value = JSON.parse(readFileSync(file, 'utf8'))
  const entries = Array.isArray(value?.decisions) ? value.decisions : null
  if (!entries) throw new Error(`${path.basename(file)} 须为 { "decisions": [...] }`)
  const decisions = new Map()
  for (const entry of entries) {
    if (typeof entry?.key !== 'string' || !DECISIONS.has(entry.decision) || !String(entry.reason ?? '').trim()) {
      throw new Error(`${path.basename(file)} 每条须有 key、decision（source-as-is 或 code-issue）和中文 reason`)
    }
    decisions.set(entry.key, entry)
  }
  return decisions
}

// The failures still open: neither gone from the current products nor decided with a reason.
// A decision names one issue by its key, or a whole rule as "rule:<ruleId>" (e.g. every section
// heading of a product rendered by code that is not yet fixed).
// "The check did not run" (L0.*) is never decidable: only a re-run finish clears it.
export const isDecided = (issue, decisions) => decided(issue, decisions)
const decided = (issue, decisions) => !issue.ruleId.startsWith('L0.')
  && [issue.key, issue.oldKey, `rule:${issue.ruleId}`, `rule:${WORD_SPLIT_OLD_IDS[issue.ruleId]}`].some((key) => decisions.has(key))

// Registered site-wide code issues (paper-qa-code-issues.json): reported, never asked of a paper.
const CODE_ISSUES_FILE = path.resolve(import.meta.dirname, 'paper-qa-code-issues.json')
export function readCodeIssues(file = CODE_ISSUES_FILE) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).codeIssues : []
}
// pdftotext reads a blank's underline as a space before the mark after it (「36 .」); the page
// shows none, and the web walk checks the same Canonical data, so a real space is caught there.
const PDF_BLANK_NUMBER_ARTIFACT = { ruleId: 'T3.space-before-punctuation', reason: 'PDF 抽文字把空位下划线读成空格（「36 .」），页面上没有；真空格由网页走查查' }
export function codeIssueOf(issue, codeIssues = readCodeIssues()) {
  if (issue.ruleId === 'T3.space-before-punctuation' && issue.products?.length
    && issue.products.every((entry) => !['data', 'listening'].includes(entry.product)) && blankNumberSpacedExcerpt(issue.excerpt)) {
    return PDF_BLANK_NUMBER_ARTIFACT
  }
  return codeIssues.find((entry) => entry.ruleId === issue.ruleId
    && (!entry.products || issue.products.every(({ product }) => entry.products.includes(product)))) ?? null
}

export function openPaperQaFailures(report, decisions, codeIssues = readCodeIssues()) {
  return report.issues.filter((issue) => issue.level === 'fail' && !decided(issue, decisions) && !codeIssueOf(issue, codeIssues))
}

export function writePaperQaReport(file, report) {
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`)
}

export function summarizePaperQa(report, decisions, codeIssues = readCodeIssues()) {
  const open = openPaperQaFailures(report, decisions, codeIssues)
  const site = report.issues.filter((issue) => issue.level === 'fail' && codeIssueOf(issue, codeIssues))
  const candidates = report.issues.filter((issue) => issue.level === 'candidate')
  const recorded = report.issues.filter((issue) => issue.level === 'info')
  const where = (issue) => issue.products.map((entry) => entry.product === 'data' ? '题目数据' : entry.product === 'listening' ? '听力' : entry.page ? `${entry.product} 第${entry.page}页` : entry.product).join('、')
  // Grouped by rule: the same kind of problem is one batch of repairs (合格标准「同类问题一次批量返修」).
  const grouped = (issues) => {
    const byRule = new Map()
    for (const issue of issues) byRule.set(issue.ruleId, [...(byRule.get(issue.ruleId) || []), issue])
    return [...byRule.entries()].flatMap(([ruleId, list]) => [
      `- ${ruleId} ×${list.length}：${list[0].message}`,
      ...list.slice(0, 3).map((issue) => `    [${issue.key}]「${String(issue.excerpt ?? '').slice(0, 50)}」（${where(issue)}）`),
      ...(list.length > 3 ? [`    …另 ${list.length - 3} 处，见 paper-qa.json`] : []),
    ])
  }
  const decidedCount = report.issues.filter((issue) => issue.level === 'fail').length - open.length - site.length
  return { open, candidates, siteWide: site, text: [
    `排版自检：须处理 ${open.length} 处，已表态 ${decidedCount} 处，全站代码问题 ${site.length} 处（已登记，不拦），候选 ${candidates.length} 处`
      + (report.skipped?.length ? `；跳过（缺文件或不是 PDF）：${report.skipped.join('、')}` : ''),
    ...grouped(open), ...(candidates.length ? ['候选（不拦送审，请逐条看）：', ...grouped(candidates)] : []),
    ...(recorded.length ? ['已记录（不拦送审、不用表态）：', ...grouped(recorded)] : []),
    ...(site.length ? [`全站代码问题（渲染代码统一修，不拦送审、不用表态）：${[...new Set(site.map((issue) => issue.ruleId))].join('、')}`] : []),
  ].join('\n') }
}
