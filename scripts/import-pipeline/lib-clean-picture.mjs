// V2 (BUB-616): a figure whose crop carries another publisher's mark, or cuts off part of the
// drawing, gets a display version cut again from the same sealed page. The original crop stays as
// evidence. Nothing is drawn. The command finds the mark itself in the sealed OCR and paints only
// those words white; a new edge names every word it brings in or leaves out.
// `redrawn` takes a finished picture instead, one the Owner approved for this figure.
import { execFileSync } from 'node:child_process'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { rasterPdfRegion } from '../../server/paper-canonical/pdfRegionRaster.mjs'
import { unionRegion } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'

export const CLEAN_PICTURE_RULE = 'V2.clean-picture'
export const DRAWN_DENSITY = 300
export const MAX_DENSITY = 600
// A scanned page is one picture over most of the paper.
const SCAN_SHARE = 0.5
// OCR boxes may sit inside the ink of a wide Han character, so each side moves out until it meets
// white paper, at most this share of the page width.
const REACH = 0.01
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
const MAX_REDRAWN_BYTES = 5_000_000
// Rounding a small crop to whole pixels moves its shape about this much.
const SHAPE_SLACK = 0.02
// White needed to stop, in pixels at 288 ppi: strokes inside one character stand close sideways, a table rule stands close below.
const SIDE_GAP = 4
const LINE_GAP = 1
const GAP_DENSITY = 288
// Darker than this is ink or a tinted background; a white box on either would show.
const PAPER = 240
// Paper given up must be whiter than a tint, in every colour; specks of a scan go down to 246 (南开 2026-m2).
const BLANK = 246
// The mark as printed: 「微信公众号 IAI English」, or 「IAI English」 alone.
const MARK = /(?:(?:微信)?公众号)?IAIEnglish|(?:微信)?公众号/gu
const valid = box => box && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(box[key]) && box[key] >= 0)
  && box.width > 0 && box.height > 0 && box.x + box.width <= 1 && box.y + box.height <= 1
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const holds = (box, { region }) => {
  const x = region.x + region.width / 2, y = region.y + region.height / 2
  return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height
}
const same = (a, b) => ['x', 'y', 'width', 'height'].every(key => a[key] === b[key])
const texts = observations => observations.map(entry => entry.text)
const sameList = (left, right) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())

// Runs of whole OCR words on one line that spell the mark.
function markRuns(observations) {
  const runs = []
  for (let start = 0; start < observations.length; start += 1) {
    let text = ''
    const run = []
    for (const entry of observations.slice(start)) {
      const last = run.at(-1)?.region
      if (last && (Math.abs(entry.region.y + entry.region.height / 2 - last.y - last.height / 2) > last.height || entry.region.x < last.x)) break
      text += entry.text
      run.push(entry)
      if (text.length > 15) break
      if (text.replace(MARK, '') === '') runs.push([...run])
    }
  }
  // The longest reading of the same words.
  return runs.filter(run => !runs.some(other => other.length > run.length && run.every(entry => other.includes(entry))))
}

/** Whether OCR read a publisher's mark anywhere on this page. */
export const pageHoldsMark = (evidence, { documentId, page }) => markRuns(evidence.documents
  .find(entry => entry.documentId === documentId)?.pages.find(entry => entry.page === page)?.observations ?? []).length > 0

// The pictures placed on a page, largest first: resolution, and printed size in inches.
export function pagePictures(pdfBytes, page) {
  const poppler = (tool, ...flags) => execFileSync(tool, [...flags, '-f', String(page), '-l', String(page), '-'], { input: pdfBytes, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
  const [, wide, high] = /size:\s+([\d.]+) x ([\d.]+) pts/u.exec(poppler('pdfinfo')) ?? []
  const pictures = poppler('pdfimages', '-list').split('\n').slice(2).map(line => line.trim().split(/\s+/u)).filter(cells => cells[2] === 'image')
    .map(cells => ({ pixels: cells[3] * cells[4], x: Number(cells[12]), y: Number(cells[13]), width: cells[3] / cells[12], height: cells[4] / cells[13] }))
    .sort((a, b) => b.pixels - a.pixels)
  return { width: wide / 72, height: high / 72, pictures }
}

// The resolution of the scan that fills the page, so a cut keeps every printed dot and adds none. A page
// drawn as vectors has none of its own, even with a small picture placed on it.
export function scanDensity({ width, height, pictures: [scan] }) {
  return scan && scan.width * scan.height >= width * height * SCAN_SHARE ? Math.round(Math.max(scan.x, scan.y)) : null
}

export function pageDensity(pdfBytes, page) {
  const own = scanDensity(pagePictures(pdfBytes, page)) ?? DRAWN_DENSITY
  return Number.isFinite(own) && own >= 72 ? Math.min(MAX_DENSITY, own) : DRAWN_DENSITY
}

// One word's box can reach down to the rule below the line, so the walk starts from the middle height of
// the words and moves out to white from there.
function lineBox(run) {
  const { x, width } = unionRegion(run)
  const middle = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const y = middle(run.map(({ region }) => region.y))
  return { x, width, y, height: middle(run.map(({ region }) => region.y + region.height)) - y }
}

// Ink of these words outside the painted box would stay on the page. Only a rule may stand there, and a rule
// runs on past the box on both sides.
function leavesInk(words, { x, y, width, height }, { gray, width: across, height: down }) {
  const inked = (px, py) => px >= 0 && py >= 0 && px < across && py < down && gray[py * across + px] <= PAPER
  return words.some(([x1, y1, x2, y2]) => {
    for (let row = Math.max(0, y1); row <= Math.min(down - 1, y2); row += 1) {
      if ((row >= y && row <= y + height) || (inked(x - 1, row) && inked(x + width + 1, row))) continue
      for (let px = x1; px <= x2; px += 1) if (inked(px, row)) return true
    }
    return false
  })
}

const inPixels = ([x1, y1, x2, y2]) => ({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 })

// Moves each side of the words' box out to the first stretch of white; null when none is near.
function whiteEdges([x1, y1, x2, y2], { gray, width, height, reach, density }) {
  const white = (x, y) => x < 0 || y < 0 || x >= width || y >= height || gray[y * width + x] > PAPER
  const line = (from, to, test) => { for (let at = from; at <= to; at += 1) if (!test(at)) return false; return true }
  const [sideGap, lineGap] = [SIDE_GAP, LINE_GAP].map(gap => Math.max(1, Math.round(gap * density / GAP_DENSITY)))
  const walk = (edge, step, room, clear) => {
    for (let moved = 0; moved <= reach; moved += 1) {
      if (line(1, room, gap => clear(edge + step * (moved + gap)))) return edge + step * moved
    }
    return null
  }
  const left = walk(x1, -1, sideGap, x => line(y1, y2, y => white(x, y))), right = walk(x2, 1, sideGap, x => line(y1, y2, y => white(x, y)))
  if (left === null || right === null) return null
  const top = walk(y1, -1, lineGap, y => line(left, right, x => white(x, y))), bottom = walk(y2, 1, lineGap, y => line(left, right, x => white(x, y)))
  if (top === null || bottom === null) return null
  // The rows above and below were not known when the sides were walked: a rule running through shows here.
  if (!line(top - 1, bottom + 1, y => white(left - 1, y) && white(right + 1, y))) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Where a cut of this range is kept; `boxes` are the marks painted over. */
export const cleanPicturePath = (mediaId, crop, boxes = []) => `materialization/media/${mediaId.replaceAll(':', '__')}--clean-${digestJson([crop, boxes]).slice(7, 15)}.png`

// Lecture notes name places on the figure: text boxes, or the parts of a figure block (BUB-619).
const pointsInside = media => Boolean(media.textRegions || media.figureBlock)

function notCut(media) {
  if (media?.usage !== 'content' || media.kind !== 'figure' || media.extraction?.kind !== 'pdf_crop') return '这张图不是从原卷 PDF 截的'
  // A redrawn picture was checked against the page by hand; nothing here quietly replaces it.
  if (media.displayVariant && media.displayVariant.generator !== 'page-crop') return '这张图已经有核对过的重画版，不再替换'
  // An earlier cut may have changed the shape and the printed width with it, and its range is not on record.
  // The import's own cut has the frame of the figure and no mark painted over, so nothing is lost with it.
  return media.displayVariant && media.displayVariant.path !== cleanPicturePath(media.mediaId, media.extraction.region) ? '这张图已经重截过，形状和印出的宽度可能变了，交人工' : null
}

function sealedPage(materialization, documentId, sourceBytes) {
  const document = materialization.documents.find(entry => entry.documentId === documentId)
  const pdfBytes = new Uint8Array(sourceBytes(document))
  return sha256(pdfBytes) === document.sha256 ? pdfBytes : null
}

// Whether the page is plain white wherever the old range reaches past the new one, sideways or up and down. Counted on the pixels of the
// whole page, rounded as `rasterPdfRegion` rounds a cut, so the two ranges share one grid.
function leavesOnlyWhite({ pdfBytes, page, old, crop, sideways, upright, density }) {
  const { bytes, pixelWidth, pixelHeight } = rasterPdfRegion({ pdfBytes, page, region: { x: 0, y: 0, width: 1, height: 1 }, density })
  // Start and size may both round up, one pixel past the page; the cut ends at the page.
  const onPage = ({ x, y, width, height }) => {
    const [left, top] = [Math.round(x * pixelWidth), Math.round(y * pixelHeight)]
    return { x: left, y: top, width: Math.min(Math.round(width * pixelWidth), pixelWidth - left), height: Math.min(Math.round(height * pixelHeight), pixelHeight - top) }
  }
  const [from, kept] = [old, crop].map(onPage)
  // The darkest of the three colours: pale yellow is as light as paper in grey.
  const darkest = execFileSync('magick', ['png:-', '-crop', `${from.width}x${from.height}+${from.x}+${from.y}`, '+repage', '-background', 'white', '-alpha', 'remove', '-alpha', 'off',
    '-colorspace', 'sRGB', '-type', 'TrueColor', '-separate', '-evaluate-sequence', 'Min', '-depth', '8', 'gray:-'], { input: bytes, maxBuffer: 200 * 1024 * 1024 })
  if (darkest.length !== from.width * from.height) throw new Error('原图范围的像素数和算出来的不同')
  return darkest.every((value, at) => {
    const x = from.x + at % from.width, y = from.y + Math.floor(at / from.width)
    return value >= BLANK || ((!sideways || (x >= kept.x && x < kept.x + kept.width)) && (!upright || (y >= kept.y && y < kept.y + kept.height)))
  })
}

// The range a new picture covers. It keeps the old figure and names every word it brings in or leaves out.
// A measured option picture fills the box measured on the page (readingFigureOptions.mjs), whatever its shape.
const measuredOption = (node, mediaId) => Boolean(node && typeof node === 'object' && (node.figureLayout && node.options?.some(option => option.figure?.mediaId === mediaId)
  || Object.values(node).some(child => measuredOption(child, mediaId))))

function newRange({ materialization, sourceBytes, media, evidence, region, added, dropped }) {
  const { documentId, page, region: old } = media.extraction
  const crop = region ?? old
  if (!same(crop, old) && measuredOption(materialization.groups, media.mediaId)) return { reason: '选项图的位置和大小照原卷量过，换范围会拉扁，交人工' }
  const observations = evidence?.documents.find(entry => entry.documentId === documentId)?.pages.find(entry => entry.page === page)?.observations
  if (!observations) return { reason: '这份卷没有封存 OCR 证据，证明不了图里的字' }
  const gained = texts(observations.filter(entry => holds(crop, entry) && !holds(old, entry)))
  const lost = texts(observations.filter(entry => holds(old, entry) && !holds(crop, entry)))
  if (!sameList(gained, added)) return { reason: `重截多带进来的字，对着原页核过再写进 detail.added：${gained.join(' ')}` }
  if (!sameList(lost, dropped)) return { reason: `重截去掉的字，对着原页核过再写进 detail.dropped：${lost.join(' ')}` }
  // One edge may give up a stray line, or any width of white paper; the drawing itself stays.
  const kept = Math.min(old.x + old.width, crop.x + crop.width) - Math.max(old.x, crop.x)
  const keptDown = Math.min(old.y + old.height, crop.y + crop.height) - Math.max(old.y, crop.y)
  if (kept <= 0 || keptDown <= 0) return { reason: '重截的范围没有包住原来这张图' }
  const sideways = kept < old.width * 0.95, upright = keptDown < old.height * 0.95
  if (sideways || upright) {
    const pdfBytes = sealedPage(materialization, documentId, sourceBytes)
    if (!pdfBytes) return { reason: '原卷 PDF 和材料里登记的不同' }
    const density = Math.max(media.extraction.density ?? 0, pageDensity(pdfBytes, page))
    if (!leavesOnlyWhite({ pdfBytes, page, old, crop, sideways, upright, density })) return { reason: '重截的范围没有包住原来这张图：去掉的地方在原卷上有墨迹' }
  }
  return { crop, observations }
}

const rangeNotes = ({ added, dropped }) => [added.length && `重截补回的字：${added.join(' ')}`, dropped.length && `重截去掉的字：${dropped.join(' ')}`]

// A wider cut keeps the printed size of the drawing, up to the width of the column; says so when it cannot.
function keepPrintedSize(media, crop) {
  if (!media.presentation?.widthRatio || same(crop, media.extraction.region)) return null
  const ratio = Number((media.presentation.widthRatio * crop.width / media.extraction.region.width).toFixed(4))
  media.presentation.widthRatio = Math.min(1, ratio)
  return ratio > 1 ? `放宽后超过栏宽，画面印出来是原来的 ${Math.round(100 / ratio)}%` : null
}

// No dates in the file, so the same picture gives the same bytes.
const shrinkPicture = (bytes, width) => execFileSync('magick', ['png:-', '-filter', 'Lanczos', '-resize', `${width}x`, '-strip', '-define', 'png:exclude-chunks=date,time',
  '-define', 'png:compression-level=9', 'png:-'], { input: bytes, maxBuffer: 50 * 1024 * 1024 })

// A picture redrawn outside the pipeline: the exact file the Owner saw, in the shape of the figure, or of the wider range it names.
function planRedrawnPicture({ materialization, evidence, sourceBytes, redrawnBytes }, { mediaId, reason, redrawn, region, added = [], dropped = [], eraseMark, ownerRef }) {
  if (eraseMark) return { reason: '换重画图时不盖标记，分开写' }
  if (region && !valid(region)) return { reason: '重画图的范围写得不对' }
  if (!(typeof ownerRef === 'string' && ownerRef.trim())) return { reason: '重画图要先给 Owner 看前后对照，点头后把依据写进 detail.ownerRef' }
  const next = structuredClone(materialization)
  const media = next.media.find(entry => entry.mediaId === mediaId)
  const refused = notCut(media)
  if (refused) return { reason: refused }
  if (pointsInside(media)) return { reason: '讲评按位置指着图里的字，换重画图可能错位，交人工' }
  let bytes
  try { bytes = redrawnBytes(redrawn.file) } catch { return { reason: `重画图读不到：${redrawn.file}` } }
  if (sha256(bytes) !== redrawn.sha256) return { reason: '重画图和 Owner 看过的那份不是同一个文件' }
  if (bytes.byteLength > MAX_REDRAWN_BYTES) return { reason: '重画图超过 5 MB' }
  if (!Buffer.from(bytes).subarray(0, 8).equals(PNG_SIGNATURE)) return { reason: '重画图要用 PNG' }
  let width, height
  // Decodes every pixel, so a file cut short is found here.
  try { [width, height] = execFileSync('magick', ['png:-', '-regard-warnings', '-format', '%w %h', 'info:'], { input: bytes, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).split(' ').map(Number) } catch { return { reason: '重画图读取时有警告，或文件坏了' } }
  const { pixelWidth, pixelHeight } = media
  if (!(pixelWidth > 0 && pixelHeight > 0)) return { reason: '材料里没有原图的像素尺寸，比不了形状' }
  const old = media.extraction.region
  const [wide, high] = region ? [pixelWidth * region.width / old.width, pixelHeight * region.height / old.height] : [pixelWidth, pixelHeight]
  if (Math.abs(width / height / (wide / high) - 1) > SHAPE_SLACK) return { reason: '重画图的长宽比和原图不同，会变形' }
  if (width < wide) return { reason: '重画图比原图还小' }
  const range = newRange({ materialization, sourceBytes, media, evidence, region, added, dropped })
  if (range.reason) return range
  // Every picture travels inside the review of the paper, at most 8 MB in all; past MAX_DENSITY print shows nothing more.
  const pdfBytes = sealedPage(materialization, media.extraction.documentId, sourceBytes)
  if (!pdfBytes) return { reason: '原卷 PDF 和材料里登记的不同' }
  const most = Math.round(range.crop.width * pagePictures(pdfBytes, media.extraction.page).width * MAX_DENSITY)
  const shrunk = width > most * (1 + SHAPE_SLACK) && `按印出的尺寸从 ${width} 像素宽缩到 ${most}（${MAX_DENSITY} ppi），画面不变；原文件 ${redrawn.sha256}`
  if (shrunk) bytes = shrinkPicture(bytes, most)
  const shown = sha256(bytes)
  const capped = keepPrintedSize(media, range.crop)
  const path = `materialization/media/${mediaId.replaceAll(':', '__')}--redrawn-${shown.slice(7, 15)}.png`
  media.displayVariant = { path, sha256: shown, byteLength: bytes.byteLength, generator: 'codex-cli', textCheck: 'verified' }
  return { materialization: next, path, bytes, basis: [`原卷第 ${media.extraction.page} 页：${reason}（重画图，Owner 批准：${ownerRef}）`, ...rangeNotes({ added, dropped }), capped, shrunk].filter(Boolean).join('；') }
}

/**
 * detail: { mediaId, reason, region?, added?, dropped?, eraseMark?, ownerRef? }, region as shares of the page;
 * or { mediaId, reason, redrawn: { file, sha256 }, ownerRef, region?, added?, dropped? }.
 */
export function planCleanPicture({ materialization, evidence, sourceBytes, redrawnBytes }, finding) {
  const { mediaId, reason, region, added = [], dropped = [], eraseMark = false, ownerRef } = finding.detail ?? {}
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if (finding.detail.redrawn) return planRedrawnPicture({ materialization, evidence, sourceBytes, redrawnBytes }, finding.detail)
  if ((!region && eraseMark !== true) || (region && !valid(region))) return { reason: '没写明重截的范围，也没说要盖掉标记' }
  if (eraseMark && !(typeof ownerRef === 'string' && ownerRef.trim())) return { reason: '盖标记要先给 Owner 看前后对照，点头后把依据写进 detail.ownerRef' }
  const next = structuredClone(materialization)
  const media = next.media.find(entry => entry.mediaId === mediaId)
  const refused = notCut(media)
  if (refused) return { reason: refused }
  if (pointsInside(media) && region && !same(region, media.extraction.region)) return { reason: '讲评按位置指着图里的字，换范围会错位，交人工' }
  const { documentId, page, density: before = 0 } = media.extraction
  const range = newRange({ materialization, sourceBytes, media, evidence, region, added, dropped })
  if (range.reason) return range
  const { crop, observations } = range

  const runs = eraseMark ? markRuns(observations.filter(entry => overlaps(entry.region, crop))) : []
  if (eraseMark && !runs.length) return { reason: '图里没有 OCR 读出来的公众号标记，盖不准，交人工' }
  const pdfBytes = sealedPage(next, documentId, sourceBytes)
  if (!pdfBytes) return { reason: '原卷 PDF 和材料里登记的不同' }
  const density = Math.max(before, pageDensity(pdfBytes, page))
  const raster = rasterPdfRegion({ pdfBytes, page, region: crop, density })
  const pixels = ({ x, y, width, height }) => [[x - crop.x, crop.width, raster.pixelWidth], [y - crop.y, crop.height, raster.pixelHeight],
    [x + width - crop.x, crop.width, raster.pixelWidth], [y + height - crop.y, crop.height, raster.pixelHeight]]
    .map(([offset, size, count]) => Math.round(offset / size * count))
  const boxes = []
  if (runs.length) {
    const gray = execFileSync('magick', ['png:-', '-background', 'white', '-alpha', 'remove', '-colorspace', 'gray', '-depth', '8', 'gray:-'], { input: raster.bytes, maxBuffer: 200 * 1024 * 1024 })
    const reach = Math.round(REACH / crop.width * raster.pixelWidth)
    for (const run of runs) {
      // Something OCR did not read may stand in a wide gap between two words of the mark.
      const words = run.map(entry => pixels(entry.region))
      if (words.some(([x1], index) => index && x1 - words[index - 1][2] > words[index - 1][3] - words[index - 1][1])) return { reason: `标记「${texts(run).join(' ')}」中间隔得太开，可能夹着别的东西，交人工` }
      const box = whiteEdges(pixels(lineBox(run)), { gray, width: raster.pixelWidth, height: raster.pixelHeight, reach, density })
      if (box && leavesInk(words, box, { gray, width: raster.pixelWidth, height: raster.pixelHeight })) return { reason: `标记「${texts(run).join(' ')}」高低不齐，一个框盖不全，交人工` }
      if (!box) return { reason: `标记「${texts(run).join(' ')}」连着图上别的东西，盖不准，交人工` }
      const hit = observations.filter(entry => !run.includes(entry) && holds(box, { region: inPixels(pixels(entry.region)) }))
      if (hit.length) return { reason: `标记贴着别的字，盖掉会伤到：${texts(hit).join(' ')}` }
      boxes.push(box)
    }
  }
  const bytes = execFileSync('magick', ['png:-', '-background', 'white', '-alpha', 'remove', '-alpha', 'off', '-fill', 'white',
    ...boxes.flatMap(({ x, y, width, height }) => ['-draw', `rectangle ${x},${y} ${x + width},${y + height}`]),
    '-colorspace', 'sRGB', '-define', 'png:exclude-chunks=tEXt,zTXt,iTXt,tIME', 'png24:-'], { input: raster.bytes, maxBuffer: 50 * 1024 * 1024 })
  const path = cleanPicturePath(mediaId, crop, boxes)
  media.displayVariant = { path, sha256: sha256(bytes), byteLength: bytes.byteLength, generator: 'page-crop', textCheck: 'verified' }
  const capped = keepPrintedSize(media, crop)
  return { materialization: next, path, bytes, basis: [`原卷第 ${page} 页：${reason}`, ...rangeNotes({ added, dropped }), capped, runs.length && `盖掉的标记：${runs.map(run => texts(run).join(' ')).join('、')}（Owner 批准：${ownerRef}）`].filter(Boolean).join('；') }
}
