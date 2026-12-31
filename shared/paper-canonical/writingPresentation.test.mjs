import assert from 'node:assert/strict'
import test from 'node:test'
import { writingPromptBlocksForDisplay } from './writingPresentation.mjs'

const paragraph = (nodeId, ...texts) => ({ nodeId, kind: 'paragraph', text: texts.join(''), inlines: texts.map(text => ({ kind: 'text', text })) })
const texts = blocks => blocks.map(block => block.text ?? block.nodes.map(node => node.text).join(''))

test('the question number in front of the first paragraph is not shown', () => {
  const blocks = [paragraph('b1', '72', '. 请以向学校英文报投稿的方式'), paragraph('b2', '1. 词数100左右；')]
  const shown = writingPromptBlocksForDisplay(blocks)
  assert.deepEqual(texts(shown), ['请以向学校英文报投稿的方式', '1. 词数100左右；'])
  assert.equal(shown[1], blocks[1])
})

test('a first paragraph that is only the question number is dropped, never left empty (2023 全国乙)', () => {
  const figure = { nodeId: 'f1', kind: 'figure' }
  const rest = [paragraph('b2', '请以向学校英文报投稿的方式'), paragraph('b3', '注意：')]
  for (const first of [paragraph('b1', '72.'), paragraph('b1', '7', '2', '． '), { nodeId: 'b1', kind: 'paragraph', text: '72、' }]) {
    assert.deepEqual(writingPromptBlocksForDisplay([figure, first, ...rest]), [figure, ...rest])
  }
  // Error correction paragraphs carry nodes and no text of their own.
  const nodes = value => ({ paragraphId: value, nodes: [{ type: 'text', text: value }] })
  assert.deepEqual(texts(writingPromptBlocksForDisplay([nodes('71. '), nodes('假定英语课上')])), ['假定英语课上'])
})

test('a number in front of something that is not text keeps its paragraph', () => {
  const blank = { type: 'blank', questionId: 'q72' }
  const [shown] = writingPromptBlocksForDisplay([{ paragraphId: 'p1', nodes: [{ type: 'text', text: '72. ' }, blank] }])
  assert.deepEqual(shown.nodes, [{ type: 'text', text: '' }, blank])
})
