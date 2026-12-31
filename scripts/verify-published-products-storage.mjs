import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, stat, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { archiveReviewFiles, createBlobStore } from '../server/paper-import/blobStore.mjs'
import { assertPaperAssetsStorage } from '../server/paper-import/paperStorageMount.mjs'
import { loadStoredProducts, matchesSealedPrintInputs, productInputDigest, readFrozenProducts, PRODUCT_FILES, PRODUCT_MANIFEST } from '../server/paper-import/frozenProducts.mjs'
import { readExamDate } from '../shared/examDate.mjs'
import { PAPER_PDF_PRODUCTS } from '../shared/paperPdfProducts.mjs'
import { sendListeningAudioFile } from '../server/paper-import/paperAssetStatic.mjs'
import { createExportRoutes } from '../server/exports/exportRoutes.mjs'
import { createImportReviewRoutes } from '../server/import-review/importReviewRoutes.mjs'
import { runRoutes } from '../server/router/index.mjs'
import { productPdfBytes as pdfBytes } from '../test-fixtures/paper-import/frozen-products-v1/fixture.mjs'
import { buildNck1ReviewProjection, computeSealedReviewSubjects, reviewBundleFilePaths } from '../server/import-review/revisionProjection.mjs'
import { createImportReviewStore, reviewBundleDigest } from '../server/import-review/importReviewStore.mjs'
import { SOURCE_REFERENCES_FILE } from '../server/paper-import/sourceReferences.mjs'
import { syntheticReviewReferences } from './lib/syntheticReviewAnswerFixture.mjs'
import { publishUniversalNck1Import } from '../server/paper-import/publisher.mjs'
import { loadCanonicalImportRequest } from '../server/paper-canonical/importRequest.mjs'
import { ensureCanonicalPublicationDatabaseShape } from '../server/paper-canonical/publicationSchema.mjs'
import { finalizeReviewFixture, freezeReviewFixture, publicationFixtureInput } from './lib/reviewPublicationFixture.mjs'

const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const directory = await mkdtemp(path.join(os.tmpdir(), 'eqb-product-storage-'))
const db = new DatabaseSync(':memory:')
try {
  assert.equal(readExamDate({ year: 2026, paperName: '2025年12月试题' }), null)
  assert.deepEqual(readExamDate({ year: 2025, month: 12, paperName: '2026届' }), { year: 2025, month: 12 })
  for (const month of [0, 13, 1.5, '12']) assert.throws(() => readExamDate({ year: 2025, month }))
  assert.throws(() => readExamDate({ year: 2025 }, { required: true }))

  const local = createBlobStore({ rootDir: directory })
  const source = Buffer.from('independent source bytes: 17/31')
  const blob = await local.put(source, 'audio/mpeg')
  assert.equal(blob.sha256, digest(source))
  assert.deepEqual(await local.get(blob), source)
  await local.put(source, 'audio/mpeg')
  const blobPath = path.join(directory, 'eqb-blobs/v1/sha256', blob.sha256.slice(7))
  await writeFile(blobPath, Buffer.alloc(source.length, 0x61))
  await assert.rejects(local.get(blob), /integrity/)
  await assert.rejects(local.put(source), /integrity/)
  assert.deepEqual(await readFile(blobPath), Buffer.alloc(source.length, 0x61), 'must not overwrite existing corrupt content addresses')

  const missingDiskRoot = path.join(directory, 'must-not-fall-back')
  for (const storageEnv of [
    { QUESTION_BANK_PAPER_STORAGE_MOUNT: directory },
    { QUESTION_BANK_PAPER_STORAGE_MOUNT: directory,
      QUESTION_BANK_PAPER_STORAGE_UUID: '00000000-0000-0000-0000-000000000000' },
  ]) {
    const guarded = createBlobStore({ rootDir: missingDiskRoot, storageEnv })
    await assert.rejects(guarded.put(source), { code: 'PAPER_STORAGE_MOUNT_UNAVAILABLE' })
    await assert.rejects(stat(missingDiskRoot), { code: 'ENOENT' },
      'a missing or incomplete disk binding cannot create a fallback object directory')
  }

  // The paper-asset root on the system disk is not the storage mount's to guard (2026-12-11: the
  // Owner's promote, withdraw and take-offline were refused with 503); a root inside the mount is.
  {
    const mountEnv = { QUESTION_BANK_PAPER_STORAGE_MOUNT: path.join(directory, 'mount'),
      QUESTION_BANK_PAPER_STORAGE_UUID: '00000000-0000-0000-0000-000000000000' }
    await mkdir(path.join(directory, 'mount'), { recursive: true })
    assert.doesNotThrow(() => assertPaperAssetsStorage(path.join(directory, 'system-disk-paper-assets'), mountEnv))
    assert.throws(() => assertPaperAssetsStorage(path.join(directory, 'mount', 'paper-assets'), mountEnv),
      { code: 'PAPER_STORAGE_MOUNT_UNAVAILABLE' })
    assert.throws(() => assertPaperAssetsStorage(path.join(directory, 'anything'),
      { QUESTION_BANK_PAPER_STORAGE_UUID: mountEnv.QUESTION_BANK_PAPER_STORAGE_UUID }), { code: 'PAPER_STORAGE_MOUNT_UNAVAILABLE' },
    'a UUID without a mount still refuses')
    assert.doesNotThrow(() => assertPaperAssetsStorage(path.join(directory, 'anything'), {}), 'no guard configured')
    // A root that is a dangling link into the mount (the mount is gone) is still guarded.
    const { symlinkSync } = await import('node:fs')
    symlinkSync(path.join(directory, 'mount', 'gone'), path.join(directory, 'dangling-root'))
    assert.throws(() => assertPaperAssetsStorage(path.join(directory, 'dangling-root'), mountEnv),
      { code: 'PAPER_STORAGE_MOUNT_UNAVAILABLE' })
  }

  let puts = 0
  const remoteBytes = new Map()
  const remote = createBlobStore({ backend: 'r2', bucket: 'test', endpoint: 'https://example.invalid', client: {
    async send(command) {
      if (command.constructor.name === 'PutObjectCommand') {
        puts++
        assert.equal(command.input.IfNoneMatch, '*')
        remoteBytes.set(command.input.Key, Buffer.from(command.input.Body))
        throw new Error('response lost after upload')
      }
      const bytes = remoteBytes.get(command.input.Key)
      return { ContentLength: bytes.length, Body: Readable.from([bytes]) }
    },
  } })
  const uploaded = await remote.put(source)
  assert.equal(puts, 1, 'UNKNOWN upload must reconcile, not replay')
  assert.deepEqual(await remote.get(uploaded), source)
  remoteBytes.set(`eqb-blobs/v1/sha256/${uploaded.sha256.slice(7)}`, Buffer.alloc(source.length))
  await assert.rejects(remote.get(uploaded), /integrity/)

  // Real upload route/store: two private revisions share physical bytes, not
  // just a matching digest in JSON. No finalization or publication is implied.
  const custodyRoot = path.join(directory, 'custody')
  const custody = createBlobStore({ rootDir: custodyRoot })
  const reviewStore = createImportReviewStore({ dbPath: path.join(custodyRoot, 'review.sqlite'),
    filesRoot: path.join(custodyRoot, 'revisions'), rendererBuildId: 'storage-fixture' })
  const uploadRoutes = createImportReviewRoutes({ getStore: () => reviewStore,
    getBlobStore: () => custody, agentToken: 'storage-upload-fixture' })
  const audioSource = Buffer.from('original-audio-17: distinct from normalized playback')
  const createUpload = (label, content = audioSource) => {
    const file = { path: 'source/audio.mp3', sha256: digest(content), byteLength: content.length,
      mediaType: 'audio/mpeg', role: 'source' }
    const manifest = { schemaVersion: 'web-import-review-bundle-v1', paperId: 'paper-storage-upload',
      paperName: 'Storage fixture', sourceDigest: file.sha256, candidateDigest: digest(Buffer.from(label)),
      visibleStructureDigest: file.sha256, analysisDigest: file.sha256, producerBuildId: 'storage-fixture',
      files: [file], resolvesIssueIds: [] }
    manifest.bundleDigest = reviewBundleDigest(manifest)
    const { revision } = reviewStore.createRevision(manifest)
    return { revision, file, destination: path.join(reviewStore.revisionDirectory(revision.id), file.path) }
  }
  const uploadFile = async (upload, content = audioSource, authorized = true) => {
    const request = Readable.from([content.subarray(0, 7), content.subarray(7)])
    Object.assign(request, { method: 'PUT', headers: { 'content-length': String(content.length),
      ...(authorized ? { authorization: 'Bearer storage-upload-fixture' } : {}) } })
    const output = {}
    const url = new URL(`http://localhost/api/import-agent-reviews/revisions/${upload.revision.id}/files`)
    url.searchParams.set('path', upload.file.path)
    assert.equal(await runRoutes(uploadRoutes, { request, response: {}, url,
      context: { sendJson(_response, status, body) { Object.assign(output, { status, body }) } } }), true)
    return output
  }
  const first = createUpload('first')
  assert.equal((await uploadFile(first, audioSource, false)).status, 401)
  assert.deepEqual(await readdir(reviewStore.revisionDirectory(first.revision.id)), [])
  assert.equal((await uploadFile(first, Buffer.alloc(audioSource.length))).status, 400)
  assert.equal(reviewStore.uploadStatus(first.revision.id).missingFiles.length, 1)
  assert.equal((await uploadFile(first)).status, 200)
  const second = createUpload('second')
  assert.equal((await uploadFile(second)).status, 200)
  const objectPath = path.join(custodyRoot, 'eqb-blobs/v1/sha256', first.file.sha256.slice(7))
  const physical = await Promise.all([first.destination, second.destination, objectPath].map(file => stat(file)))
  assert.equal(new Set(physical.map(file => `${file.dev}:${file.ino}`)).size, 1,
    'identical private uploads must occupy one physical file')
  for (const upload of [first, second]) assert.deepEqual(await readFile(upload.destination), audioSource)
  assert.equal((await uploadFile(first)).status, 200, 'exact upload retries stay idempotent')
  assert.deepEqual(await custody.put(audioSource, 'audio/mpeg'), {
    sha256: first.file.sha256, byteLength: first.file.byteLength, mediaType: 'audio/mpeg',
  })
  assert.equal((await stat(objectPath)).ino, physical[0].ino, 'publication reuse must preserve the stored object')
  const playback = Buffer.from('normalized-playback-31: different bytes must remain separate')
  const third = createUpload('third', playback)
  assert.equal((await uploadFile(third, playback)).status, 200)
  assert.notEqual((await stat(third.destination)).ino, physical[0].ino)
  await rm(first.destination)
  assert.deepEqual(await readFile(second.destination), audioSource, 'removing one reference must not remove another')
  await chmod(objectPath, 0o600)
  const corrupt = Buffer.alloc(audioSource.length, 0x62)
  await writeFile(objectPath, corrupt)
  const fourth = createUpload('fourth')
  assert.equal((await uploadFile(fourth)).status, 500)
  assert.equal(reviewStore.uploadStatus(fourth.revision.id).missingFiles.length, 1)
  assert.deepEqual(await readFile(objectPath), corrupt, 'corrupt addresses cannot be silently repaired by another upload')
  await assert.rejects(stat(fourth.destination), { code: 'ENOENT' })
  await assert.rejects(custody.get(first.file), /integrity/)

  // Boundary counts, different edition bytes, and a naturally five-page answer.
  const pageCounts = [12, 10, 8, 5]
  const bytes = Object.fromEntries(PRODUCT_FILES.map((file, i) => [file.path, pdfBytes(pageCounts[i], `edition ${i}`)]))
  const manifest = { schemaVersion: 'paper-pdf-products-v1', paperId: 'paper-storage-test', paperName: '源卷名',
    inputDigest: digest(Buffer.from('inputs')), files: PRODUCT_FILES.map((file, i) => ({ ...file,
      byteLength: bytes[file.path].length, sha256: digest(bytes[file.path]), pageCount: pageCounts[i] })) }
  bytes[PRODUCT_MANIFEST] = Buffer.from(JSON.stringify(manifest))
  assert.throws(() => readFrozenProducts(directory, { readArtifact: file => file === PRODUCT_MANIFEST
    ? Buffer.from(JSON.stringify({ ...manifest, files: manifest.files.slice(1) })) : bytes[file] }), /产品文件清单/,
  'historical four-product manifests still require largeComplete')
  for (const schemaVersion of ['paper-pdf-products-v1', 'paper-pdf-products-v2']) {
    const historical = { ...structuredClone(manifest), schemaVersion,
      ...(schemaVersion.endsWith('v2') ? { economyPageLimit: 9 } : {}) }
    const snapshot = { ...bytes }
    if (historical.economyPageLimit === 9) {
      const pdf = pdfBytes(9, 'historical explicit nine-page economy')
      snapshot['products/economy8.pdf'] = pdf
      Object.assign(historical.files[2], { pageCount: 9, byteLength: pdf.length, sha256: digest(pdf) })
    }
    snapshot[PRODUCT_MANIFEST] = Buffer.from(JSON.stringify(historical))
    const context = { readArtifact: file => snapshot[file], config: {} }
    for (const listeningCount of [0, 1]) {
      assert.throws(() => readFrozenProducts(directory, { ...context, listeningCount }), /听力声明/,
        `${schemaVersion} with supplied source context requires two Canonical listening groups`)
    }
    assert.equal(readFrozenProducts(directory, { ...context, listeningCount: 2 }).manifest.schemaVersion, schemaVersion)
    assert.equal(readFrozenProducts(directory, { readArtifact: context.readArtifact, listeningCount: 2 }).manifest.schemaVersion, schemaVersion)
    assert.throws(() => readFrozenProducts(directory, { ...context, listeningCount: 2,
      config: { listening: 'absent-by-exam-design' } }), /听力声明/)
  }
  for (const [index, pages, claimed, expected] of [
    [0, 13, 13, /产品规格/], [1, 11, 11, /产品规格/],
    [2, 7, 7, /产品规格/], [2, 9, 9, /产品规格/],
    [0, 13, 12, /实际页数/], [3, 6, 5, /实际页数/],
    [3, null, 5, /无法解析/],
  ]) {
    const changed = structuredClone(manifest)
    const name = changed.files[index].path
    const pdf = pages === null ? Buffer.from('%PDF-1.7\nnot a real document\n%%EOF') : pdfBytes(pages, 'changed')
    Object.assign(changed.files[index], { pageCount: claimed, byteLength: pdf.length, sha256: digest(pdf) })
    const snapshot = { ...bytes, [name]: pdf, [PRODUCT_MANIFEST]: Buffer.from(JSON.stringify(changed)) }
    assert.throws(() => readFrozenProducts(directory, { readArtifact: file => snapshot[file] }), expected)
  }
  const analysisPath = 'products/analysis.pdf'
  const analysisPdf = pdfBytes(17, 'naturally paginated revision analysis')
  const analysisDigest = digest(Buffer.from('same-revision analysis sidecars'))
  const analysisManifest = { ...manifest, analysisDigest, files: [...manifest.files,
    { path: analysisPath, mediaType: 'application/pdf', role: 'pdf_product',
      pageCount: 17, byteLength: analysisPdf.length, sha256: digest(analysisPdf) }] }
  const analysisManifestBytes = Buffer.from(JSON.stringify(analysisManifest))
  const withAnalysis = { ...bytes, [PRODUCT_MANIFEST]: analysisManifestBytes, [analysisPath]: analysisPdf }
  const readAnalysis = file => withAnalysis[file]
  assert.equal(readFrozenProducts(directory, { readArtifact: readAnalysis, analysisDigest,
    config: {}, listeningCount: 2 }).manifest.files.length, 5)
  assert.throws(() => readFrozenProducts(directory, { readArtifact: readAnalysis, analysisDigest: null }),
    /输入或产品文件清单/)
  assert.throws(() => readFrozenProducts(directory, { readArtifact: file => file === analysisPath ? null : readAnalysis(file) }),
    /文件缺失或已改变/)
  assert.equal(readFrozenProducts(directory, { readArtifact: file => bytes[file], analysisDigest }).manifest.files.length, 4)

  const files = {}
  for (const [name, data] of Object.entries(bytes)) files[name] = await local.put(data)
  const consumption = { paperId: manifest.paperId, sourceAssetVersion: 2, publicationDigest: digest(Buffer.from('publication-two')) }
  const report = { paperId: manifest.paperId, assetVersion: 2, versionName: 'v2', canonicalPublicationDigest: consumption.publicationDigest,
    pdfProducts: { approvalId: 'approval-two', revisionId: 'revision-two', bundleDigest: digest(Buffer.from('review-two')), manifestDigest: digest(bytes[PRODUCT_MANIFEST]) } }
  report.fileStorage = { schemaVersion: 'review-file-storage-v1', store: local.identity, bundleDigest: report.pdfProducts.bundleDigest, files }
  db.exec(await readFile(new URL('../data/sql/schema.sql', import.meta.url), 'utf8'))
  ensureCanonicalPublicationDatabaseShape(db)
  db.prepare(`INSERT INTO paper_import_runs (id, paper_id, asset_version, status, publish_report_json)
    VALUES ('products-run', ?, 2, 'published', ?)`).run(manifest.paperId, JSON.stringify(report))
  db.prepare(`INSERT INTO canonical_paper_publications
    (paper_id, version_name, source_asset_version, publication_digest, is_current)
    VALUES (?, 'v2', 2, ?, 1)`).run(manifest.paperId, consumption.publicationDigest)
  db.prepare(`INSERT INTO paper_asset_versions (id, paper_id, asset_version, version_name, version_dir)
    VALUES ('products-v2', ?, 2, 'v2', ?)`).run(manifest.paperId, path.join(directory, manifest.paperId, 'versions/v2'))
  const calls = []
  const blobStore = { identity: local.identity, get(file) { calls.push(file.sha256); return local.get(file) } }
  const load = edition => loadStoredProducts({ db, consumption, edition, blobStore })
  const inventory = await load()
  assert.deepEqual(inventory.manifest.files, manifest.files)
  assert.deepEqual(calls.splice(0), [files[PRODUCT_MANIFEST].sha256])
  await assert.rejects(loadStoredProducts({ db,
    consumption: { ...consumption, publicationDigest: digest(Buffer.from('another revision')) }, blobStore }), { code: 'FROZEN_PRODUCTS_INVALID' })
  await writeFile(path.join(directory, 'eqb-blobs/v1/sha256', files['products/answerOnly.pdf'].sha256.slice(7)), bytes['products/economy8.pdf'])
  assert.equal((await load()).manifest.files.length, manifest.files.length)
  assert.deepEqual(calls.splice(0), [files[PRODUCT_MANIFEST].sha256])
  const economy = await load('economy8')
  assert.deepEqual(economy.bytes['products/economy8.pdf'], bytes['products/economy8.pdf'])
  assert.deepEqual(calls.splice(0), [files[PRODUCT_MANIFEST].sha256, files['products/economy8.pdf'].sha256])
  await assert.rejects(load('answerOnly'), /integrity/)
  await assert.rejects(load('analysis'), /产品不存在/)
  const manifestBlob = await local.put(analysisManifestBytes)
  const analysisBlob = await local.put(analysisPdf)
  const analysisReport = { ...report, pdfProducts: { ...report.pdfProducts, manifestDigest: manifestBlob.sha256 },
    fileStorage: { ...report.fileStorage, files: { ...files,
      [PRODUCT_MANIFEST]: manifestBlob, [analysisPath]: analysisBlob } } }
  db.prepare('UPDATE paper_import_runs SET publish_report_json = ?').run(JSON.stringify(analysisReport))
  assert.deepEqual((await load('analysis')).bytes[analysisPath], analysisPdf)

  // Reuse the source fixture without executing its full verifier. Exercise the
  // real projection/publication gates, not only a synthetic published report.
  const previousFixtureOnly = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  let makeReviewRoot
  try {
    process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
    ;({ makeReviewRoot } = await import('./verify-universal-nck1-publish.mjs'))
  } finally {
    if (previousFixtureOnly === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previousFixtureOnly
  }
  const fixture = makeReviewRoot(path.join(directory, 'review-fixture'), 'paper-product-contract', undefined, { listening: true })
  const configPath = path.join(fixture.reviewRoot, 'config.json')
  const config = JSON.parse(await readFile(configPath, 'utf8'))
  config.pdfProductsRequired = true
  config.provenance = { ...config.provenance, year: 2026, month: 4 }
  await writeFile(configPath, JSON.stringify({ ...config, listening: 'absent-by-exam-design' }))
  assert.throws(() => buildNck1ReviewProjection(fixture.reviewRoot), /听力声明/,
    'a complete listening source cannot declare listening absent')
  await writeFile(configPath, JSON.stringify(config))
  const references = syntheticReviewReferences(fixture.projection)
  assert(references, 'expected the synthetic answer PDF')
  const referencesPath = path.join(fixture.reviewRoot, SOURCE_REFERENCES_FILE)
  await writeFile(referencesPath, JSON.stringify(references))
  const inputIdentity = buildNck1ReviewProjection(fixture.reviewRoot, { requireAnalyses: true })
  const fixturePageCounts = [12, 10, 9, 5]
  const fixtureBytes = { ...bytes, 'products/economy8.pdf': pdfBytes(9, 'explicit nine-page product') }
  await mkdir(path.join(fixture.reviewRoot, 'products'))
  const productManifest = { ...manifest, schemaVersion: 'paper-pdf-products-v2', economyPageLimit: 9,
    paperId: fixture.projection.paperId,
    paperName: fixture.projection.paperName, examDate: { year: 2026, month: 4 },
    files: PRODUCT_FILES.map((file, index) => ({ ...file, pageCount: fixturePageCounts[index],
      byteLength: fixtureBytes[file.path].length, sha256: digest(fixtureBytes[file.path]) })),
    inputDigest: productInputDigest(fixture.reviewRoot, reviewBundleFilePaths(fixture.reviewRoot)) }
  for (const file of PRODUCT_FILES) await writeFile(path.join(fixture.reviewRoot, file.path), fixtureBytes[file.path])
  await writeFile(path.join(fixture.reviewRoot, PRODUCT_MANIFEST), JSON.stringify(productManifest))
  assert.throws(() => buildNck1ReviewProjection(fixture.reviewRoot), /输入或产品文件清单/,
    'a nine-page manifest cannot opt in an otherwise eight-page paper')
  const paginationPlan = { schemaVersion: 'paper-pagination-plan-v5', paperId: inputIdentity.paperId,
    sourceDigest: inputIdentity.sourceDigest, candidateDigest: inputIdentity.candidateDigest,
    editions: { economy8: { targetPages: 9, includeListening: false, omitCover: false, coverGapsPt: null,
      allowSplitOptionBank: false, breakSlotIds: ['writing.continuation'], layout: {
        profile: 'student-friendly-economy-v2', fontSizePt: 10.5, figureLayout: 'float80',
        answerBoxHeightsMm: { application: 65, continuation: 57 },
      } } } }
  await writeFile(path.join(fixture.reviewRoot, 'pagination-plan.json'), JSON.stringify(paginationPlan))
  assert.throws(() => buildNck1ReviewProjection(fixture.reviewRoot), /输入或产品文件清单/,
    'adding the plan invalidates the previous product input digest')
  productManifest.inputDigest = productInputDigest(fixture.reviewRoot, reviewBundleFilePaths(fixture.reviewRoot))
  await writeFile(path.join(fixture.reviewRoot, PRODUCT_MANIFEST), JSON.stringify(productManifest))
  const printInventory = reviewBundleFilePaths(fixture.reviewRoot)
  const metadata = { path: 'public-search-metadata-v1.json', mediaType: 'application/json', role: 'public_search_metadata' }
  const metadataPath = path.join(fixture.reviewRoot, metadata.path)
  await writeFile(metadataPath, JSON.stringify({ tags: ['before'] }))
  const previousConfig = await readFile(configPath)
  const legacyInputFiles = [...printInventory, metadata]
  const legacy = { ...productManifest,
    inputDigest: productInputDigest(fixture.reviewRoot, legacyInputFiles, null, { legacy: true }) }
  await writeFile(path.join(fixture.reviewRoot, PRODUCT_MANIFEST), JSON.stringify(legacy))
  const sealedFiles = await Promise.all(legacyInputFiles.map(async file => {
    const data = await readFile(path.join(fixture.reviewRoot, file.path))
    return { ...file, sha256: digest(data), byteLength: data.length }
  }))
  const sealed = { paperId: fixture.projection.paperId, sourceDigest: inputIdentity.sourceDigest,
    candidateDigest: inputIdentity.candidateDigest, files: sealedFiles }
  sealed.bundleDigest = reviewBundleDigest(sealed)
  const base = { revision: { ...sealed, id: 'rev-old-products', reviewKind: 'candidate',
    state: 'approved', finalizedAt: '2026-04-12T00:00:00Z', manifest: sealed }, configBytes: previousConfig }
  await writeFile(metadataPath, JSON.stringify({ tags: ['after'] }))
  await writeFile(configPath, JSON.stringify({ ...config, provenance: { ...config.provenance, defaultTags: ['changed'] } }))
  assert.equal(productInputDigest(fixture.reviewRoot, legacyInputFiles), productManifest.inputDigest)
  assert.throws(() => buildNck1ReviewProjection(fixture.reviewRoot), /输入或产品文件清单/)
  const reused = buildNck1ReviewProjection(fixture.reviewRoot, {}, base)
  assert.deepEqual(reused.frozenProducts.manifest, legacy)
  const reusedFromView = buildNck1ReviewProjection(fixture.reviewRoot, {}, { ...base, configBytes: new Uint8Array(previousConfig) })
  assert.deepEqual(reusedFromView.frozenProducts.manifest, legacy)
  assert.deepEqual(reused.frozenProducts.bytes['products/answerOnly.pdf'], fixtureBytes['products/answerOnly.pdf'])
  const materializationPath = path.join(fixture.reviewRoot, printInventory.find(file => file.role === 'materialization').path)
  const materializationBytes = await readFile(materializationPath)
  const changedMaterialization = JSON.parse(materializationBytes)
  const question = changedMaterialization.groups.find(group => group.questions.length).questions[0]
  question.stem = 'Changed question text?'
  await writeFile(materializationPath, JSON.stringify(changedMaterialization))
  const changedPrintDigest = productInputDigest(fixture.reviewRoot, printInventory)
  assert.equal(matchesSealedPrintInputs({ rootDir: fixture.reviewRoot, inputDigest: changedPrintDigest,
    sealedFiles, sealedConfigBytes: previousConfig }), false, 'edited question needs a new freeze')
  const refreezeRoot = path.join(directory, 'refreeze')
  await cp(fixture.reviewRoot, refreezeRoot, { recursive: true })
  for (const file of ['pagination-plan.json', SOURCE_REFERENCES_FILE]) await rm(path.join(refreezeRoot, file))
  const refrozen = freezeReviewFixture(refreezeRoot)
  assert.notEqual(refrozen.candidateDigest, inputIdentity.candidateDigest)
  assert.notEqual(refrozen.frozenProducts.manifest.inputDigest, legacy.inputDigest)
  assert.equal(refrozen.frozenProducts.manifest.inputDigest, refrozen.printInputDigest)
  await writeFile(materializationPath, materializationBytes)
  await writeFile(configPath, previousConfig)
  await rm(metadataPath)
  await writeFile(path.join(fixture.reviewRoot, PRODUCT_MANIFEST), JSON.stringify(productManifest))
  const projection = buildNck1ReviewProjection(fixture.reviewRoot, { requireAnalyses: true })
  assert.equal(projection.sourceDigest, inputIdentity.sourceDigest)
  assert.equal(projection.candidateDigest, inputIdentity.candidateDigest)
  await rm(referencesPath)
  const withoutReferences = { ...productManifest,
    inputDigest: productInputDigest(fixture.reviewRoot, reviewBundleFilePaths(fixture.reviewRoot)) }
  await writeFile(path.join(fixture.reviewRoot, PRODUCT_MANIFEST), JSON.stringify(withoutReferences))
  // The current source's confirmed sample bodies reject a missing sidecar at
  // source admission, before the frozen-product missing-reference guard.
  assert.throws(() => buildNck1ReviewProjection(fixture.reviewRoot), {
    code: 'SOURCE_REFERENCES_ESSAY_COVERAGE_INVALID',
  }, 'confirmed source samples cannot disappear when the reference sidecar is removed')
  await writeFile(referencesPath, JSON.stringify(references))
  await writeFile(path.join(fixture.reviewRoot, PRODUCT_MANIFEST), JSON.stringify(productManifest))
  const refreshRoot = path.join(directory, 'analysis-refresh')
  await cp(fixture.reviewRoot, refreshRoot, { recursive: true })
  await writeFile(path.join(refreshRoot, analysisPath), analysisPdf)
  await writeFile(path.join(refreshRoot, PRODUCT_MANIFEST), JSON.stringify({
    ...productManifest, analysisDigest: projection.analysisDigest,
    files: [...productManifest.files, analysisManifest.files.at(-1)],
  }))
  const readingPath = path.join(refreshRoot, 'analysis-reading-a.json')
  const reading = JSON.parse(await readFile(readingPath, 'utf8'))
  Object.values(reading.groups)[0].overview += ' 更新讲评。'
  await writeFile(readingPath, JSON.stringify(reading))
  const refresh = spawnSync(process.execPath, [
    fileURLToPath(new URL('./import-pipeline/freeze-products.mjs', import.meta.url)), '--paper-dir', refreshRoot,
  ], { encoding: 'utf8', timeout: 60_000 })
  assert.equal(refresh.status, 0, refresh.stderr || String(refresh.error))
  const refreshed = buildNck1ReviewProjection(refreshRoot, { requireAnalyses: true })
  assert.notEqual(refreshed.analysisDigest, projection.analysisDigest)
  assert.equal(refreshed.frozenProducts.manifest.analysisDigest, refreshed.analysisDigest)
  assert.deepEqual(refreshed.frozenProducts.manifest.files.slice(0, 4), productManifest.files)
  for (const file of productManifest.files) assert.deepEqual(refreshed.frozenProducts.bytes[file.path], fixtureBytes[file.path])
  assert.notDeepEqual(refreshed.frozenProducts.bytes[analysisPath], analysisPdf)

  const { store: refreshStore, revision: refreshRevision, dbPath: refreshDbPath } = finalizeReviewFixture({
    directory: refreshRoot, output: path.join(directory, 'sealed-analysis-refresh'), projection: refreshed, approve: false,
  })
  const refreshDb = new DatabaseSync(refreshDbPath, { readOnly: true })
  const preview = refreshDb.prepare('SELECT * FROM import_review_product_previews WHERE revision_id = ?').get(refreshRevision.id)
  refreshDb.close()
  const subjects = computeSealedReviewSubjects({
    directory: refreshStore.revisionDirectory(refreshRevision.id), revision: refreshRevision, preview,
    storedFiles: refreshRevision.manifest.files,
  })
  assert.equal(subjects.target?.ok, true, JSON.stringify(subjects.target ?? subjects.baseline))
  assert.equal(subjects.target.subjectDigest, subjects.baseline.subjectDigest)
  const analysisPreviewRoutes = createImportReviewRoutes({ getStore: () => refreshStore })
  for (const [suffix, role, status] of [
    ['products', 'owner', 200], ['pdf?edition=analysis', 'owner', 200],
    ['products', 'member', 403], ['pdf?edition=analysis', 'member', 403],
  ]) {
    const output = {}
    const response = { writeHead(status, headers) { Object.assign(output, { status, headers }) },
      end(body) { output.body = body } }
    const url = new URL(`http://fixture/api/import-review-preview/revisions/${refreshRevision.id}/${suffix}`)
    await runRoutes(analysisPreviewRoutes, { request: { method: 'GET' }, response, url,
      context: { session: { role }, sendJson(_response, status, body) { Object.assign(output, { status, body }) } } })
    assert.equal(output.status, status)
    if (status === 200 && suffix === 'products') assert.equal(output.body.analysisAvailable, true)
    if (status === 200 && suffix !== 'products') {
      assert.deepEqual(output.body, refreshed.frozenProducts.bytes[analysisPath])
      assert.equal(output.headers['x-eqb-pagination-edition'], 'analysis')
    }
  }

  const reviewFiles = reviewBundleFilePaths(fixture.reviewRoot).map(file => {
    const data = projection.frozenProducts.bytes[file.path]
    return { ...file, ...(data ? { sha256: digest(data), byteLength: data.length } : {}) }
  })
  for (const file of reviewFiles) if (!file.sha256) {
    const data = await readFile(path.join(fixture.reviewRoot, file.path))
    Object.assign(file, { sha256: digest(data), byteLength: data.length })
  }
  const reviewManifest = { schemaVersion: 'web-import-review-bundle-v1', paperId: projection.paperId,
    paperName: projection.paperName, sourceDigest: projection.sourceDigest, candidateDigest: projection.candidateDigest,
    visibleStructureDigest: projection.visibleStructureDigest, analysisDigest: projection.analysisDigest,
    producerBuildId: 'product-storage-verifier', files: reviewFiles, resolvesIssueIds: [] }
  reviewManifest.bundleDigest = reviewBundleDigest(reviewManifest)
  const previewDb = path.join(directory, 'product-preview.sqlite')
  const previewFiles = path.join(directory, 'product-preview-files')
  const previewStore = createImportReviewStore({ dbPath: previewDb, filesRoot: previewFiles,
    rendererBuildId: 'product-preview-fixture' })
  const previewRevision = previewStore.createRevision(reviewManifest).revision
  for (const file of reviewManifest.files) {
    const upload = previewStore.fileForUpload(previewRevision.id, file.path)
    await mkdir(path.dirname(upload.destination), { recursive: true })
    await writeFile(upload.destination, await readFile(path.join(fixture.reviewRoot, file.path)))
    previewStore.completeFileUpload(previewRevision.id, file.path, file)
  }
  previewStore.finalizeRevision(previewRevision.id)
  const previewReader = createImportReviewStore({ dbPath: previewDb, filesRoot: previewFiles,
    rendererBuildId: 'product-preview-fixture',
    projectRevision() { throw new Error('Product reads cannot reprocess source') } })
  const previewRoutes = createImportReviewRoutes({ getStore: () => previewReader,
    buildPrintHtml() { throw new Error('Frozen products cannot render on GET') } })
  const readPreview = async (suffix, role = 'owner') => {
    const output = { headers: {} }
    const response = { writeHead(status, headers) { Object.assign(output, { status, headers }) },
      end(body) { output.body = body } }
    const url = new URL(`http://fixture/api/import-review-preview/revisions/${previewRevision.id}/${suffix}`)
    await runRoutes(previewRoutes, { request: { method: 'GET' }, response, url,
      context: { session: { role }, sendJson(_response, status, body) { Object.assign(output, { status, body }) } } })
    return output
  }
  assert.equal((await readPreview('products', 'member')).status, 403)
  assert.deepEqual((await readPreview('products')).body, {
    paperId: projection.paperId, revisionId: previewRevision.id, editions: Object.keys(PAPER_PDF_PRODUCTS),
  }, 'private inventory must use the requested sealed revision without source reprocessing')
  for (const [index, edition] of Object.keys(PAPER_PDF_PRODUCTS).entries()) {
    assert.equal((await readPreview(`pdf?edition=${edition}`, 'member')).status, 403)
    const pdf = await readPreview(`pdf?edition=${edition}`)
    assert.equal(pdf.status, 200)
    assert.deepEqual(pdf.body, fixtureBytes[`products/${edition}.pdf`])
    assert.equal(pdf.headers['x-eqb-pagination-pages'], String(fixturePageCounts[index]))
    assert.equal(pdf.headers['x-eqb-pagination-mode'], 'frozen')
    const print = await readPreview(`print?edition=${edition}`)
    assert.equal(print.status, 200)
    assert.match(print.body, /data:application\/pdf;base64,/)
  }
  assert.deepEqual((await readPreview('asset/paper-asset.json')).body,
    JSON.parse(JSON.stringify(projection.paperAsset)))
  const previewConsumption = (await readPreview('consumption')).body
  assert.match(previewConsumption.listeningAudio.url, new RegExp(previewRevision.id))
  assert.equal(previewConsumption.listeningAudio.sha256, projection.listeningReview.audio.playbackAudioSha256)
  const changedPdf = path.join(previewFiles, previewRevision.id, 'products/economy8.pdf')
  await writeFile(changedPdf, bytes['products/largeNoListening.pdf'])
  assert.equal((await readPreview('products')).status, 409,
    'inventory cannot offer a product whose sealed bytes changed')
  assert.equal((await readPreview('pdf?edition=economy8')).status, 409,
    'changed frozen bytes must fail instead of rendering a replacement')
  const publicationDb = new DatabaseSync(':memory:')
  try {
    publicationDb.exec(await readFile(new URL('../data/sql/schema.sql', import.meta.url), 'utf8'))
    const reviewed = finalizeReviewFixture({ directory: fixture.reviewRoot,
      output: path.join(directory, 'publication-review'), manifest: reviewManifest, projection })
    const input = { reviewRootDir: fixture.reviewRoot, approvedManifest: reviewManifest,
      ...publicationFixtureInput(reviewed), fileStorage: null,
      canonicalRequest: loadCanonicalImportRequest(fixture.requestPath), db: publicationDb,
      paperAssetsDir: path.join(directory, 'published-fixture') }
    assert.throws(() => publishUniversalNck1Import(input), /formal storage/)
    const storage = await archiveReviewFiles({ rootDir: fixture.reviewRoot, manifest: reviewManifest,
      blobStore: createBlobStore({ rootDir: path.join(directory, 'publication-blobs') }) })
    const result = publishUniversalNck1Import({ ...input, fileStorage: storage })
    assert.equal(result.ok, true)
    const publicationStore = createBlobStore({ rootDir: path.join(directory, 'publication-blobs') })
    for (const file of PRODUCT_FILES) {
      const official = await loadStoredProducts({ db: publicationDb, consumption: Object.values(result.publish.consumers)[0],
        edition: path.basename(file.path, '.pdf'), blobStore: publicationStore })
      assert.deepEqual(official.bytes[file.path], fixtureBytes[file.path])
    }
  } finally { publicationDb.close() }

  // GET success alone cannot catch a missing HEAD registration in this router.
  const routes = createExportRoutes({})
  const routeContext = { draftPaperStore: {
    async getPublishedPaperProductInventory(paperId, publicationDigest) {
      assert.equal(paperId, manifest.paperId)
      if (publicationDigest !== consumption.publicationDigest) throw new Error('publication mismatch')
      return { paperId, publicationDigest, editions: Object.keys(PAPER_PDF_PRODUCTS), analysisAvailable: true }
    },
    async getPublishedPaperProduct(paperId, edition, publicationDigest) {
      assert.equal(paperId, manifest.paperId)
      assert.equal(publicationDigest, consumption.publicationDigest)
      return { draftPaper: { title: '源卷名' }, pdfBytes: withAnalysis[`products/${edition}.pdf`],
        paginatedHtml: '<!doctype html><title>源卷名</title>' }
    },
  } }
  for (const publicationDigest of [consumption.publicationDigest, digest(Buffer.from('wrong publication'))]) {
    const output = {}
    const url = new URL(`http://localhost/api/exports/papers/${manifest.paperId}/products`)
    url.searchParams.set('publicationDigest', publicationDigest)
    await runRoutes(routes, { request: { method: 'GET' },
      response: { setHeader(name, value) { output[name] = value } }, url,
      context: { ...routeContext, sendJson(_response, status, body) { Object.assign(output, { status, body }) } } })
    assert.equal(output['cache-control'], 'private, no-store')
    assert.equal(output.status, publicationDigest === consumption.publicationDigest ? 200 : 409)
    if (output.status === 200) assert.deepEqual(output.body, {
      paperId: manifest.paperId, publicationDigest, editions: Object.keys(PAPER_PDF_PRODUCTS), analysisAvailable: true,
    })
  }
  for (const edition of [...Object.keys(PAPER_PDF_PRODUCTS), 'analysis']) {
    for (const product of ['pdf', 'print']) {
      const url = new URL(`http://localhost/api/exports/papers/${manifest.paperId}/${product}`)
      url.searchParams.set('edition', edition)
      url.searchParams.set('publicationDigest', consumption.publicationDigest)
      const outputs = {}
      for (const method of ['GET', 'HEAD']) {
        const output = { headers: {} }
        const response = { setHeader(name, value) { output.headers[name] = value },
          writeHead(status, headers) { output.status = status; Object.assign(output.headers, headers) },
          end(body) { output.body = body } }
        assert.equal(await runRoutes(routes, { request: { method }, response, url, context: routeContext }), true)
        assert.equal(output.status, 200)
        assert.equal(output.headers['cache-control'], 'private, no-store')
        outputs[method] = output
      }
      assert.deepEqual(outputs.HEAD.headers, outputs.GET.headers)
      assert.equal(outputs.HEAD.body, undefined)
      assert.equal(outputs.GET.headers['content-length'], Buffer.byteLength(outputs.GET.body))
      if (product === 'pdf') {
        assert.equal(outputs.GET.headers['content-type'], 'application/pdf')
        assert.deepEqual(outputs.GET.body, withAnalysis[`products/${edition}.pdf`])
      } else {
        assert.equal(outputs.GET.headers['content-type'], 'text/html; charset=utf-8')
        assert.equal(outputs.GET.body, '<!doctype html><title>源卷名</title>')
      }
    }
  }

  const audio = Buffer.from('0123456789abcdefghij')
  for (const [method, range, status, expected] of [
    ['GET', 'bytes=3-8', 206, '345678'], ['GET', 'bytes=-4', 206, 'ghij'],
    ['GET', 'bytes=20-', 416, undefined], ['HEAD', 'bytes=3-8', 206, undefined],
  ]) {
    let output
    const response = { writeHead(code, headers) { output = { code, headers } }, end(body) { output.body = body?.toString() } }
    sendListeningAudioFile({ method, headers: { range } }, response, null, { bytes: audio })
    assert.equal(output.code, status)
    assert.equal(output.body, expected)
    if (status === 206) assert.equal(output.headers['content-length'], range === 'bytes=-4' ? 4 : 6)
  }
  console.log('PASS immutable local/remote bytes, UNKNOWN reconciliation, exact publication products, GET/HEAD parity, dates, audio ranges')
  await import('./verify-no-listening-products.mjs')
} finally {
  db.close()
  await rm(directory, { recursive: true, force: true })
}
