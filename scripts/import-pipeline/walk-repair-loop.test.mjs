import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WALK_PARTS, buildWalkFindings } from '../../shared/paper-qa/walkFindings.mjs'
import { walkOutcome } from './batch-run.mjs'
import { autoPdfPack, pendingPhraseGroups, sameSentences, walkNeedsRerun, walkRepairLoop, walkStart } from './fast-import.mjs'

const ALL_RAN = WALK_PARTS.map(([part]) => ({ part, status: 'ran' }))
const quote = { ruleId: 'T1.straight-double-quote', level: 'fail', source: '网页', excerpt: 'said, "Go' }
const dash = { ruleId: 'T2.hyphen-as-dash', level: 'fail', source: '网页', excerpt: 'him - and' }
const site = { ruleId: 'W7.mobile-chrome-covers', level: 'fail', source: '手机', excerpt: '39%' }

// A fake online paper: each revision has its findings; repair publishes the next revision.
function rig(byRevision, { ready = true, publish = true } = {}) {
  const calls = []
  const reports = Object.fromEntries(Object.entries(byRevision).map(([revision, rows]) =>
    [revision, buildWalkFindings({ paperId: 'p', revisionId: revision, rows, parts: ALL_RAN })]))
  return {
    calls,
    options: {
      firstRevision: 'rev-0',
      walk: async (name, revision) => {
        calls.push(`${name}:${revision}`)
        const report = reports[revision]
        return { result: { ...report, findings: undefined }, findings: revision }
      },
      repairReady: () => ready,
      repair: async (round, findings, from) => {
        calls.push(`repair-${round}:${from}`)
        return { revisionId: publish ? `rev-${round}` : null, softPublished: publish, fixed: [], skipped: [] }
      },
      readFindings: (revision) => reports[revision],
      say: () => {},
    },
  }
}

test('repairs, walks the new revision, and stops once nothing is left to repair', async () => {
  const { calls, options } = rig({ 'rev-0': [quote, dash, site], 'rev-1': [site] })
  const { revisionId, rounds, walk } = await walkRepairLoop(options)
  assert.deepEqual(calls, ['walk:rev-0', 'repair-1:rev-0', 'walk-1:rev-1'])
  assert.equal(revisionId, 'rev-1')
  assert.equal(walk.result.clean, true)
  assert.deepEqual(rounds, [{ round: 1, fromRevisionId: 'rev-0', revisionId: 'rev-1', fixed: 2, remaining: 0, regressions: 0 }])
})

test('two rounds at most, then the paper goes to the Owner', async () => {
  const { calls, options } = rig({ 'rev-0': [quote, dash], 'rev-1': [dash], 'rev-2': [dash] })
  const { revisionId, rounds, walk } = await walkRepairLoop(options)
  assert.deepEqual(calls, ['walk:rev-0', 'repair-1:rev-0', 'walk-1:rev-1', 'repair-2:rev-1', 'walk-2:rev-2'])
  assert.equal(revisionId, 'rev-2')
  assert.equal(rounds.length, 2)
  assert.equal(walk.result.clean, false)
})

test('without the repair command, or when repair publishes nothing, the walk result stands', async () => {
  const missing = rig({ 'rev-0': [quote] }, { ready: false })
  assert.deepEqual((await walkRepairLoop(missing.options)).rounds, [])
  assert.deepEqual(missing.calls, ['walk:rev-0'])
  const idle = rig({ 'rev-0': [quote] }, { publish: false })
  const { revisionId, rounds } = await walkRepairLoop(idle.options)
  assert.equal(revisionId, 'rev-0')
  assert.equal(rounds[0].revisionId, null)
  assert.deepEqual(idle.calls, ['walk:rev-0', 'repair-1:rev-0'])
})

test('a walk with a part that did not run is walked again, unless a repair already replaced that revision', () => {
  const parts = ALL_RAN.map((entry) => entry.part === 'listening' ? { ...entry, status: 'failed' } : entry)
  const steps = { walk: { result: { revisionId: 'rev-0', parts } } }
  assert.equal(walkNeedsRerun(steps, 'walk', 'rev-0'), true)
  assert.equal(walkNeedsRerun({ walk: { result: { revisionId: 'rev-0', parts: ALL_RAN } } }, 'walk', 'rev-0'), false)
  assert.equal(walkNeedsRerun({ walk: { result: { revisionId: 'rev-0', parts: ALL_RAN } } }, 'walk', 'rev-1'), true)
  const repaired = result => walkNeedsRerun({ ...steps, 'walk-repair-1': { result: { fromRevisionId: 'rev-0', ...result } } }, 'walk', 'rev-0')
  assert.equal(repaired({ revisionId: 'rev-1', softPublished: true }), false)
  assert.equal(repaired({ revisionId: null, softPublished: false }), true, 'the repair skipped everything: this revision is still online')
  const unseen = ALL_RAN.map((entry) => entry.part === 'look' ? { ...entry, status: 'failed' } : entry)
  assert.equal(walkNeedsRerun({ walk: { result: { revisionId: 'rev-0', parts: unseen } } }, 'walk', 'rev-0'), false, 'screenshots wait for an Agent, not for another walk')
  assert.equal(walkNeedsRerun({ 'walk-1': { result: { revisionId: 'rev-1', parts } } }, 'walk-1', 'rev-1'), true)
})

test('the batch keeps a walk that did not finish for the next run', () => {
  assert.equal(walkOutcome(1, null, 'walk.log').walk.failed, true)
  assert.equal(walkOutcome(0, undefined, null).walk.failed, true, 'skipped for want of the walk account')
  const parts = ALL_RAN.map((entry) => entry.part === 'listening' ? { ...entry, status: 'failed', reason: '没取到分段' } : entry)
  assert.match(walkOutcome(0, { clean: false, parts }, null).walk.reason, /没跑成：听力（没取到分段）/u)
  assert.equal(walkOutcome(0, { clean: false, parts: ALL_RAN }, null).walk.failed, undefined, 'findings alone are a finished walk')
})

test('a walk starts from the version a separate repair put online', () => {
  const steps = { walk: { result: { revisionId: 'rev-0' } }, 'walk-repair-1': { result: { fromRevisionId: 'rev-0', revisionId: 'rev-1', softPublished: true } } }
  const start = (revisionId, latestRevisionId = revisionId) => walkStart({ published: 'rev-0', steps, online: { revisionId, latestRevisionId } })
  assert.equal(start('rev-9'), 'rev-9')
  assert.equal(start('rev-0'), 'rev-0')
  assert.equal(start('rev-1'), 'rev-0', 'its own repair: the finished rounds are reused')
  assert.equal(start('rev-old', 'rev-0'), 'rev-0', 'an older version online is not what was published')
  // rev-9 came from a separate repair; the walk from it published rev-10.
  const later = { walk: { result: { revisionId: 'rev-9' } }, 'walk-repair-1': { result: { fromRevisionId: 'rev-9', revisionId: 'rev-10', softPublished: true } } }
  assert.equal(walkStart({ published: 'rev-0', steps: later, online: { revisionId: 'rev-10', latestRevisionId: 'rev-10' } }), 'rev-9')
  assert.equal(walkStart({ published: 'rev-20', steps: later, online: { revisionId: 'rev-20', latestRevisionId: 'rev-20' } }), 'rev-20')
})

test('a fill sends only pending groups written for the online text, and marks only the same sentences', () => {
  const local = { groups: { a: { profileHash: 'h1' }, b: { profileHash: 'old' }, c: { profileHash: 'h3' } } }
  assert.deepEqual(pendingPhraseGroups(local, [{ groupId: 'a', profileHash: 'h1' }, { groupId: 'b', profileHash: 'new' }, { groupId: 'd', profileHash: 'h4' }]), { a: { profileHash: 'h1' } })
  const analysis = (en, end) => ({ materials: { t1: { sentences: [{ id: 's1', en, zh: 'x', passes: [{ start: 1, end }] }] } } })
  assert.equal(sameSentences(analysis('Hi.', 2), analysis('Hi.', 2)), true)
  assert.equal(sameSentences(analysis('Hi.', 2), analysis('Hi.', 2.4)), false, 'the repair moved the cut')
  assert.equal(sameSentences(analysis('Hi.', 2), analysis('Hey.', 2)), false)
})

test('the new PDFs are not built by themselves unless switched on', () => {
  const state = { steps: { 'soft-publish': { result: { status: 'published', versionName: 'v1' } } }, data: { softPublishRevisionId: 'rev-0' } }
  assert.equal(autoPdfPack(state, 'rev-0', {}), false)
  assert.equal(autoPdfPack(state, 'rev-0', { EQB_AUTO_PDF_PACK: '0' }), false)
  assert.equal(autoPdfPack(state, 'rev-0', { EQB_AUTO_PDF_PACK: '1' }), true)
})

test('a repaired version never builds them, even when switched on', () => {
  const on = { EQB_AUTO_PDF_PACK: '1' }
  const state = versionName => ({ steps: { 'soft-publish': { result: { status: 'published', versionName } } }, data: { softPublishRevisionId: 'rev-0' } })
  assert.equal(autoPdfPack(state('v1'), 'rev-1', on), false, 'the walk or repair.mjs put rev-1 online')
  assert.equal(autoPdfPack(state('v2'), 'rev-0', on), false, 'a returned paper submitted again')
  assert.equal(autoPdfPack(state(null), 'rev-0', on), false, 'version not known')
  assert.equal(autoPdfPack({ steps: {}, data: {} }, 'rev-0', on), false, 'a paper repaired without an import of ours')
})
