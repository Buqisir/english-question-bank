// Rules that need only the words of a paper, not its layout (BUB-679). The web walk reads them from
// the page, the import and the library scan from the data; the test on the text is this one copy.
//
//   W4.option-period-mismatch: inside one question some options end with a full stop, some do not.
//   W8.paragraph-not-split: one very long paragraph.
//   W12.title-as-body: a passage opens with a line that reads like its title but is set as body text.
//   M1.stray-underline (lib-stray-underline.mjs): a line under words no question asks about.
//   M3.missing-underline (lib-source-marks.mjs): a question asks about underlined words and the passage has no line.
//   X4.page-mark: what recognition made of a mark in the page margin stands in a listening script.
//   X5.same-speaker-twice: two turns in a row carry the same speaker in a dialogue.
//   X7.empty-speaker: a speaker's label with no words, right before the next label.
//   X9.turns-on-one-line: the next speaker starts in the middle of a line of a dialogue.
//   X6.turn-cut: a line of a dialogue that names no speaker follows one that ended: one person's words, cut.
//   X8.spaced-dots: "p. m.", "co. uk", "U. K." or ". . ." in a listening script: the player ends a sentence at each dot.

export const DATA_TEXT_RULES_VERSION = 'data-text-rules-v1'

export const LONG_PARAGRAPH = 900

// Only full stops count: a title option may end with ? or ! while its neighbours end bare
// (太原二模 27: "…Misleads Us" / "…Consumption?"), which is not a mismatch. The stop of 「9 a.m.」 beside 「noon」 belongs to the word.
export function optionPeriodsDiffer(options) {
  const plain = options.map((option) => String(option ?? '').trim()).filter((text) => !/(?:[?!]|\b[a-z]\.[a-z]\.|\betc\.)["”’]?$/iu.test(text))
  const stopped = plain.filter((text) => /\.["”’]?$/u.test(text)).length
  return stopped > 0 && stopped < plain.length
}

export const isLongParagraph = (text) => /[a-z]/u.test(text) && String(text).trim().length > LONG_PARAGRAPH

// Two to eight words, no closing mark, most of them capitalised.
export function looksLikeTitle(text) {
  const line = String(text ?? '').trim()
  const words = line.split(/\s+/u)
  return words.length >= 2 && words.length <= 8 && !/[.!?:;,]$/u.test(line)
    && words.filter((word) => /^[A-Z0-9]/u.test(word)).length >= Math.ceil(words.length * 0.6)
}

/**
 * The page cannot load this module, so the walk's probe hands over the words of every spot it measured
 * ({ judge: { periods | long | title }, ...finding }); the ones the test clears are dropped here.
 */
export function judgeLayoutText(findings) {
  return findings.flatMap(({ judge, ...finding }) => {
    if (!judge) return [finding]
    const broken = judge.periods ? optionPeriodsDiffer(judge.periods) : judge.long !== undefined ? isLongParagraph(judge.long) : looksLikeTitle(judge.title)
    return broken ? [finding] : []
  })
}

/** Lines that open three pages or more of one document: running heads, and marks read as letters. */
export function repeatedPageTops(confirmation) {
  const marks = new Set()
  for (const document of confirmation?.documents ?? []) {
    const pages = new Map()
    for (const page of document.pages ?? []) {
      const top = (page.orderedItems ?? []).slice(0, 2).flatMap((item) => String(item.text ?? '').split('\n')).map((line) => line.trim()).find(Boolean)
      if (top) pages.set(top, (pages.get(top) ?? 0) + 1)
    }
    for (const [line, count] of pages) if (count >= 3) marks.add(line)
  }
  return marks
}

export function pageMarksIn(text, marks) {
  return String(text ?? '').split('\n').map((line) => line.trim()).filter((line) => line && marks.has(line))
}

const SPEAKER = /(?:^|(?<=[.!?…”’)] ?))(M|W)\s*[:：]\s*/gmu

/**
 * Turns whose speaker is the one of the turn before, in a dialogue, each with that turn (`before`). Turns printed on one
 * line count one by one. A person introduced and then asking the first question is right that way
 * (2025 新高考 I 第 9 段), so this only asks for a look.
 */
export function sameSpeakerTwice(text) {
  const script = String(text ?? '')
  const turns = [...script.matchAll(SPEAKER)].map((match, index, all) => ({
    who: match[1], line: script.slice(match.index, all[index + 1]?.index).trim(),
  }))
  // One letter only: a talk in many lines, or a two-line exchange with both sides marked alike (2026 浙江 1 月第 1 段).
  if (new Set(turns.map((turn) => turn.who)).size < 2 && turns.length !== 2) return []
  return turns.flatMap(({ who, line }, index) => index && who === turns[index - 1].who ? [{ before: turns[index - 1].line, line }] : [])
}

const WHO = '(?:M|W|Man|Woman)\\s?\\d?\\s*[:：]'
const EMPTY_SPEAKER = new RegExp(`(?:^|(?<=[.!?…”’)] ?))[ \\t]*${WHO}\\s*(?=${WHO})`, 'gmu')

/** Labels with nothing said: whose the words are that follow has to come from the page. */
export function emptySpeakers(text) {
  const script = String(text ?? '')
  return [...script.matchAll(EMPTY_SPEAKER)].map((match) => script.slice(match.index).trim().replace(/\s+/gu, ' ').slice(0, 80))
}

const LABELLED = /^\s*(?:[(（]?\d+[)）.．]\s*)?(?:【原文】)?[A-Z][A-Za-z.]*(?: [A-Z][A-Za-z.]*)?\s?\d?\s*[:：]/u

/**
 * Lines of a dialogue without a speaker, after a line that ended with its full stop: the rest of the
 * same person's turn, cut where the page wrapped or turned. A cut in mid-sentence is joined on reading
 * (listening-sentences/lineWraps.mjs), and Chinese or marked notes belong to X1.
 */
// Initials of a person ("J. K. Rowling") are printed with a space and stay.
// "Plan A." before "M: Good idea." is a speaker's label, and "Net profit rose." a new sentence.
const SPACED_DOTS = /\b(?:[ap]\.[ \t]+m|[AP]\.[ \t]+M|U\.[ \t]+[KS])\b(?![ \t]*[:：])\.?|\S*@[ \t]+\S+|\S+\.[ \t]+(?:com|co|org|net|edu|gov)\b(?!-)\S*(?:[ \t]+uk\b)?|\b(?:com|co|org|net|edu|gov)\.[ \t]+(?:uk|cn|au)\b|\.(?:[ \t]+\.)+/gu
export const spacedDots = (text) => [...String(text ?? '').matchAll(SPACED_DOTS)].map(([found]) => found.replace(/\s+/gu, ' '))

export function cutTurns(text) {
  const lines = String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  if (lines.filter((line) => LABELLED.test(line)).length < 2) return []
  return lines.filter((line, index) => index && !LABELLED.test(line) && !/\p{Script=Han}|^[^\p{L}\p{N}“‘"'(—–]/u.test(line)
    && /[.!?…]["'”’)）]*$/u.test(lines[index - 1]))
}

const TURN_IN_LINE = new RegExp(`(?<=[.!?…”’"')] ?)${WHO}`, 'gu')

/**
 * Turns that start on another person's line, each with the line: the page prints one turn a line, and the
 * student loses who says what. The same person labelled again on one line is X5's.
 */
export function turnsInLines(text) {
  return String(text ?? '').split('\n').map((line) => line.trim()).flatMap((line) => {
    const labels = [line.match(FIRST_LABEL)?.[0], ...(line.match(TURN_IN_LINE) || [])]
    return labels[0] ? labels.flatMap((label, index) => index && speakerOf(label) !== speakerOf(labels[index - 1]) ? [line] : []) : []
  })
}

const FIRST_LABEL = new RegExp(`^${WHO}`, 'u')
const speakerOf = (label) => label.replace(/[\s:：]/gu, '').replace('Woman', 'W').replace('Man', 'M')
