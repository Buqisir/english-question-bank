// 阅读小卡（BUB-647）：一张卡钉在卷面哪一段的哪个词组后面。
// 离线脚本（scripts/reading-cards/build.mjs）和整卷页用同一个函数算，所以两边一定一致。
// 对位只认卷面真正显示的文字：叶子来自 shared/paper-selection/sourceProjection.mjs（印刷折行已合段，空写成题号），
// 和点词、词汇标色是同一份。段落指纹对不上（卷子返修过）就不出这张卡，不去猜。
// 这个文件浏览器也用，不要引 node 模块。
import { passageFingerprint } from '../content-fingerprint/fingerprint.mjs'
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

/** 一个叶子能拿来对指纹的几块文字：整段；印刷折行合成的段再加合之前的各半段（导完卡以后才合段的卷也对得上）。 */
function leafTexts(stream, leaf) {
  const whole = { start: leaf.start, text: stream.text.slice(leaf.start, leaf.end) }
  return leaf.sourceParts?.length > 1 ? [whole, ...leafPieces(stream.text, leaf)] : [whole]
}

/**
 * 每张卡在卷面的位置：{ card, streamId, groupId, kind, leafId, leafStart, start, end }（stream 内 UTF-16）。
 * 对不上的卡放进 missing。一段里有几张都行，不设上限。
 */
export function locateReadingCards(source, cards) {
  const placed = []
  const missing = []
  const hashes = new Map()
  const hashOf = text => {
    if (!hashes.has(text)) hashes.set(text, passageFingerprint(text))
    return hashes.get(text)
  }
  for (const card of cards) {
    let hit = null
    for (const stream of source.streams) {
      if (stream.groupId !== card.groupId) continue
      for (const leaf of stream.leaves) {
        if (leaf.kind !== card.leafKind) continue
        for (const piece of leafTexts(stream, leaf)) {
          const range = findAnchor(piece.text, card.anchor, card.nth)
          if (!range || hashOf(piece.text) !== card.textHash) continue
          // 词组只写到词中间（hero / heroes）时，标记放到整个词后面，不把词切开；后面紧跟着收尾的双引号就放到引号后面。
          const rest = /^[\p{L}\p{M}]*["”]?/u.exec(piece.text.slice(range[1]))[0].length
          hit = { card, streamId: stream.streamId, groupId: stream.groupId, kind: leaf.kind, leafId: leaf.id, leafStart: leaf.start,
            start: piece.start + range[0], end: piece.start + range[1] + rest }
          break
        }
        if (hit) break
      }
      if (hit) break
    }
    if (hit) placed.push(hit)
    else missing.push(card)
  }
  return { placed, missing }
}
