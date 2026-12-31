#!/usr/bin/env node
// 草稿卷提速第 2 步 (BUB-361): the per-process cache of validated canonical
// publications must hand out exactly what a fresh validation would, and must
// revalidate as soon as anything in the selected version directory changes.
//
// Checks:
//  1. A runtime load equals an uncached loadPaperForConsumptionSync result
//     (deep equality) for every seeded paper and both draft consumers.
//  2. A repeated load is a cache hit: the same frozen object, with its
//     publication source provenance still attached.
//  3. A composed two-paper draft resolves identically from cache hits.
//  4. Group projections from the frozen consumption equal projections from an
//     unfrozen deep copy, and repeated projections share one frozen result.
//  5. Rewriting a file in the version directory (same bytes) forces a full
//     revalidation; corrupting one makes the load fail instead of serving the
//     cached result; restoring it serves a fresh, equal result.
import assert from 'node:assert/strict'
import './lib/reviewTestLockRoot.mjs'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { seedConfirmedCanonicalDraftFixture } from './lib/canonicalDraftE2eFixture.mjs'
import {
  canonicalValidationCacheStats,
  createCanonicalConsumerRuntime,
} from '../server/paper-canonical/consumerRuntime.mjs'
import {
  createCanonicalValidationCache,
  createFileSystemCanonicalPublicationStore,
  immutablePublicationSourceForConsumption,
  loadPaperForConsumptionSync,
} from '../server/paper-canonical/publication.mjs'
import {
  projectCanonicalConsumerGroup,
  selectedFamilyContractIdForGroup,
} from '../shared/paper-canonical/consumerProjection.mjs'

const repositoryRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-validation-cache-'))
const bankDbPath = path.join(tempRoot, 'question-bank.sqlite')
const paperAssetsDir = path.join(tempRoot, 'paper-assets')
const PAPERS = ['paper-2026-i', 'paper-2024-i']
const CONSUMERS = ['print_pdf', 'screen']

function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? filesUnder(full) : [full]
  })
}

function deeplyFrozen(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value) || ArrayBuffer.isView(value)) return true
  if (!Object.isFrozen(value)) return false
  seen.add(value)
  return Object.values(value).every(child => deeplyFrozen(child, seen))
}

let failures = 0
function check(label, action) {
  try {
    action()
    console.log(`  ok  ${label}`)
  } catch (error) {
    failures += 1
    console.error(`  FAIL ${label}\n       ${error.stack || error}`)
  }
}

try {
  const groupsByPaper = new Map()
  for (const paperId of PAPERS) {
    const { groupIds } = seedConfirmedCanonicalDraftFixture({ repositoryRoot, bankDbPath, paperAssetsDir, paperId })
    groupsByPaper.set(paperId, groupIds)
  }
  const db = new DatabaseSync(bankDbPath, { readOnly: true })
  const runtime = () => createCanonicalConsumerRuntime({ rootDir: paperAssetsDir, db })
  const uncached = (paperId, consumerId) => loadPaperForConsumptionSync(
    { paperId, consumerId }, createFileSystemCanonicalPublicationStore({ rootDir: paperAssetsDir, db }))

  console.log('1-2. cached loads equal fresh validation')
  for (const paperId of PAPERS) {
    for (const consumerId of CONSUMERS) {
      check(`${paperId} ${consumerId}`, () => {
        const before = canonicalValidationCacheStats()
        const first = runtime().load({ paperId, consumerId })
        const second = runtime().load({ paperId, consumerId })
        const after = canonicalValidationCacheStats()
        assert.equal(second, first, 'repeated load must return the cached object')
        assert.equal(after.hits - before.hits >= 1, true, 'repeated load must be a cache hit')
        assert.ok(deeplyFrozen(first), 'cached consumption must be deeply frozen')
        const fresh = uncached(paperId, consumerId)
        assert.equal(fresh.disposition, 'ready')
        assert.notEqual(fresh, first)
        assert.ok(isDeepStrictEqual(plain(first), plain(fresh)), 'cached and fresh consumptions differ')
        const source = immutablePublicationSourceForConsumption(second)
        assert.ok(source, 'cache hit lost its publication source provenance')
        assert.ok(isDeepStrictEqual(plain(source), plain(immutablePublicationSourceForConsumption(fresh))))
      })
    }
  }

  // B8 (health check 2026-12-09): the paper open needs the validated Screen
  // source too; it used to bypass the cache and revalidate every open.
  console.log('2b. callers that need the validated source are served from cache with that source')
  for (const paperId of PAPERS) {
    check(`${paperId} screen with source`, () => {
      const sources = []
      const freshSources = []
      const before = canonicalValidationCacheStats()
      const first = runtime().load({ paperId, consumerId: 'screen' }, source => sources.push(source))
      const second = runtime().load({ paperId, consumerId: 'screen' }, source => sources.push(source))
      const after = canonicalValidationCacheStats()
      assert.equal(second, first)
      assert.equal(sources.length, 2, 'every caller receives the validated source')
      assert.equal(after.hits - before.hits >= 1, true, 'a caller needing the source is a cache hit once one is kept')
      assert.equal(sources[1], sources[0], 'the kept source record is shared')
      assert.ok(deeplyFrozen(sources[0].compatibilityAsset ?? null), 'a shared compatibility asset is frozen')
      const fresh = loadPaperForConsumptionSync({ paperId, consumerId: 'screen' },
        createFileSystemCanonicalPublicationStore({ rootDir: paperAssetsDir, db }), source => freshSources.push(source))
      assert.equal(fresh.disposition, 'ready')
      assert.ok(Buffer.from(sources[0].sourceAsset).equals(Buffer.from(freshSources[0].sourceAsset)), 'cached source bytes differ')
      assert.ok(isDeepStrictEqual(plain(sources[0].compatibilityAsset ?? null), plain(freshSources[0].compatibilityAsset ?? null)))
      assert.equal(sources[0].compatibilityIsSealed, freshSources[0].compatibilityIsSealed)
    })
  }
  check('source records stay within their byte budget; entries without one never serve a source caller', () => {
    const cache = createCanonicalValidationCache({ maxEntries: 4, maxSourceBytes: 10 })
    cache.set('a', 'f', { id: 'a' }, { record: { id: 'source-a' }, byteLength: 6 })
    assert.deepEqual(cache.get('a', 'f', { requireSource: true }), { consumption: { id: 'a' }, source: { id: 'source-a' } })
    cache.set('b', 'f', { id: 'b' }, { record: { id: 'source-b' }, byteLength: 6 })
    assert.equal(cache.get('a', 'f', { requireSource: true }), null, 'over budget, the older source record is dropped')
    assert.deepEqual(cache.get('a', 'f'), { id: 'a' }, 'its consumption stays for callers without a source')
    assert.equal(cache.stats().sourceBytes, 6)
    cache.set('c', 'f', { id: 'c' }, { record: { id: 'huge' }, byteLength: 11 })
    assert.equal(cache.get('c', 'f', { requireSource: true }), null, 'a record larger than the budget is never kept')
    cache.set('b', 'f', { id: 'b' })
    assert.deepEqual(cache.get('b', 'f', { requireSource: true })?.source, { id: 'source-b' }, 'a plain store keeps the proven source')
    assert.equal(cache.get('b', 'g', { requireSource: true }), null, 'a new fingerprint drops the entry')
    assert.equal(cache.stats().sourceBytes, 0)
  })

  console.log('3. composed draft from two papers')
  check('resolveForItems over cache hits', () => {
    const items = PAPERS.flatMap(paperId => groupsByPaper.get(paperId).slice(0, 3).map(groupId => {
      const consumption = uncached(paperId, 'print_pdf')
      const family = selectedFamilyContractIdForGroup({ consumption, groupId })
      const groupType = { reading: 'reading', listening: 'listening', cloze: 'cloze', 'grammar-fill': 'grammarFill',
        'seven-choices': 'sevenChoices', 'application-writing': 'writing', 'continuation-writing': 'continuation' }[family]
      return { detail: { id: groupId, paperId, groupType } }
    }))
    const first = runtime().resolveForItems({ consumerId: 'print_pdf', items })
    const second = runtime().resolveForItems({ consumerId: 'print_pdf', items })
    assert.ok(isDeepStrictEqual(plain(first), plain(second)))
    assert.equal(first.composition.sources.length, PAPERS.length)
  })

  console.log('4. memoized projections equal fresh projections')
  for (const paperId of PAPERS) {
    check(`${paperId} every group`, () => {
      const cached = runtime().load({ paperId, consumerId: 'print_pdf' })
      const unfrozen = structuredClone(uncached(paperId, 'print_pdf'))
      for (const groupId of groupsByPaper.get(paperId)) {
        const familyContractId = selectedFamilyContractIdForGroup({ consumption: cached, groupId })
        if (!familyContractId) continue
        const memo = projectCanonicalConsumerGroup({ consumption: cached, familyContractId, groupId })
        const again = projectCanonicalConsumerGroup({ consumption: cached, familyContractId, groupId })
        const fresh = projectCanonicalConsumerGroup({ consumption: unfrozen, familyContractId, groupId })
        assert.equal(again, memo, `${groupId} projection must be shared`)
        assert.ok(deeplyFrozen(memo), `${groupId} shared projection must be frozen`)
        assert.ok(isDeepStrictEqual(plain(memo), plain(fresh)), `${groupId} memoized projection differs`)
        const twice = projectCanonicalConsumerGroup({ consumption: unfrozen, familyContractId, groupId })
        assert.notEqual(twice, fresh, 'unfrozen consumptions are never memoized')
      }
    })
  }

  // BUB-587: images make a paper many megabytes. Hashing all of it for every family blocked the serving thread, and
  // only pre-authority plans need that digest. BigInt has no canonical form, so touching this field would throw.
  check('projecting a paper with an authority never serializes the whole paper', () => {
    for (const paperId of PAPERS) {
      const marked = { ...structuredClone(uncached(paperId, 'print_pdf')), notCanonical: 1n }
      assert.ok(marked.authorityRef, `${paperId} fixture has no authority`)
      for (const groupId of groupsByPaper.get(paperId)) {
        const familyContractId = selectedFamilyContractIdForGroup({ consumption: marked, groupId })
        if (familyContractId) projectCanonicalConsumerGroup({ consumption: marked, familyContractId, groupId })
      }
    }
  })

  console.log('5. on-disk changes force revalidation')
  const paperId = PAPERS[0]
  const versionsDir = path.join(paperAssetsDir, paperId, 'versions')
  const consumption = runtime().load({ paperId, consumerId: 'print_pdf' })
  const versionName = immutablePublicationSourceForConsumption(consumption).versionName
  const versionDir = path.join(versionsDir, versionName)
  const manifestPath = filesUnder(path.join(versionDir, 'canonical'))
    .find(file => /publication.*\.json$/.test(path.basename(file)))
  assert.ok(manifestPath, 'fixture publication manifest not found')
  const manifestBytes = readFileSync(manifestPath)
  check('same-bytes rewrite revalidates and stays equal', () => {
    const before = canonicalValidationCacheStats()
    writeFileSync(manifestPath, manifestBytes)
    const { atime } = statSync(manifestPath)
    utimesSync(manifestPath, atime, new Date(Date.now() + 5000))
    const reloaded = runtime().load({ paperId, consumerId: 'print_pdf' })
    const after = canonicalValidationCacheStats()
    assert.notEqual(reloaded, consumption, 'a changed version directory must not be served from cache')
    assert.equal(after.misses - before.misses >= 1, true)
    assert.ok(isDeepStrictEqual(plain(reloaded), plain(consumption)))
    assert.equal(runtime().load({ paperId, consumerId: 'print_pdf' }), reloaded, 'revalidated result is cached again')
  })
  check('corrupted manifest is rejected, not served from cache', () => {
    const corrupted = Buffer.from(manifestBytes)
    const index = corrupted.indexOf('"paperId"')
    assert.ok(index > 0)
    corrupted[index + 1] = 'q'.charCodeAt(0)
    writeFileSync(manifestPath, corrupted)
    utimesSync(manifestPath, new Date(), new Date(Date.now() + 10000))
    assert.throws(() => runtime().load({ paperId, consumerId: 'print_pdf' }))
  })
  check('restored manifest validates again', () => {
    writeFileSync(manifestPath, manifestBytes)
    utimesSync(manifestPath, new Date(), new Date(Date.now() + 15000))
    const restored = runtime().load({ paperId, consumerId: 'print_pdf' })
    assert.ok(isDeepStrictEqual(plain(restored), plain(consumption)))
  })
  check('a new file in the version directory revalidates', () => {
    const extra = path.join(versionDir, 'cache-probe.txt')
    const cachedNow = runtime().load({ paperId, consumerId: 'print_pdf' })
    writeFileSync(extra, 'probe')
    try {
      assert.notEqual(runtime().load({ paperId, consumerId: 'print_pdf' }), cachedNow)
    } finally {
      rmSync(extra)
    }
  })
  db.close()
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

if (failures) {
  console.error(`verify-canonical-validation-cache: ${failures} check(s) failed`)
  process.exit(1)
}
console.log('verify-canonical-validation-cache: all checks passed')
