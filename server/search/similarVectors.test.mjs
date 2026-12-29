// Similar passages v3 (Spec 第 8 节 测试接缝): profile, codec, store binding,
// read-time ranking, engine modes and fallback, feedback log, upload route.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  EMBEDDING_DIMENSIONS, EMBEDDING_VERSION, buildPaperProfiles, buildProfileText, groupSummaryText, profileHash, textHash,
} from '../../shared/similar/profile.mjs'
import { decodeFloat16Base64, encodeFloat16Base64 } from '../../shared/similar/vectorCodec.mjs'
import { DatabaseSync } from 'node:sqlite'
import { heldBy, leastHeld } from '../../scripts/lib/threadHeld.mjs'
import { withPublicationReader } from '../paper-canonical/visibility.mjs'
import { runRoutes } from '../router/index.mjs'
import { CLIENT_FEEDBACK_EVENTS, createSimilarFeedbackLog, parseClientFeedback } from './similarFeedbackLog.mjs'
import { createSimilarQuestionsRoutes, createSimilarQuestionsStore, logPassagesShown } from './similarQuestions.mjs'
import {
  VECTOR_CALIBRATIONS, calibrationFor, createSimilarVectorStore, prepareVectorMatrix, prepareVectorMatrixSteps,
  rankByVector, validateSimilarVectorsDocument,
} from './similarVectors.mjs'

const D = EMBEDDING_DIMENSIONS

// Deterministic unit vectors: `axis` sets the main direction, `mix` blends in a second axis.
function unit(axis, mix = null, weight = 0) {
  const vector = new Float32Array(D)
  vector[axis] = 1
  if (mix != null) vector[mix] += weight
  let norm = 0
  for (const value of vector) norm += value * value
  norm = Math.sqrt(norm)
  return vector.map(value => value / norm)
}

// cos(seed, unit(0, k, w)) = 1/sqrt(1+w²): w for a wanted similarity s.
const weightFor = similarity => Math.sqrt(1 / (similarity * similarity) - 1)

// Ranking tests use raw cosines (no centring) so the wanted similarities stay exact.
const RAW_LINES = { ranker: 'test', centered: false, floor: 0.45, strong: 0.6, realExamBonus: 0.02, mmrLambda: 0.9 }

function snapshotOf(rows, calibration = RAW_LINES) {
  return {
    generation: 1,
    calibration,
    ids: rows.map(row => row.groupId),
    rows: rows.map(({ vector, ...row }) => ({ family: 'reading', textHash: null, ...row })),
    indexById: new Map(rows.map((row, index) => [row.groupId, index])),
    matrix: prepareVectorMatrix(rows.map(row => row.vector), calibration),
  }
}

test('profile text joins summaries, unique leaf topics and genre; hashes bind the version', () => {
  assert.equal(groupSummaryText({ paragraphs: [{ summary: '第一段。' }, { summary: ' 第二段 ' }, { summary: '' }] }), '第一段。第二段')
  const text = buildProfileText({
    summary: '大意', topicLabels: ['人与自我-生活与学习-个人生活', '人与社会-生活与学习-个人生活', '人与自然-环境保护-人与环境'], genre: '说明',
  })
  assert.equal(text, '大意。话题：个人生活、人与环境。体裁：说明')
  assert.equal(buildProfileText({ summary: '  ', topicLabels: ['a-b-c'] }), null)
  assert.match(profileHash(text), /^sha256:[0-9a-f]{64}$/)
  assert.notEqual(profileHash(text), profileHash(`${text} `))
  // Same article, different numbering / blanks / punctuation → same textHash.
  const article = 'The quick brown fox jumps over the lazy dog near the river bank today.'
  assert.equal(textHash(article), textHash(`21. ${article.toUpperCase()} __1__`))
  assert.equal(textHash('short'), null)

  const profiles = buildPaperProfiles({
    paragraphSummaries: { groups: [{ groupId: 'g:r', paragraphs: [{ summary: '讲旅行' }] }, { groupId: 'g:w', paragraphs: [{ summary: '写作' }] }] },
    publicSearchMetadata: { groups: [
      { groupId: 'g:r', family: 'reading', genre: '应用', topicLabels: ['人与自我-生活与学习-个人生活'] },
      { groupId: 'g:w', family: 'application-writing', genre: '应用', topicLabels: [] },
      { groupId: 'g:c', family: 'cloze', genre: '记叙', topicLabels: [] },
    ] },
  })
  assert.deepEqual([...profiles.keys()], ['g:r'], 'writing and groups without summaries have no profile')
})

test('float16 codec round-trips unit vectors within 1e-3 cosine', () => {
  const vector = new Float32Array(D)
  for (let i = 0; i < D; i += 1) vector[i] = Math.sin(i * 12.9898) * 43758.5453 % 1
  let norm = 0
  for (const value of vector) norm += value * value
  const normalized = vector.map(value => value / Math.sqrt(norm))
  const decoded = decodeFloat16Base64(encodeFloat16Base64(normalized), D)
  let cos = 0
  for (let i = 0; i < D; i += 1) cos += decoded[i] * normalized[i]
  assert.ok(cos > 0.999, `cos ${cos}`)
  assert.equal(decodeFloat16Base64(encodeFloat16Base64(normalized.slice(0, 10)), D), null)
})

function vectorDoc(paperId, groups) {
  return {
    schemaVersion: 'similar-vectors-v1', embeddingVersion: EMBEDDING_VERSION, paperId,
    groups: Object.fromEntries(groups.map(group => [group.groupId, {
      family: group.family || 'reading', profileHash: group.profileHash, textHash: group.textHash ?? null,
      vector: encodeFloat16Base64(group.vector),
    }])),
  }
}

test('upload validation rejects wrong version, foreign groups and unnormalised vectors', () => {
  const good = vectorDoc('paper-a', [{ groupId: 'group:paper-a:reading-a', profileHash: `sha256:${'a'.repeat(64)}`, vector: unit(1) }])
  assert.equal(validateSimilarVectorsDocument(good, 'paper-a').size, 1)
  assert.throws(() => validateSimilarVectorsDocument({ ...good, embeddingVersion: 'other' }), /embeddingVersion/)
  assert.throws(() => validateSimilarVectorsDocument(good, 'paper-b'), /paperId/)
  const foreign = vectorDoc('paper-a', [{ groupId: 'group:paper-b:reading-a', profileHash: `sha256:${'a'.repeat(64)}`, vector: unit(1) }])
  assert.throws(() => validateSimilarVectorsDocument(foreign), /不属于/)
  const loose = vectorDoc('paper-a', [{ groupId: 'group:paper-a:reading-a', profileHash: `sha256:${'a'.repeat(64)}`, vector: unit(1).map(v => v * 2) }])
  assert.throws(() => validateSimilarVectorsDocument(loose), /归一化/)
})

// Production layout: only versions/<v>/, and the current version comes from the
// publication record in the database (no latest/ directory).
const VERSION = 'v3'
function writePaper(root, paperId, groups, { dirName = path.join('versions', VERSION) } = {}) {
  const dir = path.join(root, paperId, dirName)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'paper-asset.json'), JSON.stringify({ paper: { paperId }, content: { groups: {} } }))
  writeFileSync(path.join(dir, 'paragraph-summaries-v1.json'), JSON.stringify({
    schemaVersion: 'paragraph-summaries-v1', paperId,
    groups: groups.map(group => ({ groupId: group.groupId, paragraphs: [{ summary: group.summary }] })),
  }))
  writeFileSync(path.join(dir, 'public-search-metadata-v1.json'), JSON.stringify({
    schemaVersion: 'public-search-metadata-v1', paperId,
    groups: groups.map(group => ({ groupId: group.groupId, family: 'reading', genre: '说明', topicLabels: ['人与自然-自然生态-人与动植物'], metadata: { slot: group.slot } })),
  }))
  return groups.map(group => ({
    ...group, profileHash: profileHash(buildProfileText({ summary: group.summary, topicLabels: ['x-x-人与动植物'], genre: '说明' })),
  }))
}

// A file-backed publication DB and the runWithReader the server passes (staff actor, own connection).
function publicationReaderFor(root, paperIds, { staffOnly = [] } = {}) {
  const file = path.join(root, 'publications.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, is_current INTEGER,
    visibility TEXT, publication_digest TEXT, source_asset_version INTEGER);
    CREATE TABLE sources (id TEXT, file_ref TEXT); CREATE TABLE passages (id TEXT, source_id TEXT);
    CREATE TABLE question_groups (id TEXT, passage_id TEXT)`)
  for (const paperId of paperIds) {
    db.prepare('INSERT INTO canonical_paper_publications VALUES (?, ?, 1, ?, ?, 3)').run(paperId, VERSION, staffOnly.includes(paperId) ? 'staff' : 'public', `sha256:${paperId}`)
  }
  db.close()
  const actor = { session: { role: 'owner', accountKind: 'human' } }
  const open = () => new DatabaseSync(file, { readOnly: true })
  const runWithReader = action => withPublicationReader(actor, open, { setHeader() {} }, action)
  // Counts connections opened for the member, so a test can catch work done in a finished request's context.
  runWithReader.memberOpens = 0
  runWithReader.asMember = action => withPublicationReader({ session: { role: 'member', accountKind: 'human' } },
    () => { runWithReader.memberOpens += 1; return open() }, { setHeader() {} }, action)
  return runWithReader
}

test('store loads only vectors whose profileHash matches the published profile', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'similar-vectors-'))
  try {
    const assets = path.join(root, 'assets')
    const vectorsDir = path.join(root, 'vectors')
    const [a, b] = writePaper(assets, 'paper-a', [
      { groupId: 'group:paper-a:reading-a', summary: '熊猫保护', slot: 'A' },
      { groupId: 'group:paper-a:reading-b', summary: '海洋污染', slot: 'B' },
    ])
    const runWithReader = publicationReaderFor(root, ['paper-a'])
    const warnings = []
    const store = createSimilarVectorStore({ paperAssetsDir: assets, vectorsDir, runWithReader, warn: message => warnings.push(message) })
    const read = () => runWithReader(() => store.getSnapshot())
    assert.equal((await read()).stats.groups, 0)
    assert.equal((await read()).stats.missing, 2)
    store.invalidate()

    const stale = { ...b, profileHash: `sha256:${'0'.repeat(64)}` }
    const written = store.writePaperVectors('paper-a', { ...vectorDoc('paper-a', [{ ...a, vector: unit(1) }, { ...stale, vector: unit(2) }]), extra: 'x'.repeat(10) })
    assert.equal(written.groups, 2)
    const savedDoc = JSON.parse(readFileSync(path.join(vectorsDir, 'paper-a.json'), 'utf8'))
    assert.equal(savedDoc.extra, undefined, 'only validated fields are stored')
    assert.deepEqual(readdirSync(vectorsDir), ['paper-a.json'])
    const snapshot = await read()
    assert.deepEqual(snapshot.ids, ['group:paper-a:reading-a'])
    assert.equal(snapshot.stats.stale, 1)
    assert.ok(warnings.some(message => message.includes('过期 1')))

    // A fresh file shipped in the published version fills a group the side store has stale.
    const shipped = path.join(assets, 'paper-a', 'versions', VERSION, 'similar-vectors-v1.json')
    writeFileSync(shipped, JSON.stringify(vectorDoc('paper-a', [{ ...b, vector: unit(3) }])))
    store.invalidate()
    assert.deepEqual((await read()).ids, ['group:paper-a:reading-a', 'group:paper-a:reading-b'])
    assert.equal((await read()).stats.stale, 0)
    rmSync(shipped)

    writeFileSync(path.join(vectorsDir, 'paper-a.json'), '{"broken"')
    store.invalidate()
    assert.equal((await read()).stats.invalidFiles, 1)
    assert.equal((await read()).stats.groups, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ranking: pool filters, floor, text dedupe, 真题 bonus, no slot bonus, MMR and stable ties', () => {
  const s = similarity => unit(0, 1, weightFor(similarity))
  const rows = [
    { groupId: 'group:seed:a', paperId: 'seed', vector: unit(0), textHash: 'sha256:seed' },
    { groupId: 'group:seed:b', paperId: 'seed', vector: s(0.95) }, // same paper
    { groupId: 'group:p1:a', paperId: 'p1', vector: s(0.80) },
    { groupId: 'group:p2:a', paperId: 'p2', vector: s(0.79) }, // same slot as the seed: no bonus any more
    { groupId: 'group:p3:a', paperId: 'p3', vector: s(0.90), textHash: 'sha256:seed' }, // same article as seed
    { groupId: 'group:p4:a', paperId: 'p4', vector: s(0.70), textHash: 'sha256:dup' },
    { groupId: 'group:p5:a', paperId: 'p5', vector: s(0.71), textHash: 'sha256:dup' }, // dup of p4; p4 is 真题
    { groupId: 'group:p6:a', paperId: 'p6', vector: s(0.40) }, // below floor
    { groupId: 'group:p7:a', paperId: 'p7', vector: s(0.85) }, // excluded
    { groupId: 'group:p8:a', paperId: 'p8', vector: s(0.88) }, // hidden
    { groupId: 'group:p9:a', paperId: 'p9', vector: s(0.65), family: 'cloze' }, // other family
    { groupId: 'group:p10:a', paperId: 'p10', vector: s(0.60) }, // same passage id as seed
  ]
  const meta = new Map([
    ['group:seed:a', { passageId: 'passage-seed' }],
    ['group:p4:a', { sourceType: 'real_exam', year: 2020 }],
    ['group:p5:a', { sourceType: 'mock', year: 2026 }],
    ['group:p10:a', { passageId: 'passage-seed' }],
  ])
  const snapshot = snapshotOf(rows)
  const ranked = rankByVector(snapshot, 'group:seed:a', {
    limit: 5, exclude: new Set(['group:p7:a']), isEligible: id => id !== 'group:p8:a', fetchMeta: () => meta,
  })
  // Three clear the floor, so three come back: nothing below it pads the list.
  assert.deepEqual(ranked.results.map(row => row.groupId), ['group:p1:a', 'group:p2:a', 'group:p4:a'])
  assert.equal(ranked.totalInPool, 3)
  assert.ok(ranked.results.every(row => !('slotReason' in row)))
  assert.equal(ranked.results[0].band, '很像')
  assert.equal(ranked.results[2].band, '很像')
  assert.equal(ranked.results[2].realExam, true)
  assert.ok(Math.abs(ranked.results[2].final - (ranked.results[2].similarity + RAW_LINES.realExamBonus)) < 1e-4)
  assert.equal(ranked.ranker, 'test')
  assert.equal(rankByVector(snapshot, 'group:missing', { limit: 5 }), null)

  // A band follows the snapshot's own lines, not a constant.
  const strict = rankByVector(snapshotOf(rows, { ...RAW_LINES, strong: 0.75 }), 'group:seed:a', {
    limit: 5, exclude: new Set(['group:p7:a']), isEligible: id => id !== 'group:p8:a', fetchMeta: () => meta,
  })
  assert.deepEqual(strict.results.map(row => row.band), ['很像', '很像', '相近'])

  // MMR λ 0.9: a clearly different candidate still beats a near-copy of the first pick,
  // but only when its own similarity is close; a much weaker one does not jump ahead.
  const mmrRows = [
    { groupId: 'group:s:a', paperId: 's', vector: unit(0) },
    { groupId: 'group:x1:a', paperId: 'x1', vector: unit(0, 1, weightFor(0.80)) },
    { groupId: 'group:x2:a', paperId: 'x2', vector: unit(0, 1, weightFor(0.79)) },
    { groupId: 'group:y1:a', paperId: 'y1', vector: unit(0, 2, weightFor(0.75)) },
    { groupId: 'group:z1:a', paperId: 'z1', vector: unit(0, 3, weightFor(0.50)) },
  ]
  const mmr = rankByVector(snapshotOf(mmrRows), 'group:s:a', { limit: 3 })
  assert.deepEqual(mmr.results.map(row => row.groupId), ['group:x1:a', 'group:y1:a', 'group:x2:a'])

  // Equal scores: newer year first, then groupId.
  const tieRows = [
    { groupId: 'group:s:a', paperId: 's', vector: unit(0) },
    { groupId: 'group:b:a', paperId: 'b', vector: unit(0, 1, 1) },
    { groupId: 'group:a:a', paperId: 'a', vector: unit(0, 2, 1) },
    { groupId: 'group:c:a', paperId: 'c', vector: unit(0, 3, 1) },
  ]
  const tieMeta = new Map([['group:c:a', { year: 2025 }], ['group:a:a', { year: 2020 }], ['group:b:a', { year: 2020 }]])
  const ties = rankByVector(snapshotOf(tieRows), 'group:s:a', { limit: 3, fetchMeta: () => tieMeta })
  assert.deepEqual(ties.results.map(row => row.groupId), ['group:c:a', 'group:a:a', 'group:b:a'])
})

test('calibration: score lines are bound to the vector version; centring removes the shared direction', () => {
  assert.deepEqual(calibrationFor(EMBEDDING_VERSION), {
    ranker: 'centered-v1', centered: true, floor: 0.16, strong: 0.40, realExamBonus: 0.01, mmrLambda: 0.9,
  })
  assert.equal(calibrationFor('qwen3-0.6b-fp32@profile-v9'), null)
  assert.ok(Object.isFrozen(VECTOR_CALIBRATIONS))

  // A snapshot whose version has no lines ranks nothing: the caller falls back to rules.
  const rows = [
    { groupId: 'group:s:a', paperId: 's', vector: unit(0) },
    { groupId: 'group:t:a', paperId: 't', vector: unit(0, 1, weightFor(0.9)) },
  ]
  assert.equal(rankByVector({ ...snapshotOf(rows), calibration: null }, 'group:s:a', { limit: 5 }), null)

  // Every vector leans on axis 9 (the shared direction); the topic lives on axes 0–2.
  // Raw cosines are all high; after centring, same-topic stays close and other topics drop below zero.
  const lean = (axis, other, weight) => {
    const vector = new Float32Array(D)
    vector[9] = 2
    vector[axis] = 1
    if (other != null) vector[other] = weight
    const norm = Math.hypot(...vector)
    return vector.map(value => value / norm)
  }
  const vectors = [lean(0), lean(0, 1, 0.2), lean(1), lean(2), lean(1, 2, 1)]
  const raw = prepareVectorMatrix(vectors, { centered: false })
  const centred = prepareVectorMatrix(vectors, calibrationFor(EMBEDDING_VERSION))
  const cosine = (matrix, a, b) => { let sum = 0; for (let i = 0; i < D; i += 1) sum += matrix[a * D + i] * matrix[b * D + i]; return sum }
  assert.ok(cosine(raw, 0, 3) > 0.75, 'raw: unrelated pair looks alike')
  assert.ok(cosine(centred, 0, 1) > 0.5, 'centred: same topic stays close')
  assert.ok(cosine(centred, 0, 3) < 0, 'centred: unrelated pair drops below zero')
  for (let row = 0; row < vectors.length; row += 1) assert.ok(Math.abs(cosine(centred, row, row) - 1) < 1e-5, 'rows stay unit length')
})

test('the matrix is built 256 rows at a time, the copy included', () => {
  const vectors = Array.from({ length: 600 }, (_, row) => unit(row % 7))
  const steps = [...prepareVectorMatrixSteps(vectors, calibrationFor(EMBEDDING_VERSION))]
  for (const part of ['copy', 'mean', 'centre']) assert.ok(steps.includes(`matrix:${part}:512`), part)
  assert.throws(() => prepareVectorMatrix([unit(0), unit(1).slice(1)], null), /vector 1 has \d+ dimensions/)
})

test('store: background builds read the versions/ layout through their own reader; no reader never caches', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'similar-warm-'))
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  try {
    const assets = path.join(root, 'assets')
    const vectorsDir = path.join(root, 'vectors')
    const [a, b] = writePaper(assets, 'paper-a', [
      { groupId: 'group:paper-a:reading-a', summary: '熊猫保护' },
      { groupId: 'group:paper-a:reading-b', summary: '海洋污染' },
    ])
    mkdirSync(vectorsDir, { recursive: true })
    writeFileSync(path.join(vectorsDir, 'paper-a.json'), JSON.stringify(vectorDoc('paper-a', [{ ...a, vector: unit(1) }, { ...b, vector: unit(2) }])))
    const runWithReader = publicationReaderFor(root, ['paper-a'])

    // No reader (outside any request, no runWithReader): only latest/ would be visible,
    // so it sees nothing here — and must not cache that.
    const bare = createSimilarVectorStore({ paperAssetsDir: assets, vectorsDir, warn: () => {} })
    assert.equal(bare.getSnapshot().stats.groups, 0)
    assert.equal(bare.isWarm(), false, 'an empty no-reader snapshot is never cached')
    bare.warm()
    await sleep(20)
    assert.equal(bare.isWarm(), false, 'warm without runWithReader builds nothing')
    assert.equal(await bare.buildInBackground(), null)

    // Time scaled 1:50 against production (30 s quiet, uploads ≥ 3 s apart).
    const store = createSimilarVectorStore({ paperAssetsDir: assets, vectorsDir, runWithReader, warn: () => {}, rewarmQuietMs: 600 })
    assert.equal(store.isWarm(), false)
    store.warm()
    await sleep(50)
    assert.equal(store.isWarm(), true, 'warm built it before any request, outside any request context')
    const first = store.getSnapshot()
    assert.equal(first.stats.groups, 2, 'versions/ layout read through the publication record')
    assert.equal(first.generation, 1, 'the request reuses the warm snapshot')
    assert.ok(first.calibration, 'snapshot carries the calibrated lines for this version')

    const upload = n => store.writePaperVectors('paper-a', vectorDoc('paper-a', [
      { ...a, vector: unit(n) }, { ...b, vector: unit(n + 10) },
    ]))
    for (const n of [3, 4, 5]) {
      upload(n)
      assert.equal(store.isWarm(), false, 'each upload drops the snapshot')
      await sleep(60) // ≈ 3 s apart, well inside the quiet window
    }
    assert.equal(store.isWarm(), false, 'no rebuild while uploads keep coming')
    await sleep(900)
    assert.equal(store.isWarm(), true, 'rebuilt after the quiet spell')
    assert.equal(store.getSnapshot().generation, 2, 'three uploads 3 s apart rebuild exactly once')
    assert.equal(store.getSnapshot().stats.groups, 2)

    // A request in the middle of a batch still builds on demand, and the pending warm then does nothing.
    upload(6)
    assert.equal((await runWithReader(() => store.getSnapshot())).generation, 3)
    await sleep(900)
    assert.equal(store.getSnapshot().generation, 3)

    // Rules-only servers never rebuild in the background.
    const idle = createSimilarVectorStore({ paperAssetsDir: assets, vectorsDir, runWithReader, warn: () => {}, autoWarm: false, rewarmQuietMs: 10 })
    idle.writePaperVectors('paper-a', vectorDoc('paper-a', [{ ...a, vector: unit(9) }]))
    await sleep(50)
    assert.equal(idle.isWarm(), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('store: an upload inside a member request still rebuilds with the staff reader; content matches across readers', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'similar-member-'))
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  try {
    const assets = path.join(root, 'assets')
    const vectorsDir = path.join(root, 'vectors')
    const [a] = writePaper(assets, 'paper-a', [{ groupId: 'group:paper-a:reading-a', summary: '熊猫保护' }])
    const [b] = writePaper(assets, 'paper-b', [{ groupId: 'group:paper-b:reading-a', summary: '海洋污染' }])
    mkdirSync(vectorsDir, { recursive: true })
    writeFileSync(path.join(vectorsDir, 'paper-b.json'), JSON.stringify(vectorDoc('paper-b', [{ ...b, vector: unit(2) }])))
    // paper-b is staff-only (soft-published); only versions/ exists on disk.
    const runWithReader = publicationReaderFor(root, ['paper-a', 'paper-b'], { staffOnly: ['paper-b'] })
    const store = createSimilarVectorStore({ paperAssetsDir: assets, vectorsDir, runWithReader, warn: () => {}, rewarmQuietMs: 40 })

    // The upload runs inside a member's request: the debounce timer inherits that context.
    await runWithReader.asMember(async () => {
      store.writePaperVectors('paper-a', vectorDoc('paper-a', [{ ...a, vector: unit(1) }]))
    })
    const opensAfterRequest = runWithReader.memberOpens
    await sleep(300)
    assert.equal(runWithReader.memberOpens, opensAfterRequest, 'the background build never reopens the finished member request\'s connection')
    assert.equal(store.isWarm(), true, 'rebuilt in the background after the member request ended')
    const background = store.getSnapshot()
    assert.deepEqual(background.ids, ['group:paper-a:reading-a', 'group:paper-b:reading-a'], 'staff-only paper included')

    // A snapshot built on demand inside a member request holds the same groups;
    // who may see what is filtered per request by isEligible, not baked into the snapshot.
    store.invalidate()
    const onDemand = await runWithReader.asMember(() => store.getSnapshot())
    assert.deepEqual(onDemand.ids, background.ids)
    assert.deepEqual(Array.from(onDemand.matrix), Array.from(background.matrix))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ranking 3000 groups stays under 20 ms per request', async () => {
  const rows = []
  let seed = 7
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5
  for (let i = 0; i < 3000; i += 1) {
    const vector = new Float32Array(D)
    let norm = 0
    for (let j = 0; j < D; j += 1) { vector[j] = random(); norm += vector[j] * vector[j] }
    for (let j = 0; j < D; j += 1) vector[j] /= Math.sqrt(norm)
    // Mix half of them toward the seed so the floor keeps a realistic pool.
    if (i % 2 && i) for (let j = 0; j < D; j += 1) vector[j] = 0.7 * rows[0].vector[j] + 0.7 * vector[j]
    let n2 = 0
    for (const value of vector) n2 += value * value
    rows.push({ groupId: `group:p${i}:a`, paperId: `p${i}`, vector: vector.map(value => value / Math.sqrt(n2)) })
  }
  const snapshot = snapshotOf(rows)
  rankByVector(snapshot, 'group:p0:a', { limit: 5 })
  const runs = 20
  const perRequest = await leastHeld(20, () => heldBy(() => {
    for (let i = 0; i < runs; i += 1) rankByVector(snapshot, `group:p${i * 2}:a`, { limit: 5 })
  }).heldMs / runs)
  assert.ok(perRequest < 20, `${perRequest.toFixed(1)} ms per request`)
})

function fakeDb(groups) {
  // Answers only the two queries the vector path issues for its picks.
  return {
    prepare(sql) {
      return {
        all: (...ids) => {
          if (sql.includes('question_group_topic_labels')) {
            return ids.flatMap(id => (groups[id]?.topics || []).map(label => ({ question_group_id: id, label })))
          }
          return ids.filter(id => groups[id]).map(id => ({
            group_id: id, title: groups[id].title || id, passage_id: groups[id].passageId || id, group_type: 'reading',
            year: groups[id].year ?? null, region: null, paper_name: groups[id].paper || '', source_type: groups[id].sourceType || 'mock',
          }))
        },
        get: id => (groups[id] ? { group_id: id, group_type: 'reading', passage_id: groups[id].passageId || id } : undefined),
      }
    },
  }
}

test('engine modes: shadow shows rules, vector shows vectors, seeds without a vector fall back', () => {
  const vectorRows = [
    { groupId: 'group:s:reading-a', paperId: 's', vector: unit(0) },
    { groupId: 'group:t:reading-a', paperId: 't', vector: unit(0, 1, weightFor(0.7)) },
  ]
  const snapshot = snapshotOf(vectorRows)
  const vectorStore = { getSnapshot: () => snapshot, invalidate() {} }
  const facetIndex = new Map([
    ['group:s:reading-a', { groupType: 'reading', paperId: 's' }],
    ['group:t:reading-a', { groupType: 'reading', paperId: 't' }],
    ['group:u:reading-a', { groupType: 'reading', paperId: 'u' }],
  ])
  const db = fakeDb({
    'group:s:reading-a': { topics: ['人与自然-自然生态-人与动植物'] },
    'group:t:reading-a': { topics: ['人与自然-自然生态-人与动植物'], year: 2024, sourceType: 'real_exam', title: 'Pandas' },
    'group:u:reading-a': { topics: ['人与自然-自然生态-人与动植物'] },
  })
  const make = engineMode => createSimilarQuestionsStore({
    getTeachingFacetIndex: () => facetIndex, paperAssetsDir: '/nonexistent', vectorStore, engineMode, warn: () => {},
  })

  const shadow = make('shadow').findSimilarPassagesWithShadow(db, { groupId: 'group:s:reading-a' })
  assert.equal(shadow.result.engine, 'rules')
  assert.deepEqual(shadow.shadow.vector.results.map(row => row.groupId), ['group:t:reading-a'])
  assert.equal(shadow.shadow.vector.ranker, 'test', 'shadow log tells the vector ranking version apart')
  assert.equal(shadow.shadow.rules.ranker, undefined)

  // The shown line names the ranker too (vector mode), so recalibration never mixes raw and centred scores.
  const logged = []
  const context = { similarFeedbackLog: { append: entry => logged.push(entry) } }
  logPassagesShown(context, { groupId: 'group:s:reading-a' }, make('vector').findSimilarPassages(db, { groupId: 'group:s:reading-a' }), null)
  logPassagesShown(context, { groupId: 'group:s:reading-a' }, shadow.result, shadow.shadow)
  assert.deepEqual(logged.map(entry => [entry.event, entry.ranker ?? null]), [['shown', 'test'], ['shown', null], ['shadow', null]])
  assert.equal(logged[2].vector.ranker, 'test')

  const vector = make('vector').findSimilarPassages(db, { groupId: 'group:s:reading-a' })
  assert.equal(vector.engine, 'vector')
  assert.equal(vector.results[0].band, '很像')
  assert.deepEqual(vector.results[0].reasons.map(reason => reason.kind), ['similarity-band', 'topic-match', 'authentic-source'])
  assert.equal(vector.notice, '库里和这篇相近的就这些')
  assert.equal(vector.results[0].score, vector.results[0].similarity + 0.02)

  const fallback = make('vector').findSimilarPassages(db, { groupId: 'group:u:reading-a' })
  assert.equal(fallback.engine, 'rules', 'seed without a vector uses the v2 rules')

  const broken = createSimilarQuestionsStore({
    getTeachingFacetIndex: () => facetIndex, paperAssetsDir: '/nonexistent', engineMode: 'vector', warn: () => {},
    vectorStore: { getSnapshot: () => { throw new Error('disk gone') }, invalidate() {} },
  }).findSimilarPassagesWithShadow(db, { groupId: 'group:s:reading-a' })
  assert.equal(broken.result.engine, 'rules')
  assert.match(broken.shadow.vectorError, /disk gone/)

  assert.equal(make('rules').findSimilarPassages(db, { groupId: 'group:s:reading-a' }).engine, 'rules')
  assert.throws(() => make('vector').findSimilarPassages(db, { groupId: 'group:s:reading-a', exclude: 'x' }), /exclude/)
  assert.throws(() => make('fast'), /Unknown/)
})

test('startup path: warm outside any request, then the first request logs a non-empty shadow vector result', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'similar-startup-'))
  try {
    const assets = path.join(root, 'assets')
    const vectorsDir = path.join(root, 'vectors')
    // a, b, c share a topic (axis 1); d, e, f sit elsewhere, so centring keeps a–b–c close.
    const papers = ['paper-a', 'paper-b', 'paper-c', 'paper-d', 'paper-e', 'paper-f']
    const vectorOf = index => (index < 3 ? unit(1, 10 + index, 0.2) : unit(4 + index))
    const profiles = papers.map((paperId, index) => writePaper(assets, paperId, [{ groupId: `group:${paperId}:reading-a`, summary: `熊猫保护 ${index}` }])[0])
    mkdirSync(vectorsDir, { recursive: true })
    profiles.forEach((group, index) => {
      const paperId = papers[index]
      writeFileSync(path.join(vectorsDir, `${paperId}.json`), JSON.stringify(vectorDoc(paperId, [{ ...group, vector: vectorOf(index) }])))
    })
    const runWithReader = publicationReaderFor(root, papers)
    const vectorStore = createSimilarVectorStore({ paperAssetsDir: assets, vectorsDir, runWithReader, warn: () => {} })
    vectorStore.warm() // as in server.listen: no request context
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(vectorStore.isWarm(), true)

    const facetIndex = new Map(papers.map(paperId => [`group:${paperId}:reading-a`, { groupType: 'reading', paperId }]))
    const db = fakeDb(Object.fromEntries(papers.map(paperId => [`group:${paperId}:reading-a`, { topics: ['人与自然-自然生态-人与动植物'], year: 2024 }])))
    const store = createSimilarQuestionsStore({ getTeachingFacetIndex: () => facetIndex, paperAssetsDir: assets, vectorStore, engineMode: 'shadow', warn: () => {} })
    const logged = []
    const seed = { groupId: 'group:paper-a:reading-a' }
    // The first request, inside its own (member) publication context, reuses the warm snapshot.
    const { result, shadow } = await withPublicationReader({ session: { role: 'member', accountKind: 'human' } },
      () => new DatabaseSync(path.join(root, 'publications.sqlite'), { readOnly: true }), { setHeader() {} },
      () => store.findSimilarPassagesWithShadow(db, seed))
    logPassagesShown({ similarFeedbackLog: { append: entry => logged.push(entry) } }, seed, result, shadow)
    assert.equal(vectorStore.getSnapshot().generation, 1, 'no rebuild on the first request')
    const shadowLine = logged.find(entry => entry.event === 'shadow')
    assert.equal(shadowLine.vector.ranker, 'centered-v1')
    assert.deepEqual(shadowLine.vector.results.map(row => row.groupId).sort(), ['group:paper-b:reading-a', 'group:paper-c:reading-a'])
    if (process.env.SIMILAR_STARTUP_SAMPLE) writeFileSync(process.env.SIMILAR_STARTUP_SAMPLE, `${JSON.stringify(shadowLine)}\n`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('feedback: client events are validated; log appends per day and prunes after 180 days', async () => {
  assert.equal(parseClientFeedback({ event: 'added', seedGroupId: 'group:a:reading-a', candidateGroupId: 'group:b:reading-a', rank: 2, band: '很像' }).rank, 2)
  assert.throws(() => parseClientFeedback({ event: 'shown', seedGroupId: 'group:a:x' }), /event/)
  assert.throws(() => parseClientFeedback({ event: 'added', seedGroupId: 'group:a:x' }), /candidateGroupId/)
  assert.throws(() => parseClientFeedback({ event: 'refresh', seedGroupId: 'group:a:x', rank: 99 }), /范围/)

  const dir = mkdtempSync(path.join(tmpdir(), 'similar-feedback-'))
  try {
    writeFileSync(path.join(dir, 'similar-feedback-2026-01-01.jsonl'), '{}\n')
    writeFileSync(path.join(dir, 'similar-feedback-2026-11-01.jsonl'), '{}\n')
    const log = createSimilarFeedbackLog({ dir, now: () => new Date('2026-12-07T10:00:00Z'), embeddingVersion: EMBEDDING_VERSION })
    await log.append({ event: 'added', seedGroupId: 'group:a:x', candidateGroupId: 'group:b:x' }, { userId: 'user-1' })
    await log.append({ event: 'bogus' })
    const lines = readFileSync(path.join(dir, 'similar-feedback-2026-12-07.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.equal(lines.length, 1)
    assert.equal(lines[0].embeddingVersion, EMBEDDING_VERSION)
    assert.match(lines[0].session, /^[0-9a-f]{16}$/)
    assert.ok(!JSON.stringify(lines[0]).includes('user-1'), 'account id never written')
    // BUB-639: same person, same day, same id; another process (or day) gets another key, so an account table cannot be matched back.
    const event = { event: 'added', seedGroupId: 'group:a:x', candidateGroupId: 'group:b:x' }
    let day = '2026-12-07'
    const sessionsOf = async store => {
      await store.append(event, { userId: 'user-1' })
      return JSON.parse(readFileSync(path.join(dir, `similar-feedback-${day}.jsonl`), 'utf8').trim().split('\n').at(-1)).session
    }
    const restarted = createSimilarFeedbackLog({ dir, now: () => new Date(`${day}T11:00:00Z`) })
    assert.equal(await sessionsOf(log), lines[0].session)
    const first = await sessionsOf(restarted)
    assert.notEqual(first, lines[0].session)
    day = '2026-12-08'
    assert.notEqual(await sessionsOf(restarted), first)
    rmSync(path.join(dir, 'similar-feedback-2026-12-08.jsonl'))
    assert.deepEqual(readdirSync(dir).sort(), ['similar-feedback-2026-11-01.jsonl', 'similar-feedback-2026-12-07.jsonl'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function call(method, pathname, body, context) {
  let status = null
  let payload = null
  const handled = await runRoutes(createSimilarQuestionsRoutes(), {
    request: { method }, response: {}, url: new URL(`http://x${pathname}`),
    context: {
      authMode: 'enforced',
      readJsonBody: async () => body,
      sendJson: (_response, code, value) => { status = code; payload = value },
      ...context,
    },
  })
  return { handled, status, payload }
}

test('routes: vector upload needs owner or import agent; feedback accepts valid events', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'similar-upload-'))
  try {
    const vectorsDir = path.join(root, 'vectors')
    const similarVectorStore = createSimilarVectorStore({ paperAssetsDir: path.join(root, 'assets'), vectorsDir, warn: () => {} })
    const doc = vectorDoc('paper-a', [{ groupId: 'group:paper-a:reading-a', profileHash: `sha256:${'a'.repeat(64)}`, vector: unit(1) }])
    const member = await call('PUT', '/api/similar-vectors/paper-a', doc, { session: { role: 'member', accountKind: 'human' }, similarVectorStore })
    assert.equal(member.status, 403)
    assert.equal(existsSync(path.join(vectorsDir, 'paper-a.json')), false)
    const agent = await call('PUT', '/api/similar-vectors/paper-a', doc, { session: { role: 'member', accountKind: 'import_agent' }, similarVectorStore })
    assert.equal(agent.status, 200)
    assert.equal(agent.payload.groups, 1)
    assert.ok(existsSync(path.join(vectorsDir, 'paper-a.json')))
    const mismatch = await call('PUT', '/api/similar-vectors/paper-b', doc, { session: { role: 'owner', accountKind: 'human' }, similarVectorStore })
    assert.equal(mismatch.status, 400)

    const entries = []
    const similarFeedbackLog = { append: entry => entries.push(entry) }
    const ok = await call('POST', '/api/similar-passages/feedback', { event: 'refresh', seedGroupId: 'group:a:x' }, { session: { role: 'member' }, similarFeedbackLog })
    assert.equal(ok.status, 202)
    assert.equal(entries[0].event, 'refresh')
    const bad = await call('POST', '/api/similar-passages/feedback', { event: 'shown', seedGroupId: 'group:a:x' }, { similarFeedbackLog })
    assert.equal(bad.status, 400)
    // BUB-480：点开相似卡进详情记 opened，带名次、分数、engine；缺候选 400。
    const opened = await call('POST', '/api/similar-passages/feedback', {
      event: 'opened', seedGroupId: 'group:a:x', candidateGroupId: 'group:b:reading-a', rank: 1, similarity: 0.43, band: '很像', engine: 'vector',
    }, { session: { role: 'member' }, similarFeedbackLog })
    assert.equal(opened.status, 202)
    assert.deepEqual(entries.at(-1), {
      event: 'opened', seedGroupId: 'group:a:x', candidateGroupId: 'group:b:reading-a', rank: 1, similarity: 0.43, band: '很像', engine: 'vector',
    })
    const openedBare = await call('POST', '/api/similar-passages/feedback', { event: 'opened', seedGroupId: 'group:a:x' }, { session: { role: 'member' }, similarFeedbackLog })
    assert.equal(openedBare.status, 400)
    assert.equal(entries.length, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('BUB-480 client feedback event union matches CLIENT_FEEDBACK_EVENTS', () => {
  const source = readFileSync(new URL('../../app/src/services/similarQuestions.ts', import.meta.url), 'utf8')
  const union = /export type SimilarPassageFeedback = \{\s*event: ([^\n]+)/.exec(source)?.[1]
  assert.ok(union, 'SimilarPassageFeedback.event not found')
  const clientEvents = [...union.matchAll(/'([a-z]+)'/g)].map(match => match[1]).sort()
  assert.deepEqual(clientEvents, [...CLIENT_FEEDBACK_EVENTS].sort())
})

test('store: the background build yields between papers and drops a result overtaken by a change (BUB-477)', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'similar-sliced-'))
  try {
    const assets = path.join(root, 'assets')
    const vectorsDir = path.join(root, 'vectors')
    mkdirSync(vectorsDir, { recursive: true })
    const paperIds = Array.from({ length: 12 }, (_, index) => `paper-${String.fromCharCode(97 + index)}`)
    for (const [index, paperId] of paperIds.entries()) {
      const [group] = writePaper(assets, paperId, [{ groupId: `group:${paperId}:reading-a`, summary: `话题${index}` }])
      writeFileSync(path.join(vectorsDir, `${paperId}.json`), JSON.stringify(vectorDoc(paperId, [{ ...group, vector: unit(index + 1) }])))
    }
    const runWithReader = publicationReaderFor(root, paperIds)
    const store = createSimilarVectorStore({ paperAssetsDir: assets, vectorsDir, runWithReader, warn: () => {}, buildSliceMs: 0 })

    // Count event-loop turns that other work gets while the build runs.
    let turns = 0
    let ticking = true
    const tick = () => { if (!ticking) return; turns += 1; setImmediate(tick) }
    setImmediate(tick)
    const built = await store.buildInBackground()
    ticking = false
    assert.equal(built.stats.groups, 12)
    assert.ok(turns >= 12, `other work ran between papers (${turns} turns)`)
    assert.equal(store.isWarm(), true)

    // A change during the build stops it and starts over; callers meanwhile share that one build.
    store.invalidate()
    const generationBefore = built.generation
    const pending = store.buildInBackground()
    assert.equal(store.buildInBackground(), pending, 'a second caller shares the running build')
    await new Promise(resolve => setImmediate(resolve))
    store.invalidate()
    const rebuilt = await pending
    assert.equal(store.isWarm(), true)
    assert.equal(rebuilt.generation, generationBefore + 1, 'the stopped attempt never finished a snapshot')
    store.invalidate()

    // A request during the build builds on demand; the background result then defers to it.
    const background = store.buildInBackground()
    const fromRequest = await runWithReader(() => store.getSnapshot())
    assert.equal(await background, fromRequest)
    assert.equal(store.getSnapshot(), fromRequest)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
