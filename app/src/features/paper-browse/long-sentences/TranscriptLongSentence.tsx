// 讲评栏录音稿里的长难句（BUB-723）：小笔、开关、分析卡都和卷面同一套，只是句子不在卷面上，按整句文字认。
// 平时整句就是「播放这句」的按钮。按钮里不能再放按钮，所以有小笔的这句换个摆法：字和小笔照正文排在一起，
// 播放按钮是透明的，盖在字上、垫在小笔下。小笔排在字里，不量位置，字体、字号、换行怎么变都跟着走。
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { LongSentence } from '../../../../../shared/sentence-analysis/premade.mjs'
import { SentenceAnalysis } from '../../../icons'
import { CardMark } from '../../../shared-ui/CardMark.tsx'
import { createCardMarkHost } from '../../../shared-ui/cardMarkHost.ts'
import { paintRange } from '../selection/focusWord.ts'
import './longSentences.css'

export type TranscriptLongSentences = {
  /** 这一句有没有写好的分析：只认整句，标点、大小写不算。 */
  find: (text: string) => LongSentence | null
  /** 「长难句」开关。 */
  marksShown: boolean
  openId: string | null
  onToggle: (input: { sentence: LongSentence; range: Range; host: HTMLElement; keyboard: boolean; openAtPress: string | null }) => void
  /** 这一句从栏里消失了（换段、收起讲评、藏录音稿），开着的卡跟着收。 */
  onGone: (id: string) => void
}

type Props = { sentence: LongSentence; long: TranscriptLongSentences; text: string; zh?: string; fontFamily: string; disabled: boolean; onPlay: () => void; children: ReactNode }

/** 录音稿里字中间或句尾有标记的一句：透明的播放按钮垫在字和标记之间。children 里的字由调用方对读屏藏起来，按钮已经念了整句。 */
export function TranscriptMarkedRow({ text, zh, fontFamily, disabled, onPlay, children }: Omit<Props, 'sentence' | 'long'>) {
  return <span className="long-sentence-row" lang="en" style={{ fontFamily }}>
    <button className="long-sentence-play" type="button" aria-label={text} aria-description={zh} disabled={disabled} onClick={onPlay} />
    <span className="listening-follow-sentence">{children}</span>
  </span>
}

/** 录音稿里有小笔的一句。 */
export function TranscriptLongSentence({ sentence, long, children, ...row }: Props) {
  const wordsRef = useRef<HTMLSpanElement>(null)
  return <TranscriptMarkedRow {...row}>
    <span ref={wordsRef}>{children}</span>
    <TranscriptLongSentenceMark sentence={sentence} long={long} wordsRef={wordsRef} />
  </TranscriptMarkedRow>
}

/** 开关没开时替小笔留的位置：开、关时换行不变，下面几句不上下跳。 */
export function TranscriptMarkSpace() {
  return <span className="long-sentence-space" />
}

export function TranscriptLongSentenceSpace() {
  return <span className="long-sentence-space">{'\u00a0'}</span>
}

function contentsOf(words: HTMLElement | null) {
  if (!words) return null
  const range = document.createRange()
  range.selectNodeContents(words)
  return range
}

function TranscriptLongSentenceMark({ sentence, long, wordsRef }: { sentence: LongSentence; long: TranscriptLongSentences; wordsRef: RefObject<HTMLSpanElement | null> }) {
  const slotRef = useRef<HTMLSpanElement>(null)
  const [host] = useState(() => {
    const element = createCardMarkHost()
    element.classList.add('long-sentence-mark')
    return element
  })
  const open = long.openId === sentence.id
  const latest = useRef(long)
  useEffect(() => { latest.current = long })
  const openAtPressRef = useRef<string | null>(null)

  useLayoutEffect(() => {
    slotRef.current?.append(host)
    return () => host.remove()
  }, [host])

  useEffect(() => {
    // 按下去会先把开着的卡收掉，记住那一刻开着的是哪一句。
    const onDown = () => { openAtPressRef.current = latest.current.openId }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const range = contentsOf(wordsRef.current)
    const clear = range ? paintRange('long-sentence', range) : null
    return () => clear?.()
  }, [open, wordsRef])
  useEffect(() => () => {
    if (latest.current.openId === sentence.id) latest.current.onGone(sentence.id)
  }, [sentence.id])

  // 小笔后面的不换行空格把它和最后一个词粘住：放不下就一起换行。光有小笔自己的内边距，会伸出录音稿的框，被切掉。
  return <span className="long-sentence-slot"><span ref={slotRef} />{'\u00a0'}
    <CardMark host={host} icon={SentenceAnalysis} label="长难句，看句子分析" open={open}
      onToggle={({ keyboard }) => {
        const range = contentsOf(wordsRef.current)
        if (range) long.onToggle({ sentence, range, host, keyboard, openAtPress: keyboard ? long.openId : openAtPressRef.current })
      }} />
  </span>
}
