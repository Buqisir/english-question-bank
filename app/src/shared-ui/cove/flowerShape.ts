/** 一朵花的样子和花顶位置（CoveFlower 画、KeepsakeFigure 取景共用）。 */
import { flowerSpeciesIndex, hashSeed, seededRandom } from '../../../../shared/keepsakes/cove.mjs'
import { PETALS } from './palette.ts'

export const ease = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : 1 - Math.pow(1 - t, 3))

export type FlowerShape = { sp: number; H: number; lean: number; n: number; L: number; W: number; pal: readonly [string, string, string]; leafSide: number; tw: number }

// 一朵花的样子：同一个 coveSeed + id 永远同一个样子。画法和取景共用。
export function flowerShape(coveSeed: string | number, id: string | number): FlowerShape {
  const r = seededRandom(hashSeed('flower', coveSeed, id))
  const sp = flowerSpeciesIndex(coveSeed, id)
  let H = 70 + r() * 26
  let lean = (r() - 0.5) * 18
  let n = 5 + Math.floor(r() * 4)
  let L = 15 + r() * 5
  let W = 6.5 + r() * 3
  let pal = PETALS[Math.floor(r() * PETALS.length)]
  const leafSide = r() < 0.5 ? -1 : 1
  const tw = r() * 40
  if (sp === 0) { n = 11 + Math.floor(r() * 3); W = 3.4; L = 15 + r() * 3; pal = r() < 0.5 ? PETALS[0] : PETALS[3] }
  if (sp === 1) { n = 4; W = L * 0.72; pal = PETALS[1] }
  if (sp === 2) { H += 10; pal = r() < 0.5 ? PETALS[2] : PETALS[3] }
  if (sp === 3) { H *= 0.5; n = 5; L = 10; W = 8.4; pal = PETALS[0]; lean *= 1.6 }
  return { sp, H, lean, n, L, W, pal, leafSide, tw }
}

/** 花顶（花头中心）现在在哪：给小图取景用（清单里 36px 的小图只看得清花头）。羽扇豆的花穗在茎的上半截，取景往下挪一点。 */
export function coveFlowerTip(coveSeed: string | number, id: string | number, rawT: number): { x: number; y: number; spike: boolean } {
  const t = Math.min(1, Math.max(0, rawT))
  const { sp, H, lean } = flowerShape(coveSeed, id)
  const g = ease(t / 0.55)
  return { x: lean * g, y: -(8 + H * g), spike: sp === 2 && t >= 0.3 }
}

