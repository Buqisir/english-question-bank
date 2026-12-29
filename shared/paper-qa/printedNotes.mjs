// Whether a line printed in the answer book is a note of the page and not words of the recording or the essay
// (BUB-635), and what may leave a listening transcript as such a note (BUB-675). The repair that cuts stray text
// (lib-spliced-text.mjs) and the server that admits the cut (spellingReview.mjs) read the same rule: a sealed review
// is judged again on every replay, so a line it accepts today must stay accepted.
export const HAN = /\p{Script=Han}/u
export const SPEAKER = /(?:^|[^A-Za-z])(?:[A-Z][A-Za-z]*|Speaker \d+)\s*[:：]/u
// Printed headings without a word of Chinese that stand right above the spoken or written text.
export const HEADING = /^\W*(?:Text\s*\d+|(?:(?:One|A)\s+)?possible\s+versions?(?:\s*\d+)?)\W*$/iu
const GLOSS = /^[◆★●※]/u
// A note on how a sentence is spoken (嘉兴县域 2025-10): 「①本句中 what they 之间存在“不完全爆破”现象，…」 names the English
// words it is about. The circled number, 「本句」 and the name of what is heard all have to be there.
const LINKING_NOTE = /^[①-⑳]\s*本句(?=.*(?:连读|爆破|弱读|同化|现象))/u
// Letters that are part of a Chinese sentence: the options of 「题中所给的A、B、C三个选项」, 「AI学习工具」.
const INITIALS = /(?<=[\p{Script=Han}、])[A-Z]{1,3}(?=[\p{Script=Han}、])|(?<=（\d{1,2}）)[A-Z]{1,3}(?=\p{Script=Han})/gu
// A proper name in brackets that its Chinese goes on to define: 「剑桥大学（University of Cambridge），是…」.
const NAME = /(?<=\p{Script=Han})（[A-Z][a-z]+(?: (?:of|the|and|[A-Z][a-z]+)){0,4}）(?=，是)/gu

export const words = text => text.normalize('NFKC').toLowerCase().match(/[a-z]+(?:[’'-][a-z]+)*/gu) ?? []
export const englishRuns = text => text.replace(/\(\d+\)/gu, ' ').split(/\p{Script=Han}|[“”"…]|\.{2,}|\. \. ?/u)
  .filter(run => words(run).length >= 6)

// A note of the page: a heading, or a line that opens in Chinese (or with its number or bracket) and holds at most
// two English words outside quotation marks and Chinese brackets. A transcript also has glosses (「◆ …」「sharp【…】」).
export function isPrintedNote(printed, { glosses = false } = {}) {
  // Any other English in the line, and its capitals count as English too.
  const chinese = printed.replace(INITIALS, '，')
  const line = /[A-Za-z]/u.test(chinese) ? printed : chinese
  if (HEADING.test(line)) return true
  if (!HAN.test(line) || SPEAKER.test(line)) return false
  const aside = /（[^（）]*）|\([^()]*\)|【[^【】]*】|“[^“”]*”/gu
  if ((line.match(aside) ?? []).some(part => englishRuns(part).length)) return false
  const plain = (glosses && GLOSS.test(line) ? line.replace(NAME, '，') : line).replace(aside, part => (HAN.test(part) || part.startsWith('“') ? '，' : part))
  if (/[A-Za-z][.!?][^\p{L}]*$/u.test(plain)) return false
  if (glosses && GLOSS.test(line)) {
    const at = plain.search(/\p{Script=Han}|，/u)
    return words(plain.slice(0, at)).length <= 8 && words(plain.slice(at)).length < 3
  }
  // Behind its last Chinese character only a sound in slashes may follow, never the sentence itself.
  if (glosses && LINKING_NOTE.test(line)) {
    return !englishRuns(line).length && !words(line.slice(line.search(/\p{Script=Han}(?!.*\p{Script=Han})/u)).replace(/\/[^/]*\//gu, '')).length
  }
  // Behind a label (「（称呼）Dear Peter,」) the line is the text's own.
  if (/^(?:【[^【】]*】|（[^（）]*）|\([^()]*\)|\s)+[^\p{L}]*[A-Za-z]/u.test(line)) return false
  if (glosses && /^[A-Za-z’'-]+(?: [A-Za-z’'-]+)?【/u.test(line)) return words(plain).length < 3
  return /^\W*(?:Text\s*\d+)?[^A-Za-z]*\p{Script=Han}/u.test(line) && words(plain).length < 3
}

// What the recording studio or the broadcast is told, printed in brackets behind a spoken line: 「（停10秒）」「（播报结束22:29）」.
const BROADCAST_CUE = /^[ \t\u3000]*(?:（[^（）\n]*）|\([^()\n]*\))$/u
// The number or star that ties a spoken sentence to its note below the script (「①All creatures …」), or to the
// question it answers (「packing my suitcase(Q1).」).
export const NOTE_MARK = /^(?:[◆◇★☆●■▲△◎※➢►▶①-⑳⑴-⑽]|[（(]Q ?\d{1,2}[)）])$/u
// Nothing but the instruction itself: 「recording（录音）」「parking lot（停车场）」「pause（暂停）」 are glosses of the speech.
const BROADCAST = /^(?:(?:停顿?|停留|暂停|间隔)约?[\d一二两三四五六七八九十]+秒钟?|(?:播报|(?:听力)?录音(?:播放|播报)?)(?:开始|结束|完毕)(?:\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)?|(?:录音)?(?:重复)?播放第?[一二两三]遍)$/u
const isBroadcastCue = part => BROADCAST_CUE.test(part) && BROADCAST.test(part.replace(/[\s（）()。.]/gu, ''))
/** A printed line without its cues and marks, to find it again after one of them came off. */
export const withoutCues = line => line.replace(/(?:[◆◇★☆●■▲△◎※➢►▶①-⑳⑴-⑽]|[（(]Q ?\d{1,2}[)）]) ?/gu, '')
  .replace(/[ \t\u3000]*(?:（[^（）\n]*）|\([^()\n]*\))/gu, part => (isBroadcastCue(part) ? '' : part))

/**
 * Whether [0, `before`) is the number of the script itself, printed on its first spoken line (天域 2026-m4: 「6. W: Honey, …」;
 * BUB-730). Only the segment's own number counts, and only in front of a speaker or a capital: 「10 o'clock」 is speech.
 */
export const isSegmentNumber = (text, { start, before }, number) => start === 0 && Number.isInteger(number)
  && new RegExp(`^${number}[.．、] ?$`, 'u').test(before) && /^[A-Z“"‘]/u.test(text.slice(before.length))
/** The number of the segment a transcript pointer names, counted from 1. */
export const segmentNumber = pointer => Number(/^\/listening\/transcript\/(\d+)\/text$/u.exec(pointer)?.[1] ?? NaN) + 1

/**
 * Whether taking `before` out of the transcript `text` at `start` removes nothing but printed notes: whole lines that
 * each are one, one bracketed broadcast cue inside a spoken line, or the mark of a note there with the space behind
 * it. A gloss in the speech (「flyers（传单）」) stays, and no two words may run together where something went.
 * With `number`, the segment's own, that number in front of the first line may go as well.
 */
export function isPrintedNoteRemoval(text, { start, before }, number) {
  if (typeof before !== 'string' || !before.trim() || !Number.isInteger(start) || start < 0
    || text.slice(start, start + before.length) !== before) return false
  const end = start + before.length
  if (!(text.slice(0, start) + text.slice(end)).trim()) return false
  if (isSegmentNumber(text, { start, before }, number)) return true
  // Whole lines take exactly one of their line breaks along, so the lines around them never run together.
  const opens = start === 0 || text[start - 1] === '\n'
  const wholeLines = opens && (end === text.length || before.endsWith('\n'))
    || before.startsWith('\n') && (end === text.length || text[end] === '\n')
  if (wholeLines) return before.split('\n').every(line => !line.trim() || isPrintedNote(line.trim(), { glosses: true }) && !holdsSpeech(line.trim()))
  if (/\S/u.test(text[start - 1] ?? ' ') && /[\p{L}\p{N}]/u.test(text[end] ?? ' ')) return false
  if (NOTE_MARK.test(before.replace(/ $/u, ''))) return true
  return isBroadcastCue(before)
}

// The cut a person confirms against the page is wider (isPrintedNote); the server has nobody to ask, so here English
// must belong to the Chinese that explains it: some follows it on the line, outside brackets.
function holdsSpeech(line) {
  const plain = withoutCues(line).replace(/\/[^/]*\//gu, ' ').replace(/【[^【】]*】|（[^（）]*）|\([^()]*\)/gu, ' ')
  if (!/[A-Za-z]/u.test(plain) || /^\P{L}*Text\s*\d+\P{L}*$/iu.test(plain)) return false
  const last = plain.search(/\p{Script=Han}(?!.*\p{Script=Han})/u)
  return last < 0 || /[A-Za-z]/u.test(plain.slice(last))
}

/** Whether `text` loses every note of `notes` ([{ start, before }] in order) without two words running together or nothing being left. */
export function notesComeOffCleanly(text, notes) {
  let left = ''
  let end = 0
  for (const { start, before } of notes) {
    left += text.slice(end, start)
    end = start + before.length
    if (/\S$/u.test(left) && /^[\p{L}\p{N}]/u.test(text.slice(end)) && !notes.some(note => note.start === end)) return false
  }
  return Boolean((left + text.slice(end)).trim())
}

/** The space behind a mark goes with it when another one, or the start of a line, stands in front of it. */
export const markSpace = (text, start, end) => (/\s/u.test(text[start - 1] ?? '\n') && text[end] === ' ' ? 1 : 0)

/** The whole lines, cue or mark `quote` that stands at `at` in `text`, with the line break or space that set it off; null when it is none. */
export function printedNoteSpan(text, quote, at, number) {
  if (!quote.trim() || quote.trim() !== quote || !text.startsWith(quote, at)) return null
  let end = at + quote.length
  let start = at
  if ((at === 0 || text[at - 1] === '\n') && (end === text.length || text[end] === '\n')) {
    if (end < text.length) end += 1
    else if (at) start -= 1
  } else if (NOTE_MARK.test(quote) || isSegmentNumber(text, { start, before: text.slice(at, end + (text[end] === ' ' ? 1 : 0)) }, number)) end += markSpace(text, start, end)
  else while (/[ \t\u3000]/u.test(text[start - 1] ?? '')) start -= 1
  const span = { start, before: text.slice(start, end) }
  return isPrintedNoteRemoval(text, span, number) ? span : null
}
