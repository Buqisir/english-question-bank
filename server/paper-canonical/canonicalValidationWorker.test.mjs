// BUB-503: a cold canonical validation runs in a worker and is admitted into the
// serving thread's validation cache only for the exact, unchanged version files.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { seedConfirmedCanonicalDraftFixture } from '../../scripts/lib/canonicalDraftE2eFixture.mjs'
import {
  canonicalValidationCacheStats,
  completeCanonicalPrepare,
  createCanonicalConsumerRuntime,
} from './consumerRuntime.mjs'
import {
  createCanonicalValidationCache,
  createFileSystemCanonicalPublicationStore,
  immutablePublicationSourceForConsumption,
  loadPaperForConsumptionSync,
} from './publication.mjs'
import { CANONICAL_VALIDATION_WORKER_LIMITS, runCanonicalValidationWorker } from './runCanonicalValidationWorker.mjs'
import { withPublicationReader } from './visibility.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const fixtureStore = path.join(repositoryRoot, 'test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store')
const root = mkdtempSync(path.join(tmpdir(), 'bub-503-'))
const bank = path.join(root, 'bank.sqlite')
const assets = path.join(root, 'assets')
const papers = []
for (const paperId of readdirSync(fixtureStore).filter(name => name.startsWith('paper-')).sort()) {
  if (papers.length === 4) break
  try {
    seedConfirmedCanonicalDraftFixture({ repositoryRoot, bankDbPath: bank, paperAssetsDir: assets, paperId })
    papers.push(paperId)
  } catch {}
}
const db = new DatabaseSync(bank)
test.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })

const runtime = () => createCanonicalConsumerRuntime({ rootDir: assets, db })
function referenceLoad(request) {
  const store = createFileSystemCanonicalPublicationStore({ rootDir: assets, db })
  let source = null
  const consumption = loadPaperForConsumptionSync(request, store, value => { source = value }, createCanonicalValidationCache())
  return { consumption, source }
}
function versionDir(paperId) {
  const versions = path.join(assets, paperId, 'versions')
  return path.join(versions, readdirSync(versions).sort().at(-1))
}

test('a cold paper is validated in the worker and the synchronous load then hits the cache', async () => {
  assert.ok(papers.length >= 3, `seeded ${papers.length} papers`)
  const paperId = papers[0]
  const plan = runtime().planPrepare({ paperId, consumerId: 'screen' })
  assert.ok(plan, 'a cold paper has a prepare plan')
  assert.equal(await completeCanonicalPrepare(plan), 'admitted')
  assert.equal(runtime().planPrepare({ paperId, consumerId: 'screen' }), null, 'nothing left to prepare')
  const before = canonicalValidationCacheStats()
  const consumption = runtime().load({ paperId, consumerId: 'screen' })
  const after = canonicalValidationCacheStats()
  assert.equal(after.hits, before.hits + 1)
  assert.equal(after.misses, before.misses)
  const reference = referenceLoad({ paperId, consumerId: 'screen' })
  assert.deepEqual(consumption, reference.consumption)
  assert.ok(Object.isFrozen(consumption) && Object.isFrozen(consumption.selections))
  assert.deepEqual(immutablePublicationSourceForConsumption(consumption),
    immutablePublicationSourceForConsumption(reference.consumption))
  assert.ok(Object.isFrozen(immutablePublicationSourceForConsumption(consumption)))
})

test('the screen source record comes back from the worker too', async () => {
  const paperId = papers[1]
  const plan = runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true })
  assert.equal(await completeCanonicalPrepare(plan), 'admitted')
  // A plain entry would not serve a caller that needs the source; this one does.
  assert.equal(runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true }), null)
  let source = null
  const before = canonicalValidationCacheStats()
  const consumption = runtime().load({ paperId, consumerId: 'screen' }, value => { source = value })
  assert.equal(canonicalValidationCacheStats().hits, before.hits + 1)
  const reference = referenceLoad({ paperId, consumerId: 'screen' })
  assert.deepEqual(consumption, reference.consumption)
  assert.ok(Buffer.isBuffer(source.sourceAsset))
  assert.ok(source.sourceAsset.equals(reference.source.sourceAsset))
  assert.deepEqual(source.compatibilityAsset, reference.source.compatibilityAsset)
  assert.equal(source.compatibilityIsSealed, reference.source.compatibilityIsSealed)
  assert.ok(Object.isFrozen(source))
})

test('files changed while the worker validated are never admitted', async () => {
  const paperId = papers[2]
  const plan = runtime().planPrepare({ paperId, consumerId: 'screen' })
  const outcome = await completeCanonicalPrepare(plan, {
    runWorker: async (key, job) => {
      const { runCanonicalValidationWorker } = await import('./runCanonicalValidationWorker.mjs')
      const result = await runCanonicalValidationWorker(key, job)
      const manifest = path.join(versionDir(paperId), 'canonical')
      const file = path.join(manifest, readdirSync(manifest)[0])
      utimesSync(file, new Date(), new Date(Date.now() - 86_400_000))
      return result
    },
  })
  assert.equal(outcome, 'stale')
  assert.ok(runtime().planPrepare({ paperId, consumerId: 'screen' }), 'still cold after a stale result')
  const before = canonicalValidationCacheStats()
  runtime().load({ paperId, consumerId: 'screen' })
  assert.equal(canonicalValidationCacheStats().misses, before.misses + 1, 'the synchronous load validated in full')
})

test('a failed or skipped worker leaves the paper to the synchronous load', async () => {
  const paperId = papers.at(-1)
  const plan = runtime().planPrepare({ paperId, consumerId: 'screen' })
  assert.equal(await completeCanonicalPrepare(plan, { runWorker: async () => null }), 'fallback')
  assert.equal(await completeCanonicalPrepare(plan, { runWorker: async () => ({ key: 'other', fingerprint: 'x', consumption: {} }) }), 'stale')
  assert.ok(runtime().planPrepare({ paperId, consumerId: 'screen' }))
  assert.equal(runtime().load({ paperId, consumerId: 'screen' }).disposition, 'ready')
})

test('a reader who may not open the paper never starts a validation', async () => {
  const paperId = papers.at(-1)
  db.prepare("UPDATE canonical_paper_publications SET visibility = 'staff' WHERE paper_id = ? AND is_current = 1").run(paperId)
  try {
    const student = { session: { role: 'member', accountKind: 'human' } }
    await withPublicationReader(student, () => new DatabaseSync(bank), { setHeader() {} }, async () => {
      assert.throws(() => runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true }), error => error.code === 'PUBLICATION_NOT_FOUND')
    })
    const owner = { session: { role: 'owner', accountKind: 'human' } }
    await withPublicationReader(owner, () => new DatabaseSync(bank), { setHeader() {} }, async () => {
      // Earlier tests cached a plain entry; a source-carrying entry is still cold here.
      assert.ok(runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true }), 'staff may prepare a cold staff paper')
      runtime().load({ paperId, consumerId: 'screen' }, () => {})
      assert.equal(runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true }), null)
    })
  } finally {
    db.prepare("UPDATE canonical_paper_publications SET visibility = 'public' WHERE paper_id = ? AND is_current = 1").run(paperId)
  }
})

test('an incomplete or foreign worker result is never cached', async () => {
  const paperId = papers[0] // cached plain by the first test; no source-carrying entry yet
  for (const damage of [
    result => { delete result.publicationSource },
    result => { result.publicationSource = { ...result.publicationSource, versionName: 'v999' } },
    result => { result.consumption = { ...result.consumption, publicationDigest: `sha256:${'0'.repeat(64)}` } },
    result => { result.source = { record: { sourceAsset: 'not bytes' }, byteLength: 1 } },
    result => { result.source = { ...result.source, record: { ...result.source.record, sourceAsset: result.source.record.sourceAsset.subarray(1) } } },
  ]) {
    const plan = runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true })
    assert.ok(plan, "still cold before each damaged result")
    const outcome = await completeCanonicalPrepare(plan, {
      runWorker: async (key, job) => {
        const result = await runCanonicalValidationWorker(key, job)
        damage(result)
        return result
      },
    })
    assert.equal(outcome, 'stale')
  }
  assert.ok(runtime().planPrepare({ paperId, consumerId: 'screen' }, { includeSource: true }), 'nothing was cached')
})

test('a full queue or a timed-out job answers null, so the caller validates synchronously', async () => {
  // papers[2] holds only a plain entry (third test), so a source-carrying plan is cold.
  const plan = runtime().planPrepare({ paperId: papers[2], consumerId: 'screen' }, { includeSource: true })
  assert.ok(plan)
  assert.equal(await runCanonicalValidationWorker(`${plan.key}-full`, plan.job, { ...CANONICAL_VALIDATION_WORKER_LIMITS, maxWaiting: 0 }), null)
  assert.equal(await runCanonicalValidationWorker(`${plan.key}-slow`, plan.job, { ...CANONICAL_VALIDATION_WORKER_LIMITS, timeoutMs: 1 }), null)
  // The pool recovers after a timed-out worker was retired.
  assert.equal(await completeCanonicalPrepare(plan), 'admitted')
  assert.equal(runtime().planPrepare({ paperId: papers[2], consumerId: 'screen' }, { includeSource: true }), null)
})
