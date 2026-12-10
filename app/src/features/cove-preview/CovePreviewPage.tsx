/**
 * 小海湾组件预览（K2，2026-12-10）：只给 owner 看 CoveScene 和 KeepsakeFigure 的效果，假数据，无入口。
 * 真页面（个人空间里的小海湾整页和清单）归 K1；K1 落地后删掉这一页（App.tsx 的 view=cove-preview 一起删）。
 */
import { useMemo, useState } from 'react'
import { keepsakeDay } from '../../../../shared/keepsakes/keepsakes.mjs'
import { flowerSpecies } from '../../../../shared/keepsakes/cove.mjs'
import { Button } from '../../shared-ui/Button.tsx'
import { CoveScene } from '../../shared-ui/cove/CoveScene.tsx'
import { KeepsakeFigure } from '../../shared-ui/cove/KeepsakeFigure.tsx'
import { COVE_LIFE, coveTodayText, type CoveLifeKey } from '../../shared-ui/cove/coveCopy.ts'
import { calendarWeather, coveTimeOfDay, coveVisitors, type CoveTimeOfDay, type CoveWeatherState } from '../../shared-ui/cove/ecology.ts'
import { PREVIEW_COVE_SEED, PREVIEW_FRESH_IDS, previewKeepsakes } from './fixtures.ts'
import './covePreview.css'

const NAMES: Record<string, string> = { stone: '石头', scallop: '扇贝', starfish: '海星', clam: '敲开的蛤' }
const WEATHERS: [CoveWeatherState | 'calendar', string][] = [['calendar', '按日历'], ['clear', '晴'], ['cloudy', '多云'], ['fog', '雾'], ['rain', '雨'], ['wind', '风'], ['snow', '雪']]
const TODS: [CoveTimeOfDay | 'clock', string][] = [['clock', '按钟点'], ['dawn', '清晨'], ['day', '白天'], ['dusk', '傍晚'], ['night', '夜里']]

export function CovePreviewPage() {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const [base] = useState(() => new Date())
  const [offset, setOffset] = useState(0)
  const [weatherChoice, setWeatherChoice] = useState<CoveWeatherState | 'calendar'>('calendar')
  const [todChoice, setTodChoice] = useState<CoveTimeOfDay | 'clock'>('clock')
  const [selected, setSelected] = useState<string | number | null>(null)
  const [life, setLife] = useState<CoveLifeKey | null>(null)

  const items = useMemo(() => previewKeepsakes(base, timeZone), [base, timeZone])
  const now = new Date(base.getTime() + offset * 864e5)
  const today = keepsakeDay(now, timeZone) ?? ''
  const tod = todChoice === 'clock' ? coveTimeOfDay(new Date()) : todChoice
  const weather = weatherChoice === 'calendar' ? calendarWeather(today, tod)
    : { state: weatherChoice, windLevel: weatherChoice === 'wind' ? 2 as const : weatherChoice === 'rain' ? 1 as const : 0 as const, isDay: tod !== 'night' }
  const pickedLife = life ? COVE_LIFE[life] : null
  const pickedFlower = selected !== null && items.find((k) => k.id === selected)?.kind === 'flower' ? flowerSpecies(PREVIEW_COVE_SEED, selected) : null
  const info = pickedLife ?? (pickedFlower ? { zh: pickedFlower.zh, en: pickedFlower.en, sentence: pickedFlower.sentence } : null)

  return (
    <div className="cove-preview">
      <p className="cove-preview-note">组件预览，只有管理账号看得到，数据是假的。真页面由个人空间做。</p>
      <div className="cove-preview-layout">
        <div>
          <CoveScene coveSeed={PREVIEW_COVE_SEED} today={today} keepsakes={items} freshIds={offset === 0 ? PREVIEW_FRESH_IDS : undefined}
            selectedId={selected} timeOfDay={todChoice === 'clock' ? undefined : todChoice} weather={weatherChoice === 'calendar' ? undefined : weather}
            onSelectKeepsake={(id) => { setLife(null); setSelected((cur) => (cur === id ? null : id)) }}
            onSelectLife={(key) => { setSelected(null); setLife(key) }} />
          <p className="cove-preview-info" aria-live="polite">
            {info ? <><b>{info.zh}</b>{'\u3000'}<i lang="en">{info.en}</i><br /><i lang="en">{info.sentence}</i></> : coveTodayText(weather.state, coveVisitors(today, tod, weather))}
          </p>
          <fieldset className="cove-preview-controls">
            <legend>预览控制</legend>
            <label>把日子往后拨 <input type="range" min={0} max={45} value={offset} onChange={(e) => setOffset(Number(e.target.value))} /> <span>{today}</span></label>
            <div role="group" aria-label="天气">{WEATHERS.map(([key, text]) => <Button key={key} size="sm" tone="strong" aria-pressed={weatherChoice === key} onClick={() => setWeatherChoice(key)}>{text}</Button>)}</div>
            <div role="group" aria-label="早晚">{TODS.map(([key, text]) => <Button key={key} size="sm" tone="strong" aria-pressed={todChoice === key} onClick={() => setTodChoice(key)}>{text}</Button>)}</div>
          </fieldset>
        </div>
        <section aria-labelledby="cove-preview-list">
          <h2 id="cove-preview-list">收着的</h2>
          <ul className="cove-preview-list">
            {items.filter((k) => k.kind === 'flower' || NAMES[k.kind]).map((k) => (
              <li key={k.id}>
                <button type="button" aria-expanded={selected === k.id} onClick={() => { setLife(null); setSelected((cur) => (cur === k.id ? null : k.id)) }}>
                  <KeepsakeFigure kind={k.kind} id={k.id} coveSeed={PREVIEW_COVE_SEED} day={k.day} today={today} night={tod === 'night'} />
                  <span><small>{k.day}</small><br />{k.kind === 'flower' ? flowerSpecies(PREVIEW_COVE_SEED, k.id).zh : NAMES[k.kind]}
                    {selected === k.id && <span className="cove-preview-what">{k.text}</span>}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
