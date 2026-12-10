/**
 * 从词条页跳回卷子时，把那个词在卷面上标出来（獭獭词典第 2 期）。
 *
 * 地址里带「段落 + 句序 + 句内起止」：
 *   focusParagraphId=…&focusSentence=2&focusStart=12&focusEnd=22&focusWord=addressing
 * 偏移口径和词典出现索引一致（otter-index-contract-v1 §3）：句子用 splitSentences 切，序号从 1 开始；
 * 起止是去掉首尾空白后的句内 code point，不是 UTF-16。
 *
 * 不改卷面 DOM：用卷面的选区投影（source.streams）把偏移换成 DOM Range，再交给 CSS Custom Highlight
 * 画底色。分页、打印、PDF 都不受影响。浏览器不支持 Highlight（Safari 17.2 之前）时只滚到段落。
 * 卷子出了新版本、偏移对不上时，先按 focusWord 在那一句里找一次；还找不到就只停在段落上，不报错。
 */
import { splitSentences } from '../../../../../shared/paper-selection/segmentation.mjs'
import { streamRangeToDomRange, type PaperSelectionSourceView } from './mapDomSelection'

export const FOCUS_WORD_HIGHLIGHT = 'otter-focus'

export type FocusWordTarget = {
  paragraphId: string
  sentence: number
  start: number
  end: number
  word?: string | null
}

export function readFocusWordTarget(params: URLSearchParams): FocusWordTarget | null {
  const paragraphId = params.get('focusParagraphId')
  const sentence = Number(params.get('focusSentence'))
  const start = Number(params.get('focusStart'))
  const end = Number(params.get('focusEnd'))
  if (!paragraphId || !Number.isInteger(sentence) || sentence < 1) return null
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return null
  return { paragraphId, sentence, start, end, word: params.get('focusWord') }
}

/** code point 偏移换成 UTF-16 偏移。 */
function utf16Offset(text: string, codePoints: number) {
  return [...text].slice(0, codePoints).join('').length
}

const fold = (text: string) => text.replace(/[‘’]/g, "'").toLowerCase()

/** 在句子里按词形找一次（整词），给偏移对不上时兜底。返回 UTF-16 句内区间。 */
function findWord(sentence: string, word: string): [number, number] | null {
  const escaped = fold(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, 'u').exec(fold(sentence))
  return match ? [match.index, match.index + match[0].length] : null
}

/** 算出要高亮的 stream 区间（UTF-16）。找不到返回 null。 */
export function locateFocusWord(source: PaperSelectionSourceView, target: FocusWordTarget) {
  for (const stream of source.streams) {
    const leaf = stream.leaves.find(item => item.kind === 'paragraph' && item.id === target.paragraphId)
    if (!leaf) continue
    const leafText = stream.text.slice(leaf.start, leaf.end)
    const sentence = splitSentences(leafText)[target.sentence - 1]
    if (!sentence) return null
    const trimmed = sentence.text.trim()
    const origin = leaf.start + sentence.start + (sentence.text.length - sentence.text.trimStart().length)
    let from = utf16Offset(trimmed, target.start)
    let to = utf16Offset(trimmed, target.end)
    const exact = to <= trimmed.length && to > from
      && (!target.word || fold(trimmed.slice(from, to)) === fold(target.word))
    if (!exact) {
      const found = target.word ? findWord(trimmed, target.word) : null
      if (!found) return null
      ;[from, to] = found
    }
    return { streamId: stream.streamId, start: origin + from, end: origin + to }
  }
  return null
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
 * 标记一直留着，直到老师在卷面上点一下或选了别的字；只闪一下的话，滚动停下时可能已经看不到了。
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
  api.highlights.set(FOCUS_WORD_HIGHLIGHT, new api.Highlight(range))
  const clear = () => {
    window.clearTimeout(settle)
    api.highlights.delete(FOCUS_WORD_HIGHLIGHT)
    host.removeEventListener('pointerdown', clear, true)
  }
  host.addEventListener('pointerdown', clear, true)
  return clear
}

/** 把那个词滚到卷面可见区上部三分之一处；已经在中间一带就不动。 */
function scrollWordIntoBand(range: Range) {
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
