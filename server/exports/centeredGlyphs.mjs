// Boxes with one letter centred inside (答题卡 fill-in boxes 「A」「B」…), drawn
// as one inline SVG each: the frame and the letter's outline share one
// coordinate system, so the letter's ink sits at the frame's exact centre.
//
// Why not HTML text in a bordered box (what the sheet used before):
// Chromium snaps each border to whole CSS pixels when it prints, so a 4 mm box
// came out 3.97 mm or 4.23 mm wide depending on where it started, while the
// letter kept its fractional position: up to 0.13 mm off. The line box also
// centred the font's ascent/descent, not the capital, so every letter sat
// about 0.15 mm high, and a fixed padding nudge only matched one font build.
// Here the letter is a path from the font's own outline, centred on its ink
// box (HarfBuzz glyph extents), so neither snapping nor font metrics move it.

import { readFileSync } from 'node:fs'
import * as hb from 'harfbuzzjs'
import { paperFontFaces } from '../../shared/papersurface/paperFonts.mjs'

const PT_TO_MM = 25.4 / 72
const attr = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
const round = value => Math.round(value * 1000) / 1000

// Regular faces in fallback order: Termes for Latin, Source Han Serif (large,
// read only when Termes lacks a character) for the rest.
const FACES = paperFontFaces.filter(face => face.style === 'normal' && face.weight === '400')
const fonts = new Map()
function fontAt(index) {
  if (!fonts.has(index)) {
    const bytes = readFileSync(new URL(`../../app/public/fonts/paper/${FACES[index].path}`, import.meta.url))
    const face = new hb.Face(new hb.Blob(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)))
    fonts.set(index, { font: new hb.Font(face), upem: face.upem })
  }
  return fonts.get(index)
}

const glyphs = new Map()
// The outline (font units, y up) and ink box of one character's glyph.
export function glyphOutline(character) {
  if (!glyphs.has(character)) {
    let found = null
    for (let index = 0; index < FACES.length && !found; index += 1) {
      const { font, upem } = fontAt(index)
      const buffer = new hb.Buffer()
      buffer.addText(character)
      buffer.guessSegmentProperties()
      hb.shape(font, buffer)
      const infos = buffer.getGlyphInfos()
      if (infos.length !== 1 || infos[0].codepoint === 0) continue
      const extents = font.glyphExtents(infos[0].codepoint)
      if (!extents || !extents.width) continue
      found = {
        path: font.glyphToPath(infos[0].codepoint), upem,
        // Ink box centre, font units, y up.
        centerX: extents.xBearing + extents.width / 2,
        centerY: extents.yBearing + extents.height / 2,
        inkWidth: extents.width, inkHeight: -extents.height,
      }
    }
    if (!found) throw new Error(`No paper font has a glyph for ${JSON.stringify(character)}`)
    glyphs.set(character, found)
  }
  return glyphs.get(character)
}

// Printed width of one line of text in mm, set in the same faces.
const advances = new Map()
export function textWidthMm(value, fontSizePt) {
  let ems = 0
  for (const character of value) {
    if (!advances.has(character)) {
      let advance = null
      for (let index = 0; index < FACES.length && advance === null; index += 1) {
        const { font, upem } = fontAt(index)
        const buffer = new hb.Buffer()
        buffer.addText(character)
        buffer.guessSegmentProperties()
        hb.shape(font, buffer)
        const infos = buffer.getGlyphInfos()
        if (infos.length === 1 && infos[0].codepoint !== 0) advance = buffer.getGlyphPositions()[0].xAdvance / upem
      }
      advances.set(character, advance ?? 1)
    }
    ems += advances.get(character)
  }
  return ems * fontSizePt * PT_TO_MM
}

// One framed box, outer size width × height mm, with `label` (one character,
// or empty) centred on its ink. A glyph taller or wider than the inside of the
// frame less `pad` (√ in the 填涂样例) is scaled down to fit. Colours come from
// the page's CSS: .glyph-box-frame (fill, stroke) and .glyph-box-letter (fill).
export function glyphBoxSvg({ label = '', width, height, stroke, fontSizePt, pad = 0.3, className = 'glyph-box', filled = false }) {
  const inset = stroke / 2
  const frame = `<rect class="glyph-box-frame" x="${round(inset)}" y="${round(inset)}" width="${round(width - stroke)}" height="${round(height - stroke)}" stroke-width="${round(stroke)}"/>`
  let letter = ''
  if (label) {
    const glyph = glyphOutline(label)
    const room = side => side - 2 * stroke - 2 * pad
    const scale = Math.min(fontSizePt * PT_TO_MM / glyph.upem, room(height) / glyph.inkHeight, room(width) / glyph.inkWidth)
    const x = width / 2 - glyph.centerX * scale
    const y = height / 2 + glyph.centerY * scale
    letter = `<path class="glyph-box-letter" transform="translate(${round(x)} ${round(y)}) scale(${round(scale * 1e6) / 1e6} ${-round(scale * 1e6) / 1e6})" d="${glyph.path}"/>`
  }
  return `<svg class="${className}${filled ? ' filled' : ''}" data-label="${attr(label)}" role="img" aria-label="${attr(label)}" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">${frame}${letter}</svg>`
}
