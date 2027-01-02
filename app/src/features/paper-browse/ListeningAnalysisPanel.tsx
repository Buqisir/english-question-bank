import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ListeningAnalysisV1, ListeningMaterialAnalysis } from '../../domain/listeningAnalysis'
import { ListeningTransport } from './ListeningSegmentPlayer'
import { ListeningSentenceFollow, scrollListeningTarget } from './ListeningSentenceFollow'
import { QuestionMark } from '../paper-intelligence/QuestionMark'
import { questionMarkRuns } from '../../../../shared/analysis/questionMarks.mjs'
import type { TranscriptLongSentences } from './long-sentences/TranscriptLongSentence.tsx'
import type { TranscriptCards } from './reading-cards/transcriptCards.ts'
import type { TranscriptVocab } from './listeningVocab.ts'
import { TranscriptVocabMarks } from './TranscriptVocabMarks.tsx'
import { evidenceMarkOptions, findQuoteStart, listeningEvidenceMarks, spokenWords } from './listeningEvidence'
import { FoldSection } from '../../shared-ui/FoldSection.tsx'

export function ListeningAnalysisPanel({ title, answers, analysis, groupQuestionIds, activeQuestionId, segments,
  segmentAudio, playback, onActivate, onReturnToPlayback, fontError, unavailable, answerHidden, onRevealAnswer, longSentences, longSwitch, cards, vocab, groupId }: {
  title: string
  answers: string | null
  analysis?: ListeningAnalysisV1
  groupQuestionIds: string[]
  activeQuestionId: string | null
  segments: readonly { segmentId: string; firstQuestionId: string; questionNumbers: readonly number[] }[]
  segmentAudio: Record<string, HTMLAudioElement | null>
  playback: { segmentId: string | null; audio: HTMLAudioElement } | null
  onActivate: (audio: HTMLAudioElement) => void
  onReturnToPlayback?: () => void
  fontError: string
  unavailable: string
  /** 投屏先藏后显：这道题答案还藏着吗。不给 = 不藏。 */
  answerHidden?: (questionId: string) => boolean
  onRevealAnswer?: (questionId: string) => void
  longSentences?: TranscriptLongSentences
  longSwitch?: ReactNode
  cards?: TranscriptCards
  /** 词汇显色（BUB-776）。 */
  vocab?: TranscriptVocab
  groupId?: string
}) {
  const answersId = useId()
  const [openAnswerSection, setOpenAnswerSection] = useState<string | null>(null)
  const answersOpen = openAnswerSection === title
  const allowed = new Set(groupQuestionIds)
  const materials = Object.values(analysis?.materials ?? {}).filter((material) =>
    material.questionIds.some((questionId) => allowed.has(questionId)))
  const material = activeQuestionId
    ? materials.find((item) => item.questionIds.includes(activeQuestionId))
    : materials[0]
  const segment = segments.find((item) => item.segmentId === material?.segmentId)
    ?? segments.find((item) => activeQuestionId
      ? item.questionNumbers.includes(Number(activeQuestionId.split(':').at(-1)))
      : allowed.has(item.firstQuestionId))
  const segmentId = segment?.segmentId ?? material?.segmentId
  const audio = playback && (!playback.segmentId || playback.segmentId === segmentId)
    ? playback.audio : segmentId ? segmentAudio[segmentId] : null
  const number = segmentId?.match(/^listening-text-(\d+)$/)?.[1]
  const numbers = material?.questionIds.map((id) => id.split(':').at(-1)) ?? segment?.questionNumbers ?? []
  const range = numbers.length > 1 && numbers.every((no, index) => Number(no) === Number(numbers[0]) + index)
    ? `${numbers[0]}–${numbers.at(-1)}` : numbers.join('、')
  const heading = [number && `第 ${number} 段`, range && `第 ${range} 题`].filter(Boolean).join(' · ')

  return <div className="listening-analysis-panel">
    {/* 组名在栏头（LecturePanelHead），这里只放全节答案。 */}
    {answers && <header className="listening-analysis-section-heading">
        <button type="button" className="listening-quiet-control" aria-expanded={answersOpen} aria-controls={answersId}
          onClick={() => setOpenAnswerSection(answersOpen ? null : title)}>全节答案</button>
        <p className="paper-browse-answer-row" id={answersId} hidden={!answersOpen}>{answers}</p>
    </header>}
    {onReturnToPlayback && playback?.segmentId && playback.segmentId !== segmentId
      && <button type="button" className="listening-quiet-control" onClick={onReturnToPlayback}>回到当前句</button>}
    {material && analysis ? <ListeningMaterial key={material.segmentId} {...{ material, analysis, allowed, heading, audio, onActivate, answerHidden, onRevealAnswer, longSentences, longSwitch, cards, vocab, groupId }} />
      : <>
        {heading && <h5>{heading}</h5>}
        {audio && <ListeningTransport audio={audio} onActivate={onActivate} />}
        {(fontError || unavailable) && <p className="paper-browse-lecture-empty" role={fontError ? 'alert' : undefined}>{fontError || unavailable}</p>}
      </>}
  </div>
}

function ListeningMaterial({ material, analysis, allowed, heading, audio, onActivate, answerHidden, onRevealAnswer, longSentences, longSwitch, cards, vocab, groupId }: {
  material: ListeningMaterialAnalysis
  analysis: ListeningAnalysisV1
  allowed: Set<string>
  heading: string
  audio?: HTMLAudioElement | null
  onActivate: (audio: HTMLAudioElement) => void
  answerHidden?: (questionId: string) => boolean
  onRevealAnswer?: (questionId: string) => void
  longSentences?: TranscriptLongSentences
  longSwitch?: ReactNode
  cards?: TranscriptCards
  vocab?: TranscriptVocab
  groupId?: string
}) {
  const [questionJump, setQuestionJump] = useState<{ number: number } | null>(null)
  const [reviewedSentence, setReviewedSentence] = useState<{ index: number } | null>(null)
  const materialRef = useRef<HTMLElement>(null)
  const questionsRef = useRef<HTMLDivElement>(null)
  const questions = material.questionIds.filter((id) => allowed.has(id)).map((id) => analysis.questions[id]).filter(Boolean)
  const sentenceWords = (material.sentences ?? []).map(({ en }) => spokenWords(en))
  // 投屏时还藏着答案的题，录音稿里不画它的依据。
  // 投屏且这段还有题没显答：中文概述会说出答案，录音稿和译文也是，先收着；老师放完录音再点「显示录音稿」。
  const answersPending = Boolean(answerHidden && questions.some((question) => answerHidden(question.questionId)))
  const [transcriptOpen, setTranscriptOpen] = useState(false)
  const transcriptCollapsed = answersPending && !transcriptOpen
  const { ranges, sentenceMarks } = listeningEvidenceMarks(material,
    answerHidden ? questions.filter((question) => !answerHidden(question.questionId)) : questions)

  useLayoutEffect(() => {
    materialRef.current?.closest('.paper-browse-lecture-panel')?.scrollTo({ top: 0, behavior: 'instant' })
  }, [])

  useLayoutEffect(() => {
    if (!questionJump) return
    const question = questionsRef.current?.querySelector<HTMLDetailsElement>(`[data-question-number="${questionJump.number}"]`)
    if (!question) return
    question.open = true
    question.querySelector('summary')?.focus({ preventScroll: true })
    scrollListeningTarget(question, 'start')
  }, [questionJump])

  return <section className="listening-analysis-material" ref={materialRef}>
    <header className="listening-analysis-intro">
      <h5>{heading}</h5>
      {!answersPending && <p className="listening-analysis-summary">{material.summaryZh}</p>}
    </header>
    <ListeningSentenceFollow sentences={material.sentences} marks={sentenceMarks} audio={audio} onActivate={onActivate}
      onQuestion={(number) => setQuestionJump({ number })} reviewedSentence={reviewedSentence} longSentences={longSentences} longSwitch={longSwitch} cards={cards}
      renderLookup={vocab && !transcriptCollapsed ? host => <TranscriptVocabMarks hostRef={host} sentences={material.sentences ?? []} vocab={vocab} segmentId={material.segmentId} groupId={groupId} /> : undefined}
      transcriptCollapsed={transcriptCollapsed} onShowTranscript={() => setTranscriptOpen(true)}>
      {!material.sentences?.length && transcriptCollapsed && <section className="listening-transcript listening-transcript-plain">
        <h6>录音稿</h6>
        <button type="button" className="listening-quiet-control" onClick={() => setTranscriptOpen(true)}>显示录音稿</button>
      </section>}
      {!material.sentences?.length && !transcriptCollapsed && <section className="listening-transcript listening-transcript-plain">
        <h6>录音稿</h6>
        <p className="listening-analysis-summary">本段可整段播放</p>
        <p lang="en">{questionMarkRuns(material.transcript, ranges, evidenceMarkOptions)
          .map((run, part) => <QuestionMark key={part} segment={run} />)}</p>
        <p className="listening-follow-translation">{material.translationZh}</p>
      </section>}
      {questions.length > 0 && <div className="listening-analysis-questions" ref={questionsRef}>
        <h6>逐题讲解</h6>
        {questions.map((question) => {
          const number = question.questionId.split(':').at(-1)
          const quoteStart = findQuoteStart(spokenWords(question.evidence.quote), sentenceWords)
          if (answerHidden?.(question.questionId)) {
            return <div key={question.questionId} className="listening-analysis-question listening-analysis-question--hidden" data-question-number={number}>
              <b>{number}</b>
              <button type="button" className="listening-quiet-control" onClick={() => onRevealAnswer?.(question.questionId)}>显示答案</button>
            </div>
          }
          return <FoldSection key={question.questionId} className="listening-analysis-question" data-question-number={number}
            summaryClassName="listening-analysis-question-summary" summary={<><b>{number}</b><span>答案 <b>{question.officialAnswer}</b></span></>}>
            <div className="listening-analysis-explanation">
              <p>{question.reasonZh}</p>
              {quoteStart !== undefined ? <button type="button" className="listening-quiet-control" onClick={() => setReviewedSentence({ index: quoteStart })}>
                回看原句
              </button> : <blockquote lang="en">“{question.evidence.quote}”</blockquote>}
              {question.distractors?.length ? <div className="listening-analysis-distractors">
                <b>干扰项辨析</b>
                {question.distractors.map((item) => <p key={item.label}><b>{item.label} 项</b>：{item.explanationZh}</p>)}
              </div> : null}
              <FoldSection className="listening-analysis-translation" summaryClassName="listening-quiet-control" summary="题干与选项译文">
                <p>{question.stemTranslationZh}</p>
                <ul>
                  {(['A', 'B', 'C'] as const).map((label) => <li key={label}><b>{label}</b> {question.optionTranslationsZh[label]}</li>)}
                </ul>
              </FoldSection>
            </div>
          </FoldSection>
        })}
      </div>}
    </ListeningSentenceFollow>
  </section>
}
