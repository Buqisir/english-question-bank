import { useCallback, useEffect, useRef, useState } from 'react'
import { clipPlayer } from '../paper-browse/clipPlayer'
import { paperName } from '../../../../shared/paper-title/shortPaperTitle.mjs'
import { refreshSession } from '../../auth/session'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { Check } from '../../icons'
import { Button } from '../../shared-ui/Button'
import { EmptyState } from '../../shared-ui/EmptyState'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { MySpaceBackLink } from '../my-space/MySpaceBackLink'
import { useUnsentCount } from '../../services/studyOutbox.ts'
import { answerReviewCard } from '../../services/wordReview.ts'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { Row, RowChevron, RowList, RowTag } from '../../shared-ui/Row'
import { RowListSkeleton } from '../../shared-ui/RowListSkeleton'
import { SkeletonGate } from '../../shared-ui/Skeleton'
import { ensurePaperFonts } from '../../shared-ui/papersurface/paperFontLoader'
import { NotebookError, readMistakeMaterial, type SaveDictation } from '../listening-notebook/api'
import { DictationPanel } from '../listening-notebook/DictationPanel'
import { MaterialPractice } from '../listening-notebook/MaterialPractice'
import { saveDictation } from '../listening-notebook/outbox'
import { isMaterialEntry, segmentHeading, type AnswerState, type MaterialEntry } from '../listening-notebook/practiceUnits'
import type { ListeningSentence } from '../../domain/listeningAnalysis'
import '../listening-notebook/listeningNotebook.css'
import { intervalText, readToday, recordAttempts, type MaterialRef, type Today, type TodayCard, type TodayItem } from './api'
import { PracticeScreen } from '../listening-notebook/phone/PracticeScreen'
import { useHistoryLayer, usePhone } from '../listening-notebook/phone/historyLayer'
import './listeningToday.css'
import '../listening-notebook/phone/listeningPhone.css'

/**
 * 今日听力（听力题本后续规划 E 部分，Owner 2026-12-10 同意）：每天固定三项，做完就结束。
 * 不打卡、不显示连续天数、不出红点、不发提醒；做完一项只在那一行打一个勾。
 * 三项都在这一页里做：点一行在下面展开练习，练的还是题本页的同一套（MaterialPractice、DictationPanel）。
 */

type Props = {
  userId: string | undefined
  shellNav: AppTopbarNav
  onBack: () => void
  onBrowse: () => void
}

const STEP_TITLE: Record<TodayItem['kind'], string> = { fresh: '新材料', dictation: '听写', replay: '重听' }

function materialLine(ref: MaterialRef) {
  const where = ref.questionNumbers ? segmentHeading(ref.segmentId, ref.questionNumbers) : segmentHeading(ref.segmentId, [])
  return [paperName(ref.paperId, ref.paperTitle), where].filter(Boolean).join(' · ')
}

function stepDetail(item: TodayItem) {
  if (item.kind === 'dictation') return item.doneCount ? `${item.target} 句，还剩 ${item.target - item.doneCount} 句` : `${item.target} 句到期，按记忆规律排的`
  if (item.kind === 'fresh') return item.reason.kind === 'weakest' ? `练「${item.reason.stemType.label}」· 没做过的一段` : '没做过的一段'
  return item.reason.kind === 'wrong' ? '上次错过的一段，遮住原文再听' : '很久没练的一段，遮住原文再听'
}

export function ListeningTodayPage({ userId, shellNav, onBack, onBrowse }: Props) {
  const [today, setToday] = useState<Today | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [open, setOpen] = useState<TodayItem['kind'] | null>(null)
  // 这一页上刚做完的（服务器下次读时也会算成做完）。
  const [doneHere, setDoneHere] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    readToday(userId, controller.signal).then(value => { if (!controller.signal.aborted) setToday(value) }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof NotebookError && error.status === 401) refreshSession()
      else setProblem('今日听力没读到。')
    })
    return () => controller.abort()
  }, [userId, attempt])

  const markDone = useCallback((kind: string) => setDoneHere(value => new Set(value).add(kind)), [])
  const unsent = useUnsentCount(userId)
  const items = today?.items ?? []
  const isDone = (item: TodayItem) => item.done || doneHere.has(item.kind)
  const remaining = items.filter(item => !isDone(item)).length
  const current = items.find(item => item.kind === open) ?? null

  // 手机：点开一项就是整屏做题，做完回到这三项。
  const phone = usePhone()
  const layer = useHistoryLayer('today-item')
  const leave = () => { setOpen(null); layer.leave() }
  // 听力首页点「开始练」过来：直接打开第一项没做的，不用再点一次「开始」。
  const [startNow, setStartNow] = useState(() => new URLSearchParams(window.location.search).get('start') === '1')
  const first = items.find(item => !isDone(item))
  if (startNow && today) {
    setStartNow(false)
    if (phone && first) setOpen(first.kind)
  }
  const { enter } = layer
  useEffect(() => {
    if (phone && open && !startNow && new URLSearchParams(window.location.search).get('start') === '1') {
      const url = new URL(window.location.href)
      url.searchParams.delete('start')
      window.history.replaceState(window.history.state, '', url)
      enter()
    }
  }, [phone, open, startNow, enter])
  const next = items.find(item => item !== current && !isDone(item))
  const finish = next ? { label: `接着${STEP_TITLE[next.kind]}`, onClick: () => { setOpen(next.kind); window.scrollTo({ top: 0 }) } }
    : { label: '今天的做完了', onClick: leave }
  if (phone && layer.open && current && today) return <PracticeScreen title={STEP_TITLE[current.kind]} progress={`${items.indexOf(current) + 1}/${items.length}`} onExit={leave}>
    <main>{current.kind === 'dictation'
      ? <TodayDictation userId={userId} cards={current.cards} onDone={() => markDone('dictation')} onClose={leave} finish={finish} />
      : <TodayMaterial key={current.kind} userId={userId} item={current} dayKey={today.dayKey} onChecked={() => markDone(current.kind)} finish={finish} />}</main>
  </PracticeScreen>

  return <div className="notebook-page listening-today-page">
    <AppTopbar {...shellNav} pageTitle="今日听力" onBack={onBrowse} onOpenMySpace={onBack} mySpaceHref="/?view=my-space&spaceSection=listening-notebooks" pageWidth="wide" />
    <main {...pageColumnProps('wide', 'notebook-shell listening-today')}>
      <div className="notebook-title-block">
        {shellNav.onOpenMySpace && <MySpaceBackLink onOpenHome={shellNav.onOpenMySpace} />}
      <div className="notebook-heading">
        <h1>今日听力</h1>
        {today && items.length > 0 && <p className="notebook-muted listening-today-status" role="status">
          {remaining ? `还剩 ${remaining} 项` : '今天的做完了'}
          <InfoButton question="这三项怎么挑的？" topic="今日听力">
            <p>新材料：按你最近最常错的问法，挑一段没做过的。</p>
            <p>听写：你听写过的原句，按记忆规律到期了就拿出来再写一次。</p>
            <p>重听：一段之前错过的材料，从头再做一遍，原文核对后才出现。</p>
            <p>每天就这几项，做完就结束。</p>
          </InfoButton>
        </p>}
      </div>
      {/* 练着的时候不出：听写对照那里自己会说，中途冒一行也会把正在写的往下推。 */}
      {unsent > 0 && !open && <p className="notebook-muted" role="status">还有 {unsent} 条学习记录没传上，联网后自动补传</p>}
      </div>
      {!userId && <Notice kind="info">登录后可以做今日听力</Notice>}
      <SkeletonGate pending={Boolean(userId) && !today && !problem} label="正在挑今天的材料" skeleton={<RowListSkeleton detail />}>
      {problem && <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: () => { setProblem(null); setAttempt(value => value + 1) } }}>{problem}</EmptyState>}
      {today && !items.length && <EmptyState scene="listening" action={{ label: '去选听力题', onClick: onBrowse }}>
        先做几段听力，这里会按你常错的地方挑题。
      </EmptyState>}
      {items.length > 0 && <RowList aria-label="今天的三项" className="listening-today-steps">
        {items.map(item => {
          const done = isDone(item)
          return <Row key={item.kind} data-today-step={item.kind} data-done={done || undefined} action={{
            kind: 'button', label: `${STEP_TITLE[item.kind]}${done ? '，做完了' : ''}`, expanded: open === item.kind,
            controls: 'listening-today-practice', onClick: () => { if (phone) { setOpen(item.kind); layer.enter() } else setOpen(value => value === item.kind ? null : item.kind) },
          }}>
            <span className="listening-today-step-text">
              <span className="notebook-row-title">{STEP_TITLE[item.kind]}</span>
              <span className="notebook-muted">{stepDetail(item)}</span>
              {item.kind !== 'dictation' && <span className="notebook-muted listening-today-step-source">{materialLine(item)}</span>}
            </span>
            {done && <span className="listening-today-done"><Check size={16} />做完了</span>}
            {(!open || phone) && item === items.find(entry => !isDone(entry)) ? <RowTag tone="accent">开始</RowTag> : <RowChevron expanded={open === item.kind} />}
          </Row>
        })}
      </RowList>}
      <div id="listening-today-practice">
        {!phone && current && today && (current.kind === 'dictation'
          ? <TodayDictation key={today.dayKey} userId={userId} cards={current.cards} onDone={() => markDone('dictation')} onClose={() => setOpen(null)} />
          : <TodayMaterial key={`${today.dayKey}:${current.kind}`} userId={userId} item={current} dayKey={today.dayKey}
            onChecked={() => markDone(current.kind)} />)}
      </div>
      </SkeletonGate>
    </main>
  </div>
}

/** 这一页的听写都记在这个账号名下（没登录看不到这一页的内容）。 */
function useSaveDictation(userId: string | undefined) {
  return useCallback<SaveDictation>((dictation, onUpdate) => saveDictation(userId, dictation, onUpdate), [userId])
}

function TodayMaterial({ userId, item, dayKey, onChecked, finish }: { finish?: { label: string; onClick: () => void }; userId: string | undefined; item: MaterialRef & { kind: string }; dayKey: string; onChecked: () => void }) {
  const [entries, setEntries] = useState<MaterialEntry[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [memory] = useState(() => new Map<string, AnswerState>())
  const audio = useRef<HTMLAudioElement | null>(null)
  const save = useSaveDictation(userId)

  useEffect(() => {
    const controller = new AbortController()
    readMistakeMaterial(item, controller.signal).then(result => {
      const playable = result.filter(isMaterialEntry)
      if (!playable.length || playable.length !== result.length) throw new Error('unplayable')
      setEntries(playable)
      void ensurePaperFonts(playable).catch(() => {})
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => { controller.abort(); audio.current?.pause() }
  }, [item])

  const onAudio = useCallback((node: HTMLAudioElement | null) => {
    if (audio.current !== node) audio.current?.pause()
    audio.current = node
  }, [])

  if (failed) return <Notice kind="error">这段暂时打不开，明天会换一段。</Notice>
  if (!entries) return <Notice kind="waiting">正在取这段材料</Notice>
  // 今天这一项单独记本机作答：重听的材料不带出上次选的答案，从作答开始。
  return <section className="notebook-practice listening-today-practice" aria-label={STEP_TITLE[item.kind as TodayItem['kind']]}>
    <MaterialPractice entries={entries} memory={memory}
      keyFor={entry => `eqb:listening-today:${JSON.stringify([dayKey, item.kind, entry.source.paperId, entry.source.questionId, entry.publication.publicationDigest])}`}
      onAudio={onAudio} finish={finish} audioBlocked={false} saveDictation={save}
      onChecked={(attempts, session) => { recordAttempts(userId, attempts, session); onChecked() }} />
  </section>
}

type CardMaterial = { sentence: ListeningSentence; entry: MaterialEntry }

function TodayDictation({ userId, cards, onDone, onClose, finish }: { userId: string | undefined; finish?: { label: string; onClick: () => void }; cards: TodayCard[]; onDone: () => void; onClose: () => void }) {
  const [index, setIndex] = useState(0)
  const card = cards[index]
  if (!card) return finish
    ? <EmptyState scene="listening" action={{ label: finish.label, onClick: finish.onClick }}>今天的听写做完了。</EmptyState>
    : <Notice kind="success">今天的听写做完了。</Notice>
  const next = () => {
    if (index + 1 >= cards.length) onDone()
    setIndex(value => value + 1)
  }
  return <section className="listening-today-dictation" aria-label="听写">
    <p className="notebook-muted">第 {index + 1} / {cards.length} 句 · {card.label}</p>
    <DictationCard key={card.id} userId={userId} card={card} onRated={next} onSkip={() => setIndex(value => value + 1)} onClose={onClose} />
  </section>
}

function DictationCard({ userId, card, onRated, onSkip, onClose }: { userId: string | undefined; card: TodayCard; onRated: () => void; onSkip: () => void; onClose: () => void }) {
  const [material, setMaterial] = useState<CardMaterial | null>(null)
  const [failed, setFailed] = useState(false)
  const [compared, setCompared] = useState(false)
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const [wide] = useState(() => window.matchMedia('(min-width: 900px)').matches)
  const started = useRef(0)
  const rated = useRef(false)
  const save = useSaveDictation(userId)

  useEffect(() => {
    const controller = new AbortController()
    started.current = performance.now()
    readMistakeMaterial(card.anchor, controller.signal).then(result => {
      const entry = result.find(item => item.source.questionId === card.anchor.questionId) ?? result[0]
      const sentence = entry?.material?.sentences?.find(item => item.id === card.anchor.sentenceId)
      if (!entry?.audio || !sentence) throw new Error('unavailable')
      setMaterial({ sentence, entry: entry as MaterialEntry })
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [card])

  useEffect(() => {
    if (!audio || !material) return
    const clip = clipPlayer(audio)
    // 这页没有播放条，只放一句：从媒体键恢复时没有句末，不让它往下放。
    clip.onOutsidePlay = () => audio.pause()
    clip.setSource(material.entry.audio)
    return () => clip.dispose()
  }, [audio, material])

  const onCompared = useCallback((value: boolean) => setCompared(value), [])

  function rate(rating: 'again' | 'good') {
    // 连点两下只算一次。
    if (rated.current) return
    rated.current = true
    answerReviewCard(userId, { cardId: card.id, rating, durationMs: Math.round(performance.now() - started.current) })
    onRated()
  }

  if (failed) return <Notice kind="error" action={{ label: '跳过这句', onClick: onSkip }}>这句的录音暂时打不开。</Notice>
  if (!material) return <Notice kind="waiting">正在取这句的录音</Notice>
  return <>
    <audio ref={setAudio} preload="none" hidden />
    <DictationPanel focus={!wide} backLabel="先不写了" audio={audio} activate={() => {}} defaultMode={wide ? 'sentence' : 'blanks'}
      target={{ sentence: material.sentence, questionNo: material.entry.question.questionNo, wrong: false,
        source: { paperId: card.anchor.paperId, questionId: card.anchor.questionId, sourceAssetVersion: material.entry.publication.sourceAssetVersion } }}
      save={save} onClose={onClose} onCompared={onCompared} />
    {compared && <div className={wide ? 'listening-today-rate' : 'listening-today-rate dictation-bar'} role="group" aria-label="这句记住了吗">
      <Button tone="strong" size={wide ? 'md' : 'pill'} onClick={() => rate('again')}>
        忘了<span className="notebook-muted"> · {intervalText(card.next.again)}</span></Button>
      <Button tone="primary" size={wide ? 'md' : 'pill'} onClick={() => rate('good')}>
        记得<span className="listening-today-rate-next"> · {intervalText(card.next.good)}</span></Button>
    </div>}
  </>
}
