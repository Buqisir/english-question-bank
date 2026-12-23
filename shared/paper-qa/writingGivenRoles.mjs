// Where a printed line belongs in the application writing box (BUB-615, 2026-12-23). The original
// leaves writing room between the lines on top (title, salutation, first sentence) and those at the
// bottom (closing line, signature). Of 327 imported papers the lines of one block are at most 2.2 line
// heights apart; the import read only the wording, so 「Dear fellow students,」 … 「Thank you!」 lost its
// place and printed both lines on top. Pure functions, shared by the import and the data checks.
//
// A given is { text, source }; source is the block's locator (`page_region` for PDF and OCR papers;
// a DOCX part has no position, and only the wording rules then apply).

export const G2_RULE_ID = 'G2.application-given-misplaced'
/** At least this many line heights of empty room separate the two blocks. */
export const WRITING_ROOM_LINES = 3

const TOP = new Set(['title', 'salutation', 'opening'])
const GREETING = /^(?:Dear|Hello|Hi)\b.*[,，]$/iu
// The end of a letter, wherever it stands: a box may print only 「Yours,」 「Li Hua」.
const LETTER_END = [
  /^(?:Yours|Yours,? (?:sincerely|faithfully|truly|ever)|(?:Sincerely|Faithfully|Truly)(?: yours)?|(?:Best|Warm|Kind|All the best)(?: (?:wishes|regards))?)\s*[,，]?$/iu,
  /^(?:Wishes|Regards|Love|Cheers)\s*[,，]$/iu,
  /^Yours(?: sincerely| faithfully| truly)?[,，]\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3}$/u,
]
// Thanks end a speech, but only after something: alone they may be the title.
const THANKS = [
  /^(?:That[’']s all[.!]?\s*)?(?:(?:Many )?thanks|Thank you)(?: (?:very|so) much| a lot| all| everyone)?(?: for (?:your )?(?:listening|reading|watching|attention|time|support))?\s*[.!。！]*$/iu,
  /^That[’']s all\s*[.!。！]*$/iu,
]

const matches = (patterns, text) => patterns.some(pattern => pattern.test(String(text ?? '').trim()))
/** 「Yours,」 「Yours sincerely, Li Hua」: how a letter ends, unlike the thanks of a speech. */
export const isLetterEnd = text => matches(LETTER_END, text)

/** A whole line that ends the answer: 「Yours,」 「Thank you for listening!」. */
export const isClosingLine = text => isLetterEnd(text) || matches(THANKS, text)

// 「Thank you for your support.」 right under the salutation may also open the letter.
const MAY_OPEN = /\bfor (?:your )?(?:time|support)\b/iu

const region = given => (given?.source?.kind === 'page_region' && given.source.region ? given.source : null)

/** Empty room between two printed lines, in line heights; null when their places are unknown. */
export function roomBetween(before, after) {
  const [a, b] = [region(before), region(after)]
  if (!a || !b || a.page !== b.page || a.documentId !== b.documentId) return null
  // A block of several lines is taller than one line: measure with the smaller of the two.
  const line = Math.max(Math.min(a.region.height, b.region.height), 0.008)
  return (b.region.y - a.region.y - a.region.height) / line
}

/** Index of the first given below the writing room, or -1 when none is known to be. */
export function writingRoomIndex(givens) {
  return givens.findIndex((given, index) => index > 0 && roomBetween(givens[index - 1], given) >= WRITING_ROOM_LINES)
}

// A first sentence left open for the student (「If I have to use a word to define …, it will be」) is not
// a title: long, set at the paragraph indent instead of the middle. The longest real title has 14 words
// and is centred; the real titles that are not centred have at most 6.
const centred = at => Math.abs(at.x + at.width / 2 - 0.5) <= 0.05
function isOpenSentence(given) {
  const at = region(given)?.region
  return Boolean(at) && !centred(at)
    && /^[A-Z][a-z’']*\s/u.test(given.text) && given.text.split(/\s+/u).length >= 12
}

/**
 * The role of every given line. `role` is null when neither wording nor place settles it; `assumed` is
 * then the best reading, which the Agent confirms against the page.
 * @param {{ text: string, source: object | null }[]} givens in printed order
 * @returns {{ role: string | null, assumed: string }[]}
 */
export function classifyWritingGivens(givens) {
  const below = writingRoomIndex(givens)
  const roles = []
  for (const [index, given] of givens.entries()) {
    const text = String(given.text ?? '').trim()
    const previous = roles.at(-1)
    const bottom = (below > 0 && index >= below) || (previous && !TOP.has(previous.assumed))
    let role = null
    if (/^Dear\b.*[,，]$/iu.test(text) && !bottom) role = 'salutation'
    else if (isLetterEnd(text) && previous?.assumed !== 'signature') role = 'closing'
    else if (index > 0 && isClosingLine(text) && previous.assumed !== 'signature' && (bottom || !MAY_OPEN.test(text))) role = 'closing'
    // 「Thank you for your time.」 right after the salutation opens a letter or ends a speech: ask.
    else if (index > 0 && !bottom && isClosingLine(text)) role = null
    else if (previous?.role === 'closing') role = 'signature'
    else if (index === 1 && !bottom && GREETING.test(String(givens[0].text).trim()) && /[.!?。！？]$/u.test(text)) role = 'opening'
    else if (givens.length === 1 && isOpenSentence({ ...given, text })) role = 'opening'
    else if (givens.length === 1 && !/[.!。！]$/u.test(text)) role = 'title'
    const heading = index === 0 && region(given) && centred(given.source.region)
    const place = !bottom ? (heading ? 'title' : 'opening') : previous?.assumed !== 'signature' && /[,，.!?。！？]$/u.test(text) ? 'closing' : 'signature'
    roles.push({ role, assumed: role ?? place })
  }
  return roles
}

/**
 * Lines whose stored role prints them in the wrong half of the box, several lines stored as one, and an
 * open first sentence stored as a title. One finding for the box, or none.
 * @param {{ text: string, role: string, source: object | null }[]} givens
 * @returns {{ ruleId, level, message, excerpt, roles }[]} `roles`: what every printed line should be
 */
export function checkGivenPlaces(givens) {
  const wrong = new Set()
  const moved = new Set()
  const below = writingRoomIndex(givens)
  let ended = false
  givens.forEach((given, index) => {
    const afterEnd = ended
    ended ||= isLetterEnd(given.text)
    if (/\n/u.test(given.text.trim())) wrong.add('几行粘成了一项')
    if (!TOP.has(given.role)) return
    // A second title below the room is the other topic of a choice (青岛 2026-02 高二), not an ending.
    if (below > 0 && index >= below && given.role !== 'title') wrong.add(`「${given.text}」原卷印在横线下面，却放在上面`)
    else if (isLetterEnd(given.text) || (index > 0 && isClosingLine(given.text) && !MAY_OPEN.test(given.text))) wrong.add(`「${given.text}」是结束语，却放在上面`)
    else if (afterEnd) wrong.add(`「${given.text}」印在结束语后面，却放在上面`)
    else if (given.role === 'title' && givens.length === 1 && isOpenSentence(given)) wrong.add(`「${given.text}」是没写完的首句，不是题目`)
    else return
    moved.add(index)
  })
  if (!wrong.size) return []
  // A line already in the right half keeps its stored role; glued lines are all read again.
  const lines = givenLines(givens)
  const roles = classifyWritingGivens(lines).map(({ assumed }, index) =>
    (lines.length > givens.length || moved.has(index) ? assumed : givens[index].role))
  return [{ ruleId: G2_RULE_ID, level: 'fail', roles,
    excerpt: givens.map(given => given.text.replace(/\s*\n\s*/gu, ' ⏎ ')).join(' / '),
    message: `应用文框里的给定内容放错了位置：${[...wrong].join('；')}。对照原页确认每一行印在横线上面还是下面、是哪一项` }]
}

/** Every printed line on its own; a glued line has no place of its own. */
export function givenLines(givens) {
  return givens.flatMap((given) => {
    const texts = given.text.split('\n').map(text => text.trim()).filter(Boolean)
    return texts.length > 1 ? texts.map(text => ({ text, source: null })) : [given]
  })
}
