import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPaperGlyphs, paperFontsCover } from './paperGlyphs.mjs'

test('BUB-372: English, Chinese, punctuation and the new superscripts/subscripts are covered', () => {
  assert.deepEqual(checkPaperGlyphs('CO₂ emissions rose 10⁴ times; H₂O, m², x⁻¹. 阅读下列短文，选出最佳选项。“Yes” – 9:30 £5'), [])
  for (const char of ['₂', '⁴', '²', 'é', '—', '…', '\u00a0', '\u200b', '\ufe0f']) assert.ok(paperFontsCover(char), char)
})

test('a character no paper face has fails once, at its first occurrence', () => {
  const findings = checkPaperGlyphs('Namaste नमस्ते, and again न.')
  assert.deepEqual(findings.map((f) => [f.ruleId, f.level, f.codepoint]),
    [['F1.glyph-not-in-paper-fonts', 'fail', 'U+0928'], ['F1.glyph-not-in-paper-fonts', 'fail', 'U+092E'],
      ['F1.glyph-not-in-paper-fonts', 'fail', 'U+0938'], ['F1.glyph-not-in-paper-fonts', 'fail', 'U+094D'],
      ['F1.glyph-not-in-paper-fonts', 'fail', 'U+0924'], ['F1.glyph-not-in-paper-fonts', 'fail', 'U+0947']])
  assert.equal(findings[0].index, 8)
  assert.match(findings[0].message, /试卷字体里没有「न」/)
})

test('astral characters report their full code point and UTF-16 offset', () => {
  const [finding] = checkPaperGlyphs('ab\u{1F600}c')
  assert.deepEqual([finding.codepoint, finding.index, finding.length], ['U+1F600', 2, 2])
})
