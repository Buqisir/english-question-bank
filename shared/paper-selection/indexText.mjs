// 卷面文字和词典底座文字互换位置的唯一一处（BUB-245 子单）。
//
// 底座按导题原文存块：空写成「__60__ (reveal)」，印刷折行的两半各是一块。卷面（选区来源的叶子）写成
// 「60(reveal)」，两半合成一段。所以带空的段落两边哈希必不同，句序和偏移也可能不同。凡是拿卷面位置找底座的行、
// 或拿底座的位置回卷面标出来的地方，都先过这里：
//   leafPieces       一个叶子按底座的块切开（多数就一块）
//   alignIndexText   一块卷面文字和底座那一块逐字对齐；除了空的写法，任何一个字不同就不认（卷子返修过）
//   locateFocusWord  反方向：底座的（段落, 句序, 句内起止）在卷面哪里。浏览器手上没有底座原文，按导题的写法拼（indexWordings）
// 这个文件浏览器也用，不要引 node 模块。
import { splitSentences } from './segmentation.mjs'

const isSpace = char => /\s/u.test(char)
const plain = char => (char === '‘' || char === '’' ? "'" : char)
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/** 叶子按底座的块切：{ id, start, end, text, blanks }；start/end 是 stream 内 UTF-16，blanks 是块内 UTF-16。 */
export function leafPieces(streamText, leaf) {
  const parts = leaf.sourceParts?.length ? leaf.sourceParts : [{ id: leaf.id, start: 0, end: leaf.end - leaf.start }]
  return parts.map(part => ({
    id: part.id,
    start: leaf.start + part.start,
    end: leaf.start + part.end,
    text: streamText.slice(leaf.start + part.start, leaf.start + part.end),
    blanks: (leaf.blanks ?? []).filter(blank => blank.start >= part.start && blank.end <= part.end)
      .map(blank => ({ ...blank, start: blank.start - part.start, end: blank.end - part.start })),
  }))
}

const skip = (text, at, test) => {
  while (at < text.length && test(text[at])) at += 1
  return at
}
const isGapFill = char => char === '_' || isSpace(char)

/** 一段原样的文字从 at 起对得上时返回底座里的 [起, 止)：空白连串长短可以不同，直弯撇号不分。对不上返回 null。 */
function matchLiteral(literal, indexText, at) {
  let to = at
  for (let from = 0; from < literal.length; from += 1) {
    if (isSpace(literal[from])) {
      from = skip(literal, from, isSpace) - 1
      const next = skip(indexText, to, isSpace)
      if (next === to) return null
      to = next
    } else if (to < indexText.length && plain(literal[from]) === plain(indexText[to])) to += 1
    else return null
  }
  return [at, to]
}

/**
 * 底座里从 at 起的一个空可能在哪些地方结束，最像的在前：__60__、____、_____60_____、60. ____、__60、(60)、裸 60；
 * 前后空白不论。卷面上空两侧残留的下划线（老卷 _____41_____ 只认走中间一段）一并算在空里。数字只认这个空自己的题号。
 */
function gapEnds(number, indexText, at) {
  const no = String(number)
  const ends = new Set()
  // 空的本体结束后，后面的下划线和空白可以归它，也可以留给紧挨着的下一个空。
  const push = end => { for (let to = skip(indexText, end, isGapFill); to >= end; to -= 1) ends.add(to) }
  const spaces = from => skip(indexText, from, isSpace)
  const start = spaces(at)
  const line = from => {
    const end = skip(indexText, from, char => char === '_')
    if (end === from) return
    const digits = spaces(end)
    if (indexText.startsWith(no, digits)) {
      const after = digits + no.length
      const closing = spaces(after)
      if (indexText[closing] === '_') push(closing + 1)
      if (!/\d/u.test(indexText[after] ?? '')) push(after)
    }
    push(from + 1)
  }
  if (indexText.startsWith(no, start)) {
    const after = spaces(start + no.length)
    line(spaces(/[.．、]/u.test(indexText[after] ?? '') ? after + 1 : after))
  }
  line(start)
  if (/[(（]/u.test(indexText[start] ?? '')) {
    const digits = spaces(start + 1)
    const closing = spaces(digits + no.length)
    if (indexText.startsWith(no, digits) && /[)）]/u.test(indexText[closing] ?? '')) push(closing + 1)
  }
  if (indexText.startsWith(no, start)) push(start + no.length)
  return ends
}

/**
 * 卷面的一块和底座的一块对齐。返回 { toIndex([from, to)), toPage([from, to)) }，区间都是块内 UTF-16，
 * 落在空上的部分收掉，整段都在空上时返回 null；两边文字对不上时整个返回 null。
 * 一个空有几种读法，后面对不上时换一种再试；试过不行的（第几段，底座位置）记下来不再试，所以段落再长、
 * 空再多，对不上时也很快（写成一条正则会指数回溯：16 个空的完形段改一个字要跑几秒以上）。
 */
export function alignIndexText({ text, blanks = [] }, indexText) {
  const steps = [] // { text, page } 原样的文字；{ no } 一个空
  const literal = (from, to, before, after) => {
    let start = from
    let end = to
    if (before) while (start < end && isGapFill(text[start])) start += 1
    if (after) while (end > start && isGapFill(text[end - 1])) end -= 1
    steps.push({ page: start, text: text.slice(start, end) })
  }
  let at = text.length - text.trimStart().length
  blanks.forEach((blank, index) => {
    literal(at, blank.start, index > 0, true)
    steps.push({ no: blank.no })
    at = blank.end
    if (blank.hint) {
      // 语法填空的提示词：卷面紧跟题号「60(reveal)」，底座里和空隔一个空格。
      const end = at + blank.hint.length + 2
      steps.push({ page: at, text: text.slice(at, end), spaceAfter: true })
      at = end
    }
  })
  literal(at, Math.max(at, text.trimEnd().length), blanks.length > 0, false)

  const failed = new Set()
  const found = [] // 每段原样的文字：[卷面起点, 底座起, 底座止]
  const walk = (step, from) => {
    if (step === steps.length) return skip(indexText, from, isSpace) === indexText.length
    const key = step * (indexText.length + 1) + from
    if (failed.has(key)) return false
    const { no, page, text: wanted, spaceAfter } = steps[step]
    if (no === undefined) {
      const range = matchLiteral(wanted, indexText, from)
      if (range && walk(step + 1, spaceAfter ? skip(indexText, range[1], isSpace) : range[1])) {
        found.push([page, ...range])
        return true
      }
    } else for (const end of gapEnds(no, indexText, from)) if (walk(step + 1, end)) return true
    failed.add(key)
    return false
  }
  if (!walk(0, skip(indexText, 0, isSpace))) return null

  const toIndexAt = new Map()
  const toPageAt = new Map()
  found.forEach(([pageStart, from, to]) => {
    let page = pageStart
    for (let index = from; index < to; index += 1, page += 1) {
      if (isSpace(indexText[index])) {
        // 空白连串算一处：两边长短可以不同。
        toPageAt.set(index, page)
        toIndexAt.set(page, index)
        while (index + 1 < to && isSpace(indexText[index + 1])) toPageAt.set(index += 1, page)
        while (isSpace(text[page + 1] ?? '')) toIndexAt.set(page += 1, index)
      } else {
        toPageAt.set(index, page)
        toIndexAt.set(page, index)
      }
    }
  })
  const range = map => (from, to) => {
    let first = null
    let last = null
    for (let offset = from; offset < to; offset += 1) {
      const there = map.get(offset)
      if (there === undefined) continue
      first ??= there
      last = there
    }
    return first === null ? null : [first, last + 1]
  }
  return { toIndex: range(toIndexAt), toPage: range(toPageAt) }
}

const codePoints = (text, utf16) => [...text.slice(0, utf16)].length
function utf16Of(text, count) {
  let offset = 0
  let seen = 0
  for (const char of text) {
    if (seen === count) break
    offset += char.length
    seen += 1
  }
  return offset
}

/** 卷面块内 code point 区间 → 底座块内 code point 区间；对不上返回 null。底座的行都按 code point 存。 */
export function indexRangeOf(piece, indexText, from, to) {
  if (typeof piece?.text !== 'string' || typeof indexText !== 'string') return null
  const there = alignIndexText(piece, indexText)?.toIndex(utf16Of(piece.text, from), utf16Of(piece.text, to))
  return there ? there.map(at => codePoints(indexText, at)) : null
}

/** 没有底座原文时的几种可能写法，最常见的在前；没有空的块就是原样。 */
export function indexWordings({ text, blanks = [] }) {
  if (!blanks.length) return [text]
  const write = mark => {
    let out = ''
    let at = 0
    for (const blank of blanks) {
      out += text.slice(at, blank.start) + mark(blank)
      at = blank.end
      if (blank.hint) out += blank.hintGap ?? ' '
    }
    return out + text.slice(at)
  }
  return [write(blank => `__${blank.no}__`), write(() => '____'), write(blank => `${blank.no}. ____`)]
}

const fold = text => text.replace(/[‘’]/g, "'").toLowerCase()

/** 在句子里按词形找一次（整词），给偏移对不上时兜底。返回 UTF-16 句内区间。 */
function findWord(sentence, word) {
  const match = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escape(fold(word))}(?![\\p{L}\\p{M}\\p{N}])`, 'u').exec(fold(sentence))
  return match ? [match.index, match.index + match[0].length] : null
}

/** 在一段文字里按「句序 + 去掉首尾空白后的句内 code point」取 UTF-16 区间；给了 word 就要对得上。 */
function rangeInText(text, { sentence: number, start, end, word }) {
  const sentence = splitSentences(text)[number - 1]
  if (!sentence) return null
  const trimmed = sentence.text.trim()
  const origin = sentence.start + (sentence.text.length - sentence.text.trimStart().length)
  const from = utf16Of(trimmed, start)
  const to = utf16Of(trimmed, end)
  if ([...trimmed].length < end || to <= from) return null
  if (word && fold(trimmed.slice(from, to)) !== fold(word)) return null
  return [origin + from, origin + to]
}

/**
 * 一处（{ paragraphId, sentence, start, end, word? }）在卷面的 stream 区间（UTF-16）；找不到返回 null。
 * coordinates：偏移按底座的写法算（'index'，词条页、单元页跳回来）还是按卷面的写法算（'page'，生词本的标记）；
 * 先按说明的那种找，再试另一种。没有空、没有合段的段落两种一样。都对不上（卷子返修过）时在那一句里按词形找一次。
 */
export function locateFocusWord(source, target, coordinates = 'index') {
  for (const stream of source.streams) {
    for (const leaf of stream.leaves) {
      if (leaf.kind !== 'paragraph') continue
      const piece = leafPieces(stream.text, leaf).find(item => item.id === target.paragraphId)
      if (!piece) continue
      const onPage = () => {
        const range = leaf.id === target.paragraphId ? rangeInText(stream.text.slice(leaf.start, leaf.end), target) : null
        return range && [leaf.start + range[0], leaf.start + range[1]]
      }
      const inIndex = () => {
        for (const wording of indexWordings(piece)) {
          const range = rangeInText(wording, target)
          const shown = range && alignIndexText(piece, wording)?.toPage(...range)
          if (shown) return [piece.start + shown[0], piece.start + shown[1]]
        }
        return null
      }
      const nearby = () => {
        const sentence = target.word ? splitSentences(piece.text)[target.sentence - 1] : null
        const found = sentence && findWord(sentence.text, target.word)
        return found && [piece.start + sentence.start + found[0], piece.start + sentence.start + found[1]]
      }
      const range = (coordinates === 'page' ? onPage() ?? inIndex() : inIndex() ?? onPage()) ?? nearby()
      return range ? { streamId: stream.streamId, start: range[0], end: range[1] } : null
    }
  }
  return null
}
