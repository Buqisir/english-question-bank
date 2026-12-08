import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Button } from '../../shared-ui/Button'
import { ChipToggle } from '../../shared-ui/Chip'
import { DockedSheet, type DockedSheetSnap } from '../../shared-ui/DockedSheet'
import { FirstUseTip, firstUseTipBody } from '../../shared-ui/FirstUseTip'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { findQuoteStart, listeningEvidenceMarks, spokenWords } from '../paper-browse/listeningEvidence'
import { ListeningSegmentPlayer, ListeningTransport, listeningPlayerSeekEvent, playListeningAudio } from '../paper-browse/ListeningSegmentPlayer'
import { ListeningSentenceFollow } from '../paper-browse/ListeningSentenceFollow'
import { materialHeading, type AnswerState, type MaterialEntry } from './practiceUnits'
import type { SimilarSeed } from './SimilarPractice'

/**
 * 一段听力材料的练习（Owner 2026-12-07 定，第一步只做「做题 + 对照精听」）：
 * ① 听并作答：只有录音和题，不给原文，默认像考场一样整段只播一次（录音里该读两遍的本来就读两遍），
 *    可以打开「不限遍数」。
 * ② 解析对照：核对后原文自动出现。宽屏左题右稿；窄屏原文在底部停靠面板（DockedSheet）。
 *    点题，原文滚到它的证据句；「听原句」从证据句开始播；点原文里的「第 N 题」回到那道题。
 */


const WIDE = '(min-width: 900px)'

/** 从某一秒开始播，并告诉跟读原文这是一次跳转（它会重新跟上并滚过去）。 */
function playFrom(audio: HTMLAudioElement, seconds: number) {
  audio.currentTime = seconds
  audio.dispatchEvent(new Event(listeningPlayerSeekEvent))
  return playListeningAudio(audio)
}

function useWide() {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(WIDE)
      query.addEventListener('change', notify)
      return () => query.removeEventListener('change', notify)
    },
    () => window.matchMedia(WIDE).matches,
    () => true,
  )
}

function readAnswer(key: string, entry: MaterialEntry): AnswerState {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null')
    if (entry.question.options.some(option => option.optionId === saved?.choice)) {
      return { choice: saved.choice, checked: saved.checked === true }
    }
  } catch { /* This browser may disable storage. */ }
  return { choice: null, checked: false }
}

export function MaterialPractice({ entries, keyFor, memory, onAudio, refreshAudio, audioBlocked, onChecked, similar }: {
  entries: MaterialEntry[]
  keyFor: (entry: MaterialEntry) => string
  memory: Map<string, AnswerState>
  onAudio: (node: HTMLAudioElement | null) => void
  refreshAudio?: () => void
  audioBlocked: boolean
  /** 核对答案时（不含「不作答直接看」）：每题选的字母，没选的是 null。 */
  onChecked?: (attempts: { entry: MaterialEntry; choice: string | null }[]) => void
  /** 有错题时，在题目下面放「再练同类」。 */
  similar?: (seed: SimilarSeed) => ReactNode
}) {
  const wide = useWide()
  const first = entries[0]
  const material = first.material?.segmentId === first.audio.segmentId ? first.material : null
  const sentences = material?.sentences
  const [answers, setAnswers] = useState(() => entries.map(entry => memory.get(keyFor(entry)) ?? readAnswer(keyFor(entry), entry)))
  const [phase, setPhase] = useState<'answer' | 'review'>(() => answers.every(answer => answer.checked) ? 'review' : 'answer')
  const [selected, setSelected] = useState<string | null>(null)
  const [unlimited, setUnlimited] = useState(false)
  const [heardOnce, setHeardOnce] = useState(false)
  const [snap, setSnap] = useState<DockedSheetSnap>('half')
  const [reviewedSentence, setReviewedSentence] = useState<{ index: number } | null>(null)
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const [failed, setFailed] = useState(false)
  const reviewHint = useRef<HTMLSpanElement>(null)

  const attach = useCallback((_: string, node: HTMLAudioElement | null) => {
    onAudio(node)
    setAudio(node)
  }, [onAudio])
  const activate = useCallback((node: HTMLAudioElement) => {
    // Assign the public clip only from a playback action.
    if (refreshAudio && !node.hasAttribute('src')) node.src = first.audio.url
  }, [first.audio.url, refreshAudio])

  // 整段播到头算听过一遍。
  useEffect(() => {
    if (!audio || phase !== 'answer') return
    const check = () => { if (audio.currentTime >= first.audio.endSeconds - 0.3) setHeardOnce(true) }
    audio.addEventListener('timeupdate', check)
    audio.addEventListener('ended', check)
    return () => {
      audio.removeEventListener('timeupdate', check)
      audio.removeEventListener('ended', check)
    }
  }, [audio, phase, first.audio.endSeconds])

  // 解析阶段：点了某题会把原文停在它的证据句上（暂停跟随）。一按播放就重新跟上正在读的句子，
  // 不然手机半屏里看到的是证据句，听到的却是开头，还得自己找「回到当前句」。
  useEffect(() => {
    if (!audio || phase !== 'review') return
    const refollow = () => audio.dispatchEvent(new Event(listeningPlayerSeekEvent))
    audio.addEventListener('play', refollow)
    return () => audio.removeEventListener('play', refollow)
  }, [audio, phase])

  const analyses = useMemo(() => entries.map(entry =>
    entry.analysis?.questionId === entry.source.questionId ? entry.analysis : null), [entries])
  const sentenceMarks = useMemo(() => material
    ? listeningEvidenceMarks(material, analyses.filter(analysis => analysis !== null)).sentenceMarks
    : undefined, [material, analyses])
  const evidence = useMemo(() => {
    const words = (sentences ?? []).map(({ en }) => spokenWords(en))
    return analyses.map(analysis => analysis ? findQuoteStart(spokenWords(analysis.evidence.quote), words) : undefined)
  }, [sentences, analyses])

  function remember(index: number, next: AnswerState) {
    const key = keyFor(entries[index])
    memory.set(key, next)
    try { window.localStorage.setItem(key, JSON.stringify(next)) } catch { /* Keep this attempt in memory. */ }
  }

  function pick(index: number, optionId: string) {
    const next = answers.map((answer, at) => at === index ? { choice: optionId, checked: false } : answer)
    remember(index, next[index])
    setAnswers(next)
  }

  function openReview(checking: boolean) {
    audio?.pause()
    if (checking) {
      const next = answers.map(answer => ({ ...answer, checked: answer.choice !== null }))
      next.forEach((answer, index) => remember(index, answer))
      setAnswers(next)
      onChecked?.(entries.map((entry, index) => ({
        entry, choice: entry.question.options.find(option => option.optionId === answers[index].choice)?.label ?? null,
      })))
    }
    const wrong = entries.find((entry, index) => {
      const choice = entry.question.options.find(option => option.optionId === answers[index].choice)
      return choice?.label !== entry.question.answer
    })
    selectQuestion((wrong ?? first).id)
    setSnap('half')
    setPhase('review')
  }

  function redo() {
    audio?.pause()
    const blank = entries.map(() => ({ choice: null, checked: false }))
    blank.forEach((answer, index) => remember(index, answer))
    setAnswers(blank)
    setHeardOnce(false)
    setSelected(null)
    setPhase('answer')
  }

  function selectQuestion(id: string) {
    setSelected(id)
    const index = evidence[entries.findIndex(entry => entry.id === id)]
    if (index !== undefined) setReviewedSentence({ index })
  }

  function playEvidence(index: number) {
    const sentence = sentences?.[index]
    if (!audio || !sentence) return
    activate(audio)
    if (!wide && snap === 'peek') setSnap('half')
    void playFrom(audio, sentence.passes[0].start).catch(() => {})
  }

  const capped = phase === 'answer' && !unlimited && heardOnce
  const picked = answers.filter(answer => answer.choice !== null).length
  const score = entries.filter((entry, index) =>
    entry.question.options.find(option => option.optionId === answers[index].choice)?.label === entry.question.answer).length

  const player = <span hidden><ListeningSegmentPlayer src={refreshAudio ? undefined : first.audio.url}
    label={materialHeading(entries)} startSeconds={first.audio.startSeconds} endSeconds={first.audio.endSeconds}
    playerId={`material:${first.id}`} onActivate={() => {}} onPlayerAudio={attach} lecture /></span>

  if (failed && refreshAudio) return <Notice kind="error" action={{ label: '刷新题本', onClick: refreshAudio }}>录音暂不可用。</Notice>

  if (phase === 'answer') return <div className="material-practice" data-phase="answer">
    {player}
    <Notice kind="info">先听，再选。核对后出原文。</Notice>
    {!audioBlocked && <div className="material-answer-player">
      <ListeningTransport audio={capped ? null : audio} onActivate={activate}
        onPlaybackError={refreshAudio ? () => setFailed(true) : undefined} />
      <div className="material-answer-player-meta">
        <span className="notebook-muted material-play-note">{capped ? '已按考场听完一遍，可以核对答案了' : '整段播一次'}
          {!capped && <InfoButton question="为什么只播一次？" topic="播放遍数">
            <p>和考场一样整段只播一次。要读两遍的材料，录音里本来就读了两遍。想多听就打开「不限遍数」。</p>
          </InfoButton>}</span>
        <ChipToggle pressed={unlimited} onClick={() => setUnlimited(value => !value)}>不限遍数</ChipToggle>
      </div>
    </div>}
    {entries.map((entry, index) => <fieldset key={entry.id} className="notebook-choices">
      <legend className="notebook-paper" lang="en">{entry.question.questionNo}. {entry.question.stem}</legend>
      {entry.question.options.map(option => <label className="notebook-choice" key={option.optionId}>
        <input type="radio" name={`material-answer-${entry.id}`} checked={answers[index].choice === option.optionId}
          onChange={() => pick(index, option.optionId)} />
        <span className="notebook-paper" lang="en">{option.label}. {option.text}</span>
      </label>)}
    </fieldset>)}
    <div className="notebook-controls material-answer-actions">
      <Button tone="primary" disabled={!picked} onClick={() => openReview(true)}>核对答案，看原文</Button>
      <span className="notebook-muted">{picked === entries.length ? `${entries.length} 题都选好了` : `已选 ${picked} / ${entries.length}`}</span>
      <Button tone="subtle" className="material-skip" onClick={() => openReview(false)}>不作答，直接看原文和解析</Button>
    </div>
  </div>

  const answered = answers.some(answer => answer.checked)
  const missed = entries.findIndex((entry, index) => {
    const mine = entry.question.options.find(option => option.optionId === answers[index].choice)
    return answers[index].checked && mine && entry.question.answer && mine.label !== entry.question.answer
  })
  const seedEntry = missed >= 0 ? entries[missed] : null
  const seedChoice = seedEntry?.question.options.find(option => option.optionId === answers[missed].choice)?.label ?? null
  const similarBlock = seedEntry && similar?.({ paperId: seedEntry.source.paperId, questionId: seedEntry.source.questionId, choice: seedChoice })
  const questions = <div className="material-review-questions">
    {entries.map((entry, index) => {
      const analysis = analyses[index]
      const mine = entry.question.options.find(option => option.optionId === answers[index].choice)
      const right = entry.question.answer
      const isSelected = selected === entry.id
      const result = !answers[index].checked || !mine ? '没作答' : mine.label === right ? '对' : '错'
      return <article key={entry.id} className="material-question" data-selected={isSelected || undefined}
        data-result={result === '对' ? 'right' : result === '错' ? 'wrong' : 'none'}>
        <button type="button" className="material-question-head" aria-expanded={isSelected}
          onClick={() => isSelected ? setSelected(null) : selectQuestion(entry.id)}>
          <span className="notebook-paper" lang="en">{entry.question.questionNo}. {entry.question.stem}</span>
          <span className="material-question-result">{result}</span>
        </button>
        <ul className="material-options">
          {entry.question.options.map(option => {
            const isRight = option.label === right
            const isMine = answers[index].checked && option.optionId === mine?.optionId
            return <li key={option.optionId} data-right={isRight || undefined} data-mine={isMine || undefined}>
              <span className="notebook-paper" lang="en">{option.label}. {option.text}</span>
              {isRight ? <span className="material-option-mark">正确答案</span>
                : isMine ? <span className="material-option-mark">你的选择</span> : null}
            </li>
          })}
        </ul>
        {isSelected && (analysis ? <div className="material-explanation">
          {evidence[index] !== undefined && sentences && <Button tone="strong" size="sm"
            onClick={() => playEvidence(evidence[index]!)}>听原句</Button>}
          <p>{analysis.reasonZh}</p>
          {analysis.distractors?.map(item => <p key={item.label} className="material-distractor">
            <b>{item.label} 项</b>：{item.explanationZh}</p>)}
          <p className="notebook-muted material-translation">
            <span>{analysis.stemTranslationZh}</span>
            {(['A', 'B', 'C'] as const).map(label => <span key={label}>{label} {analysis.optionTranslationsZh[label]}</span>)}
          </p>
        </div> : <Notice kind="info">讲评尚未发布</Notice>)}
      </article>
    })}
  </div>

  const transcript = sentences?.length
    ? <ListeningSentenceFollow sentences={sentences} marks={sentenceMarks} audio={audioBlocked ? null : audio}
      onActivate={activate} reviewedSentence={reviewedSentence}
      onQuestion={(number) => {
        const entry = entries.find(item => item.question.questionNo === number)
        if (entry) setSelected(entry.id)
      }} />
    : <>
      {!audioBlocked && <ListeningTransport audio={audio} onActivate={activate} />}
      {first.transcript && <p className="notebook-paper notebook-transcript" lang="en">{first.transcript}</p>}
    </>

  return <div className="material-practice" data-phase="review">
    {player}
    <div className="material-review-summary">
      <b>{answered ? `答对 ${score} / ${entries.length}` : '没作答，直接看解析'}</b>
      <span ref={reviewHint} className="material-review-hint">
        <InfoButton question="怎么对照？" topic="原文对照"><p>{firstUseTipBody('material-review')}</p></InfoButton>
      </span>

      <Button tone="strong" size="sm" onClick={redo}>重做这段</Button>
    </div>
    {/* 就地占一块，不浮起来：浮层会盖住手机底部原文面板的把手。 */}
    <FirstUseTip id="material-review" anchorRef={reviewHint} when variant="inline" />
    {wide ? <div className="material-review">
      <div className="material-review-main">{questions}{similarBlock}</div>
      <aside className="material-transcript" aria-label="原文对照">{transcript}</aside>
    </div> : <>
      {questions}
      {similarBlock}
      <DockedSheet label="原文对照" snap={snap} onSnapChange={setSnap} className="material-sheet"
        peek={snap === 'peek' && !audioBlocked ? <ListeningTransport audio={audio} onActivate={activate} /> : undefined}>
        <div className="material-transcript">{transcript}</div>
      </DockedSheet>
    </>}
  </div>
}
