import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { DockedSheetSnap } from '../../shared-ui/DockedSheet'
import { Notice } from '../../shared-ui/Notice'
import { findQuoteStart, listeningEvidenceMarks, spokenWords } from '../paper-browse/listeningEvidence'
import { ListeningSegmentPlayer, listeningPlayerSeekEvent, playListeningAudio } from '../paper-browse/ListeningSegmentPlayer'
import { sentencePlayback } from '../paper-browse/sentencePlayback'
import { materialHeading, type AnswerState, type MaterialEntry, type UnlockAnswers } from './practiceUnits'
import type { SimilarSeed } from './SimilarPractice'
import { MaterialAnswerView } from './MaterialAnswerView'
import { MaterialReviewView } from './MaterialReviewView'
import { MaterialUnlockView } from './MaterialUnlockView'
import { changedAnswers, initialMaterialPractice, materialPracticeReducer, playbackCapped, questionResult, type MaterialPracticeEvent } from './materialPracticeMachine'
import { readConnectedSpeech, type SaveDictation } from './api'
import type { ConnectedSpeechMarks } from '../../shared-ui/connectedSpeechMarkRules'

/**
 * 一段听力材料的练习（Owner 2026-12-07 定，第一步只做「做题 + 对照精听」）：
 * ① 听并作答：只有录音和题，不给原文，默认像考场一样整段只播一次（录音里该读两遍的本来就读两遍），
 *    可以打开「不限遍数」。
 * ② 解析对照：核对后原文自动出现。宽屏左题右稿；窄屏原文在底部停靠面板（DockedSheet）。
 *    点题，原文滚到它的证据句；「听原句」从证据句开始播；点原文里的「第 N 题」回到那道题。
 *
 * 结构（听力题本规划 D，2026-12-10）：状态和转移在 materialPracticeMachine.ts（纯函数），
 * 三个视图 MaterialAnswerView / MaterialUnlockView / MaterialReviewView 只管画；
 * 这里只做副作用：本机记作答、告诉页面（onAnswer / onChecked）、取分享页答案、控制录音。
 */


const WIDE = '(min-width: 900px)'

/** 从某一秒开始播，并告诉跟读原文这是一次跳转（它会重新跟上并滚过去）。 */
function playFrom(audio: HTMLAudioElement, seconds: number) {
  sentencePlayback(audio).seekWithLead(seconds)
  audio.dispatchEvent(new Event(listeningPlayerSeekEvent))
  playListeningAudio(audio)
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

/** 一次练习的编号和开始时间（数据底座按 id 去重）。 */
function newSession() {
  const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID()
    : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`
  return { id, startedAt: new Date().toISOString() }
}

/** 核对时这一次练习的情况（数据底座 practice_sessions；入口和题本由页面补）。 */
export type CheckedSession = {
  id: string
  startedAt: string
  /** 作答阶段从头播了几遍整段。 */
  plays: number
  /** 作答前已经看过讲评、答案或原文。 */
  revealed: boolean
  unlimited: boolean
  device: 'wide' | 'narrow'
}

function readAnswer(key: string, entry: MaterialEntry): AnswerState {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null')
    const revealed = saved?.revealed === true && new Date(saved.at).toDateString() === new Date().toDateString()
    if (entry.question.options.some(option => option.optionId === saved?.choice)) {
      return { choice: saved.choice, checked: saved.checked === true, ...(revealed && { revealed }) }
    }
    if (revealed) return { choice: null, checked: false, revealed }
  } catch { /* This browser may disable storage. */ }
  return { choice: null, checked: false }
}

export function MaterialPractice({ entries, keyFor, memory, onAnswer, onAudio, refreshAudio, audioBlocked, onChecked, similar, unlock, saveDictation, unitList, onNext, finish, onReview }: {
  entries: MaterialEntry[]
  keyFor: (entry: MaterialEntry) => string
  memory: Map<string, AnswerState>
  /** 自己的题本：每记一次作答告诉页面（换设备不丢，个人空间 N5）。选、核对、重做都会触发。 */
  onAnswer?: (entry: MaterialEntry, answer: AnswerState) => void
  onAudio: (node: HTMLAudioElement | null) => void
  refreshAudio?: () => void
  audioBlocked: boolean
  /** 核对答案时（不含「不作答直接看」）：每题选的字母，没选的是 null；session 是这一次练习。 */
  onChecked?: (attempts: { entry: MaterialEntry; choice: string | null }[], session: CheckedSession) => void
  /** 有错题时，在题目下面放「再练同类」。 */
  similar?: (seed: SimilarSeed) => ReactNode
  /** 分享页：答案、原文和讲评要交了作答才取（体检 S13）；没有「不作答直接看」。 */
  unlock?: UnlockAnswers
  /** 登录了才记听写结果（第三刀）；不给也能听写和对照。 */
  saveDictation?: SaveDictation
  /** 题单，作答时宽屏放在播放控制下面。 */
  unitList?: ReactNode
  /** 核对后去下一段；最后一段不给。 */
  onNext?: () => void
  /** 没有下一段时，核对后的主键去哪（手机）。 */
  finish?: { label: string; onClick: () => void }
  /** 讲评出来了（核对过，或不作答直接看）。 */
  onReview?: () => void
}) {
  const wide = useWide()
  const first = entries[0]
  const material = first.material?.segmentId === first.audio.segmentId ? first.material : null
  const sentences = material?.sentences
  const [state, dispatch] = useReducer(materialPracticeReducer, undefined, () => initialMaterialPractice(
    entries.map(entry => memory.get(keyFor(entry)) ?? readAnswer(keyFor(entry), entry)), newSession()))
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const [failed, setFailed] = useState(false)
  const reviewHint = useRef<HTMLSpanElement>(null)
  const locked = entries.some(entry => entry.answersHidden)
  const { phase, answers } = state

  function remember(index: number, next: AnswerState) {
    const key = keyFor(entries[index])
    memory.set(key, next)
    try { window.localStorage.setItem(key, JSON.stringify({ ...next, at: new Date().toISOString() })) } catch { /* Keep this attempt in memory. */ }
    onAnswer?.(entries[index], next)
  }

  // 作答变了的题写本机、告诉页面（选、核对、重做都会走到这里，和拆分前每次 remember 一样）。
  const savedAnswers = useRef(answers)
  useEffect(() => {
    const before = savedAnswers.current
    savedAnswers.current = answers
    for (const index of changedAnswers(before, answers)) remember(index, answers[index])
    // remember 只读 entries / keyFor / memory / onAnswer，这一段材料练习期间不变（换段会重新挂载）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answers])

  useEffect(() => { if (phase === 'review') onReview?.() }, [phase, onReview])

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
    const check = () => {
      if (audio.currentTime >= first.audio.endSeconds - 0.3) dispatch({ type: 'heardOnce' })
    }
    audio.addEventListener('timeupdate', check)
    audio.addEventListener('ended', check)
    return () => {
      audio.removeEventListener('timeupdate', check)
      audio.removeEventListener('ended', check)
    }
  }, [audio, phase, first.audio.endSeconds])

  // 作答阶段从头播一遍整段，记一遍（数据底座的 plays）。暂停后接着播不算。
  useEffect(() => {
    if (!audio || phase !== 'answer') return
    const count = () => { if (audio.currentTime <= first.audio.startSeconds + 1) dispatch({ type: 'played' }) }
    audio.addEventListener('play', count)
    return () => audio.removeEventListener('play', count)
  }, [audio, phase, first.audio.startSeconds])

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

  async function fetchAnswers(choices: readonly AnswerState[]) {
    if (!unlock) return true
    dispatch({ type: 'unlockStart' })
    try {
      await unlock(entries.map((entry, index) => ({ entry, optionId: choices[index].choice })))
      dispatch({ type: 'unlockDone' })
      return true
    } catch {
      dispatch({ type: 'unlockFailed' })
      return false
    }
  }

  // 听写记到这次核对的练习下（数据底座 listening_dictations.session_id）；这次挂上后没核对过（刷新回到解析）就不带。
  const checkedSession = useRef<string | null>(null)
  const saveInSession = useCallback<SaveDictation>((dictation, onUpdate) =>
    saveDictation!(checkedSession.current ? { ...dictation, sessionId: checkedSession.current } : dictation, onUpdate), [saveDictation])

  async function openReview(checking: boolean) {
    audio?.pause()
    if (locked && !(await fetchAnswers(answers))) return
    if (checking) {
      checkedSession.current = state.session.id
      onChecked?.(entries.map((entry, index) => ({
        entry, choice: entry.question.options.find(option => option.optionId === answers[index].choice)?.label ?? null,
      })), { ...state.session, unlimited: state.unlimited, device: wide ? 'wide' : 'narrow' })
    }
    dispatch({ type: 'openReview', checking })
    // 先看到答对几题，再往下看讲解。
    window.scrollTo({ top: 0 })
  }

  // 分享页刷新后停在解析（这段每题都核对过）：用本机记下的作答再取一次答案。
  const restoring = useRef(false)
  useEffect(() => {
    if (phase !== 'review' || !locked || !unlock || restoring.current) return
    restoring.current = true
    unlock(entries.map((entry, index) => ({ entry, optionId: answers[index].choice })))
      .catch(() => dispatch({ type: 'unlockFailed' }))
  }, [phase, locked, unlock, entries, answers])

  function redo() {
    audio?.pause()
    dispatch({ type: 'redo', session: newSession() })
  }

  // 这两个会进子组件 effect 的依赖，要稳定。
  const dictationCompared = useCallback((compared: boolean) => dispatch({ type: 'dictationCompared', compared }), [])
  const snapSheet = useCallback((snap: DockedSheetSnap) => dispatch({ type: 'snap', snap }), [])

  const selectEvent = (id: string): MaterialPracticeEvent =>
    ({ type: 'select', id, sentence: evidence[entries.findIndex(entry => entry.id === id)] })

  // 答案到手后（分享页要等服务器）停在第一道错题上；渲染时就地调整，不另起一轮 effect。
  if (state.focusWrong && !locked) {
    const wrong = entries.find((entry, index) => questionResult(entry, { ...answers[index], checked: true }) !== '对')
    dispatch({ type: 'focusWrongDone' })
    dispatch(selectEvent((wrong ?? first).id))
  }
  const shown = state

  function playEvidence(index: number) {
    const sentence = sentences?.[index]
    if (!audio || !sentence) return
    activate(audio)
    if (!wide) dispatch({ type: 'raiseSheet' })
    playFrom(audio, sentence.passes[0].start)
  }

  const player = <span hidden><ListeningSegmentPlayer source={refreshAudio ? undefined : first.audio}
    label={materialHeading(entries)} startSeconds={first.audio.startSeconds} endSeconds={first.audio.endSeconds}
    playerId={`material:${first.id}`} onActivate={() => {}} onPlayerAudio={attach} lecture /></span>

  if (failed && refreshAudio) return <Notice kind="error" action={{ label: '刷新题本', onClick: refreshAudio }}>录音暂不可用。</Notice>

  if (phase === 'answer') return <MaterialAnswerView entries={entries} state={shown} player={player} audio={audio}
    audioBlocked={audioBlocked} capped={playbackCapped(shown)} canSkip={!unlock} wide={wide} unitList={unitList} onActivate={activate}
    onPlaybackError={refreshAudio ? () => setFailed(true) : undefined}
    onToggleUnlimited={() => dispatch({ type: 'toggleUnlimited' })}
    onPick={(index, optionId) => dispatch({ type: 'pick', index, optionId })}
    onCheck={() => void openReview(true)} onSkip={() => void openReview(false)} />

  if (locked) return <MaterialUnlockView player={player} failed={shown.unlockFailed} onRetry={() => void fetchAnswers(answers)} />

  const missed = entries.findIndex((entry, index) => questionResult(entry, answers[index]) === '错' && !!entry.question.answer)
  const seedEntry = missed >= 0 ? entries[missed] : null
  const seedChoice = seedEntry?.question.options.find(option => option.optionId === answers[missed].choice)?.label ?? null
  const similarBlock = seedEntry && similar?.({ paperId: seedEntry.source.paperId, questionId: seedEntry.source.questionId, choice: seedChoice })

  return <MaterialReviewView entries={entries} state={shown} player={player} wide={wide} audio={audio} audioBlocked={audioBlocked}
    analyses={analyses} evidence={evidence} sentences={sentences} sentenceMarks={sentenceMarks} connected={connected} transcriptText={first.transcript}
    similarBlock={similarBlock} reviewHint={reviewHint} onActivate={activate} onRedo={redo} onNext={onNext} finish={finish}
    onToggleQuestion={id => dispatch(shown.selected === id ? { type: 'deselect' } : selectEvent(id))}
    onQuestionInTranscript={number => {
      const entry = entries.find(item => item.question.questionNo === number)
      if (entry) dispatch({ type: 'select', id: entry.id, sentence: undefined })
    }}
    onPlayEvidence={playEvidence}
    onStartDictation={id => {
      audio?.pause()
      dispatch({ type: 'startDictation', id, collapseSheet: !wide })
    }}
    onCloseDictation={() => dispatch({ type: 'closeDictation' })}
    onDictationCompared={dictationCompared} onSnap={snapSheet}
    saveDictation={saveDictation && saveInSession} />
}
