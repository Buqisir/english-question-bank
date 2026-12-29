#!/usr/bin/env node
// Walk → repair (spec docs/cuts/remote-repair, Owner 2026-12-10「走查和返修接通」).
//   node scripts/import-pipeline/repair-from-walk.mjs <paperId> <walk-findings.json> --round <1|2>
// Takes the findings a walk routed to repair, changes the walked revision (which must still be the
// latest Candidate), uploads a new Candidate and soft-publishes it to staff. It never touches public
// publication or answers outside the Owner-approved rules. The same input reruns to the same result.
// The last stdout line is the result JSON the walk loop reads.
import { execFileSync, spawnSync } from 'node:child_process'
import { deepStrictEqual } from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { finalizeContentSubject, finalizeInventory, finalizeProjection } from '../../server/import-review/finalizeComputation.mjs'
import { validateAgentOcrCorrectionReceipt } from '../../server/import-review/importReviewStore.mjs'
import { buildNck1SealedReviewProjection, loadNck1ReviewSource, sourceEssays } from '../../server/import-review/revisionProjection.mjs'
import { RETAINED_LISTENING_NAVIGATION, listeningReviewSubject, validateListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { SOURCE_REFERENCES_FILE, parseSourceReferencesBytes, sourceReferenceFigures } from '../../server/paper-import/sourceReferences.mjs'
import { isDetachedSourceReferenceRaster, sourceReferenceFigurePath } from '../../server/paper-import/sourceReferenceImages.mjs'
import { ANSWER_CORRECTIONS_FILE, validateAnswerCorrections } from '../../server/paper-import/answerCorrections.mjs'
import { applySpellingReview, coverSignGaps } from '../../server/paper-import/spellingReview.mjs'
import { PAPER_PAGINATION_PLAN_FILE_NAME } from '../../server/paper-import/paginationPlan.mjs'
import { LISTENING_STAGED_ANALYSIS_FILE_NAME, mergeListeningSentenceAnalysis, sentencesFollowAlignment } from '../../server/paper-import-ai/analyzeListening.mjs'
import { alignReviewedListeningSentences } from './listening-sentence-align.mjs'
import { digestJson, sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { isAdjacentCjkText } from '../../shared/paper-canonical/crossPageParagraphJoin.mjs'
import { IN_IMAGE_OPTION_LABELS_VERSION_V2 } from '../../shared/paper-canonical/inImageOptionLabels.mjs'
import { prepareSealedCandidate, pushPreparedCandidate } from './lecture-redo.mjs'
import { PARAGRAPH_JOIN_REVIEW_FILE, effectiveParagraphJoins, isTightBreak, needsJoinSpace, readsMaterialJoins, verifyParagraphJoinReview } from '../../server/paper-import/paragraphJoinReview.mjs'
import { buildNck1AnalysisGroup, nck1AnalysisParagraphText } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { LISTENING_REVIEW_FILE, LISTENING_RULES, repairListeningCuts } from './lib-listening-repair.mjs'
import { freezeWithReplan, lastJson } from './lib-freeze-replan.mjs'
import { oldWording } from './lib-listening-old-wording.mjs'
import { assertTranslationsKept, connectedSpeechToRelabel, listeningOptionTexts } from './lib-listening-text-edits.mjs'
import { ownerHeardSegments, recutBesideHeard } from './lib-listening-owner-heard.mjs'
import { LOST_READING_RULE, restoreLostReadings, timeRestoredSentences, writeRestored } from './lib-listening-lost-reading.mjs'
import { NEW_CLIP_RULE, placeNewClips, validateNewClips } from './lib-listening-new-clip.mjs'
import { STRUCTURE_RULES, blockItem, chainJoinPairs, effectiveText, joinMainLine, joinSeparator, mergeParagraphSummaries, verifyApprovedJoin, verifyParagraphJoin, verifyParagraphNotSplit } from './lib-structure-repair.mjs'
import { detect } from './detect-line-wrap-splits.mjs'
import {
  REVIEWED_EDIT_RULE, SPELLING_RULES, TEXT_REPAIR_RULES, optionPunctuationEdits, reviewedTextEdits, spellingEdit, planReviewTextEdits, rebindDigests,
  syncListeningText, lectureMentions, listeningEditMoved,
} from './lib-text-repair.mjs'
import { normalizeContinuationText } from '../../shared/writing/continuationAnalysisV3.mjs'
import { loadSpellingSourceEmphasis } from './spelling-source-emphasis.mjs'
import { carryLectureQuotes, carryOptionText, carryStemText, filledIn, settleLectures, standsIn, withOptionText } from './lib-lecture-quotes.mjs'
import { NCK1_OCR_CONFIRMATION_FILE_NAME, NCK1_OCR_EVIDENCE_FILE_NAME } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { analysisPdfRetired } from './lib-fast-products.mjs'
import { carryAbsenceReview } from './lib-absence-review.mjs'
import { LINE_RESTORE_RULE, planLineRestore } from './lib-line-restore.mjs'
import { MISPLACED_ESSAY_RULE, planMisplacedEssay } from './lib-misplaced-essay.mjs'
import { RECAPTURE_ESSAYS_RULE, planRecapture, recaptureInput } from './lib-recapture-essays.mjs'
import { STRAY_TEXT_RULE, planStrayText } from './lib-stray-text.mjs'
import { MISPLACED_LINE_RULE, planMisplacedLine, verifySameRowSplit } from './lib-line-order.mjs'
import { SPLICED_TEXT_RULE, cutAsCorrection, planSplicedCut } from './lib-spliced-text.mjs'
import { TRANSCRIPT_TAIL_RULE, planTranscriptTail } from './lib-transcript-tail.mjs'
import { CLEAN_PICTURE_RULE, planCleanPicture } from './lib-clean-picture.mjs'
import { FIGURE_BLOCK_RULE, planFigureBlock } from './lib-figure-block.mjs'
import { STRAY_UNDERLINE_RULE, planStrayUnderline } from './lib-stray-underline.mjs'
import { BLOCK_POINTER, TABLE_IMAGE_RULE, bindTables, planTableImages } from './lib-table-image.mjs'
import { TEXT_TABLE_RULE, planTextTables } from './lib-text-table.mjs'
import { readUploadReceipt, writeUploadReceipt } from './lib-review-upload.mjs'
import { requireSimilarDependency } from '../similar/after-publish.mjs'
import { replaySearchMetadata, SEARCH_METADATA_FILE } from './lib-search-metadata-replay.mjs'
import { REVIEWED_NOTE_RULE, applyReviewedNotes } from './lib-reviewed-note.mjs'
import { applyGrammarLabels, GRAMMAR_LABEL_RULE, MISSING_METADATA_RULE } from './lib-grammar-label.mjs'
import { MATERIALIZATION_FILE, mergeAnswerCorrections, nameReferencesProducer, pdfPages, planLectureSync, removesSpaceOnly, softPublish, unspokenIn, unversionedReferences } from './repair.mjs'
import { planWritingPromptGivens } from './writing-prompt-givens.mjs'
import { G1_RULE_ID } from '../../shared/paper-qa/writingGivens.mjs'
import { HEADING_ROLE_RULE, planHeadingRole, withoutSummary } from './lib-heading-role.mjs'
import { G2_RULE_ID } from '../../shared/paper-qa/writingGivenRoles.mjs'
import { planWritingGivenPlaces } from './writing-given-places.mjs'
import { WRITING_GIVENS_REVIEW_FILE } from '../../server/paper-import/writingGivensReview.mjs'
import { LISTENING_INSTRUCTION_CORRECTION_FILE } from '../../server/paper-import/listeningInstructionCorrection.mjs'
import { openMessage, refreshRecordingCheck } from './listening-recording-check.mjs'
import { LISTENING_RECORDING_CHECK_FILE } from '../../server/paper-import/listeningRecordingCheckFile.mjs'
import { buildLocalReviewProjection, hydratedEvidenceBase, importLocalReviewCandidate, prepareReviewPush } from './review.mjs'

export const WALK_FINDINGS_VERSION = 'walk-findings-v1'
const REVIEW_FILE = 'spelling-review-v1.json'
const SUMMARIES_FILE = 'paragraph-summaries-v1.json'
const EVIDENCE_FILE = `materialization/${NCK1_OCR_EVIDENCE_FILE_NAME}`
const CONFIRMATION_FILE = `materialization/${NCK1_OCR_CONFIRMATION_FILE_NAME}`
const MEDIA_DIRECTORY = 'materialization/media'
const OCR_REPORT_FILE = 'agent-ocr-correction-report-v2.json'
// Passage text runs; stems and options are not passage paragraphs.
const QUESTION_TARGET = /^\/groups\/\d+\/(?:questions\/(\d+)\/(?:stem|options\/(\d+)\/text)|optionBank\/(\d+)\/text)$/u
const PROMPT_TARGET = /^\/groups\/\d+\/questions\/(\d+)\/prompt$/u
const TRANSCRIPT_TARGET = /^\/listening\/transcript\/(\d+)\/text$/u
const LISTENING_EVIDENCE = /^listening-review-evidence\//u
const PASSAGE_TARGET = /^\/groups\/\d+(\/blocks\/\d+(?:\/rows\/\d+\/cells\/\d+|\/columns\/\d+\/blocks\/\d+)*)\/content\/(\d+)\/text$/u
// Owner 2026-12-09: grammar-fill answers capitalized mid-sentence may be lowercased.
export const APPROVED_ANSWER_RULES = new Map([['A1.grammar-answer-capitalized-mid-sentence', '2026-12-09T15:16:00Z']])
// One answer the Owner agreed to by card: a space printed inside a word goes, nothing else (BUB-635).
export const REVIEWED_ANSWER_SPACE_RULE = 'A2.reviewed-answer-space'
const NOT_YET = {
  'T2.hyphen-joined-dash': '是破折号还是并列省略缺空格要看句意：对照原卷后用 X1 写明改法（rain – your / nano- and）',
  'T2.hyphen-joined-dash-suspect': '疑似破折号或多余连字符：对照原卷和句意后用 X1 写明改法，合法复合词不改',
  'T3.space-after-hyphen': '复合词去空格还是改成破折号要看句意：对照原卷后用 X1 写明改法',
  L: '这条听力规则还没有确定的自动修法',
  G1: '写作框缺的给定内容要照原卷（含答题卡）补；题干写明的题目、收信人和 Owner 给的文字能补（detail.promptTitle / letterTo / ownerParts + ownerRef）',
  W12: '对照原页后用 S9.heading-role 写明是篇名还是小标题',
  S: '结构类问题，这一版返修命令还不做',
  // A placeholder group gist means the paper has no lecture; lecture-redo writes one (cloud skill §5.3).
  D1: '题组没有讲评，大意才是占位；按云端导题第 5 节第 3 步用 lecture-redo 补讲评',
}
const normalize = text => String(text ?? '').replace(/\s+/gu, '')
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const jsonText = value => `${JSON.stringify(value, null, 2)}\n`
const isAnalysis = name => /^analysis-[a-z-]+\.json$/u.test(name)
// Files whose content is the sealed source or this repair's own declaration; never rebound.
const NOT_REBOUND = /^(?:materialization|signals|source|products)\/|^analysis-[a-z-]+\.json$|^spelling-review-v1\.json$|^answer-corrections\.json$|^config\.json$|^universal-source-manifest\.json$/u

function fail(message) {
  throw Object.assign(new Error(`返修停下：${message}`), { code: 'REPAIR_STOPPED' })
}

// --- classification --------------------------------------------------------------------------

export function classifyFindings(report) {
  const text = []
  const options = []
  const answers = []
  const skipped = []
  const owner = []
  const structure = []
  const listening = []
  const spelling = []
  const promptGivens = []
  const lines = []
  const images = []
  const pictures = []
  const figures = []
  const underlines = []
  const tails = []
  const strays = []
  const spliced = []
  const essays = []
  const labels = []
  const notes = []
  const lostReadings = []
  const newClips = []
  const headings = []
  const textTables = []
  for (const finding of report.findings.filter(item => item.route === 'repair')) {
    const { ruleId } = finding
    if (TEXT_REPAIR_RULES.has(ruleId)) text.push(finding)
    else if (SPELLING_RULES.has(ruleId) || ruleId === REVIEWED_EDIT_RULE) spelling.push(finding)
    else if (STRUCTURE_RULES.has(ruleId)) structure.push(finding)
    else if (ruleId === HEADING_ROLE_RULE) headings.push(finding)
    else if (ruleId === LINE_RESTORE_RULE || ruleId === MISPLACED_LINE_RULE) lines.push(finding)
    else if (ruleId === TRANSCRIPT_TAIL_RULE) tails.push(finding)
    else if (ruleId === STRAY_TEXT_RULE) strays.push(finding)
    else if (ruleId === SPLICED_TEXT_RULE) spliced.push(finding)
    else if (ruleId === MISPLACED_ESSAY_RULE || ruleId === RECAPTURE_ESSAYS_RULE) essays.push(finding)
    else if (ruleId === TABLE_IMAGE_RULE) images.push(finding)
    else if (ruleId === TEXT_TABLE_RULE) textTables.push(finding)
    else if (ruleId === CLEAN_PICTURE_RULE) pictures.push(finding)
    else if (ruleId === FIGURE_BLOCK_RULE) figures.push(finding)
    else if (ruleId === STRAY_UNDERLINE_RULE) underlines.push(finding)
    else if (ruleId === REVIEWED_NOTE_RULE) notes.push(finding)
    else if (ruleId === GRAMMAR_LABEL_RULE || ruleId === MISSING_METADATA_RULE) labels.push(finding)
    else if (LISTENING_RULES.test(ruleId)) listening.push(finding)
    else if (ruleId === LOST_READING_RULE) lostReadings.push(finding)
    else if (ruleId === NEW_CLIP_RULE) newClips.push(finding)
    else if (ruleId === G1_RULE_ID && (finding.detail?.promptTitle || finding.detail?.letterTo || finding.detail?.ownerParts)) promptGivens.push(finding)
    else if (ruleId === G2_RULE_ID) promptGivens.push(finding)
    else if (ruleId.startsWith('W4.') && (findingQuestionNo(finding) !== null || findingQuestionId(finding))) options.push(finding)
    else if ((APPROVED_ANSWER_RULES.has(ruleId) || ruleId === REVIEWED_ANSWER_SPACE_RULE) && Number.isInteger(finding.detail?.questionNo)) answers.push(finding)
    else if (ruleId.startsWith('A')) owner.push({ key: finding.key, reason: '改答案的规则未经 Owner 准许自动改' })
    else {
      const reason = NOT_YET[ruleId] ?? NOT_YET[ruleId.split('.')[0]] ?? NOT_YET[ruleId[0]] ?? '这条规则还没有确定的自动修法'
      skipped.push({ key: finding.key, reason })
    }
  }
  return { text, options, answers, structure, listening, spelling, promptGivens, lines, tails, spliced, strays, essays, images, pictures, figures, underlines, labels, notes, lostReadings, newClips, headings, textTables, skipped, owner }
}

// The walk reads the printed number from the page, so it may come as a string ("3").
export function findingQuestionNo(finding) {
  const q = finding.detail?.q
  if (Number.isInteger(q)) return q
  return typeof q === 'string' && /^\d+$/.test(q.trim()) ? Number(q.trim()) : null
}

function findingQuestionId(finding) {
  const id = finding.detail?.questionId
  return typeof id === 'string' && id ? id : null
}

// The options pointer of a question. The walk sends the page's question id when it has one;
// an id the materialization does not know falls back to the printed number.
export function optionsPointer(materialization, questionNo, questionId = null) {
  const pointers = []
  for (const [groupIndex, group] of (materialization.groups ?? []).entries()) {
    for (const [index, question] of (group.questions ?? []).entries()) {
      pointers.push({ ids: [question.questionId], number: question.canonicalNumber, pointer: `/groups/${groupIndex}/questions/${index}/options/` })
    }
  }
  for (const [index, question] of (materialization.listening?.questions ?? []).entries()) {
    pointers.push({ ids: [question.questionId, `question:listening:${question.canonicalNumber}`], number: question.canonicalNumber, pointer: `/listening/questions/${index}/options/` })
  }
  const byId = questionId && pointers.find(item => item.ids.includes(questionId))
  if (byId) return byId.pointer
  return Number.isInteger(questionNo) ? pointers.find(item => item.number === questionNo)?.pointer ?? null : null
}

// A text finding is fixed when one of the new edits sits inside its excerpt.
export function textFindingFixed(finding, changes) {
  const excerpt = normalize(finding.excerpt)
  if (!excerpt) return false
  return changes.some(change => change.edits.some(edit => {
    const near = normalize(change.oldText.slice(Math.max(0, edit.start - 4), edit.start + edit.before.length + 4))
    // 「$ 60.」 is too short to be looked for inside a longer excerpt: the excerpt is that option and nothing else.
    return near.length >= 6 ? excerpt.includes(near) : near === normalize(change.oldText) && excerpt.replace(/^[A-G][.．]/u, '') === near
  }))
}

// --- projection helpers ------------------------------------------------------------------------

const confirmationOf = bundle => (existsSync(path.join(bundle, CONFIRMATION_FILE)) ? readJson(path.join(bundle, CONFIRMATION_FILE)) : null)

// The words the lectures quote, as the sealed canonical paper shows them, group by group in the order of the
// materialization. They change with every edit (carryTextEdit), so the next edit reads the text before it.
// The paper keeps the halves of a joined paragraph; `joins` are the ones the lectures may already read as one.
function lectureTexts(directory, documents, reviewJoins) {
  const projection = unversionedReferences(directory)
    ? buildNck1SealedReviewProjection(directory, hydratedEvidenceBase(directory).revision, { requireAnalyses: true })
    : buildLocalReviewProjection(directory, { requireAnalyses: true })
  const joins = [
    ...(readsMaterialJoins(projection.materialization, confirmationOf(directory)) ? projection.materialization.paragraphJoins ?? [] : []).map(join => ({ ...join, space: (left, right) => (!join.joiner || needsJoinSpace(left, right) && !isAdjacentCjkText(left, right) ? join.separator : '') })),
    ...reviewJoins.map(join => ({ ...join, space: (left, right, index) => (needsJoinSpace(left, right, { hyphen: join.noSpaceBefore?.includes(index) ?? false }) ? ' ' : '') })),
  ]
  return projection.materialization.groups.map((source, order) => {
    const { groupId, writingTask } = source
    if (writingTask) {
      // A continuation lecture is checked against the task's own material, not against the printed blocks.
      return { groupId, writing: writingTask.taskType === 'continuation'
        ? { material: [...writingTask.material ?? []], starter: [...writingTask.starters ?? []], instruction: [writingTask.prompt ?? ''] } : null }
    }
    const lectures = Object.keys(documents).filter(name => documents[name].groups?.[groupId])
    if (!lectures.length) return { groupId }
    const group = buildNck1AnalysisGroup(projection.paperAsset, source, order, projection.materialization.media)
    return { groupId, lectures, source: structuredClone(source), questions: group, joins: joins.filter(join => join.groupId === groupId), paragraphs: group.paragraphs.map(({ id, text }) => ({ paragraphId: id, text })) }
  })
}

const optionTextsOf = ({ questions, optionBank }) => (optionBank.length ? optionBank.map(({ text }) => text) : questions.flatMap(question => Object.values(question.options ?? {}))).filter(Boolean)
// A whole id, bare or inside a [[…]] mark: `block:1` is not `block:11`.
const mentions = (document, id) => { const text = JSON.stringify(document); return text.includes(JSON.stringify(id)) || text.includes(`[[${id}]]`) || text.includes(`[[${id}|`) }
const CONTINUATION_TARGET = /^\/groups\/\d+\/writingTask\/(?:(material|starter)s?\/(\d+)|prompt)$/u

// The lectures an edit can reach: those of its group, or of the listening part.
function lecturesOfEdit(texts, documents, { jsonPointer }) {
  const group = texts[/^\/groups\/(\d+)\//u.exec(jsonPointer)?.[1]]
  if (group?.lectures) return group.lectures
  if (jsonPointer.startsWith('/listening/')) return ['analysis-listening.json'].filter(name => documents[name])
  return Object.keys(documents).filter(name => !group || (group.writing ? documents[name].taskType === 'continuation' : documents[name].applicationAnalysis))
}

/** Carries all edits of one repair, step by step, and judges the finished lectures. */
export function carryEdits(texts, documents, changes) {
  const originals = structuredClone(documents)
  const found = { unresolved: [], review: [] }
  const add = ({ unresolved, review }) => { found.unresolved.push(...unresolved); found.review.push(...review) }
  for (const { jsonPointer, steps } of changes) {
    for (let step = 1; step < steps.length; step++) add(carryTextEdit(texts, documents, { jsonPointer, oldText: steps[step - 1], newText: steps[step] }))
  }
  const touched = new Set(changes.map(({ jsonPointer }) => Number(/^\/groups\/(\d+)\//u.exec(jsonPointer)?.[1])))
  for (const [index, group] of texts.entries()) {
    if (!touched.has(index) || !group.paragraphs) continue
    const layouts = [joinedParagraphs(group.paragraphs, group.joins), group.paragraphs]
    for (const name of group.lectures) {
      add(settleLectures({ [name]: documents[name] }, originals, { layouts: layoutOf(documents[name], group.joins) === 'joined' ? layouts.toReversed() : layouts, questions: group.questions }))
    }
  }
  return found
}

/** Notes that still hold a corrected word, in the lectures the edits can reach. A transcript has its own rule (oldWording). */
export function mentionsLeft(texts, documents, changes) {
  return changes.filter(({ jsonPointer }) => !TRANSCRIPT_TARGET.test(jsonPointer)).flatMap(change => lecturesOfEdit(texts, documents, change).flatMap(name => (
    lectureMentions({ [name]: documents[name] }, [change], stillPrinted(texts[/^\/groups\/(\d+)\//u.exec(change.jsonPointer)?.[1]], documents[name])))))
}

// Whether a text of the lecture stands word for word in what the lecture quotes, as it reads after the edits.
export function stillPrinted(group, document) {
  const flat = text => normalizeContinuationText(text)
  const paragraphs = group?.paragraphs ? [...group.paragraphs, ...joinedParagraphs(group.paragraphs, group.joins)].map(({ text }) => text) : []
  const printed = [...paragraphs, ...paragraphs.map(text => filledIn(text, group.questions)).filter(Boolean),
    ...group?.paragraphs ? [...group.questions.questions.map(({ stem }) => stem), ...optionTextsOf(group.questions)] : [],
    ...Object.values(group?.writing ?? {}).flat(), ...Object.values(document.materials ?? {}).map(({ transcript }) => transcript)].filter(Boolean).map(flat)
  return value => value.split(/\s+\/\s+/u).every(part => printed.some(text => standsIn(text, flat(part))))
}

// The passage as a lecture reads it: a joined paragraph is one, under the id of its first half. Lectures
// written before the join may still point into the halves; the submission check accepts both.
export function joinedParagraphs(paragraphs, joins = []) {
  const halves = new Map(paragraphs.map(entry => [entry.paragraphId, entry.text]))
  const joined = new Map(halves)
  for (const { fragments, space } of joins) {
    const [first, ...rest] = fragments.map(({ blockId }) => blockId)
    if (![first, ...rest].every(id => halves.has(id))) continue
    joined.set(first, rest.reduce((text, id, index) => `${text}${space(text, halves.get(id), index + 1)}${halves.get(id)}`, halves.get(first)))
    for (const id of rest) joined.delete(id)
  }
  return [...joined].map(([paragraphId, text]) => ({ paragraphId, text }))
}

// A lecture written before a join reads its halves.
const layoutOf = (document, joins = []) => (joins.some(join => join.fragments.slice(1).some(({ blockId }) => mentions(document, blockId))) ? 'halves' : 'joined')

// An option or a stem is found by its question and letter, never by its words.
function carryQuestionEdit(group, documents, [, questionIndex, optionIndex, bankIndex], { oldText, newText }) {
  const found = { unresolved: [], review: [] }
  const question = questionIndex === undefined ? null : group.source.questions[questionIndex]
  const stem = question && optionIndex === undefined
  const label = stem ? null : (question ? question.options[optionIndex] : group.source.optionBank[bankIndex]).label
  const change = { questionId: question?.questionId ?? null, label, oldText, newText }
  const layouts = { halves: group.paragraphs, joined: joinedParagraphs(group.paragraphs, group.joins) }
  for (const name of group.lectures) {
    const lecture = { [name]: documents[name] }
    const carried = stem ? carryStemText(lecture, change)
      : carryOptionText(lecture, change, { paragraphs: layouts[layoutOf(documents[name], group.joins)], questions: group.questions })
    found.unresolved.push(...carried.unresolved)
    found.review.push(...carried.review)
  }
  group.questions = stem
    ? { ...group.questions, questions: group.questions.questions.map(entry => (entry.id === change.questionId ? { ...entry, stem: entry.stem?.replace(oldText, () => newText) } : entry)) }
    : withOptionText(group.questions, change)
  return found
}

// A paragraph or table cell of the paper by its place: { id, content }.
function blockAt(source, place) {
  const block = source?.blocks && place.split('/').slice(1).reduce((value, key) => value?.[key], source)
  return block?.content ? { id: block.cellId ?? block.blockId, content: block.content } : null
}

// The paragraph (or table cell) a run belongs to, found by its place in the paper: the same words may stand in
// other cells. Null when the paper's structure is not at hand or reads otherwise.
function runChange(group, [, place, index], { oldText, newText }) {
  const block = blockAt(group.source, place)
  const paragraph = block && group.paragraphs.find(({ paragraphId }) => paragraphId === block.id)
  if (!paragraph || block.content[index]?.text !== oldText) return null
  let at = 0
  for (const inline of block.content.slice(0, index).filter(({ kind }) => kind === 'text')) {
    const from = paragraph.text.indexOf(inline.text, at)
    if (from < 0) return null
    at = from + inline.text.length
  }
  at = paragraph.text.indexOf(oldText, at)
  if (at < 0) return null
  block.content[index] = { ...block.content[index], text: newText }
  return { paragraphId: paragraph.paragraphId, oldText: paragraph.text, newText: paragraph.text.slice(0, at) + newText + paragraph.text.slice(at + oldText.length) }
}

// Carries one edited run of a passage, a question or a continuation task into the lectures that quote it.
export function carryTextEdit(texts, documents, { jsonPointer, oldText, newText }) {
  const group = texts[Number(/^\/groups\/(\d+)\//u.exec(jsonPointer)?.[1])]
  const writing = group?.writing && CONTINUATION_TARGET.exec(jsonPointer)
  if (writing) {
    const kind = writing[1] ?? 'instruction'
    const index = Number(writing[2] ?? 0)
    const lectures = Object.fromEntries(Object.entries(documents).filter(([, document]) => document.taskType === 'continuation'))
    const paragraphs = kind === 'material' ? group.writing.material.map((text, at) => ({ paragraphId: `material:${at}`, text })) : undefined
    group.writing[kind][index] = newText
    return carryLectureQuotes(lectures, { paragraphId: `${kind}:${index}`, oldText, newText,
      ...(kind === 'material' ? {} : { source: kind === 'starter' ? `paragraph${index + 1}Starter` : kind }) }, { paragraphs })
  }
  const asked = group?.paragraphs && QUESTION_TARGET.exec(jsonPointer)
  if (asked) return carryQuestionEdit(group, documents, asked, { oldText, newText })
  const found = { unresolved: [], review: [] }
  const hinted = group?.paragraphs && group.source?.questions[PROMPT_TARGET.exec(jsonPointer)?.[1]]
  if (hinted) {
    // The passage prints the same hint, and the lecture repeats it.
    for (const name of group.lectures) if (documents[name].blanks?.[hinted.questionId]?.hint) found.unresolved.push(`${name} 第 ${hinted.canonicalNumber} 题的提示词「${oldText}」要和原文、讲评一起改`)
    return found
  }
  const run = group?.paragraphs && PASSAGE_TARGET.exec(jsonPointer)
  if (!run) return found
  const block = blockAt(group.source, run[1])
  // A table outside a reading passage is no paragraph, and no lecture quotes it.
  if (block && !group.paragraphs.some(({ paragraphId }) => paragraphId === block.id)) return found
  const change = runChange(group, run, { oldText, newText })
    ?? paragraphChangesFor(new Map(group.paragraphs.map(({ paragraphId, text }) => [paragraphId, text])), [{ jsonPointer, oldText, newText }])[0]
  if (!change) return found
  const before = { halves: group.paragraphs, joined: joinedParagraphs(group.paragraphs, group.joins) }
  group.paragraphs = group.paragraphs.map(entry => (entry.paragraphId === change.paragraphId ? { ...entry, text: change.newText } : entry))
  const after = { halves: group.paragraphs, joined: joinedParagraphs(group.paragraphs, group.joins) }
  const optionTexts = optionTextsOf(group.questions)
  for (const name of group.lectures) {
    const layout = layoutOf(documents[name], group.joins)
    const at = before[layout].findIndex(({ paragraphId, text }) => after[layout].find(entry => entry.paragraphId === paragraphId).text !== text)
    if (at < 0) continue // a blank at the break: the joined paragraph reads the same
    const { paragraphId, text } = before[layout][at]
    const carried = carryLectureQuotes({ [name]: documents[name] }, { paragraphId, oldText: text, newText: after[layout][at].text },
      { paragraphs: before[layout], questions: group.questions, optionTexts })
    found.unresolved.push(...carried.unresolved)
    found.review.push(...carried.review)
  }
  return found
}

// A review target is one text run of a paragraph; its old text sits in exactly one paragraph.
export function paragraphChangesFor(paragraphs, changes) {
  const next = new Map()
  for (const change of changes) {
    const current = id => next.get(id) ?? paragraphs.get(id)
    // A run that is a whole paragraph (a title such as "Bo. tan") is that paragraph, even when
    // the body below repeats the words.
    const whole = [...paragraphs].filter(([id]) => current(id) === change.oldText)
    const hits = whole.length === 1 ? whole : [...paragraphs].filter(([id]) => current(id).includes(change.oldText))
    if (!hits.length) continue
    const [[id]] = hits
    const text = next.get(id) ?? paragraphs.get(id)
    if (hits.length > 1 || text.indexOf(change.oldText) !== text.lastIndexOf(change.oldText)) {
      fail(`改动的原文在段落里出现不止一次，讲评偏移无法确定：${change.jsonPointer}`)
    }
    next.set(id, text.replace(change.oldText, () => change.newText))
  }
  return [...next].map(([paragraphId, newText]) => ({ paragraphId, oldText: paragraphs.get(paragraphId), newText }))
}

/** Whether the listening lecture can take the marks the page-wide rules would set in one script. */
export function lectureFollows({ review, rules, index, segment, lecture }) {
  if (!lecture?.materials?.[segment?.segmentId]) return true
  const only = { ...review, targets: review.targets.filter(({ jsonPointer }) => jsonPointer === `/listening/transcript/${index}/text`) }
  const copy = structuredClone(lecture)
  return planReviewTextEdits(only, rules, new Map(), undefined, { transcripts: () => true }).changes.every(({ steps }) =>
    copy.materials[segment.segmentId].transcript === steps[0]
    && steps.slice(1).every((text, step) => !syncListeningText(copy, segment.segmentId, textSplice(steps[step], text)).length))
}

// The one run that differs between two versions of a text.
export function textSplice(oldText, newText) {
  let start = 0
  while (start < oldText.length && oldText[start] === newText[start]) start++
  let tail = 0
  while (tail < Math.min(oldText.length, newText.length) - start
    && oldText[oldText.length - 1 - tail] === newText[newText.length - 1 - tail]) tail++
  return { start, before: oldText.slice(start, oldText.length - tail), after: newText.slice(start, newText.length - tail), oldText, newText }
}

// A paper without a listening review finds its Candidate through its references, and only their sealed
// bytes may still name the old one. References rewritten in this run (recaptured essays) step aside meanwhile.
export function withSealedReferences(sealed, bundle, compute) {
  const files = [sealed, bundle].map(directory => path.join(directory, SOURCE_REFERENCES_FILE))
  if (!files.every(file => existsSync(file))) return compute()
  const [before, after] = files.map(file => readFileSync(file))
  if (before.equals(after)) return compute()
  writeFileSync(files[1], before)
  try { return compute() } finally { writeFileSync(files[1], after) }
}

function candidateIdentity(directory) {
  const loaded = loadNck1ReviewSource(directory)
  const imported = importLocalReviewCandidate(directory, loaded)
  return {
    sourceDigest: imported.candidate.source.sha256,
    candidateDigest: imported.candidate.candidateDigest,
    materializationDigest: digestJson(loaded.materialization),
  }
}

function jsonFiles(directory, prefix = '') {
  return readdirSync(path.join(directory, prefix)).flatMap(name => {
    const relative = prefix ? `${prefix}/${name}` : name
    return statSync(path.join(directory, relative)).isDirectory() ? jsonFiles(directory, relative)
      : relative.endsWith('.json') ? [relative] : []
  })
}

// --- the repair --------------------------------------------------------------------------------

// The rebound sidecar text with the review of absent writing samples carried over, and the record of it.
function withAbsenceReview({ sealed, bundle, text }) {
  const bound = (directory, sidecar) => ({ sidecar, ...(({ materialization, sourceInput }) => ({ materialization, sourceInput }))(loadNck1ReviewSource(directory)),
    ...(({ sourceDigest, candidateDigest }) => ({ sourceDigest, candidateDigest }))(candidateIdentity(directory)) })
  const old = parseSourceReferencesBytes(readFileSync(path.join(sealed, SOURCE_REFERENCES_FILE)))
  if (!old.wholeDocumentWritingAbsence) return { text, record: null }
  const record = carryAbsenceReview(bound(sealed, old), bound(bundle, parseSourceReferencesBytes(Buffer.from(text))))
  return { text: rebindDigests(text, [[record.subjectDigestBefore, record.subjectDigestAfter]]), record }
}

function applyRepairs({ bundle, sealed, paperId, plan }) {
  const fixed = []
  const skipped = []
  const owner = []
  // Lectures are read once and written once.
  const analysisFiles = readdirSync(bundle).filter(isAnalysis)
  const documents = Object.fromEntries(analysisFiles.map(name => [name, readJson(path.join(bundle, name))]))
  const originals = Object.fromEntries(analysisFiles.map(name => [name, readFileSync(path.join(bundle, name), 'utf8')]))

  // A review with listening transcript edits replays against the sealed playback (2023 甲卷 has them);
  // read it before a join changes the materialization the sealed review is bound to.
  const listeningAudio = loadNck1ReviewSource(bundle).sourceInput?.listeningAudio ?? null
  // 0a. Lines overwritten while proofreading go back to what OCR read, before any overlay is bound.
  const restored = restoreLines({ bundle, plan, documents, fixed, skipped })
  const cuts = [...cutTranscriptTails({ bundle, plan, documents, fixed, skipped }), ...cutSplicedTexts({ bundle, plan, documents, fixed, skipped })]
  restored.push(...cuts)
  restored.push(...putEssays({ bundle, plan, documents, fixed, skipped }))
  restored.push(...recaptureEssays({ bundle, plan, fixed, skipped }))
  restored.push(...cutStrayText({ bundle, plan, documents, fixed, skipped }))
  // 0a'. Tables cropped as pictures become tables: same bound files, same reflow.
  restored.push(...tablesFromImages({ bundle, plan, documents, fixed, skipped }))
  restored.push(...tablesFromText({ bundle, plan, documents, fixed, skipped }))
  restored.push(...cleanPictures({ bundle, plan, fixed, skipped }))
  restored.push(...drawFigures({ bundle, plan, documents, fixed, skipped }))
  restored.push(...cutUnderlines({ bundle, plan, fixed, skipped }))
  restored.push(...markHeadings({ bundle, plan, fixed, skipped }))
  // 0. Structure first: a join changes the materialization every later step is bound to.
  const joins = applyStructureRepairs({ bundle, plan, documents, fixed, skipped, owner })
  const materializationBytes = readFileSync(path.join(bundle, materializationFileOf(bundle)))
  const materialization = JSON.parse(materializationBytes.toString('utf8'))

  // 0b. Writing-box text the prompt settles (ADR-0032) and the reviewed place of printed lines (BUB-615):
  // their own overlay, never the materialization.
  let givensAdded = false
  for (const finding of plan.promptGivens) {
    try {
      const { bytes } = finding.ruleId === G2_RULE_ID
        ? planWritingGivenPlaces({ paperDir: bundle, roles: finding.detail?.roles, reason: finding.detail?.reason })
        : planWritingPromptGivens({ paperDir: bundle, title: finding.detail.promptTitle, letterTo: finding.detail.letterTo,
        ownerParts: finding.detail.ownerParts, ownerRef: finding.detail.ownerRef, reason: finding.detail.reason })
      writeFileSync(path.join(bundle, WRITING_GIVENS_REVIEW_FILE), bytes)
      givensAdded = true
      fixed.push(finding.key)
    } catch (error) {
      if (error.code !== 'WRITING_PROMPT_GIVENS_STOPPED') throw error
      skipped.push({ key: finding.key, reason: error.message })
    }
  }

  // 1. Answers the Owner approved by rule.
  const answerItems = []
  for (const finding of plan.answers) {
    const questionId = `question:${paperId}:${finding.detail.questionNo}`
    const official = materialization.answers.find(answer => answer.questionId === questionId)?.value
    const corrected = finding.detail.suggested
    const bySpace = finding.ruleId === REVIEWED_ANSWER_SPACE_RULE
    const { ownerRef, ownerAt } = finding.detail
    if (bySpace && !(typeof ownerRef === 'string' && ownerRef.trim() && !Number.isNaN(Date.parse(ownerAt)))) {
      owner.push({ key: finding.key, reason: '去答案里的空格要 Owner 先同意，条目需带 ownerRef 和 ownerAt' })
      continue
    }
    const matches = typeof official === 'string' && typeof corrected === 'string' && (bySpace
      ? finding.detail.officialAnswer === official && removesSpaceOnly({ officialAnswer: official, correctedAnswer: corrected })
      : corrected !== official && corrected === official.charAt(0).toLowerCase() + official.slice(1))
    if (!matches) {
      owner.push({ key: finding.key, reason: '答案原文或建议值对不上，交 Owner' })
      continue
    }
    const item = { id: finding.key, kind: 'answer_correction', questionId, officialAnswer: official, correctedAnswer: corrected,
      ...(bySpace
        ? { reason: '一个词中间多了一个空格，去掉空格', approval: { by: 'owner', ref: ownerRef, at: ownerAt } }
        : { reason: '句中空位，答案按小写', approval: { by: 'owner', ref: `approved-answer-rule:${finding.ruleId}`, at: APPROVED_ANSWER_RULES.get(finding.ruleId) } }) }
    try {
      planLectureSync(structuredClone(documents), [item], new Set())
      planLectureSync(documents, [item], new Set())
      answerItems.push({ item, finding })
    } catch (error) {
      owner.push({ key: finding.key, reason: `讲评说明要改写：${error.message.replace(/^返修停下：/u, '')}` })
    }
  }
  if (answerItems.length) {
    const file = path.join(bundle, ANSWER_CORRECTIONS_FILE)
    const declaration = mergeAnswerCorrections(existsSync(file) ? readJson(file) : null,
      { paperId, sourceDigest: sha256(materializationBytes), items: answerItems.map(entry => entry.item) })
    validateAnswerCorrections(declaration, materialization, sha256(materializationBytes))
    writeFileSync(file, jsonText(declaration))
    fixed.push(...answerItems.map(entry => entry.finding.key))
  }

  // 2. Text: golden typography and marks, plus option end punctuation.
  const sealedReview = readJson(path.join(bundle, REVIEW_FILE))
  // The option 「$ 60.」 is no target of an older review. It joins only for a finding about it.
  const covered = coverSignGaps(sealedReview, materialization)
  const added = covered === sealedReview ? [] : covered.targets.filter(({ jsonPointer }) => !sealedReview.targets.some(target => target.jsonPointer === jsonPointer))
  const review = added.some(({ before }) => [...plan.text.map(({ excerpt }) => excerpt), ...plan.spelling.map(({ detail }) => detail?.context)].some(said => typeof said === 'string' && normalize(said).includes(normalize(before)) || before.includes(said)))
    ? covered : sealedReview
  const extra = new Map()
  for (const finding of plan.options) {
    const prefix = optionsPointer(materialization, findingQuestionNo(finding), findingQuestionId(finding))
    if (!prefix) { skipped.push({ key: finding.key, reason: '在源稿里找不到这道题' }); continue }
    const edits = optionPunctuationEdits(review, prefix)
    if (!edits) { skipped.push({ key: finding.key, reason: '选项句号在源稿里没有可确定的多数写法' }); continue }
    for (const [pointer, list] of edits) extra.set(pointer, [...(extra.get(pointer) ?? []), ...list])
    fixed.push(finding.key)
  }
  const spellingProposals = []
  for (const finding of plan.spelling) {
    const reviewed = finding.ruleId === REVIEWED_EDIT_RULE
    const found = reviewed ? reviewedTextEdits(review, finding) : spellingEdit(review, finding)
    const proposed = reviewed ? found.edits : found.edit && [found.edit]
    if (!proposed) { skipped.push({ key: finding.key, reason: found.reason }); continue }
    const list = extra.get(found.pointer) ?? []
    for (const edit of proposed) {
      const same = other => other.ruleId === edit.ruleId && other.start === edit.start
        && other.before === edit.before && other.after === edit.after
      // The page and the phone can report the same misread: one edit answers both.
      if (!list.some(same)) list.push(edit)
    }
    extra.set(found.pointer, list)
    spellingProposals.push({ finding, proposal: { pointer: found.pointer, edits: proposed } })
  }
  const rules = new Set(plan.text.map(finding => finding.ruleId))
  const heard = JSON.parse(materializationBytes).listening?.transcript ?? []
  // A changed script leaves its clips without automatic re-cuts and drops the linking marks of its sentences, so
  // its marks are set only when the finding asks for it: `scripts: true`.
  const scriptRules = new Set(plan.text.filter(finding => finding.scripts === true).map(finding => finding.ruleId))
  // Edits made against the recording sit at places in the script, and clips are cut against its words: such a
  // paper keeps the marks of its scripts for a later round. So does a script its lecture cannot follow.
  const scriptsFree = scriptRules.size > 0 && !plan.listening.length && !plan.lostReadings.length && !plan.newClips.length && !cuts.length && !review.listeningEdits?.length && !review.listeningInsertions?.length
  const { review: next, changes } = planReviewTextEdits(review, rules, extra, rules.size ? sourceEmphasis(bundle, materializationBytes) : undefined,
    { scriptRules, transcripts: index => scriptsFree && lectureFollows({ review, rules: scriptRules, index, segment: heard[index], lecture: documents['analysis-listening.json'] }) })
  const restoredTargets = new Set(restored.flatMap(entry => entry.targets))
  if (changes.some(change => [...restoredTargets].some(target => change.jsonPointer === target || change.jsonPointer.startsWith(`${target}/`)))) fail('刚改回的行或表格同一轮不能再改字，下一轮再改')
  // A spelling edit counts only if the plan kept it (an overlapping mark fix wins and drops it).
  for (const { finding, proposal } of spellingProposals) {
    const kept = proposal.edits.every(wanted => changes.some(change => change.jsonPointer === proposal.pointer && change.edits.some(edit =>
      edit.ruleId === wanted.ruleId && edit.start === wanted.start && edit.after === wanted.after)))
    if (kept) fixed.push(finding.key)
    else skipped.push({ key: finding.key, reason: '这一处同时有别的排版改动，拼写这次没改上，下一轮再改' })
  }
  for (const finding of plan.text) {
    if (textFindingFixed(finding, changes)) fixed.push(finding.key)
    else skipped.push({ key: finding.key, reason: '源稿里没找到这一处，可能是渲染或分页造成，或者改动会碰到数字、括号、空位，或两边都有强调' })
  }
  let identity = null
  let policyUpgraded = cuts.length > 0 && readJson(path.join(sealed, REVIEW_FILE)).schemaVersion !== review.schemaVersion
  let transcriptChanged = cuts.some(entry => entry.targets.some(target => TRANSCRIPT_TARGET.test(target)))
  let reboundFiles = new Set()
  const lectureReview = []
  let mentionsAfterLabels = () => []
  let absenceReview = null
  if (changes.length || joins.length || restored.length) {
    next.reviewedAt = new Date().toISOString()
    // A join adds a relation only; every review target still points at the same text run.
    next.materializationSha256 = sha256(materializationBytes)
    const segments = JSON.parse(materializationBytes).listening?.transcript ?? []
    for (const change of changes) {
      const segment = segments[TRANSCRIPT_TARGET.exec(change.jsonPointer)?.[1]]
      if (!segment) continue
      for (let step = 1; step < change.steps.length; step++) {
        if (listeningEditMoved(next.listeningEdits, segment.segmentId, textSplice(change.steps[step - 1], change.steps[step]))) {
          fail(`${segment.segmentId} 改动处后面已有听力更正，位置会错开；请人工改这一段`)
        }
      }
    }
    // A review with listening transcript edits replays against the sealed playback (2023 甲卷 has them).
    applySpellingReview(materializationBytes, Buffer.from(JSON.stringify(next)), listeningAudio)
    writeFileSync(path.join(bundle, REVIEW_FILE), jsonText(next))
    if (next.schemaVersion !== review.schemaVersion) {
      setReviewPolicy(bundle, review.schemaVersion, next.schemaVersion)
      policyUpgraded = true
    }
    // One paragraph change per edited run, so every region stays a single exact splice.
    const texts = lectureTexts(sealed, documents, reviewedJoins(bundle))
    const { unresolved, review: left } = carryEdits(texts, documents, changes)
    lectureReview.push(...left)
    const lecture = documents['analysis-listening.json']
    for (const change of changes) {
      const segment = segments[TRANSCRIPT_TARGET.exec(change.jsonPointer)?.[1]]
      if (!segment) continue
      transcriptChanged = true
      for (let step = 1; lecture && step < change.steps.length; step++) {
        unresolved.push(...syncListeningText(lecture, segment.segmentId, textSplice(change.steps[step - 1], change.steps[step])))
      }
    }
    // Retained navigation cannot be re-cut later, so the cut comes first.
    if (transcriptChanged && plan.listening.length) fail('同一轮不能既改听力原文又重切录音：先重切录音，下一轮再改原文')
    if (transcriptChanged && lecture && !unresolved.length) {
      for (const { segmentId, text } of loadNck1ReviewSource(bundle).materialization.listening.transcript) {
        const material = lecture.materials?.[segmentId]
        if (material && material.transcript !== text) unresolved.push(`${segmentId} 的讲评原文与改后的源稿不同`)
      }
      if (!unresolved.length) unresolved.push(...realignCutSentences(bundle, lecture, cuts))
    }
    if (unresolved.length) fail(`讲评引用了改动处但无法精确跟随：${[...new Set(unresolved)].join('，')}`)
    mentionsAfterLabels = () => mentionsLeft(texts, documents, changes)
  }
  if (changes.length || joins.length || givensAdded || restored.length) {
    // 3. Rebind candidate-bound sidecars.
    const oldIdentity = candidateIdentity(sealed)
    // Before the producer is named: only a sidecar with its sealed bytes may still name the old Candidate.
    identity = withSealedReferences(sealed, bundle, () => candidateIdentity(bundle))
    const legacy = nameReferencesProducer(bundle)
    const pairs = Object.keys(oldIdentity).map(key => [oldIdentity[key], identity[key]])
    const rebound = []
    const references = [sealed, bundle].map(directory => path.join(directory, SOURCE_REFERENCES_FILE)).filter(existsSync)
    const followed = references.length === 2 && sha256(readFileSync(references[0])) !== sha256(readFileSync(references[1])) // writeSource
    reboundFiles = new Set(legacy || followed ? [SOURCE_REFERENCES_FILE] : [])
    // Retained navigation keeps the finalized evidence byte for byte.
    const rebindable = name => !NOT_REBOUND.test(name) && !(transcriptChanged && (LISTENING_EVIDENCE.test(name) || name === LISTENING_REVIEW_FILE))
    for (const file of jsonFiles(bundle).filter(rebindable)) {
      const bytes = readFileSync(path.join(bundle, file), 'utf8')
      let text = rebindDigests(bytes, pairs)
      if (file === SOURCE_REFERENCES_FILE) ({ text, record: absenceReview } = withAbsenceReview({ sealed, bundle, text }))
      if (text !== bytes) {
        writeFileSync(path.join(bundle, file), text)
        rebound.push({ file, before: createHash('sha256').update(bytes).digest('hex'), after: createHash('sha256').update(text).digest('hex') })
        reboundFiles.add(file)
      }
    }
    // Files that record another rebound file's hash (listening review → its rule evidence).
    const hashPairs = reboundHashPairs(rebound)
    for (const file of jsonFiles(bundle).filter(rebindable)) {
      const bytes = readFileSync(path.join(bundle, file), 'utf8')
      const text = rebindDigests(bytes, hashPairs)
      if (text !== bytes) { writeFileSync(path.join(bundle, file), text); reboundFiles.add(file) }
    }
  }
  // 3a. Reviewed 考点 labels first (BUB-663), so the replay derives tense and form from the new label.
  const labels = plan.labels.length ? applyGrammarLabels({ bundle, paperId, findings: plan.labels, documents, fixed, skipped }) : []
  // N1: the Chinese written about a corrected place, against the text as corrected above. One that cannot be made stops
  // the round: the corrected paper must not go out beside a note that still says the old fact.
  const notes = plan.notes.length ? applyReviewedNotes({ bundle, findings: plan.notes, documents, fixed, refuse: (key, reason) => fail(`说明没跟着改成，整轮停下（${key}）：${reason}`), paperTexts: () => loadNck1ReviewSource(bundle).materialization }) : []
  for (const { file } of notes) if (!documents[file]) reboundFiles.add(file)
  // Notes a person wrote about a corrected word are read, not changed; a label's new reason may already have fixed them.
  lectureReview.push(...mentionsAfterLabels())
  // A changed lecture is a new admission, so legacy source references name their producer (as repair.mjs does).
  if ((labels.some(label => label.lecture) || notes.some(({ file }) => documents[file])) && nameReferencesProducer(bundle)) reboundFiles.add(SOURCE_REFERENCES_FILE)
  // 3b. Search metadata counts words of the reviewed text: replay its authored fields on the new text
  // (a dash that splits "neuroplasticity-the" adds a word) and the corrected answers. Nothing authored changes.
  if ((changes.length || joins.length || givensAdded || restored.length || answerItems.length || labels.length || notes.some(({ file }) => file === SEARCH_METADATA_FILE)) && replaySearchMetadata(bundle)) reboundFiles.add(SEARCH_METADATA_FILE)
  if (labels.some(label => label.metadata)) reboundFiles.add(SEARCH_METADATA_FILE)
  // 4. Listening clips re-cut by the listening cut rule (listening-recut.mjs), after every rebind,
  // against the transcript the review is checked with (the effective, reviewed source).
  let listeningChanged = false
  let evidenceFiles = [], restoredListening = null, recutClips = []
  if (plan.newClips.length && (plan.lostReadings.length || plan.listening.length)) fail('同一轮不能既给没有播放范围的段补切点，又动别的段的切点：分两轮做')
  if (plan.lostReadings.length) {
    // The replay judges the current text, so it also covers a transcript edited in this run.
    if (plan.listening.length) fail('同一轮不能既补回听力的一遍又重切别的段：分两轮做')
    const loaded = loadNck1ReviewSource(bundle)
    const { candidate } = importLocalReviewCandidate(bundle, loaded)
    try {
      const restoredReadings = restoreLostReadings({ directory: bundle, findings: plan.lostReadings, loaded,
        subject: listeningReviewSubject(loaded, candidate) })
      evidenceFiles = writeRestored(bundle, restoredReadings)
      const untimed = !documents['analysis-listening.json'] ? [] : timeRestoredSentences(documents['analysis-listening.json'], restoredReadings.aligned, plan.lostReadings)
      restoredListening = { segments: plan.lostReadings.map(finding => finding.detail.segmentId), moved: restoredReadings.moved, untimed }
    } catch (error) {
      if (!['LOST_READING_STOPPED', 'LISTENING_REVIEW_INVALID'].includes(error.code)) throw error
      fail(`补不回听力的一遍：${error.message}`)
    }
    fixed.push(...plan.lostReadings.map(finding => finding.key))
    listeningChanged = true
  } else if (transcriptChanged && existsSync(path.join(bundle, LISTENING_REVIEW_FILE))) {
    const file = path.join(bundle, LISTENING_REVIEW_FILE)
    const loaded = loadNck1ReviewSource(bundle)
    const { candidate } = importLocalReviewCandidate(bundle, loaded)
    writeFileSync(file, jsonText({ ...readJson(file), subject: listeningReviewSubject(loaded, candidate), method: RETAINED_LISTENING_NAVIGATION }))
    listeningChanged = true
  }
  if (plan.newClips.length) {
    const { loaded, subject } = editedScript(bundle)
    try {
      const placed = placeNewClips({ directory: bundle, findings: plan.newClips, loaded, subject })
      evidenceFiles = writeRestored(bundle, placed)
      validateNewClips({ directory: bundle, review: placed.review, subject, loaded })
      if (documents['analysis-listening.json']) timeRestoredSentences(documents['analysis-listening.json'], placed.aligned, plan.newClips)
      recutClips = placed.moved
    } catch (error) {
      if (!['NEW_CLIP_STOPPED', 'LOST_READING_STOPPED', 'LISTENING_REVIEW_INVALID'].includes(error.code)) throw error
      fail(`补不上听力段的播放范围：${error.message}`)
    }
    fixed.push(...plan.newClips.map(finding => finding.key))
    listeningChanged = true
  }
  if (plan.listening.length) {
    const lecture = documents['analysis-listening.json']
    // A script edited earlier keeps its clips without rule evidence for the new words, so its kept recognition is
    // replayed against today's script first (BUB-682). A review the rule did not write goes the same way.
    const { method } = readJson(path.join(bundle, LISTENING_REVIEW_FILE))
    if (method === RETAINED_LISTENING_NAVIGATION || method === 'audio_source_comparison') {
      const recut = recutEditedScript(bundle, plan.listening, lecture)
      fixed.push(...recut.fixed)
      skipped.push(...recut.skipped)
      if (recut.restored) {
        evidenceFiles = writeRestored(bundle, recut.restored)
        if (lecture) documents['analysis-listening.json'] = recut.lecture
        recutClips = recut.moved
        listeningChanged = true
      }
    } else {
      const { transcript = [] } = loadNck1ReviewSource(bundle).materialization.listening ?? {}
      const cuts = repairListeningCuts({ directory: bundle, findings: plan.listening, transcript })
      fixed.push(...cuts.fixed)
      skipped.push(...cuts.skipped)
      if (cuts.review) {
        writeFileSync(path.join(bundle, LISTENING_REVIEW_FILE), jsonText(cuts.review))
        const unmatched = timeMovedClips(bundle, lecture, plan.listening.filter(finding => cuts.fixed.includes(finding.key)).map(finding => finding.detail.segmentId))
        if (unmatched.length) fail(`重切后${unmatched.join('；')}`)
        listeningChanged = true
      }
    }
  }
  // A writing lecture that carries the printed essays follows them when a correction changes their wording.
  const printedEssays = directory => sourceEssays(directory, loadNck1ReviewSource(directory)).printed
  const gained = Object.fromEntries(restored.flatMap(entry => (entry.essays ?? []).map(({ groupId, taskType }) => [groupId, taskType])))
  if (Object.keys(gained).length || analysisFiles.some(name => documents[name].officialModelAnswer !== undefined)) {
    followPrintedEssays(documents, printedEssays(sealed), printedEssays(bundle), gained)
  }
  const lectureFiles = []
  for (const name of analysisFiles) {
    const text = jsonText(documents[name])
    // A lecture sealed with other spacing keeps its bytes when nothing in it changed.
    if (text === jsonText(JSON.parse(originals[name]))) continue
    writeFileSync(path.join(bundle, name), text)
    lectureFiles.push(name)
  }
  return { fixed, skipped, owner, changes, joins, restored, givensAdded, listeningChanged, evidenceFiles, restoredListening, recutClips, newClips: plan.newClips.length, labels, notes, answerItems: answerItems.map(entry => entry.item), lectureFiles, lectureMentions: [...new Set(lectureReview)], identity, policyUpgraded, absenceReview, reboundFiles: [...reboundFiles] }
}

export function followPrintedEssays(documents, before, after, gained = {}) {
  for (const document of Object.values(documents)) {
    const groupId = Object.keys(before).find(id => before[id] === document.officialModelAnswer)
    if (!groupId) continue
    if (after[groupId]) document.officialModelAnswer = after[groupId]
    else delete document.officialModelAnswer
  }
  // An essay the sealed paper had lost goes into the writing lecture of its task, which had none to show.
  for (const [groupId, taskType] of Object.entries(gained)) {
    const document = Object.values(documents).find(entry => entry.taskType === taskType)
    if (document && document.officialModelAnswer === undefined && !before[groupId] && after[groupId]) document.officialModelAnswer = after[groupId]
  }
}

// A moved clip lets in or leaves out the first or last word of a sentence, so the sentence times follow.
function timeMovedClips(bundle, lecture, segmentIds) {
  if (!lecture) return []
  const { transcript } = loadNck1ReviewSource(bundle).materialization.listening
  return realignCutSentences(bundle, lecture, [{ targets: segmentIds.map(id => `/listening/transcript/${transcript.findIndex(segment => segment.segmentId === id)}/text`) }])
}

const RECUT_REFUSED = new Set(['LOST_READING_STOPPED', 'LISTENING_REVIEW_INVALID', 'REPAIR_STOPPED'])

/**
 * Re-cuts the named segments of a paper whose script was edited after its clips were cut. All of it happens in
 * a copy: the caller gets files to write, or every finding skipped with its reason, and the round goes on.
 * `moved` lists every clip that changed, the unnamed ones too: a replay brings in an old edge that stands
 * further out than the validator allows.
 */
export function recutEditedScript(bundle, findings, lecture, { source = editedScript, time = timeMovedClips } = {}) {
  const copy = mkdtempSync(path.join(tmpdir(), 'eqb-recut-'))
  try {
    cpSync(bundle, copy, { recursive: true })
    const { loaded, subject } = source(copy)
    const before = readJson(path.join(copy, LISTENING_REVIEW_FILE))
    if (ownerHeardSegments(copy, before).size) return besideHeard({ copy, findings, lecture, loaded, subject, before, time })
    const restored = restoreLostReadings({ directory: copy, findings: [], loaded, subject, recut: new Set(findings.map(finding => finding.detail?.segmentId)) })
    writeRestored(copy, restored)
    const review = repairListeningCuts({ directory: copy, findings, transcript: loaded.materialization.listening.transcript }).review ?? restored.review
    const { fixed, skipped, moved } = movedClips(findings, before, review)
    if (!fixed.length) return { restored: null, moved: [], fixed, skipped }
    writeFileSync(path.join(copy, LISTENING_REVIEW_FILE), jsonText(review))
    const timed = lecture && structuredClone(lecture)
    const unmatched = time(copy, timed, moved.map(clip => clip.segmentId))
    if (unmatched.length) fail(`重切后${unmatched.join('；')}`)
    return { restored: { ...restored, review }, lecture: timed, moved, fixed, skipped }
  } catch (error) {
    if (!RECUT_REFUSED.has(error.code)) throw error
    return { restored: null, moved: [], fixed: [], skipped: findings.map(finding => ({ key: finding.key, reason: `没能重切：${error.message}` })) }
  } finally { rmSync(copy, { recursive: true, force: true }) }
}

// A paper that also holds segments the Owner listened to: those keep their cut, the named ones take the start
// the finding gives.
function besideHeard({ copy, findings, lecture, loaded, subject, before, time }) {
  const { fixed, skipped, ...restored } = recutBesideHeard({ directory: copy, findings, subject, materialization: loaded.materialization })
  if (!fixed.length) return { restored: null, moved: [], fixed, skipped }
  writeRestored(copy, restored)
  validateListeningReview(copy, restored.review, subject, loaded.materialization.listening.transcript, path.join(copy, 'materialization/listening-audio/playback.mp3'))
  const { moved } = movedClips(findings, before, restored.review)
  const timed = lecture && structuredClone(lecture)
  const unmatched = time(copy, timed, moved.map(clip => clip.segmentId))
  if (unmatched.length) fail(`重切后${unmatched.join('；')}`)
  return { restored, lecture: timed, moved, fixed, skipped }
}

function editedScript(bundle) {
  const loaded = loadNck1ReviewSource(bundle)
  return { loaded, subject: listeningReviewSubject(loaded, importLocalReviewCandidate(bundle, loaded).candidate) }
}

// Which findings the new cuts answer, and every clip they change.
export function movedClips(findings, before, review) {
  const clip = ({ groups }, segmentId) => groups.find(group => group.segmentId === segmentId)?.playback ?? null
  const edge = (from, { ruleId, detail }) => clip(from, detail?.segmentId)?.[ruleId.startsWith('L3.') ? 'endSeconds' : 'startSeconds']
  const answered = finding => edge(before, finding) !== edge(review, finding)
  const moved = review.groups.map(({ segmentId, playback }) => ({ segmentId, from: clip(before, segmentId), to: playback ?? null }))
    .filter(({ from, to }) => digestJson(from) !== digestJson(to))
  return { moved, fixed: findings.filter(answered).map(finding => finding.key),
    skipped: findings.filter(finding => !answered(finding)).map(finding => ({ key: finding.key, reason: '按现在的原文重切，这一侧切不出来或不用动' })) }
}

// Where the paper prints bold, italic or underlined words. A bundle whose source cannot be read this way
// repairs as before: the review validator still refuses an edit that crosses a mark.
function sourceEmphasis(bundle, materializationBytes) {
  try {
    return loadSpellingSourceEmphasis(bundle, { materialization: JSON.parse(materializationBytes), report: { materializationSha256: sha256(materializationBytes) } })
  } catch { return undefined }
}

// Block ids of every joined paragraph: the review overlay's joins and the ones the materialization carries.
const joinedBlocks = bundle => effectiveParagraphJoins(readJson(path.join(bundle, MATERIALIZATION_FILE)), reviewedJoins(bundle), confirmationOf(bundle))
  .map(join => (join.fragments ?? []).map(fragment => fragment.blockId))

// O1 (BUB-607): the sealed text, its confirmation and the review targets change together; the join
// review keeps its joins and is bound to the new bytes (its fragments name blocks, not text).
const BOUND_BY_NAME = new Set([WRITING_GIVENS_REVIEW_FILE])
// Files bound to the exact source bytes that a source repair does not rebind (answer corrections, given
// writing text, …). signals/ records how this copy was hydrated; it is not part of the Candidate.
// The two listening records judge the recording against listening text, which these repairs never touch
// (writeSource proves it), so they are rebound: the instruction correction, and the source decision
// inside the materialization. So are the tables made from pictures earlier (`ocrReclassification`)
// and the joins and in-image option labels inside the materialization, whose proof the compiler runs
// again on the new text.
// Version 2 of the option labels also binds a measured layout to the whole decision, so the digests of
// that decision, of the measurement and of the layout intent are renewed with it.
export const rebindConfirmation = (materialization, confirmationSha256, confirmationDigest) => {
  const next = { ...materialization,
    ...(materialization.inImageOptionLabels ? { inImageOptionLabels: materialization.inImageOptionLabels.map(decision => ({ ...decision, confirmationDigest })) } : {}),
    ...(materialization.listeningSourceDecision ? { listeningSourceDecision: { ...materialization.listeningSourceDecision, confirmationSha256 } } : {}),
    ...(materialization.paragraphJoins ? { paragraphJoins: materialization.paragraphJoins.map(join => (Object.hasOwn(join, 'confirmationSha256') ? { ...join, confirmationSha256 } : join)) } : {}) }
  const measured = (next.inImageOptionLabels ?? []).filter(decision => decision.schemaVersion === IN_IMAGE_OPTION_LABELS_VERSION_V2)
  if (!measured.length) return next
  return { ...next, groups: next.groups.map(group => {
    const decisions = measured.filter(decision => decision.groupId === group.groupId)
    return !decisions.length ? group : { ...group, questions: group.questions.map(question => {
      const decision = decisions.find(entry => entry.questionId === question.questionId)
      return decision ? { ...question, figureLayout: layoutForDecision(question.figureLayout, decision) } : question
    }) }
  }) }
}
function layoutForDecision({ intent, measurementEvidenceBody }, decision) {
  const measurement = { ...measurementEvidenceBody, labelEvidence: { ...measurementEvidenceBody.labelEvidence, decisionDigest: digestJson(decision) } }
  const { intentDigest: _, ...rest } = { ...intent, measurementEvidence: { ...intent.measurementEvidence, evidenceDigest: digestJson(measurement) } }
  return { intent: { ...rest, intentDigest: digestJson(rest) }, measurementEvidenceBody: measurement }
}

// Two records name the whole confirmation though each judged one part of it: the answer-book figures a
// person read as no essay (source references), and version 2 option labels (one printed page). They follow
// a changed confirmation only while the part they judged is the same; the readers prove the rest again.
export function judgedPartChanged(bundle, confirmation) {
  const before = readJson(path.join(bundle, CONFIRMATION_FILE))
  const materialization = readJson(path.join(bundle, MATERIALIZATION_FILE))
  const documentOf = (root, documentId) => (root.documents ?? []).filter(document => document.documentId === documentId)
  const same = (a, b) => a.length === 1 && digestJson(a) === digestJson(b)
  const references = path.join(bundle, SOURCE_REFERENCES_FILE)
  for (const { sourceDocumentSha256 } of existsSync(references) ? readJson(references).figureExclusions ?? [] : []) {
    const documentId = materialization.documents?.find(document => document.sha256 === sourceDocumentSha256)?.documentId
    if (!same(documentOf(before, documentId), documentOf(confirmation, documentId))) return '答案册的确认稿变了，「这张配图不是范文」的判断要人重看'
  }
  for (const { schemaVersion, parentSource } of materialization.inImageOptionLabels ?? []) {
    if (schemaVersion !== IN_IMAGE_OPTION_LABELS_VERSION_V2) continue
    const page = root => documentOf(root, parentSource.documentId).flatMap(document => document.pages.filter(entry => entry.page === parentSource.page))
    if (!same(page(before), page(confirmation))) return '选项图所在那一页的确认稿变了，选项图的标注要人重看'
  }
  return null
}
// `confirmationKept`: a repair that leaves the confirmed text alone; the given writing text then follows (writeSource).
// `groupsKept`: only marks change, so given writing text follows too, but the confirmed text does get new bytes.
function boundToSource(bundle, { confirmationKept = false, groupsKept = confirmationKept } = {}) {
  const old = [MATERIALIZATION_FILE, CONFIRMATION_FILE].map(file => sha256(readFileSync(path.join(bundle, file))))
  const confirmation = digestJson(readJson(path.join(bundle, CONFIRMATION_FILE)))
  const own = new Set([CONFIRMATION_FILE, REVIEW_FILE, PARAGRAPH_JOIN_REVIEW_FILE, LISTENING_INSTRUCTION_CORRECTION_FILE, ANSWER_CORRECTIONS_FILE])
  const bound = jsonFiles(bundle).filter(file => !own.has(file) && !file.startsWith('signals/')).filter(file => {
    let text = readFileSync(path.join(bundle, file), 'utf8')
    if (file === MATERIALIZATION_FILE) {
      const own = rebindConfirmation(JSON.parse(text), null, null)
      for (const visual of own.sourceCoverage?.visuals ?? []) { delete visual.ocrReclassification; delete visual.ocrTextTable }
      text = JSON.stringify(own)
    }
    if (file === SOURCE_REFERENCES_FILE) {
      const own = JSON.parse(text)
      for (const exclusion of own.figureExclusions ?? []) delete exclusion.confirmationDigest
      text = JSON.stringify(own)
    }
    return (!confirmationKept && (text.includes(old[1]) || text.includes(confirmation))) || (text.includes(old[0]) && NOT_REBOUND.test(file) || (!groupsKept && BOUND_BY_NAME.has(file)))
  })
  return bound.length ? `${bound.join('、')} 绑着旧的源稿，这条返修还不会跟着改，交人工` : null
}

// `confirmation: null` keeps the confirmed text byte for byte.
// Writes a changed source with the two overlays that name its bytes. `cut`: the one text a cut shortened;
// everything else is held to the same guards.
export function writeSource(bundle, { materialization, confirmation, review, cut = null }) {
  const write = (file, value) => {
    const text = jsonText(value)
    writeFileSync(path.join(bundle, file), text)
    return sha256(Buffer.from(text))
  }
  const before = readJson(path.join(bundle, MATERIALIZATION_FILE))
  const heard = cut?.startsWith('/listening/transcript/') ? digestJson(before.listening.transcript) : null
  if (cut) {
    const keys = cut.slice(1).split('/')
    const field = keys.pop()
    const [old, now] = [before, materialization].map(root => keys.reduce((value, key) => value[key], root))
    old[field] = now[field]
  }
  deepStrictEqual([materialization.listening, materialization.listeningSourceDecision, materialization.sourcePresentation],
    [before.listening, before.listeningSourceDecision, before.sourcePresentation], '改源稿不能动听力部分')
  // Given writing text points at paragraphs of the groups, so it follows a source whose groups are untouched.
  const givens = existsSync(path.join(bundle, WRITING_GIVENS_REVIEW_FILE))
  // The answer book's essay is no part of the printed frame, so it may change under one (O6).
  const framed = (groups = []) => groups.map(group => group.writingTask ? { ...group, writingTask: { ...group.writingTask, officialModelAnswer: null } } : group)
  if (givens) deepStrictEqual(framed(materialization.groups), framed(before.groups), '作文框给定内容绑着旧的正文，正文不能动')
  if (confirmation) {
    const judged = judgedPartChanged(bundle, confirmation)
    if (judged) fail(judged)
    bindTables(materialization, confirmation)
    const references = path.join(bundle, SOURCE_REFERENCES_FILE)
    const own = existsSync(references) ? readJson(references) : null
    if (own?.figureExclusions?.length) {
      write(SOURCE_REFERENCES_FILE, { ...own, figureExclusions: own.figureExclusions.map(entry => ({ ...entry, confirmationDigest: digestJson(confirmation) })) })
    }
  }
  const confirmationSha256 = confirmation ? write(CONFIRMATION_FILE, confirmation) : sha256(readFileSync(path.join(bundle, CONFIRMATION_FILE)))
  const materializationSha256 = write(MATERIALIZATION_FILE, confirmation ? rebindConfirmation(materialization, confirmationSha256, digestJson(confirmation)) : materialization)
  if (existsSync(path.join(bundle, LISTENING_INSTRUCTION_CORRECTION_FILE))) {
    // It counts how often the recording plays each segment; printed words cut from the text (`cut`) change no count.
    const record = readJson(path.join(bundle, LISTENING_INSTRUCTION_CORRECTION_FILE))
    if (heard) deepStrictEqual(record.transcriptDigest, heard, '听力读几遍的记录绑的不是现在的原文')
    write(LISTENING_INSTRUCTION_CORRECTION_FILE, { ...record, materializationSha256, ...(heard ? { transcriptDigest: digestJson(materialization.listening.transcript) } : {}) })
  }
  if (givens) {
    write(WRITING_GIVENS_REVIEW_FILE, { ...readJson(path.join(bundle, WRITING_GIVENS_REVIEW_FILE)), materializationSha256 })
  }
  // Corrected answers name the source's bytes; each entry quotes the printed answer, so those may not change here.
  if (existsSync(path.join(bundle, ANSWER_CORRECTIONS_FILE))) {
    deepStrictEqual(materialization.answers, before.answers, '答案更正绑着原答案，答案不能动')
    write(ANSWER_CORRECTIONS_FILE, { ...readJson(path.join(bundle, ANSWER_CORRECTIONS_FILE)), sourceDigest: materializationSha256 })
  }
  write(REVIEW_FILE, { ...review, materializationSha256 })
  if (existsSync(path.join(bundle, PARAGRAPH_JOIN_REVIEW_FILE))) {
    write(PARAGRAPH_JOIN_REVIEW_FILE, { ...readJson(path.join(bundle, PARAGRAPH_JOIN_REVIEW_FILE)), materializationSha256, confirmationSha256 })
  }
}

// V2 (BUB-616): a figure stays a figure, shown without another publisher's mark or a cut-off edge.
export function cleanPictures({ bundle, plan, fixed, skipped }) {
  const cleaned = []
  for (const finding of plan.pictures) {
    const at = file => path.join(bundle, file)
    const read = file => (existsSync(at(file)) ? readJson(at(file)) : null)
    const refused = plan.pictures.filter(entry => entry.detail?.mediaId === finding.detail?.mediaId).length > 1 ? '同一张图写了两条，合成一条'
      : ![EVIDENCE_FILE, CONFIRMATION_FILE].every(file => existsSync(at(file))) ? '这份卷没有封存 OCR 证据，证明不了图里的字' : boundToSource(bundle, { confirmationKept: true })
    const planned = refused ? { reason: refused } : planCleanPicture({ materialization: read(MATERIALIZATION_FILE), evidence: read(EVIDENCE_FILE),
      sourceBytes: document => readFileSync(at(`source/${document.documentId}.pdf`)), redrawnBytes: file => readFileSync(file) }, finding)
    if (planned.reason) { skipped.push({ key: finding.key, reason: planned.reason }); continue }
    // The import cuts every figure again (BUB-635); that cut leaves the paper when another picture takes its place.
    const old = read(MATERIALIZATION_FILE).media.find(entry => entry.mediaId === finding.detail.mediaId).displayVariant?.path
    const removed = old && old !== planned.path ? [old] : []
    for (const file of removed) rmSync(at(file))
    writeFileSync(at(planned.path), planned.bytes)
    writeSource(bundle, { materialization: planned.materialization, confirmation: null, review: read(REVIEW_FILE) })
    fixed.push(finding.key)
    cleaned.push({ key: finding.key, reason: planned.basis, mediaId: finding.detail.mediaId, added: [planned.path], removed, targets: [planned.path] })
  }
  return cleaned
}

// V3 (BUB-619): a picture that can be native is drawn as a figure block, and lectures may point at its parts.
export function drawFigures({ bundle, plan, documents, fixed, skipped }) {
  const drawn = []
  for (const finding of plan.figures) {
    const read = file => readJson(path.join(bundle, file))
    const refused = plan.figures.filter(entry => entry.detail?.mediaId === finding.detail?.mediaId).length > 1 ? '同一张图写了两条，合成一条'
      : boundToSource(bundle, { confirmationKept: true })
    const planned = refused ? { reason: refused } : planFigureBlock({ materialization: read(MATERIALIZATION_FILE), documents, readBlock: readJson,
      readFile: file => readFileSync(path.join(bundle, file)) }, finding)
    if (planned.reason) { skipped.push({ key: finding.key, reason: planned.reason }); continue }
    if (planned.picture) writeFileSync(path.join(bundle, planned.picture.path), planned.picture.bytes)
    writeSource(bundle, { materialization: planned.materialization, confirmation: null, review: read(REVIEW_FILE) })
    for (const name of planned.lectures) documents[name] = planned.documents[name]
    fixed.push(finding.key)
    drawn.push({ key: finding.key, reason: finding.detail.reason, mediaId: finding.detail.mediaId, lectures: planned.lectures, ...(planned.picture && { added: [planned.picture.path] }), targets: [`/media/${finding.detail.mediaId}/figureBlock`] })
  }
  return drawn
}

// M1: an underline that no question uses comes off; the words under it stay.
export function cutUnderlines({ bundle, plan, fixed, skipped }) {
  const cut = []
  for (const finding of plan.underlines) {
    const read = file => readJson(path.join(bundle, file))
    const refused = !existsSync(path.join(bundle, CONFIRMATION_FILE)) ? '这份卷没有封存 OCR 确认稿，画线不在这里，交人工' : boundToSource(bundle, { groupsKept: true })
    const planned = refused ? { reason: refused } : planStrayUnderline({ materialization: read(MATERIALIZATION_FILE), confirmation: read(CONFIRMATION_FILE) }, finding)
    const reason = planned.reason ?? judgedPartChanged(bundle, planned.confirmation)
    if (reason) { skipped.push({ key: finding.key, reason }); continue }
    writeSource(bundle, { materialization: read(MATERIALIZATION_FILE), confirmation: planned.confirmation, review: read(REVIEW_FILE) })
    fixed.push(finding.key)
    cut.push({ key: finding.key, reason: finding.detail.reason, text: finding.detail.text, targets: [planned.target] })
  }
  return cut
}

// S9 (BUB-640): a title or section head sealed as another role gets its own; no text moves.
export function markHeadings({ bundle, plan, fixed, skipped }) {
  const marked = []
  for (const finding of plan.headings) {
    // A paper made from a Word file has no OCR confirmation, and writeSource binds its records to one.
    const refused = existsSync(path.join(bundle, CONFIRMATION_FILE)) ? boundToSource(bundle, { confirmationKept: true })
      : '这份卷没有封存 OCR 确认稿，这条返修还改不了，交人工'
    const planned = refused ? { reason: refused } : planHeadingRole({ materialization: readJson(path.join(bundle, MATERIALIZATION_FILE)),
      joined: new Set(joinedBlocks(bundle).flat()) }, finding)
    if (planned.reason) { skipped.push({ key: finding.key, reason: planned.reason }); continue }
    writeSource(bundle, { materialization: planned.materialization, confirmation: null, review: readJson(path.join(bundle, REVIEW_FILE)), cut: planned.target })
    const summariesFile = path.join(bundle, SUMMARIES_FILE)
    if (existsSync(summariesFile)) writeFileSync(summariesFile, jsonText(withoutSummary(readJson(summariesFile), planned.blockId)))
    fixed.push(finding.key)
    marked.push({ key: finding.key, reason: finding.detail.reason, change: planned.change, paragraphs: true, targets: [planned.target] })
  }
  return marked
}

const hasBlockPointer = value => (typeof value === 'string' ? BLOCK_POINTER.test(value)
  : value !== null && typeof value === 'object' && Object.values(value).some(hasBlockPointer))

// Why paragraphs below cannot move in this run, or null.
function movesBlocks(bundle, plan) {
  if (plan.lines.length) return '这处修复会移动正文的位置，和改回错行分两轮做'
  const naming = jsonFiles(bundle).filter(file => ![REVIEW_FILE, OCR_REPORT_FILE].includes(file) && !file.startsWith('signals/') && !file.startsWith('products/')
    && hasBlockPointer(readJson(path.join(bundle, file))))
  return naming.length ? `${naming.join('、')} 按位置指着正文段落，移动后会错位，交人工` : null
}

export function tablesFromImages({ bundle, plan, documents, fixed, skipped }) {
  if (!plan.images.length) return []
  const at = file => path.join(bundle, file)
  const refuse = reason => { skipped.push(...plan.images.map(finding => ({ key: finding.key, reason }))); return [] }
  if (![EVIDENCE_FILE, CONFIRMATION_FILE].every(file => existsSync(at(file)))) return refuse('这份卷没有封存 OCR 证据，证明不了图里的字')
  const bound = boundToSource(bundle)
  if (bound) return refuse(bound)
  // Paragraphs move the blocks below them; only the review and the correction report follow.
  if (plan.images.some(finding => finding.detail?.paragraphs)) {
    const moves = movesBlocks(bundle, plan)
    if (moves) return refuse(moves)
  }
  const materialization = readJson(at(MATERIALIZATION_FILE))
  const { next, tables, refused } = planTableImages({ materialization, evidence: readJson(at(EVIDENCE_FILE)),
    confirmation: readJson(at(CONFIRMATION_FILE)), review: readJson(at(REVIEW_FILE)), documents,
    report: existsSync(at(OCR_REPORT_FILE)) ? readJson(at(OCR_REPORT_FILE)) : null,
    summaries: existsSync(at(SUMMARIES_FILE)) ? readJson(at(SUMMARIES_FILE)) : null }, plan.images)
  skipped.push(...refused)
  if (!next) return []
  const judged = judgedPartChanged(bundle, next.confirmation)
  if (judged) return refuse(judged)
  writeSource(bundle, next)
  if (tables.some(table => table.blocks)) {
    if (next.report) writeFileSync(at(OCR_REPORT_FILE), jsonText(next.report))
    if (next.summaries) writeFileSync(at(SUMMARIES_FILE), jsonText(next.summaries))
  }
  return tables.map(({ key, mediaId, groupIndex, finalIndex, declaration, basis, blocks }) => {
    const stem = mediaId.replaceAll(':', '__')
    const removed = readdirSync(at(MEDIA_DIRECTORY)).filter(name => name.startsWith(`${stem}.`) || name.startsWith(`${stem}--`))
      .map(name => `${MEDIA_DIRECTORY}/${name}`)
    const variant = materialization.media.find(entry => entry.mediaId === mediaId).displayVariant?.path
    if (variant && !removed.includes(variant)) removed.push(variant)
    for (const file of removed) rmSync(at(file))
    fixed.push(key)
    return { key, reason: declaration?.basis ?? basis, mediaId, removed, paragraphs: Boolean(blocks), targets: (blocks ?? [null]).map((_, index) => `/groups/${groupIndex}/blocks/${finalIndex + index}`) }
  })
}

// Table rows confirmed as running text become a table (lib-text-table.mjs); the confirmation is only read.
export function tablesFromText({ bundle, plan, documents, fixed, skipped }) {
  const findings = plan.textTables ?? []
  if (!findings.length) return []
  const at = file => path.join(bundle, file)
  const read = file => (existsSync(at(file)) ? readJson(at(file)) : null)
  const refuse = reason => { skipped.push(...findings.map(finding => ({ key: finding.key, reason }))); return [] }
  if (![EVIDENCE_FILE, CONFIRMATION_FILE].every(file => existsSync(at(file)))) return refuse('这份卷没有封存 OCR 证据，证明不了表格的字')
  if (plan.text.length || plan.spelling.length) return refuse('改字和改表格要分两轮做')
  const blocked = boundToSource(bundle, { confirmationKept: true }) ?? movesBlocks(bundle, plan)
  if (blocked) return refuse(blocked)
  // A sidecar which names one of the paragraphs would be left pointing at nothing.
  const own = new Set([MATERIALIZATION_FILE, REVIEW_FILE, OCR_REPORT_FILE, SUMMARIES_FILE, SEARCH_METADATA_FILE])
  const quoting = jsonFiles(bundle).filter(file => !own.has(file) && !file.startsWith('signals/') && !file.startsWith('products/')).map(file => readJson(at(file)))
  const { next, tables, refused } = planTextTables({ materialization: read(MATERIALIZATION_FILE), evidence: read(EVIDENCE_FILE),
    confirmation: read(CONFIRMATION_FILE), review: read(REVIEW_FILE), report: read(OCR_REPORT_FILE), summaries: read(SUMMARIES_FILE), documents, quoting }, findings)
  skipped.push(...refused)
  if (!next) return []
  writeSource(bundle, { materialization: next.materialization, confirmation: null, review: next.review })
  if (next.report) writeFileSync(at(OCR_REPORT_FILE), jsonText(next.report))
  if (next.summaries) writeFileSync(at(SUMMARIES_FILE), jsonText(next.summaries))
  return tables.map(({ key, basis, pointer, blockIds, retiredCorrections, removedSummaries, reviewNotes }) => {
    fixed.push(key)
    return { key, reason: basis, paragraphs: true, blockIds, retiredCorrections, removedSummaries, ...(reviewNotes ? { reviewNotes } : {}), targets: [pointer] }
  })
}

// The server replays such a transcript from the confirmed page, so a shorter one cannot be sealed: O3 takes the notes
// out of it in the text review instead (cutAsCorrection, BUB-675).
const replaysTranscript = materialization => materialization.schemaVersion === 'nck1-source-materialization-v10' || Boolean(materialization.listeningSourceDecision)
const REPLAYED = '这份卷的听力原文由服务器照确认稿重放（listeningSourceDecision），截不了；混进去的中文说明、词注改用 O3.spliced-text'

// A transcript that ran on into the answer notes ends where the recording does (lib-transcript-tail.mjs).
export function cutTranscriptTails({ bundle, plan, documents, fixed, skipped }) {
  const cut = []
  for (const finding of plan.tails) {
    const at = file => path.join(bundle, file)
    const refused = !existsSync(at(CONFIRMATION_FILE)) ? '这份卷没有原卷确认稿，证明不了多出的是哪几行'
      : replaysTranscript(readJson(at(MATERIALIZATION_FILE))) ? REPLAYED : boundToSource(bundle, { confirmationKept: true })
    const planned = refused ? { reason: refused } : planTranscriptTail({ materialization: readJson(at(MATERIALIZATION_FILE)),
      confirmation: readJson(at(CONFIRMATION_FILE)), review: readJson(at(REVIEW_FILE)), analysis: documents['analysis-listening.json'] ?? null }, finding)
    if (planned.reason) { skipped.push({ key: finding.key, reason: planned.reason }); continue }
    writeSource(bundle, { materialization: planned.materialization, confirmation: null, review: planned.review, cut: planned.pointer })
    if (planned.analysis) documents['analysis-listening.json'] = planned.analysis
    cut.push({ key: finding.key, reason: finding.detail.reason, removedLines: planned.removed, targets: [planned.pointer] })
    fixed.push(finding.key)
  }
  return cut
}

// A model essay stored under the wrong writing task gives way to the one the paper prints (lib-misplaced-essay.mjs).
export function putEssays({ bundle, plan, documents, fixed, skipped }) {
  const put = []
  const read = file => (existsSync(path.join(bundle, file)) ? readJson(path.join(bundle, file)) : null)
  for (const finding of plan.essays.filter(entry => entry.ruleId === MISPLACED_ESSAY_RULE)) {
    const refused = !read(CONFIRMATION_FILE) ? '这份卷没有原卷确认稿，证明不了范文印的是什么'
      : read(WRITING_GIVENS_REVIEW_FILE) ? '作文框给定内容绑着旧的写作题，交人工' : boundToSource(bundle, { confirmationKept: true })
    const planned = refused ? { reason: refused } : planMisplacedEssay({ materialization: read(MATERIALIZATION_FILE), confirmation: read(CONFIRMATION_FILE),
      review: read(REVIEW_FILE), report: read(OCR_REPORT_FILE), sourceReferences: read(SOURCE_REFERENCES_FILE), documents }, finding)
    if (planned.reason) { skipped.push({ key: finding.key, reason: planned.reason }); continue }
    writeSource(bundle, { materialization: planned.materialization, confirmation: null, review: planned.review })
    const { reason, ownerRef, coordinatorRef } = finding.detail
    put.push({ key: finding.key, reason, ...(ownerRef ? { ownerRef } : {}), ...(coordinatorRef ? { coordinatorRef } : {}), removedText: planned.removed, targets: [planned.pointer] })
    fixed.push(finding.key)
  }
  return put
}

// Model essays the sealed paper lost are captured again from the same page text (lib-recapture-essays.mjs).
export function recaptureEssays({ bundle, plan, fixed, skipped }) {
  const put = []
  const read = file => (existsSync(path.join(bundle, file)) ? readJson(path.join(bundle, file)) : null)
  for (const finding of plan.essays.filter(entry => entry.ruleId === RECAPTURE_ESSAYS_RULE)) {
    const refused = !read(CONFIRMATION_FILE) ? '这份卷没有原卷确认稿，证明不了范文印的是什么' : boundToSource(bundle, { confirmationKept: true })
    const planned = refused ? { reason: refused } : planRecapture({ materialization: read(MATERIALIZATION_FILE), confirmation: read(CONFIRMATION_FILE),
      review: read(REVIEW_FILE), report: read(OCR_REPORT_FILE), sourceReferences: read(SOURCE_REFERENCES_FILE),
      ...recaptureInput(bundle, readJson(path.join(bundle, 'universal-source-manifest.json'))) }, finding)
    if (planned.reason) { skipped.push({ key: finding.key, reason: planned.reason }); continue }
    if (planned.sourceChanged) writeSource(bundle, { materialization: planned.materialization, confirmation: null, review: planned.review })
    writeFileSync(path.join(bundle, SOURCE_REFERENCES_FILE), jsonText(planned.sourceReferences))
    const { reason, ownerRef, coordinatorRef } = finding.detail
    put.push({ key: finding.key, reason, ...(ownerRef ? { ownerRef } : {}), ...(coordinatorRef ? { coordinatorRef } : {}), essays: planned.essays,
      removedText: planned.removed, targets: planned.removed.map(entry => entry.pointer), added: [SOURCE_REFERENCES_FILE] })
    fixed.push(finding.key)
  }
  return put
}

// Why the start of this passage cannot change in this run, or null.
function passageHeld(bundle, plan, documents, { blockId, paragraph }) {
  if (existsSync(path.join(bundle, WRITING_GIVENS_REVIEW_FILE))) return '作文框给定内容绑着旧的正文，交人工'
  if (joinedBlocks(bundle).some(ids => ids.includes(blockId))) return '这一段已和别的段落接成一段，交人工'
  if (mentions(documents, blockId)) return '讲评引用了这一段，交人工'
  return paragraph ? movesBlocks(bundle, plan) : null
}

// Chinese hints left in a listening stem or before a passage are cut off (lib-stray-text.mjs).
export function cutStrayText({ bundle, plan, documents, fixed, skipped }) {
  const cut = []
  const at = file => path.join(bundle, file)
  for (const finding of plan.strays) {
    const refused = boundToSource(bundle, { confirmationKept: true })
    const planned = refused ? { reason: refused } : planStrayText({ materialization: readJson(at(MATERIALIZATION_FILE)), review: readJson(at(REVIEW_FILE)),
      report: existsSync(at(OCR_REPORT_FILE)) ? readJson(at(OCR_REPORT_FILE)) : null,
      summaries: existsSync(at(SUMMARIES_FILE)) ? readJson(at(SUMMARIES_FILE)) : null }, finding)
    const reason = planned.reason ?? (planned.blockId ? passageHeld(bundle, plan, documents, planned) : null)
    if (reason) { skipped.push({ key: finding.key, reason }); continue }
    writeSource(bundle, { materialization: planned.materialization, confirmation: null, review: planned.review, cut: planned.stem === undefined ? null : planned.pointer })
    if (planned.report) writeFileSync(at(OCR_REPORT_FILE), jsonText(planned.report))
    if (planned.paragraph && planned.summaries) writeFileSync(at(SUMMARIES_FILE), jsonText(planned.summaries))
    cut.push({ key: finding.key, reason: finding.detail.reason, removedText: planned.removed, paragraphs: Boolean(planned.paragraph), targets: planned.paragraph ? [] : [planned.pointer] })
    fixed.push(finding.key)
  }
  return cut
}

// Ids count from the first sentence and a clip may have reached over the lines that went, so the sentences of
// a cut transcript are the program's again (analyzeListening checks them so); words and translations stay ours.
export function realignCutSentences(bundle, lecture, cuts) {
  const pointers = new Set(cuts.flatMap(entry => entry.targets))
  const { materialization } = loadNck1ReviewSource(bundle)
  const cut = materialization.listening.transcript.filter((segment, index) => pointers.has(`/listening/transcript/${index}/text`)
    && lecture.materials?.[segment.segmentId]?.sentences)
  if (!cut.length) return []
  const aligned = alignReviewedListeningSentences(materialization, readJson(path.join(bundle, LISTENING_REVIEW_FILE)), file => readJson(path.join(bundle, file)))
  const merged = mergeListeningSentenceAnalysis(lecture, aligned)
  const said = sentences => JSON.stringify((sentences ?? []).map(({ en, zh, utf16Start, utf16End }) => [en, zh?.trim(), utf16Start, utf16End]))
  return cut.flatMap(({ segmentId }) => {
    const material = lecture.materials[segmentId]
    const { sentences } = merged.materials[segmentId]
    if (said(sentences) !== said(material.sentences)) {
      // An older split the server still accepts for these clips stays as it is.
      return sentences && sentencesFollowAlignment(material, sentences, aligned.find(({ segment }) => segment === segmentId).passes) ? []
        : [`${segmentId} 改动后重排的分句和原来的对不上`]
    }
    material.sentences = sentences
    return []
  })
}

// The config names the review policy; golden typography needs v5 (Owner 2026-12-08), and so do printed notes.
function setReviewPolicy(bundle, from, to) {
  if (from === to) return
  const configFile = path.join(bundle, 'config.json')
  const config = readJson(configFile)
  if (config.spellingReview !== from) fail('config 里的原文审查版本与审查文件不符')
  writeFileSync(configFile, jsonText({ ...config, spellingReview: to }))
}

// Text of another part of the paper, run on to a transcript or a model essay, comes off (lib-spliced-text.mjs).
export function cutSplicedTexts({ bundle, plan, documents, fixed, skipped }) {
  const cuts = []
  for (const finding of plan.spliced) {
    const at = file => path.join(bundle, file)
    const read = file => readJson(at(file))
    const replayed = TRANSCRIPT_TARGET.test(finding.detail?.jsonPointer) && replaysTranscript(read(MATERIALIZATION_FILE))
    const named = !replayed && existsSync(at(OCR_REPORT_FILE)) && read(OCR_REPORT_FILE).entries.some(entry => entry.materializationTarget?.jsonPointer === finding.detail?.jsonPointer)
    const refused = !existsSync(at(CONFIRMATION_FILE)) ? '这份卷没有原卷确认稿，证明不了多出的是哪几行'
      : named ? 'OCR 更正报告里记着这一段，交人工'
        : replayed ? null : boundToSource(bundle, { confirmationKept: true })
    const planned = refused ? { reason: refused } : planSplicedCut({ materialization: read(MATERIALIZATION_FILE),
      confirmation: read(CONFIRMATION_FILE), review: read(REVIEW_FILE), analysis: documents['analysis-listening.json'] ?? null }, finding)
    const corrected = replayed && !planned.reason ? cutAsCorrection(read(REVIEW_FILE), planned, finding.detail) : null
    if (corrected?.reason) planned.reason = corrected.reason
    // The printed essay a writing lecture carries follows by itself (followPrintedEssays); its own words do not.
    // A script run on to an essay is of course still in the listening lecture.
    const lectures = JSON.stringify(Object.entries(documents).filter(([name]) => name !== 'analysis-listening.json').map(([, { officialModelAnswer: _, ...own }]) => own))
    if (!planned.reason && planned.pointer.startsWith('/groups/') && planned.removed.some(line => line.length > 8 && lectures.includes(JSON.stringify(line).slice(1, -1)))) planned.reason = '讲评还引着要删的字，交人工'
    if (planned.reason) { skipped.push({ key: finding.key, reason: planned.reason }); continue }
    if (corrected) {
      setReviewPolicy(bundle, read(REVIEW_FILE).schemaVersion, corrected.review.schemaVersion)
      writeFileSync(at(REVIEW_FILE), jsonText(corrected.review))
    } else writeSource(bundle, { materialization: planned.materialization, confirmation: null, review: planned.review, cut: planned.pointer })
    if (planned.analysis) documents['analysis-listening.json'] = planned.analysis
    const { reason, ownerRef, coordinatorRef } = finding.detail
    cuts.push({ key: finding.key, reason, ...(ownerRef ? { ownerRef } : {}), ...(coordinatorRef ? { coordinatorRef } : {}), removedLines: planned.removed, targets: [planned.pointer] })
    fixed.push(finding.key)
  }
  return cuts
}

export function restoreLines({ bundle, plan, documents, fixed, skipped }) {
  const restored = []
  for (const finding of plan.lines) {
    const at = file => path.join(bundle, file)
    if (![EVIDENCE_FILE, CONFIRMATION_FILE].every(file => existsSync(at(file)))) {
      skipped.push({ key: finding.key, reason: '这份卷没有封存 OCR 证据，证明不了这一行原来读到什么' })
      continue
    }
    const bound = boundToSource(bundle)
    if (bound) { skipped.push({ key: finding.key, reason: bound }); continue }
    const planner = finding.ruleId === MISPLACED_LINE_RULE ? planMisplacedLine : planLineRestore
    const planned = planner({ materialization: readJson(at(MATERIALIZATION_FILE)), evidence: readJson(at(EVIDENCE_FILE)),
      confirmation: readJson(at(CONFIRMATION_FILE)), review: readJson(at(REVIEW_FILE)),
      report: existsSync(at(OCR_REPORT_FILE)) ? readJson(at(OCR_REPORT_FILE)) : null, documents,
      joins: joinedBlocks(bundle), summaries: existsSync(at(SUMMARIES_FILE)) ? readJson(at(SUMMARIES_FILE)) : null }, finding)
    const refused = planned.reason ?? (planned.confirmation && judgedPartChanged(bundle, planned.confirmation))
    if (refused) { skipped.push({ key: finding.key, reason: refused }); continue }
    if (planned.moved) {
      writeSource(bundle, planned)
      if (planned.report) writeFileSync(at(OCR_REPORT_FILE), jsonText(planned.report))
      if (planned.summaries) writeFileSync(at(SUMMARIES_FILE), jsonText(planned.summaries))
      restored.push({ key: finding.key, reason: finding.detail.reason, movedText: planned.moved, behind: planned.behind, paragraphs: true, targets: [] })
      fixed.push(finding.key)
      continue
    }
    writeSource(bundle, planned)
    writeFileSync(at(OCR_REPORT_FILE), jsonText(planned.report))
    restored.push({ key: finding.key, reason: finding.detail.reason, lines: finding.detail.lines, targets: planned.changed })
    fixed.push(finding.key)
  }
  return restored
}

// The hash swaps that follow a rebound file. A rule file may be named by the hash it was first
// written with; the file keeps its name, so a path to it does too.
export function reboundHashPairs(rebound) {
  return [...rebound.map(entry => [entry.before, entry.after]),
    ...rebound.filter(entry => entry.file.includes(entry.before)).map(entry => [entry.file.replaceAll(entry.before, entry.after), entry.file])]
}

// One single-run body paragraph as the reader sees it (spelling-review corrections applied).
// The paragraph text the lecture analysis sees (nck1AnalysisParagraphText): spelling corrections
// applied to each text run, a blank written as __N__ (grammar fill spaces it from its words). Lecture
// offsets of a joined paragraph are computed on this text. Null when a run cannot be read.
function effectiveBlockText(bundle, materialization, blockId) {
  for (const [g, group] of materialization.groups.entries()) {
    const b = group.blocks.findIndex(block => block.blockId === blockId)
    if (b < 0) continue
    const content = group.blocks[b].content ?? []
    if (!content.length || content.some(part => part.kind !== 'text' && part.kind !== 'blank_ref')) return null
    const reviewFile = path.join(bundle, REVIEW_FILE)
    const targets = existsSync(reviewFile) ? readJson(reviewFile).targets ?? [] : []
    const numbers = new Map((group.questions ?? []).map(question => [question.blankId, question.canonicalNumber]))
    const inlines = []
    for (const [index, part] of content.entries()) {
      if (part.kind === 'blank_ref') {
        if (!numbers.has(part.blankId)) return null
        inlines.push({ kind: 'blank_ref', blankId: part.blankId })
        continue
      }
      const target = targets.find(entry => entry.jsonPointer === `/groups/${g}/blocks/${b}/content/${index}/text`)
      if (target && target.before !== part.text) return null
      const text = effectiveText(part.text, target?.corrections ?? [])
      if (text === null) return null
      inlines.push({ kind: 'text', text })
    }
    return nck1AnalysisParagraphText(inlines, numbers, group.family)
  }
  return null
}

// A line-end hyphen that most likely breaks one word (「beauti- ⏎ ful」) rather than joining a
// compound (「AI- ⏎ generated」): the lower half is only a suffix. Those go to a person (Fable
// 2026-12-19, BUB-537); every other hyphen join keeps its hyphen and is listed for a spot check.
const WORD_BREAK_SUFFIX = /^(?:ful|fully|ly|tion|tions|sion|sions|ment|ments|ness|ing|ings|ed|er|ers|est|able|ible|ous|ive|ity|ities|ence|ences|ance|ances|al|ally|ic|ical|ism|ist|ists|less|ship|ure|ures|ate|ated|ates|ant|ants|ent|ents|ise|ize|ised|ized|y|ies|es|s)\b/u
export function hyphenBreak(upperText, lowerText) {
  const left = /(\p{L}+)-$/u.exec(String(upperText ?? '').trimEnd())
  const right = /^\p{Ll}[\p{L}]*/u.exec(String(lowerText ?? '').trimStart())
  if (!left || !right) return null
  return { pair: `${left[1]}- ⏎ ${right[0]}`, wordBreak: WORD_BREAK_SUFFIX.test(right[0]) }
}

function joinKind(sources, blockIds) {
  const blocks = sources.materialization.groups.flatMap(group => group.blocks)
  const pages = blockIds.map(id => blocks.find(block => block.blockId === id)?.source?.page)
  return pages.every(page => page === pages[0]) ? 'same_page' : 'cross_page'
}

// The bundle's paragraph-join review overlay with these joins added (created on first use).
// `replaces` names earlier joins the new ones absorb (a later repair extending an earlier chain,
// BUB-537); `alone` checks the new joins without the earlier ones (one pair's own proof).
function paragraphJoinReview(bundle, sourceInput, sources, joins, { replaces = [], alone = false } = {}) {
  const file = path.join(bundle, PARAGRAPH_JOIN_REVIEW_FILE)
  const existing = existsSync(file) ? readJson(file) : null
  const binding = { materializationSha256: sha256(sourceInput.materializationBytes),
    evidenceDigest: sources.evidence.evidenceDigest, confirmationSha256: sha256(sourceInput.ocrSourceBytes.confirmationBytes) }
  if (existing && Object.entries(binding).some(([key, value]) => existing[key] !== value)) fail('已有合段复核绑的不是这版材料或 OCR')
  const kept = alone ? [] : (existing?.joins ?? []).filter(join => !replaces.includes(join.joinId))
  const taken = new Set((existing?.joins ?? []).map(join => join.joinId))
  const next = id => { let n = 1; while (taken.has(`${id}:${n}`)) n += 1; taken.add(`${id}:${n}`); return `${id}:${n}` }
  const review = {
    schemaVersion: 'paragraph-join-review-v1', paperId: sources.materialization.paperId, ...binding, reviewedBy: 'import_agent',
    joins: [...kept, ...joins.map(join => ({
      joinId: join.joinId ?? next(`join:${join.groupId.split(':').at(-1)}`), groupId: join.groupId, kind: join.kind ?? joinKind(sources, join.blockIds),
      fragments: join.blockIds.map((blockId, index) => ({ blockId, itemId: join.itemIds[index] })), reason: join.reason,
      ...(join.noSpaceBefore?.length ? { noSpaceBefore: join.noSpaceBefore } : {}),
    }))],
  }
  // The adapter checks the same bytes again; fail here with the same located reason first.
  verifyParagraphJoinReview({ reviewBytes: new TextEncoder().encode(jsonText(review)), materializationBytes: sourceInput.materializationBytes,
    materialization: sources.materialization, ocrSourceBytes: sourceInput.ocrSourceBytes })
  return review
}

function writeParagraphJoinReview(bundle, sourceInput, sources, joins, options) {
  const review = paragraphJoinReview(bundle, sourceInput, sources, joins, options)
  writeFileSync(path.join(bundle, PARAGRAPH_JOIN_REVIEW_FILE), jsonText(review))
}

// Joins an earlier review overlay already made.
function reviewedJoins(bundle) {
  const file = path.join(bundle, PARAGRAPH_JOIN_REVIEW_FILE)
  return existsSync(file) ? readJson(file).joins : []
}

/**
 * BUB-537: new chains meet earlier overlay joins end to end (an earlier run skipped the pair in
 * between). Fuse them into one chain per paragraph, in reading order. Returns the joins to write
 * and the ids of the earlier joins they replace.
 */
export function fuseWithEarlierJoins(chains, earlier, position) {
  const fragments = new Map()
  const link = new Map()
  const reasons = new Map()
  const earlierOf = new Map()
  for (const join of earlier) {
    join.fragments.forEach((fragment, index) => {
      fragments.set(fragment.blockId, fragment.itemId)
      earlierOf.set(fragment.blockId, join)
      if (index) link.set(join.fragments[index - 1].blockId, fragment.blockId)
    })
  }
  for (const chain of chains) {
    chain.blockIds.forEach((blockId, index) => {
      fragments.set(blockId, chain.itemIds[index])
      if (index) link.set(chain.blockIds[index - 1], blockId)
    })
    reasons.set(chain.blockIds[0], chain)
  }
  const lowers = new Set(link.values())
  const starts = [...fragments.keys()].filter(blockId => !lowers.has(blockId)).sort((a, b) => position.get(a) - position.get(b))
  const joins = []
  const replaces = new Set()
  for (const start of starts) {
    const blockIds = [start]
    while (link.has(blockIds.at(-1))) blockIds.push(link.get(blockIds.at(-1)))
    const touched = [...new Set(blockIds.map(blockId => earlierOf.get(blockId)).filter(Boolean))]
    const fresh = chains.filter(chain => blockIds.includes(chain.blockIds[0]))
    if (!fresh.length) continue
    for (const join of touched) replaces.add(join.joinId)
    joins.push({
      joinId: touched[0]?.joinId, groupId: fresh[0].groupId, blockIds, itemIds: blockIds.map(blockId => fragments.get(blockId)),
      key: fresh.flatMap(chain => chain.keys).join(','),
      reason: [...touched.map(join => join.reason), ...fresh.flatMap(chain => chain.reasons)].join('；'),
    })
  }
  return { joins, replaces: [...replaces] }
}

// The fragments that take no space before them. Breaks proved in this run are read from their text;
// an earlier join's breaks stay as reviewed, so text the lectures already point into never moves.
export function tightBreakIndexes(blockIds, { earlier, provedBreaks, textOf }) {
  const key = (upper, lower) => `${upper}\u0000${lower}`
  const marked = new Set(earlier.flatMap(join => (join.noSpaceBefore ?? [])
    .map(index => key(join.fragments[index - 1].blockId, join.fragments[index].blockId))))
  return blockIds.flatMap((blockId, index) => {
    if (!index) return []
    const at = key(blockIds[index - 1], blockId)
    if (marked.has(at)) return [index]
    if (!provedBreaks.has(at)) return []
    const [left, right] = [textOf(blockIds[index - 1]), textOf(blockId)]
    return left !== null && right !== null && isTightBreak(left.trimEnd(), right.trimStart()) && !/\s$/u.test(left) && !/^\s/u.test(right) ? [index] : []
  })
}

// S2: a same-page (or cross-page) hard line wrap the detector proves from the OCR line boxes.
function verifyLineWrapSplit(detected, finding) {
  const [left, right, ...rest] = String(finding.excerpt ?? '').split('⏎').map(text => text.replace(/\s+/gu, ''))
  if (!left || !right || rest.length) return { reason: '走查没给出断开处的前后文' }
  const hits = detected.found.filter(entry => entry.upperTail.replace(/\s+/gu, '').endsWith(left)
    && entry.lowerHead.replace(/\s+/gu, '').startsWith(right))
  if (hits.length === 1) return { groupId: hits[0].groupId, blockIds: hits[0].blockIds, reason: `${hits[0].kind === 'same-page' ? '同页硬换行' : '跨页续段'}：「${hits[0].merged.slice(0, 48)}」` }
  if (hits.length) return { reason: '断开处在源稿里出现不止一次' }
  const refused = detected.rejected.find(entry => entry.upperTail.replace(/\s+/gu, '').endsWith(left)
    && entry.lowerHead.replace(/\s+/gu, '').startsWith(right))
  return { reason: refused ? `检测不认这是硬换行：${refused.reason}` : '源稿里没找到这两段相邻的段落' }
}

// S1/S2 joins proved by the OCR line boxes, or by the Owner's word (S1 with detail.ownerRef); W8 checked against them. Returns the joins made.
// Pairs that share a paragraph chain into one join (a paragraph OCR split into many lines).
function applyStructureRepairs({ bundle, plan, documents, fixed, skipped, owner }) {
  if (!plan.structure.length) return []
  const { sourceInput } = loadNck1ReviewSource(bundle, { preparingSpelling: true })
  const parse = bytes => JSON.parse(Buffer.from(bytes).toString('utf8'))
  const sources = { materialization: parse(sourceInput.materializationBytes),
    evidence: parse(sourceInput.ocrSourceBytes.evidenceBytes), confirmation: parse(sourceInput.ocrSourceBytes.confirmationBytes) }
  // S2 needs the detector; an S1 that the cross-page check cannot prove tries it too (a same-page
  // wrap the page shows as a lowercase continuation, Fable 2026-12-19, BUB-537).
  const detected = plan.structure.some(finding => finding.ruleId !== 'W8.paragraph-not-split') ? detect(sources) : null
  const earlier = reviewedJoins(bundle)
  // A block inside an earlier join, or at the wrong end of one, cannot take a new neighbour.
  const lastOf = new Map(earlier.map(join => [join.fragments.at(-1).blockId, join]))
  const firstOf = new Map(earlier.map(join => [join.fragments[0].blockId, join]))
  const inEarlier = new Set(earlier.flatMap(join => join.fragments.map(fragment => fragment.blockId)))
  const position = new Map(sources.materialization.groups.flatMap(group => group.blocks.map((block, index) => [block.blockId, index])))
  const itemOf = blockId => {
    const block = sources.materialization.groups.flatMap(group => group.blocks).find(entry => entry.blockId === blockId)
    return blockItem(sources, block)?.item.itemId
  }
  const pairs = []
  for (const finding of plan.structure) {
    if (finding.ruleId === 'W8.paragraph-not-split') {
      const verdict = verifyParagraphNotSplit(sources, finding)
      if (verdict.verdict === 'split') owner.push({ key: finding.key, reason: verdict.reason })
      else skipped.push({ key: finding.key, reason: verdict.reason })
      continue
    }
    // An ownerRef asks for the approved join alone: a refusal there never falls back to the layout proofs.
    const approved = finding.detail?.ownerRef !== undefined
    let pair = approved ? verifyApprovedJoin(sources, finding, { wrapReason: verifyLineWrapSplit(detected, finding).reason })
      : verifySameRowSplit(sources, finding)
        ?? (finding.ruleId === 'S2.line-wrap-split' ? verifyLineWrapSplit(detected, finding) : verifyParagraphJoin(sources, finding))
    if (!approved && !pair.groupId && finding.ruleId === 'S1.paragraph-split') {
      const wrap = verifyLineWrapSplit(detected, finding)
      if (wrap.groupId) pair = wrap
    }
    if (!pair.groupId) { skipped.push({ key: finding.key, reason: pair.reason }); continue }
    const { mainLine, reason: mainLineReason } = joinMainLine(finding)
    if (mainLineReason) { skipped.push({ key: finding.key, reason: mainLineReason }); continue }
    pair.itemIds = pair.blockIds.map(itemOf)
    const [upper, lower] = pair.blockIds
    if ((inEarlier.has(upper) && !lastOf.has(upper)) || (inEarlier.has(lower) && !firstOf.has(lower))
      || (lastOf.has(upper) && lastOf.get(upper) === firstOf.get(lower))) {
      skipped.push({ key: finding.key, reason: '这两段已经在合段复核里' }); continue
    }
    // The page and the phone report the same break: one join answers both.
    const twin = pairs.find(entry => entry.blockIds[1] === pair.blockIds[1])
    if (twin) {
      twin.keys.push(finding.key)
      if (mainLine && twin.mainLine && digestJson(mainLine) !== digestJson(twin.mainLine)) twin.mainLineConflict = true
      twin.mainLine ??= mainLine
      continue
    }
    // A line-end hyphen keeps its hyphen and joins with no space (「AI-generated」); one that
    // only breaks a word before a suffix goes to a person (Fable 2026-12-19, BUB-537).
    const hyphen = hyphenBreak(effectiveBlockText(bundle, sources.materialization, pair.blockIds[0]),
      effectiveBlockText(bundle, sources.materialization, pair.blockIds[1]))
    if (hyphen?.wordBreak) {
      owner.push({ key: finding.key, reason: `行末连字符像是把一个词断开了（${hyphen.pair}），不自动合，交人工看` })
      continue
    }
    try { paragraphJoinReview(bundle, sourceInput, sources, [pair], { alone: true }) } catch (error) {
      skipped.push({ key: finding.key, reason: error.rule === 'F5.plain'
        ? '段落里有强调标记、图或没有文字，合段不收' : `合段复核不收：${error.message}` })
      continue
    }
    if (hyphen) pair.reason = `${pair.reason}（行末连字符保留：${hyphen.pair}）`
    pairs.push({ ...pair, mainLine, keys: [finding.key] })
  }
  for (const pair of pairs.filter(entry => entry.mainLineConflict)) {
    skipped.push(...pair.keys.map(key => ({ key, reason: '同一处断点给了两份不同的压短主线，不合' })))
    pairs.splice(pairs.indexOf(pair), 1)
  }
  for (const pair of pairs.filter(entry => entry.mainLine)) {
    pair.reason = `${pair.reason}（完形主线压短：${pair.mainLine.text}；审过：${pair.mainLine.reviewedBy}）`
  }
  // An earlier join reads as one paragraph under its first block: its whole joined text.
  const textOf = blockId => effectiveBlockText(bundle, sources.materialization, blockId)
  const joinedText = join => join.fragments.map(fragment => textOf(fragment.blockId))
    // As compiled: a space at every break without whitespace, except those the review marks.
    .reduce((left, right, index) => (left === null || right === null ? null
      : `${left}${needsJoinSpace(left, right, { hyphen: join.noSpaceBefore?.includes(index) ?? false }) ? ' ' : ''}${right}`))
  const seeded = new Map(earlier.map(join => [join.fragments[0].blockId, join]))
  // A pair continuing an earlier join is a pair between the two kept blocks.
  const keptOf = blockId => (lastOf.get(blockId)?.fragments[0].blockId ?? blockId)
  const chained = chainJoinPairs(pairs.map(pair => ({ ...pair, blockIds: [keptOf(pair.blockIds[0]), pair.blockIds[1]],
    itemIds: [lastOf.has(pair.blockIds[0]) ? itemOf(keptOf(pair.blockIds[0])) : pair.itemIds[0], pair.itemIds[1]] })), { position, documents,
    textOf: blockId => (seeded.has(blockId) ? joinedText(seeded.get(blockId)) : textOf(blockId)) })
  for (const name of Object.keys(documents)) documents[name] = chained.documents[name]
  owner.push(...chained.owner)
  fixed.push(...chained.fixed)
  // Chains were built between kept blocks, for the lecture offsets. The joins themselves come from
  // the proved pairs, by their own blocks, fused with the earlier joins they touch.
  const accepted = new Set(chained.fixed)
  const proved = pairs.filter(pair => pair.keys.every(key => accepted.has(key)))
    .map(pair => ({ groupId: pair.groupId, blockIds: pair.blockIds, itemIds: pair.itemIds, keys: pair.keys, reasons: [pair.reason] }))
  const fused = fuseWithEarlierJoins(proved, earlier, position)
  const provedBreaks = new Set(proved.map(pair => pair.blockIds.join('\u0000')))
  const joins = fused.joins.map(join => {
    const noSpaceBefore = tightBreakIndexes(join.blockIds, { earlier, provedBreaks, textOf })
    return { ...join, kind: joinKind(sources, join.blockIds), ...(noSpaceBefore.length ? { noSpaceBefore } : {}) }
  })
  if (!joins.length) return []
  // ADR-0031: joins go into the review overlay, never into the materialization bytes,
  // so every materialization version (v4…v16, confirmation v2 or v3) can carry them.
  writeParagraphJoinReview(bundle, sourceInput, sources, joins, { replaces: fused.replaces })
  const summariesFile = path.join(bundle, SUMMARIES_FILE)
  if (existsSync(summariesFile)) {
    let summaries = readJson(summariesFile)
    for (const join of joins) for (const dropped of join.blockIds.slice(1)) summaries = mergeParagraphSummaries(summaries, join.blockIds[0], dropped)
    writeFileSync(summariesFile, jsonText(summaries))
  }
  // breaks: the breaks this run joined (an earlier join's own breaks are not counted again).
  return joins.map(({ key, groupId, itemIds, blockIds, kind, reason }) => ({ key, groupId, itemIds, blockIds, kind, reason,
    breaks: blockIds.slice(1).filter((blockId, index) => provedBreaks.has(`${blockIds[index]}\u0000${blockId}`)).length }))
}

// One extra page per large edition, declared for one paper; more than that is asked for each time.
export function declaredPageLimits(value = {}) {
  const allowed = { largeCompletePageLimit: 13, largeNoListeningPageLimit: 11 }
  for (const [key, limit] of Object.entries(value)) if (allowed[key] !== limit) fail('大字版加页只接受大字全卷 13、大字无听力 11')
  return value
}

// BUB-686: a repair prints the paper again anyway, so an old saved plan which leaves a section
// heading alone at the foot of a page is revised here. What cannot move within the page limit
// keeps its layout and is named in the receipt. BUB-688: so is a plan made before the
// heading+figure rule, which left most of a page empty; `beforeDir` gets those PDFs without it.
function moveStrandedHeadings(bundle, stranded, headingFigures, beforeDir) {
  const run = spawnSync(process.execPath, [path.join(import.meta.dirname, 'freeze-products.mjs'), '--keep-headings',
    '--paper-dir', bundle, '--stranded', stranded.join(','), '--heading-figure', headingFigures.join(','), '--before-dir', beforeDir], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' })
  if (run.status !== 0) fail(`页底标题重排失败（退出 ${run.status}）`)
  const report = lastJson(run.stdout)
  if (report.revised.length) {
    rmSync(path.join(bundle, 'products'), { recursive: true, force: true })
    const again = freezeWithReplan(bundle)
    if (again.replanned.length) fail(`页底标题重排后 PDF 排不下：${again.replanned.join('、')}`)
  }
  return report
}

// Page counts of a freeze as they were before any heading moved.
export const reflowedPages = (pages, pagesBeforeHeadings = {}) => Object.fromEntries(Object.entries(pages)
  .map(([name, count]) => [name, pagesBeforeHeadings[name.replace(/\.pdf$/u, '')] ?? count]))

// The printed characters without page numbers and spacing, in no order: another font size wraps table
// cells and paired options elsewhere, and pdftotext then reads the same text in another order. A lost,
// repeated or changed character still shows.
const printedText = text => text.replace(/英语试题\s*第\s*\d+\s*页\s*[（(]\s*共\s*\d+\s*页\s*[）)]/gu, '').replace(/\s+/gu, '').split('').sort().join('')
export const samePrintedText = (a, b) => printedText(a) === printedText(b)
const pdfText = file => execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

/**
 * Editions whose page count changed without leave. `headingFigure` rows are editions replanned
 * with the heading+figure rule (BUB-688): `before` is their page count without the rule, and
 * `sameText` whether both PDFs print the same characters. Such an edition may lose the empty page
 * and nothing else.
 */
export function changedPages({ before, reflowed, after, headingFigure = [] }) {
  const rows = new Map(headingFigure.map(row => [`${row.edition}.pdf`, row]))
  return Object.keys(before).filter(name => Object.hasOwn(after, name)).flatMap((name) => {
    const row = rows.get(name)
    if (!row) return before[name] === reflowed[name] ? [] : [{ name, from: before[name], to: reflowed[name] }]
    if (!row.sameText) return [{ name, from: before[name], to: after[name], reason: '正文不同' }]
    if (reflowed[name] === before[name] || after[name] === before[name] || (row.pageCount.before === before[name] && after[name] < before[name])) return []
    return [{ name, from: before[name], to: after[name] }]
  })
}

function freezeAndCheck({ bundle, sealed, base, applied, pageLimits, freeze }) {
  const listPdfs = () => Object.fromEntries(readdirSync(path.join(bundle, 'products')).filter(name => name.endsWith('.pdf'))
    .map(name => [name, pdfPages(path.join(bundle, 'products', name))]))
  const before = listPdfs()
  // Search metadata is not printed, nor are a new clip and its sentence times: a run that changed nothing else
  // keeps the sealed PDFs byte for byte. An old lecture PDF would print the lecture, so it is made again.
  const samePaper = !applied.changes.length && !applied.joins.length && !applied.answerItems.length && !applied.givensAdded && !applied.restored.length
  const newClipsOnly = samePaper && !applied.labels.length && !applied.notes.length && applied.newClips > 0 && !before['analysis.pdf']
    && applied.lectureFiles.every(file => file === LISTENING_STAGED_ANALYSIS_FILE_NAME)
  const metadataOnly = newClipsOnly || (samePaper && applied.labels.length > 0 && !applied.lectureFiles.length && !applied.listeningChanged && !applied.notes.length)
  // The PDFs name the files they were made from, so that list is written again beside the same bytes, as for a new lecture.
  if (newClipsOnly) {
    const kept = spawnSync(process.execPath, [path.join(import.meta.dirname, 'freeze-products.mjs'), '--paper-dir', bundle,
      '--replay-references-from-revision', base.id], { stdio: ['ignore', 'ignore', 'inherit'] })
    if (kept.status !== 0) fail(`保留原 PDF 失败（退出 ${kept.status}）`)
  }
  // Early answer sidecars do not name their producer, and a fresh freeze has no sealed base to replay them from.
  if (!metadataOnly && nameReferencesProducer(bundle)) applied.reboundFiles.push(SOURCE_REFERENCES_FILE)
  if (!metadataOnly) rmSync(path.join(bundle, 'products'), { recursive: true })
  const { replanned, extraPages, strandedHeadings, headingFigures, pagesBeforeHeadings } = metadataOnly
    ? { replanned: [], extraPages: [], strandedHeadings: [], headingFigures: [] } : freezeWithReplan(bundle, pageLimits, freeze)
  // Page counts are compared before headings move: that step may add a page within the limit.
  const reflowed = reflowedPages(listPdfs(), pagesBeforeHeadings)
  let headings = null
  if (strandedHeadings.length || headingFigures.length) {
    const beforeDir = mkdtempSync(path.join(tmpdir(), 'eqb-heading-figure-'))
    try {
      headings = moveStrandedHeadings(bundle, strandedHeadings, headingFigures, beforeDir)
      headings.headingFigure = headings.headingFigure.map(row => ({ ...row, sameText: samePrintedText(
        ...[beforeDir, path.join(bundle, 'products')].map(dir => pdfText(path.join(dir, `${row.edition}.pdf`)))) }))
    } finally { rmSync(beforeDir, { recursive: true, force: true }) }
    if (!Object.values(headings).some(rows => rows.length)) headings = null
  }
  const after = listPdfs()
  // The receipt says so when the freeze dropped an old listening-only lecture PDF.
  const analysisRetired = !newClipsOnly && analysisPdfRetired(before, after, buildLocalReviewProjection(bundle))
  const expected = Object.keys(before).filter(name => !(analysisRetired && name === 'analysis.pdf'))
  if (JSON.stringify(Object.keys(after).sort()) !== JSON.stringify(expected.sort())) fail('重冻后的 PDF 款式与原版不同')
  // A run that only moves clips prints the same words; the lecture PDF then changes pages only because its layout is newer (BUB-682).
  const clipsOnly = applied.listeningChanged && !applied.restoredListening && !applied.changes.length && !applied.answerItems.length && applied.lectureFiles.every(name => name === 'analysis-listening.json')
  const moved = changedPages({ before, reflowed, after, headingFigure: headings?.headingFigure })
    .filter(({ name }) => !(clipsOnly && name === 'analysis.pdf'))
  const lostText = moved.filter(({ reason }) => reason)
  if (lostText.length) fail(`小标题配图重排前后正文不同：${lostText.map(({ name }) => name).join('，')}`)
  // A joined paragraph, a restored line, a table that was a picture or an added given line may reflow; a run that also edits text must keep every page.
  if (moved.length && ((!applied.joins.length && !applied.givensAdded && !applied.restored.length) || applied.changes.length)) fail(`重冻后页数变了：${moved.map(({ name, from, to }) => `${name} ${from}→${to}`).join('，')}`)
  const { manifest } = prepareReviewPush(bundle, { expectedBaseRevisionId: base.id })
  if (manifest.visibleStructureDigest !== base.manifest.visibleStructureDigest) fail('题目结构发生变化')
  if (!applied.changes.length && !applied.joins.length && !applied.givensAdded && !applied.restored.length) {
    for (const key of ['sourceDigest', 'candidateDigest']) if (manifest[key] !== base.manifest[key]) fail(`${key} 发生变化`)
  }
  const baseFiles = new Map(base.manifest.files.map(file => [file.path, file.sha256]))
  const changed = manifest.files.filter(file => baseFiles.get(file.path) !== file.sha256).map(file => file.path)
  const removed = [...baseFiles.keys()].filter(file => !manifest.files.some(entry => entry.path === file)
    && !(analysisRetired && file === 'products/analysis.pdf') && !applied.restored.some(entry => entry.removed?.includes(file)) && !applied.evidenceFiles.includes(file))
  // An older sidecar holds its answer figures inside the JSON; the push stores the same bytes as files
  // named by their hash.
  const sidecar = existsSync(path.join(sealed, SOURCE_REFERENCES_FILE)) ? readJson(path.join(sealed, SOURCE_REFERENCES_FILE)) : null
  const detached = new Set(sidecar ? sourceReferenceFigures(sidecar).filter(({ figure }) => !isDetachedSourceReferenceRaster(figure.raster))
    .map(({ figure }) => sourceReferenceFigurePath(figure.raster.sha256)) : [])
  const declared = file => file.startsWith('products/') || (applied.reboundFiles.includes(SOURCE_REFERENCES_FILE) && detached.has(file)) || applied.lectureFiles.includes(file)
    || (applied.answerItems.length && file === ANSWER_CORRECTIONS_FILE)
    || ((applied.changes.length || applied.joins.length) && file === REVIEW_FILE) || applied.reboundFiles.includes(file)
    || (applied.joins.length && [PARAGRAPH_JOIN_REVIEW_FILE, SUMMARIES_FILE].includes(file))
    || (applied.restored.length && [MATERIALIZATION_FILE, CONFIRMATION_FILE, REVIEW_FILE, OCR_REPORT_FILE, PARAGRAPH_JOIN_REVIEW_FILE, LISTENING_INSTRUCTION_CORRECTION_FILE, WRITING_GIVENS_REVIEW_FILE, ANSWER_CORRECTIONS_FILE].includes(file))
    || applied.restored.some(entry => entry.added?.includes(file)) || (applied.restored.some(entry => entry.paragraphs) && file === SUMMARIES_FILE)
    || (applied.givensAdded && file === WRITING_GIVENS_REVIEW_FILE)
    || (applied.recordingChecked && file === LISTENING_RECORDING_CHECK_FILE)
    || (applied.listeningChanged && file === LISTENING_REVIEW_FILE) || applied.evidenceFiles.includes(file)
    || (applied.policyUpgraded && file === 'config.json')
    || ((replanned.length || extraPages.length || headings?.revised.length) && file === PAPER_PAGINATION_PLAN_FILE_NAME)
  const unexpected = [...changed.filter(file => !declared(file)), ...removed]
  if (unexpected.length) fail(`返修改到了不该改的文件：${unexpected.join('，')}`)

  const local = { ...manifest, manifest, id: 'rev-local-repair', reviewKind: 'candidate',
    rendererBuildId: manifest.producerBuildId, evidenceBase: { revision: base, directory: sealed } }
  const projection = finalizeProjection(bundle, local)
  if (projection.ocrCorrectionReport) {
    validateAgentOcrCorrectionReceipt(projection.ocrCorrectionReport, readJson(path.join(sealed, 'signals/agent-proofreading-receipt.json')),
      JSON.parse(Buffer.from(projection.sourceInput.materializationBytes).toString('utf8')))
  }
  const inventory = finalizeInventory(bundle, local, projection)
  if (JSON.stringify(inventory) !== JSON.stringify(manifest.files.map(file => `${file.path}\0${file.mediaType}\0${file.role}`).sort())) {
    fail('本地 finalize 文件清单不符')
  }
  const subject = finalizeContentSubject(bundle, local, projection)
  if (!subject.ok) fail(`本地 finalize 失败：${subject.reasonCode}`)
  const answers = projection.paperAsset.answerKey?.answers ?? {}
  const missed = applied.answerItems.filter(item => answers[item.questionId]?.answer !== item.correctedAnswer)
  if (missed.length) fail(`本地投影的生效答案没变：${missed.map(item => item.questionId).join('，')}`)
  return { manifest, changed, pdfPages: { before, after }, replanned, extraPages, headings, analysisRetired }
}

const joinedBreaksOf = joins => (joins ?? []).reduce((sum, join) => sum + (join.breaks ?? join.blockIds.length - 1), 0)

/** What the soft-publish receipt says, on this command's result; `unfinished` are commands still to run (BUB-384). */
export function recordPublication(result, published) {
  result.softPublished = published.outcome === 'done'
  if (published.result?.operationId) result.operationId = published.result.operationId
  if (published.unfinished?.length) result.unfinished = published.unfinished
  return result
}

/** Early imports (2026-04 绍兴) keep the captured source under another name, which the manifest gives. Steps that rewrite it still need the usual name. */
export const materializationFileOf = bundle => existsSync(path.join(bundle, MATERIALIZATION_FILE)) ? MATERIALIZATION_FILE
  : readJson(path.join(bundle, 'universal-source-manifest.json')).materializationPath

/** @param recordingCheck a record made earlier for this old paper; it goes out with this version
 *  @param pageLimits an extra page declared for this paper's large editions, used only when the default cannot fit
 *  @param freeze stands in for freeze-products.mjs in the end-to-end check, which prints no real PDF
 *  @param afterRepairs lets that check spoil the repaired bundle, to see that the gates behind it stop */
export async function repairFromWalk({ paperId, findingsFile, round, work, dryRun = false, recordingCheck, pageLimits = {}, freeze, afterRepairs }) {
  declaredPageLimits(pageLimits)
  const bytes = readFileSync(findingsFile)
  const report = JSON.parse(bytes.toString('utf8'))
  if (report.schemaVersion !== WALK_FINDINGS_VERSION || report.paperId !== paperId) fail('走查文件版本或卷号不符')
  if (!/^rev-[a-f0-9-]{36}$/u.test(report.revisionId || '')) fail('走查文件缺少被走查的 revisionId')
  if (![1, 2].includes(round)) fail('--round 只能是 1 或 2')
  const directory = work ?? path.join(homedir(), '.cache', 'eqbank', 'repair-from-walk', paperId,
    `${report.revisionId}-r${round}-${sha256(bytes).slice(7, 19)}`)
  const resultFile = path.join(directory, 'result.json')
  const identity = { paperId, baseRevisionId: report.revisionId, walkFindingsSha256: sha256(bytes), round }
  const requestFile = path.join(directory, 'request.json')
  if (existsSync(requestFile) && JSON.stringify(readJson(requestFile)) !== JSON.stringify(identity)) {
    fail('工作目录属于另一份走查输入，换一个 --work 目录')
  }
  const done = readUploadReceipt(resultFile)
  if (done) return done
  mkdirSync(directory, { recursive: true })

  const plan = classifyFindings(report)
  const result = { paperId, fromRevisionId: report.revisionId, revisionId: null, softPublished: false,
    fixed: [], skipped: plan.skipped, owner: plan.owner }
  if (!plan.text.length && !plan.options.length && !plan.answers.length && !plan.structure.length && !plan.listening.length && !plan.spelling.length && !plan.promptGivens.length && !plan.lines.length && !plan.tails.length && !plan.spliced.length && !plan.strays.length && !plan.essays.length && !plan.images.length && !plan.pictures.length && !plan.figures.length && !plan.underlines.length && !plan.labels.length && !plan.notes.length && !plan.lostReadings.length && !plan.newClips.length && !plan.headings.length && !plan.textTables.length) {
    if (!existsSync(requestFile)) writeFileSync(requestFile, jsonText(identity))
    writeUploadReceipt(resultFile, result)
    return result
  }

  const receipt = path.join(directory, 'upload-receipt.json')
  // An earlier upload attempt resumes with the same prepared bundle; pushPreparedCandidate
  // reconciles it against the server instead of starting another revision.
  const resuming = existsSync(path.join(directory, 'upload-attempt.json')) && existsSync(path.join(directory, 'ready', 'manifest.json'))
  if (!readUploadReceipt(receipt) && !resuming) {
    // A dry run works offline on an already hydrated sealed copy and never uploads.
    const { base, sealed } = dryRun
      ? { base: hydratedEvidenceBase(path.join(directory, 'sealed'))?.revision, sealed: path.join(directory, 'sealed') }
      : await prepareSealedCandidate(directory, paperId)
    if (!base) fail('dry run 需要 work/sealed 里已取回的封存版本')
    if (base.id !== report.revisionId) fail(`线上最新版本是 ${base.id}，不是走查的 ${report.revisionId}；先重新走查`)
    writeFileSync(requestFile, jsonText(identity))
    const ready = path.join(directory, 'ready')
    rmSync(ready, { recursive: true, force: true })
    const staging = mkdtempSync(path.join(directory, '.apply-'))
    try {
      const bundle = path.join(staging, 'bundle')
      cpSync(sealed, bundle, { recursive: true })
      if (recordingCheck) copyFileSync(recordingCheck, path.join(bundle, LISTENING_RECORDING_CHECK_FILE))
      const applied = applyRepairs({ bundle, sealed, paperId, plan })
      afterRepairs?.(bundle)
      Object.assign(result, { fixed: applied.fixed, skipped: [...plan.skipped, ...applied.skipped], owner: [...plan.owner, ...applied.owner],
        joinedBreaks: joinedBreaksOf(applied.joins), ...(applied.lectureMentions.length ? { lectureMentions: applied.lectureMentions } : {}) })
      // The other way round too: a corrected note must not go out beside a paper that still prints the old fact.
      if (applied.notes.length && result.skipped.length) fail(`说明改了，同一轮有别的没改成，整轮停下：${result.skipped.map(({ key, reason }) => `${key} ${reason}`).join('；')}`)
      if (!applied.changes.length && !applied.answerItems.length && !applied.joins.length && !applied.givensAdded && !applied.listeningChanged && !applied.restored.length && !applied.labels.length && !applied.notes.length) {
        writeUploadReceipt(resultFile, result)
        return result
      }
      const listening = [sealed, bundle].map(directory => path.join(directory, LISTENING_STAGED_ANALYSIS_FILE_NAME))
      const heard = listening.every(file => existsSync(file)) ? listening.map(readJson) : null
      if (heard) {
        assertTranslationsKept(...heard)
        // Listed, not stopped on: this command cannot change the notes of a listening lecture.
        const old = oldWording(...heard, listeningOptionTexts(loadNck1ReviewSource(bundle).materialization)).map(({ at, quote }) => `${LISTENING_STAGED_ANALYSIS_FILE_NAME}/${at}：${quote}`)
        if (old.length) result.lectureMentions = [...applied.lectureMentions, ...old]
      }
      // A changed transcript or cut is compared with the recording again; reasons stay in the work folder.
      const compared = await refreshRecordingCheck({ paperDir: bundle, work: directory, base: hydratedEvidenceBase(bundle), log: line => console.error(line) })
      if (compared.open.length) fail(openMessage(compared.open, directory))
      applied.recordingChecked = compared.checked.length > 0
      const checked = freezeAndCheck({ bundle, sealed, base, applied, pageLimits, freeze })
      const relabel = heard ? connectedSpeechToRelabel(...heard) : []
      if (relabel.length) result.relabelConnectedSpeech = relabel
      // Named in the receipt; soft publish refuses while the text still prints them.
      const unspoken = applied.newClips ? unspokenIn(staging) : []
      if (unspoken.length) result.notSpoken = unspoken
      writeFileSync(path.join(staging, 'manifest.json'), jsonText(checked.manifest))
      writeFileSync(path.join(staging, 'merge-receipt.json'), jsonText({ baseRevisionId: base.id,
        bundleDigest: checked.manifest.bundleDigest, merged: checked.changed, resolvesIssueIds: [] }))
      writeFileSync(path.join(staging, 'repair-receipt.json'), jsonText({ schemaVersion: 'repair-from-walk-receipt-v1',
        ...result, baseRevisionId: base.id, bundleDigest: checked.manifest.bundleDigest, changedFiles: checked.changed,
        pdfPages: checked.pdfPages, replannedEditions: checked.replanned, ...(checked.extraPages.length ? { extraPages: checked.extraPages } : {}), ...(checked.headings ? { movedHeadings: checked.headings } : {}), analysisPdfRetired: checked.analysisRetired, textEdits: applied.changes.map(change => ({ jsonPointer: change.jsonPointer,
          edits: change.edits.map(({ ruleId, start, before, after, category }) => ({ ruleId, start, before, after, category })) })),
        joins: applied.joins, restoredLines: applied.restored, ...(applied.restoredListening ? { restoredListening: applied.restoredListening } : {}), ...(applied.recutClips.length ? { recutClips: applied.recutClips } : {}), ...(applied.notes.length ? { notes: applied.notes } : {}), promptGivens: applied.givensAdded, answers: applied.answerItems, labels: applied.labels, lectureFiles: applied.lectureFiles, ...(applied.absenceReview ? { absenceReview: applied.absenceReview } : {}), identity: applied.identity }))
      renameSync(staging, ready)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
    if (dryRun) return { ...result, dryRun: true, ready }
  }
  if (!readUploadReceipt(receipt)) {
    requireSimilarDependency() // before the upload, not after the soft publish
    await pushPreparedCandidate(directory)
  }
  const prepared = readJson(path.join(directory, 'ready', 'repair-receipt.json'))
  Object.assign(result, { fixed: prepared.fixed, skipped: prepared.skipped, owner: prepared.owner, ...(prepared.relabelConnectedSpeech ? { relabelConnectedSpeech: prepared.relabelConnectedSpeech } : {}), ...(prepared.notSpoken ? { notSpoken: prepared.notSpoken } : {}), joinedBreaks: joinedBreaksOf(prepared.joins), ...(prepared.lectureMentions ? { lectureMentions: prepared.lectureMentions } : {}) })
  const uploaded = readUploadReceipt(receipt)
  result.revisionId = uploaded.revision.id
  let published = readUploadReceipt(path.join(directory, 'soft-publish.json'))
  if (!published) {
    try { published = softPublish(directory) } catch (error) {
      published = readUploadReceipt(path.join(directory, 'soft-publish.json'))
      const operationId = /"operationId":\s*"([^"]+)"/u.exec(published?.stdout ?? '')?.[1]
      throw Object.assign(error, { result: { ...result, softPublished: false, ...(operationId ? { operationId } : {}) } })
    }
  }
  if (published?.outcome !== 'done' && published?.outcome !== 'skipped_owner_promotes') {
    const operationId = published?.result?.operationId ?? /"operationId":\s*"([^"]+)"/u.exec(published?.stdout ?? '')?.[1]
    throw Object.assign(new Error('软发布结果不明，先只读对账'), { result: { ...result, softPublished: false, ...(operationId ? { operationId } : {}) } })
  }
  recordPublication(result, published)
  writeUploadReceipt(resultFile, result)
  return result
}

/** The result line stays the last one on stdout; the list a person reads goes beside it. */
export function printResult(result, { log = console.log, error = console.error } = {}) {
  const left = result.lectureMentions ?? []
  if (left.length) error(`讲评里有 ${left.length} 处没跟着改，请人看：\n${left.map(entry => `- ${entry}`).join('\n')}`)
  log(JSON.stringify(result))
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { round: { type: 'string' }, work: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'recording-check': { type: 'string' },
    'large-complete-page-limit': { type: 'string' }, 'large-no-listening-page-limit': { type: 'string' } } })
  const [paperId, findingsFile] = positionals
  if (!paperId || !findingsFile || positionals.length !== 2 || !values.round) {
    throw new Error('用法：repair-from-walk.mjs <paperId> <walk-findings.json> --round <1|2> [--work DIR] [--recording-check FILE] [--large-complete-page-limit 13] [--large-no-listening-page-limit 11]')
  }
  const result = await repairFromWalk({ paperId, findingsFile: path.resolve(findingsFile), round: Number(values.round),
    work: values.work && path.resolve(values.work), dryRun: values['dry-run'] === true, recordingCheck: values['recording-check'] && path.resolve(values['recording-check']),
    pageLimits: Object.fromEntries([['largeCompletePageLimit', values['large-complete-page-limit']], ['largeNoListeningPageLimit', values['large-no-listening-page-limit']]]
      .flatMap(([key, value]) => (value === undefined ? [] : [[key, Number(value)]]))) })
  printResult(result)
}

if (import.meta.main) main().catch(error => {
  console.error(error.message)
  console.log(JSON.stringify(error.result ?? { error: error.message }))
  process.exitCode = 1
})
