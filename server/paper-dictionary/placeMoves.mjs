// 块合并或切句规则变了以后，已判义和误配标记跟着换位置（BUB-603，合段契约见 docs/cuts/otter-index/contract.md §3.1）。
// 标注按「题组、定位、句序、句内起止」存；重建一份卷时先把旧位置换算成新位置，再去配新的出现行，不然判过的全丢。
// 换算只走一条路：旧位置 → 旧块内 code point → 新块内 code point → 新位置。旧块原文和新块里对应那一截逐字相同才换。
// 块没变、切句规则也没变的块直接跳过，平时重建不多花时间。
import { hashPhraseBlock } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import { INDEX_SENTENCE_RULE, sentencesByRule } from '../../shared/paper-selection/indexSentences.mjs'

const lengthOf = text => { let count = 0; for (const _ of text) count++; return count }

/** 每一句去掉首尾空白后的 [起, 止)，块内 code point；下标 = 句序 - 1。和匹配器给出现行算句首的口径一样。 */
export function sentenceSpans(text, rule = INDEX_SENTENCE_RULE) {
  let offset = 0
  return sentencesByRule(text, rule).map(({ text: sentence }) => {
    const length = lengthOf(sentence)
    const start = offset + length - lengthOf(sentence.trimStart())
    const end = offset + lengthOf(sentence.trimEnd())
    offset += length
    return [start, Math.max(start, end)]
  })
}

const slice = (chars, start, end) => chars.slice(start, end).join('')
const placeOf = (groupId, locator) => JSON.stringify([groupId, locator])
const isTranscript = locator => String(locator).startsWith('listening:')

/**
 * 听力原文相邻几句合回一句（Bus No. | 5 and get there，BUB-751）：新块沿用首句的定位，正文是这几句原样接起来，中间只多空白。
 * 逐字接得上才算，返回 旧块 → 对法；短到只有一两个词的半句（5.、Simmons.）按词比认不出来，只能这样认。
 */
function joinedBlocks(oldBlocks, newBlocks, byKey) {
  const found = new Map()
  const oldByKey = new Map(oldBlocks.map(block => [block.blockKey, block]))
  const gone = Map.groupBy(oldBlocks.filter(block => !block.parts && !byKey.has(block.blockKey)), block => block.groupId)
  for (const next of newBlocks) {
    const head = oldByKey.get(next.blockKey)
    if (next.parts || !next.locator.startsWith('listening:') || !head || head.parts || !head.text || head.text === next.text || !next.text.startsWith(head.text)) continue
    const pieces = [[head, 0]]
    let at = head.text.length
    while (at < next.text.length) {
      const from = at + next.text.slice(at).search(/\S|$/u)
      if (from === next.text.length) at = from
      else {
        const piece = from > at && gone.get(next.groupId)?.find(old => old.text && next.text.startsWith(old.text, from)
          && !found.has(old) && !pieces.some(([used]) => used === old))
        if (!piece) break
        pieces.push([piece, from])
        at = from + piece.text.length
      }
    }
    if (at < next.text.length || pieces.length < 2) continue
    for (const [old, from] of pieces) found.set(old, { old, next, from: 0, to: lengthOf(old.text), shift: lengthOf(next.text.slice(0, from)) })
  }
  return found
}

/**
 * 旧块和新块怎么对：[{ old, next, from, to, shift }]，旧块里 [from, to) 这一截落在新块的 +shift 处。
 * 块：{ blockKey, groupId, locator, text, parts: [{ id, start, end }] | null, sentenceRule }。
 */
export function matchMovedBlocks(oldBlocks, newBlocks) {
  const newRanges = new Map()
  for (const next of newBlocks) {
    const chars = [...next.text]
    for (const part of next.parts ?? [{ id: next.locator, start: 0, end: chars.length }]) {
      newRanges.set(placeOf(next.groupId, part.id), { next, start: part.start, text: slice(chars, part.start, part.end) })
    }
  }
  // 听力原文的句号（listening:段:句）全卷唯一：题组挂错了改回来（BUB-779），原文没变的跟着换题组。别的块只在同一题组里对。
  const transcripts = Map.groupBy(newBlocks.filter(block => isTranscript(block.locator)), block => block.locator)
  const elsewhere = old => {
    const found = isTranscript(old.locator) && !old.parts ? transcripts.get(old.locator) : null
    return found?.length === 1 ? { next: found[0], start: 0, text: found[0].text } : undefined
  }
  const byKey = new Map(newBlocks.map(block => [block.blockKey, block]))
  const joined = joinedBlocks(oldBlocks, newBlocks, byKey)
  const pairs = []
  for (const old of oldBlocks) {
    const same = byKey.get(old.blockKey)
    if (same && same.text === old.text) {
      if ((same.sentenceRule ?? null) !== (old.sentenceRule ?? null)) pairs.push({ old, next: same, from: 0, to: Infinity, shift: 0 })
      continue
    }
    if (joined.has(old)) {
      pairs.push(joined.get(old))
      continue
    }
    const chars = [...old.text]
    for (const part of old.parts ?? [{ id: old.locator, start: 0, end: chars.length }]) {
      const found = newRanges.get(placeOf(old.groupId, part.id)) ?? elsewhere(old)
      if (found && found.text === slice(chars, part.start, part.end)) {
        pairs.push({ old, next: found.next, from: part.start, to: part.end, shift: found.start - part.start })
      }
    }
  }
  return pairs
}

/**
 * 库里没有旧块、判义还在的卷：存旧块（retired_block）之前就建失败或撤下的。那时一截一块、按 splitSentences 切，
 * 用新块还原：整段一份，合段的各截各一份。标注按块哈希认，原文改过的认不上。
 */
export function legacyBlocks(newBlocks) {
  return newBlocks.flatMap(next => {
    const chars = [...next.text]
    return [{ ...next, aliases: next.aliases ?? [], parts: null, sentenceRule: null },
      ...(next.parts ?? []).map(part => {
        const text = slice(chars, part.start, part.end)
        return { ...next, locator: part.id, text, blockHash: hashPhraseBlock(text), aliases: [], parts: null, sentenceRule: null }
      })]
  })
}

/**
 * 一条标注换到新块后的位置。row：{ locator, sentence, start, end }。
 * 返回新的 { locator, sentence, start, end }，不在这一截里返回 null，换不过去（跨了新的句界）返回 false。
 */
export function placeMover({ old, next, from, to, shift }) {
  const before = sentenceSpans(old.text, old.sentenceRule ?? null)
  const after = sentenceSpans(next.text, next.sentenceRule ?? null)
  return row => {
    const origin = before[row.sentence - 1]?.[0]
    if (origin === undefined) return false
    const start = origin + row.start
    const end = origin + row.end
    if (end <= from || start >= to) return null
    if (start < from || end > to) return false
    const at = after.findIndex(([first, last]) => start + shift >= first && end + shift <= last)
    if (at < 0) return false
    return { locator: row.locator === old.locator ? next.locator : row.locator, sentence: at + 1,
      start: start + shift - after[at][0], end: end + shift - after[at][0] }
  }
}
