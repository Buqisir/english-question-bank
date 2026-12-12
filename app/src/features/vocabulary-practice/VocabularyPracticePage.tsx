import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { ArrowRight, Card, Check, RotateCcw, Volume } from '../../icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { useAudioIconState } from '../../hooks/useAudioIconState'
import { VolumeFeedbackIcon } from '../../icons/MotionIcons'
import { iconMotionInput } from '../../icons/motionInput'
import { Button } from '../../shared-ui/Button.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { InfoButton } from '../../shared-ui/InfoButton.tsx'
import { FirstUseTip, firstUseTipBody } from '../../shared-ui/FirstUseTip.tsx'
import { FIRST_USE_TIPS } from '../../shared-ui/firstUseTips.ts'
import { Skeleton } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { pageNavigationStartedAt } from '../../components/pageShellMotion.ts'
import type { VocabularySetDto } from '../../services/vocabulary'
import { getVocabularySet } from '../../services/vocabulary'
import {
  getVocabularyAudioPath,
  readVocabularyAudioAccent,
  type VocabularyAudioAccent,
} from '../vocabulary-listen/vocabularyAudioVariants'
import {
  createVocabularyMatchGame,
  isVocabularyMatchRoundComplete,
  selectVocabularyMatchCard,
  settleVocabularyMatch,
  splitVocabularyMatchRounds,
  type VocabularyMatchGameState,
} from './vocabularyMatchGame'
import './vocabularyPracticePage.css'
import { errorCopy } from '../shared/errorCopy.ts'

type VocabularyPracticePageProps = {
  setId: string
  onBackToSet: () => void
  shellNav: AppTopbarNav
}

const MATCH_CONFIRMATION_MS = 720
// 灰块画几张卡：一轮最多 10 对 = 20 张（rig 实量 10 个词 → 一轮 20 张，5 列 4 行）。
const SKELETON_CARD_COUNT = 20

/**
 * 翻牌页的灰块（等待第四轮，2026-11-15；原来是居中的卡片图标加「正在准备卡片…」）。
 * 照真页面画：用真页面同一套容器 class（标题区、轮次小卡、练习方式、牌桌），字的位置放灰块，
 * 牌桌上 20 张卡的位置放灰块。高度跟着同一套规则走，数据到了不跳。对读屏隐藏，那一句由外面的 status 说。
 */
function VocabularyPracticeSkeleton() {
  return (
    <div className="vocabulary-practice-skeleton" aria-hidden="true">
      <header className="vocabulary-practice-heading">
        <div>
          <h1><Skeleton width={100} height={16} /></h1>
          <p className="vocabulary-practice-set"><Skeleton width={120} height={12} /></p>
          <p><Skeleton width={320} height={12} /></p>
        </div>
        <div className="vocabulary-practice-round">
          <strong><Skeleton width={96} height={12} /></strong>
          <span><Skeleton width={80} height={10} /></span>
          {/* 真的那一行是 inline-flex（图标 + 字），没有行框的支撑；放一个零宽字符，让它和有字时一样高。 */}
          <small><Skeleton width={64} height={10} />{'\u200b'}</small>
        </div>
      </header>
      <section className="vocabulary-practice-board-section">
        <div className="vocabulary-match-board vocabulary-practice-skeleton-board">
          {Array.from({ length: SKELETON_CARD_COUNT }, (_, index) => (
            <div key={index} className="vocabulary-practice-skeleton-card"><Skeleton height="100%" /></div>
          ))}
        </div>
      </section>
    </div>
  )
}

export function VocabularyPracticePage({ setId, onBackToSet, shellNav }: VocabularyPracticePageProps) {
  const [vocabularySet, setVocabularySet] = useState<VocabularySetDto | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>(setId ? 'loading' : 'error')
  const [loadError, setLoadError] = useState(setId ? '' : '链接里没有生词组编号，请返回后重新打开趣味练习。')
  // 加载失败能不能重试、第几次加载（BUB-332：重试只重新取这一组，不刷新整页）。
  const [loadRetryable, setLoadRetryable] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  // 灰块走门槛（等待第四轮）：300ms 内什么都不出，出了至少留 500ms，这期间真牌桌（或出错那一段）先不换上。
  const openingPhase = useDelayedBusy(loadState === 'loading', { pendingSince: pageNavigationStartedAt(), minVisibleFromMount: true })
  const opening = loadState === 'loading' || openingPhase === 'waiting'
  const [roundIndex, setRoundIndex] = useState(0)
  const [game, setGame] = useState<VocabularyMatchGameState | null>(null)
  const [liveMessage, setLiveMessage] = useState('全部卡片已盖好。选第一张卡。')
  const [audioError, setAudioError] = useState('')
  const [accent, setAccent] = useState<VocabularyAudioAccent>(readVocabularyAudioAccent)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioRequestRef = useRef(0)
  const audioIcon = useAudioIconState()
  const matchTimerRef = useRef<number | null>(null)
  const boardRef = useRef<HTMLDivElement | null>(null)
  const completionActionRef = useRef<HTMLButtonElement | null>(null)
  const titleRef = useRef<HTMLDivElement | null>(null)

  const rounds = useMemo(
    () => splitVocabularyMatchRounds(vocabularySet?.entries ?? []),
    [vocabularySet],
  )
  const roundComplete = game ? isVocabularyMatchRoundComplete(game) : false
  const allComplete = roundComplete && roundIndex === rounds.length - 1

  useEffect(() => {
    let cancelled = false
    const audio = audioRef.current
    if (!setId) return () => { cancelled = true }
    getVocabularySet(setId)
      .then((nextSet) => {
        if (cancelled) return
        const nextRounds = splitVocabularyMatchRounds(nextSet.entries)
        if (!nextRounds.length) throw new Error('这个生词组里还没有可以练习的单词。')
        setVocabularySet(nextSet)
        setAccent(readVocabularyAudioAccent(nextSet.programId))
        setRoundIndex(0)
        setGame(createVocabularyMatchGame(nextRounds[0]))
        setLoadState('ready')
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setLoadState('error')
        const copy = errorCopy(error, { subject: '这个生词组' })
        setLoadError(copy.text)
        setLoadRetryable(copy.retryable)
      })
    return () => {
      cancelled = true
      if (matchTimerRef.current !== null) window.clearTimeout(matchTimerRef.current)
      audio?.pause()
    }
  }, [setId, loadAttempt])

  function clearMatchTimer() {
    if (matchTimerRef.current === null) return
    window.clearTimeout(matchTimerRef.current)
    matchTimerRef.current = null
  }

  function focusAfterMatch(nextState: VocabularyMatchGameState) {
    window.requestAnimationFrame(() => {
      if (isVocabularyMatchRoundComplete(nextState)) {
        completionActionRef.current?.focus()
      } else {
        boardRef.current?.querySelector<HTMLButtonElement>('[data-card-status="hidden"]')?.focus()
      }
    })
  }

  function playWord(entryId: string) {
    const entry = vocabularySet?.entries.find((item) => item.id === entryId)
    const audio = audioRef.current
    if (!entry || !audio) return
    const requestId = audioRequestRef.current + 1
    audioRequestRef.current = requestId
    setAudioError('')
    audio.pause()
    audio.currentTime = 0
    audio.src = getVocabularyAudioPath(entry, accent)
    audio.load()
    void audioIcon.play(audio, entryId).catch(() => {
      if (audioRequestRef.current !== requestId) return
      setAudioError(`${accent === 'american' ? '美音' : '英音'}暂时无法播放，可以继续配对。`)
    })
  }

  function selectCard(cardId: string) {
    if (!game) return
    const selection = selectVocabularyMatchCard(game, cardId)
    if (selection.outcome === 'ignored') return
    setGame(selection.state)
    if (selection.spokenEntryId) playWord(selection.spokenEntryId)

    if (selection.outcome === 'first') {
      setLiveMessage('已翻开第一张卡。选和它对应的另一张。')
    } else if (selection.outcome === 'mismatch') {
      setLiveMessage('这两张不匹配。再翻一张，会先盖回它们。')
    } else {
      const pairedCards = selection.state.cards.filter((card) => (
        card.id === selection.state.firstCardId || card.id === selection.state.secondCardId
      ))
      const pairedWord = pairedCards.find((card) => card.kind === 'word')
      const pairedMeaning = pairedCards.find((card) => card.kind === 'meaning')
      setLiveMessage(pairedWord && pairedMeaning
        ? `${pairedWord.label.trim()} 对应“${pairedMeaning.label.trim()}”。`
        : '配对正确。')
      clearMatchTimer()
      matchTimerRef.current = window.setTimeout(() => {
        setGame((current) => {
          if (!current) return current
          const settled = settleVocabularyMatch(current)
          focusAfterMatch(settled)
          return settled
        })
        matchTimerRef.current = null
      }, MATCH_CONFIRMATION_MS)
    }
  }

  function startRound(nextRoundIndex: number) {
    clearMatchTimer()
    const entries = rounds[nextRoundIndex]
    if (!entries) return
    audioRef.current?.pause()
    setRoundIndex(nextRoundIndex)
    setGame(createVocabularyMatchGame(entries))
    setAudioError('')
    setLiveMessage(`第 ${nextRoundIndex + 1} 轮已重新洗牌。选第一张卡。`)
    window.requestAnimationFrame(() => {
      boardRef.current?.querySelector<HTMLButtonElement>('[data-card-status="hidden"]')?.focus()
    })
  }

  return (
    <div className="vocabulary-practice-page">
      {/* 翻牌整页是一件连续的事：顶栏收成「← 返回生词组 · 趣味练习」（AppTopbar task，Owner 2026-12-07 定「任务中收起」）。 */}
      <AppTopbar variant="sub" pageTitle="趣味练习" {...shellNav} pageWidth="wide"
        task={{ exitLabel: '返回生词组', onExit: onBackToSet, title: '趣味练习' }} />
      <main {...pageColumnProps('wide', 'vocabulary-practice-shell')}>
        {opening && (
          <section className="vocabulary-practice-loading" role="status" aria-busy="true">
            <span className="visually-hidden">正在准备卡片</span>
            {openingPhase === 'waiting' && <VocabularyPracticeSkeleton />}
          </section>
        )}

        {!opening && loadState === 'error' && (
          <section className="vocabulary-practice-status" role="alert">
            <Card size={32} aria-hidden="true" />
            <h1>这组卡片没有加载成功</h1>
            <p>{loadError}</p>
            {loadRetryable && (
              <Button tone="strong" size="lg" onClick={() => { setLoadState('loading'); setLoadAttempt((n) => n + 1) }}>重试</Button>
            )}
            <Button tone={loadRetryable ? 'quiet' : 'strong'} size="lg" onClick={onBackToSet}>返回生词组</Button>
          </section>
        )}

        {!opening && loadState === 'ready' && vocabularySet && game && (
          <>
            <header className="vocabulary-practice-heading">
              <div>
                <div className="vocabulary-practice-title" ref={titleRef}>
                  <h1>翻牌消消乐</h1>
                  <InfoButton question={FIRST_USE_TIPS['match-game'].title} topic="翻牌消消乐玩法">{firstUseTipBody('match-game')}</InfoButton>
                  <FirstUseTip id="match-game" anchorRef={titleRef} when placement="right" />
                </div>
                <p className="vocabulary-practice-set">{vocabularySet.title}</p>
              </div>
              <div className="vocabulary-practice-round" aria-label={`第 ${roundIndex + 1} 轮，共 ${rounds.length} 轮，已配对 ${game.matchedPairCount} 对，共 ${game.totalPairCount} 对`}>
                <strong>第 {roundIndex + 1} / {rounds.length} 轮</strong>
                <span>已配对 {game.matchedPairCount} / {game.totalPairCount}</span>
                <small><Volume size={14} aria-hidden="true" />沿用{accent === 'american' ? '美音' : '英音'}</small>
              </div>
            </header>

            <section className={`vocabulary-practice-board-section${roundComplete ? ' is-complete' : ''}`} aria-labelledby="vocabulary-match-board-title">
              {/* 等待第五轮（2026-11-15）：原来写的 sr-only 全站没定义，这一行一直是看得见的大标题；改用 index.css 的 visually-hidden，只给读屏（牌桌的区域名）。 */}
              <h2 id="vocabulary-match-board-title" className="visually-hidden">单词配对卡片</h2>
              <div ref={boardRef} className="vocabulary-match-board">
                {game.cards.map((card, cardIndex) => {
                  const revealed = card.status === 'revealed'
                  const matched = card.status === 'matched'
                  const confirmingMatch = game.resolution === 'match'
                    && (card.id === game.firstCardId || card.id === game.secondCardId)
                  const longLabel = card.label.length > 22
                  return (
                    <button
                      key={card.id}
                      className={`vocabulary-match-card${revealed ? ' is-revealed' : ''}${confirmingMatch ? ' is-confirming-match' : ''}${matched ? ' is-matched' : ''}${longLabel ? ' has-long-label' : ''}`}
                      type="button"
                      {...iconMotionInput}
                      data-card-id={card.id}
                      data-card-kind={card.kind}
                      data-card-status={card.status}
                      disabled={matched}
                      tabIndex={matched ? -1 : 0}
                      aria-hidden={matched || undefined}
                      aria-label={revealed
                        ? `${card.kind === 'word' ? '英文' : '中文意思'}：${card.label}`
                        : `未翻开的卡片，第 ${cardIndex + 1} 张`}
                      onClick={() => selectCard(card.id)}
                    >
                      <span className="vocabulary-match-card-inner">
                        <span className="vocabulary-match-card-back" aria-hidden="true">
                          <Card size={32} />
                          <span>翻开</span>
                        </span>
                        <span className="vocabulary-match-card-face" aria-hidden="true">
                          {confirmingMatch && (
                            <span className="vocabulary-match-confirmation">
                              <Check size={14} />
                            </span>
                          )}
                          <small>{card.kind === 'word' ? '英文' : '中文意思'}</small>
                          <strong>{card.label}</strong>
                          {card.kind === 'word' && <VolumeFeedbackIcon size={16} state={audioIcon.stateFor(card.entryId)} />}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>

              <p className="vocabulary-practice-live" aria-live="polite">{liveMessage}</p>
              {audioError && <Notice kind="error" className="vocabulary-practice-audio-error">{audioError}</Notice>}

              {roundComplete && (
                <div className="vocabulary-practice-complete">
                  <Check size={32} aria-hidden="true" />
                  <div>
                    <h2>{allComplete ? '全部完成' : '本轮完成'}</h2>
                    {allComplete && <p>这组 {vocabularySet.entryCount} 个生词已经全部配对。</p>}
                  </div>
                  <div>
                    <Button tone="quiet" onClick={onBackToSet}>返回生词组</Button>
                    <Button
                      ref={allComplete ? completionActionRef : undefined}
                      tone={allComplete ? 'solid' : 'quiet'}
                      size={allComplete ? 'lg' : 'md'}
                      icon={<RotateCcw size={16} aria-hidden="true" />}
                      onClick={() => startRound(roundIndex)}
                    >
                      再玩一次
                    </Button>
                    {!allComplete && (
                      <Button ref={completionActionRef} tone="solid" size="lg" onClick={() => startRound(roundIndex + 1)}>
                        下一轮 <ArrowRight size={16} aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </main>
      <audio ref={audioRef} hidden preload="none" onError={() => setAudioError(`${accent === 'american' ? '美音' : '英音'}暂时无法播放，可以继续配对。`)} />
    </div>
  )

}
