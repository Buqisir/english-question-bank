import { MARK_SHEET, markSheetBoxes } from './markSheet.mjs'

// 把拍下来的听写纸变成一张摆正、没有阴影的 A4（BUB-793），在浏览器和 Node 里都能跑。
/** markSheet.mjs 的原点在 A4 上的位置，单位 mm。 */
export const MARK_SHEET_ORIGIN = Object.freeze([14, 51])
export const A4_SIZE = Object.freeze([210, 297])

const terms = (x, y) => {
  // 纸边没有印好的格子可对，弯度只用到有格子的那一段为止，不往外推。
  const u = (x - 90) / 90
  const v = (Math.min(182, Math.max(-12, y)) - 90) / 90
  return [1, u, v, u * u, u * v, v * v]
}

/** 最小二乘；每一项都压一点，格子少的时候不会乱弯。 */
function fit(samples, pick) {
  const size = 6
  const rows = Array.from({ length: size }, (_, row) => Array.from({ length: size + 1 }, (_, column) => (row === column ? 0.05 : 0)))
  for (const sample of samples) {
    const values = terms(...sample.at)
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) rows[row][column] += values[row] * values[column]
      rows[row][size] += values[row] * pick(sample.off)
    }
  }
  for (let pivot = 0; pivot < size; pivot += 1) {
    for (let row = 0; row < size; row += 1) {
      if (row === pivot) continue
      const factor = rows[row][pivot] / rows[pivot][pivot]
      for (let column = pivot; column <= size; column += 1) rows[row][column] -= factor * rows[pivot][column]
    }
  }
  return rows.map((row, index) => row[size] / row[index])
}

/** 纸上的点（mm）实际落在照片哪里：四个黑方块定大样，印好的方格偏了多少说明纸哪里卷了。 */
function curvedProjection(sheet, count) {
  const seen = [
    ...markSheetBoxes(count).flatMap(({ spelling, meaning }, index) => [
      { at: spelling, box: sheet.boxes[index].spelling }, { at: meaning, box: sheet.boxes[index].meaning },
    ]),
    { at: MARK_SHEET.done, box: sheet.done },
  ].filter(({ box }) => box.state !== 'unsure')
    .map(({ at, box }) => ({ at, off: [box.point[0] - at[0], box.point[1] - at[1]] }))
  const samples = [...seen, ...MARK_SHEET.anchors.map((at) => ({ at, off: [0, 0] }))]
  const [acrossFit, downFit] = [fit(samples, (off) => off[0]), fit(samples, (off) => off[1])]
  return ([x, y]) => {
    const values = terms(x, y)
    const sum = (weights) => weights.reduce((total, weight, index) => total + weight * values[index], 0)
    return sheet.project([x + sum(acrossFit), y + sum(downFit)])
  }
}

/** 每小块纸原本有多亮：取块里最亮的，再盖过字和黑方块；没拍到的地方不算。 */
function paperLight(data, width, height, channel, cell) {
  const [columns, rows] = [Math.ceil(width / cell), Math.ceil(height / cell)]
  let light = new Float32Array(columns * rows)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = Math.floor(y / cell) * columns + Math.floor(x / cell)
      const from = (y * width + x) * 4
      if (data[from + 3]) light[at] = Math.max(light[at], data[from + channel])
    }
  }
  const pass = (radius, combine) => {
    for (const [stepX, stepY] of [[1, 0], [0, 1]]) {
      const next = new Float32Array(light.length)
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < columns; x += 1) {
          let value = 0
          let used = 0
          for (let offset = -radius; offset <= radius; offset += 1) {
            const [atX, atY] = [x + offset * stepX, y + offset * stepY]
            if (atX < 0 || atY < 0 || atX >= columns || atY >= rows) continue
            const near = light[atY * columns + atX]
            if (!near) continue
            value = used ? combine(value, near) : near
            used += 1
          }
          next[y * columns + x] = value
        }
      }
      light = next
    }
  }
  // 先放大亮处盖过字和黑方块，再等量收回来：阴影的边还留在原处，不会在边上留一道灰。
  pass(3, Math.max)
  pass(3, Math.min)
  return { light, columns, rows }
}

export function flattenMarkSheet({ data, width, height }, sheet, count, perMm = 6) {
  const [outWidth, outHeight] = A4_SIZE.map((side) => side * perMm)
  const out = new Uint8ClampedArray(outWidth * outHeight * 4)
  const project = curvedProjection(sheet, count)
  // 每 2mm 算一次落点，中间按直线取，手机上才快。
  const step = perMm * 2
  const columns = Math.ceil(outWidth / step) + 1
  const point = (column, row) => project([(column * step) / perMm - MARK_SHEET_ORIGIN[0], (row * step) / perMm - MARK_SHEET_ORIGIN[1]])
  let above = Array.from({ length: columns }, (_, column) => point(column, 0))
  for (let row = 0; row * step < outHeight; row += 1) {
    const below = Array.from({ length: columns }, (_, column) => point(column, row + 1))
    for (let y = row * step; y < Math.min(outHeight, (row + 1) * step); y += 1) {
      const down = (y - row * step) / step
      for (let x = 0; x < outWidth; x += 1) {
        const column = Math.floor(x / step)
        const across = (x - column * step) / step
        const mix = (axis) => (above[column][axis] * (1 - across) + above[column + 1][axis] * across) * (1 - down)
          + (below[column][axis] * (1 - across) + below[column + 1][axis] * across) * down
        const [fromX, fromY] = [mix(0), mix(1)]
        const [left, top] = [Math.floor(fromX), Math.floor(fromY)]
        if (left < 0 || top < 0 || left + 1 >= width || top + 1 >= height) continue
        const [rightPart, lowPart] = [fromX - left, fromY - top]
        const from = (top * width + left) * 4
        const to = (y * outWidth + x) * 4
        out[to + 3] = 255
        for (let channel = 0; channel < 3; channel += 1) {
          out[to + channel] = (data[from + channel] * (1 - rightPart) + data[from + 4 + channel] * rightPart) * (1 - lowPart)
            + (data[from + width * 4 + channel] * (1 - rightPart) + data[from + width * 4 + 4 + channel] * rightPart) * lowPart
        }
      }
    }
    above = below
  }
  const cell = perMm
  const paper = [0, 1, 2].map((channel) => paperLight(out, outWidth, outHeight, channel, cell))
  const { columns: across, rows } = paper[0]
  const ratio = [1, 1, 1]
  for (let y = 0; y < outHeight; y += 1) {
    const atY = Math.min(rows - 1, Math.max(0, y / cell - 0.5))
    const top = Math.min(rows - 2, Math.floor(atY))
    const low = atY - top
    for (let x = 0; x < outWidth; x += 1) {
      const to = (y * outWidth + x) * 4
      if (!out[to + 3]) {
        out.fill(255, to, to + 4)
        continue
      }
      const atX = Math.min(across - 1, Math.max(0, x / cell - 0.5))
      const left = Math.min(across - 2, Math.floor(atX))
      const right = atX - left
      const at = top * across + left
      for (let channel = 0; channel < 3; channel += 1) {
        const { light } = paper[channel]
        ratio[channel] = out[to + channel] / Math.max(1, (light[at] * (1 - right) + light[at + 1] * right) * (1 - low)
          + (light[at + across] * (1 - right) + light[at + across + 1] * right) * low)
      }
      // 比纸暗不到一成二的都算纸，暗到三成五就是全黑；纸上不留颜色，笔迹的颜色照旧。
      const tone = ratio[0] * 0.3 + ratio[1] * 0.59 + ratio[2] * 0.11
      const clean = Math.min(1, Math.max(0, (tone - 0.35) / 0.53))
      for (let channel = 0; channel < 3; channel += 1) {
        out[to + channel] = (clean + (ratio[channel] - tone) * 2.5 * (1 - clean)) * 255
      }
    }
  }
  return { data: out, width: outWidth, height: outHeight }
}
