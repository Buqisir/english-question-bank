#!/usr/bin/env node
// Staged, resumable driver for the Droid fast import path (docs/import/droid-fast-path.md).
// Review commands follow the worktree binding (.amp/import-review-origin): a loopback origin
// uses the local runtime, any other origin is that Review reached with the import_agent account.
// It never promotes; `submit` is the only step that uploads a Candidate. Each stage runs the
// existing CLI gates in dependency order, overlaps independent machine work, and stops where an
// agent judgement is required. Finished steps are skipped on rerun.
//
//   prep <paperId> [--audio <file>] [--proofreaders 7] [--general-workers [校对|讲评]] [--dual-answers on|check] [--short-lectures on|off] [--lecture-writer claude|go|go-check] [-- <universal-nck1 init args>]
//   after-proofread <paperId> [--audio-transcript <review.json>] [--issues-resolved] [--figures-checked] [--drawings-checked] [--redo-from materialize --profile-version 17]
//   finish <paperId> [--large-complete-page-limit 13] [--large-no-listening-page-limit 11] [--economy-page-limit 9] through frozen PDFs and their contact sheets
//   reopen <paperId>                 archive a sealed local preview so it can be edited
//   listening-redo <paperId> --feedback-fix <issueId>   hydrated Candidate, listening only
//   lecture <paperId> [--short-lectures on|off] [--lecture-writer claude|go|go-check]   local Review: write, review and install the lectures (before a production submit)
//   submit <paperId>                 after PDF QA: push the Candidate, then Screen tiles
//   report <paperId> --screen "<what was checked>" --pdf "<what was checked>"
//   status <paperId>
import { cloudSecret } from '../lib/cloudEnv.mjs'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SOURCE_COMPARE_ASK, sourceCompareSheets } from './lib-source-compare.mjs'
import { markSourceHeadings } from './lib-source-headings.mjs'
import { digestJson, sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { importCanonicalCandidate } from '../../shared/paper-canonical/compiler.mjs'
import { buildNck1ProductRefreshProjection, loadNck1ReviewSource, reviewBundleFilePaths } from '../../server/import-review/revisionProjection.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { PRODUCT_FILES, PRODUCT_MANIFEST, matchesSealedPrintInputs, productInputDigest } from '../../server/paper-import/frozenProducts.mjs'
import { LISTENING_REVIEW_FILE, listeningReviewSubject, validateListeningReview } from '../../server/paper-import/listeningReview.mjs'
import { LISTENING_RULE_EVIDENCE_VERSION } from '../../shared/paper-canonical/listeningRuleEvidence.mjs'
import { sourceReferenceCellContinuations, refreshSourceReferenceCellContinuations } from '../../server/paper-import/sourceReferenceCellContinuation.mjs'
import { assertSourceReferenceAdmission } from '../../server/paper-import/sourceReferenceAdmission.mjs'
import { directoryFigureReader } from './source-reference-figure-files.mjs'
import {
  PAPER_PAGINATION_PLAN_FILE_NAME, validatePaperPaginationPlan, productPlanVersion, productPlanAuthorization,
} from '../../server/paper-import/paginationPlan.mjs'
import { ECONOMY_NINE_PAGE_OWNER_DATE, ECONOMY_NINE_PAGE_RULE, canRetryEconomyNinePages, importEconomyPageLimit, importLargePageLimits } from './lib-economy-page-allowance.mjs'
import { LARGE_PAGE_LIMIT_AUTHORIZATION, EXTENDED_PAGE_LIMIT_AUTHORIZATION } from '../../server/paper-import/pdfPageLimits.mjs'
import { trailingHeadingHints, trailingHeadingMessage } from './trailing-heading-guard.mjs'
import { glanceMessage, sentenceHeadMessage, sentenceHeadsToGlanceAt, shortLinesToGlanceAt, untitledFamilyMessage, unmarkedHeadingMessage, unmarkedHeadings } from './lib-unmarked-headings.mjs'
import { analysisPdfDigest, declareFastListening, fastProductSet } from './lib-fast-products.mjs'
import { isVoidedUpload } from './lib-review-upload.mjs'
import { assertImportSubmissionReady, paperSeriesIssue, pendingOwnerListeningGroups } from './lib-import-submit-gate.mjs'
import { LISTENING_SEGMENT_RULE, expectedListeningReadings } from './lib-listening-segment-rule.mjs'
import { WHISPER_TURBO_SNAPSHOT, listeningRuleCodeSha256, measureListeningEdgeSilence, measureListeningSilence, segmentListening } from './listening-segment.mjs'
import { stageRecordingTranscript } from './recording-transcript.mjs'
import { DEFAULT_LISTENING_GROUPS, LISTENING_DRAFT_CUTS, draftListeningCuts, evidenceWords as draftEvidenceWords,
  listeningGroupsFromText } from './listening-draft-cuts.mjs'
import { buildRecordingReviewPack } from './listening-owner-review-pack.mjs'
import { comparePageAnswers } from './lib-answer-key-comparison.mjs'
import { writePendingDeclarations } from './pending-declarations.mjs'
import { OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from './ocr-source-references-version.mjs'
import { sourceReferenceProducerVersion } from '../../server/paper-import/sourceReferenceSemantics.mjs'
import { edgeExcused, edgeStopMessage } from './lib-figure-edges.mjs'
import { FIGURES_LOOK, FIGURE_DECISIONS_FILE, FIGURE_OWNER_REFS_FILE, applyOwnerRefs, contentFigures, figureBatchDigest, figureDecisions, figureOwnerRefsProblem, figureSubmitProblem, keptCut, planFigureRecut, writeFigureSheets } from './lib-figure-recut.mjs'
import { DRAWINGS_LOOK, FIGURES_DRAW, createDrawer, drawingRequests, figuresToDraw, planFigureDrawings, withoutDrawings, writeDrawingSheets } from './lib-figure-drawing.mjs'
import { normalizeMaterializationNumbering } from './materialization-numbering.mjs'
import { retainOwnerListening } from './lib-finish-owner-listening.mjs'
import { importFormatBinding } from '../../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { buildLocalReviewProjection, hydratedEvidenceBase, importLocalReviewCandidate, legacyPreviewStatuses,
  loadLocalReviewedListening, reviewManifest, withLocalReviewEvidence, SOFT_PUBLISH_MEMORY_BUSY_EXIT } from './review.mjs'
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { DECISION_FORMAT, IMPORT_CARDS_FILE, advanceCards, cardGroups, checkPrompt as checkCardsPrompt, openLines, problemLines,
  writePrompt as writeCardsPrompt } from '../reading-cards/import-cards.mjs'
import { reviewBundleDigest } from '../../server/import-review/importReviewStore.mjs'
import { groupNotesCheck } from './lib-group-notes.mjs'
import { EMBEDDING_VERSION, SIMILAR_VECTORS_FILE_NAME, buildPaperProfiles } from '../../shared/similar/profile.mjs'
import { fillSimilarVectorsAfterPublish, requireSimilarDependency, unfinishedVectorFill, vectorFillAfterOwnerPublish, vectorFillStarted } from '../similar/after-publish.mjs'
import { SEARCH_PHRASES_FILE_NAME, SEARCH_PHRASES_PROMPT_FILE, SEARCH_PHRASES_RUNS, authoredSearchPhraseNotes, buildPhraseProfiles,
  buildSearchPhrasesDocumentFromProfiles, buildSearchPhrasesRequest } from '../../shared/search-phrases/searchPhrases.mjs'
import { CONNECTED_SPEECH_FILE } from '../../shared/listening-connected-speech/format.mjs'
import { PLAYBACK_RELATIVE, encodeListeningOpus, renditionPath } from './lib-listening-opus.mjs'
import { buildListeningAnalysisAgentRequest, buildListeningAnalysisInput, LISTENING_STAGED_ANALYSIS_FILE_NAME,
  mergeListeningSentenceAnalysis } from '../../server/paper-import-ai/analyzeListening.mjs'
import { LISTENING_REC_LABELS_V2_FILE, buildRecLabelsV2 } from '../../shared/listening-rec/recLabels.mjs'
import { alignReviewedListeningSentences, listeningSentenceTargets } from './listening-sentence-align.mjs'
import { assertListeningSentenceTranslations, mergeReviewedListeningAnalysis } from './lib-listening-analysis.mjs'
import { isLocalReviewOrigin, withReviewPaperLock } from './review-target.mjs'
import { writeLectureReviewSheet } from './lib-lecture-review-sheet.mjs'
import { WORKER_TIERS, askedWorkerRoles, createNextFeed, proofreadTier, enqueue, logFromMessage, mainEffortProblem, resolveWorkerRoles, round2Item, setNext, writeNextFile } from './lib-next-queue.mjs'
import { repeatedPageTops } from '../../shared/paper-qa/dataText.mjs'
import { missingUnderlines } from './lib-source-marks.mjs'
import { strayUnderlines } from './lib-stray-underline.mjs'
import { PAPER_QA_DECISIONS, PAPER_QA_REPORT, readPaperQaDecisions, runPaperQa, summarizePaperQa, writePaperQaReport, withDataQa, withListeningChecks, writingGivensStop } from './lib-paper-qa.mjs'
import { blindSolveSources, blindSolveStop, blindSolveSummary, blindSolveUnreadableStop, blindSolveWorker, heldFlagsFile, runBlindSolve, summaryProof, summaryUnreadableAsk, summaryUnreadableProblems } from './lib-blind-solve-import.mjs'
import { listeningEdgeSubject, readListeningEdgeResult, runListeningEdgeCheck } from './lib-listening-edge-gate.mjs'
import { RECORDING_TRANSCRIPT_ID } from '../../server/paper-import/nck1DocxMaterializationProducer.mjs'
import { recordingCheckIssues } from './lib-listening-recording-check.mjs'
import { checkAgainstRecording, openMessage, refreshRecordingCheck } from './listening-recording-check.mjs'
import { LISTENING_RECORDING_CHECK_FILE } from '../../server/paper-import/listeningRecordingCheckFile.mjs'
import { WRITING_GIVENS_REVIEW_FILE } from '../../server/paper-import/writingGivensReview.mjs'
import { replayWritingPromptGivens } from './writing-prompt-givens.mjs'
import { combineStops, textGateIssues, textGateMessage } from './lib-text-gate.mjs'
import { lineWrapWalkRows } from './detect-line-wrap-splits.mjs'
import { compareWalkRounds, onlyLookMissing, walkConclusion, walkPartsNotRun } from '../../shared/paper-qa/walkFindings.mjs'
import { LECTURE_DRAFT_REJECTED_EXIT } from './lecture-redo.mjs'
import { carryLectureDrafts, installLectures, lectureProblemText, lectureSubmitProblems, mergedLectureProblems, readLectureInstall, uninstallLectures, withoutContractText } from './lib-lecture-install.mjs'
import { LOOK_REQUEST_FILE, LOOK_RESULT_FILE, walkLookItem } from '../paper-walk/look.mjs'
import { checkOnlinePack } from '../paper-walk/block-pdf.mjs'
import { DONE_SHEET_FILE, buildDoneSheet, doneSheetFixes, doneSheetHeadline, doneSheetTable } from './lib-done-sheet.mjs'
import { recordGaps } from '../paper-dictionary/vocab-report/pending.mjs'
import { checkIssuedPack, issuePack, packSettled, packUnjudged } from './lib-pdf-upgrade-pack.mjs'
import { expireDoneSheet, onlineSession, readDoneDecisions, readLocal, readOnline, readOnlinePassages, readOnlineRevision } from './lib-done-sheet-read.mjs'
import { FINDING_DECISION_FORMAT, advanceLectureReview, findingLines, lectureReviewerCount, lectureReviewPrompt, reviewerFile } from './lib-lecture-review.mjs'
import { CANNOT_TAKE_APART, readTakesApart, takesApartText } from './lib-takes-apart.mjs'
import { LISTENING_LECTURE_GROUP, advanceListeningLectureReview, listeningDraftDigest, listeningLectureReviewers, listeningLectureStop, repairsOnlineVersion } from './lib-listening-lecture-review.mjs'
import { overwrittenLines } from './lib-line-restore.mjs'
import { carryGoState, goEnvironment } from './lecture-go.mjs'
import { askedLectureWriter, changeLines, doublePriceNow, draftChanges } from './lib-lecture-go.mjs'
import { strayGroups } from './lib-lecture-mark-quotes.mjs'
import { wideMarks } from './lib-lecture-wide-marks.mjs'
import { askedShortLectures, lectureSource, putShortDraftsAside, refreshDraft, writeShortBrief } from './lecture-short.mjs'
import { againstDrafts, answersFile, askedDualAnswers, dualAnswersProblem, leftoverProblems, leftoverWorker, prepareDualAnswers, settleDualAnswers } from './dual-answers.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const scripts = path.join(root, 'scripts/import-pipeline')
const ASR_VENV = process.env.EQB_ASR_VENV || path.join(os.homedir(), '.local/share/eqbank-listening-asr')
const ASR_MODEL = process.env.EQB_ASR_MODEL || WHISPER_TURBO_SNAPSHOT
// Primary listening ASR (Owner 2026-12-07): Parakeet TDT v2 on every host; Apple
// SpeechAnalyzer stays selectable on macOS 26 with EQB_LISTENING_PRIMARY_ASR=apple.
const PRIMARY_ASR = process.env.EQB_LISTENING_PRIMARY_ASR || 'parakeet'
if (!['parakeet', 'apple'].includes(PRIMARY_ASR)) throw new Error('EQB_LISTENING_PRIMARY_ASR 只能是 parakeet 或 apple')
const PRIMARY_ASR_DIR = PRIMARY_ASR === 'apple' ? 'asr-apple-v2' : 'asr-parakeet-v1'
// In-process projections (pagination merge) and every child share the page-replay cache.
process.env.EQB_OCR_RASTER_CACHE_DIR ||= path.join(os.homedir(), '.cache/eqbank/ocr-raster-v1')
const env = {
  ...process.env,
  PATH: [path.join(ASR_VENV, 'bin'), path.dirname(process.execPath), process.env.PATH].join(':'),
}
const AGENT_KEYCHAIN_SERVICE = 'eqbank-import-agent'

function reviewTarget() {
  const binding = path.join(root, '.amp/import-review-origin')
  const origin = existsSync(binding) ? readFileSync(binding, 'utf8').trim() : ''
  if (!origin || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/u.test(origin)) return { local: true }
  return { local: false, origin: new URL(origin).origin, username: process.env.QUESTION_BANK_IMPORT_OPS_AGENT_USERNAME || 'droid-import' }
}
const target = reviewTarget()
// The cloud environment names production. A paper bound to the local Review must not read that name in
// this process either. Children that reach the Review get the local origin from local-review.mjs.
if (target.local) delete process.env.QUESTION_BANK_IMPORT_OPS_ORIGIN
const reviewEnv = target.local ? env : {
  ...env,
  QUESTION_BANK_IMPORT_OPS_ORIGIN: target.origin,
  QUESTION_BANK_IMPORT_OPS_AGENT_USERNAME: target.username,
  QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN: '',
  EQB_ORIGIN: target.origin,
}

// Signed in to the site the bound paper is read from; a local Review leaves that to the default.
const boundSession = () => onlineSession(target.local ? {} : { origin: target.origin })

// A judgement stop. `details` (optional) lands in next.json: evidence paths, the file the
// Agent writes its decision to, and the command that resumes after it.
class Stop extends Error {
  constructor(message, details = {}) {
    super(message)
    this.details = details
  }
}

// What the orchestrating Agent must do after this command; written to fast/next.json.
const nextFeed = createNextFeed()
// next.json reports the paper as done after a production report, or once the local
// lecture revision is uploaded.
let paperDone = false

function fail(message) {
  throw new Error(message)
}

function option(args, name) {
  const index = args.indexOf(name)
  return index === -1 ? null : args[index + 1]
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function writeJson(file, value, flag = 'w') {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function tail(text, lines = 25) {
  return String(text).trim().split('\n').slice(-lines).join('\n')
}

function lastJson(text) {
  for (let index = text.indexOf('{'); index !== -1; index = text.indexOf('{', index + 1)) {
    try {
      return JSON.parse(text.slice(index).trim())
    } catch {
      // keep looking for the start of the final JSON document
    }
  }
  return null
}

function workDirectory(paperId) {
  if (!/^paper-[a-z0-9-]+$/u.test(paperId || '')) fail('paperId must look like paper-…')
  return path.join(root, 'imports/ocr-proofread', paperId)
}

function context(paperId) {
  const work = workDirectory(paperId)
  const fast = path.join(work, 'fast')
  const statePath = path.join(fast, 'state.json')
  return {
    paperId,
    paperDir: path.join(scripts, 'papers', paperId),
    work,
    fast,
    logs: path.join(fast, 'logs'),
    statePath,
    state: existsSync(statePath) ? readJson(statePath) : { paperId, steps: {}, background: {}, data: {} },
  }
}

function save(ctx) {
  writeJson(ctx.statePath, ctx.state)
}

function say(message) {
  console.log(message)
}

async function step(ctx, name, fn, refresh = false) {
  const done = ctx.state.steps[name]
  if (done?.finishedAt && !refresh) {
    say(`= ${name}（已完成，${done.seconds}s）`)
    return done.result
  }
  const started = Date.now()
  const entry = { startedAt: new Date(started).toISOString() }
  if (name === 'push') {
    entry.attemptId = randomUUID()
    mkdirSync(ctx.fast, { recursive: true })
    // Append before updating state: an interruption must invalidate older receipts.
    appendFileSync(path.join(ctx.fast, 'push-attempts.jsonl'), `${JSON.stringify({ paperId: ctx.paperId, ...entry })}\n`)
  }
  ctx.state.steps[name] = entry
  save(ctx)
  const result = await fn()
  const seconds = Math.round((Date.now() - started) / 100) / 10
  ctx.state.steps[name] = { ...ctx.state.steps[name], finishedAt: new Date().toISOString(), seconds, result: result ?? null }
  save(ctx)
  appendFileSync(path.join(ctx.fast, 'timeline.txt'), `${ctx.state.steps[name].finishedAt} ${name} ${seconds}s\n`)
  say(`✓ ${name} ${seconds}s`)
  return result
}

function cli(script, ...args) {
  return [path.join(scripts, script), ...args]
}

// Runs one repository CLI; full output goes to fast/logs/<label>.log, the parsed final JSON
// document is returned. `review` routes the command to the bound Review target; `only` is the whole environment of a
// command that must not see the rest.
function run(ctx, label, args, { review = false, only = null } = {}) {
  const viaLocal = review && target.local
  const argv = viaLocal ? [path.join(scripts, 'local-review.mjs'), 'run', '--', process.execPath, ...args] : args
  const pushAttempt = label === 'push' ? { ...ctx.state.steps.push } : null
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, { cwd: root, env: only ?? (review ? reviewEnv : env), stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      const log = path.join(ctx.logs, pushAttempt ? `push-${pushAttempt.attemptId}.log` : `${label}.log`)
      mkdirSync(ctx.logs, { recursive: true })
      const header = pushAttempt ? `${JSON.stringify({ type: 'fast-push-attempt-v1', paperId: ctx.paperId, ...pushAttempt })}\n` : ''
      const footer = pushAttempt ? `\n${JSON.stringify({ type: 'fast-push-exit-v1', attemptId: pushAttempt.attemptId, code, signal: child.signalCode })}\n` : ''
      writeFileSync(log, `${header}$ ${args.map((arg) => path.relative(root, arg) || arg).join(' ')}\n${out}\n--- stderr\n${err}${footer}`, pushAttempt ? { flag: 'wx' } : {})
      if (code === 0) resolve(lastJson(out) ?? { stdout: out.trim() })
      else reject(Object.assign(new Error(`${label} 失败（exit ${code}），日志 ${path.relative(root, log)}\n${tail(err || out)}`), { exitCode: code }))
    })
  })
}

function background(ctx, name, command, args) {
  mkdirSync(ctx.logs, { recursive: true })
  const log = path.join(ctx.logs, `${name}.log`)
  const fd = openSync(log, 'a')
  const child = spawn(command, args, { cwd: root, env, detached: true, stdio: ['ignore', fd, fd] })
  child.unref()
  ctx.state.background[name] = { pid: child.pid, log, startedAt: new Date().toISOString(), command, args }
  save(ctx)
  return child
}

// Three editions paginate concurrently, each loading a ~30 MB print document; under that load
// Chromium's 30 s setContent "load" wait has timed out while the same edition passes alone.
const TRANSIENT_RENDER_FAILURE = /page\.setContent: Timeout \d+ms exceeded/u

async function waitBackground(ctx, name, finished) {
  let job = ctx.state.background[name]
  if (!job) fail(`后台任务 ${name} 没有启动`)
  while (alive(job.pid) && !finished()) await sleep(2000)
  while (alive(job.pid)) await sleep(500)
  if (!finished() && !job.retried && job.command && TRANSIENT_RENDER_FAILURE.test(tail(readFileSync(job.log, 'utf8')))) {
    say(`↻ ${name} 页面加载超时，单独重跑一次`)
    background(ctx, name, job.command, job.args)
    job = ctx.state.background[name] = { ...ctx.state.background[name], retried: true }
    save(ctx)
    while (alive(job.pid) && !finished()) await sleep(2000)
    while (alive(job.pid)) await sleep(500)
  }
  if (!finished()) fail(`后台任务 ${name} 未完成，日志 ${path.relative(root, job.log)}\n${tail(readFileSync(job.log, 'utf8'))}`)
}

function materializationPath(ctx) {
  return path.join(ctx.paperDir, 'materialization/nck1-source-materialization-v1.json')
}

function hasListening(ctx) {
  return productSet(ctx).hasListening
}

function productSet(ctx, projection = null) {
  return fastProductSet(projection?.config || readJson(path.join(ctx.paperDir, 'config.json')),
    projection ? projection.paginationSlotBindings.filter(entry => entry.familyContractId === 'listening').length : undefined)
}

function archive(ctx, file, label = '') {
  if (!existsSync(file)) return
  const target = path.join(ctx.work, 'superseded', `${new Date().toISOString().replace(/[:.]/gu, '-')}-${label}${path.basename(file)}`)
  mkdirSync(path.dirname(target), { recursive: true })
  renameSync(file, target)
}

// ---------- prep ----------

async function restartLocalReview(ctx) {
  const localReview = path.join(scripts, 'local-review.mjs')
  spawnSync(process.execPath, [localReview, 'down'], { cwd: root, env, encoding: 'utf8' })
  await run(ctx, 'local-review-up', [localReview, 'up'])
}

function startAsr(ctx, { tag = null, extent = ['--whole-file'] } = {}) {
  const playback = path.join(ctx.paperDir, 'materialization/listening-audio/playback.mp3')
  if (!tag) {
    const name = PRIMARY_ASR_DIR
    const out = path.join(ctx.fast, name)
    const completed = path.join(out, 'completed.json')
    // A failed primary run still writes completed.json (with error); never reuse it as evidence.
    if (existsSync(completed) && !readJson(completed).error
      && readJson(completed).audioSha256 === sha256(readFileSync(playback))) return [name]
    const python = PRIMARY_ASR === 'apple' ? 'python3' : path.join(ASR_VENV, 'bin/python')
    const adapter = PRIMARY_ASR === 'apple' ? 'transcribe-listening-apple.py' : 'transcribe-listening-parakeet.py'
    if (!alive(ctx.state.background[name]?.pid)) background(ctx, name, python, [
      path.join(scripts, 'asr-slot.py'), python, path.join(scripts, adapter), playback, out,
    ])
    return [name]
  }
  const original = readdirSync(path.join(ctx.paperDir, 'source')).find((name) => name.startsWith('listening-audio'))
  if (!original) fail('找不到 source/listening-audio.*')
  const names = []
  for (const vad of [true, false]) {
    const name = `asr-${vad ? 'vad' : 'novad'}${tag ? `-${tag}` : ''}`
    names.push(name)
    const out = path.join(ctx.fast, name)
    if (existsSync(path.join(out, 'completed.json'))) continue
    archive(ctx, out)
    // The original recording is the immutable input binding; Materialization keeps changing
    // during the run and the script refuses inputs that change underneath it.
    background(ctx, name, path.join(ASR_VENV, 'bin/python'), [
      path.join(scripts, 'asr-slot.py'), path.join(ASR_VENV, 'bin/python'),
      path.join(scripts, 'transcribe-listening-windows.py'), playback, path.join(ctx.paperDir, 'source', original), out,
      '--model-snapshot', ASR_MODEL, '--language', 'en', ...extent, ...(vad ? ['--vad'] : []),
    ])
  }
  return names
}

function startFigureDetection(ctx) {
  if (env.EQB_OVIS_FIGURE === 'off' || alive(ctx.state.background['ovis-figure']?.pid)) return
  const python = env.EQB_OVIS_FIGURE_PYTHON || path.join(os.homedir(), '.local/share/eqbank-ocr/bin/python')
  try {
    background(ctx, 'ovis-figure', python, [
      path.join(scripts, 'asr-slot.py'), python, path.join(scripts, 'ocr-figure-detect.py'),
      '--pages', path.join(ctx.work, 'trace.json'),
      '--output', path.join(ctx.fast, 'figure-candidates.json'),
    ]).on('error', (error) => say(`Ovis shadow 后台启动失败：${error.message}`))
  } catch (error) {
    say(`Ovis shadow 后台启动失败：${error.message}`)
  }
}

// Re-transcribes a sub-range with shifted window boundaries, for groups whose first reading
// straddles a 5-second window overlap and drifts in both full-file runs.
async function asrExtra(ctx, args) {
  const start = Number(option(args, '--start'))
  const end = Number(option(args, '--end'))
  const tag = option(args, '--tag')
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !/^[a-z0-9]+$/u.test(tag || '')) {
    fail('Usage: fast-import.mjs asr-extra <paperId> --start <s> --end <s> --tag <a-z0-9>')
  }
  const names = startAsr(ctx, { tag, extent: ['--start', String(start), '--end', String(end)] })
  for (const name of names) {
    await waitBackground(ctx, name, () => existsSync(path.join(ctx.fast, name, 'completed.json')))
  }
  const windows = readJson(path.join(ctx.fast, names[1], 'completed.json')).windows
  say(JSON.stringify({ tag, start, end, windows: windows.length,
    evidencePaths: names.map((name) => `listening-review-evidence/${name.slice(4)}-window-NNN.json`) }, null, 2))
}

// The answer pages through a second recognizer (BUB-784). Whatever goes wrong, the proofreaders do them as before.
async function readAnswersTwice(ctx, asked) {
  const old = reason => { say(`答案页照旧整页校对：${reason}`); return { mode: null, reason, rowPages: [] } }
  if ((ctx.state.data.formatProfileBinding?.profileId ?? 'nck1') !== 'nck1') return old('这种卷型还没接两套识别')
  try {
    const problem = dualAnswersProblem()
    if (problem) return old(problem)
    const { documents } = readJson(path.join(ctx.paperDir, 'universal-source-manifest.json'))
    const pdfs = Object.fromEntries(documents.filter(({ documentId }) => /^official-answers-/u.test(documentId))
      .map(document => [document.documentId, new Uint8Array(readFileSync(path.join(ctx.paperDir, document.path)))]))
    const read = await prepareDualAnswers({ work: ctx.work, pdfs })
    say(`答案页两套识别：${read.rowPages.length} 页逐行比（${read.rows} 行，剩 ${read.asked} 行要看图），${read.wholePages.length} 页照旧整页校对`
      + `${read.wholePages.map(({ key, reason }) => `\n  ${key}：${reason}`).join('')}`)
    return { mode: asked, ...read }
  } catch (error) {
    return old(error.message)
  }
}

function proofreadPlan(ctx, most, settledPages = []) {
  const all = readJson(path.join(ctx.work, 'trace.json')).pages
    .map((page) => ({ key: page.key, weight: page.words.length + 60 }))
  const sum = pages => pages.reduce((total, page) => total + page.weight, 0)
  const pages = all.filter(({ key }) => !settledPages.includes(key))
  if (!pages.length) return []
  const total = sum(pages)
  const workers = Math.max(1, Math.ceil(most * total / sum(all)))
  const groups = [[]]
  let filled = 0
  for (const page of pages) {
    if (filled >= total / workers && groups.length < workers) {
      groups.push([])
      filled = 0
    }
    groups.at(-1).push(page.key)
    filled += page.weight
  }
  return groups.map((keys) => ({
    pages: keys,
    outputs: [
      ...keys.map((key) => path.join(ctx.work, 'drafts', `${key}.json`)),
      path.join(ctx.work, 'source-flags', `${keys[0]}.json`),
    ],
    prompt: [
      `在 worktree ${root} 校对 OCR。paperId ${ctx.paperId}，只负责页 ${keys.join(', ')}。`,
      `按 scripts/import-pipeline/ocr-proofread-rules.md，对照 imports/ocr-proofread/${ctx.paperId}/pages/<页键>.png 原图，`,
      `逐页修改 imports/ocr-proofread/${ctx.paperId}/drafts/<页键>.json；再按规则“顺带记录”一节写`,
      `imports/ocr-proofread/${ctx.paperId}/source-flags/${keys[0]}.json（pages 填 ${JSON.stringify(keys)}）。`,
      ...(ctx.state.data.formatProfileBinding?.profileId === 'national-legacy' ? [
        `全国旧卷 answers 用稳定题目 ID 作键：听力 listening:1 至 listening:20；笔试 question:${ctx.paperId}:21 至 :70；改错 question:${ctx.paperId}:error-correction:1 至 :10。`,
        'OCR 草稿保留原始题号；笔试若从 1 重新编号，答案 ID 对应正式题号加 20。改错保持原答案标签或无标签，不编造 71–80。',
      ] : []),
      `自检：PATH="${path.dirname(process.execPath)}:$PATH" node scripts/import-pipeline/ocr-proofread.mjs compile ${ctx.paperId} --pages ${keys.join(',')}`,
      '只写上述文件，不联网，不运行其他写命令。完成后按规则“完成后回报”简短回报。',
    ].join('\n'),
  }))
}

async function prep(ctx, args) {
  const effort = mainEffortProblem()
  if (effort) fail(effort)
  const separator = args.indexOf('--')
  const initArgs = separator === -1 ? [] : args.slice(separator + 1)
  const own = separator === -1 ? args : args.slice(0, separator)
  const profileId = option(own, '--profile') || 'nck1'
  const configPath = path.join(ctx.paperDir, 'config.json')
  const savedBinding = existsSync(configPath) ? readJson(configPath).formatProfileBinding : ctx.state.data.formatProfileBinding
  const formatProfileBinding = importFormatBinding(profileId, savedBinding?.version)
  if (existsSync(configPath)
    && stableStringify(readJson(configPath).formatProfileBinding ?? null) !== stableStringify(formatProfileBinding)) {
    fail('已有任务的 profile 与本次 --profile 不同；拒绝覆盖或续跑')
  }
  if (ctx.state.data.formatProfileBinding !== undefined
    && stableStringify(ctx.state.data.formatProfileBinding) !== stableStringify(formatProfileBinding)) {
    fail('任务绑定的 profile 版本不同；拒绝续跑')
  }
  if (formatProfileBinding) {
    ctx.state.data.formatProfileBinding = formatProfileBinding
    save(ctx)
  }
  const audio = option(own, '--audio')
  const declaration = option(own, '--listening')
  // Validate before init writes anything; absence of audio is never a declaration.
  declareFastListening({}, declaration, audio)
  const workers = Number(option(own, '--proofreaders') || 7)
  const askedDual = askedDualAnswers(own)
  recordLectureWriter(ctx, own)
  recordShortLectures(ctx, own)
  // Recorded so a compacted or replaced session keeps dispatching this paper the same way (BUB-678).
  const roles = resolveWorkerRoles({ recorded: ctx.state.data.workerRoles, asked: askedWorkerRoles(own),
    initialized: Boolean(ctx.state.steps.init?.finishedAt), dispatched: Boolean(ctx.state.steps['round1-plan']?.finishedAt) })
  if (roles !== ctx.state.data.workerRoles) {
    ctx.state.data.workerRoles = roles
    save(ctx)
  }
  await step(ctx, 'init', async () => {
    // Papers started before BUB-624 carry no flag; their later rework is not held for it.
    ctx.state.data.blindSolve = true
    // Later papers also ask before a printed word is changed (BUB-754).
    ctx.state.data.wordsAsked = true
    if (existsSync(path.join(ctx.paperDir, 'config.json'))) return { existing: true }
    if (!initArgs.length) fail('新卷需要在 -- 之后给出 universal-nck1 init 参数')
    await run(ctx, 'init', cli('universal-nck1.mjs', 'init', ctx.paperId, ...initArgs,
      ...(formatProfileBinding ? ['--profile', profileId] : [])))
    return { initialized: true }
  })
  await step(ctx, 'source-listening', () => {
    const file = path.join(ctx.paperDir, 'config.json')
    const config = readJson(file)
    const next = declareFastListening(config, declaration, audio)
    if (next !== config) writeJson(file, next)
    return { listening: next.listening ?? 'present' }
  })
  declareFastListening(readJson(path.join(ctx.paperDir, 'config.json')), declaration, audio)
  await step(ctx, 'audio-ocr-review', async () => {
    const jobs = [run(ctx, 'ocr-evidence', cli('ocr-proofread.mjs', 'evidence', ctx.paperId))
      .then(() => startFigureDetection(ctx))]
    if (target.local) jobs.push(restartLocalReview(ctx))
    if (audio) {
      jobs.push(run(ctx, 'stage-audio', cli('universal-nck1.mjs', 'stage-listening-audio', ctx.paperId, '--audio', path.resolve(audio)))
        .then(() => startAsr(ctx)))
    }
    await Promise.all(jobs)
    return { listening: Boolean(audio) }
  })
  // Also resume detection when prep reuses an already completed evidence step.
  startFigureDetection(ctx)
  await step(ctx, 'worksheets', () => run(ctx, 'worksheets', cli('ocr-proofread.mjs', 'worksheets', ctx.paperId)))
  // Only before the pages are handed out: a paper already with its proofreaders keeps their drafts.
  const readTwice = ctx.state.steps['answers-read-twice']?.finishedAt
  const handedOut = !readTwice && ctx.state.steps['round1-plan']?.finishedAt
  if (askedDual && handedOut) say('答案页照旧整页校对：这份卷的校对已经派过，--dual-answers 只在第一次 prep 时有用')
  const dual = readTwice || (askedDual && !handedOut) ? await step(ctx, 'answers-read-twice', () => readAnswersTwice(ctx, askedDual)) : { mode: null }
  const leftover = dual.mode === 'on' ? leftoverWorker({ work: ctx.work, paperId: ctx.paperId }) : null
  const plan = await step(ctx, 'round1-plan', async () => {
    const workersPlan = proofreadPlan(ctx, workers, dual.mode === 'on' ? dual.rowPages : [])
    writeJson(path.join(ctx.fast, 'round1.json'), workersPlan)
    return { workers: workersPlan.length }
  })
  const workersPlan = readJson(path.join(ctx.fast, 'round1.json'))
  say(`\n第一轮：并行派发 ${plan.workers} 个 worker（题卷页 small，答案页 medium），提示词如下；全部完成后运行 after-proofread。`)
  for (const [index, worker] of workersPlan.entries()) {
    say(`\n--- worker ${index + 1}（${worker.pages.join(', ')}）\n${worker.prompt}`)
    enqueue(nextFeed, { kind: 'worker', round: 1, label: `worker ${index + 1}`, tier: proofreadTier(worker.pages),
      pages: worker.pages, outputs: worker.outputs.map(file => path.relative(root, file)), prompt: worker.prompt })
  }
  if (leftover) {
    say(`\n--- 答案页拿不准的行\n${leftover.prompt}`)
    enqueue(nextFeed, { kind: 'worker', round: 1, label: '答案页拿不准的行', tier: proofreadTier(leftover.pages),
      pages: leftover.pages, outputs: [path.relative(root, leftover.output)], prompt: leftover.prompt })
  }
  setNext(nextFeed, `node scripts/import-pipeline/fast-import.mjs after-proofread ${ctx.paperId}`)
}

// Once, before anything reads the drafts: later edits of a draft are not overwritten.
function settleAnswersReadTwice(ctx) {
  const mode = ctx.state.steps['answers-read-twice']?.result?.mode
  if (mode === 'on') {
    const problems = leftoverProblems({ work: ctx.work })
    if (problems.length) throw new Stop(`答案页拿不准的行还没写完：\n${problems.join('\n')}`, { writeTo: path.relative(root, answersFile(ctx.work)) })
    return settleDualAnswers({ work: ctx.work })
  }
  if (mode !== 'check') return null
  const report = againstDrafts({ work: ctx.work })
  const file = path.join(ctx.fast, 'dual-answers/against-drafts.json')
  writeJson(file, report)
  say(`两套识别一致 ${report.compared} 行，和校对稿不同 ${report.different.length} 行，逐处对原页：${path.relative(root, file)}`)
  return { compared: report.compared, different: report.different.length }
}

// ---------- after-proofread ----------

function readFlags(ctx) {
  const dir = path.join(ctx.work, 'source-flags')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => name.endsWith('.json')).sort()
    .map((name) => ({ name, ...readJson(path.join(dir, name)) }))
}

function applySubtitlesAndCheckWatermarks(ctx) {
  const flags = readFlags(ctx)
  const file = materializationPath(ctx)
  const materialization = readJson(file)
  const { edits, missing } = markSourceHeadings(materialization, flags)
  if (missing.length) throw new Stop(`以下篇名或小标题在 Materialization 段落中找不到完全相同的文字，请人工处理后重跑：\n${missing.join('\n')}`)
  if (edits.length) {
    writeFileSync(file, `${JSON.stringify(materialization, null, 2)}\n`)
    const logPath = path.join(ctx.work, 'materialization-edits.json')
    const log = existsSync(logPath) ? readJson(logPath) : { paperId: ctx.paperId, edits: [] }
    log.edits.push(...edits)
    writeJson(logPath, log)
  }
  const text = readFileSync(file, 'utf8').toLowerCase()
  const leaks = [...new Set(flags.flatMap((flag) => flag.watermarks || []))]
    .filter((mark) => String(mark).trim() && text.includes(String(mark).trim().toLowerCase()))
  if (leaks.length) throw new Stop(`Materialization 里仍有水印文字：${leaks.join('、')}`)
  const titles = edits.filter(edit => edit.change.endsWith('→title')).length
  return { subtitles: edits.length - titles, titles, watermarksChecked: flags.flatMap((flag) => flag.watermarks || []).length }
}

const answerComparisonPath = ctx => path.join(ctx.work, 'handoff/qa/answer-key-comparison.json')
const hasAnswerComparisonFailures = report =>
  ['conflicts', 'missing', 'mismatches', 'omitted'].some(key => report[key]?.length)

function answerCheck(ctx) {
  const comparison = comparePageAnswers(readJson(materializationPath(ctx)), readFlags(ctx))
  const { compared, conflicts, missing, mismatches, omitted } = comparison
  writeJson(answerComparisonPath(ctx), {
    paperId: ctx.paperId, method: 'proofreader-page-transcription-vs-answerKey', ...comparison })
  if (hasAnswerComparisonFailures(comparison)) {
    archive(ctx, path.join(ctx.paperDir, 'signals/ai-answer-check.json'))
    delete ctx.state.steps['answer-check']
    save(ctx)
    const details = [
      ...conflicts.map(({ key, first, current }) =>
        `抄录冲突 ${key}（${first.name}=${first.value}，${current.name}=${current.value}）`),
      ...omitted.map(key => `材料化漏题 ${key}`),
      ...missing.map(key => `缺抄录 ${key}`),
      ...mismatches.map(entry => `答案不一致 ${entry.questionId ?? entry.number}（key=${entry.answerKey}，原页=${entry.transcribed}）`),
    ]
    throw new Stop(`答案核对未通过：${details.join('；')}。对照答案页原图处理后重跑。`)
  }
  return { compared }
}

// Application writing has no prose summary targets; its summary writer reads the task
// and writes a one-sentence Chinese gist instead (Owner 2026-12-07).
function gistGroups(ctx) {
  const file = path.join(ctx.fast, 'search-metadata-request.json')
  if (!existsSync(file)) return []
  return readJson(file).sourceGroups.filter((group) => group.family === 'application-writing')
    .map(({ groupId, family, blocks, writingTask }) => ({ groupId, family, blocks, writingTask }))
}

// `proof` (summaryProof) also moves a part aside when the wording under it changed beyond the corrections on
// the list of print errors; parts written before it was recorded are kept by ID alone (BUB-754).
export function splitSummaries(ctx, parts, proof = null) {
  const request = readJson(path.join(ctx.fast, 'summaries-request.json'))
  const gists = gistGroups(ctx)
  const weight = (group) => group.targets.reduce((sum, target) => sum + JSON.stringify(target.content).length, 0)
  const buckets = Array.from({ length: Math.max(1, Math.min(parts, request.groups.length)) }, () => ({ groups: [], gists: [], weight: 0 }))
  for (const group of [...request.groups].sort((left, right) => weight(right) - weight(left))) {
    const lightest = buckets.reduce((best, bucket) => (bucket.weight < best.weight ? bucket : best))
    lightest.groups.push(group)
    lightest.weight += weight(group)
  }
  for (const group of gists) {
    const lightest = buckets.reduce((best, bucket) => (bucket.weight < best.weight ? bucket : best))
    lightest.gists.push(group)
    lightest.weight += JSON.stringify(group.writingTask).length
  }
  const keywordPrompt = readFileSync(path.join(root, 'prompts/group-keywords-v1.md'), 'utf8')
  return buckets.map((bucket, index) => {
    const file = path.join(ctx.fast, 'summaries-parts', `request-${index + 1}.json`)
    const groups = request.groups.filter((group) => bucket.groups.includes(group))
    writeJson(file, { ...request, groups, gistGroups: bucket.gists, keywordPrompt })
    // Authored parts are reused by ID across redo; a recompile that changed paragraphs (e.g. a
    // text run restored from a figure) leaves a part citing old IDs, so it moves aside for rewrite.
    const part = path.join(ctx.fast, 'summaries-parts', `part-${index + 1}.json`)
    const before = ctx.state?.data?.summaryParts?.find((old) => path.basename(old.file) === path.basename(file))
    if (existsSync(part)) {
      const ids = (groupList) => groupList.flatMap((group) => (group.targets || group.paragraphs)
        .map((item) => `${group.groupId} ${item.paragraphId}`)).sort().join('\n')
      if (ids(readJson(part).groups || []) !== ids(groups)
        || (proof && Object.entries(before?.texts ?? {}).some(([groupId, digest]) => !proof.stands(groupId, digest)))) archive(ctx, part)
    }
    const texts = proof && Object.fromEntries([...groups, ...bucket.gists].map(({ groupId }) => [groupId, proof.texts[groupId]]))
    // A finished part written before the writers were asked for print errors stays as it is.
    const asksUnreadable = Boolean(ctx.state?.data?.blindSolve) && (bucket.gists.length > 0 || bucket.groups.some(({ sourceGroup }) => sourceGroup?.family === 'continuation-writing'))
      && (!existsSync(part) || Boolean(before?.asksUnreadable))
    return { file, groups: bucket.groups.length, gists: bucket.gists.length, ...(asksUnreadable ? { asksUnreadable } : {}), ...(texts ? { texts } : {}),
      targets: bucket.groups.reduce((sum, group) => sum + group.targets.length, 0) }
  })
}

function startPagination(ctx, candidateDigest, editions = productSet(ctx).editions, economyPageLimit = ctx.state.data.economyPageLimit ?? 8) {
  const limits = { ...importLargePageLimits(ctx.state.data), economyPageLimit }
  for (const edition of editions) {
    const limit = limits[`${edition === 'economy8' ? 'economy' : edition}PageLimit`]
    const out = path.join(ctx.fast, 'pagination', edition)
    const report = path.join(out, 'report.json')
    const previous = existsSync(report) ? readJson(report) : null
    if (previous?.status === 'success' && previous.candidateDigest === candidateDigest
      && previous.selectedPlan?.targetPages === limit) continue
    archive(ctx, out)
    mkdirSync(out, { recursive: true })
    // One process per edition: the Chromium pool renders serially inside a process.
    background(ctx, `pagination-${edition}`, process.execPath, cli('review.mjs', 'pagination-qa', ctx.paperId,
      '--edition', edition, '--auto', '--output', out,
      ...(limit === ({ economy8: 9, largeComplete: 13, largeNoListening: 11 })[edition]
        || limit === ({ economy8: 10, largeComplete: 14, largeNoListening: 12 })[edition]
        ? [({ economy8: '--economy-page-limit', largeComplete: '--large-complete-page-limit', largeNoListening: '--large-no-listening-page-limit' })[edition], String(limit)] : [])))
  }
}

function listeningGroups(ctx) {
  const request = readJson(path.join(ctx.fast, 'listening-review-request.json'))
  const transcript = request.transcript || readJson(materializationPath(ctx)).listening.transcript
  return [...transcript].sort((left, right) => Math.min(...left.questionNumbers) - Math.min(...right.questionNumbers))
    .map((group) => group.segmentId)
}

function fastListeningAnalysisRequest(document) {
  const sentenceTargets = Object.fromEntries(listeningSentenceTargets(document)
    .map(({ material, sentences }) => [material.segmentId, sentences.map(({ id, en }) => ({ id, en }))]))
  const input = buildListeningAnalysisAgentRequest({ materialization: document, sentenceTargets })
  return { sentenceTargets, request: { ...input, requestDigest: digestJson(input) } }
}

export function round2Prompts(ctx) {
  const prompts = []
  const relative = (file) => path.relative(root, file)
  for (const part of ctx.state.data.summaryParts) {
    const index = path.basename(part.file).match(/\d+/u)[0]
    prompts.push({ kind: 'summaries', label: `摘要 ${index}`, outputs: [path.join(ctx.fast, 'summaries-parts', `part-${index}.json`)], prompt: [
      `在 worktree ${root} 写段落摘要和关键词。读 ${relative(part.file)}：其中 prompt 是摘要要求，outputSchema 是摘要结构，groups 是本分片的题组（${part.groups} 组 ${part.targets} 段）；`
        + `keywordPrompt 是关键词和应用文大意的要求，gistGroups 是本分片的应用文（${part.gists ?? 0} 组）。`,
      `把结果写到 ${relative(path.join(ctx.fast, 'summaries-parts', `part-${index}.json`))}，格式为 {"groups":[{"groupId":…,"paragraphs":[{"paragraphId":…,"summary":…}]}],`
        + '"groupNotes":[{"groupId":…,"keywords":[6–8 个中文关键词],"gist":…}]}，',
      'groups 只含本分片的题组，每个 target 一条，paragraphId 原样照抄；groupNotes 给 groups 和 gistGroups 里的每一组各一条，gist 只给应用文写。',
      ...(part.asksUnreadable ? [summaryUnreadableAsk] : []),
      '只写这个文件，不联网，不运行写命令。完成后回报段数、关键词组数和拿不准之处。',
    ].join('\n') })
  }
  prompts.push({ kind: 'search-metadata', label: '检索 metadata', outputs: [path.join(ctx.fast, 'search-metadata-authored.json')], prompt: [
    'topicLabels、facetKey、route、features 只能从 request 的 controlledValues 原样复制。',
    '语法分类返工以整道题为单位，允许依据答案和原句重新判断 facetKey、role、route、features；错误路径只定位问题，不锁定已有 facet。不得把未知 route 自动映射到近义 route，不得新增词表值。',
    `在 worktree ${root} 写公开检索 metadata。读 ${relative(path.join(ctx.fast, 'search-metadata-request.json'))}，按其中说明与结构`,
    `写 ${relative(path.join(ctx.fast, 'search-metadata-authored.json'))}。只写这个文件，不联网，不运行 finalize 或其他写命令。完成后回报题组数。`,
  ].join('\n') })
  if (hasListening(ctx) && readJson(materializationPath(ctx)).listening?.state === 'captured') {
    const { materialization, answerCorrections } = loadNck1ReviewSource(ctx.paperDir)
    const file = path.join(ctx.fast, 'listening-analysis-request.json')
    const output = path.join(ctx.fast, 'listening-analysis-authored.json')
    const { request } = fastListeningAnalysisRequest(projectEffectiveAnswers(materialization, answerCorrections))
    if (existsSync(file) && digestJson(readJson(file)) !== digestJson(request)) {
      delete ctx.state.steps['listening-sentences']
      delete ctx.state.data.listeningAnalysisBinding
      save(ctx)
      archive(ctx, output)
      archive(ctx, path.join(ctx.paperDir, LISTENING_STAGED_ANALYSIS_FILE_NAME))
    }
    if (existsSync(output) && readJson(output)?.requestDigest !== request.requestDigest) archive(ctx, output)
    writeJson(file, request)
    if (!existsSync(output)) prompts.push({ kind: 'listening-analysis', label: '听力讲解', outputs: [output], prompt:
      `读 ${relative(file)}，只写 ${relative(output)}。回复为 {"requestDigest":…,"analysis":…,"recLabels":…}，`
      + '原样复制所读请求的 requestDigest，把按 outputContract 写的讲解放在 analysis 中；'
      + '再按 prompts/listening-rec-labels-v1.md 给每道题写 recLabels（错项陷阱和证据词组对应），和 analysis 并列。' })
  }
  return prompts
}

export async function runOcrReview(ctx, generationPlan = null, execute = run) {
  const operationPath = path.join(ctx.fast, 'ocr-generation-operation.json')
  const sealed = generationPlan ? { reused: false } : await execute(ctx, 'reuse-ocr', cli('review.mjs', 'reuse-ocr-confirmation', ctx.paperId,
    '--input', path.join(ctx.work, 'proofread-input.json')), { review: true })
  if (sealed.reused) {
    say(`= 复用已封存 OCR（${sealed.revisionId}）`)
    return sealed
  }
  const pushed = await execute(ctx, 'push-ocr', cli('review.mjs', 'push-ocr', ctx.paperId,
    ...(generationPlan ? ['--ocr-generation-plan', path.resolve(generationPlan)] : [])), { review: true })
  const revisionId = pushed.revisionId
  if (!revisionId) fail('push-ocr 没有返回 revisionId')
  if (generationPlan) writeJson(operationPath, { ...readJson(operationPath), revisionId })
  await execute(ctx, 'proofread-ocr', cli('review.mjs', 'proofread-ocr', ctx.paperId, '--revision', revisionId,
    '--input', path.join(ctx.work, 'proofread-input.json')), { review: true })
  await execute(ctx, 'pull-ocr', cli('review.mjs', 'pull-ocr-confirmation', ctx.paperId, '--revision', revisionId), { review: true })
  if (generationPlan) {
    writeJson(operationPath, { ...readJson(operationPath), completedAt: new Date().toISOString() })
    rmSync(path.join(ctx.fast, 'ocr-generation.lock'), { recursive: true })
  }
  return { revisionId, ...(pushed.localUploadId ? { localUploadId: pushed.localUploadId } : {}) }
}

// First-pass cuts for the recording transcript (listening-draft-cuts.mjs). Stops for the Agent when
// any material is uncertain; the draft stays in place to be corrected and passed back.
async function draftRecordingCuts(ctx) {
  const playback = path.join(ctx.paperDir, 'materialization/listening-audio/playback.mp3')
  if (!existsSync(playback)) fail('来源有听力但缺播放音频；请补齐音频。原卷无听力须在 prep 显式声明 --listening absent-by-exam-design')
  const audioSha256 = sha256(readFileSync(playback))
  const completedFile = path.join(ctx.fast, PRIMARY_ASR_DIR, 'completed.json')
  // Same as listening-redo: a transcript of an older playback is archived, never reused.
  if (existsSync(completedFile) && readJson(completedFile).audioSha256 !== audioSha256) {
    if (alive(ctx.state.background[PRIMARY_ASR_DIR]?.pid)) fail('旧音频 ASR 仍在运行')
    archive(ctx, path.dirname(completedFile))
  }
  const ready = () => existsSync(completedFile) && !readJson(completedFile).error && readJson(completedFile).audioSha256 === audioSha256
  if (!ready()) {
    for (const name of startAsr(ctx)) await waitBackground(ctx, name, ready)
  }
  const segments = readJson(path.join(path.dirname(playback), 'segments-v1.json'))
  const durationSeconds = segments.durationSeconds
  const worksheets = path.join(ctx.work, 'worksheets')
  const text = existsSync(worksheets) ? readdirSync(worksheets).filter(name => name.endsWith('.md'))
    .map(name => readFileSync(path.join(worksheets, name), 'utf8')).join('\n') : ''
  const groups = listeningGroupsFromText(text)
  const silence = measureListeningSilence(playback, durationSeconds)
  const edge = measureListeningEdgeSilence(playback, durationSeconds)
  if (silence.status !== 0 || edge.status !== 0) fail('听力静音检测失败')
  const draft = draftListeningCuts({ words: draftEvidenceWords(readJson(readJson(completedFile).evidence)),
    pauses: silence.pauses, edgePauses: edge.pauses, durationSeconds, groups: groups ?? DEFAULT_LISTENING_GROUPS })
  const notes = [...draft.notes, ...(groups ? [] : [{ segmentId: null, code: 'GROUPS_DEFAULT',
    note: '题卷里没读出第二节五段的题号范围，用全国卷默认 6-7、8-10、11-13、14-16、17-20；不符时 materialize 会停' }])]
  const file = path.join(ctx.fast, 'listening-draft-cuts', 'review.json')
  mkdirSync(path.dirname(file), { recursive: true })
  archive(ctx, file)
  writeJson(file, { schemaVersion: 'listening-review-v1', producer: LISTENING_DRAFT_CUTS.version,
    subject: { paperId: ctx.paperId, playbackAudioSha256: audioSha256, durationSeconds },
    groups: draft.groups, drafts: draft.drafts, issues: draft.issues, notes })
  for (const note of notes) say(`听力自动切段提示 · ${note.segmentId ?? '整卷'} · ${note.note ?? note.code}`)
  if (draft.issues.length) {
    throw new Stop(`听力自动切段拿不准：${draft.issues.map(issue => `${issue.segmentId ?? '整卷'} ${issue.code}${issue.note ? `（${issue.note}）` : ''}`).join('，')}。`
      + `对照录音改 ${path.relative(root, file)} 的 playback/occurrences（每段首遍完整播放）后续跑`, {
      evidence: [path.relative(root, file)],
      resume: `node scripts/import-pipeline/fast-import.mjs after-proofread ${ctx.paperId} --audio-transcript ${path.relative(root, file)}`,
    })
  }
  say(`听力自动切段 ${draft.groups.length} 段 → ${path.relative(root, file)}`)
  return file
}

function restoreFigureSizes(ctx, args) {
  return step(ctx, 'figure-sizes', async () => {
    const { changes } = await run(ctx, 'figure-sizes', cli('ocr-proofread.mjs', 'figure-sizes', ctx.paperId,
      ...(args.includes('--body-width-ratio') ? ['--body-width-ratio', option(args, '--body-width-ratio') ?? ''] : [])))
    if (changes.length) {
      const logPath = path.join(ctx.work, 'materialization-edits.json')
      const log = existsSync(logPath) ? readJson(logPath) : { paperId: ctx.paperId, edits: [] }
      log.edits.push(...changes.map((change) => ({
        target: `/media[mediaId=${change.mediaId}]/presentation/widthRatio`,
        reason: `OCR producer 默认图宽 ${change.from}；按原页裁图宽 ${change.cropWidth} ÷ 该页正文宽 ${change.bodyWidth} 还原为 ${change.to}（与 DOCX 图宽比例同口径）。`,
      })))
      writeJson(logPath, log)
    }
    return { changes: changes.length }
  })
}

function reviewSpelling(ctx) {
  return step(ctx, 'spelling', async () => {
    const request = path.join(ctx.fast, 'spelling-request.json')
    const current = sha256(readFileSync(materializationPath(ctx)))
    // Added writing givens point into the text as it reads after spelling: replayed below, or asked again.
    setAsideWritingGivens(ctx)
    if (existsSync(request) && readJson(request).report?.materializationSha256 !== current) archive(ctx, request)
    if (!existsSync(request)) await run(ctx, 'prepare-spelling', cli('review.mjs', 'prepare-spelling', ctx.paperId, '--output', request))
    const review = path.join(ctx.fast, 'spelling-review.json')
    archive(ctx, review)
    const built = await run(ctx, 'spelling-auto', cli('text-review-parts.mjs', 'auto', request,
      '--flags', path.join(ctx.work, 'source-flags'), '--output', review, '--paper-dir', ctx.paperDir,
      ...(ctx.state.data.wordsAsked ? ['--hold', heldFlagsFile(ctx)] : [])))
    await run(ctx, 'finalize-spelling', cli('review.mjs', 'finalize-spelling', ctx.paperId, '--input', review))
    await run(ctx, 'verify-spelling', cli('review.mjs', 'verify-spelling', ctx.paperId))
    replayWritingGivens(ctx)
    return { unchanged: built.unchanged, correct: built.correct, uncertain: built.uncertain, mechanical: built.mechanical }
  })
}

// Runs independent checks to the end and reports what they found together (BUB-667). A stop blocks
// whatever builds on its step: the caller settles there and names what was not reached.
function stopCollector() {
  const held = []
  const unchecked = []
  return {
    get blocked() { return held.length > 0 },
    async hold(label, check) {
      try { return await check() } catch (error) {
        if (error instanceof Stop) held.push(error)
        else if (held.length) unchecked.push(`${label}（${error.message.split('\n')[0].slice(0, 160)}）`)
        else throw error
      }
    },
    /** `later`: the checks that wait for the answers. */
    settle(later) {
      if (!held.length) return
      const { message, details } = combineStops(held, { unchecked: [...unchecked, later], order: STEP_ORDER })
      throw new Stop(message, details)
    },
  }
}

const TEXT_CHECKS = '拼写、写作框、段落、断词和破折号、答案抄录、封存核对'

/** Without the recording's transcript the producer would fall back to the printed one. */
export function assertRecordingTranscriptSealed(paperDir, paperId) {
  if (readJson(path.join(paperDir, 'universal-source-manifest.json')).documents.some(({ documentId }) => documentId === RECORDING_TRANSCRIPT_ID)) return
  throw new Stop(`听力原文必须由录音定稿，卷里没有录音稿，不能用印刷稿代替：after-proofread ${paperId} --redo-from materialize`)
}

// The final wording, after spelling corrections, against both engines (BUB-687). Only the first reading
// has cuts here, so a word one engine alone misses waits for finish, which hears the second.
async function compareFinalTranscript(ctx) {
  const cuts = ctx.state.data.recordingCheckCuts
  if (!hasListening(ctx) || !cuts || !existsSync(cuts) || existsSync(path.join(ctx.paperDir, LISTENING_REVIEW_FILE))) return
  const { open } = await checkAgainstRecording({ paperDir: ctx.paperDir, work: ctx.fast, cuts: readJson(cuts), log: say })
  const now = open.filter(({ kind }) => kind !== 'disputed')
  if (now.length) throw new Stop(`${openMessage(now, path.relative(root, ctx.fast))}\n改原文：改 recording-transcript-decisions.json 里这一段的 text，再加 --redo-from materialize 重跑。`)
}

async function afterProofread(ctx, args) {
  const generationPlan = option(args, '--ocr-generation-plan')
  const suppliedCuts = option(args, '--audio-transcript')
  let audioTranscript = suppliedCuts || ctx.state.data.recordingTranscriptCuts
  const sourceManifest = readJson(path.join(ctx.paperDir, 'universal-source-manifest.json'))
  const early = stopCollector()
  const recordingSealed = sourceManifest.documents.some(document => document.documentId === 'recording-transcript')
  if (audioTranscript && (!hasListening(ctx) || ctx.state.steps.materialize?.finishedAt)) {
    fail('录音转写需要听力音频；已物化时请加 --redo-from materialize')
  }
  if (hasListening(ctx) && !recordingSealed && !audioTranscript && !ctx.state.steps.materialize?.finishedAt) {
    // Owner 2026-12-10: every paper's transcript comes from the recording; cut the ten materials automatically.
    audioTranscript = await early.hold('听力切段', () => draftRecordingCuts(ctx))
  }
  const operationPath = path.join(ctx.fast, 'ocr-generation-operation.json')
  if (existsSync(path.join(ctx.fast, 'ocr-generation.lock'))
    || (existsSync(operationPath) && !readJson(operationPath).completedAt)) {
    fail('OCR_GENERATION_RECONCILIATION_REQUIRED: 新代操作未闭合；保留计划、日志与操作记录，先只读 status 对账，不重放上传')
  }
  if (hasListening(ctx) && !existsSync(path.join(ctx.paperDir, 'materialization/listening-audio/playback.mp3'))) {
    fail('来源有听力但缺播放音频；请补齐音频。原卷无听力须在 prep 显式声明 --listening absent-by-exam-design')
  }
  if (generationPlan) await startOcrGeneration(ctx, generationPlan)
  await early.hold('逐页标记和识别核对', async () => {
    if (ctx.state.steps['answers-read-twice']?.result?.mode) await step(ctx, 'answers-settled', () => settleAnswersReadTwice(ctx))
    await step(ctx, 'flags-present', () => {
      const covered = new Set(readFlags(ctx).flatMap((flag) => flag.pages || []))
      const missing = readJson(path.join(ctx.work, 'trace.json')).pages.map((page) => page.key).filter((key) => !covered.has(key))
      if (missing.length) throw new Stop(`这些页还没有 source-flags：${missing.join(', ')}`, { pages: missing })
      return { pages: covered.size }
    })
    await step(ctx, 'compile', async () => {
      const frames = figureFramesDigest(ctx)
      const result = await run(ctx, 'compile', cli('ocr-proofread.mjs', 'compile', ctx.paperId))
      ctx.state.data.compiledFrames = frames
      return result
    })
    await step(ctx, 'ocr-review', () => runOcrReview(ctx, generationPlan))
  })
  const notComposed = '段落、空号、写作框、题图（组卷后才能查）'
  early.settle(notComposed)
  let composedNow = false
  await early.hold('组卷', () => step(ctx, 'materialize', async () => {
    composedNow = true
    if (audioTranscript) {
      ctx.state.data.recordingTranscriptCuts = path.resolve(audioTranscript)
      save(ctx)
      const result = await stageRecordingTranscript(ctx.paperDir, ctx.state.data.recordingTranscriptCuts, ctx.fast)
      if (result.blocked?.length) {
        const ids = result.blocked.map(group => group.segmentId).join(', ')
        const reviewSite = path.join(os.homedir(), 'Projects/eqb-listening-review')
        const name = `recording-${ctx.paperId}-${Date.now()}`
        const publishLocal = existsSync(path.join(reviewSite, 'start.command'))
        const output = path.join(publishLocal ? reviewSite : os.tmpdir(), name)
        try {
          buildRecordingReviewPack({ output, paperDir: ctx.paperDir, paperId: ctx.paperId,
            audioSha256: result.audioSha256, blocked: result.blocked })
        } catch (error) {
          throw new Stop(`听力停单 · ${ids} · ${result.decisionsPath} · 听核包生成失败：${error.message}`)
        }
        const url = publishLocal ? ` · http://127.0.0.1:19080/${name}/` : ''
        throw new Stop(`听力停单 · ${ids} · 判定 ${result.decisionsPath} · 听核包 ${output}${url}`)
      }
      if (!result.sealed) throw new Stop(`请对照录音、题目选项及官方答案审核 ${result.requestPath}。`
        + ` 若有印刷稿，仅供人名、说话人与标点参考。草稿已按音高标 W:/M:（每段 speakers 列出逐句音高），`
        + '核对说话人，印刷稿有标以印刷稿为准；speakers.note 为 ONE_VOICE_RANGE 的段（独白或同性两人）自行决定是否标。'
        + ` 将 requestDigest 和逐段 groups 写入 ${result.decisionsPath}。`
        + ' 每段填写 segmentId、decision（confirmed、answer_conflict 或 unresolved_keyword）、reason，'
        + ' 并提供仍有分歧的段落的定稿 text。')
    }
    if (hasListening(ctx)) assertRecordingTranscriptSealed(ctx.paperDir, ctx.paperId)
    await run(ctx, 'materialize', cli('universal-nck1.mjs', 'materialize', ctx.paperId))
    if (ctx.state.data.recordingTranscriptCuts) ctx.state.data.recordingCheckCuts = ctx.state.data.recordingTranscriptCuts
    delete ctx.state.data.recordingTranscriptCuts
    return { issues: (readJson(materializationPath(ctx)).issues || []).length }
  }))
  early.settle(notComposed)
  await step(ctx, 'chinese-numbering', () => {
    // An old cached spelling/build must be invalidated before changing its input.
    const later = STEP_ORDER.slice(STEP_ORDER.indexOf('chinese-numbering') + 1)
    if (later.some(name => ctx.state.steps[name])
      && normalizeMaterializationNumbering(readJson(materializationPath(ctx))).changes.length) {
      throw new Stop(`中文编号标准化需要重建下游：after-proofread ${ctx.paperId} --redo-from chinese-numbering`,
        { resume: `node scripts/import-pipeline/fast-import.mjs after-proofread ${ctx.paperId} --redo-from chinese-numbering` })
    }
    return run(ctx, 'chinese-numbering', cli('ocr-proofread.mjs', 'numbering', ctx.paperId))
  })
  const materialization = readJson(materializationPath(ctx))
  const declarations = await writePendingDeclarations(ctx, materialization, readFlags(ctx))
  say(`待声明清单 ${path.relative(root, declarations)}`)
  const text = stopCollector()
  await text.hold('篇末标题', () => {
    const trailingHeadings = trailingHeadingHints(materialization)
    if (trailingHeadings.length) throw new Stop(trailingHeadingMessage(trailingHeadings))
  })
  await text.hold('组卷问题', () => {
    const issues = materialization.issues || []
    // Nobody has seen the questions of a paper composed in this very run.
    if (!issues.length || (args.includes('--issues-resolved') && !composedNow)) return
    const givens = issues.some((item) => /_WRITING_SKELETON_AMBIGUOUS$/u.test(item.code))
      ? `\n应用文预给句（答题框里印好的开头/结尾句）：对照原页确认后运行 ocr-proofread.mjs writing-givens ${ctx.paperId} --group <groupId> --refs <预给句 blockId> --agent-confirmed，它会同时清掉这条 issue（还有其他 issue 时命令会拒绝，先处理其他的）；见 ${path.relative(root, declarations)}。`
      : ''
    throw new Stop(`Materialization 有 ${issues.length} 条 issues，需要主 Agent 对照原页处理并记入 materialization-edits.json，然后加 --issues-resolved 重跑：\n${
      issues.map((item) => JSON.stringify(item)).join('\n')}${givens}`, {
      issues, pages: path.relative(root, path.join(ctx.work, 'pages')),
      writeTo: path.relative(root, path.join(ctx.work, 'materialization-edits.json')),
      resume: `node scripts/import-pipeline/fast-import.mjs after-proofread ${ctx.paperId} --issues-resolved`,
    })
  })
  text.settle(`题图、篇名和小标题、${TEXT_CHECKS}`)
  await step(ctx, 'presentation', () => run(ctx, 'presentation', cli('ocr-proofread.mjs', 'presentation', ctx.paperId)))
  await restoreFigureSizes(ctx, args)
  await text.hold('题图', () => recutFigures(ctx, args))
  // The later steps bind the materialization, which the drawings still change.
  if (!text.blocked) await text.hold('题图做成原生或高清', () => drawFigures(ctx, args))
  if (text.blocked) text.settle(`篇名和小标题、${TEXT_CHECKS}`)
  await text.hold('篇名、小标题和水印', () => step(ctx, 'subtitles-watermarks', () => applySubtitlesAndCheckWatermarks(ctx)))
  await text.hold('漏标的标题', () => checkUnmarkedHeadings(ctx, args))
  if (text.blocked) text.settle(TEXT_CHECKS)
  // From here the checks only read the paper.
  await text.hold('拼写修订', () => reviewSpelling(ctx))
  await text.hold('听力原文对录音', () => compareFinalTranscript(ctx))
  await text.hold('写作框', () => checkWritingGivens(ctx, args))
  await text.hold('正文段落和用字', () => checkTextGate(ctx, args))
  // A completed submission keeps its original verification evidence.
  const push = ctx.state.steps.push
  const reuseSubmittedAnswers = push?.finishedAt && push.result?.revisionId && ctx.state.steps['answer-check']?.finishedAt
  const comparison = reuseSubmittedAnswers ? null : await text.hold('答案抄录核对', () => answerCheck(ctx))
  text.settle('封存核对（verify）')
  const verified = await step(ctx, 'verify', async () => {
    const result = await run(ctx, 'verify', cli('universal-nck1.mjs', 'verify', ctx.paperId))
    return { sourceDigest: result.sourceDigest, candidateDigest: result.candidateDigest, groups: result.groups, assertions: result.assertions }
  })
  await step(ctx, 'answer-check', () => {
    writeJson(path.join(ctx.paperDir, 'signals/ai-answer-check.json'), {
      ok: true, checkedAt: new Date().toISOString(), method: 'source-markings-vs-answerKey', paperId: ctx.paperId,
      sourceDigest: verified.sourceDigest, candidateDigest: verified.candidateDigest })
    return comparison
  })
  writeFigureDecisions(ctx, verified)
  await step(ctx, 'build', () => run(ctx, 'build', cli('universal-nck1.mjs', 'build', ctx.paperId)))
  const retainedListening = hasListening(ctx) && await retainFastListening(ctx, verified.candidateDigest)
  await step(ctx, 'round2-requests', async () => {
    const summaries = path.join(ctx.fast, 'summaries-request.json')
    const metadata = path.join(ctx.fast, 'search-metadata-request.json')
    for (const file of [summaries, metadata, path.join(ctx.fast, 'listening-review-request.json')]) archive(ctx, file)
    await run(ctx, 'prepare-summaries', cli('review.mjs', 'prepare-summaries', ctx.paperId, '--output', summaries))
    await run(ctx, 'prepare-search-metadata', cli('review.mjs', 'prepare-search-metadata', ctx.paperId, '--output', metadata))
    ctx.state.data.summaryParts = splitSummaries(ctx, 3, ctx.state.data.blindSolve ? summaryProof(ctx) : null)
    if (hasListening(ctx)) {
      await run(ctx, 'prepare-listening-review', cli('review.mjs', 'prepare-listening-review', ctx.paperId,
        '--candidate-digest', verified.candidateDigest, '--output', path.join(ctx.fast, 'listening-review-request.json')))
      const segments = listeningGroups(ctx)
      const half = Math.ceil(segments.length / 2)
      ctx.state.data.listeningParts = [segments.slice(0, half), segments.slice(half)].filter((part) => part.length)
    }
    recordRound2Groups(ctx)
    save(ctx)
    return { summaryParts: ctx.state.data.summaryParts.length, listeningParts: ctx.state.data.listeningParts?.length ?? 0 }
  })
  if (hasListening(ctx) && !retainedListening) {
    const cached = ctx.state.steps['asr-apple-rule-v2']
    if (cached?.finishedAt) {
      const attempt = cached.result?.attempt
      const ruleFile = attempt && path.join(attempt, 'rule-result.json')
      const inputFile = attempt && path.join(attempt, 'input.json')
      if (!ruleFile || !existsSync(ruleFile)
        || readJson(ruleFile).schemaVersion !== 'listening-local-result-v2'
        || readJson(ruleFile).rule.version !== LISTENING_SEGMENT_RULE.version
        || !existsSync(inputFile)
        || readJson(inputFile).ruleCodeSha256 !== listeningRuleCodeSha256()) {
        throw new Stop(`听力缓存属于历史规则；保留旧证据，用当前规则重算（不运行 ASR）：\n`
          + `fast-import.mjs after-proofread ${ctx.paperId} --redo-from asr-apple-rule-v2`
          + ` --listening-replay-attempt ${attempt || '<保留的 attempt 目录>'}`)
      }
    }
    await step(ctx, 'asr-apple-rule-v2', async () => {
      const replayAttempt = option(args, '--listening-replay-attempt')
      if (args.includes('--listening-replay-attempt') && (!replayAttempt || replayAttempt.startsWith('--'))) {
        fail('--listening-replay-attempt 需要保留的 attempt 目录；未启动 ASR')
      }
      for (const name of replayAttempt ? [] : startAsr(ctx)) {
        const ready = () => existsSync(path.join(ctx.fast, name, 'completed.json'))
          && !readJson(path.join(ctx.fast, name, 'completed.json')).error
          && readJson(path.join(ctx.fast, name, 'completed.json')).audioSha256
            === sha256(readFileSync(path.join(ctx.paperDir, 'materialization/listening-audio/playback.mp3')))
        if (!ready()) await waitBackground(ctx, name, ready)
      }
      const primary = replayAttempt ? null : readJson(path.join(ctx.fast, PRIMARY_ASR_DIR, 'completed.json'))
      const result = await run(ctx, 'listening-segment-v2', cli('listening-segment.mjs',
        '--paper-dir', ctx.paperDir, '--request', path.join(ctx.fast, 'listening-review-request.json'),
        ...(replayAttempt ? ['--replay-attempt', path.resolve(replayAttempt)] : ['--primary-evidence', primary.evidence]),
        '--output', path.join(ctx.fast, 'listening-segment-attempts')))
      ctx.state.data.listeningSegmentAttempt = result
      // An old cached installation must not survive a fresh stricter rule run.
      // Preserve the old sidecar and require finish to install this attempt.
      delete ctx.state.steps['listening-review']
      delete ctx.state.steps['listening-sentences']
      archive(ctx, path.join(ctx.paperDir, 'listening-review-v1.json'))
      save(ctx)
      return result
    })
  }
  const prompts = round2Prompts(ctx)
  const solver = ctx.state.data.blindSolve ? blindSolveWorker(runBlindSolve(ctx).need) : null
  writeJson(path.join(ctx.fast, 'round2.json'), prompts)
  say(`\n第二轮：并行派发 ${prompts.length + (solver ? 1 : 0)} 个 worker（tier 见 next.json）。全部完成后运行 finish。`)
  for (const { label, prompt, outputs, kind } of prompts) {
    say(`\n--- ${label}\n${prompt}`)
    enqueue(nextFeed, round2Item({ kind, label, outputs: outputs.map(file => path.relative(root, file)), prompt }))
  }
  if (solver) {
    say(`\n--- ${solver.label}\n${solver.prompt}`)
    enqueue(nextFeed, solver)
  }
  setNext(nextFeed, `node scripts/import-pipeline/fast-import.mjs finish ${ctx.paperId}`)
}

// Which groups had really changed each time the second round was handed out again. Every worker of the
// round redoes its part whatever changed: the first batch measures what that costs (BUB-667).
export function recordRound2Groups(ctx, { groups } = loadNck1ReviewSource(ctx.paperDir).materialization) {
  const digests = Object.fromEntries(groups.map(group => [group.groupId, digestJson(group)]))
  const earlier = ctx.state.data.round2Groups
  if (earlier) {
    appendFileSync(path.join(ctx.fast, 'round2-redone.jsonl'), `${JSON.stringify({ at: new Date().toISOString(),
      changedGroups: [...new Set([...Object.keys(earlier), ...Object.keys(digests)])].filter(id => earlier[id] !== digests[id]),
      groups: groups.length })}\n`)
  }
  ctx.state.data.round2Groups = digests
}

// A finished paper is no longer edited by after-proofread. A push known to have failed finished nothing.
const finishedPaper = ctx => ctx.state.data.status === 'local_ready' || Boolean(ctx.state.steps['local-preview'])
  || Boolean(ctx.state.steps.push && !reconciledPush(ctx))

const afterProofreadCommand = (ctx, args, ...more) => ['node scripts/import-pipeline/fast-import.mjs after-proofread', ctx.paperId,
  ...(args.includes('--issues-resolved') ? ['--issues-resolved'] : []), ...more].join(' ')

// The frame of a figure in pixels of the page image, as compile prints it, and the draft of that page.
function figureFrame(ctx, { documentId, page, region }) {
  const traceFile = path.join(ctx.work, 'trace.json')
  const trace = existsSync(traceFile) && readJson(traceFile).pages.find(entry => entry.documentId === documentId && entry.page === page)
  if (!trace) throw new Stop(`第 ${page} 页有题图的框切断了画面，但工作目录里没有这一页的校对底稿（trace.json），改不了框；先恢复校对目录`)
  const png = readFileSync(trace.imagePath)
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)]
  return { draft: path.join(ctx.work, 'drafts', `${trace.key}.json`), pixels: { x: Math.round(region.x * width), y: Math.round(region.y * height),
    width: Math.round(region.width * width), height: Math.round(region.height * height) } }
}

function figureEdgeReason(ctx, { extraction }) {
  const { draft, pixels } = figureFrame(ctx, extraction)
  return (readJson(draft).items || []).find(item => edgeExcused(item.figureEdgeReason, pixels))?.figureEdgeReason.reason ?? null
}

// A frame changed in the drafts reaches the picture only through compile.
export function figureFramesDigest(ctx) {
  const directory = path.join(ctx.work, 'drafts')
  const names = existsSync(directory) ? readdirSync(directory).filter(name => name.endsWith('.json')).sort() : []
  return digestJson(names.map(name => [name, (readJson(path.join(directory, name)).items ?? []).filter(item => item.figureRegion).map(item => item.figureRegion)]))
}

// Every figure is cut again at the resolution of its page, then somebody looks at all of them once. The
// look counts for exactly those pictures: any other frame or picture asks again.
async function recutFigures(ctx, args) {
  // A redo keeps the listening steps, so they say nothing about the figures.
  const later = STEP_ORDER.slice(STEP_ORDER.indexOf('figure-recut') + 1, STEP_ORDER.indexOf('asr-wait'))
  const redo = afterProofreadCommand(ctx, args, '--redo-from figure-recut')
  const figures = contentFigures(readJson(materializationPath(ctx)))
  if (figures.length && finishedPaper(ctx)) {
    if (!ctx.state.steps['figure-recut']?.finishedAt) say('题图没有按原卷分辨率重截：这份卷做完时还没有这一步，走返修补')
    return
  }
  if (figures.length && !ctx.state.steps['figure-recut']?.finishedAt && later.some(name => ctx.state.steps[name])) {
    throw new Stop(`题图还没按原卷分辨率重截，要重建下游：${redo}`, { resume: redo })
  }
  const sources = readJson(path.join(ctx.paperDir, 'universal-source-manifest.json')).documents
  const sourceBytes = ({ documentId }) => readFileSync(path.join(ctx.paperDir, sources.find(entry => entry.documentId === documentId).path))
  const readFile = file => readFileSync(path.join(ctx.paperDir, file))
  const cut = await step(ctx, 'figure-recut', () => {
    // Cut from the page again under any drawing made from an earlier cut.
    const materialization = withoutDrawings(readJson(materializationPath(ctx)), ctx.state.data.figureDrawings)
    if (!figures.length) return { digest: figureBatchDigest(materialization), figures: [] }
    const evidence = readJson(path.join(ctx.paperDir, 'materialization/nck1-ocr-source-evidence-v1.json'))
    const plan = planFigureRecut({ materialization, evidence, sourceBytes, readFile, edgeReason: media => figureEdgeReason(ctx, media),
      ownCuts: ctx.state.data.figureCuts })
    if (plan.refused.length) throw new Stop(`这些题图重截不了：\n${plan.refused.join('\n')}`)
    if (plan.narrow.length) {
      throw new Stop(`题图的框要再看，在草稿里改；放宽了框就用 --redo-from compile 重跑，只写理由就直接重跑：\n${
        plan.narrow.map(({ page, mediaId, extraction, cut }) => `第 ${page} 页 ${mediaId}：${edgeStopMessage(cut, figureFrame(ctx, extraction).pixels)}`).join('\n')}`,
      { writeTo: path.relative(root, path.join(ctx.work, 'drafts')) })
    }
    for (const { path: file, bytes } of plan.files) writeFileSync(path.join(ctx.paperDir, file), bytes)
    ctx.state.data.figureCuts = [...new Set([...ctx.state.data.figureCuts ?? [], ...plan.files.map(file => sha256(file.bytes))])]
    save(ctx)
    writeJson(materializationPath(ctx), plan.materialization)
    return { digest: figureBatchDigest(plan.materialization), figures: plan.figures }
  })
  if (!figures.length) return
  const materialization = withoutDrawings(readJson(materializationPath(ctx)), ctx.state.data.figureDrawings)
  const digest = figureBatchDigest(materialization)
  if (digest !== cut.digest) {
    // Another frame also changes the printed width.
    const resize = afterProofreadCommand(ctx, args, '--redo-from figure-sizes')
    throw new Stop(`题图在重截后又变了，要重截再看一遍：${resize}`, { resume: resize })
  }
  // Cut before approved pictures were measured and asked about (2026-12-23).
  if (cut.figures.some(figure => figure.method !== 'keep' && figure.markErased === undefined
    && !ctx.state.data.figureCuts?.includes(figure.shownSha256))) {
    throw new Stop(`有批准过的题图是旧版工具处理的，没量过边、没查过标记，要重做：${redo}`, { resume: redo })
  }
  if (ctx.state.data.figuresChecked?.digest === digest) return
  // Only pictures an earlier run has shown can be confirmed.
  if (args.includes('--figures-checked') && ctx.state.data.figuresShown === digest) {
    const { compiledFrames } = ctx.state.data
    if (compiledFrames && compiledFrames !== figureFramesDigest(ctx)) {
      const recompile = afterProofreadCommand(ctx, args, '--redo-from compile')
      throw new Stop(`草稿里的题图框改过，现在的图还是旧框切的，要重建再看一遍：${recompile}`, { resume: recompile })
    }
    ctx.state.data.figuresChecked = { digest, checkedAt: new Date().toISOString() }
    save(ctx)
    return
  }
  const directory = path.join(ctx.fast, 'figure-recut')
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { recursive: true })
  const sheets = writeFigureSheets({ materialization, sourceBytes, readFile, directory }).map(name => path.relative(root, path.join(directory, name)))
  ctx.state.data.figuresShown = digest
  save(ctx)
  const resume = afterProofreadCommand(ctx, args, '--figures-checked')
  throw new Stop(`${FIGURES_LOOK}（${figures.length} 张，这一批 ${digest.slice(7, 15)}）：左边是原页和红框，右边是重截后学生看到的图。`
    + `看框有没有漏掉画面、图注或标签，有没有带进别的字。都对就运行 ${resume}；框不对就改草稿的 figureRegion，用 --redo-from compile 重跑。\n${
      [...sheets, ...cut.figures.map(({ page, mediaId, shownPpi }) => `第 ${page} 页 ${mediaId}：${shownPpi ?? '未知'} ppi`)].join('\n')}`, { evidence: sheets, resume })
}

function readFigureOwnerRefs(ctx) {
  const file = path.join(ctx.paperDir, FIGURE_OWNER_REFS_FILE)
  if (!existsSync(file)) return null
  let refs, problem
  try { refs = readJson(file); problem = figureOwnerRefsProblem(refs) } catch (error) { problem = `不是合法的 JSON：${error.message}` }
  if (problem) throw new Stop(`${FIGURE_OWNER_REFS_FILE} 写得不对：${problem}`, { writeTo: path.relative(root, file) })
  return refs
}

// Owner 2026-12-24: a cut from the page is no finished figure. Each one is drawn (lib-figure-drawing.mjs),
// checked against the page here, and looked at once before anything downstream reads the paper.
async function drawFigures(ctx, args) {
  // A returned paper drawn before the rule comes back for something else; its own drawings are installed again.
  if (finishedPaper(ctx) || (ctx.state.data.feedbackFix && !ctx.state.data.figureDrawings?.length)) return
  const later = STEP_ORDER.slice(STEP_ORDER.indexOf('figure-block') + 1, STEP_ORDER.indexOf('asr-wait'))
  const redo = afterProofreadCommand(ctx, args, '--redo-from figure-block')
  const refs = readFigureOwnerRefs(ctx)
  const directory = path.join(ctx.work, 'figure-drawings')
  const cut = ctx.state.steps['figure-recut'].result
  const done = ctx.state.steps['figure-block']
  const current = readJson(materializationPath(ctx))
  const plain = done?.finishedAt ? current : withoutDrawings(current, ctx.state.data.figureDrawings)
  const figures = figuresToDraw(cut.figures, figure => Boolean(keptCut(refs, figure)))
  if (done?.finishedAt) {
    if (done.result.digest !== figureBatchDigest(current)) throw new Stop(`题图装好以后又变了，要重装再看一遍：${redo}`, { resume: redo })
    const open = figures.filter(figure => !done.result.figures.some(entry => entry.mediaId === figure.mediaId))
    if (open.length) throw new Stop(`有题图还是只重截，要接着做：${redo}`, { resume: redo })
    return
  }
  if (figures.length && later.some(name => ctx.state.steps[name])) throw new Stop(`题图还没做成原生或高清，要重建下游：${redo}`, { resume: redo })
  // A block on a figure that asks for no drawing would go out unchecked.
  const loose = contentFigures(plain).filter(media => media.figureBlock && !figures.some(figure => figure.mediaId === media.mediaId))
  if (loose.length) throw new Stop(`这些题图已有重画版或 Owner 准许保留，材料里又手加了图形块，没有核对过：删掉 figureBlock 再重跑 ${redo}\n${loose.map(media => media.mediaId).join('\n')}`, { resume: redo })
  const evidence = figures.length ? readJson(path.join(ctx.paperDir, 'materialization/nck1-ocr-source-evidence-v1.json')) : null
  const confirmed = path.join(ctx.paperDir, 'materialization/nck1-ocr-source-confirmation-v1.json')
  const confirmation = figures.length && existsSync(confirmed) ? readJson(confirmed) : null
  const sources = readJson(path.join(ctx.paperDir, 'universal-source-manifest.json')).documents
  const sourceBytes = ({ documentId }) => readFileSync(path.join(ctx.paperDir, sources.find(entry => entry.documentId === documentId).path))
  const drawer = createDrawer()
  let plan
  try {
    plan = await planFigureDrawings({ materialization: plain, evidence, confirmation, sourceBytes, figures, directory, drawer,
      readFile: file => readFileSync(path.join(ctx.paperDir, file)) })
  } finally { await drawer.close() }
  const again = afterProofreadCommand(ctx, args.filter(arg => arg !== '--drawings-checked'))
  const out = path.join(ctx.fast, 'figure-block')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const at = ({ page, mediaId }) => `第 ${page} 页 ${mediaId}`
  const open = plan.looks.filter(look => look.open.length)
  const sheets = plan.looks.length ? writeDrawingSheets({ looks: plan.looks, materialization: plain, sourceBytes, directory: out }).map(name => path.relative(root, path.join(out, name))) : []
  if (plan.missing.length || plan.waiting.length || plan.refused.length || open.length) {
    const request = path.join(out, 'request.json')
    writeJson(request, { schemaVersion: 'figure-drawing-request-v1', paperId: ctx.paperId, guide: 'docs/import/figure-drawing.md',
      figures: drawingRequests({ materialization: plain, evidence, confirmation, figures, directory: path.relative(root, directory) })
        .map(entry => ({ ...entry, base: entry.base && path.relative(root, path.join(ctx.paperDir, entry.base)) })) })
    writeJson(path.join(out, 'waiting-owner.json'), { paperId: ctx.paperId, figures: plan.waiting.map(({ mediaId, page, reason }) => ({ mediaId, page, reason })) })
    throw new Stop([`${FIGURES_DRAW}：重截图只是底图，不能当成品。做法见 docs/import/figure-drawing.md，每张的底图、原卷的字和坐标见 ${path.relative(root, request)}，做好写进 ${path.relative(root, directory)}/，再运行 ${again}`,
      plan.missing.length && `还没做的（${plan.missing.length} 张；本来就是表格的，改校对底稿录成表格，用 --redo-from compile 重跑）：\n${plan.missing.map(figure => `${at(figure)}${figure.stale ? '（底图换过，要照新底图重做）' : ''}`).join('\n')}`,
      plan.refused.length && `写得不对的：\n${plan.refused.join('\n')}`,
      open.length && `和原卷对不上的，逐处看对照图：画错的改图，是识别错或原图脏点的，在这张图的 notes 里写 { "about": "照抄这一处", "reason": "中文理由" }：\n${open.map(look => `${at(look)}（${sheets[plan.looks.indexOf(look)]}）\n${look.open.map(key => `  ${key}`).join('\n')}`).join('\n')}`,
      plan.waiting.length && `要模型重出、等 Owner 点头的，和别的卷攒成一批报价（${path.relative(root, path.join(out, 'waiting-owner.json'))}）：\n${plan.waiting.map(figure => `${at(figure)}：${figure.reason}`).join('\n')}`,
    ].filter(Boolean).join('\n\n'), { evidence: [path.relative(root, request), ...sheets], writeTo: path.relative(root, directory), resume: again })
  }
  const digest = digestJson([figureBatchDigest(plan.materialization), plan.looks.map(({ mediaId, notes }) => [mediaId, notes])])
  if (plan.looks.length && !(args.includes('--drawings-checked') && ctx.state.data.drawingsShown === digest)) {
    ctx.state.data.drawingsShown = digest
    save(ctx)
    const resume = afterProofreadCommand(ctx, args, '--drawings-checked')
    throw new Stop(`${DRAWINGS_LOOK}（${plan.looks.length} 张，这一批 ${digest.slice(7, 15)}）：左边原页，中间新图，右边两张叠在一起（红是新图少了，蓝是多了，橙是颜色不同）。换一个没画这张图的人看：`
      + `字、数字、单位、形状和位置对不对，记下的理由站不站得住。都对就运行 ${resume}；不对就改 ${path.relative(root, directory)}/ 里的图再运行 ${again}。\n${
        plan.looks.map((look, index) => [`${at(look)}：${sheets[index]}`, ...look.notes.map(note => `  ${note.about}\n    理由：${note.reason}`)].join('\n')).join('\n')}`, { evidence: sheets, resume })
  }
  await step(ctx, 'figure-block', () => {
    for (const { path: file, bytes } of plan.files) writeFileSync(path.join(ctx.paperDir, file), bytes)
    // In this order a run cut short leaves drawings that can still be taken off.
    if (plain !== current) writeJson(materializationPath(ctx), plain)
    ctx.state.data.figureDrawings = plan.installed
    save(ctx)
    if (plan.installed.length) writeJson(materializationPath(ctx), plan.materialization)
    return { digest: figureBatchDigest(plan.materialization), figures: plan.installed }
  })
}

// Read by the done sheet; bound to the verified Candidate like ai-answer-check.json.
function writeFigureDecisions(ctx, { sourceDigest, candidateDigest }) {
  const file = path.join(ctx.paperDir, FIGURE_DECISIONS_FILE)
  const refs = readFigureOwnerRefs(ctx)
  const cut = ctx.state.steps['figure-recut']
  // A finished paper keeps its decisions; only what was written by hand about the same pictures is added.
  const finished = finishedPaper(ctx)
  if (finished ? !refs || !existsSync(file) : !cut?.finishedAt) return
  const decisions = finished ? readJson(file) : figureDecisions({ paperId: ctx.paperId, sourceDigest, candidateDigest,
    checkedAt: ctx.state.data.figuresChecked?.checkedAt ?? cut.finishedAt, figures: cut.result.figures,
    media: readJson(materializationPath(ctx)).media, drawn: ctx.state.steps['figure-block']?.result?.figures })
  writeJson(file, refs ? applyOwnerRefs(decisions, refs) : decisions)
  const unused = refs?.figures.filter(entry => !decisions.figures.some(figure => figure.mediaId === entry.mediaId && figure.shownSha256 === entry.shownSha256)) ?? []
  if (unused.length) say(`${FIGURE_OWNER_REFS_FILE} 里这些和现在的图对不上，没有用（图换过就要重新问）：${unused.map(entry => entry.mediaId).join('、')}`)
}

// A join or a spelling fix changes the text the writing-box review points into. The review is set aside
// and tried again on the new text (BUB-667): every part must still read the same at the same place in
// the prompt. Otherwise the file stays set aside and checkWritingGivens asks for it again.
const writingGivensAside = ctx => path.join(ctx.fast, 'writing-givens-aside.json')

function setAsideWritingGivens(ctx) {
  const file = path.join(ctx.paperDir, WRITING_GIVENS_REVIEW_FILE)
  if (!existsSync(file)) return
  archive(ctx, writingGivensAside(ctx))
  copyFileSync(file, writingGivensAside(ctx))
  archive(ctx, file)
}

export function replayWritingGivens(ctx) {
  const aside = writingGivensAside(ctx)
  if (!existsSync(aside)) return
  try {
    writeFileSync(path.join(ctx.paperDir, WRITING_GIVENS_REVIEW_FILE), replayWritingPromptGivens({ paperDir: ctx.paperDir, review: readJson(aside) }))
    say('写作框补的内容已按新文字重新核对，位置和文字都没变，沿用。')
  } catch (error) {
    say(`写作框补的内容要重做：${error.message}。原来那份在 ${path.relative(root, path.join(ctx.work, 'superseded'))}。`)
  }
  archive(ctx, aside)
}

// G1 before the Candidate digest exists: an added title or salutation changes it, and every later
// file binds it (BUB-558).
function checkWritingGivens(ctx, args) {
  // finish keeps the same rule on a finished paper's data.
  if (finishedPaper(ctx)) return
  const decisionsFile = path.join(ctx.fast, PAPER_QA_DECISIONS)
  const rerun = afterProofreadCommand(ctx, args)
  const resume = { blocks: `${rerun} --redo-from spelling`, givens: `${rerun}${ctx.state.steps.verify ? ' --redo-from verify' : ''}`, decision: rerun }
  const options = { decisions: readPaperQaDecisions(decisionsFile), paperDir: path.relative(root, ctx.paperDir),
    decisionsFile: path.relative(root, decisionsFile), resume }
  if (!writingGivensStop(readJson(materializationPath(ctx)), options)) return
  const source = loadNck1ReviewSource(ctx.paperDir)
  const message = writingGivensStop(source.materialization, { ...options, writingGivens: source.writingGivens })
  if (message) throw new Stop(message, { resume: resume.givens, writeTo: path.relative(root, decisionsFile) })
}

// Lines that look like a title or section head and nobody has said (BUB-640). A paper past the second round is settled.
export function checkUnmarkedHeadings(ctx, args) {
  if (finishedPaper(ctx) || ctx.state.steps['round2-requests']?.finishedAt) return
  const materialization = readJson(materializationPath(ctx))
  const flags = readFlags(ctx)
  const glance = shortLinesToGlanceAt(materialization, flags)
  if (glance.length) say(glanceMessage(glance))
  const sentences = sentenceHeadsToGlanceAt(materialization, flags)
  if (sentences.length) say(sentenceHeadMessage(sentences))
  const untitled = untitledFamilyMessage(materialization)
  if (untitled) say(untitled)
  // A marking step that stopped wrote no role, so what it was told still counts as said.
  const lines = unmarkedHeadings(materialization, flags, { marked: Boolean(ctx.state.steps['subtitles-watermarks']?.finishedAt) })
  if (!lines.length) return
  throw new Stop(unmarkedHeadingMessage(lines), { lines, pages: path.relative(root, path.join(ctx.work, 'pages')),
    writeTo: path.relative(root, path.join(ctx.work, 'source-flags')), resume: afterProofreadCommand(ctx, args, '--redo-from subtitles-watermarks') })
}

// Broken paragraphs, words and dashes, before the second round reads the text (BUB-667). Once the round
// is handed out the text is settled; a redo that changes it removes that step again.
function checkTextGate(ctx, args) {
  if (finishedPaper(ctx) || ctx.state.steps['round2-requests']?.finishedAt || !hasOcrEvidence(ctx) || !hasOcrConfirmation(ctx)) return
  const decisionsFile = path.join(ctx.fast, PAPER_QA_DECISIONS)
  const source = loadNck1ReviewSource(ctx.paperDir)
  const issues = textGateIssues({ paperDir: ctx.paperDir, materialization: source.materialization,
    paragraphJoins: source.paragraphJoins, decisions: readPaperQaDecisions(decisionsFile), online: repairsOnlineVersion(ctx) })
  if (!issues.length) return
  throw new Stop(textGateMessage(issues, { paperId: ctx.paperId, decisionsFile: path.relative(root, decisionsFile),
    drafts: path.relative(root, path.join(ctx.work, 'drafts')) }),
  { writeTo: path.relative(root, decisionsFile), resume: afterProofreadCommand(ctx, args) })
}

// ---------- finish ----------

function economyFailure(ctx, edition) {
  const file = path.join(ctx.fast, 'pagination', edition, 'failure-report.json')
  return edition === 'economy8' && existsSync(file) && canRetryEconomyNinePages(readJson(file), {
    paperId: ctx.paperId, candidateDigest: ctx.state.steps['pagination-run']?.result?.candidateDigest,
    pageLimit: ctx.state.data.economyPageLimit ?? 8,
  })
}

async function mergePagination(ctx) {
  const reports = {}
  const { editions } = productSet(ctx)
  // pagination-run stays completed after a failed finish, so a resumed finish would only re-read
  // the dead job; an edition whose job exited without a report is started again instead.
  const job = (edition) => ctx.state.background[`pagination-${edition}`]
  const orphaned = editions.filter((edition) => job(edition) && !alive(job(edition).pid)
    && !existsSync(path.join(ctx.fast, 'pagination', edition, 'report.json'))
    && !economyFailure(ctx, edition))
  if (orphaned.length) {
    say(`↻ 分页 ${orphaned.join(', ')} 的进程已退出且没有报告，重新启动`)
    startPagination(ctx, ctx.state.steps['pagination-run'].result.candidateDigest, orphaned)
  }
  for (const edition of editions) {
    const file = path.join(ctx.fast, 'pagination', edition, 'report.json')
    try {
      if (ctx.state.background[`pagination-${edition}`]) await waitBackground(ctx, `pagination-${edition}`, () => existsSync(file))
    } catch (error) {
      if (!economyFailure(ctx, edition)) throw error
    }
    if (economyFailure(ctx, edition)) {
      if (ctx.state.steps.push?.startedAt) fail('已开始送审的卷不可原地更改省纸页数')
      const failure = path.join(ctx.fast, 'pagination/economy8/failure-report.json')
      const retained = path.join(ctx.fast, 'pagination/economy8-eight-page-failure.json')
      copyFileSync(failure, retained)
      say('↻ 省纸 8 页确定无法排入，自动重跑 9 页上限')
      startPagination(ctx, ctx.state.steps['pagination-run'].result.candidateDigest, ['economy8'], 9)
      await waitBackground(ctx, 'pagination-economy8', () => existsSync(file))
      const report = readJson(file)
      if (report.status !== 'success' || report.selectedPlan?.targetPages !== 9) fail('省纸 9 页分页失败')
      ctx.state.data.economyPageLimit = 9
      ctx.state.data.economyPageLimitAuthorization = {
        rule: ECONOMY_NINE_PAGE_RULE, at: new Date().toISOString(), eightPageFailure: path.relative(root, retained),
      }
      save(ctx)
    }
    if (!existsSync(file)) fail(`${edition} 分页没有产出 report.json`)
    reports[edition] = readJson(file)
    if (reports[edition].status !== 'success') fail(`${edition} 分页失败，见 ${path.relative(root, file)}`)
  }
  const projection = buildLocalReviewProjection(ctx.paperDir, { requireAnalyses: true })
  productSet(ctx, projection)
  const stale = editions.filter((edition) => reports[edition].candidateDigest !== projection.candidateDigest)
  if (stale.length) fail(`分页报告绑定的 Candidate 已过期：${stale.join(', ')}；删除对应目录后重跑 finish`)
  const largeLimits = importLargePageLimits(ctx.state.data)
  for (const edition of editions.filter(value => value.startsWith('large'))) {
    if (reports[edition].selectedPlan.targetPages !== largeLimits[`${edition}PageLimit`]) fail(`${edition} 分页报告与本卷授权上限不一致`)
  }
  if (reports.economy8.selectedPlan.targetPages !== (ctx.state.data.economyPageLimit ?? 8)) {
    fail('省纸分页报告与本卷 fast state 页数不一致')
  }
  const sourceHasListening = projection.paginationSlotBindings.some((entry) => entry.familyContractId === 'listening')
  const binding = { paperId: projection.paperId, sourceDigest: projection.sourceDigest, candidateDigest: projection.candidateDigest }
  // Same assembly as `review.mjs pagination-qa --auto --save-plan` run once per edition.
  const selectedEditions = Object.fromEntries(editions.map((edition) => [edition, reports[edition].selectedPlan]))
  const schemaVersion = productPlanVersion(selectedEditions)
  const plan = validatePaperPaginationPlan({
    schemaVersion, ...productPlanAuthorization(schemaVersion, selectedEditions),
    ...binding,
    editions: Object.fromEntries(editions.map((edition) => [edition, reports[edition].selectedPlan])),
  }, { ...binding, slotBindings: projection.paginationSlotBindings, sourceHasListening })
  const target = path.join(ctx.paperDir, PAPER_PAGINATION_PLAN_FILE_NAME)
  writeFileSync(`${target}.tmp`, `${stableStringify(plan)}\n`)
  renameSync(`${target}.tmp`, target)
  return Object.fromEntries(editions.map((edition) => [edition, {
    pages: reports[edition].pageCount, searched: reports[edition].searchedCandidates }]))
}

async function installSummaries(ctx) {
  const request = readJson(path.join(ctx.fast, 'summaries-request.json'))
  const authored = new Map()
  for (const part of ctx.state.data.summaryParts) {
    const file = path.join(ctx.fast, 'summaries-parts', `part-${path.basename(part.file).match(/\d+/u)[0]}.json`)
    if (!existsSync(file)) fail(`缺少摘要分片 ${path.relative(root, file)}`)
    for (const group of readJson(file).groups) authored.set(group.groupId, group)
  }
  const missing = request.groups.filter((group) => !authored.has(group.groupId)).map((group) => group.groupId)
  if (missing.length) fail(`摘要缺少题组：${missing.join(', ')}`)
  const notes = groupNotes(ctx)
  const output = path.join(ctx.paperDir, request.outputFile || 'paragraph-summaries-v1.json')
  archive(ctx, output)
  writeJson(output, {
    schemaVersion: 'paragraph-summaries-v1', paperId: request.paperId, sourceDigest: request.sourceDigest,
    candidateDigest: request.candidateDigest,
    groups: request.groups.map((group) => ({ groupId: group.groupId, paragraphs: authored.get(group.groupId).paragraphs })),
  }, 'wx')
  await run(ctx, 'verify-summaries', cli('review.mjs', 'verify-summaries', ctx.paperId))
  writeJson(path.join(ctx.fast, 'group-notes.json'), notes)
  return { groups: request.groups.length, paragraphs: request.groups.reduce((sum, group) => sum + group.targets.length, 0),
    keywordGroups: notes.length, gists: notes.filter((note) => note.gist).length }
}

// Similar passages v3 (Spec S4, Owner 2026-12-07): after the summaries and search metadata,
// embed each group's Chinese profile with the pinned local model. The vectors live outside
// the Review bundle (imports/ is untracked) and are uploaded on their own after push.
const SIMILAR_DEPENDENCY = path.join(root, 'scripts/similar/node_modules/@huggingface/transformers')
const SIMILAR_INSTALL = 'npm ci --prefix scripts/similar'

function similarVectorsPath(ctx) {
  return path.join(ctx.fast, SIMILAR_VECTORS_FILE_NAME)
}

// Not a cached step: it runs on every finish and before every production submit, so a redo of
// summaries or metadata can never leave stale vectors, and no product/PDF step is invalidated.
// Unchanged profiles are reused by the script without loading the model.
// A missing model or a failed run must not stop a local preview; submit enforces the file.
async function embedSimilarVectors(ctx) {
  if (!existsSync(SIMILAR_DEPENDENCY)) return { skipped: `未装向量依赖，先运行 ${SIMILAR_INSTALL}` }
  try {
    const result = await run(ctx, 'similar-vectors', [path.join(root, 'scripts/similar/embed-revision.mjs'), ctx.paperDir, '--out', similarVectorsPath(ctx)])
    return { embeddingVersion: result.embeddingVersion, groups: result.groups, embedded: result.embedded, reused: result.reused,
      missingTextHash: result.missingTextHash }
  } catch (error) {
    return { skipped: tail(error.message, 3) }
  }
}

// Gate before a production push: the file has the current embeddingVersion, this paper and
// Candidate, and exactly one vector per profile with the profile hash the current summaries
// and metadata produce (the server would otherwise treat it as stale and fall back to rules).
export function assertSimilarVectorsReady(ctx) {
  const file = similarVectorsPath(ctx)
  const vectors = existsSync(file) ? readJson(file) : null
  const read = (name) => { const target = path.join(ctx.paperDir, name); return existsSync(target) ? readJson(target) : null }
  const paragraphSummaries = read('paragraph-summaries-v1.json')
  const publicSearchMetadata = read('public-search-metadata-v1.json')
  const profiles = buildPaperProfiles({ paragraphSummaries, publicSearchMetadata })
  const stored = Object.entries(vectors?.groups || {})
  const stale = [...profiles].filter(([groupId, profile]) => vectors?.groups?.[groupId]?.profileHash !== profile.profileHash).map(([groupId]) => groupId)
  const extra = stored.filter(([groupId]) => !profiles.has(groupId)).map(([groupId]) => groupId)
  if (paragraphSummaries?.candidateDigest !== publicSearchMetadata?.candidateDigest) {
    throw new Stop('摘要和检索 metadata 绑定的 Candidate 不一致，补算向量修不了：先按导题流程重做 summaries 或 search-metadata。')
  }
  const problem = !vectors ? '没有向量文件'
    : vectors.embeddingVersion !== EMBEDDING_VERSION ? `向量版本 ${vectors.embeddingVersion} 不是当前的 ${EMBEDDING_VERSION}`
      : vectors.paperId !== ctx.paperId || vectors.candidateDigest !== paragraphSummaries?.candidateDigest ? '向量文件不是本卷当前 Candidate 的'
        : stale.length || extra.length ? `向量和当前大意、话题对不上（${[...stale, ...extra].join('、')}）` : null
  if (problem) {
    throw new Stop(`相似篇章向量未就绪：${problem}。先运行 ${SIMILAR_INSTALL}（首次会下载约 600 MB 模型），`
      + `再重跑 submit，它会就地补算向量。`)
  }
}

// Uploads after the revision exists; a failure only warns (the server falls back to rules).
async function uploadSimilarVectors(ctx) {
  const file = similarVectorsPath(ctx)
  if (!existsSync(file)) return
  try {
    const result = await run(ctx, 'similar-vectors-upload', cli('review.mjs', 'push-similar-vectors', ctx.paperId, '--file', file), { review: true })
    ctx.state.data.similarVectorsUpload = { ok: true, groups: result.groups, embeddingVersion: result.embeddingVersion, at: new Date().toISOString() }
  } catch (error) {
    ctx.state.data.similarVectorsUpload = { ok: false, warning: tail(error.message, 3), at: new Date().toISOString() }
    say(`⚠ 相似篇章向量上传失败（不影响送审）：${tail(error.message, 3)}`)
  }
  save(ctx)
}

// 可能的搜法（BUB-382）：大意和检索 metadata 定稿后，finish 按每组画像文本写 fast/search-phrases-request.json，
// 两个互不相干的小模型 worker 各写一份 fast/search-phrases-authored-<1|2>.json（排在 PDF 目检旁边，不挡别的步骤）；
// finish 和生产 submit 前就地把两份清理、取并集、按画像哈希绑定成 fast/search-phrases-v1.json（读本地文件，
// 不跑模型），送审后上传侧库。画像改过的组哈希对不上，会再派 worker 补写。缺了只告警，不挡送审，之后可回补。
export function searchPhrasesPath(ctx) {
  return path.join(ctx.fast, SEARCH_PHRASES_FILE_NAME)
}

export const searchPhrasesRequestPath = (ctx) => path.join(ctx.fast, 'search-phrases-request.json')
export const searchPhrasesAuthoredPath = (ctx, run) => path.join(ctx.fast, `search-phrases-authored-${run}.json`)

function searchPhrasesWorker(ctx, run, missing) {
  const relative = (file) => path.relative(root, file)
  const request = relative(searchPhrasesRequestPath(ctx))
  const output = relative(searchPhrasesAuthoredPath(ctx, run))
  return { kind: 'worker', label: `写搜法 ${run}`, tier: WORKER_TIERS['search-phrases'], outputs: [output], prompt: [
    `在 worktree ${root} 写「可能的搜法」。读 ${request}：prompt 是要求，groups 是本卷每组的画像文本（${missing} 组要写）。`,
    `写 ${output}，格式见 outputShape：每组 groupId、profileHash 原样照抄，phrases 正好 8 条中文，phrasesEn 1–2 条小写英文。`
      + '只看请求，不要看本卷其他搜法文件（两个 worker 各写各的）。文件已存在时保留对得上的组，只补写或重写检查列出的组。',
    `写完运行 node scripts/search-phrases/check-authored.mjs ${request} ${output}，有问题只改列出的组，改一次后再查一遍；仍不合格的照原样留着，回报哪几组。`,
    '只写这个文件，不联网，不运行其他写命令。完成后回报组数。',
  ].join('\n') }
}

export function buildFastSearchPhrases(ctx) {
  const file = searchPhrasesPath(ctx)
  const previous = existsSync(file) ? readJson(file) : null
  // 上次留下的文件不能在这次跳过时被 submit 传上去。
  rmSync(file, { force: true })
  const read = (name) => { const target = path.join(ctx.paperDir, name); return existsSync(target) ? readJson(target) : null }
  const paragraphSummaries = read('paragraph-summaries-v1.json')
  const publicSearchMetadata = read('public-search-metadata-v1.json')
  if (!publicSearchMetadata) return { skipped: '没有检索 metadata，画像算不出来' }
  const profiles = buildPhraseProfiles({ paragraphSummaries, publicSearchMetadata })
  if (!profiles.size) return { skipped: '本卷没有要写搜法的题组' }
  const prompt = readFileSync(path.join(root, SEARCH_PHRASES_PROMPT_FILE), 'utf8')
  writeJson(searchPhrasesRequestPath(ctx), buildSearchPhrasesRequest({ paperId: ctx.paperId, profiles, prompt }))
  const runs = Array.from({ length: SEARCH_PHRASES_RUNS }, (_, index) => {
    const authoredFile = searchPhrasesAuthoredPath(ctx, index + 1)
    return existsSync(authoredFile) ? authoredSearchPhraseNotes(readJson(authoredFile)) : []
  })
  const { document, problems } = buildSearchPhrasesDocumentFromProfiles({
    paperId: ctx.paperId, candidateDigest: publicSearchMetadata.candidateDigest || null,
    profiles, runs, generator: `fast-import search-phrases workers (${WORKER_TIERS['search-phrases']} x${SEARCH_PHRASES_RUNS})`,
  })
  // A run with groups not written for their current profile goes (back) to its worker; format or
  // too-few problems the worker already had its one rewrite for, so they only warn.
  const workers = runs.flatMap((notes, index) => {
    const written = new Set(notes.filter((note) => note.profileHash === profiles.get(note.groupId)?.profileHash).map((note) => note.groupId))
    const missing = [...profiles.keys()].filter((groupId) => !written.has(groupId)).length
    return missing ? [searchPhrasesWorker(ctx, index + 1, missing)] : []
  })
  const groups = Object.values(document.groups)
  if (!groups.length) return { skipped: runs.some((notes) => notes.length) ? `没有可用的搜法：${problems.map((problem) => `${problem.groupId} ${problem.reason}`).join('；')}` : '等写搜法 worker', workers }
  // Same content as last time: keep the old bytes (and its generatedAt) so a rerun changes nothing.
  const same = previous && previous.generator === document.generator && previous.candidateDigest === document.candidateDigest
    && previous.promptVersion === document.promptVersion && JSON.stringify(previous.groups) === JSON.stringify(document.groups)
  writeJson(file, same ? previous : document)
  return { groups: groups.length, phrases: groups.reduce((sum, group) => sum + group.phrases.length, 0),
    dropped: groups.reduce((sum, group) => sum + group.dropped.filter((item) => item.reason !== 'other-run').length, 0),
    oneRun: groups.filter((group) => group.runs < SEARCH_PHRASES_RUNS).length, problems: problems.filter((problem) => problem.reason !== 'stale'), workers }
}

export function searchPhrases(ctx) {
  let result
  try { result = buildFastSearchPhrases(ctx) } catch (error) { result = { skipped: tail(error.message, 3) } }
  // Not kept in state: a completed finish must leave the workspace byte-stable on rerun.
  if (result.skipped) say(`${result.workers?.length ? '' : '⚠ '}搜法未生成（不影响导题和送审，之后可回补）：${result.skipped}`)
  else {
    say(`搜法：${result.groups} 组 ${result.phrases} 条（清理掉 ${result.dropped} 条${result.oneRun ? `；${result.oneRun} 组只收到一次` : ''}）`)
    if (result.problems.length) say(`⚠ ${result.problems.length} 组搜法没收：${result.problems.map((problem) => `${problem.groupId} ${problem.reason}`).join('；')}`)
  }
  return result
}

// Uploads after the revision exists; a failure only warns (search falls back to the other fields).
async function uploadSearchPhrases(ctx) {
  const file = searchPhrasesPath(ctx)
  if (!existsSync(file)) return
  try {
    const result = await run(ctx, 'search-phrases-upload', cli('review.mjs', 'push-search-phrases', ctx.paperId, '--file', file), { review: true })
    ctx.state.data.searchPhrasesUpload = { ok: true, groups: result.groups, at: new Date().toISOString() }
  } catch (error) {
    ctx.state.data.searchPhrasesUpload = { ok: false, warning: tail(error.message, 3), at: new Date().toISOString() }
    say(`⚠ 搜法上传失败（不影响送审）：${tail(error.message, 3)}`)
  }
  save(ctx)
}

// Connected speech (连读/弱读, Spec v2「连读音频标注」, Owner 2026-12-10 「请接入导题」): after the
// listening sentences are final, three pinned phoneme recognisers label the first pass of every
// sentence (scripts/connected-speech/). Like the similar vectors it lives outside the Review
// bundle and is uploaded after push; each sentence is bound to its text and cut, so the server
// drops marks of sentences a later repair changed. It never stops an import: a machine without
// the model stack (setup.sh) only warns, and the paper is backfilled later.
const CONNECTED_SPEECH_PYTHON = process.env.EQB_CONNECTED_SPEECH_PYTHON
  || path.join(os.homedir(), '.local/share/eqb-connected-speech/bin/python')
const CONNECTED_SPEECH_SETUP = 'bash scripts/connected-speech/setup.sh'

export function connectedSpeechPath(ctx) {
  return path.join(ctx.fast, CONNECTED_SPEECH_FILE)
}

// Not a cached step: unchanged segments are reused by the script without loading the models.
async function labelConnectedSpeech(ctx) {
  const analysis = path.join(ctx.paperDir, LISTENING_STAGED_ANALYSIS_FILE_NAME)
  const playback = path.join(ctx.paperDir, 'materialization/listening-audio/playback.mp3')
  if (!existsSync(analysis) || !existsSync(playback)) return { skipped: '没有句级听力讲评或录音' }
  if (!existsSync(CONNECTED_SPEECH_PYTHON)) return { skipped: `未装连读标注依赖，先运行 ${CONNECTED_SPEECH_SETUP}` }
  const out = connectedSpeechPath(ctx)
  const args = [path.join(root, 'scripts/connected-speech/label.py'), '--analysis', analysis, '--audio', playback,
    '--out', out, '--paper-id', ctx.paperId, '--previous', out,
    '--heard-cache', path.join(ctx.fast, 'connected-speech-heard.json')]
  const log = path.join(ctx.logs, 'connected-speech.log')
  mkdirSync(ctx.logs, { recursive: true })
  const result = await new Promise((resolve) => {
    const child = spawn(CONNECTED_SPEECH_PYTHON, args, { cwd: root, env: { ...env, HF_HUB_OFFLINE: '1', TRANSFORMERS_VERBOSITY: 'error' },
      stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', (error) => resolve({ code: -1, out, err: String(error.message) }))
    child.on('close', (code) => resolve({ code, out, err }))
  })
  writeFileSync(log, `$ ${args.join(' ')}\n${result.out}\n--- stderr\n${result.err}`)
  if (result.code !== 0) return { skipped: `标注失败（exit ${result.code}），日志 ${path.relative(root, log)}\n${tail(result.err || result.out, 3)}` }
  const summary = lastJson(result.out) ?? {}
  const document = readJson(out)
  const counts = Object.fromEntries(Object.entries(document.counts || {}).map(([type, value]) => [type, value.A]))
  const accents = Object.values(document.segments || {}).reduce((all, segment) => ({ ...all, [segment.accent]: (all[segment.accent] || 0) + 1 }), {})
  return { labelVersion: document.labelVersion, marks: summary.marks, sentences: summary.sentences, reusedSegments: summary.reusedSegments,
    seconds: summary.seconds, counts, accents }
}

// A paper with sentences but (almost) no marks usually means a cut or model problem, not clean speech.
export function connectedSpeechWarnings(result) {
  if (!result || result.skipped) return []
  const warnings = []
  if (result.sentences >= 20 && result.marks < result.sentences * 0.5) warnings.push(`连读标注偏少：${result.sentences} 句只有 ${result.marks} 处，检查听力切点`)
  if (result.accents?.uk) warnings.push(`有 ${result.accents.uk} 段判为英音（英音规则还在攒样本验证，标注更保守）`)
  return warnings
}

export async function connectedSpeech(ctx) {
  const result = await labelConnectedSpeech(ctx)
  ctx.state.data.connectedSpeech = { ...result, at: new Date().toISOString() }
  save(ctx)
  if (result.skipped) say(`⚠ 连读标注未生成（不影响导题和送审，之后可离线补）：${result.skipped}`)
  else {
    say(`连读标注：${result.marks} 处（${Object.entries(result.counts).map(([type, n]) => `${type} ${n}`).join('，')}），${result.seconds}s`)
    for (const warning of connectedSpeechWarnings(result)) say(`⚠ ${warning}`)
  }
  return result
}

// Uploads after the revision exists; a failure only warns. The server binds marks per sentence.
async function uploadConnectedSpeech(ctx) {
  const file = connectedSpeechPath(ctx)
  if (!existsSync(file)) return
  try {
    const result = await run(ctx, 'connected-speech-upload', cli('review.mjs', 'push-connected-speech', ctx.paperId, '--file', file), { review: true })
    ctx.state.data.connectedSpeechUpload = { ok: true, marks: result.marks, labelVersion: result.labelVersion, at: new Date().toISOString() }
  } catch (error) {
    ctx.state.data.connectedSpeechUpload = { ok: false, warning: tail(error.message, 3), at: new Date().toISOString() }
    say(`⚠ 连读标注上传失败（不影响送审）：${tail(error.message, 3)}`)
  }
  save(ctx)
}

// 听力推荐标签（底座 B，2026-12-10）：第二轮听力讲解 worker 在回复里并列写的 recLabels（错项陷阱、证据词组对应），
// 按内容指纹换成 v2（shared/listening-rec/recLabels.mjs），写 fast/listening-rec-labels-v2.json，送审后上传侧库。
// 设问类型不在这里：服务器读卷时现算。缺了或有不合格条目只告警，不挡导题（可离线补）。
export function recLabelsPath(ctx) {
  return path.join(ctx.fast, LISTENING_REC_LABELS_V2_FILE)
}

export function buildFastRecLabels(ctx) {
  const authored = path.join(ctx.fast, 'listening-analysis-authored.json')
  const requestFile = path.join(ctx.fast, 'listening-analysis-request.json')
  const response = existsSync(authored) ? readJson(authored) : null
  // 上次留下的文件不能在这次跳过时被 submit 传上去。
  rmSync(recLabelsPath(ctx), { force: true })
  if (!existsSync(requestFile) || response?.requestDigest !== readJson(requestFile).requestDigest) {
    return { skipped: '听力讲解稿和当前请求对不上' }
  }
  const recLabels = response.recLabels
  if (!recLabels || typeof recLabels !== 'object' || Array.isArray(recLabels)) return { skipped: '听力讲解稿里没有 recLabels' }
  const { materialization, answerCorrections } = loadNck1ReviewSource(ctx.paperDir)
  const input = buildListeningAnalysisInput(projectEffectiveAnswers(materialization, answerCorrections))
  const questions = input.materials.flatMap(material => material.questions.map(question => ({
    questionId: question.questionId,
    stem: question.stem,
    options: Object.entries(question.options).map(([label, text]) => ({ label, text })),
    answer: question.officialAnswer,
    transcript: material.transcript,
    traps: recLabels[question.questionId]?.traps ?? {},
    evidence: recLabels[question.questionId]?.evidence ?? [],
  })))
  const unknown = Object.keys(recLabels).filter(questionId => !questions.some(question => question.questionId === questionId))
  const { document, problems } = buildRecLabelsV2({ paperId: ctx.paperId, questions })
  if (unknown.length) problems.unshift(`recLabels 含本卷没有的题 ${unknown.join('、')}`)
  if (!document) return { skipped: problems.join('；') }
  writeJson(recLabelsPath(ctx), document)
  const values = Object.values(document.questions)
  return { questions: values.length, traps: values.reduce((sum, entry) => sum + Object.keys(entry.traps).length, 0),
    evidence: values.reduce((sum, entry) => sum + entry.evidence.length, 0), problems }
}

export function listeningRecLabels(ctx) {
  let result
  try { result = buildFastRecLabels(ctx) } catch (error) { result = { skipped: tail(error.message, 3) } }
  ctx.state.data.listeningRecLabels = { ...result, at: new Date().toISOString() }
  save(ctx)
  if (result.skipped) say(`⚠ 听力推荐标签未生成（不影响导题和送审，之后可离线补）：${result.skipped}`)
  else {
    say(`听力推荐标签：${result.questions} 题，陷阱 ${result.traps} 个，证据词组 ${result.evidence} 对`)
    if (result.problems.length) say(`⚠ 听力推荐标签有 ${result.problems.length} 处不合格已跳过：${result.problems.slice(0, 5).join('；')}`)
  }
  return result
}

async function uploadRecLabels(ctx) {
  const file = recLabelsPath(ctx)
  if (!existsSync(file)) return
  try {
    const result = await run(ctx, 'rec-labels-upload', cli('review.mjs', 'push-rec-labels', ctx.paperId, '--file', file), { review: true })
    ctx.state.data.listeningRecLabelsUpload = { ok: true, questions: result.questions, at: new Date().toISOString() }
  } catch (error) {
    ctx.state.data.listeningRecLabelsUpload = { ok: false, warning: tail(error.message, 3), at: new Date().toISOString() }
    say(`⚠ 听力推荐标签上传失败（不影响送审）：${tail(error.message, 3)}`)
  }
  save(ctx)
}

// Every problem is listed at once so one round with the part's writer fixes them all.
export function groupNotes(ctx) {
  const { notes, problems } = groupNotesCheck(ctx.fast, ctx.state.data.summaryParts)
  if (problems.length) fail(`摘要分片的关键词或应用文大意不合格：${problems.map((problem) => problem.message).join('；')}。交回写该分片的摘要 worker，只改 groupNotes，再运行 finish。`)
  return notes
}

// The metadata writer does not author keywords; they are merged into its authored copy.
export function authoredWithNotes(ctx, authored) {
  const notesFile = path.join(ctx.fast, 'group-notes.json')
  const notes = new Map(existsSync(notesFile) ? readJson(notesFile).map((note) => [note.groupId, note]) : [])
  const value = readJson(authored)
  for (const group of value.groups || []) {
    // Only the summary writer's checked notes count; drop anything the metadata writer added.
    delete group.keywords
    delete group.gist
    const note = notes.get(group.groupId)
    if (!note) continue
    group.keywords = note.keywords
    if (note.gist) group.gist = note.gist
  }
  const merged = path.join(ctx.fast, 'search-metadata-authored-with-notes.json')
  writeJson(merged, value)
  return merged
}

function sameListeningInputs(previous, current) {
  return previous && digestJson({ ...previous, sourceDigest: current.sourceDigest,
    candidateDigest: current.candidateDigest }) === digestJson(current)
}

function rebindFastListening(directory, review, subject, transcript, playbackFile) {
  const evidence = review.evidence.map(file => {
    if (file.kind !== 'review_notes') return file
    const record = readJson(path.join(directory, file.path))
    if (record.schemaVersion !== LISTENING_RULE_EVIDENCE_VERSION) return file
    const bytes = Buffer.from(JSON.stringify({ ...record, input: { ...record.input, subject } }))
    const digest = sha256(bytes)
    const relative = `listening-review-evidence/rule-${digest.slice(7)}.json`
    const target = path.join(directory, relative)
    if (!existsSync(target)) writeFileSync(target, bytes, { flag: 'wx' })
    return { ...file, path: relative, sha256: digest, byteLength: bytes.length }
  })
  const rebound = { ...review, subject, evidence }
  validateListeningReview(directory, rebound, subject, transcript, playbackFile)
  return rebound
}

async function retainFastListening(ctx, candidateDigest) {
  const installed = path.join(ctx.paperDir, LISTENING_REVIEW_FILE)
  const attempt = ctx.state.data.listeningSegmentAttempt
  if (!existsSync(installed) && !attempt?.review) return false
  const playbackFile = path.join(ctx.paperDir, 'materialization/listening-audio/playback.mp3')
  const loaded = loadNck1ReviewSource(ctx.paperDir)
  let imported
  try { imported = importLocalReviewCandidate(ctx.paperDir, loaded, candidateDigest) } catch (error) {
    if (candidateDigest || error.code !== 'IMPORT_REVIEW_PROJECTION_MISMATCH') throw error
    imported = importCanonicalCandidate(loaded.sourceInput)
  }
  const { candidate, issues } = imported
  if (!candidate || issues.length) fail('听力复用前的 Candidate 校验失败')
  const subject = listeningReviewSubject(loaded, candidate)
  const transcript = loaded.materialization.listening.transcript
  const sourceInstructions = loaded.materialization.sourcePresentation?.instructions || []
  // The segmenter uses raw question text and Review's effective instructions.
  const questions = JSON.parse(Buffer.from(loaded.sourceInput.materializationBytes)).listening.questions || []
  for (const [file, directory] of [[installed, ctx.paperDir], [attempt?.review, attempt?.attempt]]) {
    if (!file || !existsSync(file)) continue
    const review = readJson(file)
    if (!sameListeningInputs(review.subject, subject)) {
      if (file === installed) {
        archive(ctx, installed)
        delete ctx.state.steps['listening-review']
        delete ctx.state.steps['listening-sentences']
      }
      continue
    }
    const rebind = digestJson(review.subject) !== digestJson(subject)
    if (rebind || file !== installed) validateListeningReview(directory, review, review.subject, transcript, playbackFile)
    else loadLocalReviewedListening(ctx.paperDir, loaded, candidate)
    const notes = review.evidence.filter(item => item.kind === 'review_notes')
      .map(item => readJson(path.join(directory, item.path)))
      .find(record => record.schemaVersion === LISTENING_RULE_EVIDENCE_VERSION)
    // The input digest covers every section. The summary records the sources each listening group used.
    if (notes?.input.questionsSha256 !== digestJson(questions)
      || transcript.some(group => digestJson(notes.groups.find(old => old.segmentId === group.segmentId)?.sources ?? null)
        !== digestJson(expectedListeningReadings(group, sourceInstructions).sources))) {
      assertReferencesMutable(ctx)
      delete ctx.state.steps['asr-apple-rule-v2']
      await step(ctx, 'asr-apple-rule-v2', () => {
        const result = segmentListening({ paperDir: ctx.paperDir,
          request: { transcript, sourceInstructions, report: { ...review, subject } },
          output: path.join(ctx.fast, 'listening-segment-attempts'), retainedReview: { directory, review },
          fuzzyAnchors: notes?.rule.fuzzyAnchorsEnabled })
        ctx.state.data.listeningSegmentAttempt = result
        archive(ctx, installed)
        delete ctx.state.steps['listening-review']
        delete ctx.state.steps['listening-sentences']
        delete ctx.state.steps['round2-requests']
        return result
      })
      return false
    }
    if (rebind) {
      assertReferencesMutable(ctx)
      const rebound = rebindFastListening(directory, review, subject, transcript, playbackFile)
      if (file === installed) {
        archive(ctx, installed)
        writeJson(installed, rebound, 'wx')
        delete ctx.state.steps['listening-sentences']
        save(ctx)
      } else {
        const reboundPath = path.join(ctx.fast, 'listening-review-input.json')
        writeJson(reboundPath, rebound)
        ctx.state.data.listeningSegmentAttempt = { ...attempt, review: reboundPath }
        save(ctx)
      }
    }
    if (file !== installed) return false
    await step(ctx, 'listening-review', () => ({ groups: review.groups.length, retained: true }))
    return true
  }
  for (const name of ['asr-wait', 'asr-apple-rule-v2', 'listening-review', 'listening-sentences', 'round2-requests']) delete ctx.state.steps[name]
  delete ctx.state.data.listeningSegmentAttempt
  save(ctx)
  return false
}

// What the report says about the ten cuts: the rule's own result, then the installed review when the
// Agent judged the ones the rule left open (BUB-667; before, the report kept the rule's count).
export function listeningVerdict({ groups, usable }, review) {
  const rule = `${groups} 组中 ${usable} 组 usable`
  if (review.method !== 'agent_asr_comparison') return rule
  const judged = review.groups.filter(group => group.decision === 'usable').length
  return `规则判 ${rule}；Agent 对照两个识别引擎和实测能量复核后，${review.groups.length} 组中 ${judged} 组 usable`
}

async function installListening(ctx) {
  delete ctx.state.steps['listening-sentences']
  save(ctx)
  const result = ctx.state.data.listeningSegmentAttempt
  if (!result?.review || !existsSync(result.review)) fail('缺少听力分段规则结果；先运行 after-proofread')
  const report = readJson(result.review)
  const retained = await retainOwnerListening({
    paperDir: ctx.paperDir, attempt: result.attempt, report,
    verify: () => run(ctx, 'verify-listening', cli('review.mjs', 'verify-listening-review', ctx.paperId)),
    log: say,
  })
  if (retained) return retained
  for (const file of report.evidence) {
    const source = path.join(result.attempt, file.path)
    const target = path.join(ctx.paperDir, file.path)
    const bytes = readFileSync(source)
    if (sha256(bytes) !== file.sha256 || bytes.length !== file.byteLength) fail(`听力证据已变化：${file.path}`)
    mkdirSync(path.dirname(target), { recursive: true })
    if (existsSync(target)) {
      if (sha256(readFileSync(target)) !== file.sha256) fail(`不可覆盖旧听力证据：${file.path}`)
    } else writeFileSync(target, bytes, { flag: 'wx' })
  }
  await run(ctx, 'finalize-listening', cli('review.mjs', 'finalize-listening-review', ctx.paperId, '--input', result.review))
  await run(ctx, 'verify-listening', cli('review.mjs', 'verify-listening-review', ctx.paperId))
  return { groups: report.groups.length, usable: report.groups.filter(g => g.decision === 'usable').length,
    evidence: report.evidence.length, ruleVersion: readJson(path.join(result.attempt, 'rule-result.json')).rule.version }
}

export function installListeningSentenceAnalysis(ctx, { useAuthored = true } = {}) {
  const stage = path.join(ctx.paperDir, LISTENING_STAGED_ANALYSIS_FILE_NAME)
  const authored = path.join(ctx.fast, 'listening-analysis-authored.json')
  let stagedBytes = existsSync(stage) ? readFileSync(stage) : null
  const staged = stagedBytes ? JSON.parse(stagedBytes) : null
  const hasAuthored = useAuthored && existsSync(authored)
  if (!hasAuthored && !staged) {
    if (!useAuthored) return { detail: '无听力讲解，保留段级展示' }
    throw new Stop('缺少听力讲解稿；先运行 after-proofread 并完成第二轮听力讲解')
  }
  const { materialization: document, answerCorrections, sourceInput } = loadNck1ReviewSource(ctx.paperDir)
  const effective = projectEffectiveAnswers(document, answerCorrections)
  let draft = null
  let requestDigest
  if (useAuthored) {
    const { request, sentenceTargets } = fastListeningAnalysisRequest(effective)
    requestDigest = request.requestDigest
    if (hasAuthored) {
      const requestFile = path.join(ctx.fast, 'listening-analysis-request.json')
      if (!existsSync(requestFile) || digestJson(readJson(requestFile)) !== digestJson(request)) {
        throw new Stop('听力讲解请求已过期；先运行 after-proofread 并完成第二轮听力讲解')
      }
      const response = readJson(authored)
      if (response?.requestDigest !== requestDigest) {
        throw new Stop('听力讲解稿与本次请求摘要不符；先运行 after-proofread 并完成第二轮听力讲解')
      }
      draft = response.analysis
      assertListeningSentenceTranslations(draft, sentenceTargets)
    } else {
      const binding = ctx.state.data.listeningAnalysisBinding
      if (binding?.requestDigest !== requestDigest || binding.analysisSha256 !== sha256(stagedBytes)) {
        throw new Stop('已有听力讲解缺少当前输入绑定；先运行 after-proofread 并完成第二轮听力讲解')
      }
    }
  }
  let segments = []
  let detail
  try {
    const review = readJson(path.join(ctx.paperDir, LISTENING_REVIEW_FILE))
    segments = alignReviewedListeningSentences(document, review, file => readJson(path.join(ctx.paperDir, file)))
    detail = `${segments.filter(segment => !segment.degraded).length}/${segments.length} 段有句时`
  } catch (error) {
    detail = `句级对齐跳过（${error.message.replace(/\s+/gu, ' ')}）`
  }
  const analysis = mergeReviewedListeningAnalysis(effective, segments, {
    staged: hasAuthored ? null : staged, authored: draft, requireHeardDistractors: hasAuthored,
  })
  if (!staged || digestJson(staged) !== digestJson(analysis)) {
    const temporary = `${stage}.partial`
    writeJson(temporary, analysis)
    stagedBytes = readFileSync(temporary)
    renameSync(temporary, stage)
  }
  if (!useAuthored) return { detail }
  const analysisSha256 = sha256(stagedBytes)
  ctx.state.data.listeningAnalysisBinding = { requestDigest, analysisSha256 }
  return {
    detail,
    analysisSha256,
    ...(hasAuthored ? { draftSha256: listeningDraftDigest(authored) } : {}),
    materializationSha256: sha256(sourceInput.materializationBytes),
  }
}

function refreshListeningSentences(ctx, options) {
  delete ctx.state.steps['listening-sentences']
  return step(ctx, 'listening-sentences', () => installListeningSentenceAnalysis(ctx, options))
}

export async function sourceReferences(ctx, execute = run) {
  const outline = await execute(ctx, 'references', cli('ocr-proofread.mjs', 'references', ctx.paperId))
  const request = path.join(ctx.fast, 'source-references-request.json')
  archive(ctx, request)
  const draft = readJson(path.join(ctx.work, 'source-references-draft.json'))
  const cellContinuation = sourceReferenceCellContinuations(draft).length > 0
  await execute(ctx, 'answer-products-prepare', cli('answer-products.mjs', 'prepare', '--paper-dir', ctx.paperDir,
    '--output', request, ...(cellContinuation ? ['--adjacent-cell-sidecar', path.join(ctx.work, 'source-references-draft.json')]
      : draft.schemaVersion === 'source-references-v5' ? ['--figure-exclusions']
      : draft.schemaVersion === 'source-references-v4' ? ['--scoring-figures']
      : draft.schemaVersion === 'source-references-v3' ? ['--figures']
      : draft.schemaVersion === 'source-references-v2' ? ['--structured-scoring'] : [])))
  const prepared = readJson(request)
  const template = prepared.template
  // Prepare may retain only an exactly bound existing review; it never fills
  // reviewer/finding/verdict. Pending relations stop before finalize or freeze.
  if (cellContinuation && prepared.adjacentPageCellContinuationRequest.status !== 'review_record_retained') {
    throw new Stop(`相邻页评分格续接待独立双页原图审核：${request}；填写 proposal 中的实际 review 后保存到 source-references-draft.json，再恢复 finish`)
  }
  const input = path.join(ctx.fast, 'source-references-input.json')
  archive(ctx, input)
  writeJson(input, cellContinuation ? prepared.adjacentPageCellContinuationRequest.proposal
    : { ...draft, sourceDigest: template.sourceDigest, candidateDigest: template.candidateDigest,
      materializationDigest: template.materializationDigest })
  archive(ctx, path.join(ctx.paperDir, 'source-references-v1.json'))
  await execute(ctx, 'answer-products-finalize', cli('answer-products.mjs', 'finalize', '--paper-dir', ctx.paperDir,
    '--input', input, '--output', path.join(ctx.paperDir, 'source-references-v1.json')))
  return { producerVersion: outline.producerVersion, outline: outline.outline }
}

function screenAccount() {
  if (!target.local) {
    // Same order as review.mjs: the environment password (cloud) before the macOS Keychain.
    const password = cloudSecret('QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD')
      || execFileSync('security', ['find-generic-password', '-a', target.username, '-s', AGENT_KEYCHAIN_SERVICE, '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\n$/u, '')
    return { appOrigin: target.origin, username: target.username, password }
  }
  const localReview = path.join(scripts, 'local-review.mjs')
  const status = lastJson(spawnSync(process.execPath, [localReview, 'status'], { cwd: root, env, encoding: 'utf8' }).stdout)
  const owner = lastJson(spawnSync(process.execPath, [localReview, 'owner', '--username', 'localqa'], { cwd: root, env, encoding: 'utf8' }).stdout)
  if (!status?.appOrigin || !owner?.passwordFile) return null
  return { appOrigin: status.appOrigin, username: 'localqa', password: readFileSync(owner.passwordFile, 'utf8').trim() }
}

async function screenTiles(ctx, revisionId, qa) {
  const account = screenAccount()
  if (!account) return { skipped: 'local Review 或本地 Owner 不可用' }
  const url = `${account.appOrigin}/?view=paper-browse&paperId=${ctx.paperId}&reviewRevision=${revisionId}`
  const { chromium } = createRequire(path.join(root, 'server/package.json'))('playwright-core')
  // Chromium sends the same post-quantum key share that review.mjs avoids (see its tls note).
  const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--disable-features=PostQuantumKyber'] })
  const full = path.join(qa, 'screen-full.png')
  // A single reset connection (net::ERR_CONNECTION_CLOSED) otherwise blocks a paper already submitted.
  const visit = (page, target) => page.goto(target, { waitUntil: 'networkidle' }).catch(async (error) => {
    if (!/net::ERR_/u.test(error.message)) throw error
    await page.waitForTimeout(3000)
    return page.goto(target, { waitUntil: 'networkidle' })
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } })
    await visit(page, `${account.appOrigin}/`)
    const username = page.locator('input[autocomplete="username"]')
    // The form renders only after the session probe answers; count() alone races it.
    if (await username.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
      await username.fill(account.username)
      await page.locator('input[autocomplete="current-password"]').fill(account.password)
      // The page is already idle, so waiting for networkidle would let the next goto cancel the login.
      const [login] = await Promise.all([
        page.waitForResponse((response) => response.url().includes('/api/auth/login')),
        page.keyboard.press('Enter'),
      ])
      if (!login.ok()) return { skipped: `${account.username} 登录失败（HTTP ${login.status()}）` }
      await username.waitFor({ state: 'detached' })
    }
    await visit(page, url)
    if (await page.locator('input[autocomplete="username"]').count()) return { skipped: 'Screen 仍停在登录页' }
    // PaperFontGate shows its notice only after networkidle, then swaps in the paper once fonts load;
    // waiting for the notice to detach can pass before it ever appears.
    const rendered = await page.waitForFunction(() => document.fonts.status === 'loaded'
      && !document.body.innerText.includes('正在加载试卷字体') && document.body.innerText.length > 2000,
    null, { timeout: 90000 }).then(() => true, () => false)
    if (!rendered) return { skipped: 'Screen 90 秒内未渲染出卷面' }
    await page.waitForTimeout(1500)
    await page.screenshot({ path: full, fullPage: true })
  } finally {
    await browser.close()
  }
  for (const name of readdirSync(qa)) if (name.startsWith('screen-tile-')) rmSync(path.join(qa, name))
  execFileSync('magick', [full, '-crop', '1280x1500', '+repage', path.join(qa, 'screen-tile-%02d.png')])
  return { url, tiles: readdirSync(qa).filter((name) => name.startsWith('screen-tile-')).length }
}

// One PNG of every page at thumbnail size, plus the PDF's text layer.
function contactSheet(pdf, png, txt) {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'eqb-fast-qa-'))
  try {
    execFileSync('pdftoppm', ['-r', '28', '-png', pdf, path.join(temp, 'page')])
    const pages = readdirSync(temp).filter((name) => name.startsWith('page-'))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true })).map((name) => path.join(temp, name))
    // Plain append instead of `montage`, which needs a resolvable default font.
    const rows = []
    for (let index = 0; index < pages.length; index += 6) {
      rows.push('(', ...pages.slice(index, index + 6), '-bordercolor', '#9a9a9a', '-border', '6', '+append', ')')
    }
    execFileSync('magick', [...rows, '-background', '#9a9a9a', '-gravity', 'west', '-append', png])
    execFileSync('pdftotext', ['-layout', pdf, txt])
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function pdfContactSheets(ctx) {
  const qa = path.join(ctx.work, 'handoff/qa')
  mkdirSync(qa, { recursive: true })
  for (const product of productSet(ctx).products) {
    contactSheet(path.join(ctx.paperDir, 'products', `${product}.pdf`), path.join(qa, `contact-${product}.png`), path.join(qa, `${product}.txt`))
  }
  const compare = sourceCompareSheets({ paperDir: ctx.paperDir, products: productSet(ctx).products, outDir: path.join(qa, 'source-compare') })
  return { dir: path.relative(root, qa),
    sourceCompare: compare && { files: compare.files.map((file) => path.relative(root, file)), unmatched: [...compare.unmatched, ...compare.missing] } }
}

function referencesCurrent(ctx) {
  // This is only a cache probe. Old/partial artifacts are stale, never an
  // admission success or a reason to block the guarded native rebuild.
  try {
    const references = ctx.state.steps['source-references']
    const draftPath = path.join(ctx.work, 'source-references-draft.json')
    const finalizedPath = path.join(ctx.paperDir, 'source-references-v1.json')
    const hasDraft = existsSync(draftPath)
    const draft = hasDraft ? readJson(draftPath) : null
    const finalized = existsSync(finalizedPath) ? readJson(finalizedPath) : null
    if (!Array.isArray(finalized?.groups) || (hasDraft && !Array.isArray(draft?.groups))) return false
    if (sourceReferenceCellContinuations(draft).length || sourceReferenceCellContinuations(finalized).length) {
      const loaded = loadNck1ReviewSource(ctx.paperDir)
      const imported = importLocalReviewCandidate(ctx.paperDir, loaded)
      if (!imported.candidate || imported.issues.length) return false
      const input = { materialization: loaded.materialization, sourceInput: loaded.sourceInput,
        sourceDigest: imported.candidate.source.sha256, candidateDigest: imported.candidate.candidateDigest }
      const current = withLocalReviewEvidence(ctx.paperDir, () => {
        const refreshed = refreshSourceReferenceCellContinuations(
          { ...input, producerVersion: finalized.producerVersion }, draft ?? finalized)
        if (refreshed.pending || digestJson(refreshed.sidecar) !== digestJson(finalized)) return false
        assertSourceReferenceAdmission({ ...input, sidecar: finalized, readFigureFile: directoryFigureReader(ctx.paperDir) })
        return true
      })
      if (!current) return false
    }
    // An agent-authored role declaration is part of the reference input; any
    // edit since the last finalize invalidates the generated groups.
    const rolePath = path.join(ctx.work, 'source-reference-roles.json')
    const roleFile = existsSync(rolePath) ? readJson(rolePath) : null
    const declaredRoles = roleFile ? (roleFile.entries ?? roleFile) : []
    if (digestJson(declaredRoles) !== digestJson(finalized.writingRoleDeclarations ?? [])) return false
    const correctionsPath = path.join(ctx.work, 'source-reference-text-corrections.json')
    const corrections = existsSync(correctionsPath) ? readJson(correctionsPath).entries : []
    if (digestJson(corrections) !== digestJson(finalized.essayTextCorrections ?? [])) return false
    // Any supported historical producer version is a cache hit as generated;
    // only missing/unsupported versions or a changed binding force a rebuild.
    // The draft/finalized pair keeps its declared version; the step marker
    // must agree with it.
    if (hasDraft && finalized.producerVersion !== draft.producerVersion) return false
    const declared = finalized.producerVersion ?? draft?.producerVersion
    if (!declared || references?.result?.producerVersion !== declared) return false
    return Boolean(references?.finishedAt && sourceReferenceProducerVersion(finalized))
  } catch { return false }
}

function reconciliationOrigin() {
  if (!target.local) return target.origin
  const state = readJson(path.join(root, 'imports/local-review/state.json'))
  const url = new URL(state.apiOrigin)
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) fail('Local Review origin invalid')
  return url.origin
}

function failureDetails(bytes) {
  const text = bytes.toString('utf8')
  let parsed
  try { parsed = JSON.parse(text) } catch { /* Review CLI error lines are also supported. */ }
  const matches = [...text.matchAll(/^(?:HTTP\s+)?([45]\d\d)\s+([A-Z][A-Z0-9_]+)(?:\s|$)/gmu)]
  const found = matches.map(m => ({ httpStatus: Number(m[1]), errorCode: m[2] }))
  if (parsed && Number.isInteger(parsed.httpStatus ?? parsed.statusCode)
    && typeof parsed.errorCode === 'string') {
    found.push({ httpStatus: parsed.httpStatus ?? parsed.statusCode, errorCode: parsed.errorCode })
  }
  if (found.length !== 1 || found[0].httpStatus < 400 || found[0].httpStatus > 599
    || !/^[A-Z][A-Z0-9_]+$/u.test(found[0].errorCode)) fail('UNKNOWN: 失败证据缺少唯一明确的 HTTP 4xx/5xx 和错误 code')
  return found[0]
}

function latestPushAttempt(ctx, push) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(push?.attemptId || '')) fail('UNKNOWN: push 缺少尝试身份')
  const lines = readFileSync(path.join(ctx.fast, 'push-attempts.jsonl'), 'utf8').trim().split('\n')
  const attempts = lines.map(line => JSON.parse(line))
  const last = attempts.at(-1)
  if (!last || last.paperId !== ctx.paperId || last.attemptId !== push.attemptId || last.startedAt !== push.startedAt
    || attempts.filter(item => item.attemptId === push.attemptId).length !== 1
    || digestJson(readJson(ctx.statePath).steps?.push) !== digestJson(push)) fail('UNKNOWN: push 不是最新尝试')
}

function attemptFailure(ctx, push, file, bytes) {
  try {
    latestPushAttempt(ctx, push)
    if (path.resolve(file) !== path.resolve(ctx.logs, `push-${push.attemptId}.log`)) fail('日志路径不符')
    const lines = bytes.toString('utf8').trim().split('\n')
    const header = JSON.parse(lines[0]), exit = JSON.parse(lines.at(-1))
    if (header.type !== 'fast-push-attempt-v1' || header.paperId !== ctx.paperId
      || header.attemptId !== push.attemptId || header.startedAt !== push.startedAt
      || exit.type !== 'fast-push-exit-v1' || exit.attemptId !== push.attemptId
      || !Number.isInteger(exit.code) || exit.code === 0 || exit.signal !== null) fail('尝试结果不符')
    return failureDetails(bytes)
  } catch (error) { fail(`UNKNOWN: 不能证明失败证据属于最新 push：${error.message}`) }
}

// The append-only attempt history takes precedence over the legacy push marker.
// A newer or malformed record makes the observation unusable.
function zeroCandidateAttempt(ctx, push, file, observedAt) {
  if (digestJson(readJson(ctx.statePath).steps?.push) !== digestJson(push)) fail('UNKNOWN: push 状态已变化')
  const history = path.join(ctx.fast, 'push-attempts.jsonl')
  if (existsSync(history)) {
    const lines = readFileSync(history, 'utf8').trim().split('\n')
    const attempts = lines.map(line => JSON.parse(line))
    const last = attempts.at(-1)
    if (!last || last.paperId !== ctx.paperId || last.startedAt !== push.startedAt
      || !last.attemptId || last.attemptId !== push.attemptId) fail('UNKNOWN: push 不是最新尝试')
  } else if (push.attemptId) fail('UNKNOWN: push 尝试记录缺失')
  const expected = push.attemptId ? `push-${push.attemptId}.log` : 'push.log'
  if (path.resolve(file) !== path.resolve(ctx.logs, expected)) fail('UNKNOWN: push 日志路径不符')
  const started = Date.parse(push.startedAt), observed = Date.parse(observedAt)
  if (!Number.isFinite(started) || !Number.isFinite(observed) || observed - started <= 30 * 60 * 1000) {
    fail('UNKNOWN: 最后一次 push 未超过 30 分钟')
  }
}

function statusObservation(raw, paperId, startedAt) {
  const status = JSON.parse(raw)
  if (status.paperId !== paperId || !Array.isArray(status.revisions)
    || !Object.hasOwn(status, 'latest') || !Object.hasOwn(status, 'latestRevisionId')) fail('UNKNOWN: Review status 不完整或 paperId 不匹配')
  if ((status.latest?.id ?? null) !== (status.latestRevisionId ?? null)
    || (status.latest && !status.revisions.some(revision => revision.id === status.latest.id))
    || (!status.latest && status.revisions.some(item => item?.finalizedAt))) fail('UNKNOWN: Review latest 不一致')
  const started = Date.parse(startedAt)
  if (!Number.isFinite(started)) fail('UNKNOWN: push startedAt 无效')
  const candidates = []
  for (const revision of status.revisions) {
    if (!revision || revision.paperId !== paperId || !revision.id || !['candidate', 'ocr'].includes(revision.reviewKind)
      || typeof revision.state !== 'string') fail('UNKNOWN: Review revision 不完整')
    if (revision.reviewKind !== 'candidate' || isVoidedUpload(revision, status.latestRevisionId)) continue
    if (revision.state === 'uploading' && !revision.finalizedAt) {
      candidates.push({ id: revision.id, state: revision.state, finalizedAt: null })
      continue
    }
    const finalized = Date.parse(revision.finalizedAt)
    if (!Number.isFinite(finalized)) fail('UNKNOWN: Candidate 缺少有效 finalizedAt')
    if (finalized < started) continue
    fail('SOURCE_REFERENCES_RECONCILIATION_REQUIRED: 已存在 finalize 的 Candidate')
  }
  return { latestRevisionId: status.latestRevisionId, latest: status.latest && {
    id: status.latest.id, reviewKind: status.latest.reviewKind, state: status.latest.state,
  }, candidates }
}

function reconciliationReceipt(ctx, origin) {
  const push = ctx.state.steps.push
  if (!push?.startedAt || push.finishedAt) return false
  try {
    const dir = path.join(ctx.fast, 'push-reconciliation')
    for (const name of readdirSync(dir).filter(name => /^receipt-[0-9a-f]{64}\.json$/u.test(name))) {
      const receipt = readJson(path.join(dir, name))
      if (name !== `receipt-${digestJson(receipt).slice(7)}.json` || receipt.schema !== 'fast-push-reconciliation-v1'
        || receipt.paperId !== ctx.paperId || receipt.origin !== origin || receipt.pushStartedAt !== push.startedAt
        || receipt.pushDigest !== digestJson(push) || digestJson(receipt.pushRecord) !== receipt.pushDigest) continue
      const failure = readFileSync(receipt.failurePath)
      const snapshot = readFileSync(path.join(dir, receipt.failureSnapshot))
      const statusBytes = readFileSync(path.join(dir, receipt.statusReceipt))
      if (sha256(failure) !== receipt.failureSha256 || sha256(snapshot) !== receipt.failureSha256
        || sha256(statusBytes) !== receipt.statusReceiptSha256) continue
      const statusReceipt = JSON.parse(statusBytes)
      if (statusReceipt.origin !== origin || statusReceipt.paperId !== ctx.paperId
        || !Number.isFinite(Date.parse(statusReceipt.observedAt))
        || sha256(statusReceipt.response) !== statusReceipt.responseSha256) continue
      const observation = statusObservation(statusReceipt.response, ctx.paperId, push.startedAt)
      if (stableStringify(observation) !== stableStringify(receipt.observation)) continue
      if (receipt.method === 'zero-candidate') {
        zeroCandidateAttempt(ctx, push, receipt.failurePath, statusReceipt.observedAt)
        if (observation.candidates.length !== 0) continue
      } else if (stableStringify(attemptFailure(ctx, push, receipt.failurePath, failure)) !== stableStringify(receipt.failure)) continue
      return receipt
    }
  } catch { return false }
  return false
}

// A paper already submitted does not wait for its figures, neither a fix of something else nor the rest of its
// hand-over; the done sheet still names them. A push known to have failed submitted nothing.
export function assertFiguresFinished(ctx) {
  if ((ctx.state.steps.push && !reconciledPush(ctx)) || ctx.state.data.listeningRedo || ctx.state.data.feedbackFix) return
  const problem = figureSubmitProblem(ctx.paperDir, ctx.paperId)
  if (problem) throw new Stop(problem, { evidence: [path.relative(root, path.join(ctx.paperDir, FIGURE_DECISIONS_FILE))] })
}

function reconciledPush(ctx) {
  try { return reconciliationReceipt(ctx, reconciliationOrigin()) } catch { return false }
}

export async function rebindRejectedIssue(ctx, resolves, { readStatus, origin, getBundleDigest } = {}) {
  const fix = ctx.state.data.feedbackFix
  origin ||= reconciliationOrigin()
  const receipt = reconciliationReceipt(ctx, origin)
  const issues = [...new Set(String(resolves || '').split(',').map(id => id.trim()).filter(Boolean))]
  if (!fix?.baseRevisionId || !issues.length || issues.some(id => id.startsWith('--'))
    || receipt?.failure?.httpStatus !== 409
    || receipt.failure.errorCode !== 'IMPORT_REVIEW_ISSUE_RESOLUTION_INVALID') {
    fail('rebind-rejected-issue：需要 feedback-fix 和最新 push 的 409 IMPORT_REVIEW_ISSUE_RESOLUTION_INVALID 对账收据')
  }
  if (!readStatus && target.local) fail('rebind-rejected-issue：需要生产 Review 绑定')
  const raw = await (readStatus || (() => {
    const result = spawnSync(process.execPath, cli('review.mjs', 'status', ctx.paperId, '--raw-response'),
      { cwd: root, env: reviewEnv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (result.error || result.status !== 0 || result.signal) fail('rebind-rejected-issue：Review status 读取失败')
    return result.stdout
  }))()
  const status = JSON.parse(raw)
  statusObservation(raw, ctx.paperId, ctx.state.steps.push.startedAt)
  if (status.latestRevisionId !== fix.baseRevisionId || status.latest?.id !== fix.baseRevisionId
    || status.latest.state !== 'changes_requested' || !Array.isArray(status.issues)
    || issues.some(id => !status.issues.some(issue => issue.id === id && issue.paperId === ctx.paperId
      && issue.revisionId === fix.baseRevisionId && issue.state === 'open'))
    || digestJson(reconciliationReceipt(ctx, origin)) !== digestJson(receipt)) {
    fail('rebind-rejected-issue：最新修订须仍为原 changes_requested，issue 须属于该修订且为 open')
  }
  const uploading = status.revisions.filter(revision => receipt.observation.candidates.some(candidate => candidate.id === revision.id))
  const bundleDigest = getBundleDigest ? await getBundleDigest()
    : reviewManifest(ctx.paperDir, buildLocalReviewProjection(ctx.paperDir, { requireAnalyses: true }), issues).bundleDigest
  if (!uploading.length || uploading.some(revision => !/^sha256:[a-f0-9]{64}$/u.test(revision.bundleDigest || ''))
    || !/^sha256:[a-f0-9]{64}$/u.test(bundleDigest || '')) fail('rebind-rejected-issue：缺少被拒 push 或本次 bundleDigest')
  if (uploading.some(revision => revision.bundleDigest === bundleDigest)) {
    fail(`同一 bundle 会复用旧 uploading revision；先在新代码上重建：node scripts/import-pipeline/fast-import.mjs finish ${ctx.paperId} --redo-from freeze；目检 PDF 后再 rebind`)
  }
  archive(ctx, ctx.statePath, 'rebind-rejected-issue-')
  ctx.state.data.feedbackFix = { ...fix, issues, reboundAt: new Date().toISOString() }
  save(ctx)
}

export async function reconcilePush(ctx, failurePath, { readStatus, origin } = {}) {
  const push = ctx.state.steps.push
  if (!push?.startedAt || push.finishedAt || !Number.isFinite(Date.parse(push.startedAt))) fail('需要未完成的 push 记录')
  if (!failurePath) fail('reconcile-push 需要 --failure-receipt <路径>')
  const file = path.resolve(failurePath)
  const failureBytes = readFileSync(file)
  let failure, method
  try {
    failure = attemptFailure(ctx, push, file, failureBytes)
  } catch {
    method = 'zero-candidate'
    zeroCandidateAttempt(ctx, push, file, new Date().toISOString())
  }
  origin ||= reconciliationOrigin()
  const statusReader = readStatus || (() => {
    const args = cli('review.mjs', 'status', ctx.paperId, '--raw-response')
    const argv = target.local ? [path.join(scripts, 'local-review.mjs'), 'run', '--', process.execPath, ...args] : args
    const result = spawnSync(process.execPath, argv, { cwd: root, env: reviewEnv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (result.error || result.status !== 0 || result.signal) fail(`UNKNOWN: Review status 失败 ${result.error?.message || result.stderr || ''}`)
    return result.stdout
  })
  let raw
  try { raw = await statusReader() } catch (error) { fail(`UNKNOWN: Review status 失败：${error.message}`) }
  if (typeof raw !== 'string') fail('UNKNOWN: Review status 响应无效')
  const dir = path.join(ctx.fast, 'push-reconciliation')
  mkdirSync(dir, { recursive: true })
  const id = randomUUID()
  const statusName = `status-${id}.json`, failureName = `failure-${id}.bin`
  const statusReceipt = { paperId: ctx.paperId, origin, observedAt: new Date().toISOString(),
    responseSha256: sha256(raw), response: raw }
  writeJson(path.join(dir, statusName), statusReceipt, 'wx')
  let observation
  try { observation = statusObservation(raw, ctx.paperId, push.startedAt) } catch (error) {
    fail(`UNKNOWN: Review status 无法对账：${error.message}`)
  }
  // Fail closed if another process changed the in-memory or persisted push while status was read.
  if (method === 'zero-candidate') {
    zeroCandidateAttempt(ctx, push, file, statusReceipt.observedAt)
    if (observation.candidates.length) fail('UNKNOWN: 已存在 Candidate')
  } else latestPushAttempt(ctx, push)
  writeFileSync(path.join(dir, failureName), failureBytes, { flag: 'wx' })
  const receipt = { schema: 'fast-push-reconciliation-v1', paperId: ctx.paperId, origin,
    pushStartedAt: push.startedAt, pushDigest: digestJson(push), pushRecord: structuredClone(push), failurePath: file,
    failureSnapshot: failureName, failureSha256: sha256(failureBytes), ...(method ? { method } : { failure }),
    statusReceipt: statusName, statusReceiptSha256: sha256(readFileSync(path.join(dir, statusName))), observation }
  const receiptPath = path.join(dir, `receipt-${digestJson(receipt).slice(7)}.json`)
  writeJson(receiptPath, receipt, 'wx')
  return { receipt: receiptPath, ...receipt }
}

export async function reconcileOcrGeneration(ctx, failurePath, { readStatus, origin } = {}) {
  const operationPath = path.join(ctx.fast, 'ocr-generation-operation.json')
  if (!existsSync(operationPath)) fail('UNKNOWN: OCR operation 缺失')
  const initialOperation = readFileSync(operationPath)
  return withOcrReconcileLock(ctx, async () => {
    if (!existsSync(operationPath) || !readFileSync(operationPath).equals(initialOperation)) fail('UNKNOWN: OCR operation 已变化')
    const lock = path.join(ctx.fast, 'ocr-generation.lock')
    if (!existsSync(operationPath)) fail('UNKNOWN: OCR operation 缺失')
    const operationBytes = readFileSync(operationPath)
    const op = JSON.parse(operationBytes), plan = op.plan
    if ((!existsSync(lock) && op.completedAt) || op.revisionId
      || plan?.schemaVersion !== 'fast-ocr-generation-plan-v1' || plan.paperId !== ctx.paperId
      || !plan.expectedBaseRevisionId || !/^sha256:[a-f0-9]{64}$/u.test(plan.evidenceDigest || '')
      || !Number.isFinite(Date.parse(op.startedAt))) fail('UNKNOWN: OCR operation 无法安全闭合')
    if (!failurePath || path.resolve(failurePath) !== path.resolve(ctx.logs, 'push-ocr.log')) fail('UNKNOWN: push-ocr 日志路径不符')
    const bytes = readFileSync(failurePath), lines = bytes.toString('utf8').split('\n')
    const prefix = `$ scripts/import-pipeline/review.mjs push-ocr ${ctx.paperId} --ocr-generation-plan `
    if (!lines[0].startsWith(prefix) || !lines.includes('--- stderr')
      || statSync(failurePath).mtimeMs < Date.parse(op.startedAt)) fail('UNKNOWN: push-ocr 日志与操作不符')
    const loggedPlan = lines[0].slice(prefix.length)
    if (!loggedPlan || digestJson(readJson(path.resolve(root, loggedPlan))) !== digestJson(plan)) fail('UNKNOWN: push-ocr 计划不符')
    const logText = bytes.toString('utf8')
    const statusLines = [...logText.matchAll(/^(?:HTTP\s+)?[1-5]\d\d(?:\s|$)/gmu)]
    if (statusLines.length !== 1 || /fetch\s+failed|econnreset|etimedout|timeout|socket|abort(?:ed)?|\b5\d\d\b/iu.test(logText)) {
      fail('UNKNOWN: 失败日志含不明确的网络、超时或 HTTP 状态')
    }
    const failure = failureDetails(Buffer.from(lines.slice(lines.indexOf('--- stderr') + 1).join('\n')))
    if (![400, 409, 422].includes(failure.httpStatus)) fail('UNKNOWN: HTTP 状态不允许闭合 OCR operation')
    origin ||= reconciliationOrigin()
    if (plan.origin !== origin) fail('UNKNOWN: Review origin 与计划不符')
    const statusReader = readStatus || (() => {
      const args = cli('review.mjs', 'status', ctx.paperId, '--raw-response')
      const argv = target.local ? [path.join(scripts, 'local-review.mjs'), 'run', '--', process.execPath, ...args] : args
      const result = spawnSync(process.execPath, argv, { cwd: root, env: reviewEnv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      if (result.error || result.status !== 0 || result.signal) fail(`UNKNOWN: Review status 失败 ${result.error?.message || result.stderr || ''}`)
      return result.stdout
    })
    const status = JSON.parse(await statusReader())
    if (status.paperId !== ctx.paperId || status.latestRevisionId !== plan.expectedBaseRevisionId
      || status.latest?.id !== status.latestRevisionId || !Array.isArray(status.revisions)
      || !status.revisions.some(revision => revision?.id === status.latestRevisionId)
      || status.revisions.some(revision => !revision || revision.paperId !== ctx.paperId || !revision.id
        || !revision.manifest || typeof revision.candidateDigest !== 'string'
        || (plan.confirmationRevision && (!/^sha256:[a-f0-9]{64}$/u.test(plan.bundleDigest || '') || typeof revision.bundleDigest !== 'string'))
        || (!isVoidedUpload(revision, status.latestRevisionId) && (plan.confirmationRevision
          ? revision.bundleDigest === plan.bundleDigest
          : [revision.candidateDigest, revision.evidenceDigest, revision.manifest.candidateDigest,
            revision.manifest.evidenceDigest].includes(plan.evidenceDigest))))) fail('UNKNOWN: Review status 不完整或已有新修订')
    if (!readFileSync(operationPath).equals(operationBytes) || !readFileSync(failurePath).equals(bytes)) fail('UNKNOWN: 对账期间证据发生变化')
    const now = new Date().toISOString()
    writeJson(operationPath, { ...op, rejectedAt: now, rejection: { status: failure.httpStatus,
      code: failure.errorCode, receiptSha256: sha256(bytes) }, reconciledAt: now })
    archive(ctx, operationPath)
    if (existsSync(lock)) rmSync(lock, { recursive: true })
    return { reconciledAt: now, status: failure.httpStatus, code: failure.errorCode }
  })
}

async function withOcrReconcileLock(ctx, action) {
  const lock = path.join(ctx.fast, 'ocr-generation-reconcile.lock')
  try { mkdirSync(lock, { mode: 0o700 }) } catch (error) {
    if (error.code === 'EEXIST') fail('OCR_GENERATION_RECONCILIATION_REQUIRED: 对账或新代启动正在进行')
    throw error
  }
  try { return await action() } finally { rmdirSync(lock) }
}

const retainedCandidateSignals = [
  'canonical-evidence/web-review-approval-v1.json', 'signals/qa-accepted.json', 'signals/locally-published.json',
]

function assertReferencesMutable(ctx) {
  const submitted = ['push', 'local-preview', 'screen', 'local-screen']
    // An unfinished upload is Candidate-specific UNKNOWN evidence until reconciled.
    .some(name => ctx.state.steps[name] && (name !== 'push' || !reconciledPush(ctx)))
  const restorePath = path.join(ctx.paperDir, 'signals/review-restore.json')
  const fix = ctx.state.data.feedbackFix
  const restore = fix?.bundleDigest && existsSync(restorePath) ? readJson(restorePath) : null
  // Keep hydrate's CAS receipt for push; only its exact validated repair may rebuild.
  const repairingRestore = restore?.revisionId === fix?.baseRevisionId
    && Boolean(restore?.bundleDigest) && restore.bundleDigest === fix?.bundleDigest
  const retained = retainedCandidateSignals.some(file => existsSync(path.join(ctx.paperDir, file)))
    || (existsSync(restorePath) && !repairingRestore)
    || existsSync(path.join(ctx.work, 'handoff/evidence.json'))
  const initialization = path.join(ctx.paperDir, 'signals/source-intake-initialization.json')
  const hasBase = existsSync(initialization) && readJson(initialization).baseRevisionId
  // OCR and Candidate uploads share upload-timeline.jsonl; it proves neither kind.
  // Local rebuilds do not contact Review. Submission retains its existing bound transaction.
  if (submitted || retained || hasBase || ctx.state.data.candidateRevisionId || ctx.state.data.revisionId
    || ctx.state.data.baseRevisionId
    || ctx.state.data.localReport || ctx.state.data.status === 'local_ready') {
    throw Object.assign(new Error('SOURCE_REFERENCES_RECONCILIATION_REQUIRED: '
      + '已有本地 Candidate、push 或 preview 记录，禁止自动重建源参考；保留封存副本，在既有持锁 Review 绑定事务内只读对账。'),
    { code: 'SOURCE_REFERENCES_RECONCILIATION_REQUIRED' })
  }
}

export function assertReferenceProductsReady(ctx) {
  if (!referencesCurrent(ctx)) throw Object.assign(new Error(
    'SOURCE_REFERENCES_FINISH_REQUIRED: 源参考版本缺失、不受支持或绑定不一致；先运行 finish 并重新目检 PDF，再送审。'),
  { code: 'SOURCE_REFERENCES_FINISH_REQUIRED' })
  assertStepTimes(ctx, ['source-references', 'pagination-run', 'pagination-plan', 'freeze', 'pdf-qa'])
}

function assertListeningAnalysisReady(ctx) {
  const materialization = readFileSync(materializationPath(ctx))
  if (JSON.parse(materialization).listening?.state !== 'captured') return
  const receipt = ctx.state.steps['listening-sentences']
  const analysis = path.join(ctx.paperDir, LISTENING_STAGED_ANALYSIS_FILE_NAME)
  if (!receipt?.finishedAt || receipt.result?.materializationSha256 !== sha256(materialization)
    || !existsSync(analysis) || receipt.result.analysisSha256 !== sha256(readFileSync(analysis))) {
    throw new Stop('听力讲解缺失或与本次 finish 安装的文件不符；请重新运行 finish 再送审')
  }
}

function assertStepTimes(ctx, names) {
  // A completion marker alone cannot prove that QA followed this reference generation.
  let previous = -Infinity
  for (const name of names) {
    const entry = ctx.state.steps[name]
    const started = Date.parse(entry?.startedAt), finished = Date.parse(entry?.finishedAt)
    if (!Number.isFinite(started) || !Number.isFinite(finished) || started < previous || finished < started) {
      throw Object.assign(new Error(
        `SOURCE_REFERENCES_QA_REQUIRED: ${name} 未在本次源参考之后完成；先运行 finish ${ctx.paperId} --redo-from ${name} 并重新目检 PDF，再送审。`),
      { code: 'SOURCE_REFERENCES_QA_REQUIRED' })
    }
    previous = finished
  }
}

// Stage overrides keep the orchestration testable without launching rendering or Review writes.
export async function finish(ctx, args, { referenceStages = {}, readStatus } = {}) {
  if (args.includes('--feedback-fix')) await feedbackFix(ctx, args, readStatus)
  // Check Candidate-only local evidence before any state/log or product write.
  if (!referencesCurrent(ctx)) {
    assertReferencesMutable(ctx)
    redoFrom(ctx, 'source-references')
  }
  for (const [flag, edition, expected] of [
    ['--large-complete-page-limit', 'largeComplete', ['13', '14']],
    ['--large-no-listening-page-limit', 'largeNoListening', ['11', '12']],
  ]) {
    if (!args.includes(flag)) continue
    const requestedLimit = option(args, flag)
    if (!expected.includes(requestedLimit)) fail(`${flag} 只接受显式授权值 ${expected.join(' 或 ')}`)
    if (!productSet(ctx).editions.includes(edition)) fail(`${edition} 不属于本卷产品`)
    const key = `${edition}PageLimit`
    if (ctx.state.data[key] === Number(requestedLimit)) continue
    if (ctx.state.steps.push?.startedAt) fail('已开始送审的卷不可原地更改页数授权')
    if (Object.entries(ctx.state.background).some(([name, job]) => name.startsWith('pagination-') && alive(job.pid))) fail('分页仍在运行；待其退出后再修改授权')
    for (const name of ['pagination-run', 'pagination-plan', 'freeze', 'pdf-qa']) delete ctx.state.steps[name]
    archive(ctx, path.join(ctx.fast, 'pagination', edition))
    archive(ctx, path.join(ctx.paperDir, 'products'))
    delete ctx.state.background[`pagination-${edition}`]
    ctx.state.data[key] = Number(requestedLimit)
    ctx.state.data[`${key}Authorization`] = {
      // +1 ceilings stay under BUB-138; the +2 tier is the BUB-168 allowance.
      ...(Number(requestedLimit) === Number(expected[1]) ? EXTENDED_PAGE_LIMIT_AUTHORIZATION : LARGE_PAGE_LIMIT_AUTHORIZATION),
      recordedAt: new Date().toISOString(), pageLimit: Number(requestedLimit),
    }
    save(ctx)
  }
  const supplied = args.includes('--economy-page-limit')
  const requested = option(args, '--economy-page-limit')
  if (supplied && !['9', '10'].includes(requested)) fail('--economy-page-limit 只接受显式授权值 9 或 10')
  const limit = importEconomyPageLimit(ctx.paperId, supplied ? Number(requested) : ctx.state.data.economyPageLimit)
  if (limit !== (ctx.state.data.economyPageLimit ?? 8)) {
    if (ctx.state.steps.push?.startedAt) fail('已开始送审的卷不可原地更改省纸授权')
    const job = ctx.state.background['pagination-economy8']
    if (job && alive(job.pid)) fail('省纸分页仍在运行；待其退出后再修改授权')
    for (const name of ['pagination-run', 'pagination-plan', 'freeze', 'pdf-qa']) delete ctx.state.steps[name]
    archive(ctx, path.join(ctx.fast, 'pagination/economy8'))
    archive(ctx, path.join(ctx.paperDir, 'products'))
    delete ctx.state.background['pagination-economy8']
    ctx.state.data.economyPageLimit = limit
    ctx.state.data.economyPageLimitAuthorization = {
      ownerAuthorizedOn: ECONOMY_NINE_PAGE_OWNER_DATE, recordedAt: new Date().toISOString(), pageLimit: limit,
      ...(limit === 10 ? { basis: 'BUB-168' } : {}),
    }
    save(ctx)
  }
  // Before anything is built on the text, so a correction repeats the least (BUB-754).
  if (ctx.state.data.blindSolve) {
    const problems = summaryUnreadableProblems(ctx, blindSolveSources(ctx.paperDir).materialization)
    if (problems.length) fail(`摘要里的 unreadable 不合格，交回写该分片的 worker 只改这个数组：\n${problems.join('\n')}`)
    const stop = blindSolveUnreadableStop(ctx, runBlindSolve(ctx), `node scripts/import-pipeline/fast-import.mjs finish ${ctx.paperId}`)
    if (stop) throw new Stop(stop.message, stop.details)
  }
  await step(ctx, 'summaries', () => installSummaries(ctx))
  await step(ctx, 'search-metadata', async () => {
    const authored = path.join(ctx.fast, 'search-metadata-authored.json')
    try {
      if (existsSync(authored)) {
        await run(ctx, 'finalize-search-metadata', cli('review.mjs', 'finalize-search-metadata', ctx.paperId, '--input', authoredWithNotes(ctx, authored)))
      }
      await run(ctx, 'verify-search-metadata', cli('review.mjs', 'verify-search-metadata', ctx.paperId))
      return { ok: true }
    } catch (error) {
      archive(ctx, path.join(ctx.paperDir, 'public-search-metadata-v1.json'))
      console.warn(`${ctx.paperId}: 未采用检索 metadata。${error.message}`)
      return { ok: false, warning: error.message }
    }
  })
  const similar = await embedSimilarVectors(ctx)
  if (similar.skipped) say(`⚠ 相似篇章向量未生成（本机预览不受影响，送生产前须补上）：${similar.skipped}`)
  const phrases = searchPhrases(ctx)
  if (hasListening(ctx) && !await retainFastListening(ctx)) await step(ctx, 'listening-review', () => installListening(ctx))
  if (hasListening(ctx)) await refreshListeningSentences(ctx)
  if (hasListening(ctx)) await connectedSpeech(ctx)
  if (hasListening(ctx)) listeningRecLabels(ctx)
  await step(ctx, 'ocr-correction-report', async () => {
    const reportFile = path.join(ctx.paperDir, 'agent-ocr-correction-report-v2.json')
    const profileId = (ctx.state.data.formatProfileBinding
      ?? readJson(path.join(ctx.paperDir, 'config.json')).formatProfileBinding)?.profileId
    if (['national-legacy', 'zhejiang-legacy'].includes(profileId) && existsSync(reportFile)) {
      // Retain source-authored entries only after the existing exact-bound projection validates them.
      buildLocalReviewProjection(ctx.paperDir, { requireAnalyses: true })
      return { entries: readJson(reportFile).entries.length, retained: true }
    }
    const entries = await run(ctx, 'report-entries', cli('ocr-proofread.mjs', 'report-entries', ctx.paperId))
    archive(ctx, path.join(ctx.paperDir, 'agent-ocr-correction-report-v2.json'))
    await run(ctx, 'finalize-ocr-report', cli('review.mjs', 'finalize-ocr-correction-report', ctx.paperId,
      '--input', path.join(ctx.work, 'ocr-correction-entries.json')))
    return { entries: entries.entries ?? null, skipped: entries.skipped?.length ?? null }
  })
  // Confirmed answer figures require their admitted v3 sidecar before the
  // pagination projection can load the Candidate.
  const stages = {
    'source-references': () => sourceReferences(ctx),
    'pagination-run': () => {
      const projection = buildLocalReviewProjection(ctx.paperDir, { requireAnalyses: true })
      const { candidateDigest } = projection
      productSet(ctx, projection)
      startPagination(ctx, candidateDigest)
      return { candidateDigest }
    },
    'pagination-plan': () => mergePagination(ctx),
    freeze: async () => {
      const frozen = await run(ctx, 'freeze', cli('freeze-products.mjs', '--paper-dir', ctx.paperDir, '--parallel'))
      return Object.fromEntries(frozen.files.map((file) => [path.basename(file.path, '.pdf'), file.pageCount]))
    },
    'pdf-qa': () => pdfContactSheets(ctx),
    ...referenceStages,
  }
  const manifestPath = path.join(ctx.paperDir, PRODUCT_MANIFEST)
  for (const [name, produce] of Object.entries(stages)) {
    // A retry can reach freeze after the listening sidecar was already installed.
    if (name === 'freeze' && (ctx.state.steps.freeze?.finishedAt || ctx.state.steps['pdf-qa']?.finishedAt)
      && hasListening(ctx)
      && existsSync(manifestPath) && readJson(manifestPath).analysisDigest) {
      const projection = buildNck1ProductRefreshProjection(ctx.paperDir, { requireAnalyses: true }, hydratedEvidenceBase(ctx.paperDir))
      if (projection.frozenProducts.manifest.analysisDigest !== analysisPdfDigest(projection)) {
        delete ctx.state.steps.freeze
        delete ctx.state.steps['pdf-qa']
      }
    }
    await step(ctx, name, produce)
  }
  const qa = ctx.state.steps['pdf-qa'].result
  const steps = ctx.state.steps
  await recordingCheck(ctx)
  listeningEdgeCheck(ctx)
  const paperQa = paperQaCheck(ctx)
  say(`\n${paperQa.text}`)
  say('\n待主 Agent 目检 PDF：')
  say(`- ${productSet(ctx).products.length} 份 PDF 缩略总览：${qa.dir}/contact-{${productSet(ctx).products.join(',')}}.png；文字版 ${qa.dir}/<产品>.txt`)
  say(qa.sourceCompare
    ? `- 和原卷并排的页图 ${qa.sourceCompare.files.length} 张：${qa.dir}/source-compare/，逐张看。${SOURCE_COMPARE_ASK}`
      + (qa.sourceCompare.unmatched.length ? `没配上我们的页、只有原卷的：${qa.sourceCompare.unmatched.join('、')}，自己找对应页` : '')
    : '- 没有和原卷并排的页图（原卷不是扫描 PDF，或这一步是旧代码跑的）：自己打开原卷对照')
  say(`- 写作源参考分段：${JSON.stringify(steps['source-references'].result.outline)}`)
  say(`- 拼写审查：${JSON.stringify(steps.spelling.result)}；页数：${JSON.stringify(steps.freeze.result)}`)
  say(`没有阻塞问题再送审：fast-import.mjs submit ${ctx.paperId}（目标 ${target.local ? '本地 Review' : target.origin}）`)
  enqueue(nextFeed, { kind: 'inspect', label: 'PDF 目检', tier: 'strong',
    files: [...productSet(ctx).products.flatMap(product => [`${qa.dir}/contact-${product}.png`, `${qa.dir}/${product}.txt`]),
      ...(paperQa.checked ? [`${qa.dir}/${PAPER_QA_REPORT}`] : []), ...(qa.sourceCompare?.files ?? [])],
    ...(qa.sourceCompare ? { sourceCompare: SOURCE_COMPARE_ASK } : {}),
    paperQa: { open: paperQa.open.length, candidates: paperQa.candidates.length,
      decisions: path.relative(root, path.join(ctx.fast, PAPER_QA_DECISIONS)) },
    pages: steps.freeze.result, spelling: steps.spelling.result, writingOutline: steps['source-references'].result.outline })
  // The phrase worker runs beside the PDF inspection; submit picks its file up before the push.
  for (const worker of phrases.workers ?? []) enqueue(nextFeed, worker)
  const series = paperSeriesIssue(ctx.paperDir)
  if (series) {
    say(`- 特色分类：${series.message}`)
    enqueue(nextFeed, { kind: 'judgement', label: '特色分类（不挡送审）', message: series.message,
      writeTo: 'shared/paper-series/paper-series-v1.json' })
  }
  // Likewise the solver still owed: usually the second pass over the groups the first disputed.
  const solver = ctx.state.data.blindSolve ? blindSolveWorker(runBlindSolve(ctx).need) : null
  if (solver) enqueue(nextFeed, solver)
  // And the readers of the listening explanation (BUB-680), on the draft installed above.
  if (hasListening(ctx)) {
    for (const reviewer of listeningLectureReviewers(ctx, advanceListeningLectureReview(ctx))) enqueue(nextFeed, reviewer)
  }
  setNext(nextFeed, `node scripts/import-pipeline/fast-import.mjs ${target.local ? 'preview-local' : 'submit'} ${ctx.paperId}`)
}

// The record that the transcript was checked against the recording, on the final cuts. paperQaCheck
// and every upload judge that record again; here it is only made.
async function recordingCheck(ctx) {
  if (!hasListening(ctx) || !existsSync(path.join(ctx.paperDir, LISTENING_REVIEW_FILE))) return
  try {
    const { checked, open, reminders } = await refreshRecordingCheck({ paperDir: ctx.paperDir, work: ctx.fast, base: hydratedEvidenceBase(ctx.paperDir), log: say })
    if (checked.length) say(`听力原文对录音：${checked.length} 段，还没写原因 ${open.length} 处，提醒 ${reminders.length} 处`)
    if (open.length) say(openMessage(open, path.relative(root, ctx.fast)))
  } catch (error) { say(`⚠ 听力原文对录音没跑成：${tail(error.message, 3)}`) }
}

// L1–L3 on the final cuts with both engines (minutes); cached by cut/audio/transcript key, so a
// re-run finish with nothing changed costs nothing. paperQaCheck reads the cache only.
function listeningEdgeCheck(ctx) {
  if (!hasListening(ctx) || !existsSync(path.join(ctx.paperDir, 'config.json'))) return
  const subject = listeningEdgeSubject(ctx.paperDir, loadNck1ReviewSource(ctx.paperDir).materialization)
  if (!subject) return
  say(`听力开头结尾核对（${subject.segments.length} 段，两个识别引擎）…`)
  const result = runListeningEdgeCheck(subject, { outDir: path.join(ctx.fast, 'listening-edges'),
    python: path.join(ASR_VENV, 'bin/python') })
  if (result.error) say(`⚠ 听力开头结尾核对没跑成：${result.error}`)
}

// Sources the detector cannot read must not stop finish or submit. S1 still sees
// the breaks that show in the text, not those after a full stop.
function lineWraps(ctx) {
  try { return lineWrapWalkRows(ctx.paperDir) } catch (error) {
    say(`⚠ 源稿断行检测没跑成：${error.message}`)
    return []
  }
}

function unplayableSegments(ctx, materialization) {
  const file = path.join(ctx.paperDir, 'listening-review-v1.json')
  return pendingOwnerListeningGroups({ materialization, listeningReview: existsSync(file) ? readJson(file) : null, paperDir: ctx.paperDir })
}

// Paper QA shared with the online walk-through (lib-paper-qa.mjs). Not cached: it reads the
// current frozen products every time, so it can never report on stale PDFs.
function paperQaCheck(ctx) {
  let report = runPaperQa({ paperDir: ctx.paperDir, products: productSet(ctx).products })
  // Data rules read the effective Candidate source. A workspace without one (fixtures, legacy)
  // has nothing for them to judge; the product rules above still ran.
  let source = null
  const hasSource = ['config.json', 'universal-source-manifest.json'].every(file => existsSync(path.join(ctx.paperDir, file)))
  if (hasSource) source = loadNck1ReviewSource(ctx.paperDir)
  else report = { ...report, dataSkipped: true }
  const listening = source && hasListening(ctx) ? listeningEdgeSubject(ctx.paperDir, source.materialization) : null
  if (source) report = withDataQa(report, projectEffectiveAnswers(source.materialization, source.answerCorrections),
    { sourceReferences: existsSync(path.join(ctx.paperDir, 'source-references-v1.json')) ? readJson(path.join(ctx.paperDir, 'source-references-v1.json')) : null,
      materialized: JSON.parse(Buffer.from(source.sourceInput.materializationBytes).toString()),
      writingGivens: source.writingGivens, paragraphJoins: source.paragraphJoins, lineWraps: hasOcrEvidence(ctx) ? lineWraps(ctx) : [],
      overwritten: hasOcrEvidence(ctx) && hasOcrConfirmation(ctx) ? overwrittenLines(ocrSources(ctx)) : [], listeningSegments: listening?.segments,
      listeningAnalysis: hasListening(ctx) && existsSync(path.join(ctx.paperDir, LISTENING_STAGED_ANALYSIS_FILE_NAME)) ? readJson(path.join(ctx.paperDir, LISTENING_STAGED_ANALYSIS_FILE_NAME)) : null,
      pageMarks: hasOcrEvidence(ctx) && hasOcrConfirmation(ctx) ? repeatedPageTops(ocrSources(ctx).confirmation) : undefined,
      underlines: hasOcrEvidence(ctx) && hasOcrConfirmation(ctx) ? strayUnderlines(source.materialization, ocrSources(ctx).confirmation) : undefined,
      // 77 papers online lack such a line (BUB-787); repairing something else does not wait for it.
      unlined: hasOcrEvidence(ctx) && hasOcrConfirmation(ctx) && !repairsOnlineVersion(ctx) ? missingUnderlines(source.materialization, ocrSources(ctx).confirmation) : undefined })
  // `listening` is null while no clip is usable; the recording check still has to speak then.
  if (source && hasListening(ctx)) {
    report = withListeningChecks(report, { subject: listening, edges: readListeningEdgeResult(path.join(ctx.fast, 'listening-edges')),
      recording: recordingCheckIssues(ctx.paperDir, source.materialization, { base: hydratedEvidenceBase(ctx.paperDir) }),
      // A version already online may lack them for years; repairing something else does not wait for it.
      playback: repairsOnlineVersion(ctx) ? {} : { unplayable: unplayableSegments(ctx, source.materialization), reasons: readDoneDecisions(ctx.fast).noPlayback } })
  }
  // Nothing checked (no real PDF yet) leaves the handoff untouched.
  if (report.products.length || report.issues.length) {
    mkdirSync(path.join(ctx.work, 'handoff/qa'), { recursive: true })
    writePaperQaReport(path.join(ctx.work, 'handoff/qa', PAPER_QA_REPORT), report)
  }
  return { ...summarizePaperQa(report, readPaperQaDecisions(path.join(ctx.fast, PAPER_QA_DECISIONS))), checked: report.products.length > 0 || report.issues.length > 0 }
}

// BUB-625 (Owner 2026-12-23): a new paper goes online once, with its lectures. Before this rule the
// first online version had none and lecture-redo published a second one. Repairs of a version that is
// already online keep their own flow (repair.mjs, lecture-redo.mjs), so they are only told.
export function assertLecturesInstalled(ctx, inspect = lectureSubmitProblems) {
  const receipt = readLectureInstall(ctx.fast)
  const repair = repairsOnlineVersion(ctx) || (!receipt && ctx.state.steps.push?.finishedAt)
  if (repair && !receipt) return
  const { problems, withoutContract } = inspect({ paperDir: ctx.paperDir, fast: ctx.fast })
  if (withoutContract.length) say(`没有解析的题组（不算缺，报告和完工单里都要写明）：\n${withoutContractText(withoutContract)}`)
  if (!problems.length) return
  const message = `讲评不齐，不能送审：\n${lectureProblemText(problems)}`
  if (repair) {
    say(`⚠ ${message}\n这是在改已上线的版本，不拦；发布后用 lecture-redo.mjs 改这些组。`)
    return
  }
  throw new Stop(`${message}\n换回本机绑定，跑 fast-import.mjs lecture ${ctx.paperId}（题面改过的先跑 preview-local）；没变的组沿用旧稿。`)
}

// The Candidate upload. Under the batch submission rule it runs only after PDF QA found nothing
// blocking; `--resolves` carries Owner issues fixed by this revision.
export async function submit(ctx, args) {
  const answerReport = answerComparisonPath(ctx)
  if (existsSync(answerReport) && hasAnswerComparisonFailures(readJson(answerReport))) {
    throw new Stop(`答案核对未通过，见 ${path.relative(root, answerReport)}。对照原页处理后重跑 after-proofread。`)
  }
  const resolves = option(args, '--resolves')
  const removedFiles = option(args, '--removed-files')
  if (args.includes('--rebind-rejected-issue')) {
    if (args.includes('--local-preview')) fail('rebind-rejected-issue 不允许 local-preview')
    await rebindRejectedIssue(ctx, resolves)
  }
  if (ctx.state.data.feedbackFix) {
    const supplied = new Set(String(resolves || '').split(',').map(id => id.trim()).filter(Boolean))
    const expected = ctx.state.data.feedbackFix.issues
    if (supplied.size !== expected.length || expected.some(id => !supplied.has(id))) {
      fail(`feedback-fix 要求 --resolves 恰好覆盖：${expected.join(',')}`)
    }
  }
  const localPreview = args.includes('--local-preview')
  const resume = `node scripts/import-pipeline/fast-import.mjs ${localPreview ? 'preview-local' : 'submit'} ${ctx.paperId}${resolves ? ` --resolves ${resolves}` : ''}${removedFiles ? ` --removed-files ${removedFiles}` : ''}`
  if (ctx.state.data.listeningRedo) assertListeningRedoReady(ctx)
  else {
    assertReferenceProductsReady(ctx)
    assertListeningAnalysisReady(ctx)
    if (hasListening(ctx)) {
      const review = advanceListeningLectureReview(ctx)
      const stop = listeningLectureStop(ctx, review, { resume })
      if (stop) throw new Stop(stop.message, stop.details)
      if (review) say(`听力讲解已复核（${review.findings} 条意见，采纳 ${review.adopted} 条）`)
    }
  }
  // Always re-read before a possibly cached push step; no preview/submit bypass.
  const gate = assertImportSubmissionReady(ctx.paperDir)
  if (!localPreview) assertFiguresFinished(ctx)
  if (gate.pendingOwnerListening?.length) {
    say('\n以下听力段保持非 usable 送审，待 Owner 听：')
    for (const group of gate.pendingOwnerListening) {
      say(`- ${group.segmentId}（题 ${group.questionNumbers.join('、')}）：${group.reason}`)
    }
    say(`生成听核包：node scripts/import-pipeline/listening-owner-review-pack.mjs ${ctx.paperId} --output <仓库外新目录>`)
  }
  if (target.local && !localPreview && ctx.state.steps.push && !ctx.state.steps.push.finishedAt && !reconciledPush(ctx)) {
    fail('SOURCE_REFERENCES_RECONCILIATION_REQUIRED: 未完成的 push 须先只读对账，禁止重放')
  }
  if (localPreview && !target.local) fail('preview-local 只允许已绑定的 loopback Review，禁止访问生产')
  if (!ctx.state.steps['pdf-qa']?.finishedAt) fail('先运行 finish，并在 PDF 目检后再送审')
  if (ctx.state.data.blindSolve) {
    const solved = runBlindSolve(ctx)
    const stop = blindSolveUnreadableStop(ctx, solved, resume) ?? blindSolveStop(solved, { localPreview, resume })
    if (stop) throw new Stop(stop.message, stop.details)
  }
  // Re-run on the current products: a fix made since finish clears its own finding.
  const paperQa = paperQaCheck(ctx)
  if (paperQa.open.length) {
    throw new Stop(`${paperQa.text}\n排版自检有未处理的失败项。能在本卷改的（文字、段落、题号）改后重跑 finish；`
      + `题目数据项（如语法填空答案大写）改生效答案须先得 Owner 批准再写答案更正；`
      + `全站渲染代码问题已单列、不用表态；本卷其余原卷如此或确属渲染的，在 ${path.relative(root, path.join(ctx.fast, PAPER_QA_DECISIONS))} 写 `
      + `{ "decisions": [{ "key", "decision": "source-as-is" | "code-issue", "reason" }] } 后再送审。`)
  }
  if (!localPreview && !target.local) {
    assertLecturesInstalled(ctx)
    const similar = await embedSimilarVectors(ctx)
    if (similar.skipped) say(`⚠ 相似篇章向量补算未成功：${similar.skipped}`)
    assertSimilarVectorsReady(ctx)
    searchPhrases(ctx)
    // Refresh against the sentences being submitted (unchanged segments are reused).
    if (hasListening(ctx)) await connectedSpeech(ctx)
  }
  const pushed = await step(ctx, localPreview ? 'local-preview' : 'push', async () => {
    const result = await run(ctx, localPreview ? 'local-preview' : 'push', cli('review.mjs', 'push', ctx.paperId, ...(!target.local ? ['--submit'] : []), ...(resolves ? ['--resolves', resolves] : []),
      ...(removedFiles ? ['--removed-files', path.resolve(removedFiles)] : [])), { review: true }).catch(error => {
      const apart = error.message.includes(CANNOT_TAKE_APART) && readTakesApart(ctx.fast)
      throw apart ? new Stop(takesApartText(apart), { label: '按题组拆不开', resume }) : error
    })
    return { revisionId: result.revisionId, state: result.state ?? result.status ?? null, target: target.local ? 'local' : target.origin,
      ...(result.bundle && { bundle: result.bundle, reconciled: result.reconciled }),
      ...(localPreview ? { localUploadId: result.localUploadId } : {}) }
  }, !target.local)
  if (!localPreview && ctx.state.data.feedbackFix) {
    delete ctx.state.data.feedbackFix
    save(ctx)
  }
  if (pushed.reconciled) {
    say(`已核对最新送审版本 ${pushed.revisionId}，上传回执已补齐。`)
  }
  // Local preview binds the agent token, not an import_agent session, so the route would refuse it.
  if (!localPreview) await uploadSimilarVectors(ctx)
  if (!localPreview) await uploadSearchPhrases(ctx)
  if (!localPreview && hasListening(ctx)) await uploadConnectedSpeech(ctx)
  if (!localPreview && hasListening(ctx)) await uploadRecLabels(ctx)
  await finishSubmissionHandoff(ctx, pushed, localPreview)
}

export async function finishSubmissionHandoff(ctx, pushed, localPreview, capture = screenTiles) {
  const handoff = path.join(ctx.work, 'handoff')
  const qa = path.join(handoff, 'qa')
  const name = localPreview ? 'local-screen' : 'screen'
  const previous = ctx.state.steps[name]?.result
  const url = URL.parse(previous?.url || '')
  const exact = url?.origin === pushed.target && url?.searchParams.get('reviewRevision') === pushed.revisionId && url.searchParams.get('paperId') === ctx.paperId
    && previous.tiles > 0 && existsSync(qa) && readdirSync(qa).filter(file => /^screen-tile-\d+\.png$/u.test(file)).length === previous.tiles
  const screen = await step(ctx, name, async () => {
    try {
      return await capture(ctx, pushed.revisionId, qa)
    } catch (error) {
      return { skipped: tail(error.message, 3) }
    }
  }, pushed.reconciled && !exact)
  if (pushed.reconciled) {
    const output = path.join(handoff, '校正报告与预处理完成表.md')
    const evidence = path.join(handoff, 'evidence.json')
    if (!existsSync(output) || !existsSync(evidence) || readJson(evidence).screen?.revisionId !== pushed.revisionId) {
      mkdirSync(handoff, { recursive: true })
      const pending = `# ${ctx.paperId}\n\n已送审版本 ${pushed.revisionId}\n\n${screen.tiles ? `Screen 截图 ${screen.tiles} 张：${screen.url}` : `截图待补：${screen.skipped}`}\n\nScreen 和 PDF 待目检。\n`
      if (!existsSync(output) || readFileSync(output, 'utf8') !== pending) {
        archive(ctx, output)
        writeFileSync(output, pending)
      }
    }
  }
  say(`\n${localPreview ? '已建立本机隔离预览' : '已送审'} ${pushed.revisionId}（${pushed.target}）。`)
  say(`- Screen：${screen.tiles ? `${path.relative(root, qa)}/screen-tile-NN.png（共 ${screen.tiles} 张）${screen.url}` : `未自动截图（${screen.skipped}）`}`)
  say(`抽查 Screen 后运行：fast-import.mjs report ${ctx.paperId}${localPreview ? ' --local-only' : ''} --screen "<抽查了什么>" --pdf "<看了什么>"`)
  enqueue(nextFeed, { kind: 'inspect', label: 'Screen 抽查', tier: 'strong', url: screen.url ?? null,
    files: screen.tiles ? Array.from({ length: screen.tiles }, (_, index) =>
      `${path.relative(root, qa)}/screen-tile-${String(index + 1).padStart(2, '0')}.png`) : [], skipped: screen.skipped ?? null })
  setNext(nextFeed, `node scripts/import-pipeline/fast-import.mjs report ${ctx.paperId}${localPreview ? ' --local-only' : ''} --screen "<抽查了什么>" --pdf "<看了什么>"`)
}

// ---------- lecture ----------

// Round 2 already writes the listening analysis, reviewed before the preview (BUB-680); the lecture
// step covers the other groups.
const LECTURE_SKIPPED = new Set([LISTENING_LECTURE_GROUP])

// Kept in the state file so a replaced session writes the paper's lectures the same way. Absent means off.
function recordShortLectures(ctx, args) {
  const asked = askedShortLectures(args)
  const aside = asked === 'off' ? putShortDraftsAside(path.join(ctx.fast, 'lecture')) : null
  if (aside) say(`讲评改回写全稿：已补齐的全稿照用，短稿收到 ${path.relative(root, aside)}，没补齐过的改动只在那里`)
  if (!asked || (asked === 'on') === Boolean(ctx.state.data.shortLectures)) return
  ctx.state.data.shortLectures = asked === 'on'
  save(ctx)
}

// BUB-798: who writes the lectures of this paper. `go` is DeepSeek through the OpenCode Go plan; the checks, the
// independent review and every decision stay where they are. Kept in the state file; absent means claude.
function recordLectureWriter(ctx, args) {
  const writer = askedLectureWriter(args) ?? ctx.state.data.lectureWriter ?? 'claude'
  const short = askedShortLectures(args)
  if (writer !== 'claude' && (short ? short === 'on' : ctx.state.data.shortLectures)) fail('讲评短稿和 DeepSeek 写讲评只能选一个：加 --short-lectures off，或加 --lecture-writer claude')
  if (writer === (ctx.state.data.lectureWriter ?? 'claude')) return
  ctx.state.data.lectureWriter = writer
  save(ctx)
}
const goWrites = ctx => ['go', 'go-check'].includes(ctx.state.data.lectureWriter)
// go-check: one more independent reader than this paper would have.
const lectureReviewers = ctx => lectureReviewerCount(ctx.paperId) + (ctx.state.data.lectureWriter === 'go-check' ? 1 : 0)

const goFile = (work, name) => path.join(work, 'go', name)
const readGo = (work, name, empty) => existsSync(goFile(work, name)) ? readJson(goFile(work, name)) : empty
const goCost = work => existsSync(goFile(work, 'usage.jsonl'))
  ? readFileSync(goFile(work, 'usage.jsonl'), 'utf8').trim().split('\n').reduce((sum, line) => sum + (JSON.parse(line).listCost ?? 0), 0) : 0

// Runs lecture-go.mjs on these groups and returns what became of each.
async function goLectures(ctx, work, mode, tasks) {
  say(`DeepSeek ${mode === 'write' ? '写' : '改'} ${tasks.length} 组讲评：${tasks.map(({ key }) => key).join('、')}${doublePriceNow() ? '（现在是双倍价时段）' : ''}`)
  const before = goCost(work)
  mkdirSync(path.join(work, 'go'), { recursive: true })
  const file = goFile(work, `${mode}-tasks.json`)
  writeJson(file, tasks)
  const { groups } = await run(ctx, `lecture-go-${mode}`, cli('lecture-go.mjs', mode, work, file), { only: goEnvironment() })
  const cost = goCost(work)
  say(`Go 用量：这次 $${(cost - before).toFixed(2)}，本卷共 $${cost.toFixed(2)}（服务标价，双倍价时段已翻倍）`)
  return groups
}

// The writing: groups that could not pass the checks are handed to a worker, and stay with the worker.
async function goWrite(ctx, work, unwritten, resume) {
  const handed = readGo(work, 'handed.json', [])
  const tasks = unwritten.filter(({ key }) => !handed.includes(key)).map(({ key, missed }) => ({ key, missed: missed.length ? missedText(missed) : '' }))
  if (!tasks.length) return
  const groups = await goLectures(ctx, work, 'write', tasks)
  const failed = groups.filter(({ status }) => status === 'rejected')
  if (failed.length) {
    writeJson(goFile(work, 'handed.json'), [...handed, ...failed.map(({ key }) => key)])
    say(`DeepSeek 没写过检查、转给小工写的题组：\n${failed.map(({ key, problem }) => `- ${key}：${problem}`).join('\n')}`)
  }
  const lost = groups.filter(({ status }) => status === 'offline')
  if (lost.length) throw new Stop(`DeepSeek 没连上，${lost.length} 组没写：\n${lost.map(({ key, problem }) => `- ${key}：${problem}`).join('\n')}\n写好的都留着。过一会儿重跑 ${resume}；一直连不上就加 --lecture-writer claude 改回小工写。`, { resume })
}

// What DeepSeek changed in reviewed drafts has to be seen by the Agent, whatever happens in between: the draft as it was
// before the first change of a round is kept, `unseen.json` names the changed groups until their list has been shown,
// and the list is the difference of the two files.
const goBefore = (work, round, key) => goFile(work, `before/${round}/${key}.json`)
function goChanges(work, drafts) {
  return readGo(work, 'unseen.json', []).map(({ round, key }) => {
    const changes = draftChanges(readJson(goBefore(work, round, key)), readJson(drafts.get(key)))
    return `【${key}】\n${changes.length ? changeLines(changes) : '  没有改动'}`
  }).join('\n')
}
const goSeen = work => rmSync(goFile(work, 'unseen.json'), { force: true })

// Adopted findings: DeepSeek changes the drafts, and the Agent confirms each one by writing `changed`. A finding is
// sent once; a new `reason` sends it again. Returns the text for the stop, null when a worker wrote all these groups.
async function goFix(ctx, work, review, drafts, resume) {
  const handed = readGo(work, 'handed.json', [])
  const findings = goWrites(ctx) ? review.findings.filter(({ group }) => !handed.includes(group)) : []
  if (!findings.length) return null
  const round = Number(findings[0].id.split('-')[0])
  const reasons = new Map(readJson(review.file).decisions.map(({ id, reason }) => [id, reason]))
  const fixes = readGo(work, 'fixes.json', {})
  const fresh = Map.groupBy(findings.filter(({ id }) => fixes[id]?.reason !== reasons.get(id)), ({ group }) => group)
  const groups = [...new Set(findings.map(({ group }) => group))]
  const lost = []
  if (fresh.size) {
    for (const key of fresh.keys()) {
      const before = goBefore(work, round, key)
      mkdirSync(path.dirname(before), { recursive: true })
      if (!existsSync(before)) copyFileSync(drafts.get(key), before)
    }
    writeJson(goFile(work, 'unseen.json'), groups.filter(key => existsSync(goBefore(work, round, key))).map(key => ({ round, key })))
    const tasks = [...fresh].map(([key, list]) => ({ key, feedback: `审稿人提了下面这些问题，已经核过、要改：\n${list.map(({ id, question, problem, evidence, suggestion }) =>
      `- 编号 ${id}，第 ${question ?? '?'} 题：${problem}\n  依据：${evidence ?? ''}\n  建议：${suggestion ?? ''}\n  定稿人：${reasons.get(id)}`).join('\n')}` }))
    const done = await goLectures(ctx, work, 'change', tasks)
    for (const { key, status, problem, changes = [], rejected = [] } of done) {
      if (status === 'offline') { lost.push(`- ${key}：${problem}`); continue }
      for (const { id } of fresh.get(key)) {
        const why = rejected.find(({ finding }) => finding === id)?.why
        fixes[id] = { reason: reasons.get(id), note: status === 'rejected' ? `没改成，草稿没动：${problem}` : why ? `DeepSeek 认为不用改：${why}` : changes.some(({ finding }) => finding === id) ? '' : 'DeepSeek 没说这条改了哪里' }
      }
    }
    writeJson(goFile(work, 'fixes.json'), fixes)
  } else writeJson(goFile(work, 'unseen.json'), groups.map(key => ({ round, key })))
  return [goChanges(work, drafts), '要确认的意见：', ...findings.map(finding => `${findingLines([finding])}${fixes[finding.id]?.note ? `（${fixes[finding.id].note}）` : ''}`),
    ...(lost.length ? [`这几组这次没做成，重跑 ${resume} 会接着改；一直连不上就自己改，或加 --lecture-writer claude：`, ...lost] : [])].join('\n')
}

// `short`: { brief, file, check } when the writer hands in a short draft and the program fills in the full one (BUB-784).
export function lecturePrompt(request, draft, missed = [], short = null) {
  return [
    '先读 .agents/worker.md。你为这套卷的一个题组写讲评草稿。',
    short ? `1. 读 ${short.brief}（分几次读完）：题面、权威答案（只能据此讲，不改答案、不另解）、短稿写法和生产写法说明都在里面。严格按它写。列了题图就逐张打开看过再写。`
      : `1. 读请求 ${request}：sourceGroup 是题面材料，authoritativeAnswers 是权威答案（只能据此讲，不改答案、不另解），`
      + 'outputContract 是生产提示词和输出合同。严格按 outputContract 写。pictureFiles 是本组题图的文件，有就逐张打开看过再写。',
    '2. 读 docs/agents/lecture-review-standard.md 的「写稿参考」：讲解推出权威答案，引文是原话，先讲人话再给名字；文风、措辞和详略由你取舍。',
    ...(missed.length ? [`   两位独立做题的人都没选官方答案、核对后官方没错的题，学生也容易错。这些题要讲清为什么不选那个答案：${missedText(missed)}。`] : []),
    ...(short ? [`3. 只把短稿 JSON 写到 ${short.file}（UTF-8，合法 JSON），再跑 ${short.check}。它补齐全稿并跑这一组的讲评检查，报错就照着改短稿再跑，到 ✓ 为止；不用自己写检查脚本，不直接改全稿。别的地方不写文件；不联网，不跑 git。`]
      : [`3. 只把讲评 JSON 写到 ${draft}（UTF-8，合法 JSON）。临时脚本放你自己的 ${draft}.tmp/，别的地方不写文件；不联网，不跑 git。`]),
    '4. 用中文简短回报：覆盖哪些题、自检做了什么、拿不准之处。',
  ].join('\n')
}

const missedText = missed => missed.map(({ number, chosen }) => `第 ${number} 题（他们选了 ${chosen.join('、')}）`).join('；')

// Questions of a blind-solve result (BUB-624) by group; null when the paper has none.
const byGroup = questions => questions && Map.groupBy(questions, ({ groupId }) => groupId)

// Groups whose question waits for the Owner's answer decision: a lecture written on an answer that
// may change would have to be written twice.
export const groupsWaitingOwner = document => byGroup(document && document.questions.filter(({ status }) => status === 'waiting_owner'))

// Questions both solvers got wrong although the official answer holds: the lecture has to say why
// their choice fails.
export const groupsSolversMissed = document => byGroup(document && document.commonMistakes)

// Each run does the next missing piece: prepare the requests and queue the writers, merge the drafts,
// queue the independent review, settle its findings, queue the analysis PDF check, upload to the local
// Review, then install the result into the paper directory for the one production submit (BUB-625).
async function lecture(ctx, args = []) {
  recordLectureWriter(ctx, args)
  recordShortLectures(ctx, args)
  if (!target.local) fail('讲评在本机写好、复核、装回之后才送生产（BUB-625）。先换回本机绑定再跑 lecture；已上线的卷改讲评用 lecture-redo.mjs')
  const candidate = ctx.state.steps['local-preview']?.result?.revisionId
  if (!ctx.state.steps['local-preview']?.finishedAt || !candidate) fail('先完成 preview-local 再写讲评')
  const work = path.join(ctx.fast, 'lecture')
  const rel = file => path.relative(root, file)
  const resume = `node scripts/import-pipeline/fast-import.mjs lecture ${ctx.paperId}`
  const requests = path.join(work, 'requests')
  // A redo after the lectures were prepared seals a new Candidate: prepare again on it and keep the
  // drafts of the groups that did not change.
  const prepared = existsSync(requests) && readdirSync(requests).find(file => file.endsWith('.request.json'))
  const base = prepared ? readJson(path.join(requests, prepared)).baseRevisionId : null
  if (existsSync(work) && base !== candidate) {
    const previous = `${work}-${base ?? 'partial'}-${Date.now()}`
    renameSync(work, previous)
    for (const name of ['lecture-prepare', 'lecture-push']) delete ctx.state.steps[name]
    delete ctx.state.data.lectureRevision
    delete ctx.state.data.lectureInspected
    if (base) ctx.state.data.lecturePrevious = previous
    save(ctx)
    say(`讲评基线 ${base ?? '未完成'} 不是当前 Candidate ${candidate}，旧讲评目录已归档，重新准备。`)
  }
  if (!existsSync(path.join(requests, 'INDEX.md'))) {
    mkdirSync(work, { recursive: true })
    await step(ctx, 'lecture-prepare', async () => {
      await run(ctx, 'lecture-prepare', cli('lecture-redo.mjs', 'prepare', '--paper', ctx.paperId, '--work', work), { review: true })
      return { work: rel(work) }
    }, true)
    const fresh = readdirSync(requests).find(file => file.endsWith('.request.json'))
    const sealed = fresh ? readJson(path.join(requests, fresh)).baseRevisionId : null
    if (sealed !== candidate) fail(`Review 的最新 Candidate ${sealed} 不是本次 preview-local ${candidate}；先核对 Review 再写讲评`)
  }
  if (ctx.state.data.lecturePrevious) {
    const carried = carryLectureDrafts({ previous: ctx.state.data.lecturePrevious, work })
    carryGoState({ previous: ctx.state.data.lecturePrevious, work, carried })
    delete ctx.state.data.lecturePrevious
    save(ctx)
    say(`题面和答案没变、沿用旧讲评的题组：${carried.join('、') || '无'}`)
  }
  // The Owner's or the Agent's latest decision counts, not the one of the last preview. Judged beside
  // the paper directory: the local report has sealed signals/blind-solve.json, and `reopen` checks it.
  let solved = null
  if (ctx.state.data.blindSolve) {
    const judged = runBlindSolve(ctx, { resultFile: path.join(ctx.fast, 'blind-solve/lecture.json') })
    const stop = blindSolveUnreadableStop(ctx, judged, resume) ?? blindSolveStop(judged, { resume, localPreview: true })
    if (stop) throw new Stop(stop.message, stop.details)
    solved = judged.document
  }
  const waitingOwner = groupsWaitingOwner(solved)
  const solversMissed = groupsSolversMissed(solved)
  if (!waitingOwner) say('⚠ 没有独立做题记录（signals/blind-solve.json），答案没有经过独立核对')
  const groups = readdirSync(requests).filter(file => file.endsWith('.request.json')).sort()
    .map(file => ({ key: file.slice(0, -'.request.json'.length), request: path.join(requests, file) }))
    .filter(({ key }) => !LECTURE_SKIPPED.has(key))
    .map(group => {
      const { draftPath: draft, sourceGroup } = readJson(group.request)
      return { ...group, draft, missed: solversMissed?.get(sourceGroup.material.group?.groupId) ?? [], held: waitingOwner?.get(sourceGroup.material.group?.groupId) ?? [] }
    })
  const behind = groups.map(({ key }) => refreshDraft(work, key)).filter(Boolean)
  if (behind.length) throw new Stop(`讲评短稿补不成全稿。交回写该组的 worker 改短稿，再运行 ${resume}\n${behind.join('\n')}`, { resume })
  const source = ({ key, draft }) => rel(lectureSource(work, key, draft))
  const unwritten = () => groups.filter(({ draft, held }) => !held.length && !existsSync(draft))
  if (goWrites(ctx)) await goWrite(ctx, work, unwritten(), resume)
  const missing = unwritten()
  if (missing.length) {
    say(`讲评：${missing.length} 个题组待写（tier strong）。草稿全部写好后运行：${resume}`)
    for (const { key, request, draft, missed } of missing) {
      const written = ctx.state.data.shortLectures ? writeShortBrief(work, key) : null
      const short = written && { brief: rel(written.brief), file: rel(written.short), check: `PATH="${path.dirname(process.execPath)}:$PATH" node scripts/import-pipeline/lecture-short.mjs check ${rel(work)} ${key}` }
      enqueue(nextFeed, { kind: 'lecture', label: `讲评 ${key}`, tier: 'strong', outputs: [rel(draft)],
        prompt: lecturePrompt(rel(request), rel(draft), missed, short) })
    }
    setNext(nextFeed, resume)
    return
  }
  const held = groups.filter(entry => entry.held.length)
  if (held.length) {
    throw new Stop(`等 Owner 定答案，本卷停在这里，同批其他卷照常走：\n${held.map(({ key, held: questions }) =>
      `- ${ctx.paperId} ${key} 第 ${questions.map(({ number }) => number).join('、')} 题`).join('\n')}\nOwner 定了以后重跑 ${resume}，只写这几组。`,
    { resume, waitingOwner: held.map(({ key, held: questions }) => ({ paperId: ctx.paperId, group: key, questions: questions.map(({ number }) => number) })) })
  }
  const ready = path.join(work, 'ready')
  const qa = path.join(work, 'qa')
  const pdf = path.join(ready, 'bundle/products/analysis.pdf')
  const mergedDrafts = path.join(ready, 'draft-digests.json')
  const drafts = Object.fromEntries(groups.map(({ key, draft }) => [key, sha256(readFileSync(draft))]))
  if (!existsSync(mergedDrafts) || digestJson(readJson(mergedDrafts)) !== digestJson(drafts)) {
    const wide = groups.map(group => ({ group, marks: wideMarks(readJson(group.request), readJson(group.draft)) })).filter(({ marks }) => marks.length)
    if (wide.length) {
      throw new Stop(`讲评标注把整段都划进去了，学生看不出依据是哪一句。改草稿里这几处的 quote（起止位置跟着改），再运行 ${resume}\n${wide.map(({ group, marks }) =>
        `【${group.key}】\n${marks.map(({ text }) => `- ${text}`).join('\n')}`).join('\n')}`, { resume, drafts: wide.map(({ group }) => source(group)) })
    }
    const stray = strayGroups(groups)
    if (stray.length) {
      throw new Stop(`原文里标的词和解析引用的对不上。改草稿里这几处，再运行 ${resume}\n${stray.map(({ group, marks }) =>
        `【${group.key}】\n${marks.map(({ text }) => `- ${text}`).join('\n')}`).join('\n')}`, { resume, drafts: stray.map(({ group }) => source(group)) })
    }
    for (const directory of [ready, qa]) if (existsSync(directory)) renameSync(directory, `${directory}-${Date.now()}`)
    try {
      await run(ctx, 'lecture-merge', cli('lecture-redo.mjs', 'merge', '--work', work, '--only', groups.map(({ key }) => key).join(',')), { review: true })
    } catch (error) {
      if (error.exitCode !== LECTURE_DRAFT_REJECTED_EXIT) throw error
      throw new Stop(`讲评合稿校验未过。把报错交回写该组的 worker 改草稿（只改 drafts 里它那一份），再运行 ${resume}\n${error.message}`,
        { resume, log: logFromMessage(error.message), drafts: groups.map(source) })
    }
    // The submit check asks the same, but by then the lectures are reviewed and installed.
    const wording = mergedLectureProblems(work)
    if (wording.length) {
      throw new Stop(`讲评和卷面对不上。交回写该组的 worker 改草稿（只改 drafts 里它那一份），再运行 ${resume}\n${lectureProblemText(wording)}`,
        { resume, drafts: groups.filter(({ key }) => wording.some(problem => problem.key === key)).map(source) })
    }
    mkdirSync(qa, { recursive: true })
    contactSheet(pdf, path.join(qa, 'contact-analysis.png'), path.join(qa, 'analysis.txt'))
    writeJson(mergedDrafts, drafts)
  }
  const text = path.join(qa, 'analysis.txt')
  const reviewDir = path.join(work, 'review')
  const draftOf = new Map(groups.map(({ key, draft }) => [key, draft]))
  if (readGo(work, 'unseen.json', []).length) {
    const unseen = goChanges(work, draftOf)
    goSeen(work)
    throw new Stop(`上次中途停了，DeepSeek 已经改过的地方还没看过，先逐处对着原文看，再运行 ${resume}：\n${unseen}`, { resume, writeTo: rel(path.join(reviewDir, 'decisions.json')), drafts: groups.map(source) })
  }
  const review = advanceLectureReview({ directory: reviewDir, reviewers: lectureReviewers(ctx), drafts })
  if (review.action === 'review') {
    say(`讲评已合稿，派 ${review.reviewers.length} 位只读复核（互不看结果）。复核文件写好后运行：${resume}`)
    const selected = groups.filter(({ key }) => review.groups.includes(key)).map(({ key, request, draft, missed }) => ({ key,
      sheet: rel(writeLectureReviewSheet({ directory: reviewDir, round: review.round, key, request, draft, paperId: ctx.paperId })), missed: missed.length ? missedText(missed) : null }))
    for (const reviewer of review.reviewers) {
      const output = rel(reviewerFile(reviewDir, review.round, reviewer))
      enqueue(nextFeed, { kind: 'lecture-review', label: `讲评复核 ${review.round}-${reviewer}`, tier: 'strong', outputs: [output],
        prompt: lectureReviewPrompt({ groups: selected, output, pdfText: rel(text) }) })
    }
    setNext(nextFeed, resume)
    return
  }
  const listed = Array.isArray(review.findings) ? findingLines(review.findings) : ''
  if (review.action === 'decide') {
    throw new Stop(`复核意见要逐条定采纳或不采纳，都写理由：\n${listed}`, { resume, writeTo: rel(review.file),
      format: FINDING_DECISION_FORMAT })
  }
  const fixed = review.action === 'fix' ? await goFix(ctx, work, review, draftOf, resume) : null
  if (fixed) {
    goSeen(work)
    throw new Stop(`DeepSeek 按采纳的意见改过了，下面是这一轮改前改后的全部不同，逐处对着原文看：\n${fixed}\n改对的，在 ${rel(review.file)} 该条的 changed 写明改了哪句、改成什么；没改对的，把该条的 reason 写得更清楚再重跑，只重改那一条，也可以自己改草稿。没有改动的意见要自己改，或改成不采纳。`,
      { resume, writeTo: rel(review.file), drafts: groups.map(source) })
  }
  if (review.action === 'fix') throw new Stop(`采纳的意见还没改进草稿，或没在 ${rel(review.file)} 该条的 changed 写明改了哪句、改成什么：\n${listed}`, { resume, writeTo: rel(review.file), drafts: groups.map(source) })
  const { bundleDigest } = readJson(path.join(ready, 'merge-receipt.json'))
  if (ctx.state.data.lectureInspected !== bundleDigest) {
    ctx.state.data.lectureInspected = bundleDigest
    save(ctx)
    say(`讲评已复核（${review.findings} 条意见，采纳 ${review.adopted} 条）：${rel(pdf)}。目检解析 PDF 后运行：${resume}`)
    enqueue(nextFeed, { kind: 'inspect', label: '解析 PDF 目检', tier: 'strong',
      files: [rel(pdf), rel(path.join(qa, 'contact-analysis.png')), rel(text)] })
    setNext(nextFeed, resume)
    return
  }
  const pushed = await step(ctx, 'lecture-push', async () => {
    const result = await run(ctx, 'lecture-push', cli('lecture-redo.mjs', 'push', '--work', work), { review: true })
    return { revisionId: result.revisionId, bundleDigest }
  })
  if (pushed.bundleDigest !== bundleDigest) say('⚠ 讲评在传本机 Review 之后又改过；本机预览还是旧讲评，装回和送审用的是新讲评')
  const screen = URL.parse(ctx.state.steps['local-screen']?.result?.url || '')
  screen?.searchParams.set('reviewRevision', pushed.revisionId)
  const installed = installLectures({ paperDir: ctx.paperDir, fast: ctx.fast, work })
  ctx.state.data.lectureRevision = pushed.revisionId
  save(ctx)
  say(JSON.stringify({ ok: true, lectureRevision: pushed.revisionId, screen: screen?.href ?? null,
    analysisPdf: rel(path.join(ctx.paperDir, 'products/analysis.pdf')), installed: installed.groups.map(({ key }) => key),
    review: { reviewers: lectureReviewers(ctx), findings: review.findings, adopted: review.adopted } }, null, 2))
  if (installed.withoutContract.length) say(`没有解析的题组：\n${withoutContractText(installed.withoutContract)}`)
  say(`讲评已装回本卷。Owner 授权送生产后：绑定生产，运行 fast-import.mjs submit ${ctx.paperId}，线上只出这一版。`)
  // The cards read the finished lecture. They never hold up the submission (BUB-694); when the paper
  // online cannot be read, `cards` is the one to say so.
  if (existsSync(cardsPath(ctx)) && await cardsStillFit(ctx).catch(() => false)) paperDone = true
  else {
    say(`接着写阅读小卡：${cardsCommand(ctx)}。没写完也可以先送审和软发布，完工单会算缺。`)
    setNext(nextFeed, cardsCommand(ctx))
  }
}

// ---------- reading cards (BUB-694) ----------

const cardsPath = ctx => path.join(ctx.fast, IMPORT_CARDS_FILE)
const cardsCommand = ctx => `node scripts/import-pipeline/fast-import.mjs cards ${ctx.paperId}`

// What the cards are written on and checked against. Once published that is the paper online: a repair
// changes the words there and leaves the files here as they were.
async function readingCardGroups(ctx) {
  const local = () => {
    const { consumption, paperAsset } = buildLocalReviewProjection(ctx.paperDir, { requireAnalyses: true })
    return { consumption, answerKey: paperAsset.answerKey }
  }
  const { consumption, answerKey } = ctx.state.steps['soft-publish']?.finishedAt ? await readOnlinePassages(ctx.paperId, await boundSession()) : local()
  const source = buildSelectionSourceFromConsumption(consumption)
  return { source, groups: cardGroups({ source, consumption, answerKey }) }
}

// The finished file still belongs to these passages and answers.
async function cardsStillFit(ctx) {
  const { groups } = readJson(cardsPath(ctx))
  return (await readingCardGroups(ctx)).groups.every(({ groupId, digest }) => groups[groupId] === digest)
}

// The entries every paper shares. Only their absence is tolerated: a card then writes its own.
async function sharedCardConcepts(ctx) {
  const kept = path.join(ctx.fast, 'reading-cards/concepts.json')
  try {
    const { status, body } = await (await boundSession())('/api/reading-cards/papers')
    if (status !== 200) throw new Error(`HTTP ${status}`)
    writeJson(kept, body.concepts)
  } catch (error) { say(`⚠ 没读到全站共用的小卡条目，这份卷都写新的：${tail(error.message, 1)}`) }
  return existsSync(kept) ? readJson(kept) : {}
}

// Each run does the next missing piece: queue the writer, queue the checker, settle what it found,
// write the final file. Everything is worked out from the files, so a rerun dispatches nothing twice.
async function cards(ctx) {
  if (!readLectureInstall(ctx.fast)) fail('先把讲评写好装回（lecture），再写阅读小卡')
  const rel = file => path.relative(root, file)
  const resume = cardsCommand(ctx)
  const dir = path.join(ctx.fast, 'reading-cards')
  const { source, groups } = await readingCardGroups(ctx)
  const step = advanceCards({ dir, paperId: ctx.paperId, groups, source, concepts: groups.length ? await sharedCardConcepts(ctx) : {} })
  if (step.action === 'write' || step.action === 'check') {
    const writing = step.action === 'write'
    say(writing ? `阅读小卡：${step.groups.length} 篇待写（${step.groups.join('、')}）。写好后运行：${resume}` : `阅读小卡 ${step.cards} 张待核对。核对好后运行：${resume}`)
    enqueue(nextFeed, { kind: writing ? 'reading-cards' : 'reading-cards-check', label: writing ? '写阅读小卡' : '核对阅读小卡',
      tier: WORKER_TIERS[writing ? 'reading-cards' : 'reading-cards-check'], outputs: [rel(path.join(step.directory, writing ? 'draft.json' : 'check.json'))],
      prompt: writing ? writeCardsPrompt({ directory: rel(step.directory), lecture: rel(path.join(ctx.fast, 'lecture/drafts')) })
        : checkCardsPrompt({ directory: rel(step.directory), today: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }) }) })
    setNext(nextFeed, resume)
    return
  }
  if (step.action === 'fix-draft' || step.action === 'fix-check') {
    throw new Stop(`${step.action === 'fix-draft' ? '小卡草稿' : '小卡核对结果'}没过自查，交回写它的小工改 ${rel(step.directory)}，再运行 ${resume}\n${problemLines(step.problems)}`, { resume })
  }
  if (step.action === 'decide') {
    throw new Stop(`小卡核对出来的问题要逐条定，都写理由；改过的字段写进 card，脚本会重新自查：\n${openLines(step.open)}`,
      { resume, writeTo: rel(step.file), format: DECISION_FORMAT })
  }
  const { counts, waitingOwner, sharedNotes, body } = step.document
  writeJson(cardsPath(ctx), step.document)
  say(`阅读小卡写好：${body.cards.length} 张（写了 ${counts.written} 张，核对改 ${counts.fixed} 张、删 ${counts.dropped} 张）：${rel(cardsPath(ctx))}`)
  if (waitingOwner.length) say(`等 Owner 审的 ${waitingOwner.length} 张先不放，每批攒成一次给他审。他定了以后在 ${rel(path.join(dir, 'decisions.json'))} 该条写 owner（yes 或 no）、ownerRef（他那条消息的编号）和 ownerOf（照抄 of），再运行 ${resume}：\n${problemLines(waitingOwner.map(({ id, of, anchor, title, ruleNo, ruleWhy, suggestDrop }) => `${id}（of ${of}）「${anchor}」${title}：可能违反第 ${ruleNo} 条，${ruleWhy}${suggestDrop ? `；建议删：${suggestDrop}（写 yes 会放出现在这几句，要改先写进 card）` : ''}`))}`)
  if (sharedNotes.length) say(`要改全站共用条目的，交小卡指导线程定：\n${problemLines(sharedNotes.map(({ id, conceptId, note }) => `${conceptId ?? id}：${note}`))}`)
  if (ctx.state.steps['soft-publish']?.finishedAt) await uploadReadingCards(ctx)
  paperDone = true
}

// After the soft publish, so that the read-back sees the version the cards are on. Warn only.
async function uploadReadingCards(ctx) {
  if (!existsSync(cardsPath(ctx))) {
    say(`⚠ 这份卷还没有阅读小卡（不影响软发布，完工单算缺）：${cardsCommand(ctx)}`)
    return
  }
  const { body } = readJson(cardsPath(ctx))
  if (target.local) { say('⚠ 现在绑的是本机 Review，阅读小卡没有上传'); return }
  const file = path.join(ctx.fast, 'reading-cards-upload.json')
  try {
    if (!await cardsStillFit(ctx)) throw new Error(`写好以后题面或答案变过，变过的篇要重写：${cardsCommand(ctx)}`)
    writeJson(file, body)
    const result = await run(ctx, 'reading-cards-upload', cli('review.mjs', 'push-reading-cards', ctx.paperId, '--file', file), { review: true })
    ctx.state.data.readingCardsUpload = { ok: true, cards: result.cards, at: new Date().toISOString() }
    say(`阅读小卡已上传并逐张读回：${result.cards} 张${result.conceptsChanged ? `；改了 ${result.conceptsChanged} 条解释，别的卷引用了的也会跟着变` : ''}`)
  } catch (error) {
    ctx.state.data.readingCardsUpload = { ok: false, warning: tail(error.message, 3), at: new Date().toISOString() }
    say(`⚠ 阅读小卡没上传成（不影响软发布）：${tail(error.message, 3)}`)
  }
  save(ctx)
}

// ---------- report ----------

function fileEntry(evidenceDir, file) {
  return { path: path.relative(evidenceDir, file), sha256: sha256(readFileSync(file)) }
}

async function report(ctx, args) {
  const screenNote = option(args, '--screen')
  const pdfNote = option(args, '--pdf')
  if (!screenNote || !pdfNote) fail('report 需要 --screen 与 --pdf 说明主 Agent 实际看了什么')
  const steps = ctx.state.steps
  const localOnly = args.includes('--local-only')
  if (localOnly && !target.local) fail('本地报告只允许 loopback Review')
  const pushed = steps[localOnly ? 'local-preview' : 'push']?.result
  const screen = steps[localOnly ? 'local-screen' : 'screen']?.result
  if (!pushed?.revisionId || !screen?.url || !screen.tiles) fail('缺少本次精确 revision 的实际 Screen 截图')
  const handoff = path.join(ctx.work, 'handoff')
  const evidencePath = path.join(handoff, 'evidence.json')
  const now = new Date().toISOString().replace(/\.\d{3}Z$/u, 'Z')
  const paper = (name) => path.join(pushed.bundle || ctx.paperDir, name)
  const selection = productSet(ctx, buildLocalReviewProjection(ctx.paperDir, { requireAnalyses: true }))
  const selectedProducts = selection.products
  const products = selectedProducts.map((product) => paper(`products/${product}.pdf`))
  const qa = (name) => path.join(handoff, 'qa', name)
  const edits = existsSync(path.join(ctx.work, 'materialization-edits.json'))
    ? readJson(path.join(ctx.work, 'materialization-edits.json')).edits : []
  const compile = steps.compile.result
  const listening = steps['listening-review']?.result
  const screenFiles = readdirSync(path.join(handoff, 'qa')).filter((name) => name.startsWith('screen-tile-')).sort().map(qa)
  const check = (detail, files) => ({ status: 'pass', checkedAt: now, detail, files: files.filter(existsSync).map((file) => fileEntry(handoff, file)) })
  const evidence = {
    schemaVersion: selection.hasListening ? 'preprocessing-handoff-evidence-v4' : 'preprocessing-handoff-evidence-v5',
    paperId: ctx.paperId,
    sourceDigest: steps.verify.result.sourceDigest,
    candidateDigest: steps.verify.result.candidateDigest,
    pdfs: selectedProducts.map((edition, index) => ({ edition, ...fileEntry(handoff, products[index]) })),
    screen: { url: screen.url, revisionId: pushed.revisionId },
    checks: {
      ocr: check(`扫描源共 ${readJson(path.join(ctx.work, 'trace.json')).pages.length} 页，Tesseract OCR 后由导题 Agent 对照原图逐行校对（${compile.items} 条，${compile.textCorrections} 处文字修正，${compile.uncertain} 处存疑）；${localOnly ? '本机隔离' : ''}服务器 proofread/pull 收据已绑定（${pushed.bundle ? readJson(paper('agent-ocr-correction-report-v2.json')).ocrRevisionId : steps['ocr-review'].result.revisionId}）。可精确定位的识别修正写入更正报告。`,
        [path.join(ctx.work, 'proofread-input.json'), paper('agent-ocr-correction-report-v2.json')]),
      sourceExtraction: check(`Materialization 由服务器 producer 从确认文本生成；Agent 编辑 ${edits.length} 处，逐条记录在编辑日志。写作源参考按答案卷行几何重建段落。`,
        [path.join(ctx.work, 'materialization-edits.json'), paper('source-references-v1.json')]),
      answerTranscription: check(`校对 worker 对照答案页原图逐题抄录，与答案键比对 ${steps['answer-check'].result.compared}/${steps['answer-check'].result.compared} 一致。${blindSolveSummary(ctx)}`,
        [qa('answer-key-comparison.json'), paper('signals/ai-answer-check.json'), paper('signals/blind-solve.json')]),
      ...(listening ? { listeningPlayback: check(`${PRIMARY_ASR === 'apple' ? 'Apple SpeechAnalyzer' : 'Parakeet TDT v2'} 主转写，失败组 Whisper large-v3-turbo 单次复核；按 ${listening.ruleVersion} 判定，${listeningVerdict(listening, readJson(paper('listening-review-v1.json')))}，保留 ${listening.evidence} 份证据。仅为 ASR 与源文比对的教师导航结论，不是直接听审、逐字或全录音认证。`,
        [paper('listening-review-v1.json')]) } : !selection.hasListening ? {
        listeningPlayback: { status: 'not_applicable', detail: '来源明确声明原卷设计无听力，Canonical 听力题组为零，不执行音频与 ASR 步骤。' },
      } : {}),
      screenVisual: check(screenNote, screenFiles),
      pdfContent: check(`${selectedProducts.length} 份冻结 PDF：${selectedProducts.map((product) => `${product} ${steps.freeze.result[product]} 页`).join('、')}。${pdfNote}`,
        [...products, qa('contact-answerOnly.png')]),
      pdfVisual: check(`${selectedProducts.length} 份 PDF 全部页面低分辨率缩略总览。${pdfNote}`,
        [...products, ...selectedProducts.map((product) => qa(`contact-${product}.png`))]),
    },
  }
  archive(ctx, evidencePath)
  writeJson(evidencePath, evidence)
  const output = path.join(handoff, '校正报告与预处理完成表.md')
  archive(ctx, output)
  await run(ctx, 'preprocessing-report', cli('review.mjs', 'preprocessing-report', ctx.paperId,
    '--evidence', evidencePath, '--output', output, ...(pushed.bundle ? ['--frozen-bundle', pushed.bundle] : [])), { review: true })
  const sentenceDetail = steps['listening-sentences']?.result?.detail
  if (sentenceDetail) appendFileSync(output, `\n- 听力跟读 · ${sentenceDetail}\n`)
  const withoutLecture = readLectureInstall(ctx.fast)?.withoutContract ?? []
  if (withoutLecture.length) appendFileSync(output, `\n## 没有解析的题组\n\n${withoutContractText(withoutLecture)}\n`)
  if (localOnly) {
    ctx.state.data.status = 'local_ready'
    ctx.state.data.localReport = path.relative(root, output)
    save(ctx)
  }
  const total = Object.values(steps).reduce((sum, entry) => sum + (entry.seconds || 0), 0)
  say(JSON.stringify({ ok: true, evidence: path.relative(root, evidencePath), report: path.relative(root, output),
    revisionId: pushed.revisionId, status: localOnly ? 'local_ready' : 'reported', machineSeconds: Math.round(total) }, null, 2))
  if (!localOnly) {
    ctx.state.data.reportedRevisionId = pushed.revisionId
    save(ctx)
    say(`软发布（只对 Owner 可见）：fast-import.mjs soft-publish ${ctx.paperId}`)
    setNext(nextFeed, `node scripts/import-pipeline/fast-import.mjs soft-publish ${ctx.paperId}`)
    return
  }
  say(`讲评：运行 fast-import.mjs lecture ${ctx.paperId}（送生产前必须写好、复核并装回）`)
  setNext(nextFeed, `node scripts/import-pipeline/fast-import.mjs lecture ${ctx.paperId}`)
}

// BUB-532: put the step record and its revision back exactly as they were before the call.
export function restoreSoftPublishAfterMemoryBusy(state, started, previousRevisionId) {
  if (started) state.steps['soft-publish'] = started
  else delete state.steps['soft-publish']
  if (previousRevisionId === undefined) delete state.data.softPublishRevisionId
  else state.data.softPublishRevisionId = previousRevisionId
}

function reportUnfinishedVectors(ctx) {
  const unfinished = unfinishedVectorFill(ctx.state.data.similarVectorsFill)
  if (unfinished.length) say(`⚠ 未完成：相似篇章向量待补（${ctx.state.data.similarVectorsFill.status}），运行：${unfinished.join(' 和 ')}`)
}

// Spec docs/cuts/agent-soft-publish S6 (Owner 2026-12-07): after the production report,
// the import account publishes the submitted Candidate to staff only. Public stays
// with the Owner. A result other than published is reported once and never replayed.
async function softPublish(ctx) {
  if (target.local) fail('软发布只对生产送审的版本；本机预览没有这一步')
  const pushed = ctx.state.steps.push?.result
  if (!ctx.state.steps.push?.finishedAt || !pushed?.revisionId) fail('先 submit 送审')
  if (ctx.state.data.reportedRevisionId !== pushed.revisionId) {
    fail('先对这次送审的版本运行 report，写明抽查了 Screen 和 PDF，再软发布')
  }
  const started = ctx.state.steps['soft-publish']
  if (started && !started.finishedAt && ctx.state.data.softPublishRevisionId === pushed.revisionId) {
    fail(`上次软发布 ${pushed.revisionId} 没有完成，不重发。日志 ${path.relative(root, path.join(ctx.logs, 'soft-publish.log'))}；`
      + '把 operationId 报给 Owner，等发布服务对账')
  }
  try { requireSimilarDependency() } catch (error) { fail(error.message) } // before the step is recorded
  const previousSoftPublishRevisionId = ctx.state.data.softPublishRevisionId
  ctx.state.data.softPublishRevisionId = pushed.revisionId
  save(ctx)
  // A later submit makes a new revision; its soft publication is a new step.
  const previous = started?.result
  let result
  try {
    result = await step(ctx, 'soft-publish', () => run(ctx, 'soft-publish',
      cli('review.mjs', 'soft-publish', ctx.paperId, '--revision', pushed.revisionId, '--fill-by-caller'), { review: true }),
    Boolean(previous) && previous.revisionId !== pushed.revisionId)
  } catch (error) {
    // BUB-532: a MEMORY_BUSY refusal admitted nothing, so the unfinished step must not block a rerun.
    if (error?.exitCode !== SOFT_PUBLISH_MEMORY_BUSY_EXIT) throw error
    restoreSoftPublishAfterMemoryBusy(ctx.state, started, previousSoftPublishRevisionId)
    save(ctx)
    fail(`服务器内存紧张，这次没有软发布 ${pushed.revisionId}（服务器没有开始发布）。过几分钟重跑：`
      + `node scripts/import-pipeline/fast-import.mjs soft-publish ${ctx.paperId}`)
  }
  say(result.status === 'owner_promotes' ? `${result.reason}。`
    : `已软发布 ${pushed.revisionId}（仅 Owner 可见，${result.versionName ?? '版本待对账'}）。公开发布由 Owner 在卷详情页转正。`)
  if (result.status === 'owner_promotes') {
    ctx.state.data.similarVectorsFill = { ...vectorFillAfterOwnerPublish(ctx.paperId), at: new Date().toISOString() }
    save(ctx)
    reportUnfinishedVectors(ctx)
    paperDone = true
    return
  }
  ctx.state.data.similarVectorsFill = { ...vectorFillStarted(ctx.paperId), at: new Date().toISOString() }
  save(ctx)
  await uploadListeningOpus(ctx)
  await uploadReadingCards(ctx)
  // BUB-384: the step above is recorded; now fill this paper's pending vectors (warn only).
  ctx.state.data.similarVectorsFill = { ...fillSimilarVectorsAfterPublish(ctx.paperId, { env: reviewEnv, warn: say }), at: new Date().toISOString() }
  save(ctx)
  reportUnfinishedVectors(ctx)
  await buildPdfUpgradePack(ctx, pushed.revisionId)
  say(`走查（线上只读）：fast-import.mjs walk ${ctx.paperId}`)
  setNext(nextFeed, `node scripts/import-pipeline/fast-import.mjs walk ${ctx.paperId}`)
}

// Whether this flow may build the three new PDFs by itself: only with EQB_AUTO_PDF_PACK=1. The memory check
// passed on 2026-12-28 (BUB-553); the default stays off until the first 5 papers built this way have been
// watched. Only the first version ever online, even when on: a repaired version's pack starts active, which
// would put back a pack the PDF thread had held; that thread builds those.
export function autoPdfPack(state, revisionId, env = process.env) {
  return env.EQB_AUTO_PDF_PACK === '1' && Boolean(revisionId) && state.data.softPublishRevisionId === revisionId
    && state.steps['soft-publish']?.result?.versionName === 'v1'
}

// Checks the pack online for this version and takes it down when the check fails or does not run.
const packCheckOf = (ctx, revisionId, get) => {
  const dir = path.join(ctx.fast, 'pack-check')
  rmSync(dir, { recursive: true, force: true })
  return { dir,
    check: async () => {
      const read = get ?? await boundSession()
      return checkOnlinePack({ paperId: ctx.paperId, revisionId, listening: hasListening(ctx), dir, getFile: read.file, getJson: jsonFrom(read) })
    },
    disable: () => run(ctx, 'pdf-upgrade-pack-disable', cli('pdf-upgrade-pack.mjs', ctx.paperId, '--disable', '--revision', revisionId), { review: true }) }
}
const jsonFrom = get => async url => { const { status, body } = await get(url); if (status !== 200) throw new Error(`HTTP ${status}`); return body }

function sayPackResult(ctx, { ok, held, warning, warnings = [] }, command) {
  const sheet = path.relative(root, path.join(ctx.fast, 'pack-check/sheet.png'))
  if (ok) say(`新三款 PDF 已按这一版出好，核查过了${warnings.length ? `，${warnings.length} 处要看（${warnings.join('；')}）` : ''}；总览图 ${sheet}`)
  else if (held) say(`⚠ 新三款 PDF 核查不过，已停用，读者看旧款（不挡走查，把原因报给 PDF 线程，不要直接重出）：${warning}`)
  else if (held === false) say(`⚠⚠ 新三款 PDF 核查不过，而且没停用成，马上运行：${command} --disable\n${warning}`)
  else say(`⚠ 新三款 PDF 没出（不挡走查，之后补）：${command}\n${warning}`)
}

// The three new PDFs (BUB-524) belong to one online version. Warn only.
async function buildPdfUpgradePack(ctx, revisionId) {
  if (!autoPdfPack(ctx.state, revisionId)) return
  const command = `node scripts/import-pipeline/pdf-upgrade-pack.mjs ${ctx.paperId}`
  if (packSettled(ctx.state.data.pdfUpgradePack, revisionId)) return
  const record = fields => {
    ctx.state.data.pdfUpgradePack = { ...fields, revisionId, at: new Date().toISOString() }
    save(ctx)
  }
  if (!cloudSecret('EQBANK_AGENT_CLOUD_PASSWORD')) {
    record({ ok: false, warning: '没有 EQBANK_AGENT_CLOUD_PASSWORD' })
    say(`⚠ 新三款 PDF 没出（这台机器没有走查账号）。请在云端会话运行：${command}`)
    return
  }
  record({ ok: false, pending: true, warning: '开始出包，还没有结果' }) // so a later done-check knows whose pack it finds
  const result = await issuePack({ build: () => run(ctx, 'pdf-upgrade-pack', cli('pdf-upgrade-pack.mjs', ctx.paperId, '--revision', revisionId), { review: true }), ...packCheckOf(ctx, revisionId) })
  record(result)
  sayPackResult(ctx, result, command)
}

// 听力省流量音轨（F2）：软发布之后卷子才能被导题账号看到，这时从 playback.mp3 转 Opus 24k（苹果以外）
// 和 AAC 32k（苹果）两条并上传；侧库按 playback sha 绑定，返修重发但录音没变时服务器回 unchanged、不换文件。
// 每条各自成败，失败只告警，不挡走查。
async function uploadListeningOpus(ctx) {
  const playback = path.join(ctx.paperDir, PLAYBACK_RELATIVE)
  if (!hasListening(ctx) || !existsSync(playback)) return
  const uploads = {}
  for (const [renditionId, label, name] of [['opus24', 'listening-opus-upload', 'Opus'], ['aac32', 'listening-aac-upload', 'AAC']]) {
    try {
      const encoded = encodeListeningOpus(playback, renditionPath(ctx.fast, renditionId), renditionId)
      const result = await run(ctx, label,
        cli('review.mjs', 'push-listening-rendition', ctx.paperId, '--file', encoded.file, '--rendition', renditionId), { review: true })
      uploads[renditionId] = { ok: true, byteLength: result.byteLength, playbackSha256: result.playbackSha256, unchanged: Boolean(result.unchanged), at: new Date().toISOString() }
      say(`省流量音轨：${name} ${(encoded.byteLength / 1048576).toFixed(1)} MB（MP3 ${(statSync(playback).size / 1048576).toFixed(1)} MB），${result.unchanged ? '服务器上已有，没换' : '已上传'}`)
    } catch (error) {
      uploads[renditionId] = { ok: false, warning: tail(error.message, 3), at: new Date().toISOString() }
      say(`⚠ 省流量音轨 ${name} 没传上去（不影响软发布和走查，之后可补）：${tail(error.message, 3)}`)
    }
  }
  ctx.state.data.listeningRenditionUploads = uploads
  save(ctx)
}

// Owner 2026-12-10: every soft publication is walked online right after it goes live (合格标准文档
// 「怎么跑」). Read-only, this paper only; the findings are the repair list for the next round.
// Answer rules the Owner allowed to fix without asking (2026-12-09: grammar-fill capitals).
const WALK_APPROVED_ANSWER_RULES = ['A1.grammar-answer-capitalized-mid-sentence']

// Owner 2026-12-10: walk findings whose route is repair go straight to the repair command, which
// soft-publishes a new revision; that revision is walked again. At most 2 rounds, then the Owner.
const REPAIR_FROM_WALK = path.join(root, 'scripts/import-pipeline/repair-from-walk.mjs')
export const MASS_JOIN_BREAKS = 50
const MAX_WALK_REPAIR_ROUNDS = 2

const ocrSources = ctx => Object.fromEntries(['evidence', 'confirmation'].map(kind => [kind,
  readJson(path.join(ctx.paperDir, `materialization/nck1-ocr-source-${kind}-v1.json`))]))
const hasOcrConfirmation = ctx => existsSync(path.join(ctx.paperDir, 'materialization/nck1-ocr-source-confirmation-v1.json'))
const hasOcrEvidence = ctx => existsSync(path.join(ctx.paperDir, 'materialization/nck1-ocr-source-evidence-v1.json'))

// A finished walk is reused, except one with a part that did not run (BUB-627), as long as that
// revision is still the online one: once a repair replaced it, the page shows the newer revision.
export function walkNeedsRerun(steps, name, revisionId) {
  const result = steps[name]?.result
  if (result?.revisionId !== revisionId) return true
  const round = name === 'walk' ? 1 : Number(name.slice('walk-'.length)) + 1
  // A repair that published nothing leaves this revision online.
  const repair = steps[`walk-repair-${round}`]?.result
  const replaced = repair?.fromRevisionId === revisionId && Boolean(repair.softPublished && repair.revisionId)
  // Screenshots nobody opened yet need an Agent, not another walk (walk-report.mjs merges the answer).
  return !replaced && walkPartsNotRun(result).length > 0 && !onlyLookMissing(result)
}

async function walkRevision(ctx, name, revisionId) {
  const out = path.join(ctx.fast, 'walk', revisionId)
  // The first walk also lists every hard line wrap the detector proves in the local sealed source,
  // so a paper OCR split line by line is joined in the first repair round (Fable 2026-12-19, BUB-537).
  const lineWrap = name === 'walk' && hasOcrEvidence(ctx)
    ? ['--line-wrap-source', ctx.paperDir] : []
  const checkedListening = ['--checked-listening', path.join(ctx.fast, 'listening-edges/result.json')]
  let result = await step(ctx, name, () => run(ctx, name,
    [path.join(root, 'scripts/paper-walk/run-paper-walk.mjs'), ctx.paperId, out, '--revision', revisionId, '--approved-answer-rules', WALK_APPROVED_ANSWER_RULES.join(','), ...lineWrap, ...checkedListening]),
  walkNeedsRerun(ctx.state.steps, name, revisionId))
  if (onlyLookMissing(result) && existsSync(path.join(out, LOOK_RESULT_FILE))) {
    result = { ...await run(ctx, `${name}-look`, [path.join(root, 'scripts/paper-walk/walk-report.mjs'), out]), openedRevisionId: result.openedRevisionId ?? result.revisionId }
  }
  // revisionId keys the rerun check; openedRevisionId is what the page really showed.
  ctx.state.steps[name].result = { ...result, revisionId, openedRevisionId: result.openedRevisionId ?? result.revisionId }
  save(ctx)
  return { result: ctx.state.steps[name].result, out, findings: path.join(out, 'walk-findings.json') }
}

// Where a walk starts (BUB-626): the revision this flow published, or the one a separate repair put
// online after it. An older online version is left to the walk itself, which refuses to pass it.
export function walkStart({ published, steps, online }) {
  const repairs = Object.entries(steps).filter(([name]) => name.startsWith('walk-repair-')).map(([, step]) => step.result)
  const leadsToOnline = start => {
    const seen = new Set()
    for (let at = start; at && !seen.has(at); at = repairs.find(repair => repair?.softPublished && repair.fromRevisionId === at)?.revisionId) {
      if (at === online.revisionId) return true
      seen.add(at)
    }
    return false
  }
  // The finished rounds of the last walk are reused from where it started.
  const known = [published, steps.walk?.result?.revisionId].find(leadsToOnline)
  if (known) return known
  return online.revisionId === online.latestRevisionId ? online.revisionId : published
}

// The walk → repair → walk-again loop, with its side effects passed in (tested in walk-repair-loop.test.mjs).
export async function walkRepairLoop({ firstRevision, walk: walkOnce, repairReady, repair, readFindings, say: tell,
  maxRounds = MAX_WALK_REPAIR_ROUNDS }) {
  let walk = await walkOnce('walk', firstRevision)
  let revisionId = firstRevision
  const rounds = []
  for (let round = 1; round <= maxRounds && walk.result.counts.repair > 0; round += 1) {
    if (!repairReady()) {
      tell(`返修命令还没上线（${path.relative(root, REPAIR_FROM_WALK)}），这 ${walk.result.counts.repair} 条返修项交 Owner。`)
      break
    }
    const repaired = await repair(round, walk.findings, revisionId)
    if (!repaired?.revisionId || !repaired.softPublished) {
      rounds.push({ round, fromRevisionId: revisionId, revisionId: null, fixed: 0, skipped: repaired?.skipped?.length ?? 0 })
      tell(`第 ${round} 轮返修没有软发布新修订（改了 ${repaired?.fixed?.length ?? 0} 条，跳过 ${repaired?.skipped?.length ?? 0} 条），停在这里交 Owner。`)
      break
    }
    const before = readFindings(walk.findings)
    walk = await walkOnce(`walk-${round}`, repaired.revisionId)
    const diff = compareWalkRounds(before, readFindings(walk.findings))
    rounds.push({ round, fromRevisionId: revisionId, revisionId: repaired.revisionId,
      fixed: diff.fixed.length, remaining: diff.remaining.length, regressions: diff.regressions.length,
      ...(Number.isInteger(repaired.joinedBreaks) ? { joinedBreaks: repaired.joinedBreaks } : {}) })
    tell(`第 ${round} 轮返修 ${revisionId} → ${repaired.revisionId}：复查修好 ${diff.fixed.length} 条，还在 ${diff.remaining.length} 条，新冒出 ${diff.regressions.length} 条。`)
    revisionId = repaired.revisionId
  }
  return { walk, revisionId, rounds }
}

async function walkSoftPublished(ctx) {
  if (target.local) fail('走查只对线上软发布的版本；本机预览没有这一步')
  const published = ctx.state.steps['soft-publish']
  const submitted = ctx.state.data.softPublishRevisionId
  if (!published?.finishedAt || !submitted) fail('先 soft-publish，再走查')
  if (!cloudSecret('EQBANK_AGENT_CLOUD_PASSWORD')) {
    say('跳过走查：这台机器没有走查账号（EQBANK_AGENT_CLOUD_PASSWORD）。请在云端会话跑 fast-import.mjs walk。')
    paperDone = true
    return
  }
  const rel = (file) => path.relative(root, file)
  const online = await readOnlineRevision(ctx.paperId, await boundSession())
  if (!online.revisionId) fail('读不到线上是哪一版，没有走查。站点恢复后重跑')
  if (published.result?.status === 'owner_promotes' && online.revisionId !== submitted) fail(`${submitted} 要等 Owner 转正才上线，转正后再走查`)
  const firstRevision = walkStart({ published: submitted, steps: ctx.state.steps, online })
  if (firstRevision !== submitted) say(`线上已是另外返修出的 ${firstRevision}，从这一版走查。`)
  const { walk, revisionId, rounds } = await walkRepairLoop({
    firstRevision,
    walk: (name, revision) => walkRevision(ctx, name, revision),
    repairReady: () => existsSync(REPAIR_FROM_WALK),
    repair: (round, findings, fromRevision) => {
      const name = `walk-repair-${round}`
      return step(ctx, name, () => run(ctx, name, [REPAIR_FROM_WALK, ctx.paperId, findings, '--round', String(round)]),
        // One that published nothing runs again: it answers from its own receipt unless the findings changed.
        ctx.state.steps[name]?.result?.fromRevisionId !== fromRevision || !ctx.state.steps[name].result.softPublished)
    },
    readFindings: readJson,
    say,
  })
  const { result, out } = walk
  // More than 50 joined breaks (a paper split line by line): flagged for a person to check the PDF
  // (Fable 2026-12-19, BUB-537).
  const joinedBreaks = rounds.reduce((sum, round) => sum + (round.joinedBreaks ?? 0), 0)
  const massJoin = joinedBreaks > MASS_JOIN_BREAKS
  if (massJoin) {
    appendFileSync(path.join(out, 'summary.md'), `\n## 合段较多，请抽看 PDF\n\n返修自动合了 ${joinedBreaks} 处断行（超过 ${MASS_JOIN_BREAKS} 处），请 Fable 或 Owner 抽看这份卷的 PDF。\n`)
    say(`注意：这份卷返修自动合了 ${joinedBreaks} 处断行，超过 ${MASS_JOIN_BREAKS} 处，已在走查报告里标出，请抽看 PDF。`)
  }
  ctx.state.data.walk = { revisionId, openedRevisionId: result.openedRevisionId, version: result.version, clean: result.clean, blockers: result.blockers, layoutFailures: result.layoutFailures, siteLayoutFailures: result.siteLayoutFailures, counts: result.counts, parts: result.parts,
    findings: rel(walk.findings), hardPublishReport: rel(path.join(out, 'hard-publish-walk-report.json')), rounds, joinedBreaks, ...(massJoin ? { massJoin } : {}) }
  save(ctx)
  await buildPdfUpgradePack(ctx, revisionId)
  const report = `报告 ${rel(path.join(out, 'summary.md'))}`
  const again = `node scripts/import-pipeline/fast-import.mjs walk ${ctx.paperId}`
  if (onlyLookMissing(result)) {
    const request = readJson(path.join(out, LOOK_REQUEST_FILE))
    say(`走查的脚本部分跑完了，还差看截图（${request.items.length} 张）。${report}。看完写 ${rel(path.join(out, LOOK_RESULT_FILE))}，再运行 ${again}（不会重走一遍）`)
    enqueue(nextFeed, walkLookItem({ request, dir: rel(out) }))
    setNext(nextFeed, again)
    return
  }
  if (walkPartsNotRun(result).length) {
    say(`走查（${revisionId}）${walkConclusion(result)}${report}。修好后重跑：fast-import.mjs walk ${ctx.paperId}`)
    setNext(nextFeed, again)
    return
  }
  say(`走查（${revisionId}，返修 ${rounds.length} 轮后）${walkConclusion(result)}清单 ${rel(walk.findings)}，${report}。${result.clean ? '转正由 Owner 决定。' : '按报告里的去向处理。'}`)
  // BUB-626: the walk stands either way; what is still open is named by the sheet and its command.
  try { if (await doneCheck(ctx)) paperDone = true } catch (error) {
    say(`⚠ 完工单没有出成，这份卷不算导完：${tail(error.message, 3)}`)
    setNext(nextFeed, doneCheckCommand(ctx))
  }
}

const doneCheckCommand = ctx => `node scripts/import-pipeline/fast-import.mjs done-check ${ctx.paperId}`

// The missing pieces that need no writer, each uploaded the way the import itself does it.
const DONE_FIXES = {
  vectors: ['检索向量', ctx => { ctx.state.data.similarVectorsFill = { ...fillSimilarVectorsAfterPublish(ctx.paperId, { env: reviewEnv, warn: say }), at: new Date().toISOString() } }],
  phrases: ['搜法', fillSearchPhrases],
  speech: ['连读标注', fillConnectedSpeech],
  labels: ['听力推荐标签', fillRecLabels],
  renditions: ['省流量音轨', uploadListeningOpus],
  cards: ['阅读小卡', uploadReadingCards],
  pdfPack: ['新三款 PDF', (ctx, { online }) => { delete ctx.state.data.pdfUpgradePack; return buildPdfUpgradePack(ctx, online.revisionId) }],
  packCheck: ['新三款 PDF 核查', async (ctx, { get, online }) => {
    // Built by this flow but never judged: the same rule as right after the build. Any other pack is only reported.
    if (packUnjudged(ctx.state.data.pdfUpgradePack, online.revisionId)) {
      const result = await checkIssuedPack(packCheckOf(ctx, online.revisionId, get))
      ctx.state.data.pdfUpgradePack = { ...result, revisionId: online.revisionId, at: new Date().toISOString() }
      sayPackResult(ctx, result, `node scripts/import-pipeline/pdf-upgrade-pack.mjs ${ctx.paperId}`)
      return
    }
    const dir = path.join(ctx.fast, 'pack-check')
    rmSync(dir, { recursive: true, force: true })
    const { status, reason, problems, warnings } = await checkOnlinePack({ paperId: ctx.paperId, publicationDigest: online.publicationDigest, dir, getFile: get.file,
      listening: online.groups.some(({ groupType }) => groupType === 'listening') || Boolean(online.audio),
      getJson: jsonFrom(get) })
    say(`新三款 PDF 核查：${status === 'ran' ? `${reason}，${problems.length} 处问题，${warnings.length} 处要看；总览图 ${path.relative(root, path.join(dir, 'sheet.png'))}` : reason}`)
  }],
}

// A repair changes the online version and not this work directory, so a fill sends only what the
// server says is missing, and only where the local copy was made for the content now online.
async function fillSearchPhrases(ctx) {
  const pendingFile = path.join(ctx.fast, 'search-phrases-pending.jsonl')
  await run(ctx, 'search-phrases-pending', cli('review.mjs', 'search-phrases-pending', '--paper', ctx.paperId, '--out', pendingFile), { review: true })
  const pending = readFileSync(pendingFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  const local = existsSync(searchPhrasesPath(ctx)) ? readJson(searchPhrasesPath(ctx)) : { groups: {} }
  const groups = pendingPhraseGroups(local, pending)
  const count = Object.keys(groups).length
  if (count) {
    const file = path.join(ctx.fast, 'search-phrases-fill.json')
    writeJson(file, { ...local, groups })
    await run(ctx, 'search-phrases-fill', cli('review.mjs', 'push-search-phrases', ctx.paperId, '--file', file, '--merge'), { review: true })
  }
  if (count < pending.length) say(`⚠ ${pending.length - count} 组搜法本机没有对得上的稿，要先写：node scripts/import-pipeline/review.mjs search-phrases-pending --paper ${ctx.paperId} --out <file>`)
}

export const pendingPhraseGroups = (document, pending) => Object.fromEntries(pending
  .filter(({ groupId, profileHash }) => document.groups[groupId]?.profileHash === profileHash).map(({ groupId }) => [groupId, document.groups[groupId]]))

async function fillConnectedSpeech(ctx, { get, online }) {
  const local = path.join(ctx.paperDir, LISTENING_STAGED_ANALYSIS_FILE_NAME)
  const { status, body } = await get(`${online.assetBase}/analyses/listening-analysis-v1.json`)
  if (status !== 200 || !existsSync(local) || !sameSentences(readJson(local), body)) {
    say('⚠ 连读标注没补：本机的听力讲评和线上这一版的句子或切点不一样，补了也对不上。先取回线上这一版再标')
    return
  }
  await connectedSpeech(ctx)
  await uploadConnectedSpeech(ctx)
}

export const sameSentences = (left, right) => {
  const cuts = analysis => Object.entries(analysis?.materials ?? {}).sort(([a], [b]) => a.localeCompare(b))
    .map(([id, { sentences }]) => [id, (sentences ?? []).map(({ id: sentence, en, passes }) => [sentence, en, (passes ?? []).map(({ start, end }) => [start, end])])])
  return digestJson(cuts(left)) === digestJson(cuts(right))
}

async function fillRecLabels(ctx, { online }) {
  const local = existsSync(recLabelsPath(ctx)) ? readJson(recLabelsPath(ctx)) : { questions: {} }
  const questions = Object.fromEntries(online.labels.missing.filter(({ fingerprint }) => local.questions[fingerprint])
    .map(({ fingerprint }) => [fingerprint, local.questions[fingerprint]]))
  const count = Object.keys(questions).length
  if (count) {
    const file = path.join(ctx.fast, 'listening-rec-labels-fill.json')
    writeJson(file, { ...local, questions })
    await run(ctx, 'rec-labels-fill', cli('review.mjs', 'push-rec-labels', ctx.paperId, '--file', file), { review: true })
  }
  if (count < online.labels.missing.length) say(`⚠ ${online.labels.missing.length - count} 题的推荐标签本机没有合格的稿，要改听力讲解稿里的 recLabels 再重跑 finish`)
}

// BUB-626: one paper's done sheet from what is online now. What a script can fill is filled once,
// then everything is read again. Returns whether nothing is 缺 or 过期.
async function doneCheck(ctx, { fix = true } = {}) {
  // A check that dies halfway must not leave the last answer standing.
  expireDoneSheet(ctx.fast, '上次查完工单没查完')
  const get = await boundSession()
  const file = path.join(ctx.fast, DONE_SHEET_FILE)
  const published = ctx.state.steps['soft-publish']?.result
  let online
  const read = async () => buildDoneSheet({ paperId: ctx.paperId,
    ownerPromotes: published?.status === 'owner_promotes' ? ctx.state.data.softPublishRevisionId : null,
    local: readLocal({ paperDir: ctx.paperDir, work: ctx.work, fast: ctx.fast, blindSolveRequired: ctx.state.data.blindSolve }),
    online: online = await readOnline(ctx.paperId, get) }, existsSync(file) ? readJson(file) : null)
  let sheet = await read()
  const fixes = doneSheetFixes(sheet).filter(name => name !== 'pdfPack' || autoPdfPack(ctx.state, online.revisionId))
  if (fixes.length && fix && target.local) say(`这几样能自动补，但现在绑的是本机 Review，没有补：${fixes.map(name => DONE_FIXES[name][0]).join('、')}`)
  else if (fixes.length && fix) {
    for (const name of fixes) {
      say(`完工单补一次：${DONE_FIXES[name][0]}`)
      try { await DONE_FIXES[name][1](ctx, { get, online }) } catch (error) { say(`⚠ ${DONE_FIXES[name][0]}没补上：${tail(error.message, 3)}`) }
    }
    save(ctx)
    sheet = await read()
  }
  // The list the vocabulary judge works from (BUB-634); a sheet alone is seen by nobody else.
  const vocab = online.vocab
  if (!target.local && vocab && !vocab.unread) {
    try {
      const recorded = recordGaps({ paperId: ctx.paperId, version: online.version, ...vocab })
      if (recorded === false) say('⚠ 没取到 main 上的判断表，词汇报告按本机的算，待判清单没动；网络好了再跑一次 done-check')
      else if (!recorded && vocab.gaps.length) say('⚠ 这台机器没有项目文件夹，词汇报告缺判的篇没记进待判清单，把完工单这一行交给词汇报告线程')
    } catch (error) { say(`⚠ 词汇报告待判清单没写成：${tail(error.message, 1)}`) }
  }
  writeJson(file, sheet)
  const table = path.join(ctx.fast, 'done-sheet.md')
  writeFileSync(table, doneSheetTable(sheet))
  say(`${doneSheetTable(sheet)}\n完工单：${path.relative(root, table)}`)
  if (!sheet.complete) setNext(nextFeed, doneCheckCommand(ctx))
  return sheet.complete
}

function status(ctx) {
  const background = Object.fromEntries(Object.entries(ctx.state.background)
    .map(([name, job]) => [name, alive(job.pid) ? 'running' : 'exited']))
  say(JSON.stringify({
    steps: Object.fromEntries(Object.entries(ctx.state.steps).map(([name, entry]) => [name, entry.finishedAt ? `${entry.seconds}s` : 'started'])),
    background,
  }, null, 2))
}

const STEP_ORDER = [
  'flags-present', 'compile', 'ocr-review', 'materialize', 'chinese-numbering', 'presentation', 'figure-sizes', 'figure-recut', 'figure-block',
  'subtitles-watermarks', 'spelling', 'verify', 'answer-check', 'build', 'round2-requests', 'asr-wait', 'asr-apple-rule-v2',
  'summaries', 'search-metadata', 'listening-review', 'listening-sentences', 'ocr-correction-report', 'source-references', 'pagination-run',
  'pagination-plan', 'freeze', 'pdf-qa', 'local-preview', 'local-screen', 'push', 'screen',
]

// OCR generations invalidate derived listening state. Later edits retain it
// until its own inputs change. Search and listening navigation edits only
// affect the preview and submission.
function redoFrom(ctx, name, { retain = file => archive(ctx, file), persist = save } = {}) {
  const index = STEP_ORDER.indexOf(name)
  if (index === -1) fail(`--redo-from 只接受：${STEP_ORDER.join(', ')}`)
  const listening = ['asr-wait', 'asr-apple-rule-v2', 'listening-review']
  const preview = ['local-preview', 'local-screen', 'push', 'screen']
  const replacesOcr = index <= STEP_ORDER.indexOf('ocr-review')
  const redo = new Set(listening.includes(name)
    ? [...listening.slice(listening.indexOf(name)), 'listening-sentences', ...preview]
    : ['summaries', 'search-metadata'].includes(name)
      ? [name, ...preview]
      : STEP_ORDER.slice(index).filter(step => replacesOcr || !listening.includes(step)))
  const redoPagination = redo.has('pagination-run')
  const paginationJobs = Object.entries(ctx.state.background).filter(([key]) => key.startsWith('pagination-'))
  if (redoPagination && paginationJobs.some(([, job]) => alive(job.pid))) fail('分页仍在运行；待其退出后再重做')
  // Retain PDF QA for the superseded products, without moving upstream answer checks or Screen tiles.
  const qa = path.join(ctx.work, 'handoff/qa')
  if (redo.has('pdf-qa') && existsSync(qa)) {
    for (const file of readdirSync(qa)) {
      if (/^(?:contact-(?:largeComplete|largeNoListening|economy8|answerOnly)\.png|(?:largeComplete|largeNoListening|economy8|answerOnly)\.txt)$/u.test(file)) {
        retain(path.join(qa, file))
      }
    }
  }
  for (const later of redo) {
    // The old push remains the binding until a later actual push starts.
    if (later === 'push' && reconciledPush(ctx)) continue
    delete ctx.state.steps[later]
  }
  if (redo.has('asr-apple-rule-v2')) delete ctx.state.data.listeningSegmentAttempt
  delete ctx.state.data.status
  delete ctx.state.data.localReport
  if (redoPagination) {
    retain(path.join(ctx.fast, 'pagination'))
    for (const [key] of paginationJobs) delete ctx.state.background[key]
  }
  // Installed lectures quote the old text; the next `lecture` keeps those whose group did not change.
  if (index <= STEP_ORDER.indexOf('build') && !ctx.state.data.feedbackFix) uninstallLectures({ ...ctx, retain })
  for (const [owner, file] of [['summaries', 'paragraph-summaries-v1.json'], ['search-metadata', 'public-search-metadata-v1.json'],
    ['listening-review', 'listening-review-v1.json'], ['ocr-correction-report', 'agent-ocr-correction-report-v2.json'],
    ['source-references', 'source-references-v1.json'], ['pagination-plan', PAPER_PAGINATION_PLAN_FILE_NAME], ['freeze', 'products']]) {
    if (redo.has(owner)) retain(path.join(ctx.paperDir, file))
  }
  // The producer cache is keyed by its inputs, not its code: after a producer fix the cached
  // output would come back unchanged unless output, receipt, review and media move aside.
  const produced = path.join(ctx.paperDir, 'materialization')
  // Staged OCR evidence is immutable, so a recompile (e.g. a newly marked figure) starts a new OCR
  // generation: the old evidence, confirmation and receipts move aside and push-ocr creates a new
  // revision, which supersedes the old one in Review. Source bytes are unchanged and kept.
  if (STEP_ORDER.indexOf('compile') >= index) {
    for (const file of [path.join(produced, 'nck1-ocr-source-evidence-v1.json'), path.join(produced, 'nck1-ocr-source-confirmation-v1.json'),
      path.join(produced, 'agent-proofreading-receipt.json'), path.join(ctx.paperDir, 'signals', 'agent-proofreading-receipt.json')]) retain(file)
  }
  const receipt = path.join(produced, 'nck1-ocr-materialization-producer-receipt-v1.json')
  if (STEP_ORDER.indexOf('materialize') >= index && existsSync(receipt)) {
    for (const file of readJson(receipt).mediaFiles || []) retain(path.join(ctx.paperDir, file.path))
    // The new materialization names no display versions until figure-recut runs again.
    for (const { displayVariant } of existsSync(materializationPath(ctx)) ? contentFigures(readJson(materializationPath(ctx))) : []) {
      if (displayVariant) retain(path.join(ctx.paperDir, displayVariant.path))
    }
    for (const name of ['nck1-source-materialization-v1.json', 'nck1-ocr-materialization-review-v1.json']) retain(path.join(produced, name))
    retain(receipt)
  }
  persist(ctx)
}

function localPreviewOwnsSteps(paperId, local, production, legacySteps, preview) {
  const matches = (status, revision) => status?.paperId === paperId && revision?.paperId === paperId
  const onlyOcr = production === null || (Array.isArray(production?.revisions)
    && production.paperId === paperId && production.revisions.every(item => matches(production, item) && item.reviewKind === 'ocr')
    && (!production.latestRevisionId || production.revisions.some(item => item.id === production.latestRevisionId))
    && (!production.latest || production.latest.reviewKind === 'ocr' && production.latest.id === production.latestRevisionId))
  return onlyOcr && Array.isArray(local?.revisions) && legacySteps.every(step => local.revisions.some(item =>
    matches(local, item) && item.id === step.result.revisionId && item.finalizedAt
    && item.reviewKind === (step === preview ? 'candidate' : 'ocr')))
}

async function assertLocalPreviewOnly(ctx, readLegacyStatuses) {
  const { steps, data } = ctx.state
  const preview = steps['local-preview']
  const reject = () => fail('已有生产送审或未能确认归属的 Candidate 记录，请走现有 redo / 新 revision 流程')
  if (steps.push || steps.screen || data.candidateRevisionId || data.revisionId || data.baseRevisionId
    || data.feedbackFix || data.listeningRedo || (data.status && data.status !== 'local_ready')
    || [...retainedCandidateSignals, 'signals/review-restore.json'].some(file => existsSync(path.join(ctx.paperDir, file)))
    || ['push-attempts.jsonl', 'review-push-attempts.jsonl', 'push-reconciliation'].some(file => existsSync(path.join(ctx.fast, file)))
    || (existsSync(ctx.logs) && readdirSync(ctx.logs).some(file => /^push(?:-[\da-f-]{36})?\.log$/u.test(file)))) reject()
  const initialization = path.join(ctx.paperDir, 'signals/source-intake-initialization.json')
  if (existsSync(initialization) && readJson(initialization).baseRevisionId) reject()
  if (!preview?.finishedAt || !Number.isFinite(Date.parse(preview.startedAt))
    || preview.result?.target !== 'local' || !preview.result?.revisionId) {
    fail('reopen 需要已封存的本机 preview-local 记录')
  }
  const stamp = new Date(preview.startedAt).toISOString().replace(/[:.]/gu, '-')
  const directory = path.join(ctx.work, 'superseded', `${stamp}-local-preview`)
  const retainedPath = file => {
    const active = path.join(ctx.work, file)
    return existsSync(active) ? active : path.join(directory, file)
  }
  const evidencePath = retainedPath('handoff/evidence.json')
  const evidence = existsSync(evidencePath) ? readJson(evidencePath) : null
  if (evidence) {
    if (evidence.screen?.revisionId !== preview.result.revisionId
      || evidence.screen?.url !== steps['local-screen']?.result?.url
      || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//u.test(evidence.screen?.url || '')) reject()
  }
  const timing = retainedPath('fast/upload-timeline.jsonl')
  const { localUploadId, revisionId } = preview.result
  if (localUploadId && !existsSync(timing)) reject()
  const uploadSteps = [steps['ocr-review'], preview].filter(Boolean)
  const legacySteps = uploadSteps.filter(step => !step.result?.localUploadId)
  if (legacySteps.some(step => !step.result?.revisionId)) reject()
  const unmatchedLegacySteps = new Set(legacySteps)
  const receipts = new Map(uploadSteps.map(step => step.result)
    .filter(result => result?.localUploadId).map(result => [result.localUploadId, result.revisionId]))
  for (const line of (existsSync(timing) ? readFileSync(timing, 'utf8') : '').trim().split('\n').filter(Boolean)) {
    const { paperId, completed, localReceipt, startedAt, finishedAt } = JSON.parse(line)
    if (paperId !== ctx.paperId || completed !== true) reject()
    if (localReceipt === undefined && Date.parse(startedAt) <= Date.parse(finishedAt)) {
      const legacyStep = [...unmatchedLegacySteps].find(step => Date.parse(step.startedAt) <= Date.parse(startedAt)
        && Date.parse(finishedAt) <= Date.parse(step.finishedAt))
      if (unmatchedLegacySteps.delete(legacyStep)) continue
    }
    // Redoing the OCR uploads it to the local Review again: the uploads before the current one stay in
    // the timeline, and the state no longer names them.
    if (isLocalReviewOrigin(localReceipt?.origin) && localReceipt?.uploadId && localReceipt.revisionId
      && !uploadSteps.some(({ result }) => result?.localUploadId === localReceipt.uploadId || result?.revisionId === localReceipt.revisionId)
      && Date.parse(startedAt) <= Date.parse(finishedAt)
      && Date.parse(finishedAt) <= Date.parse(steps['ocr-review']?.startedAt)) continue
    if (!isLocalReviewOrigin(localReceipt?.origin)
      || !localReceipt?.revisionId || receipts.get(localReceipt.uploadId) !== localReceipt.revisionId) reject()
    receipts.delete(localReceipt.uploadId)
  }
  if (receipts.has(localUploadId)) reject()
  if (legacySteps.length) {
    const url = URL.parse(steps['local-screen']?.result?.url || '')
    if (!url || !isLocalReviewOrigin(url.origin) || url.searchParams.get('paperId') !== ctx.paperId
      || url.searchParams.get('reviewRevision') !== revisionId) reject()
    const [local, production] = await readLegacyStatuses(ctx.paperId, url).catch(() => reject())
    if (!localPreviewOwnsSteps(ctx.paperId, local, production, legacySteps, preview)) reject()
  }
  return { directory, evidence }
}

export async function reopenLocalPreview(ctx, readLegacyStatuses = legacyPreviewStatuses) {
  if (!reviewTarget().local) fail('reopen 只允许本机 Review；生产卷请走现有 redo / 新 revision 流程')
  return withReviewPaperLock(path.join(ctx.fast, 'review-upload.lock'), async () => {
    ctx.state = readJson(ctx.statePath)
    const { directory, evidence } = await assertLocalPreviewOnly(ctx, readLegacyStatuses)
    if (Object.values(ctx.state.background).some(job => alive(job.pid))) fail('本卷仍有任务运行，退出后再重开')
    const archivedPath = file => {
      if (file.startsWith(`${ctx.paperDir}${path.sep}`)) return path.join(directory, 'paper', path.relative(ctx.paperDir, file))
      if (file.startsWith(`${ctx.work}${path.sep}`)) return path.join(directory, path.relative(ctx.work, file))
      fail('交接证据引用了本卷之外的文件')
    }
    const entries = [...(evidence?.pdfs ?? []), ...Object.values(evidence?.checks ?? {}).flatMap(check => check.files ?? [])]
    const evidenceFiles = entries.map(entry => {
      const file = path.resolve(ctx.work, 'handoff', entry.path)
      const destination = archivedPath(file)
      const copies = [file, destination].filter(existsSync)
      if (!copies.length) fail(`交接证据文件缺失：${entry.path}`)
      if (copies.some(copy => sha256(readFileSync(copy)) !== entry.sha256)) fail(`交接证据文件已变化：${entry.path}`)
      return { file, destination }
    })
    const stateCopy = path.join(directory, 'fast/state.json')
    if (existsSync(stateCopy)) {
      if (!readFileSync(stateCopy).equals(readFileSync(ctx.statePath))) fail('重开归档与现有状态不符，请先对账')
    } else {
      mkdirSync(path.dirname(stateCopy), { recursive: true })
      copyFileSync(ctx.statePath, `${stateCopy}.tmp`)
      renameSync(`${stateCopy}.tmp`, stateCopy)
    }
    const retain = file => {
      if (!existsSync(file)) return
      const destination = archivedPath(file)
      if (existsSync(destination)) fail(`本机归档已有同名副本：${destination}`)
      mkdirSync(path.dirname(destination), { recursive: true })
      renameSync(file, destination)
    }
    const qa = path.join(ctx.work, 'handoff/qa')
    const screenFiles = existsSync(qa) ? readdirSync(qa).filter(file => /^screen-(?:full|tile-\d+)\.png$/u.test(file)) : []
    for (const file of [path.join(ctx.paperDir, 'canonical-evidence'),
      ...['handoff/evidence.json', 'handoff/校正报告与预处理完成表.md', 'fast/upload-timeline.jsonl',
        'fast/logs/local-preview.log', 'fast/logs/preprocessing-report.log'].map(file => path.join(ctx.work, file)),
      ...screenFiles.map(file => path.join(qa, file))]) retain(file)
    uninstallLectures({ ...ctx, retain })
    delete ctx.state.steps.build
    redoFrom(ctx, 'source-references', { retain, persist: () => {
      for (const { file, destination } of evidenceFiles) {
        if (existsSync(destination)) continue
        mkdirSync(path.dirname(destination), { recursive: true })
        copyFileSync(file, `${destination}.tmp`)
        renameSync(`${destination}.tmp`, destination)
      }
      const next = path.join(directory, 'state.reopen.tmp')
      writeJson(next, ctx.state)
      renameSync(next, ctx.statePath)
    } })
    return { archived: directory, next: `fast-import.mjs after-proofread ${ctx.paperId}; fast-import.mjs finish ${ctx.paperId}` }
  })
}

async function feedbackFix(ctx, args, readStatus, listeningOnly = false) {
  const name = option(args, '--redo-from')
  const issues = [...new Set(String(option(args, '--feedback-fix') || '').split(',').map(id => id.trim()).filter(Boolean))]
  if ((!listeningOnly && !STEP_ORDER.includes(name)) || !issues.length || issues.some(id => id.startsWith('--'))) {
    fail('feedback-fix 需要 <issueId[,issueId]> 和 --redo-from <步骤>')
  }
  const push = ctx.state.steps.push
  if (push?.startedAt && !push.finishedAt && !reconciledPush(ctx)) {
    fail('SOURCE_REFERENCES_RECONCILIATION_REQUIRED: 未完成的 push 须先只读对账')
  }
  if (Object.entries(ctx.state.background).some(([key, job]) => key.startsWith('pagination-') && alive(job.pid))) fail('feedback-fix：分页仍在运行')
  if (!readStatus && target.local) fail('feedback-fix 需要生产 Review 绑定')
  const raw = await (readStatus || (() => {
    const result = spawnSync(process.execPath, cli('review.mjs', 'status', ctx.paperId, '--raw-response'),
      { cwd: root, env: reviewEnv, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (result.error || result.status !== 0 || result.signal) fail(`feedback-fix：Review status 失败 ${result.error?.message || result.stderr || ''}`)
    return result.stdout
  }))()
  const status = JSON.parse(raw)
  const restorePath = path.join(ctx.paperDir, 'signals/review-restore.json')
  const restore = existsSync(restorePath) ? readJson(restorePath) : null
  const baseRevisionId = ctx.state.data.candidateRevisionId || push?.result?.revisionId || ctx.state.data.revisionId || restore?.revisionId
  if (restore && (restore.schemaVersion !== 'review-restore-v1' || restore.paperId !== ctx.paperId
    || restore.origin !== reconciliationOrigin() || restore.revisionId !== baseRevisionId
    || status.latest?.paperId !== ctx.paperId || status.latest?.reviewKind !== 'candidate'
    || !/^sha256:[a-f0-9]{64}$/u.test(restore.bundleDigest || '')
    || restore.bundleDigest !== status.latest.bundleDigest)) {
    fail('feedback-fix：hydrate 恢复凭据须与线上最新 Candidate 的卷、站点、revision 和 bundleDigest 一致')
  }
  const published = status.latest?.state === 'approved' && status.latest.reviewKind === 'candidate'
    && status.currentPublishedReview?.revisionId === baseRevisionId
    && status.currentPublishedReview?.bundleDigest === status.latest.bundleDigest
  if (!baseRevisionId || status.paperId !== ctx.paperId || !(published || status.latest?.state === 'changes_requested')
    || status.latest.id !== baseRevisionId || status.latestRevisionId !== baseRevisionId
    || !Array.isArray(status.issues) || issues.some(id => !status.issues.some(issue =>
      issue.id === id && issue.paperId === ctx.paperId && ['open', 'fixed_pending_review'].includes(issue.state)
      && (!published || (issue.revisionId === baseRevisionId
        && (!issue.publicationDigest || issue.publicationDigest === status.currentPublishedReview.publicationDigest)))))) {
    fail('feedback-fix：最新修订须为退回版本或当前已发布版本，并有对应的待处理反馈')
  }
  if (listeningOnly && !restore) fail('listening-redo 需要 hydrate 恢复凭据')
  if (listeningOnly && (!status.latest.manifest
    || status.latest.manifest.paperId !== ctx.paperId
    || reviewBundleDigest(status.latest.manifest) !== restore.bundleDigest)) {
    fail('listening-redo：原 revision manifest 与 hydrate 恢复凭据不匹配')
  }
  if (listeningOnly && ctx.state.data.feedbackFix) {
    const fix = ctx.state.data.feedbackFix
    if (fix.baseRevisionId !== baseRevisionId || fix.bundleDigest !== restore.bundleDigest
      || digestJson([...fix.issues].sort()) !== digestJson([...issues].sort())
      || ctx.state.steps.push) fail('listening-redo：既有反馈事务不匹配或已经开始送审')
    return status.latest.manifest
  }
  // Keep the complete old state, including submission markers, before clearing the local binding.
  archive(ctx, ctx.statePath, 'feedback-fix-')
  for (const file of ['evidence.json', '校正报告与预处理完成表.md']) archive(ctx, path.join(ctx.work, 'handoff', file))
  const qa = path.join(ctx.work, 'handoff/qa')
  if (existsSync(qa)) for (const file of readdirSync(qa).filter(file => file.startsWith('screen-tile-'))) archive(ctx, path.join(qa, file))
  for (const step of ['push', 'screen', 'local-preview', 'local-screen', 'report', 'preprocessing-report', 'soft-publish']) delete ctx.state.steps[step]
  for (const step of Object.keys(ctx.state.steps).filter((name) => /^walk(-|$)/u.test(name))) delete ctx.state.steps[step]
  for (const field of ['candidateRevisionId', 'revisionId', 'localReport', 'status', 'reportedRevisionId', 'softPublishRevisionId']) delete ctx.state.data[field]
  ctx.state.data.feedbackFix = { baseRevisionId, issues, at: new Date().toISOString(),
    ...(restore ? { bundleDigest: restore.bundleDigest } : {}) }
  save(ctx)
  if (!listeningOnly) await requestedRedo(ctx, name)
  return status.latest.manifest
}

function assertRetainedListeningFiles(ctx, manifest, productsOnly = false, printOnly = false) {
  for (const file of manifest.files) {
    if (file.path === 'listening-review-v1.json' || file.path === LISTENING_RECORDING_CHECK_FILE || file.path.startsWith('listening-review-evidence/')
      || file.path.startsWith('products/') !== productsOnly) continue
    if (printOnly && !PRODUCT_FILES.some(product => product.path === file.path)) continue
    const local = path.join(ctx.paperDir, file.path)
    if (existsSync(local)) {
      if (sha256(readFileSync(local)) === file.sha256) continue
      if (file.path === LISTENING_STAGED_ANALYSIS_FILE_NAME
        && ctx.state.data.listeningRedo?.teachingDigest === digestJson(mergeListeningSentenceAnalysis(readJson(local)))) continue
    }
    fail(`listening-redo：原 revision 文件哈希不匹配：${file.path}`)
  }
}

function assertListeningRedoProductBytes(ctx, originalManifest, result) {
  if (!result.refrozen) assertRetainedListeningFiles(ctx, originalManifest, true, result.analysisRefreshed)
  if (result.analysisRefreshed
    && result.manifestSha256 !== sha256(readFileSync(path.join(ctx.paperDir, PRODUCT_MANIFEST)))) {
    fail('listening-redo：解析 PDF 清单已变化；重新运行 listening-redo')
  }
}

function retainedListeningInputs(ctx) {
  return Object.fromEntries(reviewBundleFilePaths(ctx.paperDir, null, hydratedEvidenceBase(ctx.paperDir))
    .filter(file => !file.path.startsWith('products/') && file.path !== 'listening-review-v1.json' && file.path !== LISTENING_RECORDING_CHECK_FILE
      && file.path !== LISTENING_STAGED_ANALYSIS_FILE_NAME
      && !file.path.startsWith('listening-review-evidence/'))
    .map(file => [file.path, sha256(readFileSync(path.join(ctx.paperDir, file.path)))]))
}

function listeningProductDigest(ctx) {
  const loaded = loadNck1ReviewSource(ctx.paperDir)
  const imported = importLocalReviewCandidate(ctx.paperDir, loaded)
  if (!imported.candidate || imported.issues.length) fail('listening-redo：Candidate 校验失败')
  const reviewed = loadLocalReviewedListening(ctx.paperDir, loaded, imported.candidate)
  return productInputDigest(ctx.paperDir,
    reviewBundleFilePaths(ctx.paperDir, imported.candidate, hydratedEvidenceBase(ctx.paperDir)), reviewed)
}

export function assertListeningRedoReady(ctx) {
  assertStepTimes(ctx, ['listening-redo-request', 'listening-redo-segment', 'listening-redo-install',
    'listening-redo-products', 'pdf-qa'])
  const redo = ctx.state.data.listeningRedo
  const restore = readJson(path.join(ctx.paperDir, 'signals/review-restore.json'))
  if (!redo?.manifest || reviewBundleDigest(redo.manifest) !== restore.bundleDigest) {
    fail('listening-redo：原 revision manifest 与 hydrate 恢复凭据不匹配')
  }
  assertRetainedListeningFiles(ctx, redo.manifest)
  const products = ctx.state.steps['listening-redo-products'].result
  if (!redo || redo.baseRevisionId !== restore.revisionId || redo.bundleDigest !== restore.bundleDigest
    || digestJson(redo.retainedInputs) !== digestJson(retainedListeningInputs(ctx))
    || products?.inputDigest !== listeningProductDigest(ctx)
    || products.analysisDigest !== readJson(path.join(ctx.paperDir, PRODUCT_MANIFEST)).analysisDigest) {
    fail('listening-redo：保留输入或冻结输入已变化；重新运行 listening-redo')
  }
  assertListeningRedoProductBytes(ctx, redo.manifest, products)
  // Validate real source references, pagination, listening evidence and frozen bytes.
  buildLocalReviewProjection(ctx.paperDir, { requireAnalyses: true })
}

// Hydrated Candidates have sealed products, not local authoring stage history.
// Run only listening stages; never fabricate completion markers for absent stages.
export async function listeningRedo(ctx, args, {
  readStatus, execute = run, inputs = retainedListeningInputs, inputDigest = listeningProductDigest,
  ensureAsr = async () => {
    const audioSha256 = sha256(readFileSync(path.join(ctx.paperDir, 'materialization/listening-audio/playback.mp3')))
    const sidecar = path.join(ctx.paperDir, 'listening-review-v1.json')
    for (const file of existsSync(sidecar) ? readJson(sidecar).evidence : []) {
      if (file.kind !== 'asr_window' || !/^(?:Apple SpeechAnalyzer|Parakeet TDT)\//u.test(file.settings?.engine ?? '')) continue
      const evidence = path.join(ctx.paperDir, file.path)
      const bytes = readFileSync(evidence)
      if (sha256(bytes) !== file.sha256 || bytes.length !== file.byteLength) fail('保留的主转写证据 digest 不匹配')
      if (JSON.parse(bytes).audioSha256 === audioSha256 && !JSON.parse(bytes).error) return evidence
    }
    const completed = path.join(ctx.fast, PRIMARY_ASR_DIR, 'completed.json')
    if (existsSync(completed) && readJson(completed).audioSha256
      !== sha256(readFileSync(path.join(ctx.paperDir, 'materialization/listening-audio/playback.mp3')))) {
      if (alive(ctx.state.background[PRIMARY_ASR_DIR]?.pid)) fail('旧音频 ASR 仍在运行')
      archive(ctx, path.dirname(completed))
    }
    for (const name of startAsr(ctx)) {
      const ready = () => existsSync(path.join(ctx.fast, name, 'completed.json'))
        && !readJson(path.join(ctx.fast, name, 'completed.json')).error
        && readJson(path.join(ctx.fast, name, 'completed.json')).audioSha256
          === sha256(readFileSync(path.join(ctx.paperDir, 'materialization/listening-audio/playback.mp3')))
      if (!ready()) await waitBackground(ctx, name, ready)
    }
    return readJson(path.join(ctx.fast, PRIMARY_ASR_DIR, 'completed.json')).evidence
  },
  install = () => installListening(ctx), qa = () => pdfContactSheets(ctx),
} = {}) {
  if (args.includes('--redo-from')) fail('listening-redo 不接受 --redo-from')
  const originalManifest = await feedbackFix(ctx, args, readStatus, true)
  assertRetainedListeningFiles(ctx, originalManifest)
  const fix = ctx.state.data.feedbackFix
  if (!ctx.state.data.listeningRedo) {
    const retainedInputs = inputs(ctx)
    ctx.state.data.listeningRedo = { baseRevisionId: fix.baseRevisionId, bundleDigest: fix.bundleDigest,
      manifest: originalManifest, retainedInputs }
    for (const name of ['listening-redo-request', 'listening-redo-segment', 'listening-redo-install',
      'listening-redo-products', 'pdf-qa']) delete ctx.state.steps[name]
    save(ctx)
  }
  const redo = ctx.state.data.listeningRedo
  const staged = originalManifest.files.find(file => file.path === LISTENING_STAGED_ANALYSIS_FILE_NAME)
  if (staged && !redo.teachingDigest) {
    // The original file hash was verified before binding the unchanged teaching content.
    redo.teachingDigest = digestJson(mergeListeningSentenceAnalysis(readJson(path.join(ctx.paperDir, staged.path))))
    delete redo.retainedInputs[staged.path]
    save(ctx)
  }
  if (digestJson(inputs(ctx)) !== digestJson(ctx.state.data.listeningRedo.retainedInputs)) {
    fail('listening-redo：非听力输入已变化')
  }
  const request = path.join(ctx.fast, 'listening-review-request.json')
  await step(ctx, 'listening-redo-request', async () => {
    archive(ctx, request)
    return execute(ctx, 'prepare-listening-review', cli('review.mjs', 'prepare-listening-review', ctx.paperId, '--output', request))
  })
  await step(ctx, 'listening-redo-segment', async () => {
    const evidence = await ensureAsr()
    const result = await execute(ctx, 'listening-segment-v2', cli('listening-segment.mjs',
      '--paper-dir', ctx.paperDir, '--request', request, '--primary-evidence', evidence,
      '--output', path.join(ctx.fast, 'listening-segment-attempts')))
    ctx.state.data.listeningSegmentAttempt = result
    // Never retain an AI decision from a superseded attempt.
    delete ctx.state.steps['listening-sentences']
    archive(ctx, path.join(ctx.paperDir, 'listening-review-v1.json'))
    save(ctx)
    return result
  })
  await step(ctx, 'listening-redo-install', install)
  await refreshListeningSentences(ctx, { useAuthored: false })
  // Re-evaluate on resume, including after a fresh agent_asr_comparison.
  const digest = inputDigest(ctx)
  const manifest = path.join(ctx.paperDir, PRODUCT_MANIFEST)
  const bytes = existsSync(manifest) ? readFileSync(manifest) : null
  const frozen = bytes && JSON.parse(bytes)
  const sealed = originalManifest.files.find(file => file.path === PRODUCT_MANIFEST)
  const printChanged = frozen?.inputDigest !== digest
    && !(bytes && sealed && sha256(bytes) === sealed.sha256 && bytes.length === sealed.byteLength
      && matchesSealedPrintInputs({ rootDir: ctx.paperDir, inputDigest: digest, sealedFiles: originalManifest.files }))
  const analysisDigest = !printChanged && frozen?.analysisDigest !== undefined
    ? analysisPdfDigest(buildNck1ProductRefreshProjection(ctx.paperDir, { requireAnalyses: true }, hydratedEvidenceBase(ctx.paperDir)))
    : frozen?.analysisDigest
  const refreshAnalysis = !printChanged && frozen?.analysisDigest !== analysisDigest
  const previous = ctx.state.steps['listening-redo-products']?.result
  if (printChanged || refreshAnalysis || previous?.inputDigest !== digest || previous.analysisDigest !== analysisDigest) {
    delete ctx.state.steps['listening-redo-products']
    delete ctx.state.steps['pdf-qa']
  }
  const products = await step(ctx, 'listening-redo-products', async () => {
    const refrozen = printChanged || (previous?.inputDigest === digest && previous.refrozen === true)
    const analysisRefreshed = refreshAnalysis || (previous?.inputDigest === digest && previous.analysisRefreshed === true)
    if (!refrozen) assertRetainedListeningFiles(ctx, originalManifest, true, analysisRefreshed)
    if (printChanged || refreshAnalysis) {
      // Persist the permitted product changes before rendering so a retry can retain them.
      ctx.state.steps['listening-redo-products'].result = { inputDigest: digest, refrozen, analysisRefreshed }
      save(ctx)
      if (printChanged) archive(ctx, path.join(ctx.paperDir, 'products'))
      await execute(ctx, 'freeze', cli('freeze-products.mjs', '--paper-dir', ctx.paperDir, '--parallel'))
    }
    const currentBytes = readFileSync(manifest)
    const current = JSON.parse(currentBytes)
    if (((printChanged || refreshAnalysis) && current.inputDigest !== digest)
      || (refreshAnalysis && current.analysisDigest !== analysisDigest)) fail('listening-redo：PDF 冻结输入不匹配')
    return { inputDigest: digest, refrozen, analysisRefreshed, analysisDigest: current.analysisDigest,
      ...(analysisRefreshed && { manifestSha256: sha256(currentBytes) }) }
  })
  assertListeningRedoProductBytes(ctx, originalManifest, products)
  await step(ctx, 'pdf-qa', qa)
  if (digestJson(inputs(ctx)) !== digestJson(ctx.state.data.listeningRedo.retainedInputs)) {
    fail('listening-redo：非听力输入已变化')
  }
  // The redo moved cuts: re-judge them now, or submit would stop on a stale listening edge result.
  await recordingCheck(ctx)
  listeningEdgeCheck(ctx)
  say(`仅听力重做完成；目检后：fast-import.mjs submit ${ctx.paperId} --resolves ${fix.issues.join(',')}`)
}

export async function requestedRedo(ctx, name, profileVersion) {
  let profileUpdate
  if (profileVersion !== undefined) {
    const configPath = path.join(ctx.paperDir, 'config.json')
    const manifestPath = path.join(ctx.paperDir, 'universal-source-manifest.json')
    const config = readJson(configPath)
    const manifest = readJson(manifestPath)
    if (name !== 'materialize' || config.formatProfileBinding?.profileId !== 'zhejiang-legacy'
      || manifest.profileId !== 'zhejiang-legacy') fail('--profile-version requires Zhejiang --redo-from materialize')
    const binding = importFormatBinding('zhejiang-legacy', profileVersion)
    profileUpdate = { configPath, manifestPath, config, manifest, binding }
  }
  // An explicit redo must not erase submission evidence before finish sees it.
  if (STEP_ORDER.includes(name) && (!referencesCurrent(ctx)
    || STEP_ORDER.indexOf(name) <= STEP_ORDER.indexOf('pdf-qa')
    || (ctx.state.steps.push && STEP_ORDER.indexOf(name) <= STEP_ORDER.indexOf('push')))) {
    assertReferencesMutable(ctx)
  }
  redoFrom(ctx, name)
  if (profileUpdate) {
    const { configPath, manifestPath, config, manifest, binding } = profileUpdate
    writeJson(configPath, { ...config, formatProfileBinding: binding })
    writeJson(manifestPath, { ...manifest, formatProfileBinding: binding })
    ctx.state.data.formatProfileBinding = binding
    save(ctx)
  }
}

export async function startOcrGeneration(ctx, planPath, checkPlan = async () => run(ctx, 'check-ocr-generation',
  cli('review.mjs', 'check-ocr-generation', ctx.paperId, '--ocr-generation-plan', path.resolve(planPath)), { review: true })) {
  return withOcrReconcileLock(ctx, async () => {
    assertReferencesMutable(ctx)
    const operationPath = path.join(ctx.fast, 'ocr-generation-operation.json')
    if (existsSync(operationPath) && !readJson(operationPath).completedAt) fail('OCR_GENERATION_RECONCILIATION_REQUIRED: 已有未闭合新代操作；先只读对账，勿自动重放')
    if (!ctx.state.steps.compile?.finishedAt) fail('显式新代要求先完成 compile 并审查计划，不在执行计划时重新 compile')
    const plan = readJson(path.resolve(planPath))
    await checkPlan()
    for (const [file, digest] of [
      ['signals/agent-proofreading-receipt.json', plan.baseReceiptDigest],
      ['materialization/nck1-ocr-source-confirmation-v1.json', plan.baseConfirmationDigest],
    ]) {
      const installed = path.join(ctx.paperDir, file)
      if (existsSync(installed) && digestJson(readJson(installed)) !== digest) fail('本地旧 OCR 安装与计划不符；保留证据并对账')
    }
    // Use the existing publication-operation lock convention: retain it on
    // failure and never infer that a response loss means no remote mutation.
    mkdirSync(path.join(ctx.fast, 'ocr-generation.lock'), { mode: 0o700 })
    if (existsSync(operationPath)) archive(ctx, operationPath)
    writeJson(operationPath, { plan, startedAt: new Date().toISOString() }, 'wx')
    const stateSnapshot = path.join(ctx.work, 'superseded', `ocr-generation-${digestJson(plan).slice(7)}-state.json`)
    if (existsSync(stateSnapshot)) archive(ctx, stateSnapshot, 'prior-')
    writeJson(stateSnapshot, ctx.state, 'wx')
    redoFrom(ctx, 'ocr-review')
    for (const [index, file] of [
      path.join(ctx.paperDir, 'signals/agent-proofreading-receipt.json'),
      path.join(ctx.paperDir, 'materialization/nck1-ocr-source-confirmation-v1.json'),
      path.join(ctx.paperDir, 'materialization/agent-proofreading-receipt.json'),
      path.join(ctx.paperDir, 'canonical-evidence'),
      path.join(ctx.work, 'ocr-correction-entries.json'),
      path.join(ctx.work, 'materialization-edits.json'),
      ...['summaries-parts', 'group-notes.json', 'search-metadata-authored.json', 'search-metadata-authored-with-notes.json',
        'spelling-request.json', 'spelling-review.json', 'round2.json'].map(file => path.join(ctx.fast, file)),
    ].entries()) archive(ctx, file, `ocr-generation-${index}-`)
  })
}

// Source-relationship edits start after producer/presentation. Reuse the
// existing redo archive and Candidate/submission guards, retaining sealed OCR.
// No OCR generation, push/reuse or CAS behavior changes here.
export async function invalidateParagraphJoinDownstream(paperId, expectedMaterializationSha256) {
  const ctx = context(paperId)
  if (sha256(readFileSync(materializationPath(ctx))) !== expectedMaterializationSha256) {
    fail('Paragraph join Materialization changed after plan validation')
  }
  assertReferencesMutable(ctx)
  await requestedRedo(ctx, 'spelling')
  const retained = path.join(ctx.work, 'superseded',
    `${new Date().toISOString().replace(/[:.]/gu, '-')}-paragraph-join-materialization.json`)
  mkdirSync(path.dirname(retained), { recursive: true })
  copyFileSync(materializationPath(ctx), retained)
  setAsideWritingGivens(ctx)
  archive(ctx, path.join(ctx.paperDir, 'spelling-review-v1.json'))
  archive(ctx, path.join(ctx.paperDir, 'canonical-evidence'))
  // Joins change paragraph meaning while preserving IDs; require fresh authoring
  // instead of the matching-ID reuse intentionally retained by ordinary redo.
  for (const file of ['summaries-parts', 'group-notes.json', 'search-metadata-authored.json', 'search-metadata-authored-with-notes.json', 'round2.json']) {
    archive(ctx, path.join(ctx.fast, file))
  }
  return { retained, invalidatedFrom: 'spelling' }
}

// Explanation decisions change only reference capture, not the source Candidate
// or upstream authored summaries. Archive all reference drafts/inputs so old
// reference content cannot be installed with freshly bound digests.
export function assertExplanationFigureMutable(paperId, sourcePaths = {}) {
  const ctx = { ...context(paperId), ...sourcePaths }
  const stateFile = path.join(ctx.fast, 'state.json')
  ctx.state = existsSync(stateFile) ? readJson(stateFile) : { paperId, steps: {}, background: {}, data: {} }
  const operation = path.join(ctx.fast, 'ocr-generation-operation.json')
  if (existsSync(path.join(ctx.fast, 'ocr-generation.lock'))
    || (existsSync(operation) && !readJson(operation).completedAt)) {
    fail('OCR_GENERATION_RECONCILIATION_REQUIRED: unresolved OCR operation; retain evidence')
  }
  assertReferencesMutable(ctx)
}

export async function invalidateExplanationFigureDownstream(paperId, expectedMaterializationSha256) {
  const ctx = context(paperId)
  if (sha256(readFileSync(materializationPath(ctx))) !== expectedMaterializationSha256) {
    fail('Explanation figure Materialization changed during validation')
  }
  assertExplanationFigureMutable(paperId)
  await requestedRedo(ctx, 'source-references')
  for (const file of [path.join(ctx.work, 'source-references-draft.json'),
    path.join(ctx.fast, 'source-references-request.json'), path.join(ctx.fast, 'source-references-input.json')]) archive(ctx, file)
  return { invalidatedFrom: 'source-references' }
}

// asr-extra prints JSON for pipes and listening-redo has its own flow; neither writes next.json.
const NEXT_COMMANDS = new Set(['prep', 'after-proofread', 'finish', 'submit', 'preview-local', 'report', 'soft-publish', 'walk', 'lecture', 'cards', 'done-check'])

async function runCommand(command, paperId, args) {
  const ctx = context(paperId)
  if (!NEXT_COMMANDS.has(command)) return runCommandBody(ctx, command, args)
  // next.json is advisory: a failure to write it must never change the command's outcome.
  const record = (fields) => {
    try {
      writeNextFile(ctx.fast, { paperId, command, feed: nextFeed, workerRoles: ctx.state.data.workerRoles, ...fields })
      return true
    } catch (error) {
      console.error(`next.json 未写入：${error.message}`)
      return false
    }
  }
  try {
    await runCommandBody(ctx, command, args)
  } catch (error) {
    nextFeed.queue.length = 0
    if (error instanceof Stop) {
      for (const { stops: _stops, ...item } of error.details.stops ?? [{ message: error.message, ...error.details }]) {
        enqueue(nextFeed, { kind: 'judgement', tier: 'strong', ...item })
      }
      // Only a stop that names its resume command gets one; otherwise the message says what to run.
      setNext(nextFeed, error.details.resume ?? null)
      record({ status: 'blocked', message: error.message })
    } else {
      setNext(nextFeed, null)
      record({ status: 'failed', message: error.message, log: logFromMessage(error.message) })
    }
    throw error
  }
  if (record({ status: paperDone ? 'done' : 'ready' })) say(`next: ${path.relative(root, path.join(ctx.fast, 'next.json'))}`)
}

async function runCommandBody(ctx, command, args) {
  if (args.includes('--audio-transcript') && (command !== 'after-proofread'
    || !option(args, '--audio-transcript') || option(args, '--audio-transcript').startsWith('--'))) {
    fail('--audio-transcript <review.json> 仅用于 after-proofread')
  }
  if (args.includes('--profile-version') && (command !== 'after-proofread'
    || option(args, '--redo-from') !== 'materialize' || args.includes('--feedback-fix')
    || !option(args, '--profile-version') || option(args, '--profile-version').startsWith('--'))) {
    fail('--profile-version <16|17> requires after-proofread --redo-from materialize')
  }
  if (args.includes('--figures-checked') && command !== 'after-proofread') fail('--figures-checked 仅用于 after-proofread')
  if (args.includes('--drawings-checked') && command !== 'after-proofread') fail('--drawings-checked 仅用于 after-proofread')
  if (args.includes('--feedback-fix') && !['finish', 'listening-redo'].includes(command)) fail('--feedback-fix 仅用于 finish/listening-redo')
  if (args.includes('--ocr-generation-plan') && (command !== 'after-proofread' || args.includes('--redo-from'))) {
    fail('--ocr-generation-plan 仅用于 after-proofread，不能与 --redo-from 合用')
  }
  if (args.includes('--ocr-generation-plan') && (!option(args, '--ocr-generation-plan')
    || option(args, '--ocr-generation-plan').startsWith('--'))) fail('--ocr-generation-plan requires <plan.json>')
  const operationPath = path.join(ctx.fast, 'ocr-generation-operation.json')
  if (['reconcile-push', 'reconcile-ocr-generation'].includes(command) && (args.length !== 2 || args[0] !== '--failure-receipt' || !args[1] || args[1].startsWith('--'))) {
    fail(`Usage: fast-import.mjs ${command} <paperId> --failure-receipt <路径>`)
  }
  if ((existsSync(path.join(ctx.fast, 'ocr-generation.lock'))
    || (existsSync(operationPath) && !readJson(operationPath).completedAt)) && !['status', 'reconcile-ocr-generation'].includes(command)) {
    fail('OCR_GENERATION_RECONCILIATION_REQUIRED: 新代操作未闭合；仅可只读 status 对账，禁止重放或 redo')
  }
  if (option(args, '--redo-from') && !args.includes('--feedback-fix')) await requestedRedo(ctx,
    option(args, '--redo-from'), option(args, '--profile-version') ?? undefined)
  if (command === 'prep') await prep(ctx, args)
  else if (command === 'after-proofread') await afterProofread(ctx, args)
  else if (command === 'plan-ocr-generation') {
    const output = option(args, '--output'), reason = option(args, '--reason')
    if (!output || !reason) fail('plan-ocr-generation requires --reason and --output')
    say(JSON.stringify(await run(ctx, 'plan-ocr-generation', cli('review.mjs', 'plan-ocr-generation', ctx.paperId,
      '--reason', reason, '--output', path.resolve(output)), { review: true }), null, 2))
  }
  else if (command === 'finish') await finish(ctx, args)
  else if (command === 'listening-redo') await listeningRedo(ctx, args)
  else if (command === 'reconcile-push') say(JSON.stringify(await reconcilePush(ctx, option(args, '--failure-receipt')), null, 2))
  else if (command === 'reconcile-ocr-generation') say(JSON.stringify(await reconcileOcrGeneration(ctx, option(args, '--failure-receipt')), null, 2))
  else if (command === 'submit') await submit(ctx, args)
  else if (command === 'preview-local') await submit(ctx, [...args, '--local-preview'])
  else if (command === 'reopen') say(JSON.stringify(await reopenLocalPreview(ctx), null, 2))
  else if (command === 'report') await report(ctx, args)
  else if (command === 'soft-publish') await softPublish(ctx)
  else if (command === 'walk') await walkSoftPublished(ctx)
  else if (command === 'done-check') {
    if (args.some(arg => arg !== '--no-fix')) fail('Usage: fast-import.mjs done-check <paperId> [--no-fix]')
    if (!await doneCheck(ctx, { fix: !args.includes('--no-fix') })) fail('完工单有缺或过期的项，这份卷不算导完')
    paperDone = true
  }
  else if (command === 'lecture') await lecture(ctx, args)
  else if (command === 'cards') await cards(ctx)
  else if (command === 'status') status(ctx)
  else if (command === 'asr-extra') await asrExtra(ctx, args)
  else fail('Usage: fast-import.mjs <prep|after-proofread|finish|listening-redo|submit|preview-local|reopen|reconcile-push|report|soft-publish|walk|done-check|lecture|cards|status|asr-extra> <paperId> …')
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) try {
  const [command, paperId, ...args] = process.argv.slice(2)
  if (command === 'reopen' && args.length) fail('Usage: fast-import.mjs reopen <paperId>')
  const run = () => runCommand(command, paperId, args)
  const writesState = ['prep', 'after-proofread', 'finish', 'listening-redo', 'submit', 'preview-local', 'reopen',
    'reconcile-push', 'reconcile-ocr-generation', 'report', 'soft-publish', 'walk', 'done-check', 'lecture', 'cards', 'asr-extra'].includes(command)
  if ((!writesState || ['walk', 'done-check'].includes(command)) && args.some(arg => arg === '--redo-from' || arg.startsWith('--redo-from='))) {
    fail(`${command} 不接受 --redo-from`)
  }
  if (writesState) {
    const fast = path.join(workDirectory(paperId), 'fast')
    if (command === 'reopen' && !existsSync(path.join(fast, 'state.json'))) fail('reopen 需要已封存的本机 preview-local 记录')
    await withReviewPaperLock(path.join(fast, 'review-state.lock'), run)
  } else await run()
} catch (error) {
  if (error instanceof Stop) {
    console.error(`\n需要处理：${error.message}`)
    process.exitCode = 2
  } else {
    console.error(error.message)
    process.exitCode = 1
  }
}
