// 改编句机器检查 1–4（规格「改编的机器检查」）；检查 5（两模型盲填）在 adapt.mjs grade。
import { analyzeSentence, knownAt } from './lib.mjs'

const cp = text => Array.from(text)

// 词和标点切开，带 code point 起止；比较时用小写、直引号。
export function tokenize(text) {
  const out = []
  for (const m of text.matchAll(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|[^\s]/gu)) {
    const start = cp(text.slice(0, m.index)).length
    out.push({ text: m[0], norm: m[0].toLowerCase().replace(/[’‘]/gu, "'").replace(/[“”]/gu, '"'), start, end: start + cp(m[0]).length })
  }
  return out
}

// 最长公共子序列对齐：返回原句每个词在改编句里的对应位置（没对上为 -1）。
export function align(a, b) {
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i][j] = a[i].norm === b[j].norm ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  }
  const map = new Array(n).fill(-1)
  const matchedB = new Array(m).fill(false)
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i].norm === b[j].norm) { map[i] = j; matchedB[j] = true; i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  return { map, matchedB }
}

const WINDOW = 2 // 超进度词前后各 2 个词内的改动算「超进度词所在的片段」（冠词、介词、单复数随着变）

export function checkAdaptation(task, adaptedText, data) {
  const checks = {}
  const known = knownAt(data, task.unitOrder)
  const original = tokenize(task.sentence)
  const adapted = tokenize(adaptedText)
  // 1. 改编后全句的词都在已学范围内（可推断派生只提示，不算超进度）。
  const targetAt = adaptedText.toLowerCase().indexOf(task.target.surface.toLowerCase())
  const targetSpan = targetAt < 0 ? null : { start: cp(adaptedText.slice(0, targetAt)).length, end: cp(adaptedText.slice(0, targetAt)).length + cp(task.target.surface).length }
  const analysis = analyzeSentence(adaptedText, data, known, { target: targetSpan })
  checks.allKnown = { pass: analysis.beyond.length === 0, beyond: analysis.beyond.map(b => b.surface) }
  // 2. 目标词、它的词形和它所在的搭配没有动：目标词原样出现一次，前后紧挨的词（不是超进度词时）也不变。
  const { map, matchedB } = align(original, adapted)
  const ti = original.findIndex(t => t.start >= task.target.start && t.start < task.target.end)
  const tj = original.findLastIndex(t => t.start < task.target.end)
  const beyondIdx = original.map((t, i) => task.beyondTokens.some(b => t.start >= b.start && t.start < b.end) ? i : -1).filter(i => i >= 0)
  const occurrences = adaptedText.toLowerCase().split(task.target.surface.toLowerCase()).length - 1
  const neighbors = [ti - 1, tj + 1].filter(i => i >= 0 && i < original.length && !beyondIdx.includes(i) && /[\p{L}\p{N}]/u.test(original[i].text))
  const targetKept = ti >= 0 && original.slice(ti, tj + 1).every((_, k) => map[ti + k] >= 0)
  checks.targetKept = { pass: targetKept && occurrences === 1 && neighbors.every(i => map[i] >= 0),
    occurrences, lostNeighbors: neighbors.filter(i => map[i] < 0).map(i => original[i].text) }
  // 3. 只改了超进度词所在的片段，其余字符不变。
  const near = i => beyondIdx.some(b => Math.abs(b - i) <= WINDOW)
  const removed = original.map((t, i) => (map[i] < 0 && !near(i) ? t.text : null)).filter(Boolean)
  const added = []
  for (let j = 0; j < adapted.length; j++) {
    if (matchedB[j]) continue
    // 插入位置：前一个对上的原词的序号
    let prev = -1
    for (let i = 0; i < original.length; i++) if (map[i] >= 0 && map[i] < j) prev = i
    if (!near(prev) && !near(prev + 1)) added.push(adapted[j].text)
  }
  checks.onlyBeyondChanged = { pass: removed.length === 0 && added.length === 0 && adaptedText.trim() !== task.sentence.trim(), removed, added }
  // 6.（Fable 验收 12-10 加）改动的片段不超过 3 处、改动的词不超过全句的三成。
  const pairs = map.map((j, i) => [i, j]).filter(([, j]) => j >= 0)
  const bounds = [[-1, -1], ...pairs, [original.length, adapted.length]]
  let segments = 0
  let changedWords = 0
  const isWord = t => /[\p{L}\p{N}]/u.test(t.text)
  for (let k = 0; k < bounds.length - 1; k++) {
    const [i0, j0] = bounds[k]
    const [i1, j1] = bounds[k + 1]
    const del = original.slice(i0 + 1, i1).filter(isWord).length
    const ins = adapted.slice(j0 + 1, j1).filter(isWord).length
    if (i1 - i0 > 1 || j1 - j0 > 1) segments++
    changedWords += Math.max(del, ins)
  }
  const totalWords = original.filter(isWord).length
  checks.smallChange = { pass: segments <= 3 && changedWords <= 0.3 * totalWords, segments, changedWords, totalWords }
  // 7.（Fable 验收 12-10 加）引号里的话一个字不改：直接引语是别人的原话，改了等于替人改口。
  const quotes = [...task.sentence.matchAll(/[“"]([^”"]{2,})[”"]/gu)].map(m => m[1])
  const changedQuotes = quotes.filter(q => !adaptedText.includes(q))
  checks.quoteKept = { pass: changedQuotes.length === 0, quotes: quotes.length, changed: changedQuotes }
  // 4. 原句保留，题面标「改编」，出处仍写原卷（这里核对记录齐全；build.mjs 固定写 label 改编、original、source）。
  checks.provenance = { pass: Boolean(task.sentence && task.source?.paperId && task.originalSid) }
  const pass = Object.values(checks).every(c => c.pass)
  return { pass, checks, words: analysis.words, hints: analysis.tokens.filter(t => t.status === 'inferable').map(t => ({ surface: t.surface, start: t.start, end: t.end, base: t.base, affix: t.affix })), adaptedTarget: targetSpan && { surface: task.target.surface, ...targetSpan } }
}
