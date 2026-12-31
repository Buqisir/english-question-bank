import { useEffect, useEffectEvent, useState, type RefObject } from 'react'
import type { PickableSentence } from '../../../../../shared/sentence-analysis/wishes.mjs'
import { domRangeLocator, type PaperSelectionSourceView } from '../selection/mapDomSelection'
import { paintRange, scrollWordIntoBand } from '../selection/focusWord'

// 两行字之间、句子两头留一点，鼠标沿着一句走不会一闪一闪。
const NEAR_X = 4
const NEAR_Y = 6
/** 这些地方的键盘照它们自己的来。 */
const OWN_KEYS = '[role="menu"], [role="dialog"], .eqb-toast, input, textarea, [contenteditable]'
/** 点这些不算「不选了」：底部提示，和用来翻到别处去选的目录。 */
const KEEPS_PICKING = '.eqb-toast, .paper-browse-rail'
/** 选中以后这么久里卷面上再点的，是双击的第二下，也拦着，免得顺手把讲评点开。 */
const DOUBLE_MS = 400
const PRESSES = ['pointerdown', 'mousedown', 'mouseup', 'dblclick'] as const

/**
 * 在卷面上选一句（BUB-739）：鼠标移到哪句哪句亮，点一下选中；上下键换句，回车选中，Esc 不选了。
 * 选的时候，按下、点击在最外层就拦下来，讲评、查词、小卡都收不到。返回键盘换到的那一句，给读屏念。
 */
export function useSentencePick({ from, sentences, source, hostRef, onPick, onCancel }: {
  /** 从哪一组的「⋯」进来的；null 是没在选。 */
  from: string | null
  sentences: readonly PickableSentence[]
  source: PaperSelectionSourceView | null
  hostRef: RefObject<HTMLElement | null>
  onPick: (sentence: PickableSentence) => void
  onCancel: () => void
}): string {
  const [spoken, setSpoken] = useState('')
  const pick = useEffectEvent(onPick)
  const cancel = useEffectEvent(onCancel)
  useEffect(() => {
    const host = hostRef.current
    if (from === null || !host || !source) return undefined
    let rangeOf = domRangeLocator(source, host)
    let ranges = new Map<PickableSentence, Range | null>()
    const range = (sentence: PickableSentence) => {
      if (!ranges.has(sentence)) ranges.set(sentence, rangeOf(sentence.streamId, sentence.start, sentence.end))
      return ranges.get(sentence) ?? null
    }
    let lit: PickableSentence | null = null
    let clear: (() => void) | null = null
    const light = (next: PickableSentence | null) => {
      if (next === lit) return
      lit = next
      clear?.()
      const at = next && range(next)
      clear = at ? paintRange('sentence-pick', at) : null
      host.toggleAttribute('data-sentence-pick-over', Boolean(next))
    }
    // 卷面重新分页以后原来的位置落空，重新找。
    const observer = new MutationObserver(() => {
      rangeOf = domRangeLocator(source, host)
      ranges = new Map()
      light(null)
    })
    observer.observe(host, { childList: true, characterData: true, subtree: true })
    const sentenceAt = (event: MouseEvent) => {
      const paragraph = event.target instanceof Element ? event.target.closest('[data-paper-paragraph-id], [data-canonical-block-id]') : null
      if (!paragraph) return null
      return sentences.find(sentence => {
        const at = range(sentence)
        return at?.intersectsNode(paragraph) && [...at.getClientRects()].some(box => event.clientX >= box.left - NEAR_X && event.clientX <= box.right + NEAR_X
          && event.clientY >= box.top - NEAR_Y && event.clientY <= box.bottom + NEAR_Y)
      }) ?? null
    }
    const inPaper = (event: Event) => event.target instanceof Node && host.contains(event.target)
    const onMove = (event: PointerEvent) => { if (event.pointerType !== 'touch') light(inPaper(event) ? sentenceAt(event) : null) }
    const onPress = (event: Event) => {
      if (!inPaper(event)) return
      event.stopPropagation()
      if (event.type === 'mousedown') event.preventDefault()
    }
    const onClick = (event: MouseEvent) => {
      if (!inPaper(event)) {
        // 去点别的键了，就是不选了；那一下照常管用。
        if (event.target instanceof Element && event.target.closest('button, a') && !event.target.closest(KEEPS_PICKING)) cancel()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const hit = sentenceAt(event)
      if (!hit) return
      pick(hit)
      const second = (after: Event) => {
        if (!inPaper(after)) return
        after.stopImmediatePropagation()
        if (after.type !== 'pointerdown') after.preventDefault()
      }
      for (const type of [...PRESSES, 'click']) window.addEventListener(type, second, true)
      window.setTimeout(() => { for (const type of [...PRESSES, 'click']) window.removeEventListener(type, second, true) }, DOUBLE_MS)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancel()
        return
      }
      if (event.target instanceof Element && event.target.closest(OWN_KEYS)) return
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
      if ((!step && event.key !== 'Enter') || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      // 还没用键盘选到哪句，或者焦点在目录上：回车归那个键自己。
      if (!step && (!lit || (event.target instanceof Element && event.target.closest(KEEPS_PICKING)))) return
      event.preventDefault()
      event.stopPropagation()
      if (!step) {
        if (!event.repeat) pick(lit!)
        return
      }
      // 第一下从进来的那一篇、现在看得见的地方开始。
      const start = () => {
        const mine = sentences.filter(sentence => sentence.groupId === from && range(sentence))
        return mine.find(sentence => range(sentence)!.getBoundingClientRect().top >= host.getBoundingClientRect().top && range(sentence)!.getBoundingClientRect().top > 80) ?? mine[0]
      }
      const next = lit ? sentences[sentences.indexOf(lit) + step] : start()
      const at = next && range(next)
      if (!at) return
      light(next)
      setSpoken(next.sentence)
      scrollWordIntoBand(at)
    }
    host.setAttribute('data-sentence-pick', '')
    window.addEventListener('pointermove', onMove)
    window.addEventListener('click', onClick, true)
    window.addEventListener('keydown', onKey, true)
    for (const type of PRESSES) window.addEventListener(type, onPress, true)
    return () => {
      observer.disconnect()
      light(null)
      host.removeAttribute('data-sentence-pick')
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('keydown', onKey, true)
      for (const type of PRESSES) window.removeEventListener(type, onPress, true)
      setSpoken('')
    }
  }, [from, hostRef, sentences, source])
  return spoken
}
