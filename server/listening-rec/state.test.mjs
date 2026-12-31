// 听力作答底座 A：日志 → 派生状态。重点是「线上写入 = 整表重建」和「我的错题新旧算法一致」。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  MAX_BACKDATE_MS, clampOccurredAt, currentMistakesFromLog, ensureListeningAttemptsShape, rebuildUserState,
  recordAttemptBatch, recordAttempts, recordDictation, recordSession, transaction,
} from './attempts.mjs'
import {
  currentMistakes, ensureFreshState, labelLookup, labelsVersionOf, listeningOverviewCounts, practicedUnits, skillStates,
  unitStates, weakestStem, weaknessOf,
} from './state.mjs'
import { ensureListeningNotebookDatabaseShape } from '../listening-notebook/store.mjs'
import { rankByStemType, rankMaterials, seedOf } from './rank.mjs'

const fresh = () => {
  const db = new DatabaseSync(':memory:')
  ensureListeningAttemptsShape(db)
  return db
}
const writable = db => () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} })

const q = (paperId, number, extra = {}) => ({
  paperId, groupId: `group:${paperId}:listening`, sourceAssetVersion: 1, segmentId: `listening-text-${Math.ceil(number / 2)}`,
  questionId: `question:listening:${number}`, choice: 'A', correct: false, ...extra,
})

const snapshotOf = (version = 'v1') => ({
  labels: new Map([
    ['p1', { sourceAssetVersion: 1, labelVersion: version, questions: {
      'question:listening:1': { stemType: 'detail', traps: { B: 'zhang_guan_li_dai', C: 'ting_ci_lian_xiang' } },
      'question:listening:2': { stemType: 'reason', traps: { A: 'zhang_guan_li_dai' } },
      'question:listening:3': { stemType: 'detail', traps: {} },
      'question:listening:4': { stemType: 'main_idea', traps: { A: 'other' } },
    } }],
  ]),
})

// 一个小的可复现随机数，别让测试每次结果不一样。
function random(seed) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

const derivedRows = (db, table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3, 4, 5`).all()
  .map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !['computed_at'].includes(key))))

const mistakeKey = item => `${item.paperId}|${item.questionId}`
const bySameKey = list => [...list].sort((a, b) => (mistakeKey(a) < mistakeKey(b) ? -1 : 1))
const legacyShape = ({ stemType: _s, trap: _t, contentFp: _c, ...rest }) => rest

test('random logs: 我的错题 read from state equals the old log query, and live state equals a full rebuild', () => {
  for (const seed of [1, 7, 42, 2026]) {
    const next = random(seed)
    const db = fresh()
    const snapshot = snapshotOf()
    const options = { labelOf: labelLookup(snapshot), labelsVersion: labelsVersionOf(snapshot) }
    const base = Date.parse('2026-12-10T00:00:00.000Z')
    const users = ['u1', 'u2', 'u3']
    for (let step = 0; step < 120; step += 1) {
      const user = users[Math.floor(next() * users.length)]
      const paper = next() < 0.8 ? 'p1' : 'p2'
      const now = new Date(base + step * 60_000).toISOString()
      if (next() < 0.25) {
        recordDictation(db, user, {
          paperId: paper, questionId: `question:listening:${1 + Math.floor(next() * 4)}`, sourceAssetVersion: next() < 0.9 ? 1 : 2,
          mode: 'sentence', asked: 6, correct: 5, missed: [{ word: 'to', kind: 'function' }], unknown: [],
          cause: ['sound', 'vocabulary', 'synonym'][Math.floor(next() * 3)],
          // 有的听写是补发的，发生时间更早。
          occurredAt: new Date(base + (step - Math.floor(next() * 20)) * 60_000).toISOString(),
        }, now, options)
        continue
      }
      const count = 1 + Math.floor(next() * 3)
      const first = 1 + Math.floor(next() * 3)
      const marked = next() < 0.15
      const attempts = Array.from({ length: count }, (_, index) => {
        const choice = next() < 0.1 ? null : 'ABC'[Math.floor(next() * 3)]
        return q(paper, first + index, {
          choice, marked, correct: marked ? false : choice === null ? null : next() < 0.5,
          clientId: next() < 0.1 ? '00000000-0000-4000-8000-000000000001' : crypto.randomUUID(),
        })
      })
      // 断网补发：发生时间可能比已有的最后一次还早。
      const occurredAt = new Date(base + (step - Math.floor(next() * 30)) * 60_000).toISOString()
      const session = next() < 0.6 ? { id: crypto.randomUUID(), entry: 'notebook', paperId: paper, unitId: attempts[0].segmentId } : null
      recordAttemptBatch(db, user, attempts, { now, occurredAt, session, ...options })
    }
    for (const user of users) {
      const fromState = bySameKey(currentMistakes(db, user).map(legacyShape))
      const fromLog = bySameKey(currentMistakesFromLog(db, user))
      assert.ok(fromLog.length > 0, `seed ${seed} ${user} has mistakes to compare`)
      assert.deepEqual(fromState, fromLog, `seed ${seed} ${user}: state and log agree`)
    }
    const live = Object.fromEntries(['question_state', 'unit_state', 'listening_skill_state'].map(table => [table, derivedRows(db, table)]))
    transaction(db, () => {
      for (const table of ['question_state', 'unit_state', 'listening_skill_state', 'practice_state_meta']) db.exec(`DELETE FROM ${table}`)
      for (const user of users) rebuildUserState(db, user, options)
    })
    for (const table of Object.keys(live)) assert.deepEqual(derivedRows(db, table), live[table], `seed ${seed}: ${table} live = rebuild`)
    for (const user of users) assert.deepEqual(bySameKey(currentMistakes(db, user).map(legacyShape)), bySameKey(currentMistakesFromLog(db, user)))
  }
})

test('client ids: a resent attempt is ignored and does not count twice', () => {
  const db = fresh()
  const clientId = crypto.randomUUID()
  const first = recordAttemptBatch(db, 'u1', [q('p1', 1, { clientId })], { now: '2026-12-10T01:00:00.000Z' })
  const again = recordAttemptBatch(db, 'u1', [q('p1', 1, { clientId }), q('p1', 2, { clientId: crypto.randomUUID() })], { now: '2026-12-10T01:05:00.000Z' })
  assert.deepEqual(first, { recorded: 1, duplicates: 0 })
  assert.deepEqual(again, { recorded: 1, duplicates: 1 })
  assert.equal(db.prepare('SELECT attempts FROM question_state WHERE question_id = ?').get('question:listening:1').attempts, 1)
  // 另一个人用同一个 clientId 不受影响。
  assert.deepEqual(recordAttemptBatch(db, 'u2', [q('p1', 1, { clientId })]), { recorded: 1, duplicates: 0 })
})

test('late arrivals: an older attempt sent later does not replace the newer one', () => {
  const db = fresh()
  recordAttemptBatch(db, 'u1', [q('p1', 1, { choice: 'B', correct: true })], { now: '2026-12-10T02:00:00.000Z' })
  recordAttemptBatch(db, 'u1', [q('p1', 1, { choice: 'C', correct: false })], { now: '2026-12-10T03:00:00.000Z', occurredAt: '2026-12-10T01:00:00.000Z' })
  const row = db.prepare('SELECT last_choice, last_correct, attempts, wrongs, last_at FROM question_state').get()
  assert.deepEqual({ ...row }, { last_choice: 'B', last_correct: 1, attempts: 2, wrongs: 1, last_at: '2026-12-10T02:00:00.000Z' })
  assert.deepEqual(currentMistakes(db, 'u1'), [])
})

test('occurred time is clamped to the receive time and at most 30 days back', () => {
  const now = '2026-12-10T12:00:00.000Z'
  assert.equal(clampOccurredAt('2026-12-11T00:00:00.000Z', now), now, 'no future times')
  assert.equal(clampOccurredAt('2026-12-01T00:00:00.000Z', now), '2026-12-01T00:00:00.000Z')
  assert.equal(clampOccurredAt(new Date(Date.parse(now) - MAX_BACKDATE_MS - 1000).toISOString(), now),
    new Date(Date.parse(now) - MAX_BACKDATE_MS).toISOString(), 'too old: the lower bound, so it never becomes the latest')
  assert.equal(clampOccurredAt('nope', now), now)
})

test('unit state: one practice per session, last check totals, dictations and replay listens', () => {
  const db = fresh()
  const session = { id: crypto.randomUUID(), entry: 'notebook', paperId: 'p1', unitId: 'listening-text-1' }
  recordAttemptBatch(db, 'u1', [q('p1', 1, { correct: true })], { now: '2026-12-10T01:00:00.000Z', session })
  // 同一次练习的另一题晚到，不算第二次练习。
  recordAttemptBatch(db, 'u1', [q('p1', 2, { correct: false })], { now: '2026-12-10T01:00:30.000Z', occurredAt: '2026-12-10T01:00:00.000Z', session })
  recordAttemptBatch(db, 'u1', [q('p1', 1, { correct: false }), q('p1', 2, { correct: false })], { now: '2026-12-10T02:00:00.000Z' })
  // 自记错题不算练习。
  recordAttemptBatch(db, 'u1', [q('p1', 1, { marked: true })], { now: '2026-12-10T03:00:00.000Z' })
  recordDictation(db, 'u1', { paperId: 'p1', questionId: 'question:listening:2', sourceAssetVersion: 1, mode: 'sentence', asked: 3, correct: 2,
    missed: [{ word: 'to', kind: 'function' }], unknown: [], cause: 'sound' }, '2026-12-10T02:10:00.000Z')
  const replay = { id: crypto.randomUUID(), entry: 'replay', paperId: 'p1', segmentId: 'listening-text-1', unitId: 'listening-text-1' }
  assert.equal(recordSession(db, 'u1', replay), true)
  assert.equal(recordSession(db, 'u1', replay), false, 'resent: counted once')
  const units = unitStates(db, 'u1', [{ paperId: 'p1', unitId: 'listening-text-1' }, { paperId: 'p1', unitId: 'listening-text-9' }])
  assert.deepEqual(units.get('p1|listening-text-1'), {
    sessions: 2, attempts: 4, lastAt: '2026-12-10T02:00:00.000Z', lastTotal: 2, lastWrongs: 2,
    dictations: 1, lastDictationAt: '2026-12-10T02:10:00.000Z', listens: 1,
  })
  assert.equal(units.has('p1|listening-text-9'), false)
  assert.deepEqual(practicedUnits(db, 'u1').map(unit => unit.unitId), ['listening-text-1'])
  assert.throws(() => recordSession(db, 'u2', replay), /练习编号已被占用/)
  const counts = listeningOverviewCounts(db, 'u1', { now: new Date('2026-12-10T12:00:00.000Z') })
  assert.deepEqual(counts, { practicedUnits: 1, openMistakes: 2, sessions7d: 1, lastAt: '2026-12-10T02:00:00.000Z',
    lastUnit: { paperId: 'p1', unitId: 'listening-text-1' } })
})

test('skills: stem types, traps fallen into or avoided, dictation causes; weakest cell and weakness map', () => {
  const db = fresh()
  const snapshot = snapshotOf()
  const options = { labelOf: labelLookup(snapshot), labelsVersion: labelsVersionOf(snapshot) }
  let minute = 0
  const at = () => new Date(Date.parse('2026-12-10T00:00:00.000Z') + (minute += 1) * 60_000).toISOString()
  // 细节题错 3 次（掉进张冠李戴 2 次），原因题对 3 次。
  for (const choice of ['B', 'B', 'A']) recordAttemptBatch(db, 'u1', [q('p1', 1, { choice, correct: false })], { now: at(), ...options })
  for (let index = 0; index < 3; index += 1) recordAttemptBatch(db, 'u1', [q('p1', 2, { choice: 'B', correct: true })], { now: at(), ...options })
  recordAttemptBatch(db, 'u1', [q('p1', 4, { marked: true })], { now: at(), ...options })
  recordDictation(db, 'u1', { paperId: 'p1', questionId: 'question:listening:1', sourceAssetVersion: 1, mode: 'sentence', asked: 3, correct: 3,
    missed: [], unknown: [], cause: 'synonym' }, at(), options)
  const skills = skillStates(db, 'u1')
  const stem = Object.fromEntries(skills.stem.map(cell => [cell.key, cell]))
  assert.deepEqual([stem.detail.seen, stem.detail.wrong, stem.reason.seen, stem.reason.wrong], [3, 3, 3, 0])
  assert.equal(stem.main_idea, undefined, 'marked mistakes are not practice')
  assert.ok(stem.detail.score < 0.5 && stem.reason.score > 0.5)
  const trap = Object.fromEntries(skills.trap.map(cell => [cell.key, cell]))
  assert.deepEqual([trap.zhang_guan_li_dai.seen, trap.zhang_guan_li_dai.wrong], [5, 2], 'fell in twice on q1, avoided 3 times on q2')
  assert.equal(trap.ting_ci_lian_xiang, undefined, 'never chosen, never avoided')
  const cause = Object.fromEntries(skills.cause.map(cell => [cell.key, cell]))
  assert.deepEqual([cause.synonym.wrong, cause.sound.wrong, cause.sound.seen], [1, 0, 1])
  assert.equal(weakestStem(db, 'u1'), 'detail')
  assert.equal(weakestStem(db, 'u1', { minSeen: 4 }), null)
  const weakness = weaknessOf(db, 'u1', 'stem')
  assert.ok(weakness.get('detail') > weakness.get('reason'))
})

test('labels change: the next read recomputes stem types and skills for that person only', () => {
  const db = fresh()
  const before = snapshotOf('v1')
  recordAttemptBatch(db, 'u1', [q('p1', 3, { correct: false })], { labelOf: labelLookup(before), labelsVersion: labelsVersionOf(before) })
  assert.equal(skillStates(db, 'u1').stem[0].key, 'detail')
  const after = snapshotOf('v2')
  after.labels.get('p1').questions['question:listening:3'] = { stemType: 'opinion', traps: {} }
  assert.equal(ensureFreshState(db, 'u1', before, writable(db)), false, 'same labels: nothing to do')
  assert.equal(ensureFreshState(db, 'u1', after, writable(db)), true)
  assert.equal(skillStates(db, 'u1').stem[0].key, 'opinion')
  assert.equal(db.prepare('SELECT stem_type FROM question_state').get().stem_type, 'opinion')
  assert.equal(ensureFreshState(db, 'u2', after, writable(db)), false, 'nobody else to recompute')
  const big = snapshotOf('v3')
  assert.equal(ensureFreshState(db, 'u1', big, writable(db), { maxRows: 0 }), false, 'too much log for a read: left to the next write')
  assert.equal(db.prepare('SELECT labels_version FROM practice_state_meta').get().labels_version, labelsVersionOf(after))
  // 写入时发现状态是旧标签算的：整人重算，不留半新半旧。
  recordAttemptBatch(db, 'u1', [q('p1', 1, { choice: 'B', correct: false })], { labelOf: labelLookup(before), labelsVersion: labelsVersionOf(before) })
  assert.deepEqual(skillStates(db, 'u1').stem.map(cell => [cell.key, cell.seen]), [['detail', 2]], 'q3 counted again under v1 labels')
})

test('old signature: recordAttempts returns the count and keeps working without options', () => {
  const db = fresh()
  assert.equal(recordAttempts(db, 'u1', [q('p1', 1), q('p1', 2, { correct: true })]), 2)
  assert.equal(currentMistakes(db, 'u1').length, 1)
})

test('ranking: the weakest stem type gets a bonus inside the same class; by stem type without a seed', () => {
  const material = (paperId, segmentId, stemType, subtopic, traps = []) => ({
    paperId, segmentId, groupId: `group:${paperId}:listening`, paperTitle: paperId, questionIds: ['question:listening:1'],
    topic: { theme: 't', themeGroup: 'g', subtopic }, transcriptKey: `${paperId}-${segmentId}`, rate: null,
    questions: [{ questionId: 'question:listening:1', stemType, traps: new Set(traps) }],
  })
  const snapshot = {
    materials: [
      material('seed', 's1', 'detail', 'a'),
      material('x1', 's1', 'reason', 'shared'),
      material('x2', 's1', 'opinion', 'shared'),
      material('x3', 's1', 'detail', 'c', ['zhang_guan_li_dai']),
      material('x4', 's1', 'detail', 'd'),
    ],
    labels: new Map([['seed', { sourceAssetVersion: 1, questions: { 'question:listening:1': { stemType: 'detail', traps: {} } } }]]),
  }
  const seed = { ...seedOf(snapshot, { paperId: 'seed', questionId: 'question:listening:1', choice: null }) }
  // 只有话题相同的两段：谁是弱项谁排前。
  seed.stemType = 'main_idea'
  const plain = rankMaterials(snapshot, seed).map(item => item.material.paperId)
  assert.deepEqual(plain.slice(0, 1).length, 1)
  const weakOpinion = rankMaterials(snapshot, { ...seed, material: { ...seed.material, topic: { subtopic: 'shared', themeGroup: 'g' } } },
    { weakness: new Map([['opinion', 0.8]]) }).map(item => item.material.paperId)
  assert.equal(weakOpinion[0], 'x2')
  const weakReason = rankMaterials(snapshot, { ...seed, material: { ...seed.material, topic: { subtopic: 'shared', themeGroup: 'g' } } },
    { weakness: new Map([['reason', 0.8]]) }).map(item => item.material.paperId)
  assert.equal(weakReason[0], 'x1')

  const byStem = rankByStemType(snapshot, 'detail', { trapWeakness: new Map([['zhang_guan_li_dai', 0.9]]) }).map(item => item.material.paperId)
  assert.deepEqual(byStem.slice(0, 1), ['x3'], 'weak trap first')
  assert.deepEqual(new Set(byStem), new Set(['seed', 'x3', 'x4']))
  assert.deepEqual(rankByStemType(snapshot, 'detail', { attempted: new Set(['x3|s1', 'x4|s1', 'seed|s1']) }), [])
  assert.deepEqual(rankByStemType(snapshot, 'detail', { mode: 'seen', attempted: new Set(['x4|s1']) }).map(item => item.material.paperId), ['x4'])
})

async function call(method, pathname, body, context) {
  const { runRoutes } = await import('../router/index.mjs')
  const { createListeningRecRoutes } = await import('./routes.mjs')
  let status = null
  let payload = null
  await runRoutes(createListeningRecRoutes(), {
    request: { method, headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' } },
    response: { setHeader() {} }, url: new URL(`http://x${pathname}`),
    context: { authMode: 'enforced', readJsonBody: async () => body, sendJson: (_r, code, value) => { status = code; payload = value }, ...context },
  })
  return { status, payload }
}

test('routes: sessions, unit progress by keys or notebook, skills; inputs checked', async () => {
  const db = fresh()
  ensureListeningNotebookDatabaseShape(db)
  db.exec(`INSERT INTO listening_notebooks (id, user_id, name, created_at, updated_at) VALUES ('nb1', 'u1', '甲', '2026', '2026'), ('nb2', 'u2', '乙', '2026', '2026');
    INSERT INTO listening_notebook_items (id, notebook_id, paper_id, group_id, question_id, version_name, source_asset_version, publication_digest, snapshot_json, position, added_at)
      VALUES ('i1', 'nb1', 'p1', 'g', 'question:listening:1', 'v1', 1, 'd', '{}', 0, '2026'), ('i2', 'nb1', 'p1', 'g', 'question:listening:9', 'v1', 1, 'd', '{}', 1, '2026');`)
  recordAttemptBatch(db, 'u1', [q('p1', 1)], { now: '2026-12-10T01:00:00.000Z' })
  const context = {
    session: { role: 'member', accountKind: 'human' },
    openUserDatabase: () => ({ prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} }),
    resolveDataUserId: () => 'u1',
  }
  const id = crypto.randomUUID()
  const replay = { id, entry: 'replay', paperId: 'p1', segmentId: 'listening-text-1', plays: 2 }
  assert.deepEqual((await call('POST', '/api/listening-sessions', replay, context)).payload, { recorded: true })
  assert.deepEqual((await call('POST', '/api/listening-sessions', replay, context)).payload, { recorded: false })
  assert.equal((await call('POST', '/api/listening-sessions', { ...replay, entry: 'radio' }, context)).status, 400)
  assert.equal((await call('POST', '/api/listening-sessions', { ...replay, id: 'x' }, context)).status, 400)
  assert.equal((await call('POST', '/api/listening-sessions', { ...replay, segmentId: null }, context)).status, 400)
  assert.equal((await call('POST', '/api/listening-sessions', replay, { ...context, resolveDataUserId: () => 'u2' })).status, 409)
  assert.equal((await call('POST', '/api/listening-sessions', replay, { session: null })).status, 401)

  const byKeys = await call('GET', '/api/listening-progress/units?keys=p1|listening-text-1,p1|listening-text-5', null, context)
  assert.deepEqual(Object.keys(byKeys.payload.units), ['p1|listening-text-1'])
  assert.equal(byKeys.payload.units['p1|listening-text-1'].listens, 1)
  const tooMany = Array.from({ length: 51 }, (_, index) => `p1|s${index}`).join(',')
  assert.equal((await call('GET', `/api/listening-progress/units?keys=${tooMany}`, null, context)).status, 400)
  assert.equal((await call('GET', '/api/listening-progress/units?keys=p1', null, context)).status, 400)
  const byNotebook = await call('GET', '/api/listening-progress/units?notebookId=nb1', null, context)
  assert.deepEqual(byNotebook.payload.items, { i1: 'p1|listening-text-1' })
  assert.equal(byNotebook.payload.units['p1|listening-text-1'].sessions, 1)
  assert.equal((await call('GET', '/api/listening-progress/units?notebookId=nb2', null, context)).status, 404, 'not your notebook')

  const skills = await call('GET', '/api/listening-skills', null, context)
  assert.deepEqual(skills.payload, { stem: [], trap: [], cause: [] }, 'no labels: no cells')
  assert.equal((await call('GET', '/api/listening-recommendations?stemType=nope', null, context)).status, 400)
  assert.deepEqual((await call('GET', '/api/listening-recommendations?stemType=detail', null, context)).payload,
    { available: false, mode: 'new', seed: null, materials: [] }, 'no label store: nothing to recommend')
})

test('rebuild script: recomputes derived tables only, checks 我的错题 against the log, dry run rolls back', async () => {
  const { rebuildAll } = await import('../../scripts/listening-state-rebuild.mjs')
  const db = fresh()
  // 旧数据：没有 session、没有 client id、没有派生状态（上线前写进去的行）。
  const insert = db.prepare(`INSERT INTO listening_attempts (id, user_id, paper_id, group_id, question_id, segment_id, source_asset_version,
    choice_label, correct, attempted_at) VALUES (?, ?, 'p1', 'group:p1:listening', ?, 'listening-text-1', 1, ?, ?, ?)`)
  insert.run('a1', 'u1', 'question:listening:1', 'B', 0, '2026-12-08T01:00:00.000Z')
  insert.run('a2', 'u1', 'question:listening:2', 'A', 1, '2026-12-08T01:00:00.000Z')
  insert.run('a3', 'u1', 'question:listening:1', 'C', 0, '2026-12-08T02:00:00.000Z')
  insert.run('a4', 'u2', 'question:listening:1', 'A', 1, '2026-12-08T02:00:00.000Z')
  const logBefore = db.prepare('SELECT * FROM listening_attempts ORDER BY id').all()
  const snapshot = snapshotOf()
  const dry = rebuildAll(db, { dryRun: true, snapshot })
  assert.deepEqual([dry.users, dry.mismatched], [2, []])
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM question_state').get().n, 0, 'dry run leaves nothing')
  const before = bySameKey(currentMistakesFromLog(db, 'u1'))
  const done = rebuildAll(db, { snapshot })
  assert.deepEqual([done.users, done.questions, done.units, done.mismatched], [2, 3, 2, []])
  assert.deepEqual(bySameKey(currentMistakes(db, 'u1').map(legacyShape)), before, '我的错题 before and after the backfill')
  assert.deepEqual(db.prepare('SELECT * FROM listening_attempts ORDER BY id').all(), logBefore, 'the log is untouched')
  assert.deepEqual(unitStates(db, 'u1', [{ paperId: 'p1', unitId: 'listening-text-1' }]).get('p1|listening-text-1').sessions, 2)
  assert.equal(ensureFreshState(db, 'u1', snapshot, writable(db)), false, 'already current after the backfill')
})

test('review counterexamples: dictation after a republish, a new replay session on resent answers, progress version', () => {
  const snapshot = snapshotOf()
  const options = { labelOf: labelLookup(snapshot), labelsVersion: labelsVersionOf(snapshot) }
  const db = fresh()
  // 同一题先在 s1 作答，卷子重发后落在 s2，再听写：两段的听写数都要对上整表重建。
  recordAttemptBatch(db, 'u1', [q('p1', 1, { segmentId: 's1' })], { now: '2026-12-10T01:00:00.000Z', ...options })
  recordAttemptBatch(db, 'u1', [q('p1', 1, { segmentId: 's2', sourceAssetVersion: 2 })], { now: '2026-12-10T02:00:00.000Z', ...options })
  recordDictation(db, 'u1', { paperId: 'p1', questionId: 'question:listening:1', sourceAssetVersion: 2, mode: 'sentence', asked: 2, correct: 1,
    missed: [{ word: 'to', kind: 'function' }], unknown: [], cause: 'sound' }, '2026-12-10T03:00:00.000Z', options)
  // 题全是重发的、练习却是新的 replay。
  const clientId = crypto.randomUUID()
  recordAttemptBatch(db, 'u1', [q('p1', 3, { clientId, segmentId: 's3' })], { now: '2026-12-10T04:00:00.000Z', ...options })
  recordAttemptBatch(db, 'u1', [q('p1', 3, { clientId, segmentId: 's3' })], { now: '2026-12-10T04:01:00.000Z',
    session: { id: crypto.randomUUID(), entry: 'replay', paperId: 'p1', unitId: 's3' }, ...options })
  assert.equal(unitStates(db, 'u1', [{ paperId: 'p1', unitId: 's3' }]).get('p1|s3').listens, 1)
  const live = Object.fromEntries(['question_state', 'unit_state', 'listening_skill_state'].map(table => [table, derivedRows(db, table)]))
  transaction(db, () => rebuildUserState(db, 'u1', options))
  for (const table of Object.keys(live)) assert.deepEqual(derivedRows(db, table), live[table], `${table} live = rebuild`)

  // 我的进展：网站上 v1 做对（有标签），之后在 v2 自记一道错题（v2 没标签）：仍按 v1 那次算做对 1 道。
  const other = fresh()
  recordAttemptBatch(other, 'u1', [q('p1', 2, { choice: 'B', correct: true })], { now: '2026-12-10T01:00:00.000Z', ...options })
  recordAttemptBatch(other, 'u1', [q('p1', 2, { marked: true, sourceAssetVersion: 2 })], { now: '2026-12-10T02:00:00.000Z', ...options })
  const row = other.prepare('SELECT stem_type, practice_stem_type, practice_correct FROM question_state').get()
  assert.deepEqual({ ...row }, { stem_type: null, practice_stem_type: 'reason', practice_correct: 1 })
})

test('labels bind by content fingerprint: a republish with shuffled options keeps the trap; changed wording drops it', () => {
  const db = fresh()
  const qfp = 'a'.repeat(16)
  const optB = 'b'.repeat(16)
  const snapshot = {
    labels: new Map([['p1', { sourceAssetVersion: 2, labelVersion: 'stem-v3;v2', questions: {} }]]),
    byFingerprint: new Map([[qfp, { stemType: 'reason', traps: new Map([[optB, 'zhang_guan_li_dai'], ['c'.repeat(16), 'other']]), evidence: [] }]]),
  }
  const options = { labelOf: labelLookup(snapshot), labelsVersion: labelsVersionOf(snapshot) }
  // 作答发生在版本 1，选的是字母 D（重发后这个选项换成了别的字母）：按选项文字指纹仍然找到陷阱。
  recordAttemptBatch(db, 'u1', [
    q('p1', 1, { sourceAssetVersion: 1, choice: 'D', contentFp: qfp, choiceFp: optB }),
    q('p1', 2, { sourceAssetVersion: 1, choice: 'A', contentFp: 'd'.repeat(16), choiceFp: optB }),
  ], options)
  const [first, second] = bySameKey(currentMistakes(db, 'u1'))
  assert.deepEqual([first.stemType, first.trap, first.contentFp], ['reason', 'zhang_guan_li_dai', qfp])
  assert.deepEqual([second.stemType, second.trap], [null, null], 'no label for that wording')
  const skills = skillStates(db, 'u1')
  assert.deepEqual(skills.trap.map(cell => [cell.key, cell.wrong]), [['zhang_guan_li_dai', 1]])
  // 旧行（没存指纹）照旧按发布版本 + 字母。
  const legacy = labelLookup(snapshotOf())({ paperId: 'p1', questionId: 'question:listening:1', sourceAssetVersion: 1, choice: 'C' })
  assert.deepEqual(legacy, { stemType: 'detail', traps: ['zhang_guan_li_dai', 'ting_ci_lian_xiang'], chosenTrap: 'ting_ci_lian_xiang' })
})
