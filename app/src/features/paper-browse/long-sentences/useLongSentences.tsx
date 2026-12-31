// 整卷页的长难句（BUB-723）：取预制的分析、在卷面上对位、在句尾放一支荧光笔。点开的分析卡在 usePaperSelectionTranslation 里。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { locateLongSentences, type LongSentence, type PlacedLongSentence } from '../../../../../shared/sentence-analysis/premade.mjs'
import type { PaperSelectionSource } from '../../../../../shared/paper-selection/sourceProjection.mjs'
import { SentenceAnalysis } from '../../../icons'
import { fetchLongSentences } from '../../../services/longSentences.ts'
import { CardMark } from '../../../shared-ui/CardMark.tsx'
import { bindCardMarkTouch, createCardMarkHost } from '../../../shared-ui/cardMarkHost.ts'
import type { CardMarkSpot } from '../reading-cards/cardMarkPlacement.ts'
import { useMarksInPaper } from '../reading-cards/useMarksInPaper.ts'
import { paintStreamRanges } from '../selection/focusWord.ts'
import './longSentences.css'

type Spot = CardMarkSpot<PlacedLongSentence>
const NO_SPOTS: readonly Spot[] = []

export function useLongSentences({ paperId, source, hostRef, enabled, marksShown, answersShown, openId, onToggle }: {
  paperId: string
  /** 选区来源：和查词同一份叶子，对位和它走。 */
  source: PaperSelectionSource | null
  hostRef: { current: HTMLElement | null }
  enabled: boolean
  /** 「长难句」开关：关着时句尾的荧光笔收走，选中这一句照样能看分析。 */
  marksShown: boolean
  /** 这一篇的答案显出来没有。带空的句子，分析里写着答案，没显之前整句当作没有。 */
  answersShown: (groupId: string) => boolean
  /** 正开着分析卡的那一句。 */
  openId: string | null
  /** openAtPress：这一下按下去的时候开着的是哪一句（按下去会先把卡收掉）；键盘没有这回事，就是现在开着的。 */
  onToggle: (input: { id: string; host: HTMLElement; keyboard: boolean; openAtPress: string | null }) => void
}) {
  const [loaded, setLoaded] = useState<{ paperId: string; sentences: readonly LongSentence[] | null } | null>(null)
  const ready = enabled && Boolean(source)
  // 卷面先出来再取，不和开卷抢。开关关着也取：卡片上要写有几句，选中一句也要能看。
  useEffect(() => {
    if (!ready || !paperId) return undefined
    const controller = new AbortController()
    void fetchLongSentences(paperId, controller.signal).then(sentences => {
      if (!controller.signal.aborted) setLoaded({ paperId, sentences })
    })
    return () => controller.abort()
  }, [paperId, ready])

  const located = useMemo<readonly Spot[]>(() => {
    if (!ready || !source || loaded?.paperId !== paperId || !loaded.sentences?.length) return NO_SPOTS
    return locateLongSentences(source, loaded.sentences).placed.map(placed => {
      const stream = source.streams.find(item => item.streamId === placed.streamId)
      const leaf = stream?.leaves.find(item => item.kind === placed.kind && item.id === placed.leafId)
      const host = createCardMarkHost()
      host.classList.add('long-sentence-mark')
      return { placed, leafText: stream && leaf ? stream.text.slice(leaf.start, leaf.end) : '', host }
    })
  }, [loaded, paperId, ready, source])
  const hidden = located.filter(({ placed }) => placed.sentence.shown !== undefined && !answersShown(placed.groupId))
    .map(({ placed }) => placed.sentence.id).join()
  const shown = useMemo(() => {
    if (!hidden) return located
    const ids = new Set(hidden.split(','))
    return located.filter(({ placed }) => !ids.has(placed.sentence.id))
  }, [hidden, located])

  // 冷加载时卷面容器自己也可能被换掉，每次渲染后认一遍。
  const [paper, setPaper] = useState<HTMLElement | null>(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 就是要每次渲染后比一次；认到同一个就不再更新
  useLayoutEffect(() => {
    if (hostRef.current !== paper) setPaper(hostRef.current)
  })
  const spots = marksShown ? shown : NO_SPOTS
  useMarksInPaper(paper, spots)
  const anyMarks = spots.length > 0
  useLayoutEffect(() => (paper && anyMarks ? bindCardMarkTouch(paper) : undefined), [paper, anyMarks])

  const openIdRef = useRef(openId)
  useEffect(() => { openIdRef.current = openId })
  const openAtPressRef = useRef<string | null>(null)
  useEffect(() => {
    if (!anyMarks) return undefined
    const onDown = () => { openAtPressRef.current = openIdRef.current }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [anyMarks])

  // 卡开着时，正文里那一句垫一层浅灰，和小卡讲的词组一样。正文被改写就按现在的位置重画。
  const open = openId ? shown.find(({ placed }) => placed.sentence.id === openId) : undefined
  useEffect(() => {
    if (!open || !paper || !source) return undefined
    const paint = () => paintStreamRanges('long-sentence', [open.placed], { source, host: paper })
    let clear = paint()
    const observer = new MutationObserver(() => {
      clear?.()
      clear = paint()
    })
    observer.observe(paper, { childList: true, characterData: true, subtree: true })
    return () => {
      observer.disconnect()
      clear?.()
    }
  }, [open, paper, source])

  const marks: ReactNode = spots.map(({ placed: { sentence }, host }) => (
    <CardMark key={sentence.id} host={host} icon={SentenceAnalysis} label="长难句，看句子分析" open={openId === sentence.id}
      onToggle={({ keyboard }) => onToggle({ id: sentence.id, host, keyboard, openAtPress: keyboard ? openId : openAtPressRef.current })} />
  ))
  /** 这份卷的稿子：undefined 是还在取，null 是没取到。对不上卷面的也在里面。 */
  const stored = ready && loaded?.paperId === paperId ? loaded.sentences : undefined
  return { located, shown, marks, stored }
}
