import { readPublishedImportReport } from './publishedImportReport.mjs'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { validateCanonicalPublicationBundle } from '../paper-canonical/publication.mjs'
import { applySpellingReview } from './spellingReview.mjs'
import { applyListeningInstructionCorrection } from './listeningInstructionCorrection.mjs'
import { validateAnswerCorrections } from './answerCorrections.mjs'
import {
  SOURCE_REFERENCES_FILE, assertSourceReferences, hydrateSourceReferenceFigures, parseSourceReferencesBytes, reviewedEssays,
  sourceReferenceDetachedFigureFiles,
} from './sourceReferences.mjs'
import { figureFileReader } from './sourceReferenceImages.mjs'
import { deriveNck1AnalyzedPackageBundle, NCK1_ANALYZED_PACKAGE_INPUT_KIND, parseStrictPackageJson } from '../paper-canonical/nck1AnalyzedPackageAdapter.mjs'

function reject(message) {
  throw Object.assign(new Error(`纯答案版不可用：${message}`), { code: 'SOURCE_REFERENCE_PUBLICATION_INVALID' })
}

function correctionFromReport(report, { paperId }) {
  const correction = report?.answerCorrections
  if (!correction) return null
  const commitment = report.sourceReferencePublication
  if (correction.declaration?.paperId !== paperId || !Array.isArray(correction.declaration.corrections)
    || !correction.approvalId || !correction.revisionId || !correction.bundleDigest
    || (commitment && ['approvalId', 'revisionId', 'bundleDigest'].some(key => correction[key] !== commitment[key]))
    || typeof correction.approvedBy !== 'string' || !correction.approvedBy
    || !Number.isFinite(Date.parse(correction.approvedAt))) reject('答案更正与已审版本不一致')
  return correction.declaration
}

export function readPublishedAnswerCorrections({ db, consumption }) {
  return correctionFromReport(readPublishedImportReport(db, consumption, reject).report, consumption)
}

// SQLite is the commitment authority, not a self-declared filesystem report.
// The caller supplies a successfully validated, exact Canonical consumption.
export function readSourceReferencePublication({ db, paperAssetsDir, consumption, expected = null }) {
  const plan = planSourceReferencePublication({ db, consumption, expected })
  return plan && loadSourceReferencePublication({ paperAssetsDir, plan, expected })
}

// The database half: what SQLite committed for this exact version, as plain data.
// null: the version has no reviewed source answers.
export function planSourceReferencePublication({ db, consumption, expected = null }) {
  const { versionName, report } = readPublishedImportReport(db, consumption, reject)
  const commitment = report?.sourceReferencePublication
  if (!commitment) {
    if (expected) reject('此版本没有已审源参考答案承诺')
    return null
  }
  return { paperId: consumption.paperId, publicationDigest: consumption.publicationDigest,
    authorityRef: consumption.authorityRef, versionName, commitment, answerCorrections: report.answerCorrections ?? null }
}

// The file half: reads and checks the sealed version directory against the plan. It hashes
// every stored source document (seconds for a large paper), so a request runs it in a worker
// (answerSourceWorker.mjs, BUB-554), never on the serving thread.
export function loadSourceReferencePublication({ paperAssetsDir, plan, expected = null }) {
  const { paperId, publicationDigest, authorityRef, versionName, commitment } = plan
  if (commitment.schemaVersion !== 'source-reference-publication-v1') reject('发布承诺格式不一致')
  if (!commitment.approvalId || !commitment.revisionId || typeof commitment.paperName !== 'string' || !commitment.paperName.trim()
    || ['bundleDigest', 'sourceDigest', 'candidateDigest', 'materializationDigest', 'sourceReferencesDigest']
      .some(key => !/^sha256:[a-f0-9]{64}$/.test(commitment[key] || ''))) reject('发布承诺不完整')
  if (expected && Object.entries(expected).some(([key, value]) => commitment[key] !== value)) reject('重试与已提交的源答案或批准身份不同')
  const versionDir = path.join(paperAssetsDir, paperId, 'versions', versionName)
  const read = relative => {
    const file = path.join(versionDir, relative)
    return existsSync(file) ? readFileSync(file) : null
  }
  const referenceBytes = read(SOURCE_REFERENCES_FILE)
  if (!referenceBytes || sha256(referenceBytes) !== commitment.sourceReferencesDigest) reject('源参考答案字节缺失或已改变')
  const manifestVersion = authorityRef?.manifestVersion
  const manifestBytes = read(`canonical/canonical-paper-publication-v${manifestVersion}.json`)
  if (!manifestBytes) reject('封存 Canonical manifest 缺失')
  const manifest = JSON.parse(manifestBytes.toString('utf8'))
  if (manifest.publicationDigest !== publicationDigest) reject('封存 Canonical manifest 身份不一致')
  const validated = validateCanonicalPublicationBundle({ manifest, sourceAsset: read('canonical/source-asset.bin'), readArtifact: read })
  const documents = validated.sourceCapture.documents
  const decoded = document => Buffer.from(document.encodedBytes, 'base64')
  const materializations = documents.filter(document => document.inputKey === 'nck1_source_materialization')
  const overlays = documents.filter(document => document.inputKey === 'spelling_review')
  if (overlays.length > 1) reject('源校订身份不唯一')
  let materialization
  let sourceInput = null
  let sourceBytes
  if (materializations.length === 1) {
    const materializationBytes = sourceBytes = decoded(materializations[0])
    const audio = documents.find(document => document.inputKey === 'listening_audio_descriptor')
    const playback = audio && JSON.parse(decoded(audio))
    materialization = overlays.length
      ? applySpellingReview(materializationBytes, decoded(overlays[0]), playback)
      : JSON.parse(materializationBytes.toString('utf8'))
    // The Review projection applies an admitted listening instruction correction
    // after the spelling review; the commitment digests that same materialization.
    const instructionCorrections = documents.filter(document => document.inputKey === 'listening_instruction_correction')
    if (instructionCorrections.length > 1) reject('听力指令更正身份不唯一')
    if (instructionCorrections.length) {
      try {
        materialization = applyListeningInstructionCorrection(materializationBytes, decoded(instructionCorrections[0]),
          playback, materialization).materialization
      } catch { reject('听力指令更正无法回放') }
    }
  } else {
    const packages = documents.filter(document => document.inputKey === 'nck1_analyzed_package_manifest')
    if (materializations.length || packages.length !== 1 || overlays.length) reject('此版本没有唯一可回放的源材料化或分析包')
    const manifestBytes = sourceBytes = decoded(packages[0])
    const packageManifest = parseStrictPackageJson(manifestBytes)
    sourceInput = { kind: NCK1_ANALYZED_PACKAGE_INPUT_KIND, manifestBytes,
      members: packageManifest.members.map(member => {
        const matches = documents.filter(document => document.inputKey === `source_document_${member.memberId.replace(/[^a-z0-9]+/gi, '_')}`)
        if (matches.length !== 1) reject('分析包源成员缺失或不唯一')
        return { memberId: member.memberId, role: member.role, mediaType: member.mediaType, bytes: decoded(matches[0]) }
      }) }
    const derived = deriveNck1AnalyzedPackageBundle(sourceInput)
    if (derived.issues.length || !derived.materialization) reject('封存分析包无法回放')
    materialization = derived.materialization
  }
  if (digestJson(materialization) !== commitment.materializationDigest) reject('源材料化与答案承诺不同')
  const sourceDocuments = sourceInput ? sourceInput.members.map(member => ({ documentId: member.memberId, bytes: member.bytes }))
    : materialization.documents.map(document => {
    const matches = documents.filter(captured => captured.sha256 === document.sha256)
    if (matches.length !== 1) reject('原文档身份不唯一或缺失')
    return { documentId: document.documentId, bytes: decoded(matches[0]) }
  })
  const storedReferences = parseSourceReferencesBytes(referenceBytes)
  // BUB-493: figures stored beside the sidecar are read (SHA/size-checked) from
  // this same version directory; consumers see the historical embedded view.
  let sourceReferenceFigureFiles, sourceReferences
  try {
    sourceReferenceFigureFiles = Object.freeze(sourceReferenceDetachedFigureFiles(storedReferences, figureRelative =>
      /^source-references\/figures\/[a-f0-9]{64}\.png$/u.test(figureRelative) ? read(figureRelative) : null))
    sourceReferences = hydrateSourceReferenceFigures(storedReferences, figureFileReader(sourceReferenceFigureFiles))
  } catch { reject('源参考答案配图缺失或已改变') }
  const correction = correctionFromReport({ answerCorrections: plan.answerCorrections, sourceReferencePublication: commitment }, plan)
  const answerCorrections = correction ? validateAnswerCorrections(correction,
    materialization, sha256(sourceBytes)) : null
  const onWarning = message => console.warn(`${paperId}: ${message}`)
  assertSourceReferences({ sidecar: sourceReferences, materialization,
    sourceDigest: commitment.sourceDigest, candidateDigest: commitment.candidateDigest, sourceDocuments, sourceInput, onWarning })
  return { canonicalPlan: validated.plan, authorityRef, paperName: commitment.paperName, materialization, sourceReferences, sourceReferencesBytes: referenceBytes,
    ...(overlays.length ? { reviewedEssays: reviewedEssays({ sourceReferences, materialization: JSON.parse(sourceBytes.toString('utf8')), spellingReview: JSON.parse(decoded(overlays[0]).toString('utf8')) }) } : {}),
    ...(Object.keys(sourceReferenceFigureFiles).length ? { sourceReferenceFigureFiles } : {}), sourceDocuments,
    sourceDigest: commitment.sourceDigest, candidateDigest: commitment.candidateDigest, commitment, answerCorrections, onWarning, ...(sourceInput ? { sourceInput } : {}) }
}
