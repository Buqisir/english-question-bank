// 3000 词教学义项 → 獭獭词典义项的打分（纯规则，构建期用，运行时不用）。
// 中文释义按字和二字组算 Dice，再按词性提示加减分；拿不准的交给对齐复核表（预制期模型/人工判）。

const POS_HINTS = [
  [/反身代词|代词/, 'pron.'], [/动词|及物|不及物/, 'v.'], [/名词/, 'n.'], [/形容词/, 'adj.'],
  [/副词/, 'adv.'], [/介词/, 'prep.'], [/连词/, 'conj.'], [/感叹词|感叹/, 'int.'], [/数词/, 'num.'],
]

export function splitGloss(text) {
  return String(text || '')
    .replace(/（[^）]*）|\([^)]*\)|〔[^〕]*〕|\[[^\]]*\]/g, '')
    .split(/[；;，,、/]/)
    .map((item) => item.replace(/[…\s.。]/g, '').replace(/^(使|被|把|对|与|和)(?=..)/, (m) => m).trim())
    .filter(Boolean)
}

export function posHint(teachingSense) {
  const notes = String(teachingSense || '').match(/（([^）]*)）|\(([^)]*)\)/g) || []
  for (const note of notes) {
    for (const [re, pos] of POS_HINTS) if (re.test(note)) return pos
  }
  return null
}

function grams(text) {
  const chars = [...text]
  const set = new Set(chars)
  for (let i = 0; i + 1 < chars.length; i += 1) set.add(chars[i] + chars[i + 1])
  return set
}

function dice(a, b) {
  if (!a.length || !b.length) return 0
  if (a === b) return 1
  const ga = grams(a)
  const gb = grams(b)
  let both = 0
  for (const g of ga) if (gb.has(g)) both += 1
  return (2 * both) / (ga.size + gb.size)
}

// 一个教学义项对一个词典义项的相似度，0–1。
export function glossSimilarity(teaching, otterGloss) {
  const left = splitGloss(teaching)
  const right = splitGloss(otterGloss)
  let best = 0
  for (const a of left) {
    for (const b of right) {
      let score = dice(a, b)
      // 「成年的」对「成年人的」、「落下」对「落下来」：一方包含另一方算强相似。
      if (score < 1 && a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a))) score = Math.max(score, 0.85)
      if (score > best) best = score
    }
  }
  return best
}

// 规则对齐的漏洞：没有一段整段相等，最高分只来自「一段是另一段的子串」且长度差 ≥3 字
// （structure「结构」→「按一定结构安排」、headache「头疼」→「令人头疼的难题」）。这种送复核。
export function substringOnlyMatch(teaching, otterGloss) {
  const left = splitGloss(teaching)
  const right = splitGloss(otterGloss)
  let bestSafe = 0
  let bestRisky = 0
  for (const a of left) {
    for (const b of right) {
      if (a === b) return false
      const score = dice(a, b)
      const sub = a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a))
      if (sub && Math.abs(a.length - b.length) >= 3) bestRisky = Math.max(bestRisky, 0.85, score)
      else bestSafe = Math.max(bestSafe, sub ? Math.max(score, 0.85) : score)
    }
  }
  return bestRisky > bestSafe
}

export function normalizePos(pos) {
  const p = String(pos || '').trim().toLowerCase()
  if (!p) return null
  if (p.startsWith('phr')) return 'phr.'
  if (p === 'intj.' || p === 'interj.' || p === 'int.') return 'int.'
  if (p === 'det.' || p === 'art.') return 'det.'
  if (p === 'aux.' || p === 'modal' || p === 'modal v.' || p === 'v. aux.') return 'v.'
  return p.endsWith('.') ? p : `${p}.`
}

// 源表词性串（「n. v.」「v. & n.」）拆成集合。
export function sourcePosSet(text) {
  return new Set(String(text || '').split(/[\s&/]+/).filter(Boolean).map(normalizePos))
}

/**
 * 给一个教学义项在词典各义项上打分。返回按分数降序的 [{senseId, score, gloss, pos, gaokao}]。
 * sourcePos：源表整词的词性集合；只用来在完全没有词性提示时轻微偏好。
 */
export function rankSenses(teachingSense, senses, { sourcePos = new Set() } = {}) {
  const hint = posHint(teachingSense)
  const ranked = senses.map((sense) => {
    const pos = normalizePos(sense.pos)
    let score = glossSimilarity(teachingSense, sense.glossZh)
    if (hint) score += pos === hint ? 0.15 : -0.25
    else if (sourcePos.size && pos && !sourcePos.has(pos)) score -= 0.05
    // 词典里被折叠的义项（真题模考都没出现过）略降权，同分时选常考的。
    if (sense.folded) score -= 0.03
    score += Math.min(0.04, (sense.counts?.gaokao || 0) / 500)
    return { senseId: sense.senseId, score: Math.round(score * 1000) / 1000, gloss: sense.glossZh, pos: sense.pos, gaokao: sense.counts?.gaokao || 0 }
  })
  return ranked.sort((a, b) => b.score - a.score)
}

// 自动定的门槛：第一名够像，且明显领先第二名。其余进复核表。
export function confident(ranked) {
  if (!ranked.length) return false
  const [first, second] = ranked
  if (first.score < 0.5) return false
  if (second && first.score - second.score < 0.15) return false
  return true
}
