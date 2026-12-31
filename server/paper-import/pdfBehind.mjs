// BUB-766: a revision that only fixes typos in passage text may go live before its PDFs are typeset again.
// This file decides that, from the content before and after, and never from what a change sheet says about itself.
// Everything that is not named here is locked, so a new field starts out as "needs its PDFs first".
import { digestJson } from '../../shared/paper-canonical/stable.mjs'

// Per-version identities and digests that follow from the text; they carry no content of their own.
const DERIVED = [
  /^consumption\.(?:sourceAssetVersion|sourceAssetDigest)$/u,
  /^consumption\.listeningAudio\.url$/u,
  /^consumption\.selections\[\d+\]\.projectedOccurrenceDigests\[\d+\]\.digest$/u,
  /^paperAsset\.paper\.assetVersion$/u,
  // Which OCR capture a figure was cut from; the figure's own bytes stay locked by their digest.
  /^consumption\.(?:selections\[\d+\]\.projectedOccurrences\[\d+\]\.media|mediaArtifacts)\[\d+\]\.sourceArtifactRef\.captureId$/u,
]
const PASSAGE = /^paperAsset\.content\.groups\.(.+)\.passage\.paragraphs\[(\d+)\]\.text$/u
// The same passage, as the pages read it.
const PASSAGE_COPY = /^consumption\.selections\[\d+\]\.projectedOccurrences\[\d+\]\.(?:content\.)?blocks\[\d+\]\.inlines\[\d+\]\.text$/u
// Lectures that quote the passage. Listening lectures hold the transcript and writing lectures the model essays.
const LECTURE = /^analysisSidecars\.(?:reading-choice|seven-choices|cloze|grammar-fill)-analysis-v\d+\.json\./u
const OFFSET = /\.(?:start|end)$/u
// The continuation passage once more, joined; its given opening lines and the model essay are separate fields and stay locked.
const CONTINUATION = /^paperAsset\.content\.writingTasks\.(.+)\.materialText$/u
const CONTINUATION_COPY = /^consumption\.selections\[\d+\]\.projectedOccurrences\[\d+\]\.material\.blocks\[\d+\]\.inlines\[\d+\]\.text$/u
const PASSAGE_GROUP_TYPES = new Set(['reading', 'sevenChoices', 'cloze', 'grammarFill'])
export const PDF_BEHIND_SCHEMA = 'paper-pdf-behind-v1'
export const pdfFollowsEnabled = (env = process.env) => env.EQB_PDF_FOLLOWS === '1'
export const PDF_BEHIND_LIMITS = Object.freeze({ lettersPerEdit: 3, editsPerPaper: 40 })
const NUMBER_WORDS = '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|billion|trillion|dozen)'
const NUMBER = new RegExp(`^(?:\\p{N}.*|${NUMBER_WORDS}s?)$`, 'iu')
// Words that a one-letter slip turns into another fact. An edit that touches one is never taken for a typo.
const FACT_WORD = new RegExp(`^(?:${[
  "not|no|nor|never|none|nobody|nothing|nowhere|neither|cannot|without|hardly|scarcely|barely|rarely|seldom|.*n['’]t",
  `${NUMBER_WORDS}(?:s|fold)?|(?:twen|thir|for|fif|six|seven|eigh|nine)ties`,
  '(?:third|four|fif|six|seven|eigh|nin|ten|eleven|twelf|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)tie|hundred|thousand|million)ths?|first|second|thirds?|once|twice|thrice|half|halves|quarters?|double|triple|single|both',
  'all|any|every|each|some|few|fewer|fewest|little|less|least|many|much|more|most|only|over|under|above|below|before|after',
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun',
  '[ap]m|ad|bc|[ivxlc]{2,}',
].join('|')})$`, 'iu')
const NEGATIVE_PREFIXES = ['un', 'in', 'im', 'il', 'ir', 'dis', 'non', 'mis']
// Letters, digits, spacing and ordinary punctuation aside, every mark says something of its own: × ÷ < > → √ ° $ € _.
const signs = text => text.replace(/[\p{L}\p{M}\p{N}\p{Cf}\s,.;:!?'"‘’“”…·—–‒―‐‑−()[\]，。；：！？、（）《》「」【】-]+/gu, '')

// Digits with the marks that belong to them, so 1.5 → 15 and -5 → 5 count as a changed number; spacing never does.
const numbers = text => (text.replace(/\s+/gu, '').match(/[-−–+.,:：$£€¥]?\p{N}+(?:[.,:：/\-−–]\p{N}+)*[%％‰°]?/gu) ?? []).join(' ')

const WORD = /__\d+__|\p{Script=Han}+|[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*|\p{N}+/gu

function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]))
    previous = row
  }
  return previous[b.length]
}

// Where two texts differ, one entry for each stretch between two words that both keep. `words` are the words of the
// stretch on either side, empty when only punctuation or spacing moved; `next` and `previous` are the words kept beside it.
function stretches(before, after) {
  const a = [...before.matchAll(WORD)], b = [...after.matchAll(WORD)]
  let head = 0, tail = 0
  while (head < a.length && head < b.length && a[head][0] === b[head][0]) head++
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail][0] === b[b.length - 1 - tail][0]) tail++
  const kept = Array.from({ length: head }, (_, index) => [index, index])
  const height = a.length - tail - head, width = b.length - tail - head
  const table = Array.from({ length: height + 1 }, () => new Uint16Array(width + 1))
  const same = (i, j) => a[head + i][0] === b[head + j][0]
  for (let i = height - 1; i >= 0; i--) for (let j = width - 1; j >= 0; j--) table[i][j] = same(i, j) ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
  for (let i = 0, j = 0; i < height && j < width;) {
    if (same(i, j)) kept.push([head + i++, head + j++])
    else if (table[i + 1][j] >= table[i][j + 1]) i++
    else j++
  }
  for (let index = tail; index > 0; index--) kept.push([a.length - index, b.length - index])
  kept.push([a.length, b.length])
  const out = []
  let [i, j] = [-1, -1]
  const end = (list, at) => at < 0 ? 0 : list[at].index + list[at][0].length
  const start = (list, at, text) => at < list.length ? list[at].index : text.length
  for (const [nextI, nextJ] of kept) {
    const from = [end(a, i), start(a, nextI, before)], to = [end(b, j), start(b, nextJ, after)]
    if (before.slice(...from) !== after.slice(...to)) out.push({ from, to, words: [a.slice(i + 1, nextI).map(word => word[0]), b.slice(j + 1, nextJ).map(word => word[0])],
      previous: a[i]?.[0] ?? '', next: a[nextI]?.[0] ?? '' })
    ;[i, j] = [nextI, nextJ]
  }
  return out
}

// Taking a negative prefix on or off explains the edit better than a slip of letters does.
const negated = (a, b) => NEGATIVE_PREFIXES.some(prefix => a.startsWith(prefix) && !b.startsWith(prefix) && distance(a.slice(prefix.length), b) < distance(a, b))

// Why one passage string is more than a typo fix, or null.
export function beyondTypo(before, after) {
  if (numbers(before) !== numbers(after)) return `动了数字：${numbers(before)} → ${numbers(after)}`
  for (const { from: was, to: is, words: [old, now], previous, next } of stretches(before, after)) {
    const [mark, marked] = [signs(before.slice(...was)), signs(after.slice(...is))]
    if (mark !== marked) return `动了符号：${mark} → ${marked}`
    if (old.join(' ') === now.join(' ')) continue
    const [from, to] = [old.join(' '), now.join(' ')], [x, y] = [old, now].map(list => list.join('').toLowerCase())
    if (!from || !to) return `多了或少了词：${from || to}`
    if (/[\p{N}\p{Script=Han}]/u.test(from + to)) return `动了空号、数字或中文：${from} → ${to}`
    if (from.toLowerCase() === to.toLowerCase()) continue
    if ([...old, ...now].some(word => FACT_WORD.test(word))) return `动了否定、数量或时间的词：${from} → ${to}`
    if (x === y) continue
    if ([previous, next].some(word => NUMBER.test(word))) return `动了紧挨着数字的词：${from} → ${to}`
    if (x.length === 1 && y.length === 1) return `单个字母换了：${from} → ${to}`
    const pairs = old.length === now.length ? old.map((word, index) => [word.toLowerCase(), now[index].toLowerCase()]) : [[x, y]]
    if (pairs.some(([p, q]) => negated(p, q) || negated(q, p))) return `动了否定的前缀：${from} → ${to}`
    if (distance(x, y) > PDF_BEHIND_LIMITS.lettersPerEdit) return `一处改动超过 ${PDF_BEHIND_LIMITS.lettersPerEdit} 个字母：${from} → ${to}`
  }
  return null
}

// The smallest pieces replaced to get from one text to the other, whole words at least: where, what, and what stands
// on either side up to the nearest kept word.
function replacements(before, after) {
  const pieces = text => text.match(/__\d+__|\p{Script=Han}+|[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*|\p{N}+|./gsu) ?? []
  return stretches(before, after).map(({ from: [at, end], to: [toAt, toEnd], previous, next }) => {
    const x = pieces(before.slice(at, end)), y = pieces(after.slice(toAt, toEnd))
    let head = 0, tail = 0
    while (head < x.length && head < y.length && x[head] === y[head]) head++
    while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++
    const lead = x.slice(0, head).join(''), rest = x.slice(x.length - tail).join('')
    return { at: at + lead.length, toAt: toAt + lead.length, from: x.slice(head, x.length - tail).join(''), to: y.slice(head, y.length - tail).join(''),
      left: previous + lead, right: rest + next }
  })
}

// Whether `after` is `before` with some of the passage's own replacements made and not one character else changed.
// A replaced word may stand anywhere; where only punctuation or spacing was replaced, the words beside it must be the
// passage's: on both sides, or on one with the quotation ending at the other.
function onlyReplaced(before, after, edits) {
  const wordAt = index => index >= 0 && index < before.length && /[\p{L}\p{M}\p{N}_]/u.test(before[index])
  const opens = at => at === 0 || /["'“‘]/u.test(before[at - 1])
  const closes = at => at === before.length || /["'”’]/u.test(before[at])
  const fits = ({ from, left, right, word }, at) => {
    const end = at + from.length
    if (!before.startsWith(from, at)) return false
    if (word) return !wordAt(at - 1) && !wordAt(end)
    const known = [Boolean(left) && at >= left.length && before.startsWith(left, at - left.length) && !(wordAt(at - left.length) && wordAt(at - left.length - 1)),
      Boolean(right) && before.startsWith(right, end) && !(wordAt(end + right.length - 1) && wordAt(end + right.length))]
    return (known[0] && (known[1] || closes(end))) || (known[1] && opens(at))
  }
  const candidates = edits.map(edit => ({ ...edit, word: /[\p{L}\p{N}]/u.test(edit.from) }))
  const reached = Array.from({ length: before.length + 1 }, () => new Set())
  reached[0].add(0)
  for (let at = 0; at <= before.length; at++) {
    if (!reached[at].size) continue
    const nearby = candidates.filter(edit => fits(edit, at))
    // What is put in between two characters is put there once.
    const here = new Set(reached[at])
    for (const to of reached[at]) for (const edit of nearby) if (after.startsWith(edit.to, to)) (edit.from ? reached[at + edit.from.length] : here).add(to + edit.to.length)
    if (at === before.length) return here.has(after.length)
    for (const to of here) if (before[at] === after[to]) reached[at + 1].add(to + 1)
  }
  return false
}

// Where a position of a text may stand once the text was replaced as given; none inside a replaced piece.
function moved(position, edits) {
  let shift = 0
  for (const { at, from, to } of edits) {
    if (position < at) break
    if (position === at) return from ? [at + shift] : [at + shift, at + shift + to.length]
    if (position < at + from.length) return []
    shift += to.length - from.length
  }
  return [position + shift]
}

function differences(a, b, where, out, owners) {
  if (Object.is(a, b)) return
  const objects = a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)
  const keys = objects ? Object.keys(a) : []
  if (!objects || keys.length !== Object.keys(b).length || keys.some(key => !Object.hasOwn(b, key))) { out.push({ path: where, before: a, after: b, owners }); return }
  for (const key of keys) differences(a[key], b[key], Array.isArray(a) ? `${where}[${key}]` : where ? `${where}.${key}` : key, out, [a, b])
}

// The files a PDF is made from; every one not named here must be byte-identical. A named one may differ only where
// `rest` drops it: its bindings to the rest of the bundle, or (typo report) the entries about passage text.
const passageTarget = /^\/groups\/\d+\/(?:blocks\/\d+\/content\/\d+\/text|writingTask\/material\/\d+)$/u
const BOUND_PRINT_FILES = {
  'config.json': ({ spellingReview: _policy, ...rest }) => rest,
  'source-references-v1.json': ({ sourceDigest: _source, candidateDigest: _candidate, materializationDigest: _materialization, ...rest }) => rest,
  'pagination-plan.json': ({ sourceDigest: _source, candidateDigest: _candidate, ...rest }) => rest,
  'spelling-review-v1.json': ({ schemaVersion: _policy, reviewedAt: _at, reviewedBy: _by, targets, ...rest }) => ({ ...rest,
    targets: targets.filter(target => !passageTarget.test(target.jsonPointer)) }),
}

function comparePrintFiles(before, after, lock) {
  const files = side => new Map(side.files.map(file => [file.path, file]))
  const old = files(before), now = files(after)
  for (const name of new Set([...old.keys(), ...now.keys()])) {
    const a = old.get(name), b = now.get(name)
    if (!a || !b || a.role !== b.role || a.mediaType !== b.mediaType) { lock(name, '进 PDF 的文件多了或少了'); continue }
    if (a.sha256 === b.sha256) continue
    const rest = BOUND_PRINT_FILES[name]
    if (!rest) { lock(name, '进 PDF 的文件变了'); continue }
    if (digestJson(rest(JSON.parse(before.read(name)))) !== digestJson(rest(JSON.parse(after.read(name))))) lock(name, '动了正文以外的内容')
  }
}

// One side is { preview: { paperAsset, analysisSidecars, consumption }, files, read }: the product preview, the
// files its PDFs are made from (productInputFiles) and a reader for them.
// Returns { same, later, reasons, changes }: `same` prints the same thing, `later` says the PDFs may follow,
// `changes` are the passage strings that differ. A difference this function does not know is a reason, never `same`.
export function comparePrintedContent(before, after) {
  const all = [], reasons = [], changes = []
  const a = before.preview, b = after.preview
  differences(a, b, '', all)
  const groups = a.paperAsset?.content?.groups ?? {}, tasks = a.paperAsset?.content?.writingTasks ?? {}
  const continuations = new Set(Object.values(tasks).filter(task => task.taskType === 'continuation').map(task => task.groupId))
  const lock = (where, why) => { if (reasons.length < 20) reasons.push(`${where}：${why}`) }
  comparePrintFiles(before, after, lock)
  const edits = [], texts = []
  const rest = []
  for (const entry of all) {
    if (DERIVED.some(rule => rule.test(entry.path))) continue
    const passage = PASSAGE.exec(entry.path)
    if (!passage) { rest.push(entry); continue }
    if (!PASSAGE_GROUP_TYPES.has(groups[passage[1]]?.groupType) && !continuations.has(passage[1])) { lock(entry.path, '这个题型的正文要和 PDF 一起上'); continue }
    const why = beyondTypo(entry.before, entry.after)
    if (why) { lock(entry.path, why); continue }
    const made = replacements(entry.before, entry.after)
    edits.push(...made)
    texts.push(made)
    changes.push({ path: entry.path, before: entry.before, after: entry.after })
  }
  // A copy or a quote of the passage may change only by the passage's own replacements; a lecture says nothing else new.
  const isCopy = path => PASSAGE_COPY.test(path) || CONTINUATION_COPY.test(path) || tasks[CONTINUATION.exec(path)?.[1]]?.taskType === 'continuation'
  const quotes = rest.filter(({ path, before: from, after: to }) => changes.length && (isCopy(path) || LECTURE.test(path))
    && typeof from === 'string' && typeof to === 'string' && onlyReplaced(from, to, edits))
  for (const quote of quotes) if (LECTURE.test(quote.path)) texts.push(replacements(quote.before, quote.after))
  // Both ends of a marked range stay on the characters they were on, in one of the texts that changed.
  const followsText = ([from, to]) => texts.some(made => ['start', 'end'].every(key => from[key] === to[key] && !Number.isSafeInteger(from[key])
    || (Number.isSafeInteger(from[key]) && moved(from[key], made).includes(to[key]))))
  for (const entry of rest) {
    if (quotes.includes(entry) || (LECTURE.test(entry.path) && OFFSET.test(entry.path) && followsText(entry.owners))) continue
    lock(entry.path, '不在允许后跟的字段里')
  }
  if (changes.length > PDF_BEHIND_LIMITS.editsPerPaper) lock('正文', `改了 ${changes.length} 段，超过 ${PDF_BEHIND_LIMITS.editsPerPaper} 段`)
  return { same: !reasons.length && !changes.length, later: !reasons.length && changes.length > 0, reasons, changes: changes.sort(byPath) }
}

const byPath = (a, b) => a.path < b.path ? -1 : Number(a.path > b.path)
const SHA = /^sha256:[a-f0-9]{64}$/u

// The record inside products/manifest-v1.json. The manifest's own inputDigest and analysisDigest stay those the PDFs
// were made from; these are the current ones.
export function pdfBehindRecord({ typesetFrom, inputDigest, analysisDigest, changes }) {
  return { schemaVersion: PDF_BEHIND_SCHEMA, typesetFrom: { revisionId: typesetFrom.revisionId, bundleDigest: typesetFrom.bundleDigest },
    inputDigest, ...(analysisDigest === undefined ? {} : { analysisDigest }), changes: changes.map(({ path, before, after }) => ({ path, before, after })) }
}

// The typo fixes since the PDFs were made, given those up to the base and those from the base to this text.
export function accumulateChanges(earlier, changes) {
  const all = new Map(earlier.map(change => [change.path, change]))
  for (const { path, before, after } of changes) {
    const known = all.get(path)
    if (known && known.after !== before) throw new Error(`正文和「PDF 落后」记录对不上：${path}`)
    all.set(path, { path, before: known?.before ?? before, after })
  }
  return [...all.values()].filter(change => change.before !== change.after).sort(byPath)
}

const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join()

// The binding between the PDFs and the text. Returns why it does not hold, or null. Without a record the digests must
// be equal; with one they must differ, and the record must name the current ones. Undefined current digests are not known
// to the caller (serving reads one small file), so only the record itself is checked.
export function pdfBindingProblem(manifest, { inputDigest, analysisDigest, inputMatches = manifest.inputDigest === inputDigest } = {}) {
  const { behind } = manifest
  const analysisMoved = manifest.analysisDigest !== undefined && analysisDigest !== undefined && manifest.analysisDigest !== analysisDigest
  if (behind === undefined) return (inputDigest && !inputMatches) || analysisMoved ? '输入或产品文件清单不一致' : null
  const lecture = manifest.analysisDigest !== undefined
  if (!exactKeys(behind, ['schemaVersion', 'typesetFrom', 'inputDigest', 'changes', ...(lecture ? ['analysisDigest'] : [])])
    || behind.schemaVersion !== PDF_BEHIND_SCHEMA || !exactKeys(behind.typesetFrom, ['revisionId', 'bundleDigest'])
    || typeof behind.typesetFrom.revisionId !== 'string' || !behind.typesetFrom.revisionId || !SHA.test(behind.typesetFrom.bundleDigest)
    || !SHA.test(behind.inputDigest) || (lecture && !SHA.test(behind.analysisDigest))
    || !Array.isArray(behind.changes) || !behind.changes.length || behind.changes.length > PDF_BEHIND_LIMITS.editsPerPaper) return '「PDF 落后」记录的格式不对'
  if ((inputDigest && inputMatches) || behind.inputDigest === manifest.inputDigest || (inputDigest && behind.inputDigest !== inputDigest)
    || (lecture && analysisDigest !== undefined && behind.analysisDigest !== analysisDigest)) return '「PDF 落后」记录和内容对不上'
  for (const [index, change] of behind.changes.entries()) {
    if (!exactKeys(change, ['path', 'before', 'after']) || !PASSAGE.test(change.path) || typeof change.before !== 'string'
      || typeof change.after !== 'string' || change.before === change.after || beyondTypo(change.before, change.after)
      || (index && !(behind.changes[index - 1].path < change.path))) return '「PDF 落后」记录里有不许后跟的改动'
  }
  return null
}

// Which of the frozen editions still print the earlier text. 纯答案版 prints no passage.
export function behindEditions(manifest) {
  return manifest.behind ? manifest.files.map(file => file.path.slice('products/'.length, -'.pdf'.length)).filter(edition => edition !== 'answerOnly') : []
}

/** What the inventories say about it; `state` is asked only when something is behind (pdfFollow.mjs). */
export function pdfBehindInventory(manifest, { state = () => 'stopped', packBehind = false, blockEditions = [] } = {}) {
  const editions = [...behindEditions(manifest), ...(packBehind ? blockEditions.map(entry => entry.edition) : [])]
  return editions.length ? { behind: { state: state(), editions } } : {}
}

// A page opened before the PDFs caught up keeps asking for its own publication. `later` serves it once its PDFs were
// made from exactly the files the record names as that publication's text.
export function pdfsCaughtUp({ paperId, behind }, later) {
  return Boolean(behind) && !later.behind && later.paperId === paperId
    && later.inputDigest === behind.inputDigest && later.analysisDigest === behind.analysisDigest
}

// The server's own proof, for finalize and publish: compares with the very revision the PDFs were made from, never with
// what the bundle says. `source` and `current` are sides of comparePrintedContent plus their product manifests.
export function assertPdfsMayFollow({ source, current, enabled = pdfFollowsEnabled() }) {
  const { behind } = current.manifest
  if (!enabled) refuse('PDF_FOLLOW_OFF', '「PDF 后跟」没有打开')
  if (source.manifest?.behind || source.manifest?.inputDigest !== current.manifest.inputDigest
    || source.manifest.analysisDigest !== current.manifest.analysisDigest
    || digestJson(source.manifest.files) !== digestJson(current.manifest.files)) refuse('PDF_FOLLOW_REFUSED', 'PDF 不是记录里写的那一版出的')
  const { later, reasons, changes } = comparePrintedContent(source, current)
  if (!later) refuse('PDF_FOLLOW_REFUSED', reasons.slice(0, 3).join('；') || '正文没有改动')
  if (digestJson(changes) !== digestJson(behind.changes)) refuse('PDF_FOLLOW_REFUSED', '记录的改动和实际的不同')
}

// Every refusal here means the same to a caller: make the PDFs now and publish them together with the text.
export function pdfFollowRefusal(code, message) {
  return Object.assign(new Error(`要和 PDF 一起上：${message}`), { code, status: 409, publicationNotWritten: true })
}

function refuse(code, message) {
  throw pdfFollowRefusal(code, message)
}
