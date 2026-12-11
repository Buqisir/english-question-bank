// 课堂播放页和学生扫码页共用的播放区（BUB-483）：句号条、当前状态、走控键、设置。页面上不出现原文。
import { ChevronLeft, ChevronRight, ListMusic, Pause, Play, RotateCcw } from '../../icons'
import { Button } from '../../shared-ui/Button'
import { SegmentedField } from '../../shared-ui/OptionField'
import type { DictationPlayItem } from './api'
import type { DictationRunner, GapChoice, RunnerSettings, RunnerState } from './dictationRunner'

export function SentenceStrip({ items, state, onPick, label }: {
  items: DictationPlayItem[]
  state: RunnerState
  onPick: (index: number) => void
  label: string
}) {
  return (
    <ol className="listening-dictation-strip" aria-label={label}>
      {items.map((item, index) => {
        const current = index === state.index && state.phase !== 'idle'
        return (
          <li key={item.no}>
            <button
              type="button"
              className="listening-dictation-number"
              data-current={current || undefined}
              data-sounding={current && (state.phase === 'playing' || state.phase === 'cue' || state.phase === 'between') || undefined}
              aria-current={current ? 'step' : undefined}
              disabled={!item.available}
              onClick={() => onPick(index)}
            >
              <span aria-hidden="true">{item.no}</span>
              <span className="visually-hidden">第 {item.no} 句{item.available ? '' : '（录音找不到）'}</span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}

const RUNNING = new Set(['cue', 'playing', 'between', 'writing'])

/** 课堂：上一句 / 开始·暂停·接着放 / 下一句 / 再听一遍。 */
export function Transport({ runner, state, items }: { runner: DictationRunner; state: RunnerState; items: DictationPlayItem[] }) {
  const running = RUNNING.has(state.phase)
  const primary = running
    ? { label: '暂停', icon: <Pause size={20} />, onClick: () => runner.pause() }
    : state.phase === 'paused'
      ? { label: '接着放', icon: <Play size={20} />, onClick: () => runner.resume() }
      : { label: state.phase === 'done' ? '从头再放' : '开始', icon: <Play size={20} />, onClick: () => runner.start() }
  return (
    <div className="listening-dictation-transport">
      <Button tone="quiet" size="lg" icon={<ChevronLeft size={22} />} label="上一句" disabled={state.index <= 0} onClick={() => runner.go(state.index - 1)} />
      <Button tone="primary" size="lg" icon={primary.icon} className="listening-dictation-main-key" onClick={primary.onClick}>{primary.label}</Button>
      <Button tone="quiet" size="lg" icon={<ChevronRight size={22} />} label="下一句" disabled={state.index >= items.length - 1} onClick={() => runner.go(state.index + 1)} />
      <Button tone="subtle" size="lg" icon={<RotateCcw size={18} />} disabled={state.phase === 'idle' || !items[state.index]?.available} onClick={() => runner.replay()}>
        再听一遍
      </Button>
    </div>
  )
}

/** 学生：默认一句一句听，自己点下一句；「从头连着听」是次要入口。 */
export function StudentTransport({ runner, state, items }: { runner: DictationRunner; state: RunnerState; items: DictationPlayItem[] }) {
  const running = RUNNING.has(state.phase)
  const continuous = !state.single && (running || state.phase === 'paused')
  const primary = running
    ? { label: '暂停', icon: <Pause size={20} />, onClick: () => runner.pause() }
    : continuous
      ? { label: '接着放', icon: <Play size={20} />, onClick: () => runner.resume() }
      : { label: state.phase === 'heard' ? '再听这一句' : '听这一句', icon: state.phase === 'heard' ? <RotateCcw size={20} /> : <Play size={20} />, onClick: () => runner.playOne(state.index) }
  const step = (delta: number) => {
    const next = state.index + delta
    if (continuous) runner.go(next)
    else runner.playOne(next)
  }
  return (
    <>
      <div className="listening-dictation-transport">
        <Button tone="quiet" size="lg" icon={<ChevronLeft size={22} />} label="上一句" disabled={state.index <= 0} onClick={() => step(-1)} />
        <Button tone="primary" size="lg" icon={primary.icon} className="listening-dictation-main-key" onClick={primary.onClick}>{primary.label}</Button>
        <Button tone="quiet" size="lg" icon={<ChevronRight size={22} />} label="下一句" disabled={state.index >= items.length - 1} onClick={() => step(1)} />
      </div>
      {!continuous && (
        <Button tone="subtle" className="listening-dictation-continuous" icon={<ListMusic size={16} />} onClick={() => runner.start(state.phase === 'idle' ? undefined : state.index)}>
          {state.phase === 'idle' ? '从头连着听' : '从这一句连着听'}
        </Button>
      )}
    </>
  )
}

export function RunnerSettingsFields({ settings, onChange, showGap = true }: {
  settings: RunnerSettings
  onChange: (settings: RunnerSettings) => void
  showGap?: boolean
}) {
  return (
    <div className="listening-dictation-settings">
      <SegmentedField
        label="每句放"
        size="md"
        value={String(settings.passes) as '1' | '2' | '3'}
        options={[{ value: '1', label: '1 遍' }, { value: '2', label: '2 遍' }, { value: '3', label: '3 遍' }]}
        onChange={value => onChange({ ...settings, passes: Number(value) as 1 | 2 | 3 })}
      />
      {showGap && (
        <SegmentedField<GapChoice>
          label="留写"
          size="md"
          value={settings.gap}
          options={[{ value: 'auto', label: '按句长' }, { value: '8', label: '8 秒' }, { value: '12', label: '12 秒' }, { value: '16', label: '16 秒' }]}
          onChange={gap => onChange({ ...settings, gap })}
        />
      )}
      <SegmentedField
        label="语速"
        size="md"
        value={settings.rate === 1 ? '1' : '0.8'}
        options={[{ value: '1', label: '原速' }, { value: '0.8', label: '0.8 倍' }]}
        onChange={value => onChange({ ...settings, rate: value === '0.8' ? 0.8 : 1 })}
      />
    </div>
  )
}
