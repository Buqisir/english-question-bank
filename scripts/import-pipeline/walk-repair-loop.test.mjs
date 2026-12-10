import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildWalkFindings } from '../../shared/paper-qa/walkFindings.mjs'
import { walkRepairLoop } from './fast-import.mjs'

const quote = { ruleId: 'T1.straight-double-quote', level: 'fail', source: '网页', excerpt: 'said, "Go' }
const dash = { ruleId: 'T2.hyphen-as-dash', level: 'fail', source: '网页', excerpt: 'him - and' }
const site = { ruleId: 'W7.mobile-chrome-covers', level: 'fail', source: '手机', excerpt: '39%' }

// A fake online paper: each revision has its findings; repair publishes the next revision.
function rig(byRevision, { ready = true, publish = true } = {}) {
  const calls = []
  const reports = Object.fromEntries(Object.entries(byRevision).map(([revision, rows]) =>
    [revision, buildWalkFindings({ paperId: 'p', revisionId: revision, rows })]))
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

test('no second round when repair already declined everything that is left', async () => {
  const { calls, options } = rig({ 'rev-0': [quote, dash], 'rev-1': [dash] })
  const dashKey = buildWalkFindings({ paperId: 'p', rows: [dash] }).findings[0].key
  options.repair = async (round, findings, from) => {
    calls.push(`repair-${round}:${from}`)
    return { revisionId: `rev-${round}`, softPublished: true, fixed: [], skipped: [{ key: dashKey, reason: 'no rule' }] }
  }
  const { revisionId, rounds } = await walkRepairLoop(options)
  assert.deepEqual(calls, ['walk:rev-0', 'repair-1:rev-0', 'walk-1:rev-1'])
  assert.equal(revisionId, 'rev-1')
  assert.equal(rounds.length, 1)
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
