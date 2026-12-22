// 升成正式词条（entry.indexTier）的派生/合成词的共性检查（BUB-518，Owner 12-20「共性多加修补，不要只改个别词」）。
// 生成器写词条前用它拦，verify-word-breakdown 对已提交的全部 indexTier 词条再查一遍，防回归。
// 每条规则对应一类出过的错：
//   ipaJunk      ECDICT 记音的乱码：(?@)、(r)、(ː)、ɒː、əj、auː、ːː（cross-country、notably、newborn）
//   ipaTruncated 记音只剩前半截（mispronunciation /ˈmɪsprə/、filmmaker /ˈfɪlm/）
//   usRhotic     美音该卷舌没卷：拼写里元音后的 r（不接元音字母）比美音记音里的 r 多（overcharge、time-honored）
//   oddDegree    -ed/-less/-ful/-ing 形容词带 -er/-est（beloveder、cheerfuller、worthlesser）
//   spellingPair 英美拼写两个都立了词条、互相不挂变体（colourful/colorful；规矩同 e-mail→email、labour→labor）
//   senseOrder   同一词性里义项不按来源词典顺序（id 编号）排、又没在 promotion-sense-order.json 登记理由（empower 授权/赋能）；
//                生成器按来源顺序编 id，显示顺序要改只能走登记，id 不动
// 确实例外的写进 EXCEPTIONS，带理由。

const JUNK = /[()?@;\\]|ːː|əj|ɒː|auː/u
const EXCEPTIONS = {
  usRhotic: new Set([]),
}

const codaRs = word => (word.toLowerCase().replace(/rr/gu, 'r').match(/r(?![aeiouy])/gu) ?? []).length
const ipaLetters = ipa => ipa.replace(/[/ˈˌː\s.-]/gu, '').length

export function lintPromotedEntry(entry, { senseOrder = {} } = {}) {
  const problems = []
  const word = entry.headword
  const letters = word.replace(/[^a-z]/giu, '').length
  for (const p of entry.pronunciations ?? []) {
    for (const side of ['uk', 'us']) {
      const ipa = p.ipa?.[side]
      if (!ipa) continue
      if (JUNK.test(ipa)) problems.push({ rule: 'ipaJunk', detail: `${side} ${ipa}` })
      if (letters >= 6 && ipaLetters(ipa) < letters * 0.5) problems.push({ rule: 'ipaTruncated', detail: `${side} ${ipa}` })
    }
    const us = p.ipa?.us
    if (us && !EXCEPTIONS.usRhotic.has(word) && codaRs(word) > (us.match(/r/gu) ?? []).length) problems.push({ rule: 'usRhotic', detail: us })
  }
  if (/(?:ed|less|ful|ing)$/u.test(word)) {
    for (const form of entry.forms ?? []) {
      if (form.tags?.some(tag => tag === 'comparative' || tag === 'superlative')) problems.push({ rule: 'oddDegree', detail: form.form })
    }
  }
  if (!senseOrder[word]) {
    const last = new Map()
    for (const sense of entry.senses ?? []) {
      const n = Number(/#s(\d+)$/u.exec(sense.senseId)?.[1])
      if (!Number.isFinite(n)) continue
      if (last.has(sense.pos) && n < last.get(sense.pos)) problems.push({ rule: 'senseOrder', detail: `${sense.senseId} 排在同词性的后号前面` })
      last.set(sense.pos, Math.max(n, last.get(sense.pos) ?? 0))
    }
  }
  return problems
}

// 英美拼写成对：只看词尾或词中常见的几种写法，两边都是单词词条才算。
const PAIRS = [['our', 'or'], ['isation', 'ization'], ['ise', 'ize'], ['ised', 'ized'], ['ising', 'izing'], ['yse', 'yze'], ['ogue', 'og']]
const TAIL_PAIRS = [['tre', 'ter']]

export function spellingVariantPairs(entries, redirected = new Set()) {
  const byWord = new Map()
  for (const entry of entries) if (entry.kind === 'word' && !redirected.has(entry.entryId)) byWord.set(entry.headword.toLowerCase(), entry)
  const listed = (a, b) => (a.variants ?? []).some(v => v.toLowerCase() === b.headword.toLowerCase())
  const found = []
  for (const [word, entry] of byWord) {
    if (!entry.indexTier) continue
    const candidates = new Set()
    for (const [uk, us] of PAIRS) {
      for (let at = word.indexOf(uk); at >= 0; at = word.indexOf(uk, at + 1)) candidates.add(word.slice(0, at) + us + word.slice(at + uk.length))
    }
    for (const [uk, us] of TAIL_PAIRS) if (word.endsWith(uk)) candidates.add(word.slice(0, -uk.length) + us)
    for (const other of candidates) {
      const twin = byWord.get(other)
      if (twin && twin !== entry && !listed(entry, twin) && !listed(twin, entry)) found.push([entry.entryId, twin.entryId])
    }
  }
  return found
}

// 已升词条的 senseId 只增不改（规划 12-21）：生成器按位置编 id，重跑时顺序一变就会给已判行换义项。
// promoted-sense-ids.json 记着每个已提交义项的 id → 词性；词条里这些 id 必须还在、词性不变（并进别的词条的源除外）。
// 要撤义项只能走 sense-moves.json 的 moves（argument#s2 → s1，已判行跟着改挂）；撤下的 id 不许再给别的义项用。
export function senseLedgerProblems(entries, ledger, redirected = new Set(), moves = {}) {
  const byId = new Map(entries.map(entry => [entry.entryId, entry]))
  const problems = []
  for (const [entryId, senses] of Object.entries(ledger)) {
    if (redirected.has(entryId)) continue
    const entry = byId.get(entryId)
    if (!entry) { problems.push(`${entryId} 词条没了`); continue }
    const now = new Map((entry.senses ?? []).map(sense => [sense.senseId, sense.pos]))
    for (const [senseId, pos] of Object.entries(senses)) {
      if (Object.hasOwn(moves, senseId)) { if (now.has(senseId)) problems.push(`${senseId} 已在 sense-moves 撤下，又被用了`) }
      else if (!now.has(senseId)) problems.push(`${senseId} 不见了`)
      else if (now.get(senseId) !== pos) problems.push(`${senseId} 词性 ${pos} → ${now.get(senseId)}`)
    }
  }
  return problems
}

// 把当前已升词条的义项补进账本：只加不删、不改。
export function extendSenseLedger(entries, ledger) {
  const next = structuredClone(ledger)
  for (const entry of entries) {
    if (!entry.indexTier && !entry.curriculumRoot) continue
    const row = next[entry.entryId] ??= {}
    for (const sense of entry.senses ?? []) row[sense.senseId] ??= sense.pos
  }
  return Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)))
}
