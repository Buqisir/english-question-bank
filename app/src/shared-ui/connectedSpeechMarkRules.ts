/**
 * 连读标记的规则（共享：听力题本「看原文听」、伴听连播、词典「听里怎么读」都用，听力题本规划 C，2026-12-10）。
 * 录音稿上的三种标记：
 *
 * - 答案依据：沿用讲评的 QuestionMark 画法（淡薄荷底、题号），数据来自 questionMarkRuns。
 * - 转折和否定词：规则词表（but、however、not、never…），只加字重，不上色。
 * - 连读、弱读、闪音、喉塞等：导题时离线标注（GET /api/listening-connected-speech，只有 A 档）。
 *
 * 三种区间会重叠。这里把所有边界（再加上词边界）一次合起来，切成不嵌套的小段，每段带上覆盖它的全部标记属性
 * （规划线程 2026-12-10 第 2 条）。‿ 弧由 CSS 伪元素画，不往文字里插字符，
 * 这样 textContent 和原文逐字一致：复制干净，句内 UTF-16 偏移（连读标注、听写、点词）都不错位（第 1 条）。
 * 答案依据的题号（[3]、角标数字）和讲评一样是元素，原来就在。
 *
 * 点按：命中放宽到整个词，列出这个词上的全部标记（第 4 条）。每句另有「本句连读」入口，不依赖点中小符号。
 */
import { useState } from 'react'
import { CONNECTED_SPEECH_TYPES } from '../../../shared/listening-connected-speech/format.mjs'

export type ConnectedSpeechType = keyof typeof CONNECTED_SPEECH_TYPES
export type ConnectedSpeechMark = { type: ConnectedSpeechType; from: number; to: number; heard?: string; at?: [number, number] }
/** 句 id → 这句的标注。 */
export type ConnectedSpeechMarks = Record<string, ConnectedSpeechMark[]>
/** 点中的一组标记（一个词上的，或「本句连读」整句的）。 */
export type TranscriptMarkHit = { sentence: string; sentenceId: string; marks: ConnectedSpeechMark[]; word?: string }

/** 一句话讲清这种读法（点了以后那一行里显示）。 */
export const CONNECTED_SPEECH_NOTES: Record<ConnectedSpeechType, string> = {
  link: '前一个词的尾音和后一个词连着读',
  weak: '虚词读得又轻又短',
  flap: 't、d 夹在元音中间，轻轻一弹，像很快的 d',
  glottal: 't 被喉咙一顿代替，几乎听不见',
  elision: '有个音被吞掉了',
  h_drop: '词首的 h 几乎不发音',
  assim: '相邻的音互相影响，读法变了',
}


// 转折和否定：听力里改口、让步、否定最常埋陷阱（陷阱标签「否定转折」约 10%）。只收不会误标的词。
const CUE_WORDS = [
  'but', 'however', 'although', 'though', 'yet', 'instead', 'actually', 'otherwise', 'unfortunately', 'whereas', 'rather',
  'not', 'no', 'never', 'nothing', 'nobody', 'none', 'neither', 'nor', 'hardly', 'unless', 'without',
]
const CUE_PATTERN = new RegExp(String.raw`(?<![\p{L}'’])(?:${CUE_WORDS.join('|')})(?![\p{L}'’])|\p{L}+n[’']t(?![\p{L}])|\bcannot\b`, 'giu')

/** 句里有没有转折、否定词（录音稿 ⓘ 只列这段真出现的标记）。 */
export function hasCueWord(text: string): boolean {
  // 不碰共用的全局正则：test 会改它的 lastIndex，matchAll 又照着 lastIndex 起找。
  return new RegExp(CUE_PATTERN.source, 'iu').test(text)
}

/**
 * 录音稿 ⓘ「原文里的标记是什么？」的另外三条（BUB-468）。连读七类用上面的 CONNECTED_SPEECH_NOTES，
 * 两张表合起来是这一个 ⓘ 的全部说法。键值形式，以后整表翻译。
 * 答案和转折词现在都是粗体，只靠前面的 [题号] 区分，说明里如实写清（样式要不要改归精听线程，Owner 看图定）。
 */
export const TRANSCRIPT_MARK_NOTES = {
  answer: { label: '粗体，前面带 [3] 这样的题号', note: '第 3 题的答案就在这里' },
  clue: { label: '淡绿底，右上角带小题号', note: '帮你找到答案的线索' },
  cue: { label: '粗体，前面没有题号', labelAlone: '粗体', note: 'but、not、actually 这类转折或否定词，意思常在它后面变' },
} as const

/** 答案依据的一段（questionMarkRuns 的输出，和 paper-intelligence/QuestionMark 的 QuestionMarkSegment 同形）。 */
export type EvidenceRun = { text: string; answer: boolean; clue: boolean; before: string[]; after: string[] }

const WORD_PATTERN = /[\p{L}\p{N}]+(?:[’'][\p{L}]+)*/gu

export function cueRanges(text: string): [number, number][] {
  return [...text.matchAll(CUE_PATTERN)].map(match => [match.index, match.index + match[0].length])
}

function wordRanges(text: string): [number, number][] {
  return [...text.matchAll(WORD_PATTERN)].map(match => [match.index, match.index + match[0].length])
}

/** 连读画在两个词的接缝上：前词末字母 + 中间空白 + 后词首字母；弧画在空白上。 */
function linkJunction(text: string, mark: ConnectedSpeechMark) {
  const slice = text.slice(mark.from, mark.to)
  const gap = /\s+/u.exec(slice)
  if (!gap) return null
  const gapStart = mark.from + gap.index
  const gapEnd = gapStart + gap[0].length
  return { from: Math.max(mark.from, gapStart - 1), to: Math.min(mark.to, gapEnd + 1), gap: [gapStart, gapEnd] as const }
}

type Atom = {
  from: number
  to: number
  clue: boolean
  answer: boolean
  cue: boolean
  types: Set<ConnectedSpeechType>
  linkGap: boolean
  marks: number[]
  before?: string[]
  after?: string[]
}

/** 把一句切成不嵌套的小段。runs 是这句的答案依据（questionMarkRuns 的输出），文字拼起来必须等于原句，否则不画答案依据。 */
export function sentenceAtoms(text: string, { runs, connected = [], cues = false }: {
  runs?: EvidenceRun[]
  connected?: ConnectedSpeechMark[]
  cues?: boolean
}): Atom[] {
  const cuts = new Set([0, text.length])
  const evidence: { from: number; to: number; run: EvidenceRun }[] = []
  if (runs && runs.map(run => run.text).join('') === text) {
    let offset = 0
    for (const run of runs) {
      if (run.clue || run.answer || run.before.length || run.after.length) evidence.push({ from: offset, to: offset + run.text.length, run })
      offset += run.text.length
    }
  }
  const cueList = cues ? cueRanges(text) : []
  const drawn = connected.map(mark => {
    if (mark.from < 0 || mark.to > text.length || mark.to <= mark.from) return null
    if (mark.type === 'link' || mark.type === 'assim') {
      const junction = linkJunction(text, mark)
      return junction ? { from: junction.from, to: junction.to, gap: junction.gap } : null
    }
    return { from: mark.from, to: mark.to, gap: null }
  })
  for (const range of [...evidence, ...cueList.map(([from, to]) => ({ from, to })), ...drawn.filter(item => item !== null)]) {
    cuts.add(range.from)
    cuts.add(range.to)
  }
  for (const item of drawn) if (item?.gap) { cuts.add(item.gap[0]); cuts.add(item.gap[1]) }
  for (const [from, to] of wordRanges(text)) { cuts.add(from); cuts.add(to) }
  const points = [...cuts].filter(point => point >= 0 && point <= text.length).sort((a, b) => a - b)
  const atoms: Atom[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i]
    const to = points[i + 1]
    if (to <= from) continue
    const atom: Atom = { from, to, clue: false, answer: false, cue: false, types: new Set(), linkGap: false, marks: [] }
    for (const item of evidence) {
      if (item.from <= from && to <= item.to) {
        atom.clue ||= item.run.clue
        atom.answer ||= item.run.answer
        if (from === item.from && item.run.before.length) atom.before = item.run.before
        if (to === item.to && item.run.after.length) atom.after = item.run.after
      }
    }
    atom.cue = cueList.some(([start, end]) => start <= from && to <= end)
    drawn.forEach((item, index) => {
      if (!item || from < item.from || to > item.to) return
      const mark = connected[index]
      atom.marks.push(index)
      atom.types.add(mark.type)
      if (item.gap && from >= item.gap[0] && to <= item.gap[1]) atom.linkGap = true
    })
    atoms.push(atom)
  }
  return atoms
}

/** 点在第 offset 个字上：这个词（或这段空白）上的全部标记。 */
export function marksAtWord(text: string, connected: ConnectedSpeechMark[], offset: number) {
  const word = wordRanges(text).find(([from, to]) => from <= offset && offset < to)
  const [from, to] = word ?? [offset, offset + 1]
  const atoms = sentenceAtoms(text, { connected })
  const indexes = new Set(atoms.filter(atom => atom.from < to && from < atom.to).flatMap(atom => atom.marks))
  return { word: word ? text.slice(from, to) : undefined, marks: connected.filter((_, index) => indexes.has(index)) }
}

export function describeMarks(text: string, marks: ConnectedSpeechMark[]) {
  return marks.map(mark => `${CONNECTED_SPEECH_TYPES[mark.type]}：${text.slice(mark.from, mark.to)}`).join('；')
}

const LAYER_KEY = 'eqb-listening-cs-layer-v1'

/** 连读层开关，记在本机；默认开。 */
export function useConnectedSpeechLayer() {
  const [shown, setShown] = useState(() => {
    try { return window.localStorage.getItem(LAYER_KEY) !== '0' } catch { return true }
  })
  return [shown, (next: boolean) => {
    setShown(next)
    try { window.localStorage.setItem(LAYER_KEY, next ? '1' : '0') } catch { /* 只在本次有效。 */ }
  }] as const
}
