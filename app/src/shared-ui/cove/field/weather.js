// 天气（BUB-574，2026-12-23）：多云、雾、雨、雨后彩虹、风、雪。画法和场景一样是平色块，不画闪电。
// 一种天气就是一组 0–1 的量（AIR），变天时慢慢走过去；天、海、坡、花的颜色由 scene.js 的 light(w, air) 按这组量调。
import { TAU, blade, clamp, lerp, mix, place, rng, seg, smooth } from './kit.js'

export const CALM = Object.freeze({ cloud: 0, fog: 0, rain: 0, snow: 0, bow: 0, wind: 0 })
export const AIR = {
  clear: CALM,
  cloudy: { ...CALM, cloud: 0.6 },
  fog: { ...CALM, cloud: 0.2, fog: 1 },
  rain: { ...CALM, cloud: 1, rain: 1 },
  wind: { ...CALM, cloud: 0.32, wind: 1 },
  snow: { ...CALM, cloud: 0.8, snow: 1 },
}

// 夜里的雾薄一点，不然月亮和花都糊成一团灰。
const NIGHT_FOG = { ...AIR.fog, fog: 0.45 }

// 雨天是一阵一阵的：下一阵，云开了出彩虹，再下。夜里没有彩虹。
const SHOWER = { rain: 26, clear: 20 }
const AFTER_RAIN = { ...CALM, cloud: 0.34, bow: 1 }
export function airAt(state, seconds, night) {
  if (state === 'fog' && night) return NIGHT_FOG
  if (state !== 'rain') return AIR[state] ?? CALM
  return seconds % (SHOWER.rain + SHOWER.clear) < SHOWER.rain ? AIR.rain : night ? { ...AFTER_RAIN, bow: 0 } : AFTER_RAIN
}

// —— 天上 ——
const CLOUDS = (() => {
  const r = rng(20261224)
  return Array.from({ length: 10 }, (_, i) => ({
    at: (i * 0.37 + 0.08) % 1, y: 0.1 + ((i * 0.43) % 1) * 0.42, w: 0.1 + r() * 0.07, speed: 5 + r() * 5,
    lobes: Array.from({ length: 5 }, (_, j) => [(j - 2) * 0.42 + (r() - 0.5) * 0.16, -0.1 - Math.cos((j - 2) * 0.72) * 0.5 * (0.7 + r() * 0.5), 0.34 + r() * 0.16 - Math.abs(j - 2) * 0.05]),
  }))
})()

export function skyClouds(c, V, L, T) {
  const { cloud } = L.air
  if (cloud < 0.03) return
  const { W, hz, tall } = V
  const heavy = seg(cloud, 0.62, 0.8)
  // 先画完所有云的亮面，再画所有的背光面：云多的时候连成一片，不会一朵压着一朵。
  for (const [dy, color] of [[0, L.cloud[0]], [0.2, L.cloud[1]]]) {
    c.fillStyle = color
    CLOUDS.forEach((item, i) => {
      const alpha = smooth(seg(cloud, i * 0.08, i * 0.08 + 0.16))
      if (alpha <= 0) return
      const span = W * 1.7
      const w = W * item.w * (tall ? 1.9 : 1) * lerp(0.9, 1.6, seg(cloud, 0.6, 1))
      const x = ((item.at * span + T * item.speed * (1 + L.air.wind * 2.4) * V.S) % span) - W * 0.35
      const y = hz * (item.y * (1 - 0.4 * heavy) + 0.12)
      c.save()
      c.globalAlpha = alpha
      c.beginPath()
      c.rect(x - w * 2, y - w * 2, w * 4, w * (2 + 0.4 * heavy))
      c.clip()
      c.beginPath()
      for (const [u, v, q] of item.lobes) { c.moveTo(x + (u + q) * w, y + (v * 0.5 + dy) * w); c.ellipse(x + u * w, y + (v * 0.5 + dy) * w, q * w, q * w * lerp(0.62, 0.4, heavy), 0, 0, TAU) }
      c.fill()
      c.restore()
    })
  }
}

const BOW = ['#E8A39B', '#F2C79B', '#F3E3A6', '#A9D3AC', '#97C3DD', '#B4ABD6']
export function rainbow(c, V, L) { // 太阳在身后（scene.js 的 L.disc），圆心在海平线以下，虹里面比外面亮一点
  const a = L.air.bow
  if (a < 0.02) return
  const { W, H, hz, tall, S } = V
  const R = tall ? Math.min(W * 0.42, hz * 1.04) : Math.min(W * 0.3, hz * 1.04)
  const x = W * (tall ? 0.36 : 0.26)
  const y = hz + R * 0.16
  const band = (tall ? 3.4 : 4.6) * S
  c.save()
  c.beginPath()
  c.rect(-W, -H, W * 3, H + hz)
  c.clip()
  c.globalAlpha = 0.16 * smooth(a)
  c.fillStyle = '#FFFFFF'
  c.beginPath()
  c.arc(x, y, R - (BOW.length - 0.5) * band, 0, TAU)
  c.fill()
  c.lineWidth = band + 0.6
  BOW.forEach((color, i) => {
    c.globalAlpha = 0.5 * smooth(a)
    c.strokeStyle = mix(color, L.sky[1], 0.12)
    c.beginPath()
    c.arc(x, y, R - i * band, Math.PI, TAU)
    c.stroke()
  })
  c.restore()
}

// —— 雾：一层一层压在坡和坡之间，越远越白 ——
export function veil(c, V, L, layer, T) {
  const { fog } = L.air
  if (fog < 0.02) return
  const { W, H, hz, rows, S } = V
  const base = layer < rows.length ? Math.min(...rows[layer].map(p => p[1])) + H * 0.02 : H
  const strength = [0.5, 0.4, 0.27, 0.16, 0.06][layer] ?? 0.06
  const top = layer ? hz * 0.4 : -H
  const g = c.createLinearGradient(0, top, 0, base + H * 0.05)
  g.addColorStop(0, L.mist(strength * fog))
  g.addColorStop(0.72, L.mist(strength * fog))
  g.addColorStop(1, L.mist(0))
  c.fillStyle = g
  c.fillRect(-W, top, W * 3, base + H * 0.05 - top)
  // 一缕一缕横着飘的
  if (layer > 2) return
  c.fillStyle = L.mist([0.34, 0.26, 0.16][layer] * fog)
  for (let i = 0; i < 2; i += 1) {
    const span = W * 2
    const x = ((i * 0.53 + layer * 0.29) * span + T * (4 + layer * 1.6 + i * 2) * S) % span - W * 0.5
    const y = base - H * (0.035 + i * 0.03) + Math.sin(T * 0.14 + layer + i * 2) * 3 * S
    const w = W * (0.2 + 0.07 * ((i + layer) % 3))
    c.beginPath()
    for (const [u, v, q] of [[-0.6, 0.3, 0.55], [0, 0, 0.8], [0.62, 0.35, 0.6]]) { c.moveTo(x + (u + q) * w, y + v * H * 0.016); c.ellipse(x + u * w, y + v * H * 0.016, q * w, H * 0.0085 * (1 + q), 0, 0, TAU) }
    c.fill()
  }
}

// —— 落下来的 ——
const DROPS = (() => { const r = rng(8); return Array.from({ length: 190 }, () => [r(), r(), r()]) })()

export function ripples(c, V, L, T) { // 雨点落进潮池和海里的小圈
  const { rain } = L.air
  if (rain < 0.05) return
  const { W, H, hz, pool, S } = V
  c.strokeStyle = L.splash
  c.lineWidth = 0.9 * S
  for (let i = 0; i < 18; i += 1) {
    const u = (T * 0.7 + DROPS[i][2]) % 1
    const n = Math.floor(T * 0.7 + DROPS[i][2])
    const a = (DROPS[i][0] + n * 0.381) % 1
    const b = (DROPS[i][1] + n * 0.617) % 1
    let x
    let y
    if (pool && i < 7) {
      const q = a * TAU
      x = (pool[0] + Math.cos(q) * pool[2] * 0.74 * Math.sqrt(b)) * W
      y = (pool[1] + Math.sin(q) * pool[3] * 0.68 * Math.sqrt(b)) * H
    } else {
      x = a * W
      y = hz + H * (0.02 + 0.08 * b)
    }
    const z = (i < 7 ? 8 : 4) * S * u
    c.globalAlpha = 0.75 * (1 - u) * rain
    c.beginPath()
    c.ellipse(x, y, z, z * 0.34, 0, 0, TAU)
    c.stroke()
  }
  c.globalAlpha = 1
}

/** 雨和雪画在镜头前面，不跟着镜头放大。 */
export function falling(c, V, L, T, windLevel) {
  const { rain, snow } = L.air
  const { W, H, tall } = V
  const area = clamp((W * H) / 700_000, 0.55, 1)
  if (rain > 0.02) {
    const slant = 0.1 + windLevel * 0.05
    c.strokeStyle = L.drop
    c.lineCap = 'round'
    for (const [from, to, length, speed, width, alpha] of [[0, 0.62, 14, 430, 1, 0.5], [0.62, 1, 25, 640, 1.5, 0.62]]) {
      c.lineWidth = width
      c.globalAlpha = alpha * rain
      c.beginPath()
      const last = Math.floor(DROPS.length * to * area)
      for (let i = Math.floor(DROPS.length * from * area); i < last; i += 1) {
        const y = ((DROPS[i][1] * (H + 60) + T * speed * (0.9 + DROPS[i][2] * 0.2)) % (H + 60)) - 40
        const x = DROPS[i][0] * (W + 120) - y * slant
        c.moveTo(x, y)
        c.lineTo(x - length * slant, y + length)
      }
      c.stroke()
    }
    c.globalAlpha = 1
  }
  if (snow > 0.02) {
    c.fillStyle = L.flake
    c.globalAlpha = 0.95 * snow
    c.beginPath()
    const last = Math.floor(130 * area * (tall ? 1.4 : 1))
    for (let i = 0; i < last; i += 1) {
      const [a, b, q] = DROPS[i]
      const z = 1 + q * 1.9
      const y = ((b * (H + 20) + T * (16 + 20 * q)) % (H + 20)) - 10
      const x = ((a * (W + 40) - T * (5 + windLevel * 10) + Math.sin(T * 0.7 + i) * 9) % (W + 40) + W + 40) % (W + 40) - 20
      c.moveTo(x + z, y)
      c.arc(x, y, z, 0, TAU)
    }
    c.fill()
    c.globalAlpha = 1
  }
}

export function petals(c, V, L, T, colors) { // 风大的日子，开着的花会飘走几片花瓣
  const { wind } = L.air
  if (wind < 0.05 || !colors.length) return
  const { W, H, hz, S } = V
  for (let i = 0; i < 9; i += 1) {
    const life = 7 + (i % 4) * 1.5
    const u = ((T + i * 2.3) % life) / life
    const n = Math.floor((T + i * 2.3) / life)
    const x = lerp(-0.05, 1.08, (u + DROPS[i][0] * 0.3) % 1.1) * W
    const y = lerp(hz * 1.25, H * 0.86, (DROPS[i][1] + n * 0.41) % 1) + Math.sin(u * 9 + i) * 16 * S - u * 30 * S
    c.globalAlpha = wind * smooth(seg(u, 0, 0.12)) * (1 - smooth(seg(u, 0.82, 1)))
    place(c, x, y, T * (1.2 + (i % 3) * 0.4) + i, () => blade(c, 7.5 * S, 4.4 * S * Math.abs(Math.cos(T * 1.7 + i)) + 0.8, L.plantTone(0)(colors[(i + n) % colors.length]), null, 0.55, 0.4))
  }
  c.globalAlpha = 1
}

/** 花上那一层薄雪：把剪影往下挪一点挖掉，剩下的就是每一处朝天的边。 */
let scratch = null
export function snowCap(q, image, amount, thickness, color) {
  scratch ??= document.createElement('canvas')
  scratch.width = image.width
  scratch.height = image.height
  const k = scratch.getContext('2d')
  k.drawImage(image, 0, 0)
  k.globalCompositeOperation = 'source-in'
  k.fillStyle = color
  k.fillRect(0, 0, image.width, image.height)
  k.globalCompositeOperation = 'destination-out'
  k.drawImage(image, 0, thickness)
  q.save()
  q.setTransform(1, 0, 0, 1, 0, 0)
  q.globalAlpha = 0.94 * amount
  q.drawImage(scratch, 0, 0)
  q.restore()
}
