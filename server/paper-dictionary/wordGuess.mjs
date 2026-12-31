// 查词落空、拆词表和数词规则也没有时，按构词现场拆（BUB-518，Owner 12-16「修共性」：superteams、
// 各种带连字符的合成词都查不到）。只拆不编：每个部件链到它的词条、给它的常用义或词缀说明，
// 不替整个词编一个意思。
//   1. 带连字符：一段一段给（well-dressed、state-of-the-art、ex-wife），查得到的给链接，查不到的照原样写，
//      一段都查不到才算没有；前一段是前缀的按前缀讲。段里的词没有正式词条时退到超纲词条（BUB-595）；
//   2. 不带连字符：前缀 + 词（superteam、unfollow）；词 + 后缀，靠拼写规则拼得回来（lovingly、resetting）；
//      两个词拼成（bookstand）。两段都要是真正的词头（不认屈折形），短于 3 个字母的不拆，免得乱拆。
import { AFFIXES, affixNote } from '../../shared/paper-dictionary/affixes.mjs'
import { isVerbSense } from '../../shared/paper-dictionary/formSense.mjs'
import { segmentDerivation } from '../../shared/paper-dictionary/segment.mjs'

const PREFIXES = Object.keys(AFFIXES).filter(key => key.endsWith('-')).map(key => key.slice(0, -1))
  .sort((a, b) => b.length - a.length)
// 带连字符时第一段是这些就按前缀讲（ex-wife、self-study、co-founder），不当一个词。
const HYPHEN_PREFIXES = new Set(PREFIXES)
const MIN_PART = 3
const HYPHENATED = /^[a-z\d]+(?:'[a-z]+)*(?:-[a-z\d]+(?:'[a-z]+)*)+$/u
// 没离线判过的词（BUB-518 收紧，规划 12-19）：只有这些常见、拼回去不会撞巧的词缀才现场拆，
// 词干还得是 ≥4 个字母的正式词条（agent≠age+ent、peer≠pe+er、explanation≠ex+plan+ation）。
const SAFE_PREFIXES = new Set(['un', 're', 'dis', 'mis', 'non', 'over', 'under', 'out', 'pre', 'post', 'inter', 'anti',
  'multi', 'micro', 'mid', 'semi', 'sub', 'super', 'self', 'eco', 'bio'])
const SAFE_SUFFIXES = new Set(['ly', 'ness', 'less', 'ful', 'able', 'ible', 'er', 'or', 'ist', 'ism', 'ment', 'ship', 'hood',
  'ity', 'ive', 'ion', 'ation', 'ise', 'ize', 'ify', 'al', 'ish', 'ing', 'ed'])
const MIN_GUESS_BASE = 4

// 词干在派生词里可能变了拼法，倒推回词头的几种写法；拼得回来与否最后由 segmentDerivation 核对。
// perception ← perceive、production ← produce、description ← describe、consumption ← consume、
// decision ← decide、permission ← permit、quantitative ← quantity。
function stemForms(stem) {
  const out = new Set([stem, `${stem}e`, stem.replace(/i$/u, 'y'), stem.replace(/(.)\1$/u, '$1')])
  if (/cep$/u.test(stem)) out.add(`${stem.slice(0, -1)}ive`)
  if (/scrip$/u.test(stem)) out.add(`${stem.slice(0, -1)}be`)
  if (/sump$/u.test(stem)) out.add(`${stem.slice(0, -1)}e`)
  if (/is$/u.test(stem)) out.add(`${stem.slice(0, -1)}de`)
  if (/iss$/u.test(stem)) out.add(`${stem.slice(0, -2)}t`)
  if (/it$/u.test(stem)) out.add(`${stem}y`)
  return out
}

// 没判过的现场拆够不够稳：连字符的每段本来就是词，照拆；不带连字符的派生词词缀都在安全清单里、词干 ≥4 个字母，
// 两词拼合的两段都 ≥4 个字母（sunscreen、bargain 这类靠离线判过的名单）。
function safeGuess(word, result) {
  if (word.includes('-')) return true
  if (result.kind === 'compound') return result.parts.every(part => part.text.length >= MIN_GUESS_BASE)
  return result.parts.every(part => part.kind === 'base' ? part.text.length >= MIN_GUESS_BASE
    : part.kind === 'prefix' ? SAFE_PREFIXES.has(part.text) : SAFE_SUFFIXES.has(part.text))
}

/**
 * createWordGuess({ find, findPart, judged }) → guess(word)
 *   find(form) → 词条（headword、senses、kind）或 null；认词头、变体、屈折形。
 *   findPart(form)：连字符词的一段怎么找，默认同 find；词典里传「正式词条，没有再退超纲词条」。
 *   parts：{ head, tail, except }，人工定的部件义（word-guess-judgments.json 的 parts，BUB-552）：合成词拆开后，在开头或结尾固定是
 *     另一个意思的部件（child-like 的 like 是「像」不是「喜欢」）。套上的部件带 fixed，页面只列它们的释义；except 里的词不套。
 *   judged：离线判过的 { allow: Set, block: Set }（word-guess-judgments.json）。block 的一律不拆；allow 的照拆；
 *   其余只在 safeGuess 时拆。
 */
export function createWordGuess({ find, findPart = find, judged = { allow: new Set(), block: new Set() }, parts: fixed = {} }) {
  // 部件的常用义；部件是动词变形（dressed、driving）时取动词义，不取排第一的名词义（dress「连衣裙」）。
  const gloss = (entry, text) => {
    const senses = (entry?.senses ?? []).filter(sense => !sense.folded)
    const tags = new Set((entry?.forms ?? []).filter(item => item.form.toLowerCase() === text).flatMap(item => item.tags ?? []))
    const verbForm = text !== entry?.headword?.toLowerCase() && (tags.has('past') || tags.has('participle'))
    return (verbForm ? senses.find(isVerbSense) : null)?.glossZh ?? senses[0]?.glossZh ?? entry?.senses?.[0]?.glossZh ?? null
  }
  const wordEntry = form => {
    const entry = find(form)
    return entry && entry.kind !== 'phrase' ? entry : null
  }
  // 两词拼合、前缀后面的词：只认词头本身（carpet 不拆成 car + pet 那种拼巧了的，起码两段都得是正经词头）。
  const exactEntry = form => {
    const entry = wordEntry(form)
    return entry && entry.headword.toLowerCase() === form ? entry : null
  }
  const pieceEntry = form => {
    const entry = findPart(form)
    return entry && entry.kind !== 'phrase' ? entry : null
  }
  const part = (text, entry) => ({ text, kind: 'part', entryId: entry.entryId, ...(gloss(entry, text) ? { zh: gloss(entry, text) } : {}) })
  const base = (text, entry) => ({ text, kind: 'base', entryId: entry.entryId, ...(gloss(entry, text) ? { zh: gloss(entry, text) } : {}) })
  const affix = (text, kind) => {
    const note = affixNote(text, kind)
    return { text, kind, ...(note ? { zh: note.zh } : {}) }
  }

  function hyphenated(word) {
    const pieces = word.split('-')
    if (pieces.length < 2 || pieces.some(piece => !piece)) return null
    if (pieces.length === 2 && HYPHEN_PREFIXES.has(pieces[0])) {
      const prefix = affix(pieces[0], 'prefix')
      const entry = pieceEntry(pieces[1])
      if (entry) return { kind: 'derivation', base: entry, parts: [prefix, base(pieces[1], entry)] }
      // co-founder：后一段本身是派生词（found + -er）。
      const inner = suffixed(pieces[1])
      if (inner) return { ...inner, parts: [prefix, ...inner.parts] }
      return { kind: 'derivation', base: null, parts: [prefix, { text: pieces[1], kind: 'part' }] }
    }
    const entries = pieces.map(piece => /[a-z]/u.test(piece) ? pieceEntry(piece) : null)
    if (!entries.some(Boolean)) return null
    // 连起来正好是短语词条（up-to-date ↔ up to date）：卡片上先指短语。
    const phrase = find(pieces.join(' '))
    return { kind: 'compound', base: null, phrase: phrase?.kind === 'phrase' ? phrase : null,
      parts: pieces.map((piece, at) => entries[at] ? part(piece, entries[at]) : { text: piece, kind: 'part' }) }
  }

  // 词 + 后缀：从长到短试词头，拼写规则拼得回来才算（lovingly ← love、resetting ← reset）。
  function suffixed(word) {
    for (let length = word.length - 1; length >= MIN_PART; length--) {
      const stem = word.slice(0, length)
      for (const form of stemForms(stem)) {
        const entry = exactEntry(form)
        if (!entry) continue
        const segmented = segmentDerivation(word, form)
        if (segmented && !segmented.prefixes.length && segmented.suffixes.length) {
          return { kind: 'derivation', base: entry, parts: [base(form, entry), ...segmented.suffixes.map(text => affix(text, 'suffix'))] }
        }
      }
    }
    return null
  }

  function closed(word) {
    for (const prefix of PREFIXES) {
      const rest = word.slice(prefix.length)
      if (!word.startsWith(prefix) || rest.length < MIN_PART) continue
      const entry = exactEntry(rest)
      if (entry) return { kind: 'derivation', base: entry, parts: [affix(prefix, 'prefix'), base(rest, entry)] }
      const inner = suffixed(rest)
      if (inner) return { ...inner, parts: [affix(prefix, 'prefix'), ...inner.parts] }
    }
    const derived = suffixed(word)
    if (derived) return derived
    // 两个词拼成：两段越平均越可信（bookstand 取 book + stand，不取 books + tand）。
    let best = null
    for (let at = MIN_PART; at <= word.length - MIN_PART; at++) {
      const left = exactEntry(word.slice(0, at))
      const right = left && exactEntry(word.slice(at))
      if (!right) continue
      const balance = Math.min(at, word.length - at)
      if (!best || balance > best.balance) {
        best = { balance, kind: 'compound', base: null, parts: [part(word.slice(0, at), left), part(word.slice(at), right)] }
      }
    }
    return best && { kind: best.kind, base: null, parts: best.parts }
  }

  /** 合成词的开头、结尾按表套人工定的部件义。 */
  const withFixedParts = (word, result) => {
    if (result?.kind !== 'compound' || fixed.except?.includes(word)) return result
    const last = result.parts.length - 1
    return { ...result, parts: result.parts.map((item, at) => {
      const position = at === 0 ? 'head' : at === last ? 'tail' : null
      const table = position && fixed[position]
      return table && Object.hasOwn(table, item.text) ? { ...item, zh: table[item.text], fixed: position } : item
    }) }
  }

  return function guess(word) {
    if (judged.block.has(word)) return null
    const hyphen = word.includes('-')
    if (!(hyphen ? HYPHENATED : /^[a-z]+$/u).test(word)) return null
    const result = withFixedParts(word, hyphen ? hyphenated(word) : closed(word))
    return result && (judged.allow.has(word) || safeGuess(word, result)) ? result : null
  }
}
