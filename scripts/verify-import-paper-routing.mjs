#!/usr/bin/env node

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')

function plan(...files) {
  const result = spawnSync(process.execPath, [
    'scripts/verify-ci.mjs',
    '--plan-json',
    ...files.flatMap((file) => ['--changed-file', file]),
  ], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  return JSON.parse(result.stdout)
}

const materialization = plan(
  'scripts/import-pipeline/papers/paper-synthetic/materialization/nck1-source-materialization-v1.json',
)
assert.equal(materialization.risk, 'single-paper-import')
assert.equal(materialization.pack, 'import-paper')
const ownershipGuard = 'scripts/verify-paper-group-ownership.mjs'
assert.equal(materialization.scripts.filter(script => script === ownershipGuard).length, 1,
  'import pack runs the ownership layer exactly once')
// 查没定义的名字的检查管的是所有脚本，不算导题自己的一层，和 ownership 一样单独数（BUB-711）。
const undefinedNames = 'scripts/verify-undefined-names.mjs'
assert.equal(materialization.scripts.filter(script => script === undefinedNames).length, 1,
  'import pack runs the undefined-name check exactly once')
// CI registers some long checks as parts (verify-ci.mjs splitChecks); count each
// parent check once so the bounds keep measuring independent failure layers.
const { splitChecks } = JSON.parse(spawnSync(process.execPath, ['scripts/verify-ci.mjs', '--list-json'], {
  cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
}).stdout)
const parentOf = script => Object.keys(splitChecks).find(parent => splitChecks[parent].includes(script)) ?? script
const materializationChecks = [...new Set(materialization.scripts.map(parentOf))]
const importFailureLayers = materializationChecks.filter(script => script !== ownershipGuard && script !== undefinedNames)
assert(importFailureLayers.length >= 10, 'import pack keeps independent failure layers')
assert(importFailureLayers.length <= 32, 'import pack includes signal audio, Review target, summary, search metadata and public consumer failure layers')
for (const required of [
  'scripts/verify-listening-signal.mjs',
  'scripts/verify-paragraph-summaries-v1.mjs',
  'scripts/verify-public-search-metadata-v1.mjs',
  'scripts/verify-public-paper-review-consumer.mjs',
  'scripts/verify-import-pagination-qa.mjs',
  'scripts/verify-import-pagination-ui.mjs',
  'scripts/verify-nck1-docx-materialization-producer.mjs',
  'scripts/verify-nck1-pdf-materialization-producer.mjs',
  'scripts/verify-nck1-answer-source-shapes.mjs',
  'scripts/verify-nck1-ocr-source-evidence.mjs',
  'scripts/verify-universal-nck1-image-source-bundle.mjs',
  'scripts/verify-universal-nck1-source-only-intake.mjs',
  'scripts/verify-universal-nck1-source-only-boundaries.mjs',
  'scripts/verify-import-review-ocr-confirmation.mjs',
  'scripts/verify-import-review-target.mjs',
  'scripts/verify-import-review-media-derivation.mjs',
  'scripts/verify-nck1-source-materialization.mjs',
  'scripts/verify-nck1-pdf-crop-recipe-replay.mjs',
  'scripts/verify-paper-canonical-import-admission.mjs',
  'scripts/verify-paper-canonical-import-recovery.mjs',
  'scripts/verify-paper-canonical-listening-first-section-playback-slot-gating.mjs',
  'scripts/verify-universal-nck1-publish.mjs',
  'scripts/verify-paper-canonical-detail-screen-consumption.mjs',
  'scripts/verify-print-renderer.mjs',
  'scripts/verify-figure-render.mjs',
]) {
  assert(materializationChecks.includes(required), `${required} remains an independent import failure layer`)
}

const raster = plan('server/paper-canonical/pdfRegionRaster.mjs')
assert.equal(raster.pack, 'paper')
assert(raster.scripts.includes('scripts/verify-nck1-pdf-crop-recipe-replay.mjs'),
  'shared raster changes execute the crop replay regression in the Paper pack')

for (const signalFile of [
  'scripts/import-pipeline/segment-listening.py',
  'scripts/import-pipeline/listening-audio.mjs',
]) {
  assert(plan(signalFile).scripts.includes('scripts/verify-listening-signal.mjs'),
    `${signalFile} must exercise real signal staging even when changed alone`)
}

for (const sharedFile of [
  'scripts/import-pipeline/universal-nck1.mjs',
  'scripts/import-pipeline/nck1-source-only.mjs',
  'server/paper-import/nck1DocxMaterializationProducer.mjs',
  'server/paper-import/nck1PdfMaterializationProducer.mjs',
  'server/paper-import/nck1PdfTextSourceAdapter.mjs',
  'server/paper-import/nck1OcrMaterializationProducer.mjs',
  'server/paper-import/nck1OcrSourceEvidence.mjs',
  'server/paper-import/nck1ImageSourceBundle.mjs',
  '.github/workflows/example.yml',
]) {
  assert.equal(plan(sharedFile).pack, 'all', `${sharedFile} fails closed to all`)
}

assert.equal(plan(
  'scripts/import-pipeline/papers/paper-synthetic/materialization/nck1-source-materialization-v1.json',
  'server/print-renderer.mjs',
).pack, 'all', 'mixed single-paper and shared changes fail closed to all')

for (const rendererFile of [
  'app/src/shared-ui/papersurface/PaperFontGate.tsx',
  'shared/papersurface/paperLayout.css',
  'server/print-renderer.mjs',
]) {
  assert.equal(plan('server/paper-import/publisher.mjs', rendererFile).pack, 'all',
    'combined import engine and renderer changes require all, not the historical C7 path allowlist')
}

console.log('verify-import-paper-routing: PASS')
