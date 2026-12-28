#!/usr/bin/env node
import { deepStrictEqual } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { finalizeContentSubject, finalizeInventory, finalizeProjection } from '../../server/import-review/finalizeComputation.mjs'
import { validateAgentOcrCorrectionReceipt } from '../../server/import-review/importReviewStore.mjs'
import { buildNck1AnalysisGroup, groupPictureIds, NCK1_LISTENING_STAGED_ANALYSIS, NCK1_STAGED_ANALYSIS_FILES, validateNck1StagedAnalysis } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { buildNck1SealedReviewProjection } from '../../server/import-review/revisionProjection.mjs'
import { buildClozeAnalysisMessages } from '../../server/paper-import-ai/analyzeCloze.mjs'
import { deriveClozeLegacyFields } from '../../server/paper-import-ai/clozeMainLine.mjs'
import { deriveSevenChoicesLegacyFields } from '../../server/paper-import-ai/sevenChoicesTeaching.mjs'
import { buildGrammarFillAnalysisMessages } from '../../server/paper-import-ai/analyzeGrammarFill.mjs'
import { buildListeningAnalysisAgentRequest } from '../../server/paper-import-ai/analyzeListening.mjs'
import { buildNarrativeContinuationStagedAnalysisContract } from '../../server/paper-import-ai/analyzeNarrativeContinuation.mjs'
import { buildReadingAnalysisMessages } from '../../server/paper-import-ai/analyzeReading.mjs'
import { buildSevenChoicesAnalysisMessages } from '../../server/paper-import-ai/analyzeSevenChoices.mjs'
import { buildApplicationStagedAnalysisContract } from '../../server/paper-import-ai/applicationWritingWorkflow.mjs'
import { projectEffectiveAnswers } from '../../server/paper-import/answerCorrections.mjs'
import { PRODUCT_MANIFEST } from '../../server/paper-import/frozenProducts.mjs'
import { cloneJson, digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { analysisPdfDigest } from './lib-fast-products.mjs'
import { labelNewLecture } from './lib-grammar-label.mjs'
import { SEARCH_METADATA_FILE } from './lib-search-metadata-replay.mjs'
import { mergeReviewedListeningAnalysis } from './lib-listening-analysis.mjs'
import { assertTranslationsKept, connectedSpeechToRelabel, editListeningTexts, listeningOptionTexts, refreshSentenceTimes } from './lib-listening-text-edits.mjs'
import { alignReviewedListeningSentences, clippedWords } from './listening-sentence-align.mjs'
import { readUploadReceipt, writeUploadReceipt } from './lib-review-upload.mjs'
import { hydrateReviewRevision, hydratedEvidenceBase, prepareReviewPush, reviewCandidate, uploadReviewBundle } from './review.mjs'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' })
const run = (name, ...args) => execFileSync(process.execPath, [path.join(import.meta.dirname, name), ...args], { stdio: 'inherit' })
const analysisPdf = 'products/analysis.pdf'
const objectiveBuilders = {
  reading: buildReadingAnalysisMessages, 'seven-choices': buildSevenChoicesAnalysisMessages,
  cloze: buildClozeAnalysisMessages, 'grammar-fill': buildGrammarFillAnalysisMessages,
}
const writingContracts = {
  application: buildApplicationStagedAnalysisContract,
  continuation: buildNarrativeContinuationStagedAnalysisContract,
}
// `merge` ends with this when a draft is at fault, so its caller can hand the draft back to its writer.
export const LECTURE_DRAFT_REJECTED_EXIT = 65
class DraftRejected extends Error {}
function judgeDraft(key, judge) {
  try { return judge() } catch (error) { throw new DraftRejected(`讲评草稿不合格（${key}）：${error.message}`, { cause: error }) }
}
const teachingSchema = readFileSync(new URL('../../schemas/paper-import/objective-teaching-content-v1.schema.json', import.meta.url), 'utf8').trim()
const stagedKey = source => source.writingTask?.taskType ?? {
  'seven-choices': 'seven', 'grammar-fill': 'grammar',
}[source.slotId] ?? source.slotId.replace('.', '-')
const range = numbers => numbers.length ? `${Math.min(...numbers)}–${Math.max(...numbers)}` : '写作任务'
const draftName = (base, key) => `${base.paperId}__${base.id.slice(4, 12)}__${key}.json`

function checkDraftIdentity(draft, request, base) {
  const { material } = request.sourceGroup
  const groupId = material.group?.groupId ?? material.groupId
  const questionIds = new Set(Object.keys(request.authoritativeAnswers))
  const expected = { paperId: base.paperId, baseRevisionId: base.id, groupId }
  function visit(value) {
    if (!value || typeof value !== 'object') return
    for (const [key, entry] of Object.entries(value)) {
      if (Object.hasOwn(expected, key) && entry !== expected[key]
        || key === 'questionId' && !questionIds.has(entry)
        || key === 'questionIds' && (!Array.isArray(entry) || entry.some(id => !questionIds.has(id)))
        || key === 'targetGroups' && (!Array.isArray(entry) || entry.some(id => id !== groupId))) {
        throw new Error(`草稿身份与请求不一致：${request.group}.${key}`)
      }
      visit(entry)
    }
  }
  visit(draft)
}

export function draftsForMerge(work, base, requested, only) {
  const directory = path.join(work, 'drafts')
  const filenames = new Set(readdirSync(directory).filter(file => file.endsWith('.json')))
  const known = new Set(requested.map(({ key }) => draftName(base, key)))
  for (const file of filenames) {
    if (!known.has(file)) throw new DraftRejected(`草稿文件名与本次请求不符：${file}`)
  }
  const selected = only === undefined ? requested : only.split(',').map(name => {
    const descriptor = requested.find(({ key, path: output }) =>
      [key, output, draftName(base, key)].includes(name.trim()))
    if (!descriptor) throw new Error(`--only 项不在本次请求中：${name}`)
    return descriptor
  })
  if (!selected.length || new Set(selected).size !== selected.length) throw new Error('没有选中题组或 --only 有重复项')
  const missing = selected.map(({ key }) => draftName(base, key)).filter(file => !filenames.has(file))
  if (missing.length) throw new DraftRejected(`缺少草稿：${missing.join(', ')}`)
  return selected.map(({ key, path: output, request }) => {
    const draftPath = path.join(directory, draftName(base, key))
    const saved = readJson(path.join(work, 'requests', `${key}.request.json`))
    if (saved.baseRevisionId !== base.id || saved.group !== key || saved.draftPath !== draftPath
      || !lstatSync(draftPath).isFile()) {
      throw new Error(`草稿路径或请求基线不一致：${key}`)
    }
    if (!isDeepStrictEqual(saved.sourceGroup, cloneJson(request.sourceGroup))
      || !isDeepStrictEqual(saved.authoritativeAnswers, cloneJson(request.authoritativeAnswers))) {
      throw new Error(`请求内容与当前 Candidate 不一致：${key}。请在新的工作目录运行 prepare。`)
    }
    const bytes = readFileSync(draftPath)
    const draft = judgeDraft(key, () => {
      const value = JSON.parse(bytes)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('草稿不是一个 JSON 对象')
      checkDraftIdentity(value, request, base)
      return value
    })
    return { key, output, request, bytes, draft }
  })
}

// The seven-choice and cloze prompts tell the writer to leave out the fields the
// server derives (optionFit.fitSummary, correctFit.reason and the like); the stored
// analysis carries them, as the provider path writes them before it validates.
export function completeStagedDraft(key, draft, request) {
  if (key !== 'seven' && key !== 'cloze') return null
  const analysis = structuredClone(draft)
  if (key === 'seven') deriveSevenChoicesLegacyFields(analysis, request.sourceGroup.material.group)
  else deriveClozeLegacyFields(analysis)
  return analysis
}

// The page shows the official essay a writing lecture carries: the printed essay paragraphs, not the
// raw answer field, which can hold scoring rules or the next section of the answer sheet (BUB-655).
export function withPrintedEssay(draft, request, printed = {}) {
  const essay = printed[request.sourceGroup.material.group?.groupId]
  const raw = request.authoritativeAnswers.officialModelAnswer
  // null: the source field is empty but the sealed references hold the essay (BUB-693).
  return essay && (raw || raw === null) ? { ...draft, officialModelAnswer: essay } : null
}

// A merged lecture used as the next draft already carries that essay; the staged checks know only the
// raw field, so it is taken off here and stored again after them. Any other text stays and is refused.
export function withoutPrintedEssay(draft, request, printed = {}) {
  const essay = printed[request.sourceGroup.material.group?.groupId]
  if (!essay || draft.officialModelAnswer !== essay) return draft
  const { officialModelAnswer: _, ...authored } = draft
  return authored
}

// One Chinese phrase in the translation of one listening material, changed without re-authoring the
// listening lecture: a stored one may predate rules a new draft must pass (BUB-655). Every other byte stays.
export function fixListeningTranslation(bytes, fix) {
  const fields = ['materialId', 'before', 'after', 'reason']
  if (!fix || !isDeepStrictEqual(Object.keys(fix).sort(), [...fields].sort())
    || fields.some(field => typeof fix[field] !== 'string' || !fix[field].trim())) {
    throw new Error(`听力译文更正只能有 ${fields.join('、')} 四项，都要写`)
  }
  const { materialId, before, after } = fix
  if (before === after) throw new Error('听力译文更正的改前、改后相同')
  if (/["\\\p{Cc}\p{Script=Latin}]/u.test(before + after)) throw new Error('听力译文更正只改中文，不能带英文字母、引号或换行')
  const text = Buffer.from(bytes).toString('utf8')
  const analysis = JSON.parse(text)
  const translation = analysis.materials?.[materialId]?.translationZh
  if (typeof translation !== 'string') throw new Error(`没有这段听力译文：${materialId}`)
  const hits = text.split(before).length - 1
  if (hits !== 1 || !translation.includes(before)) {
    throw new Error(`「${before}」在听力讲评里要恰好一处，且在 ${materialId} 的译文里；现有 ${hits} 处`)
  }
  const fixed = Buffer.from(text.replace(before, () => after))
  const expected = structuredClone(analysis)
  expected.materials[materialId].translationZh = translation.replace(before, () => after)
  deepStrictEqual(JSON.parse(fixed), expected, '听力讲评里还有别处变化')
  return fixed
}

function listening(directory, projection) {
  return alignReviewedListeningSentences(projection.materialization, projection.reviewedListening.review,
    file => readJson(path.join(directory, file)))
}

// A line given back to the prompt must not stay in the group's stored copy of the box (BUB-655).
// Other reviews leave that copy alone: changing it would make drafts already written look out of date.
export const givenWentToPrompt = ({ writingGivens }, groupId) =>
  writingGivens?.find(entry => entry.groupId === groupId)?.placed?.some(({ role }) => role === 'prompt') ?? false

// The fixed text of a writing box as the paper now prints it: lines the writing-givens review placed
// (BUB-615) or settled from the prompt (BUB-558, BUB-655) come before what the import stored.
export function writingGivenLines({ writingGivens, candidate }, source) {
  const reviewed = writingGivens?.find(({ groupId }) => groupId === source.groupId)
  if (reviewed?.givens) return reviewed.givens.map(({ role, text }) => ({ role, text }))
  if (!reviewed) return source.writingTask.givenSkeleton ?? []
  const placed = candidate.interpretation.groups.find(({ groupId }) => groupId === source.groupId)
  return (placed.variant.givenSkeleton.parts ?? []).map(({ role, blockRef }) => ({ role,
    text: placed.content.blocks.find(({ nodeId }) => nodeId === blockRef).inlines.map(({ text }) => text ?? '').join('') }))
}

export function buildLectureGroupRequest(projection, source, order, key) {
  const { candidate, consumption, materialization, paperAsset } = projection
  const paper = { paperId: projection.paperId, sourceAssetVersion: consumption.sourceAssetVersion,
    sourceFilename: 'nck1-source-materialization-v1.json', sourceHash: projection.sourceDigest }
  const group = buildNck1AnalysisGroup(paperAsset, source, order, materialization.media,
    { candidate, materialization, paragraphJoins: projection.paragraphJoins })
  const material = { paper, group }
  let authoritativeAnswers
  let outputContract
  if (source.writingTask) {
    const { writingTaskId } = paperAsset.content.groups[source.groupId]
    material.writingTask = { ...paperAsset.content.writingTasks[writingTaskId] }
    const given = writingGivenLines(projection, source)
    if (givenWentToPrompt(projection, source.groupId)) group.applicationGiven = given.length ? given : null
    if (key === 'application' && given.length) {
      const isBottom = item => ['closing', 'signature'].includes(item.role)
      material.writingTask.applicationGiven = {
        top: given.filter(item => !isBottom(item)).map(item => item.text),
        bottom: given.filter(isBottom).map(item => item.text),
      }
    }
    authoritativeAnswers = { officialModelAnswer: material.writingTask.officialModelAnswer ?? null }
    outputContract = writingContracts[key]()
  } else {
    authoritativeAnswers = Object.fromEntries(group.questions.map(({ id, answerKey }) =>
      [id, { questionId: id, answer: answerKey }]))
    const [system] = objectiveBuilders[source.family](material)
    outputContract = `${system.content}\n\nExact required groups[groupId].teachingContent JSON Schema:\n${teachingSchema}`
    if (group.paragraphs.some(paragraph => paragraph.sourceFragments)) {
      outputContract += '\nUse paragraphs[].id and offsets into paragraphs[].text for evidence. sourceFragments records the original page locations.'
    }
  }
  return { group: key, sourceGroup: { groupKey: key, material }, authoritativeAnswers, outputContract }
}

// Which pictures the group shows, by content: a re-cropped or redrawn picture keeps its mediaId, and a
// lecture written on the old one has to be written again.
export function lecturePictures(source, media = []) {
  const ids = new Set(groupPictureIds(source))
  return media.filter(({ mediaId }) => ids.has(mediaId)).map(({ mediaId, sha256, displayVariant, figureBlock }) => ({
    mediaId, sha256, shownSha256: displayVariant?.sha256 ?? sha256, figureBlockDigest: figureBlock ? digestJson(figureBlock) : null }))
}

// What the page underlines in the group, as { paragraphId, text }. The analysis paragraphs carry plain text,
// so a question about "the underlined part" would otherwise reach the writer without saying which part.
export function underlinedParts(candidate, groupId) {
  const parts = []
  let paragraphId = null, open = false
  const visit = node => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node || typeof node !== 'object') return
    if (node.kind === 'paragraph') [paragraphId, open] = [node.nodeId, false]
    if (typeof node.text === 'string') {
      const underlined = node.marks?.includes('underline') ?? false
      if (underlined && open) parts.at(-1).text += node.text
      else if (underlined) parts.push({ paragraphId, text: node.text })
      open = underlined
      return
    }
    // A blank or a picture between two underlined runs ends the first one.
    open = false
    Object.values(node).forEach(visit)
  }
  visit(candidate.interpretation.groups.find(group => group.groupId === groupId)?.content.blocks)
  return parts.filter(({ text }) => text.trim())
}

// Where the writer finds those pictures as the paper shows them. Paths change with every work
// directory, so they stay out of `pictures`, which decides whether a draft is still good.
export function lecturePictureFiles(pictures = [], files, sealed) {
  return pictures.map(({ mediaId, shownSha256 }) => {
    const file = files.find(({ sha256: digest }) => digest === shownSha256)
    if (!file) throw new Error(`封存包里找不到题图 ${mediaId}`)
    return { mediaId, path: path.join(sealed, file.path) }
  })
}

// `skipped` is the INDEX.md line; `withoutContract` is the same groups as data (BUB-625: the import
// report and the done sheet must show them with the reason, never leave them out).
export function buildLectureRequests(sealed, projection) {
  const requested = []
  const skipped = []
  const withoutContract = []
  const materialization = projection.effectiveMaterialization ?? projection.materialization
  materialization.groups.forEach((source, order) => {
    const numbers = source.questions.map(question => question.canonicalNumber)
    const descriptor = NCK1_STAGED_ANALYSIS_FILES.find(item => item.key === stagedKey(source))
    if (descriptor) {
      const underlined = underlinedParts(projection.candidate, source.groupId)
      // Beside sourceGroup, which merge compares with the saved request: requests written before this stay valid.
      requested.push({ ...descriptor, numbers,
        request: { ...buildLectureGroupRequest(projection, source, order + 1, descriptor.key), pictures: lecturePictures(source, materialization.media),
          ...(underlined.length ? { underlined } : {}) } })
    } else {
      skipped.push(`- ${source.slotId}（${range(numbers)}）缺少讲评合同，跳过。`)
      withoutContract.push({ slotId: source.slotId, numbers, reason: '这种题型没有讲评合同，写不了解析' })
    }
  })
  const effective = projectEffectiveAnswers(materialization, projection.answerCorrections)
  const aligned = effective.listening?.state === 'captured' ? listening(sealed, projection) : null
  if (aligned) {
    const sentenceTargets = Object.fromEntries(aligned.filter(segment => !segment.degraded)
      .map(({ segment, sentences }) => [segment, sentences.map(({ id, en }) => ({ id, en }))]))
    requested.push({ ...NCK1_LISTENING_STAGED_ANALYSIS,
      request: buildListeningAnalysisAgentRequest({ materialization: effective, sentenceTargets }),
      numbers: effective.listening.questions.map(question => question.canonicalNumber) })
  }
  return { requested, skipped, withoutContract, effective, aligned }
}

export async function prepareSealedCandidate(work, paperId) {
  const base = await reviewCandidate(paperId)
  if (!base || !/^rev-[a-z0-9-]+$/iu.test(base.id)) throw new Error(`没有可用的封存 Candidate：${paperId}`)
  const sealed = path.join(work, 'sealed')
  if (!existsSync(sealed)) {
    await hydrateReviewRevision(base, sealed, { resumeDirectory: path.join(work, `.hydrate-${base.id}`) })
  }
  const restored = hydratedEvidenceBase(sealed)?.revision
  deepStrictEqual([restored?.id, restored?.bundleDigest], [base.id, base.bundleDigest], '工作目录基线已变')
  return { base, sealed }
}

async function prepare(work, paperId) {
  const { base, sealed } = await prepareSealedCandidate(work, paperId)
  if (existsSync(path.join(work, 'requests'))) throw new Error('请求已准备，请使用 merge')

  const projection = buildNck1SealedReviewProjection(sealed, base, { requireAnalyses: true })
  const { requested, skipped } = buildLectureRequests(sealed, projection)
  const staging = mkdtempSync(path.join(work, '.requests-'))
  try {
    const index = [`# ${paperId} · ${base.id}`, '',
      '合入结果见 `../ready/INDEX.md`。', '',
      '| 请求 | 讲评文件 | 题号 | 草稿路径 |', '| --- | --- | --- | --- |']
    for (const { key, path: output, request, numbers } of requested) {
      const file = `${key}.request.json`
      const draftPath = path.join(work, 'drafts', draftName(base, key))
      writeJson(path.join(staging, file), { ...request, baseRevisionId: base.id, draftPath,
        pictureFiles: lecturePictureFiles(request.pictures, base.manifest.files, sealed),
        instructions: `按权威答案写完整 JSON。精确引用题面，保留来源 ID。${request.underlined ? 'underlined 是原卷画线的字，问画线部分的题按它讲。' : ''}只输出讲评对象。` })
      index.push(`| ${file} | ${output} | ${range(numbers)} | \`${draftPath}\` |`)
    }
    writeFileSync(path.join(staging, 'INDEX.md'), [...index, '', ...skipped, ''].join('\n'))
    mkdirSync(path.join(work, 'drafts'), { recursive: true })
    const bundle = path.join(work, 'bundle')
    if (!existsSync(bundle)) {
      cpSync(sealed, path.join(staging, 'bundle'), { recursive: true })
      renameSync(path.join(staging, 'bundle'), bundle)
    }
    renameSync(staging, path.join(work, 'requests'))
    console.log(path.join(work, 'requests', 'INDEX.md'))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

export function assertLectureAnalysisPdf(pdfs, after) {
  if (analysisPdfDigest(after) && !pdfs.some(file => file.path === analysisPdf)) throw new Error('缺少解析 PDF')
}

function merge(work, only, resolves, { translationFix, labels } = {}) {
  const sealed = path.join(work, 'sealed')
  const base = hydratedEvidenceBase(sealed)?.revision
  if (!base || !existsSync(path.join(work, 'requests', 'INDEX.md'))) throw new Error('请先运行 prepare')
  const ready = path.join(work, 'ready')
  if (existsSync(ready)) throw new Error('该工作目录已有通过 finalize 的合稿')
  const before = buildNck1SealedReviewProjection(sealed, base, { requireAnalyses: true })
  const { requested, effective, aligned } = buildLectureRequests(sealed, before)
  const listeningFix = translationFix === undefined ? undefined : readJson(translationFix)
  // `--only ''` with corrections of the listening explanation: nothing else is rewritten.
  const drafts = listeningFix && only === '' ? [] : draftsForMerge(work, base, requested, only)
  if (listeningFix !== undefined && drafts.some(({ key }) => key === NCK1_LISTENING_STAGED_ANALYSIS.key)) {
    throw new Error('听力讲评重写时直接改草稿，不用 --listening-translation')
  }
  const staging = mkdtempSync(path.join(work, '.merge-'))
  try {
    const bundle = path.join(staging, 'bundle')
    cpSync(path.join(work, 'bundle'), bundle, { recursive: true })
    for (const { key, output, request, bytes, draft: supplied } of drafts) {
      const draft = withoutPrintedEssay(supplied, request, before.printedOfficialEssays)
      const isListening = key === NCK1_LISTENING_STAGED_ANALYSIS.key
      const { completed, warnings } = judgeDraft(key, () => {
        const completed = isListening
          ? mergeReviewedListeningAnalysis(effective, aligned, { authored: draft, requireHeardDistractors: true })
          : completeStagedDraft(key, draft, request)
        return { completed, ...validateNck1StagedAnalysis(request, completed ?? draft) }
      })
      for (const warning of warnings) console.warn('WARNING', JSON.stringify(warning))
      const stored = completed ?? withPrintedEssay(draft, request, before.printedOfficialEssays)
      writeFileSync(path.join(bundle, output), stored ? `${JSON.stringify(stored, null, 2)}\n` : bytes)
    }
    const merged = drafts.map(({ output }) => output)
    if (listeningFix !== undefined) {
      const output = NCK1_LISTENING_STAGED_ANALYSIS.path
      const stored = readFileSync(path.join(sealed, output))
      if (listeningFix?.edits) {
        const { bytes, changes } = editListeningTexts(stored, listeningFix, listeningOptionTexts(effective), aligned ?? [])
        writeFileSync(path.join(bundle, output), bytes)
        for (const { target, field, before, after } of changes) console.warn(`${target} ${field}\n  - ${before}\n  + ${after}`)
      } else writeFileSync(path.join(bundle, output), fixListeningTranslation(stored, listeningFix))
      const target = path.join(bundle, output)
      const { bytes, changes, kept } = refreshSentenceTimes(readFileSync(target), aligned ?? [])
      if (changes.length) writeFileSync(target, bytes)
      if (kept.length) console.warn(`这几段还是按印刷折行断的旧句子，时间没动，句首或句尾可能少一两个词：${kept.join('、')}`)
      for (const { segment, id, en, before, after } of changes) {
        console.warn(`逐句时间按现在的对法更新：${segment} ${id} ${en}\n  - ${JSON.stringify(before)}\n  + ${JSON.stringify(after)}`)
      }
      merged.push(output)
    }
    if (labels) {
      const relabelled = labelNewLecture({ bundle, sealed, paperId: base.paperId, report: readJson(path.resolve(labels)) })
      for (const item of relabelled) console.warn(`考点标签按清单改：第 ${item.q} 题 ${item.written} → ${item.approved}`)
      merged.push(SEARCH_METADATA_FILE)
    }
    const listeningAt = directory => path.join(directory, NCK1_LISTENING_STAGED_ANALYSIS.path)
    const listeningBefore = existsSync(listeningAt(sealed)) ? readJson(listeningAt(sealed)) : null
    const listeningAfter = merged.includes(NCK1_LISTENING_STAGED_ANALYSIS.path) ? readJson(listeningAt(bundle)) : listeningBefore
    assertTranslationsKept(listeningBefore, listeningAfter)
    const relabelConnectedSpeech = connectedSpeechToRelabel(listeningBefore, listeningAfter)
    run('freeze-products.mjs', '--paper-dir', bundle, '--replay-references-from-revision', base.id)
    const { manifest } = prepareReviewPush(bundle, { expectedBaseRevisionId: base.id,
      resolvesIssueIds: (resolves || '').split(',').map(id => id.trim()).filter(Boolean) })
    const mutable = new Set([...merged, PRODUCT_MANIFEST, analysisPdf])
    const unchanged = files => files.filter(file => !mutable.has(file.path)).sort((a, b) => a.path.localeCompare(b.path))
    deepStrictEqual(unchanged(manifest.files), unchanged(base.manifest.files), '封存文件哈希或四款 PDF 字节发生变化')
    for (const key of ['sourceDigest', 'candidateDigest', 'visibleStructureDigest']) {
      deepStrictEqual(manifest[key], base.manifest[key], `${key} 发生变化`)
    }
    const local = { ...manifest, manifest, id: 'rev-local-lecture-redo', reviewKind: 'candidate',
      rendererBuildId: manifest.producerBuildId, evidenceBase: { revision: base, directory: sealed } }
    const after = finalizeProjection(bundle, local)
    const hardGate = projection => ({ questions: digestJson(projection.paperAsset.content.questions),
      officialAnswers: digestJson(projection.paperAsset.answerKey),
      listeningReview: digestJson(projection.reviewedListening?.review ?? null) })
    deepStrictEqual(hardGate(after), hardGate(before), '题目、答案或听力复核有变化')
    if (after.ocrCorrectionReport) {
      validateAgentOcrCorrectionReceipt(after.ocrCorrectionReport, readJson(path.join(sealed, 'signals/agent-proofreading-receipt.json')),
        JSON.parse(Buffer.from(after.sourceInput.materializationBytes).toString('utf8')))
    }
    deepStrictEqual(finalizeInventory(bundle, local, after), manifest.files.map(file => `${file.path}\0${file.mediaType}\0${file.role}`).sort())
    const subject = finalizeContentSubject(bundle, local, after)
    if (!subject.ok) throw new Error(`本地 finalize 失败：${subject.reasonCode}`)
    const pdfs = manifest.files.filter(file => file.role === 'pdf_product')
    assertLectureAnalysisPdf(pdfs, after)
    writeJson(path.join(staging, 'manifest.json'), manifest)
    writeJson(path.join(staging, 'merge-receipt.json'), { baseRevisionId: base.id, bundleDigest: manifest.bundleDigest, merged,
      ...(listeningFix !== undefined ? { listeningTranslation: listeningFix } : {}),
      ...(relabelConnectedSpeech.length ? { relabelConnectedSpeech } : {}),
      resolvesIssueIds: manifest.resolvesIssueIds || [] })
    writeFileSync(path.join(staging, 'INDEX.md'), [`# ${base.paperId} · ${base.id}`, '', '本次合入', '',
      ...merged.map(file => `- ${file}`), '', '[请求清单](../requests/INDEX.md)', ''].join('\n'))
    renameSync(staging, ready)
    const media = manifest.files.filter(file => /^(audio|image)\//u.test(file.mediaType))
    for (const { before, after: reviewed, paragraphIds } of after.reviewedEssays?.unplaced ?? []) {
      console.warn(`⚠ 参考范文仍印原稿：校对把「${before}」改成「${reviewed}」，但找不到唯一对应的段落（${paragraphIds.join('、')}）`)
    }
    console.log(JSON.stringify({ status: 'local_finalized', bundle: path.join(ready, 'bundle'), merged, relabelConnectedSpeech,
      ...(clippedWords(aligned ?? []).length ? { clippedWords: clippedWords(aligned) } : {}),
      hardGate: { ...hardGate(after), media: media.map(({ path, sha256 }) => ({ path, sha256 })) },
      identicalToBase: true, pdfs: pdfs.map(({ path, sha256 }) => ({ path, sha256 })) }, null, 2))
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

export async function pushPreparedCandidate(work) {
  const ready = path.join(work, 'ready')
  const bundle = path.join(ready, 'bundle')
  const manifest = readJson(path.join(ready, 'manifest.json'))
  const base = manifest.expectedBaseRevisionId
  const { baseRevisionId, bundleDigest, merged, resolvesIssueIds = [] } = readJson(path.join(ready, 'merge-receipt.json'))
  deepStrictEqual([baseRevisionId, bundleDigest], [base, manifest.bundleDigest], '合稿回执与待上传清单不一致')
  deepStrictEqual(manifest.resolvesIssueIds ?? [], resolvesIssueIds, '合稿回执与待上传反馈 ID 不一致')
  const attempt = path.join(work, 'upload-attempt.json')
  if (!/^rev-[a-z0-9-]+$/iu.test(base)) throw new Error('缺少基线 revision')
  const identity = { base, bundleDigest }
  const prior = readUploadReceipt(attempt)
  if (prior) deepStrictEqual(prior, identity, 'UNKNOWN: 原上传尝试与待传包不同')
  for (const file of manifest.files) {
    const bytes = readFileSync(path.join(bundle, file.path))
    if (bytes.length !== file.byteLength || sha256(bytes) !== file.sha256) throw new Error(`合稿后文件有变化：${file.path}`)
  }
  // Preserve this marker if registration or finalize returns an unknown outcome.
  if (!prior) writeUploadReceipt(attempt, identity)
  const result = await uploadReviewBundle(bundle, manifest, path.join(work, 'upload-timeline.jsonl'))
  const receipt = path.join(work, 'upload-receipt.json')
  const completed = readUploadReceipt(receipt)
  if (!completed) writeUploadReceipt(receipt, { ...result, baseRevisionId, merged })
  else deepStrictEqual(completed.revision.id, result.revision.id, 'UNKNOWN: 上传回执 revision 不符')
  rmSync(path.join(homedir(), '.cache', 'eqbank', 'revisions', base), { recursive: true, force: true })
  console.log(JSON.stringify({ revisionId: result.revision.id }))
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const { values } = parseArgs({ args, options: { paper: { type: 'string' }, work: { type: 'string' }, only: { type: 'string' }, resolves: { type: 'string' },
    'listening-translation': { type: 'string' }, labels: { type: 'string' } } })
  if (!['prepare', 'merge', 'push'].includes(command) || !values.work || (command === 'prepare') !== Boolean(values.paper)
    || (command !== 'merge' && (values.only !== undefined || values.resolves !== undefined || values['listening-translation'] !== undefined || values.labels !== undefined))) {
    throw new Error('用法：lecture-redo.mjs prepare --paper ID --work DIR | merge --work DIR [--only FILE,...] [--resolves ISSUE,...] [--listening-translation FILE] [--labels 考点标签清单] | push --work DIR')
  }
  const work = path.resolve(values.work)
  if (command === 'prepare') await prepare(work, values.paper)
  else if (command === 'merge') merge(work, values.only, values.resolves, { translationFix: values['listening-translation'], labels: values.labels })
  else await pushPreparedCandidate(work)
}

if (import.meta.main) main().catch(error => {
  console.error(error.message)
  process.exitCode = error instanceof DraftRejected ? LECTURE_DRAFT_REJECTED_EXIT : 1
})
