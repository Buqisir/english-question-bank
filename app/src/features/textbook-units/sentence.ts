/**
 * 单元包句子的呈现：偏移一律是句内 code point（pack-v1）。
 * 加注照高考卷样式写在词后半角括号里、前空一格：squeezing (挤出)（和一键出纸同一种样式），挖空把目标词换成首字母加横线，出处链接回卷子那一句。
 */
import type { PackSentence, PackSource, PackWord } from './api'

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
type Spanned = { text: string; target?: { start: number; end: number } | null; notes?: Array<{ start: number; end: number; glossZh: string }> }

export function sentencePieces(sentence: Spanned, blank?: string): Piece[] {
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
      pieces.push({ text: ` (${mark.gloss})`, kind: 'note' })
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
/** 判对：去首尾空白、合并空白、小写、弯直撇号算同一个，答案里用 / 分开的都算对。 */
export function matchesAnswer(response: string, answer: string) {
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').replace(/[‘’]/g, "'").toLowerCase()
  const given = normalize(response)
  return Boolean(given) && answer.split('/').some(option => normalize(option) === given)
}

/**
 * 单词行的释义：优先獭獭词典词条的义项（真题里占比最高的两条，每条只取分号前第一个说法；完整义项在展开后的「真题里的义项」）；词典没有这个词条才用教材释义。
 * （Fable 12-10：教材词表内容不进公开仓库，页面以后对公众开放也不宜整段照搬教材释义。）
 */
export function wordGloss(word: PackWord): string {
  const senses = (word.freq?.senses ?? []).map((sense, index) => ({ sense, index, share: sense.share ?? 0 }))
    .filter(({ sense }) => sense.glossZh)
  if (!senses.length) return word.textbookGloss ?? ''
  const ranked = [...senses].sort((a, b) => b.share - a.share || a.index - b.index)
  const shown = ranked.filter(item => item.share > 0).slice(0, 2)
  // 同词性的义项并在一起：v. 推荐；建议（不写成 v. 推荐；v. 建议）。
  const byPos = new Map<string, string[]>()
  for (const { sense } of shown.length ? shown : ranked.slice(0, 2)) {
    const pos = sense.pos && sense.pos !== '短语' ? sense.pos : ''
    byPos.set(pos, [...(byPos.get(pos) ?? []), sense.glossZh.split(/[；;]/)[0].trim()])
  }
  return [...byPos].map(([pos, glosses]) => (pos ? `${pos} ${glosses.join('；')}` : glosses.join('；'))).join('；')
}
