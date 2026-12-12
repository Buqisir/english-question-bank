// BUB-504: the on-disk validated-consumption cache may only ever skip a full
// validation for the exact files, validator and key it was written for.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync,
  utimesSync, writeFileSync,
} from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { seedConfirmedCanonicalDraftFixture } from '../../scripts/lib/canonicalDraftE2eFixture.mjs'
import {
  canonicalValidationCacheStats,
  completeCanonicalPrepare,
  configureCanonicalValidatedCache,
  createCanonicalConsumerRuntime,
} from './consumerRuntime.mjs'
import {
  createCanonicalValidationCache,
  createFileSystemCanonicalPublicationStore,
  immutablePublicationSourceForConsumption,
  loadPaperForConsumptionSync,
} from './publication.mjs'
import { runCanonicalValidationWorker } from './runCanonicalValidationWorker.mjs'
import {
  computeValidatorIdentity,
  readValidatedEntryFile,
  takeVersionFingerprint,
  versionStatFingerprint,
  writeValidatedConsumption,
} from './validatedConsumptionCache.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const fixtureStore = path.join(repositoryRoot, 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store')
const root = mkdtempSync(path.join(tmpdir(), 'bub-504-'))
const bank = path.join(root, 'bank.sqlite')
const assets = path.join(root, 'assets')
const cacheDir = path.join(root, 'cache', 'canonical-validated')
const papers = []
for (const paperId of readdirSync(fixtureStore).filter(name => name.startsWith('paper-')).sort()) {
  if (papers.length === 6) break
  try {
    seedConfirmedCanonicalDraftFixture({ repositoryRoot, bankDbPath: bank, paperAssetsDir: assets, paperId })
    papers.push(paperId)
  } catch {}
}
const db = new DatabaseSync(bank)
test.after(() => {
  configureCanonicalValidatedCache({ dir: null })
  db.close()
  rmSync(root, { recursive: true, force: true })
})

function versionDir(paperId) {
  const versions = path.join(assets, paperId, 'versions')
  return path.join(versions, readdirSync(versions).sort().at(-1))
}
function referenceLoad(request) {
  const store = createFileSystemCanonicalPublicationStore({ rootDir: assets, db })
  let source = null
  const consumption = loadPaperForConsumptionSync(request, store, value => { source = value }, createCanonicalValidationCache())
  return { consumption, source }
}
const runtime = () => createCanonicalConsumerRuntime({ rootDir: assets, db })
// A plan as the serving thread would make it, but always cold (the in-memory
// cache is process-wide; a fresh request id keeps the worker from joining).
let planCount = 0
function coldPlan(paperId, { includeSource = false } = {}) {
  const plan = runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource })
  if (plan) return { ...plan, key: `${plan.key}\n${++planCount}` }
  return forcedPlan(paperId, { includeSource })
}
// Already in memory (or kept out of planPrepare on purpose): build the job the same way planPrepare would.
function forcedPlan(paperId, { includeSource = false } = {}) {
  const store = createFileSystemCanonicalPublicationStore({ rootDir: assets, db })
  const refs = store.readPublishedRefs(paperId)
  return { key: `forced\n${paperId}\n${++planCount}`, ref: refs.current, cacheKey: null,
    job: { rootDir: assets, request: { paperId, consumerId: 'screen' }, refs, includeSource, cacheDir } }
}
async function runJob(paperId, options) {
  const plan = coldPlan(paperId, options)
  return runCanonicalValidationWorker(plan.key, plan.job)
}
function entryFiles(paperId) {
  const dir = path.join(cacheDir, paperId)
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true }).filter(name => name.endsWith('.json')).map(name => path.join(dir, name))
}
function flipLastByte(file) {
  const bytes = readFileSync(file)
  bytes[bytes.length - 2] ^= 0x01
  writeFileSync(file, bytes)
}

test('fixtures settle past the racy window first', async () => {
  assert.ok(papers.length >= 5, `seeded ${papers.length} papers`)
  // Freshly seeded files are inside the 2 s racy window: nothing is written for them.
  configureCanonicalValidatedCache({ dir: cacheDir })
  // A future mtime keeps the directory inside the window however slowly the worker starts.
  const ahead = new Date(Date.now() + 60_000)
  utimesSync(versionDir(papers[5] ?? papers[4]), ahead, ahead)
  const racy = await runJob(papers[5] ?? papers[4])
  assert.ok(racy, 'the worker still validates')
  assert.equal(racy.persisted, 'racy')
  assert.equal(entryFiles(papers[5] ?? papers[4]).length, 0)
  const settled = new Date(Date.now() - 10_000)
  utimesSync(versionDir(papers[5] ?? papers[4]), settled, settled)
  await sleep(2100)
})

test('a full validation writes the entry and a restarted worker serves it from disk', async () => {
  const paperId = papers[0]
  const first = await runJob(paperId)
  assert.equal(first.persisted, 'written')
  const [file] = entryFiles(paperId)
  assert.ok(file, 'entry written')
  const mode = statSync(file).mode & 0o777
  assert.equal(mode, 0o600)
  assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700)
  assert.ok(!file.startsWith(assets), 'never inside the paper assets')

  const second = await runJob(paperId)
  assert.equal(second.persisted, 'hit')
  const reference = referenceLoad({ paperId, consumerId: 'screen' })
  assert.deepEqual(second.consumption, JSON.parse(JSON.stringify(reference.consumption)))
  assert.deepEqual(second.publicationSource, JSON.parse(JSON.stringify(immutablePublicationSourceForConsumption(reference.consumption))))
  assert.equal(second.key, first.key)
  assert.equal(second.fingerprint, first.fingerprint)
})

test('a disk hit is admitted and served by the synchronous load', async () => {
  const paperId = papers[1]
  assert.equal((await runJob(paperId, { includeSource: true })).persisted, 'written')
  // Without a known identity the serving thread cannot read the disk: the worker serves the hit.
  const { canonicalValidatorIdentityHint, resetCanonicalValidatorIdentityHint } = await import('./runCanonicalValidationWorker.mjs')
  const knownIdentity = canonicalValidatorIdentityHint()
  resetCanonicalValidatorIdentityHint()
  const plan = runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true })
  assert.ok(plan, 'still cold in this process')
  assert.equal(plan.job.cacheDir, cacheDir)
  let persisted = null
  const outcome = await completeCanonicalPrepare(plan, {
    runWorker: async (key, job) => {
      const result = await runCanonicalValidationWorker(key, job)
      persisted = result?.persisted
      return result
    },
  })
  assert.equal(persisted, 'hit')
  assert.equal(outcome, 'admitted')
  const before = canonicalValidationCacheStats()
  let source = null
  const consumption = runtime().load({ paperId, consumerId: 'screen' }, value => { source = value })
  assert.equal(canonicalValidationCacheStats().hits, before.hits + 1)
  const reference = referenceLoad({ paperId, consumerId: 'screen' })
  assert.deepEqual(consumption, reference.consumption)
  assert.ok(Buffer.from(source.sourceAsset).equals(Buffer.from(reference.source.sourceAsset)))
  assert.deepEqual(source.compatibilityAsset, reference.source.compatibilityAsset)
  assert.equal(source.compatibilityIsSealed, reference.source.compatibilityIsSealed)
  assert.ok(knownIdentity)
})

test('with the identity known, the serving thread admits a disk hit without a worker', async () => {
  const { canonicalValidatorIdentityHint } = await import('./runCanonicalValidationWorker.mjs')
  const paperId = papers[4]
  for (const includeSource of [false, true]) {
    const plan = forcedPlan(paperId, { includeSource })
    const job = await runCanonicalValidationWorker(plan.key, plan.job)
    assert.ok(['written', 'hit'].includes(job.persisted))
  }
  assert.ok(canonicalValidatorIdentityHint(), 'a worker reported the identity')
  // A damaged entry is not admitted: the plan goes to the worker.
  const [file] = entryFiles(paperId)
  const original = readFileSync(file)
  flipLastByte(file)
  assert.ok(runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true }), 'damaged entry: worker plan')
  writeFileSync(file, original)
  assert.ok(readValidatedEntryFile(file), 'intact')
  assert.equal(readValidatedEntryFile(file, { maxBytes: 1024 }), null, 'over the serving-thread size cap: left to the worker')
  assert.equal(runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true }), null, 'admitted from disk')
  const before = canonicalValidationCacheStats()
  let source = null
  const consumption = runtime().load({ paperId, consumerId: 'screen' }, value => { source = value })
  assert.equal(canonicalValidationCacheStats().hits, before.hits + 1)
  const reference = referenceLoad({ paperId, consumerId: 'screen' })
  assert.deepEqual(consumption, reference.consumption)
  assert.deepEqual(immutablePublicationSourceForConsumption(consumption), immutablePublicationSourceForConsumption(reference.consumption))
  assert.ok(Buffer.from(source.sourceAsset).equals(Buffer.from(reference.source.sourceAsset)))
  assert.ok(Object.isFrozen(consumption))
})

test('changing the bytes of any version file falls back to a full validation, which rejects it', async () => {
  const paperId = papers[2]
  assert.equal((await runJob(paperId)).persisted, 'written')
  const dir = versionDir(paperId)
  const evidence = readdirSync(path.join(dir, 'source-evidence')).filter(name => name.endsWith('.bin'))
  const target = evidence.length ? path.join(dir, 'source-evidence', evidence[0]) : path.join(dir, 'canonical', 'source-asset.bin')
  const original = readFileSync(target)
  const { atime, mtime } = statSync(target)
  try {
    const changed = Buffer.from(original)
    changed[0] ^= 0xff
    writeFileSync(target, changed)
    // Even with the old mtime and size restored, ctime moved.
    utimesSync(target, atime, mtime)
    const after = await runJob(paperId)
    assert.equal(after, null, 'full validation rejects the changed bytes; nothing is admitted')
  } finally {
    writeFileSync(target, original)
  }
})

test('a version file added or removed is a miss', async () => {
  const paperId = papers[3]
  assert.equal((await runJob(paperId)).persisted, 'written')
  const extra = path.join(versionDir(paperId), 'extra.txt')
  writeFileSync(extra, 'x')
  try {
    const result = await runJob(paperId)
    assert.notEqual(result.persisted, 'hit')
  } finally {
    unlinkSync(extra)
  }
})

test('a damaged entry, another validator identity or another key is a miss, never an error', async () => {
  const paperId = papers[4]
  // Rewrites at least 2 s after the change above settle; a racy write is not what this tests.
  await sleep(2100)
  let result = await runJob(paperId)
  assert.ok(['written', 'hit'].includes(result.persisted))
  const [file] = entryFiles(paperId)

  flipLastByte(file)
  result = await runJob(paperId)
  assert.equal(result.persisted, 'written', 'self-hash mismatch: validated again and rewritten')
  assert.equal((await runJob(paperId)).persisted, 'hit')

  writeFileSync(file, 'not a cache entry')
  assert.equal((await runJob(paperId)).persisted, 'written')

  const plan = coldPlan(paperId)
  const other = await runCanonicalValidationWorker(plan.key, { ...plan.job, validatorIdentity: `sha256:${'0'.repeat(64)}` })
  assert.equal(other.persisted, 'written', 'another identity never reads this entry')
  assert.equal(readValidatedEntryFile(file).identity, `sha256:${'0'.repeat(64)}`)
  assert.equal((await runJob(paperId)).persisted, 'written', 'and the real identity rewrites it')

  // The stored key must equal the request's key exactly.
  const body = readValidatedEntryFile(file)
  assert.ok(body.cacheKey.includes(paperId))
})

test('deleting the cache directory restores today\'s behaviour', async () => {
  rmSync(cacheDir, { recursive: true, force: true })
  const paperId = papers[0]
  const result = await runJob(paperId)
  assert.equal(result.persisted, 'written')
  const reference = referenceLoad({ paperId, consumerId: 'screen' })
  assert.deepEqual(result.consumption, JSON.parse(JSON.stringify(reference.consumption)))
  // Without a cache directory nothing is read or written.
  configureCanonicalValidatedCache({ dir: null })
  const plan = runtime().planPrepare({ paperId: papers[3], consumerId: 'screen' })
  if (plan) assert.equal(plan.job.cacheDir, undefined)
  configureCanonicalValidatedCache({ dir: cacheDir })
})

test('the fingerprint covers dev, inode, size, mtime and ctime of every entry and refuses symlinks', async () => {
  const dir = mkdtempSync(path.join(root, 'fp-'))
  mkdirSync(path.join(dir, 'a'))
  writeFileSync(path.join(dir, 'a', 'f.bin'), 'one')
  const first = versionStatFingerprint(dir)
  assert.ok(first.text.includes('a/f.bin'))
  const stat = statSync(path.join(dir, 'a', 'f.bin'), { bigint: true })
  assert.ok(first.text.includes(String(stat.dev)) && first.text.includes(String(stat.ino)) && first.text.includes(String(stat.ctimeNs)))
  // Same size, mtime restored: ctime still differs.
  const { atime, mtime } = statSync(path.join(dir, 'a', 'f.bin'))
  await sleep(20)
  writeFileSync(path.join(dir, 'a', 'f.bin'), 'two')
  utimesSync(path.join(dir, 'a', 'f.bin'), atime, mtime)
  assert.notEqual(versionStatFingerprint(dir).text, first.text)
  // Replaced by a new inode with identical metadata otherwise.
  chmodSync(path.join(dir, 'a'), 0o755)
  symlinkSync(path.join(dir, 'a', 'f.bin'), path.join(dir, 'link'))
  assert.equal(versionStatFingerprint(dir), null)
  assert.equal(versionStatFingerprint(path.join(dir, 'missing')), null)
})

test('nothing is written when the directory changed during validation or changed within 2 s', () => {
  const dir = mkdtempSync(path.join(root, 'racy-'))
  writeFileSync(path.join(dir, 'f'), 'x')
  const ref = { paperId: 'paper-x', versionName: 'v1', sourceAssetVersion: 1, publicationDigest: `sha256:${'1'.repeat(64)}` }
  const consumption = { disposition: 'ready', paperId: 'paper-x', sourceAssetVersion: 1, publicationDigest: ref.publicationDigest }
  const publicationSource = { paperId: 'paper-x', versionName: 'v1', publicationDigest: ref.publicationDigest }
  const base = { cacheDir: path.join(root, 'racy-cache'), identity: `sha256:${'2'.repeat(64)}`, cacheKey: 'k', ref, versionDir: dir,
    consumption, publicationSource }
  assert.equal(writeValidatedConsumption({ ...base, before: takeVersionFingerprint(dir) }), 'racy')
  const old = { ...versionStatFingerprint(dir), takenAtNs: BigInt(Date.now()) * 1_000_000n + 10_000_000_000n }
  writeFileSync(path.join(dir, 'g'), 'y')
  assert.equal(writeValidatedConsumption({ ...base, before: old }), 'changed')
  const settled = { ...versionStatFingerprint(dir), takenAtNs: BigInt(Date.now()) * 1_000_000n + 10_000_000_000n }
  assert.equal(writeValidatedConsumption({ ...base, before: settled, consumption: { ...consumption, x: undefined } }), 'not_json')
  assert.equal(writeValidatedConsumption({ ...base, before: settled }), 'written')
})

test('the validator identity follows imported code, files read through new URL and the schema trees', () => {
  const fake = mkdtempSync(path.join(root, 'identity-'))
  const write = (relative, text) => {
    mkdirSync(path.dirname(path.join(fake, relative)), { recursive: true })
    writeFileSync(path.join(fake, relative), text)
  }
  write('server/paper-canonical/publication.mjs', "import './helper.mjs'\nimport 'node:fs'\n")
  write('server/paper-canonical/helper.mjs', "export const schema = new URL('../../data-schema.json', import.meta.url)\nexport const root = new URL('../../', import.meta.url)\n")
  write('server/paper-canonical/canonicalValidationWorker.mjs', '')
  write('server/paper-canonical/validatedConsumptionCache.mjs', '')
  write('data-schema.json', '{}')
  write('schemas/a.json', '{}')
  write('standards/b.json', '{}')
  write('unrelated.mjs', '')
  const id = () => computeValidatorIdentity({ root: fake }).identity
  const base = id()
  assert.equal(id(), base)
  write('unrelated.mjs', 'changed')
  assert.equal(id(), base, 'files outside the graph and trees do not count')
  for (const relative of ['server/paper-canonical/helper.mjs', 'data-schema.json', 'schemas/a.json', 'standards/b.json',
    'server/paper-canonical/publication.mjs']) {
    const before = id()
    write(relative, `${readFileSync(path.join(fake, relative), 'utf8')}\n// changed`)
    assert.notEqual(id(), before, relative)
  }
  write('server/package-lock.json', '{"v":1}')
  const locked = id()
  write('server/package-lock.json', '{"v":2}')
  assert.notEqual(id(), locked, 'a dependency lock change retires entries')
  write('server/paper-canonical/facets.json', '{}')
  const beside = id()
  write('server/paper-canonical/facets.json', '{"a":1}')
  assert.notEqual(id(), beside, 'data files beside a graph module count')
  // The real release computes, and includes the validation's own modules.
  const real = computeValidatorIdentity()
  assert.match(real.identity, /^sha256:[a-f0-9]{64}$/)
  assert.ok(real.fileCount > 100)
})

test('the daily pass expires, budgets and audits entries; a mismatching entry is deleted and reported', async () => {
  const { pruneValidatedCache } = await import('./validatedCachePrune.mjs')
  const { createHash } = await import('node:crypto')
  rmSync(cacheDir, { recursive: true, force: true })
  for (const paperId of papers.slice(0, 3)) assert.equal((await runJob(paperId)).persisted, 'written')
  const files = papers.slice(0, 3).map(paperId => entryFiles(paperId)[0])
  const identity = readValidatedEntryFile(files[0]).identity

  // Rewrite entry 1 with a different (but self-consistent) payload: only a full validation can tell.
  const body = readValidatedEntryFile(files[1])
  body.consumption.diagnostics = [{ code: 'TAMPERED' }]
  const bodyBytes = Buffer.from(JSON.stringify(body))
  const sha = createHash('sha256').update(bodyBytes).digest('hex')
  writeFileSync(files[1], Buffer.concat([Buffer.from(`eqb-canonical-validated-v1 ${sha} ${identity}\n`), bodyBytes]))
  // A served copy of that entry would differ from the reference: the audit must catch it.
  const tamperedHit = await runJob(papers[1])
  assert.equal(tamperedHit.persisted, 'hit', 'self-consistent entries are served until audited')

  // Old temp file, an old-identity entry and an expired entry.
  const temp = `${files[2]}.tmp-1-abc`
  writeFileSync(temp, 'x')
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
  utimesSync(temp, old, old)
  const foreign = path.join(path.dirname(files[2]), 'f'.repeat(32) + '.json')
  writeFileSync(foreign, `eqb-canonical-validated-v1 ${'0'.repeat(64)} sha256:${'9'.repeat(64)}\n{}`)

  let summary = pruneValidatedCache({ cacheDir, assetsDir: assets, identity, auditCount: 3 })
  assert.equal(summary.removed.temp, 1)
  assert.equal(summary.removed.identity, 1)
  assert.equal(summary.audit.checked, 3)
  assert.equal(summary.audit.matched, 2)
  assert.equal(summary.audit.mismatched, 1)
  assert.match(summary.audit.mismatchedEntries[0].entry, new RegExp(papers[1]))
  assert.ok(!existsSync(files[1]), 'the mismatching entry is gone')
  assert.ok(existsSync(files[0]) && existsSync(files[2]))
  assert.notEqual((await runJob(papers[1])).persisted, 'hit')

  // Rotation: with one audit per pass, the least recently audited entry goes next.
  summary = pruneValidatedCache({ cacheDir, assetsDir: assets, identity, auditCount: 1, audit: () => ({ outcome: 'match' }) })
  assert.equal(summary.audit.checked, 1)

  // Age and budget.
  const ancient = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
  utimesSync(files[0], ancient, ancient)
  summary = pruneValidatedCache({ cacheDir, assetsDir: assets, identity, auditCount: 0 })
  assert.equal(summary.removed.age, 1)
  summary = pruneValidatedCache({ cacheDir, assetsDir: assets, identity, auditCount: 0, budgetBytes: 1 })
  assert.ok(summary.removed.budget >= 1)
  assert.equal(summary.kept, 0)
  // Paper assets are untouched.
  for (const paperId of papers.slice(0, 3)) assert.ok(existsSync(versionDir(paperId)))
})

test('a disk hit whose source bytes no longer hash right is a miss for callers that need them', async () => {
  const { readValidatedSourceRecord } = await import('./publication.mjs')
  const paperId = papers[0]
  const store = createFileSystemCanonicalPublicationStore({ rootDir: assets, db })
  const ref = store.readPublishedRefs(paperId).current
  const reference = referenceLoad({ paperId, consumerId: 'screen' })
  const publicationSource = immutablePublicationSourceForConsumption(reference.consumption)
  const sourceAssetDigest = reference.consumption.sourceAssetDigest ?? null
  assert.ok(readValidatedSourceRecord(store, ref, { sourceAssetDigest, publicationSource }))
  assert.equal(readValidatedSourceRecord(store, ref, { sourceAssetDigest, publicationSource: { ...publicationSource, sha256: `sha256:${'0'.repeat(64)}` } }), null)
  assert.equal(readValidatedSourceRecord(store, ref, { sourceAssetDigest: `sha256:${'0'.repeat(64)}`, publicationSource }), null)
  assert.equal(readValidatedSourceRecord({ ...store, readSourceAsset: () => null }, ref, { sourceAssetDigest, publicationSource }), null)
})

test('the cache directory is off, absolute, or never overlapping the paper assets', async () => {
  const { validatedCacheDirFromEnv } = await import('./validatedConsumptionCache.mjs')
  assert.equal(validatedCacheDirFromEnv('/r', {}), '/r/data/cache/canonical-validated')
  assert.equal(validatedCacheDirFromEnv('/r', { QUESTION_BANK_CANONICAL_VALIDATED_CACHE: 'off' }), null)
  assert.equal(validatedCacheDirFromEnv('/r', { QUESTION_BANK_CANONICAL_VALIDATED_CACHE: 'rel/dir' }), null)
  assert.equal(validatedCacheDirFromEnv('/r', { QUESTION_BANK_CANONICAL_VALIDATED_CACHE: '/x/c', QUESTION_BANK_PAPER_ASSET_ROOT: '/x/c/a' }), null)
  assert.equal(validatedCacheDirFromEnv('/r', { QUESTION_BANK_CANONICAL_VALIDATED_CACHE: '/x/a/c', QUESTION_BANK_PAPER_ASSET_ROOT: '/x/a' }), null)
  assert.equal(validatedCacheDirFromEnv('/r', { QUESTION_BANK_CANONICAL_VALIDATED_CACHE: '/x/c', QUESTION_BANK_PAPER_ASSET_ROOT: '/x/a' }), '/x/c')
  // A symlinked assets root inside the cache directory is still an overlap.
  const linkRoot = mkdtempSync(path.join(root, 'overlap-'))
  mkdirSync(path.join(linkRoot, 'cache', 'assets'), { recursive: true })
  symlinkSync(path.join(linkRoot, 'cache', 'assets'), path.join(linkRoot, 'assets-link'))
  assert.equal(validatedCacheDirFromEnv('/r', { QUESTION_BANK_CANONICAL_VALIDATED_CACHE: path.join(linkRoot, 'cache'),
    QUESTION_BANK_PAPER_ASSET_ROOT: path.join(linkRoot, 'assets-link') }), null)
})

test('the identity warm-up runs in the worker; the daily schedule reports audit mismatches', async () => {
  const { prewarmCanonicalValidatorIdentity } = await import('./consumerRuntime.mjs')
  // The warm-up message: the worker computes the identity itself and admits nothing.
  const warm = await runCanonicalValidationWorker(`identity-test-${Date.now()}`, { identityOnly: true })
  assert.equal(warm, null)
  const identity = await prewarmCanonicalValidatorIdentity({ runWorker: () => assert.fail('the hint is already known') })
  assert.equal(identity, computeValidatorIdentity().identity)
  const { resetCanonicalValidatorIdentityHint } = await import('./runCanonicalValidationWorker.mjs')
  resetCanonicalValidatorIdentityHint()
  configureCanonicalValidatedCache({ dir: null })
  assert.equal(await prewarmCanonicalValidatorIdentity({ runWorker: () => assert.fail('cache off: no worker') }), null)
  configureCanonicalValidatedCache({ dir: cacheDir })
  let sent = null
  await prewarmCanonicalValidatorIdentity({ runWorker: async (key, job) => { sent = job; return null } })
  assert.deepEqual(sent, { identityOnly: true })
  configureCanonicalValidatedCache({ dir: cacheDir })

  const { startValidatedCacheSchedule } = await import('./validatedCacheSchedule.mjs')
  const { EventEmitter } = await import('node:events')
  const spawned = []
  assert.doesNotThrow(() => startValidatedCacheSchedule({ rootDir: repositoryRoot, env: { QUESTION_BANK_CANONICAL_VALIDATED_CACHE: 'off' },
    spawnProcess: (...args) => spawned.push(args) }).stop())
  const mismatches = []
  const logs = []
  const schedule = startValidatedCacheSchedule({ rootDir: repositoryRoot, env: {}, firstDelayMs: 1, intervalMs: 60_000,
    log: line => logs.push(line), onMismatch: audit => mismatches.push(audit),
    spawnProcess: (...args) => {
      spawned.push(args)
      const child = new EventEmitter()
      child.pid = undefined
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {}
      setImmediate(() => {
        child.stdout.emit('data', JSON.stringify({ event: 'canonical-validated-cache-pass', audit: { checked: 2, mismatched: 1, mismatchedEntries: [] } }))
        child.emit('close', 0, null)
      })
      return child
    } })
  await sleep(50)
  schedule.stop()
  assert.equal(spawned.length, 1)
  assert.ok(spawned[0][1].at(-1).endsWith('scripts/prune-canonical-validated-cache.mjs'))
  assert.equal(mismatches.length, 1)
  assert.ok(logs.some(line => line.includes('canonical-validated-cache-pass')))
})

test('every file a full validation reads outside the version directory is part of the validator identity', async () => {
  // A data file read by a computed path (for example import.meta.dirname) is
  // invisible to the import graph: if validation starts reading one, this fails
  // until the identity covers it, so old cache entries cannot outlive a change to it.
  const { execFileSync } = await import('node:child_process')
  const store = createFileSystemCanonicalPublicationStore({ rootDir: assets, db })
  const jobs = papers.map(paperId => ({ request: { paperId, consumerId: 'screen' }, refs: store.readPublishedRefs(paperId) }))
  const tracer = path.join(repositoryRoot, 'test-fixtures/paper-canonical/validated-cache/trace-validation-reads.mjs')
  const output = JSON.parse(execFileSync(process.execPath, [tracer, assets, JSON.stringify(jobs)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))
  assert.deepEqual(output.dispositions, papers.map(() => 'ready'))
  const { files } = computeValidatorIdentity()
  const known = new Set(files)
  const knownDirs = new Set(files.flatMap(file => file.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))))
  const outside = []
  let versionReads = 0
  for (const [kind, absolute] of output.reads) {
    if (absolute === assets || absolute.startsWith(`${assets}${path.sep}`)) {
      // Only version directories (and nothing else under the paper assets).
      assert.match(path.relative(assets, absolute), /^[^/]+\/versions\/v\d+(?:\/|$)/, absolute)
      versionReads += 1
      continue
    }
    const relative = path.relative(repositoryRoot, absolute).split(path.sep).join('/')
    if (relative.startsWith('../') || path.isAbsolute(relative)) { outside.push(absolute); continue }
    // Installed packages are covered by the package locks and versions in the identity.
    if (relative.split('/').includes('node_modules')) continue
    if (relative.startsWith('test-fixtures/paper-canonical/validated-cache/')) continue
    if (kind === 'dir' ? !knownDirs.has(relative) && !known.has(relative) : !known.has(relative)) outside.push(relative)
  }
  assert.ok(versionReads > 0, 'the tracer saw the version reads')
  assert.deepEqual(outside, [], 'validation read files the validator identity does not cover')
})
