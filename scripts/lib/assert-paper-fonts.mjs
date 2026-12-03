import assert from 'node:assert/strict'
import { collectPaperText } from './collect-paper-text.mjs'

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
      const { weight, italic, leaf, element } = probes[index]
      const matchesFace = name => /bold/i.test(name) === (weight === 700)
        && (!name.startsWith('TeXGyreTermes-') || /italic/i.test(name) === italic)
      if (laneOnly) {
        assert(fonts.some(font => matchesFace(font.postScriptName)), `Wrong paper face for node ${index} (${element}): ${JSON.stringify(fonts)}`)
      }
      for (const font of fonts) {
        assert.ok(font.isCustomFont && /^(TeXGyreTermes-|SourceHanSerifCN-|EQBWebHanSerif-(?:Regular|Bold)-(?:\d+|core|supplement|fallback-\d+)$)/.test(font.postScriptName),
          `Unexpected paper font in ${element}: ${JSON.stringify(font)}`)
        if (laneOnly && leaf) assert(matchesFace(font.postScriptName), `Wrong paper face for node ${index} (${element}): ${font.postScriptName}`)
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
