import assert from 'node:assert/strict'
import test from 'node:test'
import { auditReviewFile, classifyReviewFile, longestBase64Run } from './reviewFileRegistry.mjs'

const json = value => new Uint8Array(Buffer.from(JSON.stringify(value)))

test('known production paths are registered with a tier and budget', () => {
  for (const path of ['source/listening-audio.mp3', 'source/question-source-1.pdf', 'source/official-answers-1.pdf',
    'source/renditions/q-pdf-rendition.pdf', 'source/question-source-1/page-0001.png', 'source/question-source-1.image-bundle.json',
    'materialization/listening-audio/playback.mp3', 'materialization/listening-audio/asr-v1.json',
    'materialization/nck1-ocr-source-evidence-v1.json', 'materialization/nck1-source-materialization-v1.json',
    'materialization/media/m-1.png', 'products/largeComplete.pdf', 'products/manifest-v1.json',
    'listening-review-evidence/2026-01-01T00-00-00-000Z-ab12-rule.json', 'listening-review-evidence/vad-window-001.json',
    'config.json', 'universal-source-manifest.json', 'source-references-v1.json', 'analysis-cloze.json']) {
    const spec = classifyReviewFile({ path })
    assert.ok(spec?.tier && spec.maxBytes > 0, path)
  }
  assert.equal(classifyReviewFile({ path: 'package/member.bin', role: 'analyzed_package_content' }).category, 'analyzed_package_member')
  assert.match(auditReviewFile({ path: 'weird/new-thing.bin', byteLength: 1 })[0], /未登记/)
})

test('JSON that embeds a long base64 run is refused, except the registered legacy image bundle', () => {
  const payload = json({ documents: [{ encodedBytes: Buffer.alloc(80 * 1024, 7).toString('base64') }] })
  assert.ok(longestBase64Run(payload) >= 64 * 1024)
  assert.match(auditReviewFile({ path: 'materialization/nck1-ocr-source-evidence-v1.json', byteLength: payload.length }, payload)[0], /base64/)
  assert.deepEqual(auditReviewFile({ path: 'source/q-1.image-bundle.json', byteLength: payload.length }, payload), [])
  const ordinary = json({ regions: Array.from({ length: 5000 }, (_, i) => ({ text: `word${i}`, box: [i, i + 1] })) })
  assert.deepEqual(auditReviewFile({ path: 'materialization/nck1-ocr-source-evidence-v1.json', byteLength: ordinary.length }, ordinary), [])
})

test('listening rule files: current summaries have a small budget, retained old full files stay accepted', () => {
  const path = 'listening-review-evidence/2026-01-01T00-00-00-000Z-ab12-rule.json'
  const big = 40 * 1024 * 1024
  const current = json({ schemaVersion: 'listening-rule-evidence-v2' })
  assert.match(auditReviewFile({ path, byteLength: big }, current)[0], /预算/)
  assert.deepEqual(auditReviewFile({ path, byteLength: big }, json({ groups: [] })), [])
  assert.deepEqual(auditReviewFile({ path, byteLength: 1000 }, current), [])
})
