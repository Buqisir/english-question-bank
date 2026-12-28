// 样稿（BUB-739）：讲评栏头、空状态、跟随卡片上的开关。不进 main，正式版另写。
import { useEffect, useState } from 'react'
import { NoteCard, X } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { SegmentedField } from '../../shared-ui/OptionField.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { MarkIcon } from './LongSentenceMarkDraft'
import { OtterKeyDraft } from './OtterKeyDraft'
import './lecturePanelDraft.css'

const variant = new URLSearchParams(window.location.search).get('lec') ?? 'a'
// 「小卡」「长难句」由另一条线做，这里只排位置，数字是示意。
function useMarks() { const [card, setCard] = useState(true), [long, setLong] = useState(false); return { card, setCard, long, setLong } }

// 词汇显色：数是真的（词汇报告），超纲、3100 的颜色是真开关；熟词生义的颜色截图时另画。下面四格既是图例，也是开关。
const COLOUR_ICON = <><path d="M3.6 4.4H20.4M3.6 12H6.2M3.6 19.6H14" /></>
function ColourIcon({ on }: { on: boolean }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {COLOUR_ICON}<rect x="10.2" y="8.5" width="10.2" height="7" rx="2" fill={on ? 'currentColor' : 'none'} /></svg>
}
type Kind = 'off' | 'sense'
// 一次只看一类（Owner 12-28 8:19 AM PT）：打开先看超纲（只在 3100 的跟着标黄），点「生义」就换成生义。换篇、关了再开都记着。
let litKind: Kind = 'off'
export function MarkRowsDraft({ counts, vocabOn, onVocab }: { counts: { off: number; late: number; sense: number; share?: number; max?: number } | null; vocabOn: boolean; onVocab: () => void }) {
  const { card, setCard, long, setLong } = useMarks()
  const [kind, setKind] = useState(litKind)
  useEffect(() => { document.documentElement.dataset.vc = vocabOn ? kind : '' }, [vocabOn, kind])
  return <>
    {counts && <Button tone="quiet" size="md" className="pb-dock-row pb-dock-mark" selected={vocabOn} aria-pressed={vocabOn} onClick={onVocab}
      icon={<ColourIcon on={vocabOn} />}>词汇显色</Button>}
    {counts && vocabOn && <div className="pb-dock-legend pb-dock-mark">
      <SegmentedField label="看哪一类词" hideLabel size="sm" options={[{ value: 'off', label: '超纲' }, { value: 'sense', label: '生义' }]} value={kind} onChange={next => setKind(litKind = next as Kind)} />
      {kind === 'off'
        ? <p><span data-kind="off"><i aria-hidden="true" />超纲 {counts.off}</span><span data-kind="late"><i aria-hidden="true" />3100 {counts.late}</span>
          {counts.max !== undefined && <small data-over={counts.share! > counts.max || undefined}>占 <b>{counts.share}%</b>，真题最多 {counts.max}%</small>}</p>
        : <p><span data-kind="sense"><i aria-hidden="true" />熟词生义 {counts.sense}</span><small>点词看这里的意思</small></p>}
    </div>}
    <Button tone="quiet" size="md" className="pb-dock-row pb-dock-mark" selected={long} aria-pressed={long} onClick={() => setLong(!long)}
      icon={<MarkIcon on={long} />}>长难句<span className="n">4</span></Button>
    <Button tone="quiet" size="md" className="pb-dock-row pb-dock-mark" selected={card} aria-pressed={card} onClick={() => setCard(!card)}
      icon={<NoteCard size={16} variant={card ? 'fill' : 'line'} aria-hidden="true" />}>小卡<span className="n">5</span></Button>
  </>
}

export function LecturePanelHeadDraft({ title, onClose }: { title: string | null; onClose: () => void }) {
  const { card, setCard, long, setLong } = useMarks()
  return <div className="pb-lecture-head" data-paper-ui="">
    <h3>{title ?? '讲评'}</h3>
    {title && <span className="pb-lecture-head-marks">
      <Button tone="quiet" size="sm" selected={card} aria-pressed={card} aria-label="小卡，5 处" title="小卡" onClick={() => setCard(!card)} icon={<NoteCard size={16} variant={card ? 'fill' : 'line'} aria-hidden="true" />}>5</Button>
      <Button tone="quiet" size="sm" selected={long} aria-pressed={long} aria-label="长难句，4 处" title="长难句" onClick={() => setLong(!long)} icon={<MarkIcon on={long} />}>4</Button>
    </span>}
    <Button tone="quiet" size="sm" className="pb-lecture-close" label="关闭讲评" title="关闭讲评" onClick={onClose} icon={<X size={16} aria-hidden="true" />} />
  </div>
}

export function LectureWholeEmptyDraft() {
  return <EmptyState className="pb-lecture-empty pb-lecture-empty--whole" scene="lecture">这一篇的讲评还没做好，答案在上面的题号旁边。</EmptyState>
}

type Group = { groupId: string; title: string }
export function LectureEmptyDraft({ groups, asset, current, answerHidden, onGroup, onQuestion }: {
  groups: Group[]; current: Group | null
  asset: { content: { groups: Record<string, { questionIds: string[] }>; questions: Record<string, { questionNo: number | string }> } }
  answerHidden: (questionId: string) => boolean
  onGroup: (groupId: string) => void; onQuestion: (groupId: string, questionId: string) => void
}) {
  void answerHidden
  const action = current ? { label: `看${/^[A-Za-z]/.test(current.title) ? ' ' : ''}${current.title}${/[A-Za-z]$/.test(current.title) ? ' ' : ''}的讲评`, tone: 'strong' as const, onClick: () => onGroup(current.groupId) } : undefined
  if (current && (variant === 'point' || variant === 'hold' || variant === 'peek')) return <OtterKeyDraft kind={variant} title={current.title}
    onOpen={() => onGroup(current.groupId)} numberOf={id => Number(asset.content.questions[id]?.questionNo) || null} />
  if (variant !== 'b') return <EmptyState className="pb-lecture-empty" scene="lecture" action={action}>点卷面上的一道题，就在这里讲。</EmptyState>
  return <div className="pb-lecture-board">
    <EmptyState scene="lecture">点卷面上的一道题，或者从这里挑题号。</EmptyState>
    {groups.map(({ groupId, title }) => <div className="pb-lecture-board-row" key={groupId}>
      <span>{title}</span>
      <div>{[...(asset.content.groups[groupId]?.questionIds ?? [])].map(id => ({ id, no: Number(asset.content.questions[id]?.questionNo) })).filter(q => q.no).sort((x, y) => x.no - y.no)
        .map(({ id, no }) => <Button key={id} tone="quiet" size="sm" onClick={() => onQuestion(groupId, id)}>{String(no)}</Button>)}</div>
    </div>)}
  </div>
}
