// BUB-577: after a release changes the validator, the papers readers opened are validated ahead of
// them: most recently used first, one per process, only while the host is quiet.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { seedConfirmedCanonicalDraftFixture } from '../../scripts/lib/canonicalDraftE2eFixture.mjs'
import {
  canonicalValidationCacheState, canonicalVersionDirectory, createCapturingValidationCache, createFileSystemCanonicalPublicationStore,
  immutablePublicationSourceForConsumption, loadPaperForConsumptionSync,
} from './publication.mjs'
import { computeValidatorIdentity, readValidatedConsumption, readValidatedEntryFile, readValidatedEntryHeader, takeVersionFingerprint, validatedEntryPath, writeValidatedConsumption } from './validatedConsumptionCache.mjs'
import { runCanonicalValidationWorker } from './runCanonicalValidationWorker.mjs'
import { startValidatedCacheWarm, VALIDATED_CACHE_WARM, warmBlockedBy, warmNextValidatedEntry } from './validatedCacheWarm.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const root = mkdtempSync(path.join(tmpdir(), 'bub-577-'))
const bank = path.join(root, 'bank.sqlite')
const assets = path.join(root, 'assets')
const cacheDir = path.join(root, 'cache')
const papers = []
for (const paperId of readdirSync(path.join(repositoryRoot, 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store')).filter(name => name.startsWith('paper-')).sort()) {
  if (papers.length === 3) break
  try {
    seedConfirmedCanonicalDraftFixture({ repositoryRoot, bankDbPath: bank, paperAssetsDir: assets, paperId })
    papers.push(paperId)
  } catch { /* not every fixture seeds alone */ }
}
const db = new DatabaseSync(bank)
const store = createFileSystemCanonicalPublicationStore({ rootDir: assets, db })
const { identity } = computeValidatorIdentity()
const OLD = `sha256:${'0'.repeat(64)}`
test.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })

function place(paperId) {
  const request = { paperId, consumerId: 'screen' }
  const state = canonicalValidationCacheState(request, store, createCapturingValidationCache())
  return { request, state, versionDir: canonicalVersionDirectory(assets, state.ref), file: validatedEntryPath(cacheDir, state.ref, state.key) }
}
/** The entry an older release left for this paper, last used `daysAgo` days ago. */
function leaveOldEntry(paperId, daysAgo) {
  const { request, state, versionDir, file } = place(paperId)
  const before = takeVersionFingerprint(versionDir)
  const cache = createCapturingValidationCache()
  loadPaperForConsumptionSync(request, store, undefined, cache)
  const { consumption } = cache.captured()
  assert.equal(writeValidatedConsumption({ cacheDir, identity: OLD, cacheKey: state.key, ref: state.ref, request, versionDir, before, consumption,
    publicationSource: immutablePublicationSourceForConsumption(consumption), sourceAssetDigest: consumption.sourceAssetDigest ?? null }), 'written')
  const used = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)
  utimesSync(file, used, used)
  return { file, used }
}

test('the most recently used paper is validated first, and warming does not count as use', async () => {
  assert.equal(papers.length, 3)
  await sleep(2100) // past the racy window of freshly seeded files
  const [older, newer] = [leaveOldEntry(papers[0], 5), leaveOldEntry(papers[1], 1)]
  const first = warmNextValidatedEntry({ cacheDir, assetsDir: assets, db, identity })
  assert.ok(first.entry.startsWith(papers[1]))
  assert.equal(first.outcome, 'written')
  assert.equal(readValidatedEntryHeader(newer.file).identity, identity)
  assert.equal(readValidatedEntryHeader(older.file).identity, OLD)
  assert.ok(Math.abs(statSync(newer.file).mtimeMs - newer.used.getTime()) < 1000, 'keeps its place in the order')
  const { state, versionDir } = place(papers[1])
  assert.ok(readValidatedConsumption({ cacheDir, identity, cacheKey: state.key, ref: state.ref, versionDir }), 'a cold open is served from disk')
})

test('the script warms the next one in its own process, then says nothing is left', () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(repositoryRoot, 'scripts/warm-canonical-validated-cache.mjs'), ...args], {
    encoding: 'utf8', env: { ...process.env, QUESTION_BANK_CANONICAL_VALIDATED_CACHE: cacheDir, QUESTION_BANK_PAPER_ASSET_ROOT: assets, QUESTION_BANK_DB: bank },
  }).stdout.trim().split('\n').map(line => JSON.parse(line))
  const [start, result] = run()
  assert.deepEqual(start, { entry: result.entry }, 'named before the work, in case the process dies')
  assert.ok(result.entry.startsWith(papers[0]))
  assert.equal(result.outcome, 'written')
  assert.deepEqual(run(), [{ entry: null }])
})

test('a warmed entry equals the one the validation worker writes for the same request', async () => {
  const body = file => { const { writtenAt, ...rest } = readValidatedEntryFile(file); assert.ok(writtenAt); return rest }
  const { request, state, file } = place(papers[0])
  const warmed = body(file)
  rmSync(file)
  const written = await runCanonicalValidationWorker('bub-577', { rootDir: assets, request, refs: state.refs, includeSource: false, cacheDir, validatorIdentity: identity })
  assert.equal(written.persisted, 'written')
  assert.deepEqual(warmed, body(file))
})

test('a staff entry of a version that has a successor is passed over', () => {
  const { file } = leaveOldEntry(papers[2], 1)
  db.exec('BEGIN')
  try {
    const { request, state, versionDir } = place(papers[2])
    const versioned = { ...request, version: state.ref.versionName }
    const key = canonicalValidationCacheState(versioned, store, createCapturingValidationCache()).key
    const entry = JSON.parse(readFileSync(file, 'utf8').split('\n').slice(1).join('\n'))
    rmSync(file)
    assert.equal(writeValidatedConsumption({ cacheDir, identity: OLD, cacheKey: key, ref: state.ref, request: versioned, versionDir,
      before: takeVersionFingerprint(versionDir), consumption: entry.consumption, publicationSource: entry.publicationSource, sourceAssetDigest: null }), 'written')
    const columns = db.prepare('PRAGMA table_info(canonical_paper_publications)').all().map(column => column.name)
    const values = columns.map(name => ({ version_name: "'v99'", source_asset_version: '99', is_current: '0' })[name] ?? name)
    db.exec(`INSERT INTO canonical_paper_publications (${columns}) SELECT ${values} FROM canonical_paper_publications WHERE paper_id = '${papers[2]}'`)
    db.exec(`UPDATE canonical_paper_publications SET visibility = 'staff' WHERE paper_id = '${papers[2]}' AND version_name = '${state.ref.versionName}'`)
    assert.equal(warmNextValidatedEntry({ cacheDir, assetsDir: assets, db, identity }).outcome, 'superseded')
    db.exec(`UPDATE canonical_paper_publications SET visibility = 'public' WHERE paper_id = '${papers[2]}'`)
    assert.equal(warmNextValidatedEntry({ cacheDir, assetsDir: assets, db, identity }).outcome, 'written', 'an older public version can still be opened')
  } finally { db.exec('ROLLBACK') }
})

test('a paper that is no longer published is passed over, and a skipped entry is not tried again', () => {
  leaveOldEntry(papers[2], 1)
  db.exec('BEGIN')
  try {
    db.prepare('UPDATE canonical_paper_publications SET is_current = 0 WHERE paper_id = ?').run(papers[2])
    const result = warmNextValidatedEntry({ cacheDir, assetsDir: assets, db, identity })
    assert.ok(result.entry.startsWith(papers[2]))
    assert.equal(result.outcome, 'unpublished')
    assert.deepEqual(warmNextValidatedEntry({ cacheDir, assetsDir: assets, db, identity, skip: [result.entry] }), { entry: null })
  } finally { db.exec('ROLLBACK') }
})

test('a paper whose validation throws is reported as that paper, not as the whole run', () => {
  const broken = { prepare() { throw Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR' }) } }
  const started = []
  const result = warmNextValidatedEntry({ cacheDir, assetsDir: assets, db: broken, identity, onStart: entry => started.push(entry) })
  assert.equal(result.outcome, 'error')
  assert.equal(result.reason, 'ERR_SQLITE_ERROR')
  assert.deepEqual(started, [result.entry])
})

test('main-thread work, a busy host or short memory holds it back', () => {
  const quiet = { memory: () => null, load: () => 0.1 }
  const MB = 1024 ** 2
  assert.equal(warmBlockedBy(quiet), null)
  assert.equal(warmBlockedBy({ ...quiet, busy: () => 'publication' }), 'publication')
  assert.equal(warmBlockedBy({ ...quiet, load: () => 0.6 }), 'load')
  assert.equal(warmBlockedBy({ ...quiet, memory: () => ({ highBytes: 2800 * MB, anonBytes: 2100 * MB }) }), 'memory')
  assert.equal(warmBlockedBy({ ...quiet, memory: () => ({ highBytes: 2800 * MB, anonBytes: 1500 * MB }) }), null)
})

async function schedule({ results, blocked = [], env = {}, limits = {} }) {
  const calls = []
  const logs = []
  let running = 0
  const pass = startValidatedCacheWarm({ rootDir: repositoryRoot, env, limits: { ...VALIDATED_CACHE_WARM, firstDelayMs: 1, gapMs: 1, busyRetryMs: 1, ...limits },
    blockedBy: () => { const reason = blocked.shift() ?? null; if (reason instanceof Error) throw reason; return reason }, log: (event, fields) => logs.push({ event, ...fields }),
    spawnProcess: (_node, args) => {
      if (results[0] instanceof Error) throw results.shift()
      assert.equal(running += 1, 1, 'one at a time')
      calls.push(JSON.parse(args.at(-1)))
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} })
      const result = results.shift()
      setTimeout(() => { running -= 1; if (result) child.stdout.emit('data', `${JSON.stringify({ entry: result.entry })}\n${result.died ? '' : JSON.stringify(result)}\n`); child.emit('close', result && !result.died ? 0 : 1) }, 2)
      return child
    } })
  await sleep(120)
  pass.stop()
  return { calls, logs }
}

test('the pass runs one process at a time, waits while blocked, passes on what it tried and logs one line', async () => {
  const { calls, logs } = await schedule({ blocked: ['load', 'publication'], results: [{ entry: 'a', outcome: 'written' }, { entry: 'b', outcome: 'unpublished' }, { entry: null }] })
  assert.deepEqual(calls, [[], ['a'], ['a', 'b']])
  assert.equal(logs.length, 1)
  assert.deepEqual([logs[0].reason, logs[0].tried, logs[0].outcomes, logs[0].waited], ['done', 2, { written: 1, unpublished: 1 }, { load: 1, publication: 1 }])
})

test('it stops at its limit, when it waited too long, and does nothing when switched off', async () => {
  const endless = () => Array.from({ length: 50 }, (_, index) => ({ entry: String(index), outcome: 'written' }))
  assert.equal((await schedule({ results: endless(), limits: { papers: 3 } })).calls.length, 3)
  const late = await schedule({ results: endless(), blocked: Array(100).fill('load'), limits: { giveUpMs: 10 } })
  assert.deepEqual([late.calls.length, late.logs[0].reason], [0, 'gave-up'])
  for (const env of [{ QUESTION_BANK_CANONICAL_CACHE_WARM: 'off' }, { QUESTION_BANK_CANONICAL_VALIDATED_CACHE: 'off' }]) {
    assert.equal((await schedule({ results: endless(), env })).calls.length, 0)
  }
})

test('a check that throws counts as busy; a process that cannot start ends the pass, not the service', async () => {
  const locked = await schedule({ blocked: [Object.assign(new Error('database is locked'), { code: 'BUSY' })], results: [{ entry: null }] })
  assert.deepEqual([locked.logs[0].reason, locked.logs[0].waited], ['done', { 'check-failed': 1 }])
  const unstartable = await schedule({ results: [new Error('spawn EAGAIN')] })
  assert.deepEqual([unstartable.logs.length, unstartable.logs[0].reason], [1, 'failed: spawn EAGAIN'])
  // Out of file handles: spawn returns a child without pipes and reports the error a moment later.
  const logs = []
  const pass = startValidatedCacheWarm({ rootDir: repositoryRoot, env: {}, limits: { ...VALIDATED_CACHE_WARM, firstDelayMs: 1, gapMs: 1 }, blockedBy: () => null,
    log: (_event, fields) => logs.push(fields.reason), spawnProcess: () => {
      const child = Object.assign(new EventEmitter(), { kill() {} })
      setImmediate(() => child.emit('error', new Error('spawn EMFILE')))
      return child
    } })
  await sleep(30)
  pass.stop()
  assert.deepEqual(logs, ['spawn EMFILE', 'spawn EMFILE', 'failed'])
})

test('a process past its time is killed, and stopping the service ends the one under way', async () => {
  const hang = async (limits, ms) => {
    const killed = []
    const pass = startValidatedCacheWarm({ rootDir: repositoryRoot, env: {}, limits: { ...VALIDATED_CACHE_WARM, firstDelayMs: 1, ...limits }, blockedBy: () => null,
      spawnProcess: () => Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: signal => killed.push(signal) }) })
    await sleep(ms)
    pass.stop()
    return killed
  }
  assert.deepEqual(await hang({ timeoutMs: 5 }, 40), ['SIGKILL', 'SIGTERM'])
  assert.deepEqual(await hang({}, 40), ['SIGTERM'])
})

test('a paper the process dies on is passed over; two failures in a row end the pass', async () => {
  const ok = entry => ({ entry, outcome: 'written' })
  const died = entry => ({ entry, died: true })
  const once = await schedule({ results: [died('bad'), ok('a'), { entry: 'worse', outcome: 'error', reason: 'X' }, ok('b'), { entry: null }] })
  assert.deepEqual(once.calls.at(-1), ['bad', 'a', 'worse', 'b'])
  assert.equal(once.logs.at(-1).reason, 'done')
  assert.deepEqual(once.logs.at(-1).outcomes, { died: 1, written: 2, error: 1 })
  assert.deepEqual(once.logs.slice(0, 2).map(line => line.entry), ['bad', 'worse'])
  const twice = await schedule({ results: [died('a'), died('b'), ok('c')] })
  assert.deepEqual([twice.calls.length, twice.logs.at(-1).reason], [2, 'failed'])
  assert.equal((await schedule({ results: [] })).calls.length, 2, 'dying before naming a paper counts too')
})
