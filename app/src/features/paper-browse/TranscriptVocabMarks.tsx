// 讲评栏录音稿里的词汇显色（BUB-776）：底色和卷面同一套，亮着的词点一下出词卡，句子别处点了照旧播放。
// 录音稿不在卷面上，词按「第几句里第几个」在字里找；夹在句子里的题号、角标不算字。
import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react'
import { nthWordRange } from '../../../../shared/paper-selection/indexText.mjs'
import type { ListeningSentence } from '../../domain/listeningAnalysis'
import { CARD_MARK_SELECTOR } from '../../shared-ui/cardMarkHost.ts'
import { useTextWordLookup, type LitWord } from '../dictionary/useTextWordLookup'
import type { TranscriptVocab, TranscriptVocabSpot } from './listeningVocab.ts'
import { paintTranscriptVocab } from './selection/focusWord.ts'

const NOT_TEXT = '.pi-objective-mark-no, .pi-objective-mark-clue-no, .long-sentence-slot, .long-sentence-space'

function rangeIn(line: Element, text: string, from: number, to: number): Range | null {
  const words = line.querySelector('.listening-follow-sentence')
  if (!words) return null
  const nodes: { node: Text; at: number }[] = []
  let shown = ''
  const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.parentElement?.closest(NOT_TEXT)) continue
    nodes.push({ node, at: shown.length })
    shown += node.data
  }
  if (shown !== text) return null
  const range = document.createRange()
  const start = nodes.findLast(({ at }) => at <= from)
  const end = nodes.findLast(({ at }) => at < to)
  if (!start || !end) return null
  range.setStart(start.node, from - start.at)
  range.setEnd(end.node, to - end.at)
  return range
}

export function TranscriptVocabMarks({ hostRef, sentences, vocab, segmentId, groupId }: {
  hostRef: RefObject<HTMLElement | null>
  sentences: readonly ListeningSentence[]
  vocab: TranscriptVocab
  segmentId: string
  groupId?: string
}) {
  const { lit, spotsOf, paperId } = vocab
  const spots = useMemo(() => (lit ? spotsOf(segmentId).filter(({ colour }) => (colour === 'blue') === (lit === 'sense')) : []), [lit, spotsOf, segmentId])
  const shownRef = useRef<{ range: Range; spot: TranscriptVocabSpot }[]>([])
  useEffect(() => {
    const host = hostRef.current
    if (!host || !spots.length) return undefined
    let clear = () => {}
    const paint = () => {
      clear()
      const lines = new Map([...host.querySelectorAll('[data-sentence-id]')].map(line => [line.getAttribute('data-sentence-id'), line]))
      shownRef.current = spots.flatMap(spot => {
        const line = lines.get(spot.sentenceId)
        const text = sentences.find(({ id }) => String(id) === spot.sentenceId)?.en
        const at = line && text && spot.nth !== null ? nthWordRange(text, spot.word, spot.nth) : null
        const range = at && line && text ? rangeIn(line, text, at[0], at[1]) : null
        return range ? [{ range, spot }] : []
      })
      clear = paintTranscriptVocab(shownRef.current.map(({ range, spot }) => ({ range, colour: spot.colour })))
    }
    paint()
    // 开关「长难句」、显示依据会重画句子，原来的 Range 就落空了。
    let frame = 0
    const observer = new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint) })
    observer.observe(host, { childList: true, subtree: true, characterData: true })
    return () => { observer.disconnect(); cancelAnimationFrame(frame); clear(); shownRef.current = [] }
  }, [hostRef, sentences, spots])
  const litAt = useCallback((target: Element, x: number, y: number): LitWord | null => {
    if (target.closest(CARD_MARK_SELECTOR)) return null
    const hit = shownRef.current.find(({ range }) => range.startContainer.isConnected
      && [...range.getClientRects()].some(box => x >= box.left - 1 && x <= box.right + 1 && y >= box.top && y <= box.bottom))
    return hit ? { range: hit.range, verdict: hit.spot.verdict } : null
  }, [])
  return useTextWordLookup({ hostRef, source: groupId ? { paperId, groupId } : undefined, litAt: spots.length ? litAt : undefined })
}
