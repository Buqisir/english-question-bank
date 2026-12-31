import { useEffect, useRef, useState } from 'react'
import { fetchWordBreakdown, searchOtterEntry } from '../../services/paperDictionary'
import { Notice } from '../../shared-ui/Notice'
import { SearchField } from '../../shared-ui/SearchField'
import { errorText } from '../shared/errorCopy'

type Found = NonNullable<Awaited<ReturnType<typeof searchOtterEntry>>> & { surface?: string }

export function DictionarySearch({ onFound }: { onFound: (result: Found) => void }) {
  const [query, setQuery] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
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
    setBusy(true)
    setMessage('')
    try {
      const result = await searchOtterEntry(text, controller.signal)
      if (controller.signal.aborted) return
      // 没有词条的派生词：有拆词卡就去词条页看拆词卡（BUB-518）。
      const breakdown = result ? null : await fetchWordBreakdown(text, controller.signal).catch(() => null)
      if (controller.signal.aborted) return
      if (result) onFound({ ...result, surface: text })
      else if (breakdown) onFound({ entryId: breakdown.word, alternatives: [] })
      // 词典只收英文词条（BUB-332）：输入里有汉字时说清楚，不只说「没有找到」。
      else setMessage(/[\u3400-\u9fff]/u.test(text) ? '没有找到。目前只支持查英文单词' : '没有找到这个单词或短语')
    } catch (error) {
      if (!controller.signal.aborted) setMessage(errorText(error))
    } finally {
      if (request.current === controller && !controller.signal.aborted) setBusy(false)
    }
  }

  return <>
    <SearchField tier="compact" label="查单词或短语" placeholder="输入单词或短语"
      submitLabel="查词" submitDisabled={!query.trim() || busy} submitBusy={busy}
      inputRef={input} value={query} onValueChange={change} maxLength={128} spellCheck={false}
      onClear={() => { change(''); input.current?.focus() }}
      onSubmit={event => { event.preventDefault(); void search() }} />
    {busy && <Notice kind="waiting">正在查词</Notice>}
    {message && <Notice kind="info">{message}</Notice>}
  </>
}
