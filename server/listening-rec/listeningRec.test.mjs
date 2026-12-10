// 听力「再练同类」（Spec v2 第一刀）：标签校验、按卷读取、打分排序、作答记录、上传接口。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { runRoutes } from '../router/index.mjs'
import { ensureListeningAttemptsShape, recordAttempts, recordDictation } from './attempts.mjs'
import { attemptedMaterials, currentMistakes, ensureFreshState } from './state.mjs'
import { compareDictation, dictationBlanks, dictationCause } from '../../shared/listening-rec/dictation.mjs'
import { createListeningRecLabelStore, speechRate, transcriptKey, validateListeningRecLabels } from './labelStore.mjs'
import { listeningProgress } from './progress.mjs'
import { materialKey, rankMaterials, seedOf } from './rank.mjs'
import { createListeningRecRoutes } from './routes.mjs'

const words = count => Array.from({ length: count }, (_, index) => `word${String.fromCharCode(97 + (index % 26))}`).join(' ')

let unique = 0
const uniqueWord = () => { unique += 1; return [...String(unique)].map(digit => String.fromCharCode(107 + Number(digit))).join('') }

function material(segmentId, questionIds, { subtopic, themeGroup = '生活与学习', transcript, seconds = 10, wordCount = 25 }) {
  return {
    segmentId, questionIds, summaryZh: '', translationZh: '',
    topic: { theme: '人与自我', themeGroup, subtopic },
    transcript: transcript ?? `Text 1 M: ${uniqueWord()} ${words(30)}`,
    sentences: [{ en: words(wordCount), passes: [{ start: 0, end: seconds }, { start: 20, end: 20 + seconds }] }],
  }
}

function writePaper(root, paperId, materials, { version = 1 } = {}) {
  const dir = path.join(root, paperId, 'latest')
  mkdirSync(path.join(dir, 'analyses'), { recursive: true })
  writeFileSync(path.join(dir, 'paper-asset.json'), JSON.stringify({ paper: { paperId, title: `Title ${paperId}` }, content: { groups: {} } }))
  writeFileSync(path.join(dir, 'analyses', 'listening-analysis-v1.json'), JSON.stringify({
    schemaVersion: 'listening-analysis-v1', paperId, sourceAssetVersion: version,
    materials: Object.fromEntries(materials.map(item => [item.segmentId, item])), questions: {},
  }))
}

function labels(paperId, questions, { version = 1 } = {}) {
  return {
    schemaVersion: 'listening-rec-labels-v1', paperId, sourceAssetVersion: version, labelVersion: 'stem-v3+trap-v2',
    questions: Object.fromEntries(Object.entries(questions).map(([number, [stemType, traps = {}]]) => [
      `question:listening:${number}`, { groupId: `group:${paperId}:listening`, stemType, traps },
    ])),
  }
}

test('label documents: only known stem types and traps, groups of the same paper, extra keys dropped', () => {
  const doc = labels('paper-a', { 1: ['reason', { A: 'ting_ci_lian_xiang', B: 'zhang_guan_li_dai' }] })
  const normalized = validateListeningRecLabels({ ...doc, extra: 1 }, 'paper-a')
  assert.equal(normalized.extra, undefined)
  assert.deepEqual(normalized.questions['question:listening:1'].traps, { A: 'ting_ci_lian_xiang', B: 'zhang_guan_li_dai' })
  assert.throws(() => validateListeningRecLabels(doc, 'paper-b'), /地址不一致/)
  assert.throws(() => validateListeningRecLabels(labels('paper-a', { 1: ['why'] })), /stemType/)
  assert.throws(() => validateListeningRecLabels(labels('paper-a', { 1: ['reason', { A: 'nope' }] })), /陷阱/)
  const foreign = labels('paper-a', { 1: ['reason'] })
  foreign.questions['question:listening:1'].groupId = 'group:paper-b:listening'
  assert.throws(() => validateListeningRecLabels(foreign), /不属于这套卷/)
  assert.throws(() => validateListeningRecLabels({ ...doc, questions: { 'question:reading:1': doc.questions['question:listening:1'] } }), /不是听力题/)
})

test('transcript key ignores numbering, speakers and punctuation; speech rate uses the first pass', () => {
  const body = 'Excuse me, is there a flower shop near here? Yes. Do you see the bakery over there?'
  assert.equal(transcriptKey(`Text 1 M: ${body}`), transcriptKey(`W: ${body.toUpperCase()}`))
  assert.notEqual(transcriptKey(body), transcriptKey(`${body} No.`))
  assert.equal(transcriptKey('short'), null)
  assert.equal(speechRate([{ en: 'one two three four', passes: [{ start: 1, end: 3 }, { start: 9, end: 11 }] }]), 2)
  assert.equal(speechRate([{ en: 'no time' }]), null)
})

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'listening-rec-'))
  const assets = path.join(root, 'assets')
  const labelsDir = path.join(root, 'labels')
  const shared = `Text 9 W: ${words(40)} repeated across papers`
  writePaper(assets, 'paper-seed', [
    material('listening-text-1', ['question:listening:1'], { subtopic: '社区生活' }),
    material('listening-text-2', ['question:listening:2'], { subtopic: '学校生活', transcript: shared }),
  ])
  writePaper(assets, 'paper-b', [
    material('listening-text-1', ['question:listening:1'], { subtopic: '社区生活' }), // topic only
    material('listening-text-2', ['question:listening:2', 'question:listening:3'], { subtopic: '旅行', themeGroup: '其他' }), // stem + trap
  ])
  writePaper(assets, 'paper-c', [
    material('listening-text-1', ['question:listening:1'], { subtopic: '运动', themeGroup: '其他' }), // stem only
    material('listening-text-2', ['question:listening:2'], { subtopic: '学校生活', transcript: shared }), // same recording as the seed paper's text 2
  ])
  writePaper(assets, 'paper-d', [material('listening-text-1', ['question:listening:1'], { subtopic: '社区生活' })], { version: 2 })
  const store = createListeningRecLabelStore({ paperAssetsDir: assets, labelsDir, warn: () => {} })
  store.writePaperLabels('paper-seed', labels('paper-seed', { 1: ['reason', { A: 'zhang_guan_li_dai', B: 'ting_ci_lian_xiang' }], 2: ['place'] }))
  store.writePaperLabels('paper-b', labels('paper-b', { 1: ['detail'], 2: ['detail'], 3: ['reason', { C: 'zhang_guan_li_dai' }] }))
  store.writePaperLabels('paper-c', labels('paper-c', { 1: ['reason', { B: 'ting_ci_lian_xiang' }], 2: ['place'] }))
  store.writePaperLabels('paper-d', labels('paper-d', { 1: ['reason', { A: 'zhang_guan_li_dai' }] })) // labelled for version 1, published 2
  return { root, store, labelsDir }
}

test('store binds labels to the published analysis version and builds one row per material', () => {
  const { root, store, labelsDir } = fixture()
  try {
    const snapshot = store.getSnapshot()
    assert.equal(snapshot.stats.labelled, 3)
    assert.equal(snapshot.stats.stale, 1, 'paper-d labels belong to an older version')
    assert.equal(snapshot.materials.length, 6)
    const multi = snapshot.materials.find(item => item.paperId === 'paper-b' && item.segmentId === 'listening-text-2')
    assert.deepEqual(multi.questionIds, ['question:listening:2', 'question:listening:3'])
    assert.equal(multi.groupId, 'group:paper-b:listening')
    assert.equal(multi.rate, 2.5)
    assert.equal(multi.paperTitle, 'Title paper-b', 'cards show the paper title without loading the paper')
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(labelsDir, 'paper-b.json'), 'utf8'))).sort(),
      ['labelVersion', 'paperId', 'questions', 'schemaVersion', 'sourceAssetVersion'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('ranking: same stem type and trap first, then stem only, then topic; same paper and duplicate recordings excluded', () => {
  const { root, store } = fixture()
  try {
    const snapshot = store.getSnapshot()
    const seed = seedOf(snapshot, { paperId: 'paper-seed', questionId: 'question:listening:1', choice: 'A' })
    assert.equal(seed.stemType, 'reason')
    assert.equal(seed.trap, 'zhang_guan_li_dai')
    const ranked = rankMaterials(snapshot, seed)
    assert.deepEqual(ranked.map(item => materialKey(item.material.paperId, item.material.segmentId)),
      ['paper-b|listening-text-2', 'paper-c|listening-text-1'], 'one per paper; the seed paper never shows')
    assert.equal(ranked[0].questionId, 'question:listening:3')
    assert.deepEqual(ranked[0].reasons.map(reason => reason.kind), ['stemType', 'trap'])

    // 听词联想 counts half: a stem match with that trap still beats topic, but the topic tie-break works.
    const common = seedOf(snapshot, { paperId: 'paper-seed', questionId: 'question:listening:1', choice: 'B' })
    assert.equal(common.trap, 'ting_ci_lian_xiang')
    const commonRanked = rankMaterials(snapshot, common)
    assert.equal(commonRanked[0].material.paperId, 'paper-c')
    assert.equal(commonRanked[0].score, 3 + 1 + 0.5)

    // 我的错题「同坑新题」：只要同一类坑的材料（paper-c 只是同设问，不要）。
    assert.deepEqual(rankMaterials(snapshot, seed, { sameTrapOnly: true }).map(item => materialKey(item.material.paperId, item.material.segmentId)),
      ['paper-b|listening-text-2'])

    const duplicate = seedOf(snapshot, { paperId: 'paper-seed', questionId: 'question:listening:2', choice: null })
    assert.ok(!rankMaterials(snapshot, duplicate).some(item => item.material.paperId === 'paper-c' && item.material.segmentId === 'listening-text-2'),
      'the same recording in another paper is not a recommendation')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('ranking modes: new skips practised materials, seen only offers them', () => {
  const { root, store } = fixture()
  try {
    const snapshot = store.getSnapshot()
    const seed = seedOf(snapshot, { paperId: 'paper-seed', questionId: 'question:listening:1', choice: 'A' })
    const attempted = new Set(['paper-b|listening-text-2'])
    assert.ok(!rankMaterials(snapshot, seed, { attempted }).some(item => item.material.paperId === 'paper-b' && item.material.segmentId === 'listening-text-2'))
    assert.equal(rankMaterials(snapshot, seed, { attempted }).find(item => item.material.paperId === 'paper-b').material.segmentId, 'listening-text-1')
    assert.deepEqual(rankMaterials(snapshot, seed, { mode: 'seen', attempted }).map(item => item.material.segmentId), ['listening-text-2'])
    assert.deepEqual(rankMaterials(snapshot, seed, { mode: 'seen' }), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('attempts: recorded per user, practised materials keyed by paper and segment', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  ensureListeningAttemptsShape(db)
  const base = { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2' }
  assert.equal(recordAttempts(db, 'u1', [
    { ...base, questionId: 'question:listening:2', choice: 'A', correct: true },
    { ...base, questionId: 'question:listening:3', choice: null, correct: null },
  ]), 2)
  recordAttempts(db, 'u2', [{ ...base, segmentId: 'listening-text-1', questionId: 'question:listening:1', choice: 'B', correct: false }])
  assert.deepEqual([...attemptedMaterials(db, 'u1')], ['paper-b|listening-text-2'])
  assert.deepEqual(db.prepare('SELECT choice_label, correct FROM listening_attempts WHERE user_id = ? ORDER BY question_id').all('u1')
    .map(row => [row.choice_label, row.correct]), [['A', 1], [null, null]])
})

test('mistakes: only the latest attempt counts, with the other choices of that check', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  const base = { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2' }
  recordAttempts(db, 'u1', [
    { ...base, questionId: 'question:listening:2', choice: 'A', correct: false },
    { ...base, questionId: 'question:listening:3', choice: 'C', correct: false },
  ], '2026-12-08T01:00:00.000Z')
  recordAttempts(db, 'u1', [{ ...base, questionId: 'question:listening:2', choice: 'B', correct: true }], '2026-12-08T02:00:00.000Z')
  recordAttempts(db, 'u2', [{ ...base, questionId: 'question:listening:2', choice: 'A', correct: false }], '2026-12-08T03:00:00.000Z')
  const mistakes = currentMistakes(db, 'u1')
  assert.deepEqual(mistakes.map(item => [item.questionId, item.choice]), [['question:listening:3', 'C']], 'redone correctly drops out')
  assert.deepEqual(mistakes[0].segmentChoices, { 'question:listening:2': 'B', 'question:listening:3': 'C' })
  assert.equal(mistakes[0].marked, false)

  // 考完在整卷页自己记的错题：「忘了选什么」也算。
  recordAttempts(db, 'u1', [{ ...base, segmentId: 'listening-text-1', questionId: 'question:listening:1', choice: null, correct: false, marked: true }], '2026-12-08T04:00:00.000Z')
  const marked = currentMistakes(db, 'u1')[0]
  assert.deepEqual([marked.questionId, marked.choice, marked.marked], ['question:listening:1', null, true])
})

test('dictation: contractions, numbers and small typos count as heard; missed words get a kind', () => {
  const sentence = "I'm afraid we can't meet at 3 o'clock, but Mr. Brown's office opens at fifteen past four."
  const result = compareDictation(sentence, 'sentence', 'im afraid we can not meet at three oclock but brown ofice open at 15 four')
  const status = Object.fromEntries(result.words.map(word => [word.display, word.status]))
  assert.equal(status["I'm"], 'ok')
  assert.equal(status["can't"], 'ok')
  assert.equal(status['3'], 'ok')
  assert.equal(status.fifteen, 'ok')
  assert.equal(status.office, 'spelling', 'one letter off is a spelling slip, not a miss')
  assert.deepEqual(result.missed, [{ word: 'Mr', kind: 'proper' }, { word: 'past', kind: 'content' }])
  assert.equal(result.asked, 17)

  const loose = compareDictation("It's twenty-five past seven, she won't wait.", 'sentence', 'its 25 past sevn shes wont wait')
  assert.deepEqual(loose.words.filter(word => word.status !== 'ok').map(word => [word.display, word.status]), [['seven', 'spelling']],
    'its / wont without apostrophes, 25 for twenty-five; sevn is a slip')
  assert.equal(loose.extra, 1, 'shes reads as she + is: one extra word, not a miss')
  assert.equal(compareDictation('We meet at fifteen.', 'sentence', 'we meet at fiften').words.at(-1).status, 'spelling', 'spelled numbers get the slip rule')
  assert.deepEqual(dictationBlanks('Yes.'), [0], 'all function words: blank them rather than nothing')

  const blanks = dictationBlanks(sentence)
  assert.ok(blanks.length >= 2 && blanks.length <= 4)
  const filled = compareDictation(sentence, 'blanks', { [blanks[0]]: 'wrong' })
  assert.equal(filled.asked, blanks.length, 'only the blanks are asked')
  assert.equal(filled.correct, 0)

  assert.equal(dictationCause({ missed: [] }), 'synonym', 'heard every word but still answered wrong')
  assert.equal(dictationCause({ missed: [{ word: 'to', kind: 'function' }] }), 'sound')
  assert.equal(dictationCause({ missed: [{ word: 'studies', kind: 'content' }], isKnown: word => word === 'study' }), 'sound', 'inflected forms find the headword')
  assert.equal(dictationCause({ missed: [{ word: 'cello', kind: 'content' }], isKnown: () => false }), 'vocabulary')
  assert.equal(dictationCause({ missed: [{ word: 'to', kind: 'function' }], unknown: ['to'] }), 'vocabulary')
})

test('dictation: a mistake takes the cause of a dictation done after its latest attempt, same version', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  const base = { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2', questionId: 'question:listening:3' }
  const dictation = { paperId: 'paper-b', questionId: 'question:listening:3', sourceAssetVersion: 1, mode: 'sentence', asked: 8, correct: 7,
    missed: [{ word: 'to', kind: 'function' }], unknown: [], cause: 'sound' }
  recordDictation(db, 'u1', dictation, '2026-12-08T00:30:00.000Z')
  recordAttempts(db, 'u1', [{ ...base, choice: 'C', correct: false }], '2026-12-08T01:00:00.000Z')
  assert.equal(currentMistakes(db, 'u1')[0].dictation, null, 'a dictation before the attempt is not its cause')
  const id = recordDictation(db, 'u1', dictation, '2026-12-08T01:10:00.000Z')
  assert.equal(currentMistakes(db, 'u1')[0].dictation.cause, 'sound')
  assert.equal(recordDictation(db, 'u1', { ...dictation, id, unknown: ['to'], cause: 'vocabulary' }), id, 'the same dictation is updated')
  assert.equal(currentMistakes(db, 'u1')[0].dictation.cause, 'vocabulary')
  assert.notEqual(recordDictation(db, 'u2', { ...dictation, id, cause: 'synonym' }), id, 'another user cannot change it')
  assert.equal(currentMistakes(db, 'u1')[0].dictation.cause, 'vocabulary')
  recordDictation(db, 'u1', { ...dictation, sourceAssetVersion: 2, cause: 'synonym' }, '2026-12-08T01:20:00.000Z')
  assert.equal(currentMistakes(db, 'u1')[0].dictation, null, 'a dictation of another version does not count')
})

async function call(method, pathname, body, context, headers = {}) {
  let status = null
  let payload = null
  const handled = await runRoutes(createListeningRecRoutes(), {
    request: { method, headers }, response: { setHeader() {} }, url: new URL(`http://x${pathname}`),
    context: {
      authMode: 'enforced',
      readJsonBody: async () => body,
      sendJson: (_response, code, value) => { status = code; payload = value },
      ...context,
    },
  })
  return { handled, status, payload }
}

test('routes: label upload is owner only; recommendations need a signed-in human', async () => {
  const { root, store, labelsDir } = fixture()
  try {
    const doc = labels('paper-e', { 1: ['detail'] })
    const member = await call('PUT', '/api/listening-rec-labels/paper-e', doc, { session: { role: 'member', accountKind: 'human' }, listeningRecLabelStore: store })
    assert.equal(member.status, 403)
    assert.equal(existsSync(path.join(labelsDir, 'paper-e.json')), false)
    const agent = await call('PUT', '/api/listening-rec-labels/paper-e', doc, { session: { role: 'member', accountKind: 'import_agent' }, listeningRecLabelStore: store })
    assert.equal(agent.status, 403, 'import agents are not on the account allowlist yet')
    const owner = await call('PUT', '/api/listening-rec-labels/paper-e', doc, { session: { role: 'owner', accountKind: 'human' }, listeningRecLabelStore: store })
    assert.equal(owner.status, 200)
    assert.equal(owner.payload.questions, 1)
    const mismatch = await call('PUT', '/api/listening-rec-labels/paper-f', doc, { session: { role: 'owner', accountKind: 'human' }, listeningRecLabelStore: store })
    assert.equal(mismatch.status, 400)

    const anonymous = await call('GET', '/api/listening-recommendations?paperId=paper-seed&questionId=question:listening:1', null, { listeningRecLabelStore: store })
    assert.equal(anonymous.status, 401)
    const human = { session: { role: 'member', accountKind: 'human' }, listeningRecLabelStore: store }
    const bad = await call('GET', '/api/listening-recommendations?paperId=paper-seed&questionId=1', null, human)
    assert.equal(bad.status, 400)
    const db = new DatabaseSync(':memory:')
    ensureListeningAttemptsShape(db)
    recordAttempts(db, 'u1', [
      { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2', questionId: 'question:listening:3', choice: 'C', correct: false },
      { paperId: 'paper-b', groupId: 'group:paper-b:listening', sourceAssetVersion: 1, segmentId: 'listening-text-2', questionId: 'question:listening:2', choice: 'A', correct: false },
      { paperId: 'paper-x', groupId: 'group:paper-x:listening', sourceAssetVersion: 1, segmentId: 'listening-text-1', questionId: 'question:listening:1', choice: 'A', correct: false },
    ])
    const withDb = { ...human, openUserDatabase: () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} }), resolveDataUserId: () => 'u1' }
    const mine = await call('GET', '/api/listening-mistakes', null, withDb)
    assert.equal(mine.status, 200)
    assert.equal(mine.payload.total, 3)
    assert.deepEqual(mine.payload.groups.map(group => [group.trap?.id ?? null, group.items.length]), [['zhang_guan_li_dai', 1], [null, 2]],
      'labelled traps first; unlabelled papers and options last')
    assert.equal(mine.payload.groups[0].items[0].paperTitle, 'Title paper-b')
    assert.equal(mine.payload.groups[0].items[0].stemType.label, '原因')
    assert.ok(mine.payload.groups[0].trap.hint)
    assert.equal((await call('GET', '/api/listening-mistakes', null, { listeningRecLabelStore: store })).status, 401)

    const unknown = await call('GET', '/api/listening-recommendations?paperId=paper-x&questionId=question:listening:1', null, human)
    assert.deepEqual(unknown.payload, { available: false, mode: 'new', seed: null, materials: [] })

    const anonymousMaterial = await call('GET', '/api/listening-recommendations/material?paperId=paper-b&segmentId=listening-text-2', null, { listeningRecLabelStore: store })
    assert.equal(anonymousMaterial.status, 401)
    const badMaterial = await call('GET', '/api/listening-recommendations/material?paperId=paper-b&segmentId=', null, human)
    assert.equal(badMaterial.status, 400)
    const missingMaterial = await call('GET', '/api/listening-recommendations/material?paperId=paper-b&segmentId=listening-text-9', null, human)
    assert.equal(missingMaterial.status, 404)

    // 我的错题点开不依赖推荐标签（没标签的 paper-x 也走这里）；读不到发布版本就 404。
    const mistakeAnonymous = await call('GET', '/api/listening-mistakes/material?paperId=paper-x&groupId=g&questionId=question:listening:1', null, { listeningRecLabelStore: store })
    assert.equal(mistakeAnonymous.status, 401)
    const mistakeBad = await call('GET', '/api/listening-mistakes/material?paperId=paper-x&groupId=&questionId=question:listening:1', null, human)
    assert.equal(mistakeBad.status, 400)
    const mistakeUnpublished = await call('GET', '/api/listening-mistakes/material?paperId=paper-x&groupId=group:paper-x:listening&questionId=question:listening:1', null, human)
    assert.equal(mistakeUnpublished.status, 404)

    const attempt = { paperId: 'paper-x', groupId: 'group:paper-x:listening', questionId: 'question:listening:1', sourceAssetVersion: 1,
      publicationDigest: `sha256:${'a'.repeat(64)}`, choice: null }
    const badMarked = await call('POST', '/api/listening-attempts', { items: [{ ...attempt, marked: 'yes' }] }, human,
      { origin: 'http://localhost:5173', 'content-type': 'application/json' })
    assert.equal(badMarked.status, 400, 'marked must be a boolean')

    const post = (body, context = withDb) => call('POST', '/api/listening-dictations', body, context,
      { origin: 'http://localhost:5173', 'content-type': 'application/json' })
    const heard = { paperId: 'paper-b', questionId: 'question:listening:3', sourceAssetVersion: 1, mode: 'sentence', asked: 6, correct: 5,
      missed: [{ word: 'the', kind: 'function' }] }
    assert.equal((await post(heard, { listeningRecLabelStore: store })).status, 401)
    assert.equal((await post({ ...heard, unknown: ['office'] })).status, 400, 'unknown words must be missed words')
    assert.equal((await post({ ...heard, correct: 9 })).status, 400)
    const saved = await post(heard)
    assert.equal(saved.status, 200)
    assert.equal(saved.payload.cause.id, 'sound')
    const marked = await post({ ...heard, id: saved.payload.id, unknown: ['the'] })
    assert.deepEqual([marked.payload.id, marked.payload.cause.id], [saved.payload.id, 'vocabulary'])
    const withCause = await call('GET', '/api/listening-mistakes', null, withDb)
    const item = withCause.payload.groups.flatMap(group => group.items).find(entry => entry.questionId === 'question:listening:3')
    assert.equal(item.cause.label, '不认识词')
    assert.ok(!('dictation' in item))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('progress: latest practice attempt per question, counted by stem type of the same label version', () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  const q = (paperId, number, extra) => ({ paperId, groupId: `group:${paperId}:listening`, sourceAssetVersion: 1,
    segmentId: 'listening-text-1', questionId: `question:listening:${number}`, choice: 'A', ...extra })
  recordAttempts(db, 'u1', [q('p1', 1, { correct: false }), q('p1', 2, { correct: true }), q('p1', 3, { correct: null })], '2026-12-08T00:00:00.000Z')
  // 第 1 题重做对了：只看最近一次。
  recordAttempts(db, 'u1', [q('p1', 1, { correct: true })], '2026-12-09T00:00:00.000Z')
  // 自己记的错题不算；标签版本对不上的不算；别人的不算。
  recordAttempts(db, 'u1', [q('p1', 4, { correct: false, marked: true }), q('p2', 1, { correct: false, sourceAssetVersion: 2 })])
  recordAttempts(db, 'u2', [q('p1', 2, { correct: false })])
  const snapshot = { labels: new Map([
    ['p1', { sourceAssetVersion: 1, questions: {
      'question:listening:1': { stemType: 'detail' }, 'question:listening:2': { stemType: 'main_idea' },
      'question:listening:3': { stemType: 'detail' }, 'question:listening:4': { stemType: 'detail' },
    } }],
    ['p2', { sourceAssetVersion: 1, questions: { 'question:listening:1': { stemType: 'reason' } } }],
  ]) }
  // 路由先按当前标签刷新派生状态，再数（state.mjs ensureFreshState）。
  const writable = () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} })
  const progressOf = (user, labels) => {
    ensureFreshState(db, user, labels, writable)
    return listeningProgress(db, user, labels)
  }
  assert.deepEqual(progressOf('u1', snapshot), {
    attempted: 2, correct: 2,
    stemTypes: [{ id: 'main_idea', label: '主旨话题', attempted: 1, correct: 1 }, { id: 'detail', label: '细节事实', attempted: 1, correct: 1 }],
  })
  assert.deepEqual(progressOf('u1', null), { attempted: 0, correct: 0, stemTypes: [] }, 'no labels yet: nothing to count')
  assert.deepEqual(progressOf('u2', snapshot).stemTypes, [{ id: 'main_idea', label: '主旨话题', attempted: 1, correct: 0 }])
})
