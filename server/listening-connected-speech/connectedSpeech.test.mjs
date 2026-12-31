import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CONNECTED_SPEECH_SCHEMA } from '../../shared/listening-connected-speech/format.mjs'
import { bindToAnalysis, createConnectedSpeechStore, sentenceTextSha, validateConnectedSpeech } from './store.mjs'
import { createConnectedSpeechRoutes } from './routes.mjs'

const PAPER = 'paper-test-cs'
const S1 = "That I'm here."
const S2 = 'Off and on.'

function analysis({ firstText = S1, firstStart = 1.2 } = {}) {
  return {
    schemaVersion: 'listening-analysis-v1', paperId: PAPER, sourceAssetVersion: 2,
    materials: {
      'listening-text-1': { segmentId: 'listening-text-1', sentences: [
        { id: 'listening-text-1:1', en: firstText, passes: [{ start: firstStart, end: 2.5 }, { start: 9, end: 10.3 }] },
        { id: 'listening-text-1:2', en: S2, passes: [{ start: 2.6, end: 3.4 }] },
      ] },
    },
  }
}

function document(overrides = {}) {
  return {
    schemaVersion: CONNECTED_SPEECH_SCHEMA, paperId: PAPER, labelVersion: 'cs-rules-2+abc', audioSha256: 'a'.repeat(64),
    ruleVersion: 'cs-rules-1', counts: { flap: { A: 1, B: 2 } },
    segments: { 'listening-text-1': { accent: 'us', codaR: [8, 9], sentenceIds: ['listening-text-1:1', 'listening-text-1:2'], counts: {} } },
    sentences: {
      'listening-text-1:1': { segmentId: 'listening-text-1', binding: { textSha256: sentenceTextSha(S1), start: 1.2, end: 2.5 },
        marks: [{ type: 'flap', from: 0, to: 4, heard: 'ðæɾ', at: [1.3, 1.45], votes: { stable: 5, voters: ['koel'] } },
          { type: 'link', from: 0, to: 8, heard: 'ðæɾaɪm' }] },
      'listening-text-1:2': { segmentId: 'listening-text-1', binding: { textSha256: sentenceTextSha(S2), start: 2.6, end: 3.4 },
        marks: [{ type: 'weak', from: 4, to: 7, heard: 'ən' }] },
    },
    ...overrides,
  }
}

test('text hash is the same as the Python labeller', () => {
  assert.equal(sentenceTextSha('That I’m here.'), '39acebbfbf4065a7')
})

test('validate keeps only known fields and refuses bad marks', () => {
  const clean = validateConnectedSpeech(document(), PAPER)
  assert.deepEqual(Object.keys(clean.sentences['listening-text-1:1'].marks[0]), ['type', 'from', 'to', 'heard', 'at'])
  assert.equal(clean.segments['listening-text-1'].accent, 'us')
  assert.throws(() => validateConnectedSpeech(document(), 'paper-other'), /地址/)
  const bad = document()
  bad.sentences['listening-text-1:1'].marks[0].type = 'shout'
  assert.throws(() => validateConnectedSpeech(bad), /不认识/)
  const backwards = document()
  backwards.sentences['listening-text-1:2'].marks[0].to = 2
  assert.throws(() => validateConnectedSpeech(backwards), /位置/)
  assert.throws(() => validateConnectedSpeech({ ...document(), schemaVersion: 'x' }), /schemaVersion/)
})

test('binding drops sentences whose text or cut changed, per sentence', () => {
  const clean = validateConnectedSpeech(document())
  const same = bindToAnalysis(clean, analysis())
  assert.equal(same.matched, 2)
  assert.equal(same.segments['listening-text-1'].sentences['listening-text-1:1'].length, 2)
  const edited = bindToAnalysis(clean, analysis({ firstText: "That I'm there." }))
  assert.deepEqual([edited.matched, edited.dropped], [1, 1])
  assert.equal(edited.segments['listening-text-1'].sentences['listening-text-1:1'], undefined)
  const recut = bindToAnalysis(clean, analysis({ firstStart: 1.25 }))
  assert.deepEqual([recut.matched, recut.dropped], [1, 1])
  assert.equal(bindToAnalysis(clean, analysis(), { segmentId: 'listening-text-2' }).matched, 0)
})

test('binding accepts marks labelled on the raw split sentences or on the served merged sentence', () => {
  const transcript = 'During the\nfestival, you can dance.'
  const wrapped = {
    schemaVersion: 'listening-analysis-v1', paperId: PAPER, sourceAssetVersion: 2,
    materials: { 'listening-text-1': { segmentId: 'listening-text-1', transcript, sentences: [
      { id: 'listening-text-1:1', en: 'During the', utf16Start: 0, utf16End: 10, passes: [{ start: 1, end: 1.6 }] },
      { id: 'listening-text-1:2', en: 'festival, you can dance.', utf16Start: 11, utf16End: 35, passes: [{ start: 1.7, end: 3 }] },
    ] } },
  }
  const segments = { 'listening-text-1': { accent: 'us', codaR: [8, 9], sentenceIds: [], counts: {} } }
  const base = { schemaVersion: CONNECTED_SPEECH_SCHEMA, paperId: PAPER, labelVersion: 'cs-rules-2+abc', audioSha256: 'a'.repeat(64), segments }
  const rawDoc = validateConnectedSpeech({ ...base, sentences: {
    'listening-text-1:2': { segmentId: 'listening-text-1', binding: { textSha256: sentenceTextSha('festival, you can dance.'), start: 1.7, end: 3 },
      marks: [{ type: 'weak', from: 14, to: 17, heard: 'kən' }] },
  } })
  const raw = bindToAnalysis(rawDoc, wrapped)
  assert.deepEqual([raw.matched, raw.dropped], [1, 0])
  assert.deepEqual(raw.segments['listening-text-1'].sentences['listening-text-1:1'].map(m => [m.from, m.to]), [[25, 28]])
  const mergedEn = transcript
  const mergedDoc = validateConnectedSpeech({ ...base, sentences: {
    'listening-text-1:1': { segmentId: 'listening-text-1', binding: { textSha256: sentenceTextSha(mergedEn), start: 1, end: 3 },
      marks: [{ type: 'weak', from: 25, to: 28, heard: 'kən' }] },
  } })
  const merged = bindToAnalysis(mergedDoc, wrapped)
  assert.deepEqual([merged.matched, merged.dropped], [1, 0])
  assert.deepEqual(merged.segments['listening-text-1'].sentences['listening-text-1:1'].map(m => [m.from, m.to]), [[25, 28]])
})

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'connected-speech-'))
  const assets = path.join(root, 'assets')
  const dir = path.join(root, 'marks')
  const latest = path.join(assets, PAPER, 'latest')
  mkdirSync(path.join(latest, 'analyses'), { recursive: true })
  writeFileSync(path.join(latest, 'paper-asset.json'), JSON.stringify({ paper: { paperId: PAPER }, content: { groups: {} } }))
  writeFileSync(path.join(latest, 'analyses', 'listening-analysis-v1.json'), JSON.stringify(analysis()))
  return { root, store: createConnectedSpeechStore({ paperAssetsDir: assets, dir, warn: () => {} }) }
}

test('store writes atomically and reads bound marks of the visible version', () => {
  const { root, store } = setup()
  try {
    assert.equal(store.readForPaper(PAPER), null)
    assert.deepEqual(store.writePaper(PAPER, document()), { paperId: PAPER, labelVersion: 'cs-rules-2+abc', sentences: 2, marks: 3 })
    const read = store.readForPaper(PAPER, { segmentId: 'listening-text-1' })
    assert.equal(read.sourceAssetVersion, 2)
    assert.equal(read.matched, 2)
    assert.equal(store.readForPaper('paper-missing'), null)
    assert.throws(() => store.writePaper('../x', document()), /paperId/)
    writeFileSync(path.join(root, 'marks', `${PAPER}.json`), '{"schemaVersion":"broken"}')
    assert.equal(store.readForPaper(PAPER), null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

function call(route, { method = 'GET', url, session = null, body = null }) {
  const sent = {}
  const context = {
    authMode: 'enforced', session,
    connectedSpeechStore: route.store,
    sendJson: (response, status, payload) => Object.assign(sent, { status, payload }),
    readJsonBody: async () => body,
  }
  const parsed = new URL(url, 'http://local')
  const [get, put] = createConnectedSpeechRoutes()
  const handler = method === 'GET' ? get : put
  const match = handler.pattern.exec(parsed.pathname)
  return Promise.resolve(handler.handle({ request: {}, response: { setHeader() {} }, context, url: parsed, match })).then(() => sent)
}

test('routes: upload only by Owner or import agent; read returns bound marks', async () => {
  const { root, store } = setup()
  try {
    const route = { store }
    const member = { role: 'member', accountKind: 'human' }
    assert.equal((await call(route, { method: 'PUT', url: `/api/listening-connected-speech/${PAPER}`, session: member, body: document() })).status, 403)
    const agent = { role: 'member', accountKind: 'import_agent' }
    const put = await call(route, { method: 'PUT', url: `/api/listening-connected-speech/${PAPER}`, session: agent, body: document() })
    assert.equal(put.status, 200)
    assert.equal(put.payload.marks, 3)
    const got = await call(route, { url: `/api/listening-connected-speech?paperId=${PAPER}`, session: member })
    assert.equal(got.status, 200)
    assert.equal(got.payload.segments['listening-text-1'].sentences['listening-text-1:2'][0].type, 'weak')
    const none = await call(route, { url: '/api/listening-connected-speech?paperId=paper-none', session: member })
    assert.deepEqual(none.payload.segments, {})
    assert.equal((await call(route, { url: `/api/listening-connected-speech?paperId=${PAPER}&segmentId=..%2Fx`, session: member })).status, 400)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
