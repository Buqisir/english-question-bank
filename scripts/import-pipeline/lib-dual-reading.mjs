// Two recognizers read the answer pages; what they agree on is taken as read (BUB-784, Owner 2026-12-29
// 「先改程序,不换模型」). Tesseract, whose word boxes the evidence is made of, is the first reading, RapidOCR the
// second. A printed row both read the same goes into the page draft without a model; the rest is handed to a
// proofreader as pictures of just those rows. Nothing here decides between two different readings.

const HAN = /\p{Script=Han}/u
const WIDE = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/u
const CIRCLED = /[\u2460-\u24ff\u2776-\u2793]/u
const SAME = new Map(Object.entries({ '’': "'", '‘': "'", '′': "'", '`': "'", '´': "'", '“': '"', '”': '"', '″': '"',
  '—': '-', '–': '-', '―': '-', '−': '-', '‐': '-', '‑': '-', '。': '.', '、': '、', '•': '·', '●': '·', '【': '【', '】': '】' }))

/** The characters of a text that have to agree: no spaces, one form per punctuation mark. */
export function keyed(text) {
  const out = []
  let index = -1
  for (const char of text) {
    index += 1
    if (/\s/u.test(char)) continue
    const folded = CIRCLED.test(char) ? char : (SAME.get(char) ?? char).normalize('NFKC')
    for (const part of folded) if (part.trim()) out.push({ key: SAME.get(part) ?? part, char, index })
  }
  return out
}
export const keyOf = text => keyed(text).map(({ key }) => key).join('')

// The printed watermark of the collecting account; the second reading spells it well, the first one rarely.
const WATERMARK = /微\s*信\s*公\s*众\s*号\s*[:：]?\s*(?:[I1l|]\s*A\s*[I1l|]\s*(?:English)?)?|[I1l|]\s*A\s*[I1l|]\s*English/giu
const WATERMARK_TOKEN = /^(?:[微信公众号:：]+|[IL1l|\]]{0,2}A[IL1l|\]]|[IL1l|\]]{0,2}A[IL1l|\]]\s*English|English)$/iu
const BAR_TOKEN = /^[|_¦丨]+$/u
const FOOTER = /第\d+页|共\d+页/u
const EXPECTED = /^[\p{Script=Han}A-Za-z0-9\s.,;:!?'"()\-/%&+=~·、《》<>\[\]【】…＿_$£€#*°\u2460-\u2473\u2160-\u2169]$/u

const union = boxes => ({ left: Math.min(...boxes.map(box => box.left)), top: Math.min(...boxes.map(box => box.top)),
  right: Math.max(...boxes.map(box => box.right)), bottom: Math.max(...boxes.map(box => box.bottom)) })
const edges = ({ left, top, width, height }) => ({ left, top, right: left + width, bottom: top + height })
const joinTokens = tokens => tokens.reduce((text, token) => {
  if (!text) return token
  return WIDE.test(text.at(-1)) || WIDE.test(token[0]) ? `${text}${token}` : `${text} ${token}`
}, '')

// Lines of the two readings that lie on the same printed row, whatever pieces each reading cut it into.
function printedRows(first, second) {
  const all = [...first, ...second]
  const parent = all.map((_, index) => index)
  const find = index => (parent[index] === index ? index : (parent[index] = find(parent[index])))
  for (const [i, a] of first.entries()) {
    for (const [j, b] of second.entries()) {
      const down = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top)
      const across = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left)
      if (across > 2 && down > 0.45 * Math.min(a.box.bottom - a.box.top, b.box.bottom - b.box.top)) parent[find(i)] = find(first.length + j)
    }
  }
  const rows = new Map()
  for (const [index, line] of all.entries()) {
    const root = find(index)
    if (!rows.has(root)) rows.set(root, { first: [], second: [] })
    rows.get(root)[index < first.length ? 'first' : 'second'].push(line)
  }
  const across = (a, b) => a.box.left - b.box.left
  return [...rows.values()].map(row => ({ first: row.first.sort(across), second: row.second.sort(across) }))
}

// Lines under one another that a tall box tied together: their order is not known.
const stacked = lines => lines.some(a => lines.some(b => b.box.top > (a.box.top + a.box.bottom) / 2 && b.box.bottom > a.box.bottom))

// The first recognizer again, on the larger picture: its words inside the row, when they spell what the second reads.
function rereadRow(third, box, wanted) {
  const inside = third.filter(word => {
    const [x, y] = [word.box.left + word.box.width / 2, word.box.top + word.box.height / 2]
    return x > box.left - 3 && x < box.right + 3 && y > box.top && y < box.bottom
  })
  const kept = matchingWords(inside, wanted)
  return kept?.length ? joinTokens(kept.map(word => word.text)) : null
}

// The words of the first reading that spell what the second reads: watermark pieces and table rules may go.
function matchingWords(words, wanted) {
  const readings = [words, words.filter(word => !BAR_TOKEN.test(word.text))]
  readings.push(readings[1].filter(word => !WATERMARK_TOKEN.test(word.text)))
  return readings.find(kept => keyOf(joinTokens(kept.map(word => word.text))) === wanted) ?? null
}

// Whether a mark that stands for an opening or a closing quote opens: as either reading drew it, else by its place.
function opens(mark, other, before, after, open) {
  for (const drawn of [mark, other]) if (/[“”‘’]/u.test(drawn ?? '')) return /[“‘]/u.test(drawn)
  const [left, right] = [!before || /[\s(（“‘]/u.test(before), !after || /[\s,.;:?!)，。；：？！）”’]/u.test(after)]
  return left === right ? !open : left
}

/** The agreed row as the drafts write it: spaces of the first reading, Chinese punctuation next to Chinese, curly quotes. */
export function settledText(text, second) {
  const wide = { ',': '，', ';': '；', ':': '：', '?': '？', '!': '！', '(': '（', ')': '）', '.': '。' }
  const [a, b] = [keyed(text), keyed(second)]
  const chars = [...text]
  let open = false
  let bracket = null
  for (const [at, { key, index }] of a.entries()) {
    const [before, after] = [a[at - 1]?.char ?? '', a[at + 1]?.char ?? '']
    if (key === "'") {
      const inside = /[\p{L}\p{N}]/u.test(chars[index - 1] ?? '')
      chars[index] = inside || !opens(chars[index], b[at]?.char, chars[index - 1], chars[index + 1], false) ? '’' : '‘'
    } else if (key === '"') {
      open = opens(chars[index], b[at]?.char, chars[index - 1], chars[index + 1], open)
      chars[index] = open ? '“' : '”'
    } else if (key === '(') {
      bracket = HAN.test(before) || HAN.test(after) ? '）' : ')'
      chars[index] = bracket === '）' ? '（' : '('
    } else if (key === ')') {
      chars[index] = bracket ?? (HAN.test(before) ? '）' : ')')
      bracket = null
    } else if (Object.hasOwn(wide, key)) {
      const chinese = HAN.test(before) || (key !== '.' && /[”）】》]/u.test(chars[a[at - 1]?.index] ?? '') && HAN.test(after))
      chars[index] = chinese || (chars[index] === wide[key] && b[at]?.char === wide[key]) ? wide[key] : key
    }
  }
  return tidySpaces(chars.join(''))
}

// Spaces that recognition puts around marks, and the one the drafts have after a question number or option letter.
function tidySpaces(text) {
  return text.replace(/\s+/gu, ' ')
    .replace(/(?<=\p{L}[’]) (?=(?:s|t|re|ve|ll|d|m)\b)/gu, '')
    .replace(/ (?=[,;:?!)，。；：？！）、”])|(?<=[(（“，。；：？！）、]) /gu, '')
    .replace(/(?<=\p{L}) (?=\.(?!\.))/gu, '')
    .replace(/(?<=\d) ?([-~–—]) ?(?=\d)/gu, '$1')
    .replace(/(?<=(?:^|[ ；，。】])(?:\d{1,2}|[A-G])\.)(?=[\p{L}\d(“])/gu, ' ')
    .replace(/(?<=\d\. [A-G]\.)(?=\p{L})/gu, ' ')
    .replace(/(?<=^\d{1,2}\. [A-G])(?=\p{Script=Han})/gu, ' ')
    .replace(/—(?=\d)/gu, '-')
    .replace(/^(Text)(?=\d{1,2}$)/iu, '$1 ')
    .replace(/^((?:[MWQ]|Man|Woman)[:：])(?=[A-Z“])/u, '$1 ')
    .replace(/^(第[一二三四五]部分) ?(?=\p{Script=Han})/u, '$1 ')
    .trim()
}

// Between two letters a space decides which words are printed ("A post", "Apost").
function spacesDiffer(text, second) {
  const [a, b] = [keyed(text), keyed(second)]
  return a.some(({ key, index }, at) => at > 0 && /[A-Za-z]/u.test(key) && /[A-Za-z]/u.test(a[at - 1].key)
    && (index - a[at - 1].index > 1) !== (b[at].index - b[at - 1].index > 1))
}

// The answer key itself: 「1-5 ABCCA」「56. to realize 57. are」「36. G」.
const KEY_ROW = /^(?:【?答案】?[:：]?\s*)?\d{1,2}\s*(?:[-~–—]\s*\d{1,2}\s*[:：.]?\s*[A-G]{2,}|[.．]\s*(?:[A-G](?![A-Za-z])|[A-Za-z’'()/ -]{1,40}(?:$|\d{1,2}\s*[.．])))/u
export const isKeyRow = text => KEY_ROW.test(text)

// A word no dictionary has, or one that both readings are known to make of another: "com" for "corn" (2021 新高考Ⅱ),
// "Figurelt" for "FigureIt".
function doubtful(printed, { known, common }) {
  const word = printed.replace(/n[’']t$|[’'](?:s|re|ve|ll|d|m)$/u, '')
  const plain = word.toLowerCase()
  if (/^(?:ca|wo|sha|ai)$/u.test(word) && word !== printed) return false
  if (/^[a-z]/u.test(word) && !known(plain)) return true
  if ([...word].some((letter, at) => at > 1 && letter === 'l' && !known(plain) && known(plain.slice(0, at)) && common(`i${plain.slice(at + 1)}`))) return true
  return [['rn', 'm'], ['m', 'rn']].some(([from, to]) => [...plain.matchAll(new RegExp(from, 'gu'))]
    .some(({ index }) => common(plain.slice(0, index) + to + plain.slice(index + from.length))))
}

// Both readings can be right about a row that still needs eyes: a mark no draft should hold, a blank or an
// underlined phrase (neither reading reports lines), an answer range that does not count out, a word no dictionary has.
function rowState(text, box, rules, dictionary) {
  if (keyed(text).some(({ key }) => !EXPECTED.test(key)) || /--|\.\. ?\.(?!\.)|。\s*[.。]/u.test(text)) return 'odd'
  if (/(?:^|[a-z] )1(?=[ .,;!?]*(?:$| [A-Z]))|\b[I1l] m\b|(?<=[A-Za-z] )[b-hj-z](?= [a-z])/u.test(text) && !HAN.test(text)) return 'odd'
  // "life…（这将决定" was "life.（" to both (湖南教研联盟 2026-04).
  if (/[a-z]\. ?[（(]\p{Script=Han}/u.test(text)) return 'odd'
  for (const [, from, to, letters] of text.matchAll(/(\d{1,2}) ?[-~–—] ?(\d{1,2})[:：.]? ?([A-G](?: ?[A-G])+)(?![A-Za-z])/gu)) {
    if (Number(to) - Number(from) + 1 !== letters.replaceAll(' ', '').length) return 'range'
  }
  // A blank keeps its number; both readings drop the line under it.
  if (!isKeyRow(text) && (/_/u.test(text) || (/[a-z]{2}/u.test(text) && /(?<![\d$£€¥:,’/-]|\d\.)(?:[2-6]\d|\d)(?![\d%:,’/-]|\.\d|st\b|nd\b|rd\b|th\b)/u.test(text.replace(/^(?:\(?\d{1,2}[.)）]|\(?(?:Text|Para|Paragraph)\s*\d+)|\d+ (?:years?|months?|weeks?|days?|hours?|minutes?|seconds?|[ap]\.? ?m\b|people|percent)/giu, ''))
    && !HAN.test(text)))) return 'blank'
  if (/\/[^/\s][^/]*\//u.test(text)) return 'odd'
  const middle = (box.top + box.bottom) / 2
  if (!isKeyRow(text) && /[A-Za-z\d]/u.test(text) && rules.some(rule => rule.top > middle && rule.top < box.bottom + 5
    && Math.min(rule.right, box.right) - Math.max(rule.left, box.left) > 0.8 * (rule.right - rule.left))) return 'underlined'
  if (dictionary && (text.match(/(?<![\p{Script=Latin}\d])\p{Script=Latin}{2,}(?:[’']\p{Script=Latin}+)*(?![\p{Script=Latin}\d])/gu) ?? []).some(word => doubtful(word, dictionary))) return 'word'
  return 'agrees'
}

/**
 * One page. `words` are the numbered words of the trace, `second` the lines { text, score, box } of the second
 * reading in the same pixels. Every word ends up in exactly one row; `unseen` is what only the second reading saw.
 */
export function compareReadings({ words, second, third = [], width, height, rules = [], dictionary = null }) {
  const lines = new Map()
  for (const word of words) {
    if (!lines.has(word.line)) lines.set(word.line, [])
    lines.get(word.line).push(word)
  }
  const first = [...lines.values()].map(own => ({ words: own, box: union(own.map(word => edges(word.box))) }))
  const rows = []
  const unseen = []
  for (const row of printedRows(first, second)) {
    const secondText = row.second.map(line => line.text).join(' ').replace(WATERMARK, '').trim()
    const wanted = keyOf(secondText)
    if (!row.first.length) {
      if (wanted) unseen.push({ text: secondText, box: union(row.second.map(line => line.box)) })
      continue
    }
    const own = row.first.flatMap(line => line.words)
    const base = { words: own.map(word => word.number), box: union([...row.first, ...row.second].map(line => line.box)),
      first: joinTokens(own.map(word => word.text)), second: secondText }
    let kept = row.second.length || own.every(word => BAR_TOKEN.test(word.text) || WATERMARK_TOKEN.test(word.text)) ? matchingWords(own, wanted) : null
    if (kept && !kept.length) { rows.push({ ...base, state: 'furniture' }); continue }
    let spelled = kept && joinTokens(kept.map(word => word.text))
    if ((!kept || spacesDiffer(spelled, secondText)) && row.second.length) {
      const again = rereadRow(third, base.box, wanted)
      if (again) {
        spelled = again
        kept ??= own.filter(word => !BAR_TOKEN.test(word.text) && !WATERMARK_TOKEN.test(word.text))
      }
    }
    if (!kept?.length || stacked(row.first) || stacked(row.second)) { rows.push({ ...base, state: 'differs' }); continue }
    if (spacesDiffer(spelled, secondText)) { rows.push({ ...base, state: 'spaces' }); continue }
    const text = settledText(spelled, secondText)
    const atEdge = base.box.top < height * 0.12 || base.box.bottom > height * 0.88
    if (atEdge && wanted.length <= 60 && FOOTER.test(wanted)) { rows.push({ ...base, state: 'furniture' }); continue }
    rows.push({ ...base, kept: kept.map(word => word.number), text, state: rowState(text, base.box, rules, dictionary) })
  }
  return { rows: rows.sort((a, b) => a.words[0] - b.words[0]), unseen }
}

/** Whether a page is one for a proofreader with the whole picture, and why; null when its rows can be settled one by one. */
export function wholePageReason({ rows, unseen, bars = [], rules = [], ink = [], height }) {
  if (bars.length >= 2 && rules.length >= 2) return '有表格'
  const inside = box => box.bottom > height * 0.09 && box.top < height * 0.93
  if (ink.some(inside)) return '有两套都没认的图或字'
  const missed = unseen.filter(({ text, box }) => !(FOOTER.test(keyOf(text)) || (!inside(box) && !/[\p{L}]/u.test(text))))
  if (missed.length) return `第一套漏了 ${missed.length} 行`
  const settled = rows.filter(row => ['agrees', 'furniture'].includes(row.state)).length
  return settled * 2 < rows.length ? '两套多半对不上' : null
}

/** The answers printed in rows of text, by number; the first print of a number counts, `conflicts` are later ones that differ. */
export function printedAnswers(texts) {
  const answers = {}
  const conflicts = []
  const add = (number, value) => {
    if (number < 1 || number > 65) return
    if (answers[number] === undefined) answers[number] = value
    else if (keyOf(answers[number]) !== keyOf(value)) conflicts.push({ number, first: answers[number], later: value })
  }
  for (const text of texts) {
    for (const [, from, to, printed] of text.matchAll(/(?<!\d)(\d{1,2}) ?[-~–—] ?(\d{1,2})[:：.]? ?([A-G](?: ?[A-G])+)(?![A-Za-z])/gu)) {
      const letters = printed.replaceAll(' ', '')
      if (Number(to) - Number(from) + 1 === letters.length) [...letters].forEach((letter, index) => add(Number(from) + index, letter))
    }
    for (const [, number, letter] of text.matchAll(/(?<![\d-])(\d{1,2})[.．、] ?([A-G])(?![A-Za-z’'.．])/gu)) if (Number(number) <= 55) add(Number(number), letter)
    if (HAN.test(text)) continue
    for (const part of text.split(/(?=(?<!\d)(?:5[6-9]|6[0-5])[.．])/u)) {
      const [, number, value] = /^(5[6-9]|6[0-5])[.．] ?([A-Za-z][A-Za-z’'()/ -]{0,40})$/u.exec(part.trim()) ?? []
      if (number) add(Number(number), value.trim())
    }
  }
  return { answers, conflicts }
}
