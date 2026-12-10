import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '../../shared-ui/Button.tsx'
import { Surface } from '../../shared-ui/Surface.tsx'
import { useCurrentUser } from '../../auth/AuthGate.tsx'
import { ReviewCard } from '../../shared-ui/ReviewCard.tsx'
import { PronunciationButton } from '../../shared-ui/PronunciationButton.tsx'
import { ArrowLeft, ArrowUp, ArrowDown, ChevronRight } from '../../icons'
import {
  fetchWordReviewQueue,
  flushWordReviewAnswers,
  queueWordReviewAnswer,
  type IntervalLabel,
  type WordReviewCard,
} from '../../services/wordReview.ts'
import './wordReview.css'

/**
 * 单词复习（线程「做学生复习和多语言释义」，Owner 2026-12-10 定样式）。
 * 一张卡 = 一个义项 + 一句真题原句。认读卡：正面原句、目标词加粗，翻面看本文义；
 * 填空卡：原句挖掉目标词、给本文义和首字母，翻面核对。只有「忘了」「记得」两个键（FSRS Again / Good）。
 * 键盘沿用过生词：空格翻面，↑ 记得，↓ 忘了。作答先进本地待传队列，断网也能做完。
 * 释义现在只有中文；多语言释义进来后（第 4 步）再放语言菜单。
 */

const UI = {
  back: '生词本', done: '完成', flip: '看释义', flipCloze: '看答案', again: '忘了', good: '记得',
  origin: '回原卷看这一句', space: '空格', inSentence: '本句',
  doneTitle: (n: number) => `今天的 ${n} 张复习完了`,
  emptyTitle: '今天没有要复习的词',
  emptyHint: '在卷子里点词加进生词本，第二天就会出现在这里。',
  loadFailed: '复习卡没有加载出来',
  retry: '重试',
  pending: (n: number) => `还有 ${n} 条作答没传上，联网后自动补传`,
}

const UNIT = { minute: '分钟', hour: '小时', day: '天' } as const

function intervalText(label: IntervalLabel) {
  return `${label.value} ${UNIT[label.unit]}`
}

/** 先中文，没有就英文，再没有就随便一种；拿到的不是首选语言时标出来。 */
function pickGloss(card: WordReviewCard) {
  for (const lang of ['zh-Hans', 'en']) {
    if (card.glosses[lang]) return { text: card.glosses[lang], lang, fallback: lang !== 'zh-Hans' }
  }
  const [lang, text] = Object.entries(card.glosses)[0] ?? ['', '']
  return { text, lang, fallback: Boolean(lang) }
}

function newMutationId() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function WordReviewPage({
  onBack,
  onOpenOrigin,
  initialCards,
}: {
  onBack: () => void
  onOpenOrigin?: (paperId: string, groupId: string | null) => void
  /** 只给测试和截图用：直接给卡，不请求接口。 */
  initialCards?: WordReviewCard[]
}) {
  const userId = useCurrentUser()?.id ?? 'local'
  const [cards, setCards] = useState<WordReviewCard[] | null>(initialCards ?? null)
  const [loadError, setLoadError] = useState(false)
  const [position, setPosition] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [tally, setTally] = useState({ good: 0, again: 0 })
  const [unsent, setUnsent] = useState(0)
  const shownAt = useRef(0)

  const load = useCallback(() => {
    setLoadError(false)
    fetchWordReviewQueue()
      .then((result) => setCards(result.cards))
      .catch(() => setLoadError(true))
  }, [])

  useEffect(() => {
    // 上次没传完的作答先补传，再拉今天的队列，免得刚答过的卡又出来。
    if (initialCards) return
    void flushWordReviewAnswers(userId).finally(load)
  }, [initialCards, load, userId])

  useEffect(() => {
    const retry = () => { void flushWordReviewAnswers(userId).then(setUnsent) }
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [userId])

  // 每换一张卡记一下出卡时间，作答时算用时。
  useEffect(() => { shownAt.current = Date.now() }, [position, cards])

  const total = cards?.length ?? 0
  const finished = cards !== null && total > 0 && position >= total
  const card = cards && position < total ? cards[position] : null

  const answer = useCallback((rating: 'good' | 'again') => {
    if (!card) return
    const now = Date.now()
    queueWordReviewAnswer(userId, {
      clientMutationId: newMutationId(),
      cardId: card.id,
      rating,
      reviewedAt: new Date(now).toISOString(),
      durationMs: shownAt.current ? Math.min(now - shownAt.current, 10 * 60 * 1000) : undefined,
    })
    if (!initialCards) void flushWordReviewAnswers(userId).then(setUnsent)
    setTally((current) => ({ ...current, [rating]: current[rating] + 1 }))
    setPosition((current) => current + 1)
    setFlipped(false)
  }, [card, initialCards, userId])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!card || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === ' ' && !flipped) { event.preventDefault(); setFlipped(true) }
      else if (event.key === 'ArrowUp' && flipped) { event.preventDefault(); answer('good') }
      else if (event.key === 'ArrowDown' && flipped) { event.preventDefault(); answer('again') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [card, flipped, answer])

  const gloss = card ? pickGloss(card) : null
  const word = card ? card.sentence.slice(card.target.start, card.target.end) : ''
  const anchor = card?.source.anchor

  let body
  if (loadError) {
    body = (
      <Surface as="section" variant="sheet" padding="md" className="word-review-done" aria-label={UI.loadFailed}>
        <p className="word-review-done-title">{UI.loadFailed}</p>
        <div className="word-review-done-actions">
          <Button tone="primary" size="lg" onClick={load}>{UI.retry}</Button>
        </div>
      </Surface>
    )
  } else if (cards === null) {
    body = <p className="word-review-loading" aria-live="polite">加载中…</p>
  } else if (total === 0) {
    body = (
      <Surface as="section" variant="sheet" padding="md" className="word-review-done" aria-label={UI.emptyTitle}>
        <p className="word-review-done-title">{UI.emptyTitle}</p>
        <p className="word-review-done-hint">{UI.emptyHint}</p>
        <div className="word-review-done-actions">
          <Button tone="primary" size="lg" onClick={onBack}>{UI.back}</Button>
        </div>
      </Surface>
    )
  } else if (finished) {
    body = (
      <Surface as="section" variant="sheet" padding="md" className="word-review-done" aria-label="今天复习完了">
        <p className="word-review-done-title">{UI.doneTitle(total)}</p>
        <dl className="word-review-done-stats">
          <div><dt>{UI.good}</dt><dd>{tally.good}</dd></div>
          <div><dt>{UI.again}</dt><dd>{tally.again}</dd></div>
        </dl>
        {unsent > 0 ? <p className="word-review-done-hint">{UI.pending(unsent)}</p> : null}
        <div className="word-review-done-actions">
          <Button tone="primary" size="lg" onClick={onBack}>{UI.back}</Button>
        </div>
      </Surface>
    )
  } else if (card && gloss) {
    const glossLine = (
      <>
        <span lang={gloss.lang}>{gloss.text}</span>
        {gloss.fallback ? <span className="word-review-lang-tag">{gloss.lang}</span> : null}
      </>
    )
    body = (
      <ReviewCard
        label={`第 ${position + 1} 张`}
        sentence={card.sentence}
        target={card.target}
        hideTarget={card.kind === 'cloze' && !flipped}
        cue={card.kind === 'cloze' ? glossLine : undefined}
        source={card.source.label}
        back={flipped ? (
          <>
            <div className="word-review-head">
              <span className="word-review-headword" lang="en">{card.headword}</span>
              {word.toLowerCase() !== card.headword.toLowerCase()
                ? <span className="word-review-form" lang="en">{UI.inSentence} {word}</span> : null}
              <PronunciationButton label="" ipa={card.ipa} />
            </div>
            <p className="word-review-gloss">{glossLine}</p>
            {anchor?.paperId && onOpenOrigin ? (
              <button type="button" className="word-review-origin"
                onClick={() => onOpenOrigin(String(anchor.paperId), anchor.groupId ? String(anchor.groupId) : null)}>
                {UI.origin}<ChevronRight size={14} />
              </button>
            ) : null}
          </>
        ) : undefined}
      />
    )
  }

  return (
    <div className="word-review-page">
      <header className="word-review-bar">
        <Button tone="quiet" icon={<ArrowLeft size={16} />} onClick={onBack}>{UI.back}</Button>
        <span className="word-review-count" aria-live="polite">
          {finished ? UI.done : total > 0 ? `${position + 1} / ${total}` : ''}
        </span>
        <span />
      </header>
      <div className="word-review-progress" aria-hidden="true">
        <span style={{ width: `${total ? (Math.min(position, total) / total) * 100 : 0}%` }} />
      </div>

      <main className="word-review-stage">{body}</main>

      {card ? (
        <footer className="word-review-actions">
          {flipped ? (
            <>
              <Button tone="subtle" size="lg" className="word-review-again" onClick={() => answer('again')}>
                <span className="word-review-key-label">{UI.again}<kbd aria-hidden="true"><ArrowDown size={12} /></kbd></span>
                <span className="word-review-next">{intervalText(card.next.again)}</span>
              </Button>
              <Button tone="primary" size="lg" className="word-review-good" onClick={() => answer('good')}>
                <span className="word-review-key-label">{UI.good}<kbd aria-hidden="true"><ArrowUp size={12} /></kbd></span>
                <span className="word-review-next">{intervalText(card.next.good)}</span>
              </Button>
            </>
          ) : (
            <Button tone="primary" size="lg" className="word-review-flip" onClick={() => setFlipped(true)}>
              {card.kind === 'cloze' ? UI.flipCloze : UI.flip}<kbd aria-hidden="true">{UI.space}</kbd>
            </Button>
          )}
        </footer>
      ) : null}
    </div>
  )
}
