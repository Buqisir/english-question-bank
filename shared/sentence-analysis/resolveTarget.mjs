import { splitSentences } from '../paper-selection/segmentation.mjs'

const TITLE_END = /(?:^|[^\p{L}])(?:Mr|Mrs|Ms|Dr|Prof|St|Mt)\.\s*$/u
// An initial (A. Lee, John F. Kennedy) opens or sits inside a name; after a lowercase word
// ("plan B.") the same letter more likely ends the sentence, unless another initial follows (J. K.).
const INITIAL_END = /(?:^\s*|(?:^|[^\p{L}])(?:\p{Lu}\p{L}*|\p{Lu}\.)\s+)\p{Lu}\.\s*$/u
const QUOTE_LOOKAHEAD = 4
// A quote that carries whole sentences is read one sentence at a time; short runs
// ("I came. I saw. I conquered," he said) stay together.
const QUOTED_SENTENCE_WORDS = 8
// A bullet or list number opening a passage paragraph is layout, not sentence content.
// Single-letter enumerators are left alone so initials (J. K. Rowling) survive.
const LIST_MARKER = /^(?:[●•▪◦‣⁃∙]|[(（]?\d{1,2}[)）.]|[①-⑳])\s+/u

function quoteOpen(text) {
  const opens = (text.match(/“/g) || []).length
  const closes = (text.match(/”/g) || []).length
  const straight = (text.match(/"/g) || []).length
  return opens > closes || straight % 2 === 1
}

const wordCount = (text) => (text.match(/[\p{L}\p{N}][\p{L}\p{N}’'-]*/gu) || []).length

function firstQuote(text) {
  const curly = text.indexOf('“')
  return curly >= 0 ? curly : text.indexOf('"')
}

// Whether the sentences inside a quote can stand apart from the words around it: the quote
// ends in its own punctuation, and a lead-in ("She said, “…”") has nothing after the quote.
function quoteStandsAlone(text) {
  const open = firstQuote(text)
  const close = Math.max(text.lastIndexOf('”'), text.lastIndexOf('"'))
  if (open < 0 || close <= open || !/[.,!?…]\s*$/u.test(text.slice(open + 1, close))) return false
  return !text.slice(0, open).trim() || !text.slice(close + 1).trim()
}

// Drops a quote mark at either edge whose partner went to a neighbouring sentence.
function trimLoneQuotes(piece) {
  let { start, end, text } = piece
  const opening = text.match(/^\s*(?:“|")\s*/u)?.[0]
  if (opening && quoteOpen(text)) {
    start += opening.length
    text = text.slice(opening.length)
  }
  const closing = text.match(/\s*(?:”|")\s*$/u)?.[0]
  const unmatched = (text.match(/”/g) || []).length > (text.match(/“/g) || []).length || (text.match(/"/g) || []).length % 2 === 1
  if (closing && unmatched) {
    end -= closing.length
    text = text.slice(0, text.length - closing.length)
  }
  return { start, end, text }
}

// A bracket opened inside the sentence keeps it open ("if one (or a few!) doesn’t make it").
function bracketOpen(text) {
  const from = text.search(/[\p{L}\p{N}][^(（]*[(（]/u)
  if (from < 0) return false
  const rest = text.slice(from)
  return (rest.match(/[(（]/gu) || []).length > (rest.match(/[)）]/gu) || []).length
}

// Intl.Segmenter also breaks after titles (Mrs. Calloway) and inside quotes
// ("Out of order. Sorry."); the shared splitter stays as-is for its other
// consumers, and sentence analysis re-joins those pieces here. Full sentences inside
// one quote are then given back one by one.
export function analysisSentences(text) {
  const raw = splitSentences(text)
  const slice = (from, to) => text.slice(raw[from].start, raw[to].end)
  const joinable = (from, to) => !slice(from, to).trim().includes('\n')
  const sentences = []
  let first = 0
  while (first < raw.length) {
    let last = first
    const quoted = []
    while (last + 1 < raw.length) {
      const piece = slice(first, last)
      const next = text.slice(raw[last + 1].start, raw[last + 1].end)
      const initial = (INITIAL_END.test(piece) && /^\s*\p{Lu}/u.test(next)) || (/(?:^|[^\p{L}])\p{Lu}\.\s*$/u.test(piece) && /^\s*\p{Lu}\.\s/u.test(next))
      if ((TITLE_END.test(piece) || initial) && joinable(first, last + 1)) {
        last += 1
        continue
      }
      const bracketed = (bracketOpen(piece) && /^[^(（]{0,60}[)）]/u.test(next)) || (/[(（][^()（）]*[!?][)）]\s*$/u.test(piece) && /^\s*\p{Ll}/u.test(next))
      if (bracketed && joinable(first, last + 1)) {
        last += 1
        continue
      }
      if (!quoteOpen(piece)) break
      let close = last + 1
      while (close < raw.length && close - last <= QUOTE_LOOKAHEAD && quoteOpen(slice(first, close))) close += 1
      if (close >= raw.length || close - last > QUOTE_LOOKAHEAD || !joinable(first, close)) break
      if (quoteStandsAlone(slice(last, close).trim())) for (let at = last; at < close; at += 1) quoted.push(at)
      last = close
    }
    const cuts = quoted.filter((at, index) => (
      wordCount(slice((quoted[index - 1] ?? first - 1) + 1, at)) >= QUOTED_SENTENCE_WORDS
      || wordCount(slice(at + 1, quoted[index + 1] ?? last)) >= QUOTED_SENTENCE_WORDS
    ))
    let from = first
    for (const at of [...cuts, last]) {
      const piece = { start: raw[from].start, end: raw[at].end, text: slice(from, at) }
      sentences.push(cuts.length ? trimLoneQuotes(piece) : piece)
      from = at + 1
    }
    first = last + 1
  }
  return sentences
}

export function resolveTargetFromStream({
  source,
  segment,
  familyContractId,
}) {
  if (!segment) return { ok: false, reason: 'cross-stream' }
  const stream = source.streams.find((item) => item.streamId === segment.streamId)
  if (!stream || stream.role !== 'passage-body' || familyContractId !== 'reading') {
    return { ok: false, reason: 'not-reading' }
  }
  const sentences = analysisSentences(stream.text)
  const hits = sentences.filter((sentence) => sentence.end > segment.start && sentence.start < segment.end)
  if (hits.length !== 1) return { ok: false, reason: 'cross-sentence' }
  const raw = hits[0]
  const opening = raw.text.trimStart()
  const lead = raw.text.length - opening.length + (opening.match(LIST_MARKER)?.[0].length ?? 0)
  const trail = raw.text.length - raw.text.trimEnd().length
  const start = raw.start + lead
  const end = raw.end - trail
  const sentenceText = stream.text.slice(start, end)
  if (!sentenceText || sentenceText.includes('\n')) return { ok: false, reason: 'cross-sentence' }
  if (end - start > 2000) return { ok: false, reason: 'too-long' }
  return {
    ok: true,
    expanded: start !== segment.start || end !== segment.end,
    target: {
      paperId: source.paperId,
      sourceRevision: source.sourceRevision,
      streamId: stream.streamId,
      start,
      end,
      sentenceText,
    },
  }
}
