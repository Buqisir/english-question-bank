// 小海湾花田的画面（BUB-574，2026-12-22）：一张 canvas，花按日子长、跟着风摇，点一株镜头凑近。
// 由原型 /mnt/project-files/cove-otter/field-prototype/app.js 收进来，去掉了试看工具；画什么由 model 给，
// 这里不碰接口和存储。文字一律在外面的 React 里写，画面对读屏隐身。
import { daysBetween } from '../../../../../shared/keepsakes/keepsakes.mjs'
import { FEED_BRANCH_DAYS, FOUND_PLANTS } from '../../../../../shared/keepsakes/coveField.mjs'
import { clamp, dot, lerp, mix, rng, seg, smooth } from './kit.js'
import { WHALE, back, clouds, crack, glints, ground, gulls, layout, light, pool, seedling, shelf, tuft, tufts, whale } from './scene.js'
import { SPECIES } from './species/index.js'
import { CALM, airAt, falling, petals, rainbow, ripples, skyClouds, snowCap, veil } from './weather.js'
import { hashSeed } from '../../../../../shared/keepsakes/cove.mjs'

// 坡上十片地，各占哪儿（占宽、占高的比例）；第一颗种子落在坡中间，抬头就是海上的日光。
const PLOTS = [[0.2, 0.5], [0.5, 0.32], [0.68, 0.55], [0.42, 0.95], [0.12, 0.95], [0.32, 0.25], [0.8, 0.3], [0.05, 0.6], [0.36, 0.62], [0.55, 0.75]]
const FIRST = [0.55, 0.34]
const POOL_SPOTS = {
  stone: { kind: 'stone', u: -0.5, v: 0.22, r: -0.1, k: 1 },
  starfish: { kind: 'star', u: 0.02, v: 0.34, r: 0.25, k: 1.05 },
  scallop: { kind: 'scallop', u: 0.52, v: 0.1, r: 0.12, k: 0.95 },
  clam: { kind: 'clam', u: -0.2, v: -0.22, r: -0.12, k: 0.85 },
}
const MOUND = ['#A3B99C', '#94AE8D', '#849F80', '#759272']
const MOUND_RICH = ['#8FA283', '#83966F', '#758863', '#677A57']
const NEW_SOIL = '#9B8767'
// 刚出土的苗按真比例只有几像素高，头几天画大一些，长叶子时收回真大小。
const youth = (day, species) => 1 + 1.6 * (1 - smooth(seg(day / species.full, 0.02, 0.4)))
const STRIPS = 8
// 海石竹发现那天已经长出叶子；鲸来过以后，隔些日子还会路过。
const CRACK_LEAD = 5
const WHALE_REST = 70
const WHALE_ONE_IN = 5
const NO_FLUTTER = () => 0

/** 第 day 天（种下那天是第 1 天）时，施肥添的枝各从第几天开始长。 */
function branchDays(plant) {
  return FEED_BRANCH_DAYS.map(count => (plant.feeds[count - 1] ? daysBetween(plant.day, plant.feeds[count - 1]) + 1 : undefined))
}

function paintPlant(c, plant, species, day, options) {
  species.draw({ c, born: branchDays(plant), form: plant.form, flutter: NO_FLUTTER, b: 0, night: 0, detail: false, ...options }, day, rng(plant.seed))
}

// 白鲁冰花：同一份画法，把紫的蓝的换成白的，叶子不动。
const whites = new Map()
function whiten(color) {
  if (whites.has(color)) return whites.get(color)
  const [r, g, b] = color[0] === '#' ? [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)) : color.match(/[\d.]+/g).map(Number)
  const t = 0.8 + 0.2 * Math.min(1, (r + g + b) / 705)
  const white = b < g * 1.02 || b < r ? color : `rgb(${Math.round(255 * t)},${Math.round(254 * t)},${Math.round(249 * t)})`
  whites.set(color, white)
  return white
}
const toneOf = (plant, tone) => (plant.white ? color => tone(whiten(color)) : tone)

let figureTone = null
/** 清单里的小图：海石竹、鲸。 */
export function drawFindFigure(canvas, kind, size) {
  const pixels = Math.round(size * Math.min(3, window.devicePixelRatio || 1))
  canvas.width = canvas.height = pixels
  const c = canvas.getContext('2d')
  const L = light({ dawn: 0, day: 1, dusk: 0, night: 0 })
  const V = { W: 1000, H: 600, hz: 180, tall: false, S: 1 }
  // 先问它画在哪儿，再把那一块放大到整格。
  const paint = kind === 'whale' ? () => whale(c, V, L, 3) : () => crack(c, V, L, 30, 0)
  const [x, y, r] = paint()
  c.clearRect(0, 0, pixels, pixels)
  const span = r * (kind === 'whale' ? 2.5 : 1.7)
  const k = pixels / span
  c.setTransform(k, 0, 0, k, (span / 2 - x) * k, (span / 2 - y + (kind === 'whale' ? r * 0.32 : 0)) * k)
  paint()
}

export function drawPlantFigure(canvas, plant, today, size) {
  const species = SPECIES[plant.species]
  if (!species) return
  figureTone ??= light({ dawn: 0, day: 1, dusk: 0, night: 0 }).plantTone(0)
  const pixels = Math.round(size * Math.min(3, window.devicePixelRatio || 1))
  const day = Math.max(1, (daysBetween(plant.day, today) ?? 0) + 1)
  // 每株歪的方向和宽窄都不一样：先粗画一遍量出墨迹在哪，再对准花的上半截放大。
  const span = species.height * 2.4
  const probe = document.createElement('canvas')
  probe.width = probe.height = 96
  const q = probe.getContext('2d', { willReadFrequently: true })
  const k = 96 / span
  q.setTransform(k, 0, 0, k, 48, 80)
  paintPlant(q, plant, species, day, { tone: toneOf(plant, figureTone), scale: 1 })
  const { data } = q.getImageData(0, 0, 96, 96)
  let left = 96
  let right = 0
  let top = 96
  let bottom = 0
  for (let y = 0; y < 96; y += 1) for (let x = 0; x < 96; x += 1) {
    if (data[(y * 96 + x) * 4 + 3] < 40) continue
    left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1)
  }
  if (right <= left) return
  const side = Math.max(16, (right - left) / k, ((bottom - top) / k) * 0.78) * 1.14
  const x0 = ((left + right) / 2 - 48) / k - side / 2
  const y0 = (top - 80) / k - side * 0.06
  canvas.width = canvas.height = pixels
  const c = canvas.getContext('2d')
  const scale = pixels / side
  c.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale)
  paintPlant(c, plant, species, day, { tone: toneOf(plant, figureTone), scale: size / side, detail: true })
}

export function createCoveFieldView({ canvas, box, model, mode = 'page', timeOfDay = 'day', weather = { state: 'clear', windLevel: 0 }, onFocus }) {
  const c = canvas.getContext('2d')
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
  const isWindow = mode === 'window'
  let sky = weather
  // 日子一律换成「从最早那株种下起的第几天」，画面里只认这个数。
  const origin = model.plants.reduce((first, plant) => (plant.day < first ? plant.day : first), model.today)
  const dayNo = day => (daysBetween(origin, day) ?? 0) + 1
  const now = Math.max(1, dayNo(model.today))
  const plants = model.plants.filter(plant => SPECIES[plant.species]).map(source => ({
    source, sp: SPECIES[source.species], day: dayNo(source.day), feeds: source.feeds.map(dayNo), seed: source.seed, form: source.form,
    born: branchDays(source), k: source.parent ? 0.8 : 1, white: source.white, moon: source.species === 'epiphyllum' ? { turn: now % 3, u: 0, g: 0, limp: 0 } : undefined, b: 0, v: 0, sprout: 1, slot: null, fly: undefined,
  }))
  for (const p of plants) p.parent = p.source.parent ? plants.find(other => other.source.key === p.source.parent) ?? null : null
  const poolItems = (model.pool ?? []).map(item => ({ ...POOL_SPOTS[item.kind], day: dayNo(item.day) }))

  const thrift = model.finds?.find(item => item.kind === 'thrift')
  const whaleDay = model.finds?.find(item => item.kind === 'whale')?.day
  const whaleToday = Boolean(whaleDay) && (whaleDay === model.today || hashSeed('whale', whaleDay, model.today) % WHALE_ONE_IN === 0)
  let whaleT = whaleToday ? -3.5 : null
  const spots = {}

  const weights = { dawn: 0, day: 0, dusk: 0, night: 0, [timeOfDay]: 1 }
  let tod = timeOfDay
  let V = null
  const nightly = () => weights.night > 0.6
  let air = { ...airAt(sky.state, 0, timeOfDay === 'night') }
  let airKey = ''
  let L = light(weights, air)
  let lightKey = 0
  let dpr = 1
  let grass = []
  let order = []
  let T = 0
  let today = now
  let anim = null
  let still = false
  let visible = true
  let dirty = true
  let raf = 0
  let last = 0
  let acc = 0
  let slow = 0
  // 省力的画法：每株先画成一张小图，风来时切成几条错开。手机慢、近看时别的花、页顶那一条走它。
  let slowPhone = isWindow
  // 变天、换时段时小图要换颜色：一帧只换几株，别的下一帧再换，慢手机才不会顿。
  let recolor = Infinity
  // 下雪时每株都走小图，才能在朝天的边上积一层雪。
  const light2d = () => slowPhone || air.snow > 0.05
  const cam = { x: 0, y: 0, z: 1, f: 0 }
  let near = null
  let view = 'home'
  let focus = null
  let find = null
  let focusDay = 0
  let focusAnim = null
  let moving = false
  const backdrop = document.createElement('canvas')
  const land = document.createElement('canvas')
  let baked = ''

  const quiet = () => still || reduce.matches
  const emit = () => onFocus?.(focus && { plant: focus.source, day: focusDay, age: Math.max(1, now - focus.day + 1) })

  // 同一种花挨着长，成片才好看。按种下的先后挑位置，先来的不会被后来的挤走。
  function assign() {
    const free = V.slots.map(slot => ({ ...slot }))
    // 昙花和四叶草的地方一直留着，哪天来了也不会挤动别的花。
    const kept = {}
    if (!isWindow) for (const { species } of Object.values(FOUND_PLANTS)) {
      const [hx, hy] = SPECIES[species].home.slice(V.tall ? 2 : 0)
      const nearest = free.reduce((a, b) => (Math.hypot(b.x / V.W - hx, b.y / V.H - hy) < Math.hypot(a.x / V.W - hx, a.y / V.H - hy) ? b : a))
      kept[species] = free.splice(free.indexOf(nearest), 1)[0]
    }
    plants.forEach((p, n) => {
      if (kept[p.source.species]) { p.slot = kept[p.source.species]; return }
      const [hx, hy] = n || isWindow ? PLOTS[p.source.plot] : FIRST
      const mother = p.parent?.slot
      let best = -1
      let distance = Infinity
      free.forEach((s, i) => {
        const d = mother
          ? Math.hypot((s.x - mother.x) / V.W * 1.6, (s.row - mother.row) / 5)
          : Math.hypot((s.x / V.W - hx) * (n ? 1.25 : 2), isWindow ? 0 : s.row / 3 - hy)
            + (s.row === 0 && !isWindow ? 0.12 : 0) + (p.sp.height > 90 && s.row === V.rows.length - 1 ? 0.16 : 0)
        if (d < distance) { distance = d; best = i }
      })
      p.slot = best < 0 ? null : free.splice(best, 1)[0]
      if (p.slot) p.slot.s *= p.k
    })
    order = plants.filter(p => p.slot).sort((a, b) => a.slot.y - b.slot.y)
  }

  function resize() {
    const W = box.clientWidth
    const H = box.clientHeight
    if (!W || !H) return
    dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(W * dpr)
    canvas.height = Math.round(H * dpr)
    V = layout(W, H, isWindow ? 'window' : 'slope')
    grass = tufts(V)
    assign()
    baked = ''
    if (focus) { if (focus.slot) aim(focus); else close() }
    if (find) aimFind()
    Object.assign(cam, target())
    dirty = true
  }

  // —— 镜头 ——
  function homeView() { // 花还少的时候镜头近一些，花多了慢慢退开；画里总留着海，长出来的花都在画里
    if (isWindow) return { x: 0, y: 0, z: 1, f: 0 }
    const lead = plants[0]?.slot
    const x0 = lead ? lead.x : V.W * 0.55
    const y0 = lead ? lead.y : V.H * 0.6
    let n = 0
    let left = x0
    let right = x0
    let bottom = y0
    for (const p of plants) {
      if (!p.slot || p.fly !== undefined) continue
      const a = smooth(seg((today - p.day + 1) * p.sprout, 0, 5))
      if (a <= 0) continue
      n += a * (p.parent ? 0.5 : 1)
      left = Math.min(left, lerp(x0, p.slot.x, a))
      right = Math.max(right, lerp(x0, p.slot.x, a))
      bottom = Math.max(bottom, lerp(y0, p.slot.y, a))
    }
    // 刚冒头的苗只有几像素高：头几天凑得更近，等它长起来再退开。
    const tiny = plants[0] ? 1 - smooth(seg((today - plants[0].day + 1) / plants[0].sp.full, 0.05, 0.4)) : 0
    const close2 = lerp(lerp(2.05, 3.4, n < 1.5 ? tiny : 0), 1, Math.pow(smooth(seg(n, 0.8, 8)), 0.8))
    const z = clamp(Math.min(close2, V.W / (right - left + V.W * (V.tall ? 0.3 : 0.24)), V.H / (bottom - V.hz * 0.72 + V.H * 0.1)), 1, 3.4)
    const mx = (V.W / 2) * (1 - 1 / z)
    const my = (V.H / 2) * (1 - 1 / z)
    const top = Math.min(bottom - (V.H * 0.82) / z, V.hz * 0.7)
    return { z, x: clamp((left + right) / 2 - V.W / 2, -mx, mx), y: clamp(top + V.H / 2 / z - V.H / 2, -my, my), f: 0 }
  }
  const target = () => (view === 'focus' ? near : homeView())

  function aim(p) { // 镜头推到这一株跟前；电脑上让到左边，手机上让到卡片上面
    const s = p.slot
    const z = clamp((V.tall ? V.H * 0.33 : V.H * 0.74) / (p.sp.height * 1.12 * s.s), 1.2, 5.5)
    const cx = V.tall ? V.W * 0.5 : V.W * 0.33
    const by = V.tall ? V.H * 0.385 : V.H * 0.88
    const mx = (V.W / 2) * (1 - 1 / z)
    const my = (V.H / 2) * (1 - 1 / z)
    near = {
      z, f: 1,
      x: clamp(s.x - V.W / 2 - (cx - V.W / 2) / z, -mx - V.W * 0.2, mx + V.W * 0.2),
      y: clamp(s.y - V.H / 2 - (by - V.H / 2) / z, -my, V.tall ? my + (V.H * 0.5) / z : my),
    }
    view = 'focus'
  }
  function aimFind() {
    const [x, y, r] = spots[find.kind] ?? (find.kind === 'whale' ? [V.W * (V.tall ? 0.32 : 0.385), V.hz + V.H * 0.03, 40 * V.S * (V.tall ? 1.15 : 1.6)] : [V.W * 0.905, V.H * 0.75, 30 * V.S])
    const z = clamp(V.H * (V.tall ? 0.11 : 0.17) * (find.kind === 'whale' ? 1.5 : 1) / r, 1.2, 4.5)
    const cx = V.tall ? V.W * 0.5 : V.W * 0.33
    const cy = V.tall ? V.H * 0.24 : V.H * 0.52
    near = { z, f: 0, x: x - V.W / 2 - (cx - V.W / 2) / z, y: y - V.H / 2 - (cy - V.H / 2) / z }
    view = 'focus'
  }
  const camera = k => {
    k.translate(V.W / 2, V.H / 2)
    k.scale(cam.z, cam.z)
    k.translate(-V.W / 2 - cam.x, -V.H / 2 - cam.y)
  }

  // —— 画 ——
  const windAt = x => { // 一阵阵的风从左往右走过坡地
    const p = x / (V.W * 0.42) - T * 0.62
    const gust = 0.55 + 0.45 * Math.sin(T * 0.21) * Math.sin(T * 0.13 + 1)
    return ((Math.sin(p) * 0.055 + Math.sin(p * 2.3 + 1) * 0.018) * gust + 0.02) * ([1, 1.35, 1.8][sky.windLevel] ?? 1) + 0.04 * air.rain
  }
  const ageOf = p => (p === focus ? focusDay : (today - p.day + 1) * p.sprout)

  function mound(p, day) { // 花脚下的土：添过肥的更宽、颜色更深
    const s = p.slot
    const grown = smooth(seg(day / p.sp.full, 0, 0.9))
    const upTo = p === focus ? focusDay + p.day - 1 : today
    const rich = clamp(p.feeds.filter(d => d <= upTo).length / 15)
    const shade = Math.min(3, Math.round((1 - s.depth) * 3))
    const fresh = 1 - smooth(seg(day / p.sp.full, 0.05, 0.4))
    const w = lerp(8.5, 25, grown) * (1 + 0.22 * rich) * (1 + 0.7 * fresh) * s.s
    const h = lerp(2.4, 4.4, grown) * (1 + 0.3 * rich) * (1 + 0.7 * fresh) * s.s
    dot(c, s.x, s.y + s.s, w, L.ground(mix(MOUND[shade], NEW_SOIL, 0.75 * fresh)), h)
    if (rich > 0.02) dot(c, s.x, s.y + s.s * 1.3, w * (0.45 + 0.3 * rich), L.ground(MOUND_RICH[shade]), h * (0.5 + 0.25 * rich))
  }

  function drawVector(p, day) { // 一笔一笔画：近看的那株、电脑上平时都走这条
    const s = p.slot
    const flip = p.seed % 2 ? 1 : -1
    const sway = quiet() ? 0 : 1
    c.save()
    c.translate(s.x, s.y)
    const big = youth(day, p.sp)
    c.scale(s.s * flip * big, s.s * big)
    p.sp.draw({
      c, born: p.born, form: p.form, flip, b: p.b * flip, night: L.night, time: sway ? T : undefined, moon: p.moon,
      tone: toneOf(p, L.plantTone(p === focus ? s.depth * (1 - cam.f) : s.depth)), scale: s.s * cam.z, detail: s.s * cam.z > 1.7,
      flutter: i => sway * Math.sin(T * 1.25 + i * 1.7 + p.seed) * 0.7 + p.b * 6,
    }, day, rng(p.seed))
    c.restore()
  }

  function drawSprite(p, day) {
    const s = p.slot
    const sp = p.sp
    const zoom = p === focus ? Math.min(near.z, 5) : Math.ceil(Math.min(view === 'home' ? cam.z : 1.9, 1.9) * 4) / 4
    const branches = p.born.map(b => (b === undefined ? 0 : Math.round(clamp(day - b, 0, sp.full * 1.4) * 6)))
    const moon = p.moon ? `${p.moon.turn}${Math.round(p.moon.u * 24)}${Math.round(p.moon.g * 24)}${Math.round(p.moon.limp * 24)}` : ''
    const key = `${Math.round(Math.min(day, sp.full * 2) * 6)}|${moon}|${branches}|${s.s.toFixed(3)}|${dpr}|${zoom}`
    const half = sp.height * 0.78
    const top = sp.height * 1.22
    const foot = sp.height * 0.1
    const k = s.s * dpr * zoom
    if (p.key !== key || (p.light !== lightKey && recolor > 0)) {
      if (p.key === key) recolor -= 1
      const image = p.image ?? (p.image = document.createElement('canvas'))
      const W = Math.ceil(half * 2 * k)
      const H = Math.ceil((top + foot) * k)
      if (image.width !== W || image.height !== H) { image.width = W; image.height = H }
      const q = image.getContext('2d')
      q.setTransform(1, 0, 0, 1, 0, 0)
      q.clearRect(0, 0, W, H)
      q.setTransform(k * (p.seed % 2 ? 1 : -1), 0, 0, k, half * k, top * k)
      sp.draw({ c: q, born: p.born, form: p.form, moon: p.moon, tone: toneOf(p, L.plantTone(p === focus ? 0 : s.depth)), b: 0, night: L.night, scale: s.s * (p === focus ? zoom : 1), detail: p === focus, flutter: NO_FLUTTER }, day, rng(p.seed))
      if (air.snow > 0.05) snowCap(q, image, air.snow, 1.5 * k / Math.sqrt(p === focus ? zoom : 1), L.flake)
      p.key = key
      p.light = lightKey
    }
    const { image } = p
    const x0 = s.x - half * s.s
    const y0 = s.y - top * s.s
    const width = image.width / dpr / zoom
    const height = image.height / dpr / zoom
    if (Math.abs(p.b) < 0.004) { c.drawImage(image, x0, y0, width, height); return }
    if (focus) {
      const shear = -p.b * 0.5
      c.save()
      c.transform(1, 0, shear, 1, -shear * s.y, 0)
      c.drawImage(image, x0, y0, width, height)
      c.restore()
      return
    }
    const offset = u => p.b * sp.height * s.s * 0.62 * Math.pow(clamp(u), 1.7)
    const h = image.height / STRIPS
    for (let i = 0; i < STRIPS; i += 1) {
      const from = i * h
      const to = Math.min(image.height, from + h + 1)
      const ya = y0 + from / dpr / zoom
      const yb = y0 + (from + h) / dpr / zoom
      const oa = offset((s.y - ya) / (top * s.s))
      const ob = offset((s.y - yb) / (top * s.s))
      const shear = (ob - oa) / (yb - ya)
      c.save()
      c.transform(1, 0, shear, 1, oa - shear * ya, 0)
      c.drawImage(image, 0, from, image.width, to - from, x0, ya, width, (to - from) / dpr / zoom)
      c.restore()
    }
  }

  function drawPlant(p, day, sprite) {
    if (air.rain < 0.02) { drawStanding(p, day, sprite); return }
    c.save() // 雨打着，花矮下去一点
    c.translate(0, p.slot.y)
    c.scale(1, 1 - 0.05 * air.rain)
    c.translate(0, -p.slot.y)
    drawStanding(p, day, sprite)
    c.restore()
  }
  function drawStanding(p, day, sprite) {
    if (!sprite) { drawVector(p, day); return }
    const big = youth(day, p.sp)
    if (big < 1.01) { drawSprite(p, day); return }
    c.save()
    c.translate(p.slot.x, p.slot.y)
    c.scale(big, big)
    c.translate(-p.slot.x, -p.slot.y)
    drawSprite(p, day)
    c.restore()
  }

  const drawLand = k => { V.rows.forEach((_, i) => ground(k, V, L, i)); shelf(k, V, L) }
  const bakeKey = () => `${cam.x.toFixed(1)}|${cam.y.toFixed(1)}|${cam.z.toFixed(3)}|${lightKey}|${canvas.width}x${canvas.height}`
  function bake() { // 镜头停住时，天海和坡地各存成一张图
    for (const [image, paint] of [[backdrop, k => back(k, V, L)], [land, drawLand]]) {
      image.width = canvas.width
      image.height = canvas.height
      const k = image.getContext('2d')
      k.setTransform(dpr, 0, 0, dpr, 0, 0)
      camera(k)
      paint(k)
    }
    baked = bakeKey()
  }

  function frame() {
    if (!moving && baked !== bakeKey()) bake()
    const at = quiet() ? 1 : T
    recolor = quiet() ? Infinity : 3
    const layer = (image, paint) => {
      if (!moving) { c.drawImage(image, 0, 0, V.W, V.H); return }
      c.save(); camera(c); paint(c); c.restore()
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    layer(backdrop, k => back(k, V, L))
    c.save()
    camera(c)
    rainbow(c, V, L)
    skyClouds(c, V, L, at)
    glints(c, V, L, at)
    if (!isWindow) gulls(c, V, L, at)
    spots.whale = whaleT === null ? null : whale(c, V, L, quiet() ? 3 : whaleT)
    c.restore()
    layer(land, drawLand)
    c.save()
    camera(c)
    clouds(c, V, L, at)
    pool(c, V, L, poolItems.filter(item => item.day <= today), at)
    ripples(c, V, L, at)
    if (thrift && V.kind === 'slope') spots.thrift = crack(c, V, L, today - dayNo(thrift.day) + CRACK_LEAD, quiet() ? 0 : windAt(V.W * 0.905) * 1.2)
    veil(c, V, L, 0, at)
    let veiled = 1
    let g = 0
    const grassUpTo = y => { while (g < grass.length && grass[g].y < y) { tuft(c, grass[g], L, quiet() ? 0 : windAt(grass[g].x)); g += 1 } }
    for (const p of order) {
      grassUpTo(p.slot.y)
      while (veiled <= p.slot.row) { veil(c, V, L, veiled, at); veiled += 1 }
      const day = ageOf(p)
      if (day <= 0 || p.fly !== undefined) continue
      if (focus && p !== focus) { // 近看一株时别的退远：后面的淡下去，挡在前面的让开
        const alpha = p.slot.y > focus.slot.y ? 1 - cam.f : 1 - cam.f * 0.62
        if (alpha < 0.03) continue
        c.globalAlpha = alpha
        mound(p, day)
        drawPlant(p, day, true)
        c.globalAlpha = 1
        continue
      }
      mound(p, day)
      drawPlant(p, day, air.snow > 0.05 || (light2d() && p !== focus))
    }
    if (!focus) grassUpTo(Infinity)
    if (!focus) while (veiled < V.rows.length) { veil(c, V, L, veiled, at); veiled += 1 }
    petals(c, V, L, at, openColors())
    for (const p of plants) { // 种子从海上飘来，越落越慢
      if (p.fly === undefined || !p.slot) continue
      const s = p.slot
      const u = clamp(p.fly)
      const e = 1 - Math.pow(1 - u, 1.7)
      const x0 = s.x + (V.W * 0.34) / cam.z
      const y0 = Math.max(V.hz * 0.5, s.y - (V.H * 0.36) / cam.z)
      seedling(c, lerp(x0, s.x, e) + Math.sin(u * 9) * 9 * (1 - u) * V.S,
        lerp(y0, s.y - 3 * s.s, u * u * 0.55 + u * 0.45) + Math.sin(u * 7 + 1) * 7 * (1 - u) * V.S, lerp(1.1, 0.95, u) * Math.max(0.9, s.s), T, L)
    }
    c.restore()
    falling(c, V, L, at, sky.windLevel)
  }
  const openColors = () => order.filter(p => today - p.day + 1 > p.sp.full * 0.8 && p.fly === undefined).map(p => (p.white ? '#FBFAF4' : p.sp.petal)).slice(0, 8)

  // 变天：量慢慢走到新的天气；分成一格一格地换颜色，免得每一帧都重画整片坡。
  function changeWeather(dt) {
    const goal = airAt(sky.state, quiet() ? 0 : T, nightly())
    for (const key in air) air[key] = quiet() ? goal[key] : air[key] + clamp(goal[key] - air[key], -dt / 3.2, dt / 3.2)
    const key = Object.values(air).map(value => Math.round(value * 20)).join()
    if (key === airKey) return
    airKey = key
    L = light(weights, air)
    lightKey += 1
  }
  const settled = () => { const goal = airAt(sky.state, quiet() ? 0 : T, nightly()); return Object.keys(air).every(key => Math.abs(goal[key] - air[key]) < 0.001) }

  // 昙花：天黑以后用好几秒慢慢打开，天亮合上；换到下一夜，开的是另一朵。
  function moonlit(p, dt) {
    const m = p.moon
    const before = m.u
    if (nightly() && today - p.day + 1 >= p.sp.full * 0.9) {
      if (m.limp > 0) Object.assign(m, { turn: m.turn + 1, u: 0, g: 0, limp: 0 })
      m.u = quiet() ? 1 : Math.min(1, m.u + dt / 9)
      m.g = Math.max(m.g, m.u)
    } else if (m.u > 0) {
      const k = quiet() ? 1 : dt / 3.2
      m.u = Math.max(0, m.u - k)
      m.limp = Math.min(1, m.limp + k)
    }
    if (m.u !== before) dirty = true
  }

  // —— 走时间 ——
  function step(at) {
    raf = requestAnimationFrame(step)
    if (!V || document.hidden || !visible) { last = at; return }
    const elapsed = Math.min(0.05, (at - last) / 1000)
    last = at
    const goal = target()
    moving = Math.abs(goal.z - cam.z) * 90 + Math.hypot(goal.x - cam.x, goal.y - cam.y) + Math.abs(goal.f - cam.f) * 60 > 0.25
    const busy = anim || focusAnim || moving || (quiet() && !settled()) || weights[tod] < 1 || plants.some(p => Math.abs(p.v) > 0.25 || p.fly !== undefined || p.sprout < 1)
    if (quiet() && !busy && !dirty) return
    acc += elapsed
    if (!busy && !dirty && acc < (isWindow ? 1 / 22 : 1 / 32)) return
    const dt = acc
    acc = 0
    dirty = false
    const started = performance.now()
    if (!quiet()) T += dt
    if (weights[tod] < 1) {
      const k = quiet() ? 1 : dt / 1.1
      for (const key in weights) weights[key] = clamp(weights[key] + (key === tod ? k : -k))
      const sum = Object.values(weights).reduce((a, b) => a + b, 0)
      for (const key in weights) weights[key] = weights[tod] >= 1 ? (key === tod ? 1 : 0) : weights[key] / sum
      L = light(weights, air)
      lightKey += 1
    }
    changeWeather(dt)
    if (whaleT !== null && !quiet()) {
      whaleT += dt
      if (whaleT > WHALE) whaleT = find?.kind === 'whale' ? -1.5 : whaleToday ? -WHALE_REST : null
    }
    if (anim) {
      anim.t += dt / anim.dur
      today = lerp(anim.from, anim.to, anim.ease(clamp(anim.t)))
      if (anim.t >= 1) { today = anim.to; anim = null }
    }
    if (focusAnim) {
      focusAnim.t += dt / focusAnim.dur
      focusDay = lerp(focusAnim.from, focusAnim.to, focusAnim.ease(clamp(focusAnim.t)))
      if (focusAnim.t >= 1) { focusDay = focusAnim.to; focusAnim = null }
      emit()
    }
    if (moving) {
      const k = quiet() ? 1 : 1 - Math.exp(-dt * (view === 'home' && cam.f < 0.02 ? 2.6 : 5.2))
      for (const key of ['x', 'y', 'z', 'f']) cam[key] += (goal[key] - cam[key]) * k
    } else Object.assign(cam, goal)
    if (view === 'home' && focus && cam.f < 0.01) { focus = null; cam.f = 0 }
    for (const p of plants) {
      if (p.fly !== undefined) {
        p.fly += dt / 2.6
        if (p.fly >= 1) p.fly = undefined
      } else if (p.sprout < 1) p.sprout = Math.min(1, p.sprout + dt / 1.6)
      if (p.moon) moonlit(p, dt)
      if (!p.slot) continue
      if (quiet()) { p.b = p.v = 0; continue }
      const push = windAt(p.slot.x) * p.sp.flex * (p === focus ? 0.55 : 1)
      for (let rest = dt; rest > 0; rest -= 0.016) {
        const h = Math.min(rest, 0.016)
        p.v += ((push - p.b) * 26 - p.v * 3.4) * h
        p.b = clamp(p.b + p.v * h, -0.75, 0.75)
      }
    }
    frame()
    if (!light2d() && !focus && !moving) {
      slow = slow * 0.93 + (performance.now() - started) * 0.07
      if (slow > 9.5) slowPhone = true
    }
  }

  // —— 手 ——
  const toWorld = (x, y) => [(x - V.W / 2) / cam.z + V.W / 2 + cam.x, (y - V.H / 2) / cam.z + V.H / 2 + cam.y]
  const pointAt = event => { const rect = canvas.getBoundingClientRect(); return [event.clientX - rect.left, event.clientY - rect.top] }
  function hitFind(x, y) {
    const [wx, wy] = toWorld(x, y)
    return ['thrift', 'whale'].find(kind => spots[kind] && Math.hypot(wx - spots[kind][0], wy - spots[kind][1]) < Math.max(spots[kind][2], 22 / cam.z)) ?? null
  }
  function hit(x, y) {
    const [wx, wy] = toWorld(x, y)
    let best = null
    let distance = Infinity
    for (const p of order) {
      const age = today - p.day + 1
      if (age < 1 || p.fly !== undefined) continue
      const s = p.slot
      const h = p.sp.height * s.s * clamp(0.25 + age / p.sp.full)
      if (Math.abs(wx - s.x) >= Math.max(22 / cam.z, 26 * s.s) || wy >= s.y + 12 || wy <= s.y - h - 10) continue
      const d = Math.abs(wx - s.x) - s.y * 0.12
      if (d < distance) { distance = d; best = p }
    }
    return best
  }
  let lastX = null
  let down = null
  const listeners = {
    pointermove(event) { // 手拂过去，花会让一让
      if (!V || focus || find) return
      const [x, y] = pointAt(event)
      const [wx, wy] = toWorld(x, y)
      if (lastX !== null && !quiet()) {
        const push = clamp(x - lastX, -40, 40)
        for (const p of order) {
          const s = p.slot
          const h = p.sp.height * s.s * clamp(0.2 + (today - p.day) / p.sp.full)
          const d = Math.abs(wx - s.x)
          if (today > p.day && d < 34 * Math.max(0.7, s.s) && wy < s.y + 6 && wy > s.y - h * 1.1) p.v += push * 0.018 * (1 - d / 60)
        }
      }
      lastX = x
      if (event.pointerType === 'mouse') canvas.style.cursor = hit(x, y) || hitFind(x, y) ? 'pointer' : 'default'
    },
    pointerleave() { lastX = null },
    pointerdown(event) {
      down = pointAt(event)
      if (event.pointerType !== 'mouse') lastX = down[0]
    },
    pointerup(event) {
      const [x, y] = pointAt(event)
      if (!V || !down || Math.hypot(x - down[0], y - down[1]) > 9) return
      if (view === 'focus') { close(); return }
      const p = hit(x, y)
      const kind = hitFind(x, y)
      if (p) openPlant(p)
      else if (kind) openFind(kind)
    },
  }
  if (!isWindow) for (const [name, fn] of Object.entries(listeners)) canvas.addEventListener(name, fn)

  function openFind(kind) {
    const source = model.finds?.find(item => item.kind === kind)
    if (!source || !V || (kind === 'thrift' && V.kind !== 'slope')) return false
    if (anim) { today = anim.to; anim = null }
    focus = null
    focusAnim = null
    find = source
    aimFind()
    if (kind === 'whale' && (whaleT === null || whaleT < 0)) whaleT = -0.6
    dirty = true
    onFocus?.({ find: source })
    return true
  }
  function openPlant(p) {
    find = null
    if (anim) { today = anim.to; anim = null }
    p.fly = undefined
    p.sprout = 1
    focus = p
    const age = Math.max(1, now - p.day + 1)
    aim(p)
    focusDay = age
    focusAnim = null
    dirty = true
    emit()
  }
  // 点了「看它怎么长大的」才从种子演一遍；静止或系统减少动态时，换成七张停住的画面。
  function growPlant(p) {
    const age = Math.max(1, now - p.day + 1)
    const ease = age > p.sp.full * 1.6 ? t => Math.pow(t, 2.1) : t => t
    focusDay = Math.min(age, 0.2)
    focusAnim = { from: focusDay, to: age, t: quiet() ? 0 : -0.1, dur: clamp(2.6 + age / 40, 2.8, 5), ease: quiet() ? t => ease(Math.floor(t * 6) / 6) : ease }
    dirty = true
    emit()
  }
  function close() {
    if (view !== 'focus') return
    focusAnim = null
    if (focus) focusDay = today - focus.day + 1
    find = null
    view = 'home'
    dirty = true
    onFocus?.(null)
  }

  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(box)
  const intersection = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; dirty = true })
  intersection.observe(box)
  const onReduce = () => { dirty = true }
  reduce.addEventListener('change', onReduce)
  resize()
  raf = requestAnimationFrame(at => { last = at; step(at) })

  return {
    setTimeOfDay(key) { tod = key; dirty = true },
    setWeather(next) { sky = next; dirty = true },
    setStill(value) {
      still = value
      if (still) {
        if (anim) { today = anim.to; anim = null }
        if (focusAnim) { focusDay = focusAnim.to; focusAnim = null; emit() }
        for (const p of plants) { p.fly = undefined; p.sprout = 1 }
      }
      dirty = true
    },
    playFrom(fromDay) {
      const from = fromDay ? clamp(dayNo(fromDay), 1, now) : now
      if (quiet() || from >= now) { today = now; anim = null } else {
        today = from
        anim = { from, to: now, t: 0, dur: clamp(1.6 + (now - from) / 9, 1.8, 4), ease: t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2) }
      }
      if (V) Object.assign(cam, target())
      dirty = true
    },
    land(keys) {
      if (quiet()) return
      for (const p of plants) if (keys.includes(p.source.key)) { p.fly = -0.2; p.sprout = 0.02 }
      if (V) Object.assign(cam, target())
      dirty = true
    },
    open(key) {
      if (key === 'thrift' || key === 'whale') return openFind(key)
      const p = plants.find(plant => plant.source.key === key && plant.slot)
      if (p) openPlant(p)
      return Boolean(p)
    },
    replay() { if (focus) growPlant(focus) },
    close,
    destroy() {
      cancelAnimationFrame(raf)
      resizeObserver.disconnect()
      intersection.disconnect()
      reduce.removeEventListener('change', onReduce)
      for (const [name, fn] of Object.entries(listeners)) canvas.removeEventListener(name, fn)
    },
  }
}
