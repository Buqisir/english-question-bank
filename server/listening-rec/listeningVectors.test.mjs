// 听力话题向量（BUB-475）：侧库校验与合并、快照里的新鲜 / 过期 / 缺失、只有 versions/ 的生产目录布局、
// 待补和上传接口按 ?kind= 分流、排序里的话题连续值、彼此不太像、没向量候选的保守折算、重复录音簇。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { runRoutes } from '../router/index.mjs'
import { withPublicationReader } from '../paper-canonical/visibility.mjs'
import { createSimilarQuestionsRoutes } from '../search/similarQuestions.mjs'
import { encodeFloat16Base64 } from '../../shared/similar/vectorCodec.mjs'
import {
  EMBEDDING_DIMENSIONS, LISTENING_EMBEDDING_VERSION, LISTENING_VECTORS_SCHEMA_VERSION, listeningProfileHash,
} from '../../shared/similar/listeningProfile.mjs'
import { createListeningRecLabelStore } from './labelStore.mjs'
import {
  LISTENING_VECTOR_CALIBRATIONS, listPendingListeningVectors, listeningVectorHealthCounts, validateListeningVectorsDocument,
} from './listeningVectors.mjs'
import { recordingClusters, recordingClusterSteps, recordingShingles } from './recordings.mjs'
import { materialKey, rankMaterials, scaleTopic, seedOf } from './rank.mjs'
import { createListeningRecRoutes, listeningTopicEngine } from './routes.mjs'
import { captureLogLines } from '../observability.mjs'
import { ensureListeningAttemptsShape } from './attempts.mjs'

const VERSION = 'v3'
const CAL = LISTENING_VECTOR_CALIBRATIONS[LISTENING_EMBEDDING_VERSION]

let counter = 0
const uniqueWord = () => { counter += 1; return [...String(counter)].map(digit => String.fromCharCode(107 + Number(digit))).join('') }
const freshTranscript = () => `W: ${Array.from({ length: 40 }, uniqueWord).join(' ')}`

/** 单位向量：前两维 (cos θ, sin θ)，其余 0。 */
function unitAt(theta, axis = 0) {
  return mix({ [axis]: Math.cos(theta), [axis + 1]: Math.sin(theta) })
}

/** {维: 分量} → 归一化后的向量。 */
function mix(parts) {
  const vector = new Float32Array(EMBEDDING_DIMENSIONS)
  for (const [axis, value] of Object.entries(parts)) vector[Number(axis)] = value
  const norm = Math.hypot(...vector)
  return vector.map(value => value / norm)
}

function vectorDoc(paperId, entries) {
  return {
    schemaVersion: LISTENING_VECTORS_SCHEMA_VERSION, embeddingVersion: LISTENING_EMBEDDING_VERSION, paperId,
    materials: Object.fromEntries(entries.map(({ segmentId, summary, profileHash, vector }) => [segmentId, {
      profileHash: profileHash ?? listeningProfileHash(summary), vector: encodeFloat16Base64(vector),
    }])),
  }
}

// 生产布局：只有 versions/<v>/，当前版本从发布记录查（没有 latest/）。
function writePaper(root, paperId, materials, { dirName = path.join('versions', VERSION) } = {}) {
  const dir = path.join(root, paperId, dirName)
  mkdirSync(path.join(dir, 'analyses'), { recursive: true })
  mkdirSync(path.join(dir, 'canonical'), { recursive: true })
  const questions = materials.map((_, index) => index + 1)
  writeFileSync(path.join(dir, 'paper-asset.json'), JSON.stringify({ paper: { paperId, title: `Title ${paperId}` }, content: { groups: {} } }))
  writeFileSync(path.join(dir, 'canonical', 'canonical-question-groups-v1.json'), JSON.stringify({ groups: [{
    identity: { paperId, groupId: `group:${paperId}:listening` },
    variant: {
      family: 'listening',
      questions: questions.map(number => ({ questionId: `question:listening:${number}`, stem: [{ kind: 'text', text: materials[number - 1].stem ?? 'What color is the new car?' }] })),
      choiceOwnership: { ownership: 'per_question', sets: questions.map(number => ({
        questionId: `question:listening:${number}`,
        options: ['A', 'B', 'C'].map(label => ({ optionId: `o${number}${label}`, label, content: [{ kind: 'text', text: `${paperId} ${number}${label}` }] })),
      })) },
    },
  }] }))
  writeFileSync(path.join(dir, 'analyses', 'listening-analysis-v1.json'), JSON.stringify({
    schemaVersion: 'listening-analysis-v1', paperId, sourceAssetVersion: 3,
    materials: Object.fromEntries(materials.map((material, index) => [material.segmentId, {
      segmentId: material.segmentId, questionIds: [`question:listening:${index + 1}`],
      summaryZh: material.summary ?? '', translationZh: '',
      topic: { theme: '人与自我', themeGroup: material.themeGroup ?? '生活与学习', subtopic: material.subtopic ?? null },
      transcript: material.transcript ?? freshTranscript(),
      sentences: [],
    }])),
    questions: Object.fromEntries(questions.map(number => [`question:listening:${number}`, { officialAnswer: 'A' }])),
  }))
}

function publicationReaderFor(root, paperIds) {
  const file = path.join(root, 'publications.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, is_current INTEGER,
    visibility TEXT, publication_digest TEXT, source_asset_version INTEGER);
    CREATE TABLE sources (id TEXT, file_ref TEXT); CREATE TABLE passages (id TEXT, source_id TEXT);
    CREATE TABLE question_groups (id TEXT, passage_id TEXT)`)
  for (const paperId of paperIds) {
    db.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, 1, ?, ?, 3)').run(paperId, VERSION, 'public', `sha256:${paperId}`)
  }
  db.close()
  const actor = { session: { role: 'owner', accountKind: 'human' } }
  return action => withPublicationReader(actor, () => new DatabaseSync(file, { readOnly: true }), { setHeader() {} }, action)
}

function setup(papers) {
  const root = mkdtempSync(path.join(tmpdir(), 'listening-vectors-'))
  const assets = path.join(root, 'assets')
  for (const [paperId, materials] of Object.entries(papers)) writePaper(assets, paperId, materials)
  const runWithReader = publicationReaderFor(root, Object.keys(papers))
  const vectorsDir = path.join(root, 'vectors', 'listening')
  const store = createListeningRecLabelStore({
    paperAssetsDir: assets, labelsDir: path.join(root, 'labels'), vectorsDir, runWithReader, warn: () => {},
  })
  return { root, store, vectorsDir, runWithReader, read: () => runWithReader(() => store.getSnapshot()) }
}

test('upload validation: version, segment ids and unit length', () => {
  const good = vectorDoc('paper-a', [{ segmentId: 'listening-text-1', summary: '订餐', vector: unitAt(0) }])
  assert.equal(validateListeningVectorsDocument(good, 'paper-a').size, 1)
  assert.throws(() => validateListeningVectorsDocument({ ...good, embeddingVersion: 'qwen3-0.6b-q8@profile-v1' }), /embeddingVersion/)
  assert.throws(() => validateListeningVectorsDocument({ ...good, schemaVersion: 'similar-vectors-v1' }), /schemaVersion/)
  assert.throws(() => validateListeningVectorsDocument(good, 'paper-b'), /paperId/)
  const bad = vectorDoc('paper-a', [{ segmentId: '../x', summary: '订餐', vector: unitAt(0) }])
  assert.throws(() => validateListeningVectorsDocument(bad), /录音段/)
  const loose = vectorDoc('paper-a', [{ segmentId: 'listening-text-1', summary: '订餐', vector: unitAt(0).map(v => v * 2) }])
  assert.throws(() => validateListeningVectorsDocument(loose), /归一化/)
})

test('snapshot: versions/ layout through the reader, pending until uploaded, stale after the summary changes, no reader never caches', async () => {
  const { root, store, vectorsDir, read, runWithReader } = setup({
    'paper-a': [{ segmentId: 'listening-text-1', summary: '打电话订餐厅' }, { segmentId: 'listening-text-2', summary: '' }],
    'paper-b': [{ segmentId: 'listening-text-1', summary: '问路去博物馆' }],
  })
  try {
    // 没有发布读者：只认旧的 latest/ 布局，这里什么都看不到，也不许缓存。
    const bare = store.getSnapshot()
    assert.equal(bare.materials.length, 0)
    assert.equal(await read().then(snapshot => snapshot.materials.length), 3, 'the empty no-reader build was not cached')

    const first = await store.buildInBackground()
    assert.equal(first.vectors.stats.missing, 2)
    assert.equal(first.vectors.stats.materialsWithoutSummary, 1, 'a material without a summary has no profile')
    const pending = listPendingListeningVectors(first)
    assert.equal(pending.total, 2)
    assert.equal(pending.embeddingVersion, LISTENING_EMBEDDING_VERSION)
    assert.deepEqual(pending.items.map(item => [item.paperId, item.segmentId, item.reason]),
      [['paper-a', 'listening-text-1', 'missing'], ['paper-b', 'listening-text-1', 'missing']])
    assert.equal(pending.items[0].profileHash, listeningProfileHash('打电话订餐厅'))
    assert.ok(!JSON.stringify(pending).includes('W:'), 'no transcript text in the pending list')

    store.writeVectors('paper-a', vectorDoc('paper-a', [{ segmentId: 'listening-text-1', summary: '打电话订餐厅', vector: unitAt(0) }]))
    // 只补 paper-b，merge 保留 paper-a 已有的段。
    store.writeVectors('paper-b', vectorDoc('paper-b', [{ segmentId: 'listening-text-1', summary: '问路去博物馆', vector: unitAt(1) }]), { merge: true })
    const filled = await read()
    assert.equal(filled.vectors.stats.fresh, 2, 'the upload invalidated the cache and the signature')
    assert.equal(listPendingListeningVectors(filled).total, 0)
    assert.deepEqual(listeningVectorHealthCounts(filled), {
      kind: 'listening', papers: 2, papersWithVectors: 2, groups: 2, fresh: 2, stale: 0, missing: 0, papersPending: 0,
      invalidFiles: 0, materialsWithoutSummary: 1, orphanFiles: 0,
    })

    // 返修改了概要：旧向量作废，列为过期，排序退回规则。
    writePaper(path.join(root, 'assets'), 'paper-b', [{ segmentId: 'listening-text-1', summary: '问路去火车站' }])
    store.invalidate()
    const after = await runWithReader(() => store.getSnapshot())
    assert.equal(after.vectors.stats.stale, 1)
    assert.equal(listPendingListeningVectors(after, { paperId: 'paper-b' }).items[0].reason, 'stale')
    const saved = JSON.parse(readFileSync(path.join(vectorsDir, 'paper-a.json'), 'utf8'))
    assert.deepEqual(Object.keys(saved).sort(), ['embeddingVersion', 'materials', 'paperId', 'schemaVersion'])
  } finally { rmSync(root, { recursive: true, force: true }) }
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

test('routes: ?kind=listening picks the listening store; kind and body schema must agree', async () => {
  const { root, store, runWithReader } = setup({ 'paper-a': [{ segmentId: 'listening-text-1', summary: '打电话订餐厅' }] })
  try {
    const agent = { session: { role: 'member', accountKind: 'import_agent' }, listeningRecLabelStore: store, similarVectorStore: { writePaperVectors: () => assert.fail('passage store') } }
    const member = await call('GET', '/api/similar-vectors/pending?kind=listening', null, { ...agent, session: { role: 'member', accountKind: 'human' } })
    assert.equal(member.status, 403)
    const pending = await runWithReader(() => call('GET', '/api/similar-vectors/pending?kind=listening&paperId=paper-a', null, agent))
    assert.equal(pending.status, 200)
    assert.equal(pending.payload.kind, 'listening')
    assert.deepEqual(pending.payload.items.map(item => item.segmentId), ['listening-text-1'])

    const doc = vectorDoc('paper-a', [{ segmentId: 'listening-text-1', summary: '打电话订餐厅', vector: unitAt(0) }])
    const noKind = await call('PUT', '/api/similar-vectors/paper-a?merge=1', doc, agent)
    assert.equal(noKind.status, 400, 'a listening document without ?kind=listening is refused, not sniffed')
    const wrong = await call('PUT', '/api/similar-vectors/paper-a?kind=listening', { ...doc, schemaVersion: 'similar-vectors-v1' }, agent)
    assert.equal(wrong.status, 400)
    const unknown = await call('PUT', '/api/similar-vectors/paper-a?kind=nope', doc, agent)
    assert.equal(unknown.status, 400)
    const put = await call('PUT', '/api/similar-vectors/paper-a?kind=listening&merge=1', doc, agent)
    assert.equal(put.status, 200)
    assert.equal(put.payload.kind, 'listening')
    assert.equal(put.payload.materials, 1)
    const after = await runWithReader(() => call('GET', '/api/similar-vectors/pending?kind=listening', null, agent))
    assert.equal(after.payload.total, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('engine setting: rules, shadow (default) or vector', () => {
  assert.equal(listeningTopicEngine(undefined), 'shadow')
  assert.equal(listeningTopicEngine('vector'), 'vector')
  assert.equal(listeningTopicEngine('rules'), 'rules')
  assert.equal(listeningTopicEngine('nope'), 'shadow')
})

test('ranking: vector topic is continuous, alike picks are skipped, candidates without vectors fall back conservatively', async () => {
  // 所有材料题干同类（细节事实），话题项决定名次。种子在 paper-s。另有 12 卷各占一根轴的背景材料，
  // 让全库均值接近 0（减均值后，种子和 paper-1 / 2 / 3 的余弦约 0.86 / 0.84 / 0.46，paper-1 和 paper-2 约 0.99）。
  const papers = {
    'paper-s': [{ segmentId: 'listening-text-1', summary: '种子：打电话订餐厅', subtopic: '饮食' }],
    'paper-1': [{ segmentId: 'listening-text-1', summary: '订餐 1', subtopic: '购物' }],
    'paper-2': [{ segmentId: 'listening-text-1', summary: '订餐 2（几乎同一件事）', subtopic: '购物' }],
    'paper-3': [{ segmentId: 'listening-text-1', summary: '订餐 3', subtopic: '家庭' }],
    'paper-4': [{ segmentId: 'listening-text-1', summary: '没有向量，同小话题', subtopic: '饮食' }],
  }
  const vectors = {
    'paper-s': mix({ 0: 1 }), 'paper-1': mix({ 0: 0.9, 1: 0.436 }), 'paper-2': mix({ 0: 0.88, 1: 0.43, 2: 0.15 }), 'paper-3': mix({ 0: 0.6, 3: 0.8 }),
  }
  for (let i = 0; i < 12; i += 1) {
    papers[`paper-z${i}`] = [{ segmentId: 'listening-text-1', summary: `背景 ${i}`, subtopic: `其他${i}` }]
    vectors[`paper-z${i}`] = mix({ [10 + i]: 1 })
  }
  const { root, store, read } = setup(papers)
  try {
    for (const [paperId, vector] of Object.entries(vectors)) {
      store.writeVectors(paperId, vectorDoc(paperId, [{ segmentId: 'listening-text-1', summary: papers[paperId][0].summary, vector }]))
    }
    const snapshot = await read()
    assert.equal(snapshot.vectors.stats.fresh, 16)
    const seed = seedOf(snapshot, { paperId: 'paper-s', questionId: 'question:listening:1', choice: null })
    const key = item => item.material.paperId

    const rules = rankMaterials(snapshot, seed, { engine: 'rules' })
    assert.equal(rules.ranker, 'rules')
    assert.equal(rules[0].material.paperId, 'paper-4', 'rules: the same subtopic first, whatever the summaries say')

    const vector = rankMaterials(snapshot, seed, { engine: 'vector' })
    assert.equal(vector.ranker, CAL.ranker)
    const order = vector.map(key)
    // paper-1 和 paper-2 都过了 topicHigh、话题项同为满分，谁先由同分打散决定；另一段和它几乎一样，被跳过。
    assert.ok(['paper-1', 'paper-2'].includes(order[0]))
    assert.deepEqual(order.slice(1, 3), ['paper-3', 'paper-4'],
      'the near-twin is skipped as too alike; the no-vector candidate comes after a similar one')
    assert.equal(order.filter(id => id === 'paper-1' || id === 'paper-2').length, 1)
    assert.ok(vector[0].similarity > CAL.strong)
    assert.deepEqual(vector[0].reasons.filter(reason => reason.kind === 'topic').map(reason => reason.label), ['场景相近'])
    assert.equal(vector[2].similarity, null, 'paper-4 has no vector')
    assert.ok(vector[1].score > vector[2].score && vector[2].score > vector[3].score,
      'the fallback is above an unrelated candidate but below a similar one')

    // 种子没有向量：整次退回规则，不混排。
    const plain = seedOf(snapshot, { paperId: 'paper-4', questionId: 'question:listening:1', choice: null })
    assert.equal(rankMaterials(snapshot, plain, { engine: 'vector' }).ranker, 'rules')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('topic scaling and the conservative fallback stay inside 0..1', () => {
  assert.equal(scaleTopic(CAL.topicLow - 0.2, CAL), 0)
  assert.equal(scaleTopic(CAL.topicHigh + 0.2, CAL), 1)
  const fallback = scaleTopic(CAL.fallbackSimilarity, CAL)
  assert.ok(fallback > 0 && fallback < scaleTopic(CAL.strong, CAL), 'fallback is well below 「场景相近」')
})

test('recordings: clustering yields every 20 materials, so that one step reads little back from swap', () => {
  assert.ok([...recordingClusterSteps(Array.from({ length: 400 }, () => null))].length >= 40)
})

test('recordings: an adapted copy of the same recording clusters with it; different recordings do not', async () => {
  const body = 'I have been thinking about joining the school drama club this term but I am worried that rehearsals will take too much time away from my homework and my part time job at the bookshop on weekends'
  const adapted = body.replace('drama club', 'music club').replace('bookshop', 'cafe').replace('on weekends', 'every Saturday')
  const keys = recordingClusters([`Text 3 W: ${body}`, `M: ${adapted}`, freshTranscript(), 'W: Too short.'].map(recordingShingles))
  assert.equal(keys[0], 0)
  assert.equal(keys[1], 0, 'a few changed words still count as the same recording')
  assert.equal(keys[2], 2)
  assert.equal(keys[3], null, 'too short to judge')

  const { root, store, read } = setup({
    'paper-s': [{ segmentId: 'listening-text-1', summary: '社团', transcript: `W: ${body}` }],
    'paper-b': [{ segmentId: 'listening-text-1', summary: '社团', transcript: `W: ${adapted}` }],
    'paper-c': [{ segmentId: 'listening-text-1', summary: '社团' }],
  })
  try {
    const snapshot = await read()
    assert.equal(snapshot.recordingKeys.get('paper-b|listening-text-1'), snapshot.recordingKeys.get('paper-s|listening-text-1'))
    const seed = seedOf(snapshot, { paperId: 'paper-s', questionId: 'question:listening:1', choice: null })
    const picked = rankMaterials(snapshot, seed).map(item => materialKey(item.material.paperId, item.material.segmentId))
    assert.deepEqual(picked, ['paper-c|listening-text-1'], 'the adapted copy of the seed recording is not recommended')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

async function recommend(context, query) {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  let status = null
  let payload = null
  await runRoutes(createListeningRecRoutes(), {
    request: { method: 'GET', headers: {} }, response: { setHeader() {} }, url: new URL(`http://x/api/listening-recommendations?${query}`),
    context: {
      authMode: 'enforced', session: { role: 'member', accountKind: 'human' },
      openUserDatabase: () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} }), resolveDataUserId: () => 'u1',
      sendJson: (_r, code, value) => { status = code; payload = value }, ...context,
    },
  })
  return { status, payload }
}

test('routes: shadow serves rules and logs the vector ranking; vector serves it; a failing vector side never breaks the answer', async () => {
  const papers = {
    'paper-s': [{ segmentId: 'listening-text-1', summary: '种子：打电话订餐厅', subtopic: '饮食' }],
    'paper-1': [{ segmentId: 'listening-text-1', summary: '订餐', subtopic: '购物' }],
    'paper-4': [{ segmentId: 'listening-text-1', summary: '同小话题，场景不同', subtopic: '饮食' }],
  }
  const vectors = { 'paper-s': mix({ 0: 1 }), 'paper-1': mix({ 0: 0.95, 1: 0.3 }), 'paper-4': mix({ 5: 1 }) }
  for (let i = 0; i < 8; i += 1) {
    papers[`paper-z${i}`] = [{ segmentId: 'listening-text-1', summary: `背景 ${i}`, subtopic: `其他${i}` }]
    vectors[`paper-z${i}`] = mix({ [10 + i]: 1 })
  }
  const { root, store, runWithReader } = setup(papers)
  const lines = []
  const restore = captureLogLines(line => lines.push(line))
  try {
    for (const [paperId, vector] of Object.entries(vectors)) {
      store.writeVectors(paperId, vectorDoc(paperId, [{ segmentId: 'listening-text-1', summary: papers[paperId][0].summary, vector }]))
    }
    const query = 'paperId=paper-s&questionId=question:listening:1'
    const first = response => response.payload.materials[0].paperId
    const shadow = await runWithReader(() => recommend({ listeningRecLabelStore: store }, query))
    assert.equal(shadow.status, 200)
    assert.equal(first(shadow), 'paper-4', 'shadow serves the rules ranking (same subtopic first)')
    assert.equal('ranker' in shadow.payload, false, 'the ranker name stays out of the student response')
    const logged = lines.map(line => JSON.parse(line)).find(entry => entry.ev === 'listening_rec_shadow')
    assert.ok(logged, 'shadow logs the vector ranking')
    assert.equal(logged.ranker, CAL.ranker)
    assert.equal(logged.vector[0].key, 'paper-1|listening-text-1')
    assert.equal(logged.shown[0], 'paper-4|listening-text-1')

    const vector = await runWithReader(() => recommend({ listeningRecLabelStore: store, listeningTopicEngine: 'vector' }, query))
    assert.equal(first(vector), 'paper-1')

    lines.length = 0
    const broken = { getSnapshot: () => { const snapshot = store.getSnapshot(); return { ...snapshot, vectors: { ...snapshot.vectors, matrix: null } } } }
    const failed = await runWithReader(() => recommend({ listeningRecLabelStore: broken }, query))
    assert.equal(failed.status, 200)
    assert.deepEqual(failed.payload.materials, shadow.payload.materials, 'the rules answer is unaffected')
    assert.ok(lines.some(line => JSON.parse(line).ev === 'listening_rec_shadow_failed'))
  } finally {
    restore()
    rmSync(root, { recursive: true, force: true })
  }
})

test('merge drops stored segments the paper no longer has', async () => {
  const { root, store, vectorsDir, read } = setup({ 'paper-a': [{ segmentId: 'listening-text-1', summary: '打电话订餐厅' }] })
  try {
    const old = vectorDoc('paper-a', [{ segmentId: 'listening-text-9', summary: '返修前的旧段', vector: unitAt(1) }])
    store.writeVectors('paper-a', old)
    await read()
    const doc = vectorDoc('paper-a', [{ segmentId: 'listening-text-1', summary: '打电话订餐厅', vector: unitAt(0) }])
    const result = store.writeVectors('paper-a', doc, { merge: true })
    assert.equal(result.materials, 1)
    const stored = JSON.parse(readFileSync(path.join(vectorsDir, 'paper-a.json'), 'utf8'))
    assert.deepEqual(Object.keys(stored.materials), ['listening-text-1'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('daily health speaks of listening segments, not papers', async () => {
  const { evaluateVectorHealth, PENDING_ALERT_AFTER_MS } = await import('../monitoring/vectorHealth.mjs')
  const counts = (missing, withoutSummary) => ({ listening: { kind: 'listening', stale: 0, missing, papersPending: 1, materialsWithoutSummary: withoutSummary } })
  let { state } = evaluateVectorHealth({}, counts(4, 2), 0)
  let notes
  ;({ state, notes } = evaluateVectorHealth(state, counts(4, 2), PENDING_ALERT_AFTER_MS))
  assert.match(notes[0].text, /4 段向量待补/u)
  assert.match(notes[0].text, /--kind listening/u)
  ;({ notes } = evaluateVectorHealth(state, counts(0, 3), PENDING_ALERT_AFTER_MS + 1))
  assert.match(notes[0].text, /没有中文概要、算不了向量的听力段从 2 变成 3/u)
})

test('refresh after publish keeps serving the old snapshot and swaps in the rebuilt one', async () => {
  const { root, store, runWithReader } = setup({ 'paper-a': [{ segmentId: 'listening-text-1', summary: '打电话订餐厅' }] })
  try {
    const first = await runWithReader(() => store.getSnapshot())
    const pending = store.refresh()
    assert.equal(await runWithReader(() => store.getSnapshot()), first, 'the old snapshot is served while the rebuild runs')
    const rebuilt = await pending
    assert.ok(rebuilt && rebuilt !== first)
    assert.equal(await runWithReader(() => store.getSnapshot()), rebuilt)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
