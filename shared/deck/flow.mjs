// 改字让一个文本框变高时，下面的内容往下让。纯 ESM，Node 和浏览器都能用。类型见 flow.d.mts。
// 只有生成的文本框会推别人；老师自己加的框爱放哪就放哪，不推生成的内容，但会跟着它压着的那一行走。
import { isGeneratedElementId, parseGeneratedElementId } from './recipe.mjs'

/** 正文放到这里为止，再往下是页脚。 */
const FLOW_BOTTOM = 518
/** 页脚、顶条不跟着动。 */
const FIXED_ROLES = new Set(['bar', 'footer'])
/** 地方不够时行距一档档收紧；最后一档还放不下，就让最下面的伸出去，不压字。 */
const GAPS = [Infinity, 16, 8]
/** 没底色的文本框上下各有 10 的空边，算行距时不算进去。 */
const TEXT_PAD = 10
const TOUCH = 6

const isLine = element => element.type === 'line'
const pad = element => element.type === 'text' && !element.fill ? TEXT_PAD : 0
const topOf = element => element.top + pad(element)
const bottomOf = element => element.top + element.height - pad(element)

/** 上下叠着的元素算一行（选项和它的标签、四张讲解卡），一行一起动。 */
function rowsBelow(elements, edge) {
  const rows = []
  for (const element of elements.filter(item => topOf(item) >= edge - TOUCH).sort((a, b) => topOf(a) - topOf(b))) {
    const last = rows.at(-1)
    if (last && topOf(element) < last.bottom - 1) last.bottom = Math.max(last.bottom, bottomOf(element))
    else rows.push({ top: topOf(element), bottom: bottomOf(element) })
  }
  return rows
}

function shiftRows(rows, oldEdge, newEdge, gap) {
  let before = oldEdge
  let edge = newEdge
  return rows.map(row => {
    const shift = Math.max(0, edge + Math.min(row.top - before, gap) - row.top)
    before = row.bottom
    edge = row.bottom + shift
    return { ...row, shift }
  })
}

function moveLine(line, shiftAt) {
  const from = line.top + line.start[1]
  const to = line.top + line.end[1]
  const newFrom = from + shiftAt(from)
  const newTo = to + shiftAt(to)
  const top = Math.min(newFrom, newTo)
  const start = [line.start[0], newFrom - top]
  const end = [line.end[0], newTo - top]
  // 生成的弧线：两个控制点和两头一样高（generate.mjs marginArrow）。
  return { ...line, top, start, end, ...(line.cubic ? { cubic: [[line.cubic[0][0], start[1]], [line.cubic[1][0], end[1]]] } : {}) }
}

/**
 * elements 是改字之前的版面，id 这个文本框要变成 height 高。返回新版面；没有要动的元素保持原对象。
 * 只往下让、不往上收：height 变回去时拿同一份 elements 再算一次，就回到原处。
 */
export function flowAfterResize(elements, id, height) {
  const target = elements.find(element => element.id === id)
  if (!target || target.type !== 'text' || target.vertical || target.rotate) return elements
  const resized = elements.map(element => element === target ? { ...target, height } : element)
  const grown = height - target.height
  if (!isGeneratedElementId(id) || FIXED_ROLES.has(parseGeneratedElementId(id).role) || grown <= 0) return resized

  const edge = bottomOf(target)
  const flows = element => isGeneratedElementId(element.id) && !FIXED_ROLES.has(parseGeneratedElementId(element.id).role)
  const rows = rowsBelow(elements.filter(element => element !== target && !isLine(element) && flows(element)), edge)
  let moved = rows
  for (const gap of GAPS) {
    moved = shiftRows(rows, edge, edge + grown, gap)
    if (!moved.length || moved.at(-1).bottom + moved.at(-1).shift <= FLOW_BOTTOM) break
  }
  const shiftAt = y => y < edge - TOUCH ? 0 : (moved.find(row => row.bottom >= y) ?? moved.at(-1))?.shift ?? 0
  // 垫在这个框底下的底色块跟着长高。
  const isBacking = element => element.type === 'shape' && flows(element) && element.top <= topOf(target) && element.left <= target.left
    && element.top + element.height >= edge && element.left + element.width >= target.left + target.width
  // 贴在这个框最后一行上的标签（选项右下角的错因）跟着最后一行走。
  const isTag = element => element.type === 'text' && flows(element) && topOf(element) > topOf(target) && topOf(element) < edge
    && element.left >= target.left && element.left + element.width <= target.left + target.width + TOUCH

  return resized.map(element => {
    if (element.id === id) return element
    if (isLine(element)) return shiftAt(element.top + element.start[1]) || shiftAt(element.top + element.end[1]) ? moveLine(element, shiftAt) : element
    if (isBacking(element)) return { ...element, height: element.height + grown }
    if (isGeneratedElementId(element.id) && !flows(element)) return element
    if (isTag(element)) return { ...element, top: element.top + grown }
    const shift = shiftAt(topOf(element))
    return shift ? { ...element, top: element.top + shift } : element
  })
}
