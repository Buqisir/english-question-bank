import { equal, ok, throws, deepStrictEqual } from 'node:assert/strict'
import test from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { reviewedTextEdits } from './lib-text-repair.mjs'
import { storageAuditIssues } from './review.mjs'
import { assertOnlyReplacedFilesChanged, SEARCH_METADATA_FILE } from './search-metadata-redo.mjs'

const legacy = Buffer.from(JSON.stringify({ figure: 'A'.repeat(70 * 1024) }))
const file = { path: 'source-references-v1.json', mediaType: 'application/json', role: 'source_references' }

test('a file byte-identical to the base revision is retained without the storage audit', () => {
  ok(storageAuditIssues(file, legacy).some(issue => issue.includes('base64')), 'a new upload with embedded base64 is refused')
  deepStrictEqual(storageAuditIssues(file, legacy, { [file.path]: sha256(legacy) }), [])
})

test('the exemption needs the same path and the same bytes', () => {
  const changed = Buffer.from(JSON.stringify({ figure: 'B'.repeat(70 * 1024) }))
  ok(storageAuditIssues(file, changed, { [file.path]: sha256(legacy) }).length, 'same path, other bytes: audited')
  ok(storageAuditIssues(file, legacy, { 'other.json': sha256(legacy) }).length, 'same bytes, other path: audited')
})

const pdf = (name, digest) => ({ path: `products/${name}.pdf`, sha256: digest, byteLength: 10, mediaType: 'application/pdf', role: 'pdf_product' })
const base = [pdf('largeComplete', 'a'), pdf('economy8', 'b'), pdf('analysis', 'c'),
  { path: 'products/manifest-v1.json', sha256: 'm', byteLength: 3, mediaType: 'application/json', role: 'pdf_product_manifest' },
  { path: 'analysis-reading-b.json', sha256: 'r', byteLength: 3, mediaType: 'application/json', role: 'analysis' }]

test('a lecture fix may change only the fixed file, the analysis PDF and the product manifest', () => {
  const next = base.map(f => ['products/analysis.pdf', 'products/manifest-v1.json', 'analysis-reading-b.json'].includes(f.path) ? { ...f, sha256: `${f.sha256}2` } : f)
  assertOnlyReplacedFilesChanged([...next, { path: SEARCH_METADATA_FILE, sha256: 's', byteLength: 1, mediaType: 'application/json', role: 'x' }], base, ['analysis-reading-b.json'])
  throws(() => assertOnlyReplacedFilesChanged(next.map(f => f.path === 'products/economy8.pdf' ? { ...f, sha256: 'b2' } : f), base, ['analysis-reading-b.json']))
  throws(() => assertOnlyReplacedFilesChanged(next, base, []), 'without a fix the analysis PDF stays byte-equal')
})

const review = text => ({ targets: [{ jsonPointer: '/groups/0/blocks/0/content/0/text', before: text, corrections: [] }] })
const finding = (context, edits, reason = '原卷错字，已核对') => ({ detail: { context, edits, reason } })

test('X1 accepts a one-word spelling fix and refuses larger rewrites', () => {
  const okEdit = reviewedTextEdits(review('They recieve letters.'), finding('They recieve letters.', [{ before: 'recieve', after: 'receive' }]))
  equal(okEdit.edits?.[0].category, 'spelling')
  ok(reviewedTextEdits(review('Bo. tan was here.'), finding('Bo. tan was here.', [{ before: 'tan', after: 'cannot' }])).reason)
  ok(reviewedTextEdits(review('They recieve letters.'), finding('They recieve letters.', [{ before: 'recieve', after: 'receive' }], 'typo')).reason, 'needs a Chinese reason')
})

test('X1 matches whole words, never inside another word', () => {
  const result = reviewedTextEdits(review('I saw that a owl.'), finding('I saw that a owl.', [{ before: 'a', after: 'an' }]))
  equal(result.edits?.[0].start, 'I saw that '.length)
})
