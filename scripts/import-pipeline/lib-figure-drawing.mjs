// BUB-635 (Owner 2026-12-24, 「不许重新截清楚，而是变高清……要不就我们原生做表格，做不了的就变高清」): a cut from
// the page is only what a figure is drawn from. Every figure still showing one gets a drawing, written by hand or by
// a worker as one file in the work directory; this file checks it against the page and installs it.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { assertFigureBlock, figurePartText } from '../../shared/paper-canonical/figureBlock.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { figureBlockHtml, figureBlockTree } from '../../shared/papersurface/figureBlockTree.mjs'
import { paperSurfaceTokens } from '../../shared/papersurface/tokens.mjs'
import { rendererPaperFontCss, setPaperContent } from '../../server/paper-fonts.mjs'
import { MAX_DENSITY, cleanPicturePath, pagePictures, planCleanPicture } from './lib-clean-picture.mjs'
import { contextPicture } from './lib-figure-edges.mjs'
import { OWNER_MESSAGE, shownSha256 } from './lib-figure-recut.mjs'

// batch-run recognises the two stops by these openings.
export const FIGURES_DRAW = '题图要做成原生或高清'
export const DRAWINGS_LOOK = '新题图要看一遍'
export const FIGURE_DRAWING_SCHEMA = 'figure-drawing-v1'
const KEYS = { block: ['figureBlock', 'ownerRef'], vector: ['svg', 'words'], picture: ['file', 'sha256', 'words', 'ownerRef', 'waiting'] }
const METHODS = { block: 'figure-block', vector: 'vector', picture: 'redraw' }
const SHAPE_SLACK = 0.02
// Two dots of the scan: one for the drawing, one for the soft edge of a printed line.
const REACH = 2
// Of 256 greys. Lines, fills and their tone all count; paper texture does not.
const TONE = 96
// How far the colour of an area may be off, of 256 in any of red, green and blue.
const TINT = 32
// Places this many tiles apart read as one.
const JOIN = 3
const SVG_TAGS = new Set(['svg', 'g', 'path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text', 'tspan', 'defs', 'pattern', 'clipPath', 'marker', 'title', 'desc', 'use'])
const root = path.resolve(import.meta.dirname, '../..')
// The files and fonts the paper itself is printed with, so the sheet shows what students get: weight, line breaks, sizes.
const blockCss = () => [rendererPaperFontCss(), ...['readingLayout.css', 'fontRendering.css', 'figureBlock.css'].map(name => readFileSync(path.join(root, 'shared/papersurface', name), 'utf8')),
  `.paper-print{font-family:${paperSurfaceTokens.paperFontStack}}`].join('\n')
const FONTS = 'font-family:"Times New Roman","Liberation Serif","Songti SC","Noto Serif CJK SC",SimSun,serif'
const isHan = value => typeof value === 'string' && /\p{Script=Han}/u.test(value)

export const drawingFileName = mediaId => `${mediaId.replaceAll(':', '__')}.json`

/** The drawings in `directory` by figure. A file that cannot be used is a line in `problems`. */
export function readDrawings(directory) {
  const drawings = new Map(), problems = []
  for (const name of existsSync(directory) ? readdirSync(directory).filter(entry => entry.endsWith('.json')).sort() : []) {
    let drawing
    try { drawing = JSON.parse(readFileSync(path.join(directory, name), 'utf8')) } catch (error) { problems.push(`${name}：不是合法的 JSON（${error.message}）`); continue }
    const wrong = drawingProblem(drawing)
    if (wrong) problems.push(`${name}：${wrong}`)
    else if (drawings.has(drawing.mediaId)) problems.push(`${name}：${drawing.mediaId} 写了两份`)
    else drawings.set(drawing.mediaId, drawing)
  }
  return { drawings, problems }
}

function drawingProblem(drawing) {
  if (drawing?.schemaVersion !== FIGURE_DRAWING_SCHEMA || typeof drawing.mediaId !== 'string' || typeof drawing.baseSha256 !== 'string') return `要写 schemaVersion: "${FIGURE_DRAWING_SCHEMA}"、mediaId 和 baseSha256`
  const allowed = KEYS[drawing.route]
  if (!allowed) return 'route 只收 block、vector、picture'
  const unknown = Object.keys(drawing).filter(key => !['schemaVersion', 'mediaId', 'baseSha256', 'route', 'notes', ...allowed].includes(key))
  if (unknown.length) return `不认识的键：${unknown.join('、')}`
  if (drawing.ownerRef !== undefined && !OWNER_MESSAGE.test(drawing.ownerRef)) return 'ownerRef 只写 Owner 本人那条消息的编号（cmsg_…）或链接'
  if (drawing.notes !== undefined && !(Array.isArray(drawing.notes) && drawing.notes.every(note => [note?.about ?? null].flat().every(about => typeof about === 'string') && isHan(note?.reason)))) return 'notes 每条要写 about（照抄核对列出的那一处，几处同一个理由可以写成数组）和中文 reason'
  if (drawing.words !== undefined && !(Array.isArray(drawing.words) && drawing.words.every(word => typeof word === 'string'))) return 'words 是图里的字，一行一项'
  if (drawing.route === 'vector' && !/^[^/\\]+\.svg$/u.test(drawing.svg ?? '')) return 'svg 写同一目录里的 .svg 文件名'
  if (drawing.route !== 'picture') return null
  if (drawing.waiting !== undefined) return isHan(drawing.waiting) ? null : 'waiting 要用中文写为什么只能重出'
  if (!/^[^/\\]+\.png$/u.test(drawing.file ?? '') || !drawing.sha256 || !drawing.words) return '重出的图要写 file（同一目录里的 .png）、sha256 和 words'
  return drawing.ownerRef ? null : '重出的图要先给 Owner 看前后对照，点头后写 ownerRef；还没点头就只写 waiting'
}

// ---------- words ----------

const TOKENS = /\p{Script=Latin}+(?:['-]\p{Script=Latin}+)*|\d+(?:[.,]\d+)*|\p{Script=Han}|[^\s•·◦●■□|_]/gu
const tokens = text => text.normalize('NFKC').replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"').replace(/[‐-―−]/gu, '-').match(TOKENS) ?? []

function wordsApart(left, right) {
  const rest = [...right]
  const missing = left.filter(word => { const at = rest.indexOf(word); if (at !== -1) rest.splice(at, 1); return at === -1 })
  return missing.length || rest.length ? { missing, extra: rest } : null
}

const wordKey = ({ missing, extra }) => `字 ${[missing.length && `校对稿有、新图没有「${missing.join(' ')}」`, extra.length && `新图有、校对稿没有「${extra.join(' ')}」`].filter(Boolean).join('，')}`
const inside = (x, y, { region }) => x >= region.x && x <= region.x + region.width && y >= region.y && y <= region.y + region.height
const pageOf = (documents, { documentId, page }) => documents.find(entry => entry.documentId === documentId)?.pages.find(entry => entry.page === page)

// The words OCR read inside the frame, in pixels of a picture `width` × `height`. Good for where a word stands, not for how it is spelled.
function printedWords(evidence, extraction, width, height) {
  const { region } = extraction
  return (pageOf(evidence.documents, extraction)?.observations ?? [])
    .filter(({ text, region: box }) => /[\p{L}\p{N}]/u.test(text) && inside(box.x + box.width / 2, box.y + box.height / 2, extraction))
    .map(({ text, confidence, region: box }) => ({ text, confidence, x: (box.x - region.x) / region.width * width, y: (box.y - region.y) / region.height * height,
      w: box.width / region.width * width, h: box.height / region.height * height }))
}

/** The figure's words as the first round proofread them; an item that also runs outside the frame is not the figure's own. */
export function confirmedWords(evidence, confirmation, extraction) {
  const held = new Set((pageOf(evidence.documents, extraction)?.observations ?? [])
    .filter(({ region: box }) => inside(box.x + box.width / 2, box.y + box.height / 2, extraction)).map(entry => entry.observationId))
  return (pageOf(confirmation?.documents ?? [], extraction)?.orderedItems ?? [])
    .filter(item => item.observationIds.length && item.observationIds.filter(id => held.has(id)).length >= item.observationIds.length * 0.8).map(item => item.text)
}

function wordKeys(confirmed, words, option) {
  const letter = option?.printed && option.letter
  const [said, drawn] = [confirmed, words].map(list => tokens(list.join(' ')))
  const apart = wordsApart(said, drawn)
  // The page prints the letters of picture options beside them, so a letter in the picture would show twice.
  if (letter && apart) apart.missing = apart.missing.filter((word, at, all) => !/^[A-D]$/u.test(word) && !(word === '.' && /^[A-D]$/u.test(all[at - 1])))
  const keys = !said.length && drawn.length ? [`字 校对稿里没有这张图的字，机器对不了，要逐字看：「${words.join(' / ')}」`]
    : apart && (apart.missing.length || apart.extra.length) ? [wordKey(apart)] : []
  const drawnLetter = option && words.some(word => new RegExp(`^\\s*${option.letter}\\s*[.．]?\\s*$`, 'u').test(word))
  if (letter && drawnLetter) keys.push(`字 图里还有选项字母「${letter}」，网页和 PDF 会在图外再印一遍`)
  if (option && !option.printed && !drawnLetter) keys.push(`字 这份卷图外不印选项字母，图里也没有「${option.letter}」`)
  return keys
}

const partWords = part => part.paragraphs.map(paragraph => paragraph.runs.map(run => run.text).join('')).join(' ')

// A right word in a wrong box: OCR surely read it at one part, and only another part has it.
function misplacedKeys(block, printed) {
  const parts = block.parts.filter(part => part.paragraphs).map(part => ({ ...part, words: tokens(partWords(part)) }))
  return parts.flatMap(part => {
    const { x, y, w, h } = part.rect
    const strays = printed.filter(word => word.confidence >= 0.85 && word.x >= x && word.x + word.w <= x + w && word.y >= y && word.y + word.h <= y + h)
      .flatMap(word => tokens(word.text)).filter(word => /^(?:\d.*|\p{L}{3,}.*)$/u.test(word) && !part.words.includes(word) && parts.some(other => other.words.includes(word)))
    return strays.length ? [`字 位置：原卷「${strays.join(' ')}」印在 ${part.id}（${figurePartText(part).slice(0, 20)}）那里，新图写在别处`] : []
  })
}

// ---------- drawing ----------

const decode = text => text.replace(/&(?:#(\d+)|#x([\da-f]+)|(lt|gt|amp|quot|apos));/giu, (_, ten, hex, name) => ten || hex
  ? String.fromCodePoint(ten ? Number(ten) : Number.parseInt(hex, 16)) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[name.toLowerCase()])

/** What is wrong with an SVG, or its size and words. Only shapes and words: a picture inside would be the cut again. */
export function readSvg(source) {
  const text = source.replace(/^\uFEFF?\s*(?:<\?xml[^>]*\?>\s*)?/u, '').replace(/<!--[\s\S]*?-->/gu, '')
  if (!text.startsWith('<svg') || /<!|<\?/u.test(text)) return { problem: '不是一个单独的 <svg>' }
  const other = [...text.matchAll(/<([A-Za-z][\w:-]*)/gu)].map(match => match[1]).find(tag => !SVG_TAGS.has(tag))
  if (other) return { problem: `svg 里只收线条和文字，不收 <${other}>` }
  if (/\son\w+\s*=|(?:href\s*=\s*["'](?!#))|url\((?!["']?#)/iu.test(text)) return { problem: 'svg 里不能带脚本、外部链接或嵌入的图' }
  const [, , , width, height] = /<svg[^>]*\sviewBox\s*=\s*["']([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)["']/u.exec(text) ?? []
  if (!(width > 0 && height > 0)) return { problem: 'svg 要写 viewBox' }
  return { text, width: Number(width), height: Number(height), words: [...text.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gu)].map(match => decode(match[1].replace(/<[^>]*>/gu, ' '))) }
}

/** Starts a browser on first use. `draw({ html, width, height, wide })` gives a PNG `wide` pixels across, with the paper's own fonts for `paper`. */
export function createDrawer() {
  let browser = null
  return {
    async draw({ html, width, height, wide, paper = false }) {
      browser ??= await createRequire(path.join(root, 'server/package.json'))('playwright-core').chromium.launch({ headless: true, channel: 'chromium' })
      const page = await browser.newPage({ viewport: { width: Math.ceil(width), height: Math.ceil(height) }, deviceScaleFactor: wide / width, javaScriptEnabled: false })
      try {
        const whole = `<!doctype html><style>html,body{margin:0;background:#fff;${FONTS}}</style>${html}`
        await (paper ? setPaperContent(page, whole, { subset: true }) : page.setContent(whole))
        return await page.screenshot({ clip: { x: 0, y: 0, width, height } })
      } finally { await page.close() }
    },
    async close() { await browser?.close(); browser = null },
  }
}

const SIDE = 1000
const page = (width, height) => ({ width: SIDE, height: SIDE * height / width })
const blockPage = (block, imageHref, wordless) => ({ ...page(block.canvas.width, block.canvas.height), paper: true,
  html: `<style>${blockCss()}${wordless ? '.figure-block-paragraph,.figure-block-paragraph *{color:transparent!important}' : ''}</style><div class="paper-print" style="width:${SIDE}px">${figureBlockHtml(figureBlockTree(block, { imageHref }))}</div>` })
const svgPage = ({ text, width, height }, wordless) => {
  const drawn = wordless ? text.replace(/<\/svg>\s*$/u, '<style>text,tspan{fill:transparent!important;stroke:transparent!important}</style></svg>') : text
  // As an image it runs nothing and loads nothing.
  return { ...page(width, height), html: `<img style="display:block;width:${SIDE}px" src="data:image/svg+xml;base64,${Buffer.from(drawn).toString('base64')}">` }
}

// ---------- overlay ----------

const pngSize = bytes => [Buffer.from(bytes).readUInt32BE(16), Buffer.from(bytes).readUInt32BE(20)]
const greys = (bytes, width, height) => execFileSync('magick', ['png:-', '-background', 'white', '-alpha', 'remove', '-alpha', 'off', '-colorspace', 'gray', '-resize', `${width}x${height}!`,
  '-blur', '0x0.7', '-depth', '8', 'gray:-'], { input: bytes, maxBuffer: 400 * 1024 * 1024 })

const colours = (bytes, width, height) => execFileSync('magick', ['png:-', '-background', 'white', '-alpha', 'remove', '-alpha', 'off', '-colorspace', 'sRGB', '-type', 'TrueColor', '-resize', `${width}x${height}!`,
  '-blur', '0x0.7', '-depth', '8', 'rgb:-'], { input: bytes, maxBuffer: 400 * 1024 * 1024 })
const channel = (rgb, at) => Uint8Array.from({ length: rgb.length / 3 }, (_, dot) => rgb[dot * 3 + at])

// The darkest (or lightest) dot within REACH of each dot.
function near(gray, width, height, pick = Math.min) {
  const pass = (from, step, length, stride, count) => {
    const to = Buffer.alloc(from.length)
    for (let line = 0; line < count; line += 1) for (let at = 0; at < length; at += 1) {
      let value = from[line * stride + at * step]
      for (let next = Math.max(0, at - REACH); next <= Math.min(length - 1, at + REACH); next += 1) value = pick(value, from[line * stride + next * step])
      to[line * stride + at * step] = value
    }
    return to
  }
  return pass(pass(gray, 1, width, width, height), width, height, 1, width)
}

/** Where two pictures of one size differ, first by lines, then by the colour of an area. `drawn` has no words, `shown`
 *  has them; `words` are boxes where print is not compared. `tint` holds the colours of both. */
export function strayPlaces({ base, drawn, shown = drawn, tint = null, width, height, words, ppi }) {
  const skip = Buffer.alloc(width * height)
  for (const { x, y, w, h } of words) {
    const [left, right] = [Math.max(0, Math.floor(x) - REACH), Math.min(width, Math.ceil(x + w) + REACH)]
    for (let row = Math.max(0, Math.floor(y) - REACH); row < Math.min(height, Math.ceil(y + h) + REACH); row += 1) if (right > left) skip.fill(1, row * width + left, row * width + right)
  }
  const tile = Math.max(6, Math.round(ppi / 20)), across = Math.ceil(width / tile), down = Math.ceil(height / tile)
  const marks = Buffer.alloc(width * height)
  const places = []
  const tileOf = at => Math.floor(Math.floor(at / width) / tile) * across + Math.floor(at % width / tile)
  const gather = (name, mark, differs, least) => {
    const counts = new Uint32Array(across * down)
    for (let at = 0; at < base.length; at += 1) {
      if (skip[at] || marks[at] || !differs(at)) continue
      marks[at] = mark
      counts[tileOf(at)] += 1
    }
    const open = new Set([...counts.keys()].filter(at => counts[at] >= least))
    while (open.size) {
      const queue = [open.values().next().value], box = [Infinity, Infinity, -1, -1]
      open.delete(queue[0])
      for (const at of queue) {
        const x = at % across, y = Math.floor(at / across)
        box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y)
        for (let dy = -JOIN; dy <= JOIN; dy += 1) for (let dx = -JOIN; dx <= JOIN; dx += 1) {
          const next = (y + dy) * across + x + dx
          if (x + dx >= 0 && x + dx < across && open.delete(next)) queue.push(next)
        }
      }
      // One small tile is the turn of a corner, unless it is filled.
      if (queue.length === 1 && counts[queue[0]] < tile * tile / 2) continue
      places.push(`${name}：x ${box[0] * tile}–${Math.min(width, (box[2] + 1) * tile)}，y ${box[1] * tile}–${Math.min(height, (box[3] + 1) * tile)}`)
    }
  }
  for (const [mark, name, from, to] of [[1, '线 新图少了', base, [drawn, shown]], [2, '线 新图多了', drawn, [base]]]) {
    // Print OCR did not read is covered where the new figure has words too.
    const darkest = [...new Set(to)].map(picture => near(picture, width, height))
    // Specks of a scan fill less than a line one dot and a half wide through the tile.
    gather(name, mark, at => darkest.every(dark => from[at] < dark[at] - TONE), tile * 1.5)
  }
  if (tint) {
    // Two bars of different colours meeting at the wrong place show no line at all.
    const sides = [0, 1, 2].map(at => { const [from, to] = tint.map(rgb => channel(rgb, at)); return { from, low: near(to, width, height), high: near(to, width, height, Math.max) } })
    // Print is another face than ours, so a tile with words in it, or next to one, says nothing about colour.
    const lettered = new Uint8Array(across * down)
    for (let at = 0; at < shown.length; at += 1) if (Math.abs(shown[at] - drawn[at]) > 20) lettered[tileOf(at)] = 1
    const beside = at => { const x = at % across; return [-across, 0, across].some(row => [-1, 0, 1].some(side => x + side >= 0 && x + side < across && lettered[at + row + side])) }
    const plain = Uint8Array.from(lettered, (_, at) => beside(at) ? 0 : 1)
    gather('色 和原图不同', 3, at => plain[tileOf(at)] && sides.some(({ from, low, high }) => from[at] < low[at] - TINT || from[at] > high[at] + TINT), tile * tile / 2)
  }
  return { places, marks }
}

// The page's picture in light grey, what the new one lacks in red, what it adds in blue, another colour in orange.
function overlayPicture(base, marks, width, height) {
  const picture = Buffer.alloc(width * height * 3)
  for (let at = 0; at < marks.length; at += 1) {
    const light = 170 + Math.round(base[at] / 3)
    const [r, g, b] = marks[at] === 1 ? [220, 0, 0] : marks[at] === 2 ? [0, 60, 230] : marks[at] === 3 ? [255, 150, 0] : [light, light, light]
    picture[at * 3] = r; picture[at * 3 + 1] = g; picture[at * 3 + 2] = b
  }
  return execFileSync('magick', ['-size', `${width}x${height}`, '-depth', '8', 'rgb:-', 'png:-'], { input: picture, maxBuffer: 400 * 1024 * 1024 })
}

// ---------- plan ----------

/** The materialization as it was before `installed` drawings; one a recompile has already dropped is skipped.
 *  A block somebody edited in place goes too: only what is in the drawing file gets checked. */
export function withoutDrawings(materialization, installed = []) {
  if (!installed.length) return materialization
  const next = structuredClone(materialization)
  for (const { mediaId, displayVariant, shownSha256: shown } of installed) {
    const media = next.media.find(entry => entry.mediaId === mediaId)
    if (!media) continue
    delete media.figureBlock
    if (shownSha256(media) === shown) media.displayVariant = displayVariant
  }
  return next
}

/** Figures that need a drawing; `kept` are the ones the Owner allowed to stay a cut. A block nobody handed in counts as none. */
export const figuresToDraw = (cutFigures, kept = () => false) => cutFigures.filter(figure => figure.method !== 'redraw' && !kept(figure))

/** One entry per figure for whoever draws it. */
export const drawingRequests = ({ materialization, evidence, confirmation, figures, directory }) => figures.map(({ mediaId, page: number, use, shownPpi }) => {
  const media = materialization.media.find(entry => entry.mediaId === mediaId)
  return { mediaId, page: number, use, routes: use === 'content' ? ['block', 'picture'] : ['vector', 'picture'], base: media.displayVariant?.path ?? null, baseSha256: shownSha256(media),
    ppi: shownPpi, canvas: { width: media.pixelWidth, height: media.pixelHeight },
    ...(media.extraction?.kind === 'pdf_crop' ? { words: confirmedWords(evidence, confirmation, media.extraction),
      places: printedWords(evidence, media.extraction, media.pixelWidth, media.pixelHeight).map(({ text, x, y, w, h }) => ({ text, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) })) } : {}),
    writeTo: path.join(directory, drawingFileName(mediaId)) }
})

/**
 * Checks and installs the drawings of `figures`. Returns { materialization, files, installed, looks } and, by figure,
 * `missing` (no drawing for this very cut), `waiting` (needs the Owner first) and `refused` (Chinese lines).
 */
export async function planFigureDrawings({ materialization, evidence, confirmation, sourceBytes, readFile, figures, directory, drawer }) {
  const { drawings, problems } = readDrawings(directory)
  const files = [], installed = [], looks = [], missing = [], waiting = [], refused = [...problems]
  let next = structuredClone(materialization)
  for (const figure of figures) {
    const { mediaId } = figure
    const drawing = drawings.get(mediaId)
    const media = next.media.find(entry => entry.mediaId === mediaId)
    const say = reason => refused.push(`第 ${figure.page ?? '?'} 页 ${mediaId}：${reason}`)
    if (figure.method !== 'recut') { say('这张图不是从原卷 PDF 截的，对不了原页，交人工'); continue }
    if (!drawing || drawing.baseSha256 !== shownSha256(media)) {
      missing.push({ ...figure, stale: Boolean(drawing) })
      continue
    }
    if (drawing.waiting) { waiting.push({ ...figure, reason: drawing.waiting }); continue }
    if ((drawing.route === 'block') === (figure.use !== 'content') && drawing.route !== 'picture') { say(figure.use === 'content' ? '正文里的图要做成图形块（block），讲解才能指到' : '选项图和表格里的图不能用图形块，用 vector'); continue }
    const earlier = media.displayVariant
    const approved = earlier.path === cleanPicturePath(mediaId, media.extraction.region) ? '' : '（这是以前批准过的截图，范围没有记下：见 docs/import/figure-drawing.md「没有底图的」）'
    delete media.figureBlock
    const basePicture = readFile(earlier.path)
    const [width, height] = pngSize(basePicture)
    const base = greys(basePicture, width, height)
    const printed = printedWords(evidence, media.extraction, width, height), confirmed = confirmedWords(evidence, confirmation, media.extraction)
    let shown, lines, keys
    if (drawing.route === 'block') {
      const block = drawing.figureBlock
      try { assertFigureBlock(block, media); assertFigureBlock(block, { pixelWidth: width, pixelHeight: height }) } catch (error) { say(`图形块写得不对：${error.message}${approved}`); continue }
      if (media.textRegions) { say('这张图已有按位置指字的 textRegions，不能再加图形块，交人工'); continue }
      if (block.parts.some(part => part.kind === 'image') && !drawing.ownerRef) { say('图形块里还贴着原卷的截图：改成描线；是照片、只能贴图的，要 Owner 点头并写 ownerRef'); continue }
      const href = `data:image/png;base64,${Buffer.from(basePicture).toString('base64')}`
      shown = await drawer.draw({ ...blockPage(block, href, false), wide: width })
      lines = await drawer.draw({ ...blockPage(block, href, true), wide: width })
      keys = [...wordKeys(confirmed, block.parts.filter(part => part.paragraphs).map(partWords)), ...misplacedKeys(block, printedWords(evidence, media.extraction, block.canvas.width, block.canvas.height))]
      media.figureBlock = block
    } else {
      let bytes, words
      if (drawing.route === 'vector') {
        const file = path.join(directory, drawing.svg)
        const svg = existsSync(file) ? readSvg(readFileSync(file, 'utf8')) : { problem: `读不到 ${drawing.svg}` }
        if (!svg.problem && Math.abs(svg.width / svg.height / (width / height) - 1) > SHAPE_SLACK) svg.problem = 'viewBox 的长宽比和底图不同，会变形'
        if (svg.problem) { say(svg.problem); continue }
        const { documentId, page: number, region } = media.extraction
        const paper = pagePictures(new Uint8Array(sourceBytes(next.documents.find(entry => entry.documentId === documentId))), number)
        bytes = await drawer.draw({ ...svgPage(svg, false), wide: Math.round(region.width * paper.width * MAX_DENSITY) })
        lines = await drawer.draw({ ...svgPage(svg, true), wide: width })
        words = [...svg.words, ...drawing.words ?? []]
      } else {
        const file = path.join(directory, drawing.file)
        if (!existsSync(file)) { say(`读不到 ${drawing.file}`); continue }
        bytes = readFileSync(file)
        words = drawing.words
      }
      const plan = planCleanPicture({ materialization: next, evidence, sourceBytes, redrawnBytes: () => bytes },
        { detail: { mediaId, reason: '换成高清图', redrawn: { file: drawing.file ?? drawing.svg, sha256: drawing.sha256 ?? sha256(bytes) }, ownerRef: drawing.ownerRef ?? '-' } })
      if (plan.reason) { say(`${plan.reason}${approved}`); continue }
      next = plan.materialization
      files.push({ path: plan.path, bytes: plan.bytes })
      shown = plan.bytes
      keys = wordKeys(confirmed, words, figure.use === 'option' ? optionLetter(materialization.groups, mediaId) : null)
    }
    // A model's picture follows the page by eye, not by the dot: the Owner has seen the two side by side.
    const whole = greys(shown, width, height), drawn = lines ? greys(lines, width, height) : whole
    const { places, marks } = strayPlaces({ base, drawn, shown: whole, width, height, words: printed, ppi: figure.shownPpi,
      tint: lines && [basePicture, lines].map(bytes => colours(bytes, width, height)) })
    if (lines) keys.push(...places)
    const notes = drawing.notes ?? []
    const open = keys.filter(key => !notes.some(note => [note.about].flat().includes(key)))
    const now = next.media.find(entry => entry.mediaId === mediaId)
    installed.push({ mediaId, route: drawing.route, method: METHODS[drawing.route], ownerRef: drawing.ownerRef ?? null, displayVariant: earlier, shownSha256: shownSha256(now),
      figureBlockDigest: now.figureBlock ? digestJson(now.figureBlock) : null, shownPpi: drawing.route === 'block' ? figure.shownPpi : Math.round(pngSize(shown)[0] / width * figure.shownPpi) })
    looks.push({ mediaId, page: figure.page, open, notes: keys.flatMap(key => notes.filter(note => [note.about].flat().includes(key)).map(({ reason }) => ({ about: key, reason }))), shown, overlay: overlayPicture(base, marks, width, height), extraction: media.extraction })
  }
  return { materialization: next, files, installed, looks, missing, waiting, refused }
}

// The letter of an option's picture, and whether the page prints it beside the picture. A measured layout with
// letters of size 0 prints none: there the picture must hold it, or the options stay unnamed (长郡 2025-10, 第 34 题).
function optionLetter(node, mediaId) {
  if (!node || typeof node !== 'object') return null
  const option = Array.isArray(node.options) && node.options.find(entry => entry?.figure?.mediaId === mediaId)
  if (option) return { letter: option.label, printed: node.figureLayout?.intent?.labelFontSizePt !== 0 }
  for (const child of Object.values(node)) { const found = optionLetter(child, mediaId); if (found) return found }
  return null
}

/** One sheet per figure: the page with the frame, the new figure, and where the two differ. */
export function writeDrawingSheets({ looks, materialization, sourceBytes, directory }) {
  return looks.map(({ shown, overlay, extraction }, index) => {
    const pdfBytes = new Uint8Array(sourceBytes(materialization.documents.find(entry => entry.documentId === extraction.documentId)))
    const parts = [contextPicture(pdfBytes, extraction.page, extraction.region), shown, overlay].map((bytes, side) => {
      const file = path.join(directory, `part-${index + 1}-${side}.png`)
      writeFileSync(file, bytes)
      return file
    })
    const name = `drawing-${index + 1}.png`
    execFileSync('magick', [...parts.flatMap(file => ['(', file, '-background', 'white', '-alpha', 'remove', '-resize', '1000x1000', '-bordercolor', '#888', '-border', '6', ')']), '-background', '#888', '+append', path.join(directory, name)])
    return name
  })
}
