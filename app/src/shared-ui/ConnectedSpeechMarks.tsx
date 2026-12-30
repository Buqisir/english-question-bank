/**
 * 连读标记呈现（共享构件，Owner 2026-12-10 选样式 C「单色墨」；听力题本规划 C）。
 * 规则和数据在 connectedSpeechMarkRules.ts。用在听力题本「看原文听」，伴听连播、词典「听里怎么读」也用它，不各画一套。
 * - MarkedSentence：一句英文带上答案依据、转折否定词、连读弱读标记（平铺小段，‿ 弧是伪元素）。
 * - ConnectedSpeechLegend：图例一行 + 显隐开关。
 * - ConnectedSpeechExplanation：点了标记以后就地出的说明行（不浮起来）。
 * - TranscriptMarksInfo：录音稿标题旁的 ⓘ，讲这段里出现的每种标记是什么意思（图例行只是符号对照）。
 */
import './questionMarks.css'
import './connectedSpeechMarks.css'
import { Fragment, useId, type ReactNode } from 'react'
import { CONNECTED_SPEECH_TYPES } from '../../../shared/listening-connected-speech/format.mjs'
import { Search, X } from '../icons'
import { Button } from './Button'
import { PlaybackIcon } from '../icons/MotionIcons'
import { InfoButton } from './InfoButton'
import { CONNECTED_SPEECH_NOTES, TRANSCRIPT_MARK_NOTES, hasCueWord, sentenceAtoms, type ConnectedSpeechMark, type ConnectedSpeechMarks,
  type ConnectedSpeechType, type EvidenceRun, type TranscriptMarkHit } from './connectedSpeechMarkRules'

/** 一句英文，带上三种标记。每个小段一个 span，data-at 是它在句里的 UTF-16 起点（点按命中用）。 */
export function MarkedSentence({ text, runs, connected, cues, active }: {
  text: string
  runs?: EvidenceRun[]
  connected?: ConnectedSpeechMark[]
  cues?: boolean
  active?: TranscriptMarkHit | null
}): ReactNode {
  const atoms = sentenceAtoms(text, { runs, connected, cues })
  // 点中的范围按标记本身的起止（整词，和说明行列出的一致），不按画弧的那几个字母。
  const activeRanges = active && connected ? active.marks.filter(mark => connected.includes(mark)).map(mark => [mark.from, mark.to] as const) : []
  const isActive = (atom?: (typeof atoms)[number]) => Boolean(atom && activeRanges.some(([from, to]) => atom.from < to && from < atom.to))
  return atoms.map((atom, position) => {
    const on = isActive(atom)
    // 点中的那几处画一个连起来的细框：只有头一段画左边、末一段画右边，中间各段只画上下。
    const edge = on ? [!isActive(atoms[position - 1]) && 'start', !isActive(atoms[position + 1]) && 'end'].filter(Boolean).join(' ') || 'mid' : undefined
    const piece = text.slice(atom.from, atom.to)
    const types = [...atom.types].join(' ') || undefined
    const evidence = atom.clue || atom.answer
    const className = [
      evidence && 'pi-objective-mark', atom.answer && 'is-answer', atom.clue && 'is-clue', atom.cue && 'ts-cue', types && 'ts-cs',
    ].filter(Boolean).join(' ') || undefined
    return <Fragment key={atom.from}>
      {atom.before && <b className="pi-objective-mark-no">[{atom.before.join('、')}]</b>}
      <span className={className} data-at={atom.from} data-cs={types} data-cs-gap={atom.linkGap || undefined}
        data-cs-active={edge}>{piece}</span>
      {atom.after && <sup className="pi-objective-mark-clue-no">{atom.after.join(',')}</sup>}
    </Fragment>
  })
}

/** 图例一行：这段里出现了哪几种，每种画一个样子；右边是开关。 */
export function ConnectedSpeechLegend({ marks, shown, onShownChange }: {
  marks: ConnectedSpeechMarks
  shown: boolean
  onShownChange: (shown: boolean) => void
}) {
  const counts = new Map<ConnectedSpeechType, number>()
  for (const list of Object.values(marks)) for (const mark of list) counts.set(mark.type, (counts.get(mark.type) ?? 0) + 1)
  if (!counts.size) return null
  const order = Object.keys(CONNECTED_SPEECH_TYPES) as ConnectedSpeechType[]
  return <div className="ts-legend">
    {shown && <span className="ts-legend-items" aria-hidden="true">
      {order.filter(type => counts.has(type)).map(type => <span key={type} className="ts-legend-item">
        <span className="ts-cs" data-cs={type} data-cs-gap={type === 'link' || type === 'assim' || undefined} lang="en">{type === 'link' || type === 'assim' ? ' ' : 'ab'}</span>
        {CONNECTED_SPEECH_TYPES[type]}
      </span>)}
    </span>}
    <button type="button" className="listening-quiet-control ts-legend-toggle" aria-pressed={shown} onClick={() => onShownChange(!shown)}>
      {shown ? '隐藏连读标记' : '显示连读标记'}
    </button>
  </div>
}

/** 点了标记以后，原文上方那一行：读法、录音里听到的音、再听一遍。就地占位，不浮起来（不盖住底部面板的把手）。 */
export function ConnectedSpeechExplanation({ hit, onPlay, onClose, onLookup }: {
  hit: TranscriptMarkHit
  onPlay: (mark: ConnectedSpeechMark) => void
  onClose: () => void
  /** 点在一个词上时给「查这个词」（点词查词）；一次点按只出说明，查词要再点这个键。 */
  onLookup?: (word: string) => void
}) {
  const id = useId()
  return <div className="ts-explain" role="status" aria-labelledby={id}>
    <span id={id} className="visually-hidden">{hit.word ? `${hit.word} 上的标记` : '本句连读'}</span>
    <ul>
      {hit.marks.map((mark, index) => <li key={index}>
        <button type="button" className="ts-explain-play" onClick={() => onPlay(mark)} disabled={!mark.at}
          aria-label={`听「${hit.sentence.slice(mark.from, mark.to)}」这一处`}>
          <PlaybackIcon playing={false} size={14} variant="fill" />
        </button>
        <span className="ts-explain-text">
          <b>{CONNECTED_SPEECH_TYPES[mark.type]}</b>
          <span lang="en" className="ts-explain-words">{hit.sentence.slice(mark.from, mark.to)}</span>
          {mark.heard && <span className="ts-explain-heard" lang="en-fonipa">/{mark.heard}/</span>}
          <span className="ts-explain-note">{CONNECTED_SPEECH_NOTES[mark.type]}</span>
        </span>
      </li>)}
    </ul>
    <div className="ts-explain-actions">
      {hit.word && onLookup && <Button size="sm" tone="subtle" className="ts-explain-lookup" icon={<Search size={14} aria-hidden="true" />}
        onClick={() => onLookup(hit.word!)}>查这个词</Button>}
      <button type="button" className="listening-quiet-control ts-explain-close" aria-label="收起说明" onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  </div>
}

/**
 * 录音稿标题旁的 ⓘ「原文里的标记是什么？」（BUB-468，DESIGN.md §5 Hints H4）。只列这段真出现的标记；
 * 一种都没有时不出。说法取自 TRANSCRIPT_MARK_NOTES 和 CONNECTED_SPEECH_NOTES 两张表。
 */
export function TranscriptMarksInfo({ sentences, runs, connected, cues }: {
  sentences: string[]
  runs?: EvidenceRun[][]
  /** 显示着的连读标注（层关着时不给）。 */
  connected?: ConnectedSpeechMarks
  cues?: boolean
}) {
  const evidence = (runs?.flat() ?? []).some(run => run.clue || run.answer)
  const cue = Boolean(cues) && sentences.some(hasCueWord)
  const types = new Set<ConnectedSpeechType>()
  for (const list of Object.values(connected ?? {})) for (const mark of list) types.add(mark.type)
  const order = (Object.keys(CONNECTED_SPEECH_TYPES) as ConnectedSpeechType[]).filter(type => types.has(type))
  if (!evidence && !cue && !order.length) return null
  return <InfoButton question="原文里的标记是什么？" topic="原文标记" className="ts-marks-info">
    {evidence && <p><b>{TRANSCRIPT_MARK_NOTES.evidence.label}</b>：{TRANSCRIPT_MARK_NOTES.evidence.note}。</p>}
    {cue && <p><b>{TRANSCRIPT_MARK_NOTES.cue.label}</b>：{TRANSCRIPT_MARK_NOTES.cue.note}。</p>}
    {order.map(type => <p key={type}><b>{CONNECTED_SPEECH_TYPES[type]}</b>：{CONNECTED_SPEECH_NOTES[type]}。</p>)}
    {order.length > 0 && <p>点带标记的词，能单独听这一处。</p>}
  </InfoButton>
}
