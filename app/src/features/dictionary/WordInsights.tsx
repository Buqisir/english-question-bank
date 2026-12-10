// 词典第二档在词条页的三节：听真题里怎么读、真题里常和它一起出现、完形常同组选项。
// 每节自己取数（接口见 server/paper-dictionary/otterInsightRoutes.mjs），没数据、索引没启用或出错时整节不显示，
// 不打扰词条页其余部分。只用共享组件（Button、ButtonLink、Chip、PronunciationButton）。
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { CONNECTED_SPEECH_TYPES } from '../../../../shared/listening-connected-speech/format.mjs'
import { Button, ButtonLink } from '../../shared-ui/Button'
import { Chip } from '../../shared-ui/Chip'
import { PronunciationButton } from '../../shared-ui/PronunciationButton'
import {
  fetchEntryCoOptions, fetchEntryCollocations, fetchEntryHeard,
  type OtterCoOption, type OtterCollocation, type OtterHeardItem,
} from '../../services/paperDictionary'
import { getDictionaryAudioSnapshot, playDictionaryClip, subscribeDictionaryAudio } from '../paper-browse/selection/dictionaryAudio'

function useInsight<T>(entryId: string, load: (entryId: string, signal: AbortSignal) => Promise<T | null>) {
  const [state, setState] = useState<{ entryId: string; data: T | null } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    load(entryId, controller.signal).then(data => setState({ entryId, data }), () => {
      if (!controller.signal.aborted) setState({ entryId, data: null })
    })
    return () => controller.abort()
  }, [entryId, load])
  return state?.entryId === entryId ? state.data : null
}

const sourceHref = (paperId: string, groupId: string, questionId?: string) => {
  const params = new URLSearchParams({ view: 'paper-browse', paperId, focusGroupId: groupId })
  if (questionId) params.set('questionId', questionId)
  return `?${params}`
}
const entryHref = (entryId: string) => `?${new URLSearchParams({ view: 'word', w: entryId })}`
const ACCENT: Record<string, string> = { us: '美音', uk: '英音' }
const typeName = (type: string) => (CONNECTED_SPEECH_TYPES as Record<string, string>)[type] ?? type

// 一句听力原文：目标词加粗，连读等标记处加波浪下划线。偏移都是 UTF-16。
function HeardText({ item }: { item: OtterHeardItem }) {
  const { text, target, marks } = item
  const cuts = [...new Set([0, text.length, ...target, ...marks.flatMap(mark => [mark.from, mark.to])])]
    .filter(cut => cut >= 0 && cut <= text.length).sort((a, b) => a - b)
  return <p lang="en" className="otter-heard-text">{cuts.slice(0, -1).map((from, index) => {
    const to = cuts[index + 1]
    const mark = marks.find(m => m.from <= from && to <= m.to)
    const piece = text.slice(from, to)
    const body = target[0] <= from && to <= target[1] ? <strong>{piece}</strong> : piece
    return mark ? <span key={from} className="otter-heard-mark">{body}</span> : <span key={from}>{body}</span>
  })}</p>
}

function HeardRow({ item }: { item: OtterHeardItem }) {
  const key = `clip:${item.paperId}:${item.sentenceId}`
  const audio = useSyncExternalStore(subscribeDictionaryAudio, getDictionaryAudioSnapshot)
  const [error, setError] = useState<string | null>(null)
  const accent = item.accent ? ACCENT[item.accent] : undefined
  return <li>
    <HeardText item={item} />
    <div className="otter-heard-meta">
      {item.audioUrl && <PronunciationButton label={accent ?? '原声'} ipa={null} playback={{
        label: `播放这一句${accent ? `（${accent}）` : ''}`,
        state: audio.key === key ? audio.state : 'idle',
        play: () => {
          setError(null)
          playDictionaryClip(item.audioUrl!, item.start, item.end, key).catch((reason: unknown) =>
            setError(reason instanceof Error ? reason.message : '暂时无法播放'))
        },
      }} />}
      {item.marks.map(mark => <Chip key={`${mark.from}-${mark.type}`}>
        {typeName(mark.type)}{mark.heard ? <span lang="en"> /{mark.heard}/</span> : null}
      </Chip>)}
      {error && <span role="status">{error}</span>}
      <ButtonLink size="sm" href={sourceHref(item.paperId, item.groupId)} className="otter-source">
        {item.shortTitle ?? item.paperId} · 听力
      </ButtonLink>
    </div>
  </li>
}

function EntryHeard({ entryId }: { entryId: string }) {
  const data = useInsight(entryId, fetchEntryHeard)
  if (!data?.items.length) return null
  return <section aria-label="听真题里怎么读" className="otter-senses">
    <h3>听真题里怎么读</h3>
    <ul className="otter-heard">{data.items.map(item => <HeardRow key={`${item.paperId}:${item.sentenceId}`} item={item} />)}</ul>
  </section>
}

function highlighted(text: string, ranges: [number, number][]) {
  const points = [...text]
  const out: ReactNode[] = []
  let at = 0
  for (const [start, end] of ranges) {
    if (start < at || end > points.length) continue
    out.push(points.slice(at, start).join(''), <strong key={start}>{points.slice(start, end).join('')}</strong>)
    at = end
  }
  out.push(points.slice(at).join(''))
  return out
}

function CollocationList({ title, items, headword, side }: {
  title: string; items: OtterCollocation[]; headword: string; side: 'before' | 'after'
}) {
  const [open, setOpen] = useState<string | null>(null)
  const current = items.find(item => item.entryId === open)
  const example = current?.examples.find(item => item.text)
  if (!items.length) return null
  return <div className="otter-colloc-col">
    <p className="otter-colloc-label">{title}</p>
    <div className="otter-actions">
      {items.map(item => {
        const word = item.headword ?? item.entryId.slice(2)
        return <Button key={item.entryId} size="sm" aria-expanded={open === item.entryId} lang="en"
          onClick={() => setOpen(open === item.entryId ? null : item.entryId)}>
          {side === 'before' ? `${word} ${headword}` : `${headword} ${word}`}
          <span className="otter-colloc-count">{item.articles} 篇</span>
        </Button>
      })}
    </div>
    {example && <div className="otter-colloc-example">
      <p lang="en">{highlighted(example.text!, example.highlights)}</p>
      <ButtonLink size="sm" href={sourceHref(example.paperId, example.groupId)} className="otter-source">
        {example.shortTitle ?? example.paperId}
      </ButtonLink>
    </div>}
  </div>
}

function EntryCollocations({ entryId, headword }: { entryId: string; headword: string }) {
  const data = useInsight(entryId, fetchEntryCollocations)
  if (!data || (!data.before.length && !data.after.length)) return null
  return <section aria-label="真题里常和它一起出现" className="otter-senses">
    <h3>真题里常和它一起出现</h3>
    <div className="otter-colloc">
      <CollocationList title="前面常见" items={data.before} headword={headword} side="before" />
      <CollocationList title="后面常见" items={data.after} headword={headword} side="after" />
    </div>
  </section>
}

function EntryCoOptions({ entryId }: { entryId: string }) {
  const data = useInsight(entryId, fetchEntryCoOptions)
  if (!data?.items.length) return null
  return <section aria-label="完形常同组选项" className="otter-senses">
    <h3>完形常同组选项</h3>
    <div className="otter-actions">
      {data.items.map((item: OtterCoOption) => <ButtonLink key={item.entryId} size="sm" lang="en" href={entryHref(item.entryId)}>
        {item.headword ?? item.entryId.slice(2)}<span className="otter-colloc-count">{item.times} 题</span>
      </ButtonLink>)}
    </div>
  </section>
}

export function WordInsights({ entryId, headword }: { entryId: string; headword: string }) {
  return <>
    <EntryHeard entryId={entryId} />
    <EntryCollocations entryId={entryId} headword={headword} />
    <EntryCoOptions entryId={entryId} />
  </>
}
