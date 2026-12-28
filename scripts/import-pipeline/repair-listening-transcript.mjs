#!/usr/bin/env node
import { deepStrictEqual } from 'node:assert'
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { finalizeContentSubject, finalizeInventory, finalizeProjection } from '../../server/import-review/finalizeComputation.mjs'
import { validateAgentOcrCorrectionReceipt } from '../../server/import-review/importReviewStore.mjs'
import { NCK1_STAGED_ANALYSIS_FILES } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { buildNck1ProductRefreshProjection, buildNck1SealedReviewProjection, loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { LISTENING_STAGED_ANALYSIS_FILE_NAME, mergeListeningSentenceAnalysis } from '../../server/paper-import-ai/analyzeListening.mjs'
import { LISTENING_REVIEW_FILE, listeningReviewSubject, RETAINED_LISTENING_NAVIGATION } from '../../server/paper-import/listeningReview.mjs'
import { LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../server/paper-import/sourceReferenceSemantics.mjs'
import { SOURCE_REFERENCES_FILE } from '../../server/paper-import/sourceReferences.mjs'
import { SPELLING_REVIEW_FILE, verifyListeningEditOccurrences } from '../../server/paper-import/spellingReview.mjs'
import { importCanonicalCandidate } from '../../shared/paper-canonical/compiler.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { freezeWithReplan } from './lib-freeze-replan.mjs'
import { listeningWordsUnderSpeakers, replacedListeningEdits } from './lib-listening-words-under-speakers.mjs'
import { alignReviewedListeningSentences, clippedWords } from './listening-sentence-align.mjs'
import { assertNoOldWording } from './lib-listening-old-wording.mjs'
import { assertTranslationsKept, connectedSpeechToRelabel, listeningOptionTexts } from './lib-listening-text-edits.mjs'
import { openMessage, refreshRecordingCheck } from './listening-recording-check.mjs'
import { LISTENING_RECORDING_CHECK_FILE } from '../../server/paper-import/listeningRecordingCheckFile.mjs'
import { hydratedEvidenceBase, hydrateReviewRevision, prepareReviewPush, reviewCandidate,
  uploadReviewBundle, withLocalReviewEvidence } from './review.mjs'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
const editKey = ({ segmentId, start, before, after }) => digestJson({ segmentId, start, before, after })
const transcriptText = ({ listening, ...source }) => ({
  ...source, listening: { ...listening, transcript: listening.transcript.map(({ text, ...segment }) => segment) },
})
const boundSidecars = ['paragraph-summaries-v1.json', 'public-search-metadata-v1.json',
  'agent-ocr-correction-report-v2.json', 'pagination-plan.json', SOURCE_REFERENCES_FILE]

/**
 * Segments this command leaves alone although `authored` words their lecture differently: only the edited segments
 * take the authored lecture. Four rewritten 浙江 lectures lost most of their new text here unnoticed (BUB-682, 12-24).
 */
export function lectureLeftOut(before, authored, changedSegments) {
  // Everything counts, so a field added later does too, except what every command works out again.
  const words = (lecture, id) => {
    const { sentences = [], ...material } = lecture.materials?.[id] ?? {}
    return { ...material, sentences: sentences.map(({ id: _id, utf16Start, utf16End, passes, zh, ...sentence }) => ({ ...sentence, zh: zh ?? null })),
      questions: (material.questionIds ?? []).map(question => lecture.questions?.[question]) }
  }
  return Object.keys(before.materials).filter(id => !changedSegments.has(id) && authored.materials?.[id]
    && !isDeepStrictEqual(words(before, id), words(authored, id)))
}

/** Returns the sentences left without a translation, so the caller can say which ones need one. */
export function refreshAnalysis(bundle, materialization, aligned, changedSegments, speakerSegments, replacement) {
  const file = path.join(bundle, LISTENING_STAGED_ANALYSIS_FILE_NAME)
  if (!existsSync(file)) return []
  const analysis = readJson(file)
  const authored = replacement ? readJson(replacement) : analysis
  const translatedSpeakerSegments = new Set()
  const translatedSegments = new Set()
  for (const { segmentId, text } of materialization.listening.transcript) {
    const material = analysis.materials[segmentId]
    if (!changedSegments.has(segmentId) || !material) continue
    const next = structuredClone(authored.materials?.[segmentId])
    if (!next) throw new Error(`${segmentId} 缺少修订后的听力讲评`)
    if (material.sentences?.some(sentence => sentence.zh?.trim())) {
      translatedSegments.add(segmentId)
      if (speakerSegments.has(segmentId)) translatedSpeakerSegments.add(segmentId)
    }
    // A sentence ID and span are meaningful only within their exact transcript.
    const sentences = aligned.find(segment => segment.segment === segmentId)?.sentences ?? []
    // Published sentences omit the speaker of an unlabelled passage; the aligner writes null.
    const same = (a, b) => a.en === b.en && (a.speaker ?? null) === (b.speaker ?? null)
    const translated = next.sentences ?? []
    const currentTranscript = next.transcript === text
    next.sentences = sentences.flatMap(sentence => {
      const matches = translated.filter(row => same(row, sentence))
      const positioned = currentTranscript ? matches.filter(row => row.id === sentence.id
        && row.utf16Start === sentence.utf16Start && row.utf16End === sentence.utf16End) : []
      if (positioned.length) return positioned.length === 1 && positioned[0].zh
        ? [{ id: sentence.id, zh: positioned[0].zh }] : []

      // Older drafts can omit offsets or refer to a previous transcript.
      // Only carry over translations with a unique text and speaker on both sides.
      const [row] = matches
      return matches.length === 1 && row.zh
        && (!currentTranscript || (row.utf16Start === undefined && row.utf16End === undefined))
        && sentences.filter(other => same(other, sentence)).length === 1
        ? [{ id: sentence.id, zh: row.zh }] : []
    })
    analysis.materials[segmentId] = { ...next, transcript: text }
    for (const id of material.questionIds) {
      const question = authored.questions[id]
      if (!text.includes(question?.evidence?.quote)) {
        throw new Error(`${id} 引文已失效。请用 --analysis 提供修订后的完整听力讲解。`)
      }
      analysis.questions[id] = question
    }
  }
  const merged = mergeListeningSentenceAnalysis(analysis, aligned)
  for (const id of translatedSpeakerSegments) {
    const sentences = merged.materials[id].sentences
    if (!sentences?.length || sentences.some(sentence => !sentence.zh)) {
      throw new Error(`${id} 的修订讲评缺少逐句译文。请通过 --analysis 补齐。`)
    }
  }
  for (const [id, material] of Object.entries(analysis.materials)) {
    if (!changedSegments.has(id) && !material.sentences) delete merged.materials[id].sentences
  }
  writeJson(file, merged)
  // A segment whose sentences could not be aligned loses them all.
  return [...translatedSegments].flatMap(segmentId => (merged.materials[segmentId].sentences
    ?? [{ id: '整段', en: merged.materials[segmentId].transcript }])
    .filter(sentence => !sentence.zh).map(({ id, en }) => ({ segmentId, id, en })))
}

async function prepare({ paper, revision, edits, analysis, 'analysis-dir': analysisDir, 'work-dir': workDir, 'sealed-dir': sealedDir, 'recording-check': recordingCheck, 'old-wording': oldWording }) {
  const work = path.resolve(workDir)
  const sealed = sealedDir ? path.resolve(sealedDir) : path.join(work, 'sealed')
  const bundle = path.join(work, 'bundle')
  mkdirSync(work, { mode: 0o700 })
  if (!sealedDir) {
    const latest = await reviewCandidate(paper)
    if (latest?.id !== revision) throw new Error(`最新 Candidate 为 ${latest?.id ?? '无'}，请重新核对更正`)
    await hydrateReviewRevision(latest, sealed)
  }
  const evidenceBase = hydratedEvidenceBase(sealed)
  const base = evidenceBase?.revision
  if (base?.id !== revision || base.paperId !== paper) throw new Error('封存基线与指定卷或 revision 不符')
  for (const file of base.manifest.files) {
    const bytes = readFileSync(path.join(sealed, file.path))
    if (bytes.length !== file.byteLength || sha256(bytes) !== file.sha256) throw new Error(`封存文件已变化：${file.path}`)
  }
  cpSync(sealed, bundle, { recursive: true, force: false, errorOnExist: true })
  if (recordingCheck) copyFileSync(recordingCheck, path.join(bundle, LISTENING_RECORDING_CHECK_FILE))
  if (analysisDir) {
    if (!lstatSync(bundle).isDirectory()) throw new Error('讲评覆盖必须在副本目录内进行')
    const allowed = new Set(NCK1_STAGED_ANALYSIS_FILES.map(({ path }) => path))
    const names = readdirSync(analysisDir)
    if (!names.length) throw new Error('--analysis-dir 不能为空目录')
    for (const name of names) {
      if (!allowed.has(name) || !base.manifest.files.some(file => file.path === name)
        || !lstatSync(path.join(analysisDir, name)).isFile()) {
        throw new Error(`只接受封存基线已有的非听力讲评文件：${name}`)
      }
      if (!lstatSync(path.join(bundle, name)).isFile()) {
        throw new Error(`待覆盖讲评必须是副本目录内的普通文件：${name}`)
      }
    }
    for (const name of names) {
      copyFileSync(path.join(analysisDir, name), path.join(bundle, name))
    }
  }
  const before = analysisDir
    ? buildNck1ProductRefreshProjection(bundle, {
        requireAnalyses: true, expectedCandidateDigest: base.candidateDigest, replayReferencesFromRevisionId: base.id,
      }, evidenceBase)
    : buildNck1SealedReviewProjection(sealed, base, { requireAnalyses: true })
  if (!before.reviewedListening) throw new Error('封存基线缺少已审听力段界')
  const { listeningEdits } = readJson(edits)
  if (!Array.isArray(listeningEdits) || !listeningEdits.length) throw new Error('缺少 listeningEdits')
  const spellingPath = path.join(bundle, SPELLING_REVIEW_FILE)
  if (!existsSync(spellingPath)) throw new Error('封存基线缺少已完成的 spelling-review-v1.json')
  const spelling = readJson(spellingPath)
  const existing = new Set((spelling.listeningEdits ?? []).map(editKey))
  const newEdits = listeningEdits.filter(edit => !existing.has(editKey(edit)))
  if (!newEdits.length) throw new Error('这些更正已经存在于封存基线')
  const speakerSegments = new Set(newEdits.filter(edit => edit.scope === 'speaker').map(edit => edit.segmentId))
  if (speakerSegments.size && existsSync(path.join(bundle, LISTENING_STAGED_ANALYSIS_FILE_NAME)) && !analysis) {
    throw new Error('更正说话人时请用 --analysis 提供修订后的完整听力讲评')
  }
  const baseReview = before.reviewedListening.review
  verifyListeningEditOccurrences(Buffer.from(JSON.stringify({ listeningEdits: newEdits })), baseReview, () => baseReview)
  const stored = spelling.listeningEdits ?? []
  for (const { edit, olds } of replacedListeningEdits(stored, newEdits)) {
    console.error(`${edit.segmentId} 换掉旧更正。旧：${olds.map(old => `「${old.before}」→「${old.after}」`).join('、')}；新：「${edit.before}」→「${edit.after}」`)
  }
  spelling.listeningEdits = listeningWordsUnderSpeakers(stored, newEdits)
  writeJson(spellingPath, spelling)
  const loaded = loadNck1ReviewSource(bundle)
  deepStrictEqual(transcriptText(loaded.materialization), transcriptText(before.materialization))
  const { candidate, issues } = withLocalReviewEvidence(bundle, () => importCanonicalCandidate(
    loaded.sourceInput, undefined, { materializationAuthorityRef: before.consumption.authorityRef },
  ))
  if (!candidate || issues.length) throw new Error(issues[0]?.message ?? '无法重建 Candidate')
  const review = { ...before.reviewedListening.review, subject: listeningReviewSubject(loaded, candidate),
    method: RETAINED_LISTENING_NAVIGATION }
  writeJson(path.join(bundle, LISTENING_REVIEW_FILE), review)
  const binding = { sourceDigest: candidate.source.sha256, candidateDigest: candidate.candidateDigest }
  for (const file of boundSidecars) {
    const target = path.join(bundle, file)
    if (!existsSync(target)) continue
    const bytes = readFileSync(target)
    const sidecar = JSON.parse(bytes.toString('utf8'))
    if (file === SOURCE_REFERENCES_FILE && !Object.hasOwn(sidecar, 'producerVersion')
      && /^source-references-v[1-5]$/u.test(sidecar.schemaVersion)) {
      // The sealed projection above has already replayed these exact bytes as v17.
      const descriptor = base.manifest.files.find(entry => entry.path === file)
      if (!descriptor || bytes.length !== descriptor.byteLength || sha256(bytes) !== descriptor.sha256) {
        throw new Error(`封存文件已变化：${file}`)
      }
      sidecar.producerVersion = LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION
    }
    writeJson(target, { ...sidecar, ...binding, ...(file === SOURCE_REFERENCES_FILE
      ? { materializationDigest: digestJson(loaded.materialization) } : {}) })
  }
  const aligned = alignReviewedListeningSentences(loaded.materialization, review, file => readJson(path.join(bundle, file)))
  for (const segmentId of speakerSegments) {
    if (!aligned.some(segment => segment.segment === segmentId && !segment.degraded)) {
      throw new Error(`说话人更正后无法重建逐句时标：${segmentId}`)
    }
  }
  writeJson(path.join(work, 'alignment.json'), aligned)
  const changedSegments = new Set(newEdits.map(({ segmentId }) => segmentId))
  const lectureNotCarried = analysis && existsSync(path.join(bundle, LISTENING_STAGED_ANALYSIS_FILE_NAME))
    ? lectureLeftOut(readJson(path.join(bundle, LISTENING_STAGED_ANALYSIS_FILE_NAME)), readJson(analysis), changedSegments) : []
  const untranslated = refreshAnalysis(bundle, loaded.materialization, aligned, changedSegments, speakerSegments, analysis)
  const listeningIn = directory => path.join(directory, LISTENING_STAGED_ANALYSIS_FILE_NAME)
  let keptWording = []
  if (existsSync(listeningIn(bundle))) {
    const lectures = [sealed, bundle].map(directory => readJson(listeningIn(directory)))
    assertTranslationsKept(...lectures)
    keptWording = assertNoOldWording(...lectures, listeningOptionTexts(loaded.materialization), oldWording ? readJson(oldWording) : [])
    if (keptWording.length) writeJson(path.join(work, 'kept-old-wording.json'), keptWording)
  } else if (oldWording) throw new Error('这份卷没有听力讲评，用不上 --old-wording')
  // Beside the work folder, which each run starts empty: reasons and what the engines heard are kept.
  const checkDir = `${work}.recording-check`
  const compared = await refreshRecordingCheck({ paperDir: bundle, work: checkDir, base: evidenceBase, log: line => console.error(line) })
  if (compared.open.length) throw new Error(openMessage(compared.open, checkDir))
  if (existsSync(path.join(bundle, 'products'))) renameSync(path.join(bundle, 'products'), path.join(work, 'previous-products'))
  const { replanned } = freezeWithReplan(bundle)
  if (replanned.length) console.log(`这几款原来的手工排版放不下了，改用自动排版：${replanned.join('、')}`)
  const { manifest } = prepareReviewPush(bundle, { expectedBaseRevisionId: base.id })
  const local = { ...manifest, manifest, id: 'rev-local-transcript-repair', reviewKind: 'candidate',
    rendererBuildId: manifest.producerBuildId, evidenceBase: { revision: base, directory: sealed } }
  const finalized = finalizeProjection(bundle, local)
  deepStrictEqual(finalized.reviewedListening.review.groups, before.reviewedListening.review.groups)
  deepStrictEqual(finalized.paperAsset.answerKey, before.paperAsset.answerKey)
  deepStrictEqual(finalized.paperAsset.content.questions, before.paperAsset.content.questions)
  if (finalized.ocrCorrectionReport) {
    validateAgentOcrCorrectionReceipt(finalized.ocrCorrectionReport,
      readJson(path.join(sealed, 'signals', 'agent-proofreading-receipt.json')),
      JSON.parse(Buffer.from(finalized.sourceInput.materializationBytes).toString('utf8')))
  }
  deepStrictEqual(finalizeInventory(bundle, local, finalized),
    manifest.files.map(file => `${file.path}\0${file.mediaType}\0${file.role}`).sort())
  const subject = finalizeContentSubject(bundle, local, finalized)
  if (!subject.ok) throw new Error(`本地 finalize 无法封存：${subject.reasonCode}`)
  writeJson(path.join(work, 'manifest.json'), manifest)
  if (untranslated.length) {
    console.error(`这 ${untranslated.length} 句线上本来就没有逐句译文，可以通过 --analysis 补上，整段译文也要一起核对：\n${
      untranslated.map(({ segmentId, id, en }) => `${segmentId} ${id} ${en}`).join('\n')}`)
  }
  writeJson(path.join(work, 'lecture-not-carried.json'), lectureNotCarried)
  if (lectureNotCarried.length) console.error(notCarriedMessage(lectureNotCarried))
  // Every segment's times are worked out again, so more than the edited ones can be here.
  const relabelConnectedSpeech = existsSync(listeningIn(bundle)) ? connectedSpeechToRelabel(readJson(listeningIn(sealed)), readJson(listeningIn(bundle))) : []
  writeJson(path.join(work, 'relabel-connected-speech.json'), relabelConnectedSpeech)
  console.log(JSON.stringify({ paperId: paper, expectedBaseRevisionId: base.id, ...binding,
    alignment: aligned.map(({ segment, degraded, reasons, sentences }) => ({ segment, degraded, reasons, sentences: sentences.length })),
    ...(clippedWords(aligned).length ? { clippedWords: clippedWords(aligned) } : {}), untranslated, relabelConnectedSpeech, ...(lectureNotCarried.length ? { lectureNotCarried } : {}), ...(keptWording.length ? { keptWording } : {}), status: 'local_finalized' }, null, 2))
}

const notCarriedMessage = segments => `这几段没改英文，--analysis 里改过的讲解没有带上：${segments.join('、')}。`
  + '本版 --push 之后先别发布：对新版本跑 lecture-redo.mjs prepare，把同一份讲解放成 listening-unit 的草稿，merge --only listening-unit、push，再发布一次。'

async function main() {
  const { values: options } = parseArgs({ options: {
    paper: { type: 'string' }, revision: { type: 'string' }, edits: { type: 'string' },
    analysis: { type: 'string' }, 'analysis-dir': { type: 'string' },
    'work-dir': { type: 'string' }, 'sealed-dir': { type: 'string' },
    'recording-check': { type: 'string' }, 'old-wording': { type: 'string' }, 'dry-run': { type: 'boolean' }, push: { type: 'boolean' },
  } })
  if (!options['work-dir'] || Boolean(options.push) === Boolean(options['dry-run'])) {
    throw new Error('用法：repair-listening-transcript.mjs --work-dir DIR (--dry-run --paper ID --revision REV --edits JSON [--analysis JSON] [--analysis-dir DIR] [--sealed-dir DIR] [--recording-check FILE] [--old-wording FILE] | --push)')
  }
  if (options.push) {
    const work = path.resolve(options['work-dir'])
    const manifest = readJson(path.join(work, 'manifest.json'))
    if ((await reviewCandidate(manifest.paperId))?.id !== manifest.expectedBaseRevisionId) {
      throw new Error('最新 Candidate 已变化，请从新基线重做')
    }
    const result = await uploadReviewBundle(path.join(work, 'bundle'), manifest, path.join(work, 'upload-timeline.jsonl'))
    console.log(JSON.stringify({ revisionId: result.revision.id }))
    const notCarried = path.join(work, 'lecture-not-carried.json')
    const segments = existsSync(notCarried) ? readJson(notCarried) : []
    if (segments.length) console.error(notCarriedMessage(segments))
  } else {
    if (!options.paper || !options.revision || !options.edits) throw new Error('dry-run 需要 --paper、--revision 和 --edits')
    await prepare(options)
  }
}

if (import.meta.main) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
