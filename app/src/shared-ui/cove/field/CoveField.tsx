/**
 * 小海湾花田（共享组件，BUB-574，2026-12-22）：替换 K2 的 CoveScene 那片海湾画。
 *
 * - CoveField：整页那一格。花按日子长、跟着风摇；点一株，镜头凑近，旁边一张卡说它是什么花、为什么在这儿，
 *   想看的话点一下，从种子长一遍。画布对读屏隐身，同一批花在页面下方的清单里都有一行字，也能从那儿打开。
 * - CoveFieldStrip：个人空间页顶那一条，只看不点。
 * - PlantFigure：清单里的小图，和坡上那株同一种、同一天。
 * 画什么由 shared/keepsakes/coveField.mjs 算；画法在 coveFieldView.js 和 species/。
 */
import { useEffect, useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import type { FieldPlant } from '../../../../../shared/keepsakes/coveField.mjs'
import { Play, X } from '../../../icons'
import { Button } from '../../Button.tsx'
import type { CoveTimeOfDay, CoveWeather } from '../ecology.ts'
import { createCoveFieldView, drawFindFigure, drawPlantFigure, type CoveFieldView, type FieldFind, type FieldFocus, type FieldModel } from './coveFieldView.js'
import { FINDS, fieldCopy as copy, isRecognizable, plantReason, plantSince, plantStage, speciesName } from './fieldCopy.ts'
import { SPECIES } from './species/index.js'
import './coveField.css'

export type { FieldFind, FieldModel } from './coveFieldView.js'

export type CoveFieldHandle = { open: (key: string) => void }

export type CoveFieldProps = {
  model: FieldModel
  timeOfDay: CoveTimeOfDay
  weather?: Pick<CoveWeather, 'state' | 'windLevel'>
  /** 上次来看的那天：从那天长到今天放一遍。 */
  since?: string | null
  /** 今天刚得的几株：种子从海上飘来落下。 */
  landing?: readonly string[]
  /** 'YYYY-MM-DD' → 「12 月 10 日」。 */
  formatDay: (day: string) => string
  ref?: Ref<CoveFieldHandle>
}

const FINE = { state: 'clear', windLevel: 0 } as const

export function CoveField({ model, timeOfDay, weather = FINE, since = null, landing, formatDay, ref }: CoveFieldProps) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const closeKey = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<Element | null>(null)
  const view = useRef<CoveFieldView | null>(null)
  const [focus, setFocus] = useState<FieldFocus | { find: FieldFind } | null>(null)
  const [still, setStill] = useState(false)
  const first = useRef({ since, landing, timeOfDay, weather })

  useEffect(() => {
    if (!canvas.current || !box.current) return
    const { since: from, landing: fresh, ...rest } = first.current
    const created = createCoveFieldView({ canvas: canvas.current, box: box.current, model, ...rest, onFocus: setFocus })
    view.current = created
    if (fresh?.length) created.land(fresh)
    else created.playFrom(from)
    return () => { view.current = null; created.destroy(); setFocus(null) }
  }, [model])

  useEffect(() => { view.current?.setTimeOfDay(timeOfDay) }, [timeOfDay])
  useEffect(() => { view.current?.setWeather({ state: weather.state, windLevel: weather.windLevel }) }, [weather.state, weather.windLevel])

  useImperativeHandle(ref, () => ({
    open(key) {
      returnTo.current = document.activeElement
      if (!view.current?.open(key)) return
      const quiet = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      box.current?.scrollIntoView({ block: 'center', behavior: quiet ? 'auto' : 'smooth' })
      requestAnimationFrame(() => closeKey.current?.focus({ preventScroll: true }))
    },
  }), [])

  const close = () => {
    view.current?.close()
    if (returnTo.current instanceof HTMLElement) returnTo.current.focus({ preventScroll: true })
    returnTo.current = null
  }

  const closeButton = <Button ref={closeKey} className="eqb-cove-field-close" tone="subtle" icon={<X size={18} />} label={copy.close} onClick={close} />

  return (
    <div ref={box} className="eqb-cove-field" data-focus={focus ? 'true' : undefined}
      onKeyDown={event => { if (event.key === 'Escape' && focus) { event.stopPropagation(); close() } }}>
      <canvas ref={canvas} aria-hidden="true" />
      {!focus && (
        <Button className="eqb-cove-field-still" size="sm" aria-pressed={still}
          onClick={() => { view.current?.setStill(!still); setStill(!still) }}>{still ? copy.moving : copy.still}</Button>
      )}
      {focus && ('find' in focus
        ? <FindCard find={focus.find} formatDay={formatDay} closeButton={closeButton} />
        : <PlantCard focus={focus} night={timeOfDay === 'night'} formatDay={formatDay} onReplay={() => view.current?.replay()} closeButton={closeButton} />)}
    </div>
  )
}

function FindCard({ find, formatDay, closeButton }: { find: FieldFind; formatDay: (day: string) => string; closeButton: ReactNode }) {
  const titleId = useId()
  const about = FINDS[find.kind]
  return (
    <section className="eqb-cove-plant" data-size="short" aria-labelledby={titleId}>
      {closeButton}
      <h2 id={titleId}>{about.zh}<i lang="en">{about.en}</i></h2>
      {about.place && <dl><dt>{copy.place}</dt><dd>{about.place}</dd></dl>}
      <p className="eqb-cove-plant-sentence" lang="en">{about.sentence}</p>
      <p className="eqb-cove-plant-gloss">{about.gloss}</p>
      <div className="eqb-cove-plant-days"><p className="eqb-cove-plant-note">{formatDay(find.day)}，{about.reason}</p></div>
    </section>
  )
}

function PlantCard({ focus, night, formatDay, onReplay, closeButton }: {
  focus: FieldFocus
  night: boolean
  formatDay: (day: string) => string
  onReplay: () => void
  closeButton: ReactNode
}) {
  const titleId = useId()
  const { plant, day, age } = focus
  const species = SPECIES[plant.species]
  const known = isRecognizable(plant, age)
  const name = speciesName(plant)
  const [sentence, gloss] = known ? [species.sentence, species.gloss] : age / species.full < 0.14 ? copy.sprout : species.leaf
  return (
    <section className="eqb-cove-plant" aria-labelledby={titleId}>
      {closeButton}
      <h2 id={titleId}>{known ? <>{name.zh}<i lang="en">{name.en}</i></> : '还没认出来'}</h2>
      <p className="eqb-cove-plant-alias">{known ? species.alias && `也叫${species.alias}` : copy.unknownHint}</p>
      {known && (
        <dl>
          <dt>{copy.place}</dt><dd>{species.place}</dd>
          {species.local && <><dt>{species.local.lang}</dt><dd><span lang={species.local.code}>{species.local.text}</span>{species.local.roman && ` ${species.local.roman}`}</dd></>}
        </dl>
      )}
      <p className="eqb-cove-plant-sentence" lang="en">{sentence}</p>
      <p className="eqb-cove-plant-gloss">{gloss}</p>
      <div className="eqb-cove-plant-days">
        <p className="eqb-cove-plant-day"><b>{copy.dayText(day)}</b>{plantStage(plant, day, night)}</p>
        {age >= 3 && <Button className="eqb-cove-plant-replay" size="sm" icon={<Play size={14} />} onClick={onReplay}>{copy.replay}</Button>}
        <p className="eqb-cove-plant-note">{formatDay(plant.found ?? plant.day)}，{plantReason(plant)}{plantSince(plant)}</p>
      </div>
    </section>
  )
}

export function CoveFieldStrip({ model, timeOfDay = 'day', weather = FINE, className }: {
  model: FieldModel
  timeOfDay?: CoveTimeOfDay
  weather?: CoveFieldProps['weather']
  className?: string
}) {
  const box = useRef<HTMLSpanElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const { state, windLevel } = weather
  useEffect(() => {
    if (!canvas.current || !box.current) return
    const view = createCoveFieldView({ canvas: canvas.current, box: box.current, model, mode: 'window', timeOfDay, weather: { state, windLevel } })
    return () => view.destroy()
  }, [model, timeOfDay, state, windLevel])
  return <span ref={box} className={['eqb-cove-field-strip', className].filter(Boolean).join(' ')} aria-hidden="true"><canvas ref={canvas} /></span>
}

export function PlantFigure({ plant, today, size = 44 }: { plant: FieldPlant; today: string; size?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => { if (canvas.current) drawPlantFigure(canvas.current, plant, today, size) }, [plant, today, size])
  return <canvas ref={canvas} className="eqb-plant-figure" style={{ width: size, height: size }} aria-hidden="true" />
}

export function FindFigure({ kind, size = 44 }: { kind: FieldFind['kind']; size?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => { if (canvas.current) drawFindFigure(canvas.current, kind, size) }, [kind, size])
  return <canvas ref={canvas} className="eqb-plant-figure" style={{ width: size, height: size }} aria-hidden="true" />
}
