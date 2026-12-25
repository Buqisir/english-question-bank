import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { checkConnectedSpeech, connectedSpeechAfterPublish, fewerThanBefore, noteBefore, pendingList, readConnectedSpeech, redoConnectedSpeech, redoPending, reportOf } from './after-publish.mjs'

const P = 'paper-x'
const mark = { type: 'link', from: 0, to: 2, heard: 'x' }
const newList = () => pendingList({ EQB_CONNECTED_SPEECH_PENDING: path.join(mkdtempSync(path.join(os.tmpdir(), 'eqb-cs-pending-')), 'list.json') })
const sentence = (id, start, en = `Line ${id}.`) => ({ id, en, passes: [{ start, end: start + 1 }] })
const lecture = (edit = {}) => ({ materials: {
  'text-1': { sentences: [sentence('t1:1', 1, edit.t11), sentence('t1:2', 3, edit.t12)] },
  'text-2': { sentences: [sentence('t2:1', 9)] },
  'text-3': { sentences: [{ id: 't3:1', en: 'No time.' }] },
} })
// Binds like the server: a stored sentence shows only while its text is the one it was labelled on.
const labelled = (analysis, marksOf = () => [mark]) => Object.fromEntries(Object.values(analysis.materials).flatMap(({ sentences }) => sentences)
  .filter(({ passes }) => passes).map(({ id, en }) => [id, { en, marks: marksOf(id) }]))
function site({ analysis = lecture(), stored = {}, revision = 'rev-1', putStatus = 200 } = {}) {
  const state = { analysis, stored, revision, puts: 0, reads: [] }
  const get = async (target) => {
    state.reads.push(target)
    if (target.includes('/analyses/')) return state.analysis ? { status: 200, body: state.analysis } : { status: 404, body: null }
    const segments = {}
    for (const [segment, { sentences }] of Object.entries(state.analysis.materials)) {
      for (const { id, en } of sentences) if (state.stored[id]?.en === en) ((segments[segment] ??= { sentences: {} }).sentences[id] = state.stored[id].marks)
    }
    return { status: 200, body: { segments } }
  }
  get.file = async (_target, file) => writeFileSync(file, JSON.stringify(state.analysis ?? {}))
  get.put = async (_target, document) => { state.puts += 1; if (putStatus === 200) state.stored = document; return { status: putStatus, body: {} } }
  return { state, get, revisionOf: async () => state.revision, label: async ({ out }) => writeFileSync(out, JSON.stringify(labelled(state.analysis))) }
}

test('a paper republished with changed text goes on the list, names the sentences, and comes off once redone', async () => {
  const s = site(), pending = newList(), deps = { pending, revisionOf: s.revisionOf }
  s.state.stored = labelled(s.state.analysis)
  await noteBefore(P, s.get, deps)
  assert.match(pending.get(P).reason, /还没查过/)
  s.state.analysis = lecture({ t12: 'A corrected line.' })
  s.state.revision = 'rev-2'
  const found = await checkConnectedSpeech(P, s.get, deps)
  assert.equal(found.ok, false)
  assert.match(reportOf(found), /2\/3 句[\s\S]*text-1（1 句）[\s\S]*标不了：text-3/)
  const entry = pending.get(P)
  assert.deepEqual([entry.revisionId, entry.relabelConnectedSpeech], ['rev-2', [{ segment: 'text-1', sentences: ['t1:2'] }]])
  assert.deepEqual(await redoPending(s.get, { ...deps, say: () => {}, redo: (id, get, options) => redoConnectedSpeech(id, get, { ...options, label: s.label }) }), {})
  assert.equal(s.state.puts, 1)
  // Nothing changed in the listening: the check alone clears the note, without labelling.
  await noteBefore(P, s.get, deps)
  assert.equal((await checkConnectedSpeech(P, s.get, deps)).ok, true)
  assert.deepEqual(pending.all(), {})
})

test('a new version during the labelling voids the result; it is done again on that version, or given up', async () => {
  const s = site(), pending = newList()
  let runs = 0
  const label = async (files) => {
    await s.label(files)
    runs += 1
    if (runs === 1) { s.state.analysis = lecture({ t11: 'Newer.' }); s.state.revision = 'rev-2' }
  }
  assert.equal((await redoConnectedSpeech(P, s.get, { pending, revisionOf: s.revisionOf, label })).ok, true)
  assert.deepEqual([runs, s.state.puts, s.state.stored['t1:1'].en], [2, 1, 'Newer.'])
  const moving = site({ stored: { 't2:1': { en: 'Line t2:1.', marks: [mark] } } }), kept = moving.state.stored
  await assert.rejects(redoConnectedSpeech(P, moving.get, { pending, revisionOf: moving.revisionOf,
    label: async (files) => { await moving.label(files); moving.state.revision += 'x' } }), /换了版本/)
  assert.deepEqual([moving.state.puts, moving.state.stored], [0, kept])
})

test('a failed labelling or upload leaves the old marks online and the paper on the list; the next paper still runs', async () => {
  const old = { 't1:1': { en: 'Line t1:1.', marks: [mark] } }
  const s = site({ stored: old }), pending = newList(), deps = { pending, revisionOf: s.revisionOf }
  pending.set('paper-a', { reason: 'x' })
  pending.set('paper-b', { reason: 'x' })
  let first = true
  const left = await redoPending(s.get, { ...deps, say: () => {}, redo: (id, get, options) => redoConnectedSpeech(id, get, { ...options,
    label: async (files) => { if (first) { first = false; assert.equal(s.state.stored, old); throw new Error('标注失败：out of memory') } await s.label(files) } }) })
  assert.deepEqual(Object.keys(left), ['paper-a'])
  assert.match(left['paper-a'].reason, /out of memory/)
  const refused = site({ stored: old, putStatus: 403 })
  await assert.rejects(redoConnectedSpeech(P, refused.get, { pending, revisionOf: refused.revisionOf, label: refused.label }), /上传失败：HTTP 403/)
  assert.equal(refused.state.stored, old)
})

test('fewer marked sentences: a changed sentence explains it, an emptied segment does not', async () => {
  const s = site()
  s.state.stored = labelled(s.state.analysis)
  const { marked } = await readConnectedSpeech(P, s.get)
  const read = async (analysis, marksOf) => { s.state.analysis = analysis; s.state.stored = labelled(analysis, marksOf); return readConnectedSpeech(P, s.get) }
  assert.equal(fewerThanBefore(marked, await read(lecture())), null)
  const edited = fewerThanBefore(marked, await read(lecture({ t12: 'Changed.' }), id => (id === 't1:2' ? [] : [mark])))
  assert.deepEqual([edited.before, edited.after, edited.changed.length, edited.unexplained.length], [3, 2, 1, 0])
  const emptied = fewerThanBefore(marked, await read(lecture(), id => (id === 't2:1' ? [] : [mark])))
  assert.match(emptied.unexplained[0], /text-2 本来 1 句有标注，现在一句都没有/)
  // Every sentence binds, so only the count shows it: it stays on the list until a person gives the reason.
  const pending = newList(), deps = { pending, revisionOf: s.revisionOf, label: async ({ out }) => writeFileSync(out, JSON.stringify(labelled(lecture(), () => []))) }
  pending.set(P, { before: marked })
  assert.equal((await checkConnectedSpeech(P, s.get, deps)).ok, false)
  await assert.rejects(redoConnectedSpeech(P, s.get, deps), /重算后还不对/)
  assert.match(pending.get(P).reason, /标注变少/)
  assert.equal((await redoConnectedSpeech(P, s.get, { ...deps, acceptFewer: '听过，确实没有连读' })).ok, true)
  assert.equal(pending.get(P), null)
})

test('a publish that lost the lecture, or the sentence times of a segment, stays on the list until a person gives the reason', async () => {
  const untimed = lecture()
  untimed.materials['text-2'].sentences = [{ id: 't2:1', en: 'Line t2:1.' }]
  for (const [analysis, why] of [[null, /线上没有这一段了/], [untimed, /text-2 本来 1 句有标注，现在没有逐句时间了/]]) {
    const s = site(), pending = newList(), deps = { pending, revisionOf: s.revisionOf, label: () => assert.fail('labelling cannot bring them back') }
    s.state.stored = labelled(s.state.analysis)
    await noteBefore(P, s.get, deps)
    s.state.analysis = analysis
    assert.equal((await checkConnectedSpeech(P, s.get, deps)).ok, false)
    assert.match(pending.get(P).reason, why)
    await assert.rejects(redoConnectedSpeech(P, s.get, deps), /重算补不回来/)
    assert.deepEqual(Object.keys(pending.all()), [P])
    assert.equal((await redoConnectedSpeech(P, s.get, { ...deps, acceptFewer: '这一版没有听力' })).ok, true)
    assert.deepEqual(pending.all(), {})
  }
})

test('a paper without a listening lecture costs one read; a failed read is an error', async () => {
  const none = site({ analysis: null })
  assert.equal((await readConnectedSpeech(P, none.get)).sentences, 0)
  assert.equal(none.state.reads.length, 1)
  await assert.rejects(readConnectedSpeech(P, async () => ({ status: 503, body: null })), /503/)
})

test('after a publish it only warns; a single repair labels there and then on a machine with the models', () => {
  const said = [], calls = []
  const env = { EQB_CONNECTED_SPEECH_PENDING: path.join(mkdtempSync(path.join(os.tmpdir(), 'eqb-cs-pending-')), 'list.json') }
  const after = (exec, options = {}) => connectedSpeechAfterPublish(P, { env, installed: () => true, warn: message => said.push(message),
    exec: (_node, args) => { calls.push(args.includes('--redo')); return exec() }, ...options })
  const exit = (status, output) => () => { throw Object.assign(new Error('x'), { status, ...output }) }
  assert.equal(after(() => 'fine'), 'ok')
  assert.deepEqual(said, [])
  assert.equal(after(exit(1, { stdout: '⚠ paper-x：1/3 句\n' })), 'stale')
  assert.match(said.at(-1), /1\/3[\s\S]*待重算名单[\s\S]*--pending/)
  after(() => 'fine', { redo: true })
  after(() => 'fine', { redo: true, installed: () => false })
  assert.deepEqual(calls, [false, false, true, false])
  // Not even the check ran: the paper is on the list all the same.
  assert.equal(after(exit(2, { stderr: '走查账号登录失败\n' })), 'failed')
  assert.match(pendingList(env).get(P).reason, /登录失败/)
  assert.equal(after(() => assert.fail('no run'), { env: { EQB_SKIP_CONNECTED_SPEECH_CHECK: '1' } }), 'skipped')
})
