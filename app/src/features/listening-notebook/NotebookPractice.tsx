import { useCallback, useState } from 'react'
import { Button } from '../../shared-ui/Button'
import { Notice } from '../../shared-ui/Notice'
import { ListeningSegmentPlayer, ListeningTransport } from '../paper-browse/ListeningSegmentPlayer'
import type { NotebookEntry, ReadyEntry } from './api'

type AnswerState = { choice: string | null; checked: boolean }
type ReadableEntry = Exclude<NotebookEntry, { availability: 'unavailable' }>
const blankAnswer: AnswerState = { choice: null, checked: false }

function readAnswer(key: string, entry: ReadableEntry): AnswerState {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null')
    if (entry.question.options.some(option => option.optionId === saved?.choice)) {
      return { choice: saved.choice, checked: saved.checked === true }
    }
  } catch { /* This browser may disable storage. */ }
  return blankAnswer
}

const activateAudio = () => {}

function Segment({ entry, onAudio }: { entry: ReadyEntry & { audio: NonNullable<ReadyEntry['audio']> }; onAudio: (node: HTMLAudioElement | null) => void }) {
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null)
  const attach = useCallback((_: string, node: HTMLAudioElement | null) => {
    onAudio(node)
    setAudio(node)
  }, [onAudio])
  return <>
    <span hidden><ListeningSegmentPlayer src={entry.audio.url} label={`第 ${entry.question.questionNo} 题`}
      startSeconds={entry.audio.startSeconds} endSeconds={entry.audio.endSeconds} playerId={entry.id}
      onActivate={activateAudio} onPlayerAudio={attach} lecture /></span>
    <ListeningTransport audio={audio} onActivate={activateAudio} />
  </>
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

export function NotebookPractice({ entry, answerKey, memory, audioBlocked, onAudio }: {
  entry: ReadableEntry
  answerKey: string
  memory: Map<string, AnswerState>
  audioBlocked: boolean
  onAudio: (node: HTMLAudioElement | null) => void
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
    {ready && (ready.audio ? !audioBlocked && <Segment entry={{ ...ready, audio: ready.audio }} onAudio={onAudio} />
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
