import assert from 'node:assert/strict'
import test from 'node:test'
import { orderPaperPdfEditions, pdfBehindText, pdfEditionLabel } from './paperPdfProducts.mjs'

const OLD = ['largeComplete', 'largeNoListening', 'economy8', 'answerOnly']
const pack = (l8) => [
  { edition: 'noListening8', pageCount: 8 },
  { edition: 'listening8', pageCount: l8 },
  { edition: 'listeningComfort', pageCount: 10 },
]

test('without a pack the old products stay as they are', () => {
  const { editions, pageCounts } = orderPaperPdfEditions({ editions: OLD, analysisAvailable: true })
  assert.deepEqual(editions, [...OLD, 'analysis'])
  assert.deepEqual(pageCounts, {})
  assert.equal(pdfEditionLabel('economy8', pageCounts), '省纸版')
})

test('a pack replaces the old three student products; answers and analysis stay', () => {
  const { editions } = orderPaperPdfEditions({ editions: OLD, blockEditions: pack(8), analysisAvailable: true })
  assert.deepEqual(editions, ['noListening8', 'listening8', 'listeningComfort', 'answerOnly', 'analysis'])
})

test('有听力小字 over 8 pages goes after 有听力大字 and says it uses the same paper', () => {
  const { editions, pageCounts } = orderPaperPdfEditions({ editions: OLD, blockEditions: pack(9) })
  assert.deepEqual(editions.slice(0, 3), ['noListening8', 'listeningComfort', 'listening8'])
  assert.equal(pdfEditionLabel('listening8', pageCounts), '有听力小字 · 9 页（用纸同上）')
  assert.equal(pdfEditionLabel('noListening8', pageCounts), '无听力大字 · 8 页')
  assert.equal(pdfEditionLabel('listeningComfort', pageCounts), '有听力大字 · 10 页')
})

test('an 8-page 有听力小字 has no paper note; a no-listening paper lists only 无听力大字', () => {
  assert.equal(pdfEditionLabel('listening8', orderPaperPdfEditions({ editions: OLD, blockEditions: pack(8) }).pageCounts), '有听力小字 · 8 页')
  const { editions } = orderPaperPdfEditions({ editions: ['largeNoListening', 'answerOnly'], blockEditions: [{ edition: 'noListening8', pageCount: 8 }] })
  assert.deepEqual(editions, ['noListening8', 'answerOnly'])
})

test('the last-version line follows the listed editions and never promises a new one once stopped (BUB-766)', () => {
  const behind = { state: 'making', editions: ['largeComplete', 'noListening8'] }
  assert.equal(pdfBehindText(behind, ['largeComplete', 'answerOnly']), '更新版制作中，当前为上一版')
  assert.equal(pdfBehindText({ ...behind, state: 'stopped' }, ['largeComplete']), '当前为上一版')
  assert.equal(pdfBehindText({ ...behind, state: undefined }, ['largeComplete']), '当前为上一版')
  assert.equal(pdfBehindText(behind, ['answerOnly']), '')
  assert.equal(pdfBehindText(undefined, ['largeComplete']), '')
})
