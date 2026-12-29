import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DONE_SHEET_FILE } from './lib-done-sheet.mjs'
import { expireOlderSheet, followUp, readSubmitList, requireSpeechList, submit } from './publish-queue.mjs'

const REV = 'rev-00000000-0000-0000-0000-00000000000'
const candidate = (id, more = {}) => ({ latestRevisionId: id, latest: { id, reviewKind: 'candidate', state: 'awaiting_review', bundleDigest: `digest-${id}`, rendererBuildId: 'build' }, ...more })

test('the list names a paper, a revision and a work directory or an explicit dash', t => {
  const work = mkdtempSync(path.join(tmpdir(), 'publish-queue-cli-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  assert.deepEqual(readSubmitList(`# 说明\npaper-a\t${REV}1\t${work}\n\npaper-b\t${REV}2\t-\n`),
    [{ paperId: 'paper-a', revisionId: `${REV}1`, work }, { paperId: 'paper-b', revisionId: `${REV}2`, work: null }])
  for (const line of [`paper-a\t${REV}1`, `paper-a\trev-1\t-`, `x\t${REV}1\t-`, `paper-a\t${REV}1\t/does/not/exist`, `paper-a\t${REV}1\t-\tmore`]) {
    assert.throws(() => readSubmitList(line), /第 1 行/u, line)
  }
})

test('the list of connected-speech marks must outlive this container', () => {
  assert.throws(() => requireSpeechList({}), /EQB_CONNECTED_SPEECH_PENDING/u)
  requireSpeechList({ EQB_CONNECTED_SPEECH_PENDING: '/mnt/project-files/x.json' })
})

test('submitting checks each paper by itself; one that cannot go leaves the others alone', async () => {
  const posted = []
  const noted = []
  const request = async (url, options) => {
    if (options?.method === 'POST') {
      const body = JSON.parse(options.body)
      posted.push([url, body])
      return { results: body.jobs.map(job => ({ ...job, status: 'queued' })) }
    }
    return candidate(url.endsWith('paper-old') ? `${REV}9` : `${REV}1`)
  }
  const results = await submit('b1', [
    { paperId: 'paper-a', revisionId: `${REV}1`, work: null },
    { paperId: 'paper-old', revisionId: `${REV}1`, work: null },
    { paperId: 'paper-silent', revisionId: `${REV}1`, work: '/work' },
  ], { request, requireDependency() {}, speechBefore: async paperId => { noted.push(paperId) },
    unspoken: () => [{ segmentId: 's1', en: 'Not read aloud.' }] })
  assert.deepEqual(results.map(({ status }) => status), ['queued', 'refused', 'refused'])
  assert.match(results[2].reason, /s1「Not read aloud\.」/u)
  assert.deepEqual(posted, [['/api/import-agent-reviews/publish-queue/jobs',
    { batch: 'b1', jobs: [{ paperId: 'paper-a', revisionId: `${REV}1`, bundleDigest: `digest-${REV}1` }] }]])
  assert.deepEqual(noted, ['paper-a'])
})

test('a done sheet checked again after the publication stays valid', t => {
  const fast = mkdtempSync(path.join(tmpdir(), 'publish-queue-sheet-'))
  t.after(() => rmSync(fast, { recursive: true, force: true }))
  const sheet = path.join(fast, DONE_SHEET_FILE)
  expireOlderSheet(fast, '没有就不管', '2026-12-29T10:00:00Z')
  writeFileSync(sheet, JSON.stringify({ done: true, checkedAt: '2026-12-29T11:00:00.000Z' }))
  expireOlderSheet(fast, '发了', '2026-12-29T10:00:00Z')
  assert.equal(JSON.parse(readFileSync(sheet)).done, true)
  expireOlderSheet(fast, '又发了', '2026-12-29T12:00:00Z')
  assert.equal(JSON.parse(readFileSync(sheet)).done, false)
})

test('a paper is ticked off only after every follow-up ran; the rest stays for the next run', async () => {
  const ticked = []
  const expired = []
  const jobs = ['paper-b', 'paper-a'].map(id => ({ id: `job-${id}`, revisionId: `${REV}1`, target: { kind: 'paper', id } }))
  const request = async (url, options) => {
    if (options?.method === 'POST') { ticked.push(url); return {} }
    assert.equal(url, '/api/import-agent-reviews/publish-queue?followUp=pending&batch=b1')
    return { jobs }
  }
  const run = overrides => followUp('b1', { request, fill: () => ({ status: 'done', commands: [] }), phrases: async () => ({ status: 'done' }),
    cards: async () => 'ok', speech: async () => 'ok', expire: (dir, reason) => expired.push([dir, reason]), say() {}, ...overrides })
  assert.deepEqual(await run({ phrases: async paperId => ({ status: paperId === 'paper-b' ? 'failed' : 'done' }) }), { done: 1, left: 1 })
  assert.deepEqual(ticked, ['/api/import-agent-reviews/publish-queue/jobs/job-paper-a/followed-up'])
  assert.match(expired[0][0], /paper-a\/fast$/u)
  assert.deepEqual(await run({ speech: async () => 'failed' }), { done: 0, left: 2 })
  assert.deepEqual(await run({ phrases: async () => ({ status: 'pending', groups: 2 }) }), { done: 0, left: 2 }, 'phrases still to be written')
  assert.deepEqual(await run({}), { done: 2, left: 0 })
})
