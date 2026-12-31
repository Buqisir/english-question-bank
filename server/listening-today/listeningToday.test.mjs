// 今日听力拼装规则（听力题本后续规划 E 部分）：只看今天之前的作答，一天之内结果不变；做完的标成已完成。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localDay, planToday, stemTypeSkills, weakestStemType, WEAK_MIN_ANSWERS } from './plan.mjs'
import { readableFor } from './routes.mjs'

function mat(paperId, segmentId, questions, subtopic) {
  return {
    paperId, paperTitle: `T ${paperId}`, segmentId, groupId: `group:${paperId}:listening`,
    questionIds: questions.map(([no]) => `question:listening:${no}`),
    topic: { themeGroup: 'g', subtopic }, rate: 2.5, transcriptKey: `${paperId}${segmentId}`,
    questions: questions.map(([no, stemType, traps = []]) => ({ questionId: `question:listening:${no}`, groupId: `group:${paperId}:listening`, stemType, traps: new Set(traps) })),
  }
}

function snapshotOf(materials) {
  const labels = new Map()
  for (const material of materials) {
    const entry = labels.get(material.paperId) ?? { paperId: material.paperId, sourceAssetVersion: 1, questions: {} }
    for (const question of material.questions) entry.questions[question.questionId] = { groupId: question.groupId, stemType: question.stemType, traps: {} }
    labels.set(material.paperId, entry)
  }
  return { materials, labels }
}

const SNAP = snapshotOf([
  mat('p1', 'listening-text-1', [[1, 'attitude'], [2, 'detail']], 'a'),
  mat('p1', 'listening-text-2', [[3, 'reason'], [4, 'detail']], 'b'),
  mat('p2', 'listening-text-1', [[1, 'attitude'], [2, 'place']], 'c'),
  mat('p3', 'listening-text-1', [[1, 'detail'], [2, 'detail']], 'd'),
  mat('p4', 'listening-text-1', [[1, 'attitude'], [2, 'time_number']], 'e'),
])

const attempt = (paperId, segmentId, no, correct, attemptedAt, choice = 'A') => ({
  paperId, segmentId, groupId: `group:${paperId}:listening`, questionId: `question:listening:${no}`, correct, attemptedAt, choice, source: 'practice',
})

const DAY = { dayStart: '2026-12-10T08:00:00.000Z', dayKey: '2026-12-10' }
const HISTORY = [
  attempt('p1', 'listening-text-1', 1, 0, '2026-12-08T10:00:00.000Z'),
  attempt('p1', 'listening-text-1', 2, 1, '2026-12-08T10:00:00.000Z'),
  attempt('p1', 'listening-text-2', 3, 1, '2026-12-08T11:00:00.000Z'),
  attempt('p1', 'listening-text-2', 4, 1, '2026-12-08T11:00:00.000Z'),
  attempt('p3', 'listening-text-1', 1, 0, '2026-12-07T11:00:00.000Z'),
  attempt('p3', 'listening-text-1', 2, 1, '2026-12-07T11:00:00.000Z'),
  attempt('p2', 'listening-text-1', 1, 0, '2026-12-06T09:00:00.000Z'),
  attempt('p2', 'listening-text-1', 2, 1, '2026-12-06T09:00:00.000Z'),
  attempt('p4', 'listening-text-1', 1, 0, '2026-12-05T09:00:00.000Z'),
]

test('weakest stem type needs enough answers and ignores today', () => {
  const skills = stemTypeSkills(SNAP, HISTORY, DAY.dayStart)
  assert.equal(skills.get('attitude').answers, 3)
  assert.equal(weakestStemType(skills, DAY.dayKey).id, 'attitude')
  const few = HISTORY.slice(0, 2)
  assert.equal(weakestStemType(stemTypeSkills(SNAP, few, DAY.dayStart), DAY.dayKey), null)
  assert.ok(WEAK_MIN_ANSWERS >= 3)
  // 今天的作答不算进今天的判断。
  const today = [...HISTORY, ...[1, 2, 3, 4, 5].map(() => attempt('p2', 'listening-text-1', 2, 0, '2026-12-10T09:00:00.000Z'))]
  assert.equal(stemTypeSkills(SNAP, today, DAY.dayStart).get('place').answers, 1)
})

test('fresh material targets the weakest type, avoids seen material, stays the same after it is done', () => {
  const plan = planToday({ snapshot: SNAP, history: HISTORY, ...DAY })
  assert.equal(plan.weakest.id, 'attitude')
  assert.equal(plan.fresh, null === plan.fresh ? null : plan.fresh)
  // 只剩 p4 没做过？p4 做过一题；没有含 attitude 的新材料时退到任意没做过的（这里一个也没有）。
  assert.equal(plan.fresh, null)
  const more = snapshotOf([...SNAP.materials, mat('p5', 'listening-text-1', [[1, 'attitude']], 'f'), mat('p6', 'listening-text-1', [[1, 'place']], 'g')])
  const first = planToday({ snapshot: more, history: HISTORY, ...DAY })
  assert.equal(first.fresh.paperId, 'p5')
  assert.equal(first.fresh.reason.kind, 'weakest')
  assert.equal(first.fresh.done, false)
  const after = planToday({ snapshot: more, history: [...HISTORY, attempt('p5', 'listening-text-1', 1, 1, '2026-12-10T12:00:00.000Z')], ...DAY })
  assert.equal(after.fresh.paperId, 'p5')
  assert.equal(after.fresh.done, true)
})

test('replay picks the most recently missed material at least a day old, and marks it done today', () => {
  const plan = planToday({ snapshot: SNAP, history: HISTORY, ...DAY })
  assert.equal(plan.replay.paperId, 'p1')
  assert.equal(plan.replay.segmentId, 'listening-text-1')
  assert.equal(plan.replay.reason.kind, 'wrong')
  // 昨晚刚做错的不马上重听。
  const late = [...HISTORY, attempt('p4', 'listening-text-1', 2, 0, '2026-12-10T07:30:00.000Z')]
  const next = planToday({ snapshot: SNAP, history: late, ...DAY })
  assert.notEqual(next.replay.paperId, 'p4')
  const done = planToday({ snapshot: SNAP, history: [...HISTORY, attempt('p1', 'listening-text-1', 1, 1, '2026-12-10T10:00:00.000Z')], ...DAY })
  assert.equal(done.replay.paperId, 'p1')
  assert.equal(done.replay.done, true)
})

test('replay falls back to the oldest practised material and to unlabelled papers', () => {
  const allRight = HISTORY.map(row => ({ ...row, correct: 1 }))
  assert.equal(planToday({ snapshot: SNAP, history: allRight, ...DAY }).replay.paperId, 'p4')
  const unlabelled = [attempt('zz', 'listening-text-3', 7, 0, '2026-12-01T00:00:00.000Z')]
  const plan = planToday({ snapshot: SNAP, history: unlabelled, ...DAY })
  assert.equal(plan.replay.paperId, 'zz')
  assert.equal(plan.replay.questionId, 'question:listening:7')
  assert.equal(plan.replay.paperTitle, null)
})

test('new learner gets an exploration pick that is stable within a day', () => {
  const a = planToday({ snapshot: SNAP, history: [], ...DAY, userKey: 'u1' })
  const b = planToday({ snapshot: SNAP, history: [], ...DAY, userKey: 'u1' })
  assert.equal(a.fresh.reason.kind, 'explore')
  assert.deepEqual(a.fresh, b.fresh)
  assert.equal(a.replay, null)
  assert.equal(a.weakest, null)
  // 读不到的卷不出。
  const none = planToday({ snapshot: SNAP, history: [], ...DAY, readable: () => false })
  assert.equal(none.fresh, null)
})

test('localDay uses the learner time zone', () => {
  const now = new Date('2026-12-10T07:30:00.000Z')
  assert.deepEqual(localDay(now, 'America/Los_Angeles'), { dayKey: '2026-12-09', dayStart: '2026-12-09T08:00:00.000Z', timeZone: 'America/Los_Angeles' })
  assert.deepEqual(localDay(now, 'Asia/Shanghai'), { dayKey: '2026-12-10', dayStart: '2026-12-09T16:00:00.000Z', timeZone: 'Asia/Shanghai' })
  assert.equal(localDay(now, 'Not/AZone').timeZone, 'UTC')
  assert.equal(localDay(now, `${'A'.repeat(80)}/B`).timeZone, 'UTC')
  assert.equal(localDay(now, 'America/Los_Angeles\n').timeZone, 'UTC')
})

test('readable: labelled papers need the label version, unlabelled papers only need to be readable', () => {
  const versions = { p1: 1, p5: 3 }
  const reader = { resolveReadablePublication: id => (id in versions ? { source_asset_version: versions[id] } : null) }
  const readable = readableFor(SNAP, reader)
  assert.equal(readable('p1'), true)
  assert.equal(readable('p5'), true, '没打标签的卷读得到就算')
  assert.equal(readable('p9'), false, '读不到的卷不算')
  versions.p1 = 2
  assert.equal(readable('p1'), false, '标签和发布版不是同一版不算')
  // 重听落在没标签的卷上：用真实 readable 语义也能排出来。
  const history = [attempt('p5', 'listening-text-1', 1, 0, '2026-12-07T10:00:00.000Z')]
  const plan = planToday({ snapshot: SNAP, history, ...DAY, userKey: 'u1', readable })
  assert.equal(plan.replay?.paperId, 'p5')
})
