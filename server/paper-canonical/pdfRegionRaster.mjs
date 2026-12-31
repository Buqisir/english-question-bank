import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { contentKey, contentReuseActive, reuseByContent } from './contentReuse.mjs'

const maxBuffer = 50 * 1024 * 1024

function normalizedRegion(region) {
  return Boolean(
    region
    && ['x', 'y', 'width', 'height'].every((key) =>
      typeof region[key] === 'number' && Number.isFinite(region[key]))
    && region.x >= 0
    && region.y >= 0
    && region.width > 0
    && region.height > 0
    && region.x + region.width <= 1
    && region.y + region.height <= 1,
  )
}

let kept = null
/**
 * Within `run`, the same PDF bytes, page, region, density and limits are drawn once.
 * Only for a process that prepares one paper: `kept` is shared by everything running meanwhile.
 */
export async function withPdfRegionsKept(run) {
  const previous = kept
  kept = new Map()
  try { return await run() } finally { kept = previous }
}

export function rasterPdfRegion(input) {
  if (!kept || !(input.pdfBytes instanceof Uint8Array)) return drawPdfRegion(input)
  const { pdfBytes, page, region, density, resourceLimits } = input
  const key = JSON.stringify([sha256(pdfBytes), page,
    region?.x, region?.y, region?.width, region?.height, density, resourceLimits])
  if (!kept.has(key)) kept.set(key, drawPdfRegion(input))
  const drawn = kept.get(key)
  return { ...drawn, bytes: new Uint8Array(drawn.bytes) }
}

// Optional limits leave historical question-source recipes unchanged.
function drawPdfRegion({ pdfBytes, page, region, density = 300, resourceLimits = null }) {
  if (!(pdfBytes instanceof Uint8Array) || pdfBytes.byteLength === 0) {
    throw new Error('PDF region raster requires non-empty PDF bytes')
  }
  if (!Number.isInteger(page) || page < 1) {
    throw new Error('PDF region raster requires a positive page number')
  }
  if (!Number.isInteger(density) || density < 72 || density > 600) {
    throw new Error('PDF region raster density must be an integer from 72 through 600')
  }
  if (!normalizedRegion(region)) {
    throw new Error('PDF region raster requires a normalized region inside 0..1')
  }

  const fail = (suffix, message) => {
    throw Object.assign(new Error(message), { code: `PDF_REGION_RASTER_${suffix}` })
  }
  if (resourceLimits && ['maxPagePixels', 'maxPageDimension', 'timeoutMs']
    .some(key => !Number.isSafeInteger(resourceLimits[key]) || resourceLimits[key] < 1)) {
    fail('LIMIT', 'PDF raster budgets must be positive safe integers')
  }
  const deadline = resourceLimits ? performance.now() + resourceLimits.timeoutMs : null
  const run = (tool, args, options = {}) => {
    if (!resourceLimits) return execFileSync(tool, args, { maxBuffer, ...options })
    const remaining = Math.floor(deadline - performance.now())
    if (remaining < 1) fail('TIMEOUT', 'PDF region raster exceeded its total subprocess time budget')
    try {
      return execFileSync(tool, args, { maxBuffer: 64 * 1024, timeout: remaining,
        killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'], ...options })
    } catch (error) {
      fail(error.code === 'ETIMEDOUT' ? 'TIMEOUT' : 'FAILED', `Bounded PDF region raster subprocess failed: ${tool}`)
    }
  }
  const checkPage = (width, height) => {
    if (resourceLimits && (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)
      || width < 1 || height < 1 || width > resourceLimits.maxPageDimension
      || height > resourceLimits.maxPageDimension || width * height > resourceLimits.maxPagePixels)) {
      fail('LIMIT', 'PDF page exceeds the reference raster dimension or pixel budget')
    }
  }
  // Q16-HDRI RGBA uses 16 bytes/pixel. PNG32 encoding can clone the crop,
  // so bound three caches (page + full-page crop + encoder copy) by the
  // existing page budget, plus 16 MiB for cache metadata/alignment.
  // The reference ceiling is 749 MiB;
  // disk spill remains disabled and all native deadlines stay unchanged.
  const cacheBytes = resourceLimits ? 3 * 16 * Math.min(resourceLimits.maxPagePixels,
    resourceLimits.maxPageDimension ** 2) + 16 * 1024 * 1024 : 0
  if (!Number.isSafeInteger(cacheBytes)) fail('LIMIT', 'PDF raster cache budget exceeds safe integer bounds')
  const cacheLimit = `${Math.ceil(cacheBytes / (1024 * 1024))}MiB`
  const magickLimits = resourceLimits
    ? ['-limit', 'memory', cacheLimit, '-limit', 'map', cacheLimit, '-limit', 'disk', '0',
      '-limit', 'thread', '1', '-limit', 'time', '10'] : []
  const temp = mkdtempSync(path.join(tmpdir(), 'eqb-pdf-region-raster-'))
  try {
    const sourcePath = path.join(temp, 'source.pdf')
    const pagePrefix = path.join(temp, 'page')
    const pagePath = `${pagePrefix}.png`
    writeFileSync(sourcePath, pdfBytes)
    if (resourceLimits) {
      const info = run('pdfinfo', ['-f', String(page), '-l', String(page), '-box', sourcePath],
        { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
      // pdftoppm defaults to the MediaBox, not the potentially smaller CropBox.
      const box = info.match(/^\s*(?:Page\s+\d+\s+)?MediaBox:\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*$/m)?.slice(1).map(Number)
      if (!box || box.some(value => !Number.isFinite(value)) || box[2] <= box[0] || box[3] <= box[1]) {
        fail('PAGE_INVALID', 'PDF page has no finite positive MediaBox')
      }
      // pdfinfo rounds points to two decimals. One extra pixel bounds that
      // rounding error; rotation swaps axes without changing either budget.
      checkPage(Math.ceil((box[2] - box[0]) * density / 72) + 1,
        Math.ceil((box[3] - box[1]) * density / 72) + 1)
    }
    const drawPage = () => run('pdftoppm', [
      '-f', String(page),
      '-l', String(page),
      '-singlefile',
      '-r', String(density),
      '-png', sourcePath, pagePrefix,
    ])
    // Several pictures are often cut from one page. A crop with its own time budget still draws the page itself.
    if (resourceLimits || !contentReuseActive()) drawPage()
    else writeFileSync(pagePath, reuseByContent('pdf-page', () => contentKey([page, density], [pdfBytes]), () => {
      drawPage()
      return readFileSync(pagePath)
    }, { keep: 1 }))
    const [pageWidth, pageHeight] = run(
      'magick', ['identify', ...magickLimits, '-format', '%w,%h', pagePath], {
        encoding: 'utf8',
      },
    ).split(',').map(Number)
    checkPage(pageWidth, pageHeight)
    const geometry = `${Math.round(region.width * pageWidth)}x${Math.round(region.height * pageHeight)}+${Math.round(region.x * pageWidth)}+${Math.round(region.y * pageHeight)}`
    // File-backed native I/O avoids stdin spool hangs on large scanned pages.
    const cropPath = path.join(temp, 'crop.png')
    run('magick', [
      ...magickLimits, pagePath, '-crop', geometry, '+repage',
      // Exclude both binary time and date:* text, retaining color and density.
      '-define', 'png:exclude-chunks=tEXt,zTXt,iTXt,tIME', `png32:${cropPath}`,
    ])
    const bytes = new Uint8Array(readFileSync(cropPath))
    const [pixelWidth, pixelHeight] = run(
      'magick', ['identify', ...magickLimits, '-format', '%w,%h', cropPath], {
        encoding: 'utf8',
      },
    ).split(',').map(Number)
    return {
      bytes,
      pixelWidth,
      pixelHeight,
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
