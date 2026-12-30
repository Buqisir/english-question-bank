import assert from 'node:assert/strict'
import test from 'node:test'
import { recordingReads } from './recording-reading.mjs'

const word = (headword, ...ids) => ({ headword, pronunciations: ids.map(([id, ipa]) => ({ pronunciationId: `w:${headword}#${id}`, ipa: { uk: ipa, us: ipa } })) })

test('录音念的登记过的，按登记的，不看录音稿', () => {
  const estimate = word('estimate', ['p-main', '/ˈestɪmət/'], ['p-verb', '/ˈestɪmeɪt/'])
  assert.equal(recordingReads(estimate, estimate.pronunciations[1], '/ˈestɪmeɪt/', 'uk'), false)
  assert.equal(recordingReads(estimate, estimate.pronunciations[0], '/ˈestɪmeɪt/', 'uk'), true)
})

test('没登记的按录音稿；只有一种读音的都算', () => {
  const content = word('content', ['p-main', '/ˈkɒntent/'], ['p-adj', '/kənˈtent/'])
  assert.equal(recordingReads(content, content.pronunciations[0], '/ˈkɒntent/', 'uk'), true)
  assert.equal(recordingReads(content, content.pronunciations[1], '/ˈkɒntent/', 'uk'), false)
  const book = word('book', ['p-main', '/bʊk/'])
  assert.equal(recordingReads(book, book.pronunciations[0], '/x/', 'uk'), true)
})
