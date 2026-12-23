// 小海湾纪念物（K1）：来源键唯一、一天上限按用户本地日、蛤只认网站上的作答、清单不串号、overview 段、扇贝后续。
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  FIRST_VISIT_STONE,
  clamGrantFor,
  coveOverview,
  coveSeed,
  ensureKeepsakesShape,
  grantKeepsake,
  grantKeepsakeSafely,
  grantStudyDay,
  hasFirstVisitStone,
  keepsakeEligible,
  listKeepsakes,
  markKeepsakesSeen,
  requestTimeZone,
  scallopFollowUps,
  scallopGrant,
} from './keepsakes.mjs'
import { ensureListeningAttemptsShape, recordAttemptBatch, recordAttempts } from '../listening-rec/attempts.mjs'
import { ensureMemberReportsShape } from '../community/reports.mjs'
import { keepsakeDay, normalizeTimeZone } from '../../shared/keepsakes/keepsakes.mjs'

function freshDb() {
  const db = new DatabaseSync(':memory:')
  ensureKeepsakesShape(db)
  return db
}

test('shape is idempotent and kind has no CHECK constraint', () => {
  const db = freshDb()
  ensureKeepsakesShape(db)
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'keepsakes'").get().sql
  assert.doesNotMatch(sql, /CHECK/)
  assert.match(sql, /UNIQUE \(user_id, source_key\)/)
})

test('same source key grants once; unknown kind and bad key are refused', () => {
  const db = freshDb()
  const first = grantKeepsake(db, 'u1', FIRST_VISIT_STONE)
  assert.equal(first.granted, true)
  assert.match(first.id, /^[0-9a-f-]{36}$/)
  assert.equal(grantKeepsake(db, 'u1', FIRST_VISIT_STONE).granted, false)
  assert.equal(grantKeepsake(db, 'u2', FIRST_VISIT_STONE).granted, true, 'another user gets their own')
  assert.throws(() => grantKeepsake(db, 'u1', { kind: 'trophy', sourceKey: 'x' }))
  assert.throws(() => grantKeepsake(db, 'u1', { kind: 'stone', sourceKey: 'Bad Key' }))
  assert.equal(grantKeepsakeSafely(db, 'u1', { kind: 'trophy', sourceKey: 'x' }).granted, false, 'safe variant never throws')
  assert.equal(grantKeepsakeSafely(null, 'u1', FIRST_VISIT_STONE).granted, false)
  assert.equal(hasFirstVisitStone(db, 'u1'), true)
  assert.equal(hasFirstVisitStone(db, 'u3'), false)
})

test('daily limit and local day follow the user time zone', () => {
  const db = freshDb()
  // 2026-12-10 20:00 UTC：洛杉矶是 12-10，上海已经是 12-11。
  const now = new Date('2026-12-10T20:00:00Z')
  const la = { now, timeZone: 'America/Los_Angeles' }
  const a = grantKeepsake(db, 'u1', { kind: 'clam', sourceKey: 'clam:p1:q1', dailyLimit: 1 }, la)
  assert.equal(a.granted, true)
  assert.equal(db.prepare('SELECT local_day, time_zone FROM keepsakes WHERE id = ?').get(a.id).local_day, '2026-12-10')
  assert.equal(grantKeepsake(db, 'u1', { kind: 'clam', sourceKey: 'clam:p1:q2', dailyLimit: 1 }, la).granted, false, 'second clam same local day')
  const later = { now: new Date('2026-12-11T09:00:00Z'), timeZone: 'America/Los_Angeles' } // LA 12-11 01:00
  assert.equal(grantKeepsake(db, 'u1', { kind: 'clam', sourceKey: 'clam:p1:q2', dailyLimit: 1 }, later).granted, true)
  // 改时区换个「本地日」也不能在 12 小时内再拿一只。
  const tokyo = { now: new Date('2026-12-11T10:00:00Z'), timeZone: 'Asia/Tokyo' }
  assert.equal(grantKeepsake(db, 'u1', { kind: 'clam', sourceKey: 'clam:p1:q3', dailyLimit: 1 }, tokyo).granted, false, 'time-zone hop within 12h')
  // 不合法的时区回退上海。
  const fallback = grantKeepsake(db, 'u1', { kind: 'stone', sourceKey: 'first-visit' }, { now, timeZone: 'Not/AZone' })
  assert.equal(db.prepare('SELECT local_day, time_zone FROM keepsakes WHERE id = ?').get(fallback.id).time_zone, 'Asia/Shanghai')
  assert.equal(db.prepare('SELECT local_day FROM keepsakes WHERE id = ?').get(fallback.id).local_day, '2026-12-11')
})

test('scallop: one per paper per local day', () => {
  const db = freshDb()
  const now = new Date('2026-12-10T03:00:00Z')
  const day = keepsakeDay(now, 'Asia/Shanghai')
  assert.equal(grantKeepsake(db, 'u1', scallopGrant({ paperId: 'p1', label: '甲卷 阅读 B' }, day), { now }).granted, true)
  assert.equal(grantKeepsake(db, 'u1', scallopGrant({ paperId: 'p1', label: '甲卷 阅读 C' }, day), { now }).granted, false)
  assert.equal(grantKeepsake(db, 'u1', scallopGrant({ paperId: 'p2', label: '乙卷' }, day), { now }).granted, true)
  assert.deepEqual(scallopGrant({ paperId: 'p3', label: '2024 全国甲卷 第 3 题', paperTitle: '2024 全国甲卷' }, day).detail,
    { paperTitle: '2024 全国甲卷', label: '第 3 题' })
  assert.deepEqual(scallopGrant({ paperId: 'p3', label: '别的写法', paperTitle: '2024 全国甲卷' }, day).detail, { label: '别的写法' })
  assert.deepEqual(scallopGrant({ paperId: 'p3', label: '2024 全国甲卷', paperTitle: 2 }, day).detail, { label: '2024 全国甲卷' })
})

test('clam: only a site attempt wrong on an earlier local day, then right; marked mistakes never count', () => {
  const db = freshDb()
  ensureListeningAttemptsShape(db)
  const base = { paperId: 'p1', groupId: 'g1', segmentId: 's1', sourceAssetVersion: 1, choice: 'A' }
  const tz = 'Asia/Shanghai'
  recordAttempts(db, 'u1', [{ ...base, questionId: 'q1', correct: false }], '2026-12-08T02:00:00.000Z')
  recordAttempts(db, 'u1', [{ ...base, questionId: 'q2', correct: false, marked: true }], '2026-12-08T02:00:00.000Z')
  recordAttempts(db, 'u1', [{ ...base, questionId: 'q3', correct: false }], '2026-12-10T01:00:00.000Z')
  const now = new Date('2026-12-10T02:00:00Z')
  const right = id => ({ ...base, questionId: id, correct: true, marked: false, paperTitle: '某卷', label: '听力第 1 题' })
  // q3 同一天错了又对：不算。
  assert.equal(clamGrantFor(db, 'u1', [right('q3')], { now, timeZone: tz }), null)
  // q2 是自己标的错题：不算。
  assert.equal(clamGrantFor(db, 'u1', [right('q2')], { now, timeZone: tz }), null)
  // 本次是 marked 也不算。
  assert.equal(clamGrantFor(db, 'u1', [{ ...right('q1'), marked: true }], { now, timeZone: tz }), null)
  // 别人的错题不算到 u2 头上。
  assert.equal(clamGrantFor(db, 'u2', [right('q1')], { now, timeZone: tz }), null)
  const grant = clamGrantFor(db, 'u1', [right('q3'), right('q1')], { now, timeZone: tz })
  assert.equal(grant.sourceKey, 'clam:p1:q1')
  assert.equal(grant.dailyLimit, 1)
  assert.equal(grant.detail.module, 'listening')
  assert.equal(grantKeepsake(db, 'u1', grant, { now, timeZone: tz }).granted, true)
  // 跨午夜两分钟：本地日不同，但真实时间不足 12 小时，不算隔天。
  recordAttempts(db, 'u1', [{ ...base, questionId: 'q4', correct: false }], '2026-12-10T15:59:00.000Z') // 上海 23:59
  assert.equal(clamGrantFor(db, 'u1', [right('q4')], { now: new Date('2026-12-10T16:01:00Z'), timeZone: tz }), null)
  // 关联编号格式不对只是不存那一项，照发。
  assert.equal(grantKeepsake(db, 'u9', { kind: 'clam', sourceKey: 'clam:p9:q9', groupId: 'bad id!' }).granted, true)
  // 客户端把错的那次往前报（attempted_at 早一天），按服务器入库时间仍是刚才，不算隔天。
  recordAttemptBatch(db, 'u1', [{ ...base, questionId: 'q5', correct: false }], { now: '2026-12-11T02:00:00.000Z', occurredAt: '2026-12-09T02:00:00.000Z' })
  assert.equal(clamGrantFor(db, 'u1', [right('q5')], { now: new Date('2026-12-11T02:05:00Z'), timeZone: tz }), null, 'backdated wrong attempt')
  // 这题已经发过：再做对也不再找它。
  assert.equal(clamGrantFor(db, 'u1', [right('q1')], { now: new Date('2026-12-12T02:00:00Z'), timeZone: tz }), null)
})

test('list is per user, newest first, no total; overview cove has freshIds only', () => {
  const db = freshDb()
  const t1 = new Date('2026-12-01T03:00:00Z')
  const t2 = new Date('2026-12-05T03:00:00Z')
  const stone = grantKeepsake(db, 'u1', FIRST_VISIT_STONE, { now: t1 })
  const scallop = grantKeepsake(db, 'u1', { ...scallopGrant({ paperId: 'p1', label: '甲卷' }, '2026-12-05'), detail: { label: '甲卷\u0007 第 3 题', evil: 'x' } }, { now: t2 })
  grantKeepsake(db, 'u2', FIRST_VISIT_STONE, { now: t2 })
  const list = listKeepsakes(db, 'u1', { now: new Date('2026-12-10T03:00:00Z') })
  assert.deepEqual(Object.keys(list).sort(), ['coveSeed', 'finds', 'items', 'plants', 'pool', 'schemaVersion', 'today'])
  assert.deepEqual(list.plants.map(plant => [plant.kind, plant.day]), [['stone', '2026-12-01'], ['scallop', '2026-12-05']])
  assert.deepEqual(list.pool, [{ kind: 'stone', day: '2026-12-01' }, { kind: 'scallop', day: '2026-12-05' }])
  assert.equal(list.coveSeed, coveSeed('u1'))
  assert.notEqual(list.coveSeed, coveSeed('u2'))
  assert.equal(list.today, '2026-12-10')
  assert.deepEqual(list.items.map(item => item.id), [scallop.id, stone.id])
  assert.deepEqual(list.items[0].detail, { label: '甲卷  第 3 题' }, 'detail keeps only known text keys, control chars removed')
  assert.equal(list.items[0].seen, false)

  const cove = coveOverview(db, 'u1')
  assert.deepEqual(Object.keys(cove).sort(), ['coveSeed', 'finds', 'freshIds', 'plants', 'pool', 'recent', 'today'])
  assert.deepEqual(cove.plants, list.plants, 'strip on the desk and the full page show the same plants')
  assert.deepEqual(cove.freshIds.sort(), [stone.id, scallop.id].sort())
  assert.equal(coveOverview(db, 'u3'), null, 'no keepsakes → overview has no cove key')

  assert.deepEqual(markKeepsakesSeen(db, 'u2', [stone.id]), { changed: 0 }, 'cannot mark someone else’s')
  assert.deepEqual(markKeepsakesSeen(db, 'u1', [stone.id]), { changed: 1 })
  assert.deepEqual(markKeepsakesSeen(db, 'u1', [stone.id]), { changed: 0 })
  assert.deepEqual(coveOverview(db, 'u1').freshIds, [scallop.id])
  assert.throws(() => markKeepsakesSeen(db, 'u1', ['nope']), error => error.status === 400)
  assert.throws(() => markKeepsakesSeen(db, 'u1', []), error => error.status === 400)
})

test('overview cove caps at 24 recent', () => {
  const db = freshDb()
  for (let index = 0; index < 30; index += 1) {
    grantKeepsake(db, 'u1', { kind: 'clam', sourceKey: `clam:p1:q${index}` }, { now: new Date(Date.UTC(2026, 10, 1 + index)) })
  }
  assert.equal(coveOverview(db, 'u1').recent.length, 24)
  assert.equal(listKeepsakes(db, 'u1').items.length, 30)
})

test('scallop follow-up appears only once the fixed version is live', () => {
  const db = freshDb()
  ensureMemberReportsShape(db)
  const tz = 'Asia/Shanghai'
  const now = new Date('2026-12-10T03:00:00Z')
  grantKeepsake(db, 'u1', scallopGrant({ paperId: 'p1', label: '甲卷' }, keepsakeDay(now, tz)), { now, timeZone: tz })
  const insert = db.prepare(`INSERT INTO member_reports (id, user_id, paper_id, group_id, kind, source_asset_version, status,
    fixed_in_source_version, resolved_at, created_at, updated_at) VALUES (?, ?, ?, 'g1', 'text', 3, ?, ?, ?, ?, ?)`)
  insert.run('00000000-0000-0000-0000-000000000001', 'u1', 'p1', 'fixed', 4, '2026-12-11T01:00:00.000Z', now.toISOString(), now.toISOString())
  insert.run('00000000-0000-0000-0000-000000000002', 'u2', 'p1', 'fixed', 4, '2026-12-11T01:00:00.000Z', now.toISOString(), now.toISOString())
  let live = 3
  const livePublication = (paperId, version) => (paperId === 'p1' && live >= version ? { at: '2026-12-12T02:00:00.000Z' } : null)
  let list = listKeepsakes(db, 'u1', { followUp: scallopFollowUps(db, 'u1', { livePublication }) })
  assert.equal(list.items[0].followUp, null)
  live = 4
  list = listKeepsakes(db, 'u1', { followUp: scallopFollowUps(db, 'u1', { livePublication }) })
  assert.deepEqual(list.items[0].followUp, { kind: 'fixed', at: '2026-12-12T02:00:00.000Z', day: '2026-12-12' })
  // u2 没有扇贝，别人的报告不会让 u1 以外的人多出东西。
  assert.equal(listKeepsakes(db, 'u2', { followUp: scallopFollowUps(db, 'u2', { livePublication }) }).items.length, 0)
})

test('eligibility and request time zone', () => {
  assert.equal(keepsakeEligible({ authMode: 'enforced', session: { accountKind: 'human' } }), true)
  assert.equal(keepsakeEligible({ authMode: 'enforced', session: { accountKind: 'import_agent' } }), false)
  assert.equal(keepsakeEligible({ authMode: 'enforced', session: null }), false)
  assert.equal(keepsakeEligible({ authMode: 'local' }), true)
  assert.equal(requestTimeZone({ headers: { 'x-eqb-time-zone': 'America/Los_Angeles' } }), 'America/Los_Angeles')
  assert.equal(requestTimeZone({ headers: { 'x-eqb-time-zone': '../../etc' } }), 'Asia/Shanghai')
  assert.equal(requestTimeZone({ headers: {} }), 'Asia/Shanghai')
  assert.equal(normalizeTimeZone('Bogus/Zone'), null)
})

test('a study day counts once and uses the last known time zone when the request has none', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'eqb-study-day-')), 'user.sqlite')
  const open = () => new DatabaseSync(file)
  { const db = open(); ensureKeepsakesShape(db); grantKeepsake(db, 'u1', FIRST_VISIT_STONE, { now: new Date('2026-12-20T20:00:00Z'), timeZone: 'America/Los_Angeles' }); db.close() }
  const context = { openUserDatabase: open }
  const at = iso => grantStudyDay(context, { headers: {} }, 'u1', 'word', { now: new Date(iso) }).granted
  assert.equal(at('2026-12-22T05:00:00Z'), true) // 加州 12-21 21:00
  assert.equal(at('2026-12-22T05:30:00Z'), false, 'same local day')
  assert.equal(at('2026-12-23T04:00:00Z'), true) // 加州 12-22 20:00
  const db = open()
  assert.deepEqual(listKeepsakes(db, 'u1').plants.find(plant => plant.kind === 'word').feeds, ['2026-12-22'])
  db.close()
  assert.equal(grantStudyDay({ openUserDatabase() { throw new Error('locked') } }, null, 'u1', 'word').granted, false, 'never throws')
  assert.equal(grantStudyDay({ ...context, authMode: 'enforced', session: { accountKind: 'agent' } }, null, 'u1', 'word').granted, false)
})
