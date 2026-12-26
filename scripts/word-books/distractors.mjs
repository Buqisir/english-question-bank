// 选择题干扰项（预制）：每张卡两个，用形近词的意思。
// 规则在构建期跑，运行时不算、不调模型。反同义：干扰项释义和本卡、本词其他义项的释义不能共用实义字。

import { splitGloss, normalizePos } from './align-lib.mjs'
import { shortGloss } from '../../shared/word-books/shortGloss.mjs'
import { plainPos } from '../../shared/word-books/pos.mjs'

// 这些字太常见，不算「共用实义字」。
const WEAK_CHARS = new Set([...'的地得了着过是在有和与或及对把被使让从向于为以之其某些个一人者性化物事'])

const charCache = new Map()

function contentChars(gloss) {
  const hit = charCache.get(gloss)
  if (hit) return hit
  const set = new Set()
  charCache.set(gloss, set)
  for (const ch of splitGloss(gloss).join('')) {
    if (/\p{Script=Han}/u.test(ch) && !WEAK_CHARS.has(ch)) set.add(ch)
  }
  return set
}

function overlaps(a, b) {
  for (const ch of a) if (b.has(ch)) return true
  return false
}

// Damerau–Levenshtein（相邻换位算一步）。
export function editDistance(a, b) {
  const n = a.length
  const m = b.length
  const d = Array.from({ length: n + 1 }, (_, i) => {
    const row = new Array(m + 1).fill(0)
    row[0] = i
    return row
  })
  for (let j = 0; j <= m; j += 1) d[0][j] = j
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[n][m]
}

// 形近程度 0–1：编辑距离归一，再加首字母、前缀、长度相近的分。
export function formSimilarity(a, b) {
  if (a === b) return 0
  const dist = editDistance(a, b)
  let score = 1 - dist / Math.max(a.length, b.length)
  let prefix = 0
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix += 1
  score += Math.min(prefix, 4) * 0.05
  if (a[0] !== b[0]) score -= 0.15
  if (Math.abs(a.length - b.length) > 3) score -= 0.1
  return score
}

// 同词根的派生词（happy/happiness、act/action）意思太近，学生会觉得两个都对，不做干扰项。
function sameStem(a, b) {
  const shorter = a.length <= b.length ? a : b
  const longer = a.length <= b.length ? b : a
  if (shorter.length < 3) return false
  const stem = shorter.length <= 4 ? shorter : shorter.slice(0, Math.max(4, shorter.length - 2))
  return longer.startsWith(stem)
}

/**
 * pool：[{ headword, entryId, senseId, pos, gloss, band }]，每个词一条（它的主义项）。
 * target：{ headword, entryId, senseId, pos, gloss, siblingGlosses, band }
 * 返回两个 { gloss, fromEntryId, fromSenseId, fromHeadword, method, similarity }。
 */
// 去掉括号和省略号后读不通的释义不当干扰项：「（生物分类的）界」只剩「界」，「越……就越……」只剩「越越」。
// 粗词性：n / v / adj / adv / 其他。卡上的词性可能是「n. / v.」，取第一个。
export function coarsePos(pos) {
  const p = normalizePos(String(pos || '').split(/[\s/&]+/).filter(Boolean)[0])
  if (p === 'n.' || p === 'v.' || p === 'adj.' || p === 'adv.') return p
  return 'other'
}

/** 缩写（a.m.「上午」）一眼就和普通词分得开，不给普通词当干扰项。 */
export const isAbbreviation = ({ pos }) => plainPos(pos) === '缩写'

// 没有共用的字、意思却说得通的，逐对记：「难以置信的」对「不可能的」、「看得见的」对「视觉的」、「取得」对「得分」。
const NEAR_IN_MEANING = [['w:incredible', 'w:impossible'], ['w:visible', 'w:visual'], ['w:secure', 'w:score'],
  // 第二批合并后释义变宽的（指导词图绘制与背词 12-26）。
  ['w:identify', 'w:recognise'], ['w:study', 'w:learn'], ['w:class', 'w:course'], ['w:class', 'w:programme'], ['w:course', 'w:programme'], ['w:join', 'w:attend'],
  ['w:watch', 'w:observe'], ['w:splendid', 'w:special']]
const nearInMeaning = (a, b) => NEAR_IN_MEANING.some((pair) => pair.includes(a) && pair.includes(b))

function glossShowable(gloss) {
  const text = String(gloss || '')
  if (/…|\.\.\./.test(text)) return false
  if (/[（(]/.test(text) && splitGloss(text).slice(0, 2).join('；').length < 2) return false
  return true
}

export function pickDistractors(target, pool, { exclude = new Set() } = {}) {
  const word = target.headword.toLowerCase()
  const own = contentChars(target.gloss)
  const siblings = (target.siblingGlosses || []).map(contentChars)
  const pos = coarsePos(target.pos)
  const usable = (cand) => {
    if (cand.entryId === target.entryId || exclude.has(cand.entryId) || nearInMeaning(cand.entryId, target.entryId)) return false
    const head = cand.headword.toLowerCase()
    if (head === word || head.includes(' ') !== word.includes(' ')) return false
    if (sameStem(word, head)) return false
    if (!glossShowable(cand.gloss)) return false
    if (isAbbreviation(cand) && !isAbbreviation(target)) return false
    const chars = contentChars(cand.gloss)
    if (!chars.size || overlaps(chars, own)) return false
    if (siblings.some((set) => overlaps(chars, set))) return false
    return true
  }
  const answerLen = shortGloss(target.gloss).length
  const scored = []
  for (const cand of pool) {
    const head = cand.headword
    if (Math.abs(head.length - word.length) > Math.max(4, word.length * 0.6)) continue
    if (!usable(cand)) continue
    const form = formSimilarity(word, cand.headword.toLowerCase())
    const samePos = coarsePos(cand.pos) === pos
    // 答案比干扰项长很多时，长度本身成了线索：长度差超过 4 个字起每字扣一点。
    const shortBy = answerLen - shortGloss(cand.gloss).length
    const lengthPenalty = shortBy > 4 ? (shortBy - 4) * 0.02 : 0
    scored.push({ cand, form, samePos, score: form - lengthPenalty })
  }
  scored.sort((a, b) => b.score - a.score || a.cand.headword.localeCompare(b.cand.headword))
  const picked = []
  const takenChars = []
  const takenEntries = new Set()
  const take = (item, method) => {
    if (takenEntries.has(item.cand.entryId)) return false
    const chars = contentChars(item.cand.gloss)
    if (takenChars.some((set) => overlaps(set, chars))) return false
    takenChars.push(chars)
    takenEntries.add(item.cand.entryId)
    picked.push({
      gloss: shortGloss(item.cand.gloss),
      fromHeadword: item.cand.headword,
      fromSenseId: item.cand.senseId,
      method,
      similarity: Math.round(item.form * 100) / 100,
    })
    return true
  }
  // 题面带例句，词性不同一眼能排除：同粗词性是硬条件，凑不够两个才放宽。
  const steps = [
    ['form-near', (item) => item.samePos && item.form >= 0.45],
    ['same-pos-band', (item) => item.samePos && item.cand.band === target.band],
    ['same-pos', (item) => item.samePos],
    ['form-near-other-pos', (item) => item.form >= 0.45],
    ['any', () => true],
  ]
  for (const [method, ok] of steps) {
    for (const item of scored) {
      if (picked.length === 2) break
      if (ok(item)) take(item, method)
    }
  }
  return picked
}
