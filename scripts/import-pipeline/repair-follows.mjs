// Which file of a sealed paper follows which, as the repair commands need it (BUB-743).
//
// The ownership table of the loose-leaf pages (scripts/loose-leaf/ownership-table.mjs) already says of every field what
// it holds. This file reads that table and adds, under the same file and field names, the two things it does not say:
//   JUDGED   a record that names the confirmed text says `#` there: a changed confirmation must not turn an old review into
//            a review of the new one. A repair may renew it once it has proved that what was judged is the same, or stops.
//   COPIES   words of the paper that another file repeats. They hold no digest, so nothing but this list tells of them.
// A field whose notation is missing here fails repair-follows.test.mjs, not the next repair that meets it.
//
// Only the repair commands read this file. Never import it from scripts/loose-leaf/: the version of that program covers
// what the table says, and another version makes every stored paper be split again.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { SOURCE_REFERENCES_FILE } from '../../server/paper-import/sourceReferences.mjs'
import { JSON_FILES, parseFields } from '../loose-leaf/ownership-table.mjs'
import { digestAt, recordsAt } from '../loose-leaf/kept-files.mjs'
import { keptRule } from '../loose-leaf/pages.mjs'

const MATERIALIZATION = 'materialization/nck1-source-materialization-v1.json'
const JOIN_REVIEW = 'paragraph-join-review-v1.json'
const INSTRUCTION_CORRECTION = 'listening-instruction-correction-v1.json'
const LAYOUT = '/groups[]/questions[]/figureLayout'
const CONTINUATION = '/groups[]/scoring/entries[]/blocks[]/rows[][]/adjacentPageContinuation'

// --- what the table does not say -----------------------------------------------------------------

/**
 * `names`: the value the field holds. `then`: `renew` when that value changes, after `proof` holds; or `stop`, for a person.
 * `paper` stands for a digest over the whole paper, which every repair changes.
 */
export const JUDGED = Object.freeze([
  { file: MATERIALIZATION, field: '/inImageOptionLabels[]/confirmationDigest', names: 'confirmationDigest', then: 'renew', proof: '第二版标注：选项图所在那一页的确认稿没变；第一版由编译器重核' },
  { file: MATERIALIZATION, field: `${LAYOUT}/measurementEvidenceBody/labelEvidence/decisionDigest`, names: 'inImageOptionLabels[]', then: 'renew', proof: '跟着上面那条选项图标注' },
  { file: MATERIALIZATION, field: `${LAYOUT}/intent/measurementEvidence/evidenceDigest`, names: 'measurementEvidenceBody', then: 'renew', proof: '跟着上面那条选项图标注' },
  { file: MATERIALIZATION, field: `${LAYOUT}/intent/intentDigest`, names: 'intent', then: 'renew', proof: '跟着上面那条选项图标注' },
  { file: MATERIALIZATION, field: '/listeningSourceDecision/confirmationSha256', names: 'confirmationSha256', then: 'renew', proof: '听力部分没动' },
  { file: MATERIALIZATION, field: '/paragraphJoins[]/confirmationSha256', names: 'confirmationSha256', then: 'renew', proof: '编译器用新确认稿重核合段' },
  { file: MATERIALIZATION, field: '/sourceCoverage/visuals[]/ocrReclassification/confirmationDigest', names: 'confirmationDigest', then: 'renew', proof: '用新确认稿重做一遍图转表格' },
  { file: MATERIALIZATION, field: '/sourceCoverage/visuals[]/ocrTextTable/confirmationDigest', names: 'confirmationDigest', then: 'renew', proof: '用新确认稿重做一遍图转表格' },
  { file: JOIN_REVIEW, field: '/confirmationSha256', names: 'confirmationSha256', then: 'renew', proof: '编译器用新确认稿重核合段' },
  { file: SOURCE_REFERENCES_FILE, field: '/figureExclusions[]/confirmationDigest', names: 'confirmationDigest', then: 'renew', proof: '答案册的确认稿没变' },
  { file: SOURCE_REFERENCES_FILE, field: '/wholeDocumentWritingAbsence/review/reviewedSubjectDigest', names: 'paper', then: 'renew', proof: '答案册各页、OCR 证据和两道写作题都没变' },
  { file: SOURCE_REFERENCES_FILE, field: '/wholeDocumentWritingAbsence/confirmationSha256', names: 'confirmationSha256', then: 'stop' },
  { file: SOURCE_REFERENCES_FILE, field: '/alternateAnswerScope/confirmationSha256', names: 'confirmationSha256', then: 'stop' },
  { file: SOURCE_REFERENCES_FILE, field: `${CONTINUATION}/confirmationSha256`, names: 'confirmationSha256', then: 'stop' },
  { file: SOURCE_REFERENCES_FILE, field: `${CONTINUATION}/review/reviewedSubjectDigest`, names: 'paper', then: 'stop' },
])

// Digests of a scan, a picture, a recording or the machine reading of one, by the end of file and field name. A repair
// changes none of these in place. A name any digest could have is written with what it stands in.
export const STAY = Object.freeze(['audioSha256', 'originalAudioSha256', 'playbackAudioSha256', 'candidateSha256', 'childSha256', 'documentSha256',
  'inImageOptionLabels[]/evidenceDigest', 'listeningSourceDecision/evidenceDigest', 'paragraphJoins[]/evidenceDigest', `${JOIN_REVIEW}/evidenceDigest`,
  'figureExclusions[]/evidenceDigest', 'alternateAnswerScope/evidenceSha256', 'adjacentPageContinuation/evidenceSha256', 'wholeDocumentWritingAbsence/evidenceSha256',
  'formatProfileBinding/sha256', 'images[]/sha256', 'sharedFigure/sha256', 'media[]/sha256', 'displayVariant/sha256', 'candidate/sha256', 'raster/sha256',
  'documents[]/sha256', `${INSTRUCTION_CORRECTION}/evidence[]/sha256`, 'publication/confirmation/sourceSha256', 'publication/sourceSha256',
  'figureIdentitySha256', 'ocrEvidenceDigest', 'originalSourceSetDigest', 'pageRasterDigest', 'presentationDigest',
  'promptSummarySha256', 'rasterSha256', 'reviewedPageRasterDigest', 'sourceDocumentSha256', 'sourcePdfSha256', 'sourceSetDigest'])

/** `of`: what changed. `files`: where its words are repeated. `by`: the function that brings them along, `module#name`. */
export const COPIES = Object.freeze([
  { of: '正文、题干、选项、答案', files: ['analysis-*.json'], by: 'repair.mjs#planLectureSync', what: '讲评的引文、译文对位、高亮，和讲评里抄的范文' },
  { of: '听力原文', files: ['analysis-listening.json'], by: 'lib-text-repair.mjs#syncListeningText', what: '听力讲评的原文和句子位置' },
  { of: '正文、答案、讲评', files: ['public-search-metadata-v1.json'], by: 'lib-search-metadata-replay.mjs#replaySearchMetadata', what: '字数、考点和搜法' },
  { of: '两段合成一段', files: ['paragraph-summaries-v1.json'], by: 'lib-structure-repair.mjs#mergeParagraphSummaries', what: '被合掉的那一段的段意' },
])

// --- what the table says -------------------------------------------------------------------------

const notation = node => node.recipe ? `${node.stored ? '!' : node.evidence ? '~' : '='}${node.recipe}` : { content: '#', record: '^' }[node.digest]
const trees = Object.fromEntries(Object.entries(JSON_FILES).map(([file, { fields }]) => [file, parseFields(fields)]))

/** Every field of the table that holds something computed or a digest: `{ file, field, says }`, `says` in the table's own notation. */
export const FIELDS = Object.freeze(Object.entries(trees).flatMap(([file, tree]) => {
  const found = []
  const visit = (node, field) => {
    if (notation(node)) found.push({ file, field, says: notation(node) })
    for (const [key, child] of node.fields ?? []) visit(child, `${field}/${key}`)
    if (node.any) visit(node.any, `${field}/*`)
    if (node.items) visit(node.items, `${field}[]`)
  }
  visit(tree, '')
  return found
}))

/** The fields that hold any of these values and are computed again when it changes. */
export const followers = (...recipes) => FIELDS.filter(({ says }) => recipes.some(recipe => says === `=${recipe}`))

/** The digests over the whole paper: every repair changes them. */
export const PAPER_DIGESTS = Object.freeze(['sourceDigest', 'candidateDigest', 'materializationDigest'])
/** The files that hold any of these values. */
export const filesFollowing = (...recipes) => [...new Set(followers(...recipes).map(({ file }) => file))]
/** The recognised cuts behind the listening review. A review that is only kept (`retained_navigation`) keeps them byte for byte. */
export const isListeningEvidence = file => Boolean(keptRule(file)?.follows)
const naming = new Set(filesFollowing(...PAPER_DIGESTS))
/** Whether a bundle file names the whole paper, so that a repair brings it along. */
export const namesPaper = file => naming.has(file) || isListeningEvidence(file)

/** `record` with the values that `file` holds at its top level computed again. `values`: recipe → value. */
export function followed(file, record, values) {
  const next = { ...record }
  for (const [recipe, value] of Object.entries(values)) {
    for (const entry of followers(recipe)) if (entry.file === file) next[entry.field.slice(1)] = value
  }
  return next
}

// A sentence in the evidence may quote several digests, `name=sha256:…`, and the table gives each a rule of its own:
// `/audit/limits/4#sourceDigest` follows, whatever is said of the sentence itself.
function pieces(file, value, keys, text) {
  const rule = ruleAt(file, keys), place = `/${keys.join('/')}#`
  const quoted = Object.keys(keptRule(file)?.follows ?? {}).filter(field => field.startsWith(place)).flatMap(field => {
    const digest = digestAt(value, field), name = field.slice(place.length)
    return digest ? [{ text: `${name}=${digest}`, rule: 'follows', name }] : []
  })
  return [...quoted, { text: quoted.reduce((rest, quote) => rest.replace(quote.text, ''), text), rule }]
}

/** What the tables say of one place in a bundle file: `follows`, `renew`, `stop`, `stays`, or null for a place nobody registered. */
export function ruleAt(file, keys) {
  const kept = keptRule(file)
  if (kept) {
    const pointer = `/${keys.join('/')}`
    return kept.follows?.[pointer] ? 'follows' : recordsAt(kept, pointer).length ? 'stays' : null
  }
  let node = trees[file], field = ''
  for (const key of keys) {
    const item = typeof key === 'number'
    const named = item ? undefined : node?.fields?.get(key)
    node = item ? node?.items : named ?? node?.any
    field += item ? '[]' : named ? `/${key}` : '/*'
    if (!node) return null
  }
  const says = notation(node)
  if (!says) return null
  if (says[0] === '=' || says[0] === '~') return 'follows'
  return JUDGED.find(rule => rule.file === file && rule.field === field)?.then ?? 'stays'
}

/**
 * A copy of `value`, the content of `file`, in which every judged field that a repair may renew names the confirmed text as
 * it is now. `values`: `{ confirmationSha256, confirmationDigest }`. Fields that are not there stay away. The proof that
 * the judged part is the same comes first, and is the caller's.
 */
export function renewed(file, value, values) {
  const next = structuredClone(value)
  const visit = (node, [key, ...rest], name) => {
    if (!node || typeof node !== 'object') return
    if (key === '[]') { if (Array.isArray(node)) node.forEach(item => visit(item, rest, name)) }
    else if (rest.length) visit(node[key], rest, name)
    else if (Object.hasOwn(node, key)) node[key] = values[name]
  }
  for (const rule of JUDGED) {
    if (rule.file === file && rule.then === 'renew' && Object.hasOwn(values, rule.names)) visit(next, rule.field.slice(1).replaceAll('[]', '/[]').split('/'), rule.names)
  }
  return next
}

/** What the tables say of each place in `value`, the content of `file`, that holds one of `digests`. */
export function rulesHolding(file, value, digests) {
  const found = [], values = digests.map(hexOf)
  strings(value, (text, keys) => { if (values.some(hex => text.includes(hex))) found.push(ruleAt(file, keys)) })
  return found
}

// --- after a repair ------------------------------------------------------------------------------

function strings(value, visit, keys = []) {
  if (typeof value === 'string') visit(value, keys)
  else if (Array.isArray(value)) value.forEach((item, index) => strings(item, visit, [...keys, index]))
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) strings(item, visit, [...keys, key])
}
const at = (value, keys) => keys.reduce((node, key) => node?.[key], value)
const hexOf = digest => digest.replace(/^sha256:/u, '')

/**
 * Looks at one repaired file from both ends: whatever follows the paper names it as it is now, and what records an
 * earlier reading was left alone. `pairs` are the values that changed, `[before, after]`; `was` the file as sealed.
 * @returns `{ file, field, wrong }`: `left` still names the old paper, `unregistered` does so where no table looks, `moved` should have stayed
 */
export function wrongFollows({ file, was, now, pairs }) {
  const changed = pairs.map(pair => pair.map(hexOf)).filter(([before, after]) => before !== after)
  const found = []
  strings(now, (whole, keys) => pieces(file, now, keys, whole).forEach(({ text, rule, name }) => {
    const say = wrong => found.push({ file, field: `/${keys.join('/')}${name ? `#${name}` : ''}`, wrong })
    if (changed.some(([before]) => text.includes(before))) { if (rule !== 'stays') say(rule ? 'left' : 'unregistered') }
    else if (rule === 'stays' || rule === 'stop') {
      const old = at(was, keys)
      if (typeof old === 'string' && changed.some(([before, after]) => old.includes(before) && text.includes(after))) say('moved')
    }
  }))
  return found
}

const WRONG = { left: '没跟上：还写着改之前的校验值', unregistered: '没登记：写着改之前的校验值，归属表（scripts/loose-leaf/ownership-table.mjs）里没有这一处', moved: '不该动：记的是当时读到的，却跟着换了' }
export const sayWrong = ({ file, field, wrong }) => `${file} 的 ${field} ${WRONG[wrong]}`

/** The same for the named files of a bundle; a file that the sealed paper did not have has nothing to be compared with. */
export function wrongFollowsIn({ sealed, bundle, files, pairs }) {
  const values = pairs.filter(([before, after]) => before !== after).flat().map(hexOf)
  return files.flatMap(file => {
    const text = readFileSync(path.join(bundle, file), 'utf8'), before = path.join(sealed, file)
    // Evidence of a recording can be tens of megabytes; most of it names nothing that changed.
    if (!values.some(value => text.includes(value))) return []
    return wrongFollows({ file, was: existsSync(before) ? JSON.parse(readFileSync(before, 'utf8')) : undefined, now: JSON.parse(text), pairs })
  })
}
