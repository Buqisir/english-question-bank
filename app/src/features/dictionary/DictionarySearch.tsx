import { startTransition, useEffect, useRef, useState, type ReactNode } from 'react'
import { fetchWordBreakdown, searchOtterEntry } from '../../services/paperDictionary'
import { Notice } from '../../shared-ui/Notice'
import { SearchField } from '../../shared-ui/SearchField'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { errorText } from '../shared/errorCopy'
import { EntryBoardSkeleton } from './EntrySkeleton'

type Found = NonNullable<Awaited<ReturnType<typeof searchOtterEntry>>> & { surface?: string }

/**
 * 查词框。在等时不在框下面插一行「正在查词」（BUB-820：那行字把下面顶下去 40px，查到又收回来）：
 * 下面还没有词条时，idle 那块换成词条的灰块；已经开着一个词条时它留在原处，只有提交键在等。
 * 读屏照样听到「正在查词」。
 */
export function DictionarySearch({ onFound, idle }: {
  /** startedAt：这次查词从哪一刻等起（performance.now()），词条页的灰块接着它数。 */
  onFound: (result: Found, startedAt: number) => void
  /** 还没查时框下面的东西；下面已经是词条时不给。 */
  idle?: ReactNode
}) {
  const [query, setQuery] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const phase = useDelayedBusy(busy)
  // 灰块出了就留满 500ms：查不到、出错时那句话等它撤了再出，不闪一下也不同屏。
  const covering = Boolean(idle) && phase === 'waiting'
  const input = useRef<HTMLInputElement>(null)
  const request = useRef<AbortController>(null)
  useEffect(() => () => request.current?.abort(), [])

  function change(value: string) {
    request.current?.abort()
    setQuery(value)
    setMessage('')
    setBusy(false)
  }

  async function search() {
    const text = query.trim()
    if (!text || busy) return
    const controller = new AbortController()
    request.current = controller
    const startedAt = performance.now()
    setBusy(true)
    setMessage('')
    try {
      const result = await searchOtterEntry(text, controller.signal)
      if (controller.signal.aborted) return
      // 没有词条的派生词：有拆词卡就去词条页看拆词卡（BUB-518）。
      const breakdown = result ? null : await fetchWordBreakdown(text, controller.signal).catch(() => null)
      if (controller.signal.aborted) return
      if (result) onFound({ ...result, surface: text }, startedAt)
      else if (breakdown) onFound({ entryId: breakdown.word, alternatives: [] }, startedAt)
      // 词典只收英文词条（BUB-332）：输入里有汉字时说清楚，不只说「没有找到」。
      else setMessage(/[\u3400-\u9fff]/u.test(text) ? '没有找到。目前只支持查英文单词' : '没有找到这个单词或短语')
    } catch (error) {
      if (!controller.signal.aborted) setMessage(errorText(error))
    } finally {
      // 换到词条页走过渡更新（App navigate）：「不在等了」跟它同一拍落，灰块和词条页之间不露一帧原来的首页。
      if (request.current === controller && !controller.signal.aborted) startTransition(() => setBusy(false))
    }
  }

  return <>
    <SearchField tier="compact" label="查单词或短语" placeholder="输入单词或短语"
      submitLabel="查词" submitDisabled={!query.trim() || busy} submitBusy={busy}
      inputRef={input} value={query} onValueChange={change} maxLength={128} spellCheck={false}
      onClear={() => { change(''); input.current?.focus() }}
      onSubmit={event => { event.preventDefault(); void search() }} />
    {message && !covering && <Notice kind="info">{message}</Notice>}
    {covering ? <EntryBoardSkeleton label="正在查词" /> : <>
      {busy && <span className="visually-hidden" role="status">正在查词</span>}
      {idle}
    </>}
  </>
}
