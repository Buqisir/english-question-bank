// 词典第二档在词条页的三节：听录音里怎么读、真题里常和它一起出现、完形常同组选项。
// 每节自己取数（接口见 server/paper-dictionary/otterInsightRoutes.mjs），没数据、索引没启用或出错时整节不显示，
// 不打扰词条页其余部分。只用共享组件（Button、ButtonLink、PronunciationButton、SourceLine）。
// 原句 + 出处一律走共享出处行 SourceLine（整句摆法），不在这里另写一套。
import { useEffect, useState, useSyncExternalStore } from 'react'
import { CONNECTED_SPEECH_TYPES } from '../../../../shared/listening-connected-speech/format.mjs'
import { Button, ButtonLink } from '../../shared-ui/Button'
import { PronunciationButton } from '../../shared-ui/PronunciationButton'
import { SourceLine, SourceLineList } from '../../shared-ui/SourceLine'
import {
  fetchEntryCoOptions, fetchEntryCollocations, fetchEntryHeard,
  type OtterCoOption, type OtterCollocation, type OtterHeardItem,
} from '../../services/paperDictionary'
import { getDictionaryAudioSnapshot, playDictionaryClip, prepareDictionaryClip, subscribeDictionaryAudio } from '../paper-browse/selection/dictionaryAudio'
import { errorText } from '../shared/errorCopy.ts'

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
const typeName = (type: string) => (CONNECTED_SPEECH_TYPES as Record<string, string>)[type] ?? type

// 听力原文的偏移是 UTF-16，出处行要 code point。
const codePoints = (text: string, offset: number) => [...text.slice(0, offset)].length

function HeardRow({ item }: { item: OtterHeardItem }) {
  const key = `clip:${item.paperId}:${item.sentenceId}`
  const audio = useSyncExternalStore(subscribeDictionaryAudio, getDictionaryAudioSnapshot)
  const [error, setError] = useState<string | null>(null)
  // 连读等标记单起一行放在出处行下面：出处列一行放不下好几个标签，手机上会把卷名挤没。
  // 原句里不画局部标记（共享出处行不支持），每条写出原词再跟读音，学生对得上是哪几个词（规划线程 12-11）。
  // 用纯文字不用 Chip：Chip 一行截断（Owner 2026-11-14），这里长了要换行。
  return <div className="otter-heard-item">
    <SourceLineList>
      <SourceLine layout="sentence" text={item.text}
        span={[codePoints(item.text, item.target[0]), codePoints(item.text, item.target[1])]}
        label={item.label} href={sourceHref(item.paperId, item.groupId)}
        tag={item.audioUrl ? <PronunciationButton label="原声" ipa={null} playback={{
          label: '听录音里的这一句',
          state: audio.key === key ? audio.state : 'idle',
          prepare: () => prepareDictionaryClip(item.audioUrl!, item.start, item.end),
          play: () => {
            setError(null)
            playDictionaryClip(item.audioUrl!, item.start, item.end, key).catch((reason: unknown) =>
              setError(errorText(reason)))
          },
        }} /> : null} />
    </SourceLineList>
    {(item.marks.length > 0 || (error && audio.key === key)) && <div className="otter-heard-marks">
      {item.marks.map(mark => <span key={`${mark.from}-${mark.type}`} className="otter-heard-mark">
        {typeName(mark.type)} <span lang="en" className="otter-heard-words">{item.text.slice(mark.from, mark.to)}</span>
        {mark.heard ? <> <span lang="en-fonipa">/{mark.heard}/</span></> : null}
      </span>)}
      {error && audio.key === key && <span role="status">{error}</span>}
    </div>}
  </div>
}

export function EntryHeard({ entryId }: { entryId: string }) {
  const data = useInsight(entryId, fetchEntryHeard)
  if (!data?.items.length) return null
  return <section aria-label="听录音里怎么读" className="otter-senses">
    <h3>听录音里怎么读</h3>
    {data.items.map(item => <HeardRow key={`${item.paperId}:${item.sentenceId}`} item={item} />)}
  </section>
}

// 搭配一律显示真题里的原样形式（take a look），点开看一句原句。
function CollocationList({ title, items }: { title: string; items: OtterCollocation[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const current = items.find(item => item.entryId === open)
  const example = current?.examples.find(item => item.text)
  if (!items.length) return null
  return <div className="otter-colloc-col">
    <p className="otter-colloc-label">{title}</p>
    <div className="otter-actions">
      {items.map(item => <Button key={item.entryId} size="sm" aria-expanded={open === item.entryId} lang="en"
        onClick={() => setOpen(open === item.entryId ? null : item.entryId)}>
        {item.form}<span className="otter-colloc-count">{item.articles} 篇</span>
      </Button>)}
    </div>
    {example && <SourceLineList label={`${current!.form} 的原句`}>
      <SourceLine layout="sentence" text={example.text!} span={example.highlights[0] ?? null} ranges={example.highlights}
        label={example.label} href={sourceHref(example.paperId, example.groupId)} />
    </SourceLineList>}
  </div>
}

function EntryCollocations({ entryId }: { entryId: string }) {
  const data = useInsight(entryId, fetchEntryCollocations)
  if (!data || (!data.before.length && !data.after.length)) return null
  return <section aria-label="常和它一起出现" className="otter-senses">
    <h3>常和它一起出现</h3>
    <div className="otter-colloc">
      <CollocationList title="前面" items={data.before} />
      <CollocationList title="后面" items={data.after} />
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

/** 短的词表（搭配、完形同组）：宽屏放右栏，窄时排在下面。 */
export function WordPartners({ entryId }: { entryId: string }) {
  return <>
    <EntryCollocations entryId={entryId} />
    <EntryCoOptions entryId={entryId} />
  </>
}
