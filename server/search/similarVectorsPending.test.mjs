// BUB-384 向量体检与补算：pending list from the snapshot, merge upload, the pending route,
// daily health counts and notes, and the offline filler loop (fake model, fake server).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  EMBEDDING_DIMENSIONS, EMBEDDING_VERSION, SIMILAR_VECTORS_SCHEMA_VERSION, buildPaperProfiles,
} from '../../shared/similar/profile.mjs'
import { encodeFloat16Base64 } from '../../shared/similar/vectorCodec.mjs'
import { runRoutes } from '../router/index.mjs'
import { evaluateVectorHealth, PENDING_ALERT_AFTER_MS, startVectorHealthMonitor } from '../monitoring/vectorHealth.mjs'
import { createSimilarQuestionsRoutes } from './similarQuestions.mjs'
import { createSimilarVectorStore, listPendingVectors, vectorHealthCounts } from './similarVectors.mjs'
import { buildPendingDocument, fillPending } from '../../scripts/similar/fill-pending.mjs'
import { fillSimilarVectorsAfterPublish, requireSimilarDependency, unfinishedVectorFill, vectorFillAfterOwnerPublish } from '../../scripts/similar/after-publish.mjs'

const D = EMBEDDING_DIMENSIONS
const HOUR = 60 * 60 * 1000

function unit(axis) {
  const vector = new Float32Array(D)
  vector[axis % D] = 1
  return vector
}

function writePaper(assets, paperId, groups, { metadata = true } = {}) {
  const dir = path.join(assets, paperId, 'latest')
  mkdirSync(path.join(dir, 'canonical'), { recursive: true })
  writeFileSync(path.join(dir, 'paper-asset.json'), JSON.stringify({ paper: { paperId } }))
  const paragraphSummaries = {
    paperId, groups: groups.map(group => ({ groupId: group.groupId, paragraphs: [{ summary: group.summary }] })),
  }
  const publicSearchMetadata = {
    paperId, groups: groups.map(group => ({ groupId: group.groupId, family: 'reading', genre: '说明', topicLabels: ['人与自然-自然生态-人与动植物'] })),
  }
  writeFileSync(path.join(dir, 'paragraph-summaries-v1.json'), JSON.stringify(paragraphSummaries))
  if (metadata) writeFileSync(path.join(dir, 'public-search-metadata-v1.json'), JSON.stringify(publicSearchMetadata))
  writeFileSync(path.join(dir, 'canonical/canonical-question-groups-v1.json'), JSON.stringify({
    groups: groups.map(group => ({
      identity: { groupId: group.groupId },
      content: { text: `${group.summary} The quick brown fox jumps over the lazy dog by the river bank every day.` },
      answers: [{ value: 'SECRET-ANSWER' }],
    })),
  }))
  return buildPaperProfiles({ paragraphSummaries, publicSearchMetadata })
}

function vectorDoc(paperId, entries) {
  return {
    schemaVersion: SIMILAR_VECTORS_SCHEMA_VERSION, embeddingVersion: EMBEDDING_VERSION, paperId,
    groups: Object.fromEntries(entries.map(({ groupId, profileHash, axis }) => [groupId, {
      family: 'reading', profileHash, textHash: null, vector: encodeFloat16Base64(unit(axis)),
    }])),
  }
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'similar-pending-'))
  const assets = path.join(root, 'assets')
  const vectorsDir = path.join(root, 'vectors')
  const a = writePaper(assets, 'paper-a', [
    { groupId: 'group:paper-a:r1', summary: '熊猫保护' },
    { groupId: 'group:paper-a:r2', summary: '海洋污染' },
    { groupId: 'group:paper-a:r3', summary: '城市骑行' },
  ])
  writePaper(assets, 'paper-b', [{ groupId: 'group:paper-b:r1', summary: '太空探索' }])
  writePaper(assets, 'paper-c', [{ groupId: 'group:paper-c:r1', summary: '没有元数据' }], { metadata: false })
  mkdirSync(vectorsDir, { recursive: true })
  const hash = groupId => a.get(groupId).profileHash
  // r1 fresh, r2 stale (old profile), r3 missing; paper-b missing entirely; one orphan file.
  writeFileSync(path.join(vectorsDir, 'paper-a.json'), JSON.stringify(vectorDoc('paper-a', [
    { groupId: 'group:paper-a:r1', profileHash: hash('group:paper-a:r1'), axis: 1 },
    { groupId: 'group:paper-a:r2', profileHash: `sha256:${'0'.repeat(64)}`, axis: 2 },
  ])))
  writeFileSync(path.join(vectorsDir, 'paper-gone.json'), JSON.stringify(vectorDoc('paper-gone', [])))
  // paper-c is published but lacks profile sources: its file is not an orphan.
  writeFileSync(path.join(vectorsDir, 'paper-c.json'), JSON.stringify(vectorDoc('paper-c', [])))
  const store = createSimilarVectorStore({ paperAssetsDir: assets, vectorsDir, warn: () => {} })
  return { root, assets, vectorsDir, store, hash }
}

test('snapshot lists stale and missing groups with profile text and English textHash, never answers', () => {
  const { root, store } = fixture()
  try {
    const snapshot = store.getSnapshot()
    assert.deepEqual(vectorHealthCounts(snapshot), {
      kind: 'passage', papers: 2, papersWithVectors: 1, groups: 4, fresh: 1, stale: 1, missing: 2, papersPending: 2,
      invalidFiles: 0, papersWithoutProfileSources: 1, orphanFiles: 1,
    })
    const all = listPendingVectors(snapshot)
    assert.equal(all.total, 3)
    assert.equal(all.papers, 2)
    assert.equal(all.embeddingVersion, EMBEDDING_VERSION)
    assert.deepEqual(all.items.map(item => [item.groupId, item.reason]),
      [['group:paper-a:r2', 'stale'], ['group:paper-a:r3', 'missing'], ['group:paper-b:r1', 'missing']])
    const item = all.items[0]
    assert.deepEqual(Object.keys(item).sort(), ['family', 'groupId', 'paperId', 'profileHash', 'profileText', 'reason', 'textHash'])
    assert.match(item.profileText, /海洋污染/u)
    assert.match(item.textHash, /^sha256:[0-9a-f]{64}$/u)
    const text = JSON.stringify(all)
    assert.ok(!/SECRET-ANSWER|answer|quick brown fox/iu.test(text), 'no answer field or question text in the pending list')

    assert.deepEqual(listPendingVectors(snapshot, { paperId: 'paper-b' }).items.map(i => i.groupId), ['group:paper-b:r1'])
    assert.equal(listPendingVectors(snapshot, { limit: 1 }).items.length, 1)
    assert.equal(listPendingVectors(snapshot, { limit: 1 }).total, 3)
    assert.throws(() => listPendingVectors(snapshot, { kind: 'listening-topic' }), /kind/u)
    assert.throws(() => listPendingVectors(snapshot, { paperId: '../x' }), /paperId/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('merge upload keeps stored groups; a plain upload still replaces the file', () => {
  const { root, store, vectorsDir, hash } = fixture()
  try {
    const fill = vectorDoc('paper-a', [
      { groupId: 'group:paper-a:r2', profileHash: hash('group:paper-a:r2'), axis: 3 },
      { groupId: 'group:paper-a:r3', profileHash: hash('group:paper-a:r3'), axis: 4 },
    ])
    const merged = store.writePaperVectors('paper-a', fill, { merge: true })
    assert.equal(merged.groups, 3)
    assert.equal(merged.uploadedGroups, 2)
    assert.equal(merged.merged, true)
    assert.equal(listPendingVectors(store.getSnapshot(), { paperId: 'paper-a' }).total, 0, 'snapshot rebuilt after the write')
    assert.equal(store.getSnapshot().stats.groups, 3)

    // A corrupt stored file or another embedding version is replaced, never mixed in.
    writeFileSync(path.join(vectorsDir, 'paper-a.json'), '{not json')
    assert.equal(store.writePaperVectors('paper-a', fill, { merge: true }).groups, 2)
    writeFileSync(path.join(vectorsDir, 'paper-a.json'), JSON.stringify({ ...vectorDoc('paper-a', []), embeddingVersion: 'old@v0' }))
    assert.equal(store.writePaperVectors('paper-a', fill, { merge: true }).groups, 2)

    const replaced = store.writePaperVectors('paper-a', fill)
    assert.equal(replaced.groups, 2)
    assert.equal(replaced.merged, false)
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(vectorsDir, 'paper-a.json'), 'utf8')).groups).sort(),
      ['group:paper-a:r2', 'group:paper-a:r3'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

async function call(method, pathname, body, context) {
  let status = null
  let payload = null
  await runRoutes(createSimilarQuestionsRoutes(), {
    request: { method }, response: {}, url: new URL(`http://x${pathname}`),
    context: { authMode: 'enforced', readJsonBody: async () => body, sendJson: (_r, code, value) => { status = code; payload = value }, ...context },
  })
  return { status, payload }
}

test('routes: pending list for owner or import agent only; PUT ?merge=1 merges', async () => {
  const { root, store: similarVectorStore, hash } = fixture()
  try {
    const member = await call('GET', '/api/similar-vectors/pending', null, { session: { role: 'member', accountKind: 'human' }, similarVectorStore })
    assert.equal(member.status, 403)
    const agent = await call('GET', '/api/similar-vectors/pending?kind=passage&paperId=paper-a', null,
      { session: { role: 'member', accountKind: 'import_agent' }, similarVectorStore })
    assert.equal(agent.status, 200)
    assert.equal(agent.payload.total, 2)
    assert.ok(!/answer/iu.test(JSON.stringify(agent.payload)))
    const badKind = await call('GET', '/api/similar-vectors/pending?kind=nope', null, { session: { role: 'owner', accountKind: 'human' }, similarVectorStore })
    assert.equal(badKind.status, 400)

    const doc = vectorDoc('paper-a', [{ groupId: 'group:paper-a:r3', profileHash: hash('group:paper-a:r3'), axis: 5 }])
    const put = await call('PUT', '/api/similar-vectors/paper-a?merge=1', doc, { session: { role: 'member', accountKind: 'import_agent' }, similarVectorStore })
    assert.equal(put.status, 200)
    assert.equal(put.payload.groups, 3)
    const after = await call('GET', '/api/similar-vectors/pending?paperId=paper-a', null, { session: { role: 'owner', accountKind: 'human' }, similarVectorStore })
    assert.deepEqual(after.payload.items.map(item => item.groupId), ['group:paper-a:r2'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('filler: embeds only pending groups, merges them, and a second run has nothing to do', async () => {
  const { root, store } = fixture()
  try {
    const embedded = []
    const io = {
      fetchPending: id => listPendingVectors(store.getSnapshot(), { paperId: id }),
      upload: (id, document) => store.writePaperVectors(id, document, { merge: true }),
      embed: async text => { embedded.push(text); return unit(10 + embedded.length) },
    }
    const first = await fillPending({ ...io })
    assert.deepEqual({ papers: first.papers, groups: first.groups, failed: first.failed, remaining: first.remaining },
      { papers: 2, groups: 3, failed: [], remaining: 0 })
    assert.equal(embedded.length, 3)
    assert.equal(store.getSnapshot().stats.groups, 4)
    const second = await fillPending({ ...io })
    assert.equal(second.groups, 0)
    assert.equal(embedded.length, 3, 'nothing re-embedded')

    const dry = await fillPending({ ...io, dryRun: true })
    assert.equal(dry.groups, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('filler: one failing paper does not stop the others; a hash mismatch is refused', async () => {
  const { root, store } = fixture()
  try {
    const summary = await fillPending({
      fetchPending: id => listPendingVectors(store.getSnapshot(), { paperId: id }),
      upload: (id, document) => {
        if (id === 'paper-a') throw new Error('HTTP 503')
        return store.writePaperVectors(id, document, { merge: true })
      },
      embed: async () => unit(7),
    })
    assert.deepEqual(summary.failed.map(item => item.paperId), ['paper-a'])
    assert.equal(summary.groups, 1)
    assert.equal(summary.remaining, 2)
    // A profile recipe mismatch stops the whole run, not just one paper.
    await assert.rejects(fillPending({
      fetchPending: id => ({ ...listPendingVectors(store.getSnapshot(), { paperId: id }),
        items: listPendingVectors(store.getSnapshot(), { paperId: id }).items.map(item => ({ ...item, profileText: `${item.profileText}x` })) }),
      upload: () => assert.fail('no upload'), embed: async () => unit(1),
    }), /画像规则不一致/u)
    await assert.rejects(buildPendingDocument('paper-a', [{ paperId: 'paper-a', groupId: 'group:paper-a:r9', family: 'reading',
      profileText: '改过', profileHash: `sha256:${'1'.repeat(64)}` }], async () => unit(1)), /画像哈希对不上/u)
    await assert.rejects(fillPending({ fetchPending: () => ({ embeddingVersion: 'other@v9', total: 0, items: [] }), upload: () => {}, embed: () => {} }),
      /本机是/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('daily health: pending notes only after 23 h, once a day; missing sources only on change', () => {
  const counts = (stale, missing, noSources) => ({ passage: { stale, missing, papersPending: 1, papersWithoutProfileSources: noSources } })
  let t = 0
  let { state, notes } = evaluateVectorHealth({}, counts(1, 2, 5), t)
  assert.deepEqual(notes, [], 'first sight: start the clock, set the baseline')
  ;({ state, notes } = evaluateVectorHealth(state, counts(1, 2, 5), t += 22 * HOUR))
  assert.deepEqual(notes, [])
  ;({ state, notes } = evaluateVectorHealth(state, counts(1, 2, 5), t += 2 * HOUR))
  assert.deepEqual(notes.map(note => note.key), ['pending:passage'])
  assert.match(notes[0].text, /3 组向量待补/u)
  assert.ok(!/paper-|group:/u.test(notes[0].text), 'counts only')
  ;({ state, notes } = evaluateVectorHealth(state, counts(1, 2, 5), t += HOUR))
  assert.deepEqual(notes, [], 'not again within a day')
  ;({ state, notes } = evaluateVectorHealth(state, counts(1, 2, 5), t += PENDING_ALERT_AFTER_MS))
  assert.deepEqual(notes.map(note => note.key), ['pending:passage'])
  ;({ state, notes } = evaluateVectorHealth(state, counts(0, 0, 6), t += HOUR))
  assert.deepEqual(notes.map(note => note.key), ['no-sources:passage'])
  assert.equal(state.pendingSince.passage, null)
  ;({ state, notes } = evaluateVectorHealth(state, counts(0, 0, 6), t += 30 * HOUR))
  assert.deepEqual(notes, [])

  // Search phrases (BUB-382) run on their own clock and name their own fix.
  const phrases = { 'search-phrases': { stale: 0, missing: 4, papersPending: 2, papersWithoutProfileSources: 0 } }
  ;({ state, notes } = evaluateVectorHealth(state, phrases, t += HOUR))
  assert.deepEqual(notes, [])
  ;({ state, notes } = evaluateVectorHealth(state, phrases, t += PENDING_ALERT_AFTER_MS))
  assert.deepEqual(notes.map(note => note.key), ['pending:search-phrases'])
  assert.match(notes[0].text, /4 组搜法待补/u)
  assert.match(notes[0].text, /search-phrases-pending/u)
  assert.doesNotMatch(notes[0].text, /fill-pending/u)
})

test('daily health monitor: runs once per 24 h across restarts, logs counts, persists state', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vector-health-'))
  try {
    const stateFile = path.join(root, 'logs/vector-health-state.json')
    let now = 1_000 * HOUR
    const sent = []
    const delivery = { notify: async note => { sent.push(note); return true } }
    const collect = async () => ({ passage: { stale: 3, missing: 0, papersPending: 1, papersWithoutProfileSources: 5 } })
    const make = () => startVectorHealthMonitor({ collect, delivery, stateFile, now: () => now, autoStart: false })
    const first = await make().check()
    assert.equal(first.notes.length, 0)
    assert.equal(await make().check(), null, 'a restart within 24 h does not check again')
    now += 24 * HOUR
    const second = await make().check()
    assert.deepEqual(second.notes.map(note => note.key), ['pending:passage'])
    assert.equal(sent.length, 1)
    assert.equal(sent[0].title, 'EQB 向量体检')
    const state = JSON.parse(readFileSync(stateFile, 'utf8'))
    assert.equal(state.lastCheckAt, now)
    assert.equal(state.noSources.passage, 5)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('daily health monitor: a note that reached nobody is retried on the next hourly check', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vector-health-retry-'))
  try {
    const stateFile = path.join(root, 'state.json')
    let now = 0
    let reachable = false
    const sent = []
    const delivery = { notify: async note => { if (!reachable) return false; sent.push(note); return true } }
    const collect = async () => ({ passage: { stale: 1, missing: 0, papersPending: 1, papersWithoutProfileSources: 0 } })
    const monitor = startVectorHealthMonitor({ collect, delivery, stateFile, now: () => now, autoStart: false })
    await monitor.check()
    now += 24 * HOUR
    assert.equal((await monitor.check()).sent, false)
    now += HOUR
    reachable = true
    const retried = await monitor.check()
    assert.deepEqual(retried.notes.map(note => note.key), ['pending:passage'])
    assert.equal(sent.length, 1)
    now += HOUR
    assert.equal(await monitor.check(), null, 'delivered: next check in 24 h')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('after a soft publish the pending vectors are filled, and any failure only warns', () => {
  const warnings = []
  const warn = message => warnings.push(message)
  const ok = fillSimilarVectorsAfterPublish('paper-x', {
    warn, hasDependency: () => true, env: { QUESTION_BANK_IMPORT_OPS_ORIGIN: 'https://review.example' },
    exec: (_node, args, options) => {
      assert.equal(options.env.QUESTION_BANK_IMPORT_OPS_ORIGIN, 'https://review.example', 'the caller Review env reaches fill-pending')
      assert.match(args[0], /fill-pending\.mjs$/u)
      assert.equal(args[1], 'paper-x')
      if (args[2] === '--kind') {
        assert.equal(args[3], 'listening', 'listening topic vectors are filled after the passages')
        return '{"kind":"listening","papers":1,"groups":5,"failed":[],"remaining":0}\n'
      }
      return '{"kind":"passage","papers":1,"groups":3,"failed":[],"remaining":0}\n'
    },
  })
  assert.deepEqual(ok, { status: 'filled', groups: 3, remaining: 0, listening: { status: 'filled', groups: 5, remaining: 0 } })
  const missing = fillSimilarVectorsAfterPublish('paper-x', { warn, hasDependency: () => false, exec: () => assert.fail('no run') })
  assert.equal(missing.status, 'skipped')
  assert.deepEqual(unfinishedVectorFill(missing), ['node scripts/similar/fill-pending.mjs paper-x', 'node scripts/similar/fill-pending.mjs paper-x --kind listening'])
  assert.deepEqual(unfinishedVectorFill(ok), [], 'nothing left to run')
  const failed = fillSimilarVectorsAfterPublish('paper-x', { warn, hasDependency: () => true, exec: () => { throw new Error('HTTP 503') } })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.listening.status, 'failed')
  assert.match(failed.listening.later, /--kind listening/u)
  assert.equal(unfinishedVectorFill(failed).length, 2)
  assert.equal(warnings.length, 3, 'one for the missing dependency, one per failed kind')
})

test('a publish whose vectors could not be filled stops before it starts, and an Owner publication is listed as unfinished', () => {
  assert.throws(() => requireSimilarDependency({ env: {}, hasDependency: () => false }), /还没有发布.*npm ci --prefix scripts\/similar/u)
  requireSimilarDependency({ env: {}, hasDependency: () => true })
  requireSimilarDependency({ env: { EQB_SKIP_SIMILAR_FILL: '1' }, hasDependency: () => false })
  assert.equal(unfinishedVectorFill(vectorFillAfterOwnerPublish('paper-x')).length, 2)
  // A run that leaves groups behind without a failure is unfinished too.
  const left = fillSimilarVectorsAfterPublish('paper-x', { warn: () => {}, hasDependency: () => true, env: {},
    exec: (_node, args) => JSON.stringify({ groups: 1, failed: [], remaining: args[2] ? 0 : 4 }) })
  assert.deepEqual(unfinishedVectorFill(left), ['node scripts/similar/fill-pending.mjs paper-x'])
})
