import assert from 'node:assert/strict'
import test from 'node:test'
import { withUnsentChecks, withUnsentRedo } from './unsentPractice.ts'

const attempt = (questionId, choice, occurredAt, extra = {}) => ({ kind: 'attempt', paperId: 'p', groupId: 'g', questionId, choice,
  marked: false, occurredAt, session: { id: 's1', entry: 'mistakes', paperId: 'p', segmentId: 'x' }, ...extra })
const mistake = (questionId, attemptedAt) => ({ paperId: 'p', groupId: 'g', questionId, attemptedAt, due: true, state: 'wrong' })
const groups = [{ trap: null, items: [mistake('q1', '2026-12-20T10:00:00.000Z'), mistake('q2', '2026-12-20T10:00:00.000Z')] }]

test('重练过还没传上的不再叫重练，也不算练会', () => {
  const [{ items }] = withUnsentRedo(groups, [attempt('q1', 'A', '2026-12-23T10:00:00.000Z')])
  assert.deepEqual(items.map(item => [item.due, Boolean(item.unsent), item.state]), [[false, true, 'wrong'], [true, false, 'wrong']])
})

test('服务器已经算过的旧作答、自己记的考试错题不算重练', () => {
  const pending = [attempt('q1', 'A', '2026-12-20T10:00:00.000Z'), attempt('q2', 'A', '2026-12-23T10:00:00.000Z', { marked: true })]
  assert.deepEqual(withUnsentRedo(groups, pending)[0].items.map(item => item.due), [true, true])
})

test('进度加上没传上的次数，一次核对几题算一次', () => {
  const units = [{ items: [
    { id: 'i1', availability: 'ready', source: { paperId: 'p', questionId: 'q1' }, question: { answer: 'A' } },
    { id: 'i2', availability: 'ready', source: { paperId: 'p', questionId: 'q2' }, question: { answer: 'B' } }] }]
  const at = '2026-12-23T10:00:00.000Z'
  const server = new Map([['i1', { sessions: 1, lastAt: '2026-12-20T10:00:00.000Z', lastTotal: 2, lastWrongs: 0 }]])
  const result = withUnsentChecks(server, units, [attempt('q1', 'A', at), attempt('q2', 'C', at)])
  assert.deepEqual(result.get('i1'), { sessions: 2, lastAt: at, lastTotal: 2, lastWrongs: 1 })
  assert.deepEqual(result.get('i2'), result.get('i1'))
  assert.equal(withUnsentChecks(new Map(), units, [attempt('q9', 'A', at)]).size, 0)
})
