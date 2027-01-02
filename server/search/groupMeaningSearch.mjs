// 找题检索第二期：换个说法也能搜到（BUB-800，父 BUB-381）。
//
// 词面索引（groupLexicalSearch.mjs）只认相同的字。这里给每个题组另存「意思」的向量：把中文画像和每条搜法
// 切成词片，查词片向量表取平均。查询同样处理，按余弦排，再和词面分合并。只查表，不跑模型，也不联网。
//
// 词片表来自 minishlab/potion-multilingual-128M（MIT），只留全是汉字的 1.7 万片，压成 int8，约 5 MB；
// 生成见 scripts/similar/build-meaning-vectors.py。英文查询没有汉字词片，照旧只走词面。
// 应用文没有大意和搜法，不算向量；合并时按「意思分和词面分一样高」处理，不会因为缺这一项被挤下去。
import { readFileSync } from 'node:fs'

export const MEANING_DIMENSIONS = 256
const ASSET_DIR = new URL('./meaning-vectors/', import.meta.url)

// 合并口径在 126 条查询、2,004 对盲评上定的（BUB-800）：0.5 到 1 之间分不出高下，取中间。
export const MEANING_WEIGHT = 0.75
/** 意思分按本次查询里最像的这么多组归一，第这么多名记 0 分；只靠意思进结果的也最多这么多组。 */
export const MEANING_TOP = 30
/** 只靠意思、一个字都没对上的，余弦要到这条线才列出来。 */
export const MEANING_ONLY_FLOOR = 0.45
/** 先按画像挑出这么多组，再逐条比它们的搜法：全比一遍要多算十几倍。 */
const PHRASE_STAGE_GROUPS = 200

const HAN_RUN = /[㐀-䶿一-鿿]+/g

/** @typedef {{pieces: Map<string, number>, logProbs: Float32Array, scales: Float32Array, vectors: Int8Array, longest: number}} WordVectors */

/** @returns {WordVectors} */
export function loadWordVectors(dir = ASSET_DIR) {
  const words = readFileSync(new URL('pieces.txt', dir), 'utf8').split('\n').filter(Boolean)
  const raw = readFileSync(new URL('vectors.bin', dir))
  const count = words.length
  if (raw.length !== count * (8 + MEANING_DIMENSIONS)) throw new Error('词片向量表和词片清单对不上')
  const bytes = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)
  const pieces = new Map()
  let longest = 1
  words.forEach((word, index) => { pieces.set(word, index); if (word.length > longest) longest = word.length })
  return {
    pieces, longest,
    logProbs: new Float32Array(bytes, 0, count),
    scales: new Float32Array(bytes, count * 4, count),
    vectors: new Int8Array(bytes, count * 8),
  }
}

let shared = null
/** 整个进程共用一份：重建索引时新旧两份快照不各带一张表。 */
export const sharedWordVectors = () => (shared ??= loadWordVectors())

/** 一段连续汉字切成词片：取总对数概率最大的切法（SentencePiece unigram）；表里没有的字跳过。 */
export function segmentHan(words, run) {
  const n = run.length
  const best = new Float64Array(n + 1).fill(-Infinity)
  const from = new Int32Array(n + 1)
  const piece = new Int32Array(n + 1).fill(-1)
  best[0] = 0
  for (let end = 1; end <= n; end += 1) {
    best[end] = best[end - 1] - 30
    from[end] = end - 1
    for (let start = Math.max(0, end - words.longest); start < end; start += 1) {
      const id = words.pieces.get(run.slice(start, end))
      if (id === undefined) continue
      const score = best[start] + words.logProbs[id]
      if (score > best[end]) { best[end] = score; from[end] = start; piece[end] = id }
    }
  }
  const out = []
  for (let end = n; end > 0; end = from[end]) if (piece[end] >= 0) out.push(piece[end])
  return out.reverse()
}

/** 文本 → 单位向量；没有汉字词片时返回 null。 */
export function embedText(words, text) {
  const sum = new Float32Array(MEANING_DIMENSIONS)
  let found = false
  for (const run of String(text ?? '').normalize('NFKC').match(HAN_RUN) || []) {
    for (const id of segmentHan(words, run)) {
      found = true
      const scale = words.scales[id]
      const offset = id * MEANING_DIMENSIONS
      for (let d = 0; d < MEANING_DIMENSIONS; d += 1) sum[d] += words.vectors[offset + d] * scale
    }
  }
  if (!found) return null
  let norm = 0
  for (const value of sum) norm += value * value
  norm = Math.sqrt(norm)
  if (!(norm > 0)) return null
  for (let d = 0; d < MEANING_DIMENSIONS; d += 1) sum[d] /= norm
  return sum
}

const BUILD_STEP_DOCUMENTS = 5

/**
 * 分步算每组的向量，和词面索引同一次后台建。第 i 组的画像向量在 starts[i]，后面接它的搜法。
 * @param {Array<{profile?: string, phrases?: string[], family: string}>} documents
 * @param {() => WordVectors} load
 */
export function* buildMeaningIndexSteps(documents, load = sharedWordVectors) {
  const words = load()
  yield 'meaning-words'
  const starts = new Int32Array(documents.length + 1)
  documents.forEach((document, index) => {
    starts[index + 1] = starts[index] + (hasMeaning(document) ? 1 + (document.phrases?.length || 0) : 0)
  })
  const vectors = new Int8Array(starts[documents.length] * MEANING_DIMENSIONS)
  const inverseNorms = new Float32Array(starts[documents.length])
  const ends = new Int32Array(documents.length)
  yield 'meaning-allocate'
  for (let index = 0; index < documents.length; index += 1) {
    if (index > 0 && index % BUILD_STEP_DOCUMENTS === 0) yield 'meaning'
    let slot = starts[index]
    if (starts[index + 1] > slot) {
      const profile = embedText(words, documents[index].profile)
      if (profile) {
        inverseNorms[slot] = writeUnit(vectors, slot, profile)
        slot += 1
        for (const phrase of documents[index].phrases || []) {
          const vector = embedText(words, phrase)
          if (vector) { inverseNorms[slot] = writeUnit(vectors, slot, vector); slot += 1 }
        }
      }
    }
    ends[index] = slot
  }
  yield 'meaning'
  return { words, starts, ends, vectors, inverseNorms }
}

const hasMeaning = document => document.family !== 'application-writing' && Boolean(document.profile)

/** 单位向量压成 int8 存进第 slot 格，返回压缩后长度的倒数（算余弦时乘回来）。 */
function writeUnit(vectors, slot, unit) {
  const offset = slot * MEANING_DIMENSIONS
  let largest = 0
  for (const value of unit) largest = Math.max(largest, Math.abs(value))
  let norm = 0
  for (let d = 0; d < MEANING_DIMENSIONS; d += 1) {
    const value = Math.round(unit[d] / largest * 127)
    vectors[offset + d] = value
    norm += value * value
  }
  return 1 / Math.sqrt(norm)
}

function similarity({ vectors, inverseNorms }, slot, query) {
  const offset = slot * MEANING_DIMENSIONS
  let dot = 0
  for (let d = 0; d < MEANING_DIMENSIONS; d += 1) dot += vectors[offset + d] * query[d]
  return dot * inverseNorms[slot]
}

/** 这一组算过向量没有（应用文、没有大意的没有）。 */
export const hasMeaningVector = (meaning, docIndex) => meaning.ends[docIndex] > meaning.starts[docIndex]

/**
 * 候选里和查询意思最像的 MEANING_TOP 组：画像余弦和最像那条搜法的余弦各占一半。
 * visible 要查发布记录，只对排在前面的问，不把全库的卷都问一遍。
 * @returns {Array<[number, number]>} [题组下标, 余弦]，从高到低
 */
export function rankByMeaning(meaning, queryVector, docIndexes, visible = () => true) {
  const byProfile = []
  for (const docIndex of docIndexes) {
    if (hasMeaningVector(meaning, docIndex)) byProfile.push([docIndex, similarity(meaning, meaning.starts[docIndex], queryVector)])
  }
  byProfile.sort((a, b) => b[1] - a[1] || a[0] - b[0])
  const staged = []
  for (const entry of byProfile) {
    if (staged.length >= PHRASE_STAGE_GROUPS) break
    if (visible(entry[0])) staged.push(entry)
  }
  return staged.map(([docIndex, profile]) => {
    let phrase = -1
    for (let slot = meaning.starts[docIndex] + 1; slot < meaning.ends[docIndex]; slot += 1) {
      phrase = Math.max(phrase, similarity(meaning, slot, queryVector))
    }
    return [docIndex, phrase === -1 ? profile : (profile + phrase) / 2]
  }).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MEANING_TOP)
}
