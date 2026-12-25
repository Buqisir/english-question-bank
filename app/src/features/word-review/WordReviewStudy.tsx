import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppTopbar } from '../../components/AppTopbar'
import { Check, ChevronRight } from '../../icons'
import { answerReviewCard, undoReviewAnswer, type StudyCard } from '../../services/wordReview.ts'
import type { ReviewAnswerMode, ReviewRating } from '../../services/studyOutbox.ts'
import { Button } from '../../shared-ui/Button.tsx'
import { ChoiceList, type ChoiceListItem } from '../../shared-ui/ChoiceList.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { GlossText, ReviewCard } from '../../shared-ui/ReviewCard.tsx'
import { preloadScene } from '../../shared-ui/sceneFiles.ts'
import { StickyActionBar } from '../../shared-ui/StickyActionBar.tsx'
import { UnitTrack } from '../../shared-ui/UnitTrack.tsx'
import { VolumeFeedbackIcon } from '../../icons/MotionIcons'
import { advance, comeBackText, currentTask, daysUntil, fillOptions, groupOf, mark, progressOf, skipKnown, type StudyRun } from './studyPlan.ts'
import type { StudyFiles } from './studyFiles.ts'
import { audioOf, ipaOf, useSoundState, type WordPlayer } from './wordPlayer.ts'

/** 答对以后停这么久再换下一个；点一下可以早走。 */
const NEXT_AFTER_MS = 600
/** 一张卡最多记十分钟：放下手机走开的不算。 */
const MAX_DURATION_MS = 10 * 60 * 1000
/** 「想不起来」也算答过，不是任何一个选项。 */
const NO_IDEA = 'none'

/** 上一次作答：退回去要用的那份进度，和发出去的编号（小测再问的没发过，是 null）。 */
type Answered = { before: StudyRun; mutationId: string | null }

function SourceLink({ card }: { card: StudyCard }) {
  const from = card.example?.from
  if (!from) return null
  const { paperId, groupId } = (from.anchor ?? {}) as { paperId?: string; groupId?: string }
  if (!paperId) return <span className="word-study-source">{from.label}</span>
  // 另开一页：背到一半去看原卷，回来还在这一张。
  return <a className="word-study-source" target="_blank" rel="noreferrer"
    href={`/?view=paper-browse&paperId=${encodeURIComponent(paperId)}${groupId ? `&focusGroupId=${encodeURIComponent(groupId)}` : ''}`}>
    {from.label}<ChevronRight size={14} aria-hidden="true" /></a>
}

export function WordReviewStudy({ initial, accent, userId, player, files, onStep, onDone, onExit }: {
  initial: StudyRun
  accent: 'uk' | 'us'
  userId: string
  player: WordPlayer
  files: StudyFiles
  /** 每走一步都报一次，中途退出时首页知道做到哪了。 */
  onStep: (run: StudyRun) => void
  onDone: (run: StudyRun) => void
  onExit: () => void
}) {
  const [run, setRun] = useState(initial)
  const [picked, setPicked] = useState<string | null>(null)
  const [flipped, setFlipped] = useState(false)
  /** 这一张刚答的；换到下一张时变成 last。 */
  const [answered, setAnswered] = useState<Answered | null>(null)
  const [last, setLast] = useState<Answered | null>(null)
  const [undo, setUndo] = useState<'idle' | 'busy' | 'failed' | 'refused'>('idle')
  const body = useRef<HTMLElement>(null)
  const shownAt = useRef(0)
  const thinkingMs = useRef<number | null>(null)

  const task = currentTask(run)!
  const { card, stage, ask } = task
  const clip = audioOf(card, accent)
  // 图取好了用手上那份；这一张画出来以后不再换，免得闪一下。
  const [picture, altPicture] = useMemo(() => [card.image, card.altImage].map(item => item && { ...item, src: files.urlOf(item.src) }), [card, files])
  const { play } = player
  const soundState = useSoundState(player)

  const group = useMemo(() => groupOf(run, task), [run, task])
  const { items, answer } = useMemo((): { items: ChoiceListItem[]; answer: string } => {
    if (ask === 'fill' || ask === 'cloze') return {
      items: fillOptions(card, group).map(word => ({ id: word, text: <span lang="en">{word}</span> })), answer: card.headword,
    }
    const choices = card.choices ?? []
    return { items: choices.map((choice, index) => ({ id: String(index), text: <span><GlossText text={choice.text} /></span> })), answer: String(choices.findIndex(choice => choice.right)) }
  }, [ask, card, group])

  const asksChoice = ask !== 'self' && stage !== 'teach'
  const right = asksChoice && picked === answer
  const missed = asksChoice && stage !== 'guess' && picked !== null && !right
  const moving = right && stage !== 'guess'

  // 换一张：记下出题时间，焦点回到题上；教的那页和听音题自己念一遍。
  useEffect(() => {
    shownAt.current = Date.now()
    thinkingMs.current = null
    body.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0 })
    if (clip && (stage === 'teach' || ask === 'listen')) play(clip)
  }, [run.at, clip, stage, ask, play])

  // 背完页的獭獭一开始就取好：到了就在，中途断网也有。
  useEffect(() => preloadScene('done'), [])

  const step = useCallback((next: StudyRun, from: Answered | null) => {
    onStep(next)
    if (!currentTask(next)) { onDone(next); return }
    setRun(next)
    setPicked(null)
    setFlipped(false)
    setAnswered(null)
    setLast(from)
    setUndo('idle')
  }, [onDone, onStep])

  const record = (rating: ReviewRating, answerMode: ReviewAnswerMode) => answerReviewCard(userId, {
    cardId: card.cardId, senseKey: card.senseKey, rating, answerMode,
    durationMs: Math.min(thinkingMs.current ?? Date.now() - shownAt.current, MAX_DURATION_MS),
  })

  /** 复习每次都记；新词只记小测第一次。 */
  const settle = (good: boolean, mode: 'choice' | 'self'): { run: StudyRun; answered: Answered } => {
    const mutationId = stage === 'review' ? record(good ? 'good' : 'again', mode)
      : task.again ? null : record(good ? 'good' : 'again', mode === 'self' ? 'self' : 'quiz')
    const next = mark(run, good ? 'right' : 'wrong')
    onStep(next)
    return { run: next, answered: { before: run, mutationId } }
  }

  const pick = (id: string) => {
    if (picked !== null) return
    setPicked(id)
    if (stage === 'guess') return
    const result = settle(id === answer, 'choice')
    setRun(result.run)
    setAnswered(result.answered)
  }
  const rate = (good: boolean) => {
    const result = settle(good, 'self')
    step(advance(result.run), result.answered)
  }
  const flip = () => { thinkingMs.current = Date.now() - shownAt.current; setFlipped(true) }
  const next = useCallback(() => step(advance(run), answered), [answered, run, step])
  /** 没有选项的新词翻开看过，等于教过了。 */
  const skipTeach = () => step(advance(advance(run)), null)
  const know = () => step(skipKnown(run), { before: run, mutationId: record('easy', 'known') })

  useEffect(() => {
    if (!moving) return
    const timer = window.setTimeout(next, NEXT_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [moving, next])

  const canUndo = last !== null && picked === null && !flipped && undo !== 'busy'
  const takeBack = async () => {
    if (!canUndo) return
    if (last.mutationId) {
      setUndo('busy')
      const status = await undoReviewAnswer(userId, last.mutationId)
      // 没撤成就留在这一张：原来那条联网后照样会发，再答一次会记成两次。
      if (status === 'failed') { setUndo('failed'); return }
      if (status === 'refused') { setUndo('refused'); setLast(null); return }
    }
    step(last.before, null)
  }

  // 键盘：1/2/3 选，空格翻面或往下走，← 忘了，→ 记得，Z 改上一个；↑ 记得、↓ 忘了是单词复习原来的。
  const onKey = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return
    const key = event.key
    // 用键盘走到某个键上按空格，是要按那个键。
    if (key === ' ' && event.target instanceof Element && event.target.matches('button:focus-visible, a:focus-visible')) return
    const yes = key === 'ArrowRight' || key === 'ArrowUp'
    const no = key === 'ArrowLeft' || key === 'ArrowDown'
    let act: (() => void) | null = null
    if (key === 'z' || key === 'Z') act = () => void takeBack()
    else if (asksChoice && picked === null) { const item = items[Number(key) - 1]; if (item) act = () => pick(item.id) }
    else if (moving || missed || stage === 'teach') { if (key === ' ' || yes) act = next }
    else if (stage === 'guess' && asksChoice) {
      if (right && yes) act = know
      else if (key === ' ' || (right ? no : yes)) act = next
    } else if (!flipped) { if (key === ' ') act = flip }
    else if (stage === 'guess') { if (yes || key === ' ') act = skipTeach }
    else if (yes) act = () => rate(true)
    else if (no) act = () => rate(false)
    if (!act) return
    event.preventDefault()
    act()
  }
  const keys = useRef(onKey)
  useEffect(() => { keys.current = onKey })
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keys.current(event)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [])

  const face = {
    headword: card.headword, pos: card.pos, ipa: ipaOf(card, accent), gloss: card.gloss, picture, sentence: card.example,
    source: <SourceLink card={card} />,
    playback: clip ? { play: () => play(clip), state: soundState } : undefined,
  }
  const undoKey = last ? <Button tone="subtle" size="lg" busy={undo === 'busy'} onClick={() => void takeBack()}>改上一个</Button> : <span />

  const gapLetters = ask === 'fill' || ask === 'cloze' ? Math.max(...items.map(item => item.id.length)) : 0
  let content: ReactNode
  let bar: ReactNode
  if (stage === 'teach') {
    content = <ReviewCard face="back" {...face} />
    const quiz = quizNext(run)
    bar = <Button tone="primary" size="pill" onClick={next}>{quiz ? `小测这 ${quiz} 个词` : '下一个词'}</Button>
  } else if (missed) {
    const wrong = ask === 'fill' || ask === 'cloze'
      ? { text: group.find(other => other.headword === picked)?.gloss, word: picked }
      : { text: card.choices?.[Number(picked)]?.text, word: card.choices?.[Number(picked)]?.fromHeadword }
    content = <ReviewCard face="back" {...face} note={picked !== NO_IDEA && wrong.text && wrong.word
      ? <>你选的「{wrong.text}」是 <b lang="en">{wrong.word}</b>。这轮末尾再问一次。</> : '没想起来没关系，这轮末尾再问一次。'} />
    bar = <Button tone="primary" size="pill" onClick={next}>下一个</Button>
  } else if (asksChoice) {
    content = <>
      {ask === 'fill' ? <ReviewCard face="blank" {...face} filled={right} gapLetters={gapLetters} picture={altPicture} />
        : ask === 'cloze' ? <ReviewCard face="blank" {...face} filled={right} gapLetters={gapLetters} picture={null} />
          : ask === 'listen' ? <button type="button" className="word-study-listen" aria-label="再听一遍" onClick={() => clip && play(clip)}>
            <span className="word-study-listen-disc"><VolumeFeedbackIcon size={30} state={soundState} /></span>
            <span>{picked === null ? '听发音，选意思' : <b lang="en">{card.headword}</b>}</span>
          </button>
            : <ReviewCard face="front" {...face} />}
      <ChoiceList items={items} answer={answer} picked={picked} onPick={pick} label={ask === 'fill' || ask === 'cloze' ? '选一个词填进去' : '选意思'} />
    </>
    bar = moving ? <p className="word-study-next" role="status"><Tick />{comeBackText(task.again ? 1 : daysUntil(card.nextIfGood))}</p>
      : picked === null ? <div className="word-study-quiet">{undoKey}
        <Button tone="strong" size="lg" onClick={() => stage === 'guess' ? next() : pick(NO_IDEA)}>{stage === 'guess' ? '不认识' : '想不起来'}</Button></div>
        : right ? <div className="word-study-pair">
          <Button tone="strong" size="pill" onClick={next}>学一下</Button>
          <Button tone="primary" size="pill" onClick={know}>早就认识</Button></div>
          : <Button tone="primary" size="pill" onClick={next}>学这个词</Button>
  } else if (!flipped) {
    content = <ReviewCard face="front" {...face} />
    bar = <div className="word-study-flip" data-undo={last ? '' : undefined}>{last && undoKey}<Button tone="primary" size="pill" onClick={flip}>看意思</Button></div>
  } else {
    content = <ReviewCard face="back" {...face} />
    // 没有选项的新词判不出猜没猜对，不给「早就认识」：都进小测。
    bar = stage === 'guess' ? <Button tone="primary" size="pill" onClick={skipTeach}>下一个词</Button> : <div className="word-study-pair">
      <Button tone="strong" size="pill" onClick={() => rate(false)}><span className="word-study-key">忘了<small>末尾再来</small></span></Button>
      <Button tone="primary" size="pill" onClick={() => rate(true)}><span className="word-study-key">记得<small>{comeBackText(task.again ? 1 : daysUntil(card.nextIfGood))}</small></span></Button>
    </div>
  }

  const progress = progressOf(run)
  return <div className="notebook-task word-study" onClick={moving ? next : undefined}>
    <AppTopbar user={null} onLogout={() => {}} pageWidth="wide"
      task={{ exitLabel: '退出', onExit, title: stage === 'review' ? '复习' : '学新词', progress: progress.label }} />
    <UnitTrack marks={progress.marks} current={progress.current} />
    <main ref={body} tabIndex={-1} key={`${run.at}-${missed}-${flipped}`} className="word-study-body" aria-label={progress.label}>
      {undo === 'failed' && <Notice kind="error">没撤成，联网后再点一次</Notice>}
      {undo === 'refused' && <Notice kind="info">上一个改不了了</Notice>}
      {content}
    </main>
    <StickyActionBar surface="paper" className="lphone-bar word-study-bar">{bar}</StickyActionBar>
  </div>
}

/** 下一步就是小测时，有几个词。 */
function quizNext(run: StudyRun) {
  const next = run.tasks[run.at + 1]
  return next?.stage === 'quiz' ? run.tasks.filter(task => task.part === next.part).length : 0
}

/** 勾自己画出来（160 ms）。 */
function Tick() {
  return <span className="word-study-tick"><Check size={16} aria-hidden="true" /></span>
}
