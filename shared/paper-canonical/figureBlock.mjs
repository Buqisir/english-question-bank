// 图形块：一张卷面图拆成一批有编号的构件（方框、文字、线、描线、图片）。
// 数据挂在 media[].figureBlock 上，原图照旧留底；去掉它就退回原图。
// 坐标一律用原图的像素坐标（canvas 的长宽比必须和原图一致），所以打印时占的地方不变。
// 只收声明式数据，不收 SVG 或 HTML 源码。格式说明见 docs/architecture/figure-block.md。

import { FIGURE_PARAGRAPH_JOIN, FIGURE_WHOLE, figureContrast, figureLinks } from '../papersurface/figureBlockTree.mjs'

const VERSION = 'figure-block-v1'
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/
// 描线只收绝对坐标的 M、L、C、Z（potrace 的输出就是这四种）。
const NUMBERS = { M: 2, L: 2, C: 6, Z: 0 }
function validPath(d) {
  const steps = d.match(/[MLCZ][^MLCZ]*/g) ?? []
  return steps.join('') === d && steps.length > 2 && steps[0][0] === 'M' && steps.at(-1) === 'Z' && steps.every((step, index) => {
    const numbers = step.slice(1) === '' ? [] : step.slice(1).split(' ')
    return numbers.length === NUMBERS[step[0]] && numbers.every(number => /^-?\d+(?:\.\d+)?$/.test(number))
      && (step[0] === 'M') === (index === 0 || steps[index - 1] === 'Z')
  })
}
const MAX_PATH = 120_000
const MARKS = ['bold', 'italic', 'underline']
const BORDERS = ['none', 'single', 'double', 'hatch', 'stripes', 'cross']
const WORDING = ['align', 'lineHeight', 'color', 'size', 'rotate']

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function keys(value, required, optional, at) {
  if (!isRecord(value)) throw new Error(`${at}: expected object`)
  for (const key of required) if (!Object.hasOwn(value, key)) throw new Error(`${at}.${key}: required`)
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key)) throw new Error(`${at}.${key}: unknown key`)
  }
}

function text(value, at) {
  if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f]/.test(value)) {
    throw new Error(`${at}: expected non-blank single-line text`)
  }
}

function rect(value, width, height, at) {
  keys(value, ['x', 'y', 'w', 'h'], [], at)
  const { x, y, w, h } = value
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0
    || x + w > width || y + h > height) throw new Error(`${at}: outside its frame`)
}

function colour(value, at) {
  if (typeof value !== 'string' || !COLOR.test(value)) throw new Error(`${at}: unsupported colour`)
}

// 字和底色至少差这么多，才看得清（WCAG 大字的下限）。
const MIN_CONTRAST = 3

function points(value, min, width, height, at) {
  if (!Array.isArray(value) || value.length < min) throw new Error(`${at}: expected at least ${min} points`)
  for (const point of value) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)
      || point[0] < 0 || point[1] < 0 || point[0] > width || point[1] > height) throw new Error(`${at}: outside its frame`)
  }
}

function paragraphs(value, at) {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${at}: expected paragraphs`)
  value.forEach((paragraph, index) => {
    const where = `${at}/${index}`
    keys(paragraph, ['runs'], ['indent'], where)
    if (Object.hasOwn(paragraph, 'indent') && paragraph.indent !== true) throw new Error(`${where}.indent: only true`)
    if (!Array.isArray(paragraph.runs) || paragraph.runs.length === 0) throw new Error(`${where}.runs: expected runs`)
    paragraph.runs.forEach((run, runIndex) => {
      keys(run, ['text'], ['marks'], `${where}.runs/${runIndex}`)
      if (typeof run.text !== 'string' || !run.text || /[\u0000-\u001f]/.test(run.text)) {
        throw new Error(`${where}.runs/${runIndex}.text: expected single-line text`)
      }
      if (Object.hasOwn(run, 'marks') && (!Array.isArray(run.marks) || run.marks.length === 0
        || new Set(run.marks).size !== run.marks.length || run.marks.some(mark => !MARKS.includes(mark)))) {
        throw new Error(`${where}.runs/${runIndex}.marks: unsupported`)
      }
    })
    text(paragraph.runs.map(run => run.text).join(''), where)
  })
}

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** Throws with the exact place that is wrong. `media` = the source image it stands for. */
export function assertFigureBlock(block, media) {
  const at = 'figureBlock'
  keys(block, ['schemaVersion', 'canvas', 'fontSize', 'parts', 'stack'], [], at)
  if (block.schemaVersion !== VERSION) throw new Error(`${at}.schemaVersion: unsupported version`)
  keys(block.canvas, ['width', 'height'], [], `${at}.canvas`)
  const { width, height } = block.canvas
  if (![width, height].every(value => Number.isFinite(value) && value > 0)) throw new Error(`${at}.canvas: expected positive size`)
  if (media && Math.abs((width / height) / (media.pixelWidth / media.pixelHeight) - 1) > 0.01) {
    throw new Error(`${at}.canvas: aspect ratio differs from the source picture`)
  }
  if (!Number.isFinite(block.fontSize) || block.fontSize <= 0 || block.fontSize > height) throw new Error(`${at}.fontSize: invalid`)
  if (!Array.isArray(block.parts) || block.parts.length === 0) throw new Error(`${at}.parts: expected parts`)

  const ids = new Set()
  const byId = new Map()
  const claim = (id, where) => {
    if (typeof id !== 'string' || !ID.test(id) || ids.has(id)) throw new Error(`${where}.id: invalid or duplicate`)
    ids.add(id)
  }
  const drawingAreas = (part, frame, where) => {
    if (!Object.hasOwn(part, 'areas')) return
    if (!Array.isArray(part.areas) || part.areas.length === 0) throw new Error(`${where}.areas: expected areas`)
    part.areas.forEach((area, index) => {
      const place = `${where}.areas/${index}`
      keys(area, ['id', 'label', 'outline'], [], place)
      claim(area.id, place)
      text(area.label, `${place}.label`)
      points(area.outline, 3, frame.width, frame.height, `${place}.outline`)
    })
  }
  block.parts.forEach((part, index) => {
    const where = `${at}.parts/${index}`
    if (!isRecord(part)) throw new Error(`${where}: expected object`)
    claim(part.id, where)
    byId.set(part.id, part)
    if (part.kind === 'line') {
      keys(part, ['id', 'kind', 'points'], ['from', 'to', 'arrow', 'label', 'outline', 'fill'], where)
      points(part.points, 2, width, height, `${where}.points`)
      if (Object.hasOwn(part, 'arrow') && !['start', 'end', 'both'].includes(part.arrow)) throw new Error(`${where}.arrow: unsupported`)
      if (Object.hasOwn(part, 'label')) text(part.label, `${where}.label`)
      if (Object.hasOwn(part, 'outline')) {
        points(part.outline, 3, width, height, `${where}.outline`)
        if (!part.arrow) throw new Error(`${where}.outline: only for an arrow, say which end it points to`)
      }
      if (Object.hasOwn(part, 'fill')) {
        colour(part.fill, `${where}.fill`)
        if (!part.outline) throw new Error(`${where}.fill: only with an outline`)
      }
      return
    }
    if (part.kind === 'box') {
      keys(part, ['id', 'kind', 'rect'], ['shape', 'border', 'paragraphs', 'label', 'fill', ...WORDING], where)
      if (Object.hasOwn(part, 'shape') && !['rect', 'rounded', 'ellipse'].includes(part.shape)) throw new Error(`${where}.shape: unsupported`)
      if (Object.hasOwn(part, 'border') && !BORDERS.includes(part.border)) throw new Error(`${where}.border: unsupported`)
      if (Object.hasOwn(part, 'paragraphs') === Object.hasOwn(part, 'label')) {
        throw new Error(`${where}: a box has either paragraphs or, when empty, a label`)
      }
      if (Object.hasOwn(part, 'fill')) colour(part.fill, `${where}.fill`)
      if (part.paragraphs) paragraphs(part.paragraphs, `${where}.paragraphs`)
      else text(part.label, `${where}.label`)
      if (part.border === 'none' && !part.paragraphs && !part.fill) throw new Error(`${where}: a box without words, fill and border shows nothing`)
      if (part.paragraphs && (part.fill || part.color) && figureContrast(part.color ?? '#000', part.fill ?? '#fff') < MIN_CONTRAST) {
        throw new Error(`${where}: words are too faint on their fill`)
      }
    } else if (part.kind === 'text') {
      keys(part, ['id', 'kind', 'rect', 'paragraphs'], WORDING, where)
      paragraphs(part.paragraphs, `${where}.paragraphs`)
    } else if (part.kind === 'path') {
      keys(part, ['id', 'kind', 'rect', 'viewBox', 'layers', 'label'], ['areas'], where)
      keys(part.viewBox, ['width', 'height'], [], `${where}.viewBox`)
      if (![part.viewBox.width, part.viewBox.height].every(value => Number.isFinite(value) && value > 0)) throw new Error(`${where}.viewBox: invalid`)
      if (!Array.isArray(part.layers) || part.layers.length === 0) throw new Error(`${where}.layers: expected layers`)
      part.layers.forEach((layer, layerIndex) => {
        keys(layer, ['d', 'fill'], [], `${where}.layers/${layerIndex}`)
        if (typeof layer.d !== 'string' || layer.d.length > MAX_PATH || !validPath(layer.d)) throw new Error(`${where}.layers/${layerIndex}.d: unsupported path`)
        colour(layer.fill, `${where}.layers/${layerIndex}.fill`)
      })
      text(part.label, `${where}.label`)
      drawingAreas(part, part.viewBox, where)
    } else if (part.kind === 'image') {
      // 照片、插画：从同一张原图里取一块，不另带图片字节。
      keys(part, ['id', 'kind', 'rect', 'crop', 'label'], ['areas'], where)
      rect(part.crop, width, height, `${where}.crop`)
      text(part.label, `${where}.label`)
      drawingAreas(part, { width: part.crop.w, height: part.crop.h }, where)
    } else throw new Error(`${where}.kind: unsupported`)
    rect(part.rect, width, height, `${where}.rect`)
    if (Object.hasOwn(part, 'align') && !['center', 'left', 'right'].includes(part.align)) throw new Error(`${where}.align: unsupported`)
    if (Object.hasOwn(part, 'lineHeight') && !(Number.isFinite(part.lineHeight) && part.lineHeight >= 1 && part.lineHeight <= 2)) throw new Error(`${where}.lineHeight: 1 to 2`)
    if (Object.hasOwn(part, 'color')) colour(part.color, `${where}.color`)
    if (Object.hasOwn(part, 'size') && !(Number.isFinite(part.size) && part.size > 0 && part.size <= height)) throw new Error(`${where}.size: invalid`)
    if (Object.hasOwn(part, 'rotate') && !(Number.isFinite(part.rotate) && part.rotate !== 0 && Math.abs(part.rotate) <= 90)) throw new Error(`${where}.rotate: -90 to 90, not 0`)
    if (part.shape === 'ellipse' && !['none', 'single'].includes(part.border ?? 'single')) throw new Error(`${where}.shape: an ellipse has a plain border`)
    if (part.rotate && part.border && !['none', 'single'].includes(part.border)) throw new Error(`${where}.rotate: not inside a fancy border`)
  })
  const worded = block.parts.filter(part => part.paragraphs)
  worded.forEach((part, index) => worded.slice(index + 1).forEach(other => {
    if (overlaps(part.rect, other.rect)) throw new Error(`${at}.parts: ${part.id} and ${other.id} overlap`)
  }))
  for (const part of block.parts) {
    if (part.kind !== 'line') continue
    for (const end of ['from', 'to']) {
      if (Object.hasOwn(part, end) && (!byId.has(part[end]) || byId.get(part[end]).kind === 'line')) {
        throw new Error(`${at}.parts: line ${part.id} ${end} an unknown part`)
      }
    }
  }

  // 图表、地图拆开就读不成了：整张不拆，手机上也按原位置缩小。
  if (block.stack === FIGURE_WHOLE) return block
  // 手机上下排的顺序：除了线，每个构件都要排到，正好一次。
  if (!Array.isArray(block.stack) || block.stack.length === 0) throw new Error(`${at}.stack: expected order`)
  // 上下排以后，框外的字都落在白纸上；压在色块上的浅色字要写进带底色的框里。
  for (const part of block.parts) {
    if (part.kind === 'text' && part.color && figureContrast(part.color, '#fff') < MIN_CONTRAST) throw new Error(`${at}.parts: ${part.id} is too faint on paper, put it in a filled box`)
  }
  const seen = new Set()
  const placed = (id, where) => {
    if (!byId.has(id) || byId.get(id).kind === 'line' || seen.has(id)) throw new Error(`${where}: unknown or repeated part ${id}`)
    seen.add(id)
  }
  const order = (stack, place, inCard) => stack.forEach((entry, index) => {
    const where = `${place}/${index}`
    if (typeof entry === 'string') placed(entry, where)
    else if (isRecord(entry) && Object.hasOwn(entry, 'row')) {
      keys(entry, ['row'], ['framed'], where)
      if (!Array.isArray(entry.row) || entry.row.length < 2 || entry.row.length > 3) throw new Error(`${where}.row: two or three parts`)
      if (Object.hasOwn(entry, 'framed') && entry.framed !== true) throw new Error(`${where}.framed: only true`)
      entry.row.forEach(id => placed(id, where))
    } else if (isRecord(entry) && Object.hasOwn(entry, 'card')) {
      // 一组构件共用一个外框：组里照样上下排，不能再套一组。
      keys(entry, ['card'], ['shape'], where)
      if (inCard) throw new Error(`${where}.card: not inside another card`)
      if (!Array.isArray(entry.card) || entry.card.length === 0) throw new Error(`${where}.card: expected order`)
      if (Object.hasOwn(entry, 'shape') && entry.shape !== 'rounded') throw new Error(`${where}.shape: only rounded`)
      order(entry.card, `${where}.card`, true)
    } else {
      // 展开：从上一排的 fan 那一格往下拉开两条线，中间夹着 part，下面是它展开的内容。
      keys(entry, ['fan', 'part'], [], where)
      const above = stack[index - 1]
      if (!(above === entry.fan || above?.row?.includes(entry.fan))) throw new Error(`${where}.fan: must be in the entry above`)
      placed(entry.part, where)
    }
  })
  order(block.stack, `${at}.stack`, false)
  const missing = block.parts.find(part => part.kind !== 'line' && !seen.has(part.id))
  if (missing) throw new Error(`${at}.stack: ${missing.id} is not placed`)
  // 手机上下排不照原位置画线：有箭头的线要能在相邻两项之间画出来，不然学生看不出先后。
  const shown = new Set([block.stack, ...block.stack.flatMap(entry => entry.card ? [entry.card] : [])]
    .flatMap(stack => figureLinks({ parts: block.parts, stack })).flatMap(link => link?.lines ?? []))
  const lost = block.parts.find(part => part.arrow && !shown.has(part.id))
  if (lost) throw new Error(`${at}.stack: arrow ${lost.id} is lost on phones, name its two ends (from, to) and list them one right after the other (one part, then the part or the whole row it is tied to), or keep the picture whole`)
  return block
}

export function validFigureBlock(block, media) {
  try {
    assertFigureBlock(block, media)
    return true
  } catch {
    return false
  }
}

/** The words of a part, exactly as its quotes are matched and as the lecture shows them. */
export function figurePartText(part) {
  return part.paragraphs.map(paragraph => paragraph.runs.map(run => run.text).join('')).join(FIGURE_PARAGRAPH_JOIN)
}

/** What analyses may point at. `quotable` = has words, so a quote can narrow it. */
export function figureBlockParts(block) {
  return block.parts.flatMap(part => [
    ...(part.paragraphs ? [{ id: part.id, text: figurePartText(part), quotable: true }]
      : part.label ? [{ id: part.id, text: part.label, quotable: false }] : []),
    ...(part.areas ?? []).map(area => ({ id: area.id, text: area.label, quotable: false })),
  ])
}

export function validFigureParts(parts) {
  return Array.isArray(parts) && parts.length > 0 && new Set(parts.map(part => part?.id)).size === parts.length
    && parts.every(part => isRecord(part) && Object.keys(part).sort().join() === 'id,quotable,text'
      && typeof part.id === 'string' && ID.test(part.id) && typeof part.text === 'string' && part.text.trim()
      && typeof part.quotable === 'boolean')
}

/** Whether a quote names exactly one place in a part's words. */
export function quoteNamesOnePlace(part, quote) {
  if (!part.quotable || typeof quote !== 'string' || !/[\p{L}\p{N}]/u.test(quote)) return false
  const at = part.text.indexOf(quote)
  return at >= 0 && part.text.indexOf(quote, at + 1) < 0
}
