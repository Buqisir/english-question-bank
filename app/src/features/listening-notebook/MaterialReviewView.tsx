import { useRef, type ReactNode, type RefObject } from 'react'
import { Check, X } from 'lucide-react'
import { Button } from '../../shared-ui/Button'
import { DockedSheet, type DockedSheetSnap } from '../../shared-ui/DockedSheet'
import { FirstUseTip, firstUseTipBody } from '../../shared-ui/FirstUseTip'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import type { QuestionMarkSegment } from '../paper-intelligence/QuestionMark'
import { ListeningTransport } from '../paper-browse/ListeningSegmentPlayer'
import { ListeningSentenceFollow } from '../paper-browse/ListeningSentenceFollow'
import type { ListeningQuestionAnalysis } from '../../domain/listeningAnalysis'
import type { DictationCauseInfo, DictationSave } from './api'
import type { ConnectedSpeechMarks } from '../../shared-ui/connectedSpeechMarkRules'
import { DictationPanel } from './DictationPanel'
import { EvidenceCard } from './phone/EvidenceCard'
import { useTextWordLookup } from '../dictionary/useTextWordLookup'
import { questionResult, type MaterialPracticeState } from './materialPracticeMachine'
import type { MaterialEntry } from './practiceUnits'

type Sentences = NonNullable<NonNullable<MaterialEntry['material']>['sentences']>

/**
 * ② 解析对照：宽屏左题右稿；窄屏原文在底部停靠面板（DockedSheet）。
 * 点题，原文滚到它的证据句；「听原句」从证据句开始播；点原文里的「第 N 题」回到那道题。
 */
export function MaterialReviewView({ entries, state, player, wide, audio, audioBlocked, analyses, evidence, sentences,
  sentenceMarks, connected, transcriptText, similarBlock, reviewHint, onActivate, onRedo, onNext, finish, onToggleQuestion, onQuestionInTranscript,
  onPlayEvidence, onStartDictation, onCloseDictation, onDictationCompared, onSnap, saveDictation }: {
  entries: readonly MaterialEntry[]
  state: MaterialPracticeState
  player: ReactNode
  wide: boolean
  audio: HTMLAudioElement | null
  audioBlocked: boolean
  analyses: readonly (ListeningQuestionAnalysis | null)[]
  /** 每题证据句在 sentences 里的序号。 */
  evidence: readonly (number | undefined)[]
  sentences: Sentences | undefined
  sentenceMarks: QuestionMarkSegment[][] | undefined
  /** 看原文听的连读弱读层；没标注或还没取到时为 null。 */
  connected: ConnectedSpeechMarks | null
  /** 没有逐句时间时退回整段原文。 */
  transcriptText: string | null
  similarBlock: ReactNode
  reviewHint: RefObject<HTMLSpanElement | null>
  onActivate: (node: HTMLAudioElement) => void
  onRedo: () => void
  onNext?: () => void
  finish?: { label: string; onClick: () => void }
  onToggleQuestion: (id: string) => void
  onQuestionInTranscript: (questionNo: number) => void
  onPlayEvidence: (sentence: number) => void
  onStartDictation: (id: string) => void
  onCloseDictation: () => void
  onDictationCompared: (compared: boolean) => void
  onSnap: (snap: DockedSheetSnap) => void
  saveDictation?: (dictation: DictationSave) => Promise<{ id: string; cause: DictationCauseInfo }>
}) {
  const { answers, selected, dictating, dictationCompared, snap, reviewedSentence } = state
  const answered = answers.some(answer => answer.checked)
  const score = entries.filter((entry, index) => questionResult(entry, { ...answers[index], checked: true }) === '对').length

  const dictationPanel = (index: number) => {
    const entry = entries[index]
    return <DictationPanel key={entry.id} focus={!wide} audio={audioBlocked ? null : audio} activate={onActivate}
      defaultMode={wide ? 'sentence' : 'blanks'} save={saveDictation}
      onClose={onCloseDictation} onCompared={onDictationCompared}
      target={{ sentence: sentences![evidence[index]!], questionNo: entry.question.questionNo, wrong: questionResult(entry, answers[index]) === '错',
        source: { paperId: entry.source.paperId, questionId: entry.source.questionId,
          sourceAssetVersion: entry.publication.sourceAssetVersion } }} />
  }

  const questions = <div className="material-review-questions">
    {entries.map((entry, index) => {
      const analysis = analyses[index]
      const mine = entry.question.options.find(option => option.optionId === answers[index].choice)
      const right = entry.question.answer
      const isSelected = selected === entry.id
      const result = questionResult(entry, answers[index])
      return <article key={entry.id} className="material-question" data-selected={isSelected || undefined}
        data-result={result === '对' ? 'right' : result === '错' ? 'wrong' : 'none'}>
        <button type="button" className="material-question-head" aria-expanded={isSelected}
          onClick={() => onToggleQuestion(entry.id)}>
          <span className="notebook-paper" lang="en">{entry.question.questionNo}. {entry.question.stem}</span>
          {/* 做错不变红（DESIGN.md §9 关怀）：对是绿勾，错是灰叉，图形和字都给，不靠颜色。 */}
          <span className="material-question-result">
            {result === '对' ? <Check size={14} aria-hidden="true" /> : result === '错' ? <X size={14} aria-hidden="true" /> : null}
            {result}
          </span>
        </button>
        {/* 手机：没点开的题只留题干和对错，一屏看得到每题结果。 */}
        {(wide || isSelected) && <ul className="material-options">
          {entry.question.options.map(option => {
            const isRight = option.label === right
            const isMine = answers[index].checked && option.optionId === mine?.optionId
            return <li key={option.optionId} data-right={isRight || undefined} data-mine={isMine || undefined}>
              <span className="notebook-paper" lang="en">{option.label}. {option.text}</span>
              {isRight ? <span className="material-option-mark"><Check size={14} aria-hidden="true" />正确答案</span>
                : isMine ? <span className="material-option-mark"><X size={14} aria-hidden="true" />你的选择</span> : null}
            </li>
          })}
        </ul>}
        {isSelected && dictating === entry.id && evidence[index] !== undefined && sentences
          ? wide ? <p className="notebook-muted material-dictating-note">正在右边听写这句，讲解先收着。</p> : dictationPanel(index)
          : isSelected && (analysis ? <div className="material-explanation">
          {!wide && evidence[index] !== undefined && sentences && <EvidenceCard sentence={sentences[evidence[index]!]} audio={audioBlocked ? null : audio}
            activate={onActivate} onDictate={() => onStartDictation(entry.id)} />}
          {!wide && <h4>{right ? `为什么选 ${right}` : '讲解'}</h4>}
          {wide && evidence[index] !== undefined && sentences && <div className="material-evidence-actions">
            <Button tone="strong" size="sm" onClick={() => onPlayEvidence(evidence[index]!)}>听原句</Button>
            <Button tone="strong" size="sm" onClick={() => onStartDictation(entry.id)}>听写这句</Button>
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

  // 原文对照里选中一个词就查（獭獭词典）；精听逐句稿的句子也能选。
  // 窄屏原文本身在底部抽屉里，再弹一层查词抽屉会叠在一起，先不开（规划线程 2026-12-10）。
  const transcriptRef = useRef<HTMLElement>(null)
  const wordLookup = useTextWordLookup({ hostRef: transcriptRef, enabled: wide })

  const dictatingNo = dictationCompared ? undefined : entries.find(entry => entry.id === dictating && entry.id === selected)?.question.questionNo
  const dictatingIndex = entries.findIndex(entry => entry.id === dictating && entry.id === selected)
  const transcript = wide && dictatingIndex >= 0 && evidence[dictatingIndex] !== undefined && sentences
    ? dictationPanel(dictatingIndex)
    : dictatingNo !== undefined
    ? <Notice kind="info">{`听写第 ${dictatingNo} 题的原句时，原文先遮住。`}</Notice>
    : sentences?.length
    ? <ListeningSentenceFollow sentences={sentences} marks={sentenceMarks} audio={audioBlocked ? null : audio}
      precision cues connected={connected ?? undefined}
      onActivate={onActivate} reviewedSentence={reviewedSentence} onQuestion={onQuestionInTranscript} />
    : <>
      {!audioBlocked && <ListeningTransport audio={audio} onActivate={onActivate} />}
      {transcriptText && <p className="notebook-paper notebook-transcript" lang="en">{transcriptText}</p>}
    </>

  // 手机听写：整屏只留这一句，写完再回到讲评。
  if (!wide && dictatingIndex >= 0 && evidence[dictatingIndex] !== undefined && sentences) return <div className="material-practice" data-phase="dictation">
    {player}
    {dictationPanel(dictatingIndex)}
  </div>

  const forward = onNext ? { label: '下一段', onClick: onNext } : finish
  return <div className="material-practice" data-phase="review">
    {player}
    <div className="material-review-summary">
      <b>{answered ? `答对 ${score} / ${entries.length}` : '没作答，直接看解析'}</b>
      <span ref={reviewHint} className="material-review-hint">
        {wide && <InfoButton question="怎么对照？" topic="原文对照"><p>{firstUseTipBody('material-review')}</p></InfoButton>}
      </span>

      {wide && <Button tone="strong" onClick={onRedo}>重做这段</Button>}
      {wide && onNext && <Button tone="primary" onClick={onNext}>下一段</Button>}
    </div>
    {/* 就地占一块，不浮起来：浮层会盖住手机底部原文面板的把手。 */}
    {wide && <FirstUseTip id="material-review" anchorRef={reviewHint} when variant="inline" />}
    {wide ? <div className="material-review">
      <div className="material-review-main">{questions}{similarBlock}</div>
      <aside ref={transcriptRef} className="material-transcript" aria-label="原文对照">{transcript}</aside>
    </div> : <>
      {questions}
      {similarBlock}
      <DockedSheet label="原文对照" snap={snap} onSnapChange={onSnap} className="material-sheet"
        peek={snap === 'peek' ? <div className="material-peek">
          {!audioBlocked && <ListeningTransport audio={audio} onActivate={onActivate} />}
          <div><Button tone="strong" size="lg" onClick={onRedo}>重做这段</Button>
            {forward && <Button tone="primary" size="lg" onClick={forward.onClick}>{forward.label}</Button>}</div>
        </div> : undefined}>
        <div className="material-transcript">{transcript}</div>
      </DockedSheet>
    </>}
    {wordLookup}
  </div>
}
