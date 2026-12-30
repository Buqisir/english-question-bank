// Two recognizers read the answer pages; what they agree on is taken as read (BUB-784, Owner 2026-12-29
// 「先改程序,不换模型」). Tesseract, whose word boxes the evidence is made of, is the first reading, RapidOCR the
// second. A printed row both read the same goes into the page draft without a model; the rest is handed to a
// proofreader as pictures of just those rows. Nothing here decides between two different readings.
import { figureCues } from './ocr-figure-guard.mjs'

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

// The printed watermark of the collecting account: 「微信公众号」 and its name, which differs from paper to paper
// (南开 2024-10 has 「朝文道CwD」). The second reading spells it well, the first one rarely.
const ACCOUNT = /微\s*信\s*公\s*众\s*号\s*[:：]?/u
const WATERMARK = new RegExp(`${ACCOUNT.source}\\s*(?:$|[I1l|]\\s*A\\s*[I1l|]\\s*(?:English)?)|[I1l|]\\s*A\\s*[I1l|]\\s*English`, 'giu')
const WATERMARK_TOKEN = /^(?=.)[微信公众号:：]*(?:[IL1l|\]]{0,2}A[IL1l|\]])?\s*(?:English)?$/iu

/** The account names a paper's pages carry after 「微信公众号」, when the second reading has the same one twice. */
export function accountNames(texts) {
  const seen = new Map()
  for (const text of texts) {
    const name = ACCOUNT.exec(text) && text.slice(ACCOUNT.exec(text).index).replace(ACCOUNT, '').trim()
    // Print that runs on after the name ("故选C") is no name: such a row goes to a person instead.
    if (name && name.length <= 12 && !/[\d。，；：,.;:]|选|答案/u.test(name)) seen.set(name, (seen.get(name) ?? 0) + 1)
  }
  return [...seen].filter(([, times]) => times > 1).map(([name]) => name).sort((a, b) => b.length - a.length)
}
const withoutAccount = (text, accounts) => accounts.reduce((left, name) => left.replace(new RegExp(`${ACCOUNT.source}\\s*${name.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&')}`, 'gu'), ''), text).replace(WATERMARK, '').trim()
const BAR_TOKEN = /^[|_¦丨]+$/u
const ACCOUNT_CHARS = new Set('微信公众号')
// "英语参考答案第3页(共4页)" is a footer; "答案见教材第5页第二段" is a sentence that names a page, and "1-5 ABCDA 第3页共8页"
// has the answers beside it: before the page number only the name of the paper may stand.
const NAMES_PAGE = /第\d+页|共\d+页/u
const PAGE_NUMBER = /^(.*?)(?:第\d+页[,.·|/]?\(?共\d+页\)?|共\d+页[,.·|/]?\(?第\d+页\)?)$|^第\d+页$/u
const PAPER_NAME = /^(?=.*(?:答案|试[卷题]|英语|年级|高[一二三]))(?!.*(?:(?<!\d)\d{1,2}[-.]|[选填见][A-G]|[A-Z]{2}|[A-Z](?![a-z])))[\p{Script=Han}\d()《》·-]{2,30}$/u
const isFooter = key => {
  const match = PAGE_NUMBER.exec(key)
  return Boolean(match) && (!match[1] || PAPER_NAME.test(match[1]))
}
const atEdge = (box, height) => box.top < height * 0.12 || box.bottom > height * 0.88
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
function rereadRow(third, box, wanted, accounts, marked) {
  const inside = third.filter(word => {
    const [x, y] = [word.box.left + word.box.width / 2, word.box.top + word.box.height / 2]
    return x > box.left - 3 && x < box.right + 3 && y > box.top && y < box.bottom
  })
  const kept = matchingWords(inside, wanted, accounts, marked)
  return kept?.length ? joinTokens(kept.map(word => word.text)) : null
}

// The words of the first reading that spell what the second reads. Table rules may go; pieces of the watermark
// only where the second reading saw one, or a word it missed ("I like English") would go with them.
function matchingWords(words, wanted, accounts, marked) {
  const readings = [words, words.filter(word => !BAR_TOKEN.test(word.text))]
  if (marked) readings.push(readings[1].filter(word => !WATERMARK_TOKEN.test(word.text)))
  const spelled = kept => keyOf(joinTokens(kept.map(word => word.text)))
  const found = readings.find(kept => spelled(kept) === wanted)
  if (found || !marked || !accounts.length) return found ?? null
  // One run of words in the row may be the account, however the first reading spelled it.
  const marks = new Set([...`微信公众号:${keyOf(accounts.join(''))}`])
  for (let from = 0; from < words.length; from += 1) {
    for (let to = words.length; to > from; to -= 1) {
      const run = [...spelled(words.slice(from, to))]
      const kept = [...words.slice(0, from), ...words.slice(to)]
      if (run.filter(char => marks.has(char)).length * 2 >= run.length && spelled(kept) === wanted) return kept
    }
  }
  return null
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
      const stop = key === '.' && HAN.test(text) && /[A-Z”）)]/u.test(before) && [chars[index], b[at]?.char].includes('。')
      const chinese = stop || HAN.test(before) || (key !== '.' && /[”）】》]/u.test(chars[a[at - 1]?.index] ?? '') && HAN.test(after))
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
    .replace(/(?<=(?:^|[ ；，。：】])\d{1,2}\.)(?=[\p{L}(“【])/gu, ' ')
    .replace(/(?<=(?:^|[ ；，。】])[A-G]\.)(?=[\p{L}\d(“$£€])(?!\p{Lu}(?!\p{L}))/gu, ' ')
    .replace(/(?<=\p{Lu}\.\p{Lu}\.|[ap]\.m\.)(?=\p{Ll}{2})/gu, ' ')
    .replace(/(?<=\d\. [A-G]\.)(?=\p{L}(?!\.))/gu, ' ')
    .replace(/(?<=^\d{1,2}\. [A-G])(?=\p{Script=Han})/gu, ' ')
    .replace(/(?<=\d)—(?=\d)/gu, '-')
    .replace(/(?<=\d-\d{1,2})(?=[A-G]{2,}(?![A-Za-z]))/gu, ' ')
    .replace(/^(Text)(?=\d{1,2}$)/iu, '$1 ')
    .replace(/^((?:[MWQ]|Man|Woman)[:：])(?=[A-Z“])/u, '$1 ')
    .replace(/^(第[一二三四五]部分) ?(?=\p{Script=Han})/u, '$1 ')
    .trim()
}

// Between two letters a space decides which words are printed ("A post", "Apost"), after "3." whether it is a decimal.
function spacesDiffer(text, second) {
  const [a, b] = [keyed(text), keyed(second)]
  return a.some(({ key, index }, at) => at > 0 && ((/[A-Za-z]/u.test(key) && /[A-Za-z]/u.test(a[at - 1].key))
    || (at > 1 && /\d/u.test(key) && a[at - 1].key === '.' && /\d/u.test(a[at - 2].key)))
    && (index - a[at - 1].index > 1) !== (b[at].index - b[at - 1].index > 1))
}

// A hyphen to one reading and a dash to the other ("came-late", "came—late"); in number ranges it makes no difference.
function dashesDiffer(text, second) {
  const [a, b] = [keyed(text), keyed(second)]
  const hyphen = char => /[-‐‑]/u.test(char)
  return a.some(({ key, char }, at) => key === '-' && hyphen(char) !== hyphen(b[at].char)
    && !/\d/u.test(a[at - 1]?.key ?? '') && !/\d/u.test(a[at + 1]?.key ?? ''))
}

// The answer key itself: 「1-5 ABCCA」「56. to realize 57. are」「36. G」.
const KEY_ROW = /^(?:【?答案】?[:：]?\s*)?\d{1,2}\s*(?:[-~–—]\s*\d{1,2}\s*[:：.]?\s*[A-G]{2,}|[.．]\s*(?:[A-G](?![A-Za-z])|[A-Za-z’'()/ -]{1,40}(?:$|\d{1,2}\s*[.．])))/u
export const isKeyRow = text => KEY_ROW.test(text)

// A word no dictionary has, or one that both readings are known to make of another: "com" for "corn" (2021 新高考Ⅱ),
// "Figurelt" for "FigureIt".
function doubtful(printed, { known, common }) {
  const word = printed.replace(/n[’']t$|[’'](?:s|re|ve|ll|d|m)$/u, '')
  const plain = word.toLowerCase().replaceAll('’', "'")
  if (/^(?:ca|wo|sha|ai)$/u.test(word) && word !== printed) return false
  if (/^[a-z]/u.test(word) && !known(plain)) return true
  if (/^(?:thc|tbe|tne|thcy|thcre)$/u.test(plain)) return true
  // A capital may be a name, which no dictionary has: only what reads as a word gone wrong ("Shc", "Thequality").
  if (/^[A-Z][a-z]+$/u.test(word) && !known(plain) && ([...plain].some((letter, at) => letter === 'c' && common(`${plain.slice(0, at)}e${plain.slice(at + 1)}`))
    || common(/^(?:the|this|that|it|in|he|she|we|you|and|but)(?=(\w{3,}))/u.exec(plain)?.[1] ?? ''))) return true
  if ([...word].some((letter, at) => at > 1 && letter === 'l' && !known(plain) && known(plain.slice(0, at)) && common(`i${plain.slice(at + 1)}`))) return true
  return [['rn', 'm'], ['m', 'rn']].some(([from, to]) => [...plain.matchAll(new RegExp(from, 'gu'))]
    .some(({ index }) => common(plain.slice(0, index) + to + plain.slice(index + from.length))))
}

// Both make 「一」 of a dash between Chinese characters (「金属—原文」, 南开 2026 二模; 「整体—个体」) and 「已」 of 「己」. So a
// 「一」 is only taken as read inside a word it is known from, and not where that word may be the start of another.
const ONE_WORD = new RegExp([
  '第一', '统一', '唯一', '另一', '任一', '每一', '某一', '哪一', '这一', '那一', '万一', '十一', '之一', '逐一', '其一', '进一步', '(?<![菜名订清])单一', '(?<![合不相共认])同一', '高一(?=[年上下新学])',
  '一个(?![体性案别])', '一种(?![类族植子])', '一些', '一定(?![位义语性律])', '一样(?![本式])', '一般', '一起(?![因源点始初])', '一直(?![接觉译])', '一次(?![要序数])', '一步(?!骤)', '一切(?![题入])', '一旦',
  '一方面', '一致', '一位(?!置)', '一名(?![词字称])', '一家(?![庭长乡])', '一天(?![气才然空])', '一年(?![龄代])', '一篇(?!章)', '一段(?!落)', '一句(?![子意型式])', '一项(?!目)', '一条(?![件理])', '一件', '一部(?=[电小作影])',
  '一系列', '一本(?=[书关小])', '一点(?![明评])', '一场(?![景合地])', '一份', '一批(?![判评])', '一张', '一座', '一代(?!词)', '一片', '一只', '一封', '一遍', '一周', '一边', '一所', '一台', '一幅', '一层(?!次)', '一对(?=一)', '一节',
].join('|'), 'gu')
const WHOLE = /[整总全主]体一|总一/u
const LISTED = /^一、|范文一|[（(]一[）)]/gu
const SELF = /自[已巳]|[己巳]经|而[己巳]|[早不][己巳](?!所)/u

// Both readings can be right about a row that still needs eyes: a mark no draft should hold, a blank or an
// underlined phrase (neither reading reports lines), an answer range that does not count out, a word no dictionary has.
function rowState(text, box, rules, dictionary) {
  if (ACCOUNT.test(text) || text.replace(LISTED, '').replace(ONE_WORD, '').includes('一') || WHOLE.test(text) || /(?<![\d:.])1 am\b|(?<=[a-z] )1(?=, [a-z])|(?<![\p{L}\d])[1l|][’'](?:m|ve|ll|d)\b|(?<![\p{L}\d’'./])l(?![\p{L}\d’'./])/u.test(text) || SELF.test(text) || /‘(?![^‘]*’(?![\p{L}]))/u.test(text)) return 'odd'
  if (keyed(text).some(({ key }) => !EXPECTED.test(key)) || /--|\.\. ?\.(?!\.)|。\s*[.。]/u.test(text)) return 'odd'
  if (/(?:^|[a-z] )1(?=[ .,;!?]*(?:$| [A-Z]))|\b[I1l] m\b|(?<=[A-Za-z] )[b-hj-z](?= [a-z])/u.test(text) && !HAN.test(text) && !/^Text \d+$/u.test(text)) return 'odd'
  // "life…（这将决定" was "life.（" to both (湖南教研联盟 2026-04).
  if (/[a-z]\. ?[（(]\p{Script=Han}/u.test(text)) return 'odd'
  for (const [, from, to, letters] of text.matchAll(/(\d{1,2}) ?[-~–—] ?(\d{1,2})[:：.]? ?([A-G](?: ?[A-G])+)(?![A-Za-z])/gu)) {
    if (Number(to) - Number(from) + 1 !== letters.replaceAll(' ', '').length) return 'range'
  }
  if (/\d ?[-~–—] ?\d{1,2}[:：.]? ?(?=[A-Z\d]*[H-Z\d])(?=\d*[A-Z])[A-Z\d]{2,}(?![a-z])/u.test(text)) return 'range'
  // An O for a 0 or a D, an l for a 1: "l5 years", 「故选O」.
  if (/(?<![A-Za-z\d])[lIO]\d|\d[lO](?![A-Za-z])|[选填为案是][:：]? ?[08OlI](?![A-Za-z\d.%])|^\d{1,2}\. ?[08OlI](?![A-Za-z\d.])/u.test(text)) return 'odd'
  // A blank keeps its number; both readings drop the line under it.
  if (!isKeyRow(text) && (/_/u.test(text) || (/[a-z]{2}/u.test(text) && /(?<![\d$£€¥:,’/-]|\d\.)(?:[2-6]\d|\d)(?![\d%:,’/-]|\.\d|st\b|nd\b|rd\b|th\b)/u.test(text.replace(/[(（]\d{1,2}[)）]|^(?:\(?\d{1,2}[.)）]|\(?(?:Text|Para|Paragraph)\s*\d+)|\d+ (?:years?|months?|weeks?|days?|hours?|minutes?|seconds?|[ap]\.? ?m\b|people|percent)/giu, ''))
    && !HAN.test(text)))) return 'blank'
  if (/\/[^/\s][^/]*\//u.test(text)) return 'odd'
  const middle = (box.top + box.bottom) / 2
  if (!isKeyRow(text) && rules.some(rule => rule.top > middle && rule.top < box.bottom + 5
    && Math.min(rule.right, box.right) - Math.max(rule.left, box.left) > 0.8 * (rule.right - rule.left))) return 'underlined'
  if (dictionary && (text.match(/(?<![\p{Script=Latin}\d])\p{Script=Latin}{2,}(?:[’']\p{Script=Latin}+)*(?![\p{Script=Latin}\d])/gu) ?? []).some(word => doubtful(word, dictionary))) return 'word'
  return 'agrees'
}

/**
 * Words of the first reading that are no words: a column of speaker labels taken for one tall word (常州 2026-01).
 * It would tie the rows beside it together. The labels are in the second reading, so those rows go to a person.
 */
export function tallWords(words, second) {
  return words.filter(({ box }) => {
    const beside = second.filter(line => line.box.left < box.left + box.width + 5 && line.box.right > box.left
      && Math.min(line.box.bottom, box.top + box.height) - Math.max(line.box.top, box.top) > 0.6 * (line.box.bottom - line.box.top))
    return stacked(beside)
  })
}

// What the first reading makes of a rule or of the watermark where the second reads nothing. "English" may be print.
const strayMarks = words => {
  const text = words.map(word => word.text).join('')
  return words.every(word => BAR_TOKEN.test(word.text) || WATERMARK_TOKEN.test(word.text)) && !text.includes('_')
    && (words.every(word => BAR_TOKEN.test(word.text)) || new Set([...text].filter(char => ACCOUNT_CHARS.has(char))).size >= 3)
}

/**
 * One page. `words` are the numbered words of the trace, `second` the lines { text, score, box } of the second
 * reading in the same pixels. Every word ends up in exactly one row; `unseen` is what only the second reading saw.
 */
export function compareReadings({ words, second, third = [], width, height, rules = [], dictionary = null, accounts = [] }) {
  const lines = new Map()
  const tall = new Set(tallWords(words, second))
  for (const word of words) {
    if (tall.has(word)) continue
    if (!lines.has(word.line)) lines.set(word.line, [])
    lines.get(word.line).push(word)
  }
  const first = [...lines.values()].map(own => ({ words: own, box: union(own.map(word => edges(word.box))) }))
  const rows = [...tall].map(({ number, text, box }) => ({ words: [number], box: edges(box), first: text, second: '', state: 'furniture' }))
  const unseen = []
  for (const row of printedRows(first, second)) {
    const printed = row.second.map(line => line.text).join(' ')
    const secondText = withoutAccount(printed, accounts)
    const marked = keyOf(printed) !== keyOf(secondText)
    const wanted = keyOf(secondText)
    if (!row.first.length) {
      if (wanted) unseen.push({ text: secondText, box: union(row.second.map(line => line.box)) })
      continue
    }
    const own = row.first.flatMap(line => line.words)
    const base = { words: own.map(word => word.number), box: union([...row.first, ...row.second].map(line => line.box)),
      first: joinTokens(own.map(word => word.text)), second: secondText }
    let kept = row.second.length || strayMarks(own) ? matchingWords(own, wanted, accounts, marked || !row.second.length) : null
    if (kept && !kept.length && !own.some(word => word.text.includes('_'))) { rows.push({ ...base, state: 'furniture' }); continue }
    let reread = false
    let spelled = kept && joinTokens(kept.map(word => word.text))
    if ((!kept || spacesDiffer(spelled, secondText)) && row.second.length) {
      const again = rereadRow(third, base.box, wanted, accounts, marked)
      if (again) {
        spelled = again
        reread = !kept
        kept ??= own.filter(word => !BAR_TOKEN.test(word.text) && !(marked && WATERMARK_TOKEN.test(word.text)))
      }
    }
    if (stacked(row.first) || stacked(row.second)) { rows.push({ ...base, state: 'tangled' }); continue }
    if (!kept?.length) { rows.push({ ...base, state: 'differs' }); continue }
    // A bar or a line the second reading has not: "| want" is "I want", "____" a blank.
    const dropped = own.filter(word => !kept.includes(word) && BAR_TOKEN.test(word.text)).map(word => word.text).join('')
    if (/_/u.test(dropped) || (dropped && !reread && !HAN.test(secondText)) || dashesDiffer(spelled, secondText)) { rows.push({ ...base, state: 'differs' }); continue }
    if (spacesDiffer(spelled, secondText)) { rows.push({ ...base, state: 'spaces' }); continue }
    const text = settledText(spelled, secondText)
    const edge = atEdge(base.box, height) && NAMES_PAGE.test(wanted)
    if (edge && isFooter(wanted)) { rows.push({ ...base, state: 'furniture' }); continue }
    rows.push({ ...base, kept: kept.map(word => word.number), text, state: edge ? 'odd' : rowState(text, base.box, rules, dictionary) })
  }
  return { rows: rows.sort((a, b) => a.words[0] - b.words[0]), unseen }
}

/** Whether a page is one for a proofreader with the whole picture, and why; null when its rows can be settled one by one. */
export function wholePageReason({ rows, unseen, bars = [], rules = [], ink = [], height }) {
  if (bars.length >= 2 && rules.length >= 2) return '有表格'
  const inside = box => box.bottom > height * 0.09 && box.top < height * 0.93
  if (ink.some(inside)) return '有两套都没认的图或字'
  const missed = unseen.filter(({ text, box }) => !((atEdge(box, height) && isFooter(keyOf(text))) || (!inside(box) && !/[\p{L}]/u.test(text))))
  if (missed.length) return `第一套漏了 ${missed.length} 行`
  if (rows.some(row => row.state === 'tangled')) return '几行绞在一起'
  const cues = figureCues(rows.map(row => row.text ?? row.second).join('\n'))
  if (cues.length) return `文字提到图（${cues[0]}）`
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
