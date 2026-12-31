import { createHash } from 'node:crypto'
import { splitSentences } from '../paper-selection/segmentation.mjs'
import { leafPieces, wholeLeaf } from '../paper-selection/indexText.mjs'
import { classifyCompleteEnglishWord } from '../paper-dictionary/wordToken.mjs'
import { codePointOffset, hashPhraseBlock, indexPhraseOccurrence } from '../paper-dictionary/phraseOccurrence.mjs'

// Notebook anchors use the otter occurrence index's blocks (docs/cuts/otter-index/contract.md §3) with their own sentence
// numbers: the index joins some sentences (indexSentences), so the two are compared by position in the block only:
// one block = one screen leaf (paragraph, stem, option, bank item); sentence = splitSentences(block) index from 1;
// start/end = code points from the sentence's first non-space character; blockHash = hashPhraseBlock(block).

const BLOCK_KINDS = new Map([
  ['paragraph', 'paragraph'],
  ['question-stem', 'stem'],
  ['option', 'option'],
  ['option-bank', 'bank'],
  ['table-cell', 'table-cell'],
  ['figure-caption', 'figure-caption'],
  ['instruction', 'instruction'],
])

export const sentenceDigest = text => createHash('sha256').update(String(text), 'utf8').digest('hex')

function fail(code, message, status = 400) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

// Leaves of a stream; a stream without leaves (old fixtures, single-block streams) is one block.
function leavesOf(stream) {
  if (Array.isArray(stream.leaves) && stream.leaves.length) return stream.leaves
  return [{ kind: stream.role === 'question-stem' ? 'question-stem' : stream.role === 'option' ? 'option' : 'paragraph',
    id: stream.streamId, start: 0, end: stream.text.length, whole: true }]
}

function blockFields(stream, leaf) {
  const blockKind = BLOCK_KINDS.get(leaf.kind) ?? 'paragraph'
  const id = String(leaf.id)
  const fields = { groupId: stream.groupId, blockKind, blockId: id }
  if (blockKind === 'paragraph') fields.paragraphId = id
  if (blockKind === 'stem') fields.questionId = id
  if (blockKind === 'option') {
    const at = id.lastIndexOf(':')
    fields.questionId = at > 0 ? id.slice(0, at) : id
    fields.optionLabel = at > 0 ? id.slice(at + 1) : null
  }
  if (blockKind === 'bank') fields.optionLabel = id
  return fields
}

export const blockKeyOf = (groupId, blockId) => JSON.stringify([groupId, blockId])

// Trimmed sentences of a block with their code point origin (the otter matcher's sentence origin).
export function blockSentences(text) {
  return splitSentences(text).map((sentence, index) => {
    const lead = sentence.text.length - sentence.text.trimStart().length
    const origin = sentence.start + lead
    return {
      number: index + 1,
      text: sentence.text.trim(),
      utf16Start: origin,
      utf16End: sentence.start + sentence.text.trimEnd().length,
      sentenceStart: codePointOffset(text, origin),
    }
  })
}

// The splitter cuts "in the U. S. and" after "U."; an abbreviation sits in the run of sentences it touches, numbered
// by the first one (the index's numbering stays as it is). Runs start at `first` and grow one sentence at a time.
function* sentenceRuns(text, sentences, first) {
  for (let last = first; last < Math.min(sentences.length, first + 4); last += 1) {
    yield last === first ? sentences[first]
      : { ...sentences[first], text: text.slice(sentences[first].utf16Start, sentences[last].utf16End), utf16End: sentences[last].utf16End }
  }
}
function runCovering(text, sentences, first, from, to) {
  if (first < 0 || !classifyCompleteEnglishWord(text, from, to)?.abbreviation) return null
  for (const run of sentenceRuns(text, sentences, first)) if (run.utf16End >= to) return run
  return null
}

// Every block on the current screen source, keyed by group + block id.
export function indexSourceBlocks(source) {
  const blocks = new Map()
  for (const [streamOrder, stream] of (source?.streams ?? []).entries()) {
    if (!stream?.groupId || typeof stream.text !== 'string') continue
    for (const leaf of leavesOf(stream)) {
      const fields = blockFields(stream, leaf)
      const text = stream.text.slice(leaf.start, leaf.end)
      const key = blockKeyOf(fields.groupId, fields.blockId)
      if (!blocks.has(key)) blocks.set(key, { ...fields, stream, leaf, text, streamOrder, role: stream.role })
    }
  }
  return blocks
}

const utf16At = (text, codePoints) => {
  let offset = 0
  let seen = 0
  for (const char of text) {
    if (seen === codePoints) return offset
    offset += char.length
    seen += 1
  }
  return seen === codePoints ? offset : -1
}

// A selection in a stream (UTF-16) → anchor. The selection must stay in one block and one sentence.
export function anchorFromSelection(stream, start, end) {
  const leaf = leavesOf(stream).find(item => item.start <= start && item.end >= end)
  if (!leaf) throw fail('NOTEBOOK_CROSSES_SENTENCE', '一次只能加入一个句子里的单词')
  const text = stream.text.slice(leaf.start, leaf.end)
  const from = start - leaf.start
  const to = end - leaf.start
  const sentences = blockSentences(text)
  const sentence = sentences.find(item => item.utf16Start <= from && item.utf16End >= to)
    ?? runCovering(text, sentences, sentences.findLastIndex(item => item.utf16Start <= from), from, to)
  if (!sentence) throw fail('NOTEBOOK_CROSSES_SENTENCE', '一次只能加入一个句子里的单词')
  const span = indexPhraseOccurrence(text, { start: sentence.utf16Start, text: sentence.text }, [from, to])
  return {
    anchor: {
      source: 'paper',
      ...blockFields(stream, leaf),
      sentence: sentence.number,
      sentenceStart: span.sentenceStart,
      start: span.start,
      end: span.end,
      parts: null,
      blockHash: hashPhraseBlock(text),
    },
    sentenceText: sentence.text,
    surface: span.surface,
  }
}

// Where a paper anchor may sit in the index: [{ piece, from, to }], the anchor's code point range in the whole leaf,
// then in the print fragment that holds it (a joined paragraph in a paper not indexed since BUB-603).
export function pagePlaces(stream, anchor) {
  const leaf = leavesOf(stream).find(item => String(blockFields(stream, item).blockId) === String(anchor.blockId))
  if (!leaf) return []
  const text = stream.text.slice(leaf.start, leaf.end)
  const from = leaf.start + utf16At(text, anchor.sentenceStart + anchor.start)
  const to = leaf.start + utf16At(text, anchor.sentenceStart + anchor.end)
  const fragment = leaf.sourceParts?.length ? leafPieces(stream.text, leaf).find(item => item.start <= from && to <= item.end) : null
  return [wholeLeaf(stream.text, leaf), ...fragment ? [fragment] : []].map(piece =>
    ({ piece, from: codePointOffset(piece.text, from - piece.start), to: codePointOffset(piece.text, to - piece.start) }))
}

// Sentence-relative code points → UTF-16 offsets inside the sentence text.
export function sentenceRange(sentenceText, start, end) {
  const from = utf16At(sentenceText, start)
  const to = utf16At(sentenceText, end)
  return from < 0 || to < 0 || to <= from ? null : { start: from, end: to }
}

// Check a client anchor against the current block and return the canonical anchor.
// parts (phrases) are sentence-relative code point ranges inside [start, end].
export function verifyAnchor(block, anchor) {
  const sentences = blockSentences(block.text)
  let sentence = sentences[anchor.sentence - 1]
  if (!sentence) throw fail('NOTEBOOK_ANCHOR_INVALID', '这一处在卷面上找不到，请刷新后再加入', 409)
  if (anchor.blockHash && anchor.blockHash !== hashPhraseBlock(block.text)) {
    throw fail('NOTEBOOK_SOURCE_MISMATCH', '卷子已经更新，请刷新后再加入', 409)
  }
  const rest = sentenceRange(block.text.slice(sentence.utf16Start), anchor.start, anchor.end)
  if (rest && sentence.utf16Start + rest.end > sentence.utf16End) {
    sentence = runCovering(block.text, sentences, anchor.sentence - 1, sentence.utf16Start + rest.start, sentence.utf16Start + rest.end) ?? sentence
  }
  const range = sentenceRange(sentence.text, anchor.start, anchor.end)
  if (!range) throw fail('NOTEBOOK_ANCHOR_INVALID', '这一处在卷面上找不到，请刷新后再加入', 409)
  const parts = Array.isArray(anchor.parts) && anchor.parts.length ? anchor.parts : null
  if (parts) {
    let previous = anchor.start
    for (const part of parts) {
      if (!Array.isArray(part) || part.length !== 2 || !Number.isInteger(part[0]) || !Number.isInteger(part[1])
        || part[0] < previous || part[1] <= part[0] || part[1] > anchor.end) {
        throw fail('NOTEBOOK_ANCHOR_INVALID', '短语的位置不对', 400)
      }
      previous = part[1]
    }
    if (parts[0][0] !== anchor.start || parts.at(-1)[1] !== anchor.end) throw fail('NOTEBOOK_ANCHOR_INVALID', '短语的位置不对', 400)
  }
  const surface = parts
    ? parts.map(([s, e]) => { const r = sentenceRange(sentence.text, s, e); return sentence.text.slice(r.start, r.end) }).join(' ')
    : sentence.text.slice(range.start, range.end)
  return {
    anchor: {
      source: 'paper',
      groupId: block.groupId,
      blockKind: block.blockKind,
      blockId: block.blockId,
      ...(block.paragraphId ? { paragraphId: block.paragraphId } : {}),
      ...(block.questionId ? { questionId: block.questionId } : {}),
      ...(block.optionLabel ? { optionLabel: block.optionLabel } : {}),
      sentence: sentence.number,
      sentenceStart: sentence.sentenceStart,
      start: anchor.start,
      end: anchor.end,
      parts,
      blockHash: hashPhraseBlock(block.text),
    },
    sentenceText: sentence.text,
    surface,
    streamRange: {
      streamId: block.stream.streamId,
      start: block.leaf.start + sentence.utf16Start + range.start,
      end: block.leaf.start + sentence.utf16Start + range.end,
    },
  }
}

// Read-time re-alignment (plan §数据存储): same blockHash → exact; else the same sentence text in the
// same block → moved; else paragraph level; no block → missing.
export function realign(blocks, stored) {
  if (stored.source !== 'paper' || !stored.blockId) return { alignment: stored.source === 'listening' ? 'stored' : 'missing', anchor: stored }
  const block = blocks.get(blockKeyOf(stored.groupId, stored.blockId))
  if (!block) return { alignment: 'missing', anchor: stored }
  const hash = hashPhraseBlock(block.text)
  const sentences = blockSentences(block.text)
  const placed = (sentence, alignment) => {
    const range = sentenceRange(sentence.text, stored.start, stored.end)
    if (!range) return null
    return {
      alignment,
      anchor: { ...stored, sentence: sentence.number, sentenceStart: sentence.sentenceStart, blockHash: hash },
      streamRange: {
        streamId: block.stream.streamId,
        start: block.leaf.start + sentence.utf16Start + range.start,
        end: block.leaf.start + sentence.utf16Start + range.end,
      },
      sentenceRange: { streamId: block.stream.streamId, start: block.leaf.start + sentence.utf16Start, end: block.leaf.start + sentence.utf16Start + sentence.text.length },
    }
  }
  if (hash === stored.blockHash && sentences[stored.sentence - 1]?.text === stored.sentenceText) {
    const exact = placed(sentences[stored.sentence - 1], 'exact')
    if (exact) return exact
  }
  const single = sentences.filter(sentence => sentence.text === stored.sentenceText)
  const same = single.length || !block.text.includes(stored.sentenceText) ? single
    : sentences.flatMap((_, first) => [...sentenceRuns(block.text, sentences, first)].filter(run => run.text === stored.sentenceText))
  if (same.length) {
    const nearest = same.reduce((best, item) => Math.abs(item.number - stored.sentence) < Math.abs(best.number - stored.sentence) ? item : best)
    const moved = placed(nearest, nearest.number === stored.sentence && hash === stored.blockHash ? 'exact' : 'moved')
    if (moved) return moved
  }
  return { alignment: 'paragraph', anchor: { ...stored, sentence: null, blockHash: hash } }
}

// Old notebook rows kept only a stream id and UTF-16 offsets. If their revision is still current the
// offsets are exact; otherwise find the saved sentence in the same group and the word inside it.
export function anchorFromLegacy(source, row) {
  const stream = source.streams.find(item => item.streamId === row.legacy_stream_id)
  if (stream && source.sourceRevision === row.source_revision
    && stream.text.slice(row.legacy_start, row.legacy_end) === row.surface) {
    try { return anchorFromSelection(stream, row.legacy_start, row.legacy_end) } catch { /* fall through */ }
  }
  // v1 cut sentences over the whole stream (Intl.Segmenter), so its sentence text can carry outer spaces.
  const saved = String(row.sentence_text ?? '')
  const wanted = saved.trim()
  const lead = saved.length - saved.trimStart().length
  for (const block of indexSourceBlocks(source).values()) {
    if (block.groupId !== row.group_id) continue
    const sentence = blockSentences(block.text).find(item => item.text === wanted)
    if (!sentence) continue
    const at = sentence.text.indexOf(row.surface, Math.max(0, (Number(row.legacy_selection_start) || 0) - lead))
    const index = at >= 0 ? at : sentence.text.indexOf(row.surface)
    if (index < 0) continue
    const absolute = block.leaf.start + sentence.utf16Start + index
    try { return anchorFromSelection(block.stream, absolute, absolute + row.surface.length) } catch { /* next */ }
  }
  return null
}
