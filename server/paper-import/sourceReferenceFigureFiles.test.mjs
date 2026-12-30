// BUB-493: writing reference figures rest beside source-references-v1.json as
// source-references/figures/<sha256>.png (storage rules S1/S2) and every reader
// gets the historical embedded view back, byte for byte.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { sourceReferenceFiguresFixture } from '../../test-fixtures/paper-import/source-reference-figures-v3/fixture.mjs'
import {
  detachSidecarFigures, hydrateSourceReferenceFigures, sourceReferenceDetachedFigureFiles, sourceReferenceFigures,
  sourceReferenceBlocks, validateSourceReferences, SOURCE_REFERENCES_FILE,
} from './sourceReferences.mjs'
import {
  figureFileReader, sourceReferenceFigureBytes, sourceReferenceFigureEntries, sourceReferenceFigurePath,
} from './sourceReferenceImages.mjs'
import { assertSourceReferenceAdmission } from './sourceReferenceAdmission.mjs'
import { assertPaperImportSourceReferences } from './storage.mjs'
import { buildAnswerOnlyHtml, buildAssembledAnswerOnlyHtml } from '../answer-renderer.mjs'
import { auditReviewFile, classifyReviewFile, longestBase64Run } from '../../shared/import-storage/reviewFileRegistry.mjs'
import { restSourceReferenceFigures } from '../../scripts/import-pipeline/source-reference-figure-files.mjs'

const current = sourceReferenceFiguresFixture(undefined, { currentCapture: true })
const legacy = sourceReferenceFiguresFixture()
const rasters = sidecar => sourceReferenceFigures(sidecar).map(({ figure }) => figure.raster)

test('detach keeps every other field, hydrates back byte-identical and SHA-names the file', () => {
  for (const input of [current, legacy]) {
    const { sidecar, files } = detachSidecarFigures(input.sourceReferences)
    assert.ok(rasters(input.sourceReferences).length > 0)
    for (const raster of rasters(sidecar)) {
      assert.equal(raster.base64, undefined)
      assert.equal(raster.path, sourceReferenceFigurePath(raster.sha256))
      assert.equal(sha256(files[raster.path]), raster.sha256)
    }
    assert.ok(Buffer.byteLength(stableStringify(sidecar)) < 64 * 1024, 'detached JSON carries no image bytes')
    const hydrated = hydrateSourceReferenceFigures(sidecar, figureFileReader(files))
    assert.equal(stableStringify(hydrated), stableStringify(input.sourceReferences))
    // An embedded sidecar is returned as is.
    assert.equal(hydrateSourceReferenceFigures(input.sourceReferences, null), input.sourceReferences)
  }
})

test('figure bytes must be the named, SHA- and size-checked file', () => {
  const { sidecar, files } = detachSidecarFigures(current.sourceReferences)
  const raster = rasters(sidecar)[0]
  const read = figureFileReader(files)
  assert.ok(sourceReferenceFigureBytes(raster, read).equals(files[raster.path]))
  assert.throws(() => sourceReferenceFigureBytes(raster, null), { code: 'SOURCE_REFERENCES_FIGURE_FILE_MISSING' })
  const tampered = Buffer.from(files[raster.path]); tampered[tampered.length - 20] ^= 1
  assert.throws(() => sourceReferenceFigureBytes(raster, () => tampered), { code: 'SOURCE_REFERENCES_FIGURE_PNG_INVALID' })
  for (const [name, mutate] of [
    ['path not named by its SHA', value => { value.path = `source-references/figures/${'0'.repeat(64)}.png` }],
    ['path traversal', value => { value.path = '../escape.png' }],
    ['extra key', value => { value.note = 'x' }],
    ['wrong byte length', value => { value.byteLength += 1 }],
    ['wrong profile', value => { value.profile = 'other' }],
  ]) {
    const value = structuredClone(raster)
    mutate(value)
    assert.throws(() => sourceReferenceFigureBytes(value, read), { code: 'SOURCE_REFERENCES_FIGURE_PNG_INVALID' }, name)
  }
})

test('validation and admission read detached figures only through the reader', () => {
  for (const input of [current, legacy]) {
    const { sidecar, files } = detachSidecarFigures(input.sourceReferences)
    assert.deepEqual(validateSourceReferences({ ...input, sidecar, readFigureFile: figureFileReader(files) }), [])
    assert.equal(validateSourceReferences({ ...input, sidecar })[0].code, 'SOURCE_REFERENCES_FIGURE_FILE_MISSING')
  }
  const { sidecar, files } = detachSidecarFigures(current.sourceReferences)
  assert.doesNotThrow(() => assertSourceReferenceAdmission({ ...current, sidecar, readFigureFile: figureFileReader(files) }))
  assert.throws(() => assertSourceReferenceAdmission({ ...current, sidecar }), { code: 'SOURCE_REFERENCES_FIGURE_FILE_MISSING' })
  const tampered = Object.fromEntries(Object.entries(files).map(([key, bytes]) => [key, Buffer.concat([bytes, Buffer.from([0])])]))
  assert.throws(() => assertSourceReferenceAdmission({ ...current, sidecar, readFigureFile: figureFileReader(tampered) }),
    { code: 'SOURCE_REFERENCES_FIGURE_PNG_INVALID' })
})

test('answer-only HTML from the hydrated view equals the embedded one', () => {
  const { sidecar, files } = detachSidecarFigures(current.sourceReferences)
  const render = sourceReferences => buildAnswerOnlyHtml({ ...current, sourceReferences, onWarning: () => {} })
  const embedded = render(current.sourceReferences)
  assert.match(embedded, /data:image\/png;base64,/)
  assert.equal(render(hydrateSourceReferenceFigures(sidecar, figureFileReader(files))), embedded)
})

test('the answer booklet prints an essay as corrected, and the sidecar stays as captured (BUB-597)', () => {
  const block = current.sourceReferences.groups.flatMap(group => group.essays.entries.flatMap(sourceReferenceBlocks)).find(({ kind }) => kind === 'paragraph')
  const { paragraphId } = block.paragraph, sealed = stableStringify(current.sourceReferences)
  const html = reviewedEssays => buildAnswerOnlyHtml({ ...current, reviewedEssays, onWarning: () => {} })
  const reviewedEssays = { paragraphs: { [paragraphId]: 'Words as corrected.' }, unplaced: [] }
  assert.match(html(reviewedEssays), /Words as corrected\./u)
  // A draft paper that takes the one writing task prints the same words.
  const { groupId } = current.sourceReferences.groups.find(group => JSON.stringify(group.essays).includes(JSON.stringify(paragraphId)))
  const assembled = buildAssembledAnswerOnlyHtml({ paperName: '草稿', items: [{ detail: { id: groupId, paperId: current.materialization.paperId, questions: [] },
    source: { ...current, reviewedEssays, onWarning: () => {} } }] })
  assert.match(assembled, /Words as corrected\./u)
  assert.equal(html({ paragraphs: {}, unplaced: [] }), html(undefined))
  assert.equal(stableStringify(current.sourceReferences), sealed)
})

test('storage registry: detached JSON and its PNGs pass, embedded base64 JSON is refused', () => {
  const embedded = Buffer.from(`${stableStringify(current.sourceReferences)}\n`)
  const { sidecar, files } = detachSidecarFigures(current.sourceReferences)
  const detached = Buffer.from(`${stableStringify(sidecar)}\n`)
  const audit = (file, bytes) => auditReviewFile({ ...file, byteLength: bytes.length }, bytes)
  // Fixture crops are small; a real 575 KB figure crosses the 64 KiB run limit.
  const base64Length = Math.max(...rasters(current.sourceReferences).map(raster => raster.base64.length))
  assert.equal(longestBase64Run(embedded) >= base64Length, true)
  assert.ok(longestBase64Run(detached) < 200, 'no embedded binary remains')
  assert.deepEqual(audit({ path: SOURCE_REFERENCES_FILE }, detached), [])
  for (const [file, bytes] of Object.entries(files)) {
    assert.equal(classifyReviewFile({ path: file }).category, 'source_reference_figure')
    assert.equal(classifyReviewFile({ path: file }).tier, 'publication')
    assert.deepEqual(audit({ path: file, role: 'source_reference_figure' }, bytes), [])
  }
  assert.equal(classifyReviewFile({ path: 'source-references/figures/x.png' }), null)
})

test('a workspace rests figures before products/push, idempotently, and keeps a retained sidecar', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-figures-'))
  try {
    const file = path.join(dir, SOURCE_REFERENCES_FILE)
    const embedded = `${stableStringify(current.sourceReferences)}\n`
    writeFileSync(file, embedded)
    assert.equal(restSourceReferenceFigures(dir, { [SOURCE_REFERENCES_FILE]: sha256(Buffer.from(embedded)) }).changed, false)
    assert.equal(readFileSync(file, 'utf8'), embedded)
    const first = restSourceReferenceFigures(dir, null)
    assert.equal(first.changed, true)
    const stored = readFileSync(file)
    assert.equal(readdirSync(path.join(dir, 'source-references/figures')).length, first.files.length)
    assert.equal(restSourceReferenceFigures(dir, null).changed, false)
    assert.ok(readFileSync(file).equals(stored))
    // Hydrating the stored form gives the exact embedded serialization back,
    // which is how a repair still replays through its sealed base receipt.
    const reader = relative => existsSync(path.join(dir, relative)) ? readFileSync(path.join(dir, relative)) : null
    assert.equal(`${stableStringify(hydrateSourceReferenceFigures(JSON.parse(stored), reader))}\n`, embedded)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('publication writes exactly the figures the sidecar names, with exact bytes', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-figures-publish-'))
  try {
    const { sidecar, files } = detachSidecarFigures(current.sourceReferences)
    const sourceReferencesBytes = Buffer.from(`${stableStringify(sidecar)}\n`)
    writeFileSync(path.join(dir, SOURCE_REFERENCES_FILE), sourceReferencesBytes)
    const packageData = { sourceReferencesBytes, sourceReferenceFigureFiles: files }
    assert.throws(() => assertPaperImportSourceReferences({ baseDir: dir, packageData }), /figure/)
    for (const [file, bytes] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      writeFileSync(path.join(dir, file), bytes)
    }
    assert.match(assertPaperImportSourceReferences({ baseDir: dir, packageData }), /^sha256:/)
    assert.throws(() => assertPaperImportSourceReferences({ baseDir: dir, packageData: { sourceReferencesBytes } }),
      { code: 'PAPER_IMPORT_OUTPUT_REJECTED' }, 'missing supplied figure bytes')
    assert.throws(() => assertPaperImportSourceReferences({ baseDir: dir, packageData: { ...packageData,
      sourceReferenceFigureFiles: { ...files, [sourceReferenceFigurePath(sha256('x'))]: Buffer.from('x') } } }),
    { code: 'PAPER_IMPORT_OUTPUT_REJECTED' }, 'undeclared extra figure')
    // Inventory helper picks only figure files.
    const entries = sourceReferenceFigureEntries([{ path: SOURCE_REFERENCES_FILE }, ...Object.keys(files).map(p => ({ path: p }))],
      p => files[p])
    assert.deepEqual(Object.keys(entries.sourceReferenceFigureFiles), Object.keys(files))
    assert.deepEqual(sourceReferenceFigureEntries([{ path: SOURCE_REFERENCES_FILE }], () => null), {})
    assert.deepEqual(Object.keys(sourceReferenceDetachedFigureFiles(sidecar, figureFileReader(files))), Object.keys(files))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
