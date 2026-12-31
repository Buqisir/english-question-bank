// 听写纸勾选格的识别：只看格子里有没有笔迹，不认字，在浏览器和 Node 里都能跑。
// 坐标单位 mm，原点是听写纸「姓名、日期」那一行的左下角；打印样式在 vocabularyReviewPage.css，改一边要改两边。
export const MARK_SHEET_PAGE_SIZE = 15

export const MARK_SHEET = Object.freeze({
  rowsPerColumn: 8,
  boxSize: 5,
  anchorSize: 5,
  anchors: Object.freeze([[-6, 2], [188, 2], [188, 180], [-6, 180]]),
  /** 只有左上角旁边有这个小方块，用来认照片转了多少度。 */
  orientation: Object.freeze([2, 2]),
  done: Object.freeze([179.5, -5.5]),
  /** 定位角之间的一排小黑条：这是哪张纸的第几页，拍错纸能认出来。 */
  codeBits: 12,
  codeStart: 20,
  codeStep: 5,
  /** 格子里笔迹占比：到这么多算勾了，少到这么多算空，中间的交给老师。 */
  markedFrom: 0.08,
  emptyUpTo: 0.02,
  /** 勾错了整格涂黑（AMC 等答题卡软件的通行做法）：不当成勾，交给老师。 */
  filledFrom: 0.7,
})

/**
 * 每个词两格：序号下面的「拼写」、最右边的「意思」。
 * 与 splitVocabularyDictationColumns 一致：左列先放一半（多的一个放左边），满页是 8 + 7。
 */
export function markSheetBoxes(count) {
  const left = Math.ceil(count / 2)
  return Array.from({ length: count }, (_, index) => {
    const column = index < left ? 0 : 1
    const row = column ? index - left : index
    const [x, y] = [column * 94, 5 + 9 + row * 20]
    return { spelling: [x + 3, y + 12.5], meaning: [x + 85.5, y + 10] }
  })
}

/** 纸的编号加页码压成 12 位，印成黑条。 */
export function markSheetCode(sheetId, page) {
  let hash = 2166136261
  for (const char of `${sheetId}:${page}`) hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0
  hash = (hash ^ (hash >>> 12) ^ (hash >>> 24)) & 0xfff
  return Array.from({ length: MARK_SHEET.codeBits }, (_, index) => (hash >> index) & 1)
}

/** 黑条对得上哪一页；允许看错一条，对不上返回 null。 */
export function matchMarkSheetPage(code, sheetId, pageCount) {
  const pages = Array.from({ length: pageCount }, (_, index) => index + 1)
    .map((page) => ({ page, off: markSheetCode(sheetId, page).filter((bit, index) => bit !== code[index]).length }))
    .sort((left, right) => left.off - right.off)
  return pages[0]?.off <= 1 && (pages.length === 1 || pages[1].off > pages[0].off) ? pages[0].page : null
}

/** 每个点比周围暗多少（0–1）：和附近的纸比，阴影里的白纸不会被当成墨。 */
function localDarkness(gray, width, height, radius) {
  const sum = new Float64Array((width + 1) * (height + 1))
  for (let y = 0; y < height; y += 1) {
    let line = 0
    for (let x = 0; x < width; x += 1) {
      line += gray[y * width + x]
      sum[(y + 1) * (width + 1) + x + 1] = sum[y * (width + 1) + x + 1] + line
    }
  }
  const dark = new Float32Array(width * height)
  for (let y = 0; y < height; y += 1) {
    const top = Math.max(0, y - radius)
    const bottom = Math.min(height, y + radius + 1)
    for (let x = 0; x < width; x += 1) {
      const left = Math.max(0, x - radius)
      const right = Math.min(width, x + radius + 1)
      const total = sum[bottom * (width + 1) + right] - sum[top * (width + 1) + right]
        - sum[bottom * (width + 1) + left] + sum[top * (width + 1) + left]
      dark[y * width + x] = total ? Math.max(0, 1 - gray[y * width + x] * (bottom - top) * (right - left) / total) : 0
    }
  }
  return dark
}

function toInk(dark, level) {
  const ink = new Uint8Array(dark.length)
  for (let index = 0; index < dark.length; index += 1) ink[index] = dark[index] > level ? 1 : 0
  return ink
}

/** 找实心方块：连成一片、填得满、长宽差不多。 */
function findSquares(ink, width, height) {
  const seen = new Uint8Array(width * height)
  const stack = new Int32Array(width * height)
  const squares = []
  for (let start = 0; start < ink.length; start += 1) {
    if (!ink[start] || seen[start]) continue
    let size = 0
    let area = 0
    let sumX = 0
    let sumY = 0
    let minX = width
    let maxX = 0
    let minY = height
    let maxY = 0
    stack[size++] = start
    seen[start] = 1
    while (size) {
      const at = stack[--size]
      const x = at % width
      const y = (at - x) / width
      area += 1
      sumX += x
      sumY += y
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      for (const [next, ok] of [[at - 1, x > 0], [at + 1, x < width - 1], [at - width, y > 0], [at + width, y < height - 1]]) {
        if (ok && ink[next] && !seen[next]) {
          seen[next] = 1
          stack[size++] = next
        }
      }
    }
    const w = maxX - minX + 1
    const h = maxY - minY + 1
    if (area < width * width * 0.00008 || area > width * width * 0.004) continue
    if (w / h > 1.8 || h / w > 1.8 || area < w * h * 0.55) continue
    squares.push({ x: sumX / area, y: sumY / area, area })
  }
  return squares.sort((a, b) => b.area - a.area).slice(0, 24)
}

/** 四点透视：把 mm 坐标换成照片像素。 */
function solveHomography(from, to) {
  const rows = []
  from.forEach(([x, y], index) => {
    const { x: u, y: v } = to[index]
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v])
  })
  for (let column = 0; column < 8; column += 1) {
    let pivot = column
    for (let row = column + 1; row < 8; row += 1) if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row
    if (Math.abs(rows[pivot][column]) < 1e-9) return null
    ;[rows[column], rows[pivot]] = [rows[pivot], rows[column]]
    for (let row = 0; row < 8; row += 1) {
      if (row === column) continue
      const factor = rows[row][column] / rows[column][column]
      for (let k = column; k < 9; k += 1) rows[row][k] -= factor * rows[column][k]
    }
  }
  const h = rows.map((row, index) => row[8] / row[index])
  return ([x, y]) => {
    const w = h[6] * x + h[7] * y + 1
    return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]
  }
}

function inkRatio(ink, width, height, project, [centerX, centerY], size) {
  let hit = 0
  let total = 0
  const steps = 24
  for (let row = 0; row < steps; row += 1) {
    for (let column = 0; column < steps; column += 1) {
      const [x, y] = project([
        centerX + ((column + 0.5) / steps - 0.5) * size,
        centerY + ((row + 0.5) / steps - 0.5) * size,
      ]).map(Math.round)
      if (x < 0 || y < 0 || x >= width || y >= height) return Number.NaN
      hit += ink[y * width + x]
      total += 1
    }
  }
  return hit / total
}

function locate(ink, width, height) {
  const squares = findSquares(ink, width, height)
  let best = null
  const n = squares.length
  for (let a = 0; a < n; a += 1) for (let b = a + 1; b < n; b += 1) for (let c = b + 1; c < n; c += 1) for (let d = c + 1; d < n; d += 1) {
    const four = [squares[a], squares[b], squares[c], squares[d]]
    if (four[0].area > four[3].area * 3.5) continue
    const cx = four.reduce((sum, p) => sum + p.x, 0) / 4
    const cy = four.reduce((sum, p) => sum + p.y, 0) / 4
    const around = four.toSorted((p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx))
    const area = Math.abs(around.reduce((sum, p, index) => {
      const q = around[(index + 1) % 4]
      return sum + p.x * q.y - q.x * p.y
    }, 0)) / 2
    if (area < width * height * 0.08 || (best && area <= best.area)) continue
    for (let turn = 0; turn < 4; turn += 1) {
      const project = solveHomography(MARK_SHEET.anchors, [0, 1, 2, 3].map((index) => around[(index + turn) % 4]))
      if (!project) continue
      // 四个角都要是实心，小方块要在左上角旁边、别的角旁边没有。
      const solid = MARK_SHEET.anchors.every((point) => inkRatio(ink, width, height, project, point, 3) > 0.85)
      const mark = inkRatio(ink, width, height, project, MARK_SHEET.orientation, 1.8)
      const opposite = [[180, 2], [180, 180], [2, 180]].every((point) => inkRatio(ink, width, height, project, point, 1.8) < 0.4)
      if (solid && mark > 0.7 && opposite) best = { area, project }
    }
  }
  return best
}

/** 纸弯了，格子会偏一两毫米：在预计位置附近找印出来的方框，框线四边都对得上才算找到。 */
function snapToBox(dark, width, height, project, [centerX, centerY]) {
  const half = MARK_SHEET.boxSize / 2 - 0.1
  const at = (x, y) => {
    const [px, py] = project([x, y]).map(Math.round)
    return px < 0 || py < 0 || px >= width || py >= height ? 0 : Math.min(0.35, dark[py * width + px])
  }
  let best = { score: -1, point: [centerX, centerY] }
  for (let dy = -2.4; dy <= 2.4; dy += 0.2) {
    for (let dx = -2.4; dx <= 2.4; dx += 0.2) {
      const x = centerX + dx
      const y = centerY + dy
      const sides = [0, 0, 0, 0]
      for (let step = -5; step <= 5; step += 1) {
        const along = (step / 5.5) * half
        sides[0] += at(x + along, y - half)
        sides[1] += at(x + along, y + half)
        sides[2] += at(x - half, y + along)
        sides[3] += at(x + half, y + along)
      }
      const score = sides[0] + sides[1] + sides[2] + sides[3] + 2 * Math.min(...sides) - 0.25 * Math.hypot(dx, dy)
      if (score > best.score) best = { score, point: [x, y], weakest: Math.min(...sides) / 11 }
    }
  }
  return best
}

/**
 * 读一张听写纸照片。gray 是 0–255 灰度。
 * 返回 null = 没找到四个定位角，请老师重拍；unsure 的格子交给老师点。
 */
export function readMarkSheet({ gray, width, height }, count) {
  const dark = localDarkness(gray, width, height, Math.round(width / 24))
  const ink = toInk(dark, 0.18)
  const found = locate(ink, width, height)
    ?? locate(toInk(localDarkness(gray, width, height, Math.round(width / 12)), 0.3), width, height)
  if (!found) return null
  // 只跟紧挨着的一小块比：浅铅笔勾看得见，格子里正好有阴影边也不会当成勾。
  const [left, right] = [found.project(MARK_SHEET.anchors[0]), found.project(MARK_SHEET.anchors[1])]
  const perMm = Math.hypot(right[0] - left[0], right[1] - left[1]) / 194
  const fineInk = toInk(localDarkness(gray, width, height, Math.max(3, Math.round(perMm * 1.3))), 0.075)
  const judge = (expected, afterWriting = false) => {
    const { point, weakest } = snapToBox(dark, width, height, found.project, expected)
    // 只看格子里面，避开印的边线。
    const inside = MARK_SHEET.boxSize * 0.7
    const ratio = inkRatio(ink, width, height, found.project, point, inside)
    const fine = inkRatio(fineInk, width, height, found.project, point, inside)
    const state = !(weakest > 0.04) || Number.isNaN(ratio) || ratio >= MARK_SHEET.filledFrom ? 'unsure'
      : fine >= MARK_SHEET.markedFrom && ratio >= 0.03 ? 'marked'
        : fine <= MARK_SHEET.emptyUpTo && ratio <= 0.03 ? 'empty' : 'unsure'
    // 意思写出界、一直写进右边方格里，看着也像勾：笔迹从答题栏一路连到格子的，交给老师。
    if (state === 'marked' && afterWriting) {
      const inkAcross = (distance) => Math.max(...[-2.2, -1.6, -1, -0.4, 0.2, 0.8, 1.4, 2].map((dy) => inkRatio(
        fineInk, width, height, found.project, [point[0] - distance, point[1] + dy], 0.6,
      )))
      // 勾画大了会碰到窄缝，但很少伸到答题栏里面；两处都有才是写过来的。
      if (inkAcross(3.05) > 0.4 && inkAcross(4.8) > 0.4) return { ratio, fine, state: 'unsure', point }
    }
    return { ratio, fine, state, point }
  }
  return {
    boxes: markSheetBoxes(count).map(({ spelling, meaning }) => ({ spelling: judge(spelling), meaning: judge(meaning, true) })),
    done: judge(MARK_SHEET.done),
    code: Array.from({ length: MARK_SHEET.codeBits }, (_, index) => {
      const x = MARK_SHEET.codeStart + index * MARK_SHEET.codeStep
      const seen = [-0.7, 0, 0.7].flatMap((dx) => [-0.7, 0, 0.7].map((dy) => (
        inkRatio(ink, width, height, found.project, [x + dx, 2 + dy], 1.2))))
      return Math.max(...seen) > 0.7 ? 1 : 0
    }),
    project: found.project,
  }
}
