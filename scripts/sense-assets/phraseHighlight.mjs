// 短语图注的加粗：要盖住短语里的固定词（blew us all away，不是只粗 blew）。图注是一段连着的加粗，中间夹的宾语一起粗。
// 认法用词条自己的 pattern.alternatives；写法里没列的变形（stuck … on）按单词词条的词形表认。
// 生成资产表时补，生成完在同一处校验；批次原稿不改。

const SLOT_GAP = 7
const words = (text) => [...String(text).matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu)]
  .map((m) => ({ text: m[0].toLowerCase().replaceAll('’', "'"), start: m.index, end: m.index + m[0].length }))
const POSSESSIVE = new Set(['my', 'your', 'his', 'her', 'its', 'our', 'their', "one's"])
const REFLEXIVE = new Set(['myself', 'yourself', 'himself', 'herself', 'itself', 'ourselves', 'yourselves', 'themselves', 'oneself'])
// 句子里可以换掉或省掉的虚词：冠词互换（made her decision），末尾的 to、with、for、from 后面没接东西时不出现。
const ARTICLES = new Set(['a', 'an', 'the'])
const TAIL = new Set(['to', 'with', 'for', 'from', 'of', 'at'])
// 开头的 be 和 not 不算要加粗的部分（is good for 粗 good for 就够）。
const HEAD = new Set(['be', 'am', 'is', 'are', 'was', 'were', 'been', 'being', 'not'])

/** 单词 → 同一个词的各种写法（blow → blows blew blown blowing）。 */
export function createFormIndex(entries) {
  const index = new Map()
  for (const entry of entries) {
    if (entry.kind === 'phrase') continue
    const key = entry.headword.toLowerCase()
    const set = index.get(key) ?? new Set([key])
    for (const form of entry.forms ?? []) set.add(form.form.toLowerCase())
    for (const variant of entry.variants ?? []) set.add(String(variant).toLowerCase())
    index.set(key, set)
  }
  return index
}

function sameWord(token, word, forms) {
  if (token === word) return true
  if (POSSESSIVE.has(token) && POSSESSIVE.has(word)) return true
  if (REFLEXIVE.has(token) && REFLEXIVE.has(word)) return true
  if (ARTICLES.has(token)) return ARTICLES.has(word) || POSSESSIVE.has(word)
  return (forms.get(token)?.has(word) ?? false) || regular(token).has(word)
}

/** 规则变形：词条的词形表只列不规则的。 */
function regular(token) {
  const stem = token.endsWith('e') ? token.slice(0, -1) : token
  const out = [`${token}s`, `${token}es`, `${stem}ed`, `${stem}ing`, `${token}${token.at(-1)}ed`, `${token}${token.at(-1)}ing`]
  if (/[^aeiou]y$/.test(token)) out.push(`${token.slice(0, -1)}ies`, `${token.slice(0, -1)}ied`)
  return new Set(out)
}

/** 从 from 起按顺序认 tokens；gap 是相邻两个固定词之间最多夹几个词。返回最后一个词的下标或 -1。 */
function matchFrom(sentence, tokens, from, gaps, forms) {
  if (!sameWord(tokens[0], sentence[from].text, forms)) return -1
  let at = from
  for (let i = 1; i < tokens.length; i += 1) {
    let next = -1
    for (let j = at + 1; j < sentence.length && j <= at + 1 + gaps[i]; j += 1) if (sameWord(tokens[i], sentence[j].text, forms)) { next = j; break }
    if (next < 0) return -1
    at = next
  }
  return at
}

function readPattern(tokens) {
  const fixed = []
  const slotBefore = []
  let slot = false
  for (const token of tokens) {
    if (typeof token !== 'string') { slot = true; continue }
    for (const { text } of words(token)) { fixed.push(text); slotBefore.push(slot); slot = false }
  }
  while (fixed.length > 2 && HEAD.has(fixed[0])) { fixed.shift(); slotBefore.shift() }
  return { fixed, slotBefore }
}

const without = (p, drop) => {
  const keep = p.fixed.map((_, i) => i).filter((i) => !drop(p.fixed[i], i))
  return { fixed: keep.map((i) => p.fixed[i]), slotBefore: keep.map((i) => p.slotBefore[i]) }
}

/** 图注里短语该加粗的那段；认不出返回 null。 */
export function phraseSpan(entry, english, forms) {
  const sentence = words(english)
  const patterns = [entry.pattern?.tokens, ...(entry.pattern?.alternatives ?? []), entry.headword.replace(/\([^)]*\)|\b(?:sb|sth)(?:'s)?\b/g, ' ').split(/\s+/).filter(Boolean)]
    .filter(Boolean).map(readPattern).filter((p) => p.fixed.length)
  const trimmed = patterns.filter((p) => p.fixed.length > 2 && TAIL.has(p.fixed.at(-1))).map((p) => without(p, (_, i) => i === p.fixed.length - 1))
  const bare = patterns.filter((p) => p.fixed.some((w) => ARTICLES.has(w))).map((p) => without(p, (w) => ARTICLES.has(w))).filter((p) => p.fixed.length > 1)
  const single = patterns.every((p) => p.fixed.length === 1)
  let best = null
  for (const [loose, list] of [[false, patterns], [true, patterns], [false, trimmed], [true, trimmed], [true, bare]]) {
    for (const { fixed, slotBefore } of list) {
      if (best && fixed.length <= best.count) continue
      const gaps = fixed.map((_, i) => loose || slotBefore[i] || entry.pattern?.separable ? SLOT_GAP : 0)
      let hit = null
      for (let i = 0; i < sentence.length; i += 1) {
        const end = matchFrom(sentence, fixed, i, gaps, forms)
        if (end >= 0 && (!hit || end - i < hit.end - hit.i)) hit = { i, end }
      }
      if (hit) best = { count: fixed.length, start: sentence[hit.i].start, end: sentence[hit.end].end }
    }
    if (best && (best.count > 1 || single)) return { count: best.count, text: english.slice(best.start, best.end) }
  }
  return null
}

/** 图注现有的加粗盖住了短语就照旧，盖不住换成整条短语；返回 { highlight, ok }。 */
export function coverPhrase(entry, caption, forms) {
  const span = phraseSpan(entry, caption.english, forms)
  if (!span) return { highlight: caption.highlight, ok: false }
  const now = caption.highlight ? phraseSpan(entry, caption.highlight, forms) : null
  return { highlight: now && now.count >= span.count ? caption.highlight : span.text, ok: true }
}
