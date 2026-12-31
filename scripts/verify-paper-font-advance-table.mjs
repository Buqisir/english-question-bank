#!/usr/bin/env node
// The browser lays out A-D options from a compact advance table: one default
// width plus the characters whose width differs, grouped by width (~8 KB
// instead of the 880 KB full glyph table). This check rebuilds the compact
// table from the full metrics (itself reproduced from the font bytes by
// scripts/generate-paper-font-metrics.py) and proves the two give the same
// advance for every glyph and for unknown characters, that the precomputed
// fontMetricsDigest is the real digest, and that no browser code imports the
// full table or the server-only font closure. `--write` regenerates the file.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { digestJson } from '../shared/paper-canonical/stable.mjs'

const root = path.resolve(import.meta.dirname, '..')
const fullPath = path.join(root, 'shared/papersurface/termes-source-han-metrics-v1.json')
const compactPath = path.join(root, 'shared/papersurface/termes-source-han-advances-v1.json')
const metrics = JSON.parse(readFileSync(fullPath, 'utf8'))

assert.deepEqual(metrics.kerningAdjustmentUnits, {}, 'the compact table assumes no kerning (CSS disables it)')
const defaultAdvanceUnits = metrics.unitsPerEm
const byWidth = new Map()
for (const [character, units] of Object.entries(metrics.glyphAdvanceUnits)) {
  assert.equal([...character].length, 1, `glyph key ${JSON.stringify(character)} is one code point`)
  assert.ok(Number.isFinite(units), `advance of ${JSON.stringify(character)} is a number`)
  if (units === defaultAdvanceUnits) continue
  if (!byWidth.has(units)) byWidth.set(units, [])
  byWidth.get(units).push(character)
}
const compact = {
  artifactId: 'termes-source-han-advances-v1',
  derivedFrom: metrics.artifactId,
  fontMetricsDigest: digestJson(metrics),
  fontFaceId: metrics.fontFaceId,
  unitsPerEm: metrics.unitsPerEm,
  defaultAdvanceUnits,
  advanceUnitsByWidth: Object.fromEntries([...byWidth.keys()].sort((a, b) => a - b)
    .map(units => [String(units), byWidth.get(units).sort().join('')])),
}
const text = `${JSON.stringify(compact, null, 2)}\n`

if (process.argv.includes('--write')) {
  writeFileSync(compactPath, text)
  console.log(`wrote ${path.relative(root, compactPath)} (${Buffer.byteLength(text)} bytes)`)
  process.exit(0)
}

assert.equal(readFileSync(compactPath, 'utf8'), text,
  'termes-source-han-advances-v1.json drifted from the full metrics; run with --write')

// Same advance for every known glyph and for characters outside the table.
const { abcdLayoutRules, abcdGlyphAdvanceUnits } = await import('../shared/paper-canonical/abcdLayout.mjs')
assert.equal(abcdLayoutRules.fontMetricsDigest, digestJson(metrics), 'precomputed fontMetricsDigest is the real digest')
assert.equal(abcdLayoutRules.unknownGlyphAdvanceUnits, metrics.unitsPerEm)
let checked = 0
for (const [character, units] of Object.entries(metrics.glyphAdvanceUnits)) {
  assert.equal(abcdGlyphAdvanceUnits(character), units, `advance of U+${character.codePointAt(0).toString(16)}`)
  checked++
}
for (const character of ['\u{1F600}', '\u{E000}', '\u{10FFFD}']) {
  assert.ok(!Object.hasOwn(metrics.glyphAdvanceUnits, character))
  assert.equal(abcdGlyphAdvanceUnits(character), metrics.unitsPerEm, 'unknown glyphs take one em')
}

// The server-only closure still loads and agrees with the compact table.
const { expectedAbcdRendererFontClosure } = await import('../shared/paper-canonical/abcdFontClosure.mjs')
assert.equal(expectedAbcdRendererFontClosure.fontMetricsDigest, digestJson(metrics))

// Browser code never imports the full table or the server-only closure.
// Any specifier naming the full table or the closure, with or without an
// extension or a Vite query (?raw, ?url).
const FORBIDDEN_IMPORT = /(?:from|import)\s*\(?\s*['"][^'"]*(?:termes-source-han-metrics-v1\.json|abcdFontClosure(?:\.m?js)?)(?:\?[^'"]*)?['"]/
const offenders = []
const walk = directory => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(file); continue }
    if (!/\.(mjs|js|ts|tsx)$/.test(entry.name)) continue
    if (file === fullPath) continue
    const source = readFileSync(file, 'utf8')
    if (FORBIDDEN_IMPORT.test(source)) offenders.push(path.relative(root, file))
  }
}
walk(path.join(root, 'app/src'))
for (const file of readdirSync(path.join(root, 'shared'), { recursive: true })) {
  const full = path.join(root, 'shared', file)
  if (!/\.(mjs|js|ts)$/.test(file) || full.endsWith('abcdFontClosure.mjs') || full.endsWith('abcdFontClosure.d.ts')) continue
  if (FORBIDDEN_IMPORT.test(readFileSync(full, 'utf8'))) offenders.push(`shared/${file}`)
}
assert.deepEqual(offenders, [], 'browser-reachable code must use the compact advance table')

console.log(`PASS paper font advance table: ${checked} glyphs match, ${Buffer.byteLength(text)} bytes, digest precomputed and real`)
