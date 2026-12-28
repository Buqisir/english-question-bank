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

/** elements 是没推过的版面，id 这个文本框要变成 height 高。返回新版面；没有要动的元素保持原对象。 */
function flowAfterResize(elements, id, height) {
  const target = elements.find(element => element.id === id)
  if (!target || target.type !== 'text' || target.vertical || target.rotate) return elements
  const resized = elements.map(element => element === target ? { ...target, height } : element)
  const grown = height - target.height
  if (!isGeneratedElementId(id) || FIXED_ROLES.has(parseGeneratedElementId(id).role) || grown <= 0) return resized

  const edge = bottomOf(target)
  const flows = element => isGeneratedElementId(element.id) && !FIXED_ROLES.has(parseGeneratedElementId(element.id).role)
  // 贴在一个框最后一行上的标签（选项右下角的错因）跟着它自己的框走：改的就是那个框才动，旁边框的不动。
  const sitsOn = (tag, box) => tag !== box && tag.type === 'text' && flows(tag) && topOf(tag) > topOf(box) && topOf(tag) < bottomOf(box)
    && tag.left >= box.left && tag.left + tag.width <= box.left + box.width + TOUCH
  const beside = elements.filter(element => element !== target && element.type === 'text' && flows(element) && topOf(element) < edge - TOUCH)
  const staysPut = element => beside.some(box => sitsOn(element, box))
  const rows = rowsBelow(elements.filter(element => element !== target && !isLine(element) && flows(element) && !sitsOn(element, target) && !staysPut(element)), edge)
  let moved = rows
  for (const gap of GAPS) {
    moved = shiftRows(rows, edge, edge + grown, gap)
    if (!moved.length || moved.at(-1).bottom + moved.at(-1).shift <= FLOW_BOTTOM) break
  }
  const shiftAt = y => y < edge - TOUCH ? 0 : (moved.find(row => row.bottom >= y) ?? moved.at(-1))?.shift ?? 0
  // 垫在这个框底下的底色块跟着长高。
  const isBacking = element => element.type === 'shape' && flows(element) && element.top <= topOf(target) && element.left <= target.left
    && element.top + element.height >= edge && element.left + element.width >= target.left + target.width

  return resized.map(element => {
    if (element.id === id) return element
    // 老师自己画的线整条挪，弯度不动。
    if (isLine(element) && !flows(element)) return shiftAt(element.top) ? { ...element, top: element.top + shiftAt(element.top) } : element
    if (isLine(element)) return shiftAt(element.top + element.start[1]) || shiftAt(element.top + element.end[1]) ? moveLine(element, shiftAt) : element
    if (isBacking(element)) return { ...element, height: element.height + grown }
    if (isGeneratedElementId(element.id) && !flows(element)) return element
    if (sitsOn(element, target)) return { ...element, top: element.top + grown }
    if (staysPut(element)) return element
    const shift = shiftAt(topOf(element))
    return shift ? { ...element, top: element.top + shift } : element
  })
}

const GEOMETRY = ['top', 'height', 'start', 'end', 'cubic']
const geometryOf = element => Object.fromEntries(GEOMETRY.filter(key => element[key] !== undefined).map(key => [key, element[key]]))

/**
 * id 这个文本框自动调成 height 高，下面的内容跟着让。rest 记着被推过的元素原来在哪（存在这一页的 slide.flowRest 里，
 * 跟着撤销、保存走）：每次都从原来的版面重新推一遍，所以改过别的框、撤销过、重开过，删回去仍然回到原处。
 */
export function reflow(elements, rest, id, height) {
  const base = elements.map(element => rest?.[element.id] ? { ...element, ...rest[element.id] } : element)
  const heights = elements.flatMap((element, index) => {
    const now = element.id === id ? height : element.height
    return element.type === 'text' && now !== base[index].height ? [{ id: element.id, now, top: base[index].top }] : []
  }).sort((a, b) => a.top - b.top)
  const placed = heights.reduce((layout, box) => flowAfterResize(layout, box.id, box.now), base)
  const moved = base.filter((element, index) => JSON.stringify(geometryOf(element)) !== JSON.stringify(geometryOf(placed[index])))
  return { elements: placed, rest: Object.fromEntries(moved.map(element => [element.id, geometryOf(element)])) }
}
