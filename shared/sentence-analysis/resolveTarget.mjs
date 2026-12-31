import { splitSentences } from '../paper-selection/segmentation.mjs'

const TITLE_END = /(?:^|[^\p{L}])(?:Mr|Mrs|Ms|Dr|Prof|St|Mt)\.\s*$/u
// An initial (A. Lee, John F. Kennedy) opens or sits inside a name; after a lowercase word
// ("plan B.") the same letter more likely ends the sentence, unless another initial follows (J. K.).
const INITIAL_END = /(?:^\s*|(?:^|[^\p{L}])(?:\p{Lu}\p{L}*|\p{Lu}\.)\s+)\p{Lu}\.\s*$/u
const QUOTE_LOOKAHEAD = 4
// A quote that carries whole sentences is read one sentence at a time; short runs
// ("I came. I saw. I conquered," he said) stay together.
const QUOTED_SENTENCE_WORDS = 8
// After U.S. or D.C. a capital is usually still the name (U.S. Fish and Wildlife Service); a common
// opening word or a label ("Capacity:") starts a new sentence.
const PLACE_END = /(?:^|[^\p{L}.])(?:U\. ?S\. ?A|U\. ?S|U\. ?K|U\. ?N|D\. ?C)\.\s*$/u
const OPENER = /^\s*["“‘(]*(?:(?:The|An?|This|That|These|Those|There|Their|They|He|She|It|Its|His|Her|We|Our|You|Your|I|My|In|On|At|By|For|From|With|After|Before|During|Since|As|If|When|While|Where|What|Why|How|Who|Which|But|And|Or|So|Yet|Now|Then|Today|However|Although|Though|Because|Once|To|Not|No|Some|Many|Most|All|Each|Every|One|Two|Both|Another|Other|Such|Over|Under|Until|According|Recently|Finally)(?![\p{L}])|[\p{L} ]{1,20}[:：])/u
// Initials run together (J.N., J.R.R.); clock times, degrees and eras are not names.
const NAME_INITIALS_END = /(?:^|[^\p{L}.])(?!(?:[AaPp]\. ?[Mm]|A\. ?D|B\. ?C(?:\. ?E)?|M\. ?D|P\. ?S)\.\s*$)(?:\p{Lu}\.){2,3}\s*$/u
const NUMBERED_END = /(?:^|[^\p{L}])(?:No|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.\s*$/u
const STREET_END = /(?:^|[^\p{L}\d])\d+ [NSEW]\.\s*$/u
function abbreviationJoins(piece, next) {
  if (PLACE_END.test(piece)) return /^\s*["“‘]?\p{Lu}/u.test(next) && !OPENER.test(next)
  if (NAME_INITIALS_END.test(piece)) return /^\s*["“‘]?\p{Lu}/u.test(next) && !OPENER.test(next)
  if (/(?:^|[^\p{L}])Ph\.\s*$/u.test(piece)) return /^\s*D\./u.test(next)
  if (NUMBERED_END.test(piece)) return /^\s*\d/u.test(next)
  if (STREET_END.test(piece)) return /^\s*\p{Lu}/u.test(next)
  // Spaced abbreviations before a comma or hyphen: "the U. S., such as".
  return /(?:^|[^\p{L}])\p{Lu}\.\s*$/u.test(piece) && /^\s*\p{Lu}\.(?=$|[\s,;:)’'-])/u.test(next)
}
// “Where did you get that?” demanded …: the question ends, the sentence does not.
const quoteRunsOn = (piece, next) => /[!?]\s*["”’']+\s*$/u.test(piece) && /^\s*(?:[(（—–-]\s*)?\p{Ll}/u.test(next)
// A bullet or list number opening a passage paragraph is layout, not sentence content.
// Single-letter enumerators are left alone so initials (J. K. Rowling) survive.
// "Paragraph 2:" before the given opening line of a writing task is a label as well.
export const LIST_MARKER = /^(?:[●•▪◦‣⁃∙]|[(（]?\d{1,2}[)）.]|[①-⑳]|Paragraph\s?\d{1,2}\s*[:：])\s+/u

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
  // "“Maybe,” she said, “but no.": the first mark has its own partner; the second one runs on.
  const openingPaired = /^\s*“[^“]*”/u.test(text)
  if (opening && !openingPaired && quoteOpen(text)) {
    start += opening.length
    text = text.slice(opening.length)
  }
  // "… Trost says.“": an opening mark at the end belongs to the next sentence.
  const next = text.match(/\s*“\s*$/u)?.[0]
  if (next) {
    end -= next.length
    text = text.slice(0, text.length - next.length)
  }
  const closing = text.match(/\s*(?:”|")\s*$/u)?.[0]
  const unmatched = (text.match(/”/g) || []).length > (text.match(/“/g) || []).length || (text.match(/"/g) || []).length % 2 === 1
  const closingPaired = /“[^“”]*”\s*$/u.test(text)
  if (closing && !closingPaired && unmatched) {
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

// "… bean soup. __63__ makes …": an underscore never looks like the start of a sentence to
// the segmenter, so a blank there stands in as a capitalised word of the same length.
const BLANK_AFTER_STOP = /([.!?]\s+)(__\d+__)/gu

// Intl.Segmenter also breaks after titles (Mrs. Calloway) and inside quotes
// ("Out of order. Sorry."); the shared splitter stays as-is for its other
// consumers, and sentence analysis re-joins those pieces here. Full sentences inside
// one quote are then given back one by one.
export function analysisSentences(text) {
  const raw = splitSentences(text.replace(BLANK_AFTER_STOP, (whole, stop, blank) => stop + 'X'.padEnd(blank.length, 'x')))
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
      const initial = (INITIAL_END.test(piece) && /^\s*\p{Lu}/u.test(next) && (!OPENER.test(next) || !/\p{Ll}/u.test(piece) || /^\s*\p{Lu}\./u.test(next))) || (/(?:^|[^\p{L}])\p{Lu}\.\s*$/u.test(piece) && /^\s*\p{Lu}\.\s/u.test(next))
      if ((TITLE_END.test(piece) || initial || abbreviationJoins(piece, next) || quoteRunsOn(piece, next)) && joinable(first, last + 1)) {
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
