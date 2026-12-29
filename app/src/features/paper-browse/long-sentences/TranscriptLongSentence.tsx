// 讲评栏录音稿里的长难句（BUB-723）：小笔、开关、分析卡都和卷面同一套，只是句子不在卷面上，按整句文字认。
// 整句是一个「播放这句」的按钮，小笔不能放进按钮里：按钮末尾留一个空位，小笔盖在那个位置上。
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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

/** 句尾的空位，放在整句按钮的最后。不换行空格把它和最后一个词粘住：放不下就一起换行；光有内边距会伸出录音稿的框，被切掉。 */
export function TranscriptLongSentenceTail() {
  return <span className="long-sentence-tail">{'\u00a0'}</span>
}

export function TranscriptLongSentenceMark({ sentence, long }: { sentence: LongSentence; long: TranscriptLongSentences }) {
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
    const slot = slotRef.current
    const row = slot?.parentElement
    const tail = row?.querySelector<HTMLElement>('.long-sentence-tail')
    if (!slot || !row || !tail) return undefined
    slot.append(host)
    const place = () => {
      // 两边字体、字号一样，行内盒的顶对齐，基线就对齐。语言也要一样（lang）：卷面字体没到时，中文页的衬线字和英文的不是同一个。
      slot.style.fontFamily = getComputedStyle(tail).fontFamily
      slot.style.left = `${tail.offsetLeft}px`
      slot.style.top = `${tail.offsetTop - host.offsetTop}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(row)
    // 卷面字体晚到时字会挪位，行高不变，上面那个量不到。
    document.fonts?.addEventListener('loadingdone', place)
    return () => {
      observer.disconnect()
      document.fonts?.removeEventListener('loadingdone', place)
      host.remove()
    }
  }, [host])

  useEffect(() => {
    // 按下去会先把开着的卡收掉，记住那一刻开着的是哪一句。
    const onDown = () => { openAtPressRef.current = latest.current.openId }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [])

  const sentenceRange = () => {
    const button = slotRef.current?.parentElement?.querySelector('.listening-follow-sentence')
    const tail = button?.querySelector('.long-sentence-tail')
    if (!button || !tail) return null
    const range = document.createRange()
    range.setStart(button, 0)
    range.setEndBefore(tail)
    return range
  }
  useEffect(() => {
    if (!open) return undefined
    const range = sentenceRange()
    const clear = range ? paintRange('long-sentence', range) : null
    return () => clear?.()
  }, [open])
  useEffect(() => () => {
    if (latest.current.openId === sentence.id) latest.current.onGone(sentence.id)
  }, [sentence.id])

  return <span className="long-sentence-slot" lang="en" ref={slotRef}>
    <CardMark host={host} icon={SentenceAnalysis} label="长难句，看句子分析" open={open}
      onToggle={({ keyboard }) => {
        const range = sentenceRange()
        if (range) long.onToggle({ sentence, range, host, keyboard, openAtPress: keyboard ? long.openId : openAtPressRef.current })
      }} />
  </span>
}
