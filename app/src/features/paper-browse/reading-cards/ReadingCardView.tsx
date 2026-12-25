// 一张小卡（BUB-647）。电脑上是贴着标记的浮层（Popover），手机（≤640）是底部面板（DockedSheet），里面的内容同一份。
// 出处不给学生看。和题目有关的那句：讲评开着才给；讲评没开时只说第几题会用到，点了打开讲评。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReadingCard } from '../../../../../shared/reading-cards/cards.mjs'
import { CARD_MARK_SELECTOR } from '../../../shared-ui/cardMarkHost.ts'
import { ChevronRight, X } from '../../../icons'
import { Button } from '../../../shared-ui/Button.tsx'
import { DockedSheet } from '../../../shared-ui/DockedSheet.tsx'
import { Popover } from '../../../shared-ui/Popover.tsx'
import { ensurePaperFontRuns } from '../../../shared-ui/papersurface/paperFontLoader.ts'
import { readingCardPictureUrl } from '../../../services/readingCards.ts'
import { focusCardAnchor, liftAboveSheet } from './cardAnchor.ts'
import './readingCards.css'

/** closed：讲评没开；hidden：投屏里这道题的答案还藏着；shown：讲评开着。 */
export type ReadingCardAnswerState = 'closed' | 'hidden' | 'shown'

export type ReadingCardViewProps = {
  card: ReadingCard
  anchor: HTMLElement
  narrow: boolean
  /** 投屏：卡里的字跟讲评栏一起放大，后排看得清。 */
  projector: boolean
  instant: boolean
  answers: ReadingCardAnswerState
  /** 打开这道题的讲评；题组里找不到这道题时不给，只写字。 */
  onOpenLecture?: (keyboard: boolean) => void
  onClose: () => void
}

/** 标题下面的图（BUB-695）。先占好位置，图到了卡不跳；读不到就收掉，和没有图一样。只是装饰，读屏跳过。 */
function Picture({ picture }: { picture: string }) {
  const [broken, setBroken] = useState(false)
  if (broken) return null
  return <img className="reading-card-picture" src={readingCardPictureUrl(picture)} alt="" width={240} height={120} draggable={false} onError={() => setBroken(true)} />
}

function QuestionLine({ card, answers, onOpenLecture }: Pick<ReadingCardViewProps, 'card' | 'answers' | 'onOpenLecture'>) {
  if (card.questionNo === null) return null
  const uses = card.testsThis ? `第 ${card.questionNo} 题考的就是它` : `第 ${card.questionNo} 题会用到`
  if (answers === 'closed' && onOpenLecture) {
    return (
      <button type="button" className="reading-card-lecture" onClick={event => onOpenLecture(event.detail === 0)}>
        <span>{uses}，打开讲评</span>
        <ChevronRight size={16} aria-hidden />
      </button>
    )
  }
  if (answers === 'hidden') return <p className="reading-card-question">{uses}，显示答案后再看</p>
  return (
    <p className="reading-card-question">
      {answers === 'shown' && card.questionLine
        ? <><span className="reading-card-question-no">第 {card.questionNo} 题</span>{card.questionLine}</>
        : uses}
    </p>
  )
}

export function ReadingCardView({ card, anchor, narrow, projector, instant, answers, onOpenLecture, onClose }: ReadingCardViewProps) {
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor])
  const closeRef = useRef(onClose)
  useEffect(() => { closeRef.current = onClose })
  const explained = answers === 'shown' || !card.testsThis

  // 标题用卷面的宋体粗体。卷面只取自己用到的字，标题里别的汉字要另取，不然「硬水」两个字一粗一细。
  useEffect(() => { ensurePaperFontRuns([{ text: card.title, bold: true, italic: false }]).catch(() => {}) }, [card.title])

  // 关卡把焦点还给打开它的键。只有用键盘关的才画焦点框。
  const keyboardRef = useRef(false)
  useEffect(() => {
    const onKey = () => { keyboardRef.current = true }
    const onPointer = () => { keyboardRef.current = false }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
    }
  }, [])

  // 手机：标记在屏幕下半部时会被升起来的小卡盖住，把卷面往上挪到这一行露出来。
  useLayoutEffect(() => {
    if (narrow && anchor.matches(CARD_MARK_SELECTOR)) liftAboveSheet(anchor, document.querySelector('.reading-card-sheet'))
  }, [anchor, narrow])

  // 手机面板没有「点外面关」，这里补上；电脑浮层的标记滚出屏幕就关，不留一张没主的卡贴在边上。
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || event.target.closest('.reading-card-sheet') || anchor.contains(event.target)) return
      closeRef.current()
    }
    const onScroll = () => {
      const box = anchor.getBoundingClientRect()
      if (!anchor.isConnected || box.bottom < 0 || box.top > window.innerHeight) closeRef.current()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closeRef.current()
      requestAnimationFrame(() => focusCardAnchor(anchor, true))
    }
    if (narrow) {
      document.addEventListener('pointerdown', onDown, true)
      document.addEventListener('keydown', onKey)
    } else window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [anchor, narrow])

  const close = () => {
    onClose()
    // 下一帧再还焦点：手机上讲评面板这时才重新露出来，入口键在它里面。
    const keyboard = keyboardRef.current
    requestAnimationFrame(() => focusCardAnchor(anchor, keyboard))
  }
  const body = (
    <div className="reading-card">
      <div className="reading-card-head">
        <span className="reading-card-category">{card.category}</span>
        <Button tone="subtle" size="sm" className="reading-card-close" icon={<X size={16} />} label="关闭小卡" onClick={close} />
      </div>
      <p className="reading-card-title" lang="en">{card.title}</p>
      {explained && card.picture && <Picture picture={card.picture} />}
      {explained && card.concept && <p className="reading-card-text">{card.concept}</p>}
      {explained && card.here && <p className="reading-card-text">{card.here}</p>}
      <QuestionLine card={card} answers={answers} onOpenLecture={onOpenLecture} />
    </div>
  )
  const label = `${card.category}：${card.title}`
  if (narrow) {
    return createPortal(
      <DockedSheet label={label} snap="peek" snaps={['peek']} onSnapChange={() => {}} onDismiss={close}
        className="reading-card-sheet" peek={body} />,
      document.body,
    )
  }
  return (
    <Popover open onClose={onClose} anchorRef={anchorRef} label={label} placement="bottom-start" keepInView instant={instant}
      className={projector ? 'reading-card-popover reading-card-popover--projector' : 'reading-card-popover'}>
      {body}
    </Popover>
  )
}
