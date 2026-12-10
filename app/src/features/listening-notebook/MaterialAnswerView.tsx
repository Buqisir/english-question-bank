import type { ReactNode } from 'react'
import { Button } from '../../shared-ui/Button'
import { ChipToggle } from '../../shared-ui/Chip'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { ListeningTransport } from '../paper-browse/ListeningSegmentPlayer'
import type { MaterialPracticeState } from './materialPracticeMachine'
import type { MaterialEntry } from './practiceUnits'

/** ① 听并作答：只有录音和题，不给原文。 */
export function MaterialAnswerView({ entries, state, player, audio, audioBlocked, capped, canSkip, onActivate, onPlaybackError,
  onToggleUnlimited, onPick, onCheck, onSkip }: {
  entries: readonly MaterialEntry[]
  state: MaterialPracticeState
  /** 藏起来的整段播放器（三个视图共用一个，换视图不重新加载录音）。 */
  player: ReactNode
  audio: HTMLAudioElement | null
  audioBlocked: boolean
  /** 已按考场听完一遍：播放条停用。 */
  capped: boolean
  /** 分享页没有「不作答直接看」。 */
  canSkip: boolean
  onActivate: (node: HTMLAudioElement) => void
  onPlaybackError?: () => void
  onToggleUnlimited: () => void
  onPick: (index: number, optionId: string) => void
  onCheck: () => void
  onSkip: () => void
}) {
  const picked = state.answers.filter(answer => answer.choice !== null).length
  return <div className="material-practice" data-phase="answer">
    {player}
    <Notice kind="info">先听，再选。核对后出原文。</Notice>
    {!audioBlocked && <div className="material-answer-player">
      <ListeningTransport audio={capped ? null : audio} onActivate={onActivate} onPlaybackError={onPlaybackError} />
      <div className="material-answer-player-meta">
        <span className="notebook-muted material-play-note">{capped ? '已按考场听完一遍，可以核对答案了' : '整段播一次'}
          {!capped && <InfoButton question="为什么只播一次？" topic="播放遍数">
            <p>和考场一样整段只播一次。要读两遍的材料，录音里本来就读了两遍。想多听就打开「不限遍数」。</p>
          </InfoButton>}</span>
        <ChipToggle pressed={state.unlimited} onClick={onToggleUnlimited}>不限遍数</ChipToggle>
      </div>
    </div>}
    {entries.map((entry, index) => <fieldset key={entry.id} className="notebook-choices" disabled={state.unlocking}>
      <legend className="notebook-paper" lang="en">{entry.question.questionNo}. {entry.question.stem}</legend>
      {entry.question.options.map(option => <label className="notebook-choice" key={option.optionId}>
        <input type="radio" name={`material-answer-${entry.id}`} checked={state.answers[index].choice === option.optionId}
          onChange={() => onPick(index, option.optionId)} />
        <span className="notebook-paper" lang="en">{option.label}. {option.text}</span>
      </label>)}
    </fieldset>)}
    {state.unlockFailed && <Notice kind="error">没取到答案，可以再核对一次。</Notice>}
    <div className="notebook-controls material-answer-actions">
      <Button tone="primary" disabled={!picked} busy={state.unlocking} onClick={onCheck}>核对答案，看原文</Button>
      <span className="notebook-muted">{picked === entries.length ? `${entries.length} 题都选好了` : `已选 ${picked} / ${entries.length}`}</span>
      {canSkip && <Button tone="subtle" className="material-skip" onClick={onSkip}>不作答，直接看原文和解析</Button>}
    </div>
  </div>
}
