// 导出 PPT：@openmaic/exporter 出 pptx，再补「点击出现」，整体 DEFLATE 重新打包。类型和说明见 export.d.mts。
// 第三方库由调用方注入（deps），本文件不 import 任何包。
// 补丁来源：导出小试 claude/project-thread-mav5oj @b6987389 scripts/experiments/courseware-bakeoff/patch-pptx.mjs（BUB-472）。
// 和小试不同：元素按导出器 0.1.0 的「每种元素出几个形状」逐个对到 pptx 形状，再核对几何；
// 对不上或对出多个时，这个答案直接显示并 onWarning，绝不把动画挂到别的形状上（Fable 验收 12-10 22:15 PT）。
import { DECK_EXACT_LINE_ROLES, hiddenAtStep, isTransientRevealId, parseGeneratedElementId, revealSteps } from './recipe.mjs'

/**
 * 页面尺寸。导出器 0.1.0 只会写 10 × 5.625 英寸（pptxgenjs 的 LAYOUT_16x9），不能直接指定；
 * 宽屏 13.333 × 7.5 英寸（PowerPoint、WPS 新建演示的默认）的做法：传 ratioPx2Inch = 75（字号跟着换算），
 * 再把 presentation.xml 的页面尺寸改成宽屏。画布 1000 px 宽不变，1 px = 914400 / ratioPx2Inch EMU。
 */
export const DECK_PPTX_SIZES = Object.freeze({
  wide: Object.freeze({ ratioPx2Inch: 75, cx: 12192000, cy: 6858000 }),
  standard: Object.freeze({ ratioPx2Inch: 100, cx: 9144000, cy: 5143500 }),
})
const emuPerPx = size => 914400 / size.ratioPx2Inch

// —— 时间线 XML：每步一次点击，组内第一个 clickEffect，其余 withEffect；效果是淡入 ——

function timingXml(groups, exits) {
  let id = 2
  const effect = (spid, nodeType) => {
    const outer = ++id
    const set = ++id
    const fade = ++id
    return `<p:par><p:cTn id="${outer}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="${nodeType}"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="${set}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${fade}" dur="500"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par>`
  }
  const exit = spid => {
    const outer = ++id
    const fade = ++id
    const set = ++id
    return `<p:par><p:cTn id="${outer}" presetID="10" presetClass="exit" presetSubtype="0" fill="hold" grpId="1" nodeType="withEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:animEffect transition="out" filter="fade"><p:cBhvr><p:cTn id="${fade}" dur="300"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:animEffect><p:set><p:cBhvr><p:cTn id="${set}" dur="1" fill="hold"><p:stCondLst><p:cond delay="299"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="hidden"/></p:to></p:set></p:childTnLst></p:cTn></p:par>`
  }
  const steps = groups.map((group, k) => {
    const click = ++id
    const inner = ++id
    const leaving = exits?.[k] ?? []
    return `<p:par><p:cTn id="${click}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${inner}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${group.map((spid, index) => effect(spid, index === 0 ? 'clickEffect' : 'withEffect')).join('')}${leaving.map(exit).join('')}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`
  }).join('')
  const leavers = new Set((exits ?? []).flat())
  const all = groups.flat()
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${steps}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst>${all.map(spid => `<p:bldP spid="${spid}" grpId="0" animBg="1"/>`).join('')}${[...leavers].map(spid => `<p:bldP spid="${spid}" grpId="1" animBg="1"/>`).join('')}</p:bldLst></p:timing>`
}

// —— 读 pptx 里一页的顶层形状：id 和几何 ——

const SHAPE = /<p:(sp|pic|graphicFrame|cxnSp)>([\s\S]*?)<\/p:\1>/gu

export function slideShapes(xml) {
  const start = xml.indexOf('<p:spTree>')
  const end = xml.lastIndexOf('</p:spTree>')
  if (start < 0 || end < 0) return []
  const tree = xml.slice(start, end)
  const shapes = []
  for (const match of tree.matchAll(SHAPE)) {
    const body = match[2]
    const id = /<p:cNvPr\b[^>]*\bid="(\d+)"/u.exec(body)?.[1]
    const off = /<a:off\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/u.exec(body)
    const ext = /<a:ext\b[^>]*\bcx="(-?\d+)"[^>]*\bcy="(-?\d+)"/u.exec(body)
    if (!id) continue
    shapes.push({ tag: match[1], id, x: off ? Number(off[1]) : null, y: off ? Number(off[2]) : null, cx: ext ? Number(ext[1]) : null, cy: ext ? Number(ext[2]) : null })
  }
  return shapes
}

/** 导出器 0.1.0 给每种元素出几个顶层形状；认不出的类型为 null（这页就不加动画）。 */
function shapeCount(element) {
  switch (element.type) {
    case 'text': return 1 + (element.link ? 1 : 0)
    case 'image': return 1
    case 'shape': return 1 + (element.text ? 1 : 0) + (element.pattern ? 1 : 0)
    case 'line': return 1
    case 'table': return 1
    default: return null
  }
}

function sameGeometry(shape, element, size) {
  const unit = emuPerPx(size)
  if (element.type === 'line') {
    // 弯的线导出器按「端点 + 控制点」的外框写位置（@openmaic/geometry getElementRange）。
    const points = [element.start, element.end, ...(element.cubic ?? [])]
    const xs = points.map(point => point[0] + element.left)
    const ys = points.map(point => point[1] + element.top)
    const box = { left: Math.min(...xs), top: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
    const near2 = (emu, px) => emu !== null && Math.abs(emu - Math.round(px * unit)) <= unit * 2
    return near2(shape.x, box.left) && near2(shape.y, box.top) && near2(shape.cx, box.width) && near2(shape.cy, box.height)
  }
  // 容差 1px。
  const near = (emu, px) => emu !== null && Math.abs(emu - Math.round(px * unit)) <= unit
  return near(shape.x, element.left) && near(shape.y, element.top) && near(shape.cx, element.width) && near(shape.cy, element.height)
}

/**
 * 把一页的答案步骤对到形状 id。返回 { groups, shown }：groups 是对上的步骤（形状 id），
 * shown 是对不上、改为直接显示的元素 id 和原因。
 */
export function matchRevealShapes(shapes, elements, steps, size = DECK_PPTX_SIZES.standard) {
  const counts = elements.map(shapeCount)
  const shown = []
  const wanted = new Set(steps.flat())
  if (counts.some(count => count === null)) {
    for (const id of wanted) shown.push({ id, reason: '这页有导出器版本不认识的元素类型' })
    return { groups: [], shown }
  }
  const total = counts.reduce((sum, count) => sum + count, 0)
  const offset = shapes.length - total // 页首可能有 SVG 背景图；为负说明对不上。
  if (offset < 0 || offset > 1) {
    for (const id of wanted) shown.push({ id, reason: `形状数 ${shapes.length} 和元素推算的 ${total} 对不上` })
    return { groups: [], shown }
  }
  const byElement = new Map()
  let cursor = offset
  elements.forEach((element, index) => {
    byElement.set(element.id, { element, shapes: shapes.slice(cursor, cursor + counts[index]) })
    cursor += counts[index]
  })
  const resolved = new Map()
  for (const id of wanted) {
    const entry = byElement.get(id)
    if (!entry) { shown.push({ id, reason: '页上没有这个元素' }); continue }
    // 只认一个形状：主形状几何必须和元素一致，且这个元素只出了一个形状（出多个就是「对出多个」）。
    if (entry.shapes.length !== 1) { shown.push({ id, reason: `这个元素导出成 ${entry.shapes.length} 个形状` }); continue }
    const [shape] = entry.shapes
    if (!sameGeometry(shape, entry.element, size)) { shown.push({ id, reason: '形状位置和元素不一致' }); continue }
    resolved.set(id, shape.id)
  }
  const groups = steps.map(step => step.map(id => resolved.get(id)).filter(Boolean)).filter(group => group.length)
  return { groups, shown, resolved }
}

/**
 * 导出器里的 pptxgenjs 给同一段里的每个 run 都写一个 <a:pPr>（段落属性），一段多个 run（中英分字体、划线）时
 * 一个 <a:p> 里就有好几个 pPr，不合 OOXML（pPr 只能在段首出现一次），PowerPoint 可能提示修复。
 * 同一段的 pPr 内容相同，只留段首那个。
 */
const PARAGRAPH = /<a:p>([\s\S]*?)<\/a:p>/gu
const PARAGRAPH_PROPS = /<a:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:pPr>)/gu
export function dedupeParagraphProps(xml) {
  return xml.replace(PARAGRAPH, (whole, body) => {
    let seen = false
    const fixed = body.replace(PARAGRAPH_PROPS, props => {
      if (seen) return ''
      seen = true
      return props
    })
    return fixed === body ? whole : `<a:p>${fixed}</a:p>`
  })
}

/**
 * 导出器把行距写成百分比，PowerPoint 按各字体自己的行高去乘，英文行比画布矮、带中文的行比画布高，标色块就对不上字。
 * 原文、题干、选项这几种框改成固定行距：正好 lineHeight × 这一段的字号。
 */
export function exactLineSpacing(xml, elements) {
  const heights = new Map(elements.filter(element => element.type === 'text' && DECK_EXACT_LINE_ROLES.includes(parseGeneratedElementId(element.id)?.role)).map(element => [element.id, element.lineHeight]))
  if (!heights.size) return xml
  const shapes = slideShapes(xml)
  const counts = elements.map(shapeCount)
  const offset = shapes.length - counts.reduce((sum, count) => sum + (count ?? NaN), 0)
  if (!(offset === 0 || offset === 1)) return xml
  const byShape = new Map()
  let cursor = offset
  elements.forEach((element, index) => {
    if (heights.has(element.id)) byShape.set(shapes[cursor].id, heights.get(element.id))
    cursor += counts[index]
  })
  return xml.replace(/<p:sp>[\s\S]*?<\/p:sp>/gu, shape => {
    const lineHeight = byShape.get(/<p:cNvPr\b[^>]*\bid="(\d+)"/u.exec(shape)?.[1])
    if (!lineHeight) return shape
    return shape.replace(PARAGRAPH, paragraph => {
      const size = Math.max(0, ...[...paragraph.matchAll(/<a:rPr\b[^>]*\bsz="(\d+)"/gu)].map(match => Number(match[1])))
      return size ? paragraph.replace(/<a:lnSpc>[\s\S]*?<\/a:lnSpc>/u, `<a:lnSpc><a:spcPts val="${Math.round(size * lineHeight)}"/></a:lnSpc>`) : paragraph
    })
  })
}

function insertTiming(xml, groups, exits) {
  const timing = timingXml(groups, exits)
  const extAt = xml.lastIndexOf('<p:extLst>')
  if (extAt > xml.lastIndexOf('</p:cSld>') && xml.lastIndexOf('</p:cSld>') >= 0) return xml.slice(0, extAt) + timing + xml.slice(extAt)
  return xml.replace('</p:sld>', `${timing}</p:sld>`)
}

export async function addClickReveal(pptx, pages, JSZip, onWarning, size = DECK_PPTX_SIZES.standard) {
  const zip = await JSZip.loadAsync(pptx)
  if (size !== DECK_PPTX_SIZES.standard) {
    const presentation = zip.file('ppt/presentation.xml')
    const xml = presentation ? await presentation.async('string') : ''
    if (!/<p:sldSz\b[^>]*\/>/u.test(xml)) throw new Error('导出的 pptx 里找不到页面尺寸')
    zip.file('ppt/presentation.xml', xml.replace(/<p:sldSz\b[^>]*\/>/u, `<p:sldSz cx="${size.cx}" cy="${size.cy}"/>`))
  }
  for (let index = 0; index < pages.length; index += 1) {
    const { elements, steps } = pages[index]
    const file = `ppt/slides/slide${index + 1}.xml`
    const entry = zip.file(file)
    if (!entry) { if (steps?.length) onWarning?.(`第 ${index + 1} 页找不到 ${file}，答案直接显示`); continue }
    const original = await entry.async('string')
    let xml = exactLineSpacing(dedupeParagraphProps(original), elements)
    if (steps?.length) {
      const { groups, shown, resolved } = matchRevealShapes(slideShapes(xml), elements, steps, size)
      for (const item of shown) onWarning?.(`第 ${index + 1} 页的答案 ${item.id} 直接显示：${item.reason}`)
      // 每一下点击时，收起上一步里的「只显示一步」元素。
      const kept = steps.filter(step => step.some(id => resolved?.has(id)))
      const exits = kept.map((step, k) => (k === 0 ? [] : kept[k - 1].filter(isTransientRevealId).map(id => resolved.get(id)).filter(Boolean)))
      if (groups.length) xml = insertTiming(xml, groups, exits)
    }
    if (xml !== original) zip.file(file, xml)
  }
  const inBrowser = typeof Blob !== 'undefined' && pptx instanceof Blob && typeof document !== 'undefined'
  return zip.generateAsync({
    type: inBrowser ? 'blob' : 'uint8array',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
}

function fileNameOf(title) {
  const base = String(title || '讲评课件').replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 80)
  return `${base || '讲评课件'}.pptx`
}

export async function exportDeckPptx(recipe, deps, options = {}) {
  const mode = options.answers ?? 'click'
  const wanted = options.pageIds ? new Set(options.pageIds) : null
  const pages = recipe.pages.filter(page => !wanted || wanted.has(page.id))
  if (!pages.length) throw new Error('没有要导出的页')
  const prepared = pages.map(page => {
    const answers = new Set(page.answerElementIds)
    // 直接显示答案时四张讲解卡会叠在一起：照放映最后一步的样子出。
    const hidden = mode === 'hidden' ? answers : mode === 'shown' ? new Set(hiddenAtStep(page, revealSteps(page).length)) : null
    const elements = hidden ? page.slide.elements.filter(element => !hidden.has(element.id)) : page.slide.elements
    return { slide: { ...page.slide, elements }, steps: mode === 'click' ? revealSteps(page) : [], notes: page.notes }
  })
  const warn = message => options.onWarning?.(message)
  // 对形状时用规范化之后的元素：导出器拿到的就是它们（normalizeSlide 可能补字段或丢掉坏元素）。
  const normalized = prepared.map(item => deps.normalizeSlide(item.slide))
  const size = DECK_PPTX_SIZES[options.size ?? 'wide']
  if (!size) throw new Error(`不认识的页面尺寸 ${options.size}`)
  const raw = await deps.exportPptx(normalized, {
    ratioPx2Inch: size.ratioPx2Inch,
    ratioPx2Pt: size.ratioPx2Inch / 72,
    speakerNotes: prepared.map(item => item.notes || undefined),
    onWarning: message => warn(String(message)),
  })
  // 补丁的每条警告就是一个改为直接显示的答案元素（找不到这页时按这页的答案元素个数算）。
  let shownAnswers = 0
  const steps = prepared.map(item => item.steps.flat().length)
  const revealWarn = message => {
    const missingPage = /^第 (\d+) 页找不到 /u.exec(message)
    shownAnswers += missingPage ? steps[Number(missingPage[1]) - 1] ?? 0 : 1
    warn(message)
  }
  const data = await addClickReveal(raw, prepared.map((item, index) => ({ elements: normalized[index]?.elements ?? item.slide.elements, steps: item.steps })), deps.JSZip, revealWarn, size)
  const bytes = data instanceof Uint8Array ? data.byteLength : data.size
  return { data, bytes, pages: prepared.length, fileName: fileNameOf(recipe.title), shownAnswers }
}
