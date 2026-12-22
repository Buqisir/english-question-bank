/**
 * 小海湾画面（共享组件 CoveScene，K2，2026-12-10；Owner 12-10 12:44 PT 同意新建）。
 *
 * 规划：Fable 线程「规划全站人文关怀点」，方案 https://claude.ai/artifact/Q1KurPMiXZt3712ZYr1v6o ，
 * 第五版原型 https://claude.ai/artifact/1cUzdmER1BJr6WPnjEsgpY 。这里是原型的 React 版。
 *
 * - 分层 SVG + CSS 动效：后景（雾、光束、远岬、海、礁石、沙）一张 svg；前景（岸石、潮池）一张 svg；
 *   会动的东西每个是独立的小 svg（.eqb-cove-lay），按百分比放进 390×500 / 860×500 的坐标系。
 * - 手机竖幅和电脑横向全景同一套坐标：容器宽 ≥ 640 用 860 宽的全景，否则看全景的左段（390 宽）。
 * - 内容三层：纪念物（学生做过的事，位置由 coveSeed + id 算，不存）/ 常住（巨藻、草、海葵、海胆、礁石）/
 *   来访（鱼群、海鸥、寄居蟹、夜光藻，只按日历和钟点）。海湾里没有海獭（Owner 12-10 定）。
 * - 早晚四段按本地钟点；天气默认按日历（ecology.ts），K6 接真实天气时传 weather 覆盖，入参形状不变。
 * - 画面对读屏隐身（aria-hidden）：清单是正身，「今天海湾里有」的文字版由调用方放在清单区（coveTodayText）。
 * - 不认识的 kind（二期 kelp、flatstone 等）安静跳过。画里最多 COVE_SCENE_MAX 件，更早的只在清单里。
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { COVE_SCENE_MAX, flowerGrowth } from '../../../../shared/keepsakes/keepsakes.mjs'
import { hashSeed, seededOrder, seededRandom } from '../../../../shared/keepsakes/cove.mjs'
import { Pause, Play } from '../../icons'
import { Button } from '../Button.tsx'
import { CoveFlower } from './CoveFlower.tsx'
import { coveFlowerTip } from './flowerShape.ts'
import { CoveObjectUse } from './coveSymbols.tsx'
import { useCoveSymbols } from './coveSprite.ts'
import type { CoveLifeKey } from './coveCopy.ts'
import { calendarWeather, coveTimeOfDay, coveVisitors, type CoveTimeOfDay, type CoveWeather } from './ecology.ts'
import { COVE } from './palette.ts'
import './cove.css'

export type CoveKeepsake = { id: string | number; kind: string; day: string }

export type CoveSceneProps = {
  /** 用户的海湾种子（K1 接口的 coveSeed）。 */
  coveSeed: string | number
  /** 服务端按用户时区算好的今天（YYYY-MM-DD）。 */
  today: string
  keepsakes: readonly CoveKeepsake[]
  /** 新收的（K1 的 freshIds）：进来时淡入一次。不画红点、不写数字。 */
  freshIds?: readonly (string | number)[]
  selectedId?: string | number | null
  onSelectKeepsake?: (id: string | number) => void
  onSelectLife?: (key: CoveLifeKey) => void
  /** 早晚：不给就按本地钟点。 */
  timeOfDay?: CoveTimeOfDay
  /** 天气：不给就按日历。K6 接真实天气时传进来。 */
  weather?: CoveWeather
  /** 强制宽窄（预览用）；不给就按容器宽度。 */
  layout?: 'narrow' | 'wide'
  /** 只当一张画（个人空间页顶的窗景，BUB-571）：不动、点不了里面的东西、没有「静止」键；整块的点击由外面的链接管。 */
  pictureOnly?: boolean
  className?: string
}

const NARROW = 390
const WIDE = 860
const H = 500
const WIDE_MIN_PX = 640
const STILL_KEY = 'eqb.cove.still'

// 花位：岸石顶上，手机 10 个；电脑多右岸 4 个。按 coveSeed 洗过顺序再按时间先后放。
const FLOWER_SLOTS: readonly [number, number][] = [[30, 249], [64, 240], [98, 236], [130, 240], [154, 251], [24, 264], [170, 268], [48, 262], [80, 258], [114, 256]]
const FLOWER_SLOTS_WIDE: readonly [number, number][] = [[796, 306], [826, 300], [810, 318], [846, 312]]
// 物件位：石头在岸石上，海星在石上和水边，扇贝和蛤在浅滩；电脑多右边沙滩上的几个通用位。
const OBJECT_SLOTS: Record<string, readonly [number, number][]> = {
  stone: [[70, 300]],
  starfish: [[58, 452], [146, 360], [96, 478]],
  scallop: [[218, 474], [262, 490], [180, 488]],
  clam: [[244, 456], [204, 494], [152, 470]],
}
const OBJECT_SLOTS_WIDE: readonly [number, number][] = [[470, 476], [540, 488], [612, 470], [690, 488], [740, 470]]
const OBJECT_KINDS = new Set(Object.keys(OBJECT_SLOTS))
const MOVER_BUDGET = { narrow: 30, wide: 40 }

type Picked = { type: 'keepsake'; id: string | number } | { type: 'life'; key: CoveLifeKey }

function readStill() {
  try { return window.localStorage.getItem(STILL_KEY) === '1' } catch { return false }
}

export function CoveScene({
  coveSeed, today, keepsakes, freshIds, selectedId = null, onSelectKeepsake, onSelectLife,
  timeOfDay: forcedTod, weather: forcedWeather, layout, pictureOnly = false, className,
}: CoveSceneProps) {
  useCoveSymbols()
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const rootRef = useRef<HTMLDivElement>(null)
  const [measuredWide, setMeasuredWide] = useState(false)
  const [still, setStill] = useState(readStill)
  const [paused, setPaused] = useState(false)
  const [clockTod, setClockTod] = useState<CoveTimeOfDay>(() => coveTimeOfDay(new Date()))

  // 容器宽度决定全景还是左段（同一套坐标）。画之前先量一次，宽屏第一帧不会先闪手机那一段。
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el || layout) return
    setMeasuredWide(el.getBoundingClientRect().width >= WIDE_MIN_PX)
    const ro = new ResizeObserver(([entry]) => setMeasuredWide(entry.contentRect.width >= WIDE_MIN_PX))
    ro.observe(el)
    return () => ro.disconnect()
  }, [layout])

  // 滚出屏幕、切到后台自动停。
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    let visible = true
    const update = () => setPaused(!visible || document.hidden)
    const io = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update() })
    io.observe(el)
    document.addEventListener('visibilitychange', update)
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', update) }
  }, [])

  // 早晚跟着钟点走：每 10 分钟看一次（不给 timeOfDay 时）。
  useEffect(() => {
    if (forcedTod) return
    const timer = window.setInterval(() => setClockTod(coveTimeOfDay(new Date())), 10 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [forcedTod])

  const wide = layout ? layout === 'wide' : measuredWide
  const W = wide ? WIDE : NARROW
  const tod = forcedTod ?? clockTod
  const weather = forcedWeather ?? calendarWeather(today, tod)
  const night = tod === 'night'
  const visitors = coveVisitors(today, tod, weather)
  const fresh = useMemo(() => new Set((freshIds ?? []).map(String)), [freshIds])

  const pick = (p: Picked) => {
    if (p.type === 'keepsake') onSelectKeepsake?.(p.id)
    else onSelectLife?.(p.key)
  }

  // 一块独立的小 svg，按 W×500 坐标放。
  const lay = (key: string, x: number, y: number, w: number, h: number, viewBox: string, children: ReactNode,
    opts: { cls?: string; style?: Record<string, string | number>; tap?: Picked } = {}) => (
    <svg key={key} className={`eqb-cove-lay${opts.cls ? ` ${opts.cls}` : ''}`} viewBox={viewBox}
      data-tap={opts.tap && !pictureOnly ? '' : undefined}
      onClick={opts.tap && !pictureOnly ? () => pick(opts.tap!) : undefined}
      style={{ left: `${(x / W) * 100}%`, top: `${(y / H) * 100}%`, width: `${(w / W) * 100}%`, height: `${(h / H) * 100}%`, ...opts.style } as CSSProperties}>
      {children}
    </svg>
  )

  const layers: ReactNode[] = []
  let movers = 0
  const mover = (node: ReactNode) => { movers += 1; layers.push(node) }

  // 远处的巨藻（淡）
  const farKelp: [number, number, number, number, string, number, number, number][] = [[352, 150, 40, 300, COVE.kelpFar, 0.55, 7.5, -2], [322, 190, 34, 260, COVE.kelpFarther, 0.5, 9, -5]]
  if (wide) farKelp.push([640, 170, 40, 300, COVE.kelpFar, 0.5, 8.5, -3], [700, 200, 34, 260, COVE.kelpFarther, 0.45, 9.5, -6])
  const farLayers: ReactNode[] = []
  farKelp.forEach(([x, y, w, h, c, o, d, dl], i) => { movers += 1; farLayers.push(lay(`fk${i}`, x, y, w, h, '0 0 40 300', <Kelp c1={c} c2={c} />,
    { cls: 'eqb-cove-sway', style: { '--d': `${d}s`, '--o': `${dl}s`, '--a': '1.2deg', opacity: o } })) })
  if (wide) mover(lay('k2', 712, 250, 54, 250, '0 0 40 300', <Kelp c1={COVE.deepMint} c2={COVE.mint} />,
    { cls: 'eqb-cove-sway', style: { '--d': '9s', '--o': '-4s', '--a': '1.5deg' }, tap: { type: 'life', key: 'kelp' } }))
  // 近处的巨藻（常住）
  mover(lay('k1', wide ? 398 : 336, 236, 56, 264, '0 0 40 300', <Kelp c1={COVE.deepMint} c2={COVE.mint} />,
    { cls: 'eqb-cove-sway', style: { '--d': '8s', '--a': '1.6deg' }, tap: { type: 'life', key: 'kelp' } }))
  // 岸石上的草
  ;([[112, 300, -1], [136, 330, -3]] as const).forEach(([x, y, dl], i) => mover(lay(`g${i}`, x, y, 26, 22, '0 0 26 22',
    <path d="M13 22 C12 14 8 8 4 4 M13 22 C13 12 13 6 14 1 M13 22 C15 14 19 9 23 6 M13 22 C10 16 7 14 2 13" fill="none" stroke={COVE.mint} strokeWidth={1.8} strokeLinecap="round" />,
    { cls: 'eqb-cove-sway', style: { '--d': '6.5s', '--o': `${dl}s`, '--a': '2.4deg' } })))
  // 鱼群（来访）
  if (visitors.includes('fish')) mover(lay('fish', 196, 378, 64, 30, '0 0 64 30',
    ([[10, 8, 1], [30, 4, 0.9], [24, 17, 1.05], [46, 13, 0.95], [40, 25, 0.85]] as const).map(([x, y, k], i) => (
      <g key={i} transform={`translate(${x} ${y}) scale(${k})`}>
        <path d="M0 0 C4 -3.6 10 -3.6 14 0 C10 3.6 4 3.6 0 0 Z M0 0 L-4.5 -3 V3 Z" fill={COVE.deepMint} opacity={0.5} />
        <circle cx={10.6} cy={-0.6} r={0.8} fill="#fff" />
      </g>)),
    { cls: 'eqb-cove-swim', tap: { type: 'life', key: 'fish' } }))
  // 海鸥（来访）
  if (visitors.includes('gull')) mover(lay('gull', 24, 78, 46, 22, '0 0 46 22', <>
    <path d="M2 10 Q8 3 13 9 Q18 3 24 10" fill="none" stroke={COVE.gull} strokeWidth={2} strokeLinecap="round" />
    <path d="M28 17 Q32 12 35.5 16 Q39 12 43 17" fill="none" stroke={COVE.gull} strokeWidth={1.6} strokeLinecap="round" />
  </>, { cls: 'eqb-cove-glide', tap: { type: 'life', key: 'gull' } }))
  // 潮池：海葵（常住）
  ;([[306, 446, COVE.lavender, COVE.lavenderShade, -2], [350, 470, COVE.primrose, COVE.primroseShade, -5]] as const).forEach(([x, y, c1, c2, dl], j) => mover(lay(`an${j}`, x, y, 24, 24, '0 0 24 24', <>
    {Array.from({ length: 9 }, (_, i) => {
      const rad = ((-80 + i * 20) * Math.PI) / 180
      return <path key={i} d={`M12 17 Q ${12 + Math.sin(rad) * 4} 10 ${12 + Math.sin(rad) * 10} ${16 - Math.cos(rad) * 11}`} fill="none" stroke={i % 2 ? c1 : c2} strokeWidth={2.4} strokeLinecap="round" />
    })}
    <path d="M5 23 C5 16 19 16 19 23 Z" fill={c2} />
  </>, { cls: 'eqb-cove-sway', style: { '--d': '5.5s', '--o': `${dl}s`, '--a': '3deg' }, tap: { type: 'life', key: 'anemone' } })))
  // 海胆（常住，不动）
  layers.push(lay('urchin', 322, 462, 22, 22, '0 0 22 22', <CoveObjectUse kind="urchin" size={22} />, { tap: { type: 'life', key: 'urchin' } }))
  // 寄居蟹（来访）
  if (visitors.includes('crab')) mover(lay('crab', 264, 434, 26, 18, '0 0 26 18', <>
    <ellipse cx={12} cy={16.4} rx={9} ry={1.6} fill={COVE.ink} opacity={0.12} />
    <path d="M15 12 l5 3 M16 10.5 l6 1 M14 13 l3 3.4" stroke={COVE.slateInk} strokeWidth={1.3} strokeLinecap="round" />
    <path d="M3 14 C1 7 6 2 11 3 C16 4 18 9 15 14 Z" fill={COVE.primrose} stroke={COVE.slateInk} strokeWidth={1.1} />
    <path d="M6 12 C5 8 8 6 10.5 7 C12.5 8 12.5 10.5 10.5 11" fill="none" stroke={COVE.slateInk} strokeWidth={1} strokeLinecap="round" />
    <circle cx={18} cy={8.6} r={1.1} fill={COVE.slateInk} />
  </>, { cls: 'eqb-cove-crawl', tap: { type: 'life', key: 'crab' } }))
  // 夜光藻（夜里来访）
  if (visitors.includes('glow')) ([[214, 246, 0], [250, 270, -2], [300, 258, -4], [226, 318, -1], [352, 300, -3]] as const).forEach(([x, y, dl], i) => mover(lay(`glow${i}`, x, y, 30, 8, '0 0 30 8',
    <path d="M3 4 Q9 1 15 4 T27 4" fill="none" stroke={COVE.cyan} strokeWidth={2.2} strokeLinecap="round" />,
    { cls: 'eqb-cove-glint', style: { '--d': '5s', '--o': `${dl}s` }, tap: { type: 'life', key: 'glow' } })))
  // 气泡
  ;([[330, 452, 0], [340, 462, -4], [318, 470, -8]] as const).forEach(([x, y, dl], i) => mover(lay(`b${i}`, x, y, 8, 8, '0 0 8 8',
    <circle cx={4} cy={4} r={3} fill="none" stroke="#fff" strokeWidth={1.2} />, { cls: 'eqb-cove-rise', style: { '--o': `${dl}s` } })))

  // 纪念物：按时间先后（同日按 id），只取最近的 COVE_SCENE_MAX 件，不认识的 kind 跳过。
  const known = keepsakes.filter((k) => k.kind === 'flower' || OBJECT_KINDS.has(k.kind))
  const inScene = [...known].sort((a, b) => a.day.localeCompare(b.day) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }))
    .slice(-COVE_SCENE_MAX)
  const flowers = inScene.filter((k) => k.kind === 'flower')
  const objects = inScene.filter((k) => k.kind !== 'flower')
  const rings: ReactNode[] = []
  const ring = (x: number, y: number, r: number) => rings.push(
    <div key="ring" className="eqb-cove-ring" style={{ left: `${((x - r) / W) * 100}%`, top: `${((y - r) / H) * 100}%`, width: `${((2 * r) / W) * 100}%`, height: `${((2 * r) / H) * 100}%` }} />)

  const seedNum = hashSeed('slots', coveSeed)
  const objectsLayer: ReactNode[] = []
  const wideSpare = wide ? seededOrder(hashSeed(seedNum, 'wide'), OBJECT_SLOTS_WIDE.length).map((i) => OBJECT_SLOTS_WIDE[i]) : []
  const used: Record<string, number> = {}
  for (const item of objects) {
    const slots = OBJECT_SLOTS[item.kind]
    const order = seededOrder(hashSeed(seedNum, item.kind), slots.length)
    const n = (used[item.kind] = (used[item.kind] ?? -1) + 1)
    const pos = n < slots.length ? slots[order[n]] : wideSpare.shift()
    if (!pos) continue
    const [x, y] = pos
    const sz = item.kind === 'stone' ? 42 : 38
    objectsLayer.push(lay(`o${item.id}`, x - sz / 2, y - sz, sz, sz + 6, `0 0 ${sz} ${sz + 6}`, <>
      <ellipse cx={sz / 2} cy={sz - 4} rx={sz * 0.36} ry={3.2} fill={COVE.ink} opacity={0.12} />
      <CoveObjectUse kind={item.kind} size={sz} />
    </>, { cls: fresh.has(String(item.id)) ? 'eqb-cove-grow' : undefined, tap: { type: 'keepsake', id: item.id } }))
    if (String(item.id) === String(selectedId)) ring(x, y - sz / 2, sz / 2 + 4)
  }

  const flowerSlots = wide ? [...FLOWER_SLOTS.slice(0, 5), ...FLOWER_SLOTS_WIDE, ...FLOWER_SLOTS.slice(5)] : FLOWER_SLOTS
  const flowerOrder = seededOrder(hashSeed(seedNum, 'flower'), flowerSlots.length)
  // 洗过的花位按从后往前画（y 小的先画），前排的花压在后排上面。
  const placedFlowers = flowers.slice(-flowerSlots.length).map((item, i) => ({ item, pos: flowerSlots[flowerOrder[i]] }))
    .sort((a, b) => a.pos[1] - b.pos[1])
  for (const { item, pos: [x, y] } of placedFlowers) {
    const r = seededRandom(hashSeed('sway', coveSeed, item.id))
    const { t } = flowerGrowth(item.day, today)
    mover(lay(`f${item.id}`, x - 50, y - 124, 100, 128, '-50 -124 100 128', <CoveFlower coveSeed={coveSeed} id={item.id} t={t} night={night} />, {
      cls: `eqb-cove-sway${fresh.has(String(item.id)) ? ' eqb-cove-grow' : ''}`,
      style: { '--d': `${(5 + r() * 3).toFixed(2)}s`, '--o': `${(-r() * 6).toFixed(2)}s`, '--a': `${(1.2 + r() * 1.2).toFixed(2)}deg` },
      tap: { type: 'keepsake', id: item.id },
    }))
    if (String(item.id) === String(selectedId)) {
      const tip = coveFlowerTip(coveSeed, item.id, t)
      ring(x + tip.x, y + tip.y + (tip.spike ? 18 : 0), tip.spike ? 30 : 24)
    }
  }

  // 水光：会动的东西超预算时先减它。
  const clouds = weather.state === 'cloudy' || weather.state === 'rain' || weather.state === 'snow'
  const fixedLater = (clouds ? 3 : 0) + (weather.state === 'rain' || weather.state === 'snow' ? 1 : 0)
  const glints: [number, number, number, number][] = [[232, 262, 34, 0], [286, 284, 46, -3], [196, 300, 26, -5], [318, 330, 40, -1], [244, 352, 30, -4], [330, 398, 30, -6]]
  if (wide) glints.push([450, 270, 44, -2], [600, 350, 40, -5], [520, 400, 34, -1], [690, 300, 30, -3])
  const room = Math.max(0, (wide ? MOVER_BUDGET.wide : MOVER_BUDGET.narrow) - movers - fixedLater)
  const glintLayers = glints.slice(0, room).map(([x, y, w, dl], i) => lay(`gl${i}`, x, y, w, 6, '0 0 40 6',
    <path d="M3 3 H37" stroke="#fff" strokeWidth={2.4} strokeLinecap="round" />, { cls: 'eqb-cove-glint', style: { '--d': `${6 + (i % 3)}s`, '--o': `${dl}s` } }))

  const toggleStill = () => {
    setStill((value) => {
      try { window.localStorage.setItem(STILL_KEY, value ? '0' : '1') } catch { /* 存不了就只管这一次 */ }
      return !value
    })
  }

  const g = (name: string) => `${uid}-${name}`
  const url = (name: string) => `url(#${g(name)})`

  return (
    <div ref={rootRef} className={className ? `eqb-cove ${className}` : 'eqb-cove'}
      data-still={still || pictureOnly ? '' : undefined} data-paused={paused ? '' : undefined}
      data-wind={weather.windLevel || undefined} data-layout={wide ? 'wide' : 'narrow'}>
      <div className="eqb-cove-picture" aria-hidden="true" style={{ aspectRatio: `${W} / ${H}` }}>
        <svg className="eqb-cove-back" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice">
          <defs>
            <Mist id={g('m1')} color={COVE.dawnYellow} />
            <Mist id={g('m2')} color={COVE.cyan} />
            <Mist id={g('m3')} color={COVE.mintMist} />
            <Mist id={g('m4')} color={COVE.periwinkle} />
            <Mist id={g('m5')} color={COVE.lavender} />
            <linearGradient id={g('ray')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".8" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
            <linearGradient id={g('sea')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={COVE.seaTop} stopOpacity=".55" /><stop offset=".45" stopColor={COVE.seaMid} stopOpacity=".85" /><stop offset="1" stopColor={COVE.paleMint} /></linearGradient>
            <linearGradient id={g('haze')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={COVE.canvas} stopOpacity="0" /><stop offset=".5" stopColor={COVE.canvas} stopOpacity=".9" /><stop offset="1" stopColor={COVE.canvas} stopOpacity="0" /></linearGradient>
            <linearGradient id={g('rockA')} x1="0" y1="0" x2=".6" y2="1"><stop offset="0" stopColor={COVE.rockLight} /><stop offset="1" stopColor={COVE.rockShade} /></linearGradient>
            <linearGradient id={g('rockB')} x1="0" y1="0" x2=".3" y2="1"><stop offset="0" stopColor={COVE.rockDeepLight} /><stop offset="1" stopColor={COVE.rockDeep} /></linearGradient>
            <linearGradient id={g('sand')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={COVE.sandLight} stopOpacity="0" /><stop offset=".35" stopColor={COVE.sandLight} stopOpacity=".95" /><stop offset="1" stopColor={COVE.sand} /></linearGradient>
            <linearGradient id={g('deep')} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={COVE.mint} stopOpacity="0" /><stop offset="1" stopColor={COVE.mint} stopOpacity=".22" /></linearGradient>
          </defs>
          <rect width={WIDE} height={H} fill={COVE.canvas} />
          {/* 雾团和光束（雾色只在这里，BRAND §1.5 第 67 条；静态径向渐变，不做实时模糊） */}
          <circle cx="600" cy="80" r="210" fill={url('m1')} opacity=".55" /><circle cx="790" cy="190" r="190" fill={url('m5')} opacity=".4" />
          <circle cx="540" cy="330" r="180" fill={url('m3')} opacity=".6" /><circle cx="760" cy="380" r="170" fill={url('m2')} opacity=".5" />
          <path d="M520 0 L556 0 L690 500 L620 500 Z" fill={url('ray')} opacity=".3" />
          <circle cx="96" cy="74" r="150" fill={url('m1')} />
          <circle cx="312" cy="120" r="190" fill={url('m2')} opacity=".7" />
          <circle cx="350" cy="300" r="170" fill={url('m4')} opacity=".7" />
          <circle cx="40" cy="210" r="150" fill={url('m3')} opacity=".8" />
          <circle cx="250" cy="40" r="90" fill={url('m5')} opacity=".45" />
          <path d="M120 0 L170 0 L250 500 L150 500 Z" fill={url('ray')} opacity=".5" />
          <path d="M214 0 L236 0 L340 500 L296 500 Z" fill={url('ray')} opacity=".32" />
          {/* 远处的岬角 */}
          <path d="M262 214 C286 196 318 190 344 198 C366 204 380 210 390 212 C420 216 450 222 470 226 H262 Z" fill={COVE.headlandFar} opacity=".75" />
          <path d="M300 218 C322 206 352 204 390 208 C430 212 480 222 500 228 H300 Z" fill={COVE.headlandNear} opacity=".7" />
          <path d="M610 220 C640 200 690 196 724 206 C744 212 760 218 772 222 H610 Z" fill={COVE.headlandFar} opacity=".7" />
          {/* 海 */}
          <path d="M0 222 C90 216 220 220 390 218 C540 216 700 222 860 219 V500 H0 Z" fill={url('sea')} />
          <rect x="0" y="196" width={WIDE} height="56" fill={url('haze')} />
          <rect x="0" y="360" width={WIDE} height="140" fill={url('deep')} />
          {/* 开阔水面上的两块礁石（电脑全景） */}
          <ellipse cx="560" cy="318" rx="70" ry="7" fill={COVE.rockShade} opacity=".18" />
          <path d="M500 318 C504 280 524 250 552 246 C584 244 606 270 618 318 Z" fill={url('rockA')} />
          <path d="M512 300 C518 274 532 256 552 250 C570 248 586 258 596 272 C576 262 552 264 534 278 C524 286 516 294 512 300 Z" fill={COVE.rockTop} opacity=".85" />
          <path d="M632 318 C634 304 642 294 652 293 C662 293 668 304 670 318 Z" fill={url('rockB')} opacity=".8" />
          {/* 水里的礁石 */}
          <ellipse cx="300" cy="352" rx="52" ry="6" fill={COVE.rockShade} opacity=".18" />
          <path d="M258 352 C260 328 274 306 294 302 C314 300 332 318 340 352 Z" fill={url('rockA')} />
          <path d="M266 340 C270 322 280 308 294 304 C306 303 316 308 324 318 C310 312 294 314 282 324 C274 330 269 336 266 340 Z" fill={COVE.rockTop} opacity=".85" />
          {/* 浅滩的沙 */}
          <path d="M150 436 C210 414 300 416 390 428 C520 444 700 420 860 432 V500 H150 Z" fill={url('sand')} />
          <g fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="1.5" strokeLinecap="round">
            <path d="M236 458 q14 -5 28 0" /><path d="M300 470 q16 -5 32 0" /><path d="M252 484 q12 -4 24 0" /><path d="M340 452 q10 -4 20 0" />
            <path d="M470 474 q16 -5 32 0" /><path d="M560 458 q12 -4 24 0" /><path d="M640 484 q16 -5 32 0" /><path d="M700 462 q10 -4 20 0" />
          </g>
        </svg>

        {glintLayers}
        {farLayers}
        {/* 雾天的浓雾只盖远景和水面（排在岸石、纪念物前面画），纪念物在什么天气里都认得出 */}
        {weather.state === 'fog' && <div className="eqb-cove-fog" />}
        <div className="eqb-cove-tod" data-tod={tod} />
        {night && <div className="eqb-cove-moon" />}
        {weather.state !== 'clear' && weather.state !== 'wind' && <div className="eqb-cove-wx" data-wx={weather.state} />}
        {clouds && ([['4%', '7%', '34%', '0s'], ['46%', '13%', '40%', '-30s'], ['70%', '4%', '28%', '-55s']] as const).map(([left, top, width, o], i) => (
          <svg key={`cl${i}`} className="eqb-cove-cloud" style={{ left, top, width, '--o': o } as CSSProperties} viewBox="0 0 120 40">
            <g fill={weather.state === 'cloudy' ? '#fff' : COVE.cloudShade}><ellipse cx="38" cy="26" rx="30" ry="12" /><ellipse cx="62" cy="18" rx="26" ry="15" /><ellipse cx="88" cy="27" rx="24" ry="10" /></g>
            <ellipse cx="62" cy="31" rx="46" ry="6" fill={weather.state === 'cloudy' ? COVE.cloudShade : COVE.rockLight} opacity=".6" />
          </svg>
        ))}
        {(weather.state === 'rain' || weather.state === 'snow') && <div className="eqb-cove-fall" data-kind={weather.state} />}

        <svg className="eqb-cove-back eqb-cove-front" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice">
          {/* 右岸，只有电脑全景看得到 */}
          <path d="M860 292 C826 280 788 286 770 312 C752 344 754 430 768 500 H860 Z" fill={url('rockA')} />
          <path d="M860 292 C826 280 788 286 770 312 C790 300 826 296 860 304 Z" fill={COVE.rockTop} opacity=".9" />
          <path d="M860 296 C830 286 796 290 778 308 C800 298 830 296 860 302 Z" fill={COVE.mint} opacity=".55" />
          <path d="M860 420 C836 412 812 420 800 444 C792 462 792 482 796 500 H860 Z" fill={url('rockB')} />
          {/* 左边的岸石 */}
          <path d="M0 250 C34 232 86 226 128 236 C160 244 178 270 184 310 C190 360 190 430 186 500 H0 Z" fill={url('rockA')} />
          <path d="M0 250 C34 232 86 226 128 236 C150 242 168 254 182 272 C150 258 96 250 50 258 C28 262 12 268 0 274 Z" fill={COVE.rockTop} opacity=".9" />
          <path d="M0 386 C36 374 74 378 100 396 C128 416 142 456 148 500 H0 Z" fill={url('rockB')} />
          <path d="M0 386 C36 374 74 378 100 396 C108 402 115 410 120 420 C96 400 62 392 28 396 C16 398 6 400 0 403 Z" fill={COVE.rockMoss} opacity=".8" />
          <g fill={COVE.mint}>
            <path d="M182 300 q-3 -12 -8 -16 q7 3 10 10 q1 -10 6 -15 q-1 9 -2 21 Z" opacity=".8" />
            <path d="M118 238 q-2 -9 -6 -12 q6 2 8 8 q1 -8 5 -11 q-1 7 -2 15 Z" opacity=".7" />
          </g>
          <g fill="none" stroke={COVE.rockDeep} strokeOpacity=".35" strokeWidth="1.5" strokeLinecap="round">
            <path d="M146 286 c8 14 12 30 14 48" /><path d="M92 276 c-4 12 -4 24 0 38" /><path d="M160 372 c4 18 6 40 6 62" />
          </g>
          {/* 石顶的青苔 */}
          <path d="M6 252 C40 236 90 230 128 240 C150 246 166 256 178 270 C150 250 96 244 52 250 C32 253 18 256 6 262 Z" fill={COVE.mint} opacity=".55" />
          {/* 水线上的浅色边 */}
          <path d="M185 318 C189 356 190 400 188 446" fill="none" stroke={COVE.mistWhite} strokeOpacity=".8" strokeWidth="2" strokeLinecap="round" />
          <g fill={COVE.mistWhite} opacity=".85"><circle cx="176" cy="408" r="2.2" /><circle cx="170" cy="416" r="1.8" /><circle cx="178" cy="424" r="2" /><circle cx="166" cy="430" r="1.6" /><circle cx="174" cy="438" r="2.2" /></g>
          {/* 潮池 */}
          <ellipse cx="334" cy="470" rx="44" ry="20" fill={COVE.seaTop} opacity=".8" />
          <ellipse cx="334" cy="468" rx="36" ry="14" fill={COVE.cyan} opacity=".45" />
          <g fill={COVE.stoneTop}>
            <ellipse cx="292" cy="474" rx="9" ry="6" /><ellipse cx="304" cy="486" rx="8" ry="5" /><ellipse cx="322" cy="492" rx="10" ry="5.5" /><ellipse cx="346" cy="492" rx="9" ry="5" />
            <ellipse cx="368" cy="486" rx="9" ry="6" /><ellipse cx="378" cy="472" rx="8" ry="6" /><ellipse cx="366" cy="454" rx="8" ry="4.5" /><ellipse cx="300" cy="458" rx="8" ry="4.5" />
          </g>
          <g fill={COVE.pebbleTop}><ellipse cx="291" cy="472" rx="5" ry="2.6" /><ellipse cx="321" cy="490" rx="6" ry="2.4" /><ellipse cx="367" cy="484" rx="5" ry="2.4" /></g>
        </svg>

        {layers}
        {objectsLayer}
        {rings}
      </div>
      {!pictureOnly && (<Button className="eqb-cove-still" tone="strong" icon={still ? <Play size={16} /> : <Pause size={16} />}
        aria-pressed={still} onClick={toggleStill}>{still ? '继续' : '静止'}</Button>)}
    </div>
  )
}

function Mist({ id, color }: { id: string; color: string }) {
  return <radialGradient id={id}><stop offset="0" stopColor={color} /><stop offset="1" stopColor={color} stopOpacity="0" /></radialGradient>
}

function Kelp({ c1, c2 }: { c1: string; c2: string }) {
  const pts = [[19, 262, 1], [21, 228, -1], [22, 194, 1], [19, 160, -1], [16, 126, 1], [17, 92, -1], [20, 60, 1], [21, 30, -1]]
  return <>
    <path d="M20 300 C 12 240 28 190 18 130 C 10 80 24 40 20 6" fill="none" stroke={c1} strokeWidth={3.2} strokeLinecap="round" />
    {pts.map(([x, y, d], i) => {
      const L = 24 - i * 1.2
      return <path key={i} d={`M${x} ${y} C ${x + d * L * 0.4} ${y - 12}, ${x + d * L} ${y - 16}, ${x + d * L * 1.05} ${y - 6} C ${x + d * L * 0.8} ${y + 4}, ${x + d * L * 0.3} ${y + 4}, ${x} ${y} Z`} fill={i % 2 ? c2 : c1} />
    })}
  </>
}
