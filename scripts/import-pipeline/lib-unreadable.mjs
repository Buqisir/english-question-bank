// Print errors reported by those who read the whole paper anyway (BUB-754, Owner 2026-12-28): the
// independent solver, and the summary writer for the writing passages. They only report. The
// orchestrator judges every entry against the page or the recording before the lectures are written;
// the program keeps the list, checks that agreed changes really are in the text, and tells which
// changes leave the solver's work standing.
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { flat, typographic } from './lib-blind-solve-text.mjs'

export const UNREADABLE_VERDICTS = Object.freeze({
  our_error: '我们录错',
  source_misprint: '原卷印错',
  no_change: '不用改',
})
export const UNREADABLE_WHAT = [
  '要报的：词用错或拼错（印成了另一个真单词，或掉了词头、词尾而剩下的仍是真单词，也算）、漏词或多词、单复数、主谓一致、动词形式不对、句子缺成分；标点让句子不通的（两个整句只用逗号连着或中间没有标点、主语和谓语之间多逗号、插入语或同位语少一边逗号、引语后接某人 said 却用句号、问句用句号、该用破折号却印成连字符或反过来）；同一个人名地名前后写法不同；中文注释和英文对不上。',
  // Owner 2026-12-28: what the question writer meant by an option is hard to know, so options stay as printed.
  '选项（听力、阅读、完形、七选五都算）只报两种：拼错成不是词的，和明确的语法错。选项里的标点、空格、大小写、用词不顺、意思可疑都不报。',
  '不报的：只差空格、引号样式、英式美式拼写、口语里的省略和重复、只是不够地道但读得通的句子、因为挖了空才不完整的句子。',
].join('\n')

// What a reported quote may come from, one string per place.
const optionTexts = options => (options ?? []).map(option => option.text)
const placesOf = ({ text, options, questions = [] }) => [
  { place: null, text },
  ...optionTexts(options).map(value => ({ place: '选项', text: value })),
  ...questions.flatMap(({ stem, options: own }) => [{ place: '题干', text: stem }, ...optionTexts(own).map(value => ({ place: '选项', text: value }))]),
].filter(({ text: value }) => value)

export function unreadableProblems(groups, entries) {
  if (!Array.isArray(entries)) return ['缺少 unreadable 数组，没有读不通的地方就写 []']
  const texts = groups.map(group => flat(placesOf(group).map(({ text }) => text).join('\n')))
  return entries.flatMap((entry, index) => {
    const where = `unreadable 第 ${index + 1} 条`, quote = flat(entry?.quote)
    return [
      ...(quote.length < 8 || !texts.some(text => text.includes(quote)) ? [`${where} 的 quote 不是题面里的原话`] : []),
      ...['problem', 'suggestion'].filter(key => typeof entry?.[key] !== 'string' || !entry[key].trim()).map(key => `${where} 没写 ${key}`),
      ...(['high', 'medium', 'low'].includes(entry?.confidence) ? [] : [`${where} 的 confidence 要写 high、medium 或 low`]),
    ]
  })
}

export const groupOfQuote = (groups, quote) => groups.find(group => flat(placesOf(group.asked).map(({ text }) => text).join('\n')).includes(flat(quote)))

// ---------- the list ----------

const overlap = (left, right) => {
  const [short, long] = [flat(left), flat(right)].sort((a, b) => a.length - b.length)
  if (long.includes(short)) return 1
  let shared = 0
  for (let size = short.length - 1; size > 0 && !shared; size -= 1) {
    if (long.endsWith(short.slice(0, size)) || long.startsWith(short.slice(-size))) shared = size
  }
  return shared / short.length
}

// Adds what one reader reported. Reading the same file again adds nothing. Another reader's report of
// the same place joins the entry already there, with its own words kept in `also`.
export function addReports(entries, { group, reader, reports }) {
  for (const { quote, problem, suggestion, confidence } of reports) {
    const id = digestJson({ groupId: group.groupId, reader, quote: flat(quote), suggestion }).slice(7, 19)
    if (entries.some(entry => entry.id === id || entry.also.some(other => other.id === id))) continue
    const same = entries.find(entry => entry.groupId === group.groupId && entry.reader !== reader
      && overlap(entry.quote, quote) >= (entry.verdict ? 1 : 0.5))
    if (same) same.also.push({ id, reader, quote, problem, suggestion, confidence })
    else entries.push({ id, reader, groupId: group.groupId, section: group.asked.section, quote, problem, suggestion, confidence, also: [],
      verdict: null, reason: null, now: null, fixed: null, origin: null, owner: null, applied: null })
  }
}

// ---------- the verdicts ----------

// Dash kinds, spaces and commas count here, unlike in the solver's key: they are what gets corrected.
const exact = value => value.replace(/[‘’`]/gu, "'").replace(/[“”]/gu, '"').replace(/\s*[–—―]\s*/gu, '–').replace(/\s+/gu, ' ')
const occurrences = (text, part) => part ? text.split(part).length - 1 : 0

// Only marks, spacing or case differ. A mark inside a number or a word (2.45, its/it's) carries meaning,
// so changing it counts as changing the word.
const words = value => value.toLowerCase().replace(/[‘’`]/gu, "'").replace(/[–—―]/gu, '-')
  .replace(/(\d)\s*([.,:/-])\s*(?=\d)/gu, '$1$2')
  .replace(/((?<=\d)[.,:/-](?=\d)|(?<=\p{L})'(?=\p{L}))|[^\p{L}\p{N}]+/gu, (_, inside) => inside ?? '')
export const onlyMarks = (now, fixed) => words(now) === words(fixed)

// Where the change really is: `now` and `fixed` carry a few words around it.
function core(now, fixed) {
  let start = 0, end = 0
  while (start < Math.min(now.length, fixed.length) && now[start] === fixed[start]) start += 1
  while (end < Math.min(now.length, fixed.length) - start && now.at(-1 - end) === fixed.at(-1 - end)) end += 1
  return { start, length: now.length - end - start }
}

const NO_ORIGIN = '没找到出处'
const originOf = origin => typeof origin === 'string' && (origin.trim() === NO_ORIGIN || /^https?:\/\/\S+$/u.test(origin.trim())) ? origin.trim() : null

const NEAR_BLANK = 25
// What a change could alter for the solver: a stem, an option, a blank beside it, a line an answer rests
// on. `asked` still has the old wording.
function touches(asked, { now, fixed }, quotes) {
  const [old, text] = [typographic(now), typographic(asked.text)]
  const at = text.indexOf(old)
  const hits = new Set(placesOf(asked).filter(({ place, text: value }) => place && typographic(value).includes(old)).map(({ place }) => place))
  if (at === -1) return [...hits]
  const { start, length } = core(old, typographic(fixed))
  const from = at + start, to = from + length
  for (const [, number] of text.slice(Math.max(0, from - NEAR_BLANK), to + NEAR_BLANK).matchAll(/__(\d+)__/gu)) hits.add(`第 ${number} 空旁`)
  const all = flat(text), left = flat(text.slice(0, from)).length - 1, right = flat(text.slice(0, to)).length + 1
  for (const { id, quote } of quotes) {
    const part = flat(quote)
    for (let index = all.indexOf(part); part && index !== -1; index = all.indexOf(part, index + 1)) {
      if (index < right && index + part.length > left) hits.add(`${id} 的依据`)
    }
  }
  return [...hits]
}

// Reads the orchestrator's verdicts against the text as it is now. Each entry gets `state`: open (with
// `fault` when what was written does not hold), to_fix, fixed, waiting (a misprint whose words only the
// Owner may change) or no_change.
export function settleEntries(entries, { groups, quotesOf }) {
  const byId = new Map(groups.map(group => [group.groupId, group]))
  let latest = Math.max(0, ...entries.map(entry => entry.applied ?? 0))
  const settle = entry => {
    const open = fault => ({ state: 'open', fault })
    const { verdict, reason, now, fixed, origin, owner } = entry
    if (!verdict) return open(null)
    if (!Object.hasOwn(UNREADABLE_VERDICTS, verdict)) return open(`verdict 只能写 ${Object.keys(UNREADABLE_VERDICTS).join('、')}`)
    if (typeof reason !== 'string' || !reason.trim()) return open('没写 reason')
    if (verdict === 'no_change') return { state: 'no_change', applied: null, touches: [] }
    if (![now, fixed].every(value => typeof value === 'string' && value.trim())) return open('要写 now（现在的原话）和 fixed（改成什么），前后各带几个词')
    const group = byId.get(entry.groupId)
    if (!group) return open('这一组已经不在卷里，核对后写 no_change 和原因')
    const [before, after] = [exact(now), exact(fixed)]
    if (before === after) return open('now 和 fixed 只差引号或破折号的写法，写 no_change')
    const marksOnly = onlyMarks(now, fixed)
    // Grammar alone guesses wrong: "He counts a practice" lost the head of "recounts", not a word after it.
    if (verdict === 'source_misprint' && !marksOnly && !originOf(origin)) return open(`动字母或词的，先联网搜原句找原文出处，把链接写进 origin；找不到就写「${NO_ORIGIN}」`)
    const places = placesOf(group.asked).map(({ text }) => exact(text))
    const nowThere = places.reduce((sum, text) => sum + occurrences(text, before), 0)
    // A word added at the edge leaves the old wording inside the new one.
    const done = places.some(text => text.includes(after)) && (!nowThere || after.includes(before))
    // Options keep the marks, spacing and case the paper printed (Owner 2026-12-28); our own slips are still put right.
    const inOption = placesOf(group.asked).some(({ place, text }) => place === '选项' && [before, after].some(value => exact(text).includes(value)))
      && ![before, after].some(value => exact(group.asked.text).includes(value))
    if (verdict === 'source_misprint' && marksOnly && inOption) return open('选项里原卷就这样印的标点、空格、大小写不改，写 no_change')
    const allowed = verdict === 'our_error' || marksOnly || Boolean(typeof owner === 'string' && owner.trim())
    if (done && !allowed) return open('原卷印错又要动字母或词的，Owner 点头前不能改；已点头就把他的原话写进 owner，没有就把题面改回去')
    if (done) return { state: 'fixed', marksOnly, applied: entry.applied ?? (latest += 1) }
    if (!nowThere) return open('now 和 fixed 都不在现在的题面里，照现在的原话重写')
    if (nowThere > 1) return open('now 在这一组里不止一处，前后多带几个词')
    return { state: allowed ? 'to_fix' : 'waiting', marksOnly, applied: null, touches: touches(group.asked, entry, quotesOf(group)) }
  }
  return entries.map(entry => ({ ...entry, fault: null, ...settle(entry) }))
}

// Undoes the recorded changes of one group, latest first, and yields the wording before each. It stops at
// a change the solver could have answered differently after, so an older attempt is never revived past it.
// A summary hangs on no question: with `quotes` null every recorded change is undone.
export function* earlierTexts(asked, entries, quotes) {
  let text = typographic(asked.text)
  for (const { now, fixed } of entries.filter(entry => entry.applied).sort((left, right) => right.applied - left.applied)) {
    const [old, current] = [typographic(now), typographic(fixed)]
    if (old === current) continue
    // A corrected stem or option is not in the text; whether it matters shows in the digest.
    if (!text.includes(current)) continue
    if (occurrences(text, current) !== 1) return
    text = text.replace(current, () => old)
    if (occurrences(text, old) !== 1) return
    if (quotes && touches({ ...asked, text }, { now, fixed }, quotes).length) return
    yield text
  }
}

// ---------- the report ----------

export const unreadableCounts = settled => {
  const count = test => settled.filter(test).length
  return {
    reported: settled.length,
    ourError: count(({ verdict }) => verdict === 'our_error'),
    sourceMisprint: count(({ verdict }) => verdict === 'source_misprint'),
    noChange: count(({ verdict }) => verdict === 'no_change'),
    fixed: count(({ state }) => state === 'fixed'),
    waiting: count(({ state }) => state === 'waiting'),
    unfinished: count(({ state }) => ['open', 'to_fix'].includes(state)),
  }
}

export const unreadableSentence = ({ ourError, sourceMisprint, noChange, waiting, unfinished }) =>
  `我们录错 ${ourError} 处，原卷印错 ${sourceMisprint} 处（其中 ${waiting} 处要动字母或词，等 Owner 点头），不用改 ${noChange} 处`
  + (unfinished ? `，还有 ${unfinished} 处没处理完` : '')

// A place the solver's answer may hang on is told apart, for the Owner decides those one by one.
export const waitingLine = ({ section, now, fixed, reason, origin, touches: hits }) =>
  `${hits?.length ? `【${hits.join('、')}】` : ''}${section}：${now} → ${fixed}（${reason}；${originOf(origin) === NO_ORIGIN ? `${NO_ORIGIN}，改法是推断` : `出处 ${origin}`}）`

// What stops the paper before the lectures are written, as { message, details }, or null.
export function unreadableStop(settled, { file, paperId, resume }) {
  const open = settled.filter(({ state }) => state === 'open'), toFix = settled.filter(({ state }) => state === 'to_fix')
  if (open.length) {
    return { message: `通读的人报了 ${open.length} 处原文读不通，逐条核对后在 ${file} 写 verdict 和 reason：`
      + `${Object.entries(UNREADABLE_VERDICTS).map(([key, text]) => `${key}（${text}）`).join('、')}。`
      + '听力原文对录音稿，听力题目和笔试对原页图，不凭语感定。前两种还要写 now（现在的原话，前后带几个词）和 fixed（改成什么）。'
      + `原卷印错又要动字母或词的，先联网搜原句，把原文出处的链接写进 origin，照原文定改法；找不到就写「${NO_ORIGIN}」。`
      + '选项里原卷就这样印的，只有拼错成不是词的和明确的语法错才算印错，标点、空格、大小写和用词一律 no_change。'
      + `写完重跑 ${resume}，它会说哪些现在就改、哪些等 Owner。\n${open.map(({ id, section, quote, problem, suggestion, confidence, also, fault }) =>
        `- ${id} ${section}「${quote}」${problem}；建议 ${suggestion}（${confidence}）${fault ? `。上次写的不对：${fault}` : ''}${also.map(other => `；另一位：${other.problem}，建议 ${other.suggestion}`).join('')}`).join('\n')}`,
    details: { resume, writeTo: file } }
  }
  if (toFix.length) {
    return { message: `这 ${toFix.length} 处现在就改校对底稿（我们录错的，和只差空格、标点、大小写的），改完运行 after-proofread ${paperId} --redo-from compile，再照 next.json 往下走。`
      + `没碰到题干、选项、填空处旁和答案依据的，独立做题不用重做。\n${toFix.map(({ id, section, now, fixed, touches: hits }) =>
        `- ${id} ${section}：${now} → ${fixed}${hits?.length ? `（碰到${hits.join('、')}，这一组会重做）` : ''}`).join('\n')}`,
    details: { resume: null } }
  }
  return null
}
