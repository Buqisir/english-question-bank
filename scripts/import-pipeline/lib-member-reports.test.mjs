import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memberReportRows } from './lib-member-reports.mjs'

test('member reports become candidate walk rows with ids, locations and notes', () => {
  const rows = memberReportRows([
    { paperId: 'paper-x', groupId: 'g1', questionId: 'question:reading:21', kind: 'text', reporters: 2, reports: [
      { id: 'r1', location: { part: 'option', option: 'B', quote: 'recieve' }, note: '', sourceAssetVersion: 3 },
      { id: 'r2', location: { part: 'stem' }, note: '第二行拼错', sourceAssetVersion: 4 },
    ] },
    { paperId: 'paper-x', groupId: 'g2', questionId: null, kind: 'audio', reporters: 1, reports: [
      { id: 'r3', location: { seconds: 61.5 }, note: '这一段'.repeat(30), sourceAssetVersion: 4 },
    ] },
  ])
  assert.equal(rows[0].ruleId, 'M1.member-text')
  assert.equal(rows[0].level, 'candidate')
  assert.equal(rows[0].source, 'member')
  assert.equal(rows[0].excerpt, 'recieve')
  assert.deepEqual(rows[0].detail.reportIds, ['r1', 'r2'])
  assert.deepEqual(rows[0].detail.sourceAssetVersions, [3, 4])
  assert.deepEqual(rows[0].detail.notes, ['第二行拼错'])
  assert.equal(rows[1].ruleId, 'M1.member-audio')
  assert.equal([...rows[1].excerpt].length, 60)
  assert.equal(rows[1].questionId, null)
  assert.throws(() => memberReportRows(null), TypeError)
})
