// 整卷页的阅读小卡（BUB-647）：取卡、对位、把标记插进正文、开一张卡。规则见 DESIGN.md「小卡标记 CardMark」。
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { locateReadingCards, type ReadingCard } from '../../../../../shared/reading-cards/cards.mjs'
import type { PaperSelectionSource } from '../../../../../shared/paper-selection/sourceProjection.mjs'
import { NoteCard } from '../../../icons'
import { fetchReadingCards } from '../../../services/readingCards.ts'
import { Button } from '../../../shared-ui/Button.tsx'
import { CardMark } from '../../../shared-ui/CardMark.tsx'
import { bindCardMarkTouch, createCardMarkHost } from '../../../shared-ui/cardMarkHost.ts'
import { paintTextBefore } from '../selection/focusWord.ts'
import { focusCardAnchor } from './cardAnchor.ts'
import { fetchPicturesNearby } from './cardPicturesAhead.ts'
import type { CardMarkSpot } from './cardMarkPlacement.ts'
import { loadCardTitleFont } from './cardTitleFont.ts'
import { TRANSCRIPT_LEAF, transcriptCardFinder, type TranscriptCards } from './transcriptCards.ts'
import { useMarksInPaper } from './useMarksInPaper.ts'
import { ReadingCardView, type ReadingCardAnswerState, type ReadingCardSound } from './ReadingCardView.tsx'

const NARROW = '(max-width: 640px)'
function subscribeNarrow(onChange: () => void) {
  const query = window.matchMedia(NARROW)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const narrowSnapshot = () => window.matchMedia(NARROW).matches

const NO_CARDS: readonly ReadingCard[] = []
const NO_SPOTS: readonly CardMarkSpot[] = []
/** 标记落在选项里：选项可能就是答案，讲评打开、答案显出来之前不放。 */
const inOption = ({ placed }: CardMarkSpot) => placed.kind === 'option' || placed.kind === 'option-bank'
const questionOfOption = ({ placed }: CardMarkSpot) => (placed.kind === 'option' ? placed.leafId.slice(0, placed.leafId.lastIndexOf(':')) : null)

type OpenCard = { card: ReadingCard; anchor: HTMLElement; instant: boolean; sound?: ReadingCardSound }

export function useReadingCards({ paperId, source, hostRef, enabled, marksShown, wordCardOpen, projector, questionIdOf, answerState, optionAnswersShown, onOpenLecture, onOpen, recordingUrl, onSound }: {
  paperId: string
  /** 选区来源：和查词同一份叶子，对位和它走。 */
  source: PaperSelectionSource | null
  hostRef: { current: HTMLElement | null }
  enabled: boolean
  /** 卡片上的「小卡」开关：关着时正文里的标记收走，讲评里的入口照旧。 */
  marksShown: boolean
  /** 词卡（或译文、短语）开着：同时只开一张，小卡让开。 */
  wordCardOpen: boolean
  projector: boolean
  questionIdOf: (groupId: string, questionNo: number) => string | null
  answerState: (questionId: string | null) => ReadingCardAnswerState
  /** 选项里能不能放标记：讲评开着，而且这道题的答案已经显出来。七选五的选项不属于哪一道题（null），要整组都显出来。 */
  optionAnswersShown: (groupId: string, questionId: string | null) => boolean
  onOpenLecture: (groupId: string, questionId: string) => void
  /** 开卡时收掉词卡（同时只开一张）。 */
  onOpen: () => void
  /** 整卷听力录音的地址：录音稿里的卡用它放原声。 */
  recordingUrl?: string
  /** 要放原声了：正在放的整段录音停下，不两个一起响。 */
  onSound?: () => void
}) {
  const [loaded, setLoaded] = useState<{ paperId: string; cards: readonly ReadingCard[] } | null>(null)
  const [openCard, setOpenCard] = useState<OpenCard | null>(null)
  if (wordCardOpen && openCard) setOpenCard(null)
  const narrow = useSyncExternalStore(subscribeNarrow, narrowSnapshot, () => false)
  const ready = enabled && Boolean(source)

  // 卷面先出来再取卡，不和开卷抢。
  useEffect(() => {
    if (!ready || !paperId) return undefined
    const controller = new AbortController()
    void fetchReadingCards(paperId, controller.signal).then(({ cards, titleFontUrl }) => {
      if (controller.signal.aborted) return
      if (titleFontUrl) loadCardTitleFont(titleFontUrl, cards.map(card => card.title))
      setLoaded({ paperId, cards })
    })
    return () => controller.abort()
  }, [paperId, ready])

  const cards = ready && loaded?.paperId === paperId ? loaded.cards : NO_CARDS
  const located = useMemo<CardMarkSpot[]>(() => {
    if (!source || !cards.length) return []
    return locateReadingCards(source, cards).placed.map(placed => {
      const stream = source.streams.find(item => item.streamId === placed.streamId)
      const leaf = stream?.leaves.find(item => item.kind === placed.kind && item.id === placed.leafId)
      return { placed, leafText: stream && leaf ? stream.text.slice(leaf.start, leaf.end) : '', host: createCardMarkHost() }
    })
  }, [cards, source])
  // 选项里的单独放一批：开关讲评只动它们，正文里的标记（和停在上面的键盘焦点）不动。
  const bodySpots = useMemo(() => located.filter(spot => !inOption(spot)), [located])
  const shownOptions = located.filter(spot => inOption(spot) && optionAnswersShown(spot.placed.groupId, questionOfOption(spot)))
    .map(spot => spot.placed.card.id).join()
  const optionSpots = useMemo(() => {
    const ids = shownOptions.split(',')
    return located.filter(spot => inOption(spot) && ids.includes(spot.placed.card.id))
  }, [located, shownOptions])
  const spots = useMemo(() => located.filter(spot => !inOption(spot) || optionSpots.includes(spot)), [located, optionSpots])

  // 冷加载时卷面容器自己也可能被换掉，每次渲染后认一遍。
  const [paper, setPaper] = useState<HTMLElement | null>(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 就是要每次渲染后比一次；认到同一个就不再更新
  useLayoutEffect(() => {
    if (hostRef.current !== paper) setPaper(hostRef.current)
  })

  useMarksInPaper(paper, marksShown ? bodySpots : NO_SPOTS)
  useMarksInPaper(paper, marksShown ? optionSpots : NO_SPOTS)
  useEffect(() => {
    const pictures = spots.flatMap(({ placed: { card }, host }) => (card.picture ? [{ host, picture: card.picture }] : []))
    return pictures.length ? fetchPicturesNearby(pictures) : undefined
  }, [spots])
  const anyMarks = spots.length > 0
  useLayoutEffect(() => (paper && anyMarks ? bindCardMarkTouch(paper) : undefined), [paper, anyMarks])

  const close = useCallback(() => setOpenCard(null), [])
  // 换卷、换版本：开着的卡跟着收。
  const inTranscript = openCard?.card.leafKind === TRANSCRIPT_LEAF && cards.includes(openCard.card)
  const shown = openCard && (inTranscript || spots.some(spot => spot.placed.card === openCard.card)) ? openCard : null
  // 从正文标记点开的卡，标记收走就跟着收。
  if (openCard && !marksShown && openCard.anchor.hasAttribute('data-card-mark')) setOpenCard(null)
  // 选项里的卡开着时收起讲评：标记收走，卡也算关了，再开讲评不会自己弹出来。
  if (openCard && !shown && located.some(spot => spot.placed.card === openCard.card)) setOpenCard(null)
  // 卡开着时，正文里它讲的那个词组垫一层浅灰。只画高亮层，不动卷面。
  const shownSpot = shown && spots.find(spot => spot.placed.card === shown.card)
  useEffect(() => {
    if (!paper || !shownSpot) return undefined
    const { placed, leafText, host } = shownSpot
    const phrase = leafText.slice(placed.start - placed.leafStart, placed.end - placed.leafStart)
    let clear = paintTextBefore('reading-card', host, phrase)
    // 开着时正文被改写（解析晚到、补标依据），底色的两头会跟着跑：每次按标记现在的位置重画。
    const observer = new MutationObserver(() => {
      clear?.()
      clear = paintTextBefore('reading-card', host, phrase)
    })
    observer.observe(paper, { childList: true, characterData: true, subtree: true })
    return () => {
      observer.disconnect()
      clear?.()
    }
  }, [paper, shownSpot])

  const toggle = (card: ReadingCard, anchor: HTMLElement, instant: boolean, sound?: ReadingCardSound) => {
    if (shown?.card === card && shown.anchor === anchor) {
      setOpenCard(null)
      return
    }
    window.getSelection()?.removeAllRanges()
    onOpen()
    setOpenCard({ card, anchor, instant, sound })
  }

  const questionId = shown?.card.questionNo ? questionIdOf(shown.card.groupId, shown.card.questionNo) : null
  const overlay: ReactNode = spots.length || shown ? <>
    {spots.map(({ placed: { card }, host }) => (
      <CardMark key={card.id} host={host} label={`${card.category}：${card.title}`} open={shown?.anchor === host}
        onToggle={({ keyboard }) => toggle(card, host, keyboard)} />
    ))}
    {shown && (
      <ReadingCardView key={shown.card.id} card={shown.card} anchor={shown.anchor} narrow={narrow} projector={projector} instant={shown.instant}
        sound={shown.sound} onSound={onSound} answers={answerState(questionId)} onClose={close}
        onOpenLecture={questionId ? keyboard => {
          setOpenCard(null)
          focusCardAnchor(shown.anchor, keyboard)
          onOpenLecture(shown.card.groupId, questionId)
        } : undefined} />
    )}
  </> : null

  /** 讲评里这道题用到的小卡入口：点开的是同一张卡。 */
  const lectureEntries = (groupId: string, activeQuestionId: string | null): ReactNode => {
    if (!activeQuestionId) return null
    const own = spots.map(spot => spot.placed.card).filter(card => card.groupId === groupId && card.questionNo !== null
      && questionIdOf(groupId, card.questionNo) === activeQuestionId)
    if (!own.length) return null
    return (
      <div className="reading-card-entries">
        {own.map(card => {
          const open = shown?.card === card && !shown.anchor.hasAttribute('data-card-mark')
          return (
            <Button key={card.id} size="sm" icon={<NoteCard size={14} variant={open ? 'fill' : 'line'} aria-hidden />} selected={open} aria-haspopup="dialog"
              aria-expanded={open} onClick={event => toggle(card, event.currentTarget, event.detail === 0)}>
              {card.category}：{card.title}
            </Button>
          )
        })}
      </div>
    )
  }

  const findInTranscript = useMemo(() => transcriptCardFinder(cards), [cards])
  const transcriptCards: TranscriptCards = {
    find: findInTranscript,
    marksShown,
    openId: shown && inTranscript ? shown.card.id : null,
    onToggle: ({ card, sentence, host, keyboard }) => {
      const [{ start, end }] = sentence.passes
      toggle(card, host, keyboard, recordingUrl ? { url: recordingUrl, start, end } : undefined)
    },
    onGone: id => setOpenCard(open => (open?.card.id === id ? null : open)),
  }
  const transcriptCount = (groupId: string) => cards.filter(card => card.leafKind === TRANSCRIPT_LEAF && card.groupId === groupId).length

  // marks：标记放上、换掉时才变；七选五线索色块按它重新量位置。
  return { overlay, lectureEntries, transcriptCards, transcriptCount, marks: spots, cardOpen: Boolean(shown), sheetOpen: Boolean(shown) && narrow }
}
