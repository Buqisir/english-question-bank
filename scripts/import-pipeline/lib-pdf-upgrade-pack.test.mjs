// Fails if a pack that did not pass its check stays up, a check that did not run counts as passed, or a
// build gives up while the server is only busy with another paper (BUB-553).
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { PACK_CHECK_FILE } from '../paper-walk/block-pdf.mjs'
import { PACK_EXIT, isPackBusy, issuePack, packSettled, packUnjudged, postPack } from './lib-pdf-upgrade-pack.mjs'

const passed = { status: 'ran', reason: 'noListening8 8 页', problems: [], warnings: ['要看'] }
async function issue(steps) {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-issue-')), calls = []
  const step = (name, value) => async () => { calls.push(name); const next = steps[name] ?? value; if (next instanceof Error) throw next; return next }
  try {
    const result = await issuePack({ dir, build: step('build', {}), check: step('check', passed), disable: step('disable', { pack: { manifestFile: { sha256: 'pack-1' } } }) })
    const file = path.join(dir, PACK_CHECK_FILE)
    return { result, calls: calls.join(' '), record: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('a pack that passes its check stays up, with what there is to look at', async () => {
  const { result, calls } = await issue({})
  assert.deepEqual([result, calls], [{ ok: true, warnings: ['要看'] }, 'build check'])
})

test('a pack that fails its check is taken down', async () => {
  const { result, calls } = await issue({ check: { ...passed, problems: ['第 2 页几乎是空的'] } })
  assert.deepEqual([result.ok, result.held, result.warning, calls], [false, true, '第 2 页几乎是空的', 'build check disable'])
})

test('a check that did not run is no pass: the pack is taken down and the done sheet can say why', async () => {
  const { result, calls, record } = await issue({ check: new Error('pdfinfo: not found') })
  assert.deepEqual([result.ok, result.held, calls], [false, true, 'build check disable'])
  assert.deepEqual([record.packSha256, record.problems], ['pack-1', ['核查没跑成：pdfinfo: not found']])
})

test('a pack that could not be taken down says that readers see it', async () => {
  const { result } = await issue({ check: new Error('x'), disable: new Error('HTTP 500') })
  assert.equal(result.held, false)
  assert.match(result.warning, /停用也没成功.*HTTP 500/u)
})

test('nothing built, or another version online: nothing is taken down', async () => {
  const none = await issue({ build: new Error('pdf-upgrade-pack 失败（exit 75）') })
  assert.deepEqual([none.result.ok, none.result.held, none.calls], [false, undefined, 'build'])
  const moved = await issue({ check: { status: 'absent', reason: '线上已经换成别的版本', problems: [], warnings: [] } })
  assert.deepEqual([moved.result, moved.calls], [{ ok: false, warning: '线上已经换成别的版本' }, 'build check'])
})

const exit = (exitCode, message = 'x') => Object.assign(new Error(message), { exitCode })

test('a build whose connection broke may still come up, so it is taken down unchecked', async () => {
  const lost = await issue({ build: exit(PACK_EXIT.lost) })
  assert.deepEqual([lost.result.held, lost.calls, lost.record.packSha256], [true, 'build disable', 'pack-1'])
  const nothing = await issue({ build: exit(PACK_EXIT.lost), disable: exit(PACK_EXIT.none) })
  assert.deepEqual([nothing.result.ok, nothing.result.held], [false, undefined], 'the server never built it')
})

test('a broken build that is still running when taking down gives up stays on the list to be judged', async () => {
  const { result } = await issue({ build: exit(PACK_EXIT.lost), disable: exit(PACK_EXIT.busy) })
  assert.equal(result.held, false)
  assert.equal(packUnjudged({ ...result, revisionId: 'rev-1' }, 'rev-1'), true)
})

test('when the version moved on, its pack is left alone and nobody is told to take it down', async () => {
  const before = await issue({ build: exit(PACK_EXIT.moved, '线上已经换成别的版本') })
  assert.deepEqual([before.result.held, before.calls], [undefined, 'build'])
  const after = await issue({ check: new Error('HTTP 502'), disable: exit(PACK_EXIT.moved, '线上已经换成别的版本') })
  assert.deepEqual([after.result.ok, after.result.held], [false, undefined])
})

test('a judged pack is not built again; one never judged is still to be checked', () => {
  const record = fields => ({ revisionId: 'rev-1', ...fields })
  for (const judged of [record({ ok: true }), record({ ok: false, held: true })]) {
    assert.deepEqual([packSettled(judged, 'rev-1'), packUnjudged(judged, 'rev-1')], [true, false])
    assert.deepEqual([packSettled(judged, 'rev-2'), packUnjudged(judged, 'rev-2')], [false, false], 'another version')
  }
  const standing = record({ ok: false, held: false })
  assert.deepEqual([packSettled(standing, 'rev-1'), packUnjudged(standing, 'rev-1')], [true, true], 'could not be taken down: not built again, but checked again')
  const pending = record({ ok: false, pending: true }), refused = record({ ok: false })
  assert.deepEqual([packSettled(pending, 'rev-1'), packUnjudged(pending, 'rev-1')], [false, true])
  assert.deepEqual([packSettled(refused, 'rev-1'), packUnjudged(refused, 'rev-1')], [false, false], 'a pack found later is not ours')
  assert.deepEqual([packSettled(undefined, 'rev-1'), packUnjudged(undefined, 'rev-1')], [false, false], 'built by someone else')
})

const answer = (status, code) => ({ status, json: async () => (code ? { code } : { pack: {} }) })
async function posting(answers) {
  let clock = 0, sent = 0
  const { response, body } = await postPack(async () => { sent += 1; return answers[Math.min(sent, answers.length) - 1] },
    { now: () => clock, sleep: async ms => { clock += ms }, log: () => {} })
  return { status: response.status, busy: isPackBusy(response, body), sent, minutes: clock / 60_000 }
}
const busy = answer(409, 'PDF_UPGRADE_PACK_BUSY'), memory = answer(503, 'PDF_UPGRADE_PACK_MEMORY_BUSY')

test('another build in hand is waited for, up to 10 minutes', async () => {
  assert.deepEqual(await posting([busy, busy, busy, answer(201)]), { status: 201, busy: false, sent: 4, minutes: 1 })
  assert.deepEqual(await posting([busy]), { status: 409, busy: true, sent: 31, minutes: 10 })
})

test('any other conflict is told at once; short memory still gets 3 tries', async () => {
  assert.deepEqual(await posting([answer(409, 'PDF_UPGRADE_PACK_INVALID')]), { status: 409, busy: false, sent: 1, minutes: 0 })
  assert.deepEqual(await posting([memory]), { status: 503, busy: true, sent: 3, minutes: 2 })
  assert.equal((await posting([busy, memory, busy, answer(201)])).status, 201)
})
