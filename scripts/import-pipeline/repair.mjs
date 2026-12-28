#!/usr/bin/env node
// Spec docs/cuts/remote-repair (Owner 2026-12-10): walk findings marked 返修 are repaired from
// the latest sealed Candidate without local raw materials: hydrate → change → sync lecture →
// re-freeze → upload a new Candidate → soft-publish (staff only). Phase 1 handles answer
// corrections; text and listening transcript corrections stop with a clear reason.
import { deepStrictEqual } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { finalizeContentSubject, finalizeInventory, finalizeProjection } from '../../server/import-review/finalizeComputation.mjs'
import { ANSWER_CORRECTIONS_FILE, projectEffectiveAnswers, validateAnswerCorrections } from '../../server/paper-import/answerCorrections.mjs'
import { validateListeningAnalysis } from '../../server/paper-import-ai/analyzeListening.mjs'
import { LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../server/paper-import/sourceReferenceSemantics.mjs'
import { SOURCE_REFERENCES_FILE } from '../../server/paper-import/sourceReferences.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { readUploadReceipt, writeUploadReceipt } from './lib-review-upload.mjs'
import { pushPreparedCandidate, prepareSealedCandidate } from './lecture-redo.mjs'
import { fillSimilarVectorsAfterPublish, requireSimilarDependency, unfinishedVectorFill, vectorFillAfterOwnerPublish, vectorFillStarted } from '../similar/after-publish.mjs'
import { checkReadingCardsAfterPublish } from '../reading-cards/online-cards.mjs'
import { connectedSpeechAfterPublish, connectedSpeechBeforePublish } from '../connected-speech/after-publish.mjs'
import { prepareSearchPhrasesAfterPublish } from '../search-phrases/after-publish.mjs'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { notSpokenLeft } from './lib-listening-new-clip.mjs'
import { LISTENING_REVIEW_FILE } from './lib-listening-repair.mjs'
import { analysisPdfRetired } from './lib-fast-products.mjs'
import { replaySearchMetadata, SEARCH_METADATA_FILE } from './lib-search-metadata-replay.mjs'
import { hydratedEvidenceBase, prepareReviewPush } from './review.mjs'
import { carryCompletedText } from './lib-lecture-quotes.mjs'

export const REPAIR_REQUEST_SCHEMA = 'repair-request-v1'
export const MATERIALIZATION_FILE = 'materialization/nck1-source-materialization-v1.json'
const GRAMMAR_ANALYSIS = 'analysis-grammar.json'
const LISTENING_ANALYSIS = 'analysis-listening.json'
const PHASE_TWO_KINDS = new Set(['text_correction', 'listening_edit'])
const nonEmpty = value => typeof value === 'string' && value.trim() !== ''
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const jsonText = value => `${JSON.stringify(value, null, 2)}\n`
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
const wholeWord = word => new RegExp(`(?<![A-Za-z])${escapeRegExp(word)}(?![A-Za-z])`, 'gu')

function stop(message) {
  throw Object.assign(new Error(`返修停下：${message}`), { code: 'REPAIR_STOPPED' })
}

export function validateRepairRequest(request) {
  if (request?.schemaVersion !== REPAIR_REQUEST_SCHEMA) stop(`请求必须是 ${REPAIR_REQUEST_SCHEMA}`)
  if (!/^paper-[a-z0-9-]+$/u.test(request.paperId || '')) stop('paperId 无效')
  if (request.baseRevisionId !== undefined && !/^rev-[a-f0-9-]{36}$/u.test(request.baseRevisionId)) stop('baseRevisionId 无效')
  if (!Array.isArray(request.items) || !request.items.length) stop('items 不能为空')
  const ids = new Set()
  const questions = new Set()
  for (const item of request.items) {
    if (!nonEmpty(item?.id) || ids.has(item.id)) stop('每个条目需要唯一 id')
    ids.add(item.id)
    if (PHASE_TWO_KINDS.has(item.kind)) stop(`${item.id}：${item.kind} 属于第二阶段（文字、听力原文稿），本命令暂不支持`)
    if (item.kind !== 'answer_correction') stop(`${item.id}：未知类别 ${item.kind}`)
    const { questionId, officialAnswer, correctedAnswer, reason, approval } = item
    if (![questionId, officialAnswer, correctedAnswer, reason].every(nonEmpty)) stop(`${item.id}：缺少题目、原答案、新答案或依据`)
    if (!questionId.startsWith(`question:${request.paperId}:`) && !questionId.startsWith('question:listening:')) {
      stop(`${item.id}：${questionId} 不属于 ${request.paperId}`)
    }
    if (officialAnswer === correctedAnswer) stop(`${item.id}：新答案与原答案相同`)
    if (questions.has(questionId)) stop(`${item.id}：${questionId} 重复`)
    questions.add(questionId)
    // AGENTS.md root rule: effective answers change only with the Owner's consent.
    if (approval?.by !== 'owner' || !nonEmpty(approval.ref) || !nonEmpty(approval.at)) {
      stop(`${item.id}：改答案要 Owner 先同意，条目需带 approval {by:"owner", ref, at}`)
    }
  }
  for (const edit of request.lectureTextEdits ?? []) {
    if (!/^analysis-[a-z-]+\.json$/u.test(edit?.file || '') || !nonEmpty(edit.pointer) || !edit.pointer.startsWith('/')
      || typeof edit.before !== 'string' || !nonEmpty(edit.after) || edit.before === edit.after) {
      stop('lectureTextEdits 每项需要 file、pointer、before、after，且 before≠after')
    }
  }
  if (request.listeningLecture !== undefined) {
    if (!nonEmpty(request.listeningLecture)) stop('listeningLecture 要写重写好的听力讲评文件路径')
    if (!request.baseRevisionId) stop('带 listeningLecture 时要写 baseRevisionId：讲评是照那一版写的')
    if (!request.items.some(item => item.questionId.startsWith('question:listening:'))) stop('没有改听力答案，不能带 listeningLecture')
  }
  return request
}

// Papers sealed before source references named their producer (v1–v5) replay as v17 through the sealed
// receipt only. A changed bundle is a new admission, so it must name that version (BUB-597).
export function unversionedReferences(directory) {
  const file = path.join(directory, SOURCE_REFERENCES_FILE)
  const sidecar = existsSync(file) ? readJson(file) : null
  return sidecar && !Object.hasOwn(sidecar, 'producerVersion') && /^source-references-v[1-5]$/u.test(sidecar.schemaVersion)
    ? sidecar : null
}

export function nameReferencesProducer(bundle) {
  const sidecar = unversionedReferences(bundle)
  if (!sidecar) return false
  writeFileSync(path.join(bundle, SOURCE_REFERENCES_FILE), jsonText({ ...sidecar, producerVersion: LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION }))
  return true
}

export function mergeAnswerCorrections(existing, { paperId, sourceDigest, items }) {
  if (existing && (existing.paperId !== paperId || existing.sourceDigest !== sourceDigest)) {
    stop('已有 answer-corrections.json 绑定的卷或源版本不同')
  }
  const byQuestion = new Map((existing?.corrections ?? []).map(entry => [entry.questionId, entry]))
  for (const item of items) {
    const prior = byQuestion.get(item.questionId)
    if (prior && prior.officialAnswer !== item.officialAnswer) stop(`${item.questionId} 原答案与已有更正不符`)
    byQuestion.set(item.questionId, {
      questionId: item.questionId,
      officialAnswer: item.officialAnswer,
      correctedAnswer: item.correctedAnswer,
      reason: `${item.reason}；Owner ${item.approval.at} 同意（${item.approval.ref}）`,
    })
  }
  return { paperId, sourceDigest, corrections: [...byQuestion.values()] }
}

const decodePointer = pointer => pointer.slice(1).split('/').map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'))
const encodePointer = parts => `/${parts.map(part => String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('/')}`

function pointerParent(document, pointer) {
  const parts = decodePointer(pointer)
  const key = parts.pop()
  let node = document
  for (const part of parts) {
    if (!node || typeof node !== 'object' || !Object.hasOwn(node, part)) return null
    node = node[part]
  }
  return node && typeof node === 'object' && Object.hasOwn(node, key) ? { node, key } : null
}

// Only the prose that explains a corrected answer may be rewritten with it.
export function lectureNotePointers(analysis, questionIds) {
  const allowed = new Set()
  for (const questionId of questionIds) {
    const blank = analysis?.blanks?.[questionId]
    if (!blank) continue
    allowed.add(encodePointer(['blanks', questionId, 'reason']))
    for (const index of (blank.evidence ?? []).keys()) allowed.add(encodePointer(['blanks', questionId, 'evidence', index, 'relation']))
    for (const [groupId, group] of Object.entries(analysis.groups ?? {})) {
      for (const [index, sentence] of (group.selectedLongSentences ?? []).entries()) {
        if (sentence.relatedQuestionIds?.includes(questionId)) allowed.add(encodePointer(['groups', groupId, 'selectedLongSentences', index, 'analysisZh']))
      }
    }
  }
  return allowed
}

export function applyLectureTextEdits(documents, edits, questionIds = []) {
  const applied = new Set()
  const allowed = lectureNotePointers(documents[GRAMMAR_ANALYSIS], questionIds)
  for (const edit of edits) {
    if (edit.file !== GRAMMAR_ANALYSIS || !allowed.has(edit.pointer)) stop(`讲评改写只能改本单题目的说明字段：${edit.file}${edit.pointer}`)
    const document = documents[edit.file]
    const target = document && pointerParent(document, edit.pointer)
    if (!target || typeof target.node[target.key] !== 'string') stop(`讲评改写目标不存在：${edit.file}${edit.pointer}`)
    if (target.node[target.key] !== edit.before) stop(`讲评改写原文不符：${edit.file}${edit.pointer}`)
    target.node[target.key] = edit.after
    applied.add(`${edit.file}${edit.pointer}`)
  }
  return applied
}

function replaceUniqueWord(text, before, after, where) {
  const hits = [...text.matchAll(wholeWord(before))]
  if (hits.length > 1) stop(`${where} 里 ${before} 出现 ${hits.length} 次，无法确定哪一处是答案`)
  if (!hits.length) return text
  return text.slice(0, hits[0].index) + after + text.slice(hits[0].index + before.length)
}

// Grammar-fill answers are inserted into the lecture's completed sentences, quotes and blank
// records. A case change or a removed space keeps the words, so these fields follow mechanically; prose
// that still mentions the old form must be rewritten through lectureTextEdits.
export function syncGrammarAnswerCase(analysis, { questionId, officialAnswer, correctedAnswer }, rewritten = new Set()) {
  const blank = analysis?.blanks?.[questionId]
  if (!blank) stop(`${questionId} 不在语法填空讲评里`)
  if (blank.answer !== officialAnswer && blank.answer !== correctedAnswer) stop(`${questionId} 讲评答案 ${blank.answer} 与原答案不符`)
  const changed = []
  const note = (pointer, kind) => changed.push({ pointer, kind })
  if (blank.answer === officialAnswer) {
    blank.answer = correctedAnswer
    note(encodePointer(['blanks', questionId, 'answer']), 'answer')
  }
  for (const [groupId, group] of Object.entries(analysis.groups ?? {})) {
    const teaching = group.teachingContent
    const texts = new Map((teaching?.completedSourceTexts ?? []).map((entry, index) => [entry.textId, { entry, index }]))
    for (const [annotationIndex, annotation] of (teaching?.annotations ?? []).entries()) {
      if (annotation.kind !== 'answer-insertion' || !annotation.questionIds?.includes(questionId)) continue
      const noteQuote = (at, index) => note(encodePointer(['groups', groupId, 'teachingContent', 'annotations', at, 'sourceRanges', index, 'quote']), 'quote')
      for (const rangeIndex of (annotation.sourceRanges ?? []).keys()) {
        const range = annotation.sourceRanges[rangeIndex]
        const completed = texts.get(range.textId)
        if (!completed) continue
        const slice = Array.from(completed.entry.text).slice(range.start, range.end).join('')
        if (slice === officialAnswer) {
          // Every annotation that covers the answer (a whole sentence, say) quotes the new spelling with it.
          const { moved, stopped } = carryCompletedText(teaching, completed.entry, { start: range.start, oldEnd: range.end }, correctedAnswer)
          if (stopped.length) stop(`${questionId} 有讲评标注只盖住答案的一部分，不能自动跟着改`)
          note(encodePointer(['groups', groupId, 'teachingContent', 'completedSourceTexts', completed.index, 'text']), 'completed-text')
          for (const [at, index] of moved) noteQuote(at, index)
        } else if (slice !== correctedAnswer) stop(`${questionId} 补全原文位置 ${range.start}-${range.end} 不是答案`)
        else if (range.quote === officialAnswer) {
          range.quote = correctedAnswer
          noteQuote(annotationIndex, rangeIndex)
        }
      }
    }
    for (const [index, sentence] of (group.selectedLongSentences ?? []).entries()) {
      if (!sentence.relatedQuestionIds?.includes(questionId)) continue
      const where = encodePointer(['groups', groupId, 'selectedLongSentences', index, 'displayText'])
      const next = replaceUniqueWord(sentence.displayText, officialAnswer, correctedAnswer, where)
      if (next !== sentence.displayText) {
        sentence.displayText = next
        note(where, 'display-text')
      }
    }
  }
  const leftover = []
  for (const [groupId, group] of Object.entries(analysis.groups ?? {})) {
    for (const [index, sentence] of (group.selectedLongSentences ?? []).entries()) {
      if (!sentence.relatedQuestionIds?.includes(questionId)) continue
      for (const [textIndex, text] of (sentence.underlineTexts ?? []).entries()) {
        if (typeof text === 'string' && wholeWord(officialAnswer).test(text)) {
          leftover.push(encodePointer(['groups', groupId, 'selectedLongSentences', index, 'underlineTexts', textIndex]))
        }
      }
      for (const [rangeIndex, range] of (sentence.underlineRanges ?? []).entries()) {
        if (typeof range.quote === 'string' && wholeWord(officialAnswer).test(range.quote)) {
          leftover.push(encodePointer(['groups', groupId, 'selectedLongSentences', index, 'underlineRanges', rangeIndex, 'quote']))
        }
      }
    }
  }
  if (leftover.length) stop(`${questionId} 长难句划线里还有旧答案，自动同步管不到，要先重写讲评：${leftover.join('，')}`)
  const prose = [
    [['blanks', questionId, 'reason'], blank.reason],
    ...(blank.evidence ?? []).map((entry, index) => [['blanks', questionId, 'evidence', index, 'relation'], entry.relation]),
    ...Object.entries(analysis.groups ?? {}).flatMap(([groupId, group]) => (group.selectedLongSentences ?? [])
      .flatMap((sentence, index) => sentence.relatedQuestionIds?.includes(questionId)
        ? [[['groups', groupId, 'selectedLongSentences', index, 'analysisZh'], sentence.analysisZh]] : [])),
  ]
  const unresolved = prose
    .filter(([, text]) => typeof text === 'string' && wholeWord(officialAnswer).test(text))
    .map(([parts]) => encodePointer(parts))
    .filter(pointer => !rewritten.has(`${GRAMMAR_ANALYSIS}${pointer}`))
  return { changed, unresolved }
}

const isCaseOnly = ({ officialAnswer, correctedAnswer }) =>
  officialAnswer !== correctedAnswer && officialAnswer.toLowerCase() === correctedAnswer.toLowerCase()

// A space printed inside a word (「has fuel(l) ed」) goes; every letter and mark stays.
export const removesSpaceOnly = ({ officialAnswer, correctedAnswer }) => correctedAnswer.length < officialAnswer.length
  && correctedAnswer.trim() === correctedAnswer
  && officialAnswer.replace(/\s+/gu, '') === correctedAnswer.replace(/\s+/gu, '')

// `replaced` names lectures the request already brings rewritten for the new answers (BUB-655).
export function planLectureSync(documents, items, rewritten, replaced = new Set()) {
  const synced = []
  const unresolved = []
  for (const item of items) {
    const mentions = Object.entries(documents).filter(([file, document]) => !replaced.has(file) && JSON.stringify(document).includes(`"${item.questionId}"`))
    if (!mentions.length) continue
    const grammarOnly = mentions.length === 1 && mentions[0][0] === GRAMMAR_ANALYSIS
    if (!grammarOnly || (!isCaseOnly(item) && !removesSpaceOnly(item))) {
      stop(`${item.id}：${mentions.map(([file]) => file).join('、')} 讲评依赖这道题的答案，只有语法填空改大小写、去空格可自动同步；其他答案更正要先重写讲评`)
    }
    const result = syncGrammarAnswerCase(documents[GRAMMAR_ANALYSIS], item, rewritten)
    synced.push({ item: item.id, file: GRAMMAR_ANALYSIS, changed: result.changed })
    unresolved.push(...result.unresolved.map(pointer => ({ item: item.id, file: GRAMMAR_ANALYSIS, pointer })))
  }
  if (unresolved.length) {
    stop(`讲评说明里还提到旧答案，请在 lectureTextEdits 里改写：${unresolved.map(entry => `${entry.file}${entry.pointer}`).join('，')}`)
  }
  return synced
}

// The rewritten lecture may differ from the sealed one in its questions only: the sentences, their
// translations and times stay. A corrected question needs a new explanation, not just a new letter.
export function replaceListeningLecture(sealed, rewritten, items) {
  // Which questions a sentence answers follows their evidence; finalize checks it against the recording.
  const rest = ({ questions: _questions, ...other }) => JSON.parse(JSON.stringify(other, (key, value) => key === 'questionNumbers' ? undefined : value))
  if (!isDeepStrictEqual(rest(sealed), rest(rewritten))) stop('重写的听力讲评只能改题目讲解，原文句子、译文和其他字段要和线上一致')
  const [before, after] = [sealed.questions, rewritten.questions]
  if (!isDeepStrictEqual(Object.keys(before).sort(), Object.keys(after).sort())) stop('重写的听力讲评题目和线上对不上')
  for (const { id, questionId } of items) {
    if (after[questionId] && after[questionId].reasonZh === before[questionId].reasonZh) stop(`${id}：答案改了，讲解还是原来的`)
  }
  return Object.keys(after).filter(questionId => !isDeepStrictEqual(after[questionId], before[questionId]))
}

// A lecture file may change, never go missing; only the products are rebuilt from scratch.
export function unexpectedFiles(changed, removed, mutable) {
  const isProduct = file => file.startsWith('products/')
  return [...changed.filter(file => !mutable.has(file) && !isProduct(file)), ...removed.filter(file => !isProduct(file))]
}

export function runNode(script, ...args) {
  execFileSync(process.execPath, [path.join(import.meta.dirname, script), ...args], { stdio: 'inherit' })
}

export function pdfPages(file) {
  try {
    const info = execFileSync('pdfinfo', [file], { encoding: 'utf8' })
    return Number(/^Pages:\s+(\d+)/mu.exec(info)?.[1] ?? NaN)
  } catch { return null }
}

async function prepare(work, requestFile) {
  const request = validateRepairRequest(readJson(requestFile))
  mkdirSync(work, { recursive: true })
  const saved = path.join(work, 'request.json')
  if (existsSync(saved)) {
    const { baseRevisionId: _pinned, listeningLectureSha256: _lecture, ...stored } = readJson(saved)
    const { baseRevisionId: _asked, ...asked } = request
    deepStrictEqual(stored, asked, '工作目录已有不同的返修请求；改了请求就换新工作目录，或手改 work/request.json 后单跑 apply')
  }
  const { base, sealed } = await prepareSealedCandidate(work, request.paperId)
  if (request.baseRevisionId && request.baseRevisionId !== base.id) {
    stop(`线上最新版本是 ${base.id}，不是请求里的 ${request.baseRevisionId}；先重新走查`)
  }
  const lecture = path.join(work, LISTENING_ANALYSIS)
  let pinned = {}
  if (request.listeningLecture) {
    const bytes = readFileSync(path.resolve(path.dirname(requestFile), request.listeningLecture))
    pinned = { listeningLectureSha256: sha256(bytes) }
    if (existsSync(lecture) && sha256(readFileSync(lecture)) !== pinned.listeningLectureSha256) stop('重写的听力讲评和工作目录里的不同；改了讲评就换新工作目录')
    writeFileSync(lecture, bytes)
  }
  if (!existsSync(saved)) writeFileSync(saved, jsonText({ ...request, ...pinned, baseRevisionId: base.id }), { flag: 'wx' })
  else if (readJson(saved).listeningLectureSha256 !== pinned.listeningLectureSha256) stop('重写的听力讲评和请求里记的不同；改了讲评就换新工作目录')
  return { base, sealed, request: readJson(saved) }
}

function apply(work) {
  const request = validateRepairRequest(readJson(path.join(work, 'request.json')))
  const sealed = path.join(work, 'sealed')
  const base = hydratedEvidenceBase(sealed)?.revision
  if (base?.id !== request.baseRevisionId) stop('请先运行 prepare')
  const ready = path.join(work, 'ready')
  if (existsSync(ready)) stop('该工作目录已有合稿，请运行 push')
  const staging = mkdtempSync(path.join(work, '.apply-'))
  try {
    const bundle = path.join(staging, 'bundle')
    cpSync(sealed, bundle, { recursive: true })
    const items = request.items.filter(item => item.kind === 'answer_correction')

    const materializationBytes = readFileSync(path.join(bundle, MATERIALIZATION_FILE))
    const materialization = JSON.parse(materializationBytes.toString('utf8'))
    const sourceDigest = sha256(materializationBytes)
    const correctionsFile = path.join(bundle, ANSWER_CORRECTIONS_FILE)
    const declaration = mergeAnswerCorrections(existsSync(correctionsFile) ? readJson(correctionsFile) : null,
      { paperId: request.paperId, sourceDigest, items })
    validateAnswerCorrections(declaration, materialization, sourceDigest)
    writeFileSync(correctionsFile, jsonText(declaration))

    const analysisFiles = readdirSync(bundle).filter(name => /^analysis-[a-z-]+\.json$/u.test(name))
    const documents = Object.fromEntries(analysisFiles.map(name => [name, readJson(path.join(bundle, name))]))
    const originals = Object.fromEntries(analysisFiles.map(name => [name, readFileSync(path.join(bundle, name), 'utf8')]))
    const rewritten = applyLectureTextEdits(documents, request.lectureTextEdits ?? [], items.map(item => item.questionId))
    const replaced = new Set()
    let replacedQuestions = []
    if (request.listeningLecture) {
      const lecture = path.join(work, LISTENING_ANALYSIS)
      if (!documents[LISTENING_ANALYSIS]) stop('这份卷没有听力讲评，不能用 listeningLecture 替换')
      if (!existsSync(lecture) || sha256(readFileSync(lecture)) !== request.listeningLectureSha256) stop('缺少重写的听力讲评，或 prepare 之后变过，请换新工作目录重新 prepare')
      const rewrittenLecture = readJson(lecture)
      replacedQuestions = replaceListeningLecture(documents[LISTENING_ANALYSIS], rewrittenLecture, items)
      documents[LISTENING_ANALYSIS] = rewrittenLecture
      replaced.add(LISTENING_ANALYSIS)
    }
    const synced = planLectureSync(documents, items, rewritten, replaced)
    const lectureFiles = []
    for (const name of analysisFiles) {
      const text = jsonText(documents[name])
      if (text === originals[name]) continue
      writeFileSync(path.join(bundle, name), text)
      lectureFiles.push(name)
    }

    // Grammar answer forms (done / doing) in the search metadata follow the corrected answers.
    const metadataReplayed = replaySearchMetadata(bundle)
    const referencesNamed = nameReferencesProducer(bundle)
    // Changed answers invalidate every print input, so the products are rebuilt from scratch.
    const before = Object.fromEntries(readdirSync(path.join(bundle, 'products')).filter(name => name.endsWith('.pdf'))
      .map(name => [name, pdfPages(path.join(bundle, 'products', name))]))
    rmSync(path.join(bundle, 'products'), { recursive: true })
    runNode('freeze-products.mjs', '--paper-dir', bundle, '--parallel')
    const after = Object.fromEntries(readdirSync(path.join(bundle, 'products')).filter(name => name.endsWith('.pdf'))
      .map(name => [name, pdfPages(path.join(bundle, 'products', name))]))

    const { manifest } = prepareReviewPush(bundle, { expectedBaseRevisionId: base.id })
    for (const key of ['sourceDigest', 'candidateDigest', 'visibleStructureDigest']) deepStrictEqual(manifest[key], base.manifest[key], `${key} 发生变化`)
    const mutable = new Set([ANSWER_CORRECTIONS_FILE, ...lectureFiles, ...(metadataReplayed ? [SEARCH_METADATA_FILE] : []),
      ...(referencesNamed ? [SOURCE_REFERENCES_FILE] : [])])
    const baseFiles = new Map(base.manifest.files.map(file => [file.path, file.sha256]))
    const changed = manifest.files.filter(file => baseFiles.get(file.path) !== file.sha256).map(file => file.path)
    const removed = [...baseFiles.keys()].filter(file => !manifest.files.some(entry => entry.path === file))
    const unexpected = unexpectedFiles(changed, removed, mutable)
    if (unexpected.length) stop(`返修改到了不该改的文件：${unexpected.join('，')}`)

    const local = { ...manifest, manifest, id: 'rev-local-repair', reviewKind: 'candidate',
      rendererBuildId: manifest.producerBuildId, evidenceBase: { revision: base, directory: sealed } }
    const projection = finalizeProjection(bundle, local)
    const retired = analysisPdfRetired(before, after, projection)
    const editions = Object.keys(before).filter(name => !(retired && name === 'analysis.pdf')).sort()
    if (JSON.stringify(Object.keys(after).sort()) !== JSON.stringify(editions)) stop('重冻后的 PDF 款式与原版不同')
    deepStrictEqual(finalizeInventory(bundle, local, projection),
      manifest.files.map(file => `${file.path}\0${file.mediaType}\0${file.role}`).sort())
    const subject = finalizeContentSubject(bundle, local, projection)
    if (!subject.ok) stop(`本地 finalize 失败：${subject.reasonCode}`)
    const answers = projection.paperAsset.answerKey?.answers ?? {}
    const missed = items.filter(item => answers[item.questionId]?.answer !== item.correctedAnswer)
    if (missed.length) stop(`本地投影的生效答案没变：${missed.map(item => item.questionId).join('，')}`)

    if (replaced.size) {
      validateListeningAnalysis(documents[LISTENING_ANALYSIS], { requireHeardDistractors: true,
        materialization: projectEffectiveAnswers(projection.effectiveMaterialization ?? projection.materialization, projection.answerCorrections) })
    }

    const receipt = {
      schemaVersion: 'repair-receipt-v1', paperId: request.paperId, baseRevisionId: base.id,
      bundleDigest: manifest.bundleDigest, items: items.map(item => ({ id: item.id, kind: item.kind,
        questionId: item.questionId, before: item.officialAnswer, after: item.correctedAnswer,
        channel: ANSWER_CORRECTIONS_FILE, approval: item.approval })),
      lecture: synced, lectureTextEdits: request.lectureTextEdits ?? [], replacedLectures: [...replaced], replacedQuestions,
      changedFiles: changed, removedFiles: removed, pdfPages: { before, after },
    }
    writeFileSync(path.join(staging, 'manifest.json'), jsonText(manifest), { flag: 'wx' })
    writeFileSync(path.join(staging, 'repair-receipt.json'), jsonText(receipt), { flag: 'wx' })
    // pushPreparedCandidate (lecture-redo) reads this receipt shape.
    writeFileSync(path.join(staging, 'merge-receipt.json'), jsonText({ baseRevisionId: base.id,
      bundleDigest: manifest.bundleDigest, merged: [...mutable], resolvesIssueIds: [] }), { flag: 'wx' })
    renameSync(staging, ready)
    console.log(JSON.stringify({ status: 'local_finalized', ...receipt }, null, 2))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

// Sentences the recording lacks (L5.no-playback `notSpoken`) that the paper about to go live still prints (BUB-731).
export function unspokenIn(work) {
  return ['ready/bundle', 'bundle'].map(name => path.join(work, name)).filter(bundle => existsSync(path.join(bundle, LISTENING_REVIEW_FILE))).slice(0, 1)
    .flatMap(bundle => notSpokenLeft(readJson(path.join(bundle, LISTENING_REVIEW_FILE)), () => loadNck1ReviewSource(bundle).materialization.listening.transcript))
}

export function softPublish(work, { fillAfterPublish = fillSimilarVectorsAfterPublish, phrasesAfterPublish = prepareSearchPhrasesAfterPublish,
  cardsAfterPublish = checkReadingCardsAfterPublish, speechBeforePublish = connectedSpeechBeforePublish, speechAfterPublish = connectedSpeechAfterPublish,
  requireDependency = requireSimilarDependency, unspoken = unspokenIn, exec = execFileSync } = {}) {
  const request = readJson(path.join(work, 'request.json'))
  const upload = readUploadReceipt(path.join(work, 'upload-receipt.json'))
  const revisionId = upload?.revision?.id
  if (!revisionId) stop('还没有上传回执，请先运行 push')
  const done = path.join(work, 'soft-publish.json')
  if (existsSync(done)) {
    const unfinished = readUploadReceipt(done)?.unfinished ?? []
    stop(`已经软发布过；结果不明时只读对账，不要重发${unfinished.length ? `。相似篇章向量还没补完，运行：${unfinished.join(' 和 ')}` : ''}`)
  }
  const left = unspoken(work)
  if (left.length) stop(`录音没有念的句子还在听力原文里，先用 repair-listening-transcript.mjs 删掉再发布：${left.map(({ segmentId, en }) => `${segmentId}「${en}」`).join('、')}`)
  requireDependency()
  speechBeforePublish(request.paperId)
  const startedAt = new Date().toISOString()
  writeUploadReceipt(done, { revisionId, startedAt })
  let output
  try {
    output = exec(process.execPath, [path.join(import.meta.dirname, 'review.mjs'), 'soft-publish', request.paperId,
      '--revision', revisionId, '--fill-by-caller'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  } catch (error) {
    // Keep the operationId of an unfinished publication for read-only reconciliation (AGENTS.md UNKNOWN rule).
    writeUploadReceipt(done, { revisionId, startedAt, outcome: 'unknown', stdout: error.stdout ?? null, finishedAt: new Date().toISOString() })
    if (error.stdout) console.log(error.stdout)
    throw error
  }
  let result = null
  try { result = JSON.parse(output) } catch { /* keep the raw output below */ }
  const outcome = result?.status === 'owner_promotes' ? 'skipped_owner_promotes' : result ? 'done' : 'unknown'
  const receipt = { revisionId, startedAt, outcome, result, stdout: result ? null : output, finishedAt: new Date().toISOString() }
  const recordVectors = similarVectors => writeUploadReceipt(done, { ...receipt, similarVectors, unfinished: unfinishedVectorFill(similarVectors) })
  const fills = outcome === 'done' && ['published', 'idempotent'].includes(result?.status)
  if (fills) recordVectors(vectorFillStarted(request.paperId))
  else writeUploadReceipt(done, receipt)
  console.log(output)
  // BUB-384: after the receipt is written, fill this paper's pending vectors. It never fails the
  // publish; the receipt keeps the result and the commands that are still to run.
  // BUB-382: then fetch this paper's pending search phrases and print the worker steps (warn only).
  if (fills) {
    recordVectors(fillAfterPublish(request.paperId) ?? null)
    phrasesAfterPublish(request.paperId, work)
    // BUB-694: name the reading cards whose own sentence the repair changed (read-only, warn only).
    cardsAfterPublish(request.paperId)
    // BUB-704: marks sit on a sentence's text and cut, so a listening repair leaves some behind.
    speechAfterPublish(request.paperId, { redo: true })
  } else if (outcome === 'skipped_owner_promotes') {
    recordVectors(vectorFillAfterOwnerPublish(request.paperId))
  }
  const recorded = readUploadReceipt(done)
  if (recorded.unfinished?.length) console.error(`⚠ 未完成：相似篇章向量${outcome === 'done' ? '还没补完' : '要等 Owner 发布后再补'}，运行：\n  ${recorded.unfinished.join('\n  ')}`)
  return recorded
}

// BUB-626: a repair puts a new version online, so the paper's done sheet is judged again. The publish
// is already recorded; an incomplete sheet is shown and never fails it.
export function doneCheckAfterRepair(paperId, { exec = execFileSync, warn = message => console.error(message) } = {}) {
  const args = [path.join(import.meta.dirname, 'fast-import.mjs'), 'done-check', paperId]
  try { exec(process.execPath, args, { stdio: 'inherit' }); return true } catch {
    warn(`⚠ 返修已软发布，完工单还没齐（见上）。处理后重查：node scripts/import-pipeline/fast-import.mjs done-check ${paperId}`)
    return false
  }
}

const usage = '用法：repair.mjs run|prepare --request R.json --work DIR | apply|push|soft-publish --work DIR'

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const { values } = parseArgs({ args, options: { request: { type: 'string' }, work: { type: 'string' } } })
  if (!['run', 'prepare', 'apply', 'push', 'soft-publish'].includes(command) || !values.work
    || ['run', 'prepare'].includes(command) !== Boolean(values.request)) throw new Error(usage)
  const work = path.resolve(values.work)
  if (['run', 'soft-publish'].includes(command)) requireSimilarDependency()
  if (command === 'run' || command === 'prepare') await prepare(work, path.resolve(values.request))
  if (command === 'run' || command === 'apply') apply(work)
  if (command === 'run' || command === 'push') await pushPreparedCandidate(work)
  if (command === 'run' || command === 'soft-publish') {
    if (softPublish(work).outcome === 'done') doneCheckAfterRepair(readJson(path.join(work, 'request.json')).paperId)
  }
}

if (import.meta.main) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
