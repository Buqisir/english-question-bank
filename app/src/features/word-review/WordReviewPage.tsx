import { useCallback, useEffect, useRef, useState } from 'react'
import { useCurrentUser } from '../../auth/AuthGate.tsx'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { fetchStudySession, saveStudyPrefs, type StudyCard, type StudyPrefs, type StudySession } from '../../services/wordReview.ts'
import { onStudyOutboxSent, OPEN_MODE_USER, pendingRecords, useUnsentCount } from '../../services/studyOutbox.ts'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { RowListSkeleton } from '../../shared-ui/RowListSkeleton.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useHistoryLayer } from '../listening-notebook/phone/historyLayer.ts'
import { planRun, resultOf, type StudyResult, type StudyRun } from './studyPlan.ts'
import { withoutAnswered } from './studyText.ts'
import { WordReviewHome } from './WordReviewHome.tsx'
import { WordReviewSettings } from './WordReviewSettings.tsx'
import { WordReviewStudy } from './WordReviewStudy.tsx'
import { WordReviewSummary } from './WordReviewSummary.tsx'
import { useStudyFiles } from './studyFiles.ts'
import { audioOf, useWordPlayer } from './wordPlayer.ts'
import '../listening-notebook/phone/listeningPhone.css'
import '../my-space/MySpacePage.css'
import './wordReview.css'

/**
 * 獭獭背词（BUB-405，Owner 2026-12-24 照原型点头）。原来的单词复习页并在这里，地址不变（view=word-review）。
 *
 * 首页给今天的一份；点「开始背」往里走一层（手机返回手势和「退出」是同一条路）：先复习，再一组五个学新词。
 * 作答只走学习记录待发箱，取到的这一份断网也能背完；次序和「改上一个」在 studyPlan.ts。
 */

/** 照首页画：标题、今天的卡、两行词书。 */
function HomeSkeleton() {
  return <div className="lphone word-study-home" aria-hidden="true">
    <Skeleton width={112} height={24} />
    <div className="lphone-today word-study-skeleton"><Skeleton width={96} height={20} /><Skeleton width={150} height={14} /><Skeleton width="100%" height={52} shape="block" /></div>
    <RowListSkeleton rows={2} detail padding="home" />
  </div>
}

type Trip = { id: number; run: StudyRun; result: StudyResult | null }

export function WordReviewPage({ shellNav, onBack }: { shellNav: AppTopbarNav; onBack: () => void }) {
  const userId = useCurrentUser()?.id ?? OPEN_MODE_USER
  const [session, setSession] = useState<StudySession | null>(null)
  const [failed, setFailed] = useState(false)
  const [trip, setTrip] = useState<Trip | null>(null)
  const [missed, setMissed] = useState<StudyCard[]>([])
  const [more, setMore] = useState<'idle' | 'busy' | 'failed'>('idle')
  const [settings, setSettings] = useState(false)
  const [prefsFailed, setPrefsFailed] = useState(false)
  const unsent = useUnsentCount(userId)
  const files = useStudyFiles()
  const player = useWordPlayer(files)
  const { stop, unlock } = player
  /** 这一轮做到哪了，出来时首页先照它减。 */
  const latest = useRef<StudyRun | null>(null)
  const reads = useRef(0)

  const load = useCallback(() => {
    const read = reads.current += 1
    return fetchStudySession(userId).then(result => {
      if (reads.current !== read) return
      setSession(result)
      setFailed(false)
      void ensurePaperFonts([result.reviews, result.newWords]).catch(() => {})
    }).catch(() => { if (reads.current === read) setFailed(true) })
  }, [userId])
  useEffect(() => { void load() }, [load])

  /** 把这一轮答过的从手上这份里去掉，只算一次。 */
  const takeAnswered = useCallback(() => {
    const run = latest.current
    if (!run) return
    latest.current = null
    reads.current += 1
    setSession(value => value && withoutAnswered(value, run))
    setMissed(value => [...new Map([...value, ...resultOf(run).missed].map(card => [card.senseKey, card])).values()])
  }, [])

  const layer = useHistoryLayer('word-study', () => {
    stop()
    takeAnswered()
    setTrip(null)
    setMore('idle')
    void load()
  })
  const { enter, leave } = layer
  // 做题时整页刷新：做到一半的那一份没了，已经答的都记着，回到首页重新取。
  const stale = layer.open && !trip
  useEffect(() => { if (stale) leave() }, [stale, leave])

  const start = useCallback((from: StudySession, reviews: readonly StudyCard[], newWords: readonly StudyCard[]) => {
    const cards = [...reviews, ...newWords]
    if (!cards.length) return
    unlock()
    // 录音和图先取好，路上断网也能背完。
    files.prepare(cards.flatMap(card => [card.image?.src, card.altImage?.src, audioOf(card, from.prefs.accent)]).filter(path => path != null))
    const run = planRun({ reviews, newWords })
    latest.current = run
    setMore('idle')
    setTrip({ id: Date.now(), run, result: null })
    enter()
  }, [enter, files, unlock])

  const onStep = useCallback((run: StudyRun) => { latest.current = run }, [])
  const onDone = useCallback((run: StudyRun) => {
    latest.current = run
    takeAnswered()
    setTrip(value => value && { ...value, result: resultOf(run) })
    window.scrollTo({ top: 0 })
  }, [takeAnswered])

  // 背完页要写明天几个：这一轮的作答都传到了再问服务器。没传完、没取到就不写，传到了再问。
  const asksTomorrow = Boolean(trip?.result && session && !session.tomorrow && !session.reviews.length && !session.newWords.length)
  useEffect(() => {
    if (!asksTomorrow) return
    let gone = false
    const ask = () => {
      fetchStudySession(userId).then(({ tomorrow }) => {
        if (gone || pendingRecords(userId).some(record => record.kind === 'review')) return
        setSession(value => value && { ...value, tomorrow })
      }).catch(() => {})
    }
    ask()
    const off = onStudyOutboxSent(userId, ask)
    return () => { gone = true; off() }
  }, [asksTomorrow, userId])

  const learnMore = () => {
    setMore('busy')
    // 先在这一下点击里开声音，取回来再开就晚了。
    unlock()
    fetchStudySession(userId, { more: true }).then(result => {
      reads.current += 1
      setSession(result)
      if (result.newWords.length) start(result, [], result.newWords)
      else setMore('idle')
    }).catch(() => setMore('failed'))
  }

  const savePrefs = (changes: Partial<StudyPrefs>) => {
    if (!session) return
    const before = session.prefs
    const show = (prefs: StudyPrefs) => setSession(value => value && { ...value, prefs })
    show({ ...before, ...changes })
    setPrefsFailed(false)
    saveStudyPrefs(changes).then(() => load()).catch(() => { show(before); setPrefsFailed(true) })
  }

  if (layer.open && trip && session) {
    return trip.result
      ? <WordReviewSummary result={trip.result} session={session} unsent={unsent} moreState={more} onClose={leave} onMore={learnMore}
        onContinue={() => start(session, session.reviews, session.newWords)} />
      : <WordReviewStudy key={trip.id} initial={trip.run} accent={session.prefs.accent} userId={userId} player={player} files={files} onStep={onStep} onDone={onDone} onExit={leave} />
  }

  return <div className="my-space-page">
    <AppTopbar {...shellNav} currentNav="my-space-section" pageTitle="獭獭背词" onBack={onBack} pageWidth="wide" />
    <main {...pageColumnProps('standard', 'word-study-shell')}>
      {failed && !session ? <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: () => { setFailed(false); void load() } }}>今天要背的词没有取到。</EmptyState>
        : <SkeletonGate pending={!session} label="正在取今天要背的词" skeleton={<HomeSkeleton />}>
          {session && <WordReviewHome session={session} missed={missed} unsent={unsent} moreState={more} onMore={learnMore}
            onStart={(reviews, newWords) => start(session, reviews, newWords)} onSettings={() => { setPrefsFailed(false); setSettings(true) }} />}
        </SkeletonGate>}
    </main>
    {settings && session && <WordReviewSettings prefs={session.prefs} failed={prefsFailed} onChange={savePrefs} onClose={() => setSettings(false)} />}
  </div>
}
