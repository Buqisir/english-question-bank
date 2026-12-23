// V2 (BUB-616): a figure whose crop carries another publisher's mark, or cuts off part of the
// drawing, gets a display version cut again from the same sealed page. The original crop stays as
// evidence. Nothing is drawn. The command finds the mark itself in the sealed OCR and paints only
// those words white; a new edge names every word it brings in or leaves out.
import { execFileSync } from 'node:child_process'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { rasterPdfRegion } from '../../server/paper-canonical/pdfRegionRaster.mjs'
import { unionRegion } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'

export const CLEAN_PICTURE_RULE = 'V2.clean-picture'
const DRAWN_DENSITY = 300
const MAX_DENSITY = 600
// OCR boxes may sit inside the ink of a wide Han character, so each side moves out until it meets
// white paper, at most this share of the page width.
const REACH = 0.01
// White needed to stop, in pixels at 288 ppi: strokes inside one character stand close sideways, a table rule stands close below.
const SIDE_GAP = 4
const LINE_GAP = 1
const GAP_DENSITY = 288
// Darker than this is ink or a tinted background; a white box on either would show.
const PAPER = 240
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

// The resolution of the scan that fills the page, so a cut keeps every printed dot and adds none; a page
// drawn as vectors has none of its own.
export function pageDensity(pdfBytes, page) {
  const listed = execFileSync('pdfimages', ['-list', '-f', String(page), '-l', String(page), '-'], { input: pdfBytes, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
  const images = listed.split('\n').slice(2).map(line => line.trim().split(/\s+/u)).filter(cells => cells[2] === 'image')
    .map(cells => ({ pixels: cells[3] * cells[4], x: Number(cells[12]), y: Number(cells[13]) }))
  const scan = images.sort((a, b) => b.pixels - a.pixels)[0]
  const own = scan ? Math.round(Math.max(scan.x, scan.y)) : DRAWN_DENSITY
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

/** detail: { mediaId, reason, region?, added?, dropped?, eraseMark? }; region as shares of the page. */
export function planCleanPicture({ materialization, evidence, sourceBytes }, finding) {
  const { mediaId, reason, region, added = [], dropped = [], eraseMark = false } = finding.detail ?? {}
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if ((!region && eraseMark !== true) || (region && !valid(region))) return { reason: '没写明重截的范围，也没说要盖掉标记' }
  const next = structuredClone(materialization)
  const media = next.media.find(entry => entry.mediaId === mediaId)
  if (media?.usage !== 'content' || media.kind !== 'figure' || media.extraction?.kind !== 'pdf_crop') return { reason: '这张图不是从原卷 PDF 截的' }
  if (media.textRegions && region && !same(region, media.extraction.region)) return { reason: '讲评按位置指着图里的字，换范围会错位，交人工' }
  // A redrawn picture was checked against the page by hand; a new cut would quietly replace it.
  if (media.displayVariant && media.displayVariant.generator !== 'page-crop') return { reason: '这张图已经有核对过的重画版，不再重截' }
  const { documentId, page, region: old } = media.extraction
  const crop = region ?? old
  const observations = evidence?.documents.find(entry => entry.documentId === documentId)?.pages.find(entry => entry.page === page)?.observations
  if (!observations) return { reason: '这份卷没有封存 OCR 证据，证明不了图里的字' }
  const gained = texts(observations.filter(entry => holds(crop, entry) && !holds(old, entry)))
  const lost = texts(observations.filter(entry => holds(old, entry) && !holds(crop, entry)))
  if (!sameList(gained, added)) return { reason: `重截多带进来的字，对着原页核过再写进 detail.added：${gained.join(' ')}` }
  if (!sameList(lost, dropped)) return { reason: `重截去掉的字，对着原页核过再写进 detail.dropped：${lost.join(' ')}` }
  // One edge may give up a stray line; the drawing itself stays.
  const kept = Math.min(old.x + old.width, crop.x + crop.width) - Math.max(old.x, crop.x)
  const keptDown = Math.min(old.y + old.height, crop.y + crop.height) - Math.max(old.y, crop.y)
  if (kept < old.width * 0.95 || keptDown < old.height * 0.95) return { reason: '重截的范围没有包住原来这张图' }

  const runs = eraseMark ? markRuns(observations.filter(entry => overlaps(entry.region, crop))) : []
  if (eraseMark && !runs.length) return { reason: '图里没有 OCR 读出来的公众号标记，盖不准，交人工' }
  const document = next.documents.find(entry => entry.documentId === documentId)
  const pdfBytes = new Uint8Array(sourceBytes(document))
  if (sha256(pdfBytes) !== document.sha256) return { reason: '原卷 PDF 和材料里登记的不同' }
  const density = pageDensity(pdfBytes, page)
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
      if (!box) return { reason: `标记「${texts(run).join(' ')}」连着图上别的东西，盖不准，交人工` }
      const hit = observations.filter(entry => !run.includes(entry) && holds(box, { region: inPixels(pixels(entry.region)) }))
      if (hit.length) return { reason: `标记贴着别的字，盖掉会伤到：${texts(hit).join(' ')}` }
      boxes.push(box)
    }
  }
  const bytes = execFileSync('magick', ['png:-', '-background', 'white', '-alpha', 'remove', '-alpha', 'off', '-fill', 'white',
    ...boxes.flatMap(({ x, y, width, height }) => ['-draw', `rectangle ${x},${y} ${x + width},${y + height}`]),
    '-colorspace', 'sRGB', '-define', 'png:exclude-chunks=tEXt,zTXt,iTXt,tIME', 'png24:-'], { input: raster.bytes, maxBuffer: 50 * 1024 * 1024 })
  const path = `materialization/media/${mediaId.replaceAll(':', '__')}--clean-${digestJson([crop, boxes]).slice(7, 15)}.png`
  media.displayVariant = { path, sha256: sha256(bytes), byteLength: bytes.byteLength, generator: 'page-crop', textCheck: 'verified' }
  // A wider cut keeps the printed size of the drawing.
  if (region && media.presentation?.widthRatio) {
    media.presentation.widthRatio = Math.min(1, Number((media.presentation.widthRatio * crop.width / old.width).toFixed(4)))
  }
  return { materialization: next, path, bytes, basis: [`原卷第 ${page} 页：${reason}`, added.length && `重截补回的字：${added.join(' ')}`,
    dropped.length && `重截去掉的字：${dropped.join(' ')}`, runs.length && `盖掉的标记：${runs.map(run => texts(run).join(' ')).join('、')}`].filter(Boolean).join('；') }
}
