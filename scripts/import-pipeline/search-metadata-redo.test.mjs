import { match, equal, ok, throws, deepStrictEqual, strictEqual } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { reviewedTextEdits } from './lib-text-repair.mjs'
import { storageAuditIssues, reboundProductManifestBytes } from './review.mjs'
import { productInputDigest } from '../../server/paper-import/frozenProducts.mjs'
import { assertOnlyReplacedFilesChanged, SEARCH_METADATA_FILE, sealedReboundManifestSha } from './search-metadata-redo.mjs'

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
  const rebound = base.map(f => f.path === 'products/manifest-v1.json' ? { ...f, sha256: 'rebound' } : f)
  assertOnlyReplacedFilesChanged(rebound, base, [], 'rebound')
  throws(() => assertOnlyReplacedFilesChanged(rebound, base, []), 'an unexplained manifest change')
  throws(() => assertOnlyReplacedFilesChanged(rebound, base, [], 'other'), 'a manifest that is not the computed rebind')
  throws(() => assertOnlyReplacedFilesChanged(rebound.map(f => f.path === 'products/economy8.pdf' ? { ...f, sha256: 'b2' } : f), base, [], 'rebound'))
})

test('the expected rebind comes from the sealed manifest and only replaces a stale inputDigest', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rebound-'))
  try {
    strictEqual(sealedReboundManifestSha(dir, []), null, 'no manifest')
    mkdirSync(path.join(dir, 'products'))
    writeFileSync(path.join(dir, 'config.json'), '{"a":1}')
    const config = { path: 'config.json', role: 'config', mediaType: 'application/json' }
    const seal = inputDigest => {
      const bytes = `${JSON.stringify({ paperName: 'x', inputDigest, files: [] }, null, 2)}\n`
      writeFileSync(path.join(dir, 'products/manifest-v1.json'), bytes)
      return [config, { path: 'products/manifest-v1.json', role: 'pdf_products_manifest', mediaType: 'application/json', sha256: sha256(Buffer.from(bytes)) }]
    }
    const current = productInputDigest(dir, [config])
    const stale = seal('sha256:old')
    strictEqual(sealedReboundManifestSha(dir, stale), sha256(reboundProductManifestBytes({ paperName: 'x', inputDigest: 'sha256:old', files: [] }, current)))
    writeFileSync(path.join(dir, 'products/manifest-v1.json'), '{"paperName":"y","inputDigest":"sha256:old"}')
    throws(() => sealedReboundManifestSha(dir, stale), 'a sealed manifest edited on disk')
    strictEqual(sealedReboundManifestSha(dir, seal(current)), null, 'already current')
  } finally { rmSync(dir, { recursive: true, force: true }) }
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

test('X1 edits marks in listening options and model essays only when named exactly', () => {
  const at = (jsonPointer, text) => ({ targets: [{ jsonPointer, before: text, corrections: [] }] })
  const hyphen = (jsonPointer, more = {}) => ({ detail: { context: 'in a fast- changing world', reason: '复合词连写',
    edits: [{ before: 'fast- changing', after: 'fast-changing' }], ...(jsonPointer ? { jsonPointer } : {}), ...more } })
  const option = '/listening/questions/3/options/1/text'
  const essay = '/groups/7/writingTask/officialModelAnswer'
  const text = 'We live in a fast- changing world.'
  equal(reviewedTextEdits(at(option, text), hyphen(option)).edits?.[0].category, 'source_mark')
  ok(reviewedTextEdits(at(option, text), hyphen()).reason, 'an option needs its pointer')
  ok(reviewedTextEdits(at(essay, text), hyphen(essay)).reason, 'an essay needs the Owner')
  match(reviewedTextEdits(at(essay, text), hyphen(essay, { ownerRef: 'cmsg_x' })).edits?.[0].reason, /cmsg_x/u)
  for (const [before, after] of [['were', 'we’re'], ['may be', 'maybe'], ['fast-food every day', 'fast-food everyday'], ['a part-time', 'apart-time']]) {
    ok(reviewedTextEdits(at(option, `They ${before} late.`), { detail: { context: `They ${before} late.`, jsonPointer: option, reason: '原卷错字', edits: [{ before, after }] } }).reason, before)
  }
  ok(reviewedTextEdits(at(essay, text), hyphen(essay, { ownerRef: 'cmsg_x', edits: [{ before: 'fast', after: 'fact' }] })).reason, 'marks only')
  for (const pointer of ['/listening/transcript/0/text', '/answers/3/value']) ok(reviewedTextEdits(at(pointer, text), hyphen(pointer)).reason)
})
