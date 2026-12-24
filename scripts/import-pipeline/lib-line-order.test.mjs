import assert from 'node:assert/strict'
import test from 'node:test'
import { MISPLACED_LINE_RULE, planMisplacedLine, sameRow, verifySameRowSplit } from './lib-line-order.mjs'

// One printed line read as two boxes: its end was stored behind the last paragraph.
const box = (id, text, x, y, width) => ({ kind: 'paragraph', blockId: id, role: 'body', content: [{ kind: 'text', text }],
  source: { kind: 'page_region', documentId: 'q', page: 3, region: { x, y, width, height: 0.012 } } })
const blocks = () => [box('b1', 'A warning. “If you believe it,”', 0.12, 0.4, 0.54), box('b2', 'As an influencer slices', 0.09, 0.418, 0.82),
  box('b3', 'bed,” she said.', 0.09, 0.8, 0.2), box('b4', 'it says, “stop.”', 0.68, 0.401, 0.23)]
const finding = detail => ({ ruleId: MISPLACED_LINE_RULE, detail: { blockId: 'b4', afterBlockId: 'b1', reason: '第一行后半截排到了全文最后', ...detail } })
const source = () => ({ materialization: { groups: [{ groupId: 'g', blocks: blocks() }] }, confirmation: { documents: [] }, evidence: { documents: [] }, review: { targets: [] }, report: null, documents: {} })

test('two boxes are one row only when they stand side by side', () => {
  const [first, second, , end] = blocks()
  assert.equal(sameRow(first, end), true)
  assert.equal(sameRow(end, first), false)
  assert.equal(sameRow(first, second), false)
})

test('a row in two boxes joins, and so does the row it wraps onto; a separate paragraph does not', () => {
  const [first, second, last, end] = blocks()
  const materialization = { groups: [{ groupId: 'g', blocks: [first, end, second, last] }] }
  const ids = excerpt => verifySameRowSplit(materialization, { excerpt })?.blockIds ?? null
  assert.deepEqual(ids('believe it,”⏎it says,'), ['b1', 'b4'])
  assert.deepEqual(ids('“stop.”⏎As an influencer'), ['b4', 'b2'])
  assert.equal(ids('slices⏎bed,”'), null)
  second.source.region.x = 0.12
  last.source.region.x = 0.09
  assert.equal(ids('“stop.”⏎As an influencer'), null, 'an indented line opens a paragraph')
})

test('a move that the page does not prove is refused', () => {
  const cases = [
    [{ reason: 'move it' }, {}, /中文理由/u],
    [{ blockId: 'x' }, {}, /找不到/u],
    [{ blockId: 'b3' }, {}, /不在同一印刷行/u],
    [{ blockId: 'b2' }, {}, /已经在那里/u],
    [{}, { joins: [['b1', 'b2']] }, /合段复核/u],
    [{}, { documents: { 'analysis-reading-b.json': { groupId: 'g' } } }, /讲评/u],
    [{}, {}, /OCR 原件/u],
  ]
  for (const [detail, change, reason] of cases) assert.match(planMisplacedLine({ ...source(), ...change }, finding(detail)).reason ?? '没有拒收', reason)
})
