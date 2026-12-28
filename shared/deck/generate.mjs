// 从题库数据生成课件页。类型和说明见 generate.d.mts。纯函数，运行时不调模型。
// 版式：1000 × 562.5 画布，左右边距 50，顶条 + 小标题 + 标题，内容区到 y=518，页脚一行。
// 每个文本框的高度都由文字测量算出（留 8% 余量）；放不下就缩字号，再放不下就分页或截取依据句附近的句子。
import { DECK_CANVAS, DECK_EXACT_LINE_ROLES, generatedElementId, newDeckPageId } from './recipe.mjs'
import { DECK_FONT_EN, DECK_FONT_ZH, DECK_HEIGHT_MARGIN, DECK_TEXT_PADDING, boxHeight, estimateTextMeasurer, locateRange } from './measure.mjs'
import { sha256 } from '../paper-canonical/stable.mjs'

export const DECK_PAGE_KIND_LABELS = Object.freeze({
  cover: '封面', structure: '语篇结构', passage: '原文', question: '每题一页', paraphrase: '同义替换汇总', distractor: '干扰项错因',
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
/** 装饰元素的角色：不参与「生成块不重叠」检查。每题一页的标色块、箭头、错因标签是有意叠在字上或空处的，检查里另算。 */
export const DECK_DECORATION_ROLES = Object.freeze(['bar', 'rule', 'divider'])

const ORDER = ['cover', 'structure', 'passage', 'question', 'paraphrase', 'distractor', 'sentence', 'vocab', 'grammar', 'qr']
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

function runHtml(item, exact) {
  let html = esc(item.text)
  if (item.blank) html = '&nbsp;'.repeat(item.blank)
  if (item.underline || item.blank) html = `<span style="text-decoration: underline;">${html}</span>`
  if (item.bold) html = `<strong>${html}</strong>`
  if (item.color) html = `<span style="color: ${item.color};">${html}</span>`
  if (item.script === 'en') html = `<span style="font-family: ${DECK_FONT_EN};">${html}</span>`
  // 行距要准的文本框（见 EXACT_LINES）：中文字的行高收到 1，夹在英文行里不会把这一行撑高。
  else if (exact) html = `<span style="font-family: ${DECK_FONT_ZH}; line-height: 1;">${html}</span>`
  return html
}

function blockHtml(paragraphs, fontSize, align, exact = false) {
  const style = `font-size: ${fontSize}px;${align ? ` text-align: ${align};` : ''}`
  return paragraphs.map(paragraph => `<p style="${style}">${byScript(paragraph).map(item => runHtml(item, exact)).join('')}</p>`).join('')
}

function measureRuns(paragraphs) {
  return paragraphs.map(paragraph => byScript(paragraph).map(item => ({
    text: item.blank ? ' '.repeat(item.blank) : item.text,
    script: item.script,
    bold: Boolean(item.bold),
  })))
}

/** 这几种文本框底下有标色块，每行必须正好 lineHeight × 字号高：默认字体用英文的，导出时写成固定行距（export.mjs）。 */
const EXACT_LINES = new Set(DECK_EXACT_LINE_ROLES)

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
      content: blockHtml(paragraphs, fontSize, align, EXACT_LINES.has(role)),
      defaultFontName: EXACT_LINES.has(role) ? DECK_FONT_EN : DECK_FONT_ZH,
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

/** 一个文本框里几段用不同字号（parts 依次排）；高度按各段分别量再相加。 */
function mixedText(ctx, role, index, { left, top, width, parts, lineHeight = 1.35, color = C.ink, fill, align }) {
  const inner = parts.reduce((sum, part) => sum + ctx.measure({ paragraphs: measureRuns(part.paragraphs), fontSize: part.size, lineHeight, width, paragraphGap: 0 }).height, 0)
  return {
    id: generatedElementId(role, index), type: 'text', left, top, width,
    height: Math.ceil((inner + DECK_TEXT_PADDING * 2) * (1 + DECK_HEIGHT_MARGIN)),
    rotate: 0,
    content: parts.map(part => blockHtml(part.paragraphs, part.size, align, EXACT_LINES.has(role))).join(''),
    defaultFontName: EXACT_LINES.has(role) ? DECK_FONT_EN : DECK_FONT_ZH, defaultColor: color, lineHeight, paragraphSpace: 0,
    ...(fill ? { fill } : {}),
  }
}

function structureTablePages(ctx, source) {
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

/**
 * 语篇结构图（样张第八版）：每段一行 = 段号块 → 作用（粗）+ 大意（小）→ 这一段出了哪几题；段号块之间画向下箭头。
 * 题号块第 1 下点击才出（先让学生猜每题考哪段）。放不下时先去掉大意，再不行退回表格。
 */
function structurePages(ctx, source) {
  if (!source.structure.length) return []
  const top = header(ctx, `${source.groupTitle} · 语篇结构`, '先看文章怎么走')
  const questionsOf = paragraphId => source.questions.filter(question => question.evidence.some(entry => entry.paragraphId === paragraphId)).map(question => question.no)
  const n = source.structure.length
  if (n <= 6) {
    // 段落不多：横排成一条流程（段号 → 作用 → 大意 → 题号），段与段之间画向右箭头。
    const ARROW = 22
    const colW = (CONTENT_WIDTH - ARROW * (n - 1)) / n
    const room = CONTENT_BOTTOM - top.bottom - 8
    for (const [fnSize, sumSize] of [[19, 16], [18, 15], [17, 14], [16, 13], [15, 12]]) {
      const cols = source.structure.map((entry, index) => {
        const left = MARGIN + index * (colW + ARROW)
        const chip = fitText(ctx, 'chip', index + 1, { left, top: top.bottom + 4, width: colW, paragraphs: [[run(entry.place, { bold: true, color: C.white })]], size: 18, lineHeight: 1.3, fill: C.slate, align: 'center' })
        const box = mixedText(ctx, 'para', index + 1, {
          left, top: chip.top + chip.height + 8, width: colW, fill: C.white,
          parts: [
            ...(entry.function ? [{ paragraphs: [[run(entry.function, { bold: true, color: C.slate })]], size: fnSize }] : []),
            { paragraphs: [[run(entry.summary, { color: C.muted })]], size: sumSize },
          ],
        })
        const nos = questionsOf(entry.paragraphId)
        const badge = nos.length ? fitText(ctx, `qno-${index + 1}`, 1, { left, top: 0, width: colW, paragraphs: [[run(`第 ${nos.join('、')} 题`, { bold: true, color: C.answer })]], size: 18, lineHeight: 1.3, fill: C.answerBg, align: 'center' }) : null
        return { chip, box, badge }
      })
      const chipH = Math.max(...cols.map(col => col.chip.height))
      const boxH = Math.max(...cols.map(col => col.box.height))
      const badgeH = Math.max(0, ...cols.map(col => col.badge?.height ?? 0))
      const used = chipH + 8 + boxH + (badgeH ? 10 + badgeH : 0)
      if (used > room) continue
      const elements = [...top.elements]
      const answers = []
      cols.forEach(({ chip, box, badge }, index) => {
        chip.height = chipH
        box.top = chip.top + chipH + 8
        box.height = boxH
        elements.push(chip, box)
        if (badge) {
          badge.top = box.top + boxH + 10
          badge.height = badgeH
          elements.push(badge)
          answers.push(badge.id)
        }
        if (index < n - 1) {
          const y = chip.top + chip.height / 2
          elements.push(lineEl('next', index + 1, [chip.left + colW + 3, y], [chip.left + colW + ARROW - 3, y], C.slate))
        }
      })
      const notes = ['先遮住下面的题号，让学生说每段在干什么，再点一下看每题出在哪段。', ...source.structure.map(entry => `${entry.place}：${entry.function ?? ''} ${entry.summary}`)].join('\n')
      return [makePage(ctx, source, { kind: 'structure', part: 0 }, elements, answers, notes)]
    }
  }
  const CHIP_W = 84
  const BADGE_W = 120
  const boxLeft = MARGIN + CHIP_W + 14
  const boxW = CONTENT_WIDTH - CHIP_W - 14 - BADGE_W - 12
  const tries = [[20, 17, true], [19, 16, true], [18, 15, true], [17, 14, true], [19, 0, false], [17, 0, false]]
  for (const [fnSize, sumSize, withSummary] of tries) {
    const boxes = source.structure.map((entry, index) => mixedText(ctx, 'para', index + 1, {
      left: boxLeft, top: 0, width: boxW, fill: C.white,
      parts: [
        { paragraphs: [[run(entry.function ?? entry.summary, { bold: true, color: C.slate })]], size: fnSize },
        ...(withSummary && entry.function ? [{ paragraphs: [[run(entry.summary, { color: C.muted })]], size: sumSize }] : []),
      ],
    }))
    const gap = 18
    // 段名长（分节文章的小标题）时段号块可能比段意高：一行按两块里高的算。
    const chipOf = (entry, index, top, minHeight) => fitText(ctx, 'chip', index + 1, { left: MARGIN, top, width: CHIP_W, paragraphs: [[run(entry.place, { bold: true, color: C.white })]], size: 17, lineHeight: 1.3, fill: C.slate, align: 'center', minHeight })
    boxes.forEach((box, index) => { box.height = Math.max(box.height, chipOf(source.structure[index], index, 0, 0).height) })
    const total = boxes.reduce((sum, box) => sum + box.height, 0) + gap * (boxes.length - 1)
    if (total > CONTENT_BOTTOM - top.bottom - 4) continue
    const elements = [...top.elements]
    const answers = []
    let y = top.bottom + 4
    boxes.forEach((box, index) => {
      const entry = source.structure[index]
      box.top = y
      const chip = chipOf(entry, index, y, box.height)
      elements.push(chip, box)
      const nos = questionsOf(entry.paragraphId)
      if (nos.length) {
        const badge = fitText(ctx, 'qno', 1, { left: boxLeft + boxW + 12, top: y, width: BADGE_W, paragraphs: [[run(`第 ${nos.join('、')} 题`, { bold: true, color: C.answer })]], size: 17, lineHeight: 1.3, fill: C.answerBg, align: 'center', minHeight: box.height })
        badge.id = generatedElementId(`qno-${index + 1}`, 1)
        elements.push(badge)
        answers.push(badge.id)
      }
      if (index < boxes.length - 1) elements.push(lineEl('down', index + 1, [MARGIN + CHIP_W / 2, y + box.height + 2], [MARGIN + CHIP_W / 2, y + box.height + gap - 2], C.slate))
      y += box.height + gap
    })
    const notes = ['先遮住右边题号，让学生说每段在干什么，再点一下看每题出在哪段。', ...source.structure.map(entry => `${entry.place}：${entry.function ?? ''} ${entry.summary}`)].join('\n')
    return [makePage(ctx, source, { kind: 'structure', part: 0 }, elements, answers, notes)]
  }
  return structureTablePages(ctx, source)
}

/** 收尾：本篇同义替换（正确项和原文的对应说法，locationParaphrases 里 sourceRole=correctOption 的那条）。 */
function paraphrasePages(ctx, source) {
  const rows = source.questions
    .filter(question => question.correctSource && question.correctTarget)
    .map(question => [`${question.no} ${question.answer ?? ''}`.trim(), question.correctSource, question.correctTarget, question.correctSpot?.place ?? ''])
  return tablePages(ctx, source, 'paraphrase', {
    kicker: `${source.groupTitle} · 收尾`,
    title: '本篇同义替换：选项 ＝ 原文',
    colWidths: [0.09, 0.37, 0.42, 0.12],
    head: ['题', '选项里的说法', '原文里的说法', '位置'],
    rows,
    size: [20, 19, 18, 17, 16, 15],
    enCols: [1, 2],
    notes: '收尾：带学生把每题正确项和原文的说法连起来读一遍。正确答案很少照抄原文，一般换个说法。',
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

/** 图选项：两列或一行排开，哪种图大用哪种；四张同一个比例，不改相对大小。spare 是每格右边给标签留的宽。 */
function figureOptions(ctx, options, { left, top, width, height, spare = 0 }, columns = [options.length, 2]) {
  const labelWidth = 44
  const [{ cols, rows, cellWidth, scale }] = columns.map(cols => {
    const rows = Math.ceil(options.length / cols)
    const cellWidth = (width - GAP * (cols - 1)) / cols
    const cellHeight = (height - GAP * (rows - 1)) / rows
    const scale = Math.min((cellWidth - labelWidth - spare) / Math.max(...options.map(option => option.figure.width)), cellHeight / Math.max(...options.map(option => option.figure.height)))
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

const OPT_LH = 1.1
const EX_LH = 1.32
const CARD_LH = 1.22
const ROW_GAP = -8
const RELATION_LABELS = { paraphrase: '同义替换', synonym: '同义替换', summary: '概括归纳', inference: '推理得出' }

const HL = { stem: '#FFE9A8', evidence: '#CDEBD9', trap: '#F7D5C6', option: '#B9E2C9' }
const INK = { stem: '#8A6A10', evidence: '#1E7A4C', trap: '#9A4B2F' }

/** 错因固定配色 + 记号：整套课件同一种错因同一个颜色（标签、讲解卡、原文出处、箭头）。 */
const TRAP_STYLES = {
  sourceLexicalTrap: { bg: '#F7D9C4', card: '#FBEDE3', ink: '#A0522D', icon: '≈' },
  polarityReversal: { bg: '#E6DCF2', card: '#F3EEF9', ink: '#6B4C9A', icon: '↔' },
  entityMismatch: { bg: '#D6E6F5', card: '#EBF2FA', ink: '#2F5F8A', icon: '≠' },
  unsupportedClaim: { bg: '#E3E0D9', card: '#F2F0EC', ink: '#6B665C', icon: '∅' },
  scopeShift: { bg: '#D5EEEC', card: '#EAF6F5', ink: '#2E7D78', icon: '⊂' },
}
const TRAP_FALLBACK = { bg: HL.trap, card: '#F6EEE7', ink: INK.trap, icon: '✗' }
const trapStyle = trap => TRAP_STYLES[trap?.key] ?? TRAP_FALLBACK
const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
const clip = (text, max = 44) => (text.length > max ? `${text.slice(0, max - 1).replace(/\s+\S*$/u, '')} …` : text)
const firstClause = text => {
  const head = String(text ?? '').split(/[，。；;]/u)[0]?.trim() ?? ''
  return head.length > 34 ? `${head.slice(0, 33)}…` : head
}

function lineEl(role, index, [x1, y1], [x2, y2], color, dashed = false) {
  const left = Math.min(x1, x2)
  const top = Math.min(y1, y2)
  return {
    id: generatedElementId(role, index), type: 'line', left, top, width: 2.5,
    start: [x1 - left, y1 - top], end: [x2 - left, y2 - top],
    style: dashed ? 'dashed' : 'solid', color, points: ['', 'arrow'],
  }
}

/** 从下面（选项、题干）绕页边空白弯上去、指到原文某一行的箭头：两端贴着文字框外沿，不压任何字。 */
function marginArrow(role, index, side, fromY, toY, color, dashed) {
  const x = side === 'left' ? MARGIN - 1 : DECK_CANVAS.width - MARGIN + 1
  const bow = side === 'left' ? -42 : 42
  const line = lineEl(role, index, [x, fromY], [x, toY], color, dashed)
  return { ...line, width: 3, cubic: [[bow, line.start[1]], [bow, line.end[1]]] }
}

/** 一个文本框里某段文字的 [from, to) 落在哪几行：画布坐标的矩形。rows = 这段前面已经有几行高。 */
function rangeRects(ctx, box, paragraphs, size, lineHeight, index, from, to) {
  const measured = measureRuns(paragraphs)
  const above = index ? ctx.measure({ paragraphs: measured.slice(0, index), fontSize: size, lineHeight, width: box.width, paragraphGap: 0 }).height : 0
  return locateRange(ctx.measure, { paragraphs: [measured[index]], fontSize: size, lineHeight, width: box.width }, from, to)
    .map(rect => ({ x: box.left + rect.x - 2, y: box.top + above + rect.y + 1, w: rect.w + 4, h: rect.h - 2 }))
}

/** 题干、选项文本框（第一段）里一句话的位置，找不到返回 []。 */
function spotRects(ctx, box, paragraphs, size, lineHeight, needle) {
  if (!needle) return []
  const at = paragraphs[0].map(item => item.text).join('').toLowerCase().indexOf(needle.toLowerCase())
  return at < 0 ? [] : rangeRects(ctx, box, paragraphs, size, lineHeight, 0, at, at + needle.length)
}

/**
 * 要摆上来的原文：依据在几段就摆几段。ranges = [{ paragraphId, start, end }]；keep = 依据句前后各多留几句，Infinity 为整段；
 * extras 是另外要带上的单句（错项出处），只带那一句。中间跳过的句子用省略号。
 * 返回每段 { runs, map }：map 把段落原文的位置换成这一段文字里的位置。
 */
function excerptBlocks(source, ranges, extras, keep) {
  const blocks = []
  for (const paragraph of source.paragraphs) {
    const main = ranges.filter(range => range.paragraphId === paragraph.id)
    const more = extras.filter(range => range.paragraphId === paragraph.id)
    if (!main.length && !more.length) continue
    const spans = sentenceSpans(paragraph.text)
    const show = new Set()
    const add = (range, around) => {
      const hits = spans.flatMap(({ start, end }, index) => (range.start === undefined ? index === 0 : start < range.end && end > range.start) ? [index] : [])
      for (const hit of hits) for (let index = Math.max(0, hit - around); index <= Math.min(spans.length - 1, hit + around); index += 1) show.add(index)
    }
    if (main.length && keep === Infinity) spans.forEach((_span, index) => show.add(index))
    else for (const range of main) add(range, keep)
    for (const range of more) add(range, 0)
    const runs = [run(`${paragraph.place}　`, { color: C.muted, bold: true })]
    const map = []
    let length = runs[0].text.length
    const push = item => { runs.push(item); length += item.text.length }
    const list = [...show].sort((a, b) => a - b)
    list.forEach((index, k) => {
      if (k === 0 ? index > 0 : index > list[k - 1] + 1) push(run(k === 0 ? '… ' : ' … '))
      const joined = list[k + 1] === index + 1
      const end = joined ? spans[index + 1].start : spans[index].end
      map.push({ start: spans[index].start, end, at: length })
      paragraphRuns(paragraph, spans[index].start, end).forEach(push)
    })
    if (list.length && list.at(-1) < spans.length - 1) push(run(' …'))
    blocks.push({ paragraph, runs, map })
  }
  return blocks
}

/** 一句长话里截出围着 needle 的一段（整词），总宽不超过 width。 */
function quoteWindow(widthOf, quote, needle, width) {
  const words = quote.split(' ')
  const joined = (from, to) => `${from > 0 ? '… ' : ''}${words.slice(from, to).join(' ')}${to < words.length ? ' …' : ''}`
  const at = needle ? quote.toLowerCase().indexOf(needle.toLowerCase()) : 0
  if (at < 0) return null
  let from = needle ? quote.slice(0, at).split(' ').length - 1 : 0
  let to = needle ? quote.slice(0, at + needle.length).split(' ').length : 1
  if (widthOf(joined(from, to)) > width) return null
  for (let grew = true; grew;) {
    grew = false
    if (to < words.length && widthOf(joined(from, to + 1)) <= width) { to += 1; grew = true }
    if (needle && from > 0 && widthOf(joined(from - 1, to)) <= width) { from -= 1; grew = true }
  }
  return joined(from, to)
}

/**
 * 每题一页（市面讲解版）：原文 → 题干 → 选项 2×2 → 讲解卡，全部用已有讲评数据。点击顺序：
 * 1 题干定位（有才出）：题干关键词和原文对应处标黄；
 * 2 依据句标绿（依据在几段就摆几段）；
 * 3 答案：正确项绿底，四个选项的对错标签；
 * 4–7 讲解区依次出 A→D，同时从这个选项拉箭头到原文里的出处。出处不在这页上时，讲解卡里写明在第几段并带上原句。
 * 没有讲评时不出讲解卡，也不空点；没有依据、或内容长到一页放不下时不出原文，题干和选项放大。
 */
function questionPages(ctx, source, question) {
  const widthOf = (text, size, extra = {}) => byScript([run(text, extra)]).reduce((sum, item) => sum + ctx.measure.widthOf(item.text, size, { script: item.script, bold: Boolean(item.bold) }), 0)
  const evidence = question.evidence
  const trapOf = label => question.traps.find(trap => trap.label === label)
  const isAnswer = option => Boolean(question.answer) && option.label === question.answer
  const spotOf = option => (isAnswer(option) ? question.correctSpot : trapOf(option.label)?.spot) ?? null
  const focus = firstClause(question.focus)
  const kicker = `第 ${question.no} 题${question.skill ? ` · ${question.skill}` : ''}`
  const count = question.options.length
  const pictures = count > 0 && question.options.every(option => option.figure)
  const COL_W = (CONTENT_WIDTH - 20) / 2
  const TAG_W = 150
  // PPT 里的字体可能宽一点，标签框多留一截，免得折行。
  const TAG_SPARE = 26
  const explained = question.traps.length > 0 || Boolean(question.correctNote ?? question.focus)

  /** 讲解卡第一行：对错 + 对照条（选项说的 ⇄ 原文说的）；出处不在这页上时写明第几段。 */
  const cardOf = (option, size, onPage) => {
    const ok = isAnswer(option)
    const trap = trapOf(option.label)
    const style = trapStyle(trap)
    const ink = ok ? C.answer : style.ink
    const head = ok ? `✓ ${option.label} 正确` : `${style.icon} ${option.label} ${trap?.type ?? '错误'}`
    const body = ok ? (question.correctNote ?? question.focus ?? '') : (trap?.note ?? '')
    const spot = spotOf(option)
    const away = spot && !onPage ? `（${spot.place}）` : ''
    const optionSide = ok ? question.correctSource : trap?.optionSide
    const sourceSide = ok ? question.correctTarget : trap?.sourceSide
    const contrast = []
    const roomAfter = items => CONTENT_WIDTH - DECK_TEXT_PADDING * 2 - 6 - items.reduce((sum, item) => sum + widthOf(item.text, size, item), 0)
    if (optionSide && sourceSide && !sameText(optionSide, sourceSide)) {
      const link = ok ? ' ＝ 原文' : trap.key === 'sourceLexicalTrap' ? ' ← 照搬原文' : trap.key === 'scopeShift' ? '｜原文' : ' ≠ 原文'
      contrast.push(run('　选项 '), run(clip(optionSide), { bold: true, color: ink }), run(`${link}${away} `))
      // 这页看不到出处时，把那句原文里前后几个词也带上。
      const around = away ? quoteWindow(text => widthOf(text, size, { bold: true }), spot.text, sourceSide, roomAfter([run(head, { bold: true }), ...contrast])) : null
      contrast.push(run(around ?? clip(sourceSide), { bold: true, color: C.answer }))
    } else if (!ok && trap?.key === 'unsupportedClaim') {
      contrast.push(run('　原文找不到依据', { color: ink }))
    } else if (away) {
      contrast.push(run(`　出处${away} `))
      const around = quoteWindow(text => widthOf(text, size, { bold: true }), spot.text, null, roomAfter([run(head, { bold: true }), ...contrast]))
      contrast.push(run(around ?? clip(spot.text), { bold: true, color: C.answer }))
    } else if (ok && question.figures?.length) {
      contrast.push(run(`　${question.figures.join('；')}`, { color: ink }))
    }
    return { fill: ok ? '#E3F3EA' : style.card, paragraphs: [[run(head, { bold: true, color: ink }), ...contrast], ...(body ? [[run(body)]] : [])] }
  }

  const optionParagraphs = option => [[run(`${option.label}. `, { bold: true }), run(option.text)], ...(option.translationZh ? [[run(option.translationZh, { color: C.muted })]] : [])]
  const stemParagraphs = [[run(`${question.no}. `, { bold: true }), run(question.stem, { bold: true })], ...(question.stemZh ? [[run(question.stemZh, { color: C.muted })]] : [])]
  /** 第一段英文用大字，第二段中文用小一号的字。 */
  const bilingual = (role, index, box, paragraphs, size, zhSize, lineHeight) => mixedText(ctx, role, index, { ...box, lineHeight, parts: paragraphs.map((paragraph, i) => ({ paragraphs: [paragraph], size: i ? zhSize : size })) })

  const layout = ({ exSizes, stemSize, optSize, zhSize, cardSize, figureHeight, keeps = [Infinity, 2, 1, 0], roomy = false, last = false }) => {
    const cardsFor = visible => (explained ? question.options.map((option, index) => {
      const { paragraphs, fill } = cardOf(option, cardSize, visible(spotOf(option)))
      return fitText(ctx, `explain-${option.label.toLowerCase()}`, index + 4, { left: MARGIN, top: 0, width: CONTENT_WIDTH, paragraphs, size: cardSize, lineHeight: CARD_LH, fill })
    }) : [])
    const heightOf = cards => Math.max(0, ...cards.map(card => card.height))
    const stem = bilingual('stem', 1, { left: MARGIN, top: 0, width: CONTENT_WIDTH }, stemParagraphs, stemSize, zhSize, 1.25)

    // 选项：先按上沿 0 排好，再整体放下去。标签在中文那一行的右边（中文够短时），英文就能用满整格宽、少折行。
    const rowGap = roomy ? 10 : ROW_GAP
    let cells = []
    let gridH = 0
    let pictureEls = []
    if (pictures) {
      const grid = figureOptions(ctx, question.options, { left: MARGIN, top: 0, width: CONTENT_WIDTH, height: figureHeight - 28 }, [count])
      const two = figureOptions(ctx, question.options, { left: MARGIN, top: 0, width: CONTENT_WIDTH, height: figureHeight, spare: TAG_W }, [2])
      const image = set => set.elements.filter(el => el.type === 'image')
      const sideBySide = image(two)[0].width > image(grid)[0].width * 1.15
      const used = sideBySide ? two : grid
      pictureEls = used.elements
      cells = image(used).map(el => ({ left: el.left - 44, top: el.top, width: 44 + el.width, height: el.height, tag: sideBySide ? { left: el.left + el.width, top: el.top } : { left: el.left - 44, top: el.top + el.height - 4 } }))
      gridH = used.bottom + (sideBySide ? 0 : 28)
    } else {
      // 标签放在中文最后一行或英文最后一行右边的空处，英文就能用满整格宽；两行都没有空处才把文字收窄，标签放右上角。
      const tagLine = option => {
        const paragraphs = optionParagraphs(option)
        let above = DECK_TEXT_PADDING
        const lines = paragraphs.map((paragraph, k) => {
          const size = k ? zhSize : optSize
          const spec = { paragraphs: measureRuns([paragraph]), fontSize: size, lineHeight: OPT_LH, width: COL_W - 6 }
          const length = paragraph.reduce((sum, item) => sum + item.text.length, 0)
          const last = locateRange(ctx.measure, spec, Math.max(0, length - 1), length).at(-1)
          const height = ctx.measure({ ...spec, paragraphGap: 0 }).height
          above += height
          return { middle: above - size * OPT_LH / 2, right: last ? last.x + last.w : COL_W }
        })
        return lines.reverse().find(line => line.right + TAG_W + 4 <= COL_W) ?? null
      }
      const spots = question.options.map(tagLine)
      const raw = question.options.map((option, i) => bilingual('option', i + 1, {
        left: MARGIN + (i % 2) * (COL_W + 20), top: 0, width: spots[i] ? COL_W - 6 : COL_W - TAG_W + 10,
      }, optionParagraphs(option), optSize, zhSize, OPT_LH))
      for (let i = 0; i < count; i += 2) {
        const rowH = Math.max(...raw.slice(i, i + 2).map(cell => cell.height))
        for (const [k, cell] of raw.slice(i, i + 2).entries()) {
          const tagTop = gridH + (spots[i + k] ? Math.round(spots[i + k].middle - 20.4) : 2)
          cells.push({ ...cell, top: gridH, rowH: rowH + (i + 2 < count ? rowGap : 0), tag: { left: cell.left + COL_W - TAG_W, top: tagTop } })
        }
        gridH += rowH + (i + 2 < count ? rowGap : 0)
      }
    }

    const exTop = 46
    let blocks = []
    let ex = null
    let exSize = null
    let cards
    const visibleIn = list => spot => Boolean(spot && list.some(block => block.paragraph.id === spot.paragraphId && block.map.some(piece => piece.start < spot.end && piece.end > spot.start)))
    const place = (list, size) => {
      const next = cardsFor(visibleIn(list))
      const room = CONTENT_BOTTOM - heightOf(next) - 4 - gridH - stem.height - 6 - exTop
      const box = fitText(ctx, 'excerpt', 1, { left: MARGIN, top: exTop, width: CONTENT_WIDTH, paragraphs: list.map(block => block.runs), size, lineHeight: EX_LH, maxHeight: room })
      if (box) { ex = box; blocks = list; cards = next; exSize = size }
      return Boolean(box)
    }
    if (evidence.length) {
      find: for (const keep of keeps) for (const size of exSizes) if (place(excerptBlocks(source, evidence, [], keep), size)) {
        // 还有空地方：把同义替换、题干定位、错项出处那几句也带上来，能指就不用写「第几段」。
        const extras = []
        for (const spot of [question.stemLocate?.spot, question.correctSpot, ...question.options.map(spotOf)]) {
          if (!spot || visibleIn(blocks)(spot)) continue
          // 为了多指一处，字可以小一点，但不小于 21。
          if (exSizes.filter(smaller => smaller <= exSize && (smaller >= 21 || smaller === exSize)).some(smaller => place(excerptBlocks(source, evidence, [...extras, spot], keep), smaller))) extras.push(spot)
        }
        break find
      }
      if (!ex) return null
    } else cards = cardsFor(() => false)
    const cardH = heightOf(cards)

    // 竖向位置：有原文时从下往上贴（原文拿剩下的地方）；没有原文时从上往下、行距放宽。
    let cardTop = CONTENT_BOTTOM - cardH
    let gridTop = cardTop - (cardH ? 4 : 0) - gridH
    if (!ex) {
      const slack = CONTENT_BOTTOM - 60 - stem.height - gridH - cardH
      if (slack < 0 && !last) return null
      const gap = Math.max(0, Math.min(28, slack / 3))
      stem.top = Math.round(60 + gap / 2)
      gridTop = Math.round(stem.top + stem.height + gap)
      cardTop = Math.round(gridTop + gridH + gap)
    } else stem.top = gridTop - stem.height
    for (const cell of cells) { cell.top += gridTop; cell.tag.top += gridTop }
    for (const el of pictureEls) el.top += gridTop

    const under = [] // 原文、题干、选项文字下面的标色块
    const over = [] // 箭头
    const tags = []
    const mark = (prefix, seq, rects, color) => under.push(...rects.map((r, i) => rect(`${prefix}-${i + 1}`, seq, Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h), color)))
    const exRects = spot => {
      if (!spot || spot.start === undefined) return []
      const index = blocks.findIndex(block => block.paragraph.id === spot.paragraphId)
      if (index < 0) return []
      return blocks[index].map.flatMap(piece => {
        const [from, to] = [Math.max(spot.start, piece.start), Math.min(spot.end, piece.end)]
        return from < to ? rangeRects(ctx, ex, blocks.map(block => block.runs), exSize, EX_LH, index, piece.at + from - piece.start, piece.at + to - piece.start) : []
      })
    }
    const middle = r => r.y + r.h / 2
    const longest = rects => rects.reduce((best, item) => (item.w > best.w ? item : best))

    // 1 题干定位
    const inStem = question.stemLocate ? spotRects(ctx, stem, stemParagraphs, stemSize, 1.25, question.stemLocate.stemText) : []
    const inText = question.stemLocate ? exRects(question.stemLocate.spot) : []
    if (inStem.length && inText.length) {
      mark('hl-stem', 1, inStem, HL.stem)
      mark('hl-loc', 1, inText, HL.stem)
      over.push(marginArrow('arrow-stem', 1, inStem[0].x + inStem[0].w / 2 < 500 ? 'left' : 'right', middle(inStem[0]), middle(longest(inText)), INK.stem))
    }
    // 2 依据句
    evidence.forEach((entry, i) => mark(`hl-ev${i + 1}`, 2, exRects(entry), HL.evidence))
    // 3 答案和错因标签；4–7 逐项讲
    let answerBg = null
    question.options.forEach((option, i) => {
      const ok = isAnswer(option)
      const trap = trapOf(option.label)
      const cell = cells[i]
      const style = trapStyle(trap)
      if (ok) answerBg = pictures ? rect('answer-bg', 3, cell.left - 6, cell.top - 6, cell.width + 12, cell.height + 12, C.answerBg)
        : rect('answer-bg', 3, cell.left - 6, cell.top - 2, COL_W + 12, cell.rowH, C.answerBg)
      const relation = RELATION_LABELS[question.correctRelation]
      const label = ok ? `✓ 答案${relation ? ` · ${relation}` : ''}` : trap ? `${style.icon} ${trap.type ?? '错误'}` : null
      if (label) tags.push(fitText(ctx, `tag-${option.label.toLowerCase()}`, 3, {
        left: cell.tag.left - (pictures ? 0 : TAG_SPARE), top: cell.tag.top, width: TAG_W + TAG_SPARE, paragraphs: [[run(label, { bold: true, color: ok ? C.answer : style.ink })]], size: 16, lineHeight: 1.3, align: pictures ? 'left' : 'right',
      }))
      if (!explained) return
      const seq = i + 4
      const key = option.label.toLowerCase()
      const target = exRects(spotOf(option))
      const fallback = ok && !target.length ? evidence.map(exRects).find(rects => rects.length) ?? [] : target
      if (!ok && target.length) mark(`hl-${key}`, seq, target, style.bg)
      const side = ok ? question.correctSource : trap?.optionSide
      const inCell = pictures ? [] : spotRects(ctx, cell, optionParagraphs(option), optSize, OPT_LH, side)
      // 选项里对应的那几个词：错项只在讲到它时标，正确项标上就留着。
      mark(ok ? 'hl-opt' : `hl-${key}-o`, seq, inCell, ok ? HL.option : style.bg)
      if (fallback.length) {
        const from = inCell.length ? middle(inCell[0]) : cell.top + DECK_TEXT_PADDING + optSize * OPT_LH / 2
        over.push(marginArrow(`arrow-${key}`, seq, cell.left < 300 ? 'left' : 'right', from, middle(longest(fallback)), ok ? INK.evidence : style.ink, !ok))
      }
    })
    cards = cards.map(card => ({ ...card, top: cardTop, height: cardH }))
    // 考点那句话常常点出答案（如「边开车边发短信问题严重」）：接在页眉后面，和答案一起出来。
    const focusLeft = MARGIN + widthOf(kicker, 14) + DECK_TEXT_PADDING
    const focusEl = focus ? fitText(ctx, 'focus', 3, { left: focusLeft, top: 18, width: DECK_CANVAS.width - MARGIN - focusLeft, paragraphs: [[run(`· ${focus}`)]], size: [14, 13, 12], lineHeight: 1.3, color: C.muted, maxHeight: 45 }) : null
    if (focusEl) tags.push(focusEl)
    const revealed = [...under, ...over, ...(answerBg ? [answerBg] : []), ...tags, ...cards]
    const inOptions = el => /^g:hl-(opt|[a-z]-o)-/u.test(el.id)
    const elements = [
      ...header(ctx, kicker, null).elements,
      ...(ex ? [rect('excerpt-bg', 1, ex.left, ex.top, ex.width, ex.height, C.white)] : []),
      ...under.filter(el => !inOptions(el)), ...(ex ? [ex] : []), stem,
      ...(answerBg ? [answerBg] : []), ...under.filter(inOptions),
      ...(pictures ? pictureEls : cells.map(({ rowH: _rowH, tag: _tag, ...cell }) => cell)), ...tags, ...cards, ...over,
    ]
    // 没有内容的步骤（比如这题没有题干定位）不占一次点击：序号压紧成 1、2、3…
    const seqOf = el => Number(el.id.split(':').at(-1))
    const used = [...new Set(revealed.map(seqOf))].sort((x, y) => x - y)
    for (const el of new Set(revealed)) el.id = el.id.replace(/:\d+$/u, `:${used.indexOf(seqOf(el)) + 1}`)
    return { elements, answers: revealed.map(el => el.id), away: question.options.filter(option => spotOf(option) && !visibleIn(blocks)(spotOf(option))) }
  }

  const steps = [
    ...(evidence.length ? [] : [
      { stemSize: 28, optSize: 26, zhSize: 20, cardSize: 22, figureHeight: 300, roomy: true },
      { stemSize: 25, optSize: 23, zhSize: 18, cardSize: 20, figureHeight: 250, roomy: true },
    ]),
    { exSizes: [28, 27, 26, 25, 24, 23, 22, 21], stemSize: 22, optSize: 21, zhSize: 17, cardSize: 19, figureHeight: 200 },
    { exSizes: [22, 21, 20], stemSize: 21, optSize: 20, zhSize: 16, cardSize: 18, figureHeight: 180 },
    { exSizes: [20, 19, 18], stemSize: 20, optSize: 19, zhSize: 16, cardSize: 17, figureHeight: 170 },
    { exSizes: [18, 17, 16], stemSize: 19, optSize: 18, zhSize: 15, cardSize: 16, figureHeight: 160 },
    // 依据特别长、特别散：只摆依据句，再小的字也要摆全。
    { exSizes: [15, 14, 13, 12], stemSize: 18, optSize: 17, zhSize: 15, cardSize: 16, figureHeight: 150, keeps: [0] },
    { exSizes: [12, 11, 10], stemSize: 16, optSize: 15, zhSize: 13, cardSize: 14, figureHeight: 130, keeps: [0] },
  ]
  let built = null
  // 只剩题目和答案、最小的字也放不下时照样出（老师再调），别抛错。
  const bare = !evidence.length && !explained
  for (const [index, step] of steps.entries()) { built = layout({ ...step, last: bare && index === steps.length - 1 }); if (built) break }
  // 依据、讲解长到最小的字也摆不下：只出题目和答案，别让整份课件生成不出来。
  if (!built) return questionPages(ctx, source, { ...question, evidence: [], traps: [], focus: null, correctNote: null, correctSpot: null, stemLocate: null })
  const clicks = [
    built.answers.some(id => id.startsWith('g:arrow-stem')) ? '题干定位（标黄）' : '',
    built.answers.some(id => id.startsWith('g:hl-ev')) ? '依据句（标绿）' : '',
    question.answer ? (question.traps.length ? '答案和三个错因' : '答案') : '',
    explained ? `依次讲 ${question.options.map(option => option.label).join('、')}` : '',
  ].filter(Boolean)
  const notes = [
    `第 ${question.no} 题${question.skill ? `（${question.skill}）` : ''}：${question.stemZh ?? question.stem}`,
    question.focus ?? '',
    ...evidence.map(entry => `依据（${entry.place}）：${entry.quote}`),
    ...(question.figures ?? []),
    ...built.away.map(option => `${option.label} 的出处（${spotOf(option).place}）：${spotOf(option).text}`),
    question.answer ? `答案 ${question.answer}。` : '',
    clicks.length ? `点击顺序：${clicks.map((text, index) => `${index + 1} ${text}`).join('；')}。` : '',
  ].filter(Boolean).join('\n')
  return [makePage(ctx, source, { kind: 'question', questionId: question.id }, built.elements, built.answers, notes, question.fingerprint)]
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
    case 'question': return source.questions.flatMap(question => questionPages(ctx, source, question))
    case 'paraphrase': return paraphrasePages(ctx, source)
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
