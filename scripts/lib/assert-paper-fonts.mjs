import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { collectPaperText } from './collect-paper-text.mjs'
const manifest = file => JSON.parse(readFileSync(new URL(`../../app/src/shared-ui/papersurface/${file}`, import.meta.url)))
const termes = manifest('paperTermesFonts.json')
const han = manifest('paperWebFonts.json')
// BUB-372: Termes superscript/subscript supplement faces (family 'termes').
const subSup = manifest('paperTermesSubSupFonts.json')
const covers = (ranges, code) => ranges.some(([start, end]) => code >= start && code <= end)
const providerFamily = name => /^(TeXGyreTermes|EQBTermesSubSup)-/.test(name) ? 'termes' : 'han'
const characterFamilies = new Map()

export function expectedPaperFamilies(text, weight, italic) {
  const face = termes.find(item => item.weight === String(weight) && item.style === (italic ? 'italic' : 'normal'))
  const fallback = han.find(item => item.weight === String(weight))
  const supplement = subSup.find(item => item.weight === String(weight) && item.style === (italic ? 'italic' : 'normal'))
  const expected = new Set()
  for (const char of new Set(text.replace(/[\s\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu, ''))) {
    const code = char.codePointAt(0)
    const key = `${weight}:${italic}:${code}`
    if (!characterFamilies.has(key)) {
      characterFamilies.set(key, covers(face.ranges, code) || covers(supplement.ranges, code) ? 'termes'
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

const paperFont = /^(TeXGyreTermes-|EQBTermesSubSup-(?:Regular|Bold|Italic|BoldItalic)$|SourceHanSerifCN-|EQBWebHanSerif-(?:Regular|Bold)-(?:\d+|core|supplement|fallback-\d+)$)/
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function textRuns(text, weight, italic) {
  const runs = []
  for (const { segment } of segmenter.segment(text)) {
    const [family] = expectedPaperFamilies(segment, weight, italic)
    const spacing = /^\s+$/u.test(segment)
    const previous = runs.at(-1)
    if (previous && previous.family === family && previous.spacing === spacing) previous.text += segment
    else runs.push({ text: segment, family, spacing })
  }
  return runs
}

function assertProvider(fonts, { family, weight, italic, label }, used) {
  const active = fonts.filter(font => font.glyphCount > 0)
  assert(active.length, `Missing glyph provider for ${label}`)
  for (const font of active) {
    assert(font.isCustomFont && paperFont.test(font.postScriptName), `Unexpected paper font in ${label}: ${JSON.stringify(font)}`)
    assert((!family || providerFamily(font.postScriptName) === family) && matchesPaperFace(font.postScriptName, weight, italic),
      `Wrong paper face for ${label}, expected ${family ?? 'Paper'}: ${JSON.stringify(font)}`)
    used.add(font.postScriptName)
  }
}

// Isolate directly painted runs from descendants, whitespace and generated
// numbering. The probes inherit the measured CSS choices, including a wrong
// requested font, and never register a face or install a preferred family.
async function mountRuns(page, probes) {
  const groups = probes.flatMap(({ texts, spaces, weight, italic, element }, index) => {
    const label = `node ${index} (${element})`
    const content = texts.flatMap(text => textRuns(text, weight, italic)
      .filter(run => !run.spacing && !/^[\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]+$/u.test(run.text))
      .map(({ family, text }) => ({ index, weight, italic, family, text, label })))
    const whitespace = spaces.map(text => ({
      index, weight, italic, text, spacing: true,
      label: `painted space U+${text.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} in ${label}`,
    }))
    return [...content, ...whitespace]
  })
  await page.evaluate(async groups => {
    const stage = document.createElement('div')
    stage.dataset.paperFontProbeStage = ''
    stage.setAttribute('aria-hidden', 'true')
    stage.style.cssText = 'position:fixed;left:-10000px;top:0;width:max-content;pointer-events:none;'
    const fontProperties = [
      'font-family', 'font-style', 'font-weight', 'font-stretch', 'font-size', 'font-variant',
      'font-kerning', 'font-feature-settings', 'font-variation-settings', 'font-optical-sizing',
      'font-synthesis', 'letter-spacing', 'word-spacing', 'direction', 'unicode-bidi', 'text-transform',
    ]
    const originals = new Map([...document.querySelectorAll('[data-font-probe]')]
      .map(element => [Number(element.dataset.fontProbe), element]))
    groups.forEach(({ index, text, spacing }, probeIndex) => {
      const original = originals.get(index)
      const computed = getComputedStyle(original)
      const host = document.createElement('div')
      host.dataset.paperFontRun = probeIndex
      host.lang = original.closest('[lang]')?.lang || document.documentElement.lang
      for (const key of fontProperties) host.style.setProperty(key, computed.getPropertyValue(key))
      // Layout was checked on the source text. Preserve only those spaces in
      // the isolated provider check, otherwise an empty probe collapses them.
      if (spacing) host.style.whiteSpace = 'pre'
      host.textContent = text
      stage.append(host)
    })
    document.body.append(stage)
    stage.getBoundingClientRect()
    await document.fonts.ready
  }, groups)
  return groups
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
    const groups = laneOnly ? await mountRuns(page, probes) : []
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument')
    if (laneOnly) {
      const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-paper-font-run]' })
      assert.equal(nodeIds.length, groups.length)
      for (let index = 0; index < groups.length; index += 24) {
        await Promise.all(nodeIds.slice(index, index + 24).map(async (nodeId, offset) => {
          const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
          assertProvider(fonts, groups[index + offset], used)
        }))
      }
      const { nodeIds: sourceNodes } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-font-probe]' })
      for (let index = 0; index < probes.length; index++) {
        if (!probes[index].pseudos.length) continue
        const { node } = await cdp.send('DOM.describeNode', { nodeId: sourceNodes[index] })
        for (const generated of probes[index].pseudos) {
          const pseudo = node.pseudoElements?.find(element => element.pseudoType === generated.pseudo.slice(2))
          assert(pseudo, `Missing generated Paper glyph node ${index} (${generated.pseudo})`)
          const { nodeIds: [nodeId] } = await cdp.send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: [pseudo.backendNodeId] })
          const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
          // Counters in Paper's numbered notices produce the same Latin digits
          // as their printed marker, independent of the adjacent body text.
          const text = generated.content.replace(/counters?\([^)]*\)|^normal$/g, '1')
          const [family] = expectedPaperFamilies(text, generated.weight, generated.italic)
          assertProvider(fonts, { ...generated, family, label: `node ${index} ${generated.pseudo}` }, used)
        }
      }
    } else {
      const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-font-probe]' })
      for (const [index, nodeId] of nodeIds.entries()) {
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
        assert(fonts.some(font => font.glyphCount > 0), `Missing glyph provider for paper text node ${index}`)
        for (const font of fonts) {
          assert(font.isCustomFont && paperFont.test(font.postScriptName),
            `Unexpected paper font in ${probes[index].element}: ${JSON.stringify(font)}`)
          used.add(font.postScriptName)
        }
      }
    }
    assert.ok(used.size > 0)
    return { textElements: probes.length, fonts: [...used].sort() }
  } finally {
    await cdp.detach()
    await page.locator('[data-paper-font-probe-stage], [data-font-probe]').evaluateAll(elements => {
      for (const element of elements) {
        if ('paperFontProbeStage' in element.dataset) element.remove()
        else element.removeAttribute('data-font-probe')
      }
    })
  }
}
