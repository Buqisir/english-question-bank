#!/usr/bin/env node

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createPaperRollbackService } from '../server/import-review/paperRollback.mjs'
import { promotionBootstrap } from '../server/import-review/promotionBootstrap.mjs'
import { acquireReviewCompatibilityLeader, bindRollbackReservation, inspectPromotionReservation, releasePromotionSlot, reservePromotionSlot } from '../server/import-review/reviewCompatibilityScheduling.mjs'
import { withPublicationJournalLock } from '../server/paper-canonical/groupOwnershipAssets.mjs'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrateGroupOwnershipFixture } from './lib/groupOwnershipFixture.mjs'
import { ownershipReady, ownershipState, reconcileGroupOwnership } from '../server/paper-canonical/groupOwnership.mjs'
import { DatabaseSync } from 'node:sqlite'

import {
  createFileSystemCanonicalPublicationStore,
  loadPaperForConsumption,
  loadPaperForConsumptionSync,
  publishCanonicalPaperPublication,
  recoverCanonicalPaperPublication,
  rollbackCanonicalPaperPublication,
} from '../server/paper-canonical/publication.mjs'
import {
  publishPaperImportPackage,
  recoverInterruptedPaperImportPublish,
  rollbackPaperImportPublication,
} from '../server/paper-import/publisher.mjs'
import {
  beginPaperImportPublish, publicPromotionLatest, readLatestSwapJournal, swapPaperImportLatest,
} from '../server/paper-import/storage.mjs'
import { readPublishedProducts } from '../server/paper-import/frozenProducts.mjs'
import { readSourceReferencePublication } from '../server/paper-import/sourceReferencePublication.mjs'
import { readImportPackageFromDirectory } from '../server/paper-import/validator.mjs'
import { consumerContractRefs } from '../shared/paper-canonical/consumers.mjs'
import {
  makeCanonicalImportAdmissionRequest,
  makeReadyCanonicalFixture,
} from '../test-fixtures/paper-canonical/foundationFixture.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const importFixtureDir = path.join(
  repositoryRoot,
  'test-fixtures/paper-import/paper-2024-jslk-english',
)
const importPaperId = 'paper-2024-jslk-english'
process.env.EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT ??= mkdtempSync(path.join(tmpdir(), 'eqb-recovery-host-'))

if (process.env.EQB_CANONICAL_IMPORT_RESERVATION_CHILD) {
  const input = JSON.parse(process.env.EQB_CANONICAL_IMPORT_RESERVATION_CHILD)
  const leader = acquireReviewCompatibilityLeader()
  if (!leader) process.exit(89)
  try { assert.ok(reservePromotionSlot(leader.lease, input)) }
  finally { leader.release() }
  process.exit(0)
}

const migrationCrash = process.env.EQB_OWNERSHIP_MIGRATION_CRASH_CHILD
if (migrationCrash) {
  const { filename, root } = JSON.parse(migrationCrash)
  const fixture = makeReadyCanonicalFixture()
  const bank = new DatabaseSync(filename)
  const exec = bank.exec.bind(bank)
  const marker = path.join(root, fixture.source.paperId, '.canonical-latest-swap-v1.json')
  bank.exec = sql => {
    const result = exec(sql)
    if (sql === 'COMMIT' && existsSync(marker)) process.kill(process.pid, 'SIGKILL')
    return result
  }
  publishCanonicalPaperPublication({
    rootDir: root, db: bank, request: fixture.request, sourceAssetVersion: 2, sourceAsset: fixture.sourceAsset,
  })
  throw new Error('Canonical migration crash child returned without interruption')
}

const crashChildConfig = process.env.EQB_CANONICAL_IMPORT_RECOVERY_CHILD
if (crashChildConfig) {
  const { dbPath, paperAssetsDir, rollback, operationId, reviewDbPath, latestSwap, markerless } = JSON.parse(crashChildConfig)
  if (rollback) {
    if (operationId) {
      process.env.QUESTION_BANK_DB = dbPath
      process.env.QUESTION_BANK_IMPORT_OPS_DB = reviewDbPath
      process.env.QUESTION_BANK_PAPER_ASSET_ROOT = paperAssetsDir
      const rename = fs.renameSync
      const latest = path.join(paperAssetsDir, importPaperId, 'latest')
      fs.renameSync = (from, to) => {
        rename(from, to)
        if (!markerless && to === latest && path.basename(from).startsWith('.latest-tmp-')) process.exit(88)
      }
      syncBuiltinESMExports()
      createPaperRollbackService(promotionBootstrap(), { canStart: () => true, afterPublish() { if (markerless) process.exit(89) } })
        .rollback(importPaperId, operationId, { expectedVersion: 'v2', targetVersion: 'v1', confirm: true })
    } else {
      rollbackPaperImportPublication({
        db: new DatabaseSync(dbPath), paperAssetsDir, paperId: importPaperId,
        expectedVersion: 'v2', versionName: 'v1', failurePoint: 'process-exit-after-latest-swap',
      })
    }
    throw new Error('Rollback crash child returned without exiting')
  }
  const childFiles = readImportPackageFromDirectory(importFixtureDir)
  const childByName = Object.fromEntries(
    childFiles.map(({ fileName, buffer }) => [fileName, buffer]),
  )
  const childDb = new DatabaseSync(dbPath)
  publishPaperImportPackage({
    files: childFiles,
    db: childDb,
    paperAssetsDir,
    canonicalRequest: makeCanonicalImportAdmissionRequest({
      paperId: importPaperId,
      paperAssetBytes: childByName['paper-asset.json'],
      answerKeyBytes: childByName['answer-key.json'],
    }),
    failurePoint: latestSwap ? 'process-exit-after-latest-swap' : 'process-exit-after-version-rename',
  })
  throw new Error('Crash child returned without exiting')
}

function withTrailingSourceWhitespace(fixture) {
  const changed = structuredClone(fixture)
  const document = changed.request.evidence.documents[0]
  document.bytes = Buffer.concat([Buffer.from(document.bytes), Buffer.from(' ')])
  changed.sourceAsset = document.bytes
  return changed
}

function snapshotTree(rootDir) {
  if (!existsSync(rootDir)) return []
  const entries = []
  function visit(dir, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))) {
      const relativePath = path.join(prefix, entry.name)
      if (entry.isDirectory()) {
        entries.push({ path: `${relativePath}/`, bytes: null })
        visit(path.join(dir, entry.name), relativePath)
      } else if (entry.isSymbolicLink()) {
        entries.push({ path: relativePath, bytes: null, symlink: fs.readlinkSync(path.join(dir, entry.name)) })
      } else {
        entries.push({
          path: relativePath,
          bytes: readFileSync(path.join(dir, entry.name)).toString('base64'),
        })
      }
    }
  }
  visit(rootDir)
  return entries
}

function snapshotDatabase(database) {
  return database.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name",
  ).all().map(({ name, sql }) => ({
    name,
    sql,
    rows: database.prepare(
      `SELECT * FROM "${name.replaceAll('"', '""')}"`,
    ).all(),
  }))
}

function verifyFirstOwnershipMigration() {
  const temp = mkdtempSync(path.join(tmpdir(), 'eqb-first-ownership-migrate-'))
  const root = path.join(temp, 'paper-assets')
  const filename = path.join(temp, 'bank.sqlite')
  const fixture = makeReadyCanonicalFixture()
  const paperId = fixture.source.paperId
  const canonicalMarker = path.join(root, paperId, '.canonical-latest-swap-v1.json')
  const importMarker = path.join(root, importPaperId, '.latest-swap.json')
  const latestRef = path.join(root, paperId, 'latest', 'canonical-paper-publication-ref-v1.json')
  const cli = (command, assetRoot = root) => spawnSync(process.execPath, [
    'scripts/paper-group-ownership.mjs', command, `--db=${filename}`, '--exclusive',
    ...(assetRoot ? [`--assets=${assetRoot}`] : []),
  ], { cwd: repositoryRoot, encoding: 'utf8' })
  const cliOk = command => {
    const result = cli(command)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const child = (key, config) => spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, [key]: JSON.stringify(config) }, encoding: 'utf8',
  })
  const bank = new DatabaseSync(filename)
  try {
    mkdirSync(root)
    bank.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
    bank.exec('DROP INDEX IF EXISTS idx_options_question')
    assert.equal(publishCanonicalPaperPublication({
      rootDir: root, db: bank, request: fixture.request, sourceAssetVersion: 1, sourceAsset: fixture.sourceAsset,
    }).status, 'published')
    const crash = child('EQB_OWNERSHIP_MIGRATION_CRASH_CHILD', { filename, root })
    assert.equal(crash.signal, 'SIGKILL', crash.stderr)
    const staged = child('EQB_CANONICAL_IMPORT_RECOVERY_CHILD', { dbPath: filename, paperAssetsDir: root })
    assert.equal(staged.status, 87, staged.stderr)
    assert.equal(JSON.parse(readFileSync(importMarker)).phase, 'version_staged')
    assert.equal(bank.prepare('SELECT count(*) AS n FROM paper_asset_versions WHERE paper_id=?').get(importPaperId).n, 0)
    assert.equal(bank.prepare('SELECT version_name FROM canonical_paper_publications WHERE paper_id=? AND is_current=1').get(paperId).version_name, 'v2')
    assert.equal(JSON.parse(readFileSync(latestRef)).versionName, 'v2')
    const sqlBefore = bank.prepare('SELECT name, sql FROM sqlite_schema ORDER BY name').all()
    const rowsBefore = snapshotDatabase(bank)
    const filesBefore = snapshotTree(root)
    assert.equal(cli('migrate', null).status, 2, 'migrate requires the confirmed asset root')
    assert.equal(cli('migrate', path.join(temp, 'absent-root')).status, 1)
    const result = cli('migrate')
    console.log(`FIRST_OWNERSHIP_MIGRATE_BLOCK exit=${result.status} stdout=${result.stdout.trim()} stderr=${result.stderr.split('\n')[0]}`)
    assert.equal(result.status, 1, 'pending journals must reject before ownership DDL')
    assert.ok(result.stderr.includes(`${paperId}/.canonical-latest-swap-v1.json`))
    assert.ok(result.stderr.includes(`${importPaperId}/.latest-swap.json`))
    assert.deepEqual(bank.prepare('SELECT name, sql FROM sqlite_schema ORDER BY name').all(), sqlBefore)
    assert.deepEqual(snapshotDatabase(bank), rowsBefore)
    assert.deepEqual(snapshotTree(root), filesBefore)
    assert.equal(ownershipState(bank), null)
    assert.equal(recoverCanonicalPaperPublication({ rootDir: root, db: bank, paperId }).status, 'post_commit_recovered')
    assert.equal(existsSync(canonicalMarker), false)
    const stillBlocked = cli('migrate')
    assert.equal(stillBlocked.status, 1, 'unregistered import must independently block migration')
    assert.ok(stillBlocked.stderr.includes(`${importPaperId}/.latest-swap.json`))
    assert.equal(ownershipState(bank), null)
    assert.equal(recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId: importPaperId }).recovered, true)
    assert.equal(existsSync(importMarker), false)
    assert.equal(cliOk('migrate').migrated, true)
    for (let attempt = 0; attempt < 2; attempt++) {
      const backfill = cliOk('backfill')
      assert.equal(backfill.ready, true)
      assert.equal(backfill.bindings, 2)
      assert.equal(cliOk('migrate').migrated, true)
      assert.equal(cliOk('check').ready, true)
    }
    assert.equal(JSON.parse(readFileSync(latestRef)).versionName, 'v2')
    console.log('PASS initial ownership migration leaves real post-COMMIT Canonical and unregistered import journals recoverable')
  } finally {
    bank.close()
    rmSync(temp, { recursive: true, force: true })
  }
}

verifyFirstOwnershipMigration()

const rootDir = mkdtempSync(path.join(tmpdir(), 'eqb-canonical-recovery-'))
const dbPath = path.join(rootDir, 'publication.sqlite')
let db = new DatabaseSync(dbPath)
const publicationRoot = path.join(rootDir, 'publications')

try {
  mkdirSync(publicationRoot)
  db.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
  migrateGroupOwnershipFixture(db, publicationRoot)
  const initial = makeReadyCanonicalFixture()
  assert.equal(
    publishCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      request: initial.request,
      sourceAssetVersion: 1,
      sourceAsset: initial.sourceAsset,
    }).status,
    'published',
  )

  assert.equal(ownershipReady(ownershipState(db)), true)
  assert.equal(reconcileGroupOwnership(db, publicationRoot).bindings, 1)
  const conflictingV1 = withTrailingSourceWhitespace(initial)
  const beforeConflict = {
    tree: snapshotTree(publicationRoot),
    database: snapshotDatabase(db),
  }
  assert.throws(
    () => publishCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      request: conflictingV1.request,
      sourceAssetVersion: 1,
      sourceAsset: conflictingV1.sourceAsset,
    }),
    { code: 'CANONICAL_PUBLICATION_IDENTITY_CONFLICT' },
  )
  assert.deepEqual(snapshotTree(publicationRoot), beforeConflict.tree)
  assert.deepEqual(snapshotDatabase(db), beforeConflict.database)

  const beforePreCommitRestart = {
    tree: snapshotTree(publicationRoot),
    database: snapshotDatabase(db),
  }
  assert.throws(
    () => publishCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      request: initial.request,
      sourceAssetVersion: 2,
      sourceAsset: initial.sourceAsset,
      failurePoint: 'after-version-rename-crash',
    }),
    { code: 'CANONICAL_PUBLICATION_FORCED_CRASH' },
  )
  db.close()
  db = new DatabaseSync(dbPath)
  assert.equal(
    recoverCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      paperId: initial.source.paperId,
    }).status,
    'pre_commit_rolled_back',
  )
  assert.deepEqual(snapshotTree(publicationRoot), beforePreCommitRestart.tree)
  assert.deepEqual(snapshotDatabase(db), beforePreCommitRestart.database)

  for (const failurePoint of [
    'during-latest-swap',
    'after-latest-before-commit',
  ]) {
    const beforePreCommitFailure = {
      tree: snapshotTree(publicationRoot),
      database: snapshotDatabase(db),
    }
    assert.throws(
      () => publishCanonicalPaperPublication({
        rootDir: publicationRoot,
        db,
        request: initial.request,
        sourceAssetVersion: 2,
        sourceAsset: initial.sourceAsset,
        failurePoint,
      }),
      { code: 'CANONICAL_PUBLICATION_FORCED_FAILURE' },
    )
    assert.deepEqual(snapshotTree(publicationRoot), beforePreCommitFailure.tree)
    assert.deepEqual(snapshotDatabase(db), beforePreCommitFailure.database)
  }

  assert.throws(
    () => publishCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      request: initial.request,
      sourceAssetVersion: 2,
      sourceAsset: initial.sourceAsset,
      failurePoint: 'after-commit',
    }),
    { code: 'CANONICAL_PUBLICATION_FORCED_FAILURE' },
  )
  db.close()
  db = new DatabaseSync(dbPath)
  const standaloneJournal = path.join(publicationRoot, initial.source.paperId, '.canonical-latest-swap-v1.json')
  const firstCommittedJournal = JSON.parse(readFileSync(standaloneJournal))
  const observedCompat = path.join(firstCommittedJournal.previousLatest, 'paper-asset.json')
  const badCompat = '{broken compatibility'
  const priorCompat = existsSync(observedCompat) ? readFileSync(observedCompat) : null
  for (const change of ['replace', 'rewrite', 'delete', 'appear']) {
    if (change !== 'appear') writeFileSync(observedCompat, badCompat)
    const sql = snapshotDatabase(db)
    const lstat = fs.lstatSync
    let calls = 0, injectedDisk
    fs.lstatSync = (file, ...args) => {
      if (file === observedCompat && ++calls === (change === 'appear' ? 2 : 3)) {
        if (change === 'replace') fs.renameSync(observedCompat, observedCompat + '.fixture')
        if (change === 'delete') rmSync(observedCompat)
        else writeFileSync(observedCompat, badCompat + ' changed')
        injectedDisk = snapshotTree(publicationRoot)
      }
      return lstat(file, ...args)
    }
    syncBuiltinESMExports()
    try {
      assert.throws(() => recoverCanonicalPaperPublication({ rootDir: publicationRoot, db, paperId: initial.source.paperId }),
        { code: 'CANONICAL_PUBLICATION_RECOVERY_AMBIGUOUS' })
    } finally { fs.lstatSync = lstat; syncBuiltinESMExports() }
    assert.ok(injectedDisk, change)
    assert.deepEqual(snapshotTree(publicationRoot), injectedDisk)
    assert.deepEqual(snapshotDatabase(db), sql)
    if (existsSync(observedCompat)) rmSync(observedCompat)
    if (change === 'replace') rmSync(observedCompat + '.fixture')
  }
  if (priorCompat) writeFileSync(observedCompat, priorCompat)
  console.log('PASS optional Canonical compatibility identity survives only stable pre-mutation observation')
  const unexpectedLatest = path.join(publicationRoot, initial.source.paperId, 'latest/paper-asset.json')
  const hadProjection = existsSync(unexpectedLatest)
  const oldProjection = hadProjection && readFileSync(unexpectedLatest)
  writeFileSync(unexpectedLatest, JSON.stringify({ paper: { paperId: 'unexpected' }, content: { blocks: [], groups: {} } }))
  assert.throws(() => recoverCanonicalPaperPublication({ rootDir: publicationRoot, db, paperId: initial.source.paperId }),
    /Version and latest ownership disagree|Unverified publication ownership/)
  assert.ok(existsSync(standaloneJournal), 'mismatched committed compatibility leaves recovery evidence')
  if (hadProjection) writeFileSync(unexpectedLatest, oldProjection)
  else rmSync(unexpectedLatest)
  assert.equal(
    recoverCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      paperId: initial.source.paperId,
    }).status,
    'post_commit_recovered',
  )
  assert.equal(recoverCanonicalPaperPublication({ rootDir: publicationRoot, db, paperId: initial.source.paperId }).status, 'clean')
  assert.equal(reconcileGroupOwnership(db, publicationRoot).ready, true)
  const store = createFileSystemCanonicalPublicationStore({
    rootDir: publicationRoot,
    db,
  })
  const recovered = await loadPaperForConsumption({
    paperId: initial.source.paperId,
    consumerContract: consumerContractRefs.screen,
  }, store)
  assert.equal(recovered.disposition, 'ready')
  assert.equal(recovered.sourceAssetVersion, 2)

  const beforeIdenticalRetry = {
    tree: snapshotTree(publicationRoot),
    database: snapshotDatabase(db),
  }
  const identicalRetry = publishCanonicalPaperPublication({
    rootDir: publicationRoot,
    db,
    request: initial.request,
    sourceAssetVersion: 2,
    sourceAsset: initial.sourceAsset,
  })
  assert.equal(identicalRetry.status, 'idempotent')
  assert.deepEqual(snapshotTree(publicationRoot), beforeIdenticalRetry.tree)
  assert.deepEqual(snapshotDatabase(db), beforeIdenticalRetry.database)

  const conflictingV2 = withTrailingSourceWhitespace(initial)
  assert.throws(
    () => publishCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      request: conflictingV2.request,
      sourceAssetVersion: 2,
      sourceAsset: conflictingV2.sourceAsset,
    }),
    { code: 'CANONICAL_PUBLICATION_IDENTITY_CONFLICT' },
  )

  const beforeRollbackFailure = {
    tree: snapshotTree(publicationRoot),
    database: snapshotDatabase(db),
  }
  assert.throws(
    () => rollbackCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      paperId: initial.source.paperId,
      versionName: 'v1',
      failurePoint: 'after-latest-before-commit',
    }),
    { code: 'CANONICAL_PUBLICATION_FORCED_FAILURE' },
  )
  assert.deepEqual(snapshotTree(publicationRoot), beforeRollbackFailure.tree)
  assert.deepEqual(snapshotDatabase(db), beforeRollbackFailure.database)

  assert.throws(
    () => rollbackCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      paperId: initial.source.paperId,
      versionName: 'v1',
      failurePoint: 'after-commit',
    }),
    { code: 'CANONICAL_PUBLICATION_FORCED_FAILURE' },
  )
  db.close()
  db = new DatabaseSync(dbPath)
  assert.equal(
    recoverCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      paperId: initial.source.paperId,
    }).status,
    'post_commit_recovered',
  )
  const rolledBack = rollbackCanonicalPaperPublication({
    rootDir: publicationRoot,
    db,
    paperId: initial.source.paperId,
    versionName: 'v1',
  })
  assert.equal(rolledBack.status, 'idempotent')
  assert.deepEqual(Object.keys(rolledBack.consumers).sort(), [
    'print_pdf',
    'screen',
  ])
  assert.equal(
    Object.values(rolledBack.consumers).every((consumption) =>
      consumption.selections.every((selection) => selection.mode === 'canonical')),
    true,
  )

  const currentStore = createFileSystemCanonicalPublicationStore({
    rootDir: publicationRoot,
    db,
  })
  const currentAfterRollback = await loadPaperForConsumption({
    paperId: initial.source.paperId,
    consumerContract: consumerContractRefs.screen,
  }, currentStore)
  assert.equal(currentAfterRollback.disposition, 'ready')
  assert.equal(currentAfterRollback.sourceAssetVersion, 1)

  writeFileSync(
    path.join(
      publicationRoot,
      initial.source.paperId,
      'versions',
      'v2',
      'canonical',
      'normalization-report-v36.json',
    ),
    '{"corrupt":true}\n',
  )
  const corrupt = loadPaperForConsumptionSync(
    {
      paperId: initial.source.paperId,
      version: 'v2',
      consumerContract: consumerContractRefs.screen,
    },
    currentStore,
  )
  assert.equal(corrupt.disposition, 'incompatible')
  assert.notEqual(
    corrupt.selections?.some((selection) => selection.mode === 'legacy'),
    true,
  )

  const beforeCorruptRollback = {
    tree: snapshotTree(publicationRoot),
    database: snapshotDatabase(db),
  }
  assert.throws(
    () => rollbackCanonicalPaperPublication({
      rootDir: publicationRoot,
      db,
      paperId: initial.source.paperId,
      versionName: 'v2',
    }),
    { code: 'CANONICAL_PUBLICATION_ARTIFACT_DIGEST_INVALID' },
  )
  assert.deepEqual(snapshotTree(publicationRoot), beforeCorruptRollback.tree)
  assert.deepEqual(snapshotDatabase(db), beforeCorruptRollback.database)

  const stale = await loadPaperForConsumption(
    {
      paperId: initial.source.paperId,
      consumerContract: consumerContractRefs.screen,
    },
    {
      ...currentStore,
      readPublishedRefs() {
        return {
          current: {
            paperId: initial.source.paperId,
            versionName: 'v1',
            sourceAssetVersion: 1,
            publicationDigest: rolledBack.publicationDigest,
          },
          latest: {
            paperId: initial.source.paperId,
            versionName: 'v2',
            sourceAssetVersion: 2,
            publicationDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          },
        }
      },
    },
  )
  assert.equal(stale.disposition, 'retryable_unavailable')
  assert.equal(stale.diagnostics[0].code, 'PUBLICATION_VERSION_REF_MISMATCH')
} finally {
  db.close()
  rmSync(rootDir, { recursive: true, force: true })
}

function verifySelectorRetirementPublication() {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-publication-selector-retirement-'))
  const rootDir = path.join(dir, 'assets')
  const bank = new DatabaseSync(path.join(dir, 'bank.sqlite'))
  const fixture = makeReadyCanonicalFixture()
  const paperId = fixture.source.paperId
  const paperDir = path.join(rootDir, paperId)
  const latest = path.join(paperDir, 'latest', 'paper-asset.json')
  const projection = (assetVersion, group) => JSON.stringify({
    paper: { paperId, assetVersion }, content: { blocks: [], groups: { [group]: { groupId: group } } },
  })
  const publish = (sourceAssetVersion, failurePoint) => publishCanonicalPaperPublication({
    rootDir, db: bank, request: fixture.request, sourceAssetVersion, sourceAsset: fixture.sourceAsset, failurePoint,
  })
  const coverage = () => bank.prepare(`SELECT source_kind, version_name, disposition
    FROM paper_group_ownership_coverage WHERE paper_id=? ORDER BY source_kind, version_name`).all(paperId)
    .map(row => Object.values(row))
  const preserveSealedBytes = version => {
    const archived = path.join(paperDir, 'versions', version, 'paper-asset.json')
    writeFileSync(path.join(path.dirname(archived), 'canonical', 'source-asset.bin'), readFileSync(archived))
    rmSync(archived)
  }
  try {
    mkdirSync(path.dirname(latest), { recursive: true })
    bank.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
    bank.prepare(`INSERT INTO paper_asset_versions
      (id, paper_id, asset_version, version_name, version_dir, source_file_sha256, status)
      VALUES ('old', ?, 9, 'v9', 'old', 'asset-digest', 'published')`).run(paperId)
    writeFileSync(latest, projection(9, 'legacy-only'))
    writeFileSync(path.join(path.dirname(latest), 'import-meta.json'), JSON.stringify({
      paperId, sourceFileSha256: 'asset-digest',
    }))
    migrateGroupOwnershipFixture(bank, rootDir)
    const before = snapshotTree(rootDir)
    assert.throws(() => publish(1, 'after-latest-before-commit'), { code: 'CANONICAL_PUBLICATION_FORCED_FAILURE' })
    assert.deepEqual(snapshotTree(rootDir).filter(entry => entry.path !== `${paperId}/versions/`), before)
    assert.deepEqual(coverage(), [['legacy', 'v9', 'parsed']])
    const journalPath = path.join(paperDir, '.canonical-latest-swap-v1.json')
    const canonicalRecover = () => recoverCanonicalPaperPublication({ rootDir, db: bank, paperId })
    const rename = fs.renameSync
    fs.renameSync = (from, to) => {
      rename(from, to)
      if (to === path.dirname(latest) && path.basename(from).startsWith('.latest-staging-')) {
        throw Object.assign(new Error('legacy swap completed before interruption'), { preserveRecoveryState: true })
      }
    }
    syncBuiltinESMExports()
    try { assert.throws(() => publish(1), /legacy swap completed/) }
    finally { fs.renameSync = rename; syncBuiltinESMExports() }
    const interrupted = JSON.parse(readFileSync(journalPath))
    assert.equal(interrupted.previous, null)
    assert.equal(interrupted.previousLegacy.versionName, 'v9')
    const legacyBackup = interrupted.previousLatest
    const legacyHeader = path.join(legacyBackup, 'paper-asset.json')
    const legacyMeta = path.join(legacyBackup, 'import-meta.json')
    const unexpectedRef = path.join(legacyBackup, 'canonical-paper-publication-ref-v1.json')
    const proveUntouched = () => {
      const disk = snapshotTree(rootDir)
      const sql = snapshotDatabase(bank)
      assert.throws(canonicalRecover, { code: 'CANONICAL_PUBLICATION_RECOVERY_AMBIGUOUS' })
      assert.deepEqual(snapshotTree(rootDir), disk)
      assert.deepEqual(snapshotDatabase(bank), sql)
    }
    for (const [file, bytes] of [[legacyHeader, projection(8, 'legacy-only')],
      [legacyMeta, JSON.stringify({ paperId, sourceFileSha256: 'incorrect' })],
      [unexpectedRef, JSON.stringify(interrupted.target)]]) {
      const was = existsSync(file) ? readFileSync(file) : null
      writeFileSync(file, bytes)
      proveUntouched()
      if (was) writeFileSync(file, was)
      else rmSync(file)
    }
    const { previousLegacy: _legacy, ...old } = interrupted
    writeFileSync(journalPath, JSON.stringify(old))
    assert.equal(canonicalRecover().status, 'pre_commit_rolled_back')
    assert.deepEqual(snapshotTree(rootDir).filter(entry => entry.path !== `${paperId}/versions/`), before)
    assert.equal(publish(1).status, 'published')
    assert.deepEqual(coverage().at(-1), ['legacy', 'v9', 'absent'])

    preserveSealedBytes('v1')
    writeFileSync(latest, projection(1, 'latest-only'))
    assert.equal(reconcileGroupOwnership(bank, rootDir, { rebuild: true }).ready, true)
    assert.equal(publish(2).status, 'published')
    assert.deepEqual(coverage()[0], ['canonical', 'v1', 'absent'])

    preserveSealedBytes('v2')
    writeFileSync(latest, '{broken compatibility')
    assert.equal(reconcileGroupOwnership(bank, rootDir, { rebuild: true }).ready, true)
    assert.deepEqual(coverage()[1], ['canonical', 'v2', 'ignored_invalid'])
    assert.equal(rollbackCanonicalPaperPublication({ rootDir, db: bank, paperId, versionName: 'v1' }).status, 'rolled_back')
    assert.deepEqual(coverage()[1], ['canonical', 'v2', 'absent'])
    assert.equal(ownershipReady(ownershipState(bank)), true)
    console.log('PASS real forward/rollback selectors retire latest-only Canonical and shadowed legacy ownership')
  } finally {
    bank.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

verifySelectorRetirementPublication()

const importFiles = readImportPackageFromDirectory(importFixtureDir)
const importRoot = mkdtempSync(path.join(tmpdir(), 'eqb-public-import-recovery-'))
const importDbPath = path.join(importRoot, 'question-bank.sqlite')
const importAssets = path.join(importRoot, 'paper-assets')
let importDb = new DatabaseSync(importDbPath)
importDb.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))

function canonicalRequestFor(files) {
  const byName = Object.fromEntries(files.map(({ fileName, buffer }) => [fileName, buffer]))
  return makeCanonicalImportAdmissionRequest({
    paperId: importPaperId,
    paperAssetBytes: byName['paper-asset.json'],
    answerKeyBytes: byName['answer-key.json'],
  })
}

function publishImport(files, options = {}) {
  return publishPaperImportPackage({
    files,
    db: importDb,
    paperAssetsDir: importAssets,
    canonicalRequest: canonicalRequestFor(files),
    ...options,
  })
}

function atMarkerCreation(marker, action, contender) {
  const link = fs.linkSync
  let reached = 0
  fs.linkSync = function (privateFile, file) {
    if (file === marker) {
      reached += 1
      assert.equal(existsSync(marker), false)
      contender()
    }
    return link.call(this, privateFile, file)
  }
  syncBuiltinESMExports()
  try { action() } finally {
    fs.linkSync = link
    syncBuiltinESMExports()
  }
  assert.equal(reached, 1, `should contend immediately before durable creation of ${marker}`)
}

function verifyJointJournalReservation() {
  const contender = new DatabaseSync(importDbPath)
  const paperDir = path.join(importAssets, importPaperId)
  const canonicalMarker = path.join(paperDir, '.canonical-latest-swap-v1.json')
  const importMarker = path.join(paperDir, '.latest-swap.json')
  const sourceAsset = importFiles.find(file => file.fileName === 'paper-asset.json').buffer
  const independent = (db, failurePoint) => publishCanonicalPaperPublication({
    rootDir: importAssets, db, request: canonicalRequestFor(importFiles),
    sourceAssetVersion: 1, sourceAsset, failurePoint,
  })
  const before = snapshotDatabase(importDb)
  try {
    atMarkerCreation(canonicalMarker, () => {
      assert.throws(() => independent(importDb, 'after-version-rename-crash'), { code: 'CANONICAL_PUBLICATION_FORCED_CRASH' })
    }, () => {
      assert.throws(() => publishImport(importFiles, { db: contender }), /database is locked/)
      assert.equal(existsSync(importMarker), false)
      assert.equal(contender.isTransaction, false)
    })
    assert.equal(existsSync(canonicalMarker), true)
    const interrupted = snapshotTree(paperDir)
    assert.throws(() => publishImport(importFiles, { db: contender }), /Unresolved publication journal/)
    assert.deepEqual(snapshotTree(paperDir), interrupted)
    assert.deepEqual(snapshotDatabase(importDb), before)
    assert.equal(recoverCanonicalPaperPublication({
      rootDir: importAssets, db: contender, paperId: importPaperId,
    }).status, 'pre_commit_rolled_back')

    atMarkerCreation(importMarker, () => {
      assert.throws(() => publishImport(importFiles, { failurePoint: 'after-commit' }), {
        code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE',
      })
    }, () => {
      assert.throws(() => independent(contender), /database is locked/)
      assert.equal(existsSync(canonicalMarker), false)
      assert.equal(contender.isTransaction, false)
    })
    assert.equal(existsSync(importMarker), true)
    const committed = snapshotTree(paperDir)
    assert.throws(() => independent(contender), /Unresolved publication journal/)
    assert.deepEqual(snapshotTree(paperDir), committed)
    assert.equal(recoverInterruptedPaperImportPublish({
      db: contender, paperAssetsDir: importAssets, paperId: importPaperId,
    }).finalized, true)
    assert.equal(existsSync(canonicalMarker) || existsSync(importMarker), false)
    console.log('PASS actual publishers contend in both check-to-create gaps and recover one journal')
  } finally { contender.close() }
}

function mutateInstalledMarker(marker, matching, mutate, action) {
  const saved = { linkSync: fs.linkSync, renameSync: fs.renameSync, fsyncSync: fs.fsyncSync }
  let installed = false, original, inode
  fs.linkSync = (from, to) => {
    saved.linkSync(from, to)
    if (to === marker) installed = true
  }
  fs.renameSync = (from, to) => {
    saved.renameSync(from, to)
    if (to === marker) installed = true
  }
  fs.fsyncSync = fd => {
    saved.fsyncSync(fd)
    if (installed && !original) {
      const bytes = readFileSync(marker)
      const value = JSON.parse(bytes)
      if (matching(value)) {
        original = bytes
        inode = fs.lstatSync(marker).ino
        writeFileSync(marker, JSON.stringify(mutate(value)))
      }
    }
  }
  syncBuiltinESMExports()
  try {
    assert.throws(action, error => error.journalInstalled === true && /journal content changed/.test(error.message))
    assert.ok(original)
    assert.equal(fs.lstatSync(marker).ino, inode)
    assert.notDeepEqual(readFileSync(marker), original)
    return original
  } finally { Object.assign(fs, saved); syncBuiltinESMExports() }
}

function injectJournalFailure(marker, point, action, beforeFailure = () => {}) {
  const original = Object.fromEntries(
    ['openSync', 'writeFileSync', 'linkSync', 'renameSync', 'fsyncSync'].map(name => [name, fs[name]]),
  )
  let fd
  let installed = false
  let reached = false
  const fault = () => {
    reached = true
    beforeFailure()
    throw Object.assign(new Error(`injected journal failure: ${point}`), { code: 'ENOSPC' })
  }
  fs.openSync = (file, ...args) => {
    const result = original.openSync(file, ...args)
    if (typeof file === 'string' && file.startsWith(`${marker}.`) && file.endsWith('.tmp')) fd = result
    return result
  }
  fs.writeFileSync = (file, ...args) => {
    if ((file === fd || file === marker) && point === 'first byte') fault()
    return original.writeFileSync(file, ...args)
  }
  fs.linkSync = (source, target) => {
    const result = original.linkSync(source, target)
    if (target === marker && point === 'directory fsync') installed = true
    return result
  }
  fs.renameSync = (from, to) => {
    if (to === marker && point === 'before replace') fault()
    const result = original.renameSync(from, to)
    if (to === marker) installed = true
    return result
  }
  fs.fsyncSync = descriptor => {
    if (installed && point.endsWith('directory fsync')) fault()
    return original.fsyncSync(descriptor)
  }
  syncBuiltinESMExports()
  try {
    assert.throws(action, error => error.code === 'ENOSPC'
      && Boolean(error.journalInstalled) === point.endsWith('directory fsync'))
    assert.equal(reached, true, point)
  } finally {
    Object.assign(fs, original)
    syncBuiltinESMExports()
  }
}

function substituteJournalBeforeReplace(marker, action) {
  const open = fs.openSync
  const sync = fs.fsyncSync
  const substitute = `${marker}.different-identity`
  let replacement
  const original = () => readFileSync(marker)
  fs.openSync = (file, ...args) => {
    const fd = open(file, ...args)
    if (typeof file === 'string' && file.startsWith(`${marker}.`) && file.endsWith('.tmp')
      && existsSync(marker)) replacement = fd
    return fd
  }
  fs.fsyncSync = fd => {
    sync(fd)
    if (fd !== replacement) return
    writeFileSync(substitute, original())
    rmSync(marker)
    fs.symlinkSync(substitute, marker)
  }
  syncBuiltinESMExports()
  try {
    assert.throws(action, error => error.code === 'ELOOP' && error.preserveRecoveryState === true)
    assert.equal(fs.lstatSync(marker).isSymbolicLink(), true)
    return substitute
  } finally {
    fs.openSync = open
    fs.fsyncSync = sync
    syncBuiltinESMExports()
  }
}

function verifyStrictRecoveryMarkers() {
  const root = mkdtempSync(path.join(tmpdir(), 'eqb-strict-journal-'))
  const paperId = 'paper-recovery-guard'
  const bank = new DatabaseSync(path.join(root, 'bank.sqlite'))
  const paperDir = path.join(root, paperId)
  try {
    mkdirSync(paperDir)
    bank.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
    migrateGroupOwnershipFixture(bank, root)
    bank.exec(`WITH RECURSIVE versions(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM versions WHERE n<128)
      INSERT INTO paper_asset_versions(id,paper_id,asset_version,version_name,version_dir)
      SELECT 'record-' || n, '${paperId}', n, 'v' || n, 'recorded-path' FROM versions`)
    const previous = snapshotDatabase(bank)
    const imported = () => recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId })
    const canonical = () => recoverCanonicalPaperPublication({ db: bank, rootDir: root, paperId })
    for (const [name, recover, expected] of [
      ['.latest-swap.json', imported, { recovered: false }],
      ['.canonical-latest-swap-v1.json', canonical, { status: 'clean' }],
    ]) {
      const marker = path.join(paperDir, name)
      const target = path.join(paperDir, 'fixture-link-target')
      writeFileSync(target, '{}')
      for (const create of [
        () => fs.symlinkSync('absent-target', marker),
        () => fs.symlinkSync(target, marker),
        () => mkdirSync(marker),
        () => writeFileSync(marker, '{malformed'),
        () => writeFileSync(marker, 'null'),
        () => assert.equal(spawnSync('mkfifo', [marker]).status, 0),
      ]) {
        create()
        const inode = fs.lstatSync(marker).ino
        assert.throws(recover)
        assert.equal(fs.lstatSync(marker).ino, inode)
        assert.equal(bank.isTransaction, false)
        assert.deepEqual(snapshotDatabase(bank), previous)
        rmSync(marker, { recursive: true })
      }
      writeFileSync(marker, '{}')
      const open = fs.openSync
      fs.openSync = (file, ...args) => {
        if (file === marker) rmSync(marker)
        return open(file, ...args)
      }
      syncBuiltinESMExports()
      try {
        assert.throws(recover, error => error.code === 'ENOENT' || error.cause?.code === 'ENOENT')
        assert.equal(existsSync(marker), false)
        assert.deepEqual(snapshotDatabase(bank), previous)
      } finally {
        fs.openSync = open
        syncBuiltinESMExports()
      }
      assert.deepEqual(recover(), expected)
      rmSync(target)
    }

    const prepares = []
    const execs = []
    const prepare = bank.prepare.bind(bank)
    const exec = bank.exec.bind(bank)
    bank.prepare = sql => { prepares.push(sql); return prepare(sql) }
    bank.exec = sql => { execs.push(sql); return exec(sql) }
    assert.deepEqual(imported(), { recovered: false })
    const observed = {
      sqlPrepare: prepares.length, txnAndProofExec: execs.length,
      currentQueries: prepares.filter(sql => /is_current = 1/.test(sql)).length,
      historyQueries: prepares.filter(sql => /FROM paper_asset_versions/.test(sql)).length,
    }
    assert.equal(observed.currentQueries, 1)
    assert.equal(observed.historyQueries, 0)
    assert.equal(execs.some(sql => /PRAGMA main.user_version =/.test(sql)), true)
    console.log('NO_MARKER_128_HISTORY', JSON.stringify(observed))
    bank.prepare(`INSERT INTO canonical_paper_publications
      (paper_id, version_name, source_asset_version, publication_digest, is_current, visibility)
      VALUES (?, 'v1', 1, 'fixture', 1, 'staff')`).run(paperId)
    assert.throws(imported, { code: 'IMPORT_REVIEW_PROMOTION_VISIBILITY_CONFLICT' })
    assert.equal(existsSync(path.join(paperDir, '.latest-swap.json')), false)
  } finally {
    bank.close()
    rmSync(root, { recursive: true, force: true })
  }
}

function verifyRecoveryLockModes() {
  for (const mode of ['WAL', 'DELETE']) {
    const dir = mkdtempSync(path.join(tmpdir(), 'eqb-main-writer-lock-'))
    const file = path.join(dir, 'bank.sqlite')
    const writer = new DatabaseSync(file)
    writer.exec(`PRAGMA journal_mode=${mode}; PRAGMA user_version=-7;
      CREATE TABLE sentinel(value); INSERT INTO sentinel VALUES (41)`)
    const readonly = new DatabaseSync(file, { readOnly: true })
    const contender = new DatabaseSync(file)
    const attempts = db => [
      () => withPublicationJournalLock(db, dir, importPaperId, null, () => assert.fail('unproven lock')),
      () => recoverCanonicalPaperPublication({ rootDir: dir, db, paperId: importPaperId }),
      () => recoverInterruptedPaperImportPublish({ paperAssetsDir: dir, db, paperId: importPaperId }),
    ]
    try {
      readonly.exec('CREATE TEMP TABLE scratch(value); INSERT INTO scratch VALUES (1)')
      writer.exec('BEGIN IMMEDIATE; UPDATE sentinel SET value=42')
      for (const attempt of attempts(readonly)) assert.throws(attempt, /readonly|locked/)
      for (const attempt of attempts(contender)) assert.throws(attempt, /locked/)
      assert.equal(readonly.isTransaction, false)
      assert.equal(contender.isTransaction, false)
      assert.equal(writer.isTransaction, true)
      writer.exec('ROLLBACK')
      contender.exec('PRAGMA query_only=ON')
      for (const attempt of attempts(contender)) assert.throws(attempt, /readonly/)
      assert.equal(contender.isTransaction, false)
      contender.exec('PRAGMA query_only=OFF')
      withPublicationJournalLock(contender, dir, importPaperId, null, () => {
        assert.throws(() => writer.exec('BEGIN IMMEDIATE'), /locked/)
        contender.exec('UPDATE sentinel SET value=99')
      })
      assert.equal(contender.isTransaction, false)
      assert.equal(writer.prepare('PRAGMA main.user_version').get().user_version, -7)
      assert.equal(writer.prepare('SELECT value FROM sentinel').get().value, 41)
    } finally {
      for (const db of [contender, readonly, writer]) db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
  console.log('PASS main write proof in WAL and DELETE, including readable TEMP, query_only and competing writer')
}

function replaceMarkerDuringOwnership(marker, ready, action) {
  const prepare = DatabaseSync.prototype.prepare
  const previous = marker + '.observed'
  let inode
  DatabaseSync.prototype.prepare = function (sql) {
    if (!inode && sql.includes('paper_group_ownership_state') && ready()) {
      const bytes = readFileSync(marker)
      fs.renameSync(marker, previous)
      writeFileSync(marker, bytes)
      inode = fs.lstatSync(marker).ino
      assert.notEqual(inode, fs.lstatSync(previous).ino)
    }
    return prepare.call(this, sql)
  }
  try {
    const outcome = action()
    assert.ok(inode, 'fixture must replace the marker during ownership verification')
    assert.equal(fs.lstatSync(marker).ino, inode)
    assert.deepEqual(readFileSync(marker), readFileSync(previous))
    return { outcome, previous }
  } finally { DatabaseSync.prototype.prepare = prepare }
}

function measureEvidenceIo(within, action) {
  const saved = { openSync: fs.openSync, readFileSync: fs.readFileSync, closeSync: fs.closeSync, lstatSync: fs.lstatSync }
  const watched = new Map()
  const stats = { files: 0, bytes: 0, lstat: 0, sql: 0, lockMs: 0, elapsedMs: 0 }
  const begin = performance.now()
  const prepare = DatabaseSync.prototype.prepare
  const exec = DatabaseSync.prototype.exec
  let started
  fs.openSync = (file, ...options) => {
    const fd = saved.openSync(file, ...options)
    if (within(file)) watched.set(fd, file)
    return fd
  }
  fs.readFileSync = (file, ...options) => {
    const value = saved.readFileSync(file, ...options)
    if (watched.has(file) || within(file)) { stats.files++; stats.bytes += Buffer.byteLength(value) }
    return value
  }
  fs.closeSync = fd => { watched.delete(fd); return saved.closeSync(fd) }
  fs.lstatSync = (file, ...options) => {
    if (within(file)) stats.lstat++
    return saved.lstatSync(file, ...options)
  }
  DatabaseSync.prototype.prepare = function (sql) { stats.sql++; return prepare.call(this, sql) }
  DatabaseSync.prototype.exec = function (sql) {
    const result = exec.call(this, sql)
    if (sql === 'BEGIN IMMEDIATE') started = performance.now()
    if ((sql === 'ROLLBACK' || sql === 'COMMIT') && started !== undefined) {
      stats.lockMs += performance.now() - started
      started = undefined
    }
    return result
  }
  syncBuiltinESMExports()
  try {
    const outcome = action()
    stats.elapsedMs = performance.now() - begin
    return { outcome, stats }
  } finally {
    Object.assign(fs, saved)
    syncBuiltinESMExports()
    DatabaseSync.prototype.prepare = prepare
    DatabaseSync.prototype.exec = exec
  }
}


function withRecoveryFixture(label, action) {
  const dir = mkdtempSync(path.join(tmpdir(), `eqb-recovery-${label}-`))
  const root = path.join(dir, 'assets')
  const paperDir = path.join(root, importPaperId)
  const latest = path.join(paperDir, 'latest')
  const canonicalMarker = path.join(paperDir, '.canonical-latest-swap-v1.json')
  const importMarker = path.join(paperDir, '.latest-swap.json')
  const bank = new DatabaseSync(path.join(dir, 'bank.sqlite'))
  const refName = 'canonical-paper-publication-ref-v1.json'
  const sourceAsset = importFiles.find(file => file.fileName === 'paper-asset.json').buffer
  const canonical = (sourceAssetVersion, failurePoint) => publishCanonicalPaperPublication({
    rootDir: root, db: bank, request: canonicalRequestFor(importFiles), sourceAssetVersion, sourceAsset, failurePoint,
  })
  const ordinary = options => publishImport(importFiles, { db: bank, paperAssetsDir: root, ...options })
  const recoverCanonical = () => recoverCanonicalPaperPublication({ rootDir: root, db: bank, paperId: importPaperId })
  const recoverImport = () => recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId: importPaperId })
  const recoverConflict = { code: 'CANONICAL_PUBLICATION_RECOVERY_AMBIGUOUS' }
  const reference = directory => JSON.parse(readFileSync(path.join(directory, refName)))
  const currentVersion = () => bank.prepare('SELECT version_name FROM canonical_paper_publications WHERE is_current = 1').get()?.version_name
  try {
    mkdirSync(root)
    bank.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
    migrateGroupOwnershipFixture(bank, root)
    action({ root, paperDir, latest, bank, canonical, ordinary, canonicalMarker, importMarker, recoverCanonical, recoverImport,
      recoverConflict, currentVersion, reference, refName })
  } finally { bank.close(); rmSync(dir, { recursive: true, force: true }) }
}
function interceptRecoveryFs(hooks, action) {
  const original = Object.fromEntries(Object.keys(hooks).map(name => [name, fs[name]]))
  for (const [name, hook] of Object.entries(hooks)) fs[name] = (...args) => hook(original[name], ...args)
  syncBuiltinESMExports()
  try { return action() }
  finally { Object.assign(fs, original); syncBuiltinESMExports() }
}

function withRollbackService(ctx, action) {
  assert.equal(ctx.ordinary().status, 'published')
  assert.equal(ctx.ordinary().status, 'published')
  const dir = path.dirname(ctx.root)
  const env = {
    EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT: path.join(dir, 'lock'),
    QUESTION_BANK_DB: path.join(dir, 'bank.sqlite'),
    QUESTION_BANK_IMPORT_OPS_DB: path.join(dir, 'review.sqlite'),
    QUESTION_BANK_PAPER_ASSET_ROOT: ctx.root,
  }
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  try {
    new DatabaseSync(env.QUESTION_BANK_IMPORT_OPS_DB).close()
    const config = promotionBootstrap()
    const service = afterPublish => createPaperRollbackService(config, { canStart: () => true, afterPublish })
    const operationId = randomUUID()
    const input = { expectedVersion: 'v2', targetVersion: 'v1', confirm: true }
    action({ service, operationId, input, active: path.join(env.EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT, 'promotion') })
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function rollbackChild(ctx, operationId, markerless = false) {
  return spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
      dbPath: path.join(path.dirname(ctx.root), 'bank.sqlite'), paperAssetsDir: ctx.root,
      reviewDbPath: path.join(path.dirname(ctx.root), 'review.sqlite'), rollback: true, operationId, markerless,
    }) }, encoding: 'utf8',
  })
}

function verifyRound10Boundaries() {
  let tested = 0
  const check = (name, action) => {
    if (process.env.EQB_ROUND10_BOUNDARY && process.env.EQB_ROUND10_BOUNDARY !== name) return
    withRecoveryFixture(`round10-${name}`, action)
    tested++
    console.log('ROUND10_PASS', name)
  }

  for (const altered of [false, true]) check(`H-target-${altered ? 'changed' : 'matching'}`, ctx =>
    withRollbackService(ctx, ({ service, operationId, active }) => {
      const child = rollbackChild(ctx, operationId)
      assert.equal(child.status, 88, child.stderr || child.stdout)
      const slot = inspectPromotionReservation()
      const stop = new Error('bank marker removed before host receipt')
      interceptRecoveryFs({
        rmSync(original, file, ...args) {
          const result = original(file, ...args)
          if (file === ctx.importMarker) throw stop
          return result
        },
      }, () => assert.throws(() => service(() => {}).reconcileRollback(slot), error => error === stop || error.cause === stop))
      const witness = path.join(active, 'retained-tree-witness.json')
      const inode = fs.lstatSync(witness).ino
      assert.equal(ctx.currentVersion(), 'v2')
      assert.equal(existsSync(ctx.importMarker), false)
      assert.equal(existsSync(path.join(active, 'rollback-result.json')), false)
      if (altered) {
        assert.equal(ctx.bank.prepare(`UPDATE canonical_paper_publications SET publication_digest = ?
          WHERE paper_id = ? AND version_name = 'v1' AND visibility = 'public'`).run(`sha256:${'42'.repeat(32)}`, importPaperId).changes, 1)
      }
      const sql = snapshotDatabase(ctx.bank)
      const disk = snapshotTree(ctx.paperDir)
      const result = service(() => {}).reconcileRollback(slot)
      assert.deepEqual(snapshotDatabase(ctx.bank), sql)
      assert.deepEqual(snapshotTree(ctx.paperDir), disk)
      const closed = path.join(path.dirname(active), `.promotion-closed-${operationId}`)
      if (altered) {
        assert.deepEqual(result, { blocked: 'ROLLBACK_EVIDENCE_AMBIGUOUS', operationId })
        assert.deepEqual(inspectPromotionReservation(), slot)
        assert.equal(fs.lstatSync(witness).ino, inode)
        assert.equal(existsSync(path.join(active, 'rollback-result.json')), false)
        assert.equal(existsSync(closed), false)
      } else {
        assert.equal(result.rollback.status, 'not_committed')
        assert.equal(result.rollback.reservationRetained, false)
        assert.equal(inspectPromotionReservation().state, 'missing')
        assert.equal(fs.lstatSync(path.join(closed, path.basename(witness))).ino, inode)
        assert.ok(existsSync(path.join(closed, 'rollback-result.json')))
      }
    }))

  check('H-readonly-preflight', ctx => withRollbackService(ctx, ({ service, operationId, input, active }) => {
    const canonical = path.join(ctx.paperDir, 'versions/v1/canonical')
    const file = path.join(canonical, readdirSync(canonical).find(name => /^canonical-paper-publication-v\d+\.json$/u.test(name)))
    const bytes = readFileSync(file)
    writeFileSync(file, '{}')
    const sql = snapshotDatabase(ctx.bank)
    const disk = snapshotTree(ctx.paperDir)
    const refused = service(() => {}).rollback(importPaperId, operationId, input)
    assert.equal(refused.status, 'not_committed')
    assert.equal(refused.reservationRetained, false)
    assert.equal(inspectPromotionReservation().state, 'missing')
    assert.equal(existsSync(ctx.importMarker), false)
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.deepEqual(snapshotTree(ctx.paperDir), disk)
    const closed = path.join(path.dirname(active), `.promotion-closed-${operationId}`)
    assert.ok(existsSync(path.join(closed, 'rollback-result.json')))
    assert.equal(existsSync(path.join(closed, 'retained-tree-witness.json')), false)
    writeFileSync(file, bytes)
    assert.equal(service(() => {}).rollback(importPaperId, randomUUID(), input).status, 'committed')
  }))

  check('H-reuse-witness', ctx => withRollbackService(ctx, ({ service, operationId, input, active }) => {
    const stop = new Error('interrupt before bank marker deletion')
    interceptRecoveryFs({
      rmSync(original, file, ...args) {
        if (file === ctx.importMarker) throw stop
        return original(file, ...args)
      },
    }, () => {
      const result = service(() => {}).rollback(importPaperId, operationId, input)
      assert.equal(result.reservationRetained, true)
    })
    const witness = path.join(active, 'retained-tree-witness.json')
    const stat = fs.lstatSync(witness)
    const bytes = readFileSync(witness)
    const slot = inspectPromotionReservation()
    assert.ok(existsSync(ctx.importMarker))
    assert.equal(existsSync(path.join(active, 'rollback-result.json')), false)
    const directoryStat = fs.lstatSync(active)
    const opened = new Map()
    const synced = []
    let syncedBeforeMarker
    const result = interceptRecoveryFs({
      openSync(original, file, ...args) {
        const fd = original(file, ...args)
        if (file === witness || file === active) opened.set(fd, file)
        return fd
      },
      closeSync(original, fd) {
        opened.delete(fd)
        return original(fd)
      },
      fsyncSync(original, fd) {
        const result = original(fd)
        const file = opened.get(fd)
        if (file) {
          const actual = fs.fstatSync(fd)
          const expected = file === witness ? stat : directoryStat
          assert.equal(actual.dev, expected.dev)
          assert.equal(actual.ino, expected.ino)
          synced.push(file)
        }
        return result
      },
      rmSync(original, file, ...args) {
        if (file === ctx.importMarker) syncedBeforeMarker = [...synced]
        return original(file, ...args)
      },
    }, () => service(() => {}).reconcileRollback(slot))
    assert.equal(result.rollback.status, 'committed')
    assert.ok(syncedBeforeMarker, 'recovery must delete the bank marker')
    const witnessSync = syncedBeforeMarker.indexOf(witness)
    assert.notEqual(witnessSync, -1, 'original witness fd must be synced before deleting the bank marker')
    assert.ok(syncedBeforeMarker.includes(active, witnessSync + 1),
      'active reservation directory must be synced after the witness and before deleting the bank marker')
    assert.equal(inspectPromotionReservation().state, 'missing')
    assert.equal(existsSync(ctx.importMarker), false)
    const closed = path.join(path.dirname(active), `.promotion-closed-${operationId}`)
    const archived = path.join(closed, path.basename(witness))
    assert.equal(fs.lstatSync(archived).ino, stat.ino)
    assert.deepEqual(readFileSync(archived), bytes)
    assert.ok(existsSync(path.join(closed, 'rollback-result.json')))
  }))

  for (const repeated of [null, 'ref', 'prepared', 'paper']) check(`C-fsync-${repeated ?? 'retry'}`, ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    assert.throws(() => ctx.canonical(2, 'after-commit'))
    const journal = JSON.parse(readFileSync(ctx.canonicalMarker))
    fs.renameSync(ctx.latest, path.join(ctx.paperDir, 'held-target'))
    fs.renameSync(journal.previousLatest, ctx.latest)
    const expected = new Map([
      [path.join(journal.preparedLatest, ctx.refName), 'ref'],
      [journal.preparedLatest, 'prepared'],
      [ctx.paperDir, 'paper'],
    ])
    function recoverAtSync(failAt) {
      const fdToRole = new Map()
      const called = []
      const stop = Object.assign(new Error(`fsync failed before syscall: ${failAt}`), { code: 'EIO' })
      const recover = () => interceptRecoveryFs({
        openSync(original, file, ...args) {
          const fd = original(file, ...args)
          if (expected.has(file)) fdToRole.set(fd, expected.get(file))
          return fd
        },
        closeSync(original, fd) {
          fdToRole.delete(fd)
          return original(fd)
        },
        fsyncSync(original, fd) {
          const role = fdToRole.get(fd)
          if (role) called.push(role)
          if (role && role === failAt) throw stop
          return original(fd)
        },
      }, ctx.recoverCanonical)
      if (failAt) assert.throws(recover, error => error === stop || error.cause === stop)
      else assert.equal(recover().status, 'post_commit_recovered')
      return called
    }
    const sql = snapshotDatabase(ctx.bank)
    assert.deepEqual(recoverAtSync('ref'), ['ref'])
    assert.equal(ctx.reference(journal.preparedLatest).versionName, 'v2')
    const interrupted = snapshotTree(ctx.paperDir)
    if (repeated) {
      assert.deepEqual(recoverAtSync(repeated), ['ref', 'prepared', 'paper'].slice(0, ['ref', 'prepared', 'paper'].indexOf(repeated) + 1))
      assert.deepEqual(snapshotTree(ctx.paperDir), interrupted)
    }
    assert.deepEqual(recoverAtSync(null), ['ref', 'prepared', 'paper'])
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.equal(ctx.reference(ctx.latest).versionName, 'v2')
    assert.equal(existsSync(ctx.canonicalMarker), false)
  })

  assert.ok(tested, 'unknown round 10 boundary')
}

function verifyRound9Boundaries() {
  let tested = 0
  const round9 = (name, action) => {
    if (process.env.EQB_ROUND9_BOUNDARY && process.env.EQB_ROUND9_BOUNDARY !== name) return
    withRecoveryFixture(`round9-${name}`, action)
    tested++
    console.log('ROUND9_PASS', name)
  }

  round9('V-original', ctx => {
    assert.equal(ctx.canonical(2).status, 'published')
    assert.equal(ctx.reference(ctx.latest).sourceAssetVersion, 2)
    assert.equal(ctx.ordinary().publish.versionName, 'v3')
    assert.equal(ctx.reference(ctx.latest).sourceAssetVersion, 3)
    assert.equal(existsSync(ctx.importMarker), false)
  })

  round9('V-crash87', ctx => {
    assert.equal(ctx.canonical(2).status, 'published')
    const disk = snapshotTree(ctx.paperDir)
    const sql = snapshotDatabase(ctx.bank)
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
        dbPath: path.join(path.dirname(ctx.root), 'bank.sqlite'), paperAssetsDir: ctx.root,
      }) },
      encoding: 'utf8',
    })
    assert.equal(child.status, 87, child.stderr)
    assert.equal(ctx.recoverImport().recovered, true)
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.deepEqual(snapshotTree(ctx.paperDir), disk)
  })

  for (const kind of ['directory', 'symlink']) round9(`A-${kind}`, ctx => {
    let injected = false
    let caught
    interceptRecoveryFs({
      renameSync(original, from, to) {
        original(from, to)
        if (to !== ctx.importMarker || injected) return
        assert.equal(JSON.parse(readFileSync(to)).hadLatest, false)
        injected = true
        if (kind === 'symlink') fs.symlinkSync(path.join(ctx.paperDir, 'absent'), ctx.latest)
        else {
          mkdirSync(ctx.latest)
          writeFileSync(path.join(ctx.latest, 'external'), kind)
        }
      },
    }, () => {
      try { ctx.ordinary() } catch (error) { caught = error }
    })
    assert.ok(injected)
    assert.equal(ctx.currentVersion(), undefined, 'the first writer must not commit over the new name')
    assert.ok(caught)
    assert.ok(existsSync(ctx.importMarker))
    if (kind === 'symlink') assert.equal(fs.lstatSync(ctx.latest).isSymbolicLink(), true)
    else assert.equal(readFileSync(path.join(ctx.latest, 'external'), 'utf8'), kind)
  })

  round9('S-stage', ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    const sql = snapshotDatabase(ctx.bank)
    let stage, replacementIdentity
    interceptRecoveryFs({
      linkSync(original, from, to) {
        original(from, to)
        if (to !== ctx.canonicalMarker) return
        stage = JSON.parse(readFileSync(to, 'utf8')).stageDir
        fs.renameSync(stage, `${stage}.original`)
        fs.cpSync(`${stage}.original`, stage, { recursive: true })
        replacementIdentity = fs.lstatSync(stage).ino
        assert.notEqual(replacementIdentity, fs.lstatSync(`${stage}.original`).ino)
      },
    }, () => assert.throws(() => ctx.canonical(2), ctx.recoverConflict))
    assert.ok(stage && existsSync(stage), 'compensation must not remove the substituted stage')
    assert.equal(fs.lstatSync(stage).ino, replacementIdentity)
    assert.ok(existsSync(ctx.canonicalMarker))
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
  })

  round9('S-immutable', ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    assert.equal(ctx.canonical(2).status, 'published')
    const immutable = path.join(ctx.paperDir, 'versions', 'v1')
    const tree = snapshotTree(immutable)
    const sql = snapshotDatabase(ctx.bank)
    assert.throws(() => rollbackCanonicalPaperPublication({
      rootDir: ctx.root, db: ctx.bank, paperId: importPaperId, versionName: 'v1',
      failurePoint: 'during-latest-swap',
    }))
    assert.deepEqual(snapshotTree(immutable), tree)
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.equal(ctx.currentVersion(), 'v2')
  })

  round9('R-backup', ctx => withRollbackService(ctx, ({ service, operationId, input, active }) => {
    const exec = DatabaseSync.prototype.exec
    let displaced
    DatabaseSync.prototype.exec = function (sql) {
      const result = exec.call(this, sql)
      if (sql === 'COMMIT' && !displaced && existsSync(ctx.importMarker)) {
        const journal = JSON.parse(readFileSync(ctx.importMarker))
        if (journal.operation === 'rollback' && ctx.currentVersion() === 'v1') {
          const source = path.join(ctx.paperDir, journal.previousLatest)
          displaced = `${source}.external`
          fs.renameSync(source, displaced)
        }
      }
      return result
    }
    try {
      try { service(() => {}).rollback(importPaperId, operationId, input) } catch (error) {
        assert.ok(error.code)
      }
    } finally { DatabaseSync.prototype.exec = exec }
    assert.ok(displaced && existsSync(displaced))
    assert.equal(ctx.currentVersion(), 'v1', 'the injected fault is after the real SQL commit')
    assert.equal(ctx.reference(ctx.latest).versionName, 'v1')
    assert.ok(existsSync(ctx.importMarker), 'a moved retained tree must leave the marker')
    assert.equal(inspectPromotionReservation().token, operationId)
    assert.equal(existsSync(path.join(active, 'rollback-result.json')), false)
  }))

  round9('R-modern-writeback', ctx => withRollbackService(ctx, ({ service, operationId, active }) => {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
        dbPath: path.join(path.dirname(ctx.root), 'bank.sqlite'), paperAssetsDir: ctx.root,
        reviewDbPath: path.join(path.dirname(ctx.root), 'review.sqlite'), rollback: true, operationId,
      }) }, encoding: 'utf8',
    })
    assert.equal(child.status, 88, child.stderr || child.stdout)
    const journal = readLatestSwapJournal(ctx.root, importPaperId)
    const backup = path.join(ctx.paperDir, journal.previousLatest)
    const answer = path.join(backup, 'answer-key.json')
    const before = readFileSync(answer)
    const sql = snapshotDatabase(ctx.bank)
    const slot = inspectPromotionReservation()
    const exec = DatabaseSync.prototype.exec
    let inLock = false, changed = false
    const descriptors = new Set()
    DatabaseSync.prototype.exec = function (statement) {
      const result = exec.call(this, statement)
      if (statement === 'BEGIN IMMEDIATE') inLock = true
      return result
    }
    try {
      interceptRecoveryFs({
        openSync(original, file, ...args) {
          const fd = original(file, ...args)
          if (file === path.join(backup, 'paper-asset.json')) descriptors.add(fd)
          return fd
        },
        closeSync(original, fd) {
          descriptors.delete(fd)
          return original(fd)
        },
        readFileSync(original, file, ...args) {
          const bytes = original(file, ...args)
          if (inLock && !changed && descriptors.has(file)) {
            changed = true
            writeFileSync(answer, JSON.stringify({ ...JSON.parse(before), changed: true }))
          }
          return bytes
        },
      }, () => assert.equal(service(() => {}).reconcileRollback(slot).blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS'))
    } finally { DatabaseSync.prototype.exec = exec }
    assert.equal(changed, true)
    writeFileSync(answer, before)
    const disk = snapshotTree(ctx.paperDir)
    assert.equal(service(() => {}).reconcileRollback(slot).blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
    assert.deepEqual(snapshotTree(ctx.paperDir), disk)
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.deepEqual(inspectPromotionReservation(), slot)
    assert.equal(existsSync(path.join(active, 'rollback-result.json')), false)
  }))

  round9('R-restored-answer', ctx => withRollbackService(ctx, ({ service, operationId, active }) => {
    const child = rollbackChild(ctx, operationId)
    assert.equal(child.status, 88, child.stderr || child.stdout)
    const journal = readLatestSwapJournal(ctx.root, importPaperId)
    const backup = path.join(ctx.paperDir, journal.previousLatest)
    const answer = path.join(ctx.latest, 'answer-key.json')
    const sql = snapshotDatabase(ctx.bank)
    const slot = inspectPromotionReservation()
    let injected = false
    const prepare = DatabaseSync.prototype.prepare
    DatabaseSync.prototype.prepare = function (statement) {
      if (!injected && statement.includes('paper_group_ownership_state') && !existsSync(backup) && existsSync(answer)) {
        injected = true
        fs.renameSync(answer, `${answer}.aside`)
      }
      return prepare.call(this, statement)
    }
    try {
      assert.equal(service(() => {}).reconcileRollback(slot).blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
    } finally { DatabaseSync.prototype.prepare = prepare }
    assert.equal(injected, true)
    assert.equal(ctx.reference(ctx.latest).versionName, 'v2')
    assert.equal(existsSync(answer), false)
    assert.equal(existsSync(`${answer}.aside`), true)
    assert.ok(existsSync(ctx.importMarker))
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.deepEqual(inspectPromotionReservation(), slot)
    assert.equal(existsSync(path.join(active, 'rollback-result.json')), false)
  }))

  for (const damage of [false, true]) round9(damage ? 'H-markerless' : 'H-markerless-complete', ctx =>
    withRollbackService(ctx, ({ service, operationId, active }) => {
      const child = rollbackChild(ctx, operationId, true)
      assert.equal(child.status, 89, child.stderr || child.stdout)
      assert.equal(ctx.currentVersion(), 'v1')
      assert.equal(existsSync(ctx.importMarker), false)
      const slot = inspectPromotionReservation()
      assert.equal(slot.token, operationId)
      const backupRoot = path.join(ctx.paperDir, '.rollback-backups')
      const [name] = readdirSync(backupRoot)
      const backup = path.join(backupRoot, name)
      const answer = path.join(backup, 'answer-key.json')
      const witness = path.join(active, 'retained-tree-witness.json')
      if (damage) fs.renameSync(answer, `${answer}.aside`)
      const disk = snapshotTree(ctx.paperDir)
      const sql = snapshotDatabase(ctx.bank)
      const measured = measureEvidenceIo(file => typeof file === 'string'
        && (file === backup || file.startsWith(backup + path.sep)), () => service(() => {}).reconcileRollback(slot))
      assert.deepEqual(snapshotTree(ctx.paperDir), disk)
      assert.deepEqual(snapshotDatabase(ctx.bank), sql)
      if (damage) {
        assert.equal(measured.outcome.blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
        assert.equal(inspectPromotionReservation().token, operationId)
        assert.ok(existsSync(witness))
        assert.equal(existsSync(path.join(active, 'rollback-result.json')), false)
      } else {
        assert.equal(measured.outcome.rollback.status, 'committed')
        assert.equal(inspectPromotionReservation().state, 'missing')
        const archive = path.join(path.dirname(active), `.promotion-closed-${operationId}`)
        const witnessBytes = fs.statSync(path.join(archive, path.basename(witness))).size
        assert.ok(existsSync(path.join(archive, 'rollback-result.json')))
        assert.equal(measured.stats.files, snapshotTree(backup).filter(({ bytes }) => bytes !== null).length)
        console.log('ROUND9_MARKERLESS_COST', JSON.stringify({ ...measured.stats, witnessBytes }))
      }
    }))

  round9('N-link', ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    const sql = snapshotDatabase(ctx.bank)
    let stage
    interceptRecoveryFs({
      linkSync(original, from, to) {
        original(from, to)
        if (to === ctx.canonicalMarker) {
          stage = JSON.parse(readFileSync(to)).stageDir
          throw Object.assign(new Error('link installed before error return'), { code: 'EIO' })
        }
      },
    }, () => assert.throws(() => ctx.canonical(2)))
    assert.ok(stage && existsSync(stage))
    assert.ok(existsSync(ctx.canonicalMarker))
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
  })

  round9('C-second-recovery', ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    assert.throws(() => ctx.canonical(2, 'after-commit'))
    const journal = JSON.parse(readFileSync(ctx.canonicalMarker))
    const targetAside = path.join(ctx.paperDir, 'target-aside')
    fs.renameSync(ctx.latest, targetAside)
    fs.renameSync(journal.previousLatest, ctx.latest)
    const sql = snapshotDatabase(ctx.bank)
    const stop = new Error('stop after moving the predecessor')
    interceptRecoveryFs({
      renameSync(original, from, to) {
        original(from, to)
        if (from === ctx.latest) throw stop
      },
    }, () => assert.throws(() => ctx.recoverCanonical(), error => error === stop || error.cause === stop))
    assert.equal(ctx.recoverCanonical().status, 'post_commit_recovered')
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.equal(ctx.reference(ctx.latest).versionName, 'v2')
    assert.equal(existsSync(ctx.canonicalMarker), false)
    assert.ok(existsSync(targetAside))
    assert.deepEqual(readdirSync(ctx.paperDir).filter(name => /^\.latest-(staging|previous)-/.test(name)), [])
  })

  round9('V-different', ctx => {
    assert.equal(ctx.canonical(2).status, 'published')
    const changed = importFiles.map(entry => entry.fileName === 'paper-asset.json'
      ? { ...entry, buffer: Buffer.concat([entry.buffer, Buffer.from('\n')]) } : entry)
    const outcome = publishImport(changed, { db: ctx.bank, paperAssetsDir: ctx.root })
    assert.equal(outcome.publish.versionName, 'v3')
    assert.equal(ctx.reference(ctx.latest).sourceAssetVersion, 3)
  })

  round9('V-ordinals', ctx => {
    const versions = path.join(ctx.paperDir, 'versions')
    mkdirSync(versions, { recursive: true })
    for (const name of ['v0', 'v01', 'v10-draft']) mkdirSync(path.join(versions, name))
    assert.equal(ctx.ordinary().publish.versionName, 'v1')
    const tooHigh = path.join(versions, 'v9007199254740993')
    mkdirSync(tooHigh)
    const disk = snapshotTree(ctx.paperDir)
    const sql = snapshotDatabase(ctx.bank)
    assert.throws(() => ctx.ordinary(), { code: 'CANONICAL_PUBLICATION_VERSION_CONFLICT' })
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.deepEqual(snapshotTree(ctx.paperDir), disk)
  })

  round9('V-stale-admission', ctx => {
    const versions = path.join(ctx.paperDir, 'versions')
    const exec = DatabaseSync.prototype.exec
    let competed = false
    let installedMarkers = 0
    DatabaseSync.prototype.exec = function (statement) {
      if (this === ctx.bank && statement === 'BEGIN IMMEDIATE' && !competed
        && existsSync(versions) && readdirSync(versions).some(name => name.startsWith('.tmp-v1-'))) {
        competed = true
        const competitor = new DatabaseSync(path.join(path.dirname(ctx.root), 'bank.sqlite'))
        try {
          const outcome = publishCanonicalPaperPublication({
            rootDir: ctx.root, db: competitor, request: canonicalRequestFor(importFiles), sourceAssetVersion: 2,
            sourceAsset: importFiles.find(entry => entry.fileName === 'paper-asset.json').buffer,
          })
          assert.equal(outcome.status, 'published')
        } finally { competitor.close() }
      }
      return exec.call(this, statement)
    }
    try {
      interceptRecoveryFs({
        linkSync(original, from, to) {
          if (to === ctx.importMarker) installedMarkers++
          return original(from, to)
        },
      }, () => assert.throws(() => ctx.ordinary(), { code: 'CANONICAL_PUBLICATION_VERSION_CONFLICT' }))
    } finally { DatabaseSync.prototype.exec = exec }
    assert.equal(competed, true)
    assert.equal(installedMarkers, 0)
    assert.deepEqual(readdirSync(versions), ['v1'])
    assert.equal(ctx.reference(ctx.latest).sourceAssetVersion, 2)
    assert.equal(ctx.ordinary().publish.versionName, 'v3')
  })

  for (const cut of ['without-effect', 'after-effect', 'probe-fails']) round9(`A-latest-${cut}`, ctx => {
    assert.equal(ctx.ordinary().status, 'published')
    const sql = snapshotDatabase(ctx.bank)
    const previous = snapshotTree(ctx.latest)
    let injected = false
    let source
    interceptRecoveryFs({
      renameSync(original, from, to) {
        if (to !== ctx.latest || !path.basename(from).startsWith('.latest-tmp-')) return original(from, to)
        source = from
        injected = true
        if (cut === 'after-effect') original(from, to)
        throw Object.assign(new Error('temp to latest EIO'), { code: 'EIO' })
      },
      lstatSync(original, file, ...args) {
        if (cut === 'probe-fails' && injected && file === source) {
          throw Object.assign(new Error('probe EIO'), { code: 'EIO' })
        }
        return original(file, ...args)
      },
    }, () => assert.throws(() => ctx.ordinary(), /temp to latest EIO/))
    assert.equal(injected, true)
    const journal = readLatestSwapJournal(ctx.root, importPaperId)
    const backup = path.join(ctx.paperDir, journal.previousLatest)
    assert.deepEqual(snapshotTree(backup), previous)
    assert.equal(existsSync(source), cut !== 'after-effect')
    assert.equal(existsSync(ctx.latest), cut === 'after-effect')
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.equal(ctx.recoverImport().recovered, true)
    assert.deepEqual(snapshotTree(ctx.latest), previous)
  })

  for (const phase of ['version', 'latest']) round9(`A-restart-${phase}`, ctx => {
    assert.equal(ctx.ordinary().status, 'published')
    const sql = snapshotDatabase(ctx.bank)
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
        dbPath: path.join(path.dirname(ctx.root), 'bank.sqlite'), paperAssetsDir: ctx.root, latestSwap: phase === 'latest',
      }) }, encoding: 'utf8',
    })
    assert.equal(child.status, phase === 'latest' ? 86 : 87, child.stderr || child.stdout)
    const journal = readLatestSwapJournal(ctx.root, importPaperId)
    const target = phase === 'latest' ? ctx.latest : path.join(ctx.paperDir, 'versions', journal.targetVersion)
    const aside = `${target}.original`
    fs.renameSync(target, aside)
    fs.cpSync(aside, target, { recursive: true })
    const disk = snapshotTree(ctx.paperDir)
    assert.throws(ctx.recoverImport, /Ambiguous interrupted latest swap/)
    assert.deepEqual(snapshotTree(ctx.paperDir), disk)
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
  })

  for (const cut of ['before-commit', 'after-commit', 'explicit', 'commit-return']) round9(`S-target-${cut}`, ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    const target = path.join(ctx.paperDir, 'versions', 'v2')
    const aside = `${target}.original`
    const replace = () => {
      fs.renameSync(target, aside)
      fs.cpSync(aside, target, { recursive: true })
    }
    let reached = false
    if (cut === 'explicit') {
      assert.throws(() => ctx.canonical(2, 'after-commit'))
      replace()
      reached = true
      assert.throws(ctx.recoverCanonical, ctx.recoverConflict)
    } else {
      const exec = DatabaseSync.prototype.exec
      DatabaseSync.prototype.exec = function (statement) {
        const result = exec.call(this, statement)
        if (statement === 'COMMIT' && existsSync(ctx.canonicalMarker)) {
          if (cut === 'after-commit') { reached = true; replace() }
          if (cut === 'commit-return') {
            reached = true
            throw Object.assign(new Error('COMMIT executed before error return'), { code: 'EIO' })
          }
        }
        return result
      }
      try {
        interceptRecoveryFs({
          renameSync(original, from, to) {
            original(from, to)
            if (cut === 'before-commit' && to === target) { reached = true; replace() }
          },
        }, () => assert.throws(() => ctx.canonical(2)))
      } finally { DatabaseSync.prototype.exec = exec }
    }
    assert.equal(reached, true)
    assert.ok(existsSync(ctx.canonicalMarker))
    assert.ok(existsSync(target))
    assert.equal(ctx.currentVersion(), cut === 'before-commit' ? 'v1' : 'v2')
    if (cut === 'commit-return') assert.equal(ctx.recoverCanonical().status, 'post_commit_recovered')
    else assert.deepEqual(snapshotTree(target), snapshotTree(aside))
  })

  for (const cut of ['empty', 'truncated', 'extra']) round9(`C-partial-${cut}`, ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    assert.throws(() => ctx.canonical(2, 'after-commit'))
    const journal = JSON.parse(readFileSync(ctx.canonicalMarker))
    fs.renameSync(ctx.latest, path.join(ctx.paperDir, 'target-aside'))
    fs.renameSync(journal.previousLatest, ctx.latest)
    mkdirSync(journal.preparedLatest)
    if (cut === 'truncated') writeFileSync(path.join(journal.preparedLatest, ctx.refName), '{"paperId":')
    if (cut === 'extra') {
      writeFileSync(path.join(journal.preparedLatest, ctx.refName), JSON.stringify(journal.target))
      writeFileSync(path.join(journal.preparedLatest, 'unowned'), 'leave untouched')
    }
    const disk = snapshotTree(ctx.paperDir)
    const sql = snapshotDatabase(ctx.bank)
    for (let retry = 0; retry < 2; retry++) {
      assert.throws(ctx.recoverCanonical, error => error.code === ctx.recoverConflict.code
        && error.message.includes(importPaperId) && error.message.includes(journal.preparedLatest))
      assert.deepEqual(snapshotTree(ctx.paperDir), disk)
      assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    }
    const isolation = path.join(ctx.paperDir, 'isolated-prepared-evidence')
    const partial = snapshotTree(journal.preparedLatest)
    fs.renameSync(journal.preparedLatest, isolation)
    assert.equal(ctx.recoverCanonical().status, 'post_commit_recovered')
    assert.equal(ctx.reference(ctx.latest).versionName, 'v2')
    assert.deepEqual(snapshotTree(isolation), partial)
    assert.equal(existsSync(ctx.canonicalMarker), false)
  })

  for (const cut of ['missing', 'changed', 'slot-changed', 'another-publication']) round9(`H-${cut}`, ctx =>
    withRollbackService(ctx, ({ service, operationId, input, active }) => {
      const witness = path.join(active, 'retained-tree-witness.json')
      const receipt = path.join(active, 'rollback-result.json')
      const closed = path.join(path.dirname(active), `.promotion-closed-${operationId}`)
      const slotPath = path.join(active, 'reservation.json')
      let touched = false
      if (cut === 'changed' || cut === 'slot-changed') {
        interceptRecoveryFs({
          linkSync(original, from, to) {
            original(from, to)
            if (to !== witness) return
            touched = true
            if (cut === 'changed') {
              fs.renameSync(witness, `${witness}.initial`)
              fs.copyFileSync(`${witness}.initial`, witness)
            } else {
              const record = JSON.parse(readFileSync(slotPath))
              writeFileSync(slotPath, JSON.stringify({ ...record, createdAt: '2000-01-01T00:00:00.000Z' }))
            }
          },
        }, () => {
          const result = service(() => {}).rollback(importPaperId, operationId, input)
          assert.equal(result.reservationRetained, true)
        })
        assert.equal(touched, true)
        assert.ok(existsSync(ctx.importMarker))
        assert.equal(ctx.currentVersion(), 'v1')
      } else if (cut === 'another-publication') {
        assert.throws(() => service(() => {
          assert.equal(ctx.ordinary().publish.versionName, 'v3')
          touched = true
        }).rollback(importPaperId, operationId, input), { code: 'IMPORT_REVIEW_PROMOTION_UNKNOWN' })
        assert.ok(touched)
        assert.equal(ctx.currentVersion(), 'v3')
        assert.equal(ctx.reference(ctx.latest).versionName, 'v3')
        const slot = inspectPromotionReservation()
        assert.equal(service(() => {}).reconcileRollback(slot).blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
      } else {
        const stop = new Error('interrupt before receipt')
        assert.throws(() => service(() => { throw stop }).rollback(importPaperId, operationId, input), error => error === stop)
        assert.ok(existsSync(witness))
        fs.renameSync(witness, `${witness}.aside`)
        const markerless = inspectPromotionReservation()
        assert.equal(service(() => {}).reconcileRollback(markerless).blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
        assert.equal(inspectPromotionReservation().token, operationId)
      }
      assert.ok(existsSync(active))
      assert.equal(existsSync(receipt), false)
      assert.equal(existsSync(closed), false)
    }))

  for (const cut of ['answer-content', 'optional-file', 'same-bytes-inode', 'backup-parent']) round9(`R-${cut}`, ctx =>
    withRollbackService(ctx, ({ service, operationId, input, active }) => {
      const sidecar = path.join(ctx.latest, 'review-evidence', 'nested')
      mkdirSync(sidecar, { recursive: true })
      writeFileSync(path.join(sidecar, 'source.txt'), 'retained optional artifact')
      const before = snapshotTree(ctx.latest)
      const exec = DatabaseSync.prototype.exec
      let touched = false
      DatabaseSync.prototype.exec = function (sql) {
        const result = exec.call(this, sql)
        if (sql !== 'COMMIT' || touched || !existsSync(ctx.importMarker) || ctx.currentVersion() !== 'v1') return result
        const journal = readLatestSwapJournal(ctx.root, importPaperId)
        const backup = path.join(ctx.paperDir, journal.previousLatest)
        const answer = path.join(backup, 'answer-key.json')
        touched = true
        if (cut === 'answer-content') writeFileSync(answer, JSON.stringify({ ...JSON.parse(readFileSync(answer)), changed: true }))
        if (cut === 'optional-file') rmSync(path.join(backup, 'review-evidence', 'nested', 'source.txt'))
        if (cut === 'same-bytes-inode') {
          const inode = fs.lstatSync(answer).ino
          fs.copyFileSync(answer, `${answer}.new`)
          fs.renameSync(`${answer}.new`, answer)
          assert.notEqual(fs.lstatSync(answer).ino, inode)
          assert.deepEqual(snapshotTree(backup), before)
        }
        if (cut === 'backup-parent') {
          const parent = path.dirname(backup)
          const aside = `${parent}.original`
          fs.renameSync(parent, aside)
          fs.symlinkSync(aside, parent)
          assert.deepEqual(snapshotTree(backup), before)
        }
        return result
      }
      try {
        const result = service(() => {}).rollback(importPaperId, operationId, input)
        assert.equal(result.status, 'unknown')
        assert.equal(result.reservationRetained, true)
      } finally { DatabaseSync.prototype.exec = exec }
      assert.ok(touched && existsSync(ctx.importMarker))
      assert.equal(ctx.currentVersion(), 'v1')
      assert.equal(ctx.reference(ctx.latest).versionName, 'v1')
      assert.equal(inspectPromotionReservation().token, operationId)
      assert.equal(existsSync(path.join(active, 'retained-tree-witness.json')), false)
      assert.equal(existsSync(path.join(active, 'rollback-result.json')), false)
      const retained = inspectPromotionReservation()
      const disk = snapshotTree(ctx.paperDir)
      const sql = snapshotDatabase(ctx.bank)
      assert.deepEqual(service(() => {}).reconcileRollback(retained), { blocked: 'ROLLBACK_EVIDENCE_AMBIGUOUS', operationId })
      assert.deepEqual(snapshotTree(ctx.paperDir), disk)
      assert.deepEqual(snapshotDatabase(ctx.bank), sql)
      assert.deepEqual(inspectPromotionReservation(), retained)
      assert.ok(existsSync(ctx.importMarker))
      assert.equal(existsSync(path.join(active, 'retained-tree-witness.json')), false)
      assert.equal(existsSync(path.join(active, 'rollback-result.json')), false)
    }))

  for (const cut of ['ref-fsync', 'installed', 'backup-removed', 'marker-removed']) round9(`C-ready-${cut}`, ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    assert.throws(() => ctx.canonical(2, 'after-commit'))
    const journal = JSON.parse(readFileSync(ctx.canonicalMarker))
    fs.renameSync(ctx.latest, path.join(ctx.paperDir, 'held-target'))
    fs.renameSync(journal.previousLatest, ctx.latest)
    const sql = snapshotDatabase(ctx.bank)
    const stop = new Error(`second failure at ${cut}`)
    let fd, stopped = false
    const interrupt = () => { stopped = true; throw stop }
    interceptRecoveryFs({
      openSync(original, file, ...args) {
        const opened = original(file, ...args)
        if (file === path.join(journal.preparedLatest, ctx.refName) && args[0] === 'wx') fd = opened
        return opened
      },
      fsyncSync(original, current) {
        const result = original(current)
        if (cut === 'ref-fsync' && fd === current) interrupt()
        return result
      },
      renameSync(original, from, to) {
        const result = original(from, to)
        if (cut === 'installed' && to === ctx.latest) interrupt()
        return result
      },
      rmSync(original, file, ...args) {
        const result = original(file, ...args)
        if ((cut === 'backup-removed' && file === journal.previousLatest)
          || (cut === 'marker-removed' && file === ctx.canonicalMarker)) interrupt()
        return result
      },
    }, () => assert.throws(ctx.recoverCanonical, error => error === stop || error.cause === stop))
    assert.equal(stopped, true)
    assert.equal(ctx.recoverCanonical().status, cut === 'marker-removed' ? 'clean' : 'post_commit_recovered')
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.equal(ctx.reference(ctx.latest).versionName, 'v2')
    assert.equal(existsSync(journal.preparedLatest), false)
    assert.equal(existsSync(journal.previousLatest), false)
    assert.equal(existsSync(ctx.canonicalMarker), false)
  })

  round9('N-replace-no-effect', ctx => {
    assert.equal(ctx.ordinary().status, 'published')
    const predecessor = snapshotTree(ctx.latest)
    let error, old
    interceptRecoveryFs({
      renameSync(original, from, to) {
        if (to === ctx.importMarker) {
          old = readFileSync(to)
          throw Object.assign(new Error('journal replacement had no effect'), { code: 'EIO' })
        }
        return original(from, to)
      },
    }, () => {
      try { ctx.ordinary() } catch (cause) { error = cause }
    })
    assert.equal(JSON.parse(old).phase, 'version_staged')
    assert.equal(error?.journalInstalled, undefined)
    assert.deepEqual(readdirSync(ctx.paperDir).filter(name => name.startsWith('.latest-tmp-')), [])
    assert.deepEqual(snapshotTree(ctx.latest), predecessor)
  })

  for (const cut of ['replace-effect', 'alias-unlink-effect']) round9(`N-${cut}`, ctx => {
    let affected = false
    let alias
    const choose = cut === 'replace-effect' ? ctx.importMarker : ctx.canonicalMarker
    interceptRecoveryFs({
      renameSync(original, from, to) {
        const result = original(from, to)
        if (cut === 'replace-effect' && to === choose) {
          affected = true
          throw Object.assign(new Error('replace executed before EIO'), { code: 'EIO' })
        }
        return result
      },
      unlinkSync(original, file) {
        const result = original(file)
        if (cut === 'alias-unlink-effect' && file.startsWith(`${choose}.`) && file.endsWith('.tmp')) {
          alias = file
          affected = true
          throw Object.assign(new Error('unlink executed before EIO'), { code: 'EIO' })
        }
        return result
      },
    }, () => assert.throws(() => cut === 'replace-effect' ? ctx.ordinary() : ctx.canonical(1),
      error => error.journalInstalled === true))
    assert.ok(affected && existsSync(choose))
    const journal = JSON.parse(readFileSync(choose))
    if (cut === 'replace-effect') assert.ok(existsSync(path.join(ctx.paperDir, journal.tempLatest)))
    else {
      assert.ok(existsSync(journal.stageDir))
      assert.equal(existsSync(alias), false)
    }
  })

  round9('V-coexist', ctx => {
    const first = ctx.canonical(2)
    assert.equal(first.versionName, 'v1')
    const aRef = ctx.reference(ctx.latest)
    let bDigest
    withRecoveryFixture('historical-ordinary-source-2', aux => {
      assert.equal(aux.ordinary().publish.versionName, 'v1')
      const different = importFiles.map(entry => entry.fileName === 'paper-asset.json'
        ? { ...entry, buffer: Buffer.concat([entry.buffer, Buffer.from('\n')]) } : entry)
      const result = publishImport(different, { db: aux.bank, paperAssetsDir: aux.root })
      assert.equal(result.publish.versionName, 'v2')
      bDigest = result.publish.canonicalPublicationDigest
      const into = path.join(ctx.paperDir, 'versions', 'v2')
      fs.cpSync(result.publish.versionDir, into, { recursive: true })
      for (const [table, where, overrides] of [
        ['canonical_paper_publications', "version_name = 'v2'", { is_current: 0 }],
        ['paper_asset_versions', 'asset_version = 2', { version_dir: into }],
        ['paper_import_runs', "asset_version = 2 AND status = 'published'", {}],
      ]) {
        const row = { ...aux.bank.prepare(`SELECT * FROM ${table} WHERE ${where}`).get(), ...overrides }
        const columns = Object.keys(row)
        ctx.bank.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
          .run(...Object.values(row))
      }
    })
    assert.notEqual(bDigest, aRef.publicationDigest)
    assert.equal(reconcileGroupOwnership(ctx.bank, ctx.root, { rebuild: true }).ready, true)
    const store = createFileSystemCanonicalPublicationStore({ rootDir: ctx.root, db: ctx.bank })
    const read = version => loadPaperForConsumptionSync({
      paperId: importPaperId, version, consumerContract: consumerContractRefs.screen,
    }, store)
    const a = read('v1'), b = read('v2')
    assert.equal(a.disposition, 'ready')
    assert.equal(b.disposition, 'ready')
    assert.equal(a.sourceAssetVersion, 2)
    assert.equal(b.sourceAssetVersion, 2)
    assert.equal(a.publicationDigest, aRef.publicationDigest)
    assert.equal(b.publicationDigest, bDigest)
    assert.equal(read().publicationDigest, a.publicationDigest)
    const product = (consumption, required = false) => readPublishedProducts({
      consumption, required, db: ctx.bank, paperAssetsDir: ctx.root,
    })
    const references = consumption => readSourceReferencePublication({
      consumption, db: ctx.bank, paperAssetsDir: ctx.root,
    })
    const run = ctx.bank.prepare("SELECT id, publish_report_json FROM paper_import_runs WHERE status = 'published' AND asset_version = 2").get()
    const update = ctx.bank.prepare('UPDATE paper_import_runs SET publish_report_json = ? WHERE id = ?')
    const report = JSON.parse(run.publish_report_json)
    assert.equal(product(a), null)
    assert.equal(product(b), null)
    assert.equal(references(a), null)
    assert.equal(references(b), null)
    const counterfeit = `sha256:${'a'.repeat(64)}`
    const committedWithoutFiles = {
      ...report,
      pdfProducts: { approvalId: 'approved', revisionId: 'rev', bundleDigest: counterfeit },
      sourceReferencePublication: {
        schemaVersion: 'source-reference-publication-v1',
        approvalId: 'approved', revisionId: 'rev', paperName: 'history',
        ...Object.fromEntries(['bundleDigest', 'sourceDigest', 'candidateDigest', 'materializationDigest', 'sourceReferencesDigest']
          .map(key => [key, counterfeit])),
      },
    }
    update.run(JSON.stringify(committedWithoutFiles), run.id)
    assert.equal(product(a), null)
    assert.equal(references(a), null)
    assert.throws(() => product(a, true))
    assert.throws(() => product(b), /请先生成所需产品/)
    assert.throws(() => references(b), /源参考答案字节缺失/)
    const unrelatedManifest = path.join(ctx.paperDir, 'versions/v2/products/manifest-v1.json')
    mkdirSync(path.dirname(unrelatedManifest))
    writeFileSync(unrelatedManifest, '{}')
    assert.equal(product(a), null)
    rmSync(path.dirname(unrelatedManifest), { recursive: true })
    for (const bad of [{ ...report, canonicalPublicationDigest: a.publicationDigest }, { ...report, versionName: 'v1' }]) {
      update.run(JSON.stringify(bad), run.id)
      assert.throws(() => product(a))
      assert.throws(() => references(a))
    }
    update.run(run.publish_report_json, run.id)
    assert.equal(rollbackCanonicalPaperPublication({ rootDir: ctx.root, db: ctx.bank,
      paperId: importPaperId, versionName: 'v2' }).status, 'rolled_back')
    assert.equal(ctx.reference(ctx.latest).publicationDigest, bDigest)
    const restore = (versionName, failurePoint) => rollbackPaperImportPublication({
      paperAssetsDir: ctx.root, db: ctx.bank, paperId: importPaperId, versionName, failurePoint,
    })
    const beforeUnsupported = snapshotTree(ctx.paperDir)
    assert.throws(() => restore('v1'))
    assert.deepEqual(snapshotTree(ctx.paperDir), beforeUnsupported)
    assert.equal(ctx.ordinary().publish.versionName, 'v3')
    assert.throws(() => restore('v2', 'after-commit'), { code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE' })
    assert.equal(ctx.currentVersion(), 'v2')
    const fresh = ctx.ordinary()
    assert.equal(fresh.status, 'published')
    assert.equal(fresh.publish.versionName, 'v4')
  })

  // BUB-711: a rollback from before `.rollback-backups` deleted its `.latest-prev-*` copy before its journal.
  // Stopped between the two, recovery only has the journal left to remove.
  for (const oldName of [true, false]) round9(`A-old-journal-${oldName ? 'cleaned' : 'lost-backup'}`, ctx => {
    assert.equal(ctx.ordinary().status, 'published')
    assert.equal(ctx.ordinary().status, 'published')
    assert.equal(rollbackPaperImportPublication({
      paperAssetsDir: ctx.root, db: ctx.bank, paperId: importPaperId, versionName: 'v1',
    }).status, 'rolled_back')
    const id = '00000000-0000-0000-0000-000000000711'
    writeFileSync(ctx.importMarker, JSON.stringify({
      schemaVersion: 'paper-import-latest-swap-v1', phase: 'latest_prepared', operation: 'rollback', targetVersion: 'v1',
      tempLatest: `.latest-tmp-${id}`, previousLatest: oldName ? `.latest-prev-${id}` : `.rollback-backups/${id}`, hadLatest: true,
    }))
    const latest = snapshotTree(ctx.latest)
    const recover = () => recoverInterruptedPaperImportPublish({ db: ctx.bank, paperAssetsDir: ctx.root, paperId: importPaperId })
    if (oldName) assert.equal(recover().finalized, true)
    else assert.throws(recover, error => error.code === 'ROLLBACK_EVIDENCE_AMBIGUOUS' && !(error.cause instanceof ReferenceError))
    assert.equal(existsSync(ctx.importMarker), !oldName)
    assert.equal(ctx.currentVersion(), 'v1')
    assert.deepEqual(snapshotTree(ctx.latest), latest)
  })

  round9('A-immediate-legacy', ctx => {
    assert.equal(ctx.ordinary().status, 'published')
    assert.equal(ctx.ordinary().status, 'published')
    const versionDir = path.join(ctx.paperDir, 'versions', 'v1')
    const before = snapshotTree(ctx.latest)
    swapPaperImportLatest({ paperAssetsDir: ctx.root, paperId: importPaperId, versionDir, operation: 'rollback' })
    assert.equal(JSON.parse(readFileSync(path.join(ctx.latest, 'paper-asset.json'))).paper.assetVersion, 1)
    const root = path.join(ctx.paperDir, '.rollback-backups')
    const backups = readdirSync(root)
    assert.equal(backups.length, 1)
    assert.deepEqual(snapshotTree(path.join(root, backups[0])), before)
    assert.equal(existsSync(ctx.importMarker), false)
  })

  assert.ok(tested, 'unknown round 9 boundary')
}

function verifyRound8Boundaries() {
  const interruptCanonicalSwap = (canonical, latest) => interceptRecoveryFs({
    renameSync(original, from, to) {
      original(from, to)
      if (to === latest && path.basename(from).startsWith('.latest-staging-')) {
        throw Object.assign(new Error('round8 interruption of installed latest'), { preserveRecoveryState: true })
      }
    },
  }, () => assert.throws(() => canonical(2), /round8 interruption/))
  const check = (name, action) => {
    if (process.env.EQB_ROUND8_BOUNDARY && process.env.EQB_ROUND8_BOUNDARY !== name) return
    action()
    console.log('ROUND8_PASS', name)
  }

  check('canonical-import', () => {
    for (const malformed of [false, true]) withRecoveryFixture(`canonical-import-${malformed}`, ctx => {
      assert.equal(ctx.canonical(3).status, 'published')
      assert.equal(ctx.reference(ctx.latest).sourceAssetVersion, 3)
      const optionalHead = path.join(ctx.latest, 'paper-asset.json')
      assert.equal(existsSync(optionalHead), false)
      if (malformed) {
        const archive = path.join(ctx.paperDir, 'versions', ctx.reference(ctx.latest).versionName)
        writeFileSync(path.join(archive, 'canonical', 'source-asset.bin'), readFileSync(path.join(archive, 'paper-asset.json')))
        rmSync(path.join(archive, 'paper-asset.json'))
        writeFileSync(optionalHead, '{old compat omitted')
        assert.equal(reconcileGroupOwnership(ctx.bank, ctx.root, { rebuild: true }).ready, true)
      }
      const outcome = ctx.ordinary()
      assert.equal(outcome.status, 'published')
      assert.equal(ctx.reference(ctx.latest).sourceAssetVersion, outcome.publish.assetVersion)
      assert.equal(ctx.currentVersion(), outcome.publish.versionName)
      assert.equal(existsSync(ctx.importMarker), false)
    })
  })

  check('digest-history', () => {
    for (const committed of [false, true]) withRecoveryFixture(`digest-history-${committed}`, ctx => {
      assert.equal(ctx.canonical(1).status, 'published')
      const oldLatest = snapshotTree(ctx.latest)
      if (committed) assert.throws(() => ctx.canonical(2, 'after-commit'), { code: 'CANONICAL_PUBLICATION_FORCED_FAILURE' })
      else interruptCanonicalSwap(ctx.canonical, ctx.latest)
      const modern = JSON.parse(readFileSync(ctx.canonicalMarker))
      const historical = Object.fromEntries(['schemaVersion', 'target', 'previousDigest', 'previousLatest']
        .map(key => [key, modern[key]]))
      writeFileSync(ctx.canonicalMarker, JSON.stringify(historical))
      if (committed) {
        const makeAmbiguous = () => ctx.bank.prepare(`INSERT INTO canonical_paper_publications
          (paper_id, version_name, source_asset_version, publication_digest, is_current) VALUES (?, 'v99', 99, ?, 0)`)
          .run(importPaperId, historical.previousDigest)
        makeAmbiguous()
        const sql = snapshotDatabase(ctx.bank)
        const disk = snapshotTree(ctx.paperDir)
        assert.throws(ctx.recoverCanonical, ctx.recoverConflict)
        assert.deepEqual(snapshotDatabase(ctx.bank), sql)
        assert.deepEqual(snapshotTree(ctx.paperDir), disk)
        ctx.bank.prepare("DELETE FROM canonical_paper_publications WHERE version_name = 'v99'").run()
        // An explicit null previous cannot consume the v1 backup by falling
        // back to a matching historical row.
        writeFileSync(ctx.canonicalMarker, JSON.stringify({ ...historical, previous: null, previousDigest: null, hadLatest: false }))
        assert.throws(ctx.recoverCanonical, ctx.recoverConflict)
        assert.ok(existsSync(modern.previousLatest))
        writeFileSync(ctx.canonicalMarker, JSON.stringify(historical))
      }
      const hs = measureEvidenceIo(file => typeof file === 'string' &&
        (file === modern.previousLatest || file.startsWith(modern.previousLatest + path.sep)), ctx.recoverCanonical)
      assert.equal(hs.outcome.status, committed ? 'post_commit_recovered' : 'pre_commit_rolled_back')
      console.log('ROUND8_HISTORICAL_COST', JSON.stringify({ committed, ...hs.stats }))
      if (committed) assert.equal(ctx.reference(ctx.latest).sourceAssetVersion, 2)
      else assert.deepEqual(snapshotTree(ctx.latest), oldLatest)
      assert.equal(existsSync(modern.previousLatest), false)
      assert.equal(existsSync(ctx.canonicalMarker), false)
    })
  })

  check('committed-target', () => {
    for (const kind of ['import', 'canonical']) withRecoveryFixture(`committed-latest-${kind}`, ctx => {
      const publish = kind === 'canonical' ? () => ctx.canonical(2) : () => ctx.ordinary()
      const marker = kind === 'canonical' ? ctx.canonicalMarker : ctx.importMarker
      assert.equal((kind === 'canonical' ? ctx.canonical(1) : ctx.ordinary()).status, 'published')
      const oldLatest = snapshotTree(ctx.latest)
      const held = path.join(ctx.paperDir, 'fixture-committed-target')
      const exec = DatabaseSync.prototype.exec
      let journal
      DatabaseSync.prototype.exec = function (sql) {
        const outcome = exec.call(this, sql)
        if (sql === 'COMMIT' && existsSync(marker)) {
          journal = JSON.parse(readFileSync(marker))
          fs.renameSync(ctx.latest, held)
        }
        return outcome
      }
      try { assert.throws(publish, /Publication recovery directory|Ambiguous interrupted latest swap/) }
      finally { DatabaseSync.prototype.exec = exec }
      assert.ok(journal)
      const backup = path.resolve(ctx.paperDir, journal.previousLatest)
      assert.equal(ctx.currentVersion(), 'v2')
      assert.equal(existsSync(ctx.latest), false)
      assert.equal(ctx.reference(held).sourceAssetVersion, 2)
      assert.deepEqual(snapshotTree(backup), oldLatest)
      assert.ok(existsSync(marker))
      if (kind === 'canonical') assert.equal(ctx.recoverCanonical().status, 'post_commit_recovered')
      else {
        fs.renameSync(held, ctx.latest)
        assert.equal(ctx.recoverImport().finalized, true)
      }
      assert.equal(ctx.reference(ctx.latest).sourceAssetVersion, 2)
      assert.equal(existsSync(marker), false)
      assert.equal(existsSync(backup), false)
    })
    for (const kind of ['import', 'canonical']) for (const timing of ['before-backup', 'after-backup']) {
      withRecoveryFixture(`target-${kind}-${timing}`, ctx => {
        const marker = kind === 'canonical' ? ctx.canonicalMarker : ctx.importMarker
        const publish = kind === 'canonical' ? () => ctx.canonical(2) : () => ctx.ordinary()
        assert.equal((kind === 'canonical' ? ctx.canonical(1) : ctx.ordinary()).status, 'published')
        const exec = DatabaseSync.prototype.exec
        let committed = false, hit = false, backup
        const relocate = () => {
          hit = true
          fs.renameSync(ctx.latest, path.join(ctx.paperDir, 'fixture-held-target'))
        }
        DatabaseSync.prototype.exec = function (sql) {
          const result = exec.call(this, sql)
          if (sql === 'COMMIT' && existsSync(marker)) {
            backup = path.resolve(ctx.paperDir, JSON.parse(readFileSync(marker)).previousLatest)
            committed = true
          }
          return result
        }
        try {
          interceptRecoveryFs({
            lstatSync(original, file, ...options) {
              if (committed && !hit && timing === 'before-backup' && file === path.join(backup, ctx.refName)) relocate()
              return original(file, ...options)
            },
            rmSync(original, file, ...options) {
              original(file, ...options)
              if (committed && !hit && timing === 'after-backup' && file === backup) relocate()
            },
          }, () => assert.throws(publish, /Publication recovery directory|Ambiguous interrupted latest swap/))
        } finally { DatabaseSync.prototype.exec = exec }
        assert.equal(hit, true)
        assert.equal(ctx.currentVersion(), 'v2')
        assert.equal(existsSync(backup), timing === 'before-backup', `${kind} ${timing}`)
        assert.equal(existsSync(marker), true)
      })
    }
  })

  check('normal-close-cost', () => {
    for (const kind of ['import', 'canonical']) withRecoveryFixture(`measured-close-${kind}`, ctx => {
      const publish = kind === 'canonical' ? () => ctx.canonical(2) : () => ctx.ordinary()
      assert.equal((kind === 'canonical' ? ctx.canonical(1) : ctx.ordinary()).status, 'published')
      const exec = DatabaseSync.prototype.exec
      let committed = false, measured
      DatabaseSync.prototype.exec = function (sql) {
        const result = exec.call(this, sql)
        if (sql === 'COMMIT') committed = true
        return result
      }
      try {
        measured = measureEvidenceIo(file => typeof file === 'string'
          && ((committed && (file === ctx.latest || file.startsWith(ctx.latest + path.sep)))
            || file.startsWith(path.join(ctx.paperDir, '.staging-'))), publish)
      } finally { DatabaseSync.prototype.exec = exec }
      assert.equal(measured.outcome.status, 'published')
      assert.equal(ctx.currentVersion(), 'v2')
      console.log('ROUND8_CLOSE_COST', JSON.stringify({ kind, ...measured.stats }))
    })
  })

  check('prepared-topology', () => {
    withRecoveryFixture('committed-false-had-latest', ctx => {
      assert.equal(ctx.ordinary().status, 'published')
      const aside = path.join(ctx.paperDir, 'original-aside')
      fs.renameSync(ctx.latest, aside)
      assert.throws(() => ctx.ordinary({ failurePoint: 'after-commit' }), { code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE' })
      const journal = JSON.parse(readFileSync(ctx.importMarker))
      assert.equal(journal.hadLatest, false)
      assert.equal(journal.previous, null)
      fs.renameSync(aside, path.join(ctx.paperDir, journal.previousLatest))
      const disk = snapshotTree(ctx.paperDir)
      const sql = snapshotDatabase(ctx.bank)
      assert.throws(ctx.recoverImport, /Ambiguous interrupted latest swap/)
      assert.deepEqual(snapshotTree(ctx.paperDir), disk)
      assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    })
    for (const action of ['missing-backup', 'old-before-swap', 'new-only-moved', 'new-installed']) {
      withRecoveryFixture(`old-missing-backup-${action}`, ctx => {
        mkdirSync(ctx.latest, { recursive: true })
        const oldAsset = JSON.parse(importFiles.find(file => file.fileName === 'paper-asset.json').buffer)
        oldAsset.paper.assetVersion = 1
        writeFileSync(path.join(ctx.latest, 'paper-asset.json'), JSON.stringify(oldAsset))
        writeFileSync(path.join(ctx.latest, 'original-only'), 'preserve all the previous bytes')
        const oldLatest = snapshotTree(ctx.latest)
        const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
          env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
            dbPath: ctx.bank.location('main'), paperAssetsDir: ctx.root, latestSwap: true,
          }) }, encoding: 'utf8',
        })
        assert.equal(child.status, 86, child.stderr || child.stdout)
        const { previous: _previous, ...oldMarker } = JSON.parse(readFileSync(ctx.importMarker))
        const backup = path.join(ctx.paperDir, oldMarker.previousLatest)
        const prepared = path.join(ctx.paperDir, oldMarker.tempLatest)
        if (action.startsWith('old-') || action === 'missing-backup') writeFileSync(ctx.importMarker, JSON.stringify(oldMarker))
        if (action === 'missing-backup') {
          fs.renameSync(backup, path.join(ctx.paperDir, 'fixture-previous'))
          const disk = snapshotTree(ctx.paperDir)
          const sql = snapshotDatabase(ctx.bank)
          assert.throws(ctx.recoverImport, /Ambiguous interrupted latest swap/)
          assert.deepEqual(snapshotTree(ctx.paperDir), disk)
          assert.deepEqual(snapshotDatabase(ctx.bank), sql)
        } else {
          if (action !== 'new-installed') fs.renameSync(ctx.latest, prepared)
          if (action === 'old-before-swap') fs.renameSync(backup, ctx.latest)
          assert.equal(ctx.recoverImport().recovered, true)
          assert.deepEqual(snapshotTree(ctx.latest), oldLatest)
          assert.equal(existsSync(ctx.importMarker), false)
        }
      })
    }
  })

  check('manifest-window', () => withRecoveryFixture('manifest-window', ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    interruptCanonicalSwap(ctx.canonical, ctx.latest)
    const journal = JSON.parse(readFileSync(ctx.canonicalMarker))
    const optional = path.join(journal.previousLatest, 'paper-asset.json')
    let injected, threw, hit = false
    const sql = snapshotDatabase(ctx.bank)
    interceptRecoveryFs({
      openSync(original, file, ...options) {
        const fd = original(file, ...options)
        if (!hit && typeof file === 'string' &&
          file.includes('/versions/v2/canonical/canonical-paper-publication-v')) {
          hit = true
          writeFileSync(optional, '{late optional compat can be stable only when observed')
          injected = snapshotTree(ctx.paperDir)
        }
        return fd
      },
    }, () => {
      try { ctx.recoverCanonical() } catch (error) { threw = error }
    })
    assert.ok(injected)
    assert.equal(threw?.code, ctx.recoverConflict.code)
    assert.deepEqual(snapshotTree(ctx.paperDir), injected)
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    // Revert only the fixture's injection. Stable ignored_invalid with
    // matching ownership is covered by the selector-retirement fixture.
    rmSync(optional)
    assert.equal(ctx.recoverCanonical().status, 'pre_commit_rolled_back')
  }))

  check('stage-ownership', () => withRecoveryFixture('canonical-stage-ownership', ctx => {
    assert.equal(ctx.canonical(1).status, 'published')
    const disk = snapshotTree(ctx.paperDir)
    const sql = snapshotDatabase(ctx.bank)
    assert.throws(() => ctx.canonical(2, 'before-version-rename'), { code: 'CANONICAL_PUBLICATION_FORCED_FAILURE' })
    assert.deepEqual(snapshotTree(ctx.paperDir), disk)
    interceptRecoveryFs({
      writeFileSync(original, file, ...args) {
        if (typeof file === 'string' && file.includes('/.staging-') && file.endsWith('/paper-asset.json')) {
          throw Object.assign(new Error('partial stage write'), { code: 'EIO' })
        }
        return original(file, ...args)
      },
    }, () => assert.throws(() => ctx.canonical(2), /partial stage write/))
    assert.deepEqual(snapshotTree(ctx.paperDir), disk)
    const aside = ctx.canonicalMarker + '.old'
    let stage
    interceptRecoveryFs({
      renameSync(original, from, to) {
        if (path.basename(from).startsWith('.staging-') && to.endsWith('/versions/v2')) {
          stage = from
          const bytes = readFileSync(ctx.canonicalMarker)
          original(ctx.canonicalMarker, aside)
          writeFileSync(ctx.canonicalMarker, bytes)
          throw Object.assign(new Error('stage install EIO'), { code: 'EIO' })
        }
        return original(from, to)
      },
    }, () => assert.throws(() => ctx.canonical(2), ctx.recoverConflict))
    assert.ok(stage && existsSync(stage))
    assert.equal(JSON.parse(readFileSync(ctx.canonicalMarker)).stageDir, stage)
    assert.equal(JSON.parse(readFileSync(aside)).stageDir, stage)
    assert.deepEqual(snapshotDatabase(ctx.bank), sql)
    assert.equal(ctx.reference(ctx.latest).sourceAssetVersion, 1)
  }))
}

function verifyPreparedPredecessor() {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-prepared-predecessor-'))
  const root = path.join(dir, 'paper-assets')
  const bank = new DatabaseSync(path.join(dir, 'bank.sqlite'))
  const paperDir = path.join(root, importPaperId)
  const marker = path.join(paperDir, '.latest-swap.json')
  const latest = path.join(paperDir, 'latest')
  const publish = opts => publishImport(importFiles, { db: bank, paperAssetsDir: root, ...opts })
  const recover = () => recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId: importPaperId })
  const ambiguous = /Ambiguous interrupted latest swap/
  const asset = name => path.join(name, 'paper-asset.json')
  const ref = name => path.join(name, 'canonical-paper-publication-ref-v1.json')
  const set = (file, update) => writeFileSync(file, JSON.stringify(update(JSON.parse(readFileSync(file)))))
  const failedWithoutChanges = () => {
    const sql = snapshotDatabase(bank)
    const disk = snapshotTree(paperDir)
    assert.throws(recover, ambiguous)
    assert.deepEqual(snapshotTree(paperDir), disk)
    assert.deepEqual(snapshotDatabase(bank), sql)
  }
  try {
    mkdirSync(root)
    bank.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
    migrateGroupOwnershipFixture(bank, root)
    assert.equal(publish().status, 'published')
    const first = snapshotTree(latest)
    // Stop the genuine swap after filesystem install but before SQL commit.
    // The child uses the same production publisher.
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
        dbPath: bank.location('main'), paperAssetsDir: root, latestSwap: true,
      }) }, encoding: 'utf8',
    })
    assert.equal(child.status, 86, child.stderr || child.stdout)
    let journal = readLatestSwapJournal(root, importPaperId)
    assert.equal(journal.previous.versionName, 'v1')
    const backup = path.join(paperDir, journal.previousLatest)
    const goodAsset = readFileSync(asset(backup))
    const goodRef = readFileSync(ref(backup))
    set(asset(backup), value => ({ ...value, paper: { ...value.paper, paperId: 'paper-other' } }))
    failedWithoutChanges()
    writeFileSync(asset(backup), goodAsset)
    set(asset(backup), value => ({ ...value, paper: { ...value.paper, assetVersion: 9 } }))
    failedWithoutChanges()
    writeFileSync(asset(backup), goodAsset)
    rmSync(ref(backup))
    failedWithoutChanges()
    writeFileSync(ref(backup), goodRef)
    set(ref(backup), value => ({ ...value, publicationDigest: 'sha256:' + '0'.repeat(64) }))
    failedWithoutChanges()
    writeFileSync(ref(backup), goodRef)
    assert.equal(recover().recovered, true)
    assert.deepEqual(snapshotTree(latest), first)

    const leaveCommitted = () => {
      assert.throws(() => publish({ failurePoint: 'after-commit' }), { code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE' })
      return readLatestSwapJournal(root, importPaperId)
    }
    journal = leaveCommitted()
    const currentBackup = path.join(paperDir, journal.previousLatest)
    const old = readFileSync(ref(currentBackup))
    set(ref(currentBackup), value => ({ ...value, paperId: 'paper-other' }))
    failedWithoutChanges()
    writeFileSync(ref(currentBackup), old)
    const { previous: _firstPrevious, ...historical } = journal
    writeFileSync(marker, JSON.stringify(historical))
    const measured = measureEvidenceIo(file => typeof file === 'string'
      && (file === currentBackup || file.startsWith(currentBackup + path.sep)), recover)
    assert.equal(measured.outcome.finalized, true)
    assert.equal(measured.stats.files, 2)
    assert.ok(measured.stats.bytes > 0)
    console.log('PREPARED_RECOVERY_COST', JSON.stringify(measured.stats))
    journal = leaveCommitted()
    assert.equal(journal.previous.versionName, 'v2')
    const { previous: _previous, ...ambiguousHistorical } = journal
    writeFileSync(marker, JSON.stringify(ambiguousHistorical))
    failedWithoutChanges()
    writeFileSync(marker, JSON.stringify(journal))
    assert.equal(recover().finalized, true)
    console.log('PASS ordinary prepared recovery verifies predecessor before file actions, including historical and committed forms')
  } finally { bank.close(); rmSync(dir, { recursive: true, force: true }) }
}

function verifyImportLegacyPredecessor() {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-import-legacy-predecessor-'))
  const root = path.join(dir, 'assets')
  const paperDir = path.join(root, importPaperId)
  const latest = path.join(paperDir, 'latest')
  const dbPath = path.join(dir, 'bank.sqlite')
  const bank = new DatabaseSync(dbPath)
  try {
    mkdirSync(latest, { recursive: true })
    const asset = JSON.parse(importFiles.find(file => file.fileName === 'paper-asset.json').buffer)
    asset.paper.assetVersion = 1
    writeFileSync(path.join(latest, 'paper-asset.json'), JSON.stringify(asset))
    const meta = Buffer.from(JSON.stringify({ paperId: importPaperId, sourceFileSha256: 'legacy-binding' }))
    writeFileSync(path.join(latest, 'import-meta.json'), meta)
    bank.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
    bank.prepare(`INSERT INTO paper_asset_versions
      (id, paper_id, asset_version, version_name, version_dir, source_file_sha256, status)
      VALUES ('legacy', ?, 1, 'v1', 'fixture', 'legacy-binding', 'published')`).run(importPaperId)
    migrateGroupOwnershipFixture(bank, root)
    const before = snapshotTree(latest)
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
        dbPath, paperAssetsDir: root, latestSwap: true,
      }) }, encoding: 'utf8',
    })
    assert.equal(child.status, 86, child.stderr || child.stdout)
    const journal = readLatestSwapJournal(root, importPaperId)
    assert.equal(journal.previous.sourceHash, 'legacy-binding')
    const backup = path.join(paperDir, journal.previousLatest)
    writeFileSync(path.join(backup, 'import-meta.json'), JSON.stringify({
      paperId: importPaperId, sourceFileSha256: 'wrong',
    }))
    const disk = snapshotTree(paperDir)
    const sql = snapshotDatabase(bank)
    const recover = () => recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId: importPaperId })
    assert.throws(recover, /Ambiguous interrupted latest swap/)
    assert.deepEqual(snapshotTree(paperDir), disk)
    assert.deepEqual(snapshotDatabase(bank), sql)
    writeFileSync(path.join(backup, 'import-meta.json'), meta)
    assert.equal(recover().recovered, true)
    assert.deepEqual(snapshotTree(latest), before)
    console.log('PASS registered legacy import predecessor requires original source binding')
  } finally { bank.close(); rmSync(dir, { recursive: true, force: true }) }
}

function verifyStagedLatestOwnership() {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-staged-legacy-latest-'))
  const root = path.join(dir, 'paper-assets')
  const filename = path.join(dir, 'bank.sqlite')
  const paperDir = path.join(root, importPaperId)
  const latest = path.join(paperDir, 'latest')
  const marker = path.join(paperDir, '.latest-swap.json')
  const installed = path.join(paperDir, 'versions/v1')
  const bank = new DatabaseSync(filename)
  try {
    mkdirSync(latest, { recursive: true })
    const legacy = JSON.parse(importFiles.find(({ fileName }) => fileName === 'paper-asset.json').buffer)
    legacy.paper.assetVersion = 1
    writeFileSync(path.join(latest, 'paper-asset.json'), JSON.stringify(legacy))
    writeFileSync(path.join(latest, 'legacy-only'), 'existed before the publish')
    bank.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
    migrateGroupOwnershipFixture(bank, root)
    const latestBefore = snapshotTree(latest)
    const sqlBefore = snapshotDatabase(bank)
    for (const entrypoint of ['generic', 'publish preflight']) {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
        env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
          dbPath: filename, paperAssetsDir: root,
        }) }, encoding: 'utf8',
      })
      assert.equal(child.status, 87, child.stderr || child.stdout)
      assert.equal(readLatestSwapJournal(root, importPaperId).targetVersion, 'v1')
      assert.ok(existsSync(installed))
      if (entrypoint === 'generic') {
        const staged = readLatestSwapJournal(root, importPaperId)
        const duplicate = path.join(paperDir, 'versions', staged.tempVersion)
        fs.cpSync(installed, duplicate, { recursive: true })
        const ambiguous = snapshotTree(paperDir)
        assert.throws(() => recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId: importPaperId }),
          /Ambiguous interrupted latest swap/)
        assert.deepEqual(snapshotTree(paperDir), ambiguous)
        assert.deepEqual(snapshotDatabase(bank), sqlBefore)
        rmSync(duplicate, { recursive: true })
        assert.equal(recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId: importPaperId }).recovered, true)
        assert.deepEqual(snapshotTree(latest), latestBefore)
        assert.deepEqual(snapshotDatabase(bank), sqlBefore)
      } else {
        // Abort the new publication after it reaches its own latest swap.
        // The recovery and rolled-back write must preserve the original bank.
        assert.throws(() => publishImport(importFiles, { db: bank, paperAssetsDir: root,
          failurePoint: 'latest-swap' }), /Forced/)
        assert.deepEqual(snapshotTree(latest), latestBefore)
        const omitAttemptLog = entries => entries.filter(({ name }) => name !== 'paper_import_runs')
        assert.deepEqual(omitAttemptLog(snapshotDatabase(bank)), omitAttemptLog(sqlBefore))
      }
      assert.equal(existsSync(marker), false)
      assert.equal(existsSync(installed), false)
    }
    const headerPath = path.join(latest, 'paper-asset.json')
    const headerBytes = readFileSync(headerPath)
    const install = fs.renameSync
    let changedBeforeMove = false
    const beforeChangeSql = snapshotDatabase(bank)
    fs.renameSync = (from, to) => {
      install(from, to)
      if (to === marker && JSON.parse(readFileSync(marker)).phase === 'latest_prepared' && !changedBeforeMove) {
        changedBeforeMove = true
        const inode = fs.lstatSync(headerPath).ino
        writeFileSync(headerPath, Buffer.concat([headerBytes, Buffer.from(' ')]))
        assert.equal(fs.lstatSync(headerPath).ino, inode)
      }
    }
    syncBuiltinESMExports()
    try {
      assert.throws(() => publishImport(importFiles, { db: bank, paperAssetsDir: root }),
        /Ambiguous unregistered original latest/)
    } finally { fs.renameSync = install; syncBuiltinESMExports() }
    assert.ok(changedBeforeMove)
    assert.deepEqual(snapshotDatabase(bank), beforeChangeSql)
    const refusedMarker = readLatestSwapJournal(root, importPaperId)
    assert.equal(existsSync(path.join(paperDir, refusedMarker.previousLatest)), false)
    assert.ok(existsSync(path.join(paperDir, refusedMarker.tempLatest)))
    assert.deepEqual(readFileSync(headerPath), Buffer.concat([headerBytes, Buffer.from(' ')]))
    const evidence = path.join(dir, 'fixture-writer-held')
    mkdirSync(evidence)
    fs.renameSync(marker, path.join(evidence, '.latest-swap.json'))
    fs.renameSync(path.join(paperDir, refusedMarker.tempLatest), path.join(evidence, refusedMarker.tempLatest))
    fs.renameSync(installed, path.join(evidence, 'v1'))
    writeFileSync(headerPath, headerBytes)

    const crash = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
        dbPath: filename, paperAssetsDir: root, latestSwap: true,
      }) }, encoding: 'utf8',
    })
    assert.equal(crash.status, 86, crash.stderr || crash.stdout)
    const preparedMarker = readFileSync(marker)
    const journal = JSON.parse(preparedMarker)
    assert.equal(journal.previous.kind, 'unregistered-original')
    assert.equal(journal.previous.assetVersion, 1)
    const backup = path.join(paperDir, journal.previousLatest)
    const noMutation = () => {
      const before = snapshotTree(paperDir)
      const sql = snapshotDatabase(bank)
      assert.throws(() => recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId: importPaperId }),
        /Ambiguous|Publication evidence changed/)
      assert.deepEqual(snapshotTree(paperDir), before)
      assert.deepEqual(snapshotDatabase(bank), sql)
    }
    const { previous: _previous, ...historical } = journal
    writeFileSync(marker, JSON.stringify(historical))
    noMutation()
    writeFileSync(marker, preparedMarker)
    const backupMeta = path.join(backup, 'import-meta.json')
    const backupRef = path.join(backup, 'canonical-paper-publication-ref-v1.json')
    for (const name of [backupRef, backupMeta]) {
      writeFileSync(name, '{}')
      noMutation()
      rmSync(name)
    }
    const held = path.join(paperDir, 'original-held')
    fs.renameSync(backup, held)
    fs.cpSync(held, backup, { recursive: true })
    noMutation()
    rmSync(backup, { recursive: true })
    fs.renameSync(held, backup)
    // A different recovery might already have restored the authoritative
    // original and removed prepared. Its v1 must survive resumed cleanup.
    fs.renameSync(latest, held)
    fs.renameSync(backup, latest)
    assert.equal(recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId: importPaperId }).recovered, true)
    assert.deepEqual(snapshotTree(latest), latestBefore)
    assert.equal(existsSync(installed), false)
    assert.equal(existsSync(marker), false)
    rmSync(held, { recursive: true })
    // The same installed marker still protects an original whose inode is
    // unchanged and whose header content was edited.
    const originalHeader = path.join(latest, 'paper-asset.json')
    const rename = fs.renameSync
    let movedOriginal = false, writerIo
    fs.renameSync = (from, to) => {
      rename(from, to)
      if (from === latest) movedOriginal = true
    }
    syncBuiltinESMExports()
    try {
      writerIo = measureEvidenceIo(file => file === originalHeader && !movedOriginal, () => {
        assert.throws(() => publishImport(importFiles, { db: bank, paperAssetsDir: root,
          failurePoint: 'after-commit' }), { code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE' })
      })
    } finally { fs.renameSync = rename; syncBuiltinESMExports() }
    assert.equal(writerIo.stats.files, 1)
    console.log('UNREGISTERED_ORIGINAL_WRITER_COST', JSON.stringify(writerIo.stats))
    const committed = readLatestSwapJournal(root, importPaperId)
    const originalBackup = path.join(paperDir, committed.previousLatest)
    assert.deepEqual(snapshotTree(originalBackup), latestBefore)
    assert.equal(recoverInterruptedPaperImportPublish({ db: bank, paperAssetsDir: root, paperId: importPaperId }).finalized, true)
    assert.equal(existsSync(originalBackup), false)
    assert.equal(existsSync(marker), false)
    console.log('PASS exit 87 preserves a pre-existing latest with the same version number, including publish preflight')
  } finally { bank.close(); rmSync(dir, { recursive: true, force: true }) }
}

function verifyRollbackCoordinator() {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-rollback-main-writer-'))
  const root = path.join(dir, 'paper-assets')
  const filename = path.join(dir, 'bank.sqlite')
  const lockVariable = 'EQB_REVIEW_COMPATIBILITY_TEST_LOCK_ROOT'
  const previousLockRoot = process.env[lockVariable]
  process.env[lockVariable] = path.join(dir, 'locks')
  const configuration = {
    QUESTION_BANK_DB: filename,
    QUESTION_BANK_IMPORT_OPS_DB: path.join(dir, 'review.sqlite'),
    QUESTION_BANK_PAPER_ASSET_ROOT: root,
  }
  const originalEnv = Object.fromEntries(Object.keys(configuration).map(key => [key, process.env[key]]))
  Object.assign(process.env, configuration)
  new DatabaseSync(configuration.QUESTION_BANK_IMPORT_OPS_DB).close()
  const config = promotionBootstrap()
  const bank = new DatabaseSync(filename)
  try {
    mkdirSync(root)
    bank.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
    bank.exec('PRAGMA journal_mode=WAL')
    migrateGroupOwnershipFixture(bank, root)
    const publish = () => publishImport(importFiles, { db: bank, paperAssetsDir: root })
    const heldLeader = acquireReviewCompatibilityLeader()
    assert.ok(heldLeader)
    const lockRoot = process.env[lockVariable]
    const fsOpen = fs.openSync
    const fsStat = fs.lstatSync
    let ordinaryHostProbes = 0
    const probeHost = (delegate, file, args) => {
      if (typeof file === 'string' && (file === lockRoot || file.startsWith(lockRoot + path.sep))) ordinaryHostProbes++
      return delegate(file, ...args)
    }
    fs.openSync = (file, ...args) => probeHost(fsOpen, file, args)
    fs.lstatSync = (file, ...args) => probeHost(fsStat, file, args)
    syncBuiltinESMExports()
    try {
      assert.equal(publish().status, 'published')
      assert.equal(publish().status, 'published')
      assert.equal(ordinaryHostProbes, 0)
    } finally {
      Object.assign(fs, { openSync: fsOpen, lstatSync: fsStat })
      syncBuiltinESMExports()
      heldLeader.release()
    }
    const paperDir = path.join(root, importPaperId)
    const latest = path.join(paperDir, 'latest')
    const current = snapshotTree(latest)
    const operationId = randomUUID()
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
        dbPath: filename, paperAssetsDir: root, rollback: true, operationId, reviewDbPath: config.reviewDbPath,
      }) }, encoding: 'utf8',
    })
    assert.equal(child.status, 88, child.stderr || child.stdout)
    const slot = inspectPromotionReservation()
    assert.equal(slot.token, operationId)
    const service = createPaperRollbackService(config, { canStart: () => true, afterPublish() {} })
    const claimed = acquireReviewCompatibilityLeader({ promotionToken: slot.token })
    assert.ok(claimed)
    try {
      assert.throws(() => bindRollbackReservation({ ...claimed.lease }, config, slot), /real leader lease/)
      assert.throws(() => bindRollbackReservation(claimed.lease, { ...config }, slot), /trusted service configuration/)
    } finally { claimed.release() }
    const crashed = snapshotTree(paperDir)
    assert.equal(service.rollbackStatus(importPaperId, operationId).status, 'unknown')
    assert.deepEqual(snapshotTree(paperDir), crashed)
    const mismatched = { ...slot, rollback: { ...slot.rollback, targetVersion: 'v3' } }
    assert.equal(service.reconcileRollback(mismatched).blocked, 'SLOT_CHANGED')
    bank.exec('BEGIN IMMEDIATE')
    assert.deepEqual(service.reconcileRollback(slot), { pending: [operationId] })
    assert.deepEqual(snapshotTree(paperDir), crashed)
    assert.equal(bank.isTransaction, true)
    assert.equal(inspectPromotionReservation().token, slot.token)
    bank.exec('ROLLBACK')

    // Replace evidence after recovery takes the SQLite lock but before the
    // slot and rollback files are checked again.
    function whenWriterStarts(change, action, afterRollback = () => {}) {
      const exec = DatabaseSync.prototype.exec
      let changed = false
      DatabaseSync.prototype.exec = function (sql) {
        const result = exec.call(this, sql)
        if (sql === 'BEGIN IMMEDIATE') {
          changed = true
          change()
        }
        if (sql === 'ROLLBACK') afterRollback()
        return result
      }
      try {
        const result = action()
        assert.equal(changed, true)
        return result
      } finally { DatabaseSync.prototype.exec = exec }
    }
    const slotPath = path.join(process.env[lockVariable], 'promotion', 'reservation.json')
    const originalSlot = readFileSync(slotPath)
    assert.equal(whenWriterStarts(() => {
      writeFileSync(slotPath, JSON.stringify({ ...JSON.parse(originalSlot), releaseIdentity: 'different' }))
    }, () => service.reconcileRollback(slot)).blocked, 'SLOT_CHANGED')
    assert.deepEqual(snapshotTree(paperDir), crashed)
    writeFileSync(slotPath, originalSlot)

    const journalPath = path.join(paperDir, '.latest-swap.json')
    const journalBytes = readFileSync(journalPath)
    const journal = JSON.parse(journalBytes)
    const alternateBackup = `.rollback-backups/${randomUUID()}`
    fs.cpSync(path.join(paperDir, journal.previousLatest), path.join(paperDir, alternateBackup), { recursive: true })
    const changedJournal = JSON.stringify({ ...journal, previousLatest: alternateBackup })
    assert.equal(whenWriterStarts(() => writeFileSync(journalPath, changedJournal),
      () => service.reconcileRollback(slot)).blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
    assert.equal(readFileSync(journalPath, 'utf8'), changedJournal)
    assert.ok(existsSync(path.join(paperDir, alternateBackup)))
    assert.equal(inspectPromotionReservation().token, slot.token)
    writeFileSync(journalPath, journalBytes)
    rmSync(path.join(paperDir, alternateBackup), { recursive: true })
    assert.deepEqual(snapshotTree(paperDir), crashed)
    const incoming = path.join(paperDir, journal.previousLatest)
    const answers = path.join(incoming, 'answer-key.json')
    const answerBytes = readFileSync(answers)
    function assertRetained(result) {
      assert.equal(result.blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
      assert.equal(inspectPromotionReservation().token, slot.token)
      assert.equal(getCurrentCanonicalPublicationVersion(bank, importPaperId), 2)
      assert.deepEqual(readFileSync(journalPath), journalBytes)
      assert.ok(existsSync(path.join(latest, 'paper-asset.json')))
      assert.ok(existsSync(incoming))
    }
    const orphanMarker = path.join(paperDir, 'fixture-original-marker')
    const originalMarkerInode = fs.lstatSync(journalPath).ino
    const temporarilyLatest = path.join(paperDir, 'fixture-awaiting-restoration')
    fs.renameSync(latest, temporarilyLatest)
    fs.renameSync(incoming, latest)
    const restoredBefore = snapshotTree(latest)
    const sqlBeforeMissingMarker = snapshotDatabase(bank)
    const missingMarker = whenWriterStarts(() => fs.renameSync(journalPath, orphanMarker),
      () => service.reconcileRollback(slot))
    assert.equal(missingMarker.blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
    assert.equal(inspectPromotionReservation().token, slot.token)
    assert.equal(existsSync(path.join(path.dirname(slotPath), 'rollback-result.json')), false)
    assert.deepEqual(snapshotTree(latest), restoredBefore)
    assert.deepEqual(snapshotDatabase(bank), sqlBeforeMissingMarker)
    fs.renameSync(orphanMarker, journalPath)
    fs.renameSync(latest, incoming)
    fs.renameSync(temporarilyLatest, latest)
    const sameBytes = whenWriterStarts(() => {
      fs.renameSync(journalPath, orphanMarker)
      writeFileSync(journalPath, journalBytes)
      assert.notEqual(fs.lstatSync(journalPath).ino, originalMarkerInode)
    }, () => service.reconcileRollback(slot))
    assertRetained(sameBytes)
    assert.deepEqual(snapshotTree(incoming), crashed.filter(entry =>
      entry.path.startsWith(journal.previousLatest + '/')
      && entry.path !== journal.previousLatest + '/').map(entry => ({
        ...entry, path: entry.path.slice(journal.previousLatest.length + 1),
      })))
    fs.renameSync(orphanMarker, journalPath)

    const heldTarget = path.join(paperDir, 'fixture-held-target')
    fs.renameSync(latest, heldTarget)
    fs.renameSync(incoming, latest)
    rmSync(journalPath)
    fs.symlinkSync('missing-journal-target', journalPath)
    assert.equal(service.reconcileRollback(slot).blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
    assert.equal(inspectPromotionReservation().token, slot.token)
    assert.deepEqual(snapshotTree(latest), current)
    assert.ok(fs.lstatSync(journalPath).isSymbolicLink())
    rmSync(journalPath)
    writeFileSync(journalPath, journalBytes)
    fs.renameSync(latest, incoming)
    fs.renameSync(heldTarget, latest)

    const held = path.join(paperDir, 'fixture-held-original')
    assertRetained(whenWriterStarts(() => {
      fs.renameSync(incoming, held)
      fs.cpSync(held, incoming, { recursive: true })
      rmSync(answers)
    }, () => service.reconcileRollback(slot)))
    assert.equal(existsSync(answers), false)
    assertRetained(service.reconcileRollback(slot))
    const recovery = overrides => recoverInterruptedPaperImportPublish({
      db: bank, paperAssetsDir: root, paperId: importPaperId, ...overrides,
    })
    const retryRollback = versionName => rollbackPaperImportPublication({
      db: bank, paperAssetsDir: root, paperId: importPaperId, versionName,
    })
    const refusedTree = snapshotTree(paperDir)
    const refusedSql = snapshotDatabase(bank)
    const retainedSlot = inspectPromotionReservation()
    let called = false
    const callback = () => { called = true; return () => {} }
    for (const reject of [
      () => assert.throws(() => recovery(), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' }),
      () => assert.throws(() => recovery({ beforeRecovery: callback, rollbackAuthority: { ...slot } }), { code: 'SLOT_CHANGED' }),
      () => assert.throws(() => recovery({ beforeRecovery: callback }), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' }),
      () => assert.throws(() => publish(), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' }),
      () => assert.throws(() => retryRollback('v99'), { code: 'CANONICAL_PUBLICATION_ROLLBACK_TARGET_MISSING' }),
      () => assert.throws(() => retryRollback('v1'), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' }),
    ]) {
      reject()
      assert.deepEqual(snapshotTree(paperDir), refusedTree)
      assert.deepEqual(snapshotDatabase(bank), refusedSql)
      assert.deepEqual(inspectPromotionReservation(), retainedSlot)
    }
    assert.equal(called, false)
    rmSync(incoming, { recursive: true })
    fs.renameSync(held, incoming)

    assertRetained(whenWriterStarts(() => {
      fs.renameSync(incoming, held)
      fs.cpSync(held, incoming, { recursive: true })
    }, () => service.reconcileRollback(slot)))
    assert.throws(() => recovery(), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' })
    assert.equal(inspectPromotionReservation().token, slot.token)
    assert.deepEqual(readFileSync(answers), answerBytes)
    rmSync(incoming, { recursive: true })
    fs.renameSync(held, incoming)

    // Measure this separate operation without mutating its persisted tree.
    // R-modern-writeback exercises the same late content injection independently.
    const originals = Object.fromEntries(
      ['openSync', 'readFileSync', 'closeSync', 'lstatSync', 'fstatSync'].map(name => [name, fs[name]]),
    )
    let inLock = false
    const descriptors = new Map()
    const counts = () => ({ bytes: 0, files: 0, lstat: 0, fstat: 0 })
    let read = [counts(), counts()]
    const withinTree = file => typeof file === 'string' && (file === incoming || file.startsWith(incoming + path.sep))
    fs.openSync = (file, ...args) => {
      const fd = originals.openSync(file, ...args)
      if (withinTree(file)) descriptors.set(fd, file)
      return fd
    }
    fs.closeSync = fd => {
      descriptors.delete(fd)
      return originals.closeSync(fd)
    }
    fs.readFileSync = (file, ...args) => {
      const content = originals.readFileSync(file, ...args)
      const observed = descriptors.get(file)
      if (observed) {
        read[+inLock].files++
        read[+inLock].bytes += content.length

      }
      return content
    }
    fs.lstatSync = (file, ...args) => {
      if (withinTree(file)) read[+inLock].lstat++
      return originals.lstatSync(file, ...args)
    }
    fs.fstatSync = (file, ...args) => {
      if (descriptors.has(file)) read[+inLock].fstat++
      return originals.fstatSync(file, ...args)
    }
    syncBuiltinESMExports()
    let lockedAt
    let releasedAt
    let receiptStart, receiptEnd, recoveryLockStarts = 0
    let recovered
    try {
      const started = performance.now()
      recovered = whenWriterStarts(() => {
        inLock = true
        if (++recoveryLockStarts === 1) lockedAt = performance.now()
        else receiptStart = performance.now()
      }, () => service.reconcileRollback(slot), () => {
        if (recoveryLockStarts === 1) releasedAt = performance.now()
        else receiptEnd = performance.now()
      })
      console.log('ROLLBACK_TREE_COST', JSON.stringify({
        observed: read[0], locked: read[1], beforeLockMs: lockedAt - started,
        lockedMs: releasedAt - lockedAt, receiptLockMs: receiptEnd - receiptStart,
      }))
    } finally {
      Object.assign(fs, originals)
      syncBuiltinESMExports()
    }
    assert.equal(recovered.rollback.status, 'not_committed')
    assert.equal(inspectPromotionReservation().state, 'missing')
    assert.equal(getCurrentCanonicalPublicationVersion(bank, importPaperId), 2)
    assert.deepEqual(snapshotTree(latest), current)
    assert.equal(existsSync(path.join(paperDir, '.latest-swap.json')), false)
    function failFirstBackupMove(replace) {
      const rename = fs.renameSync
      let original
      let replacement
      let recorded
      fs.renameSync = (from, to) => {
        if (from === latest && to.startsWith(path.join(paperDir, '.rollback-backups') + path.sep)) {
          original = readFileSync(journalPath)
          recorded = JSON.parse(original)
          if (replace) {
            replacement = JSON.stringify({ ...recorded, targetVersion: 'v2' })
            writeFileSync(journalPath, replacement)
          }
          throw Object.assign(new Error('injected rollback move failure'), { code: 'ENOSPC' })
        }
        return rename(from, to)
      }
      syncBuiltinESMExports()
      try {
        const outcome = service.rollback(importPaperId, randomUUID(), {
          expectedVersion: 'v2', targetVersion: 'v1', confirm: true,
        })
        assert.ok(recorded)
        assert.equal(outcome.reason, 'ENOSPC')
        assert.equal(getCurrentCanonicalPublicationVersion(bank, importPaperId), 2)
        assert.deepEqual(snapshotTree(latest), current)
        return { outcome, original, replacement, recorded }
      } finally {
        fs.renameSync = rename
        syncBuiltinESMExports()
      }
    }
    const lost = failFirstBackupMove(true)
    assert.equal(lost.outcome.reservationRetained, true)
    assert.equal(readFileSync(journalPath, 'utf8'), lost.replacement)
    assert.ok(existsSync(path.join(paperDir, lost.recorded.tempLatest)))
    const pending = inspectPromotionReservation()
    assert.equal(pending.token, lost.outcome.operationId)
    writeFileSync(journalPath, lost.original)
    assert.equal(service.reconcileRollback(pending).rollback.status, 'not_committed')
    assert.equal(existsSync(journalPath), false)

    const lateId = randomUUID()
    const lateChild = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
        dbPath: filename, paperAssetsDir: root, rollback: true, operationId: lateId, reviewDbPath: config.reviewDbPath,
      }) }, encoding: 'utf8',
    })
    assert.equal(lateChild.status, 88, lateChild.stderr || lateChild.stdout)
    const lateSlot = inspectPromotionReservation()
    const lateJournal = readLatestSwapJournal(root, importPaperId)
    const lateBackup = path.join(paperDir, lateJournal.previousLatest)
    const lateSql = snapshotDatabase(bank)
    const late = replaceMarkerDuringOwnership(journalPath, () => !existsSync(lateBackup) && existsSync(latest),
      () => service.reconcileRollback(lateSlot))
    assert.equal(late.outcome.blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
    assert.deepEqual(snapshotTree(latest), current)
    assert.deepEqual(snapshotDatabase(bank), lateSql)
    assert.deepEqual(inspectPromotionReservation(), lateSlot)
    assert.equal(service.reconcileRollback(lateSlot).rollback.status, 'not_committed')
    assert.equal(inspectPromotionReservation().state, 'missing')
    rmSync(late.previous)
    console.log('PASS restored latest survives a same-byte marker exchange during locked ownership verification')

    const known = failFirstBackupMove(false)
    assert.equal(known.outcome.reservationRetained, false)
    assert.equal(existsSync(journalPath), false)
    assert.equal(existsSync(path.join(paperDir, known.recorded.tempLatest)), false)

    const makeRequest = () => ({ expectedVersion: 'v2', targetVersion: 'v1', confirm: true })
    const stateBeforeConflict = snapshotDatabase(bank)
    const filesBeforeConflict = snapshotTree(paperDir)
    const changeGeneration = () => {
      const record = JSON.parse(readFileSync(slotPath))
      record.createdAt = new Date(Date.parse(record.createdAt) + 1000).toISOString()
      writeFileSync(slotPath, JSON.stringify(record))
    }
    const conflictId = randomUUID()
    const slotConflict = whenWriterStarts(changeGeneration, () => service.rollback(importPaperId, conflictId, makeRequest()))
    assert.equal(slotConflict.reason, 'SLOT_CHANGED')
    assert.equal(slotConflict.reservationRetained, true)
    assert.equal(inspectPromotionReservation().token, conflictId)
    assert.equal(existsSync(path.join(path.dirname(slotPath), 'rollback-result.json')), false)
    assert.equal(existsSync(path.join(lockRoot, `.promotion-closed-${conflictId}`)), false)
    assert.deepEqual(snapshotTree(paperDir), filesBeforeConflict)
    assert.deepEqual(snapshotDatabase(bank), stateBeforeConflict)
    fs.renameSync(path.dirname(slotPath), path.join(lockRoot, 'fixture-changed-generation'))

    const injectReceiptBoundary = (timing, inject, action) => {
      const saved = { fsyncSync: fs.fsyncSync, openSync: fs.openSync, renameSync: fs.renameSync }
      let receiptFd, parentFd, installed = false, fired = false
      const slotDir = path.dirname(slotPath)
      const formalReceipt = path.join(slotDir, 'rollback-result.json')
      fs.openSync = (name, ...args) => {
        const fd = saved.openSync(name, ...args)
        if (typeof name === 'string' && name.startsWith(path.join(slotDir, '.rollback-result-'))) receiptFd = fd
        if (name === slotDir && installed) parentFd = fd
        return fd
      }
      fs.fsyncSync = fd => {
        saved.fsyncSync(fd)
        if (!fired && ((timing === 'staged' && fd === receiptFd) || (timing === 'before archive' && fd === parentFd))) {
          fired = true
          inject(slotDir)
        }
      }
      fs.renameSync = (from, to) => {
        saved.renameSync(from, to)
        if (to === formalReceipt) {
          installed = true
          if (timing === 'installed') { fired = true; inject(slotDir) }
        }
      }
      syncBuiltinESMExports()
      try { return action() }
      finally {
        Object.assign(fs, saved)
        syncBuiltinESMExports()
        assert.ok(fired, timing)
      }
    }
    for (const timing of ['staged', 'installed', 'before archive']) {
      const id = randomUUID()
      const failed = () => service.rollback(importPaperId, id, { ...makeRequest(), targetVersion: 'v99' })
      const inject = timing === 'before archive'
        ? slotDir => writeFileSync(path.join(slotDir, 'active.json'), readFileSync(slotPath), { mode: 0o600 })
        : changeGeneration
      if (timing === 'staged') {
        const retained = injectReceiptBoundary(timing, inject, failed)
        assert.equal(retained.reservationRetained, true)
        assert.equal(retained.reason, 'SLOT_CHANGED')
      } else {
        assert.throws(() => injectReceiptBoundary(timing, inject, failed), { code: 'IMPORT_REVIEW_PROMOTION_UNKNOWN' })
      }
      assert.equal(inspectPromotionReservation().token, id)
      assert.equal(existsSync(path.join(path.dirname(slotPath), 'rollback-result.json')), timing !== 'staged')
      assert.equal(existsSync(path.join(lockRoot, `.promotion-closed-${id}`)), false)
      if (timing !== 'staged') {
        const receipt = readFileSync(path.join(path.dirname(slotPath), 'rollback-result.json'))
        const status = service.rollbackStatus(importPaperId, id)
        assert.equal(status.receiptInstalled, true)
        assert.equal(status.reservationRetained, true)
        assert.throws(() => service.reconcileRollback(inspectPromotionReservation()), { code: 'IMPORT_REVIEW_PROMOTION_UNKNOWN' })
        assert.deepEqual(readFileSync(path.join(path.dirname(slotPath), 'rollback-result.json')), receipt)
      }
      assert.deepEqual(snapshotTree(paperDir), filesBeforeConflict)
      assert.deepEqual(snapshotDatabase(bank), stateBeforeConflict)
      assert.equal(readdirSync(path.dirname(slotPath)).some(name => name.startsWith('.rollback-result-')), false)
      fs.renameSync(path.dirname(slotPath), path.join(lockRoot, `fixture-boundary-${timing}`))
    }
    const ordinaryLeader = acquireReviewCompatibilityLeader()
    try {
      const ordinary = reservePromotionSlot(ordinaryLeader.lease, {
        operationId: randomUUID(), dbIdentity: config.reviewDbPath, releaseIdentity: config.releaseIdentity,
      })
      assert.equal(releasePromotionSlot(ordinary.token), true)
    } finally { ordinaryLeader.release() }
    const hostOnly = file => typeof file === 'string' && file.startsWith(lockRoot + path.sep)
    const measured = measureEvidenceIo(hostOnly, () =>
      service.rollback(importPaperId, randomUUID(), { ...makeRequest(), targetVersion: 'v99' }))
    assert.equal(measured.outcome.reservationRetained, false)
    assert.equal(measured.outcome.reason, 'CANONICAL_PUBLICATION_ROLLBACK_TARGET_MISSING')
    console.log('ROLLBACK_RELEASE_COST', JSON.stringify(measured.stats))
    console.log('PASS original and resumed rollback slot generation lifecycle preserves uncertainty')

    injectJournalFailure(journalPath, 'directory fsync', () => rollbackPaperImportPublication({
      db: bank, paperAssetsDir: root, paperId: importPaperId, expectedVersion: 'v2', versionName: 'v1',
    }))
    const installed = readLatestSwapJournal(root, importPaperId)
    assert.equal(installed.operation, 'rollback')
    assert.ok(existsSync(path.join(paperDir, installed.tempLatest)))
    assert.deepEqual(snapshotTree(latest), current)
    const historicalTree = snapshotTree(paperDir)
    const historicalSql = snapshotDatabase(bank)
    const reserve = leader => reservePromotionSlot(leader.lease, {
      operationId: randomUUID(), dbIdentity: config.reviewDbPath, releaseIdentity: config.releaseIdentity,
      rollback: { paperId: importPaperId, expectedVersion: 'v2', targetVersion: 'v1' },
    })
    const contendInOtherProcess = expected => {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
        env: { ...process.env, EQB_CANONICAL_IMPORT_RESERVATION_CHILD: JSON.stringify({
          operationId: randomUUID(), dbIdentity: config.reviewDbPath, releaseIdentity: config.releaseIdentity,
          rollback: { paperId: importPaperId, expectedVersion: 'v2', targetVersion: 'v1' },
        }) }, encoding: 'utf8',
      })
      assert.equal(child.status, expected, child.stderr || child.stdout)
    }
    assert.throws(() => whenWriterStarts(() => {}, () => recovery(), () => {
      assert.equal(bank.isTransaction, false, 'first bank lock must exit before taking the host gate')
      contendInOtherProcess(0)
    }), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' })
    const raced = inspectPromotionReservation()
    assert.equal(raced.state, 'reserved')
    assert.deepEqual(snapshotTree(paperDir), historicalTree)
    assert.deepEqual(snapshotDatabase(bank), historicalSql)
    assert.equal(inspectPromotionReservation().token, raced.token)
    const slotDir = path.dirname(slotPath)
    assert.equal(releasePromotionSlot(raced.token), false)
    assert.equal(releasePromotionSlot(raced.token, { status: 'not_committed' }), false)
    assert.equal(inspectPromotionReservation().token, raced.token)
    fs.renameSync(slotDir, path.join(lockRoot, 'fixture-raced-slot'))

    const activePath = path.join(slotDir, 'active.json')
    const invalid = [
      () => rmSync(slotPath),
      () => writeFileSync(slotPath, '{'),
      () => writeFileSync(slotPath, JSON.stringify({ ...JSON.parse(originalSlot), state: 'missing' })),
      () => writeFileSync(activePath, 'null', { mode: 0o600 }),
    ]
    for (const corrupt of invalid) {
      mkdirSync(slotDir, { mode: 0o700 })
      writeFileSync(slotPath, originalSlot, { mode: 0o600 })
      corrupt()
      const corruptTree = snapshotTree(slotDir)
      assert.notEqual(inspectPromotionReservation().state, 'missing')
      assert.throws(() => recovery(), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' })
      assert.deepEqual(snapshotTree(paperDir), historicalTree)
      assert.deepEqual(snapshotDatabase(bank), historicalSql)
      assert.deepEqual(snapshotTree(slotDir), corruptTree)
      rmSync(slotDir, { recursive: true })
    }

    const wrongReleaseLeader = acquireReviewCompatibilityLeader()
    let wrongRelease
    try {
      wrongRelease = reservePromotionSlot(wrongReleaseLeader.lease, {
        ...lateSlot, operationId: randomUUID(), releaseIdentity: 'another release',
      })
    } finally { wrongReleaseLeader.release() }
    assert.equal(service.reconcileRollback(wrongRelease).blocked, 'SLOT_CHANGED')
    assert.deepEqual(snapshotTree(paperDir), historicalTree)
    assert.deepEqual(snapshotDatabase(bank), historicalSql)
    assert.equal(releasePromotionSlot(wrongRelease.token), false)
    fs.renameSync(slotDir, path.join(lockRoot, 'fixture-wrong-release'))

    const missingReviewLeader = acquireReviewCompatibilityLeader()
    let missingReview
    try { missingReview = reserve(missingReviewLeader) } finally { missingReviewLeader.release() }
    const movedReview = config.reviewDbPath + '.held'
    fs.renameSync(config.reviewDbPath, movedReview)
    try {
      assert.equal(service.reconcileRollback(missingReview).blocked, 'SLOT_CHANGED')
      assert.throws(() => recovery(), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' })
      assert.deepEqual(snapshotTree(paperDir), historicalTree)
      assert.deepEqual(snapshotDatabase(bank), historicalSql)
      assert.equal(inspectPromotionReservation().token, missingReview.token)
    } finally { fs.renameSync(movedReview, config.reviewDbPath) }
    assert.equal(releasePromotionSlot(missingReview.token), false)
    fs.renameSync(slotDir, path.join(lockRoot, 'fixture-restored-review'))

    let disappearanceLocks = 0
    assert.throws(() => whenWriterStarts(() => {
      if (++disappearanceLocks === 2) fs.renameSync(journalPath, orphanMarker)
    }, () => recovery()), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' })
    assert.equal(disappearanceLocks, 2)
    assert.equal(inspectPromotionReservation().state, 'missing')
    assert.deepEqual(snapshotDatabase(bank), historicalSql)
    fs.renameSync(orphanMarker, journalPath)
    assert.deepEqual(snapshotTree(paperDir), historicalTree)

    let starts = 0
    assert.equal(whenWriterStarts(() => {
      if (++starts === 2) contendInOtherProcess(89)
    }, () => recovery()).recovered, true)
    assert.equal(starts, 2)
    assert.deepEqual(snapshotDatabase(bank), historicalSql)
    console.log('PASS host gate ordering, active slot isolation and damaged reservation evidence through real entrypoints')
    assert.deepEqual(snapshotTree(latest), current)
    assert.equal(existsSync(journalPath), false)
    const committedLeader = acquireReviewCompatibilityLeader()
    assert.ok(committedLeader)
    const committedId = randomUUID()
    let committedSlot
    try {
      committedSlot = reservePromotionSlot(committedLeader.lease, {
        operationId: committedId, dbIdentity: config.reviewDbPath, releaseIdentity: config.releaseIdentity,
        rollback: { paperId: importPaperId, expectedVersion: 'v2', targetVersion: 'v1' },
      })
      assert.ok(committedSlot)
      assert.throws(() => rollbackPaperImportPublication({
        db: bank, paperAssetsDir: root, paperId: importPaperId, expectedVersion: 'v2',
        versionName: 'v1', failurePoint: 'after-commit',
        rollbackAuthority: bindRollbackReservation(committedLeader.lease, config, committedSlot),
      }), { code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE' })
    } finally { committedLeader.release() }
    const committedMarker = readLatestSwapJournal(root, importPaperId)
    const committedBackup = path.join(paperDir, committedMarker.previousLatest)
    const committedLatest = snapshotTree(latest)
    assert.equal(inspectPromotionReservation().token, committedId)
    assert.equal(getCurrentCanonicalPublicationVersion(bank, importPaperId), 1)
    assert.deepEqual(snapshotTree(committedBackup), current)
    const committedSql = snapshotDatabase(bank)
    const committedLate = replaceMarkerDuringOwnership(journalPath, () => true,
      () => service.reconcileRollback(committedSlot))
    assert.equal(committedLate.outcome.blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
    assert.deepEqual(snapshotDatabase(bank), committedSql)
    assert.equal(inspectPromotionReservation().token, committedId)
    assert.deepEqual(snapshotTree(committedBackup), current)
    assert.deepEqual(snapshotTree(latest), committedLatest)
    rmSync(committedLate.previous)
    assert.equal(service.reconcileRollback(committedSlot).rollback.status, 'committed')
    assert.equal(inspectPromotionReservation().state, 'missing')
    assert.equal(existsSync(journalPath), false)
    assert.equal(getCurrentCanonicalPublicationVersion(bank, importPaperId), 1)
    assert.deepEqual(snapshotTree(committedBackup), current)
    assert.deepEqual(snapshotTree(latest), committedLatest)
    assert.equal(service.rollbackStatus(importPaperId, committedId).status, 'committed')
    assert.throws(() => rollbackPaperImportPublication({
      db: bank, paperAssetsDir: root, paperId: importPaperId, versionName: 'v2',
      failurePoint: 'after-commit',
    }), { code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE' })
    const historicalBackup = path.join(paperDir, readLatestSwapJournal(root, importPaperId).previousLatest)
    const historicalAnswer = path.join(historicalBackup, 'answer-key.json')
    const historicalAnswerBytes = readFileSync(historicalAnswer)
    rmSync(historicalAnswer)
    const damagedHistorical = snapshotTree(paperDir)
    const committedHistoricalSql = snapshotDatabase(bank)
    assert.throws(() => recovery(), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' })
    assert.deepEqual(snapshotTree(paperDir), damagedHistorical)
    assert.deepEqual(snapshotDatabase(bank), committedHistoricalSql)
    assert.equal(inspectPromotionReservation().state, 'missing')
    writeFileSync(historicalAnswer, historicalAnswerBytes)
    const reconstructed = snapshotTree(paperDir)
    assert.throws(() => recovery(), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' })
    assert.deepEqual(snapshotTree(paperDir), reconstructed)
    assert.deepEqual(snapshotDatabase(bank), committedHistoricalSql)
    // Exact rollback writer fields from 4e2bed464: no inode or tree baseline.
    const { schemaVersion, phase, operation, targetVersion, tempVersion, tempLatest, previousLatest, hadLatest } =
      readLatestSwapJournal(root, importPaperId)
    writeFileSync(journalPath, JSON.stringify({
      schemaVersion, phase, operation, targetVersion, tempVersion, tempLatest, previousLatest, hadLatest,
    }))
    const historyBefore = snapshotTree(historicalBackup)
    const open = fs.openSync
    const readFile = fs.readFileSync
    const close = fs.closeSync
    const lstat = fs.lstatSync
    const fstat = fs.fstatSync
    const stats = counts()
    const proofFds = new Set()
    const pathsInBackup = file => typeof file === 'string'
      && (file === historicalBackup || file.startsWith(historicalBackup + path.sep))
    let hostReads = 0, hostOpenedAt, hostClosedAt
    const hostLeader = path.join(process.env[lockVariable], 'leader')
    const slotRoot = path.dirname(slotPath)
    const unlink = fs.unlinkSync
    fs.openSync = (file, ...args) => {
      const fd = open(file, ...args)
      if (pathsInBackup(file)) proofFds.add(fd)
      if (typeof file === 'string' && (file === hostLeader || file === slotPath || file === activePath)
        && args[0] !== 'wx') hostReads++
      if (file === hostLeader && args[0] === 'wx' && hostOpenedAt === undefined) hostOpenedAt = performance.now()
      return fd
    }
    fs.unlinkSync = file => {
      if (file === hostLeader) hostClosedAt = performance.now()
      return unlink(file)
    }
    fs.closeSync = fd => { proofFds.delete(fd); return close(fd) }
    fs.readFileSync = (file, ...args) => {
      const result = readFile(file, ...args)
      if (proofFds.has(file)) { stats.files++; stats.bytes += result.length }
      return result
    }
    fs.lstatSync = (file, ...args) => {
      if (pathsInBackup(file)) stats.lstat++
      if (file === slotRoot) hostReads++
      return lstat(file, ...args)
    }
    fs.fstatSync = (file, ...args) => {
      if (proofFds.has(file)) stats.fstat++
      return fstat(file, ...args)
    }
    syncBuiltinESMExports()
    let historicalLockStart, historicalLockEnd
    try {
      let begins = 0
      assert.equal(whenWriterStarts(() => {
        if (++begins === 2) historicalLockStart = performance.now()
      }, () => recovery(), () => {
        if (begins === 2) historicalLockEnd = performance.now()
      }).finalized, true)
      // One traversal in historical recovery. The service also reads a
      // finite predecessor head/ref for the post-rename authorizations.
      assert.equal(stats.files, read[0].files)
      assert.equal(stats.bytes, read[0].bytes)
      assert.equal(read[1].files, read[0].files + 2)
      assert.ok(hostOpenedAt && hostClosedAt > hostOpenedAt)
      console.log('ROLLBACK_HISTORY_COST', JSON.stringify({
        ...stats, hostReads, hostHeldMs: hostClosedAt - hostOpenedAt,
        lockedMs: historicalLockEnd - historicalLockStart,
      }))
      const beforeNoMarker = hostReads
      assert.deepEqual(recovery(), { recovered: false })
      assert.equal(hostReads, beforeNoMarker)
      assert.equal(stats.files, read[0].files)
    } finally {
      Object.assign(fs, { openSync: open, readFileSync: readFile, closeSync: close,
        lstatSync: lstat, fstatSync: fstat, unlinkSync: unlink })
      syncBuiltinESMExports()
    }
    assert.deepEqual(snapshotTree(historicalBackup), historyBefore)
    assert.deepEqual(snapshotDatabase(bank), committedHistoricalSql)
    assert.equal(existsSync(journalPath), false)
    assert.equal(inspectPromotionReservation().state, 'missing')

    const emerged = Buffer.from(JSON.stringify({ operation: 'publish', targetVersion: 'v2' }))
    const injectingService = createPaperRollbackService(config, {
      canStart: () => true,
      afterPublish() { writeFileSync(journalPath, emerged) },
    })
    const absentId = randomUUID()
    assert.throws(() => injectingService.rollback(importPaperId, absentId, makeRequest()),
      { code: 'IMPORT_REVIEW_PROMOTION_UNKNOWN' })
    const absentSlot = inspectPromotionReservation()
    assert.equal(absentSlot.token, absentId)
    assert.deepEqual(readFileSync(journalPath), emerged)
    rmSync(journalPath)
    const confirmedSql = snapshotDatabase(bank)
    assert.equal(injectingService.reconcileRollback(absentSlot).blocked, 'ROLLBACK_EVIDENCE_AMBIGUOUS')
    assert.equal(inspectPromotionReservation().token, absentId)
    assert.deepEqual(readFileSync(journalPath), emerged)
    assert.equal(existsSync(path.join(path.dirname(slotPath), 'rollback-result.json')), false)
    assert.deepEqual(snapshotDatabase(bank), confirmedSql)
    rmSync(journalPath)
    assert.equal(service.reconcileRollback(absentSlot).rollback.status, 'committed')
    assert.equal(inspectPromotionReservation().state, 'missing')
    console.log('PASS genuine initial absence may finalize only if the marker stays absent through receipt installation')
    console.log('PASS committed rollback retains its complete backup and settles the pending slot')
    console.log('PASS real rollback service leaves live writer, slot and files intact, then reconciles with a writable connection')
  } finally {
    bank.close()
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (previousLockRoot === undefined) delete process.env[lockVariable]
    else process.env[lockVariable] = previousLockRoot
    rmSync(dir, { recursive: true, force: true })
  }
}

function changeJournalAtSwapBoundary(marker, version, timing, mutate, action) {
  const open = fs.openSync
  const sync = fs.fsyncSync
  const rename = fs.renameSync
  let found = false
  let original
  let descriptor
  function change() {
    found = true
    original = readFileSync(marker)
    mutate(JSON.parse(original))
  }
  if (timing === 'before read') {
    fs.renameSync = (from, to) => {
      rename(from, to)
      if (to === version) change()
    }
  } else {
    fs.openSync = (target, ...options) => {
      const fd = open(target, ...options)
      if (typeof target === 'string' && target.startsWith(`${marker}.`) && target.endsWith('.tmp')
        && existsSync(marker)) descriptor = fd
      return fd
    }
    fs.fsyncSync = fd => {
      sync(fd)
      if (fd === descriptor && !found) change()
    }
  }
  syncBuiltinESMExports()
  try {
    assert.throws(action, error => error.preserveRecoveryState === true)
    assert.equal(found, true, timing)
    return original
  } finally {
    Object.assign(fs, { openSync: open, fsyncSync: sync, renameSync: rename })
    syncBuiltinESMExports()
  }
}

function failLatestFileWrite(filename, action, beforeFailure = () => {}) {
  const write = fs.writeFileSync
  let affected
  fs.writeFileSync = (file, ...args) => {
    if (typeof file === 'string' && path.basename(file) === filename
      && path.basename(path.dirname(file)).startsWith('.latest-tmp-')) {
      affected = path.dirname(file)
      beforeFailure(affected)
      throw Object.assign(new Error('injected latest staging ENOSPC'), { code: 'ENOSPC' })
    }
    return write(file, ...args)
  }
  syncBuiltinESMExports()
  try {
    assert.throws(action, { code: 'ENOSPC' })
    assert.ok(affected)
    return affected
  } finally {
    fs.writeFileSync = write
    syncBuiltinESMExports()
  }
}

function verifyJournalFailureBoundaries() {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-journal-boundaries-'))
  const root = path.join(dir, 'paper-assets')
  const filename = path.join(dir, 'bank.sqlite')
  const bank = new DatabaseSync(filename)
  const paperDir = path.join(root, importPaperId)
  const importMarker = path.join(paperDir, '.latest-swap.json')
  const canonicalMarker = path.join(paperDir, '.canonical-latest-swap-v1.json')
  const publish = options => publishImport(importFiles, { db: bank, paperAssetsDir: root, ...options })
  const recoverImport = (db, staffTarget) => recoverInterruptedPaperImportPublish({
    db, paperAssetsDir: root, paperId: importPaperId, staffTarget,
  })
  const recoverCanonical = db => recoverCanonicalPaperPublication({ db, rootDir: root, paperId: importPaperId })
  const assertRejectedReader = (connection, action) => {
    assert.throws(action, /active transaction/)
    assert.equal(connection.isTransaction, true)
    assert.equal(bank.isTransaction, true)
  }
  try {
    mkdirSync(root)
    bank.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
    bank.exec('PRAGMA journal_mode=WAL')
    migrateGroupOwnershipFixture(bank, root)
    const sourceAsset = importFiles.find(file => file.fileName === 'paper-asset.json').buffer
    const independently = () => publishCanonicalPaperPublication({
      rootDir: root, db: bank, request: canonicalRequestFor(importFiles), sourceAssetVersion: 1, sourceAsset,
    })
    const originalCanonical = mutateInstalledMarker(canonicalMarker, () => true,
      journal => ({ ...journal, hadLatest: !journal.hadLatest }), independently)
    const affectedCanonical = JSON.parse(originalCanonical).stageDir
    assert.ok(existsSync(affectedCanonical))
    assert.equal(existsSync(path.join(paperDir, 'latest')), false)
    writeFileSync(canonicalMarker, originalCanonical)
    assert.equal(recoverCanonical(bank).status, 'pre_commit_rolled_back')

    const originalImport = mutateInstalledMarker(importMarker, journal => journal.phase === 'latest_prepared',
      journal => ({ ...journal, hadLatest: !journal.hadLatest }), () => publish({}))
    const affectedImport = JSON.parse(originalImport)
    assert.ok(existsSync(path.join(paperDir, affectedImport.tempLatest)))
    assert.equal(existsSync(path.join(paperDir, 'latest')), false)
    writeFileSync(importMarker, originalImport)
    assert.equal(recoverImport(bank).recovered, true)

    const staffStagePath = path.join(paperDir, 'versions', `.tmp-v1-${randomUUID()}`)
    mkdirSync(staffStagePath, { recursive: true })
    writeFileSync(path.join(staffStagePath, 'fixture-bytes'), 'reserved staff stage bytes')
    bank.exec('BEGIN IMMEDIATE')
    let staffBytes
    try {
      staffBytes = mutateInstalledMarker(importMarker, journal => journal.operation === 'version_only',
        journal => ({ ...journal, publicationDigest: `sha256:${'0'.repeat(64)}` }),
        () => beginPaperImportPublish({ paperAssetsDir: root, paperId: importPaperId, versionName: 'v1',
          tempVersionDir: staffStagePath, staffDigest: `sha256:${'a'.repeat(64)}` }))
    } finally { bank.exec('ROLLBACK') }
    const staffInterrupted = JSON.parse(staffBytes)
    assert.ok(existsSync(path.join(paperDir, 'versions', staffInterrupted.tempVersion)))
    writeFileSync(importMarker, staffBytes)
    assert.equal(recoverImport(bank, { versionName: staffInterrupted.targetVersion,
      canonicalPublicationDigest: staffInterrupted.publicationDigest }).recovered, true)
    injectJournalFailure(canonicalMarker, 'directory fsync', independently)
    const canonicalStage = JSON.parse(readFileSync(canonicalMarker)).stageDir
    assert.equal(existsSync(canonicalStage), true)
    const reader = new DatabaseSync(filename, { readOnly: true })
    try {
      reader.exec('BEGIN')
      reader.prepare('SELECT count(*) FROM canonical_paper_publications').get()
      bank.exec('BEGIN IMMEDIATE')
      assertRejectedReader(reader, () => recoverCanonical(reader))
      assert.equal(existsSync(canonicalStage), true)
      assert.equal(existsSync(canonicalMarker), true)
      reader.exec('ROLLBACK')
      assert.throws(() => recoverCanonical(reader), /readonly/)
      assert.equal(reader.isTransaction, false)
      assert.ok(existsSync(canonicalStage) && existsSync(canonicalMarker))
      assert.equal(bank.isTransaction, true)
      bank.exec('ROLLBACK')
    } finally { reader.close() }
    const independentSql = snapshotDatabase(bank)
    const canonicalLate = replaceMarkerDuringOwnership(canonicalMarker, () => true,
      () => assert.throws(() => recoverCanonical(bank), /Publication journal changed/))
    assert.ok(existsSync(canonicalStage))
    assert.deepEqual(snapshotDatabase(bank), independentSql)
    rmSync(canonicalLate.previous)
    assert.equal(recoverCanonical(bank).status, 'pre_commit_rolled_back')
    assert.equal(existsSync(canonicalStage), false)

    injectJournalFailure(importMarker, 'directory fsync', () => publish({}))
    const initial = readLatestSwapJournal(root, importPaperId)
    const publicStage = path.join(paperDir, 'versions', initial.tempVersion)
    assert.equal(initial.operation, 'publish')
    assert.ok(existsSync(publicStage))
    assert.equal(recoverImport(bank).recovered, true)

    const staffTarget = { versionName: 'v1', canonicalPublicationDigest: `sha256:${'a'.repeat(64)}` }
    const staffStage = path.join(paperDir, 'versions', '.tmp-v1-00000000-0000-0000-0000-000000000003')
    const staffVersion = path.join(paperDir, 'versions', staffTarget.versionName)

    // Start the version-only journal with the actual writer and then let a
    // stale reader attempt recovery after the immutable version rename.
    const stale = new DatabaseSync(filename, { readOnly: true })
    const newWritable = new DatabaseSync(filename)
    try {
      stale.exec('BEGIN')
      stale.prepare('SELECT count(*) FROM canonical_paper_publications').get()
      bank.exec('BEGIN IMMEDIATE')
      mkdirSync(staffStage)
      writeFileSync(path.join(staffStage, 'fixture-bytes'), 'active staff bytes')
      beginPaperImportPublish({ paperAssetsDir: root, paperId: importPaperId, versionName: staffTarget.versionName,
        tempVersionDir: staffStage, staffDigest: staffTarget.canonicalPublicationDigest })
      fs.renameSync(staffStage, staffVersion)
      const publishedBytes = readFileSync(importMarker)
      assertRejectedReader(stale, () => recoverImport(stale, staffTarget))
      assert.equal(readFileSync(path.join(staffVersion, 'fixture-bytes'), 'utf8'), 'active staff bytes')
      assert.deepEqual(readFileSync(importMarker), publishedBytes)
      stale.exec('ROLLBACK')
      assert.throws(() => recoverImport(stale, staffTarget), /readonly/)
      assert.throws(() => recoverImport(newWritable, staffTarget), /locked/)
      assert.equal(stale.isTransaction, false)
      assert.deepEqual(readFileSync(importMarker), publishedBytes)
      assert.ok(existsSync(staffVersion))
      bank.exec('ROLLBACK')
    } finally { stale.close(); newWritable.close() }
    const validStaffMarker = readFileSync(importMarker)
    const displacedStaff = path.join(paperDir, 'fixture-original-staff-version')
    fs.renameSync(staffVersion, displacedStaff)
    fs.cpSync(displacedStaff, staffVersion, { recursive: true })
    assert.notEqual(fs.lstatSync(staffVersion).ino, fs.lstatSync(displacedStaff).ino)
    const staffDisk = snapshotTree(staffVersion)
    const staffSql = snapshotDatabase(bank)
    const { operation: _staffOperation, ...withoutOperation } = JSON.parse(validStaffMarker)
    for (const invalid of [withoutOperation, { ...withoutOperation, operation: 'publish' },
      { ...withoutOperation, operation: 'publish', targetVisibility: null }]) {
      const bytes = JSON.stringify(invalid)
      writeFileSync(importMarker, bytes)
      assert.throws(() => recoverImport(bank), /Invalid latest swap journal/)
      assert.throws(() => recoverImport(bank, staffTarget), /Invalid latest swap journal/)
      assert.equal(readFileSync(importMarker, 'utf8'), bytes)
      assert.deepEqual(snapshotTree(staffVersion), staffDisk)
      assert.deepEqual(snapshotDatabase(bank), staffSql)
    }
    writeFileSync(importMarker, validStaffMarker)
    assert.throws(() => recoverImport(bank, staffTarget), /directory does not match/)
    rmSync(staffVersion, { recursive: true })
    fs.renameSync(displacedStaff, staffVersion)
    assert.equal(recoverImport(bank, staffTarget).recovered, true)

    const initialPublished = publish({})
    assert.equal(initialPublished.status, 'published')
    const latest = path.join(paperDir, 'latest')
    const heldLatest = path.join(paperDir, 'fixture-original-latest')
    fs.renameSync(latest, heldLatest)
    const ref = {
      paperId: importPaperId, versionName: initialPublished.publish.versionName,
      sourceAssetVersion: initialPublished.publish.assetVersion,
      publicationDigest: initialPublished.publish.canonicalPublicationDigest,
    }
    const promote = action => publicPromotionLatest({
      paperAssetsDir: root, ref, identity: ref, operationIds: ['test-promotion'], action,
    })
    bank.exec('BEGIN IMMEDIATE')
    const promotionStage = failLatestFileWrite('canonical-paper-publication-ref-v1.json', () => promote('swap'))
    assert.equal(existsSync(promotionStage), false)
    assert.equal(existsSync(importMarker), false)
    assert.equal(existsSync(latest), false)
    const promotionBytes = mutateInstalledMarker(importMarker, journal => journal.operation === 'promote_public',
      journal => ({ ...journal, hadLatest: !journal.hadLatest }), () => promote('swap'))
    const privateLatest = path.join(paperDir, JSON.parse(promotionBytes).tempLatest)
    assert.ok(existsSync(privateLatest))
    assert.equal(existsSync(latest), false)
    // Release this test-owned interrupted marker and directory before the
    // separate journal-installation failure cases.
    rmSync(importMarker)
    rmSync(privateLatest, { recursive: true })
    console.log('PASS four real writers reject same-inode marker changes on first readback')
    injectJournalFailure(importMarker, 'first byte', () => promote('swap'))
    assert.equal(existsSync(importMarker), false)
    assert.equal(existsSync(path.join(paperDir, 'latest')), false)
    assert.equal(readdirSync(paperDir).some(name => name.startsWith('.latest-tmp-')), false)
    injectJournalFailure(importMarker, 'directory fsync', () => promote('swap'))
    const promotion = readLatestSwapJournal(root, importPaperId)
    assert.ok(existsSync(path.join(paperDir, promotion.tempLatest)))
    assert.equal(existsSync(path.join(paperDir, 'latest')), false)
    bank.exec('ROLLBACK')
    bank.exec('BEGIN IMMEDIATE')
    promote('inspect_staff')
    promote('restore')
    bank.exec('ROLLBACK')
    assert.equal(existsSync(importMarker), true)

    // End the isolated promotion test and restore the original v1 for the
    // separate v2 phase-failure checks.
    rmSync(path.join(paperDir, promotion.tempLatest), { recursive: true })
    rmSync(importMarker)
    fs.renameSync(heldLatest, latest)
    const before = snapshotTree(latest)
    const currentRegistry = bank.prepare('SELECT * FROM canonical_paper_publications ORDER BY version_name').all()
    const versionTwo = path.join(paperDir, 'versions/v2')
    const assertPreCommit = () => {
      assert.deepEqual(bank.prepare('SELECT * FROM canonical_paper_publications ORDER BY version_name').all(), currentRegistry)
      assert.deepEqual(snapshotTree(latest), before)
    }
    for (const timing of ['before read', 'before replace']) {
      for (const keepForeignMarker of [false, true]) {
        const foreignStage = '.tmp-v2-00000000-0000-0000-0000-000000000009'
        let foreignBytes
        const original = changeJournalAtSwapBoundary(importMarker, versionTwo, timing, marker => {
          if (keepForeignMarker) {
            foreignBytes = JSON.stringify({ ...marker, tempVersion: foreignStage })
            writeFileSync(importMarker, foreignBytes)
          } else rmSync(importMarker)
        }, () => publish({}))
        assertPreCommit()
        assert.equal(existsSync(versionTwo), true)
        if (keepForeignMarker) assert.equal(readFileSync(importMarker, 'utf8'), foreignBytes)
        else assert.equal(existsSync(importMarker), false)
        writeFileSync(importMarker, original)
        assert.equal(recoverImport(bank).recovered, true)
      }
    }
    for (const extra of [{ tempLatest: '.latest-tmp-1' }, { previousLatest: '.latest-prev-2' }]) {
      let invalid
      const original = changeJournalAtSwapBoundary(importMarker, versionTwo, 'before read', marker => {
        invalid = JSON.stringify({ ...marker, ...extra })
        writeFileSync(importMarker, invalid)
      }, () => publish({}))
      assertPreCommit()
      assert.equal(existsSync(versionTwo), true)
      assert.equal(readFileSync(importMarker, 'utf8'), invalid)
      assert.throws(() => recoverImport(bank), /Invalid latest swap journal/)
      assert.equal(readFileSync(importMarker, 'utf8'), invalid)
      assert.equal(existsSync(versionTwo), true)
      writeFileSync(importMarker, original)
      assert.equal(recoverImport(bank).recovered, true)
    }
    const removed = failLatestFileWrite('answer-key.json', () => publish({}))
    assert.equal(existsSync(removed), false)
    assert.equal(existsSync(importMarker), false)
    assert.equal(existsSync(versionTwo), false)
    assertPreCommit()

    for (const unreadable of [false, true]) {
      let known
      let replacement
      const preserved = failLatestFileWrite('answer-key.json', () => publish({}), directory => {
        known = readFileSync(importMarker)
        replacement = unreadable ? '{' : JSON.stringify({
          ...JSON.parse(known),
          phase: 'latest_prepared',
          tempLatest: path.basename(directory), previousLatest: '.latest-prev-00000000-0000-0000-0000-000000000010',
          hadLatest: true,
        })
        writeFileSync(importMarker, replacement)
      })
      assert.equal(readFileSync(importMarker, 'utf8'), replacement)
      assert.ok(existsSync(path.join(preserved, 'paper-asset.json')))
      assert.ok(existsSync(versionTwo))
      assertPreCommit()
      writeFileSync(importMarker, known)
      assert.equal(recoverImport(bank).recovered, true)
      // This is the fixture's alternate marker/staging pair, not an application cleanup.
      rmSync(preserved, { recursive: true })
    }

    const importSql = snapshotDatabase(bank)
    const compensating = replaceMarkerDuringOwnership(importMarker,
      () => existsSync(importMarker) && JSON.parse(readFileSync(importMarker)).phase === 'latest_prepared',
      () => assert.throws(() => publish({ failurePoint: 'latest-swap' }), /Forced latest-swap failure/))
    assert.deepEqual(snapshotTree(latest), before)
    assert.deepEqual(snapshotDatabase(bank), importSql)
    const replacement = readLatestSwapJournal(root, importPaperId)
    assert.ok(existsSync(path.join(paperDir, replacement.tempLatest)))
    assert.ok(existsSync(versionTwo))
    assert.equal(recoverImport(bank).recovered, true)
    rmSync(compensating.previous)
    console.log('PASS independent Canonical recovery and ordinary compensation retain late replacement evidence')

    let staged
    injectJournalFailure(importMarker, 'before replace', () => publish({}), () => {
      staged = readLatestSwapJournal(root, importPaperId)
      assert.equal(staged.phase, 'version_staged')
      assert.deepEqual(snapshotTree(latest), before)
    })
    assert.equal(existsSync(importMarker), false, 'intact version_staged journal permits normal recovery')
    assert.deepEqual(snapshotTree(latest), before)

    const substitute = substituteJournalBeforeReplace(importMarker, () => publish({}))
    assert.equal(JSON.parse(readFileSync(substitute)).phase, 'version_staged')
    assert.deepEqual(snapshotTree(latest), before)
    rmSync(importMarker)
    fs.renameSync(substitute, importMarker)
    assert.equal(recoverImport(bank).recovered, true)

    injectJournalFailure(importMarker, 'replacement directory fsync', () => publish({}))
    const prepared = readLatestSwapJournal(root, importPaperId)
    assert.equal(prepared.phase, 'latest_prepared')
    assert.ok(existsSync(path.join(paperDir, prepared.tempLatest)))
    assert.ok(existsSync(path.join(paperDir, 'versions', prepared.targetVersion)))
    assert.deepEqual(snapshotTree(latest), before)
    const { phase: _phase, operation: _operation, ...legacyPrepared } = prepared
    writeFileSync(importMarker, JSON.stringify(legacyPrepared))
    assert.equal(recoverImport(bank).recovered, true)
    assert.deepEqual(snapshotTree(latest), before)
    assert.equal(existsSync(importMarker), false)
    console.log('PASS first-byte and directory fsync failures, stage replacement, and competing stale recovery')
  } finally {
    bank.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

function getCurrentCanonicalPublicationVersion(database, paperId) {
  return Number(database.prepare(
    `
    SELECT source_asset_version
    FROM canonical_paper_publications
    WHERE paper_id = ? AND is_current = 1
    `,
  ).get(paperId)?.source_asset_version)
}

try {
  mkdirSync(importAssets)
  migrateGroupOwnershipFixture(importDb, importAssets)
  if (process.env.EQB_ROUND9_BOUNDARY || process.env.EQB_ROUND10_BOUNDARY) {
    if (process.env.EQB_ROUND10_BOUNDARY) verifyRound10Boundaries()
    else verifyRound9Boundaries()
    importDb.close()
    rmSync(importRoot, { recursive: true, force: true })
    process.exit(0)
  }
  verifyStrictRecoveryMarkers()
  verifyRecoveryLockModes()
  verifyStagedLatestOwnership()
  verifyPreparedPredecessor()
  verifyRound8Boundaries()
  if (!process.env.EQB_ROUND8_BOUNDARY) {
    verifyRound9Boundaries()
    verifyRound10Boundaries()
  }
  verifyImportLegacyPredecessor()
  verifyRollbackCoordinator()
  verifyJournalFailureBoundaries()
  verifyJointJournalReservation()
  assert.equal(reconcileGroupOwnership(importDb, importAssets).bindings, 2)
  const latestBeforePreCommitCrash = snapshotTree(
    path.join(importAssets, importPaperId, 'latest'),
  )
  const databaseBeforePreCommitCrash = snapshotDatabase(importDb)
  importDb.close()
  const crash = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    env: {
      ...process.env,
      EQB_CANONICAL_IMPORT_RECOVERY_CHILD: JSON.stringify({
        dbPath: importDbPath,
        paperAssetsDir: importAssets,
      }),
    },
    encoding: 'utf8',
  })
  assert.equal(crash.status, 87, crash.stderr || crash.stdout)
  importDb = new DatabaseSync(importDbPath)
  assert.deepEqual(
    snapshotTree(path.join(importAssets, importPaperId, 'latest')),
    latestBeforePreCommitCrash,
  )
  assert.deepEqual(snapshotDatabase(importDb), databaseBeforePreCommitCrash)
  const preCommitRetry = publishImport(importFiles)
  assert.equal(preCommitRetry.status, 'published')
  assert.equal(preCommitRetry.publish.assetVersion, 2)

  assert.throws(
    () => publishImport(importFiles, { failurePoint: 'after-commit' }),
    { code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE' },
  )
  assert.equal(
    existsSync(path.join(importAssets, importPaperId, '.latest-swap.json')),
    true,
  )
  importDb.close()
  importDb = new DatabaseSync(importDbPath)
  assert.equal(ownershipReady(ownershipState(importDb)), true, 'commit precedes cleanup and includes ownership')
  const importJournal = path.join(importAssets, importPaperId, '.latest-swap.json')
  const latestAssetPath = path.join(importAssets, importPaperId, 'latest/paper-asset.json')
  const goodLatestAsset = readFileSync(latestAssetPath)
  const wrongAsset = JSON.parse(goodLatestAsset)
  wrongAsset.content.groups['interrupted-conflicting-group'] = { groupId: 'different-subobject-id' }
  writeFileSync(latestAssetPath, JSON.stringify(wrongAsset))
  assert.throws(() => publishImport(importFiles), /Version and latest ownership disagree/)
  assert.ok(existsSync(importJournal), 'mismatched committed import leaves recovery evidence')
  writeFileSync(latestAssetPath, goodLatestAsset)
  const retry = publishImport(importFiles)
  assert.equal(retry.status, 'idempotent')
  assert.equal(retry.publish.assetVersion, 3)
  assert.equal(
    existsSync(path.join(importAssets, importPaperId, '.latest-swap.json')),
    false,
  )

  assert.throws(
    () => publishImport(importFiles, { failurePoint: 'after-commit' }),
    { code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE' },
  )
  importDb.close()
  importDb = new DatabaseSync(importDbPath)
  const conflictingFiles = importFiles.map((file) => ({
    ...file,
    buffer: file.fileName === 'paper-asset.json'
      ? Buffer.concat([file.buffer, Buffer.from(' ')])
      : Buffer.from(file.buffer),
  }))
  const conflict = publishImport(conflictingFiles)
  assert.equal(conflict.status, 'canonical_admission_failed')
  assert.equal(
    conflict.canonicalAdmission.diagnostics[0].code,
    'CANONICAL_PUBLICATION_IDENTITY_CONFLICT',
  )
  assert.equal(
    getCurrentCanonicalPublicationVersion(importDb, importPaperId),
    4,
  )

  const targetDir = path.join(importAssets, importPaperId, 'versions/v1')
  const officialKey = JSON.parse(readFileSync(path.join(targetDir, 'answer-key.json'), 'utf8'))
  const [questionId, { answer: officialAnswer }] = Object.entries(officialKey.answers)
    .find(([, entry]) => /^[ABCD]$/u.test(entry.answer))
  const correctedAnswer = officialAnswer === 'A' ? 'B' : 'A'
  const targetRun = importDb.prepare(`SELECT id, publish_report_json FROM paper_import_runs
    WHERE paper_id = ? AND asset_version = 1 AND status = 'published'`).get(importPaperId)
  const targetReport = JSON.parse(targetRun.publish_report_json)
  assert.equal(targetReport.sourceReferencePublication, undefined)
  assert.equal(existsSync(path.join(targetDir, 'source-references-v1.json')), false)
  targetReport.answerCorrections = {
    declaration: { paperId: importPaperId, sourceDigest: targetReport.canonicalPublicationDigest,
      corrections: [{ questionId, officialAnswer, correctedAnswer, reason: 'Synthetic correction' }] },
    approvalId: 'fixture-approval', revisionId: 'fixture-revision', bundleDigest: targetReport.canonicalPublicationDigest,
    approvedBy: 'synthetic-owner', approvedAt: '2026-01-01T00:00:00Z',
  }
  importDb.prepare('UPDATE paper_import_runs SET publish_report_json = ? WHERE id = ?')
    .run(JSON.stringify(targetReport), targetRun.id)
  const currentAnswer = () => importDb.prepare('SELECT answer FROM questions WHERE id = ?').get(questionId).answer
  assert.equal(currentAnswer(), officialAnswer)

  const beforeFailedRollback = {
    tree: snapshotTree(importAssets),
    database: snapshotDatabase(importDb),
  }
  assert.throws(
    () => rollbackPaperImportPublication({
      db: importDb,
      paperAssetsDir: importAssets,
      paperId: importPaperId,
      versionName: 'v1',
      failurePoint: 'after-latest-before-commit',
    }),
    /Forced rollback failure/,
  )
  assert.deepEqual(snapshotTree(importAssets), beforeFailedRollback.tree)
  assert.deepEqual(snapshotDatabase(importDb), beforeFailedRollback.database)

  assert.throws(
    () => rollbackPaperImportPublication({
      db: importDb,
      paperAssetsDir: importAssets,
      paperId: importPaperId,
      versionName: 'v1',
      failurePoint: 'after-commit',
    }),
    { code: 'CANONICAL_PUBLICATION_FORCED_RELOAD_FAILURE' },
  )
  importDb.close()
  importDb = new DatabaseSync(importDbPath)
  // 4e2bed464 did not persist the original predecessor. Preserve the
  // multi-history ambiguity case under that exact original journal format.
  const historicalMarker = path.join(importAssets, importPaperId, '.latest-swap.json')
  const oldRecord = readLatestSwapJournal(importAssets, importPaperId)
  const { rollbackTree: _treeBaseline, tempLatestIdentity: _targetIdentity, ...oldFormat } = oldRecord
  writeFileSync(historicalMarker, JSON.stringify(oldFormat))
  const ambiguousHistoricalTree = snapshotTree(importAssets)
  const ambiguousHistoricalSql = snapshotDatabase(importDb)
  assert.throws(() => recoverInterruptedPaperImportPublish({
    db: importDb, paperAssetsDir: importAssets, paperId: importPaperId,
  }), { code: 'ROLLBACK_EVIDENCE_AMBIGUOUS' })
  assert.deepEqual(snapshotTree(importAssets), ambiguousHistoricalTree)
  assert.deepEqual(snapshotDatabase(importDb), ambiguousHistoricalSql)
  // The real predecessor is known to this fixture. Model its retained
  // coordinator record and reconcile without deleting other historical rows.
  const priorBootstrapEnv = {
    QUESTION_BANK_DB: process.env.QUESTION_BANK_DB,
    QUESTION_BANK_IMPORT_OPS_DB: process.env.QUESTION_BANK_IMPORT_OPS_DB,
    QUESTION_BANK_PAPER_ASSET_ROOT: process.env.QUESTION_BANK_PAPER_ASSET_ROOT,
  }
  const reviewDbPath = path.join(path.dirname(importDbPath), 'rollback-review.sqlite')
  new DatabaseSync(reviewDbPath).close()
  Object.assign(process.env, {
    QUESTION_BANK_DB: importDbPath,
    QUESTION_BANK_IMPORT_OPS_DB: reviewDbPath,
    QUESTION_BANK_PAPER_ASSET_ROOT: importAssets,
  })
  const config = promotionBootstrap()
  for (const [key, value] of Object.entries(priorBootstrapEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  const leader = acquireReviewCompatibilityLeader()
  let knownSlot
  try {
    knownSlot = reservePromotionSlot(leader.lease, { operationId: randomUUID(),
      dbIdentity: reviewDbPath, releaseIdentity: config.releaseIdentity,
      rollback: { paperId: importPaperId, expectedVersion: 'v4', targetVersion: 'v1' } })
  } finally { leader.release() }
  const reconciled = createPaperRollbackService(config, { canStart: () => true, afterPublish() {} })
    .reconcileRollback(knownSlot)
  assert.equal(reconciled.rollback.status, 'committed')
  const recoveredRollback = rollbackPaperImportPublication({
    db: importDb,
    paperAssetsDir: importAssets,
    paperId: importPaperId,
    versionName: 'v1',
  })
  assert.equal(recoveredRollback.status, 'idempotent')
  assert.equal(reconcileGroupOwnership(importDb, importAssets).ready, true)
  assert.equal(currentAnswer(), correctedAnswer, 'rollback restores the target receipt without source references')
  assert.deepEqual(Object.keys(recoveredRollback.consumers).sort(), [
    'print_pdf',
    'screen',
  ])
  const latestRefPath = path.join(
    importAssets,
    importPaperId,
    'latest',
    'canonical-paper-publication-ref-v1.json',
  )
  const latestRefBytes = readFileSync(latestRefPath)
  const staleLatestRef = JSON.parse(latestRefBytes.toString('utf8'))
  staleLatestRef.versionName = 'v2'
  writeFileSync(latestRefPath, `${JSON.stringify(staleLatestRef, null, 2)}\n`)
  assert.throws(
    () => rollbackPaperImportPublication({
      db: importDb,
      paperAssetsDir: importAssets,
      paperId: importPaperId,
      versionName: 'v1',
    }),
    { code: 'PUBLICATION_REF_DISAGREEMENT' },
  )
  writeFileSync(latestRefPath, latestRefBytes)
  assert.equal(
    JSON.parse(
      readFileSync(
        path.join(importAssets, importPaperId, 'latest', 'paper-asset.json'),
        'utf8',
      ),
    ).paper.assetVersion,
    1,
  )
} finally {
  importDb.close()
  rmSync(importRoot, { recursive: true, force: true })
}

console.log('PASS canonical import recovery, retry, and rollback')
