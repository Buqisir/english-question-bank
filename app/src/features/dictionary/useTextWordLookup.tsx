/**
 * 选中即查（不在卷面上的英文：听力原文、录音稿等，獭獭词典第 3 期）。
 *
 * 卷面页走 usePaperSelectionTranslation（有卷面坐标，能判本文义）；这里没有卷面坐标，只拿选中的一个完整英文词：
 * - 词形还原和候选交给 /api/paper-dictionary/search（规划线程 2026-12-10：不用 /entry?w= 直查），再读词条。
 * - 卡片和卷面同一张（DictionaryEntry quick）；桌面贴着选区浮出（SelectionOverlay），手机进底部抽屉（DockedSheet），
 *   上拉是完整词条；桌面「完整词条」新开词条页，不打断正在听的这一段。
 * - 不判本文义（没有句子坐标）；给了 source（哪份卷哪个题组的录音稿）时，按词和前后文查这一处是不是人名、地名（BUB-564）、在不在判过的短语里（BUB-765）。不改原文 DOM。
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { wordAtSelection, type WordToken } from '../../../../shared/paper-dictionary/wordToken.mjs'
import { fetchNameNear, fetchOtterEntry, searchOtterEntry, type OtterEntry, type OtterEntryLink, type OtterNameMark } from '../../services/paperDictionary'
import { ApiError } from '../../services/httpClient'
import { liftAboveSheet } from '../paper-browse/reading-cards/cardAnchor.ts'
import { paintLookupWord } from '../paper-browse/selection/focusWord'
import { SelectionOverlay } from '../paper-browse/selection/SelectionOverlay'
import { DictionaryEntry, type LeadPhrase } from './DictionaryEntry'
import { breakdownContextOf, notFoundText, precedingWordOf, textAround } from './breakdownContext'
import { isNameOnly } from './nameCard'
import { WordBreakdown } from './WordBreakdown'
import { Button, ButtonLink } from '../../shared-ui/Button'
import { DockedSheet, type DockedSheetSnap } from '../../shared-ui/DockedSheet'
import { Notice } from '../../shared-ui/Notice'
import { useAuthLease } from '../../auth/AuthGate'

const SHEET_QUERY = '(max-width: 640px)'
const subscribeNarrow = (onChange: () => void) => {
  const query = window.matchMedia(SHEET_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const narrowSnapshot = () => window.matchMedia(SHEET_QUERY).matches

const IGNORE = 'button, a, input, textarea, select, [contenteditable="true"], .otter-sheet, .paper-selection-overlay'

/** 亮着颜色的词（讲评栏录音稿的词汇显色，BUB-776）：点一下就查，词卡里带上它的那句话和本文义。 */
export type LitWord = { range: Range; verdict: { line: string | null; senseId?: string; off?: true } }

type Lookup = {
  word: string
  token: WordToken
  /** 认出的词比选中的两头各多几个字（p. m. 只选中 m）。 */
  extend: { before: number; after: number }
  range: Range
  anchor: { x: number; y: number } | null
  status: 'loading' | 'ready' | 'not-found' | 'error' | 'warming'
  entry: OtterEntry | null
  nameMark: OtterNameMark | null
  /** 这里判过的短语（BUB-765）：主行先给它。 */
  phrase: LeadPhrase | null
  /** 短语领头时，单词自己在这里判过的义（BUB-765）：排第二行。 */
  senseId?: string
  alternatives: OtterEntryLink[]
  /** 这一处没查完：不知道在不在短语里（BUB-765）。 */
  placeUnknown: boolean
  verdict: LitWord['verdict'] | null
}

// 名字标记、判过的短语和词条一起取；词条先到时最多再等这么久（含服务器忙时自动再查的那一次，BUB-765），
// 过了就列平常的意思、写明「单独用时」（不先出 full 再换成 Fuller）。
const NAME_WAIT_MS = 3000
const NAME_CONTEXT = 120

function wordHref(entryId: string, senseId?: string) {
  return `?${new URLSearchParams({ view: 'word', w: entryId, ...(senseId ? { wordSense: senseId } : {}) })}`
}

export function useTextWordLookup({ hostRef, enabled: wanted = true, source, litAt }: {
  hostRef: RefObject<HTMLElement | null>
  enabled?: boolean
  /** 这段原文是哪份卷哪个题组的录音稿。 */
  source?: { paperId: string; groupId: string }
  /** 这一点上亮着颜色的词。点中了只查词，不再播放那一句。 */
  litAt?: (target: Element, x: number, y: number) => LitWord | null
}): ReactNode {
  // 词典接口要登录：分享页（不在登录门里，没有登录租约）不查，免得学生每选一个词都弹报错。
  const lease = useAuthLease()
  const enabled = wanted && lease !== null
  const narrow = useSyncExternalStore(subscribeNarrow, narrowSnapshot, () => false)
  const [lookup, setLookup] = useState<Lookup | null>(null)
  const [snap, setSnap] = useState<DockedSheetSnap>('peek')
  const abortRef = useRef<AbortController | null>(null)
  const insideRef = useRef(false)
  // 上一次处理过的选区：同一个选区不再查第二次（Esc 关卡后松键、Ctrl+C、松开 Shift 都会再来一次 keyup）。
  const handledRef = useRef<Range | null>(null)

  const close = useCallback(() => {
    abortRef.current?.abort()
    setLookup(null)
  }, [])

  const { paperId, groupId } = source ?? {}
  const run = useCallback(async (token: WordToken, extend: Lookup['extend'], range: Range, anchor: Lookup['anchor'], verdict: Lookup['verdict'] = null) => {
    const { surface: word, abbreviation } = token
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setSnap('peek')
    setLookup({ word, token, extend, range, anchor, status: 'loading', entry: null, nameMark: null, phrase: null, alternatives: [], placeUnknown: false, verdict })
    const around = textAround(range)
    const naming = paperId && groupId ? fetchNameNear({ paperId, groupId, word,
      before: around.text.slice(0, around.start - extend.before).slice(-NAME_CONTEXT),
      after: around.text.slice(around.end + extend.after).slice(0, NAME_CONTEXT) }, controller.signal)
      .then(async ({ nameMark, phrase, sense: own, word: usual, placePending }) => {
        if (placePending) return null
        const found = phrase && await fetchOtterEntry(phrase.entryId, controller.signal)
        const sense = found?.senses.find(item => item.senseId === phrase?.senseId)
        return { nameMark, own, ownEntryId: (own ?? usual)?.entryId,
          phrase: found && sense ? { headword: found.headword, glossZh: sense.glossZh, href: wordHref(found.entryId, sense.senseId), newTab: true as const, word: usual } : null }
      }).catch(() => null) : null
    try {
      // 缩写（10 am、LED）按表给词条，表里没有词条的看拆词卡；不按字母去查（am → be）。
      const found = verdict?.senseId ? { entryId: verdict.senseId.split('#')[0], alternatives: [] } : !abbreviation ? await searchOtterEntry(word, controller.signal)
        : abbreviation.entryId ? { entryId: abbreviation.entryId, alternatives: [] } : null
      const looked = found ? await fetchOtterEntry(found.entryId, controller.signal) : null
      const near = looked && naming
        ? await Promise.race([naming, new Promise<null>(resolve => { window.setTimeout(resolve, NAME_WAIT_MS, null) })]) : null
      // 这一处是短语里的另一个词（left behind 的 left 是 leave，按词形查到的是「左边的」）：换成它，单词那行才不丢。
      const ownId = near?.phrase && !verdict?.senseId ? near.ownEntryId : undefined
      const entry = looked && ownId && ownId !== looked.entryId ? await fetchOtterEntry(ownId, controller.signal) ?? looked : looked
      if (controller.signal.aborted) return
      setLookup(prev => prev && prev.range === range ? {
        ...prev, status: entry ? 'ready' : 'not-found', entry, nameMark: near?.nameMark ?? null, phrase: near?.phrase ?? null,
        senseId: near?.phrase && near.own?.entryId === entry?.entryId ? near.own?.senseId : undefined, alternatives: entry === looked ? found?.alternatives ?? [] : [],
        placeUnknown: naming !== null && near === null,
      } : prev)
    } catch (error) {
      if (controller.signal.aborted) return
      // 重试过一次还是 503：词典还在加载，别说「没查到」让学生以为没有这个词。
      // 404：缩写表里写了词条、词典里还没有，用拆词卡的释义。
      const code = error instanceof ApiError ? error.status : 0
      const status = code === 503 ? 'warming' : code === 404 ? 'not-found' : 'error'
      setLookup(prev => prev && prev.range === range ? { ...prev, status } : prev)
    }
  }, [paperId, groupId])

  // 抬手、松键时看选区：只认宿主里的一个完整英文词。
  useEffect(() => {
    if (!enabled) return undefined
    const check = (event: PointerEvent | KeyboardEvent) => {
      const host = hostRef.current
      if (!host) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest(IGNORE)) return
      window.setTimeout(() => {
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
        const range = selection.getRangeAt(0)
        if (!host.contains(range.commonAncestorContainer)) return
        const last = handledRef.current
        if (last && last.startContainer === range.startContainer && last.startOffset === range.startOffset
          && last.endContainer === range.endContainer && last.endOffset === range.endOffset) return
        handledRef.current = range.cloneRange()
        const around = textAround(range)
        const word = wordAtSelection(around.text, around.start, around.end)
        if (!word) return
        const anchor = 'clientX' in event ? { x: event.clientX, y: event.clientY } : null
        void run(word, { before: around.start - word.start, after: word.end - around.end }, range.cloneRange(), anchor)
      }, 0)
    }
    // 选区清掉后再选同一个词，照样要查。
    const forget = () => { if (window.getSelection()?.isCollapsed) handledRef.current = null }
    document.addEventListener('pointerup', check)
    document.addEventListener('keyup', check)
    document.addEventListener('selectionchange', forget)
    return () => {
      document.removeEventListener('pointerup', check)
      document.removeEventListener('keyup', check)
      document.removeEventListener('selectionchange', forget)
    }
  }, [enabled, hostRef, run])

  // 亮着颜色的词：单击就查。在捕获阶段拦下，同一下不再播放那一句；键盘按的不算点词。
  useEffect(() => {
    const host = hostRef.current
    if (!enabled || !litAt || !host) return undefined
    const onClick = (event: MouseEvent) => {
      if (event.detail < 1 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || !(event.target instanceof Element)) return
      const lit = litAt(event.target, event.clientX, event.clientY)
      if (!lit) return
      event.preventDefault()
      event.stopPropagation()
      if (event.detail > 1) return
      const range = lit.range.cloneRange()
      const around = textAround(range)
      const word = wordAtSelection(around.text, around.start, around.end)
      if (word) void run(word, { before: around.start - word.start, after: word.end - around.end }, range, { x: event.clientX, y: event.clientY }, lit.verdict)
    }
    host.addEventListener('click', onClick, true)
    return () => host.removeEventListener('click', onClick, true)
  }, [enabled, hostRef, litAt, run])

  // 点别处、Esc 收起；选区清掉也收（手机上点空白就是这样）。
  useEffect(() => {
    if (!lookup) return undefined
    const onDown = (event: PointerEvent) => {
      if (insideRef.current) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.otter-sheet, .eqb-menu, .eqb-tooltip')) return
      close()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('.eqb-menu')) close()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [lookup, close])

  // 关掉了（转成窄屏、退出登录）：已经开着的卡也收起，别锚在挪走的原文上。
  useEffect(() => {
    if (enabled) return
    handledRef.current = null
    // eslint-disable-next-line react-hooks/set-state-in-effect
    close()
  }, [enabled, close])

  useEffect(() => () => abortRef.current?.abort(), [])

  const { range, extend, word, status } = lookup ?? {}
  // 手机上点到靠下的词：原文往上让，词露在词卡上面。查到以后卡会变高，再让一次。
  useEffect(() => {
    if (narrow && range && status) liftAboveSheet(range, document.querySelector<HTMLElement>('.otter-sheet'))
  }, [narrow, range, status])
  useEffect(() => (range && extend && word && paintLookupWord(range, extend.before, extend.after, word)) || undefined, [range, extend, word])

  if (!lookup || typeof document === 'undefined') return null
  const { entry, nameMark } = lookup
  const wordSenseId = lookup.verdict?.senseId ?? lookup.senseId
  const nameOnly = Boolean(nameMark) && isNameOnly(lookup.word, entry?.headword)
  const openText = nameOnly && entry ? <>看 <span lang="en">{entry.headword}</span> 的词条</> : '完整词条'
  const quick = (
    <DictionaryEntry
      density="quick" entry={entry} verdict={lookup.verdict} senseId={wordSenseId} leadSenseId={lookup.token.abbreviation?.senseId} nameMark={nameMark} leadPhrase={lookup.phrase} onClose={close}
      surface={lookup.word}
      before={precedingWordOf(lookup.range)}
      alternatives={lookup.alternatives}
      pending={lookup.status === 'loading'}
      placeUnknown={lookup.placeUnknown}
      notice={<>
        {lookup.status === 'not-found' && <WordBreakdown word={lookup.word} density="quick" context={breakdownContextOf(lookup.range)} notFound={<Notice kind="info">{notFoundText(lookup.range)}</Notice>} />}
        {(lookup.status === 'error' || lookup.status === 'warming') && <Notice kind="error" action={{ label: '重试', onClick: () => { void run(lookup.token, lookup.extend, lookup.range, lookup.anchor, lookup.verdict) } }}>{lookup.status === 'warming' ? '词典正在加载，请稍后再试' : '没查到，网络不太稳'}</Notice>}
      </>}
      actions={entry ? (narrow
        ? nameOnly && snap !== 'peek' ? null : <Button size="sm" tone="strong" onClick={() => setSnap('full')}>{openText}</Button>
        : <ButtonLink size="sm" tone="strong" href={wordHref(entry.entryId)} target="_blank" rel="noopener">{openText}</ButtonLink>)
        : null}
      menu={null}
    />
  )
  if (narrow) {
    return createPortal(
      <DockedSheet label="查词" snap={snap} onSnapChange={setSnap} className="otter-sheet"
        hints={{ peek: '', half: '', full: '' }} peek={quick}>
        {entry ? <DictionaryEntry density="full" headless={!nameOnly} entry={entry} verdict={lookup.verdict} senseId={wordSenseId} leadSenseId={lookup.token.abbreviation?.senseId} nameMark={nameMark} leadPhrase={lookup.phrase} surface={lookup.word} before={precedingWordOf(lookup.range)} /> : null}
      </DockedSheet>,
      document.body,
    )
  }
  return createPortal(
    <SelectionOverlay phase="dictionary" range={lookup.range} anchor={lookup.anchor} liveMessage=""
      onTranslate={() => {}} onRetry={() => {}} onClose={close} showTranslate={false}
      onPointerInsideChange={inside => { insideRef.current = inside }}
      dictionary={quick} />,
    document.body,
  )
}
