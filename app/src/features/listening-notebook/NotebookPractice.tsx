import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { Check } from '../../icons'
import { Button } from '../../shared-ui/Button'
import { Notice } from '../../shared-ui/Notice'
import { Row, RowList } from '../../shared-ui/Row'
import { Popover } from '../../shared-ui/Popover'
import { Surface } from '../../shared-ui/Surface'
import { Toast } from '../../shared-ui/Toast'
import { ListeningSegmentPlayer, ListeningTransport } from '../paper-browse/ListeningSegmentPlayer'
import { pickListeningAudioSrc } from '../paper-browse/listeningAudioSource'
import { AddNotebookDialog, type NotebookSelection } from './AddNotebookDialog'
import { type DictationSave, type NotebookEntry, type ReadyEntry, type SharedNotebookEntry, type SimilarFocus, type SimilarMaterial } from './api'
import { MaterialPractice, type CheckedSession } from './MaterialPractice'
import { isMaterialEntry, materialHeading, type AnswerState, type MaterialEntry, type PracticeUnit, type UnlockAnswers } from './practiceUnits'
import { SimilarSuggestions } from './SimilarPractice'
import { shortPaperTitle } from '../../../../shared/paper-title/shortPaperTitle.mjs'
import { unitProgressLabel, unitProgressOf, type UnitProgress } from './unitProgress'
import { useTextWordLookup } from '../dictionary/useTextWordLookup'
import { sendAttempts, sendDictation, startListeningOutbox, type PracticeEntry } from './outbox'

const blankAnswer: AnswerState = { choice: null, checked: false }

function readAnswer(key: string, entry: SharedNotebookEntry): AnswerState {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null')
    if (entry.question.options.some(option => option.optionId === saved?.choice)) {
      return { choice: saved.choice, checked: saved.checked === true }
    }
  } catch { /* This browser may disable storage. */ }
  return blankAnswer
}

const activateAudio = () => {}

function Segment({ entry, onAudio, refreshAudio }: {
  entry: ReadyEntry & { audio: NonNullable<ReadyEntry['audio']> }
  onAudio: (node: HTMLAudioElement | null) => void
  refreshAudio?: () => void
}) {
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const [failed, setFailed] = useState(false)
  const player = useRef<HTMLDivElement>(null)
  const failureNotice = useRef<HTMLDivElement>(null)
  const focusFailure = useRef(false)
  const attach = useCallback((_: string, node: HTMLAudioElement | null) => {
    onAudio(node)
    setAudio(node)
  }, [onAudio])
  const activate = useCallback((node: HTMLAudioElement) => {
    // Assign the public clip only from a playback action.
    if (refreshAudio && !node.hasAttribute('src')) node.src = entry.audio.url
  }, [entry.audio.url, refreshAudio])
  const fail = useCallback(() => {
    focusFailure.current = player.current?.contains(document.activeElement) ?? false
    setFailed(true)
  }, [])
  useLayoutEffect(() => {
    if (failed && focusFailure.current) failureNotice.current?.focus()
  }, [failed])

  if (failed && refreshAudio) return <Notice kind="error" ref={failureNotice} tabIndex={-1}
    action={{ label: '刷新题本', onClick: refreshAudio }}>录音暂不可用。</Notice>

  return <div ref={player}>
    <span hidden><ListeningSegmentPlayer src={refreshAudio ? undefined : pickListeningAudioSrc(entry.audio)} fallbackSrc={refreshAudio ? undefined : entry.audio.url} label={`第 ${entry.question.questionNo} 题`}
      startSeconds={entry.audio.startSeconds} endSeconds={entry.audio.endSeconds} playerId={entry.id}
      onActivate={activateAudio} onPlayerAudio={attach} lecture /></span>
    <ListeningTransport audio={audio} onActivate={activate} onPlaybackError={refreshAudio ? fail : undefined} />
  </div>
}

function QuestionAnalysis({ entry }: { entry: ReadyEntry }) {
  const { analysis, material, question } = entry
  if (!analysis || analysis.questionId !== entry.source.questionId) return <Notice kind="info">讲评尚未发布</Notice>
  const translation = material?.segmentId === analysis.segmentId && material.questionIds.includes(entry.source.questionId)
    ? material.translationZh : null
  return <div className="notebook-explanation">
    <p>{analysis.stemTranslationZh}</p>
    <ul>{question.options.map(option => {
      const text = analysis.optionTranslationsZh[option.label as keyof typeof analysis.optionTranslationsZh]
      return text && <li key={option.optionId}>{option.label}. {text}</li>
    })}</ul>
    {analysis.evidence.quote && <blockquote className="notebook-paper" lang="en">{analysis.evidence.quote}</blockquote>}
    <p>{analysis.reasonZh}</p>
    {!!analysis.distractors?.length && <ul>{analysis.distractors.map(item => <li key={item.label}>{item.label}. {item.explanationZh}</li>)}</ul>}
    {translation && <details><summary>原文译文</summary><p>{translation}</p></details>}
  </div>
}

function NotebookPractice({ entry, answerKey, memory, onAnswer, audioBlocked, onAudio, refreshAudio, unlock }: {
  entry: SharedNotebookEntry
  answerKey: string
  memory: Map<string, AnswerState>
  onAnswer?: (entry: SharedNotebookEntry, answer: AnswerState) => void
  audioBlocked: boolean
  onAudio: (node: HTMLAudioElement | null) => void
  refreshAudio?: () => void
  unlock?: UnlockAnswers
}) {
  const { question } = entry
  const [response, setResponse] = useState(() => memory.get(answerKey) ?? readAnswer(answerKey, entry))
  const [showTranscript, setShowTranscript] = useState(false)
  const [showAnalysis, setShowAnalysis] = useState(false)
  const [unlocking, setUnlocking] = useState(false)
  const [unlockFailed, setUnlockFailed] = useState(false)
  const picked = question.options.find(option => option.optionId === response.choice)
  const ready = entry.availability === 'ready' ? entry : null
  // 分享页：答案、原文和讲评交了作答才取（体检 S13）。
  const locked = !!unlock && entry.answersHidden === true

  const fetchAnswers = useCallback(async (optionId: string) => {
    if (!unlock) return true
    setUnlocking(true)
    setUnlockFailed(false)
    try {
      await unlock([{ entry, optionId }])
      return true
    } catch {
      setUnlockFailed(true)
      return false
    } finally { setUnlocking(false) }
  }, [entry, unlock])

  // 刷新后这题已核对过：用本机记下的选项再取一次答案。
  const restoring = useRef(false)
  // 原文里选中一个词就查（獭獭词典，和卷面同一张词卡）。
  const transcriptRef = useRef<HTMLElement>(null)
  const wordLookup = useTextWordLookup({ hostRef: transcriptRef })
  useEffect(() => {
    if (!locked || !response.checked || !response.choice || restoring.current) return
    restoring.current = true
    void fetchAnswers(response.choice)
  }, [locked, response, fetchAnswers])

  async function check() {
    if (!picked) return
    if (locked && !(await fetchAnswers(picked.optionId))) return
    remember({ ...response, checked: true })
  }

  function remember(next: AnswerState) {
    memory.set(answerKey, next)
    setResponse(next)
    try { window.localStorage.setItem(answerKey, JSON.stringify({ ...next, at: new Date().toISOString() })) } catch { /* Keep this attempt in memory. */ }
    onAnswer?.(entry, next)
  }

  return <>
    {entry.availability === 'changed' && <Notice kind="info">{entry.notice}</Notice>}
    {ready && (ready.audio ? !audioBlocked && <Segment key={ready.audio.url} entry={{ ...ready, audio: ready.audio }}
      onAudio={onAudio} refreshAudio={refreshAudio} />
      : <Notice kind="info">本题暂无可播放的音频片段</Notice>)}
    <fieldset className="notebook-choices" disabled={unlocking}>
      <legend className="notebook-paper" lang="en">{question.stem}</legend>
      {question.options.map(option => <label className="notebook-choice" key={option.optionId}>
        <input type="radio" name="notebook-answer" checked={response.choice === option.optionId}
          onChange={() => remember({ choice: option.optionId, checked: false })} />
        <span className="notebook-paper" lang="en">{option.label}. {option.text}</span>
      </label>)}
    </fieldset>
    <div className="notebook-controls">
      <Button tone="primary" disabled={!picked} busy={unlocking} onClick={() => void check()}>核对答案</Button>
      {ready?.transcript && <Button tone="strong" aria-expanded={showTranscript}
        onClick={() => setShowTranscript(value => !value)}>{showTranscript ? '收起原文' : '查看原文'}</Button>}
      {ready && !locked && <Button tone="strong" aria-expanded={showAnalysis}
        onClick={() => setShowAnalysis(value => !value)}>{showAnalysis ? '收起讲评' : '查看讲评'}</Button>}
    </div>
    {unlockFailed && <Notice kind="error">没取到答案，可以再核对一次。</Notice>}
    {response.checked && picked && !locked && <Notice kind={question.answer === picked.label ? 'success' : 'info'}>
      {question.answer
        ? question.answer === picked.label ? `答对了，答案是 ${question.answer}。` : `选的是 ${picked.label}，答案是 ${question.answer}。`
        : '本题暂无可核对的答案。'}
    </Notice>}
    {ready?.transcript && showTranscript && <section ref={transcriptRef} className="notebook-explanation" aria-label="听力原文">
      <p className="notebook-paper notebook-transcript" lang="en">{ready.transcript}</p>
    </section>}
    {wordLookup}
    {ready && showAnalysis && <section aria-label="听力讲评"><QuestionAnalysis entry={ready} /></section>}
  </>
}

/**
 * 核对时记一笔作答，只给自己的题本、我的错题和再练同类用（分享页不记）：先进本机发件箱再发，
 * 断网时联网后补发；失败不打扰学生。一次核对是一次练习（session）。
 */
function recordAttempts(userId: string | undefined, entry: PracticeEntry, notebookId: string | undefined,
  attempts: { entry: MaterialEntry; choice: string | null }[], session: CheckedSession) {
  const lead = attempts[0]?.entry
  if (!lead) return
  sendAttempts(userId, {
    items: attempts.map(({ entry: item, choice }) => ({
      ...item.source, sourceAssetVersion: item.publication.sourceAssetVersion,
      publicationDigest: item.publication.publicationDigest, choice,
    })),
    session: {
      id: session.id, entry, paperId: lead.source.paperId, segmentId: lead.audio.segmentId,
      notebookId: entry === 'notebook' ? notebookId ?? null : null, startedAt: session.startedAt,
      checkedAt: new Date().toISOString(), plays: session.plays, unlimited: session.unlimited, device: session.device,
    },
  })
}

function rowPaperName(item: PracticeUnit['items'][number]) {
  return item.availability !== 'unavailable' && item.paperTitle ? shortPaperTitle(item.source.paperId, item.paperTitle) : null
}

function notebookSelectionOf(material: SimilarMaterial, trigger: HTMLButtonElement): NotebookSelection {
  const [lead] = material.entries
  return {
    paperId: lead.source.paperId, groupId: lead.source.groupId,
    sourceAssetVersion: lead.publication.sourceAssetVersion, publicationDigest: lead.publication.publicationDigest,
    questions: material.entries.map(entry => ({
      questionId: entry.source.questionId, questionNo: String(entry.question.questionNo), stem: entry.question.stem,
    })),
    preselectAll: true,
    trigger,
  }
}


export function NotebookWorkspace({ units, current, answerKeyFor, memory, onAnswer, onChoose, onAudio,
  audioBlocked = false, refreshAudio, renderUnitActions, headingRef, similar, single = false, unlock, progress, onUnitChecked, finish }: {
  units: readonly PracticeUnit[]
  current: PracticeUnit
  answerKeyFor: (item: SharedNotebookEntry) => string
  memory: Map<string, AnswerState>
  /** 自己题本里的题（不含临时的「再练同类」）每记一次作答都告诉页面，页面存到服务器。 */
  onAnswer?: (item: SharedNotebookEntry, answer: AnswerState) => void
  onChoose: (id: string) => void
  onAudio: (node: HTMLAudioElement | null) => void
  audioBlocked?: boolean
  refreshAudio?: () => void
  renderUnitActions?: (unit: PracticeUnit, row: number) => ReactNode
  headingRef?: Ref<HTMLHeadingElement>
  /** 自己的题本：核对时记作答，有错题时给「再练同类」。分享页不给。 */
  similar?: {
    userId: string | undefined
    /** 加入题本时默认选中的题本。 */
    notebookId?: string
    onItemsAdded?: (notebookId: string, items: NotebookEntry[]) => void
    /** trap：「我的错题」里只推同一类坑的新题。 */
    focus?: SimilarFocus
  }
  /** 只练这一段（我的错题点开一道）：不给题单和上一段 / 下一段。 */
  single?: boolean
  /** 分享页：答案、原文和讲评交了作答才从服务器取。 */
  unlock?: UnlockAnswers
  /** 自己的题本：每段材料练过几次、上次错几题（服务器进度，换设备不丢）。不给就不显示。 */
  progress?: ReadonlyMap<string, UnitProgress>
  /** 没有下一段时，核对后的主键去哪（手机）。 */
  finish?: { label: string; onClick: () => void }
  /** 自己题本里的一段核对了（不含临时的「再练同类」）。 */
  onUnitChecked?: (unit: PracticeUnit, attempts: { entry: MaterialEntry; choice: string | null }[], session: CheckedSession) => void
}) {
  const index = units.findIndex(unit => unit.id === current.id)
  const lead = current.items[0]
  const paperTitle = rowPaperName(lead)
  const material = current.items.every(isMaterialEntry) ? current.items as MaterialEntry[] : null
  const currentProgress = progress && unitProgressLabel(unitProgressOf(progress, current))
  // 题单：都是同一套卷时卷名只在头上写一次，混排时行里写短卷名。
  const onePaper = new Set(units.map(unit => unit.items[0].source.paperId)).size === 1
  const [listOpen, setListOpen] = useState(false)
  const listButton = useRef<HTMLButtonElement>(null)
  // 正在练的推荐材料（不进题本，换段就收起）。
  const [picked, setExtra] = useState<(SimilarMaterial & { entries: MaterialEntry[]; unitId: string }) | null>(null)
  const extra = picked?.unitId === current.id ? picked : null
  const choose = (id: string) => { setExtra(null); onChoose(id) }
  // 推荐材料的作答也按账号分开记（同一台设备换账号不串）。
  const similarAnswerKey = (entry: SharedNotebookEntry) => `eqb:listening-similar:${JSON.stringify([
    similar?.userId, entry.source.paperId, entry.source.questionId, entry.publication.publicationDigest])}`
  const [adding, setAdding] = useState<NotebookSelection | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  const similarBlock = similar && ((seed: Parameters<typeof SimilarSuggestions>[0]['seed']) =>
    <SimilarSuggestions seed={seed} focus={similar.focus} onPractise={material => { setExtra({ ...material, unitId: current.id }); window.scrollTo({ top: 0 }) }}
      onAdd={(material, trigger) => setAdding(notebookSelectionOf(material, trigger))} />)
  // 发件箱：进页面补发一次，之后恢复联网、回到前台时再补。
  const userId = similar?.userId
  useEffect(() => startListeningOutbox(userId), [userId])
  // 自己这段（题本或我的错题）和临时练的推荐材料分开记入口。
  const recordAs = (entry: PracticeEntry) => (attempts: { entry: MaterialEntry; choice: string | null }[], session: CheckedSession) =>
    recordAttempts(userId, entry, similar?.notebookId, attempts, session)
  const own = (attempts: { entry: MaterialEntry; choice: string | null }[], session: CheckedSession) => {
    recordAs(similar?.notebookId ? 'notebook' : 'mistakes')(attempts, session)
    onUnitChecked?.(current, attempts, session)
  }
  const saveDictation = similar ? (dictation: DictationSave) => sendDictation(userId, dictation) : undefined
  const unitRows = <RowList className="notebook-question-list" gapClick={false}>
    {units.map((unit, row) => {
      const last = progress && unitProgressOf(progress, unit)
      const paper = !onePaper && rowPaperName(unit.items[0])
      return <Row key={unit.id} aria-current={unit.id === current.id ? 'true' : undefined}
        data-notebook-item={unit.id} action={{ kind: 'button', label: unit.title,
          onClick: () => { setListOpen(false); choose(unit.id) }, controls: 'listening-practice' }}>
        <div className="notebook-row-title">
          <span>{unit.title}</span>
          {paper && <span className="notebook-muted">{paper}</span>}
        </div>
        {progress && <span className="notebook-unit-state" data-wrong={last?.lastWrongs ? true : undefined}>
          {!last?.sessions ? '没练过' : last.lastWrongs ? `上次错 ${last.lastWrongs} 题` : <><Check size={14} aria-hidden="true" />全对</>}</span>}
        {renderUnitActions?.(unit, row)}
      </Row>
    })}
  </RowList>
  const practise = (entries: MaterialEntry[], keyFor: (item: SharedNotebookEntry) => string) =>
    <MaterialPractice key={entries.map(keyFor).join('|')} entries={entries} keyFor={keyFor}
      memory={memory} onAnswer={keyFor === answerKeyFor ? onAnswer : undefined} onAudio={onAudio} refreshAudio={refreshAudio} audioBlocked={audioBlocked}
      onChecked={similar ? (keyFor === answerKeyFor ? own : recordAs('similar')) : undefined} similar={similarBlock || undefined} unlock={unlock}
      saveDictation={saveDictation} unitList={single ? undefined : <section className="material-console-list" aria-label="题单">{unitRows}</section>}
      finish={finish}
      onNext={!single && index < units.length - 1 ? () => { choose(units[index + 1].id); window.scrollTo({ top: 0 }) } : undefined} />
  // 题单收在顶上的浮层里（Owner 2026-12-07：左栏题单下面一大块空）。作答时练习区居中一栏，核对后左题右稿用满整宽。
  return <Surface as="section" variant="board" padding="md" className="notebook-practice" id="listening-practice" aria-labelledby="notebook-question">
    <header className="notebook-practice-head">
      <div>
        <h2 id="notebook-question" ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{current.title}</h2>
        <p className="notebook-muted">{[paperTitle, currentProgress].filter(Boolean).join(' · ')}</p>
      </div>
      {!single && <Button tone="strong" ref={listButton} aria-expanded={listOpen} aria-haspopup="dialog"
        onClick={() => setListOpen(value => !value)}>题单 {index + 1}/{units.length}</Button>}
    </header>
    <Popover open={listOpen} onClose={() => setListOpen(false)} anchorRef={listButton} label="题单" placement="bottom-end"
      className="notebook-unit-popover">
      <p className="notebook-muted">{[`${units.length} 段`, `${units.reduce((sum, unit) => sum + unit.items.length, 0)} 题`, onePaper && rowPaperName(units[0].items[0])].filter(Boolean).join(' · ')}</p>
      {unitRows}
    </Popover>
    {extra ? <>
      <div className="notebook-similar-bar">
        <Button tone="strong" size="sm" onClick={() => setExtra(null)}>{single ? '回到这道错题' : '回到题本'}</Button>
        <span><b>{similar?.focus === 'trap' ? '同坑新题' : '再练同类'}</b> · {[extra.paperTitle, materialHeading(extra.entries)].filter(Boolean).join(' · ')}</span>
        <Button tone="strong" size="sm" onClick={event => setAdding(notebookSelectionOf(extra, event.currentTarget))}>加入题本</Button>
      </div>
      {practise(extra.entries, similarAnswerKey)}
    </>
      : material ? practise(material, answerKeyFor)
      : lead.availability !== 'unavailable' && <NotebookPractice key={`${answerKeyFor(lead)}:${lead.availability}`} memory={memory}
        answerKey={answerKeyFor(lead)} entry={lead} onAnswer={onAnswer} onAudio={onAudio} audioBlocked={audioBlocked} refreshAudio={refreshAudio}
        unlock={unlock} />}
    {!single && <div className="notebook-controls notebook-turn">
      <Button tone="strong" disabled={index <= 0} onClick={() => choose(units[index - 1].id)}>上一段</Button>
      <Button tone="strong" disabled={index >= units.length - 1} onClick={() => choose(units[index + 1].id)}>下一段</Button>
    </div>}
    {similar && adding && <AddNotebookDialog selection={adding} defaultNotebookId={similar.notebookId}
      onClose={() => setAdding(null)} onAdded={setAdded} onItemsAdded={similar.onItemsAdded} />}
    {similar && <Toast kind="success" message={added} token={added} duration={4000} onClose={() => setAdded(null)} />}
  </Surface>
}
