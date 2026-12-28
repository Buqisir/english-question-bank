import assert from 'node:assert/strict'
import test from 'node:test'
import { joinedParagraphId, joinPassageParagraphs, passageJoins, resolvePassageRange, withJoinedPassage } from './joinedPassage.mjs'

const paragraphs = [
  { paragraphId: 'block:a:1', text: 'He said 😀 that' },
  { paragraphId: 'block:a:2', text: '__41__ was fine.' },
  { paragraphId: 'block:a:3', text: 'Then he left.' },
]
const text = (nodeId, value) => ({ kind: 'text', nodeId, text: value })
const separator = text('text:paragraph-join:j1:separator', ' ')
const joinedBlocks = [
  { kind: 'paragraph', nodeId: 'block:a:1', inlines: [text('text:block:a:1:0', 'He said 😀 that'), separator,
    { kind: 'blank_ref', nodeId: 'blank-ref:41' }, text('text:block:a:2:1:run-0', ' was fine.')] },
  { kind: 'paragraph', nodeId: 'block:a:3', inlines: [text('text:block:a:3:0', 'Then he left.')] },
]

test('a passage without a join is returned untouched', () => {
  const plain = paragraphs.map(({ paragraphId, text: value }) => ({ kind: 'paragraph', nodeId: paragraphId, inlines: [text(`text:${paragraphId}:0`, value)] }))
  assert.equal(joinPassageParagraphs(paragraphs, plain), paragraphs)
  assert.equal(joinPassageParagraphs(paragraphs, null), paragraphs)
  const group = { passage: { paragraphs } }
  assert.equal(withJoinedPassage(group, plain), group)
})

test('halves become one paragraph under the first id, blanks kept, spaced only where the join says so', () => {
  const [joined, last, ...rest] = joinPassageParagraphs(paragraphs, joinedBlocks)
  assert.equal(rest.length, 0)
  assert.equal(joined.paragraphId, 'block:a:1')
  assert.equal(joined.text, 'He said 😀 that __41__ was fine.')
  assert.deepEqual(joined.parts.map(({ paragraphId, start }) => [paragraphId, start]), [['block:a:1', 0], ['block:a:2', 15]])
  assert.equal(last, paragraphs[2])
  const [tight] = joinPassageParagraphs(paragraphs, [{ ...joinedBlocks[0], inlines: joinedBlocks[0].inlines.filter(item => item !== separator) }, joinedBlocks[1]])
  assert.equal(tight.text, 'He said 😀 that__41__ was fine.')
})

test('the joins of a passage are named by their halves, first half first', () => {
  assert.deepEqual(passageJoins({ passage: { paragraphs } }, joinedBlocks), [['block:a:1', 'block:a:2']])
  assert.deepEqual(passageJoins({ passage: { paragraphs: paragraphs.map(({ paragraphId }) => ({ paragraphId })) } }, joinedBlocks), [['block:a:1', 'block:a:2']])
  assert.deepEqual(passageJoins({ passage: { paragraphs } }, null), [])
  assert.deepEqual(passageJoins({}, joinedBlocks), [])
})

test('a range resolves whether it addresses the joined paragraph or a half', () => {
  const joined = joinPassageParagraphs(paragraphs, joinedBlocks)
  const whole = resolvePassageRange(joined, { paragraphId: 'block:a:1', start: 22, end: 30, quote: 'was fine' })
  assert.deepEqual([whole.start, whole.end], [22, 30])
  const half = resolvePassageRange(joined, { paragraphId: 'block:a:2', start: 7, end: 15, quote: 'was fine' })
  assert.deepEqual([half.paragraph.paragraphId, half.start, half.end], ['block:a:1', 22, 30])
  // A half's quote that no longer fits stays wrong instead of vanishing, so the caller rejects it.
  const stale = resolvePassageRange(joined, { paragraphId: 'block:a:2', start: 8, end: 16, quote: 'was fine' })
  assert.notEqual(Array.from(stale.paragraph.text).slice(stale.start, stale.end).join(''), 'was fine')
  assert.equal(resolvePassageRange(joined, { paragraphId: 'block:a:9', start: 0, end: 1, quote: 'x' }), null)
  assert.equal(joinedParagraphId(joined, 'block:a:2'), 'block:a:1')
  assert.equal(joinedParagraphId(joined, 'block:a:3'), 'block:a:3')
})
