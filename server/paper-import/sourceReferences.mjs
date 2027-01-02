import { readFileSync } from 'node:fs'
import Ajv from 'ajv/dist/2020.js'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { extractDocxDocumentParagraphs, extractDocxDocumentStructure } from '../paper-canonical/docxSourceAdapter.mjs'
import { deriveNck1AnalyzedPackageBundle, parseStrictPackageJson } from '../paper-canonical/nck1AnalyzedPackageAdapter.mjs'
import {
  assertSourceReferencePngDecodes, detachSourceReferenceFigures, embeddedSourceReferenceRaster, isDetachedSourceReferenceRaster,
  sourceReferenceFigureFiles,
  SOURCE_REFERENCE_IMAGE_LIMITS,
} from './sourceReferenceImages.mjs'
import { OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../scripts/import-pipeline/ocr-source-references-version.mjs'

export const SOURCE_REFERENCES_FILE = 'source-references-v1.json'
// Existing normalized-region containment precision, shared with admission.
export const SOURCE_REFERENCE_REGION_TOLERANCE = 0.000001
export const sourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-v1.schema.json', import.meta.url), 'utf8',
))
export const structuredSourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-v2.schema.json', import.meta.url), 'utf8',
))
export const figureSourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-v3.schema.json', import.meta.url), 'utf8',
))
export const scoringFigureSourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-v4.schema.json', import.meta.url), 'utf8',
))
export const exclusionSourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-v5.schema.json', import.meta.url), 'utf8',
))
export const v23SourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v23.schema.json', import.meta.url), 'utf8',
))
export const currentSourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v27.schema.json', import.meta.url), 'utf8',
))
export const v26SourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v26.schema.json', import.meta.url), 'utf8',
))
export const v25SourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v25.schema.json', import.meta.url), 'utf8',
))
export const v24SourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v24.schema.json', import.meta.url), 'utf8',
))
export const cellContinuationSourceReferencesSchema = JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-v6.schema.json', import.meta.url), 'utf8',
))
const ajv = new Ajv({ allErrors: true, strict: false })
const validateV1 = ajv.compile(sourceReferencesSchema)
const validateV2 = ajv.compile(structuredSourceReferencesSchema)
const validateV3 = ajv.compile(figureSourceReferencesSchema)
const validateV4 = ajv.compile(scoringFigureSourceReferencesSchema)
const validateV5 = ajv.compile(exclusionSourceReferencesSchema)
const validateV6 = ajv.compile(cellContinuationSourceReferencesSchema)
const validateV7 = ajv.compile(JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-v7.schema.json', import.meta.url), 'utf8',
)))
const validateV24 = ajv.compile(v24SourceReferencesSchema)
const validateV26 = ajv.compile(v26SourceReferencesSchema)
const validateV25 = ajv.compile(v25SourceReferencesSchema)
const validateCurrent = ajv.compile(currentSourceReferencesSchema)
const validateV23 = ajv.compile(v23SourceReferencesSchema)
// Integrity-only recognition of explicit v17 metadata on already sealed bytes.
// This never selects semantics: first admission selects its declared producer
// version separately, and legacy replay separately proves the persisted
// whole-sidecar commitment.
const validateDeclaredLegacy = ajv.compile({ ...v23SourceReferencesSchema,
  $id: 'source-references-sealed-v17',
  properties: { ...v23SourceReferencesSchema.properties,
    producerVersion: { const: 'ocr-source-references-producer-v17' } },
})
const validatePrevious = ajv.compile(JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v18.schema.json', import.meta.url), 'utf8',
)))
const validateExplicitTitles = ajv.compile(JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v19.schema.json', import.meta.url), 'utf8',
)))
const validateGivenTitles = ajv.compile(JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v20.schema.json', import.meta.url), 'utf8',
)))
const validateComposedLabels = ajv.compile(JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v21.schema.json', import.meta.url), 'utf8',
)))
const validateTitleAbbreviation = ajv.compile(JSON.parse(readFileSync(
  new URL('../../schemas/paper-import/source-references-capture-v22.schema.json', import.meta.url), 'utf8',
)))

export function parseSourceReferencesBytes(bytes) {
  const buffer = Buffer.from(bytes)
  const sidecar = JSON.parse(buffer.toString('utf8'))
  if (['source-references-v3', 'source-references-v4', 'source-references-v5'].includes(sidecar?.schemaVersion) && buffer.byteLength > SOURCE_REFERENCE_IMAGE_LIMITS.jsonBytes) {
    throw Object.assign(new Error('Source-reference JSON exceeds 16 MiB'), { code: 'SOURCE_REFERENCES_FIGURE_LIMIT' })
  }
  return sidecar
}

// v1 paragraphs and v2 scoring blocks share one ordered render/QA path.
// v3 essay figures stay separate; v4 scoring figures are ordered blocks.
export function sourceReferenceBlocks(entry) {
  return entry.blocks ?? entry.paragraphs.map(paragraph => ({ kind: 'paragraph', paragraph }))
}

// Exact circulated-source errata only; callers supply the uncorrected OCR replay.
export function correctedEssayText(text, corrections) {
  const original = text
  if (corrections.reduce((sum, correction) => sum + correction.before.length, 0) > Math.min(80, original.length * .2)) {
    throw new Error('Essay correction budget exceeded: per paragraph min(80 characters, 20% of original length)')
  }
  for (const { before, after } of corrections) {
    if (original.indexOf(before) < 0 || original.indexOf(before) !== original.lastIndexOf(before)
      || text.indexOf(before) < 0 || text.indexOf(before) !== text.lastIndexOf(before)) {
      throw new Error('Essay correction before must occur exactly once in the original paragraph')
    }
    text = text.replace(before, () => after)
  }
  return text
}

export function applyEssayTextCorrections(groups, corrections = []) {
  if (!Array.isArray(corrections)) throw new Error('Essay corrections must be an array')
  const paragraphs = groups.flatMap(group => group.essays.entries.flatMap(entry =>
    sourceReferenceBlocks(entry).filter(block => block.kind === 'paragraph').map(block => block.paragraph)))
  for (const correction of corrections) {
    if (!correction || Object.keys(correction).sort().join(',') !== 'after,before,paragraphId,reason'
      || !['before', 'after'].every(key => typeof correction[key] === 'string'
        && correction[key].trim() && correction[key].length <= 80)
      || typeof correction.reason !== 'string' || !correction.reason.trim()
      || paragraphs.filter(p => p.paragraphId === correction.paragraphId).length !== 1) {
      throw new Error('Essay correction requires an essay paragraphId, short before/after and reason')
    }
  }
  for (const paragraph of paragraphs) paragraph.text = correctedEssayText(paragraph.text,
    corrections.filter(correction => correction.paragraphId === paragraph.paragraphId))
}

// Reviewed wording of the printed essays (BUB-655): spelling-review corrections bind
// writingTask.officialModelAnswer, while the sidecar keeps each essay paragraph as OCR read it.
// The two texts differ only in line breaks, so a paragraph found exactly once in the raw answer
// takes the corrections inside it. `paragraphs` is {paragraphId: text} for the changed ones;
// `unplaced` lists corrections whose old wording still stands in a paragraph we could not place.
export function reviewedEssays({ sourceReferences, materialization, spellingReview }) {
  const reviewed = {}
  const unplaced = []
  const compact = text => {
    // No u flag: offsets count UTF-16 units, as indexOf and the corrections do.
    const offsets = [...text.matchAll(/\S/g)].map(match => match.index)
    return { text: text.replace(/\s/gu, ''), offsets }
  }
  for (const group of sourceReferences?.groups ?? []) {
    const index = materialization.groups.findIndex(item => item.groupId === group.groupId)
    const raw = materialization.groups[index]?.writingTask?.officialModelAnswer
    const corrections = spellingReview?.targets.find(target =>
      target.jsonPointer === `/groups/${index}/writingTask/officialModelAnswer`)?.corrections ?? []
    if (typeof raw !== 'string' || !corrections.length) continue
    const answer = compact(raw)
    const placed = new Set()
    const partial = new Map()
    const paragraphs = group.essays.entries.flatMap(sourceReferenceBlocks)
      .flatMap(block => block.kind === 'paragraph' ? [block.paragraph] : [])
    for (const paragraph of paragraphs) {
      const printed = compact(paragraph.text)
      const at = printed.text ? answer.text.indexOf(printed.text) : -1
      if (at < 0 || at !== answer.text.lastIndexOf(printed.text)) continue
      let text = paragraph.text
      let limit = text.length
      for (const correction of corrections.toReversed()) {
        const { start, before, after } = correction
        const end = printed.offsets.length
        const first = answer.offsets.filter(offset => offset < start).length - at
        const last = answer.offsets.filter(offset => offset < start + before.length).length - at
        // Only spaces changed: they must stand between two letters of this paragraph.
        if (first === last ? first <= 0 || first >= end : first < 0 || last > end) {
          if (first < end && last > 0) partial.set(correction, [...(partial.get(correction) ?? []), paragraph.paragraphId])
          continue
        }
        // Spaces at either edge of the old wording go with it, however many the paragraph prints.
        const from = first === last || /^\s/u.test(before) ? (first ? printed.offsets[first - 1] + 1 : 0) : printed.offsets[first]
        const to = Math.min(limit, first === last || /\s$/u.test(before) ? printed.offsets[last] ?? text.length
          : printed.offsets[last - 1] + 1)
        text = text.slice(0, from) + after + text.slice(to)
        limit = from
        placed.add(correction)
      }
      if (text !== paragraph.text) reviewed[paragraph.paragraphId] = text
    }
    for (const correction of corrections) {
      const wording = compact(correction.before).text
      if (placed.has(correction) || !wording) continue
      const paragraphIds = partial.get(correction) ?? paragraphs
        .filter(paragraph => compact(paragraph.text).text.includes(wording)).map(paragraph => paragraph.paragraphId)
      if (paragraphIds.length) unplaced.push({ groupId: group.groupId, before: correction.before, after: correction.after, paragraphIds })
    }
  }
  return { paragraphs: reviewed, unplaced }
}

// One essay entry in the reviewed wording: `reviewed` is the paragraphs of reviewedEssays().
export function reviewedEntry(entry, reviewed) {
  const paragraph = item => Object.hasOwn(reviewed, item.paragraphId) ? { ...item, text: reviewed[item.paragraphId] } : item
  return entry.blocks
    ? { ...entry, blocks: entry.blocks.map(block => block.kind === 'paragraph' ? { ...block, paragraph: paragraph(block.paragraph) } : block) }
    : { ...entry, paragraphs: entry.paragraphs.map(paragraph) }
}

/** The sidecar with its essays as corrected, for printing; the sealed one keeps them as captured. */
export function withReviewedEssays(sourceReferences, reviewed) {
  if (!reviewed) return sourceReferences
  return { ...sourceReferences, groups: sourceReferences.groups.map(group => ({
    ...group, essays: { ...group.essays, entries: group.essays.entries.map(entry => reviewedEntry(entry, reviewed.paragraphs)) },
  })) }
}

// The official essays as the paper prints them (BUB-655): {groupId: text}, one line per paragraph.
// writingTask.officialModelAnswer can run on into scoring rules or the next section of the answer
// sheet and breaks lines where the page did; the declared essay paragraphs do neither. An unofficial
// essay is not one of them. A group with
// no essay paragraph, or with a correction that reached none of them, is absent.
// Sealed lectures store this exact text and are checked against it on every read: a change to the
// output makes their digests fail, so a new form needs a new version beside this one.
export function printedOfficialEssays({ sourceReferences, reviewed }) {
  const unplaced = new Set(reviewed.unplaced.map(({ groupId }) => groupId))
  return Object.fromEntries((sourceReferences?.groups ?? []).flatMap(group => {
    const essays = group.essays.entries.filter(entry => entry.provenance !== 'unofficial').map(entry => sourceReferenceBlocks(entry)
      .flatMap(block => block.kind === 'paragraph' ? [block.paragraph] : [])
      .map(({ paragraphId, text }) => (reviewed.paragraphs[paragraphId] ?? text).replace(/\s*\n\s*/gu, ' ').trim())
      .filter(Boolean).join('\n')).filter(Boolean)
    if (!essays.length || unplaced.has(group.groupId)) return []
    return [[group.groupId, essays.length === 1 ? essays[0]
      : essays.map((essay, index) => `范文 ${index + 1}\n${essay}`).join('\n')]]
  }))
}

// The original source state/evidence and every source entry survive supplements.
export function sourceReferenceSourceView(sidecar) {
  if (sidecar?.schemaVersion !== 'source-references-v7') return sidecar
  const { sourceSchemaVersion, ...source } = structuredClone(sidecar)
  source.schemaVersion = sourceSchemaVersion
  for (const group of source.groups) {
    group.essays.entries = group.essays.entries.filter(entry => entry.provenance !== 'unofficial')
  }
  return source
}

// One inventory for admission, integrity budgets and published consumers.
export function sourceReferenceFigures(sidecar) {
  return sidecar?.groups.flatMap(group => ['essays', 'scoring'].flatMap(kind =>
    group[kind].entries.flatMap(entry => [
      ...(entry.figures ?? []).map(figure => ({ figure, entry, group, kind })),
      ...(entry.blocks ?? []).filter(block => block.kind === 'figure')
        .map(figure => ({ figure, entry, group, kind })),
    ]))) ?? []
}

// {path: bytes} of the sidecar's detached figures, each verified by SHA/size.
export function sourceReferenceDetachedFigureFiles(sidecar, readFile) {
  return sidecar ? sourceReferenceFigureFiles(sidecar, sourceReferenceFigures, readFile) : {}
}

// The finalized form of a current-producer sidecar: figure PNGs leave the JSON.
export function detachSidecarFigures(sidecar, readFile = null) {
  return detachSourceReferenceFigures(sidecar, sourceReferenceFigures, readFile)
}

// Reads a stored sidecar's detached figures back into an in-memory embedded
// view (never written back), so every schema, replay and renderer sees the
// historical shape. Bytes must match each raster's SHA and size. A sidecar
// without detached figures is returned unchanged (same object). Any producer
// version may rest detached once rewritten: the stored form is storage only
// (rules S1/S2), the hydrated view is byte-identical to the embedded one.
export function hydrateSourceReferenceFigures(sidecar, readFile) {
  let figures
  // A malformed sidecar is left for its schema to report.
  try { figures = sourceReferenceFigures(sidecar) } catch { return sidecar }
  if (!figures.some(({ figure }) => isDetachedSourceReferenceRaster(figure.raster))) return sidecar
  const hydrated = structuredClone(sidecar)
  for (const { figure } of sourceReferenceFigures(hydrated)) figure.raster = embeddedSourceReferenceRaster(figure.raster, readFile)
  return hydrated
}

// Preparing never infers absence or converts legacy/AI modelAnswer into source.
export function prepareSourceReferences({ materialization, sourceDigest, candidateDigest, structuredScoring = false }) {
  return {
    schemaVersion: structuredScoring ? 'source-references-v2' : 'source-references-v1',
    producerVersion: OCR_SOURCE_REFERENCES_PRODUCER_VERSION,
    paperId: materialization.paperId,
    sourceDigest,
    candidateDigest,
    materializationDigest: digestJson(materialization),
    groups: materialization.groups.filter(group => group.writingTask).map(group => ({
      groupId: group.groupId,
      taskType: group.writingTask.taskType,
      essays: { state: 'unprocessed', evidence: [], entries: [] },
      scoring: { state: 'unprocessed', evidence: [], entries: [] },
    })),
  }
}

export function validateSourceReferences({
  sidecar, materialization, sourceDigest, candidateDigest, requireComplete = true, sourceDocuments = null, sourceInput = null,
  onWarning = null, readFigureFile = null,
}) {
  try { sidecar = hydrateSourceReferenceFigures(sidecar, readFigureFile) } catch (error) {
    return [{ code: error.code || 'SOURCE_REFERENCES_FIGURE_PNG_INVALID', path: '$', message: error.message }]
  }
  const supplemented = sidecar?.schemaVersion === 'source-references-v7' ? sidecar : null
  if (supplemented) {
    if (!validateV7(sidecar)) return validateV7.errors.map(error => ({
      code: 'SOURCE_REFERENCES_SCHEMA_INVALID', path: error.instancePath, message: error.message,
    }))
    sidecar = sourceReferenceSourceView(sidecar)
  }
  const validateSchema = sidecar && Object.hasOwn(sidecar, 'producerVersion')
    ? sidecar.producerVersion === 'ocr-source-references-producer-v17' ? validateDeclaredLegacy
      : sidecar.producerVersion === 'ocr-source-references-producer-v18' ? validatePrevious
        : sidecar.producerVersion === 'ocr-source-references-producer-v19' ? validateExplicitTitles
          : sidecar.producerVersion === 'ocr-source-references-producer-v20' ? validateGivenTitles
            : sidecar.producerVersion === 'ocr-source-references-producer-v21' ? validateComposedLabels
              : sidecar.producerVersion === 'ocr-source-references-producer-v22' ? validateTitleAbbreviation
                : sidecar.producerVersion === 'ocr-source-references-producer-v23' ? validateV23
                  : sidecar.producerVersion === 'ocr-source-references-producer-v24' ? validateV24
                    : sidecar.producerVersion === 'ocr-source-references-producer-v25' ? validateV25
                      : sidecar.producerVersion === 'ocr-source-references-producer-v26' ? validateV26 : validateCurrent
    : sidecar?.schemaVersion === 'source-references-v6' ? validateV6
    : sidecar?.schemaVersion === 'source-references-v5' ? validateV5
    : sidecar?.schemaVersion === 'source-references-v4' ? validateV4
    : sidecar?.schemaVersion === 'source-references-v3' ? validateV3
    : sidecar?.schemaVersion === 'source-references-v2' ? validateV2 : validateV1
  if (!validateSchema(sidecar)) {
    if (sidecar?.schemaVersion === 'source-references-v3' && validateSchema.errors.some(error =>
      error.keyword === 'minItems' && error.instancePath.endsWith('/paragraphs'))) {
      return [{ code: 'SOURCE_REFERENCES_FIGURE_UNSUPPORTED', path: '$',
        message: 'Pure-image essay entries are unsupported; keep real text paragraphs and a same-entry afterParagraphId' }]
    }
    return validateSchema.errors.map(error => ({
      code: 'SOURCE_REFERENCES_SCHEMA_INVALID', path: error.instancePath, message: error.message,
    }))
  }
  const issues = []
  const issue = (code, path, message) => issues.push({ code, path, message })
  const docxIssue = (code, path, message) => onWarning ? onWarning(`${code}: ${path}: ${message}`) : issue(code, path, message)
  const figures = sourceReferenceFigures(sidecar).map(item => item.figure)
  if (['source-references-v3', 'source-references-v4', 'source-references-v5'].includes(sidecar.schemaVersion)
    && (figures.length > SOURCE_REFERENCE_IMAGE_LIMITS.sidecarFigures
      || figures.reduce((total, figure) => total + figure.raster.byteLength, 0) > SOURCE_REFERENCE_IMAGE_LIMITS.totalPngBytes
      || Buffer.byteLength(JSON.stringify(sidecar)) > SOURCE_REFERENCE_IMAGE_LIMITS.jsonBytes)) {
    return [{ code: 'SOURCE_REFERENCES_FIGURE_LIMIT', path: '$', message: 'Reference figures or sidecar exceed the admission limits' }]
  }
  for (const [key, expected] of Object.entries({
    paperId: materialization.paperId, sourceDigest, candidateDigest,
    materializationDigest: digestJson(materialization),
  })) {
    if (sidecar[key] !== expected) issue('SOURCE_REFERENCES_BINDING_STALE', `$.${key}`, `${key} disagrees with the exact source candidate`)
  }
  let documentInventory = materialization.documents
  if (!documentInventory) {
    try {
      const derived = deriveNck1AnalyzedPackageBundle(sourceInput)
      if (derived.issues.length || digestJson(derived.materialization) !== digestJson(materialization)) throw new Error('Package differs')
      documentInventory = sourceInput.members.map(member => ({ ...member,
        documentId: member.memberId, sha256: sha256(member.bytes) }))
      sourceDocuments = documentInventory
    } catch {
      issue('SOURCE_REFERENCES_SOURCE_INVALID', '$', 'Exact analyzed-package source evidence is required')
      return issues
    }
  }
  const documents = new Map(documentInventory.map(document => [document.documentId, document]))
  const writingGroups = materialization.groups.filter(group => group.writingTask)
  const owners = new Map(writingGroups.map(group => [group.groupId, group]))
  const actualSources = sourceDocuments && new Map(sourceDocuments.map(document => [document.documentId, document.bytes]))
  // Every reference names its source document; hash each document once, not once a reference (BUB-554: seconds for a 29 MB paper).
  const sourceDigests = new Map()
  const actualDigest = documentId => {
    if (!sourceDigests.has(documentId)) sourceDigests.set(documentId, sha256(actualSources.get(documentId)))
    return sourceDigests.get(documentId)
  }
  const sourceParagraphs = new Map()
  const sourceTables = new Map()
  const seenGroups = new Set()
  const seenIds = new Set()
  const seenFigureRegions = new Set()
  function unique(id, path) {
    if (seenIds.has(id)) issue('SOURCE_REFERENCES_ID_DUPLICATE', path, 'Reference, paragraph, figure, table and cell IDs must be globally unique')
    seenIds.add(id)
  }
  function sourceBinding(source, path, text = null) {
    const { locator, documentSha256 } = source
    const document = documents.get(locator.documentId)
    if (!document || !['official_answers', 'question_and_answers'].includes(document.role)
      || document.sha256 !== documentSha256) {
      issue('SOURCE_REFERENCES_SOURCE_INVALID', path, 'Reference must bind an exact answer-bearing source document, not a prompt or AI analysis')
      return
    }
    if (actualSources && (!actualSources.has(document.documentId)
      || actualDigest(document.documentId) !== document.sha256)) {
      issue('SOURCE_REFERENCES_SOURCE_BYTES_CHANGED', path, 'Reference source bytes changed or are unavailable')
      return
    }
    if (locator.kind === 'package_json_pointer') {
      try {
        if (!sourceInput || document.mediaType !== 'application/json') throw new Error('Not a package JSON member')
        const bytes = actualSources?.get(document.documentId)
        if (!bytes || actualDigest(document.documentId) !== document.sha256) throw new Error('Missing member bytes')
        let value = parseStrictPackageJson(bytes)
        if (locator.pointer !== '') {
          if (!locator.pointer.startsWith('/') || /~(?![01])/u.test(locator.pointer)) throw new Error('Invalid pointer')
          for (const encoded of locator.pointer.slice(1).split('/')) {
            const key = encoded.replace(/~1/g, '/').replace(/~0/g, '~')
            if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) throw new Error('Missing pointer')
            value = value[key]
          }
        }
        if (text !== null && value !== text) throw new Error('Text differs')
      } catch {
        issue('SOURCE_REFERENCES_TEXT_DISAGREES', path, 'Package references must replay the exact sealed official-answer member and pointer')
      }
    } else if (sourceInput && !materialization.documents) {
      issue('SOURCE_REFERENCES_LOCATION_INVALID', path, 'Analyzed-package references require JSON pointers')
    } else if (document.mediaType.includes('wordprocessingml') && locator.kind !== 'docx_part') {
      docxIssue('SOURCE_REFERENCES_LOCATION_INVALID', path, 'Native DOCX references use replayable paragraph selectors, not unverifiable page regions')
    } else if (locator.kind === 'page_region') {
      const { x, y, width, height } = locator.region
      if (locator.page > document.pageCount || x + width > 1 || y + height > 1) {
        issue('SOURCE_REFERENCES_LOCATION_INVALID', path, 'Reference location is outside its source page')
      }
    } else if (!document.mediaType.includes('wordprocessingml')
      || locator.part !== 'word/document.xml') {
      const report = document.mediaType.includes('wordprocessingml') ? docxIssue : issue
      report('SOURCE_REFERENCES_LOCATION_INVALID', path, 'DOCX reference must locate its main source document')
    } else {
      const index = /^\(\/w:document\/w:body\/\/w:p\)\[([1-9][0-9]*)\]$/u.exec(locator.selector)?.[1]
      if (!index) {
        docxIssue('SOURCE_REFERENCES_LOCATION_INVALID', path, 'DOCX reference needs a replayable main-document paragraph selector')
        return
      }
      if (!actualSources) return
      if (!sourceParagraphs.has(document.documentId)) sourceParagraphs.set(document.documentId,
        extractDocxDocumentParagraphs(actualSources.get(document.documentId)))
      const paragraph = sourceParagraphs.get(document.documentId)[Number(index) - 1]
      if (!paragraph || (text !== null && paragraph.text !== text)) {
        docxIssue('SOURCE_REFERENCES_TEXT_DISAGREES', path, 'DOCX reference must replay the exact located source paragraph; no AI rewrite or wrong-paragraph substitution')
      }
    }
  }
  for (const [index, group] of sidecar.groups.entries()) {
    const path = `$.groups[${index}]`
    const owner = owners.get(group.groupId)
    if (!owner || owner.writingTask.taskType !== group.taskType) {
      issue('SOURCE_REFERENCES_GROUP_FOREIGN', path, 'Reference must belong to the exact Writing Task')
    }
    if (seenGroups.has(group.groupId)) issue('SOURCE_REFERENCES_GROUP_DUPLICATE', path, 'Writing group occurs more than once')
    seenGroups.add(group.groupId)
    for (const kind of ['essays', 'scoring']) {
      const section = group[kind]
      const sectionPath = `${path}.${kind}`
      if (section.state === 'unprocessed') {
        if (requireComplete) issue('SOURCE_REFERENCES_UNPROCESSED', sectionPath, 'Unprocessed is not source absence; finish source capture before exporting')
        if (section.entries.length || section.evidence.length) issue('SOURCE_REFERENCES_STATE_INVALID', sectionPath, 'Unprocessed sections do not claim captured content or absence evidence')
      } else if (section.state === 'not_supplied') {
        if (section.entries.length || !section.evidence.length) issue('SOURCE_REFERENCES_STATE_INVALID', sectionPath, 'Source absence needs review locators and no entries')
        const reviewed = new Set(section.evidence.map(source => source.locator.documentId))
        if ([...documents.values()].some(document => ['official_answers', 'question_and_answers'].includes(document.role)
          && !reviewed.has(document.documentId))) {
          issue('SOURCE_REFERENCES_ABSENCE_INCOMPLETE', sectionPath, 'Absence must cover every answer-bearing source document')
        }
      } else if (!section.entries.length || section.evidence.length) {
        issue('SOURCE_REFERENCES_STATE_INVALID', sectionPath, 'Captured sections need entries; sources belong to their paragraphs')
      }
      section.evidence.forEach((source, n) => sourceBinding(source, `${sectionPath}.evidence[${n}]`))
      for (const [n, entry] of section.entries.entries()) {
        const entryPath = `${sectionPath}.entries[${n}]`
        unique(entry.referenceId, `${entryPath}.referenceId`)
        if ((entry.sourceLabel === null) !== (entry.labelSource === null)) {
          issue('SOURCE_REFERENCES_LABEL_INVALID', entryPath, 'Source labels need their own locator; absent labels stay null')
        }
        if (entry.labelSource) sourceBinding(entry.labelSource, `${entryPath}.labelSource`, entry.sourceLabel)
        let previousAnchor = -1
        const entryFigures = [...(entry.figures ?? []), ...sourceReferenceBlocks(entry).filter(block => block.kind === 'figure')]
        if (entryFigures.length > SOURCE_REFERENCE_IMAGE_LIMITS.entryFigures) issue('SOURCE_REFERENCES_FIGURE_LIMIT', entryPath, 'At most four figures per entry')
        for (const [f, figure] of entryFigures.entries()) {
          const scoringFigure = kind === 'scoring' && ['source-references-v4', 'source-references-v5'].includes(sidecar.schemaVersion) && figure.kind === 'figure'
          const figurePath = scoringFigure ? `${entryPath}.blocks[${entry.blocks.indexOf(figure)}]` : `${entryPath}.figures[${f}]`
          unique(figure.figureId, `${figurePath}.figureId`)
          const anchor = (entry.paragraphs ?? []).findIndex(paragraph => paragraph.paragraphId === figure.afterParagraphId)
          if (section.state !== 'captured' || (!scoringFigure && (kind !== 'essays' || anchor < 0 || anchor < previousAnchor))) {
            issue('SOURCE_REFERENCES_FIGURE_ANCHOR_INVALID', figurePath,
              'Only captured essays support figures after surviving paragraphs in the same entry and nondecreasing order; before-first, image-only and cross-entry figures are unsupported')
          }
          previousAnchor = anchor
          const { locator } = figure.source
          const document = documents.get(locator.documentId)
          sourceBinding(figure.source, `${figurePath}.source`)
          if (document?.role !== 'official_answers' || document?.mediaType !== 'application/pdf') {
            issue('SOURCE_REFERENCES_FIGURE_SOURCE_INVALID', figurePath, 'Reference figures require a separate official_answers PDF')
          }
          // Neither changing regionId nor assigning another figureId permits
          // the same source crop to be printed twice.
          const regionKeys = [digestJson([locator.documentId, locator.page, locator.region]),
            digestJson([locator.documentId, locator.page, figure.sourceRegionId]),
            ...(['source-references-v4', 'source-references-v5'].includes(sidecar.schemaVersion)
              ? [digestJson([locator.documentId, figure.sourceRegionId])] : [])]
          if (regionKeys.some(key => seenFigureRegions.has(key))) {
            issue('SOURCE_REFERENCES_FIGURE_DUPLICATE', figurePath, 'A source figure region may occur only once')
          }
          regionKeys.forEach(key => seenFigureRegions.add(key))
          try { assertSourceReferencePngDecodes(figure.raster) } catch (error) {
            issue(error.code, `${figurePath}.raster`, error.message)
          }
        }
        for (const [p, block] of sourceReferenceBlocks(entry).entries()) {
          const blockPath = entry.blocks ? `${entryPath}.blocks[${p}]` : `${entryPath}.paragraphs[${p}]`
          if (block.kind === 'paragraph') {
            unique(block.paragraph.paragraphId, `${blockPath}.paragraphId`)
            sourceBinding(block.paragraph.source, `${blockPath}.source`, block.paragraph.text)
            if (block.paragraph.continuationSources) {
              const { source, continuationSources, role, text } = block.paragraph
              if (kind !== 'scoring' && (kind !== 'essays' || role !== 'body')) {
                issue('SOURCE_REFERENCES_CONTINUATION_ROLE_INVALID', blockPath, 'Only essay body and scoring prose paragraphs may span source regions')
              }
              if (source.locator.kind !== 'page_region') {
                issue('SOURCE_REFERENCES_CONTINUATION_LOCATION_INVALID', `${blockPath}.source`, 'Continued paragraphs must start with a page region')
              }
              let previous = source
              for (const [c, continuation] of continuationSources.entries()) {
                const continuationPath = `${blockPath}.continuationSources[${c}]`
                sourceBinding(continuation, continuationPath, text)
                if (continuation.locator.documentId !== source.locator.documentId
                  || continuation.documentSha256 !== source.documentSha256) {
                  issue('SOURCE_REFERENCES_CONTINUATION_SOURCE_INVALID', continuationPath, 'All paragraph fragments must bind the same source document and SHA')
                }
                const before = previous.locator, after = continuation.locator
                const pageRegions = before.kind === 'page_region' && after.kind === 'page_region'
                const disjointColumn = pageRegions && after.page === before.page
                  && (after.region.x >= before.region.x + before.region.width - SOURCE_REFERENCE_REGION_TOLERANCE
                    || after.region.x + after.region.width <= before.region.x + SOURCE_REFERENCE_REGION_TOLERANCE)
                if (!pageRegions || (after.page !== before.page + 1 && !disjointColumn)) {
                  issue('SOURCE_REFERENCES_CONTINUATION_LOCATION_INVALID', continuationPath, 'Paragraph fragments must use consecutive pages or horizontally disjoint regions on the same page')
                }
                previous = continuation
              }
            }
          } else if (block.kind === 'table') {
            unique(block.tableId, `${blockPath}.tableId`)
            if (block.rows.some(row => row.length !== block.rows[0].length)) {
              issue('SOURCE_REFERENCES_TABLE_INVALID', blockPath, 'Scoring tables must be rectangular; merged cells require a separate supported representation')
            }
            for (const [r, row] of block.rows.entries()) for (const [c, cell] of row.entries()) {
              const cellPath = `${blockPath}.rows[${r}][${c}]`
              unique(cell.cellId, `${cellPath}.cellId`)
              sourceBinding(cell.source, `${cellPath}.source`, cell.text)
              if (cell.adjacentPageContinuation) sourceBinding(
                cell.adjacentPageContinuation.fragment.source, `${cellPath}.adjacentPageContinuation.fragment.source`)
            }
            const cells = block.rows.flat()
            const documentId = cells[0].source.locator.documentId
            if (cells.some(cell => cell.source.locator.documentId !== documentId)
              || new Set(cells.map(cell => digestJson(cell.source))).size !== cells.length) {
              issue('SOURCE_REFERENCES_TABLE_INVALID', blockPath, 'Table cells need distinct locations in one answer source')
            }
            const document = documents.get(documentId)
            const bytes = actualSources?.get(documentId)
            if (document?.mediaType.includes('wordprocessingml') && bytes && actualDigest(documentId) === document.sha256) {
              if (!sourceTables.has(documentId)) sourceTables.set(documentId, extractDocxDocumentStructure(bytes).tables)
              const matches = sourceTables.get(documentId).filter(table => !table.nestedTableCount
                && table.rows.length === block.rows.length && table.rows.every((row, r) =>
                  row.cells.length === block.rows[r].length && row.cells.every((cell, c) =>
                    cell.columnSpan === 1 && !cell.verticalMerge && !cell.containsDrawing
                    && !cell.containsNestedTable && cell.sourceParagraphIndexes.length === 1
                    && block.rows[r][c].source.locator.selector === `(/w:document/w:body//w:p)[${cell.sourceParagraphIndexes[0]}]`)))
              if (matches.length !== 1) docxIssue('SOURCE_REFERENCES_TABLE_INVALID', blockPath,
                'Native scoring cells must replay one complete unmerged source table in row/column order; multi-paragraph cells are not yet supported')
            }
          }
        }
      }
    }
  }
  for (const owner of writingGroups) {
    if (!seenGroups.has(owner.groupId)) issue('SOURCE_REFERENCES_GROUP_MISSING', '$.groups', `Missing Writing Task: ${owner.groupId}`)
  }
  for (const group of supplemented?.groups ?? []) {
    for (const entry of group.essays.entries.filter(entry => entry.provenance === 'unofficial')) {
      unique(entry.referenceId, '$.groups.essays.entries.referenceId')
      for (const paragraph of entry.paragraphs) unique(paragraph.paragraphId, '$.groups.essays.entries.paragraphs.paragraphId')
    }
  }
  return issues
}

export function assertSourceReferences(input) {
  const issues = validateSourceReferences(input)
  if (issues.length) throw Object.assign(new Error(`${issues[0].code}: ${issues[0].message}`), { code: issues[0].code, issues })
}
