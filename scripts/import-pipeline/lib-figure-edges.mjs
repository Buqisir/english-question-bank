// BUB-635: of 197 published figures, 10 were cut by a frame drawn too narrow. When the drawing runs on
// past an edge of the frame, the edge has ink on both sides of it at the same place.
import { execFileSync } from 'node:child_process'

const EDGE_DENSITY = 100
const INK = 225
// Percent of an edge crossed by ink. All 10 cut figures reach it, 1 of the other 187 does (a table).
const CUT_SHARE = 8
const SIDES = { left: '左边', right: '右边', top: '上边', bottom: '下边' }
// A label standing apart from the drawing leaves no such trace, so a person also looks at this much of
// the page around every figure.
const CONTEXT_MARGIN = 0.035

/** One page in gray at the density the share was measured at. */
export function grayPage(pdfBytes, page) {
  const pgm = execFileSync('pdftoppm', ['-r', String(EDGE_DENSITY), '-gray', '-f', String(page), '-l', String(page), '-'],
    { input: pdfBytes, maxBuffer: 200 * 1024 * 1024 })
  const [header, width, height] = /^P5\s+(\d+)\s+(\d+)\s+255\s/u.exec(pgm.subarray(0, 40).toString('latin1'))
  return { width: Number(width), height: Number(height), gray: pgm.subarray(header.length) }
}

/** Percent of each side of `region` (shares of the page) where ink crosses the frame. */
export function edgeShares({ gray, width, height }, region) {
  const x0 = Math.round(region.x * width), x1 = Math.round((region.x + region.width) * width)
  const y0 = Math.round(region.y * height), y1 = Math.round((region.y + region.height) * height)
  const ink = (x, y) => x >= 0 && y >= 0 && x < width && y < height && gray[y * width + x] < INK
  const share = (length, at) => {
    let crossed = 0
    for (let along = 0; along < length; along += 1) {
      if ([-3, -2, -1, 1, 2].every(inward => at(along, inward))) crossed += 1
    }
    return Math.round(100 * crossed / length)
  }
  return {
    left: share(y1 - y0, (along, inward) => ink(x0 + inward, y0 + along)),
    right: share(y1 - y0, (along, inward) => ink(x1 - inward, y0 + along)),
    top: share(x1 - x0, (along, inward) => ink(x0 + along, y0 + inward)),
    bottom: share(x1 - x0, (along, inward) => ink(x0 + along, y1 - inward)),
  }
}

/** 「右边 92%、下边 40%」, or null when no side cuts the drawing. */
export function cutSides(shares) {
  const cut = Object.keys(SIDES).filter(side => shares[side] >= CUT_SHARE)
  return cut.length ? cut.map(side => `${SIDES[side]} ${shares[side]}%`).join('、') : null
}

const sameBox = (a, b) => ['x', 'y', 'width', 'height'].every(key => a?.[key] === b[key])

/** True when a draft's `figureEdgeReason` was written for exactly this frame (page-image pixels). */
export function edgeExcused(edgeReason, pixels) {
  return typeof edgeReason?.reason === 'string' && /\p{Script=Han}/u.test(edgeReason.reason) && sameBox(edgeReason.box, pixels)
}

/** What `compile` says about a frame that cuts the drawing. */
export function edgeStopMessage(sides, pixels) {
  const { x, y, width, height } = pixels
  return `图在框外还接着画（${sides}），框窄了：对着原页放宽 figureRegion。`
    + `对过原页确实没裁到画面的，在首个图形 item 写 "figureEdgeReason": ${JSON.stringify({ box: { x, y, width, height }, reason: '中文理由' })}，框一改就要重写`
}

/** The figure with some page around it and the frame in red. */
export function contextPicture(pdfBytes, page, region, density = 150) {
  const png = execFileSync('pdftoppm', ['-r', String(density), '-png', '-f', String(page), '-l', String(page), '-'],
    { input: pdfBytes, maxBuffer: 200 * 1024 * 1024 })
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)]
  const margin = Math.round(CONTEXT_MARGIN * width)
  const [x0, y0, x1, y1] = [region.x * width, region.y * height, (region.x + region.width) * width, (region.y + region.height) * height].map(Math.round)
  const [left, top] = [Math.max(0, x0 - margin), Math.max(0, y0 - margin)]
  const size = `${Math.min(width, x1 + margin) - left}x${Math.min(height, y1 + margin) - top}`
  return execFileSync('magick', ['png:-', '-fill', 'none', '-stroke', 'red', '-draw', `rectangle ${x0 - 1},${y0 - 1} ${x1},${y1}`,
    '-crop', `${size}+${left}+${top}`, '+repage', 'png:-'], { input: png, maxBuffer: 200 * 1024 * 1024 })
}
