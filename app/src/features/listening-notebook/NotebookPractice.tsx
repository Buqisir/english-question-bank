import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { Button } from '../../shared-ui/Button'
import { Notice } from '../../shared-ui/Notice'
import { Row, RowList } from '../../shared-ui/Row'
import { Popover } from '../../shared-ui/Popover'
import { Surface } from '../../shared-ui/Surface'
import { ListeningSegmentPlayer, ListeningTransport } from '../paper-browse/ListeningSegmentPlayer'
import type { ReadyEntry, SharedNotebookEntry } from './api'
import { MaterialPractice } from './MaterialPractice'
import { isMaterialEntry, type AnswerState, type MaterialEntry, type PracticeUnit } from './practiceUnits'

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
    <span hidden><ListeningSegmentPlayer src={refreshAudio ? undefined : entry.audio.url} label={`第 ${entry.question.questionNo} 题`}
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

function NotebookPractice({ entry, answerKey, memory, audioBlocked, onAudio, refreshAudio }: {
  entry: SharedNotebookEntry
  answerKey: string
  memory: Map<string, AnswerState>
  audioBlocked: boolean
  onAudio: (node: HTMLAudioElement | null) => void
  refreshAudio?: () => void
}) {
  const { question } = entry
  const [response, setResponse] = useState(() => memory.get(answerKey) ?? readAnswer(answerKey, entry))
  const [showTranscript, setShowTranscript] = useState(false)
  const [showAnalysis, setShowAnalysis] = useState(false)
  const picked = question.options.find(option => option.optionId === response.choice)
  const ready = entry.availability === 'ready' ? entry : null

  function remember(next: AnswerState) {
    memory.set(answerKey, next)
    setResponse(next)
    try { window.localStorage.setItem(answerKey, JSON.stringify(next)) } catch { /* Keep this attempt in memory. */ }
  }

  return <>
    {entry.availability === 'changed' && <Notice kind="info">{entry.notice}</Notice>}
    {ready && (ready.audio ? !audioBlocked && <Segment key={ready.audio.url} entry={{ ...ready, audio: ready.audio }}
      onAudio={onAudio} refreshAudio={refreshAudio} />
      : <Notice kind="info">本题暂无可播放的音频片段</Notice>)}
    <fieldset className="notebook-choices">
      <legend className="notebook-paper" lang="en">{question.stem}</legend>
      {question.options.map(option => <label className="notebook-choice" key={option.optionId}>
        <input type="radio" name="notebook-answer" checked={response.choice === option.optionId}
          onChange={() => remember({ choice: option.optionId, checked: false })} />
        <span className="notebook-paper" lang="en">{option.label}. {option.text}</span>
      </label>)}
    </fieldset>
    <div className="notebook-controls">
      <Button tone="primary" disabled={!picked} onClick={() => remember({ ...response, checked: true })}>核对答案</Button>
      {ready?.transcript && <Button tone="strong" aria-expanded={showTranscript}
        onClick={() => setShowTranscript(value => !value)}>{showTranscript ? '收起原文' : '查看原文'}</Button>}
      {ready && <Button tone="strong" aria-expanded={showAnalysis}
        onClick={() => setShowAnalysis(value => !value)}>{showAnalysis ? '收起讲评' : '查看讲评'}</Button>}
    </div>
    {response.checked && picked && <Notice kind={question.answer === picked.label ? 'success' : 'info'}>
      {question.answer ? `作答${question.answer === picked.label ? '正确' : '有误'}。所选 ${picked.label}，参考答案 ${question.answer}。` : '本题暂无可核对的答案。'}
    </Notice>}
    {ready?.transcript && showTranscript && <section className="notebook-explanation" aria-label="听力原文">
      <p className="notebook-paper notebook-transcript" lang="en">{ready.transcript}</p>
    </section>}
    {ready && showAnalysis && <section aria-label="听力讲评"><QuestionAnalysis entry={ready} /></section>}
  </>
}

export function NotebookWorkspace({ units, current, answerKeyFor, memory, onChoose, onAudio,
  audioBlocked = false, refreshAudio, renderUnitActions, headingRef }: {
  units: readonly PracticeUnit[]
  current: PracticeUnit
  answerKeyFor: (item: SharedNotebookEntry) => string
  memory: Map<string, AnswerState>
  onChoose: (id: string) => void
  onAudio: (node: HTMLAudioElement | null) => void
  audioBlocked?: boolean
  refreshAudio?: () => void
  renderUnitActions?: (unit: PracticeUnit, row: number) => ReactNode
  headingRef?: Ref<HTMLHeadingElement>
}) {
  const index = units.findIndex(unit => unit.id === current.id)
  const lead = current.items[0]
  const paperTitle = lead.availability !== 'unavailable' ? lead.paperTitle : null
  const material = current.items.every(isMaterialEntry) ? current.items as MaterialEntry[] : null
  const [listOpen, setListOpen] = useState(false)
  const listButton = useRef<HTMLButtonElement>(null)
  // 题单收在顶上的浮层里（Owner 2026-12-07：左栏题单下面一大块空）。作答时练习区居中一栏，核对后左题右稿用满整宽。
  return <Surface as="section" variant="board" padding="md" className="notebook-practice" id="listening-practice" aria-labelledby="notebook-question">
    <header className="notebook-practice-head">
      <div>
        <h2 id="notebook-question" ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{current.title}</h2>
        <p className="notebook-muted">{[paperTitle, `第 ${index + 1} / ${units.length} 段`].filter(Boolean).join(' · ')}</p>
      </div>
      <Button tone="strong" ref={listButton} aria-expanded={listOpen} aria-haspopup="dialog"
        onClick={() => setListOpen(value => !value)}>题单 · {units.length} 段</Button>
    </header>
    <Popover open={listOpen} onClose={() => setListOpen(false)} anchorRef={listButton} label="题单" placement="bottom-end"
      className="notebook-unit-popover">
      <p className="notebook-muted">{units.length} 段 · {units.reduce((sum, unit) => sum + unit.items.length, 0)} 题</p>
      <RowList className="notebook-question-list" gapClick={false}>
        {units.map((unit, row) => {
          const first = unit.items[0]
          return <Row key={unit.id} aria-current={unit.id === current.id ? 'true' : undefined}
            data-notebook-item={unit.id} action={{ kind: 'button', label: unit.title,
              onClick: () => { setListOpen(false); onChoose(unit.id) }, controls: 'listening-practice' }}>
            <div className="notebook-row-title">
              <span>{unit.title}</span>
              {first.availability !== 'unavailable' && first.paperTitle && <span className="notebook-muted">{first.paperTitle}</span>}
            </div>
            {renderUnitActions?.(unit, row)}
          </Row>
        })}
      </RowList>
    </Popover>
    {material ? <MaterialPractice key={material.map(answerKeyFor).join('|')} entries={material} keyFor={answerKeyFor}
      memory={memory} onAudio={onAudio} refreshAudio={refreshAudio} audioBlocked={audioBlocked} />
      : lead.availability !== 'unavailable' && <NotebookPractice key={`${answerKeyFor(lead)}:${lead.availability}`} memory={memory}
        answerKey={answerKeyFor(lead)} entry={lead} onAudio={onAudio} audioBlocked={audioBlocked} refreshAudio={refreshAudio} />}
    <div className="notebook-controls notebook-turn">
      <Button tone="strong" disabled={index <= 0} onClick={() => onChoose(units[index - 1].id)}>上一段</Button>
      <Button tone="strong" disabled={index >= units.length - 1} onClick={() => onChoose(units[index + 1].id)}>下一段</Button>
    </div>
  </Surface>
}
