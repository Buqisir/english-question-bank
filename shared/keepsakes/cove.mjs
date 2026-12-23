// 小海湾里稳定的伪随机：同一个种子永远同一串数，花的品种、位置、长法每次打开都一样（用法见 ./coveField.mjs）。
// 纯函数，前后端共用。改这里的算法会让所有人的花换种，别动。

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
