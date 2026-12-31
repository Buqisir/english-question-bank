// 卷面文字和词典底座文字互换位置的唯一一处（BUB-245 子单）。
//
// 底座按导题原文存块：空写成「__60__ (reveal)」，卷面（选区来源的叶子）写成「60(reveal)」；中文注释「word（中文）next」卷面写成「word (中文) next」，哪种题都有。
// 所以这些块两边哈希必不同，句序和偏移也可能不同。凡是拿卷面位置找底座的行、
// 或拿底座的位置回卷面标出来的地方，都先过这里：
// 印刷折行、跨页的一段，底座从 BUB-603 起和卷面一样是一整块，编号用第一截的；还没重建的卷仍是一截一块。
// 所以按编号找时：编号是叶子的就看整段（第一截是整段的前缀，旧位置照样对），别的编号看那一截。
//   wholeLeaf        整个叶子当一块
//   leafPieces       一个叶子按导题原来的各截切开（多数就一截）
//   alignIndexText   一块卷面文字和底座那一块逐字对齐；除了空和中文注释括号的写法，任何一个字不同就不认（卷子返修过）
//   findQuoteRange   解析的引文（抄自导题原文）在一块卷面文字里的位置，注释括号的写法不同也找得到
//   blockWordLocator、locateBlockWord  反方向：底座某一块里第几个这样写的词（词汇报告给的就是这种，wordOrdinal 数）在卷面哪里
//   locateFocusWord  反方向：底座的（段落, 句序, 句内起止）在卷面哪里。浏览器手上没有底座原文，按导题的写法拼（indexWordings）
// 这个文件浏览器也用，不要引 node 模块。
import { indexSentences } from './indexSentences.mjs'
import { splitSentences } from './segmentation.mjs'

const isSpace = char => /\s/u.test(char)
const plain = char => (char === '‘' || char === '’' ? "'" : char)

/** 整个叶子：形状和 leafPieces 的一项一样。 */
export const wholeLeaf = (streamText, leaf) => ({ id: leaf.id, start: leaf.start, end: leaf.end,
  text: streamText.slice(leaf.start, leaf.end), blanks: leaf.blanks ?? [] })

const pieceById = (streamText, leaf, id) => leaf.id === id ? wholeLeaf(streamText, leaf)
  : leafPieces(streamText, leaf).find(item => item.id === id)

/** 叶子按导题的各截切：{ id, start, end, text, blanks }；start/end 是 stream 内 UTF-16，blanks 是块内 UTF-16。 */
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

// 底座原文里的图表占位「[表: …]」「[图: …]」卷面不显示，当成一样长的空白，位置不变。
const hideMarkers = text => text.replace(/\[(?:表|图)\s*[:：][^\]]*\]/gu, marker => ' '.repeat(marker.length))

// 中文注释的括号：卷面排版（visibleTypography.mjs）统一写成「word (中文) next」，底座留着原文的「word（中文）next」，
// 括号全半角和括号两侧的空白都可能不同。返回这些括号在文字里的位置：'(' 或 ')'。
function glossBrackets(text) {
  const brackets = new Map()
  for (const found of text.matchAll(/[(（]([^()（）]*)[)）]/gu)) {
    if (!/\p{Script=Han}/u.test(found[1])) continue
    brackets.set(found.index, '(')
    brackets.set(found.index + found[0].length - 1, ')')
  }
  return brackets
}
const BRACKETS = { '(': /[(（]/u, ')': /[)）]/u }

/**
 * 一段原样的文字从 at 起对得上时返回 { to, pairs }：to 是底座里的止点，pairs 是 [文字位置, 底座位置]。对不上返回 null。
 * 空白连串长短可以不同，直弯撇号不分；空白有一边没有的，只有紧贴中文注释的括号时才认。
 */
function matchLiteral(literal, brackets, indexText, at) {
  const pairs = []
  let from = 0
  let to = at
  while (from < literal.length) {
    const nextFrom = skip(literal, from, isSpace)
    const nextTo = skip(indexText, to, isSpace)
    if (nextFrom > from || nextTo > to) {
      if (nextFrom > from && nextTo > to) {
        for (let index = to; index < nextTo; index += 1) pairs.push([from, index])
        for (let page = from + 1; page < nextFrom; page += 1) pairs.push([page, to])
      } else if (!brackets.has(from - 1) && !brackets.has(nextFrom)) return null
      from = nextFrom
      to = nextTo
      if (from === literal.length) break
    }
    if (to >= indexText.length) return null
    const bracket = brackets.get(from)
    if (bracket ? !BRACKETS[bracket].test(indexText[to]) : plain(literal[from]) !== plain(indexText[to])) return null
    pairs.push([from, to])
    from += 1
    to += 1
  }
  return { to, pairs }
}

/**
 * 引文在一块卷面文字里的 UTF-16 区间 [start, end)，找不到返回 null。一字不差的优先；没有时才放宽到
 * matchLiteral 认的那几种写法（中文注释的括号、空白长短、直弯撇号，BUB-633）。
 */
export function findQuoteRange(text, quote) {
  const wanted = quote.trim()
  if (!wanted) return null
  const exact = text.indexOf(wanted)
  if (exact >= 0) return [exact, exact + wanted.length]
  return findQuoteRanges(text, wanted)[0] ?? null
}

/** 引文按 matchLiteral 认的写法在一块卷面文字里的每一处（互不重叠），判断「是不是只有一处」用。 */
export function findQuoteRanges(text, quote) {
  const wanted = quote.trim()
  const ranges = []
  if (!wanted) return ranges
  const brackets = glossBrackets(wanted)
  for (let at = 0; at < text.length; at += 1) {
    if (isSpace(text[at])) continue
    const hit = matchLiteral(wanted, brackets, text, at)
    if (!hit) continue
    ranges.push([at, hit.to])
    at = hit.to - 1
  }
  return ranges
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
export function alignIndexText(piece, stored) {
  const { blanks = [] } = piece
  const text = hideMarkers(piece.text)
  const indexText = hideMarkers(stored)
  const steps = [] // { text, page } 原样的文字；{ no } 一个空
  const literal = (from, to, before, after) => {
    let start = from
    let end = to
    if (before) while (start < end && isGapFill(text[start])) start += 1
    if (after) while (end > start && isGapFill(text[end - 1])) end -= 1
    const wanted = text.slice(start, end)
    steps.push({ page: start, text: wanted, brackets: glossBrackets(wanted) })
  }
  let at = text.length - text.trimStart().length
  blanks.forEach((blank, index) => {
    literal(at, blank.start, index > 0, true)
    steps.push({ no: blank.no })
    at = blank.end
    if (blank.hint) {
      // 语法填空的提示词：卷面紧跟题号「60(reveal)」，底座里和空隔一个空格。
      const end = at + blank.hint.length + 2
      steps.push({ page: at, text: text.slice(at, end), brackets: new Map(), spaceAfter: true })
      at = end
    }
  })
  literal(at, Math.max(at, text.trimEnd().length), blanks.length > 0, false)

  const failed = new Set()
  const found = [] // 每段原样的文字：[卷面起点, 逐字的位置]
  const walk = (step, from) => {
    if (step === steps.length) return skip(indexText, from, isSpace) === indexText.length
    const key = step * (indexText.length + 1) + from
    if (failed.has(key)) return false
    const { no, page, text: wanted, brackets, spaceAfter } = steps[step]
    if (no === undefined) {
      const hit = matchLiteral(wanted, brackets, indexText, from)
      if (hit && walk(step + 1, spaceAfter ? skip(indexText, hit.to, isSpace) : hit.to)) {
        found.push([page, hit.pairs])
        return true
      }
    } else for (const end of gapEnds(no, indexText, from)) if (walk(step + 1, end)) return true
    failed.add(key)
    return false
  }
  if (!walk(0, skip(indexText, 0, isSpace))) return null

  const toIndexAt = new Map()
  const toPageAt = new Map()
  for (const [start, pairs] of found) for (const [page, index] of pairs) {
    if (!toPageAt.has(index)) toPageAt.set(index, start + page)
    if (!toIndexAt.has(start + page)) toIndexAt.set(start + page, index)
  }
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

const LETTER = /[\p{L}\p{M}]/u
const letterBefore = (text, at) => at > 0 && LETTER.test(
  at > 1 && /[\uDC00-\uDFFF]/.test(text[at - 1]) ? text.slice(at - 2, at) : text[at - 1])
const letterAfter = (text, at) => at < text.length && LETTER.test(String.fromCodePoint(text.codePointAt(at)))

/** 比词用的写法：不分大小写、弯直撇号，图表占位当空白。 */
const searchable = text => fold(hideMarkers(text))

/** searchable 过的文字里所有这样写的整词 [起, 止)。紧挨着数字也算：卷面的空显示成题号，「65he」里的 he 是一个词。
 * 整卷要找几千个词，不为每个词编一条正则。 */
function wordRanges(text, word) {
  const wanted = fold(word)
  const ranges = []
  for (let at = wanted ? text.indexOf(wanted) : -1; at >= 0;) {
    const end = at + wanted.length
    const whole = !letterBefore(text, at) && !letterAfter(text, end)
    if (whole) ranges.push([at, end])
    at = text.indexOf(wanted, whole ? end : at + 1)
  }
  return ranges
}

/** 在句子里按词形找离 near（code point）最近的一处（整词），给偏移对不上时兜底。返回 UTF-16 句内区间。 */
function findWord(sentence, word, near) {
  const far = ([at]) => Math.abs(codePoints(sentence, at) - near)
  return wordRanges(searchable(sentence), word).reduce((kept, range) => (kept && far(kept) <= far(range) ? kept : range), null)
}

/** 在一段文字里按「句序 + 去掉首尾空白后的句内 code point」取 UTF-16 区间；给了 word 就要对得上。 */
function rangeInText(text, { sentence: number, start, end, word }, split) {
  const sentence = split(text)[number - 1]
  if (!sentence) return null
  const origin = sentence.start + (sentence.text.length - sentence.text.trimStart().length)
  // 生词本里的 U. S. 会被切成两句，尾巴在下一句（BUB-617）：这种写法才往后接着数。
  const inside = sentence.text.trim()
  const trimmed = /\p{L}\.\s\p{L}/u.test(word ?? '') && [...inside].length < end ? text.slice(origin) : inside
  const from = utf16Of(trimmed, start)
  const to = utf16Of(trimmed, end)
  if ([...trimmed].length < end || to <= from) return null
  if (word && fold(trimmed.slice(from, to)) !== fold(word)) return null
  return [origin + from, origin + to]
}

/**
 * 一处（{ paragraphId, sentence, start, end, word? }）在卷面的 stream 区间（UTF-16）；找不到返回 null。
 * coordinates：偏移按底座的写法算（'index'，词条页、单元页跳回来）还是按卷面的写法算（'page'，生词本的标记）；
 * 先按说明的那种找，再试另一种。底座的句序按 indexSentences 数，以前的链接和生词本按 splitSentences 数，两种切法都试。没有空、没有合段的段落两种一样。都对不上（卷子返修过，或前面有中文注释、偏移差一两个字）时在那一句里按词形找最近的一处。
 */
export function locateFocusWord(source, target, coordinates = 'index') {
  for (const stream of source.streams) {
    for (const leaf of stream.leaves) {
      if (leaf.kind !== 'paragraph') continue
      const piece = pieceById(stream.text, leaf, target.paragraphId)
      if (!piece) continue
      const onPage = () => {
        const range = leaf.id === target.paragraphId ? rangeInText(stream.text.slice(leaf.start, leaf.end), target, splitSentences) : null
        return range && [leaf.start + range[0], leaf.start + range[1]]
      }
      const inIndex = () => {
        for (const split of [indexSentences, splitSentences]) for (const wording of indexWordings(piece)) {
          const range = rangeInText(wording, target, split)
          const shown = range && alignIndexText(piece, wording)?.toPage(...range)
          if (shown) return [piece.start + shown[0], piece.start + shown[1]]
        }
        return null
      }
      const nearby = () => {
        for (const split of target.word ? coordinates === 'page' ? [splitSentences] : [indexSentences, splitSentences] : []) {
          const sentence = split(piece.text)[target.sentence - 1]
          const found = sentence && findWord(sentence.text, target.word, target.start)
          if (found) return [piece.start + sentence.start + found[0], piece.start + sentence.start + found[1]]
        }
        return null
      }
      const range = (coordinates === 'page' ? onPage() ?? inIndex() : inIndex() ?? onPage()) ?? nearby()
      return range ? { streamId: stream.streamId, start: range[0], end: range[1] } : null
    }
  }
  return null
}

/**
 * 词汇报告里的一处在卷面的 stream 区间（UTF-16）；找不到返回 null。
 * 块内偏移在浏览器里不好换：空、中文注释、图表占位两边写法不同，底座原文又不在手上。
 * 词是一样的，所以按「这一块里第几个（从 0 起）这样写的词」认，服务端用 wordOrdinal 数好。
 * 一份卷要找几千处：blockWordLocator 只切一次块、同一块同一个词只找一次，成批找都用它；locateBlockWord 找一处。
 */
export function blockWordLocator(source) {
  const blocks = new Map()
  for (const stream of source.streams) for (const leaf of stream.leaves) {
    if (leaf.kind !== 'paragraph') continue
    for (const piece of [wholeLeaf(stream.text, leaf), ...leaf.sourceParts?.length ? leafPieces(stream.text, leaf) : []]) {
      if (!blocks.has(piece.id)) blocks.set(piece.id, { streamId: stream.streamId, piece, text: null, words: new Map() })
    }
  }
  const locate = wordFinder(blocks)
  return ({ paragraphId, word, nth }) => locate(paragraphId, word, nth)
}

/**
 * 听力的题干、选项里的一处（BUB-776）：按题组、题号、选项字母认块；两边的题目编号写法不同（question:listening:6、question:paper-…:6），题号一样。
 * 用法同 blockWordLocator。
 */
export function questionWordLocator(source) {
  const keyOf = (groupId, question, option) => `${groupId} ${question} ${option ?? ''}`
  const blocks = new Map()
  for (const stream of source.streams) for (const leaf of stream.leaves) {
    if (leaf.kind !== 'question-stem' && leaf.kind !== 'option') continue
    const [, question, option] = /(\d+)(?::([A-Z]))?$/u.exec(leaf.id) ?? []
    if (!question || (leaf.kind === 'option') !== Boolean(option)) continue
    blocks.set(keyOf(stream.groupId, Number(question), option), { streamId: stream.streamId, piece: wholeLeaf(stream.text, leaf), text: null, words: new Map() })
  }
  const locate = wordFinder(blocks)
  return ({ groupId, question, option, word, nth }) => locate(keyOf(groupId, question, option), word, nth)
}

/** 一段原样的文字里第 nth 个（从 0 起）这样写的词，UTF-16 [起, 止)；没有是 null。 */
export const nthWordRange = (text, word, nth) => wordRanges(searchable(text), word)[nth] ?? null

// blocks：编号 → { streamId, piece, text: null, words: new Map() }；切词的结果记在里面。
function wordFinder(blocks) {
  return (id, word, nth) => {
    const block = blocks.get(id)
    if (!block) return null
    block.text ??= searchable(block.piece.text)
    if (!block.words.has(word)) block.words.set(word, wordRanges(block.text, word))
    const found = block.words.get(word)[nth]
    return found ? { streamId: block.streamId, start: block.piece.start + found[0], end: block.piece.start + found[1] } : null
  }
}

export const locateBlockWord = (source, target) => blockWordLocator(source)(target)

/** 底座一块原文里，从 UTF-16 位置 at 起的 word 是第几个（从 0 起）；那里不是一个整词返回 null。 */
export function wordOrdinal(text, word, at) {
  const nth = wordRanges(searchable(text), word).findIndex(([start]) => start === at)
  return nth < 0 ? null : nth
}
