// 讲义台分页：按块量高度往 A4 页上摆（小试 BUB-533 做法 1）。屏幕和服务端 PDF 用这同一份。
//
// 两步：
// 1. 量（measureHandoutBlock）：块在一个不缩放、和版心一样宽的隐藏容器里画好，量出总高度；
//    文字块再量出每一行字的上下沿（相对块顶）。量高度永远在不缩放的容器里量（补测 B1：zoom 会改折行）。
// 2. 摆（paginateHandout）：纯算术，不碰 DOM。文字块按行拆到下一页；构件整块不跨页，放不下挪到下一页；
//    标题跟着下一块走；pageBreak 的块从新一页开始；拆开的段落每边至少两行。
//
// 半宽构件相邻两块并成一行（片段多一个 col：0 左栏、1 右栏）。
// 每个摆出来的片段是 { id, page, y, fromY, toY }：块从 fromY 到 toY 那一截，放在第 page 页版心里 y 处。
// 画的时候整块画出来，用一个高 toY - fromY、overflow:hidden 的框截出这一截（屏幕和 PDF 都这样），
// 所以拆开的段落折行和不拆时一模一样，不用另算续段的缩进和对齐。
// 切口放在上一行字底和下一行字顶的正中，不会切到字。

const EPS = 0.5
const MIN_LINES = 2

/** 把一串矩形按竖直方向并成行：返回 [{ top, bottom }]，按从上到下排。 */
export function groupLineRects(rects, originTop) {
  const lines = []
  const sorted = [...rects].filter(rect => rect.height > 0 || rect.width > 0).sort((a, b) => a.top - b.top || b.bottom - a.bottom)
  for (const rect of sorted) {
    const top = rect.top - originTop
    const bottom = rect.bottom - originTop
    const last = lines[lines.length - 1]
    // 同一行里大小不一的字（加粗、着重号）上下沿不完全一样：中线落在上一行里就算同一行。
    if (last && (top + bottom) / 2 < last.bottom) {
      last.top = Math.min(last.top, top)
      last.bottom = Math.max(last.bottom, bottom)
    } else {
      lines.push({ top, bottom })
    }
  }
  return lines
}

/**
 * 量一块。el 是块的外层元素（已经放在量高度容器里）。textEl 是文字所在的元素（文字块），构件传 null。
 * 返回 { height, lines }；lines 为 null 表示整块不拆。
 */
export function measureHandoutBlock(el, textEl, { textOnly = false } = {}) {
  const box = el.getBoundingClientRect()
  const height = box.height
  if (!textEl) return { height, lines: null }
  const rects = textOnly ? textLineRects(textEl) : (() => {
    const range = el.ownerDocument.createRange()
    range.selectNodeContents(textEl)
    const out = Array.from(range.getClientRects())
    range.detach?.()
    return out
  })()
  const lines = groupLineRects(rects, box.top)
  if (lines.length > 1) markLineGlue(lines, textUnits(textEl, box.top))
  return { height, lines: lines.length > 1 ? lines : null }
}

/**
 * 块里的段落单位（拆页规矩看的「一段」「一道小题」「一个标签行」），相对块顶。
 * kind：p 段落；q 小题题干；o 选项；cell 两栏生词的一格（不参与）。title：块名、出处行、框标题、图表占位行，算标签。
 * 服务端 PDF 的量法（server/workshop/handoutPdf.mjs readGeometry）照抄这一段。
 */
export function textUnits(textEl, originTop) {
  const found = textEl.querySelectorAll('p, .hd-res-head')
  const list = found.length ? [...found] : [textEl]
  return list.map((node) => {
    const rect = node.getBoundingClientRect()
    const kind = node.closest('.hd-res-wgrid') ? 'cell' : node.classList.contains('hd-res-q') ? 'q' : node.classList.contains('hd-res-o') ? 'o' : 'p'
    const title = node.classList.contains('hd-res-head') || node.classList.contains('hd-res-h') || !!node.closest('.hd-box-title')
    return { top: rect.top - originTop, bottom: rect.bottom - originTop, kind, title, chars: (node.textContent || '').trim().length, text: (node.textContent || '').trim().slice(0, 40) }
  })
}

/** 标签行：只有一行、不超过这么多字（「参考范文」「32. C 细节理解」「Dear Tom,」「Best regards,」）。 */
const LABEL_CHARS = 24
/** 书信结尾的落款客套语：不单独去下一页开头，和上一段连着。 */
const SIGN_OFF = /^(best|kind|warm(est)?|warm)?\s*(regards|wishes)\b|^(yours|sincerely|faithfully|cheers|love)\b/i

/**
 * 给每一行标 glue：true 表示这一行和下一行之间不许切（第二批验收 a/b/c，屏幕和 PDF 共用）。
 * - 一道小题（题干加全部选项）不拆；七选五的选项表整表不拆；
 * - 一段拆开时两边各至少 MIN_LINES 行；
 * - 标签行（块名、框标题、只有一行的短段）后面至少跟 MIN_LINES 行才许切；
 * - 切开后下一页不能只剩几行短行；书信落款客套语（Best regards, / Yours,）不做下一页的开头。
 */
export function markLineGlue(lines, units) {
  const mid = line => (line.top + line.bottom) / 2
  const inside = (unit, line) => mid(line) > unit.top && mid(line) < unit.bottom
  const groups = []
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]
    if (unit.kind === 'cell') continue
    // 七选五这类没有题干的选项表（连着的选项）也整表不拆。
    if (unit.kind === 'o') {
      let j = i
      while (units[j + 1]?.kind === 'o') j += 1
      groups.push({ top: unit.top, bottom: units[j].bottom, keep: true })
      i = j
      continue
    }
    if (unit.kind === 'q' && units[i + 1]?.kind === 'o') {
      let j = i + 1
      while (units[j + 1]?.kind === 'o') j += 1
      groups.push({ top: unit.top, bottom: units[j].bottom, keep: true })
      i = j
      continue
    }
    const count = lines.filter(line => inside(unit, line)).length
    const short = count === 1 && (unit.title || unit.chars <= LABEL_CHARS)
    groups.push({ top: unit.top, bottom: unit.bottom, keep: false, short, title: unit.title, signOff: short && SIGN_OFF.test(unit.text || '') })
  }
  for (const group of groups) {
    group.lines = lines.filter(line => inside(group, line))
    group.label = (group.short || (group.title && group.lines.length <= MIN_LINES)) && lines.some(line => mid(line) > group.bottom)
  }
  for (let i = 0; i < lines.length - 1; i += 1) {
    const cut = (lines[i].bottom + lines[i + 1].top) / 2
    let glue = false
    for (const group of groups) {
      const before = group.lines.filter(line => mid(line) < cut).length
      const after = group.lines.length - before
      if (before && after && (group.keep || before < MIN_LINES || after < MIN_LINES)) glue = true
      else if (group.signOff && group.top >= cut - EPS && !lines.some(line => mid(line) > cut && mid(line) < group.top)) glue = true
      else if (group.label && group.bottom <= cut + EPS && lines.filter(line => mid(line) > group.bottom && mid(line) < cut).length < MIN_LINES) glue = true
      if (glue) break
    }
    if (!glue) {
      const rest = lines.slice(i + 1)
      const shortOnly = rest.length <= 3 && rest.every(line => groups.some(group => group.short && inside(group, line)))
      if (shortOnly) glue = true
    }
    if (glue) lines[i].glue = true
  }
  return lines
}

/**
 * 只取字的行盒（不要里面块级元素自己的框）：构件里有标题、正文两栏 div，
 * 整段选中的 getClientRects 会把 div 的整框也算进去，并行时成了一行通天高。
 * 服务端 PDF 的量法（server/workshop/handoutPdf.mjs readGeometry）照抄这一段。
 */
export function textLineRects(textEl) {
  const doc = textEl.ownerDocument
  const range = doc.createRange()
  const walker = doc.createTreeWalker(textEl, 4 /* NodeFilter.SHOW_TEXT */)
  const out = []
  const cells = new Set()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue
    // 两栏生词的一个词条整格算一行：左右两栏折行不一样时，不把一个词条从中间截开
    // （屏幕和 PDF 字宽差一点点时折行会差一个字，按格截两边截得一样）。
    const cell = node.parentElement?.closest('.hd-res-wgrid > *')
    if (cell) {
      if (!cells.has(cell)) { cells.add(cell); out.push(cell.getBoundingClientRect()) }
      continue
    }
    range.selectNodeContents(node)
    out.push(...Array.from(range.getClientRects()))
  }
  range.detach?.()
  return out
}

/**
 * 标题下面至少要跟着的高度：下一块拆得开（文字块、资源块，行数够两边各留 MIN_LINES 行）
 * 就是它的前 MIN_LINES 行；拆不开（行太少、构件）就是整块，不然整块挪走时标题落单。
 */
function leadHeight(item) {
  if (!item) return 0
  const lines = item.lines
  if (lines?.length >= 2 * MIN_LINES) {
    // 前 MIN_LINES 行，再往后数到第一个许切的地方（小题、标签行要连着带走）。
    for (let i = MIN_LINES - 1; i < lines.length - MIN_LINES; i += 1) if (!lines[i].glue) return lines[i].bottom
    return item.height
  }
  return item.height
}

/**
 * 摆。items: [{ id, height, lines, keepWithNext?, pageBreak?, half?, framed? }]，bodyHeight: 版心高（px）。
 * framed：带框的块（构件、资源块），块底的框不能伸出版心。
 * 返回 { frags, pageCount }。
 */
export function paginateHandout(items, bodyHeight) {
  const frags = []
  let page = 0
  let y = 0
  const newPage = () => { page += 1; y = 0 }
  let pairTail = null
  items.forEach((item, index) => {
    if (item === pairTail) return
    // 半宽并排：相邻两块半宽构件并成一行，行高取高的那块，第二块放右栏（col 1）。
    const partner = item.half && !item.lines && items[index + 1]?.half && !items[index + 1].lines && !items[index + 1].pageBreak ? items[index + 1] : null
    if (partner) {
      pairTail = partner
      const height = Math.max(item.height, partner.height)
      if (item.pageBreak && y > 0) newPage()
      if (y > 0 && y + height > bodyHeight + EPS) newPage()
      frags.push({ id: item.id, page, y, fromY: 0, toY: item.height, col: 0 })
      frags.push({ id: partner.id, page, y, fromY: 0, toY: partner.height, col: 1 })
      y += height
      return
    }
    if (item.pageBreak && y > 0) newPage()
    if (item.keepWithNext && y > 0) {
      // 下一块拆不开又比一整页还高时不管（标题跟过去也放不下）。
      const need = item.height + leadHeight(items[index + 1])
      if (need <= bodyHeight + EPS && y + need > bodyHeight + EPS) newPage()
    }
    if (!item.lines) {
      if (y > 0 && y + item.height > bodyHeight + EPS) newPage()
      frags.push({ id: item.id, page, y, fromY: 0, toY: item.height })
      y += item.height
      return
    }
    let fromY = 0
    for (let guard = 0; guard < 500; guard += 1) {
      const avail = bodyHeight - y
      const remaining = item.height - fromY
      if (remaining <= avail + EPS) {
        frags.push({ id: item.id, page, y, fromY, toY: item.height })
        y += remaining
        return
      }
      const rest = item.lines.filter(line => line.top >= fromY - EPS)
      let fit = -1
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i].bottom - fromY <= avail + EPS) fit = i
        else break
      }
      if (fit === rest.length - 1 && !item.framed) {
        // 字全放得下，只有块底的留白超出版心：整块留在这一页，不在下一页留一截空的续段（补测 B2）。
        frags.push({ id: item.id, page, y, fromY, toY: item.height })
        y = Math.min(bodyHeight, y + remaining)
        return
      }
      // 带框的块（构件、资源块）底下是边框和内边距，看得见，不许伸出版心：少放一行，拆到下一页。
      if (fit === rest.length - 1) fit = rest.length - 2
      // 拆开时每边至少两行（规划验收 2026-12-18）：下一页只会剩一行就少放一行；这一页放不下两行就整段挪。
      if (fit >= 0 && rest.length - (fit + 1) < MIN_LINES) fit = Math.min(fit, rest.length - 1 - MIN_LINES)
      // 行上标了「不和下一行分开」的（小题、标签行、段落两边各两行）：切口往上挪到许切的地方。
      while (fit >= 0 && rest[fit].glue) fit -= 1
      if (fit < MIN_LINES - 1) {
        if (y > 0) { newPage(); continue }
        // 一整页都放不下（不会真发生）：页顶硬拆，能放几行放几行。
        fit = Math.max(0, rest.findIndex(line => line.bottom - fromY > avail + EPS) - 1)
      }
      if (!rest[fit + 1]) {
        // 量出来的行不成序（不该发生）：整块放这儿，不拆。
        frags.push({ id: item.id, page, y, fromY, toY: item.height })
        y = Math.min(bodyHeight, y + remaining)
        return
      }
      // 切口在两行正中，但不超过版心底（段间距大时正中会落到版心外，第二批验收 3）。
      const cut = Math.min((rest[fit].bottom + rest[fit + 1].top) / 2, fromY + avail)
      frags.push({ id: item.id, page, y, fromY, toY: cut })
      fromY = cut
      newPage()
    }
  })
  const pageCount = frags.length ? frags[frags.length - 1].page + 1 : 1
  return { frags, pageCount }
}
