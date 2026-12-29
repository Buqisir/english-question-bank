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
const NEGATION = /^(?:not|no|nor|never|none|nobody|nothing|neither|cannot|without)$|n['’]t$/iu

// Digits with the marks that belong to them, so 1.5 → 15 and -5 → 5 count as a changed number; spacing never does.
const numbers = text => (text.replace(/\s+/gu, '').match(/[-−–+.,:：$£€¥]?\p{N}+(?:[.,:：/\-−–]\p{N}+)*[%％‰°]?/gu) ?? []).join(' ')

const words = text => text.match(/__\d+__|\p{Script=Han}+|[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*|\p{N}+/gu) ?? []

function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]))
    previous = row
  }
  return previous[b.length]
}

// The word runs that differ, as [before, after]; spaces, punctuation and joined words leave no run.
export function wordEdits(before, after) {
  const a = words(before), b = words(after)
  let head = 0, tail = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail)
  const table = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1))
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) {
    table[i][j] = x[i] === y[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
  }
  const runs = []
  let i = 0, j = 0, from = [], to = []
  const close = () => { if (from.length || to.length) runs.push([from, to]); from = []; to = [] }
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { close(); i++; j++ }
    else if (j >= y.length || (i < x.length && table[i + 1][j] >= table[i][j + 1])) from.push(x[i++])
    else to.push(y[j++])
  }
  close()
  return runs.filter(([p, q]) => p.join('') !== q.join('')).map(([p, q]) => [p.join(' '), q.join(' ')])
}

// Why one passage string is more than a typo fix, or null.
export function beyondTypo(before, after) {
  if (numbers(before) !== numbers(after)) return `动了数字：${numbers(before)} → ${numbers(after)}`
  for (const [from, to] of wordEdits(before, after)) {
    if (!from || !to) return `多了或少了词：${from || to}`
    if (/[\p{N}\p{Script=Han}]/u.test(from + to)) return `动了空号、数字或中文：${from} → ${to}`
    if (from.toLowerCase() === to.toLowerCase()) continue
    if ([...from.split(' '), ...to.split(' ')].some(word => NEGATION.test(word))) return `动了否定词：${from} → ${to}`
    if (distance(from.replaceAll(' ', ''), to.replaceAll(' ', '')) > PDF_BEHIND_LIMITS.lettersPerEdit) return `一处改动超过 ${PDF_BEHIND_LIMITS.lettersPerEdit} 个字母：${from} → ${to}`
  }
  return null
}

function differences(a, b, where, out) {
  if (Object.is(a, b)) return
  const objects = a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)
  const keys = objects ? Object.keys(a) : []
  if (!objects || keys.length !== Object.keys(b).length || keys.some(key => !Object.hasOwn(b, key))) { out.push({ path: where, before: a, after: b }); return }
  for (const key of keys) differences(a[key], b[key], Array.isArray(a) ? `${where}[${key}]` : where ? `${where}.${key}` : key, out)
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
  const edits = new Set()
  const rest = []
  for (const entry of all) {
    if (DERIVED.some(rule => rule.test(entry.path))) continue
    const passage = PASSAGE.exec(entry.path)
    if (!passage) { rest.push(entry); continue }
    if (!PASSAGE_GROUP_TYPES.has(groups[passage[1]]?.groupType) && !continuations.has(passage[1])) { lock(entry.path, '这个题型的正文要和 PDF 一起上'); continue }
    const why = beyondTypo(entry.before, entry.after)
    if (why) { lock(entry.path, why); continue }
    for (const run of wordEdits(entry.before, entry.after)) edits.add(run.join('\0'))
    changes.push(entry)
  }
  // A copy or a quote of the passage may change only by the passage's own word edits.
  const follows = (from, to) => typeof from === 'string' && typeof to === 'string' && numbers(from) === numbers(to)
    && wordEdits(from, to).every(run => edits.has(run.join('\0')))
  for (const { path, before: from, after: to } of rest) {
    const copy = PASSAGE_COPY.test(path) || CONTINUATION_COPY.test(path) || tasks[CONTINUATION.exec(path)?.[1]]?.taskType === 'continuation'
    if (changes.length && (copy ? follows(from, to) : LECTURE.test(path) && (follows(from, to)
      || (OFFSET.test(path) && Number.isSafeInteger(from) && Number.isSafeInteger(to))))) continue
    lock(path, '不在允许后跟的字段里')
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
