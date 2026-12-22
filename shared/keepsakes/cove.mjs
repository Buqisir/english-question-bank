// 小海湾里「由编号算出来、不存」的那几样（K2，2026-12-10；接口草案见规划线程「规划全站人文关怀点」）：
// - 花的品种：coveSeed（用户的海湾种子）+ 纪念物 id 算，K1 的清单和 K2 的画面用同一个算法，显示同一个名字。
// - 稳定的伪随机：同一个种子永远同一串数，画面每次打开都一样。
// 纪念物的种类、日界、花的生长（flowerGrowth）在 K1 的 ./keepsakes.mjs，这里只放画面那部分。
// 纯函数，前后端共用。
import { daysBetween } from './keepsakes.mjs'

/** 四种加州海岸野花。英文句子是预制文案，上线前要 Owner 或人工过一遍。 */
export const FLOWER_SPECIES = Object.freeze([
  Object.freeze({ key: 'seaside-daisy', zh: '海滨雏菊', en: 'seaside daisy', sentence: 'Seaside daisies grow on cliffs by the sea.' }),
  Object.freeze({ key: 'beach-evening-primrose', zh: '海滩月见草', en: 'beach evening primrose', sentence: 'Beach evening primroses open in the morning.' }),
  Object.freeze({ key: 'lupine', zh: '羽扇豆', en: 'lupine', sentence: 'Lupines make the soil richer for other plants.' }),
  Object.freeze({ key: 'beach-strawberry', zh: '海滩草莓', en: 'beach strawberry', sentence: 'Beach strawberries hold the sand in place.' }),
])

/** 任意编号（数字或字符串）→ 32 位无符号整数（FNV-1a）。 */
export function hashSeed(...parts) {
  let h = 0x811c9dc5
  for (const part of parts) {
    const s = `${part}\u0001`
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i)
      h = Math.imul(h, 0x01000193)
    }
  }
  return h >>> 0
}

/** mulberry32：给一个种子，返回一个每次调用出 [0, 1) 的函数。 */
export function seededRandom(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 花的品种下标（0–3，对应 FLOWER_SPECIES）。 */
export function flowerSpeciesIndex(coveSeed, id) {
  return Math.floor(seededRandom(hashSeed('species', coveSeed, id))() * FLOWER_SPECIES.length)
}

export function flowerSpecies(coveSeed, id) {
  return FLOWER_SPECIES[flowerSpeciesIndex(coveSeed, id)]
}

/** 一天里第几个日子（从 1970-01-01 起），给「按日历来访」用。 */
export function calendarDayNumber(day) {
  return daysBetween('1970-01-01', day) ?? 0
}

/** 按种子把 0..count-1 洗一遍（Fisher–Yates），给摆放位置用：同一个用户永远同一种摆法。 */
export function seededOrder(seed, count) {
  const order = Array.from({ length: count }, (_, i) => i)
  const rand = seededRandom(seed)
  for (let i = count - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return order
}
