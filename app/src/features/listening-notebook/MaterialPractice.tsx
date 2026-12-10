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
import { materialHeading, type AnswerState, type MaterialEntry, type UnlockAnswers } from './practiceUnits'
import type { SimilarSeed } from './SimilarPractice'
import { DictationPanel } from './DictationPanel'
import { readConnectedSpeech, type DictationCauseInfo, type DictationSave } from './api'
import type { ConnectedSpeechMarks } from '../../shared-ui/connectedSpeechMarkRules'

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

export function MaterialPractice({ entries, keyFor, memory, onAudio, refreshAudio, audioBlocked, onChecked, similar, unlock, saveDictation }: {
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
  /** 分享页：答案、原文和讲评要交了作答才取（体检 S13）；没有「不作答直接看」。 */
  unlock?: UnlockAnswers
  /** 登录了才记听写结果（第三刀）；不给也能听写和对照。 */
  saveDictation?: (dictation: DictationSave) => Promise<{ id: string; cause: DictationCauseInfo }>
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
  // 正在听写哪道题的证据句：这时原文先遮住，对照完、收起后再露出来。
  const [dictating, setDictating] = useState<string | null>(null)
  const [dictationCompared, setDictationCompared] = useState(false)
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const [failed, setFailed] = useState(false)
  const reviewHint = useRef<HTMLSpanElement>(null)
  // 进解析后先停在第一道错题上；分享页要等答案取回来才知道哪道错。
  // 直接以解析打开（我的错题、回到做过的段）也先停在第一道错题上。
  const [focusWrong, setFocusWrong] = useState(() => phase === 'review')
  const [unlocking, setUnlocking] = useState(false)
  const [unlockFailed, setUnlockFailed] = useState(false)
  const locked = entries.some(entry => entry.answersHidden)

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

  // 看原文听：连读弱读层只在核对后（解析阶段）取；没标注的卷不显示这一层。
  const [connected, setConnected] = useState<ConnectedSpeechMarks | null>(null)
  const paperId = first.source.paperId
  const segmentId = first.audio.segmentId
  useEffect(() => {
    if (phase !== 'review' || !sentences?.length) return
    const controller = new AbortController()
    void readConnectedSpeech(paperId, segmentId, controller.signal).then(marks => {
      if (!controller.signal.aborted) setConnected(marks)
    })
    return () => controller.abort()
  }, [phase, paperId, segmentId, sentences])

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

  const fetchAnswers = useCallback(async (choices: readonly AnswerState[]) => {
    if (!unlock) return true
    setUnlocking(true)
    setUnlockFailed(false)
    try {
      await unlock(entries.map((entry, index) => ({ entry, optionId: choices[index].choice })))
      return true
    } catch {
      setUnlockFailed(true)
      return false
    } finally { setUnlocking(false) }
  }, [entries, unlock])

  async function openReview(checking: boolean) {
    audio?.pause()
    if (locked && !(await fetchAnswers(answers))) return
    if (checking) {
      const next = answers.map(answer => ({ ...answer, checked: answer.choice !== null }))
      next.forEach((answer, index) => remember(index, answer))
      setAnswers(next)
      onChecked?.(entries.map((entry, index) => ({
        entry, choice: entry.question.options.find(option => option.optionId === answers[index].choice)?.label ?? null,
      })))
    }
    setSelected(null)
    setFocusWrong(true)
    setSnap('half')
    setPhase('review')
  }

  // 分享页刷新后停在解析（这段每题都核对过）：用本机记下的作答再取一次答案。
  const restoring = useRef(false)
  useEffect(() => {
    if (phase !== 'review' || !locked || !unlock || restoring.current) return
    restoring.current = true
    unlock(entries.map((entry, index) => ({ entry, optionId: answers[index].choice })))
      .catch(() => setUnlockFailed(true))
  }, [phase, locked, unlock, entries, answers])

  function redo() {
    audio?.pause()
    const blank = entries.map(() => ({ choice: null, checked: false }))
    blank.forEach((answer, index) => remember(index, answer))
    setAnswers(blank)
    setHeardOnce(false)
    setSelected(null)
    setDictating(null)
    setPhase('answer')
  }

  function selectQuestion(id: string) {
    setSelected(id)
    const index = evidence[entries.findIndex(entry => entry.id === id)]
    if (index !== undefined) setReviewedSentence({ index })
  }

  // 答案到手后（分享页要等服务器）停在第一道错题上；渲染时就地调整，不另起一轮 effect。
  if (focusWrong && !locked) {
    setFocusWrong(false)
    const wrong = entries.find((entry, index) => {
      const choice = entry.question.options.find(option => option.optionId === answers[index].choice)
      return choice?.label !== entry.question.answer
    })
    selectQuestion((wrong ?? first).id)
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
    {entries.map((entry, index) => <fieldset key={entry.id} className="notebook-choices" disabled={unlocking}>
      <legend className="notebook-paper" lang="en">{entry.question.questionNo}. {entry.question.stem}</legend>
      {entry.question.options.map(option => <label className="notebook-choice" key={option.optionId}>
        <input type="radio" name={`material-answer-${entry.id}`} checked={answers[index].choice === option.optionId}
          onChange={() => pick(index, option.optionId)} />
        <span className="notebook-paper" lang="en">{option.label}. {option.text}</span>
      </label>)}
    </fieldset>)}
    {unlockFailed && <Notice kind="error">没取到答案，可以再核对一次。</Notice>}
    <div className="notebook-controls material-answer-actions">
      <Button tone="primary" disabled={!picked} busy={unlocking} onClick={() => void openReview(true)}>核对答案，看原文</Button>
      <span className="notebook-muted">{picked === entries.length ? `${entries.length} 题都选好了` : `已选 ${picked} / ${entries.length}`}</span>
      {!unlock && <Button tone="subtle" className="material-skip" onClick={() => void openReview(false)}>不作答，直接看原文和解析</Button>}
    </div>
  </div>

  if (locked) return <div className="material-practice" data-phase="review">
    {player}
    {unlockFailed
      ? <Notice kind="error" action={{ label: '重试', onClick: () => void fetchAnswers(answers) }}>没取到答案和原文。</Notice>
      : <Notice kind="waiting">正在取答案和原文</Notice>}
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
        {isSelected && dictating === entry.id && evidence[index] !== undefined && sentences
          ? <DictationPanel key={entry.id} audio={audioBlocked ? null : audio} activate={activate}
            defaultMode={wide ? 'sentence' : 'blanks'} save={saveDictation}
            onClose={() => setDictating(null)} onCompared={setDictationCompared}
            target={{ sentence: sentences[evidence[index]!], questionNo: entry.question.questionNo, wrong: result === '错',
              source: { paperId: entry.source.paperId, questionId: entry.source.questionId,
                sourceAssetVersion: entry.publication.sourceAssetVersion } }} />
          : isSelected && (analysis ? <div className="material-explanation">
          {evidence[index] !== undefined && sentences && <div className="material-evidence-actions">
            <Button tone="strong" size="sm" onClick={() => playEvidence(evidence[index]!)}>听原句</Button>
            <Button tone="strong" size="sm" onClick={() => {
              audio?.pause()
              if (!wide) setSnap('peek')
              setDictationCompared(false)
              setDictating(entry.id)
            }}>听写这句</Button>
          </div>}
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

  const dictatingNo = dictationCompared ? undefined : entries.find(entry => entry.id === dictating && entry.id === selected)?.question.questionNo
  const transcript = dictatingNo !== undefined
    ? <Notice kind="info">{`听写第 ${dictatingNo} 题的原句时，原文先遮住。`}</Notice>
    : sentences?.length
    ? <ListeningSentenceFollow sentences={sentences} marks={sentenceMarks} audio={audioBlocked ? null : audio}
      precision cues connected={connected ?? undefined}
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
