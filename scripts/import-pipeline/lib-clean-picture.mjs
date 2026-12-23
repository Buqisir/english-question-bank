// V2 (BUB-616): a figure whose crop carries another publisher's mark, or cuts off part of the
// drawing, gets a display version cut again from the same sealed page. The original crop stays as
// evidence. Nothing is drawn: the only change allowed is white over words OCR read as that mark.
import { execFileSync } from 'node:child_process'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { rasterPdfRegion } from '../../server/paper-canonical/pdfRegionRaster.mjs'

export const CLEAN_PICTURE_RULE = 'V2.clean-picture'
const DENSITY = 288
const MARK_WORD = /^[^\p{L}\p{N}]*(?:微|信|公|众|号|微信|公众|公众号|微信公众号|IAI|English|IAIEnglish)*[^\p{L}\p{N}]*$/u
const valid = box => box && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(box[key]) && box[key] >= 0)
  && box.width > 0 && box.height > 0 && box.x + box.width <= 1 && box.y + box.height <= 1
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** detail: { mediaId, reason, region?, erase?: [box] }, boxes as shares of the page. */
export function planCleanPicture({ materialization, evidence, sourceBytes }, finding) {
  const { mediaId, reason, region, erase = [] } = finding.detail ?? {}
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if ((!region && !erase.length) || ![...(region ? [region] : []), ...erase].every(valid)) return { reason: '没写明重截的范围或要盖掉的标记' }
  const next = structuredClone(materialization)
  const media = next.media.find(entry => entry.mediaId === mediaId)
  if (media?.usage !== 'content' || media.kind !== 'figure' || media.extraction?.kind !== 'pdf_crop') return { reason: '这张图不是从原卷 PDF 截的' }
  const { documentId, page } = media.extraction
  const crop = region ?? media.extraction.region
  if (!overlaps(crop, media.extraction.region)) return { reason: '重截的范围不在原来这张图上' }
  const observations = evidence?.documents.find(entry => entry.documentId === documentId)?.pages.find(entry => entry.page === page)?.observations
  if (!observations) return { reason: '这份卷没有封存 OCR 证据，证明不了盖掉的是标记' }
  for (const box of erase) {
    const under = observations.filter(entry => overlaps(entry.region, box))
    const other = under.filter(entry => !MARK_WORD.test(entry.text))
    if (!under.length || other.length) return { reason: `要盖掉的地方不只是标记：${other.map(entry => entry.text).join(' ') || '没读到字'}` }
  }
  const document = next.documents.find(entry => entry.documentId === documentId)
  const pdfBytes = new Uint8Array(sourceBytes(document))
  if (sha256(pdfBytes) !== document.sha256) return { reason: '原卷 PDF 和材料里登记的不同' }
  const raster = rasterPdfRegion({ pdfBytes, page, region: crop, density: DENSITY })
  const inCrop = box => [[box.x - crop.x, crop.width, raster.pixelWidth], [box.y - crop.y, crop.height, raster.pixelHeight],
    [box.x + box.width - crop.x, crop.width, raster.pixelWidth], [box.y + box.height - crop.y, crop.height, raster.pixelHeight]]
    .map(([offset, size, pixels]) => Math.round(offset / size * pixels))
  const bytes = execFileSync('magick', ['png:-', '-background', 'white', '-alpha', 'remove', '-alpha', 'off', '-fill', 'white',
    ...erase.flatMap(box => { const [x1, y1, x2, y2] = inCrop(box); return ['-draw', `rectangle ${x1},${y1} ${x2},${y2}`] }),
    '-colorspace', 'sRGB', '-define', 'png:exclude-chunks=tEXt,zTXt,iTXt,tIME', 'png24:-'], { input: raster.bytes, maxBuffer: 50 * 1024 * 1024 })
  const path = `materialization/media/${mediaId.replaceAll(':', '__')}--clean-${digestJson([crop, erase]).slice(7, 15)}.png`
  media.displayVariant = { path, sha256: sha256(bytes), byteLength: bytes.byteLength, generator: 'page-crop', textCheck: 'verified' }
  // A wider cut keeps the printed size of the drawing.
  if (region && media.presentation?.widthRatio) {
    media.presentation.widthRatio = Math.min(1, Number((media.presentation.widthRatio * crop.width / media.extraction.region.width).toFixed(4)))
  }
  return { materialization: next, path, bytes, basis: `原卷第 ${page} 页：${reason}` }
}
