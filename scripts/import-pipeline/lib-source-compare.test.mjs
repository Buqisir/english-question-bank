// Fails if a source page is put beside a product page that does not carry its text, or a source page
// nobody carries is dropped without a word (BUB-627).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pairPages, sourceCompareSheets } from './lib-source-compare.mjs'

const words = (from, count) => Array.from({ length: count }, (_, i) => `w${String.fromCharCode(97 + ((from + i) % 26))}${String.fromCharCode(97 + Math.floor((from + i) / 26))}`).join(' ')

test('a source page is paired with every product page that carries its text, in order', () => {
  const source = [words(0, 100), words(100, 100)]
  const product = [words(0, 60), words(60, 80), words(140, 60)]
  assert.deepEqual(pairPages(source, product), [
    { source: 0, product: 0 }, { source: 0, product: 1 }, { source: 1, product: 1 }, { source: 1, product: 2 },
  ])
})

test('a source page nobody carries stays in the list without a partner; shared common words do not pair', () => {
  const source = [words(0, 60), 'the school the book the of and in to a teacher lost']
  const product = [`${words(0, 60)} to and of school in the lost book`]
  assert.deepEqual(pairPages(source, product), [{ source: 0, product: 0 }, { source: 1, product: null }])
})

test('the only question scan missing is reported, not taken for a paper that was never scanned', () => {
  const paperDir = mkdtempSync(path.join(tmpdir(), 'eqb-compare-test-'))
  const run = () => sourceCompareSheets({ paperDir, products: ['largeComplete'], outDir: path.join(paperDir, 'out') })
  try {
    mkdirSync(path.join(paperDir, 'products'))
    writeFileSync(path.join(paperDir, 'products/largeComplete.pdf'), '')
    assert.equal(run(), null)
    mkdirSync(path.join(paperDir, 'materialization'))
    writeFileSync(path.join(paperDir, 'materialization/nck1-ocr-source-evidence-v1.json'), JSON.stringify({ documents: [{ documentId: 'question-source-1', pages: [{ page: 1 }] }] }))
    assert.deepEqual(run(), { product: 'largeComplete', files: [], unmatched: [], missing: ['question-source-1 整份（没有源 PDF）'] })
  } finally { rmSync(paperDir, { recursive: true, force: true }) }
})
