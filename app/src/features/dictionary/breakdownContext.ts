// 拆词卡要的点词上下文（BUB-518 侧表原文义）。
import { capitalisedMidSentence, wordAtSelection } from '../../../../shared/paper-dictionary/wordToken.mjs'

// 听力逐句稿一句一层：句里每个词各包一个 span，不认这一层就只看得到半个词。
const BLOCK = '.listening-follow-sentence, [data-paper-paragraph-id], [data-canonical-block-id], [data-paper-question-id], p, li'
// 夹在正文里的题号标签和角标不是原文：part-time 后面的角标 3 不能连成 part-time3。
// 选项标号（A.）后面是新的一句，当换行。
const MARKS = '.pi-objective-mark-no, .pi-objective-mark-clue-no, .ps-option-label'

function plainText(range: Range): string {
  const copy = range.cloneContents()
  const marks = copy.querySelectorAll(MARKS)
  if (!marks.length) return range.toString()
  marks.forEach(mark => mark.replaceWith(mark.matches('sup') ? '' : mark.matches('.ps-option-label') ? '\n' : ' '))
  return copy.textContent ?? ''
}

/** 点词所在段落（或句子）的文字：侧表原文义按它挑「本文」那条。词被单独包在 span 里时往上找到够长的一层。 */
export function breakdownContextOf(range: Range | null | undefined): string {
  const node = range?.commonAncestorContainer
  let element = node instanceof Element ? node : node?.parentElement ?? null
  const block = element?.closest(BLOCK)
  if (block) element = block
  for (let up = 0; element && up < 6 && (element.textContent?.trim().length ?? 0) < 60 && element.parentElement; up++) {
    element = element.parentElement
  }
  return element?.textContent?.replace(/\s+/gu, ' ').trim().slice(0, 1500) ?? ''
}

/** 选区所在段落（或句子）的文字和选区在里面的位置：只看选中的几个字认不出 two-week 的 two、author’s 的 author 是半个词。 */
export function textAround(range: Range): { text: string; start: number; end: number } {
  const selected = plainText(range)
  const node = range.commonAncestorContainer
  const element = node instanceof Element ? node : node.parentElement
  const block = element?.closest(BLOCK) ?? element
  if (!block) return { text: selected, start: 0, end: selected.length }
  const head = document.createRange()
  head.selectNodeContents(block)
  head.setEnd(range.startContainer, range.startOffset)
  const tail = document.createRange()
  tail.selectNodeContents(block)
  tail.setStart(range.endContainer, range.endOffset)
  const before = plainText(head)
  return { text: before + selected + plainText(tail), start: before.length, end: before.length + selected.length }
}

/** 选区前紧挨着的那个英文词（同一段/句里）：快卡按它给 experienced 这类词形排形容词义还是动词义。 */
export function precedingWordOf(range: Range | null | undefined): string {
  if (!range) return ''
  const node = range.startContainer
  const element = node instanceof Element ? node : node.parentElement
  const block = element?.closest(BLOCK) ?? element
  if (!block) return ''
  const head = document.createRange()
  head.setStart(block, 0)
  try { head.setEnd(range.startContainer, range.startOffset) } catch { return '' }
  return plainText(head).match(/([A-Za-z]+(?:['’]s|s['’])?)[^A-Za-z]*$/u)?.[1] ?? ''
}

/** 查不到时说什么：句中大写的词多半是人名地名；句首大写分不清，照旧说「暂未加入」。 */
export function notFoundText(range: Range): string {
  const { text, start, end } = textAround(range)
  const word = wordAtSelection(text, start, end)
  return word && capitalisedMidSentence(text, word.start, word.end) ? '可能是人名或地名' : '该词暂未加入'
}
