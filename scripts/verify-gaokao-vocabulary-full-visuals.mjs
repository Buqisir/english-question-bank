#!/usr/bin/env node

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const rootDir = path.resolve(import.meta.dirname, '..')
const readJson = (relativePath) => JSON.parse(readFileSync(path.join(rootDir, relativePath), 'utf8'))
const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const learning = readJson('server/vocabulary-data/gaokao-frequency-learning-reviewed-v1.json').entries
const manifestPayload = readJson('data/vocabulary/gaokao-frequency-visual-manifest-v1.json')
const bindingsPayload = readJson('data/vocabulary/gaokao-frequency-visual-bindings-v1.json')
const manifest = manifestPayload.entries
const bindings = bindingsPayload.entries
const originalSvgChecks = []

function extractInlineChildSvgs(svg) {
  const tags = /<\/?svg\b[^>]*>/gu
  const children = []
  let depth = 0
  let start = -1
  let match
  while ((match = tags.exec(svg)) != null) {
    if (match[0][1] === '/') {
      if (depth === 2 && start >= 0) children.push(Buffer.from(svg.slice(start, tags.lastIndex)))
      depth -= 1
    } else {
      depth += 1
      if (depth === 2) start = match.index
    }
  }
  return children
}

assert.equal(learning.length, 3_000, 'reviewed learning data must contain 3000 entries')
assert.equal(manifest.length, 3_000, 'visual manifest must contain 3000 entries')
assert.equal(bindings.length, 3_000, 'visual bindings must contain 3000 entries')
assert.equal(manifestPayload.status, 'subagent_visual_qa_pass', 'visual manifest is not fully approved')
assert.equal(bindingsPayload.status, 'subagent_visual_qa_pass', 'visual bindings are not fully approved')
assert.equal(manifestPayload.summary.visualGap, 0, 'visual manifest still has gaps')
assert.equal(bindingsPayload.summary.visualGap, 0, 'visual bindings still have gaps')

for (const [label, entries, key] of [
  ['manifest', manifest, 'entryId'],
  ['manifest', manifest, 'visualKey'],
  ['manifest', manifest, 'path'],
  ['binding', bindings, 'entryId'],
  ['binding', bindings, 'bindingId'],
]) assert.equal(new Set(entries.map((entry) => entry[key])).size, 3_000, `${label} ${key} must be unique`)

const learningById = new Map(learning.map((entry) => [entry.entryId, entry]))
const manifestById = new Map(manifest.map((entry) => [entry.entryId, entry]))
for (const binding of bindings) {
  const content = learningById.get(binding.entryId)
  const asset = manifestById.get(binding.entryId)
  assert.ok(content && asset, `missing visual data for ${binding.entryId}`)
  assert.equal(binding.headword, content.headword, `binding headword drift for ${binding.entryId}`)
  assert.equal(asset.headword, content.headword, `manifest headword drift for ${binding.entryId}`)
  assert.equal(asset.visualKey, binding.entryId, `visual key drift for ${binding.entryId}`)
  const projectOriginal = binding.asset.version === 'eqb-original-svg-v1'
  const ownerApprovedOriginal = projectOriginal && binding.qa?.status === 'owner_approved'
  const publicPathPattern = projectOriginal
    ? /^\/vocabulary-assets\/gaokao-frequency-v1\/visuals\/eqb-original-svg-v1\/[A-Za-z0-9._-]+\.svg$/u
    : /^\/vocabulary-assets\/gaokao-frequency-v1\/visuals\/koboyo-full-v1\/[A-Za-z0-9._-]+\.svg$/u
  assert.match(asset.path, publicPathPattern, `unsafe visual path for ${binding.entryId}`)
  assert.match(asset.alt, /[\u3400-\u9fff]/u, `visual alt must be Chinese for ${binding.entryId}`)
  assert.ok(
    ownerApprovedOriginal || binding.qa?.status === 'subagent_visual_qa_pass',
    `visual QA missing for ${binding.entryId}`,
  )
  assert.equal(binding.qa?.verdict, 'pass', `visual verdict changed for ${binding.entryId}`)
  assert.equal(binding.asset.version, asset.version, `asset version drift for ${binding.entryId}`)
  assert.equal(binding.asset.path, asset.path, `asset path drift for ${binding.entryId}`)
  assert.equal(binding.asset.sha256, asset.sha256, `asset hash drift for ${binding.entryId}`)
  assert.equal(binding.asset.alt, asset.alt, `asset alt drift for ${binding.entryId}`)

  const filePath = path.join(rootDir, 'app/public', asset.path.slice(1))
  const bytes = readFileSync(filePath)
  assert.equal(sha256(bytes), asset.sha256, `visual hash mismatch for ${binding.entryId}`)
  const svg = bytes.toString('utf8')
  assert.match(svg, /^<svg\b/u, `visual is not SVG for ${binding.entryId}`)
  assert.match(svg, /\bviewBox="-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+"/u, `visual has no numeric viewBox for ${binding.entryId}`)
  assert.doesNotMatch(svg, /<(?:script|foreignObject)\b/iu, `visual contains executable content for ${binding.entryId}`)
  assert.doesNotMatch(svg, /\b(?:href|src)\s*=\s*["'](?:https?:|\/\/)/iu, `visual contains external resources for ${binding.entryId}`)

  if (projectOriginal) {
    const receipt = binding.asset.sourceReceipt
    const svgName = `${binding.entryId}.svg`
    assert.equal(path.basename(asset.path), svgName, `original SVG identity drift for ${binding.entryId}`)
    assert.equal(binding.asset.provenanceType, 'eqb-original-illustration', `invalid original source for ${binding.entryId}`)
    const batch = receipt?.batch
    const paperExport = !ownerApprovedOriginal && receipt?.type === 'paper-svg-export'
    assert.ok((Number.isInteger(batch) && batch > 0 || paperExport && batch === 'pilot')
      && receipt.provider && receipt.reference, `incomplete source receipt for ${binding.entryId}`)
    const batchFolder = `output/vocabulary-art-review/${batch === 'pilot' ? batch : `batch-${String(batch).padStart(2, '0')}`}`
    assert.equal(receipt.candidatePath, `${batchFolder}/${binding.headword}.svg`, `original candidate path drift for ${binding.entryId}`)
    assert.match(receipt.receiptSha256, /^[a-f0-9]{64}$/u, `missing receipt hash for ${binding.entryId}`)
    if (ownerApprovedOriginal || receipt.type === 'source-png') {
      assert.ok(receipt.thread, `missing source thread for ${binding.entryId}`)
      assert.equal(receipt.receiptPath, `${batchFolder}/receipts/${binding.headword}.json`, `original receipt path drift for ${binding.entryId}`)
      assert.match(receipt.sourcePngSha256, /^[a-f0-9]{64}$/u, `missing source PNG hash for ${binding.entryId}`)
    } else if (paperExport) {
      assert.ok([1, 2, 'pilot'].includes(batch), `unexpected legacy Paper export for ${binding.entryId}`)
      assert.equal(receipt.provider, 'Paper', `unexpected export provenance for ${binding.entryId}`)
      assert.match(receipt.reference, /^[A-Z0-9]+-0$/u, `missing Paper export node for ${binding.entryId}`)
      assert.equal(receipt.receiptPath, batch === 1 ? `${batchFolder}/review.html` : receipt.batchReviewPath, `Paper export evidence path drift for ${binding.entryId}`)
    } else {
      assert.equal(receipt.type, 'paper-node', `unsupported original receipt for ${binding.entryId}`)
      assert.ok([
        `${batchFolder}/nodes/${binding.headword}.json`,
        `${batchFolder}/nodes.json`,
      ].includes(receipt.receiptPath), `Paper node receipt path drift for ${binding.entryId}`)
    }
    assert.equal(receipt.localSha256, asset.sha256, `original receipt hash drift for ${binding.entryId}`)
    assert.ok(receipt.editablePathCount > 0, `original SVG has no editable paths for ${binding.entryId}`)
    assert.equal(svg.match(/<path\b/gu)?.length, receipt.editablePathCount, `original editable path count drift for ${binding.entryId}`)
    originalSvgChecks.push([filePath, paperExport ? receipt.reference : null])
    if (ownerApprovedOriginal) {
      assert.match(binding.qa.reviewedAt, /^\d{4}-\d{2}-\d{2}$/u, `missing original review date for ${binding.entryId}`)
      assert.deepEqual(binding.qa.formats, ['enlarged', '30mm', '27mm'], `incomplete three-size QA for ${binding.entryId}`)
    } else {
      assert.equal(binding.qa.reviewer, 'vocabulary-art-review', `missing original visual reviewer for ${binding.entryId}`)
      assert.ok([`${batchFolder}/review.tsv`, 'output/vocabulary-art-review/visual-recheck-01.tsv'].includes(receipt.batchReviewPath), `missing batch review for ${binding.entryId}`)
      assert.match(receipt.batchReviewSha256, /^[a-f0-9]{64}$/u, `missing batch review hash for ${binding.entryId}`)
    }
    assert.equal(binding.qa.evidence, 'output/vocabulary-art-review/review-ledger.tsv', `missing original review evidence for ${binding.entryId}`)
  } else if (binding.asset.version === 'koboyo-composed-originals-v1') {
    assert.ok([2, 3].includes(binding.asset.componentReceipts?.length), `composition receipt count changed for ${binding.entryId}`)
    const embeddedImages = [...svg.matchAll(/<image\b[^>]*>/gu)].flatMap((match) => {
      const encoded = match[0].match(/\bhref="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)"/u)?.[1]
      if (!encoded) return []
      return [Buffer.from(encoded, 'base64')]
    })
    const embeddedComponents = [...embeddedImages, ...extractInlineChildSvgs(svg)]
    assert.ok(embeddedComponents.length >= binding.asset.componentReceipts.length, `embedded component count changed for ${binding.entryId}`)
    assert.deepEqual(embeddedComponents.map((component) => sha256(component)), binding.asset.embeddedComponentSha256s, `embedded component bytes changed for ${binding.entryId}`)
    for (const component of embeddedComponents) {
      const embeddedSvg = component.toString('utf8')
      assert.match(embeddedSvg, /^<svg\b/u, `embedded component is not SVG for ${binding.entryId}`)
      assert.doesNotMatch(embeddedSvg, /<(?:script|foreignObject)\b/iu, `embedded component contains executable content for ${binding.entryId}`)
      assert.doesNotMatch(embeddedSvg, /\b(?:href|src)\s*=\s*["'](?:https?:|\/\/)/iu, `embedded component contains external resources for ${binding.entryId}`)
    }
    for (const receipt of binding.asset.componentReceipts) {
      assert.match(receipt.officialSvgUrl, new RegExp(`^https://koboyo\\.com/icons/svg/${receipt.slug}\\.svg$`, 'u'), `invalid component receipt for ${binding.entryId}`)
      assert.match(receipt.sha256, /^[a-f0-9]{64}$/u, `invalid component hash for ${binding.entryId}`)
    }
  } else {
    assert.ok(['koboyo-original-v1', 'koboyo-original-full-v1'].includes(binding.asset.version), `unsupported visual version for ${binding.entryId}`)
    assert.doesNotMatch(svg, /\b(?:href|src)\s*=\s*["']data:/iu, `original visual contains embedded data for ${binding.entryId}`)
    assert.equal(binding.asset.officialSvgUrl, `https://koboyo.com/icons/svg/${asset.slug}.svg`, `official SVG URL mismatch for ${binding.entryId}`)
  }

  if (binding.visualMode === 'direct-sense') {
    assert.equal(binding.visualSentenceId, null, `direct visual has sentence ID for ${binding.entryId}`)
    assert.equal(binding.visualSentenceTextSha256, null, `direct visual has sentence hash for ${binding.entryId}`)
    assert.deepEqual(asset.binding, { mode: 'direct-sense', displayContract: 'image_may_appear_with_headword_only' }, `direct display contract changed for ${binding.entryId}`)
    assert.ok(content.teachingSenses.includes(binding.teachingSense), `direct teaching sense drift for ${binding.entryId}`)
  } else {
    assert.equal(binding.visualMode, 'sentence-scene', `unsupported visual mode for ${binding.entryId}`)
    const candidateId = binding.visualSentenceId?.match(/^candidate-([abc])$/u)?.[1]
    const sentence = content.examples.find((example) => example.candidateId === candidateId)
    assert.ok(sentence, `sentence binding cannot resolve for ${binding.entryId}`)
    assert.equal(binding.visualSentenceTextSha256, sha256(sentence.english), `sentence hash mismatch for ${binding.entryId}`)
    assert.equal(binding.teachingSense, sentence.teachingSense, `sentence teaching sense drift for ${binding.entryId}`)
    assert.deepEqual(asset.binding, {
      mode: 'sentence-scene',
      sentenceId: binding.visualSentenceId,
      sentenceTextSha256: binding.visualSentenceTextSha256,
      displayContract: 'image_and_exact_sentence_with_target_highlight',
    }, `sentence display contract changed for ${binding.entryId}`)
  }
}

if (originalSvgChecks.length) {
  const parsed = spawnSync('python3', [path.join(rootDir, 'scripts/vocabulary/verify-gaokao-original-svg.py')], {
    input: JSON.stringify(originalSvgChecks),
    encoding: 'utf8',
  })
  assert.equal(parsed.status, 0, parsed.error?.message ?? parsed.stderr)
}

assert.deepEqual(manifestPayload.summary, bindingsPayload.summary, 'visual summaries diverged')
assert.equal(bindings.filter((entry) => entry.visualMode === 'direct-sense').length, bindingsPayload.summary.directSense, 'direct count drift')
assert.equal(bindings.filter((entry) => entry.visualMode === 'sentence-scene').length, bindingsPayload.summary.sentenceScene, 'sentence count drift')
assert.equal(bindings.filter((entry) => entry.asset.version === 'koboyo-composed-originals-v1').length, bindingsPayload.summary.composedOriginals, 'composition count drift')
assert.equal(bindings.filter((entry) => entry.asset.version === 'eqb-original-svg-v1').length, bindingsPayload.summary.projectOriginals, 'project original count drift')
console.log(`PASS gaokao full visuals: ${bindings.length} approved bindings; ${bindingsPayload.summary.directSense} direct, ${bindingsPayload.summary.sentenceScene} sentence-scene, ${bindingsPayload.summary.composedOriginals} manual compositions, ${bindingsPayload.summary.projectOriginals} project originals`)
