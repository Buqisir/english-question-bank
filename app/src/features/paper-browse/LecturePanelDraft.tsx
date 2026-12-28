// 样稿（BUB-739）：讲评栏头、空状态、跟随卡片上的开关。不进 main，正式版另写。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { NoteCard, X } from '../../icons'
import { EqbIcon } from '../../icons/EqbIcon'
import { Button } from '../../shared-ui/Button.tsx'
import { SegmentedField } from '../../shared-ui/OptionField.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { MarkIcon } from './LongSentenceMarkDraft'
import { OtterKeyDraft } from './OtterKeyDraft'
import './lecturePanelDraft.css'

const variant = new URLSearchParams(window.location.search).get('lec') ?? 'a'

// 词汇显色：数是真的（词汇报告），超纲、3100 的颜色是真开关；长难句还没做，先占位。
// 图标用图标库里的色盘（Owner 12-28 8:33 AM PT）；开着时反白：盘身涂实，三颗颜料挖空。
const PALETTE_BODY = 'M10.628 4.262 C15.038 2.371 20.288 3.947 21.338 7.517 C22.388 10.877 20.078 14.027 16.613 14.027 C15.038 14.027 14.46 15.024 14.828 16.337 C15.342 18.174 13.778 20.642 11.573 20.537 C6.218 20.326 2.018 16.757 2.438 12.032 C2.753 8.776 6.008 6.152 10.628 4.262 Z'
// 三颗颜料 1.05 → 1.7（Owner 12-28 8:45 AM PT：没选中时点太小）：16px 上点是线的 1.5 倍，和 Lucide、Phosphor、Remix 一样；两种状态外形、点都不变。
function ColourIcon({ on }: { on: boolean }) {
  return <EqbIcon size={16} aria-hidden="true"><path d={PALETTE_BODY} fill={on ? 'currentColor' : 'none'} />
    <g fill={on ? 'var(--eqb-color-paper, #fff)' : 'currentColor'} stroke="none"><circle cx="6.953" cy="12.242" r="1.7" /><circle cx="10.838" cy="9.091" r="1.7" /><circle cx="16.088" cy="8.567" r="1.7" /></g></EqbIcon>
}
// 「记错题」：和「标记答对」那张卷同一张纸，勾换成叉。正式做时进图标库（paper-x）。
export const MistakeIcon = () => <EqbIcon size={16} aria-hidden="true"><path d="M7.383 3.009 H16.617 Q19.776 3.009 19.776 6.168 V14.819 C19.776 18.415 16.957 20.991 13.458 20.991 H7.383 Q4.224 20.991 4.224 17.832 V6.168 Q4.224 3.009 7.383 3.009 Z" /><path d="M19.776 14.819 H16.52 Q13.458 14.819 13.458 17.881 V20.991" /><path d="M9.6 6.8 L13.6 10.8 M13.6 6.8 L9.6 10.8" /></EqbIcon>
type Kind = 'off' | 'sense'
// 一次只看一类（Owner 12-28 8:19 AM PT）：打开先看超纲（只在 3100 的跟着标黄），点「生义」就换成生义。换篇、关了再开都记着。
let litKind: Kind = 'off'
let cardsOn = true
export function MarkRowsDraft({ counts, vocabOn, onVocab, cards }: { counts: { off: number; late: number; sense: number; share?: number; max?: number } | null; vocabOn: boolean; onVocab: () => void; cards: number }) {
  const [card, setCard] = useState(cardsOn)
  useEffect(() => { cardsOn = card; document.documentElement.dataset.cards = card ? 'on' : 'off' }, [card])
  const [kind, setKind] = useState(litKind)
  useEffect(() => { document.documentElement.dataset.vc = vocabOn ? kind : '' }, [vocabOn, kind])
  // 展开的衔接（Owner 12-28 8:34 AM PT）：按 DESIGN.md §5 Motion，走 90px，过了 64px 的分界，和卷行展开同一档：展开 550、收起 385，内容「出现·面板」淡入；键盘触发直接到。
  // 卡片按没展开时的高度居中（--dock-base），展开只往下长：被点的键和它上面的一动不动。
  const foldRef = useRef<HTMLDivElement>(null)
  const [instant, setInstant] = useState(false)
  const lit = Boolean(counts) && vocabOn
  // 整卷上色要占住一帧（云端约 90ms），动效等它画完再起步，不然一露面就已经走了三分之一。
  const [shown, setShown] = useState(lit)
  useLayoutEffect(() => {
    if (instant) { setShown(lit); return undefined }
    let id = requestAnimationFrame(() => { id = requestAnimationFrame(() => setShown(lit)) })
    return () => cancelAnimationFrame(id)
  }, [lit, instant])
  useLayoutEffect(() => {
    const fold = foldRef.current, dock = fold?.closest<HTMLElement>('.paper-browse-group-dock')
    if (fold && dock) dock.style.setProperty('--dock-base', `${Math.round((dock.getBoundingClientRect().height - fold.getBoundingClientRect().height) / 2)}px`)
  })
  return <>
    {counts && <Button tone="quiet" size="md" className="pb-dock-row pb-dock-mark" selected={vocabOn} aria-pressed={vocabOn} aria-expanded={vocabOn} aria-controls="pb-dock-fold" onClick={event => { setInstant(event.detail === 0); onVocab() }}
      icon={<ColourIcon on={vocabOn} />}>词汇显色</Button>}
    <div ref={foldRef} id="pb-dock-fold" className="pb-dock-fold pb-dock-mark" data-open={shown || undefined} data-instant={instant || undefined} inert={!shown}><div>{counts && <div className="pb-dock-legend">
      <SegmentedField label="看哪一类词" hideLabel size="sm" options={[{ value: 'off', label: '超纲' }, { value: 'sense', label: '生义' }]} value={kind} onChange={next => setKind(litKind = next as Kind)} />
      {kind === 'off'
        ? <p key="off"><span data-kind="off"><i aria-hidden="true" />超纲 {counts.off}</span><span data-kind="late"><i aria-hidden="true" />3100 {counts.late}</span>
          {counts.max !== undefined && <small data-over={counts.share! > counts.max || undefined}>占 <b>{counts.share}%</b>，真题最多 {counts.max}%</small>}</p>
        : <p key="sense"><span data-kind="sense"><i aria-hidden="true" />熟词生义 {counts.sense}</span><small>点词看这里的意思</small></p>}
    </div>}</div></div>
    <Button tone="quiet" size="md" className="pb-dock-row pb-dock-mark" disabled title="还没做，先占个位置" icon={<MarkIcon on={false} />}>长难句</Button>
    {cards > 0 && <Button tone="quiet" size="md" className="pb-dock-row pb-dock-mark" selected={card} aria-pressed={card} onClick={() => setCard(!card)}
      icon={<NoteCard size={16} variant={card ? 'fill' : 'line'} aria-hidden="true" />}>小卡<span className="n">{cards}</span></Button>}
  </>
}

export function LecturePanelHeadDraft({ title, onClose }: { title: string | null; onClose: () => void }) {
  return <div className="pb-lecture-head" data-paper-ui="">
    <h3>{title ?? '讲评'}</h3>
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
