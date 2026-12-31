// 阅读小卡（BUB-647）：一张卡钉在卷面哪一段的哪个词组后面。
// 离线脚本（scripts/reading-cards/build.mjs）和整卷页用同一个函数算，所以两边一定一致。
// 对位只认卷面真正显示的文字：叶子来自 shared/paper-selection/sourceProjection.mjs（印刷折行已合段，空写成题号），
// 和点词、词汇标色是同一份。段落指纹对不上（卷子返修过）时，再看词组所在的那句话（sentenceHash，BUB-694）：
// 那句话还在、这一篇里只有一处，卡就跟着走，不用重新上传。
// 那句话也改了，就看词组（BUB-762）：这一篇、同一种位置里只有一处，就放在那里；没有或不止一处就不出这张卡，不去猜。
// 说明在讲原卷印错的卡例外：正文改对以后那句说明就错了，不自动接，等人改。
// 这个文件浏览器也用，不要引 node 模块。
import { normalizeContentText, passageFingerprint } from '../content-fingerprint/fingerprint.mjs'
import { leafPieces } from '../paper-selection/indexText.mjs'

export const READING_CARDS_SCHEMA = 'eqb-reading-cards-v1'
export const READING_CARD_CONCEPTS_SCHEMA = 'eqb-reading-card-concepts-v1'
/** 四类；跨学科的后面跟学科名：「跨学科 · 化学」。 */
export const READING_CARD_KINDS = ['跨学科', '文化背景', '俗语', '百科']
export const READING_CARD_LEAF_KINDS = ['paragraph', 'table-cell', 'option', 'option-bank', 'question-stem']

// 一个字换一个字，长度不变，找到的位置直接能用。
const fold = text => text.replace(/[‘’ʼ]/gu, "'").replace(/[“”]/gu, '"').replace(/[‐‑‒–—]/gu, '-').replace(/\s/gu, ' ')

/** 词组在一段文字里第 nth 次出现（从 0 数），返回 [起, 止)；直弯引号、几种横线不分。没有返回 null。 */
export function findAnchor(text, anchor, nth = 0) {
  const where = fold(text)
  const what = fold(anchor)
  if (!what) return null
  let from = -1
  for (let count = 0; count <= nth; count += 1) {
    from = where.indexOf(what, from + 1)
    if (from < 0) return null
  }
  return [from, from + what.length]
}

// 一句的止点：句末标点（带收尾的引号、括号）后面的空白。写死规则，不用 Intl.Segmenter：离线脚本和各家浏览器必须断得一样。
// 在 Dr. 这类缩写后面也会断，只是比对的那一截短一点，两边照样一致。
const SENTENCE_END = /[.!?][’”'"）)]*\s+/gu

/** 盖住 [start, end) 的那句话（词组跨句就是那几句）：{ start, end }。 */
export function sentenceRange(text, start, end) {
  let from = 0
  for (const found of text.matchAll(SENTENCE_END)) {
    const at = found.index + found[0].length
    if (at <= start) from = at
    else if (at >= end) return { start: from, end: at }
  }
  return { start: from, end: text.length }
}

/**
 * 一句话的指纹：只留字母和数字、不分大小写。返修多半只改引号、破折号和空格，用词没变就算同一句。
 * 没有字母数字时是 null。
 */
export function readingCardSentenceHash(text, start, end) {
  const range = sentenceRange(text, start, end)
  return passageFingerprint(normalizeContentText(text.slice(range.start, range.end)).replace(/[^\p{L}\p{N}]+/gu, ''))
}

/** 一张已经对上位置的卡（locateReadingCards 的 placed）在卷面上那句话的指纹：给没记句子的旧卡补写用。 */
export function sentenceHashAt(source, { streamId, leafId, leafStart, start, card }) {
  const stream = source.streams.find(candidate => candidate.streamId === streamId)
  const leaf = stream.leaves.find(candidate => candidate.id === leafId && candidate.start === leafStart)
  const at = start - leafStart
  return readingCardSentenceHash(stream.text.slice(leaf.start, leaf.end), at, at + card.anchor.length)
}

/** 词组在一段文字里的每一处，标点和空格的写法不论（词组里的连字符也可能被返修成破折号）。 */
function looseAnchors(text, anchor, flags = 'gu') {
  const letters = [...anchor.normalize('NFKC').matchAll(/[\p{L}\p{N}]/gu)].map(([letter]) => letter)
  if (!letters.length) return []
  // 词组末尾自己带的标点（「…farm?」「…(臭氧)」）也算进来，标记才落在它后面。
  const tail = /[^\p{L}\p{N}]*$/u.exec(anchor)[0].length
  return [...text.matchAll(new RegExp(`${letters.join('[^\\p{L}\\p{N}]*')}[^\\p{L}\\p{N}\\s]{0,${tail}}`, flags))].map(found => [found.index, found.index + found[0].length])
}

/** 段落改过的卡：词组和它那句话在同一题组、同一种位置里只有一处时返回 { stream, leaf, range }，否则 null。 */
function followSentence(source, card) {
  if (!card.sentenceHash) return null
  const hits = []
  for (const stream of source.streams) {
    if (stream.groupId !== card.groupId) continue
    for (const leaf of stream.leaves) {
      if (leaf.kind !== card.leafKind) continue
      const text = stream.text.slice(leaf.start, leaf.end)
      for (const range of looseAnchors(text, card.anchor)) {
        if (readingCardSentenceHash(text, ...range) === card.sentenceHash) hits.push({ stream, leaf, range })
      }
    }
  }
  return hits.length === 1 ? hits[0] : null
}

const CUT_WORD = /[\p{L}\p{M}\p{N}]{2}/u
/** 词组作为完整的词在同一题组、同一种位置里只有一处时返回 { stream, leaf, range }，否则 null。大小写不同也算一处，免得挑错。 */
function onlyAnchor(source, card) {
  const hits = []
  for (const stream of source.streams) {
    if (stream.groupId !== card.groupId) continue
    for (const leaf of stream.leaves) {
      if (leaf.kind !== card.leafKind) continue
      const text = stream.text.slice(leaf.start, leaf.end)
      for (const range of looseAnchors(text, card.anchor, 'giu')) {
        if (!range.some(at => CUT_WORD.test(text.slice(Math.max(0, at - 1), at + 1)))) hits.push({ stream, leaf, range })
      }
    }
  }
  return hits.length === 1 ? hits[0] : null
}

/** 说明是不是在讲原卷印错（「文中写的是 1993 年，实际是 1992 年」），或在讲括号里的旧注释（「括号里注的是……」，注释改对后就过时）。只看字，宁可多认：认错了只是多请人看一眼。 */
export function tellsMisprint({ concept, here, questionLine }) {
  return /应是|应为|应当是|应该是|印成|印的是|印错|误印|之误|笔误|实际|写的是|写成|注的是|括号里[注写印]|卷面/u.test([concept, here, questionLine].join('\n'))
}

/** 一个叶子能拿来对指纹的几块文字：整段；印刷折行合成的段再加合之前的各半段（导完卡以后才合段的卷也对得上）。 */
function leafTexts(stream, leaf) {
  const whole = { start: leaf.start, text: stream.text.slice(leaf.start, leaf.end) }
  return leaf.sourceParts?.length > 1 ? [whole, ...leafPieces(stream.text, leaf)] : [whole]
}

/**
 * 每张卡在卷面的位置：{ card, streamId, groupId, kind, leafId, leafStart, start, end }（stream 内 UTF-16）。
 * 段落改过、靠那句话找回来的多一个 bySentence: true；那句话也改过、靠词组接回来的多一个 byAnchor: true。
 * 对不上的卡放进 missing。一段里有几张都行，不设上限。
 * 写新卡、补句子指纹时传 { reattach: false }：不靠词组接，对不上就是对不上。
 */
export function locateReadingCards(source, cards, { reattach = true } = {}) {
  const hashes = new Map()
  const hashOf = text => {
    if (!hashes.has(text)) hashes.set(text, passageFingerprint(text))
    return hashes.get(text)
  }
  const place = (card, stream, leaf, text, textStart, range) => {
    // 词组只写到词中间（hero / heroes）时，标记放到整个词后面，不把词切开；后面紧跟着收尾的双引号就放到引号后面。
    const rest = /^[\p{L}\p{M}]*["”]?/u.exec(text.slice(range[1]))[0].length
    return { card, streamId: stream.streamId, groupId: stream.groupId, kind: leaf.kind, leafId: leaf.id, leafStart: leaf.start,
      start: textStart + range[0], end: textStart + range[1] + rest }
  }
  const byParagraph = card => {
    for (const stream of source.streams) {
      if (stream.groupId !== card.groupId) continue
      for (const leaf of stream.leaves) {
        if (leaf.kind !== card.leafKind) continue
        for (const piece of leafTexts(stream, leaf)) {
          const range = findAnchor(piece.text, card.anchor, card.nth)
          if (range && hashOf(piece.text) === card.textHash) return place(card, stream, leaf, piece.text, piece.start, range)
        }
      }
    }
    return null
  }
  const bySentence = card => {
    const hit = followSentence(source, card)
    return hit && { ...place(card, hit.stream, hit.leaf, hit.stream.text.slice(hit.leaf.start, hit.leaf.end), hit.leaf.start, hit.range), bySentence: true }
  }
  const byAnchor = card => {
    const hit = tellsMisprint(card) ? null : onlyAnchor(source, card)
    return hit && { ...place(card, hit.stream, hit.leaf, hit.stream.text.slice(hit.leaf.start, hit.leaf.end), hit.leaf.start, hit.range), byAnchor: true }
  }
  const found = cards.map(card => byParagraph(card) ?? bySentence(card) ?? (reattach ? byAnchor(card) : null))
  // 原来两处各有一张、现在只剩一处：说不清该留哪张，靠词组接的都不接，不叠在一起。
  const spotOf = hit => `${hit.streamId} ${hit.end}`
  const spots = found.filter(Boolean).map(spotOf)
  const hits = found.map(hit => (hit?.byAnchor && spots.filter(spot => spot === spotOf(hit)).length > 1 ? null : hit))
  return { placed: hits.filter(Boolean), missing: cards.filter((_, index) => !hits[index]) }
}

/**
 * 标题里归「标题字体」管的字：汉字、中文标点、全角字，这些只有思源宋体有，服务器切字和页面认字用同一条。
 * 别的（₂、⁴、→、弯引号）照卷面的规则走，上下标由 Termes 的那一片画。
 */
export function titleFontChars(titles) {
  return [...new Set(titles.join('').match(/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{3FFFF}]/gu) ?? [])].sort()
}
