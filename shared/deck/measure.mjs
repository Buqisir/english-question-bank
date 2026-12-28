// 文字测量：生成函数靠它估文本框高度。类型和说明见 measure.d.mts。
// 折行规则照浏览器：英文按词折，中文逐字折，空格可以断开；单词比一行还长时按字符断（overflow-wrap: break-word）。

export const DECK_TEXT_PADDING = 10
export const DECK_HEIGHT_MARGIN = 0.08

export const DECK_FONT_EN = 'Times New Roman'
export const DECK_FONT_ZH = 'Microsoft YaHei'

const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/u

// Times New Roman 常见字宽（单位 em，取 Liberation Serif 的度量，宁大勿小再放大 4%）。
const NARROW = new Set([...'iljtfrI.,;:\'!|()[]`‘’ ']) // ≈ 0.28–0.33
const WIDE = new Set([...'mwMWQOGDHNUC@%&']) // ≈ 0.72–0.94

function estimateCharWidth(char, fontSize, bold) {
  if (CJK.test(char)) return fontSize
  let em
  if (char === ' ') em = 0.25
  else if (NARROW.has(char)) em = 0.31
  else if (WIDE.has(char)) em = 0.8
  else if (/[A-Z]/u.test(char)) em = 0.68
  else if (/[0-9]/u.test(char)) em = 0.5
  else if (/[a-z]/u.test(char)) em = 0.47
  else if (char === ' ') em = 0.25
  else em = 0.55
  return fontSize * em * (bold ? 1.08 : 1) * 1.04
}

/** 把一段拆成可断开的小块：英文单词（连同后面的空格）、单个中文字、空格。 */
function tokens(runs) {
  const out = []
  for (const run of runs) {
    const pieces = String(run.text).match(/[⺀-鿿豈-﫿＀-￯　-〿]|[^\s⺀-鿿豈-﫿＀-￯　-〿]+\s*|\s+/gu) ?? []
    for (const piece of pieces) out.push({ text: piece, run })
  }
  return out
}

function measureWith(widthOf, scale = 1) {
  const measure = spec => {
    const inner = Math.max(1, spec.width - DECK_TEXT_PADDING * 2)
    const lineHeight = spec.fontSize * spec.lineHeight
    let lines = 0
    for (const paragraph of spec.paragraphs) {
      let lineWidth = 0
      let paragraphLines = 1
      for (const { text, run } of tokens(paragraph)) {
        const trimmed = text.replace(/\s+$/u, '')
        const full = widthOf(text, spec.fontSize, run)
        const visible = trimmed === text ? full : widthOf(trimmed, spec.fontSize, run)
        if (lineWidth + visible <= inner) { lineWidth += full; continue }
        if (lineWidth > 0) { paragraphLines += 1; lineWidth = 0 }
        if (visible <= inner) { lineWidth = full; continue }
        // 比一行还长的词：按字符断。
        for (const char of text) {
          const w = widthOf(char, spec.fontSize, run)
          if (lineWidth + w > inner && lineWidth > 0) { paragraphLines += 1; lineWidth = 0 }
          lineWidth += w
        }
      }
      lines += paragraphLines
    }
    const gaps = Math.max(0, spec.paragraphs.length - 1) * (spec.paragraphGap ?? 0)
    return { lines, height: lines * lineHeight + gaps }
  }
  measure.widthOf = (text, fontSize, run) => widthOf(text, fontSize, run) / scale
  return measure
}

/**
 * 按和测量同一套断行，算一段文字里某个字符区间落在第几行、横向从哪到哪（相对文本框左上角，含内边距）。
 * 返回每行一个矩形 { x, y, w, h }。paragraphs 只取第一段。
 */
export function locateRange(measure, spec, from, to) {
  const widthOf = measure.widthOf
  if (!widthOf) return []
  const inner = Math.max(1, spec.width - DECK_TEXT_PADDING * 2)
  const lineHeight = spec.fontSize * spec.lineHeight
  const placed = []
  let line = 0
  let x = 0
  let offset = 0
  for (const { text, run } of tokens(spec.paragraphs[0])) {
    const trimmed = text.replace(/\s+$/u, '')
    const full = widthOf(text, spec.fontSize, run)
    const visible = trimmed === text ? full : widthOf(trimmed, spec.fontSize, run)
    if (x + visible > inner && x > 0) { line += 1; x = 0 }
    placed.push({ start: offset, end: offset + text.length, line, x, w: visible, text, run })
    x += full
    offset += text.length
  }
  const rects = new Map()
  for (const token of placed) {
    if (token.end <= from || token.start >= to) continue
    // 区间只占这个词的一部分时按字符比例截。
    const a = Math.max(from, token.start) - token.start
    const b = Math.min(to, token.end) - token.start
    const len = Math.max(1, token.text.replace(/\s+$/u, '').length)
    const x0 = token.x + token.w * Math.min(1, a / len)
    const x1 = token.x + token.w * Math.min(1, b / len)
    const rect = rects.get(token.line) ?? { x0, x1 }
    rect.x0 = Math.min(rect.x0, x0)
    rect.x1 = Math.max(rect.x1, x1)
    rects.set(token.line, rect)
  }
  return [...rects.entries()].map(([lineIndex, { x0, x1 }]) => ({
    x: DECK_TEXT_PADDING + x0, y: DECK_TEXT_PADDING + lineIndex * lineHeight, w: Math.max(4, x1 - x0), h: lineHeight,
  }))
}

export function estimateTextMeasurer() {
  return measureWith((text, fontSize, run) => {
    let width = 0
    for (const char of text) width += estimateCharWidth(char, fontSize, run.bold)
    return width
  })
}

export function createCanvasTextMeasurer() {
  let context = null
  try {
    if (typeof OffscreenCanvas !== 'undefined') context = new OffscreenCanvas(8, 8).getContext('2d')
    else if (typeof document !== 'undefined') context = document.createElement('canvas').getContext('2d')
  } catch { context = null }
  if (!context) return estimateTextMeasurer()
  const cache = new Map()
  return measureWith((text, fontSize, run) => {
    const font = `${run.bold ? 'bold ' : ''}${fontSize}px ${run.script === 'en' ? `"${DECK_FONT_EN}", "Liberation Serif", serif` : `"${DECK_FONT_ZH}", "PingFang SC", "Noto Sans CJK SC", sans-serif`}`
    const key = `${font}\u0000${text}`
    let width = cache.get(key)
    if (width === undefined) {
      context.font = font
      // canvas 量的是这台电脑真正用来显示的字体（没装 Times / 雅黑时是它的替代字体），再放大 2%。
      width = context.measureText(text).width * 1.02
      cache.set(key, width)
    }
    return width
  }, 1.02)
}

/** 文本框高度：测出的文字高 + 上下内边距，再留 8% 余量，取整。 */
export function boxHeight(measure, spec) {
  const { height } = measure(spec)
  return Math.ceil((height + DECK_TEXT_PADDING * 2) * (1 + DECK_HEIGHT_MARGIN))
}
