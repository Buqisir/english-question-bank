// 卷面点词、划选查词读词典底座（otter.sqlite）的出现行（规划线程 12-19 定）。
// 主线程这边只做两件事：把选区换成（题组, 块定位, 块哈希, 块内 code point 区间），送给 insights worker 的 otterAt；
// 再把 worker 回来的行对回选区，转成保留词条和义项（entry-redirects 在主线程的词典里）。查库只在 worker 里。
import { codePointOffset, hashPhraseBlock } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import { nounPossessiveBase } from '../../shared/paper-dictionary/nounPossessive.mjs'
import { leafLocator } from './otter.mjs'

// 一次选区最多查这么多块（跨段划选也就两三块）。
export const AT_MAX_SPANS = 8

function leafSource(stream, leaf) {
  return {
    groupId: stream.groupId,
    ...(leaf.kind === 'paragraph' ? { paragraphId: leaf.id } : {}),
    ...(leaf.kind === 'option' || leaf.kind === 'question-stem' ? { questionId: leafLocator(leaf).split('#')[0] } : {}),
  }
}

// 印刷折行合成的段落（paragraph-join）：卷面一段，底座仍按导题时的原块分开存。
// 叶子带 sourceParts（叶内 UTF-16 区间 + 原块 id）时按原块切，块定位用原块 id，偏移相对原块。
function leafPieces(stream, leaf) {
  const parts = leaf.sourceParts?.length ? leaf.sourceParts : null
  if (!parts) return [{ start: leaf.start, end: leaf.end, locator: leafLocator(leaf) }]
  return parts.map(part => ({ start: leaf.start + part.start, end: leaf.start + part.end, locator: part.id }))
}

// slices: resolveSelection 的结果（{ stream, segment }）。一块一条：块内 code point 区间 [from, to)。
export function selectionSpans(slices) {
  const spans = []
  for (const { stream, segment } of slices) {
    for (const leaf of stream.leaves) {
      if (leaf.end <= segment.start || leaf.start >= segment.end) continue
      for (const piece of leafPieces(stream, leaf)) {
        if (piece.end <= segment.start || piece.start >= segment.end) continue
        const text = stream.text.slice(piece.start, piece.end)
        spans.push({
          stream, leaf, text,
          groupId: stream.groupId,
          locator: piece.locator,
          blockHash: hashPhraseBlock(text),
          from: codePointOffset(text, Math.max(0, segment.start - piece.start)),
          to: codePointOffset(text, Math.min(piece.end, segment.end) - piece.start),
          whole: segment.start >= piece.start && segment.end <= piece.end,
        })
      }
    }
  }
  return spans.slice(0, AT_MAX_SPANS)
}

export const spanArgs = spans => spans.map(({ groupId, locator, blockHash, from, to }) => ({ groupId, locator, blockHash, from, to }))

// 行的偏移是句内的（句首去掉空白后起算），加上 sentenceStart 换成块内。
const leafRange = row => [row.sentenceStart + row.start, row.sentenceStart + row.end]
const leafParts = row => (row.parts?.length ? row.parts : [[row.start, row.end]])
  .map(([from, to]) => [row.sentenceStart + from, row.sentenceStart + to])

/**
 * 把 worker 回来的行对回选区。
 * otter：主线程词典（entryById 走 entry-redirects，并进来的旧词条给保留词条）；senseOf：义项 rehome（redirectTables.sense）。
 * word：单词选区（completeWord 的结果）或 null（划选短语）。
 * 返回 { match, hits }：match 是单词这一处的词条和本文义（未判义时 senseId 为 null）；hits 是覆盖选区的短语，
 * 和 git 读法同一形状（{ entry, sense, exact, source, glossZh? }）。未判义的短语给第一个义项、列前两个义项的中文，不标本文义。
 */
export function matchSideRows({ spans, answers, word, otter, senseOf }) {
  const hits = []
  let match = null
  let wordRows = 0
  // 点 author's 选中的是整个词，出现行只盖 author：结尾按去尾后的词对。
  const possessiveBase = word ? nounPossessiveBase(word.surface) : null
  const tail = possessiveBase === null ? 0 : [...word.surface].length - [...possessiveBase].length
  spans.forEach((span, at) => {
    const answer = answers?.[at]
    if (answer?.state !== 'ok') return
    const source = leafSource(span.stream, span.leaf)
    for (const row of answer.rows) {
      const entry = otter.entryById(row.entryId)
      if (!entry) continue
      const [rowFrom, rowTo] = leafRange(row)
      const keptSense = row.senseId ? senseOf(row.senseId) : null
      const sense = keptSense ? entry.senses.find(item => item.senseId === keptSense) ?? null : null
      if (entry.kind === 'phrase') {
        const hit = word
          ? leafParts(row).some(([from, to]) => from <= span.from && span.to <= to)
          : span.from <= rowFrom && rowTo <= span.to
        if (!hit || !entry.senses.length) continue
        const exact = !word && spans.length === 1 && span.whole && span.from === rowFrom && span.to === rowTo
        const place = JSON.stringify([source, span.locator, rowFrom, rowTo])
        hits.push(sense
          ? { entry, sense, exact, source, judged: true, place }
          : { entry, sense: entry.senses[0], exact, source, judged: false, place,
            glossZh: entry.senses.slice(0, 2).map(item => item.glossZh).join('；') })
        continue
      }
      if (!word || rowFrom !== span.from || (rowTo !== span.to && rowTo !== span.to - tail)) continue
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
  return { match: match || null, hits: [...unique.values()], wordRows }
}
