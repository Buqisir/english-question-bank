import type { ReactNode } from 'react'
import { Button } from '../../shared-ui/Button'
import { ChipToggle } from '../../shared-ui/Chip'
import { ChoiceList } from '../../shared-ui/ChoiceList'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { StickyActionBar } from '../../shared-ui/StickyActionBar'
import { ListeningTransport } from '../paper-browse/ListeningSegmentPlayer'
import type { MaterialPracticeState } from './materialPracticeMachine'
import type { MaterialEntry } from './practiceUnits'

/** ① 听并作答：只有录音和题，不给原文。 */
export function MaterialAnswerView({ entries, state, player, audio, audioBlocked, capped, canSkip, wide, unitList, onActivate, onPlaybackError,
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
  /** 宽屏：左题右控制台，和核对后左题右稿同一个位置；窄屏：控制台吸在屏幕底边。 */
  wide: boolean
  /** 题单，宽屏放在控制台下面。 */
  unitList?: ReactNode
  onActivate: (node: HTMLAudioElement) => void
  onPlaybackError?: () => void
  onToggleUnlimited: () => void
  onPick: (index: number, optionId: string) => void
  onCheck: () => void
  onSkip: () => void
}) {
  const picked = state.answers.filter(answer => answer.choice !== null).length
  const allPicked = picked === entries.length
  const questions = <div className="material-answer-questions">
    {entries.map((entry, index) => <fieldset key={entry.id} className="notebook-choices" disabled={state.unlocking}>
      <legend className="notebook-paper" lang="en">{entry.question.questionNo}. {entry.question.stem}</legend>
      {wide ? entry.question.options.map(option => <label className="notebook-choice" key={option.optionId}>
        <input type="radio" name={`material-answer-${entry.id}`} checked={state.answers[index].choice === option.optionId}
          onChange={() => onPick(index, option.optionId)} />
        <span className="notebook-paper" lang="en">{option.label}. {option.text}</span>
      </label>)
        : <ChoiceList name={`material-answer-${entry.id}`} picked={state.answers[index].choice} onPick={optionId => onPick(index, optionId)}
          items={entry.question.options.map(option => ({ id: option.optionId, letter: option.label,
            text: <span className="notebook-paper" lang="en">{option.text}</span> }))} />}
    </fieldset>)}
  </div>
  // 雾薄荷每页一处：没选完时是「播放」，都选好了换到「核对答案」。
  const controls = <>
    {!audioBlocked && <ListeningTransport audio={capped ? null : audio} onActivate={onActivate} onPlaybackError={onPlaybackError}
      lead={allPicked || capped ? 'strong' : 'primary'} />}
    {state.unlockFailed && <Notice kind="error">没取到答案，可以再核对一次。</Notice>}
    <div className="material-answer-actions">
      <span className="material-play-note">
        <span className="notebook-muted">{capped ? '听完一遍了' : state.unlimited ? '想听几遍都行' : '整段播一次'}</span>
        {!capped && <InfoButton question="为什么只播一次？" topic="播放遍数">
          <p>和考场一样整段只播一次。要读两遍的材料，录音里本来就读了两遍。想多听就打开「不限遍数」。</p>
        </InfoButton>}
        <ChipToggle pressed={state.unlimited} onClick={onToggleUnlimited}>不限遍数</ChipToggle>
      </span>
      <Button tone={allPicked || capped ? 'primary' : 'strong'} size="lg" disabled={!picked} busy={state.unlocking} onClick={onCheck}>
        {allPicked ? '核对答案' : `核对答案 ${picked}/${entries.length}`}</Button>
    </div>
  </>
  const phoneControls = <>
    {state.unlockFailed && <Notice kind="error">没取到答案，可以再核对一次。</Notice>}
    <ListeningTransport audio={capped || audioBlocked ? null : audio} onActivate={onActivate} onPlaybackError={onPlaybackError}
      lead={allPicked || capped ? 'strong' : 'primary'} stage={{
        start: <ChipToggle pressed={state.unlimited} onClick={onToggleUnlimited}>{capped ? '再听一遍' : '不限遍数'}</ChipToggle>,
        end: <Button tone={allPicked || capped ? 'primary' : 'strong'} size="lg" disabled={!picked} busy={state.unlocking} onClick={onCheck}>
          {allPicked ? '核对答案' : picked ? `核对 ${picked}/${entries.length}` : '核对答案'}</Button>,
      }} />
  </>
  const skip = canSkip && <Button tone="subtle" size="sm" className="material-skip" onClick={onSkip}>不作答，直接看原文和解析</Button>
  return <div className="material-practice" data-phase="answer">
    {player}
    {wide ? <div className="material-review">
      {questions}
      <aside className="material-console" aria-label="录音和核对">
        <div className="material-console-card">{controls}</div>
        {skip}
        {unitList}
      </aside>
    </div> : <>
      {questions}
      {skip}
      <StickyActionBar surface="paper" className="material-answer-bar">{phoneControls}</StickyActionBar>
    </>}
  </div>
}
