import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { collectPaperText } from './collect-paper-text.mjs'
const manifest = file => JSON.parse(readFileSync(new URL(`../../app/src/shared-ui/papersurface/${file}`, import.meta.url)))
const termes = manifest('paperTermesFonts.json')
const han = manifest('paperWebFonts.json')
const covers = (ranges, code) => ranges.some(([start, end]) => code >= start && code <= end)
const providerFamily = name => name.startsWith('TeXGyreTermes-') ? 'termes' : 'han'
const characterFamilies = new Map()

export function expectedPaperFamilies(text, weight, italic) {
  const face = termes.find(item => item.weight === String(weight) && item.style === (italic ? 'italic' : 'normal'))
  const fallback = han.find(item => item.weight === String(weight))
  const expected = new Set()
  for (const char of new Set(text.replace(/[\s\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu, ''))) {
    const code = char.codePointAt(0)
    const key = `${weight}:${italic}:${code}`
    if (!characterFamilies.has(key)) {
      characterFamilies.set(key, covers(face.ranges, code) ? 'termes'
        : fallback.shards.some(item => covers(item.ranges, code)) ? 'han' : null)
    }
    const family = characterFamilies.get(key)
    if (family) expected.add(family)
  }
  return expected
}

export function matchesPaperFace(name, weight, italic) {
  return /bold/i.test(name) === (weight === 700)
    && (providerFamily(name) !== 'termes' || /italic/i.test(name) === italic)
}

// Inspect the actual glyph provider, not merely the requested CSS family.
export async function assertPaperFonts(page, selector, { paperLaneOnly = false } = {}) {
  await page.evaluate(() => document.fonts.ready)
  const laneOnly = paperLaneOnly || selector === '.paper-browse-zoom'
  if (laneOnly) {
    await page.locator(selector).evaluateAll(async roots => {
      const animations = new Set()
      for (const root of roots) {
        for (const animation of root.getAnimations({ subtree: true })) animations.add(animation)
        for (let parent = root.parentElement; parent; parent = parent.parentElement) {
          for (const animation of parent.getAnimations()) animations.add(animation)
        }
      }
      await Promise.allSettled([...animations]
        .filter(animation => animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime))
        .map(animation => animation.finished))
    })
  }
  const { probes } = await page.locator(selector).evaluateAll(collectPaperText, { probe: true, paperLaneOnly: laneOnly })
  assert.ok(probes.length > 0, `no paper text in ${selector}`)
  const cdp = await page.context().newCDPSession(page)
  const used = new Set()
  try {
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument')
    for (let index = 0; index < probes.length; index++) {
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-font-probe="${index}"]` })
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
      assert.ok(fonts.some(font => font.glyphCount > 0), `Missing glyph provider for paper text node ${index}`)
      const { text, weight, italic, leaf, hasGeneratedText, element } = probes[index]
      const expected = laneOnly ? expectedPaperFamilies(text, weight, italic) : null
      const matching = name => matchesPaperFace(name, weight, italic)
      if (expected?.size) {
        for (const family of expected) {
          assert(fonts.some(font => font.glyphCount > 0 && providerFamily(font.postScriptName) === family && matching(font.postScriptName)),
            `Wrong paper face for node ${index} (${element}), expected ${family}: ${JSON.stringify(fonts)}`)
        }
      } else if (laneOnly) {
        assert(fonts.some(font => matching(font.postScriptName)), `Wrong paper face for node ${index} (${element}): ${JSON.stringify(fonts)}`)
      }
      let spacingGlyphsLeft = [...text].filter(char => /\s/u.test(char)).length
      for (const font of fonts) {
        assert.ok(font.isCustomFont && /^(TeXGyreTermes-|SourceHanSerifCN-|EQBWebHanSerif-(?:Regular|Bold)-(?:\d+|core|supplement|fallback-\d+)$)/.test(font.postScriptName),
          `Unexpected paper font in ${element}: ${JSON.stringify(font)}`)
        if (laneOnly && leaf) {
          const usesAnotherFamily = expected?.size && !expected.has(providerFamily(font.postScriptName))
          if (usesAnotherFamily && !hasGeneratedText) spacingGlyphsLeft -= font.glyphCount
          assert(matching(font.postScriptName) && spacingGlyphsLeft >= 0,
            `Wrong paper face for node ${index} (${element}): ${JSON.stringify(font)}`)
        }
        used.add(font.postScriptName)
      }
    }
    assert.ok(used.size > 0)
    return { textElements: probes.length, fonts: [...used].sort() }
  } finally {
    await cdp.detach()
    await page.locator('[data-font-probe]').evaluateAll(elements => elements.forEach(element => element.removeAttribute('data-font-probe')))
  }
}
