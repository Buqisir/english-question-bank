// 一张小卡（BUB-647）。电脑上是贴着标记的浮层（Popover），手机（≤640）是底部面板（DockedSheet），里面的内容同一份。
// 出处不给学生看。和题目有关的那句：讲评开着才给；讲评没开时只说第几题会用到，点了打开讲评。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { ReadingCard } from '../../../../../shared/reading-cards/cards.mjs'
import { CARD_MARK_SELECTOR } from '../../../shared-ui/cardMarkHost.ts'
import { ChevronRight, X } from '../../../icons'
import { Button } from '../../../shared-ui/Button.tsx'
import { DockedSheet } from '../../../shared-ui/DockedSheet.tsx'
import { Popover } from '../../../shared-ui/Popover.tsx'
import { PronunciationButton } from '../../../shared-ui/PronunciationButton.tsx'
import { readingCardPictureUrl } from '../../../services/readingCards.ts'
import { getDictionaryAudioSnapshot, playDictionaryClip, prepareDictionaryClip, stopDictionaryAudio, subscribeDictionaryAudio } from '../selection/dictionaryAudio.ts'
import { focusCardAnchor, liftAboveSheet } from './cardAnchor.ts'
import { ensureCardTitleFont } from './cardTitleFont.ts'
import { TRANSCRIPT_LEAF } from './transcriptCards.ts'
import './readingCards.css'

/** closed：讲评没开；hidden：投屏里这道题的答案还藏着；shown：讲评开着。 */
export type ReadingCardAnswerState = 'closed' | 'hidden' | 'shown'

/** 录音里的这一句：整卷录音的地址和起止秒。 */
export type ReadingCardSound = { url: string; start: number; end: number }

export type ReadingCardViewProps = {
  card: ReadingCard
  sound?: ReadingCardSound
  onSound?: () => void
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

/** 原声：放录音里的这一句，和词条页「听录音里怎么读」同一个键、同一个播放位。关卡就停。 */
function SoundKey({ sound, onSound }: { sound: ReadingCardSound; onSound?: () => void }) {
  const key = `card:${sound.url}:${sound.start}`
  const audio = useSyncExternalStore(subscribeDictionaryAudio, getDictionaryAudioSnapshot)
  const [failed, setFailed] = useState(false)
  useEffect(() => () => { if (getDictionaryAudioSnapshot().key === key) stopDictionaryAudio() }, [key])
  return <div className="reading-card-sound">
    <PronunciationButton label="原声" ipa={null} playback={{
      label: '听录音里的这一句',
      state: audio.key === key ? audio.state : 'idle',
      prepare: () => prepareDictionaryClip(sound.url, sound.start, sound.end),
      play: () => {
        setFailed(false)
        onSound?.()
        playDictionaryClip(sound.url, sound.start, sound.end, key).catch(() => setFailed(true))
      },
    }} />
    {failed && <span role="status">暂时无法播放</span>}
  </div>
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

export function ReadingCardView({ card, sound, onSound, anchor, narrow, projector, instant, answers, onOpenLecture, onClose }: ReadingCardViewProps) {
  // 录音稿里的卡放在讲评栏左边、和这一句对齐：不盖住正在看的录音稿。
  const line = anchor.closest<HTMLElement>('.listening-follow-line')
  const anchorRef = useMemo(() => ({ current: line ?? anchor }), [anchor, line])
  const closeRef = useRef(onClose)
  useEffect(() => { closeRef.current = onClose })
  const explained = answers === 'shown' || !card.testsThis

  useEffect(() => { void ensureCardTitleFont(card.title) }, [card.title])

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
      {sound
        ? <div className="reading-card-heading"><p className="reading-card-title" lang="en">{card.title}</p><SoundKey sound={sound} onSound={onSound} /></div>
        : <p className="reading-card-title" lang="en">{card.title}</p>}
      {explained && card.picture && <Picture picture={card.picture} />}
      {explained && card.concept && <p className="reading-card-text">{card.concept}</p>}
      {explained && card.here && <p className="reading-card-text">{card.leafKind === TRANSCRIPT_LEAF && <span className="reading-card-question-no">什么时候说</span>}{card.here}</p>}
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
    <Popover open anchorRef={anchorRef} label={label} placement={line ? 'left-start' : 'bottom-start'}
      onClose={reason => {
        onClose()
        if (line && reason === 'escape') requestAnimationFrame(() => focusCardAnchor(anchor, true))
      }} keepInView instant={instant}
      className={projector ? 'reading-card-popover reading-card-popover--projector' : 'reading-card-popover'}>
      {body}
    </Popover>
  )
}
