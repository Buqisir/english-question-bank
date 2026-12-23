/**
 * 小海湾花田（共享组件，BUB-574，2026-12-22）：替换 K2 的 CoveScene 那片海湾画。
 *
 * - CoveField：整页那一格。花按日子长、跟着风摇；点一株，镜头凑近，旁边一张卡说它是什么花、为什么在这儿，
 *   还能把日子拖回去看它怎么长起来。画布对读屏隐身，同一批花在页面下方的清单里都有一行字，也能从那儿打开。
 * - CoveFieldStrip：个人空间页顶那一条，只看不点。
 * - PlantFigure：清单里的小图，和坡上那株同一种、同一天。
 * 画什么由 shared/keepsakes/coveField.mjs 算；画法在 coveFieldView.js 和 species/。
 */
import { useEffect, useId, useImperativeHandle, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import type { FieldPlant } from '../../../../../shared/keepsakes/coveField.mjs'
import { X } from '../../../icons'
import { Button } from '../../Button.tsx'
import type { CoveTimeOfDay } from '../ecology.ts'
import { createCoveFieldView, drawPlantFigure, type CoveFieldView, type FieldFocus, type FieldModel } from './coveFieldView.js'
import { fieldCopy as copy, isRecognizable, plantReason, plantSince, plantStage } from './fieldCopy.ts'
import { SPECIES } from './species/index.js'
import './coveField.css'

export type { FieldModel } from './coveFieldView.js'

export type CoveFieldHandle = { open: (key: string) => void }

export type CoveFieldProps = {
  model: FieldModel
  timeOfDay: CoveTimeOfDay
  windLevel?: 0 | 1 | 2
  /** 上次来看的那天：从那天长到今天放一遍。 */
  since?: string | null
  /** 今天刚得的几株：种子从海上飘来落下。 */
  landing?: readonly string[]
  /** 'YYYY-MM-DD' → 「12 月 10 日」。 */
  formatDay: (day: string) => string
  ref?: Ref<CoveFieldHandle>
}

export function CoveField({ model, timeOfDay, windLevel = 0, since = null, landing, formatDay, ref }: CoveFieldProps) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const closeKey = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<Element | null>(null)
  const view = useRef<CoveFieldView | null>(null)
  const [focus, setFocus] = useState<FieldFocus | null>(null)
  const [still, setStill] = useState(false)
  const first = useRef({ since, landing, timeOfDay, windLevel })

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

  return (
    <div ref={box} className="eqb-cove-field" data-focus={focus ? 'true' : undefined}
      onKeyDown={event => { if (event.key === 'Escape' && focus) { event.stopPropagation(); close() } }}>
      <canvas ref={canvas} aria-hidden="true" />
      {!focus && (
        <Button className="eqb-cove-field-still" size="sm" aria-pressed={still}
          onClick={() => { view.current?.setStill(!still); setStill(!still) }}>{still ? copy.moving : copy.still}</Button>
      )}
      {focus && (
        <PlantCard focus={focus} formatDay={formatDay} onScrub={day => view.current?.scrub(day)} onReplay={() => view.current?.replay()}
          closeButton={<Button ref={closeKey} className="eqb-cove-field-close" tone="subtle" icon={<X size={18} />} label={copy.close} onClick={close} />} />
      )}
    </div>
  )
}

function PlantCard({ focus, formatDay, onScrub, onReplay, closeButton }: {
  focus: FieldFocus
  formatDay: (day: string) => string
  onScrub: (day: number) => void
  onReplay: () => void
  closeButton: ReactNode
}) {
  const titleId = useId()
  const { plant, day, age } = focus
  const species = SPECIES[plant.species]
  const known = isRecognizable(plant, age)
  const [sentence, gloss] = known ? [species.sentence, species.gloss] : age / species.full < 0.14 ? copy.sprout : species.leaf
  const style = { '--played': `${age > 1 ? (Math.min(day, age) - 0.2) / (age - 0.2) * 100 : 100}%` } as CSSProperties
  return (
    <section className="eqb-cove-plant" aria-labelledby={titleId}>
      {closeButton}
      <h2 id={titleId}>{known ? <>{species.zh}<i lang="en">{species.en}</i></> : '还没认出来'}</h2>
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
        <p className="eqb-cove-plant-day"><b>{copy.dayText(day)}</b>{plantStage(plant, day)}</p>
        {age >= 3 && <Button className="eqb-cove-plant-replay" onClick={onReplay}>{copy.replay}</Button>}
        {age >= 3 && <input type="range" min={0.2} max={age} step={0.1} value={Math.min(day, age)} style={style} aria-label={copy.scrub}
          aria-valuetext={`${copy.dayText(day)}，${plantStage(plant, day)}`} onChange={event => onScrub(Number(event.target.value))} />}
        <p className="eqb-cove-plant-note">{formatDay(plant.day)}，{plantReason(plant)}{plantSince(plant)}</p>
      </div>
    </section>
  )
}

export function CoveFieldStrip({ model, timeOfDay = 'day', className }: { model: FieldModel; timeOfDay?: CoveTimeOfDay; className?: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!canvas.current || !box.current) return
    const view = createCoveFieldView({ canvas: canvas.current, box: box.current, model, mode: 'window', timeOfDay })
    return () => view.destroy()
  }, [model, timeOfDay])
  return <span ref={box} className={['eqb-cove-field-strip', className].filter(Boolean).join(' ')} aria-hidden="true"><canvas ref={canvas} /></span>
}

export function PlantFigure({ plant, today, size = 44 }: { plant: FieldPlant; today: string; size?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => { if (canvas.current) drawPlantFigure(canvas.current, plant, today, size) }, [plant, today, size])
  return <canvas ref={canvas} className="eqb-plant-figure" style={{ width: size, height: size }} aria-hidden="true" />
}
