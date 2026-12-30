// 卷面点词、划选查词读词典底座（otter.sqlite）的出现行（规划线程 12-19 定）。
// 主线程这边只做两件事：把选区换成（题组, 块定位, 块哈希, 块内 code point 区间），送给 insights worker 的 otterAt；
// 再把 worker 回来的行对回选区，转成保留词条和义项（entry-redirects 在主线程的词典里）。查库只在 worker 里。
// 带空的块、带中文注释的块卷面写法和底座不同，哪种题都有：每块的卷面文字和空的区间一起送去，哈希对不上时由 worker
// 对着底座原文换算（indexText.mjs）。
import { codePointOffset, hashPhraseBlock } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import { nounPossessiveTail } from '../../shared/paper-dictionary/nounPossessive.mjs'
import { leafPieces, wholeLeaf } from '../../shared/paper-selection/indexText.mjs'
import { isClozeOption } from '../../shared/paper-selection/clozeOption.mjs'
import { leafLocator } from './otter.mjs'

// 一次选区最多查这么多块（跨段划选也就两三块）。
export const AT_MAX_SPANS = 8

// 卷面、录音稿里点词等 worker 最多这么久（目标热 < 20 ms、冷 < 200 ms）；过了就先回「这一处没查完」（placePending），
// 前端不给意思，隔一会儿自动再查一次（BUB-765）。再查的那次带 x-eqb-retry: place，等久一点。
export const PLACE_WAIT_MS = 300
export const PLACE_RETRY_WAIT_MS = 1500
export const isPlaceRetry = request => request?.headers?.['x-eqb-retry'] === 'place'
/** 再查那次的结果，上线后数补查成功率用。 */
export const logPlaceRetry = (from, detail) => console.info(`[paper-dictionary] place retry ${JSON.stringify({ from, ...detail })}`)

function leafSource(stream, leaf) {
  return {
    groupId: stream.groupId,
    ...(leaf.kind === 'paragraph' ? { paragraphId: leaf.id } : {}),
    ...(leaf.kind === 'option' || leaf.kind === 'question-stem' ? { questionId: leafLocator(leaf).split('#')[0] } : {}),
  }
}

// slices: resolveSelection 的结果（{ stream, segment }）。一段一条：块内 code point 区间 [from, to)。
// 印刷折行、跨页合成的段另带 parts（选到的各截，形状一样）：底座里这份卷还没按整段重建时，worker 退回按截查（BUB-603）。
export function selectionSpans(slices) {
  const spans = []
  for (const { stream, segment } of slices) {
    const spanOf = (leaf, piece, locator) => {
      const { text } = piece
      return {
        stream, leaf, text,
        groupId: stream.groupId,
        locator,
        page: { text, blanks: piece.blanks },
        blockHash: hashPhraseBlock(text),
        from: codePointOffset(text, Math.max(0, segment.start - piece.start)),
        to: codePointOffset(text, Math.min(piece.end, segment.end) - piece.start),
        whole: segment.start >= piece.start && segment.end <= piece.end,
      }
    }
    for (const leaf of stream.leaves) {
      if (leaf.end <= segment.start || leaf.start >= segment.end) continue
      const span = spanOf(leaf, wholeLeaf(stream.text, leaf), leafLocator(leaf))
      if (leaf.sourceParts?.length) {
        span.parts = leafPieces(stream.text, leaf).filter(piece => piece.end > segment.start && piece.start < segment.end)
          .slice(0, AT_MAX_SPANS).map(piece => spanOf(leaf, piece, piece.id))
      }
      spans.push(span)
    }
  }
  return spans.slice(0, AT_MAX_SPANS)
}

export const spanArgs = spans => spans.map(({ groupId, locator, blockHash, from, to, page, parts }) =>
  ({ groupId, locator, blockHash, from, to, page, ...(parts?.length ? { parts: spanArgs(parts) } : {}) }))

// 按截查到的（via: 'parts'），把那一条换成各截各一条，后面就和一块一条时一样对。
function flatSpans(spans, answers) {
  const pairs = spans.flatMap((span, at) => answers?.[at]?.via === 'parts'
    ? span.parts.map((part, index) => [part, answers[at].parts[index]]) : [[span, answers?.[at]]])
  return { spans: pairs.map(([span]) => span), answers: pairs.map(([, answer]) => answer) }
}

// 行的偏移是句内的（句首去掉空白后起算），加上 sentenceStart 换成块内。
const leafRange = row => [row.sentenceStart + row.start, row.sentenceStart + row.end]
const leafParts = row => (row.parts?.length ? row.parts : [[row.start, row.end]])
  .map(([from, to]) => [row.sentenceStart + from, row.sentenceStart + to])

/**
 * 把 worker 回来的行对回选区。
 * otter：主线程词典（entryById 走 entry-redirects，并进来的旧词条给保留词条；judgedSense 把旧义项解析到现在的词条和义项）。
 * word：单词选区（completeWord 的结果）或 null（划选短语）。
 * 返回 { match, hits }：match 是单词这一处的词条和本文义（未判义时 senseId 为 null）；hits 是覆盖选区的短语，
 * 和 git 读法同一形状（{ entry, sense, exact, source, glossZh? }）。未判义的短语给第一个义项、列前两个义项的中文，不标本文义。
 */
export function matchSideRows({ spans: asked, answers: answered, word, otter }) {
  const { spans, answers } = flatSpans(asked, answered)
  const hits = []
  let match = null
  let name = null
  let wordRows = 0
  // 点 author's 选中的是整个词，出现行只盖 author：结尾按去尾后的词对。
  const tail = word ? nounPossessiveTail(word.surface) : 0
  spans.forEach((span, at) => {
    const answer = answers?.[at]
    if (answer?.state !== 'ok') return
    const source = leafSource(span.stream, span.leaf)
    // 带空的块：worker 把选区换成了底座那一块里的区间。
    const [from, to] = answer.at ?? [span.from, span.to]
    // 这一处标了专名（BUB-564）：只看位置，不管挂了哪个词条、有没有出现行。
    const named = word && answer.names?.find(item => item.from === from && (item.to === to || item.to === to - tail))
    if (named) name = { kind: named.kind, ...(named.text ? { text: named.text } : {}) }
    for (const row of answer.rows) {
      const { entry, sense } = row.senseId ? otter.judgedSense(row.entryId, row.senseId, word?.surface ?? null) : { entry: otter.entryById(row.entryId), sense: null }
      if (!entry) continue
      const [rowFrom, rowTo] = leafRange(row)
      if (entry.kind === 'phrase') {
        const hit = word
          ? leafParts(row).some(([partFrom, partTo]) => partFrom <= from && to <= partTo)
          : from <= rowFrom && rowTo <= to
        if (!hit || !entry.senses.length) continue
        const exact = !word && spans.length === 1 && span.whole && from === rowFrom && to === rowTo
        const place = JSON.stringify([source, span.locator, rowFrom, rowTo])
        const option = isClozeOption(span.stream)
        hits.push(sense
          ? { entry, sense, exact, source, judged: true, place, option }
          : { entry, sense: entry.senses[0], exact, source, judged: false, place, option,
            glossZh: entry.senses.slice(0, 2).map(item => item.glossZh).join('；') })
        continue
      }
      if (!word || rowFrom !== from || (rowTo !== to && rowTo !== to - tail)) continue
      wordRows += 1
      // 同一处挂了两个不同词条（歧义还没定）：和 git 读法一样不猜，退到按词形查词条。
      if (match && match.entry.entryId !== entry.entryId) { match = false; continue }
      if (match === false) continue
      match = { entry, senseId: sense?.senseId ?? match?.senseId ?? null }
    }
  })
  // 同一个短语在同一处有多行（多个候选组）时只留一条：判过义的优先。不同段、不同位置各留一条。
  const unique = new Map()
  for (const hit of hits) {
    const key = JSON.stringify([hit.entry.entryId, hit.place])
    const kept = unique.get(key)
    if (!kept || (!kept.judged && hit.judged)) unique.set(key, hit)
  }
  return { match: match || null, hits: [...unique.values()], wordRows, name }
}
