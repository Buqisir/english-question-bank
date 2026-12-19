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
    return { top: rect.top - originTop, bottom: rect.bottom - originTop, kind, title, chars: (node.textContent || '').trim().length, text: (node.textContent || '').trim().slice(0, 80), bold: allBold(node), passage: node.classList.contains('hd-res-p') }
  })
}

/** 整段的字都加粗了（题号行、「参考范文」「要点」这类小标题）。 */
function allBold(node) {
  const walker = node.ownerDocument.createTreeWalker(node, 4)
  let any = false
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if (!text.textContent.trim()) continue
    if (!text.parentElement?.closest('strong')) return false
    any = true
  }
  return any
}

/** 标签行：只有一行、不超过这么多字（「参考范文」「32. C 细节理解」「Dear Tom,」「Best regards,」）。 */
const LABEL_CHARS = 24
/** 书信结尾的落款客套语：不单独去下一页开头，和上一段连着。 */
/** 原文段内小标题最多这么多字；句末标点（含紧跟的引号）收尾的不算小标题。 */
const PASSAGE_HEAD_CHARS = 60
const SENTENCE_END = /[.?!。？！]["'”’」』）)]*$/u
/** 分号、逗号、顿号收尾的是列表项或半句（写作要求「（1） 介绍拍摄计划；」），也不算小标题。 */
const CLAUSE_END = /[；;，,、]["'”’」』）)]*$/u
/** 七选五备选项：字母开头（A. / B．）。 */
const LETTER_OPTION = /^[A-G]\s*[.．]/
/** 解析框里的题号行：「41. B」「32. C 细节理解」。 */
const QUESTION_NO = /^\d{1,3}\s*[.．]/
/** 解析框里一道题最多算这么多行，再长就按段拆。 */
const QUESTION_UNIT_LINES = 8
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
  const count = unit => lines.filter(line => inside(unit, line)).length
  const groups = []
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]
    if (unit.kind === 'cell') continue
    // 选项：题干加它的选项是一道小题；没有题干、以字母开头的一串（七选五 A–G 备选项）整表不拆。
    // 完形那种「41. A… B…」一行一道题的选项行不算表，行与行之间能拆。
    const letter = item => item?.kind === 'o' && LETTER_OPTION.test(item.text || '')
    if ((unit.kind === 'q' && units[i + 1]?.kind === 'o') || (letter(unit) && letter(units[i + 1]))) {
      let j = i + 1
      while (units[j + 1]?.kind === 'o') j += 1
      groups.push({ top: unit.top, bottom: units[j].bottom, keep: true })
      i = j
      continue
    }
    const n = count(unit)
    const short = n === 1 && (unit.title || unit.chars <= LABEL_CHARS)
    // 标签行：块名、框标题，或一行短段且像标题（整行加粗、冒号收尾、Dear 开头）。只是短的正文行（「线索：…」）不算。
    // 资源块原文里的段内小标题（「Contest Rules」「Awards」「比赛规则」）：单独一行、不超过 PASSAGE_HEAD_CHARS 字、没有句末标点。
    const passageHead = unit.passage && n === 1 && unit.chars <= PASSAGE_HEAD_CHARS && !SENTENCE_END.test(unit.text || '') && !CLAUSE_END.test(unit.text || '')
    const heading = unit.title || passageHead || (short && (unit.bold || /[:：]$/u.test(unit.text || '') || /^dear\b/i.test(unit.text || '')))
    groups.push({ top: unit.top, bottom: unit.bottom, keep: false, short, heading, number: heading && QUESTION_NO.test(unit.text || ''), signOff: short && SIGN_OFF.test(unit.text || '') })
  }
  // 解析框里一道题（题号行加下面几行）是一个单位，题与题之间能拆；超过 QUESTION_UNIT_LINES 行就不强求。
  const numbered = groups.filter(group => group.number)
  numbered.forEach((head, index) => {
    const next = numbered[index + 1]
    const bottom = next ? next.top : Math.max(...groups.map(group => group.bottom))
    const unit = { top: head.top, bottom: next ? next.top - EPS : bottom, keep: true }
    if (count(unit) <= QUESTION_UNIT_LINES) groups.push(unit)
  })
  for (const group of groups) {
    group.lines = lines.filter(line => inside(group, line))
    group.label = group.heading && group.lines.length <= MIN_LINES && lines.some(line => mid(line) > group.bottom)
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
 * 通用检查（第二批回退的教训）：每个换页处，下一页开头第一个拆不开的单位，上一页剩下的空要放不下它；
 * 放得下却挪走了就是「松的换页」。返回 [{ page, room, need, id }]，空数组为好。
 * 跳过：从新一页开始的块、半宽并排。
 */
export function handoutLooseBreaks(items, frags, bodyHeight) {
  const byId = new Map(items.map((item, index) => [item.id, { item, index }]))
  const pages = new Map()
  for (const frag of frags) {
    const list = pages.get(frag.page) ?? []
    list.push(frag)
    pages.set(frag.page, list)
  }
  const last = Math.max(...pages.keys())
  const out = []
  for (let page = 0; page < last; page += 1) {
    const here = pages.get(page) ?? []
    const next = (pages.get(page + 1) ?? []).slice().sort((a, b) => a.y - b.y)
    const first = next[0]
    if (!first || first.col !== undefined || !here.length) continue
    const { item, index } = byId.get(first.id) ?? {}
    if (!item || (item.pageBreak && first.fromY === 0)) continue
    const room = bodyHeight - Math.max(...here.map(frag => frag.y + frag.toY - frag.fromY))
    let need
    if (item.keepWithNext && first.fromY === 0) need = item.height + leadHeight(items[index + 1])
    // 后面跟着答案行（keepWithPrev）：这一块剩下的连同答案行都放得下才算松。
    else if (items[index + 1]?.keepWithPrev) need = item.height - first.fromY + items[index + 1].height
    else need = firstUnitHeight(item, first.fromY)
    if (need <= room - 1) out.push({ page: page + 1, room: Math.round(room), need: Math.round(need), id: item.id })
  }
  return out
}

/** 从 fromY 起这一块第一个拆不开的单位有多高（和 paginateHandout 的切法一致）。 */
function firstUnitHeight(item, fromY) {
  const remaining = item.height - fromY
  if (!item.lines) return remaining
  const rest = item.lines.filter(line => line.top >= fromY - EPS)
  for (let k = MIN_LINES - 1; k < rest.length - MIN_LINES; k += 1) {
    if (!rest[k].glue) return (rest[k].bottom + rest[k + 1].top) / 2 - fromY
  }
  return remaining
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
 * 摆。items: [{ id, height, lines, keepWithNext?, keepWithPrev?, pageBreak?, half?, framed? }]，bodyHeight: 版心高（px）。
 * framed：带框的块（构件、资源块），块底的框不能伸出版心。
 * keepWithPrev：答案行，不单独落到页首：上一块末尾至少带 MIN_LINES 行过来（上一块拆不开就整块一起过来）。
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
    // 后面紧跟的答案行要和这一块的末尾在同一页（规划验收 12-19）。答案行本身比一页还高时不管。
    const tail = items[index + 1]?.keepWithPrev && !items[index + 1].pageBreak && items[index + 1].height <= bodyHeight ? items[index + 1].height : 0
    if (!item.lines) {
      if (y > 0 && y + item.height > bodyHeight + EPS) newPage()
      else if (tail && y > 0 && y + item.height + tail > bodyHeight + EPS && item.height + tail <= bodyHeight + EPS) newPage()
      frags.push({ id: item.id, page, y, fromY: 0, toY: item.height })
      y += item.height
      return
    }
    let fromY = 0
    for (let guard = 0; guard < 500; guard += 1) {
      const avail = bodyHeight - y
      const remaining = item.height - fromY
      const rest = item.lines.filter(line => line.top >= fromY - EPS)
      if (remaining <= avail + EPS && tail && remaining + tail > avail + EPS) {
        // 这一块放得下、答案行放不下：末尾 MIN_LINES 行（往上让开不许切的行）带到下一页陪答案行。
        let fit = rest.length - 1 - MIN_LINES
        while (fit >= 0 && rest[fit].glue) fit -= 1
        if (fit >= MIN_LINES - 1 && rest[fit + 1]) {
          const cut = (rest[fit].bottom + rest[fit + 1].top) / 2
          frags.push({ id: item.id, page, y, fromY, toY: cut })
          fromY = cut
          newPage()
          continue
        }
        // 拆不成（行太少）：整块挪到下一页，前提是整块连答案行一页放得下。
        if (y > 0 && remaining + tail <= bodyHeight + EPS) { newPage(); continue }
      }
      if (remaining <= avail + EPS) {
        frags.push({ id: item.id, page, y, fromY, toY: item.height })
        y += remaining
        return
      }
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
