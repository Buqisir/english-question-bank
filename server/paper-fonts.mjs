import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { paperFontFaces } from '../shared/papersurface/paperFonts.mjs'
import { paperCodepoints, paperTextOutsideSubset, subsetPaperFaces } from './paperFontSubset.mjs'
import { logError } from './observability.mjs'

// Headless Chromium fetches the paper faces from this fixed origin. Nothing
// resolves it: paper-font routes answer every request to it from the verified
// bytes below, and a path outside the paper faces gets a 404.
export const PAPER_FONT_RENDER_ORIGIN = 'https://paper-fonts.eqb.invalid'
const FONT_PATH_PREFIX = '/fonts/paper/'

const fontBytes = new Map()
// Read a face once and check its sha256 before any consumer can use it.
function paperFaceBytes({ path, sha256 }) {
  let bytes = fontBytes.get(path)
  if (!bytes) {
    bytes = readFileSync(new URL(`../app/public/fonts/paper/${path}`, import.meta.url))
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new Error(`Paper font integrity mismatch: ${path}`)
    }
    fontBytes.set(path, bytes)
  }
  return bytes
}
function paperFontBytes() {
  for (const face of paperFontFaces) paperFaceBytes(face)
  return fontBytes
}

// One face cut to a few characters, for a page that needs only those.
export function paperFaceSubset(face, codepoints) {
  return subsetPaperFaces([{ path: face.path, bytes: paperFaceBytes(face) }], codepoints).get(face.path)
}

// A face with unicodeRange (the BUB-372 superscript/subscript supplement)
// shares its family with a full face and draws only the characters in its
// range that the full face lacks.
const fontFaceRule = ({ family, style, weight, unicodeRange }, source) =>
  `@font-face { font-family: '${family}'; font-style: ${style}; font-weight: ${weight}; src: url("${source}") format('opentype');${
    unicodeRange ? ` unicode-range: ${unicodeRange};` : ''} }`
const paperFontFaceCss = source => paperFontFaces.map(face => fontFaceRule(face, source(face.path))).join('\n')

let embedded
// One copy of the base64 data: each face's data URI is a slice of the CSS.
function embeddedFonts() {
  if (!embedded) {
    const bytes = paperFontBytes()
    const parts = []
    const offsets = []
    let length = 0
    for (const [index, face] of paperFontFaces.entries()) {
      const uri = `data:font/otf;base64,${bytes.get(face.path).toString('base64')}`
      const [before, after] = fontFaceRule(face, '\0').split('\0')
      const separator = index ? '\n' : ''
      parts.push(separator, before, uri, after)
      offsets.push([face.path, length + separator.length + before.length, uri.length])
      length += separator.length + before.length + uri.length + after.length
    }
    const css = parts.join('')
    embedded = { css, dataUris: new Map(offsets.map(([path, start, size]) => [path, css.slice(start, start + size)])) }
  }
  return embedded
}

// Standalone print HTML cannot depend on a website origin or installed fonts.
export function embeddedPaperFontCss() {
  return embeddedFonts().css
}

// The paper rules with any embedded OpenType data, in declaration order:
// the form withEmbeddedPaperFonts writes when it embeds a per-paper subset
// (BUB-375). Built from fontFaceRule so the two cannot drift apart.
const embeddedSubsetBlock = new RegExp(paperFontFaces.map(face => fontFaceRule(face, '\0')
  .split('\0').map(part => part.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('data:font/otf;base64,[A-Za-z0-9+/=]*'))
  .join('\n'), 'g')

// Replace every embedded paper font block (full faces, or a per-paper subset)
// with the given font CSS in one pass. HTML without an embedded block is
// returned unchanged.
function replaceEmbeddedPaperFontCss(html, replacement) {
  // BUB-554: HTML already in renderer form has no embedded data; do not build
  // the ~32 MB base64 block (main-thread work) just to look for it.
  if (!html.includes('data:font/otf;base64,')) return html
  const { css } = embeddedFonts()
  let at = html.indexOf(css)
  if (at === -1) return html.replace(embeddedSubsetBlock, () => replacement)
  let result = ''
  let from = 0
  while (at !== -1) {
    result += html.slice(from, at) + replacement
    from = at + css.length
    at = html.indexOf(css, from)
  }
  return result + html.slice(from)
}

// Before headless Chromium loads print HTML: fetch fonts by URL instead of
// parsing ~32 MB of base64 per render. Pair with routePaperFonts(page).
export function withRendererPaperFonts(html) {
  return replaceEmbeddedPaperFontCss(html, rendererPaperFontCss())
}

const renderOriginUrl = new RegExp(
  `url\\((["']?)(${PAPER_FONT_RENDER_ORIGIN.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}[^"'\\s)]*)\\1\\)`, 'g')

// After serializing a rendered page: put embedded data into each url(...)
// that names the render origin, so returned HTML stays standalone. BUB-375:
// the data is each face cut down to the characters this HTML can show
// (paperCodepoints, a superset of its text), ~1 MB instead of ~32 MB; the
// glyphs, advances and metrics are the full face's, so the file lays out and
// prints the same. `full: true` embeds the full faces.
// The origin resolves nowhere outside the renderer, so a url(...) for any
// other path, or any other mention of the origin left behind, throws rather
// than reach a consumer.
export function withEmbeddedPaperFonts(html, { full = false } = {}) {
  let dataUris = full ? embeddedFonts().dataUris : null
  if (!dataUris) {
    try {
      dataUris = subsetDataUris(paperCodepoints(html))
    } catch (error) {
      // A subset failure (e.g. wasm out of memory) costs bytes, not the export.
      logError('paper-font-subset-failed', error, { step: 'embed' })
      dataUris = embeddedFonts().dataUris
    }
  }
  const restored = html.replace(renderOriginUrl, (match, quote, url) => {
    const { pathname, search } = new URL(url)
    const path = pathname.slice(FONT_PATH_PREFIX.length)
    const uri = url.startsWith(`${PAPER_FONT_RENDER_ORIGIN}${FONT_PATH_PREFIX}`) && !search.replace(/^\?subset=[0-9a-f]+$/, '')
      && dataUris.get(path)
    if (!uri) throw new Error(`Rendered HTML references an unknown paper font render URL: ${url}`)
    return `url(${quote}${uri}${quote})`
  })
  if (restored.includes(PAPER_FONT_RENDER_ORIGIN)) {
    throw new Error(`Rendered HTML still names the paper font render origin ${PAPER_FONT_RENDER_ORIGIN}`)
  }
  return restored
}

function paperFaceSources() {
  const bytes = paperFontBytes()
  return paperFontFaces.map(({ path }) => ({ path, bytes: bytes.get(path) }))
}

// Per-paper subsets of the large faces. The BUB-372 superscript/subscript
// faces (unicodeRange, ~5 KB) stay whole: cut to a paper without such
// characters they would hold no glyph, and Chromium rejects that face.
function paperFaceSubsets(codepoints) {
  const whole = new Set(paperFontFaces.filter(face => face.unicodeRange).map(face => face.path))
  const sources = paperFaceSources()
  const subsets = subsetPaperFaces(sources.filter(face => !whole.has(face.path)), codepoints)
  return new Map(sources.map(({ path, bytes }) => [path, whole.has(path) ? bytes : subsets.get(path)]))
}

function subsetDataUris(codepoints) {
  return new Map([...paperFaceSubsets(codepoints)]
    .map(([path, bytes]) => [path, `data:font/otf;base64,${bytes.toString('base64')}`]))
}

// Subsets served to fresh render pages, by id (see setPaperContent). A few
// renders can be in flight; older ids are dropped.
const SERVED_SUBSETS_MAX = 8
const servedSubsets = new Map()
function serveSubset(codepoints) {
  const faces = paperFaceSubsets(codepoints)
  const id = createHash('sha256').update([...codepoints].sort((a, b) => a - b).join(',')).digest('hex').slice(0, 16)
  servedSubsets.delete(id)
  servedSubsets.set(id, faces)
  while (servedSubsets.size > SERVED_SUBSETS_MAX) servedSubsets.delete(servedSubsets.keys().next().value)
  return id
}

let webFontCss
// Website preview fonts, laid out identically to the OTF faces the server
// paginated with (scripts/verify-paper-web-fonts-layout.mjs):
// - Termes: the website's full-face woff2 (paperTermesFonts.json, the same
//   cmap, outlines and metrics as the OTF), served from the immutable
//   /assets/ cache as font/woff2 (BUB-365). The OTF under /fonts/paper/ had
//   no Cache-Control and a wrong Content-Type.
// - Source Han Serif: the website's hashed woff2 shards (BUB-322, immutable
//   /assets/ cache) with unicode-range, so a page downloads only the shards it
//   uses. The same OTF is declared first as a last resort: faces are tried in
//   reverse order, so it is fetched only for a character no shard covers.
function paperWebFontCss() {
  if (!webFontCss) {
    const read = name => JSON.parse(readFileSync(new URL(`../app/src/shared-ui/papersurface/${name}`, import.meta.url), 'utf8'))
    const range = ranges => ranges.map(([from, to]) =>
      `U+${from.toString(16)}${to === from ? '' : `-${to.toString(16)}`}`).join(',')
    const rule = ({ family, style, weight }, src, unicodeRange) =>
      `@font-face { font-family: '${family}'; font-style: ${style}; font-weight: ${weight}; font-display: block; src: ${src};${
        unicodeRange ? ` unicode-range: ${unicodeRange};` : ''} }`
    const otf = face => rule(face, `url("${FONT_PATH_PREFIX}${face.path}") format('opentype')`)
    const termes = read('paperTermesFonts.json')
    webFontCss = [
      ...paperFontFaces.filter(face => face.family !== 'EQB Termes').map(otf),
      ...termes.map(face => rule(face, `url("${face.path}") format('woff2')`)),
      ...read('paperTermesSubSupFonts.json').map(face =>
        rule(face, `url("${face.path}") format('woff2')`, range(face.ranges))),
      ...read('paperWebFonts.json').flatMap(face => face.shards.map(shard =>
        rule(face, `url("${shard.path}") format('woff2')`, range(shard.ranges)))),
    ].join('\n')
  }
  return webFontCss
}

// For the website preview only: swap the embedded faces (~32 MB of base64)
// for the website's cached woff2 shards. Exports and standalone HTML keep
// withEmbeddedPaperFonts. Throws if the HTML had no embedded block to swap,
// so a template change cannot silently ship font-less or 32 MB previews.
export function withWebPaperFonts(html) {
  const swapped = replaceEmbeddedPaperFontCss(html, paperWebFontCss())
  if (swapped === html) throw new Error('Preview HTML has no embedded paper font block to swap')
  return swapped
}

// The draft preview keeps rendered HTML in renderer form (fonts named by the
// render origin, a few KB) instead of re-embedding ~32 MB of base64 that the
// preview immediately swaps out again (BUB-325: ~600 ms per render went to
// copying and scanning that string). Exports call withEmbeddedPaperFonts.
export function rendererPaperFontCss() {
  return paperFontFaceCss(path => `${PAPER_FONT_RENDER_ORIGIN}${FONT_PATH_PREFIX}${path}`)
}

// Renderer-form HTML -> website preview fonts. Throws if the renderer block is
// missing or any render-origin URL would be left behind.
export function withWebPaperFontsFromRenderer(html) {
  const css = rendererPaperFontCss()
  if (!html.includes(css)) throw new Error('Rendered preview HTML has no renderer paper font block to swap')
  const swapped = html.split(css).join(paperWebFontCss())
  if (swapped.includes(PAPER_FONT_RENDER_ORIGIN)) {
    throw new Error(`Preview HTML still names the paper font render origin ${PAPER_FONT_RENDER_ORIGIN}`)
  }
  return swapped
}

// Serve the render origin to one Playwright page from verified in-memory bytes.
// `?subset=<id>` serves that per-paper subset (BUB-375); an id no longer kept
// serves the full face.
export async function routePaperFonts(page) {
  const bytes = paperFontBytes()
  await page.route(url => url.origin === PAPER_FONT_RENDER_ORIGIN, async route => {
    const { pathname, searchParams, search } = new URL(route.request().url())
    const id = searchParams.get('subset')
    // A subset id dropped from servedSubsets gets the full face: same glyphs,
    // advances and metrics, so layout is unchanged, only the load is slower.
    const source = id ? servedSubsets.get(id) ?? bytes : search ? undefined : bytes
    const body = pathname.startsWith(FONT_PATH_PREFIX) ? source?.get(pathname.slice(FONT_PATH_PREFIX.length)) : undefined
    try {
      await route.fulfill(body
        ? { status: 200, body, headers: { 'content-type': 'font/otf', 'access-control-allow-origin': '*' } }
        : { status: 404, body: '', headers: { 'access-control-allow-origin': '*' } })
    } catch {
      // The page may already be closing. Otherwise abort so the face fails
      // to load (and the render with it) instead of waiting forever.
      await route.abort().catch(() => {})
    }
  })
}

export const PAPER_FONT_UNAVAILABLE = 'PAPER_FONT_UNAVAILABLE'
export const PAPER_FONT_UNAVAILABLE_TEXT = '试卷字体这次没有加载成功，请稍后再试'
// BUB-323 B3: the 422 case fails the same way every time and the page offers no
// retry button, so its text must not ask the teacher to try again.
export const PAPER_FONT_MISSING_TEXT = '这份试卷缺少排版用的字体，重试也不会成功，请联系维护者'
export const PAPER_FONT_LOAD_TIMEOUT_MS = 30_000

// Route response for a render that failed the paper font check: a fixed
// Chinese message. A face that failed to load may load next time (503,
// retryable). A paper face the HTML never declares fails the same way every
// time (422, not retryable). The English diagnostic stays in the server log.
// Returns null for any other error.
export function paperFontUnavailableResponse(error) {
  if (error?.code !== PAPER_FONT_UNAVAILABLE) return null
  logError('paper-font-unavailable', error, { retryable: error.retryable !== false })
  const retryable = error.retryable !== false
  return {
    status: retryable ? 503 : 422,
    body: { error: retryable ? PAPER_FONT_UNAVAILABLE_TEXT : PAPER_FONT_MISSING_TEXT, code: PAPER_FONT_UNAVAILABLE, retryable },
  }
}

// Fail closed before measuring, paginating or printing. With `load`, every
// declared face is loaded and none may fail. When the document uses a paper
// family, every paper face must be declared and loaded: Chromium would
// otherwise fall back to a system font without any error. FontFaceSet.ready
// alone resolves even when a face failed. Renders are serialized, so a font
// request that never answers must not hold the queue: after `timeoutMs` the
// check throws RENDER_TIMEOUT.
export async function assertPaperFontsLoaded(page, { load = true, timeoutMs = PAPER_FONT_LOAD_TIMEOUT_MS } = {}) {
  const check = page.evaluate(async ({ faces, load }) => {
    const unquote = value => value.replace(/^["']|["']$/g, '')
    // FontFace reports descriptors as written: weight may be "bold", style "normal".
    const weightOf = value => ({ normal: '400', bold: '700' })[value] ?? value
    const rangeOf = value => String(value).replace(/\s+/g, '').toUpperCase()
    const describe = face => `${unquote(face.family)} ${face.style} ${face.weight}`
    if (load) {
      const results = await Promise.allSettled([...document.fonts].map(face => face.load()))
      await document.fonts.ready
      const index = results.findIndex(result => result.status === 'rejected')
      if (index !== -1) return { retryable: true, message: `Font face failed to load: ${describe([...document.fonts][index])} (${results[index].reason})` }
    }
    const declared = [...document.fonts]
    const failed = declared.find(face => face.status === 'error')
    if (failed) return { retryable: true, message: `Font face failed to load: ${describe(failed)}` }
    const families = new Set(faces.map(face => face.family))
    const usesPaperFamily = [document.documentElement, ...document.querySelectorAll('body, body *')].some(element =>
      getComputedStyle(element).fontFamily.split(',').some(name => families.has(unquote(name.trim()))))
    if (!usesPaperFamily) return null
    for (const face of faces) {
      // unicode-range tells a BUB-372 supplement face from the full face of
      // the same family, style and weight (a full face reports U+0-10FFFF).
      const matches = declared.filter(candidate => unquote(candidate.family) === face.family
        && candidate.style === face.style && weightOf(candidate.weight) === weightOf(face.weight)
        && rangeOf(candidate.unicodeRange) === rangeOf(face.unicodeRange ?? 'U+0-10FFFF'))
      const name = `${face.family} ${face.style} ${face.weight}${face.unicodeRange ? ` ${face.unicodeRange}` : ''}`
      if (!matches.length) return { retryable: false, message: `Paper font face is not declared: ${name}` }
      if (!matches.some(candidate => candidate.status === 'loaded')) {
        return { retryable: true, message: `Paper font face is not loaded: ${name} (${matches.map(match => match.status).join(', ')})` }
      }
    }
    return null
  }, { faces: paperFontFaces.map(({ family, style, weight, unicodeRange }) => ({ family, style, weight, unicodeRange })), load })
  let timer
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(
      new Error(`Paper fonts did not finish loading within ${timeoutMs}ms`), { code: 'RENDER_TIMEOUT', renderStep: 'fonts' })), timeoutMs)
  })
  // The page closes after a timeout, which rejects the abandoned check.
  check.catch(() => {})
  let failure
  try {
    failure = await Promise.race([check, timeout])
  } finally {
    clearTimeout(timer)
  }
  if (failure) {
    throw Object.assign(new Error(`Paper fonts unavailable: ${failure.message}`),
      { code: PAPER_FONT_UNAVAILABLE, retryable: failure.retryable })
  }
}

// Load print HTML into a headless page with the paper fonts served by URL,
// and fail closed before the caller measures, paginates or prints.
//
// BUB-375 `subset: true`, for a page that renders one paper and closes: serve
// each face cut down to the characters this HTML can show. Chromium then
// parses ~1 MB of font instead of ~24 MB (font phase ~0.5 s -> ~0.06 s). The
// subset keeps the full face's glyphs, advances and metrics, so measurements
// and page breaks are unchanged. Before returning, every character in the
// loaded document's text and generated content is checked against the subset;
// if any is missing, the page is loaded again with the full faces, so a
// character the collector missed never falls back to another font. A resident
// page is reused across papers and keeps the full faces.
const routedPages = new WeakSet()
export async function setPaperContent(page, html, { subset = false } = {}) {
  // A resident page (BUB-325) keeps its font route across renders: route once.
  if (!routedPages.has(page)) {
    await routePaperFonts(page)
    routedPages.add(page)
  }
  const rendererHtml = withRendererPaperFonts(html)
  const fullCss = rendererPaperFontCss()
  let codepoints = null
  let id = null
  if (subset && rendererHtml.includes(fullCss)) {
    try {
      codepoints = paperCodepoints(rendererHtml)
      id = serveSubset(codepoints)
    } catch (error) {
      // A subset failure (e.g. wasm out of memory) costs time, not the render.
      logError('paper-font-subset-failed', error, { step: 'render' })
    }
  }
  if (id) {
    const subsetCss = paperFontFaceCss(path => `${PAPER_FONT_RENDER_ORIGIN}${FONT_PATH_PREFIX}${path}?subset=${id}`)
    await page.setContent(rendererHtml.split(fullCss).join(subsetCss), { waitUntil: 'load' })
    await assertPaperFontsLoaded(page)
    const missing = await page.evaluate(paperTextOutsideSubset, [...codepoints])
    if (!missing.length) return
    logError('paper-font-subset-miss', new Error('Rendered text outside the per-paper font subset; using full faces'),
      { codepoints: missing.map(codepoint => `U+${codepoint.toString(16).toUpperCase().padStart(4, '0')}`).join(' ') })
  }
  await page.setContent(rendererHtml, { waitUntil: 'load' })
  await assertPaperFontsLoaded(page)
}
