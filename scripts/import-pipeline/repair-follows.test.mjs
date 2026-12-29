// The repair commands and the loose-leaf pages read one table of which file follows which (BUB-743). What only a repair needs
// stands beside it in repair-follows.mjs; here the two are held together, so a new field is noticed when it is added.
import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { JSON_FILES } from '../loose-leaf/ownership-table.mjs'
import { comparePrintedContent } from '../../server/paper-import/pdfBehind.mjs'
import { COPIES, FIELDS, filesFollowing, followed, JUDGED, namesPaper, PAPER_DIGESTS, renewed, ruleAt, sayWrong, STAY, wrongFollows } from './repair-follows.mjs'

const REFERENCES = 'source-references-v1.json', REVIEW = 'listening-review-v1.json', CHECK = 'listening-recording-check-v1.json'
const EVIDENCE = 'listening-review-evidence/cut-1.json'
const nameOf = ({ file, field }) => `${file} ${field}`
const digest = letter => `sha256:${letter.repeat(64)}`

test('every judged field is one the ownership table keeps as it was', () => {
  const kept = new Set(FIELDS.filter(({ says }) => says === '#').map(nameOf))
  deepStrictEqual(JUDGED.map(nameOf).filter(name => !kept.has(name)), [], '归属表里没有这一处，或它不是 #')
  equal(new Set(JUDGED.map(nameOf)).size, JUDGED.length, '同一处写了两遍')
  for (const rule of JUDGED) {
    ok(['renew', 'stop'].includes(rule.then), `${nameOf(rule)}：then 只能是 renew 或 stop`)
    equal(Boolean(rule.proof), rule.then === 'renew', `${nameOf(rule)}：要换的写明换之前证明什么，要停的不写`)
  }
})

// Renewing one of these by mistake would pass off an old review as one of the new text, and no later check would tell.
test('these reviews stop a repair until a person has looked again', () => {
  deepStrictEqual(JUDGED.filter(({ then }) => then === 'stop').map(({ field }) => field.replace(/^.*(?=\/adjacentPageContinuation)/u, '…')), [
    '/wholeDocumentWritingAbsence/confirmationSha256', '/alternateAnswerScope/confirmationSha256',
    '…/adjacentPageContinuation/confirmationSha256', '…/adjacentPageContinuation/review/reviewedSubjectDigest'])
})

test('every kept digest of the ownership table is judged, or of a kind that no repair changes', () => {
  const judged = new Set(JUDGED.map(nameOf)), stays = ({ file, field }, name) => `/${file}${field}`.endsWith(`/${name}`)
  const open = FIELDS.filter(entry => entry.says === '#' && !judged.has(nameOf(entry)) && !STAY.some(name => stays(entry, name)))
  deepStrictEqual(open.map(nameOf), [], '归属表新登记了一处 #：它若跟着确认稿或整卷，写进 JUDGED；是扫描页、图、录音的校验值，写进 STAY')
  deepStrictEqual(STAY.filter(name => !FIELDS.some(entry => entry.says === '#' && stays(entry, name))), [], '归属表里已经没有这个字段名')
  deepStrictEqual(JUDGED.filter(entry => STAY.some(name => stays(entry, name))).map(nameOf), [], '两边都写了，漏掉哪一边都看不出来')
})

test('a computed value the repairs do not know is noticed', () => {
  const known = ['sourceDigest', 'candidateDigest', 'materializationDigest', 'materializationSha256', 'transcriptDigest', 'rawTranscriptDigest',
    'paperId', 'paperName', 'provenance', 'examDate', 'documents', 'importProfile', 'fileSha256', 'fileByteLength', 'printInputDigest', 'analysisDigest']
  const recipes = [...new Set(FIELDS.map(({ says }) => says).filter(says => /^[=!~]/u.test(says)).map(says => says.slice(1)))]
  deepStrictEqual(recipes.filter(recipe => !known.includes(recipe)), [], '归属表多了一种现算的值，先想清楚返修时谁来换它')
})

test('the files the repairs bring along are the files that name the paper', () => {
  const evidence = 'listening-review-evidence/cut-1.json'
  const files = [...Object.keys(JSON_FILES), evidence, 'materialization/nck1-ocr-source-confirmation-v1.json', 'new-file.json'].filter(namesPaper).sort()
  deepStrictEqual(files, ['agent-ocr-correction-report-v2.json', evidence, 'listening-review-v1.json', 'pagination-plan.json',
    'paragraph-summaries-v1.json', 'public-search-metadata-v1.json', 'source-references-v1.json'])
  deepStrictEqual(filesFollowing('materializationSha256').sort(), ['answer-corrections.json', 'listening-instruction-correction-v1.json',
    'paragraph-join-review-v1.json', 'spelling-review-v1.json', 'writing-givens-review-v1.json'])
})

test('a record takes the new value under the name the table gives it, and keeps its other fields where they were', () => {
  const corrections = { schemaVersion: 'v1', sourceDigest: 'old', entries: [] }
  equal(JSON.stringify(followed('answer-corrections.json', corrections, { materializationSha256: 'new' })), JSON.stringify({ ...corrections, sourceDigest: 'new' }))
  deepStrictEqual(followed('config.json', { a: 1 }, { materializationSha256: 'new' }), { a: 1 })
})

test('the server lets the PDFs follow later over the same digests that a repair renews', () => {
  const REPORT = 'agent-ocr-correction-report-v2.json'
  const reasons = (name, keys) => {
    const side = value => ({ preview: {}, files: [{ path: name, role: 'x', mediaType: 'x', sha256: value }], read: () => JSON.stringify(Object.fromEntries(keys.map(key => [key, value]))) })
    return comparePrintedContent(side('a'), side('b')).reasons
  }
  for (const file of [REFERENCES, 'pagination-plan.json']) {
    const keys = FIELDS.filter(entry => entry.file === file && PAPER_DIGESTS.some(name => entry.says === `=${name}`)).map(({ field }) => field.slice(1))
    ok(keys.length >= 2, file)
    deepStrictEqual(reasons(file, keys), [], '归属表和 server/paper-import/pdfBehind.mjs 的 BOUND_PRINT_FILES 对不上')
    equal(reasons(file, [...keys, 'another']).length, 1)
  }
  equal(reasons(REPORT, ['candidateDigest']).length, 1)
})

test('a renewed record names the confirmed text of today where it named the old one, and nowhere else', () => {
  const [old, now] = ['a', 'b'].map(digest), values = { confirmationSha256: now, confirmationDigest: now }
  const references = value => ({ figureExclusions: [{ confirmationDigest: value, note: old }, { note: old }], alternateAnswerScope: { confirmationSha256: old } })
  const before = references(old)
  deepStrictEqual(renewed(REFERENCES, before, values), references(now))
  deepStrictEqual(before, references(old))
  deepStrictEqual(renewed('paragraph-join-review-v1.json', { confirmationSha256: old, joins: [] }, values), { confirmationSha256: now, joins: [] })
})

test('what repeats the words of the paper names a file of the table and a function that is there', async () => {
  for (const { files, by } of COPIES) {
    for (const pattern of files) ok(Object.keys(JSON_FILES).some(file => path.matchesGlob(file, pattern)), pattern)
    const [module, name] = by.split('#')
    equal(typeof (await import(`./${module}`))[name], 'function', by)
  }
})

test('the loose-leaf program does not read what only the repairs need', () => {
  const folder = path.join(import.meta.dirname, '../loose-leaf')
  const readers = readdirSync(folder).filter(name => name.endsWith('.mjs') && readFileSync(path.join(folder, name), 'utf8').includes('repair-follows'))
  deepStrictEqual(readers, [], '活页程序读了它，存着的活页会全部要重拆')
})

test('a place in a file is found in the tables', () => {
  equal(ruleAt(REFERENCES, ['candidateDigest']), 'follows')
  equal(ruleAt(REFERENCES, ['figureExclusions', 3, 'confirmationDigest']), 'renew')
  equal(ruleAt(REFERENCES, ['alternateAnswerScope', 'confirmationSha256']), 'stop')
  equal(ruleAt(REFERENCES, ['alternateAnswerScope', 'documentSha256']), 'stays')
  equal(ruleAt(REFERENCES, ['groups', 0, 'scoring', 'entries', 1, 'blocks', 0, 'rows', 2, 0, 'adjacentPageContinuation', 'confirmationSha256']), 'stop')
  equal(ruleAt(CHECK, ['segments', 0, 'transcriptSha256']), 'stays')
  equal(ruleAt('spelling-review-v1.json', ['listeningEdits', 0, 'evidence', 'sha256']), 'follows')
  equal(ruleAt(EVIDENCE, ['input', 'subject', 'sourceDigest']), 'follows')
  equal(ruleAt(EVIDENCE, ['raw']), 'stays')
  for (const place of [[REFERENCES, ['newDigest']], [REFERENCES, ['groups', 'newDigest']], [EVIDENCE, ['newDigest']], ['new-file.json', ['candidateDigest']]]) equal(ruleAt(...place), null, place[0])
})

test('a repaired file is looked at from both ends', () => {
  const [old, now, scan] = ['a', 'b', 'c'].map(digest), pairs = [[old, now], [scan, scan]]
  const wrong = (file, was, is) => wrongFollows({ file, was, now: is, pairs }).map(({ field, wrong: how }) => `${how} ${field}`)
  const review = value => ({ subject: { candidateDigest: value } })
  deepStrictEqual(wrong(REVIEW, review(old), review(now)), [])
  deepStrictEqual(wrong(REVIEW, review(old), review(old)), ['left /subject/candidateDigest'])
  equal(sayWrong({ file: REVIEW, field: '/subject/candidateDigest', wrong: 'left' }), `${REVIEW} 的 /subject/candidateDigest 没跟上：还写着改之前的校验值`)
  // A digest without its prefix is the same digest.
  deepStrictEqual(wrong(REVIEW, {}, { evidence: [{ sha256: 'a'.repeat(64) }] }), ['left /evidence/0/sha256'])
  // The old value where no table looks: in a new field, or inside a sentence.
  deepStrictEqual(wrong(REFERENCES, {}, { newDigest: old }), ['unregistered /newDigest'])
  deepStrictEqual(wrong(EVIDENCE, {}, { note: `read from ${old}` }), ['unregistered /note'])
  // A sentence that quotes both: what the paper is called now, and the script as it was then heard.
  const said = (paper, script) => ({ audit: { limits: ['', '', '', '', `sourceDigest=${paper}, transcriptDigest=${script}`] } })
  deepStrictEqual(wrong(EVIDENCE, said(old, old), said(now, old)), [])
  deepStrictEqual(wrong(EVIDENCE, said(old, scan), said(old, scan)), ['left /audit/limits/4#sourceDigest'])
  deepStrictEqual(wrong(EVIDENCE, said(old, old), said(now, now)), ['moved /audit/limits/4'])
  // `*` in the table is the path of the file that was read.
  const files = value => ({ files: { 'materialization/a.json': { sha256: value } } })
  deepStrictEqual(wrong(EVIDENCE, files(old), files(old)), [])
  deepStrictEqual(wrong(EVIDENCE, files(old), files(now)), ['moved /files/materialization/a.json/sha256'])
  // A record of an earlier reading keeps what it read, and is not carried along by the same letters elsewhere.
  const heard = value => ({ segments: [{ transcriptSha256: value }] })
  deepStrictEqual(wrong(CHECK, heard(old), heard(old)), [])
  deepStrictEqual(wrong(CHECK, heard(old), heard(now)), ['moved /segments/0/transcriptSha256'])
  // One made in this very repair may well have read the paper as it is now.
  deepStrictEqual(wrong(CHECK, heard(scan), heard(now)), [])
  deepStrictEqual(wrong(CHECK, undefined, heard(now)), [])
  // A judged field: left behind either way, and never renewed where a person has to look.
  const judged = (key, name, value) => ({ [key]: key === 'figureExclusions' ? [{ [name]: value }] : { [name]: value } })
  deepStrictEqual(wrong(REFERENCES, judged('figureExclusions', 'confirmationDigest', old), judged('figureExclusions', 'confirmationDigest', now)), [])
  deepStrictEqual(wrong(REFERENCES, judged('figureExclusions', 'confirmationDigest', old), judged('figureExclusions', 'confirmationDigest', old)), ['left /figureExclusions/0/confirmationDigest'])
  const scope = value => judged('alternateAnswerScope', 'confirmationSha256', value)
  deepStrictEqual(wrong(REFERENCES, scope(old), scope(old)), ['left /alternateAnswerScope/confirmationSha256'])
  deepStrictEqual(wrong(REFERENCES, scope(old), scope(now)), ['moved /alternateAnswerScope/confirmationSha256'])
})
