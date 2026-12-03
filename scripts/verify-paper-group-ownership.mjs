import assert from 'node:assert/strict'
import fs, { renameSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureCanonicalPublicationDatabaseShape } from '../server/paper-canonical/publicationSchema.mjs'
import {
  beginOwnershipWrite, captureOwnershipSelectorChange, installGroupOwnershipSchema, invalidateGroupOwnership, ownershipReady, ownershipState,
  reconcileGroupOwnership, refreshPublishedOwnership, verifyPublishedOwnership,
} from '../server/paper-canonical/groupOwnership.mjs'
import { inspectBoundOwnership, inspectOfflineOwnership, withPublicationJournalLock, writePublicationJournal } from '../server/paper-canonical/groupOwnershipAssets.mjs'
import { createGroupWorkingSet, dbOnlyPrintQuery } from '../server/paper-canonical/groupWorkingSet.mjs'
import {
  createPublicationReader, requestPublicationReader, withBankPublicationSnapshot, withPublicationReader,
} from '../server/paper-canonical/visibility.mjs'

const temp = mkdtempSync(path.join(tmpdir(), 'eqb-group-ownership-'))
const root = path.join(temp, 'assets')
const file = path.join(temp, 'bank.sqlite')
const bank = new DatabaseSync(file)
const schema = readFileSync(new URL('../data/sql/schema.sql', import.meta.url), 'utf8')
const ownerActor = { session: { role: 'owner', accountKind: 'human' } }
const memberActor = { session: { role: 'member', accountKind: 'human' } }
const unavailable = { code: 'PAPER_GROUP_OWNERSHIP_UNAVAILABLE' }
const reconcile = () => reconcileGroupOwnership(bank, root, { rebuild: true })
function workset(actor = memberActor, options = {}) {
  return createGroupWorkingSet({
    db: bank, reader: createPublicationReader(bank, actor), root, useDbOnly: () => true, batchLimit: 2, ...options,
  })
}
function asset(paperId, groupIds, marker = 'print') {
  return {
    paper: { paperId, assetVersion: 1 },
    content: {
      blocks: [],
      groups: Object.fromEntries(groupIds.map(id => [id, { groupId: `subobject-${id}`, title: marker }])),
    },
  }
}
function write(paperId, relative, body) {
  const target = path.join(root, paperId, relative)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, Buffer.isBuffer(body) ? body : JSON.stringify(body))
  return target
}
function version(paperId, name, value) {
  return write(paperId, `versions/${name}/paper-asset.json`, value)
}
function canonical(paperId, name, serial, visibility = 'public', current = 1) {
  const publicationDigest = `${paperId}-${name}`
  bank.prepare(`INSERT INTO canonical_paper_publications
    (paper_id,version_name,source_asset_version,publication_digest,visibility,is_current)
    VALUES (?,?,?,?,?,?)`).run(paperId, name, serial, publicationDigest, visibility, current)
  return { paperId, versionName: name, sourceAssetVersion: serial, publicationDigest }
}
function legacy(paperId, serial, status = 'published') {
  bank.prepare(`INSERT INTO paper_asset_versions
    (id,paper_id,asset_version,version_name,version_dir,source_file_sha256,status)
    VALUES (?,?,?,?,?,?,?)`).run(`${paperId}-${serial}`, paperId, serial, `v${serial}`, 'unused', 'hash', status)
}
function group(id, fileRef = null) {
  bank.prepare("INSERT INTO sources(id,source_type,file_ref) VALUES (?,'other',?)").run(id, fileRef)
  bank.prepare("INSERT INTO passages(id,source_id,title,difficulty) VALUES (?,?,?,'low')").run(id, id, id)
  bank.prepare("INSERT INTO question_groups(id,passage_id,group_type,title,difficulty) VALUES (?,?,'reading',?,'low')").run(id, id, id)
}
function question(id, groupId, stem, options) {
  bank.prepare("INSERT INTO questions(id,group_id,question_no,question_type,stem,difficulty) VALUES (?,?,'1','single_choice',?,'low')").run(id, groupId, stem)
  options.forEach((content, index) => {
    bank.prepare('INSERT INTO options(id,question_id,label,content) VALUES (?,?,?,?)').run(`${id}-${index}`, id, String(index), content)
  })
}
function migrate() {
  bank.exec('BEGIN IMMEDIATE')
  ensureCanonicalPublicationDatabaseShape(bank)
  installGroupOwnershipSchema(bank)
  bank.exec('COMMIT')
}
function updatePaper(paperId, change) {
  bank.exec('BEGIN IMMEDIATE')
  try {
    const before = beginOwnershipWrite(bank)
    change()
    refreshPublishedOwnership(bank, root, paperId, before)
    bank.exec('COMMIT')
  } catch (error) {
    bank.exec('ROLLBACK')
    throw error
  }
}

try {
  mkdirSync(root)
  bank.exec(schema)
  bank.exec('PRAGMA journal_mode=WAL')
  // Start with a real old registry without the visibility column.
  bank.exec(`CREATE TABLE canonical_paper_publications (
    paper_id TEXT NOT NULL, version_name TEXT NOT NULL, source_asset_version INTEGER NOT NULL,
    publication_digest TEXT NOT NULL, is_current INTEGER NOT NULL, created_at TEXT DEFAULT '',
    PRIMARY KEY (paper_id, version_name), UNIQUE(paper_id, source_asset_version, publication_digest)
  )`)
  assert.throws(() => workset().resolve(['missing']), unavailable)
  migrate()
  migrate()
  assert.equal(bank.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name GLOB 'paper_group_ownership_*' AND type='trigger'").get().n, 6)
  assert.throws(() => workset().resolve(['missing']), unavailable)
  assert.equal(reconcile().bindings, 0)
  const emptyEpoch = ownershipState(bank).source_epoch
  migrate()
  assert.equal(ownershipState(bank).source_epoch, emptyEpoch)
  assert.equal(ownershipReady(ownershipState(bank)), true)
  bank.exec('DROP TABLE paper_group_ownership_claims')
  assert.throws(() => workset().resolve(['missing']), unavailable)
  assert.throws(() => verifyPublishedOwnership(bank, root, 'missing'), /schema is incomplete/)
  migrate()
  assert.throws(() => workset().resolve(['missing']), unavailable)
  reconcile()

  const legacyVisibilityDb = new DatabaseSync(':memory:')
  try {
    legacyVisibilityDb.exec(`CREATE TABLE canonical_paper_publications
      (paper_id TEXT, version_name TEXT, is_current INTEGER);
      INSERT INTO canonical_paper_publications VALUES ('old-column', 'v1', 1)`)
    assert.ok(createPublicationReader(legacyVisibilityDb, memberActor).resolveReadablePublication('old-column'))
    legacyVisibilityDb.exec('ALTER TABLE canonical_paper_publications ADD COLUMN visibility TEXT')
    assert.equal(createPublicationReader(legacyVisibilityDb, memberActor).resolveReadablePublication('old-column'), null)
    assert.equal(createPublicationReader(legacyVisibilityDb, ownerActor).resolveReadablePublication('old-column'), null)
  } finally { legacyVisibilityDb.close() }

  // Explicit invalidation survives an otherwise valid affected-paper write.
  invalidateGroupOwnership(bank)
  version('paper-unverified-write', 'v1', asset('paper-unverified-write', ['unverified']))
  updatePaper('paper-unverified-write', () => canonical('paper-unverified-write', 'v1', 1))
  assert.equal(ownershipState(bank).verified_epoch, null)
  assert.throws(() => workset().resolve(['unverified']), unavailable)
  bank.exec("DELETE FROM canonical_paper_publications WHERE paper_id='paper-unverified-write'")
  reconcile()

  // Both current legacy owners declare G, although the bank source only points to A.
  group('G', 'paper-assets/paper-a/versions/v10/paper-asset.json')
  version('paper-a', 'v2', asset('paper-a', ['legacy-old']))
  version('paper-a', 'v10', asset('paper-a', ['G', 'asset-only']))
  write('paper-a', 'latest/paper-asset.json', { ...asset('paper-a', ['G', 'asset-only']), paper: { paperId: 'paper-a', assetVersion: 10 } })
  write('paper-a', 'latest/import-meta.json', { paperId: 'paper-a', sourceFileSha256: 'hash' })
  version('paper-a', 'v11', asset('paper-a', ['failed']))
  legacy('paper-a', 2)
  legacy('paper-a', 10)
  legacy('paper-a', 11, 'failed')
  version('paper-b', 'v1', asset('paper-b', ['G']))
  legacy('paper-b', 1)
  assert.throws(() => workset().resolve(['G']), unavailable)
  const coverageAB = reconcile()
  assert.equal(coverageAB.bindings, 3)
  assert.deepEqual(workset().resolve(['G']).get('G'), { identityConflict: true })
  assert.equal(workset().resolve(['legacy-old', 'failed']).size, 0)
  assert.equal(workset().resolve(['asset-only']).get('asset-only').paperId, 'paper-a')
  assert.equal(workset().printRows(['asset-only']).get('asset-only'), null)

  // An archived Canonical row shadows a legacy claim even with no current.
  version('paper-b', 'v4', asset('paper-b', ['G']))
  updatePaper('paper-b', () => canonical('paper-b', 'v4', 104, 'public', 0))
  assert.equal(workset().resolve(['G']).get('G').paperId, 'paper-a')
  updatePaper('paper-b', () => bank.prepare("UPDATE canonical_paper_publications SET is_current=1, visibility='staff' WHERE paper_id='paper-b'").run())
  assert.equal(workset().resolve(['G']).get('G').paperId, 'paper-a')
  assert.deepEqual(workset(ownerActor).resolve(['G']).get('G'), { identityConflict: true })
  assert.equal(workset({ ...ownerActor, agent: {} }).resolve(['G']).get('G').paperId, 'paper-a')
  version('paper-b', 'v5', asset('paper-b', ['staff-new']))
  updatePaper('paper-b', () => {
    bank.exec("UPDATE canonical_paper_publications SET is_current=0 WHERE paper_id='paper-b'")
    canonical('paper-b', 'v5', 105, 'staff')
  })
  const staff = createPublicationReader(bank, ownerActor)
  assert.equal(staff.resolveReadablePublication('paper-b', 'v4').version_name, 'v4')
  assert.equal(staff.resolveReadableBinding('paper-b', 104, 'paper-b-v4').version_name, 'v4')
  assert.equal(staff.sourceHidden('paper-assets/paper-b/versions/v4/paper-asset.json'), true)
  assert.equal(createPublicationReader(bank, memberActor).resolveReadablePublication('paper-b', 'v4'), null)
  updatePaper('paper-b', () => bank.exec("UPDATE canonical_paper_publications SET visibility='withdrawn' WHERE paper_id='paper-b' AND is_current=1"))
  assert.equal(workset(ownerActor).resolve(['G']).get('G').paperId, 'paper-a')
  // Two current rows also keep legacy shaded.
  updatePaper('paper-b', () => bank.exec("UPDATE canonical_paper_publications SET visibility='public', is_current=1 WHERE paper_id='paper-b'"))
  assert.equal(workset(ownerActor).resolve(['G']).get('G').paperId, 'paper-a')
  updatePaper('paper-b', () => bank.exec("UPDATE canonical_paper_publications SET is_current=0 WHERE paper_id='paper-b'"))

  // The map key, despite a different nested groupId, is the claim. Every truthy key with a bad header poisons ownership.
  version('paper-bad', 'v1', { ...asset('wrong-header', ['G', 'other-bad']), content: {
    ...asset('wrong-header', ['G', 'other-bad']).content,
    groups: { ...asset('wrong-header', ['G', 'other-bad']).content.groups, falsy: false },
  } })
  updatePaper('paper-bad', () => canonical('paper-bad', 'v1', 1))
  const bad = workset().resolve(['G', 'other-bad', 'falsy', 'subobject-G'])
  assert.deepEqual([...bad.keys()].sort(), ['G', 'other-bad'])
  assert.deepEqual(bad.get('other-bad'), { identityConflict: true })
  updatePaper('paper-bad', () => bank.exec("UPDATE canonical_paper_publications SET is_current=0 WHERE paper_id='paper-bad'"))

  write('paper-wild', 'latest/paper-asset.json', asset('paper-wild', ['G', 'wild']))
  assert.equal(workset().resolve(['G', 'wild']).get('G').paperId, 'paper-a')
  const offline = workset(null, { reader: null }).resolve(['G', 'wild'])
  assert.deepEqual(offline.get('G'), { identityConflict: true })
  assert.equal(offline.get('wild').paperId, 'paper-wild')

  // Ref-only latest selects the immutable version. Even identical headers and
  // keys cannot substitute a different representation's printable body.
  const different = canonical('paper-form', 'v7', 42)
  version('paper-form', 'v7', asset('paper-form', ['form'], 'archived contents'))
  write('paper-form', 'latest/canonical-paper-publication-ref-v1.json', different)
  reconcile()
  assert.equal(workset().resolve(['form']).get('form').group.title, 'archived contents')
  const historical = createPublicationReader(bank, memberActor).resolveReadablePublication('paper-form', 'v7')
  invalidateGroupOwnership(bank)
  write('paper-form', 'latest/paper-asset.json', asset('paper-form', ['form'], 'current contents'))
  assert.throws(() => workset().resolve(['form']), unavailable)
  reconcile()
  const form = workset()
  assert.equal(form.resolve(['form']).get('form').group.title, 'current contents')
  assert.equal(inspectBoundOwnership(root, 'paper-form', historical).asset.content.groups.form.title, 'archived contents')
  form.resolve(['form'])
  assert.equal(form.metrics.representations, 1)

  // Stable absence, invalid bytes, and parsed zero groups each get coverage.
  canonical('paper-zero', 'v1', 1)
  version('paper-zero', 'v1', asset('paper-zero', []))
  canonical('paper-missing', 'v1', 1)
  canonical('paper-damaged', 'v1', 1)
  version('paper-damaged', 'v1', Buffer.from('{bad JSON'))
  reconcile()
  const dispositions = bank.prepare("SELECT paper_id, disposition FROM paper_group_ownership_coverage WHERE paper_id IN ('paper-zero','paper-missing','paper-damaged') ORDER BY paper_id").all()
  assert.deepEqual(dispositions.map(row => row.disposition), ['ignored_invalid', 'absent', 'parsed'])
  const zero = createPublicationReader(bank, memberActor).resolveReadablePublication('paper-zero')
  workset().assertPublicationCoverage('paper-zero', zero)
  bank.exec("DELETE FROM paper_group_ownership_coverage WHERE paper_id='paper-zero'")
  assert.throws(() => workset().assertPublicationCoverage('paper-zero', zero), unavailable)
  reconcile()
  const missingRoot = path.join(temp, 'wrong-root')
  assert.throws(() => reconcileGroupOwnership(bank, missingRoot, { rebuild: true }), { code: 'ENOENT' })
  assert.equal(ownershipReady(ownershipState(bank)), false)
  mkdirSync(missingRoot)
  assert.throws(() => reconcileGroupOwnership(bank, missingRoot, { rebuild: true }), /no registered paper directory/)
  reconcile()
  const loopFile = path.join(root, 'paper-damaged', 'versions/v1/paper-asset.json')
  rmSync(loopFile)
  symlinkSync('paper-asset.json', loopFile)
  assert.throws(() => reconcileGroupOwnership(bank, root), { code: 'ELOOP' })
  assert.equal(ownershipState(bank).verified_epoch, null)
  rmSync(loopFile)

  // A file-only Ticket 26 repair has no registration UPDATE. Invalidation must
  // already have committed even if the process dies after the wrapper evidence.
  const bytes = Buffer.from(JSON.stringify(asset('paper-wrapper', ['wrapper'])))
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  canonical('paper-wrapper', 'v1', 1)
  version('paper-wrapper', 'v1', {
    schemaVersion: 'source-capture-v1', documents: [{ roles: ['asset-projection'], sha256: digest,
      immutableArtifactRef: { relativePath: 'source-evidence/asset.json', sha256: digest, byteLength: bytes.length } }],
  })
  reconcile()
  const before = ownershipState(bank)
  assert.equal(workset().resolve(['wrapper']).size, 0)
  invalidateGroupOwnership(bank)
  write('paper-wrapper', 'versions/v1/source-evidence/asset.json', bytes)
  assert.equal(ownershipState(bank).source_epoch, before.source_epoch)
  assert.throws(() => workset().resolve(['wrapper']), unavailable)
  reconcile()
  const wrapped = workset()
  assert.equal(wrapped.resolve(['wrapper']).get('wrapper').paperId, 'paper-wrapper')
  assert.equal(wrapped.metrics.shaBytes, bytes.length)
  const drift = write('paper-wrapper', 'versions/v1/source-evidence/asset.json', Buffer.from('{}'))
  assert.equal(reconcileGroupOwnership(bank, root).drift, true)
  assert.equal(ownershipState(bank).verified_epoch, null)
  writeFileSync(drift, bytes)
  reconcile()

  // An unresolved first-publish journal can exist before there is a registry row.
  const pending = write('paper-unregistered', '.latest-swap.json', {})
  assert.throws(() => reconcile(), /Unresolved publication journal/)
  assert.equal(ownershipState(bank).verified_epoch, null)
  rmSync(pending)
  reconcile()
  const journal = write('paper-form', '.canonical-latest-swap-v1.json', {})
  assert.throws(() => workset().resolve(['form']), unavailable)
  rmSync(journal)

  const realReadFile = fs.readFileSync
  try {
    fs.readFileSync = function (target, ...args) {
      if (typeof target === 'number') throw Object.assign(new Error('Injected read error'), { code: 'EIO' })
      return realReadFile(target, ...args)
    }
    syncBuiltinESMExports()
    assert.throws(() => workset().resolve(['form']), error =>
      error.code === unavailable.code && error.cause?.code === 'EIO')
    const latestDir = path.join(root, 'paper-form', 'latest')
    const moved = path.join(root, 'paper-form', 'moved')
    let changed = false
    fs.readFileSync = function (target, ...args) {
      if (!changed && typeof target === 'number') {
        changed = true
        renameSync(latestDir, moved)
        renameSync(moved, latestDir)
      }
      return realReadFile(target, ...args)
    }
    syncBuiltinESMExports()
    assert.throws(() => workset().resolve(['form']), error =>
      error.code === unavailable.code && /changed during ownership inspection/.test(error.cause.message))
    assert.equal(changed, true)
  } finally {
    fs.readFileSync = realReadFile
    syncBuiltinESMExports()
  }

  // Out-of-band SQL invalidates even when another paper publishes successfully.
  const original = ownershipState(bank)
  bank.exec("UPDATE canonical_paper_publications SET is_current=is_current WHERE paper_id='paper-form'")
  assert.equal(ownershipState(bank).source_epoch, original.source_epoch)
  bank.exec("UPDATE canonical_paper_publications SET visibility='withdrawn' WHERE paper_id='paper-form'")
  version('paper-untouched', 'v1', asset('paper-untouched', ['new']))
  updatePaper('paper-untouched', () => canonical('paper-untouched', 'v1', 1))
  verifyPublishedOwnership(bank, root, 'paper-untouched')
  assert.equal(ownershipState(bank).source_epoch, original.source_epoch + 2)
  assert.equal(ownershipState(bank).verified_epoch, original.verified_epoch)
  assert.throws(() => workset().resolve(['new']), unavailable)
  reconcile()

  // A request cached the old current before entering the operation snapshot.
  // A separate writer changes it before BEGIN, then again during the snapshot.
  version('paper-race', 'v1', asset('paper-race', ['old']))
  updatePaper('paper-race', () => canonical('paper-race', 'v1', 1))
  version('paper-race', 'v2', asset('paper-race', ['newer']))
  version('paper-race', 'v3', asset('paper-race', ['newest']))
  const readDb = new DatabaseSync(file, { readOnly: true })
  let openedRequestDb
  try {
    await withPublicationReader(memberActor, () => {
      openedRequestDb = new DatabaseSync(file, { readOnly: true })
      return openedRequestDb
    }, { setHeader() {} }, () => {
      const cached = requestPublicationReader()
      assert.equal(cached.resolveReadablePublication('paper-race').version_name, 'v1')
      const switchTo = serial => updatePaper('paper-race', () => {
        bank.exec("UPDATE canonical_paper_publications SET is_current=0 WHERE paper_id='paper-race' AND is_current=1")
        canonical('paper-race', `v${serial}`, serial)
      })
      switchTo(2)
      withBankPublicationSnapshot(readDb, snapshot => {
        assert.notEqual(snapshot.reader, cached)
        assert.equal(requestPublicationReader().resolveReadablePublication('paper-race').version_name, 'v2')
        switchTo(3)
        assert.equal(withBankPublicationSnapshot(readDb, inner => inner), snapshot)
        const result = createGroupWorkingSet({ db: readDb, reader: snapshot.reader, root, useDbOnly: () => true }).resolve(['newer', 'newest'])
        assert.equal(result.get('newer').paperId, 'paper-race')
        assert.equal(result.has('newest'), false)
      })
      assert.equal(readDb.isTransaction, false)
      readDb.exec('BEGIN')
      assert.throws(() => withBankPublicationSnapshot(readDb, () => { throw new Error('abort borrowed read') }), /abort borrowed read/)
      assert.equal(readDb.isTransaction, true)
      readDb.exec('ROLLBACK')
      assert.throws(() => withBankPublicationSnapshot(readDb, () => { throw new Error('abort read') }), /abort read/)
      assert.throws(() => withBankPublicationSnapshot(readDb, () => Promise.resolve()), /synchronous/)
      let called = false
      assert.throws(() => withBankPublicationSnapshot(readDb, async () => { called = true }), /synchronous/)
      assert.equal(called, false)
      assert.equal(readDb.isTransaction, false)
      assert.equal(readDb.isOpen, true)
      assert.equal(openedRequestDb.isOpen, true)
    })
    assert.equal(openedRequestDb.isOpen, false)
  } finally { readDb.close() }

  // Cross-batch lookups count historical claim hits separately from the one
  // actual visible directory and one representation selected for it.
  for (let serial = 1; serial <= 32; serial += 1) {
    const versionName = `v${serial}`
    version('paper-history', versionName, asset('paper-history', ['cost-a', 'cost-b', 'cost-c']))
    canonical('paper-history', versionName, serial, 'public', Number(serial === 32))
  }
  const checks = ['db-no-option', 'db-blank', 'db-tab', 'db-valid', 'db-two', 'db-zero']
  for (const id of checks) group(id)
  question('q-no', 'db-no-option', 'stem', [])
  question('q-blank', 'db-blank', 'stem', ['   '])
  question('q-tab', 'db-tab', 'stem', ['\t'])
  question('q-valid', 'db-valid', 'stem', ['', 'valid'])
  question('q-two-a', 'db-two', 'stem', ['valid'])
  question('q-two-b', 'db-two', 'stem', [])
  for (let index = 0; index < 20; index += 1) {
    group(`unrelated-${index}`)
    question(`q-unrelated-${index}`, `unrelated-${index}`, 'unrelated', ['option'])
  }
  reconcile()
  const sql = []
  const plans = []
  let sqlExecuted = 0
  const measured = {
    prepare(query) {
      sql.push(query.trim().replace(/\s+/g, ' '))
      const stmt = bank.prepare(query)
      return {
        get(...args) {
          sqlExecuted += 1
          return stmt.get(...args)
        },
        all(...args) {
          sqlExecuted += 1
          if (!query.startsWith('PRAGMA')) {
            const plan = bank.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...args).map(row => row.detail)
            plans.push(...plan)
          }
          return stmt.all(...args)
        },
      }
    },
  }
  const measuredWorkset = workset(memberActor, { db: measured, reader: createPublicationReader(measured, memberActor) })
  const costs = measuredWorkset.resolve(['cost-a', 'cost-b', 'cost-c', 'asset-only', ...checks])
  assert.equal(costs.get('cost-c').paperId, 'paper-history')
  assert.equal(measuredWorkset.metrics.claimHits, 97)
  assert.equal(measuredWorkset.metrics.papers, 2)
  assert.equal(measuredWorkset.metrics.representations, 2)
  const counts = measuredWorkset.printRows(['cost-a', ...checks])
  assert.deepEqual(checks.map(id => counts.get(id).missing_option_count ?? 0), [1, 1, 0, 0, 1, 0])
  assert.equal(measuredWorkset.metrics.dbOnlyQuestions, 6)
  let optionsRead = 0
  bank.function('counted_trim', text => { optionsRead += 1; return text?.replace(/^ +| +$/g, '') ?? null })
  for (const id of checks) bank.prepare(dbOnlyPrintQuery([id]).replace('trim(o.content)', 'counted_trim(o.content)')).all(id)
  assert.equal(optionsRead, 5)
  const dbOnlyOptionVisits = optionsRead
  optionsRead = 0
  const oldCounts = bank.prepare(`
    SELECT g.id, COUNT(q.id) AS questions, SUM(CASE WHEN o.count IS NULL THEN 1 ELSE 0 END) AS missing
    FROM question_groups g LEFT JOIN questions q ON q.group_id=g.id
    LEFT JOIN (SELECT question_id, COUNT(*) AS count FROM options WHERE counted_trim(content) <> '' GROUP BY question_id) o ON o.question_id=q.id
    WHERE g.id LIKE 'db-%' GROUP BY g.id
  `).all()
  assert.deepEqual(checks.map(id => oldCounts.find(row => row.id === id).missing), [1, 1, 0, 0, 1, 1])
  assert.equal(oldCounts.find(row => row.id === 'db-zero').questions, 0)
  assert.equal(optionsRead, 25)
  for (const index of ['idx_paper_group_ownership_claims_group', 'idx_canonical_paper_publications_current', 'idx_questions_group', 'idx_options_question']) {
    assert(plans.some(detail => detail.includes(index)), `expected plan using ${index}: ${plans.join('; ')}`)
  }
  assert(plans.some(detail => detail.includes('SEARCH p USING COVERING INDEX') && detail.includes('paper_id=?')))
  assert(plans.some(detail => detail.includes('SEARCH highest USING INDEX') && detail.includes('paper_id=?')))
  assert(!plans.some(detail => /SCAN (claim|cover|current|o|highest|q)\b/.test(detail)))
  console.log(JSON.stringify({ sqlite: bank.prepare('SELECT sqlite_version() AS version').get().version,
    bankConnections: 1, sqlPrepared: sql.length, sqlExecuted, ...measuredWorkset.metrics,
    dbOnlyOptionVisits, oldAggregateOptionVisits: optionsRead, eqp: [...new Set(plans)] }, null, 2))
  // A registered source can have complete zero-claim coverage. It still
  // participates in integrity checks even when some other paper claims the group.
  const sourcePaper = 'paper-zero-source'
  const zeroSource = 'zero-source-target'
  group(zeroSource, `paper-assets/${sourcePaper}/versions/v1/paper-asset.json`)
  question('zero-source-question', zeroSource, 'Available DB question', ['A'])
  version(sourcePaper, 'v1', asset(sourcePaper, []))
  canonical(sourcePaper, 'v1', 1, 'public', 0)
  version(sourcePaper, 'v2', asset(sourcePaper, []))
  canonical(sourcePaper, 'v2', 2)
  reconcile()
  const onlySource = workset()
  assert.equal(onlySource.printRows([zeroSource]).get(zeroSource).question_count, 1)
  assert.equal(onlySource.metrics.claimHits, 0)
  assert.equal(onlySource.metrics.sourceBindings, 2)
  assert.equal(onlySource.metrics.journalPapers, 1)
  assert.equal(onlySource.metrics.representations, 0)
  const sourceMarker = write(sourcePaper, '.latest-swap.json', {})
  assert.throws(() => workset().printRows([zeroSource]), unavailable)
  rmSync(sourceMarker)
  bank.prepare("DELETE FROM paper_group_ownership_coverage WHERE paper_id=? AND version_name='v1'").run(sourcePaper)
  assert.throws(() => workset().printRows([zeroSource]), unavailable)
  const otherPaper = 'paper-other-claimant'
  version(otherPaper, 'v1', asset(otherPaper, [zeroSource]))
  canonical(otherPaper, 'v1', 1)
  reconcile()
  assert.equal(workset().resolve([zeroSource]).get(zeroSource).paperId, otherPaper)
  write(sourcePaper, '.latest-swap.json', {})
  assert.throws(() => workset().printRows([zeroSource]), unavailable)
  rmSync(sourceMarker)
  bank.prepare("UPDATE canonical_paper_publications SET visibility='staff' WHERE paper_id=? AND is_current=1").run(sourcePaper)
  reconcile()
  write(sourcePaper, '.latest-swap.json', {})
  const hiddenSource = workset()
  assert.equal(hiddenSource.hidden(zeroSource), true)
  assert.equal(hiddenSource.resolve([zeroSource]).size, 0)
  assert.equal(hiddenSource.metrics.journalPapers, 0)
  assert.throws(() => workset(ownerActor).resolve([zeroSource]), unavailable)
  rmSync(sourceMarker)
  group('external-db-only', 'paper-assets/unregistered-external/versions/v8/paper-asset.json')
  question('external-db-only-question', 'external-db-only', 'Available DB question', ['A'])
  assert.equal(workset().printRows(['external-db-only']).get('external-db-only').question_count, 1)
  version(sourcePaper, 'v1', asset(sourcePaper, ['historical-only']))
  reconcile()
  write(sourcePaper, '.latest-swap.json', {})
  assert.throws(() => workset(ownerActor).resolve(['historical-only']), unavailable)
  assert.equal(workset().resolve(['historical-only']).size, 0)
  rmSync(sourceMarker)
  console.log('PASS C=0, related historical, hidden and unregistered sources, and independent claimant')

  for (const disposition of ['parsed', 'ignored_invalid']) {
    const id = `paper-retiring-${disposition}`
    const previous = canonical(id, 'v1', 1)
    const latestPath = write(id, 'latest/paper-asset.json', disposition === 'parsed' ? asset(id, ['retiring']) : Buffer.from('{'))
    write(id, 'latest/canonical-paper-publication-ref-v1.json', previous)
    version(id, 'v2', asset(id, ['replacement']))
    reconcile()
    const selected = createPublicationReader(bank, memberActor).resolveReadablePublication(id)
    assert.equal(inspectBoundOwnership(root + '/', id, selected, { current: true }).disposition, disposition)
    assert.equal(inspectOfflineOwnership(path.relative(process.cwd(), root) + '/', id).disposition, disposition)
    const marker = path.join(root, id, '.proof-staging')
    const archive = path.join(root, id, 'versions/v1/paper-asset.json')
    for (const failAfterProof of [true, false]) {
      bank.exec('BEGIN IMMEDIATE')
      const before = beginOwnershipWrite(bank)
      const retirements = captureOwnershipSelectorChange(bank, root, id, before)
      bank.prepare('UPDATE canonical_paper_publications SET is_current=0 WHERE paper_id=?').run(id)
      canonical(id, 'v2', 2)
      renameSync(latestPath, marker)
      if (failAfterProof) {
        version(id, 'v1', asset(id, []))
        assert.throws(() => refreshPublishedOwnership(bank, root, id, before, retirements), /ownership drift/)
        bank.exec('ROLLBACK')
        rmSync(archive)
        renameSync(marker, latestPath)
      } else {
        refreshPublishedOwnership(bank, root, id, before, retirements)
        bank.exec('COMMIT')
        assert.equal(bank.prepare("SELECT disposition FROM paper_group_ownership_coverage WHERE paper_id=? AND version_name='v1'").get(id).disposition, 'absent')
        assert.equal(ownershipReady(ownershipState(bank)), true)
        rmSync(marker)
      }
    }
  }
  console.log('PASS selector retirements, reappearing archive rejection, and normalized asset roots')

  // The preflight refuses a caller-owned transaction, even before checking
  // markers. It neither releases a holder's lock nor mutates a reader snapshot.
  const contender = new DatabaseSync(file)
  const lockPaper = 'paper-zero-source'
  try {
    bank.exec('BEGIN IMMEDIATE')
    bank.prepare("UPDATE passages SET summary='still uncommitted' WHERE id=?").run(zeroSource)
    assert.throws(() => withPublicationJournalLock(bank, root, lockPaper, null, () => assert.fail()), /active transaction/)
    assert.equal(bank.isTransaction, true)
    assert.throws(() => contender.exec('BEGIN IMMEDIATE'), /database is locked/)
    bank.exec('ROLLBACK')
    assert.notEqual(contender.prepare('SELECT summary FROM passages WHERE id=?').get(zeroSource).summary, 'still uncommitted')

    contender.exec('BEGIN')
    contender.prepare('SELECT * FROM passages WHERE id=?').get(zeroSource)
    assert.throws(() => withPublicationJournalLock(contender, root, lockPaper, null, () => assert.fail()), /active transaction/)
    assert.equal(contender.isTransaction, true)
    contender.exec('ROLLBACK')

    withPublicationJournalLock(contender, root, lockPaper, null, () => {
      assert.equal(contender.isTransaction, true)
      assert.throws(() => bank.exec('BEGIN IMMEDIATE'), /database is locked/)
      writePublicationJournal(sourceMarker, { retained: true })
    })
    assert.equal(contender.isTransaction, false)
    assert.throws(() => withPublicationJournalLock(contender, root, lockPaper, null, () => assert.fail()), /Unresolved publication journal/)
    assert.equal(contender.isTransaction, false)
    assert.throws(() => writePublicationJournal(sourceMarker, {}), { code: 'EEXIST' })
    assert.equal(JSON.parse(readFileSync(sourceMarker)).retained, true)
    rmSync(sourceMarker)
  } finally { contender.close() }
  console.log('PASS bank-owned journal lock, caller transaction rejection, and exclusive creation')

  assert(existsSync(file))
} finally {
  bank.close()
  rmSync(temp, { recursive: true, force: true })
}
console.log('PASS paper group ownership SQLite, assets, snapshots, and bounded costs')
