// Golden-paper typography that import may correct automatically (Owner 2026-12-08: 自动改，
// 每处留原文和理由). Pure and deterministic: text review proposes exactly these edits and
// finalize re-derives them from the same original text, so an edit is admitted only when this
// function would make it at that offset. Anything ambiguous is left alone; paper QA then still
// reports it (T1/T2 in goldenText.mjs) for an Agent or the Owner to decide.
//
// Scope, following smartypants / retext-quotes direction rules:
//   G1 straight double quote → “ or ” by its neighbours (skipped after a digit: 5'6").
//   G2 straight apostrophe → ’ inside or after a word (don't, dogs'), ‘ before a word when a
//      closing quote follows; skipped between digits (5'6) and with spaces on both sides.
//   G3 hyphen used as a dash between English words ( - , -- , word--word) → spaced en dash.
// Every edit keeps letters and digits exactly; only these marks and the spaces around a
// replaced dash change.
//
// REPLAY CONTRACT: finalized source-text-review-v5 reports are re-validated against this
// function (spellingReview.mjs, revision projection, NCK1 adapter). Any change to a proposal's
// start, before, after or reason breaks their replay: put changed rules under a new policy
// (v6) and keep this version's output frozen. goldenTypography.test.mjs pins it.

export const GOLDEN_TYPOGRAPHY_VERSION = 'golden-typography-v1'

const LETTER = /[A-Za-z]/u
const DIGIT = /[0-9]/u
const OPEN_BEFORE = /[\s([{“‘—–/-]/u
const CLOSE_AFTER = /[\s.,;:!?)\]}—–…’”-]/u

function doubleQuote(text, index) {
  const prev = text[index - 1]
  const next = text[index + 1]
  if (prev !== undefined && DIGIT.test(prev)) return null
  const opens = (prev === undefined || OPEN_BEFORE.test(prev)) && next !== undefined && /\S/u.test(next)
  const closes = prev !== undefined && /\S/u.test(prev) && (next === undefined || CLOSE_AFTER.test(next))
  if (opens === closes) return null
  return opens
    ? { after: '“', ruleId: 'G1.straight-double-quote', reason: '直双引号按金样改为开引号 “（后接文字）。' }
    : { after: '”', ruleId: 'G1.straight-double-quote', reason: '直双引号按金样改为闭引号 ”（前接文字）。' }
}

// A later straight quote that can only close: it follows a letter or closing mark and is not
// followed by a letter (so not a contraction). Searched up to the next double quote or line.
function closingSingleFollows(text, index) {
  for (let at = index + 1; at < text.length && at < index + 300; at++) {
    if (text[at] === '"' || text[at] === '\n' || text[at] === '“' || text[at] === '”') return false
    if (text[at] !== "'") continue
    const prev = text[at - 1]
    const next = text[at + 1]
    if (/[A-Za-z.,!?]/u.test(prev) && (next === undefined || !LETTER.test(next))) return true
  }
  return false
}

function apostrophe(text, index) {
  const prev = text[index - 1]
  const next = text[index + 1]
  if (prev !== undefined && DIGIT.test(prev)) {
    // 1990's → ’; 5'6 (feet and inches) stays.
    return next === 's' && !LETTER.test(text[index + 2] ?? '')
      ? { after: '’', ruleId: 'G2.straight-apostrophe', reason: '数字后的所有格或复数撇号按金样用 ’。' } : null
  }
  if (prev !== undefined && /[A-Za-z.,!?]/u.test(prev)) {
    return { after: '’', ruleId: 'G2.straight-apostrophe',
      reason: next !== undefined && LETTER.test(next) ? '词内撇号（缩写或所有格）按金样用 ’。' : '词尾撇号或闭单引号按金样用 ’。' }
  }
  if (prev === undefined || OPEN_BEFORE.test(prev)) {
    if (next !== undefined && DIGIT.test(next)) {
      return { after: '’', ruleId: 'G2.straight-apostrophe', reason: '年代省略撇号（如 ’90s）按金样用 ’。' }
    }
    if (next !== undefined && LETTER.test(next) && closingSingleFollows(text, index)) {
      return { after: '‘', ruleId: 'G2.straight-apostrophe', reason: '直单引号按金样改为开单引号 ‘（后文有对应的闭引号）。' }
    }
  }
  return null
}

// Left side: an English word or closing mark; right side: an English word or opening mark.
// Pure numbers on both sides ("5 - 3") are arithmetic and stay.
const HYPHEN_DASH = /(?<=([A-Za-z0-9])[,.!?;:”’"')]?) +-{1,2} +(?=[“‘"'(]?([A-Za-z0-9]))|(?<=([A-Za-z]))--(?=([A-Za-z]))/gu

export function proposeGoldenTypography(text) {
  if (typeof text !== 'string') return []
  const proposals = []
  for (let index = 0; index < text.length; index++) {
    const mark = text[index]
    const found = mark === '"' ? doubleQuote(text, index) : mark === "'" ? apostrophe(text, index) : null
    if (found) proposals.push({ start: index, before: mark, ...found })
  }
  for (const match of text.matchAll(HYPHEN_DASH)) {
    const left = match[1] ?? match[3]
    const right = match[2] ?? match[4]
    if (!LETTER.test(left + right)) continue
    proposals.push({ start: match.index, before: match[0], after: ' – ', ruleId: 'G3.hyphen-as-dash',
      reason: `英文词语间用连字符「${match[0]}」当破折号，按金样改为前后各一空格的 en dash「 – 」。` })
  }
  return proposals.sort((left, right) => left.start - right.start)
}

// Apply proposals (or a subset) to text; proposals must not overlap.
export function applyGoldenTypography(text, proposals = proposeGoldenTypography(text)) {
  let out = ''
  let end = 0
  for (const { start, before, after } of proposals) {
    if (start < end || text.slice(start, start + before.length) !== before) throw new Error('golden typography proposals overlap or drifted')
    out += text.slice(end, start) + after
    end = start + before.length
  }
  return out + text.slice(end)
}
