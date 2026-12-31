// BUB-375: cut each paper face down to the characters one paper uses.
//
// A paper uses a few hundred characters; the Source Han Serif faces carry
// ~30,000 glyphs each (~11.6 MB). HarfBuzz's hb-subset (the same subsetter
// Chrome, fontTools' successor pipelines, subset-font and glyphhanger rely on)
// cuts a face to a character set in a few milliseconds and keeps every
// glyph's outline, advance and the face's vertical metrics, so line boxes and
// page breaks stay the same as with the full face (BUB-375 measurements).
//
// Two rules keep the subset from changing layout:
// - Superset, never guess low: the character set is every non-ASCII character
//   of the HTML source (text, attributes, CSS strings, numeric references),
//   their case variants, CSS escapes, plus a fixed base of ASCII and the
//   characters CSS or the browser can insert by itself (quotes, hyphen,
//   ellipsis, list bullets). Extra characters cost bytes, not correctness.
// - Verify, then fall back: callers check the rendered DOM against the set
//   (paperTextOutsideSubset) and use the full faces when anything is missing,
//   so a character the collector missed can never fall back to another font.
//
// All layout features are kept (hb-subset's default list drops some), and
// hinting, names and metrics stay as in the source face.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Characters the browser or CSS can produce that need not appear in the
// source: ASCII (counters, page numbers, generated punctuation), NBSP, soft
// hyphen, hyphen, en/em dash, curly quotes (q, quotes), ellipsis
// (text-overflow), bullets and list markers.
const BASE_CODEPOINTS = Object.freeze([
  ...Array.from({ length: 0x7f - 0x20 }, (_, index) => 0x20 + index),
  0xa0, 0xad, 0x2010, 0x2011, 0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d,
  0x2022, 0x2026, 0x25aa, 0x25e6,
])

const NON_ASCII = /[^\x00-\x7f]/gu
const NUMERIC_REFERENCE = /&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));/gi
const CSS_ESCAPE = /\\([0-9a-f]{1,6})/gi
// Embedded fonts and images are long ASCII runs that cannot add a character.
const DATA_URI = /data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=]+/gi

function addWithCase(set, codepoint) {
  if (!Number.isInteger(codepoint) || codepoint < 0 || codepoint > 0x10ffff) return
  if (codepoint >= 0xd800 && codepoint <= 0xdfff) return
  set.add(codepoint)
  const char = String.fromCodePoint(codepoint)
  for (const variant of [char.toUpperCase(), char.toLowerCase()]) {
    for (const part of variant) set.add(part.codePointAt(0))
  }
}

// Every character one HTML document can show, as a superset.
export function paperCodepoints(html) {
  if (typeof html !== 'string') throw new TypeError('paperCodepoints: html must be a string')
  const source = html.replace(DATA_URI, '')
  const set = new Set(BASE_CODEPOINTS)
  for (const [char] of source.matchAll(NON_ASCII)) addWithCase(set, char.codePointAt(0))
  for (const [, hex, decimal] of source.matchAll(NUMERIC_REFERENCE)) {
    addWithCase(set, hex ? Number.parseInt(hex, 16) : Number.parseInt(decimal, 10))
  }
  for (const [, hex] of source.matchAll(CSS_ESCAPE)) addWithCase(set, Number.parseInt(hex, 16))
  return set
}

let harfbuzz
function subsetter() {
  if (!harfbuzz) {
    const wasmPath = fileURLToPath(import.meta.resolve('harfbuzzjs/dist/harfbuzz-subset.wasm'))
    const instance = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasmPath)), {})
    instance.exports._initialize?.()
    harfbuzz = { exports: instance.exports, faces: new Map() }
  }
  return harfbuzz
}

// hb_memory_mode_t HB_MEMORY_MODE_READONLY; hb_subset_sets_t LAYOUT_FEATURE_TAG.
const HB_MEMORY_MODE_READONLY = 1
const HB_SUBSET_SETS_LAYOUT_FEATURE_TAG = 6

// One hb_face per source face, kept for the process: copying an 11.6 MB face
// into wasm memory each time would cost more than the subset itself.
function harfbuzzFace(key, bytes) {
  const { exports: hb, faces } = subsetter()
  let face = faces.get(key)
  if (face === undefined) {
    const pointer = hb.malloc(bytes.length)
    if (!pointer) throw new Error(`hb-subset: out of memory loading ${key}`)
    new Uint8Array(hb.memory.buffer).set(bytes, pointer)
    const blob = hb.hb_blob_create(pointer, bytes.length, HB_MEMORY_MODE_READONLY, 0, 0)
    face = hb.hb_face_create(blob, 0)
    hb.hb_blob_destroy(blob)
    faces.set(key, face)
  }
  return face
}

// Subset one face to `codepoints`. Returns a standalone OpenType font. Any
// failure drops the wasm instance, so a trap or a failed malloc cannot leave a
// broken allocator behind for the next paper; the next call starts fresh.
export function subsetFontFace(key, bytes, codepoints) {
  try {
    return subsetFontFaceWith(key, bytes, codepoints)
  } catch (error) {
    harfbuzz = null
    throw error
  }
}

function subsetFontFaceWith(key, bytes, codepoints) {
  const { exports: hb } = subsetter()
  const face = harfbuzzFace(key, bytes)
  const input = hb.hb_subset_input_create_or_fail()
  if (!input) throw new Error('hb-subset: could not create subset input')
  try {
    const unicodes = hb.hb_subset_input_unicode_set(input)
    for (const codepoint of codepoints) hb.hb_set_add(unicodes, codepoint)
    const features = hb.hb_subset_input_set(input, HB_SUBSET_SETS_LAYOUT_FEATURE_TAG)
    hb.hb_set_clear(features)
    hb.hb_set_invert(features)
    const result = hb.hb_subset_or_fail(face, input)
    if (!result) throw new Error(`hb-subset failed for ${key}`)
    const blob = hb.hb_face_reference_blob(result)
    try {
      const length = hb.hb_blob_get_length(blob)
      const data = hb.hb_blob_get_data(blob, 0)
      if (!length || !data) throw new Error(`hb-subset returned an empty face for ${key}`)
      return Buffer.from(new Uint8Array(hb.memory.buffer, data, length))
    } finally {
      hb.hb_blob_destroy(blob)
      hb.hb_face_destroy(result)
    }
  } finally {
    hb.hb_subset_input_destroy(input)
  }
}

// Recently used subsets by face and character set. A draft re-rendered after
// a reorder has the same characters, so its subsets come from here.
const SUBSET_CACHE_MAX_ENTRIES = 48
const subsetCache = new Map()

function codepointKey(codepoints) {
  return [...codepoints].sort((a, b) => a - b).join(',')
}

// Subset every face in `faces` ({ path, bytes }) to one character set.
// Returns Map(path -> Buffer).
export function subsetPaperFaces(faces, codepoints) {
  const charsKey = codepointKey(codepoints)
  return new Map(faces.map(({ path, bytes }) => {
    const key = `${path}\n${charsKey}`
    let subset = subsetCache.get(key)
    if (subset) subsetCache.delete(key)
    else subset = subsetFontFace(path, bytes, codepoints)
    subsetCache.set(key, subset)
    while (subsetCache.size > SUBSET_CACHE_MAX_ENTRIES) subsetCache.delete(subsetCache.keys().next().value)
    return [path, subset]
  }))
}

// In-page check, run with page.evaluate(paperTextOutsideSubset, [...codepoints]):
// characters in rendered text or generated content that the subset lacks.
// Returns at most 20 of them, as code points; empty when the subset covers
// the page.
export function paperTextOutsideSubset(codepoints) {
  const allowed = new Set(codepoints)
  const missing = new Set()
  const note = text => {
    for (const char of text) {
      const codepoint = char.codePointAt(0)
      // Only ASCII whitespace is exempt: a non-ASCII space (hair space,
      // medium space) has its own advance in the face.
      if (!allowed.has(codepoint) && !/[\t\n\f\r ]/.test(char)) missing.add(codepoint)
    }
  }
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement
    if (parent && /^(script|style|template)$/i.test(parent.tagName)) continue
    note(walker.currentNode.data)
  }
  for (const element of document.querySelectorAll('*')) {
    for (const pseudo of ['::before', '::after', '::marker']) {
      const content = getComputedStyle(element, pseudo).content
      if (!content || content === 'none' || content === 'normal') continue
      for (const [, literal] of content.matchAll(/"((?:[^"\\]|\\.)*)"/g)) note(literal.replace(/\\(.)/g, '$1'))
    }
    for (const attribute of ['placeholder', 'value']) {
      const value = element.getAttribute(attribute)
      if (value) note(value)
    }
  }
  return [...missing].slice(0, 20)
}
