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
