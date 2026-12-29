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
  // Owner 2026-12-28: slips of printing and copying are put right; how well the writer or the question setter wrote is left alone.
  '选项（听力、阅读、完形、七选五都算）只报：拼错、错成形近的另一个真词、明确的语法错、形近写错的人名地名、标点（含漏句号）、大小写。选项里的漏词、多词、事实和数字不报。',
  '不报的：只差空格、引号样式、英式美式拼写、口语里的省略和重复、用词搭配不当、只是不够地道但读得通的句子、因为挖了空才不完整的句子。',
].join('\n')

// Every place an error may be in. `ref` names it: text, a stem as Q41, an option as Q41.A. The options of a
// seven-choices bank belong to all its questions, so any of their ids will do.
const placesOf = ({ text, options, questions = [] }) => [
  { ref: 'text', place: null, text },
  ...(options ?? []).map(option => ({ ref: `${questions[0]?.id}.${option.label}`, bank: option.label, place: '选项', text: option.text })),
  ...questions.flatMap(({ id, stem, options: own }) => [{ ref: id, place: '题干', text: stem },
    ...(own ?? []).map(option => ({ ref: `${id}.${option.label}`, place: '选项', text: option.text }))]),
].filter(({ text: value }) => value)
const placeAt = (asked, at) => placesOf(asked).find(({ ref, bank }) => ref === at
  || (bank && (asked.questions ?? []).some(({ id }) => `${id}.${bank}` === at)))
const wholeOf = asked => flat(placesOf(asked).map(({ text }) => text).join('\n'))

export function unreadableProblems(groups, entries) {
  if (!Array.isArray(entries)) return ['缺少 unreadable 数组，没有读不通的地方就写 []']
  return entries.flatMap((entry, index) => {
    const where = `unreadable 第 ${index + 1} 条`, quote = flat(entry?.quote), at = entry?.at ?? null
    const found = quote && groupOfQuote(groups.map(asked => ({ asked })), entry.quote, at)
    return [
      ...(!found ? [`${where} 的 quote 不是${at ? ` ${at} 里` : '题面里'}的原话`]
        : quote.length < 8 && !at ? [`${where} 的 quote 太短，多抄几个词；题干或选项里的写上 at（题干 Q41，选项 Q41.A）`] : []),
      ...['problem', 'suggestion'].filter(key => typeof entry?.[key] !== 'string' || !entry[key].trim()).map(key => `${where} 没写 ${key}`),
      ...(['high', 'medium', 'low'].includes(entry?.confidence) ? [] : [`${where} 的 confidence 要写 high、medium 或 low`]),
    ]
  })
}

export const groupOfQuote = (groups, quote, at = null) => groups.find(({ asked }) => {
  const place = at && at !== 'text' ? placeAt(asked, at) : null
  return at && at !== 'text' ? Boolean(place) && flat(place.text).includes(flat(quote)) : wholeOf(asked).includes(flat(quote))
})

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
// the same place joins the entry already there, with its own words kept in `also`. Once an entry is judged,
// only the same suggestion joins it: a different one is a new question, whatever words it quotes.
export function addReports(entries, { group, reader, reports }) {
  for (const { quote, at = null, problem, suggestion, confidence } of reports) {
    const id = digestJson({ groupId: group.groupId, reader, quote: flat(quote), suggestion, ...(at ? { at } : {}) }).slice(7, 19)
    if (entries.some(entry => entry.id === id || entry.also.some(other => other.id === id))) continue
    const same = entries.find(entry => entry.groupId === group.groupId && entry.reader !== reader && (at ?? 'text') === (entry.at ?? 'text')
      && overlap(entry.quote, quote) >= 0.5 && (!entry.verdict || flat(entry.suggestion) === flat(suggestion)))
    if (same) same.also.push({ id, reader, quote, problem, suggestion, confidence })
    else entries.push({ id, reader, groupId: group.groupId, section: group.asked.section, at, quote, problem, suggestion, confidence, also: [],
      verdict: null, reason: null, now: null, fixed: null, origin: null, owner: null, applied: null })
  }
}

// ---------- the verdicts ----------

// Dash kinds, spaces and commas count here, unlike in the solver's key: they are what gets corrected.
const exact = value => value.replace(/[‘’`]/gu, "'").replace(/[“”]/gu, '"').replace(/\s*[–—―]\s*/gu, '–').replace(/\s+/gu, ' ')
// Where the wording stands as whole words: "form" is not in "information". Chinese has no gaps between words.
function positions(text, part) {
  if (!part) return []
  const wordy = value => /(?!\p{Script=Han})[\p{L}\p{N}]/u.test(value ?? '')
  const found = []
  for (let index = text.indexOf(part); index !== -1; index = text.indexOf(part, index + 1)) {
    const cutsWord = (wordy(part[0]) && wordy(text[index - 1])) || (wordy(part.at(-1)) && wordy(text[index + part.length]))
    if (!cutsWord) found.push(index)
  }
  return found
}
const occurrences = (text, part) => positions(text, part).length

// Only marks, spacing or case differ. A mark inside a number or a word (2.45, its/it's) carries meaning, and
// so does any sign that is not plain punctuation ($, %, +, a minus): changing it counts as changing the word.
const words = value => value.toLowerCase().replace(/[‘’`]/gu, "'").replace(/[–—―]/gu, '-')
  .replace(/(\d)\s*([.,:/-])\s*(?=\d)/gu, '$1$2')
  .replace(/((?<=\d)[.,:/-](?=\d)|(?<=\p{L})'(?=\p{L})|(?<![\p{L}\p{N}])-(?=\d))|[\s.,;:!?'"“”()[\]…、，。；：！？（）《》-]+/gu, (_, inside) => inside ?? '')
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
function touches(asked, { now, fixed, at }, quotes) {
  const named = at && at !== 'text' ? placeAt(asked, at) : null
  if (named) return [named.place]
  const [old, text] = [typographic(now), typographic(asked.text)], { start, length } = core(old, typographic(fixed))
  const hits = new Set(), all = flat(text)
  for (const index of positions(text, old)) {
    const from = index + start, to = from + length
    for (const blank of text.matchAll(/__(\d+)__/gu)) {
      if (blank.index - to <= NEAR_BLANK && from - blank.index - blank[0].length <= NEAR_BLANK) hits.add(`第 ${blank[1]} 空旁`)
    }
    const left = flat(text.slice(0, from)).length - 1, right = flat(text.slice(0, to)).length + 1
    for (const { id, quote } of quotes) {
      const part = flat(quote)
      for (let place = all.indexOf(part); part && place !== -1; place = all.indexOf(part, place + 1)) {
        if (place < right && place + part.length > left) hits.add(`${id} 的依据`)
      }
    }
  }
  return [...hits]
}

const AT = '题干或选项里的写 at（题干 Q41，选项 Q41.A，正文 text）'
// Finds the one place a verdict speaks of and whether it is changed there yet: { ref, done } or { fault }.
function locate(asked, at, before, after) {
  const measure = place => {
    const text = exact(place.text), done = occurrences(text, after)
    // A word added at the edge leaves the old wording inside the new one.
    return { ...place, done, left: Math.max(0, occurrences(text, before) - done * occurrences(after, before)) }
  }
  const named = at ? placeAt(asked, at) : null
  if (at && !named) return { fault: `at 写的 ${at} 不在这一组，${AT}` }
  const known = places => places.some(({ done, left }) => done || left)
  const places = (named ? [named] : placesOf(asked)).map(measure)
  // Never looked for elsewhere: the same letters in another place are another matter.
  if (named && !known(places)) return { fault: `now 和 fixed 都不在 ${at} 里${at === 'text' ? '' : `（那里现在是「${named.text}」）`}，照现在的原话重写，位置写错了就改 at` }
  if (!known(places)) return { fault: 'now 和 fixed 都不在现在的题面里，照现在的原话重写' }
  const left = places.filter(place => place.left), here = left.length ? left : places.filter(({ done }) => done)
  if (here.length > 1 || here[0].left > 1) return { fault: `now 在这一组里不止一处：正文里的前后多带几个词，${AT}` }
  return { ref: here[0].ref, done: !left.length }
}

// The one place that says which changes need no word from the Owner (2026-12-28): what we copied wrong, and
// marks, spacing and case. A printed letter or word, missing and extra words included, waits for them.
const mayChange = ({ verdict, marksOnly, owner }) => verdict === 'our_error' || marksOnly || Boolean(typeof owner === 'string' && owner.trim())

// Reads the orchestrator's verdicts against the text as it is now. Each entry gets `state`: open (with
// `fault` when what was written does not hold), to_fix, fixed, waiting (a misprint whose words only the
// Owner may change) or no_change.
export function settleEntries(entries, { groups, quotesOf }) {
  const byId = new Map(groups.map(group => [group.groupId, group]))
  let latest = Math.max(0, ...entries.map(entry => entry.applied ?? 0))
  const settle = entry => {
    const open = fault => ({ state: 'open', fault })
    const { verdict, reason, now, fixed, origin, owner, at } = entry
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
    const { ref, done, fault } = locate(group.asked, at, before, after)
    if (fault) return open(fault)
    const allowed = mayChange({ verdict, marksOnly, owner })
    if (done && !allowed) return open('原卷印错又要动字母或词的，Owner 点头前不能改；已点头就把他的原话写进 owner，没有就把题面改回去')
    if (done) return { state: 'fixed', at: ref, marksOnly, applied: entry.applied ?? (latest += 1) }
    return { state: allowed ? 'to_fix' : 'waiting', at: ref, marksOnly, applied: null, touches: touches(group.asked, { now, fixed, at: ref }, quotesOf(group)) }
  }
  return entries.map(entry => ({ ...entry, fault: null, ...settle(entry) }))
}

// Undoes the recorded changes of one group, latest first, and yields the wording before each. It stops at
// a change the solver could have answered differently after, so an older attempt is never revived past it.
// A summary hangs on no question: with `quotes` null every recorded change is undone.
export function* earlierTexts(asked, entries, quotes) {
  let text = typographic(asked.text)
  for (const { now, fixed } of entries.filter(entry => entry.applied && (!entry.at || entry.at === 'text')).sort((left, right) => right.applied - left.applied)) {
    const [old, current] = [typographic(now), typographic(fixed)]
    if (old === current) continue
    // A corrected stem or option is not in the text; whether it matters shows in the digest.
    if (!text.includes(current)) continue
    const [index, second] = positions(text, current)
    if (index === undefined || second !== undefined) return
    text = text.slice(0, index) + old + text.slice(index + current.length)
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

const spot = at => at && at !== 'text' ? ` ${at}` : ''

// A place the solver's answer may hang on is told apart, for the Owner decides those one by one.
export const waitingLine = ({ section, at, now, fixed, reason, origin, touches: hits }) =>
  `${hits?.length ? `【${hits.join('、')}】` : ''}${section}${spot(at)}：${now} → ${fixed}（${reason}；${originOf(origin) === NO_ORIGIN ? `${NO_ORIGIN}，改法是推断` : `出处 ${origin}`}）`

// What stops the paper before the lectures are written, as { message, details }, or null.
export function unreadableStop(settled, { file, paperId, resume }) {
  const open = settled.filter(({ state }) => state === 'open'), toFix = settled.filter(({ state }) => state === 'to_fix')
  if (open.length) {
    return { message: `通读的人报了 ${open.length} 处原文读不通，逐条核对后在 ${file} 写 verdict 和 reason：`
      + `${Object.entries(UNREADABLE_VERDICTS).map(([key, text]) => `${key}（${text}）`).join('、')}。`
      + '听力原文对录音稿，听力题目和笔试对原页图，不凭语感定。前两种还要写 now（现在的原话，前后带几个词）和 fixed（改成什么）；题干或选项里的短词还要写 at（如 Q41、Q41.A）。'
      + `原卷印错又要动字母或词的，先联网搜原句，把原文出处的链接写进 origin，照原文定改法；找不到就写「${NO_ORIGIN}」。`
      + '用词搭配不当是出题人和写作者自己的水平，写 no_change；选项里的漏词、多词、事实和数字也是。'
      + `写完重跑 ${resume}，它会说哪些现在就改、哪些等 Owner。\n${open.map(({ id, section, at, quote, problem, suggestion, confidence, also, fault }) =>
        `- ${id} ${section}${spot(at)}「${quote}」${problem}；建议 ${suggestion}（${confidence}）${fault ? `。上次写的不对：${fault}` : ''}${also.map(other => `；另一位：${other.problem}，建议 ${other.suggestion}`).join('')}`).join('\n')}`,
    details: { resume, writeTo: file } }
  }
  if (toFix.length) {
    return { message: `这 ${toFix.length} 处现在就改校对底稿（我们录错的，和只差空格、标点、大小写的），改完运行 after-proofread ${paperId} --redo-from compile，再照 next.json 往下走。`
      + `没碰到题干、选项、填空处旁和答案依据的，独立做题不用重做。\n${toFix.map(({ id, section, at, now, fixed, touches: hits }) =>
        `- ${id} ${section}${spot(at)}：${now} → ${fixed}${hits?.length ? `（碰到${hits.join('、')}，这一组会重做）` : ''}`).join('\n')}`,
    details: { resume: null } }
  }
  return null
}
