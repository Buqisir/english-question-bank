// 从题库数据生成课件页。类型和说明见 generate.d.mts。纯函数，运行时不调模型。
// 版式：1000 × 562.5 画布，左右边距 50，顶条 + 小标题 + 标题，内容区到 y=518，页脚一行。
// 每个文本框的高度都由文字测量算出（留 8% 余量）；放不下就缩字号，再放不下就分页或截取依据句附近的句子。
import { DECK_CANVAS, generatedElementId, newDeckPageId } from './recipe.mjs'
import { DECK_FONT_EN, DECK_FONT_ZH, boxHeight, estimateTextMeasurer } from './measure.mjs'
import { sha256 } from '../paper-canonical/stable.mjs'

export const DECK_PAGE_KIND_LABELS = Object.freeze({
  cover: '封面', structure: '语篇结构', passage: '原文', question: '每题一页', distractor: '干扰项错因',
  sentence: '长难句', vocab: '考点词', grammar: '语法填空单句', qr: '扫码回到题库', text: '文字页', blank: '空白页',
})

/** 配色（DESIGN.md：纸页底、暖墨、石板墨、次要灰、暖边、成功绿；答案底用成功绿的浅色）。 */
export const DECK_COLORS = Object.freeze({
  paper: '#F6F6F4', ink: '#2C2820', muted: '#5A6C75', slate: '#29424D', line: '#E6E2D7',
  answer: '#1E7A4C', answerBg: '#DDF1E7', head: '#ECEAE3', white: '#FFFFFF',
})
const C = DECK_COLORS

const MARGIN = 50
const CONTENT_WIDTH = DECK_CANVAS.width - MARGIN * 2
const CONTENT_BOTTOM = 518
const FOOTER_TOP = 524
const GAP = 12
/** 装饰元素的角色：不参与「生成块不重叠」检查。 */
export const DECK_DECORATION_ROLES = Object.freeze(['bar', 'rule', 'divider'])

const ORDER = ['cover', 'structure', 'passage', 'question', 'distractor', 'sentence', 'vocab', 'grammar', 'qr']
const DEFAULT_OFF = new Set(['distractor', 'qr'])

const hex16 = value => sha256(value).slice('sha256:'.length, 'sha256:'.length + 16)
const esc = value => String(value).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;')
const CJK_RANGES = '\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F'
const CJK = new RegExp(`[${CJK_RANGES}]`, 'u')
const SCRIPT_PIECES = new RegExp(`[${CJK_RANGES}]+|[^${CJK_RANGES}]+`, 'gu')

// —— 文字块：同一份描述既出 HTML 又拿去测量，两边一致 ——

/** run：{ text, bold?, color?, underline?, script? }。 */
const run = (value, extra = {}) => ({ text: String(value ?? ''), ...extra })

/**
 * 按字符切开中英文：中文字（含全角标点）一段，其余（英文、数字、半角标点、空格）一段。
 * 英文段用 Times New Roman，中文段用文本框默认的微软雅黑；HTML 和测量都用切开后的 run，两边一致。
 * 给了 script 的 run（空格线、网址）不切。
 */
function byScript(items) {
  return items.flatMap(item => {
    if (item.blank || item.script) return [{ ...item, script: item.script ?? 'en' }]
    return (item.text.match(SCRIPT_PIECES) ?? []).map(piece => ({ ...item, text: piece, script: CJK.test(piece) ? 'zh' : 'en' }))
  })
}

function runHtml(item) {
  let html = esc(item.text)
  if (item.blank) html = '&nbsp;'.repeat(item.blank)
  if (item.underline || item.blank) html = `<span style="text-decoration: underline;">${html}</span>`
  if (item.bold) html = `<strong>${html}</strong>`
  if (item.color) html = `<span style="color: ${item.color};">${html}</span>`
  if (item.script === 'en') html = `<span style="font-family: ${DECK_FONT_EN};">${html}</span>`
  return html
}

function blockHtml(paragraphs, fontSize, align) {
  const style = `font-size: ${fontSize}px;${align ? ` text-align: ${align};` : ''}`
  return paragraphs.map(paragraph => `<p style="${style}">${byScript(paragraph).map(runHtml).join('')}</p>`).join('')
}

function measureRuns(paragraphs) {
  return paragraphs.map(paragraph => byScript(paragraph).map(item => ({
    text: item.blank ? ' '.repeat(item.blank) : item.text,
    script: item.script,
    bold: Boolean(item.bold),
  })))
}

/** 文本元素。size 可以是一串候选字号（从大到小），取第一个高度 ≤ maxHeight 的；都放不下时返回 null。 */
function fitText(ctx, role, index, { left, top, width, paragraphs, size, lineHeight = 1.4, color = C.ink, fill, maxHeight = Infinity, align, minHeight = 0, paragraphGap = 0 }) {
  const sizes = Array.isArray(size) ? size : [size]
  for (const fontSize of sizes) {
    const height = Math.max(minHeight, boxHeight(ctx.measure, { paragraphs: measureRuns(paragraphs), fontSize, lineHeight, width, paragraphGap }))
    if (height > maxHeight) continue
    return {
      id: generatedElementId(role, index),
      type: 'text',
      left, top, width, height,
      rotate: 0,
      content: blockHtml(paragraphs, fontSize, align),
      defaultFontName: DECK_FONT_ZH,
      defaultColor: color,
      lineHeight,
      // 段距写明（0 也写）：不写时导出器默认每段前加 5px，PPT 里会比画布高。
      paragraphSpace: paragraphGap,
      ...(fill ? { fill } : {}),
    }
  }
  return null
}

function rect(role, index, left, top, width, height, fill) {
  return {
    id: generatedElementId(role, index), type: 'shape', left, top, width, height, rotate: 0,
    path: 'M 0 0 L 1 0 L 1 1 L 0 1 Z', viewBox: [1, 1], fill, fixedRatio: false,
  }
}

const CELL_PAD_X = 8
const CELL_PAD_Y = 6
const CELL_LINE_HEIGHT = 1.35

/** 表格：按每格文字测量出行高；放不下 maxHeight 时返回 null。rows[0] 是表头。 */
function fitTable(ctx, role, index, { left, top, width, colWidths, rows, size, maxHeight = Infinity, enCols = [] }) {
  const sizes = Array.isArray(size) ? size : [size]
  for (const fontSize of sizes) {
    const rowHeights = rows.map((row, rowIndex) => Math.max(...row.map((cell, colIndex) => {
      const innerWidth = colWidths[colIndex] * width - CELL_PAD_X * 2
      const { height } = ctx.measure({
        paragraphs: [[{ text: cell, script: CJK.test(cell) ? 'zh' : 'en', bold: rowIndex === 0 }]],
        // measure 会再扣掉文本框内边距 2 × DECK_TEXT_PADDING（20），这里加回去，量的正好是格子的文字宽。
        fontSize, lineHeight: CELL_LINE_HEIGHT, width: innerWidth + 20,
      })
      return Math.ceil((height + CELL_PAD_Y * 2 + 4) * 1.08)
    })))
    const height = rowHeights.reduce((sum, value) => sum + value, 0)
    if (height > maxHeight) continue
    return {
      id: generatedElementId(role, index),
      type: 'table',
      left, top, width, height,
      rotate: 0,
      outline: { width: 1, style: 'solid', color: C.line },
      colWidths,
      cellMinHeight: Math.min(...rowHeights),
      rowHeights,
      data: rows.map((row, rowIndex) => row.map((cell, colIndex) => ({
        id: `${generatedElementId(role, index)}:c${rowIndex}-${colIndex}`,
        colspan: 1,
        rowspan: 1,
        text: `<p style="line-height: ${CELL_LINE_HEIGHT};">${esc(cell)}</p>`,
        padding: `${CELL_PAD_Y}px ${CELL_PAD_X}px`,
        vAlign: 'top',
        style: {
          fontsize: `${fontSize}px`,
          fontname: rowIndex > 0 && enCols.includes(colIndex) ? DECK_FONT_EN : DECK_FONT_ZH,
          color: C.ink,
          bold: rowIndex === 0,
          backcolor: rowIndex === 0 ? C.head : C.white,
        },
      }))),
    }
  }
  return null
}

function slideOf(id, elements) {
  return {
    id,
    viewportSize: DECK_CANVAS.width,
    viewportRatio: DECK_CANVAS.ratio,
    theme: { backgroundColor: C.paper, themeColors: [C.slate], fontColor: C.ink, fontName: DECK_FONT_ZH },
    background: { type: 'solid', color: C.paper },
    elements,
  }
}

/** 顶条 + 小标题 + 标题；返回元素和标题下沿。title 太长时缩字号（26 → 18）。 */
function header(ctx, kicker, title, { titleRuns } = {}) {
  const elements = [rect('bar', 1, 0, 0, DECK_CANVAS.width, 6, C.slate)]
  const kickerEl = fitText(ctx, 'kicker', 1, { left: MARGIN, top: 18, width: CONTENT_WIDTH, paragraphs: [[run(kicker)]], size: 14, lineHeight: 1.3, color: C.muted })
  elements.push(kickerEl)
  let bottom = kickerEl.top + kickerEl.height
  if (title || titleRuns) {
    const titleEl = fitText(ctx, 'title', 1, {
      left: MARGIN, top: bottom, width: CONTENT_WIDTH,
      paragraphs: [titleRuns ?? [run(title, { bold: true })]],
      size: [26, 24, 22, 20, 18], lineHeight: 1.3, maxHeight: 120,
    }) ?? fitText(ctx, 'title', 1, { left: MARGIN, top: bottom, width: CONTENT_WIDTH, paragraphs: [titleRuns ?? [run(title, { bold: true })]], size: 16, lineHeight: 1.3 })
    elements.push(titleEl)
    bottom = titleEl.top + titleEl.height
  }
  return { elements, bottom: bottom + 6 }
}

function footer(ctx, source) {
  return fitText(ctx, 'footer', 1, {
    left: MARGIN, top: FOOTER_TOP, width: CONTENT_WIDTH,
    paragraphs: [[run(`${source.paperTitle} · ${source.groupTitle}`)]], size: 11, lineHeight: 1.2, color: C.muted,
  })
}

function makePage(ctx, source, ref, elements, answerElementIds, notes, fingerprint) {
  const id = ctx.pageId ?? newDeckPageId()
  return {
    id,
    kind: ref.kind,
    origin: { ref, fingerprint: fingerprint ?? source.fingerprint },
    slide: slideOf(id, [...elements, footer(ctx, source)].filter(Boolean)),
    answerElementIds,
    notes,
  }
}

const rangeLabel = source => (source.questionRange.from === source.questionRange.to
  ? `第 ${source.questionRange.from} 题` : `第 ${source.questionRange.from}–${source.questionRange.to} 题`)

function countBy(values) {
  const counts = new Map()
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts.entries()].map(([name, count]) => `${name} ${count}`).join(' · ')
}

// —— 各类页面 ——

function coverPage(ctx, source) {
  const elements = [rect('bar', 1, 0, 0, DECK_CANVAS.width, 6, C.slate)]
  const kicker = fitText(ctx, 'kicker', 1, { left: 70, top: 112, width: 860, paragraphs: [[run(`${source.paperTitle} · 试卷讲评`)]], size: 16, lineHeight: 1.3, color: C.muted })
  const title = fitText(ctx, 'title', 1, { left: 70, top: kicker.top + kicker.height, width: 860, paragraphs: [[run(source.groupTitle, { bold: true })]], size: [40, 34, 28], lineHeight: 1.25, maxHeight: 130 })
  const meta = [rangeLabel(source)]
  if (source.genre) meta.push(source.genre)
  if (source.kind === 'grammar-fill') meta.push(`${source.blanks.length} 空`)
  else if (source.wordCount) meta.push(`${source.wordCount} 词`)
  const stats = source.kind === 'reading' ? countBy(source.questions.map(question => question.skill)) : countBy(source.blanks.map(blank => blank.point))
  const lines = [[run(meta.join(' · '))]]
  if (stats) lines.push([run(stats)])
  const metaEl = fitText(ctx, 'meta', 1, { left: 70, top: title.top + title.height + 4, width: 860, paragraphs: lines, size: 17, lineHeight: 1.5, color: C.muted })
  elements.push(kicker, title, metaEl)
  let bottom = metaEl.top + metaEl.height + 14
  elements.push(rect('rule', 1, 80, bottom, 80, 3, C.slate))
  bottom += 3 + GAP
  if (source.overview) {
    const overview = fitText(ctx, 'overview', 1, { left: 70, top: bottom, width: 860, paragraphs: [[run(source.overview)]], size: [16, 15, 14, 13], lineHeight: 1.6, maxHeight: CONTENT_BOTTOM - bottom })
    if (overview) elements.push(overview)
  }
  const notes = [`开场：${source.paperTitle}${source.groupTitle}，${rangeLabel(source)}。`, stats ? `本组设问：${stats}。` : '', source.overview ?? ''].filter(Boolean).join('\n')
  return [makePage(ctx, source, { kind: 'cover' }, elements, [], notes)]
}

function tablePages(ctx, source, kind, { kicker, title, colWidths, head, rows, size = [15, 14, 13], enCols, notes }) {
  if (!rows.length) return []
  const pages = []
  let start = 0
  let part = 0
  while (start < rows.length) {
    const top = header(ctx, kicker, title)
    const maxHeight = CONTENT_BOTTOM - top.bottom
    let end = rows.length
    let table = null
    // 从全部剩余行往下减，直到放得下（至少一行；一行都放不下时用最小字号硬放，单测会抓溢出）。
    while (end > start) {
      table = fitTable(ctx, 'table', 1, { left: MARGIN, top: top.bottom, width: CONTENT_WIDTH, colWidths, rows: [head, ...rows.slice(start, end)], size, maxHeight, enCols })
      if (table) break
      end -= 1
    }
    if (!table) {
      end = start + 1
      table = fitTable(ctx, 'table', 1, { left: MARGIN, top: top.bottom, width: CONTENT_WIDTH, colWidths, rows: [head, rows[start]], size: 12, enCols })
    }
    const ref = { kind, part }
    pages.push(makePage(ctx, source, ref, [...top.elements, table], [], typeof notes === 'function' ? notes(start, end) : notes))
    start = end
    part += 1
  }
  return pages
}

function structurePages(ctx, source) {
  if (!source.structure.length) return []
  const rows = source.structure.map(entry => [entry.place, entry.summary, entry.function ?? ''])
  const hasFunction = rows.some(row => row[2])
  return tablePages(ctx, source, 'structure', {
    kicker: `${source.groupTitle} · 语篇结构`,
    title: '先看文章怎么走',
    colWidths: hasFunction ? [0.12, 0.5, 0.38] : [0.14, 0.86],
    head: hasFunction ? ['段落', '大意', '作用'] : ['段落', '大意'],
    rows: hasFunction ? rows : rows.map(row => row.slice(0, 2)),
    size: [17, 16, 15, 14],
    notes: '用段落大意表带学生回顾文章结构，先让学生说每段讲什么，再对照。',
  })
}

function sentencesOf(text) {
  return text.split(/(?<=[.!?]["”’)]?)\s+(?=["“‘(]?[A-Z0-9_])/u).filter(Boolean)
}

/** 每句在段落原文里的起止位置。 */
function sentenceSpans(text) {
  const spans = []
  let cursor = 0
  for (const sentence of sentencesOf(text)) {
    const start = text.indexOf(sentence, cursor)
    spans.push({ start, end: start + sentence.length })
    cursor = start + sentence.length
  }
  return spans
}

/** 段落原文 [start, end) 这一截的 run：带原卷划线、加粗（source 给了 runs 时），否则一整段普通文字。 */
function paragraphRuns(paragraph, start = 0, end = paragraph.text.length) {
  if (!paragraph.runs) return [run(paragraph.text.slice(start, end))]
  const out = []
  let offset = 0
  for (const item of paragraph.runs) {
    const from = Math.max(start, offset)
    const to = Math.min(end, offset + item.text.length)
    if (from < to) out.push(run(item.text.slice(from - offset, to - offset), { ...(item.underline ? { underline: true } : {}), ...(item.bold ? { bold: true } : {}) }))
    offset += item.text.length
  }
  return out
}

function passagePages(ctx, source) {
  if (!source.paragraphs.length) return []
  // 先把过长的段按句子切开，保证每块单独放得下。
  const chunks = []
  // 跨页续段（后半段小写开头）在讲评册里和前半段是同一个位置：同一个位置只在第一次出现时编号。
  const numbered = new Set()
  for (const paragraph of source.paragraphs) {
    const firstOfPlace = !numbered.has(paragraph.place)
    numbered.add(paragraph.place)
    const fits = (start, end) => fitText(ctx, 'passage', 1, { left: MARGIN, top: 0, width: CONTENT_WIDTH, paragraphs: [paragraphRuns(paragraph, start, end)], size: 18, lineHeight: 1.5, maxHeight: 380 })
    if (fits(0, paragraph.text.length)) { chunks.push({ paragraph, start: 0, end: paragraph.text.length, first: firstOfPlace }); continue }
    let from = null
    let to = null
    let first = firstOfPlace
    for (const span of sentenceSpans(paragraph.text)) {
      if (from !== null && !fits(from, span.end)) {
        chunks.push({ paragraph, start: from, end: to, first })
        from = null
        first = false
      }
      if (from === null) from = span.start
      to = span.end
    }
    if (from !== null) chunks.push({ paragraph, start: from, end: to, first })
  }
  // 段首编号照讲评册的段落位置：普通段落印数字，标题、小标题整段加粗不编号，分节文章的段落不编号（小标题已经印在页上）。
  const prefixOf = paragraph => /^第 (\d+) 段$/u.exec(paragraph.place)?.[1] ?? ''
  const isHeading = paragraph => paragraph.place === '标题' || paragraph.place === '小标题'
  const paragraphsOf = list => list.map(chunk => {
    const body = paragraphRuns(chunk.paragraph, chunk.start, chunk.end).map(item => (isHeading(chunk.paragraph) ? { ...item, bold: true } : item))
    const number = chunk.first ? prefixOf(chunk.paragraph) : ''
    return [run(number, { color: C.muted, bold: true }), run(number ? '  ' : ''), ...body].filter(item => item.text)
  })
  const pages = []
  let start = 0
  let part = 0
  while (start < chunks.length) {
    const top = header(ctx, `${source.groupTitle} · 原文`, chunks.length && part ? '原文（续）' : '带读全文')
    const maxHeight = CONTENT_BOTTOM - top.bottom
    let end = chunks.length
    let box = null
    while (end > start) {
      box = fitText(ctx, 'passage', 1, { left: MARGIN, top: top.bottom, width: CONTENT_WIDTH, paragraphs: paragraphsOf(chunks.slice(start, end)), size: [19, 18], lineHeight: 1.5, maxHeight, paragraphGap: 8 })
      if (box) break
      end -= 1
    }
    if (!box) {
      end = start + 1
      box = fitText(ctx, 'passage', 1, { left: MARGIN, top: top.bottom, width: CONTENT_WIDTH, paragraphs: paragraphsOf(chunks.slice(start, end)), size: 16, lineHeight: 1.45 })
    }
    const places = [...new Set(chunks.slice(start, end).map(chunk => chunk.paragraph).filter(paragraph => !isHeading(paragraph)).map(paragraph => paragraph.place))]
    const range = places.length ? `带读：${places[0]}${places.length > 1 ? ` 至 ${places.at(-1)}` : ''}。` : '带读：标题。'
    pages.push(makePage(ctx, source, { kind: 'passage', part }, [...top.elements, box], [],
      `${range}${part === 0 && source.overview ? `\n${source.overview}` : ''}`))
    start = end
    part += 1
  }
  return pages
}

/** 依据所在段放不下时，只留含依据句的那几句（依据可能跨句），前后加省略号（保留原卷划线）。 */
function evidenceWindow(paragraph, evidence, keep) {
  const spans = sentenceSpans(paragraph.text)
  const hits = spans.flatMap(({ start, end }, index) => (start < (evidence.end ?? 0) && end > (evidence.start ?? 0) ? [index] : []))
  const from = Math.max(0, (hits[0] ?? 0) - keep)
  const to = Math.min(spans.length, (hits.at(-1) ?? 0) + keep + 1)
  return [
    ...(from > 0 ? [run('… ')] : []),
    ...paragraphRuns(paragraph, spans[from].start, spans[to - 1].end),
    ...(to < spans.length ? [run(' …')] : []),
  ]
}

/** 图选项：两列或一行排开，哪种图大用哪种；四张同一个比例，不改相对大小。 */
function figureOptions(ctx, options, { left, top, width, height }) {
  const labelWidth = 44
  const [{ cols, rows, cellWidth, scale }] = [options.length, 2].map(cols => {
    const rows = Math.ceil(options.length / cols)
    const cellWidth = (width - GAP * (cols - 1)) / cols
    const cellHeight = (height - GAP * (rows - 1)) / rows
    const scale = Math.min((cellWidth - labelWidth) / Math.max(...options.map(option => option.figure.width)), cellHeight / Math.max(...options.map(option => option.figure.height)))
    return { cols, rows, cellWidth, scale }
  }).sort((a, b) => b.scale - a.scale)
  const rowHeights = Array.from({ length: rows }, (_, row) => Math.max(38, ...options.slice(row * cols, (row + 1) * cols).map(option => option.figure.height * scale)))
  const elements = options.flatMap((option, index) => {
    const x = left + (index % cols) * (cellWidth + GAP)
    const y = top + rowHeights.slice(0, Math.floor(index / cols)).reduce((sum, value) => sum + value + GAP, 0)
    return [
      fitText(ctx, 'option', index + 1, { left: x, top: y, width: labelWidth, paragraphs: [[run(`${option.label}.`, { bold: true })]], size: 16, lineHeight: 1 }),
      { id: generatedElementId('option-figure', index + 1), type: 'image', left: x + labelWidth, top: y, width: option.figure.width * scale, height: option.figure.height * scale, rotate: 0, fixedRatio: true, src: option.figure.src },
    ]
  })
  return { elements, bottom: top + rowHeights.reduce((sum, value) => sum + value, 0) + GAP * (rows - 1) }
}

function questionPage(ctx, source, question) {
  const kicker = `第 ${question.no} 题${question.skill ? ` · ${question.skill}` : ''}`
  const top = header(ctx, kicker, null, { titleRuns: [run(`${question.no}. `, { bold: true }), run(question.stem, { bold: true })] })
  const elements = [...top.elements]
  const answers = []
  const contentTop = top.bottom + 4
  const avail = CONTENT_BOTTOM - contentTop
  const evidence = question.evidence[0] ?? null
  const paragraph = evidence ? source.paragraphs.find(entry => entry.id === evidence.paragraphId) : null
  const twoColumns = Boolean(paragraph)
  const rightLeft = twoColumns ? 520 : MARGIN
  const rightWidth = twoColumns ? 430 : CONTENT_WIDTH

  // 右栏：选项 + 答案框。
  const optionParagraphs = question.options.map(option => [run(`${option.label}. `, { bold: true }), run(option.text)])
  const answerParagraphs = question.answer
    ? [[run('答案 ', { bold: true, color: C.answer }), run(question.answer, { bold: true, color: C.answer })], ...(question.focus ? [[run(question.focus)]] : []), ...(question.figures ?? []).map(text => [run(text)])]
    : null
  const figures = question.options.length > 0 && question.options.every(option => option.figure)
  let optionsEl = null
  let answerEl = null
  if (figures) {
    // 选项是图：答案框贴着内容区底边，图用剩下的高度。
    if (answerParagraphs) {
      answerEl = fitText(ctx, 'answer', 1, { left: rightLeft, top: 0, width: rightWidth, paragraphs: answerParagraphs, size: [15, 14, 13, 12], lineHeight: 1.45, fill: C.answerBg, maxHeight: avail / 2 })
        ?? fitText(ctx, 'answer', 1, { left: rightLeft, top: 0, width: rightWidth, paragraphs: answerParagraphs, size: 12, lineHeight: 1.35, fill: C.answerBg })
    }
    const grid = figureOptions(ctx, question.options, { left: rightLeft, top: contentTop, width: rightWidth, height: avail - (answerEl ? answerEl.height + GAP : 0) })
    elements.push(...grid.elements)
    if (answerEl) answerEl.top = grid.bottom + GAP
  } else for (const [optionSize, answerSize] of [[18, 15], [17, 14], [16, 14], [15, 13], [14, 12], [13, 12]]) {
    optionsEl = fitText(ctx, 'options', 1, { left: rightLeft, top: contentTop, width: rightWidth, paragraphs: optionParagraphs, size: optionSize, lineHeight: 1.45 })
    answerEl = answerParagraphs ? fitText(ctx, 'answer', 1, { left: rightLeft, top: optionsEl.top + optionsEl.height + GAP, width: rightWidth, paragraphs: answerParagraphs, size: answerSize, lineHeight: 1.45, fill: C.answerBg }) : null
    const bottom = answerEl ? answerEl.top + answerEl.height : optionsEl.top + optionsEl.height
    if (bottom <= CONTENT_BOTTOM) break
  }
  if (optionsEl) elements.push(optionsEl)
  if (answerEl) { elements.push(answerEl); answers.push(answerEl.id) }

  // 左栏：依据所在段 + 依据框。
  if (twoColumns) {
    elements.push(rect('divider', 1, 500, contentTop + 6, 1, avail - 12, C.line))
    const evidenceParagraphs = [[run('依据 ', { bold: true, color: C.answer }), run(evidence.place, { color: C.muted })], [run(evidence.quote)]]
    let evidenceEl = null
    let paragraphEl = null
    for (const size of [16, 15, 14, 13, 12]) {
      evidenceEl = fitText(ctx, 'evidence', 1, { left: MARGIN, top: 0, width: 430, paragraphs: evidenceParagraphs, size: Math.min(size, 15), lineHeight: 1.45, fill: C.answerBg })
      const room = avail - evidenceEl.height - GAP
      for (const runs of [paragraphRuns(paragraph), evidenceWindow(paragraph, evidence, 2), evidenceWindow(paragraph, evidence, 1), evidenceWindow(paragraph, evidence, 0)]) {
        paragraphEl = fitText(ctx, 'paragraph', 1, {
          left: MARGIN, top: contentTop, width: 430,
          paragraphs: [[run(paragraph.place, { color: C.muted })], runs],
          size, lineHeight: 1.5, maxHeight: room,
        })
        if (paragraphEl) break
      }
      if (paragraphEl) break
    }
    if (!paragraphEl) {
      paragraphEl = fitText(ctx, 'paragraph', 1, { left: MARGIN, top: contentTop, width: 430, paragraphs: [[run(paragraph.place, { color: C.muted })], evidenceWindow(paragraph, evidence, 0)], size: 12, lineHeight: 1.4 })
    }
    evidenceEl.top = paragraphEl.top + paragraphEl.height + GAP
    if (evidenceEl.top + evidenceEl.height > CONTENT_BOTTOM) {
      // 依据句本身太长：缩到最小字号。
      evidenceEl = fitText(ctx, 'evidence', 1, { left: MARGIN, top: evidenceEl.top, width: 430, paragraphs: evidenceParagraphs, size: 12, lineHeight: 1.35, fill: C.answerBg })
    }
    elements.push(paragraphEl, evidenceEl)
    answers.push(evidenceEl.id)
  }
  const notes = [
    `第 ${question.no} 题${question.skill ? `（${question.skill}）` : ''}：${question.stemZh ?? question.stem}`,
    question.focus ?? '',
    evidence ? `先让学生回到${evidence.place}圈定位词，再点一下显示答案和依据。依据：${evidence.quote}` : '',
    ...(question.figures ?? []),
    question.answer ? `答案 ${question.answer}。` : '',
  ].filter(Boolean).join('\n')
  return makePage(ctx, source, { kind: 'question', questionId: question.id }, elements, answers, notes, question.fingerprint)
}

function distractorPages(ctx, source, question) {
  if (!question.traps.length) return []
  const rows = question.traps.map(trap => [trap.text ? `${trap.label}. ${trap.text}` : `${trap.label}（图）`, trap.type ?? '—', trap.note])
  // 行多放不下一页时分页，每页 ref 带 part；全部保留。
  return tablePages(ctx, source, 'distractor', {
    kicker: `第 ${question.no} 题 · 干扰项`,
    title: '错在哪一类',
    colWidths: [0.3, 0.14, 0.56],
    head: ['选项', '错因', '说明'],
    rows,
    size: [16, 15, 14, 13],
    enCols: [0],
    notes: `逐项说明第 ${question.no} 题干扰项的错因。${question.answer ? `正确答案 ${question.answer}。` : ''}`,
  }).map(page => ({ ...page, origin: { ref: { kind: 'distractor', questionId: question.id, part: page.origin.ref.part }, fingerprint: question.fingerprint } }))
}

function sentencePage(ctx, source, sentence, index) {
  const top = header(ctx, `${source.groupTitle} · 长难句`, null, { titleRuns: [run(sentence.text, { bold: true })] })
  const elements = [...top.elements]
  const answers = []
  let y = top.bottom + 4
  if (sentence.parts.length) {
    const table = fitTable(ctx, 'table', 1, { left: MARGIN, top: y, width: CONTENT_WIDTH, colWidths: [0.24, 0.76], rows: [['成分', '内容'], ...sentence.parts.map(part => [part.label, part.text])], size: [15, 14, 13, 12], maxHeight: CONTENT_BOTTOM - y - 60 })
    if (table) { elements.push(table); y = table.top + table.height + GAP }
  }
  if (sentence.translationZh) {
    const translation = fitText(ctx, 'answer', 1, { left: MARGIN, top: y, width: CONTENT_WIDTH, paragraphs: [[run('译文 ', { bold: true, color: C.answer }), run(sentence.translationZh)]], size: [16, 14, 12], lineHeight: 1.5, fill: C.answerBg, maxHeight: CONTENT_BOTTOM - y })
    if (translation) { elements.push(translation); answers.push(translation.id) }
  }
  return makePage(ctx, source, { kind: 'sentence', part: index }, elements, answers, '先让学生找主干，再看修饰成分；最后点一下显示译文。', hex16(`deck-sentence-v1\n${sentence.text}`))
}

function vocabPages(ctx, source) {
  if (!source.vocab.length) return []
  return tablePages(ctx, source, 'vocab', {
    kicker: `${source.groupTitle} · 词汇`,
    title: '本篇考点词',
    colWidths: [0.2, 0.26, 0.54],
    head: ['词', '本文义', '原句'],
    rows: source.vocab.map(item => [item.headword, item.gloss, item.example ?? '']),
    size: [17, 16, 15, 14],
    enCols: [0, 2],
    notes: '这些词都出自本篇，先读原句猜词义，再看本文义。',
  })
}

function grammarPages(ctx, source) {
  if (!source.blanks.length) return []
  const pages = []
  let index = 0
  let part = 0
  while (index < source.blanks.length) {
    const top = header(ctx, `${source.groupTitle} · 当堂练`, '逐句填空')
    const elements = [...top.elements]
    const answers = []
    const notes = []
    let y = top.bottom + 4
    let row = 0
    while (index < source.blanks.length) {
      const blank = source.blanks[index]
      const after = blank.hint && !/^\(/u.test(blank.after) ? `(${blank.hint}) ${blank.after}` : blank.after
      const sentenceRuns = [run(`${blank.no}. `, { bold: true }), run(blank.before ? `${blank.before} ` : ''), run('', { blank: 14, script: 'en' }), run(after ? ` ${after}` : '')].filter(item => item.text || item.blank)
      const sentenceEl = fitText(ctx, 'item', row + 1, { left: MARGIN, top: y, width: 680, paragraphs: [sentenceRuns], size: [18, 17, 16], lineHeight: 1.5, maxHeight: 150 })
        ?? fitText(ctx, 'item', row + 1, { left: MARGIN, top: y, width: 680, paragraphs: [sentenceRuns], size: 14, lineHeight: 1.4 })
      const answerRuns = [[run(blank.answer, { bold: true, color: C.answer })], ...(blank.point ? [[run(blank.point, { color: C.muted })]] : [])]
      const answerEl = fitText(ctx, 'answer', row + 1, { left: 745, top: y, width: 205, paragraphs: answerRuns, size: [17, 15, 14], lineHeight: 1.4, fill: C.answerBg, maxHeight: Math.max(sentenceEl.height, 96) })
        ?? fitText(ctx, 'answer', row + 1, { left: 745, top: y, width: 205, paragraphs: answerRuns, size: 13, lineHeight: 1.35, fill: C.answerBg })
      const bottom = y + Math.max(sentenceEl.height, answerEl.height)
      if (bottom > CONTENT_BOTTOM && row > 0) break
      elements.push(sentenceEl, answerEl)
      answers.push(answerEl.id)
      notes.push(`${blank.no}. ${blank.answer}${blank.note ? `：${blank.note}` : ''}`)
      y = bottom + GAP
      row += 1
      index += 1
    }
    const blanks = source.blanks.slice(index - row, index)
    pages.push(makePage(ctx, source, { kind: 'grammar', part }, elements, answers,
      ['逐句做，限时完成；每点一下显示一句的答案。', ...notes].join('\n'), hex16(`deck-grammar-v1\n${blanks.map(blank => blank.fingerprint).join('\n')}`)))
    part += 1
  }
  return pages
}

function qrPage(ctx, source) {
  // 没有二维码图（调用方没先用 loadDeckQrImage 生成）就不出这一页：只有网址的「扫码」页没法扫。
  if (!source.qrUrl || !ctx.qrImage) return []
  const top = header(ctx, '课后', '扫码回到题库')
  const elements = [...top.elements]
  const y = top.bottom + 20
  elements.push({ id: generatedElementId('qr', 1), type: 'image', left: 70, top: y, width: 220, height: 220, rotate: 0, fixedRatio: true, src: ctx.qrImage })
  const textLeft = 330
  const width = DECK_CANVAS.width - MARGIN - textLeft
  const body = fitText(ctx, 'body', 1, {
    left: textLeft, top: y, width,
    paragraphs: [[run(`${source.groupTitle}的讲评和相似篇章`, { bold: true })], [run('扫码打开这组题，课后接着看讲评、词汇和话题相近的真题。')], [run(source.qrUrl, { color: C.muted, script: 'en' })]],
    size: [20, 18, 16], lineHeight: 1.6, maxHeight: CONTENT_BOTTOM - y, paragraphGap: 6,
  })
  elements.push(body)
  return [makePage(ctx, source, { kind: 'qr' }, elements, [], '布置课后：扫码回到题库看本篇讲评和相似篇章。')]
}

// —— 对外函数 ——

function context(options = {}) {
  return { measure: options.measure ?? estimateTextMeasurer(), qrImage: typeof options.qrImage === 'string' ? options.qrImage : null, pageId: options.pageId }
}

function pagesOf(ctx, source, kind) {
  switch (kind) {
    case 'cover': return coverPage(ctx, source)
    case 'structure': return structurePages(ctx, source)
    case 'passage': return passagePages(ctx, source)
    case 'question': return source.questions.map(question => questionPage(ctx, source, question))
    case 'distractor': return source.questions.flatMap(question => distractorPages(ctx, source, question))
    case 'sentence': return source.sentences.map((sentence, index) => sentencePage(ctx, source, sentence, index))
    case 'vocab': return vocabPages(ctx, source)
    case 'grammar': return grammarPages(ctx, source)
    case 'qr': return qrPage(ctx, source)
    default: return []
  }
}

export function generatePagesOfKind(source, kind, options) {
  return pagesOf(context(options), source, kind)
}

export function deckPageKindOptions(source, options) {
  const ctx = context(options)
  return ORDER.map(kind => ({ kind, label: DECK_PAGE_KIND_LABELS[kind], pageCount: pagesOf(ctx, source, kind).length, defaultSelected: !DEFAULT_OFF.has(kind) }))
    .filter(option => option.pageCount > 0)
}

export function generateDeckRecipe(source, kinds, options = {}) {
  const ctx = context(options)
  const wanted = new Set(kinds)
  const pages = ORDER.filter(kind => wanted.has(kind)).flatMap(kind => pagesOf(ctx, source, kind))
  return {
    schemaVersion: 1,
    tool: 'deck',
    title: typeof options.title === 'string' && options.title.trim() ? options.title.trim() : `${source.paperTitle} · ${source.groupTitle} 讲评`,
    source: { kind: 'question-group', paperId: source.paperId, groupId: source.groupId, fingerprint: source.fingerprint },
    pages,
  }
}

function sameRef(a, b) {
  return a.kind === b.kind && (a.part ?? 0) === (b.part ?? 0) && (a.questionId ?? null) === (b.questionId ?? null)
}

export function generateDeckPage(source, ref, options) {
  if (!ref || !ORDER.includes(ref.kind)) return null
  const ctx = context(options)
  return pagesOf(ctx, source, ref.kind).find(page => sameRef(page.origin.ref, ref)) ?? null
}

export function regenerateDeckPage(source, page, options = {}) {
  if (!page?.origin) return null
  const fresh = generateDeckPage(source, page.origin.ref, options)
  if (!fresh) return null
  return { ...fresh, id: page.id, slide: { ...fresh.slide, id: page.id } }
}

export function createTextPage() {
  const ctx = context()
  const id = newDeckPageId()
  const title = fitText(ctx, 'title', 1, { left: MARGIN, top: 36, width: CONTENT_WIDTH, paragraphs: [[run('标题', { bold: true })]], size: 28, lineHeight: 1.3 })
  const body = fitText(ctx, 'body', 1, { left: MARGIN, top: title.top + title.height + GAP, width: CONTENT_WIDTH, paragraphs: [[run('在这里写内容')]], size: 20, lineHeight: 1.6, minHeight: 300 })
  return { id, kind: 'text', origin: null, slide: slideOf(id, [rect('bar', 1, 0, 0, DECK_CANVAS.width, 6, C.slate), title, body]), answerElementIds: [], notes: '' }
}

export function createBlankPage() {
  const id = newDeckPageId()
  return { id, kind: 'blank', origin: null, slide: slideOf(id, []), answerElementIds: [], notes: '' }
}
