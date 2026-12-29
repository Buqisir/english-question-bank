// 本文义会不会给出空格答案（指导验收 12-28）：单词义的释义常带一个英文短语（account 的「占……比例（account for）」），
// 短语里有词在原句中正好对着空，标了本文义就等于把答案写出来。这种处按规则不判，近邻、单义项、Agent 三路都拦。
// 只看原句和释义，不知道答案：空里其实填了别的词也会拦，宁可少标一处。没有依赖、只有纯函数。

const PLACEHOLDER = new Set(['sb', 'sth', 'someone', 'somebody', 'something', 'oneself', 'one’s', 'sb’s', 'someone’s', '…'])
// 动词和小词中间可以夹一个宾语（track him down、take the cost into account），从这些词开头，最多三个词。
// 宾语不会停在限定词上：dialed the __49__ number 的空是名词，不是 dial up 的 up。
const DETERMINER = new Set('my your its our their the a an this that these those'.split(' '))
const OBJECT_START = new Set([...DETERMINER, ...'me you him his her it us them myself yourself himself herself itself ourselves yourselves themselves'.split(' ')])
const MAX_GAP = 3
const BLANK = /[_＿]{2,}(?:\s*\d+\s*[_＿]{2,})?/u
const TOKEN = new RegExp(`${BLANK.source}|[\\p{L}\\p{N}]+(?:[’'\\-][\\p{L}\\p{N}]+)*|…|\\.{3}|\\(\\s*[\\p{L} ]+\\s*\\)|[^\\s]`, 'gu')
const plain = word => word.normalize('NFC').toLowerCase().replaceAll('\'', '’')

/** 释义里的英文短语（两个词起），每个位置是一组可替换的词：look down on/upon → [[look],[down],[on,upon]]。 */
export function glossPhrases(glossZh) {
  return (glossZh ?? '').split(/[^A-Za-z’'.\-/…\s]+|\s\/\s/u).map(part => part.replaceAll('...', '…').replaceAll('…', ' … ').trim().split(/\s+/)
    .map(slot => slot.split('/').map(word => plain(word).replace(/^[-.’]+|[-.]+$/gu, '')).filter(Boolean)).filter(slot => slot.length))
    .filter(slots => slots.filter(slot => !PLACEHOLDER.has(slot[0])).length >= 2)
}

/** 原句拆成词、空、标点。带提示词的空（__65__ (they)）答案的原形已经给了，按提示词算，不当空。 */
function tokensOf(sentence, start, end) {
  const units = [...sentence]
  const from = units.slice(0, start).join('').length
  const to = units.slice(0, end).join('').length
  const out = []
  for (const { 0: text, index } of sentence.matchAll(TOKEN)) {
    const token = { text: plain(text), at: index >= from && index < to, blank: BLANK.test(text), word: /^[\p{L}\p{N}]/u.test(text) }
    if (/^\(/u.test(text) && text.length > 1) {
      const last = out.at(-1)
      if (last?.blank) Object.assign(last, { blank: false, word: true, text: plain(text.slice(1, -1).trim()) })
      continue
    }
    out.push(token)
  }
  return out
}

const stem = word => word.length > 3 ? word.replace(/[ey]$/u, '') : word
/** 词形对得上：同一个词，或原形加变化。lemmas(写法) 给出不规则变化的原形（took → take），没有就只按词尾看。 */
const matches = (slot, text, lemmas) => slot.some(word => text === word || lemmas(text)?.has(word)
  || (text.startsWith(stem(word)) && text.length <= word.length + 4 && /(?:s|ed|ing|en|er|est)$/u.test(text)))

/** 从 at 往 step 方向把 slots 排完。回一组「用没用到空」；排不下去是空数组。 */
function walk(tokens, at, slots, step, lemmas, used = false) {
  if (!slots.length) return [used]
  const [slot, ...rest] = slots
  const results = []
  const place = i => {
    const token = tokens[i]
    if (token?.blank) results.push(...walk(tokens, i + step, rest, step, lemmas, true))
    else if (token?.word && matches(slot, token.text, lemmas)) results.push(...walk(tokens, i + step, rest, step, lemmas, used))
  }
  if (PLACEHOLDER.has(slot[0])) {
    for (let gap = 0; gap <= MAX_GAP; gap += 1) {
      if (gap && !tokens[at + (gap - 1) * step]?.word) break
      results.push(...walk(tokens, at + gap * step, rest, step, lemmas, used))
    }
    return results
  }
  place(at)
  for (let gap = 1; gap <= MAX_GAP && tokens[at + (gap - 1) * step]?.word; gap += 1) {
    const ends = [tokens[at].text, tokens[at + (gap - 1) * step].text]
    const [first, last] = step > 0 ? ends : ends.reverse()
    if (OBJECT_START.has(first) && !DETERMINER.has(last)) place(at + gap * step)
  }
  return results
}

/**
 * item：{ sentenceText, start, end }（起止是句内的码点位置）。headword 是这个词条的词头。
 * 会给出答案就返回那个短语，不会返回 null。释义列了几个短语、有一个在原句里写全了的，说的就是写全的那个，不拦。
 */
export function blankLeak(item, { headword, glossZh, lemmas = () => null }) {
  if (!headword || !item.sentenceText || !BLANK.test(item.sentenceText)) return null
  const tokens = tokensOf(item.sentenceText, item.start, item.end)
  const at = tokens.findIndex(token => token.at)
  if (at < 0) return null
  let leak = null
  for (const slots of glossPhrases(glossZh)) {
    for (const [i, slot] of slots.entries()) {
      if (!slot.includes(plain(headword)) && !slot.includes(tokens[at].text)) continue
      const left = walk(tokens, at - 1, slots.slice(0, i).reverse(), -1, lemmas)
      const right = walk(tokens, at + 1, slots.slice(i + 1), 1, lemmas)
      if (!left.length || !right.length) continue
      if (left.includes(false) && right.includes(false)) return null
      leak ??= slots.map(words => words.join('/')).join(' ')
    }
  }
  return leak
}

/** 词条的 forms → 写法到原形，给 blankLeak 的 lemmas 用。 */
export function lemmaTable(entries) {
  const table = new Map()
  for (const entry of entries) for (const form of entry.forms ?? []) {
    const key = plain(typeof form === 'string' ? form : form.form ?? '')
    if (key) table.set(key, (table.get(key) ?? new Set()).add(plain(entry.headword)))
  }
  return word => table.get(word) ?? null
}
