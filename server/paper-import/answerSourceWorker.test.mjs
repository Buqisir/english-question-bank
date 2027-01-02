// BUB-554: the 答案 booklet's sources are read and checked in a worker; the booklet and every refusal stay the same.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { publishAnswerBookletPapers } from '../../scripts/lib/answerBookletFixture.mjs'
import { seedConfirmedCanonicalDraftFixture } from '../../scripts/lib/canonicalDraftE2eFixture.mjs'
import { buildAnswerOnlyHtml } from '../answer-renderer.mjs'
import { createCanonicalConsumerRuntime } from '../paper-canonical/consumerRuntime.mjs'
import { transientErrorCode } from '../renderErrors.mjs'
import { ANSWER_SOURCE_WORKER_LIMITS, answerSourceWorkerState, loadAnswerSource } from './runAnswerSourceWorker.mjs'
import { planSourceReferencePublication, readSourceReferencePublication } from './sourceReferencePublication.mjs'
import { SOURCE_REFERENCES_FILE } from './sourceReferences.mjs'
import { assertAnswerSource } from './verifiedAnswerSource.mjs'

const root = mkdtempSync(path.join(tmpdir(), 'bub-554-answers-'))
const bankDbPath = path.join(root, 'bank.sqlite')
const paperAssetsDir = path.join(root, 'assets')
const paperId = 'paper-answer-source'
seedConfirmedCanonicalDraftFixture({ repositoryRoot: path.resolve(import.meta.dirname, '../..'), bankDbPath, paperAssetsDir, paperId: 'paper-2024-i' })
await publishAnswerBookletPapers({ directory: root, bankDbPath, paperAssetsDir, paperIds: [paperId] })
const db = new DatabaseSync(bankDbPath, { readOnly: true })
test.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })
const consumption = createCanonicalConsumerRuntime({ rootDir: paperAssetsDir, db }).load({ paperId, consumerId: 'screen' })
const plan = planSourceReferencePublication({ db, consumption })
const load = (limits = {}, changes = {}) => loadAnswerSource({ paperAssetsDir, plan: { ...plan, ...changes } }, { ...ANSWER_SOURCE_WORKER_LIMITS, ...limits })

test('the worker returns what the synchronous reader returns, and the booklet is byte for byte the same', async () => {
  const sync = readSourceReferencePublication({ db, paperAssetsDir, consumption })
  const [source, joined] = await Promise.all([load(), load()])
  assert.equal(joined, source, 'two requests share one job')
  for (const key of ['canonicalPlan', 'authorityRef', 'paperName', 'materialization', 'sourceReferences', 'sourceDigest', 'candidateDigest', 'commitment', 'answerCorrections', 'reviewedEssays']) {
    assert.deepEqual(source[key], sync[key], key)
  }
  for (const key of ['sourceDocuments', 'sourceReferencesBytes', 'sourceReferenceFigureFiles', 'sourceInput']) assert.equal(key in source, false, `${key} stays in the worker`)
  for (const includeScoring of [false, true]) {
    assert.equal(buildAnswerOnlyHtml({ ...source, paperName: '卷', includeScoring }), buildAnswerOnlyHtml({ ...sync, paperName: '卷', includeScoring }))
  }
})

test('only the exact source the worker checked skips the second check', async () => {
  const source = await load()
  assert.doesNotThrow(() => assertAnswerSource(source))
  assert.throws(() => { source.materialization.answers[0].value = 'changed' }, TypeError, 'the source is frozen')
  const references = structuredClone(source.sourceReferences)
  references.groups[0].essays = {}
  assert.throws(() => assertAnswerSource({ ...source, sourceReferences: references }), /SOURCE_REFERENCES/)
  assert.throws(() => assertAnswerSource({ ...source, sourceDigest: `sha256:${'0'.repeat(64)}` }), /SOURCE_REFERENCES/)
})

test('changed answer bytes are refused with the same code and words as before', async () => {
  const file = path.join(paperAssetsDir, paperId, 'versions', plan.versionName, SOURCE_REFERENCES_FILE)
  const bytes = readFileSync(file)
  writeFileSync(file, Buffer.concat([bytes, Buffer.from(' ')]))
  try {
    let expected
    try { readSourceReferencePublication({ db, paperAssetsDir, consumption }) } catch (error) { expected = error }
    assert.equal(expected?.code, 'SOURCE_REFERENCE_PUBLICATION_INVALID')
    await assert.rejects(load(), { code: expected.code, message: expected.message })
  } finally { writeFileSync(file, bytes) }
  assert.ok(answerSourceWorkerState().alive, 'a refusal does not cost the worker')
  await load()
})

test('a full queue, a timeout and a crash are retryable, and the next request works', async () => {
  const running = load()
  await assert.rejects(load({ maxWaiting: 0 }, { paperId: 'paper-other' }), error => transientErrorCode(error) === 'RENDERER_BUSY')
  await running
  await assert.rejects(load({ timeoutMs: 1 }), error => transientErrorCode(error) === 'RENDER_TIMEOUT')
  assert.equal(answerSourceWorkerState().alive, false, 'a worker that timed out is not reused')
  const crashed = load()
  crashed.catch(() => {})
  while (!answerSourceWorkerState().alive) await new Promise(resolve => setImmediate(resolve))
  answerSourceWorkerState().terminate()
  await assert.rejects(crashed, error => transientErrorCode(error) === 'RENDERER_BUSY')
  assert.equal((await load()).paperName, plan.commitment.paperName)
})
