/**
 * 从词条页跳回卷子时，把那个词在卷面上标出来（獭獭词典第 2 期）。
 *
 * 地址里带「段落 + 句序 + 句内起止」：
 *   focusParagraphId=…&focusSentence=2&focusStart=12&focusEnd=22&focusWord=addressing
 * 偏移口径和词典出现索引一致（otter-index-contract-v1 §3）：句子用 indexSentences 切，序号从 1 开始；
 * 起止是去掉首尾空白后的句内 code point，不是 UTF-16。
 *
 * 不改卷面 DOM：用卷面的选区投影（source.streams）把偏移换成 DOM Range，再交给 CSS Custom Highlight
 * 画底色。分页、打印、PDF 都不受影响。浏览器不支持 Highlight（Safari 17.2 之前）时只滚到段落。
 * 带空的段落（「60(reveal)」），底座的写法和卷面不同：先按底座的写法找，再换算回卷面（indexText.mjs）。
 * 卷子出了新版本、偏移对不上时，先按 focusWord 在那一句里找一次；还找不到就只停在段落上，不报错。
 */
import { locateFocusWord, type FocusWordTarget } from '../../../../../shared/paper-selection/indexText.mjs'
import { domRangeLocator, streamRangeToDomRange, type PaperSelectionSourceView } from './mapDomSelection'
import type { VocabLit, VocabMark } from './vocabMarks'

export const FOCUS_WORD_HIGHLIGHT = 'otter-focus'
const FADE_STEPS = ['otter-focus-fade-1', 'otter-focus-fade-2', 'otter-focus-fade-3']
const HOLD_MS = 6000
const FADE_STEP_MS = 200

export type { FocusWordTarget }

export function readFocusWordTarget(params: URLSearchParams): FocusWordTarget | null {
  const paragraphId = params.get('focusParagraphId')
  const sentence = Number(params.get('focusSentence'))
  const start = Number(params.get('focusStart'))
  const end = Number(params.get('focusEnd'))
  if (!paragraphId || !Number.isInteger(sentence) || sentence < 1) return null
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return null
  return { paragraphId, sentence, start, end, word: params.get('focusWord') }
}

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void }
type HighlightCtor = new (...ranges: Range[]) => unknown

function registry(): { highlights: HighlightRegistry; Highlight: HighlightCtor } | null {
  const highlights = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights
  const Highlight = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight
  return highlights && Highlight ? { highlights, Highlight } : null
}

/**
 * 标出那个词并把它所在的行滚到视口中间偏上。返回清除函数。
 * 标记停 6 秒再分三步淡掉（共约 0.6 秒）；老师在卷面上点一下就立刻清掉。只闪一下的话，滚动停下时可能已经看不到了。
 */
export function showFocusWord(source: PaperSelectionSourceView, host: Element, target: FocusWordTarget): (() => void) | null {
  const located = locateFocusWord(source, target)
  if (!located) return null
  const range = streamRangeToDomRange(source, host, located.streamId, located.start, located.end)
  if (!range) return null
  scrollWordIntoBand(range)
  // 卷面打开时还会把段落滚到顶（PaperBrowsePage 的段落定位），可能晚于这里；稍后再校一次。
  const settle = window.setTimeout(() => scrollWordIntoBand(range), 600)
  const api = registry()
  if (!api) return () => window.clearTimeout(settle)
  const highlight = new api.Highlight(range)
  const names = [FOCUS_WORD_HIGHLIGHT, ...FADE_STEPS]
  const timers: number[] = [settle]
  let shown = FOCUS_WORD_HIGHLIGHT
  const show = (name: string | null) => {
    api.highlights.delete(shown)
    if (name) api.highlights.set(name, highlight)
    shown = name ?? shown
  }
  show(FOCUS_WORD_HIGHLIGHT)
  // 停 HOLD_MS，再分三步淡掉（Highlight 伪元素不能做 transition，只能换名字换底色）。
  names.slice(1).forEach((name, index) => timers.push(window.setTimeout(() => show(name), HOLD_MS + index * FADE_STEP_MS)))
  timers.push(window.setTimeout(() => clear(), HOLD_MS + FADE_STEPS.length * FADE_STEP_MS))
  const clear = () => {
    timers.forEach(timer => window.clearTimeout(timer))
    for (const name of names) api.highlights.delete(name)
    host.removeEventListener('pointerdown', clear, true)
  }
  host.addEventListener('pointerdown', clear, true)
  return clear
}

function paintRanges(api: NonNullable<ReturnType<typeof registry>>, name: string, ranges: readonly Range[], priority = 0): () => void {
  const highlight = new api.Highlight(...ranges) as { priority: number }
  highlight.priority = priority
  api.highlights.set(name, highlight)
  // 同名后来又画过一次的话，这个清除函数不动后来的那一份。
  const registryWithGet = api.highlights as HighlightRegistry & { get?(name: string): unknown }
  return () => { if (registryWithGet.get?.(name) === highlight) api.highlights.delete(name) }
}

/**
 * 共享高亮层：把一批锚点（形状同 FocusWordTarget，偏移按卷面写法）用一个具名高亮画在卷面上，不改 DOM，返回清除函数。
 * 给生词本「卷面已收词」（'notebook-mark'）等常驻标记用；样式写在 ::highlight(名字) 里（只支持颜色和 text-decoration）。
 * 对不上的锚点跳过；浏览器不支持 Highlight 时什么都不画，返回 null。同名再画一次会替换上一次。
 */
export function paintAnchors(name: string, anchors: readonly FocusWordTarget[], { source, host }: { source: PaperSelectionSourceView; host: Element }): (() => void) | null {
  const api = registry()
  if (!api) return null
  const ranges: Range[] = []
  const rangeOf = domRangeLocator(source, host)
  for (const anchor of anchors) {
    const located = locateFocusWord(source, anchor, 'page')
    const range = located && rangeOf(located.streamId, located.start, located.end)
    if (range) ranges.push(range)
  }
  return paintRanges(api, name, ranges)
}

/** 把一批卷面 stream 区间用一个具名高亮画上，返回清除函数。priority 小的在下面（默认 0，和别的标记一样）。 */
export function paintStreamRanges(name: string, spans: readonly { streamId: string; start: number; end: number }[],
  { source, host, priority }: { source: PaperSelectionSourceView; host: Element; priority?: number }): (() => void) | null {
  const api = registry()
  if (!api) return null
  const rangeOf = domRangeLocator(source, host)
  const ranges = spans.map(span => rangeOf(span.streamId, span.start, span.end)).filter(range => range !== null)
  return paintRanges(api, name, ranges, priority)
}

/** 把一段现成的 Range 用具名高亮画上，返回清除函数。 */
export function paintRange(name: string, range: Range): (() => void) | null {
  const api = registry()
  return api && paintRanges(api, name, [range])
}

const VOCAB_HIGHLIGHTS = { off: [['vocab-off', 'red'], ['vocab-late', 'yellow']], sense: [['vocab-sense', 'blue']] } as const

/** 词汇报告的标色（vocabMarks.ts），一次只画一类：在点词、跳回、生词本的标记下面。 */
export function paintVocabMarks(marks: readonly VocabMark[], lit: VocabLit, source: PaperSelectionSourceView, host: Element): () => void {
  const clears = VOCAB_HIGHLIGHTS[lit].map(([name, colour]) =>
    paintStreamRanges(name, marks.filter(mark => mark.colour === colour), { source, host, priority: -1 }))
  return () => { for (const clear of clears) clear?.() }
}

/** 讲评栏录音稿的标色（BUB-776）：和卷面分开存，各画各的，颜色一样。 */
export function paintTranscriptVocab(spots: readonly { range: Range; colour: NonNullable<VocabMark['colour']> }[]): () => void {
  const api = registry()
  if (!api) return () => {}
  const clears = Object.values(VOCAB_HIGHLIGHTS).flat().map(([name, colour]) =>
    paintRanges(api, `transcript-${name}`, spots.filter(spot => spot.colour === colour).map(({ range }) => range), -1))
  return () => { for (const clear of clears) clear() }
}

/** 这一点上亮着颜色的词；没点中返回 null。只量 target 里的那几个词，不量整卷。 */
export function litWordAt(lit: VocabLit, target: Element, x: number, y: number): Range | null {
  const highlights = (globalThis.CSS as unknown as { highlights?: { get(name: string): Iterable<Range> | undefined } } | undefined)?.highlights
  for (const [name] of VOCAB_HIGHLIGHTS[lit]) {
    for (const range of highlights?.get(name) ?? []) {
      if (range.startContainer.isConnected && range.intersectsNode(target)
        && [...range.getClientRects()].some(box => x >= box.left - 1 && x <= box.right + 1 && y >= box.top && y <= box.bottom)) return range
    }
  }
  return null
}

export const LOOKUP_WORD_HIGHLIGHT = 'otter-lookup'

/** 从选区往外数 count 个字，落在哪个文字节点；到了 root 的边上还不够就是 null。 */
function stepOut(root: Node, node: Node, offset: number, count: number, back: boolean): { node: Node; offset: number } | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  walker.currentNode = node
  let current: Node | null = node.nodeType === Node.TEXT_NODE ? node : null
  let at = offset
  let left = count
  while (current) {
    const room = back ? at : (current.textContent?.length ?? 0) - at
    if (left <= room) return { node: current, offset: back ? at - left : at + left }
    left -= room
    current = back ? walker.previousNode() : walker.nextNode()
    at = back ? current?.textContent?.length ?? 0 : 0
  }
  return null
}

/**
 * 点词认出的词比选中的宽时（p. m. 只选中 m、two-week 只选中 week，BUB-617），把整个词标出来，返回清除函数。
 * before、after：两头各多几个字。不动老师的选区；中间夹着别的东西、对不上原字时不画。
 */
export function paintLookupWord(range: Range, before: number, after: number, surface: string): (() => void) | null {
  const api = registry()
  if (!api || (before <= 0 && after <= 0)) return null
  const root = range.commonAncestorContainer.parentElement?.closest('p, li, [data-paper-paragraph-id], [data-canonical-block-id]')
    ?? range.commonAncestorContainer.parentElement
  if (!root) return null
  const from = stepOut(root, range.startContainer, range.startOffset, Math.max(0, before), true)
  const to = stepOut(root, range.endContainer, range.endOffset, Math.max(0, after), false)
  if (!from || !to) return null
  const whole = document.createRange()
  whole.setStart(from.node, from.offset)
  whole.setEnd(to.node, to.offset)
  if (whole.toString().trim() !== surface) return null
  return paintRanges(api, LOOKUP_WORD_HIGHLIGHT, [whole])
}

/** 把 node 前面紧挨着的那几个字标出来，返回清除函数（阅读小卡：标记前面的词组）。对不上原字时不画。 */
export function paintTextBefore(name: string, node: Node, text: string): (() => void) | null {
  const api = registry()
  const root = node.parentElement?.closest('p, li, td, th, [data-paper-paragraph-id], [data-canonical-block-id]') ?? node.parentElement
  if (!api || !root || !text) return null
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  walker.currentNode = node
  const last = walker.previousNode()
  const from = last && stepOut(root, last, last.textContent?.length ?? 0, text.length, true)
  if (!from) return null
  const range = document.createRange()
  range.setStart(from.node, from.offset)
  range.setEndBefore(node)
  return range.toString() === text ? paintRanges(api, name, [range]) : null
}

/** 把那个词滚到卷面可见区上部三分之一处；已经在中间一带就不动。 */
export function scrollWordIntoBand(range: Range) {
  const rect = range.getBoundingClientRect()
  const element = range.startContainer.parentElement
  if (!element || rect.height === 0) return
  let scroller: Element | null = element
  while (scroller && !(scroller.scrollHeight > scroller.clientHeight
    && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement
  const box = scroller?.getBoundingClientRect() ?? { top: 0, height: window.innerHeight }
  const top = Math.max(box.top, 0)
  const bottom = Math.min(box.top + box.height, window.innerHeight)
  const band = top + (bottom - top) * 0.3
  if (rect.top > top + (bottom - top) * 0.15 && rect.bottom < top + (bottom - top) * 0.6) return
  const target = scroller ?? document.scrollingElement
  if (target) target.scrollTop += rect.top - band
}
