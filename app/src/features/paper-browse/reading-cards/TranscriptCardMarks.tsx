// 录音稿一句里的小卡标记（BUB-818）：字照原样排，标记紧跟在词组后面。播放按钮和长难句那一行同一种摆法（TranscriptMarkedRow）。
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { QuestionMark, type QuestionMarkSegment } from '../../paper-intelligence/QuestionMark'
import type { ListeningSentence } from '../../../domain/listeningAnalysis'
import { CardMark } from '../../../shared-ui/CardMark.tsx'
import { createCardMarkHost } from '../../../shared-ui/cardMarkHost.ts'
import { paintRange } from '../selection/focusWord.ts'
import { TranscriptMarkSpace } from '../long-sentences/TranscriptLongSentence.tsx'
import type { TranscriptCards, TranscriptCardSpot } from './transcriptCards.ts'

/** 在 ends 这几处把带依据标色的字切开；题号照旧一个在最前、一个在最后。 */
function cutRuns(runs: QuestionMarkSegment[], ends: readonly number[]) {
  const pieces: { run: QuestionMarkSegment; start: number; end: number }[] = []
  let at = 0
  for (const run of runs) {
    const last = at + run.text.length
    const cuts = [at, ...ends.filter(end => end > at && end < last), last]
    for (let i = 1; i < cuts.length; i += 1) {
      pieces.push({ run: { ...run, text: run.text.slice(cuts[i - 1] - at, cuts[i] - at), before: i === 1 ? run.before : [], after: i === cuts.length - 1 ? run.after : [] }, start: cuts[i - 1], end: cuts[i] })
    }
    at = last
  }
  return pieces
}

export function TranscriptCardWords({ sentence, runs, spots, cards }: {
  sentence: ListeningSentence
  runs?: QuestionMarkSegment[]
  spots: TranscriptCardSpot[]
  cards: TranscriptCards
}) {
  const wordsRef = useRef<HTMLSpanElement>(null)
  const clued = runs?.some(run => run.clue)
  const pieces = cutRuns(clued && runs ? runs : [{ text: sentence.en, answer: false, clue: false, before: [], after: [], kinds: [] }], spots.map(({ end }) => end))
  return <span ref={wordsRef}>
    {pieces.map(({ run, start, end }) => <span key={start}>
      <span aria-hidden data-at={start}><QuestionMark segment={run} /></span>
      {spots.filter(spot => spot.end === end).map(spot => cards.marksShown
        ? <TranscriptCardMark key={spot.card.id} sentence={sentence} spot={spot} cards={cards} words={() => wordsRef.current} />
        : <TranscriptMarkSpace key={spot.card.id} />)}
    </span>)}
  </span>
}

/** 词组在这一句里的那几个字；中间夹着的题号不算字。 */
function phraseRange(words: HTMLElement | null, { start, end }: TranscriptCardSpot): Range | null {
  if (!words) return null
  const range = document.createRange()
  let begun = false
  for (const piece of words.querySelectorAll<HTMLElement>('[data-at]')) {
    let at = Number(piece.dataset.at)
    const walker = document.createTreeWalker(piece, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (node.parentElement?.closest('.pi-objective-mark-no, .pi-objective-mark-clue-no')) continue
      const last = at + node.data.length
      if (!begun && start < last) { range.setStart(node, start - at); begun = true }
      if (begun && end <= last) { range.setEnd(node, end - at); return range }
      at = last
    }
  }
  return null
}

function TranscriptCardMark({ sentence, spot, cards, words }: { sentence: ListeningSentence; spot: TranscriptCardSpot; cards: TranscriptCards; words: () => HTMLElement | null }): ReactNode {
  const { card } = spot
  const slotRef = useRef<HTMLSpanElement>(null)
  const [host] = useState(createCardMarkHost)
  const open = cards.openId === card.id
  const latest = useRef({ cards, words, spot })
  useEffect(() => { latest.current = { cards, words, spot } })

  useLayoutEffect(() => {
    slotRef.current?.append(host)
    return () => host.remove()
  }, [host])
  useEffect(() => {
    if (!open) return undefined
    const range = phraseRange(latest.current.words(), latest.current.spot)
    const clear = range ? paintRange('reading-card', range) : null
    return () => clear?.()
  }, [open])
  useEffect(() => () => {
    if (latest.current.cards.openId === card.id) latest.current.cards.onGone(card.id)
  }, [card.id])

  return <span className="long-sentence-slot"><span ref={slotRef} />
    <CardMark host={host} label={`${card.category}：${card.title}`} open={open}
      onToggle={({ keyboard }) => cards.onToggle({ card, sentence, host, keyboard })} />
  </span>
}
