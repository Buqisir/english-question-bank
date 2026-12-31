#!/usr/bin/env node
// BUB-378 regression: pruning superseded Review revisions and unreferenced blobs
// never touches what is still in use. Synthetic database rows and files only.
//   1. retention: latest, live states, promotion, shipping guard, publication
//      request, open issue, base of an open upload and the grace period keep;
//   2. hard links shared with kept files survive; freed bytes count per inode;
//   3. blob roots: kept files, sealed-publication manifest, main-database
//      publication records; young blobs stay; others go;
//   4. apply re-checks inside the transaction (a revision made latest after the
//      plan stays); records the prune; the store answers 410, not 500;
//   5. one exclusive lock for runs that write; a dry run takes no lock and writes
//      nothing; --auto obeys the policy;
//   6. the root scan pages in short statements: a busy_timeout=0 writer (as in
//      the service) is never blocked for longer than one small batch;
//   7. the scan holds one batch in memory: 400 MB of rows pass through a
//      process whose peak RSS grows by less than 200 MB;
//   8. with a real finalized paper: after its superseded revision is pruned the
//      Review list, paper detail and latest preview still answer 200, and a
//      preview of the pruned revision answers 410 (never 500).
import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { createServer } from 'node:http'
import { EventEmitter } from 'node:events'
import { ensureCanonicalPublicationDatabaseShape } from '../server/paper-canonical/publicationSchema.mjs'
import { createImportReviewStore, reviewBundleDigest } from '../server/import-review/importReviewStore.mjs'
import { createImportReviewRoutes } from '../server/import-review/importReviewRoutes.mjs'
import { runRoutes } from '../server/router/index.mjs'
import { freezeReviewFixture, finalizeReviewFixture, reviewFixtureManifest } from './lib/reviewPublicationFixture.mjs'
import {
  acquirePruneLock, applyImportOpsPrune, planImportOpsPrune, PRUNE_POLICY_FILE,
} from '../server/import-review/importOpsPrune.mjs'
import { startImportOpsPruneSchedule } from '../server/import-review/importOpsPruneSchedule.mjs'
import { reviewBundleFilePaths } from '../server/import-review/revisionProjection.mjs'
import { LISTENING_REVIEW_FILE, listeningReviewSubject } from '../server/paper-import/listeningReview.mjs'
import { withListeningRuleFixture } from './lib/listeningRuleEvidenceFixture.mjs'
import { auditReviewFiles } from '../shared/import-storage/reviewFileRegistry.mjs'
import { restoreSealedReviewPublication } from '../server/import-review/sealedPublication.mjs'
import { migrateSealedSourceCapture } from '../server/import-review/sourceCaptureMigration.mjs'
import { collectRecordedBlobDigests } from '../server/import-review/importOpsPrune.mjs'
import { compressLegacyListeningRules, compressReviewFile } from '../server/import-review/reviewFileCompression.mjs'
import { archiveReviewFiles, createBlobStore } from '../server/paper-import/blobStore.mjs'
import { gzipSync } from 'node:zlib'

// ADR-0028 step 3 (storage rule S4). Compress a real listening revision's rule
// evidence in place, then read it through every kind of reader: the file
// download, the sealed restore and projection snapshots, and formal storage.
// Each gets the original bytes; a .gz holding other bytes fails closed.
async function verifyListeningRuleCompression({ store, filesRoot, revisionId, output }) {
  const revision = store.getRevision(revisionId)
  const rule = revision.manifest.files.find(file => /^listening-review-evidence\/[^/]+-rule\.json$/.test(file.path))
  assert.ok(rule, 'fixture revision carries rule evidence')
  const revisionDir = path.join(filesRoot, revisionId)
  const wholePath = path.join(revisionDir, rule.path)
  const original = readFileSync(wholePath)
  const commitment = store.sealedPublicationCommitmentForRevision(revisionId)
  const restore = () => restoreSealedReviewPublication({ directory: revisionDir, revision, ...commitment })
  const before = { restored: restore().packageData, projection: store.projectionForRevision(revisionId).projection }
  const blobRoot = path.join(output, 'rule-blobs')
  const blobPath = path.join(blobRoot, 'eqb-blobs', 'v1', 'sha256', rule.sha256.slice(7))
  mkdirSync(path.dirname(blobPath), { recursive: true })
  if (!existsSync(blobPath)) linkSync(wholePath, blobPath)

  const opsDbPath = path.join(output, 'review.sqlite')
  const dry = compressLegacyListeningRules({ opsDbPath, filesRoot, blobRoot, minBytes: 0 })
  assert.ok(dry.would_compress?.files >= 1, JSON.stringify(dry))
  assert.ok(existsSync(wholePath) && !existsSync(`${wholePath}.gz`), 'dry run changes nothing')
  // A blob a publish receipt (main database) names is formal storage and stays.
  const mainDb = path.join(output, 'rule-main.sqlite')
  const main = new DatabaseSync(mainDb)
  main.exec('CREATE TABLE receipts (body TEXT)')
  main.prepare('INSERT INTO receipts VALUES (?)').run(JSON.stringify({ fileStorage: { files: { [rule.path]: { sha256: rule.sha256 } } } }))
  main.close()
  const outcomes = new Map()
  compressLegacyListeningRules({ opsDbPath, mainDbPaths: [mainDb], filesRoot, blobRoot, minBytes: 0, apply: true,
    onResult: result => outcomes.set(result.revisionId, result.status) })
  assert.equal(outcomes.get(revisionId), 'skip_blob_recorded', JSON.stringify([...outcomes]))
  // Its own inventories (file rows, manifest, review subject) do not keep a blob.
  assert.equal(new DatabaseSync(opsDbPath, { readOnly: true }).prepare('SELECT count(*) AS n FROM review_subject WHERE revision_id = ?').get(revisionId).n, 1)
  assert.ok(!collectRecordedBlobDigests({ opsDbPath }).has(rule.sha256.slice(7)), 'review subject is not a storage record')
  assert.ok(existsSync(wholePath) && existsSync(blobPath) && !existsSync(`${wholePath}.gz`), 'recorded blob is kept')
  const applied = compressReviewFile(revisionDir, rule, { blobRoot, minBytes: 0, apply: true, recordedDigests: new Set() })
  assert.equal(applied.status, 'compressed')
  assert.equal(applied.blobLinked, true)
  assert.ok(!existsSync(wholePath) && existsSync(`${wholePath}.gz`) && !existsSync(blobPath))
  assert.equal(compressReviewFile(revisionDir, rule, { blobRoot, minBytes: 0, apply: true, recordedDigests: new Set() }).status, 'already_compressed')

  const read = store.verifiedFileForRead(revisionId, rule.path)
  assert.equal(read.filePath, null)
  assert.deepEqual(read.readBytes(), original, 'download serves the original bytes')
  assert.deepEqual(restore().packageData, before.restored, 'sealed restore reads through the compressed file')
  assert.equal(JSON.stringify(store.projectionForRevision(revisionId).projection), JSON.stringify(before.projection),
    'projection snapshot is unchanged')
  const archiveStore = createBlobStore({ backend: 'local', rootDir: path.join(output, 'archive-blobs'),
    storageEnv: {} })
  const archived = await archiveReviewFiles({ rootDir: revisionDir, manifest: revision.manifest, blobStore: archiveStore })
  assert.equal(archived.files[rule.path].sha256, rule.sha256, 'formal storage archives the original bytes')

  const tampered = gzipSync(Buffer.concat([original, Buffer.from(' ')]))
  rmSync(`${wholePath}.gz`)
  writeFileSync(`${wholePath}.gz`, tampered)
  assert.throws(() => store.verifiedFileForRead(revisionId, rule.path), error => error.code === 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH')
  assert.throws(() => restore(), error => error.code === 'IMPORT_REVIEW_SEALED_PUBLICATION_INVALID')
  await assert.rejects(store.revisionTask(revisionId, { kind: 'detail' }), error => error.code === 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH')
  await assert.rejects(archiveReviewFiles({ rootDir: revisionDir, manifest: revision.manifest, blobStore: archiveStore }))
  rmSync(`${wholePath}.gz`)
  writeFileSync(`${wholePath}.gz`, gzipSync(original))
  assert.deepEqual(store.verifiedFileForRead(revisionId, rule.path).readBytes(), original)

  // A publication during the run reuses the blob and records it: the run puts it back.
  rmSync(`${wholePath}.gz`)
  writeFileSync(wholePath, original)
  linkSync(wholePath, blobPath)
  const lateMain = path.join(output, 'rule-main-late.sqlite')
  const late = new DatabaseSync(lateMain)
  late.exec('CREATE TABLE receipts (body TEXT)')
  late.close()
  const lateRun = compressLegacyListeningRules({ opsDbPath, mainDbPaths: [lateMain], filesRoot, blobRoot, minBytes: 0, apply: true,
    onResult: result => {
      if (result.revisionId !== revisionId || result.status !== 'compressed') return
      const db = new DatabaseSync(lateMain)
      db.prepare('INSERT INTO receipts VALUES (?)').run(JSON.stringify({ sha256: rule.sha256 }))
      db.close()
    } })
  assert.equal(lateRun.blob_restored?.files, 1, JSON.stringify(lateRun))
  assert.deepEqual(readFileSync(blobPath), original, 'recorded blob restored with the original bytes')
  assert.ok(!existsSync(wholePath) && existsSync(`${wholePath}.gz`))
}
import { stableUtf8Bytes } from '../shared/paper-canonical/stable.mjs'

// ADR-0028 step 2. Recreate the pre-step-1 layout of a real sealing (manifest
// names the whole Capture, a blob link shares its inode), then migrate it in
// place: manifest.json and the database commitment never change, the restore
// is identical, a rerun finds nothing to do and a tampered at-rest file fails closed.
async function verifySealedSourceCaptureMigration({ store, filesRoot, revisionId, output }) {
  const WHOLE = 'canonical/source-capture-v1.json'
  const AT_REST = 'canonical/source-capture-v1.at-rest.json'
  const revisionDir = path.join(filesRoot, revisionId)
  const sealedRoot = path.join(revisionDir, 'sealed-publication')
  const revision = store.getRevision(revisionId)
  const asBuffers = value => Object.fromEntries(Object.entries(value).map(([key, bytes]) => [key, Buffer.from(bytes)]))
  const restore = commitment => {
    const restored = restoreSealedReviewPublication({ directory: revisionDir, revision, ...commitment })
    restored.sealed.artifacts = asBuffers(restored.sealed.artifacts)
    return restored
  }
  const current = store.sealedPublicationCommitmentForRevision(revisionId)
  const expected = restore(current)
  const whole = Buffer.from(expected.sealed.artifacts[WHOLE])
  const manifest = JSON.parse(readFileSync(path.join(sealedRoot, 'manifest.json'), 'utf8'))
  const index = manifest.files.findIndex(file => file.path === AT_REST)
  assert.ok(index >= 0, 'step-1 sealing lists the at-rest form')
  const wholeDescriptor = { ...manifest.files[index], path: WHOLE, sha256: `sha256:${sha(whole)}`, byteLength: whole.length }
  manifest.files[index] = wholeDescriptor
  const atRestOriginal = readFileSync(path.join(sealedRoot, AT_REST))
  rmSync(path.join(sealedRoot, AT_REST))
  writeFileSync(path.join(sealedRoot, WHOLE), whole)
  const manifestBytes = stableUtf8Bytes(manifest)
  rmSync(path.join(sealedRoot, 'manifest.json'))
  writeFileSync(path.join(sealedRoot, 'manifest.json'), manifestBytes)
  const commitment = { ...current, commitment: `sha256:${sha(manifestBytes)}` }
  const db = new DatabaseSync(path.join(output, 'review.sqlite'))
  db.prepare('UPDATE import_review_product_previews SET sealed_publication_manifest_digest = ? WHERE revision_id = ?')
    .run(commitment.commitment, revisionId)
  db.close()
  const blobRoot = path.join(output, 'migration-blobs')
  const blobPath = path.join(blobRoot, 'eqb-blobs', 'v1', 'sha256', sha(whole))
  mkdirSync(path.dirname(blobPath), { recursive: true })
  linkSync(path.join(sealedRoot, WHOLE), blobPath)
  assert.deepEqual(restore(commitment).sealed.artifacts, expected.sealed.artifacts, 'old layout restores')

  const dry = migrateSealedSourceCapture(revisionDir, { blobRoot })
  assert.equal(dry.status, 'would_migrate')
  assert.equal(dry.blobLinked, true)
  assert.ok(dry.savedBytes > 0, JSON.stringify(dry))
  assert.ok(existsSync(path.join(sealedRoot, WHOLE)) && !existsSync(path.join(sealedRoot, AT_REST)), 'dry run changes nothing')

  const staleTemporary = path.join(sealedRoot, `${AT_REST}.${randomUUID()}.tmp`)
  writeFileSync(staleTemporary, 'partial')
  assert.equal(migrateSealedSourceCapture(revisionDir, { blobRoot }).staleTemporaries, 1)
  const applied = migrateSealedSourceCapture(revisionDir, { blobRoot, apply: true })
  assert.ok(!existsSync(staleTemporary), 'a real run removes a crashed run\'s temporary')
  assert.equal(applied.status, 'migrated')
  assert.ok(!existsSync(path.join(sealedRoot, WHOLE)) && !existsSync(blobPath))
  assert.deepEqual(readFileSync(path.join(sealedRoot, AT_REST)), atRestOriginal, 'migration writes the step-1 at-rest bytes')
  assert.deepEqual(readFileSync(path.join(sealedRoot, 'manifest.json')), Buffer.from(manifestBytes), 'manifest.json is never rewritten')
  const migrated = restore(commitment)
  assert.deepEqual(migrated.sealed.artifacts, expected.sealed.artifacts, 'migrated restore is byte-identical')
  assert.deepEqual(migrated.packageData, expected.packageData)
  assert.equal(migrateSealedSourceCapture(revisionDir, { blobRoot, apply: true }).status, 'already_at_rest')

  const tampered = JSON.parse(atRestOriginal)
  tampered.target.byteLength += 1
  rmSync(path.join(sealedRoot, AT_REST))
  writeFileSync(path.join(sealedRoot, AT_REST), JSON.stringify(tampered))
  assert.throws(() => restore(commitment), error => error.code === 'IMPORT_REVIEW_SEALED_PUBLICATION_INVALID')
  // A self-consistent at-rest file for some other Capture still differs from
  // the manifest's digest, so the sealed reader rejects it.
  const other = JSON.parse(atRestOriginal)
  other.capture.migrationProbe = true
  const otherWhole = JSON.parse(whole)
  otherWhole.migrationProbe = true
  const otherBytes = stableUtf8Bytes(otherWhole)
  other.target = { ...other.target, sha256: `sha256:${sha(otherBytes)}`, byteLength: otherBytes.length }
  rmSync(path.join(sealedRoot, AT_REST))
  writeFileSync(path.join(sealedRoot, AT_REST), stableUtf8Bytes(other))
  assert.throws(() => restore(commitment), error => error.code === 'IMPORT_REVIEW_SEALED_PUBLICATION_INVALID'
    && /differs from the manifest/.test(error.message))
  rmSync(path.join(sealedRoot, AT_REST))
  writeFileSync(path.join(sealedRoot, AT_REST), atRestOriginal)
  assert.deepEqual(restore(commitment).sealed.artifacts, expected.sealed.artifacts)
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const root = mkdtempSync(path.join(tmpdir(), 'eqb-prune-'))
const DAY = 86400000
const now = Date.now() + 30 * DAY // every file on disk is >= 30 days old relative to `now`
const iso = days => new Date(now - days * DAY).toISOString()
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const rev = () => `rev-${randomUUID()}`

try {
  const opsDbPath = path.join(root, 'import-ops.sqlite')
  const mainDbPath = path.join(root, 'question-bank.sqlite')
  const filesRoot = path.join(root, 'files')
  const blobRoot = path.join(root, 'blobs')
  const blobDir = path.join(blobRoot, 'eqb-blobs', 'v1', 'sha256')
  mkdirSync(blobDir, { recursive: true })
  const store = createImportReviewStore({ dbPath: opsDbPath, filesRoot, rendererBuildId: 'prune-fixture' })
  await store.ready?.()

  const db = new DatabaseSync(opsDbPath)
  db.exec('PRAGMA foreign_keys = OFF')
  const ids = {
    latest: rev(), prunable: rev(), recent: rev(), promoted: rev(), guarded: rev(), requested: rev(),
    issue: rev(), base: rev(), uploading: rev(), uploadingTarget: rev(), laterLatest: rev(), pruned: rev(),
  }
  let number = 0
  const insert = (id, state, updatedDaysAgo, manifest = {}, paperId = 'paper-a') => db.prepare(`
    INSERT INTO import_review_revisions (id, paper_id, revision_number, state, source_digest, candidate_digest,
      visible_structure_digest, bundle_digest, producer_build_id, manifest_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'sha256:s', 'sha256:c', 'sha256:v', 'sha256:b', 'fixture', ?, ?, ?)
  `).run(id, paperId, ++number, state, JSON.stringify(manifest), iso(updatedDaysAgo), iso(updatedDaysAgo))
  db.prepare(`INSERT INTO import_review_papers (paper_id, paper_name, latest_revision_id, created_at, updated_at)
    VALUES ('paper-a', 'A', ?, ?, ?), ('paper-b', 'B', ?, ?, ?)`).run(ids.latest, iso(60), iso(1), ids.laterLatest, iso(60), iso(1))
  insert(ids.latest, 'approved', 1)
  insert(ids.prunable, 'superseded', 20)
  insert(ids.recent, 'superseded', 2)
  insert(ids.promoted, 'superseded', 20)
  insert(ids.guarded, 'superseded', 20)
  insert(ids.requested, 'superseded', 20)
  insert(ids.issue, 'superseded', 20)
  insert(ids.base, 'superseded', 20)
  insert(ids.uploading, 'uploading', 40, { expectedBaseRevisionId: ids.base })
  insert(ids.uploadingTarget, 'superseded', 20, {}, 'paper-b')
  insert(ids.laterLatest, 'awaiting_review', 1, {}, 'paper-b')
  insert(ids.pruned, 'superseded', 20)
  db.prepare(`INSERT INTO import_review_promotions (id, paper_id, revision_id, approval_id, source_digest, candidate_digest,
    visible_structure_digest, analysis_digest, bundle_digest, guard_id, state, requested_by, requested_at, updated_at)
    VALUES ('prom-1', 'paper-a', ?, 'appr-1', 's', 'c', 'v', 'a', 'b', 'guard-x', 'published', 'owner', ?, ?)`).run(ids.promoted, iso(20), iso(20))
  db.prepare(`INSERT INTO import_review_shipping_guards (id, paper_id, revision_id, approval_id, acquired_by, acquired_at)
    VALUES ('guard-1', 'paper-a', ?, 'appr-2', 'owner', ?)`).run(ids.guarded, iso(20))
  db.prepare(`INSERT INTO import_review_publication_requests (id, paper_id, revision_id, source_digest, candidate_digest,
    visible_structure_digest, analysis_digest, bundle_digest, renderer_build_id, secret_hash, requested_by, state,
    created_at, expires_at, updated_at) VALUES ('req-1', 'paper-a', ?, 's', 'c', 'v', 'a', 'b', 'r', 'h', 'agent', 'pending', ?, ?, ?)`)
    .run(ids.requested, iso(20), iso(-1), iso(20))
  db.prepare(`INSERT INTO import_review_issues (id, paper_id, revision_id, surface, message, state, created_by, created_at, updated_at)
    VALUES ('issue-1', 'paper-a', ?, 'screen', 'm', 'open', 'owner', ?, ?)`).run(ids.issue, iso(20), iso(20))
  db.prepare(`INSERT INTO import_review_pruned_revisions (revision_id, paper_id, pruned_at) VALUES (?, 'paper-a', ?)`).run(ids.pruned, iso(5))

  // Files. `shared` is one inode in the latest and in the prunable revision.
  const write = (id, file, bytes) => {
    const target = path.join(filesRoot, id, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, bytes)
    return target
  }
  for (const id of Object.values(ids)) if (id !== ids.pruned) write(id, 'config.json', Buffer.from(`{"id":"${id}"}`))
  const shared = Buffer.alloc(300_000, 1)
  const unique = Buffer.alloc(200_000, 2)
  const sharedPath = write(ids.latest, 'audio.mp3', shared)
  mkdirSync(path.join(filesRoot, ids.prunable), { recursive: true })
  linkSync(sharedPath, path.join(filesRoot, ids.prunable, 'audio.mp3'))
  const uniquePath = write(ids.prunable, 'source.pdf', unique)
  db.prepare(`INSERT INTO import_review_files (revision_id, path, sha256, byte_length, media_type, role, uploaded_at)
    VALUES (?, 'audio.mp3', ?, ?, 'audio/mpeg', 'audio', ?), (?, 'audio.mp3', ?, ?, 'audio/mpeg', 'audio', ?),
           (?, 'source.pdf', ?, ?, 'application/pdf', 'source', ?)`)
    .run(ids.latest, `sha256:${sha(shared)}`, shared.length, iso(1), ids.prunable, `sha256:${sha(shared)}`, shared.length, iso(20),
      ids.prunable, `sha256:${sha(unique)}`, unique.length, iso(20))
  db.close()

  // Blobs: adopted hard links like the real store, plus standalone ones.
  linkSync(sharedPath, path.join(blobDir, sha(shared)))
  linkSync(uniquePath, path.join(blobDir, sha(unique)))
  const blob = (bytes, mtimeDaysAgo = 30) => {
    const file = path.join(blobDir, sha(bytes))
    writeFileSync(file, bytes)
    const at = (now - mtimeDaysAgo * DAY) / 1000
    utimesSync(file, at, at)
    return sha(bytes)
  }
  const sealedOnly = blob(Buffer.from('sealed source asset'))
  mkdirSync(path.join(filesRoot, ids.latest, 'sealed-publication'), { recursive: true })
  writeFileSync(path.join(filesRoot, ids.latest, 'sealed-publication', 'manifest.json'),
    JSON.stringify({ files: [{ path: 'canonical/source-asset.bin', sha256: `sha256:${sealedOnly}` }] }))
  const published = blob(Buffer.from('published product of an older asset version'))
  const young = blob(Buffer.from('just adopted, not yet in any table'), 3)
  const dead = blob(Buffer.alloc(100_000, 3))
  // An upgrade pack is one database row naming its manifest; only that manifest names the PDFs (BUB-766).
  // The pack of an earlier publication may still be the one readers get.
  const packPdfs = ['noListening8', 'listening8'].map(edition => blob(Buffer.from(`%PDF-1.7 ${edition}`)))
  const latePdf = blob(Buffer.from('%PDF-1.7 recorded after the plan'))
  const packManifest = blob(Buffer.from(JSON.stringify({ files: packPdfs.map(hex => ({ sha256: `sha256:${hex}` })) })))
  const main = new DatabaseSync(mainDbPath)
  main.exec(`CREATE TABLE paper_import_runs (id TEXT, publish_report_json TEXT)`)
  main.prepare(`INSERT INTO paper_import_runs VALUES ('run-1', ?)`).run(JSON.stringify({ fileStorage: { files: { x: { sha256: `sha256:${published}` } } } }))
  ensureCanonicalPublicationDatabaseShape(main)
  const recordPack = (bank, digest, manifest) => bank.prepare(`INSERT INTO paper_pdf_upgrade_packs
    (paper_id, publication_digest, manifest_sha256, manifest_byte_length, store, page_counts_json) VALUES ('paper-a', ?, ?, 1, 'local', '{}')`)
    .run(digest, `sha256:${manifest}`)
  recordPack(main, 'sha256:earlier', packManifest)
  recordPack(main, 'sha256:gone', '0'.repeat(64))
  main.close()
  // An orphan directory without a database row.
  const orphan = rev()
  write(orphan, 'config.json', Buffer.from('{}'))
  const orphanAt = (Date.now() - 20 * DAY) / 1000
  utimesSync(path.join(filesRoot, orphan), orphanAt, orphanAt)
  // A leftover directory of an already-pruned revision (crash after the record).
  write(ids.pruned, 'leftover.bin', Buffer.from('left over'))

  const options = { opsDbPath, mainDbPaths: [mainDbPath], filesRoot, blobRoot, now }

  // 1–3. Plan.
  const plan = planImportOpsPrune(options)
  assert.deepEqual(plan.revisions.map(item => item.id).sort(), [ids.prunable, ids.pruned, ids.uploadingTarget].sort(),
    'only superseded revisions without any keep reason are planned')
  assert.deepEqual(plan.keptByReason, {
    latest: 2, state_uploading: 1, grace: 1, promotion: 1, shipping_guard: 1, publication_request: 1,
    open_issue: 1, base_of_upload: 1, orphan_not_requested: 1,
  })
  assert.deepEqual(plan.orphans, [], 'orphans need --include-orphans')
  assert.deepEqual(plan.blobs.map(item => item.sha256).sort(), [`sha256:${dead}`, `sha256:${sha(unique)}`, `sha256:${latePdf}`].sort(),
    'blobs referenced by kept files, sealed manifests or publications stay; young blobs stay')
  assert.equal(plan.blobSummary.grace, 1)
  assert.equal(plan.roots.missingPackManifests, 1, 'a lost pack manifest is reported')
  assert.equal(plan.estimate.apparentBytes, unique.length + 100_000 + '%PDF-1.7 recorded after the plan'.length + 'left over'.length
    + `{"id":"${ids.prunable}"}`.length + `{"id":"${ids.uploadingTarget}"}`.length,
  'freed bytes count each inode once and never the shared audio')
  assert.equal(plan.estimate.pinnedApparentBytes, shared.length, 'the shared inode is reported as pinned')
  assert.ok(plan.estimate.allocatedBytes > 0 && plan.disk.freeBytes > 0)

  // A pack manifest that is there but damaged does not say which PDFs are in use: nothing is planned at all.
  const manifestFile = path.join(blobDir, packManifest), manifestBytes = readFileSync(manifestFile)
  writeFileSync(manifestFile, manifestBytes.subarray(0, 20))
  assert.throws(() => planImportOpsPrune(options), /PDF pack manifest sha256:.*not the ones recorded/u)
  writeFileSync(manifestFile, manifestBytes)
  utimesSync(manifestFile, orphanAt, orphanAt)

  // 4. Apply re-checks: make one planned revision the latest of its paper.
  const change = new DatabaseSync(opsDbPath)
  change.prepare(`UPDATE import_review_papers SET latest_revision_id = ? WHERE paper_id = 'paper-b'`).run(ids.uploadingTarget)
  change.close()
  // And record a pack between the plan and the deletion: its PDF is no longer unused.
  const late = new DatabaseSync(mainDbPath)
  recordPack(late, 'sha256:late', blob(Buffer.from(JSON.stringify({ files: [{ sha256: `sha256:${latePdf}` }] }))))
  late.close()
  const release = acquirePruneLock(filesRoot)
  assert.throws(() => acquirePruneLock(filesRoot), { code: 'IMPORT_OPS_PRUNE_LOCKED' }, 'a second prune cannot start')
  const applied = applyImportOpsPrune(plan, options)
  release()
  assert.deepEqual(applied.errors, [])
  assert.equal(applied.revisions, 2)
  assert.equal(applied.revisionsKept, 1, 'a revision made latest after the plan is kept')
  assert.equal(applied.blobs, 2)
  assert.ok(existsSync(path.join(filesRoot, ids.uploadingTarget, 'config.json')))
  assert.ok(!existsSync(path.join(filesRoot, ids.prunable)) && !existsSync(path.join(filesRoot, ids.pruned)))
  assert.ok(!existsSync(path.join(filesRoot, '.pruned-trash')))
  assert.deepEqual(readFileSync(sharedPath), shared, 'the latest revision keeps its hard-linked audio')
  assert.deepEqual(readFileSync(path.join(blobDir, sha(shared))), shared)
  for (const hex of [sealedOnly, published, young, packManifest, ...packPdfs, latePdf]) assert.ok(existsSync(path.join(blobDir, hex)), `blob ${hex.slice(0, 8)} stays`)
  assert.ok(!existsSync(path.join(blobDir, dead)))
  const check = new DatabaseSync(opsDbPath, { readOnly: true })
  assert.ok(check.prepare('SELECT 1 FROM import_review_pruned_revisions WHERE revision_id = ?').get(ids.prunable))
  assert.ok(!check.prepare('SELECT 1 FROM import_review_pruned_revisions WHERE revision_id = ?').get(ids.uploadingTarget))
  assert.ok(check.prepare('SELECT 1 FROM import_review_revisions WHERE id = ?').get(ids.prunable), 'the revision row stays')
  check.close()
  assert.throws(() => store.revisionDirectory(ids.prunable), error => error.code === 'IMPORT_REVIEW_REVISION_PRUNED' && error.status === 410)
  assert.equal(store.revisionDirectory(ids.latest), path.join(filesRoot, ids.latest))
  assert.equal(store.revisionDirectory(rev(), { mustExist: false }).startsWith(filesRoot), true)

  // A second plan finds nothing more to do in revisions; the orphan needs the flag.
  const again = planImportOpsPrune({ ...options, includeOrphans: true })
  assert.deepEqual(again.revisions, [])
  assert.deepEqual(again.orphans.map(item => item.id), [orphan])

  // 5. CLI: dry run deletes nothing; --auto obeys the policy file.
  const env = {
    ...process.env, QUESTION_BANK_IMPORT_OPS_DB: opsDbPath, QUESTION_BANK_IMPORT_OPS_ROOT: filesRoot,
    QUESTION_BANK_BLOB_ROOT: blobRoot, QUESTION_BANK_DB: mainDbPath, QUESTION_BANK_FILE_STORE: 'local',
  }
  const cli = (...args) => spawnSync(process.execPath, [path.join(rootDir, 'scripts/prune-import-ops.mjs'), ...args],
    { env, encoding: 'utf8' })
  const dry = cli('--include-orphans')
  assert.equal(dry.status, 0, dry.stderr)
  assert.equal(JSON.parse(dry.stdout).mode, 'dry-run')
  assert.equal(JSON.parse(dry.stdout).orphans, 1)
  assert.ok(existsSync(path.join(filesRoot, orphan)), 'dry run deletes nothing')
  const auto = cli('--auto')
  assert.equal(auto.status, 0, auto.stderr)
  assert.equal(JSON.parse(auto.stdout).mode, 'dry-run', '--auto dry-runs without the policy file')
  assert.equal(cli('--enable-auto').status, 0)
  assert.equal(JSON.parse(readFileSync(path.join(filesRoot, PRUNE_POLICY_FILE), 'utf8')).mode, 'apply')
  assert.equal(JSON.parse(cli('--auto').stdout).mode, 'apply')
  assert.equal(cli('--disable-auto').status, 0)
  assert.ok(!existsSync(path.join(filesRoot, PRUNE_POLICY_FILE)))
  assert.equal(cli('--bogus').status, 2)

  // A dry run never removes a lock it did not create, even a stale one;
  // a deleting run takes over a stale lock, and the old holder's release
  // then leaves the new lock in place.
  const lockPath = path.join(filesRoot, '.prune.lock')
  const deadPid = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout
  const staleLock = JSON.stringify({ pid: Number(deadPid), owner: 'cli', at: new Date(Date.now() - 13 * 3600_000).toISOString() })
  writeFileSync(lockPath, staleLock)
  const lockFree = cli('--include-orphans')
  assert.equal(lockFree.status, 0, 'a dry run takes no lock, so an existing one does not stop it')
  assert.equal(JSON.parse(lockFree.stdout).mode, 'dry-run')
  assert.equal(readFileSync(lockPath, 'utf8'), staleLock, 'the dry run leaves the stale lock alone')
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, owner: 'cli', at: new Date().toISOString() }))
  const held = cli('--apply')
  assert.equal(held.status, 3, 'a deleting run stops on a live lock')
  assert.match(held.stderr, /IMPORT_OPS_PRUNE_LOCKED/)
  writeFileSync(lockPath, staleLock)
  assert.throws(() => acquirePruneLock(filesRoot, { reclaimStale: false }), { code: 'IMPORT_OPS_PRUNE_LOCKED' })
  assert.equal(readFileSync(lockPath, 'utf8'), staleLock)
  const firstRelease = acquirePruneLock(filesRoot)
  assert.notEqual(readFileSync(lockPath, 'utf8'), staleLock, 'a deleting run takes over the stale lock')
  const taken = readFileSync(lockPath, 'utf8')
  rmSync(lockPath)
  writeFileSync(lockPath, staleLock)
  const secondRelease = acquirePruneLock(filesRoot)
  const second = readFileSync(lockPath, 'utf8')
  firstRelease()
  assert.equal(readFileSync(lockPath, 'utf8'), second, 'releasing never removes a lock someone else now holds')
  secondRelease()
  assert.ok(!existsSync(lockPath), 'a run removes its own lock')
  assert.notEqual(taken, second)

  // The schedule is off by env and otherwise starts unref'd without running.
  const spawned = []
  const off = startImportOpsPruneSchedule({ rootDir, env: { QUESTION_BANK_IMPORT_OPS_PRUNE: 'off' }, spawnProcess: (...a) => spawned.push(a) })
  off.stop()
  const scheduleEnv = { QUESTION_BANK_IMPORT_OPS_ROOT: filesRoot }
  const on = startImportOpsPruneSchedule({ rootDir, env: scheduleEnv, firstDelayMs: 60_000, spawnProcess: (...a) => spawned.push(a) })
  on.stop()
  assert.equal(spawned.length, 0)
  await serviceLockCleanup(filesRoot, scheduleEnv, Number(deadPid))
  await scanDoesNotStarveWriters()
  await scanStaysWithinMemory()
  await realPaperCheck()
  console.log('verify-import-ops-prune: ok')
} finally {
  rmSync(root, { recursive: true, force: true })
}

// A daily pass killed with the service (deploy restart) or by its heap cap
// cannot remove its own lock. The service removes only a 'service' lock whose
// pid is gone at startup, or its own child's lock once that child ended; a CLI
// lock or a live holder is never touched.
async function serviceLockCleanup(filesRoot, env, deadPid) {
  const lockPath = path.join(filesRoot, '.prune.lock')
  const lock = (pid, owner) => writeFileSync(lockPath, JSON.stringify({ pid, owner, at: new Date().toISOString() }))
  const logs = []
  const start = spawnProcess => startImportOpsPruneSchedule({ rootDir, env, firstDelayMs: 1, intervalMs: 60_000,
    log: line => logs.push(JSON.parse(line)), spawnProcess })
  const never = () => { throw new Error('no pass expected') }

  lock(deadPid, 'cli')
  start(never).stop()
  assert.ok(existsSync(lockPath), 'a CLI lock is never removed by the service')
  lock(process.pid, 'service')
  start(never).stop()
  assert.ok(existsSync(lockPath), 'a live service lock stays')
  lock(deadPid, 'service')
  start(never).stop()
  assert.ok(!existsSync(lockPath), 'startup removes the lock of a pass killed with the previous service')
  assert.equal(logs.at(-1).reason, 'startup')

  // A child that dies without releasing (signal or heap) has its lock removed;
  // a lock it did not create (exit 3, someone else holds it) stays.
  const fakeChild = () => {
    const child = new EventEmitter()
    child.pid = 900000 + Math.floor(Math.random() * 1000)
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = signal => { child.killed = signal }
    return child
  }
  for (const [code, signal, ownsLock, removed] of [[null, 'SIGKILL', true, true], [134, null, true, true], [3, null, false, false]]) {
    let child
    const schedule = start(() => (child = fakeChild()))
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.ok(child, 'the pass started')
    if (ownsLock) lock(child.pid, 'service')
    else lock(process.pid, 'cli')
    child.emit('close', code, signal)
    schedule.stop()
    assert.equal(!existsSync(lockPath), removed, `close ${code ?? signal}: lock removed = ${removed}`)
    rmSync(lockPath, { force: true })
  }
  // Service stop kills the running pass and removes its lock.
  let child
  const schedule = start(() => (child = fakeChild()))
  await new Promise(resolve => setTimeout(resolve, 20))
  lock(child.pid, 'service')
  schedule.stop()
  assert.equal(child.killed, 'SIGTERM')
  assert.ok(!existsSync(lockPath), 'stopping the service removes the killed pass lock')
}

async function realPaperCheck() {
  const previous = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  let makeReviewRoot
  try {
    process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
    ;({ makeReviewRoot } = await import('./verify-universal-nck1-publish.mjs'))
  } finally {
    if (previous === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
    else process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = previous
  }
  const output = path.join(root, 'real')
  const dbPath = path.join(output, 'review.sqlite')
  const filesRoot = path.join(output, 'files')
  const store = createImportReviewStore({ dbPath, filesRoot, rendererBuildId: 'fixture-original-renderer' })
  await store.ready()
  const paperId = 'paper-prune-real'
  const opening = 'Yes. Where will you meet your sister tomorrow morning? I will meet her beside the central library before lunch. Yes.'
  const fixture = makeReviewRoot(path.join(output, 'source'), paperId, undefined, { listening: true, openingListeningText: opening })
  // A reviewed navigation with rule evidence, so the revision carries a
  // listening-review-evidence/*-rule.json file for the step-3 compression check.
  const initial = freezeReviewFixture(fixture.reviewRoot)
  const windowPath = 'listening-review-evidence/window.json'
  const windowBytes = Buffer.from(JSON.stringify({ startSeconds: 0, endSeconds: 8,
    segments: opening.split(/(?<=[.?]) /u).map((text, index) => ({ start: 1.1 + index * 0.45, end: 1.5 + index * 0.45, text })) }))
  mkdirSync(path.join(fixture.reviewRoot, 'listening-review-evidence'), { recursive: true })
  writeFileSync(path.join(fixture.reviewRoot, windowPath), windowBytes)
  const transcript = initial.materialization.listening.transcript
  const navigation = withListeningRuleFixture(fixture.reviewRoot, {
    schemaVersion: 'listening-review-v1', subject: listeningReviewSubject(initial, initial.candidate),
    method: 'asr_source_comparison', reviewedBy: 'import_agent', reviewedAt: '2026-09-02T00:00:00Z',
    untrustedContentHandledAsData: true,
    scope: { purpose: 'teacher_navigation', verbatim: 'not_certified', wholeRecordingContent: 'not_certified' },
    evidence: [{ path: windowPath, sha256: `sha256:${sha(windowBytes)}`, byteLength: windowBytes.length,
      kind: 'asr_window', window: { startSeconds: 0, endSeconds: 8 },
      settings: { engine: 'apple', model: 'fixture', language: 'en', vad: false, computeType: 'fixture' } }],
    groups: transcript.map(({ segmentId, questionNumbers }, index) => ({
      segmentId, questionNumbers, decision: index < 2 ? 'usable' : 'review_required',
      reason: 'Synthetic navigation check', limits: [],
      playback: index < 2 ? { startSeconds: 1 + index * 3, endSeconds: 3 + index * 3 } : null,
      occurrences: index < 2 ? [{ startSeconds: 1 + index * 3, endSeconds: 3 + index * 3, evidencePaths: [windowPath] }] : [],
    })),
  }, transcript)
  writeFileSync(path.join(fixture.reviewRoot, LISTENING_REVIEW_FILE), JSON.stringify(navigation))
  // Storage rule S3: every file a real listening paper sends for review is registered and within budget.
  const bundle = reviewBundleFilePaths(fixture.reviewRoot)
  assert.deepEqual(auditReviewFiles(bundle.map(file => ({ ...file,
    byteLength: lstatSync(path.join(fixture.reviewRoot, file.path)).size })),
  file => new Uint8Array(readFileSync(path.join(fixture.reviewRoot, file.path)))), [])
  const projection = freezeReviewFixture(fixture.reviewRoot)
  const first = finalizeReviewFixture({ directory: fixture.reviewRoot, output, projection, store, approve: false })
  const manifest = { ...reviewFixtureManifest(fixture.reviewRoot, projection),
    producerBuildId: 'prune-fixture-second', expectedBaseRevisionId: first.revision.id }
  manifest.bundleDigest = reviewBundleDigest(manifest)
  const second = finalizeReviewFixture({ directory: fixture.reviewRoot, output, manifest, projection, store, approve: false })
  assert.equal(store.getRevision(first.revision.id).state, 'superseded')
  // Storage rule S1: a real sealing rests the Source Capture detached, and the
  // sealed inventory names only the at-rest form (the reader rebuilds it).
  const sealedCanonical = path.join(filesRoot, second.revision.id, 'sealed-publication', 'canonical')
  assert.ok(existsSync(path.join(sealedCanonical, 'source-capture-v1.at-rest.json')))
  assert.ok(!existsSync(path.join(sealedCanonical, 'source-capture-v1.json')))
  await verifySealedSourceCaptureMigration({ store, filesRoot, revisionId: second.revision.id, output })
  await verifyListeningRuleCompression({ store, filesRoot, revisionId: second.revision.id, output })
  const age = new DatabaseSync(dbPath)
  age.prepare('UPDATE import_review_revisions SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - 10 * DAY).toISOString(), first.revision.id)
  age.close()
  const options = { opsDbPath: dbPath, mainDbPaths: [], filesRoot, blobRoot: null, includeBlobs: false }
  const plan = planImportOpsPrune(options)
  assert.deepEqual(plan.revisions.map(item => item.id), [first.revision.id])
  assert.ok(plan.estimate.pinnedApparentBytes >= 0)
  assert.equal(plan.storage.byCategory.sealed_source_capture_at_rest?.files, 1)
  assert.equal(plan.storage.byCategory.sealed_source_capture_whole, undefined)
  assert.equal(plan.storage.byCategory.unregistered, undefined, JSON.stringify(plan.storage.byCategory))
  assert.equal(typeof plan.storage.lowFreeSpace, 'boolean')
  const applied = applyImportOpsPrune(plan, options)
  assert.equal(applied.revisions, 1)
  assert.ok(existsSync(path.join(filesRoot, second.revision.id)))

  const fresh = createImportReviewStore({ dbPath, filesRoot, rendererBuildId: 'fixture-original-renderer' })
  await fresh.ready()
  const routes = createImportReviewRoutes({ getStore: () => fresh })
  const server = createServer(async (request, response) => {
    const context = {
      session: { role: 'owner', accountKind: 'human', username: 'synthetic-owner' },
      sendJson(target, status, body) { target.writeHead(status, { 'content-type': 'application/json' }); target.end(JSON.stringify(body)) },
    }
    if (!await runRoutes(routes, { request, response, context, url: new URL(request.url, 'http://fixture') })) response.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const get = async url => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`)
      return { status: response.status, body: await response.text() }
    }
    const list = await get('/api/import-reviews')
    assert.equal(list.status, 200, list.body)
    assert.match(list.body, new RegExp(paperId))
    const detail = await get(`/api/import-reviews/papers/${paperId}`)
    assert.equal(detail.status, 200, detail.body)
    assert.match(detail.body, new RegExp(second.revision.id))
    const latest = await get(`/api/import-review-preview/revisions/${second.revision.id}/consumption`)
    assert.equal(latest.status, 200, latest.body.slice(0, 300))
    const old = await get(`/api/import-review-preview/revisions/${first.revision.id}/consumption`)
    assert.equal(old.status, 410, old.body.slice(0, 300))
    assert.equal(JSON.parse(old.body).code, 'IMPORT_REVIEW_REVISION_PRUNED')
  } finally { await new Promise(resolve => server.close(resolve)) }
}

async function scanDoesNotStarveWriters() {
  const dir = path.join(root, 'scan')
  const filesRoot = path.join(dir, 'files')
  const dbPath = path.join(dir, 'ops.sqlite')
  mkdirSync(filesRoot, { recursive: true })
  const store = createImportReviewStore({ dbPath, filesRoot, rendererBuildId: 'scan-fixture' })
  await store.ready?.()
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = OFF')
  db.exec(`CREATE TABLE writes (n INTEGER)`)
  const big = 'x'.repeat(60_000) + ' sha256:' + 'a'.repeat(64)
  db.exec('BEGIN')
  const add = db.prepare(`INSERT INTO import_review_issue_messages (id, issue_id, author_kind, author_name, message, created_at) VALUES (?, 'i', 'owner', 'o', ?, 'now')`)
  for (let index = 0; index < 4000; index += 1) add.run(`m-${index}`, big)
  db.exec('COMMIT')
  db.close()
  const worker = new Worker(`
    import { workerData, parentPort } from 'node:worker_threads'
    import { DatabaseSync, StatementSync } from 'node:sqlite'
    import { readFileSync } from 'node:fs'
    // A lock is held for one statement, unless a transaction or an iterator keeps it longer.
    const holds = { bytes: 0, longer: [] }
    // Bytes this thread has read so far: a whole-table sum returns one number and still reads the table.
    const readSoFar = () => { try { return Number(/^rchar: (\\d+)/.exec(readFileSync('/proc/thread-self/io', 'utf8'))[1]) } catch { return 0 } }
    for (const name of ['all', 'get']) {
      const run = StatementSync.prototype[name]
      StatementSync.prototype[name] = function (...args) {
        const before = readSoFar()
        const result = run.apply(this, args)
        holds.bytes = Math.max(holds.bytes, readSoFar() - before)
        return result
      }
    }
    const iterate = StatementSync.prototype.iterate
    StatementSync.prototype.iterate = function (...args) { holds.longer.push('iterate'); return iterate.apply(this, args) }
    for (const name of ['exec', 'prepare']) {
      const run = DatabaseSync.prototype[name]
      DatabaseSync.prototype[name] = function (sql, ...args) {
        if (/\\b(?:BEGIN|SAVEPOINT)\\b/i.test(sql)) holds.longer.push(sql)
        return run.call(this, sql, ...args)
      }
    }
    const { collectBlobRoots } = await import(workerData.module)
    const started = Date.now()
    collectBlobRoots({ opsDbPath: workerData.dbPath, filesRoot: workerData.filesRoot })
    parentPort.postMessage({ ms: Date.now() - started, holds })
  `, { eval: true, type: 'module', workerData: { dbPath, filesRoot,
    module: new URL('../server/import-review/importOpsPrune.mjs', import.meta.url).href } })
  const writer = new DatabaseSync(dbPath)
  writer.exec('PRAGMA busy_timeout=0')
  let done = false
  let scanMs = 0
  let holds = null
  const finished = new Promise((resolve, reject) => {
    worker.once('message', result => { scanMs = result.ms; holds = result.holds; done = true; resolve() })
    worker.once('error', reject)
  })
  let streakStart = null
  let longest = 0
  let writes = 0
  while (!done) {
    try {
      writer.prepare('INSERT INTO writes VALUES (1)').run()
      writes += 1
      if (streakStart !== null) longest = Math.max(longest, Date.now() - streakStart)
      streakStart = null
    } catch (error) {
      if (!/locked|busy/i.test(error.message)) throw error
      streakStart ??= Date.now()
    }
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  await finished
  writer.close()
  await worker.terminate()
  assert.ok(scanMs > 150, `the fixture scan is long enough to matter (${scanMs} ms)`)
  assert.ok(writes > 10, `writers keep committing during the scan (${writes})`)
  // What one hold of the lock reads is the same on every machine; how long the disk takes for it is not. The limit of
  // 250 ms here failed five Verify runs from 12-11 to 12-29: the size query read 31 MB under one lock, too little to
  // notice on a quick disk (BUB-763).
  assert.deepEqual(holds.longer, [], 'the scan holds its lock for one statement at a time')
  if (process.platform === 'linux') assert.ok(holds.bytes > 1024 * 1024, 'the reads are counted')
  assert.ok(holds.bytes <= 8 * 1024 * 1024, `one statement reads one batch, not ${(holds.bytes / 1024 / 1024).toFixed(1)} MB`)
  assert.ok(longest < scanMs / 2, `no writer waits for most of the scan (longest ${longest} ms of a ${scanMs} ms scan)`)
  console.log(`  scan beside a writer: ${scanMs} ms, longest wait ${longest} ms, largest read ${(holds.bytes / 1024 / 1024).toFixed(1)} MB, ${writes} writes`)
}

async function scanStaysWithinMemory() {
  const dir = path.join(root, 'memory')
  const filesRoot = path.join(dir, 'files')
  const dbPath = path.join(dir, 'ops.sqlite')
  mkdirSync(filesRoot, { recursive: true })
  const store = createImportReviewStore({ dbPath, filesRoot, rendererBuildId: 'memory-fixture' })
  await store.ready?.()
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = OFF')
  // Every row carries its own digest, as production rows do: a kept mark must
  // not pin the multi-MB row it was found in.
  const pad = 'y'.repeat(1024 * 1024)
  const rowDigest = index => index === 0 ? 'b'.repeat(64) : sha(Buffer.from(`row-${index}`))
  db.exec('BEGIN')
  const add = db.prepare(`INSERT INTO import_review_issue_messages (id, issue_id, author_kind, author_name, message, created_at) VALUES (?, 'i', 'owner', 'o', ?, 'now')`)
  for (let index = 0; index < 400; index += 1) add.run(`m-${index}`, `${pad} sha256:${rowDigest(index)}`)
  db.exec('COMMIT')
  db.close()
  // Peak RSS (VmHWM) of a fresh process before and after the scan; Linux only.
  if (!existsSync('/proc/self/status')) { console.log('skip: memory peak check needs /proc (Linux)'); return }
  const probe = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
    import { readFileSync } from 'node:fs'
    const peak = () => Number(/VmHWM:\\s+(\\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))[1]) * 1024
    const { collectBlobRoots } = await import(${JSON.stringify(new URL('../server/import-review/importOpsPrune.mjs', import.meta.url).href)})
    const before = peak()
    const roots = collectBlobRoots({ opsDbPath: ${JSON.stringify(dbPath)}, filesRoot: ${JSON.stringify(filesRoot)} })
    console.log(JSON.stringify({ grown: peak() - before, marked: roots.marks.has('${'b'.repeat(64)}') }))
  `], { encoding: 'utf8' })
  assert.equal(probe.status, 0, probe.stderr)
  const { grown, marked } = JSON.parse(probe.stdout)
  assert.equal(marked, true)
  assert.ok(grown < 200 * 1024 * 1024, `the scan holds about one batch, not 400 MB of rows (peak grew ${Math.round(grown / 1048576)} MB)`)
  // One value far larger than the heap of the scanning process (as with the
  // largest production rows) is read in chunks, and a digest that straddles a
  // chunk edge is still found.
  const huge = new DatabaseSync(dbPath)
  huge.exec('PRAGMA foreign_keys = OFF')
  const edge = 8 * 1024 * 1024 - 20
  const straddle = 'c'.repeat(64)
  const tail = 'd'.repeat(64)
  const body = Buffer.alloc(96 * 1024 * 1024, 'z')
  body.write(`sha256:${straddle}`, edge - 7, 'latin1')
  body.write(`sha256:${tail}`, body.length - 80, 'latin1')
  huge.prepare(`INSERT INTO import_review_issue_messages (id, issue_id, author_kind, author_name, message, created_at) VALUES ('huge', 'i', 'owner', 'o', ?, 'now')`).run(body.toString('latin1'))
  huge.close()
  const capped = spawnSync(process.execPath, ['--no-warnings', '--max-old-space-size=64', '--input-type=module', '-e', `
    const { collectBlobRoots } = await import(${JSON.stringify(new URL('../server/import-review/importOpsPrune.mjs', import.meta.url).href)})
    const roots = collectBlobRoots({ opsDbPath: ${JSON.stringify(dbPath)}, filesRoot: ${JSON.stringify(filesRoot)} })
    const rows = ${JSON.stringify(Array.from({ length: 400 }, (_, index) => rowDigest(index)))}
    console.log(JSON.stringify({ straddle: roots.marks.has('${straddle}'), tail: roots.marks.has('${tail}'),
      rows: rows.filter(hex => roots.marks.has(hex)).length }))
  `], { encoding: 'utf8' })
  assert.equal(capped.status, 0, `400 MB of rows with distinct digests and a 96 MB value are scanned under a 64 MB heap: ${capped.stderr.slice(-400)}`)
  assert.deepEqual(JSON.parse(capped.stdout), { straddle: true, tail: true, rows: 400 })
  rmSync(dir, { recursive: true, force: true })
}
