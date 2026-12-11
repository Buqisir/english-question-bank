/**
 * 单元包句子的呈现：偏移一律是句内 code point（pack-v1）。
 * 加注照高考卷样式写在词后括号里（word（中文）），挖空把目标词换成首字母加横线，出处链接回卷子那一句。
 */
import type { PackBlank, PackForm, PackZh, PackSentence, PackSource, PackWord } from './api'

const GROUP_LABELS: Record<string, string> = {
  reading: '阅读', sevenChoices: '七选五', cloze: '完形', grammarFill: '语法填空',
  listening: '听力', writing: '写作', errorCorrection: '短文改错',
}

/** 题组名：「阅读 B」。阅读篇号取自题组 id 末尾的 reading-b。 */
export function groupLabel(groupType?: string, groupId?: string) {
  const label = groupType ? GROUP_LABELS[groupType] ?? '' : ''
  const letter = groupType === 'reading' ? /reading-([a-e])$/.exec(groupId ?? '')?.[1] : undefined
  return letter ? `${label} ${letter.toUpperCase()}` : label
}

export function sourceLabel(source: PackSource) {
  return [source.shortTitle ?? source.title ?? '', groupLabel(source.groupType, source.groupId)].filter(Boolean).join(' · ')
}

/** 回到卷子并标出那个词（参数口径同词典 sourceHref.ts / paper-browse focusWord.ts）。 */
export function sentenceHref(sentence: Pick<PackSentence, 'source' | 'target' | 'text'>) {
  const { paperId, groupId, paragraphId, sentence: index } = sentence.source
  const params = new URLSearchParams({ view: 'paper-browse', paperId })
  if (groupId) params.set('focusGroupId', groupId)
  if (paragraphId) params.set('focusParagraphId', paragraphId)
  if (paragraphId && index && sentence.target) {
    params.set('focusSentence', String(index))
    params.set('focusStart', String(sentence.target.start))
    params.set('focusEnd', String(sentence.target.end))
    params.set('focusWord', [...sentence.text].slice(sentence.target.start, sentence.target.end).join(''))
  }
  return `?${params}`
}

export function groupHref(item: { paperId: string; groupId: string }) {
  return `?${new URLSearchParams({ view: 'paper-browse', paperId: item.paperId, focusGroupId: item.groupId })}`
}

type Piece = { text: string; kind: 'plain' | 'target' | 'blank' | 'note' }

/**
 * 把一句拆成几段：目标词（或挖掉的空）、词后的中文注、普通文字。
 * blank 给了就把目标词换成它（「s______」「______ (sign)」）。
 */
export function sentencePieces(sentence: Pick<PackSentence, 'text' | 'target' | 'notes'>, blank?: string): Piece[] {
  const chars = [...sentence.text]
  const marks: Array<{ start: number; end: number; kind: 'target' | 'note'; gloss?: string }> = []
  if (sentence.target) marks.push({ start: sentence.target.start, end: sentence.target.end, kind: 'target' })
  for (const note of sentence.notes ?? []) {
    if (note.start >= 0 && note.end <= chars.length && note.end > note.start) marks.push({ start: note.start, end: note.end, kind: 'note', gloss: note.glossZh })
  }
  marks.sort((a, b) => a.start - b.start)
  const pieces: Piece[] = []
  let at = 0
  for (const mark of marks) {
    if (mark.start < at || mark.end > chars.length) continue
    if (mark.start > at) pieces.push({ text: chars.slice(at, mark.start).join(''), kind: 'plain' })
    const surface = chars.slice(mark.start, mark.end).join('')
    if (mark.kind === 'target') pieces.push({ text: blank ?? surface, kind: blank ? 'blank' : 'target' })
    else {
      pieces.push({ text: surface, kind: 'plain' })
      pieces.push({ text: `（${mark.gloss}）`, kind: 'note' })
    }
    at = mark.end
  }
  if (at < chars.length) pieces.push({ text: chars.slice(at).join(''), kind: 'plain' })
  return pieces
}

/** 加注后的整句和目标词区间（给共享出处行 SourceLine，它只收纯文字 + 加粗区间）。 */
export function notedText(sentence: Pick<PackSentence, 'text' | 'target' | 'notes'>): { text: string; span: [number, number] | null } {
  let text = ''
  let span: [number, number] | null = null
  for (const piece of sentencePieces(sentence)) {
    const start = [...text].length
    text += piece.text
    if (piece.kind === 'target') span = [start, start + [...piece.text].length]
  }
  return { text, span }
}

/** 练习题指向的那句：新包题目自带句子，老包只有 sid，从这个词的语境句里找。找不到返回 null（没有题面）。 */
/** 在句子里找答案词出现的位置（不分大小写、整词，单位 code point）；找不到给 null。 */
export function locateTarget(text: string, answer: string): PackSentence['target'] | null {
  const escaped = answer.split('/')[0].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  if (!escaped) return null
  const match = new RegExp(`(?<![\\p{L}'-])${escaped}(?![\\p{L}'-])`, 'iu').exec(text)
  if (!match) return null
  const start = [...text.slice(0, match.index)].length
  return { surface: match[0], start, end: start + [...match[0]].length }
}

/** 题对应的句子：新格式题目自带句子和来源；老格式按 sid 回语境句里找。题目没标位置时按答案词在句子里找。 */
export function exerciseSentence(word: PackWord, item: PackBlank | PackForm | PackZh): PackSentence | null {
  const own = typeof item.text === 'string' && item.source ? item as unknown as PackSentence : null
  const sentence = own ?? word.contexts.find(entry => entry.sid === item.sid) ?? null
  if (!sentence) return null
  if (sentence.target) return sentence
  const target = locateTarget(sentence.text, item.answer)
  return target ? { ...sentence, target } : null
}

/** 判对：去首尾空白、合并空白、小写、弯直撇号算同一个，答案里用 / 分开的都算对。 */
export function matchesAnswer(response: string, answer: string) {
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').replace(/[‘’]/g, "'").toLowerCase()
  const given = normalize(response)
  return Boolean(given) && answer.split('/').some(option => normalize(option) === given)
}
