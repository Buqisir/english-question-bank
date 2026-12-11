#!/usr/bin/env node
// BUB-479：词条页例句出处只在卷子打得开时给链接；缺例句的义项从词典索引补一句。
// 1) createPublicationReader().paperAccess：open / closed（生产里没有、软发布而不是员工）/ gone（撤下）。
// 2) fillSenseExamples：只补给定义项、每个 1 句、最多 MAX_SENSES 个，跳过歧义行、打不开的卷、太短的句子；索引未就绪不补。
import { DatabaseSync } from 'node:sqlite'
import { createPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { ensureCanonicalPublicationDatabaseShape } from '../server/paper-canonical/publicationSchema.mjs'
import { fillSenseExamples, MAX_SENSES } from '../server/paper-dictionary/senseExamples.mjs'

let failed = 0
function check(name, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
  if (!ok) failed += 1
}

// 1. 卷能不能打开
const db = new DatabaseSync(':memory:')
ensureCanonicalPublicationDatabaseShape(db)
db.exec(`CREATE TABLE paper_asset_versions (paper_id TEXT, asset_version INTEGER, version_name TEXT, status TEXT, source_file_sha256 TEXT)`)
const publish = db.prepare(`INSERT INTO canonical_paper_publications (paper_id, version_name, source_asset_version, publication_digest, visibility, is_current)
  VALUES (?, ?, 1, ?, ?, ?)`)
publish.run('p-public', 'v1', 'd1', 'public', 1)
publish.run('p-staff', 'v1', 'd2', 'staff', 1)
publish.run('p-withdrawn', 'v1', 'd3', 'withdrawn', 1)
publish.run('p-archived', 'v1', 'd4', 'public', 0)
db.prepare(`INSERT INTO paper_asset_versions VALUES ('p-legacy', 1, 'v1', 'published', 'x')`).run()
const human = { session: { role: 'owner', accountKind: 'human' } }
const member = { session: { role: 'member', accountKind: 'human' } }
const staffReader = createPublicationReader(db, human)
const memberReader = createPublicationReader(db, member)
const access = reader => Object.fromEntries(['p-public', 'p-staff', 'p-withdrawn', 'p-archived', 'p-legacy', 'p-missing']
  .map(id => [id, reader.paperAccess(id)]))
check('staff: public/staff/legacy open, missing closed, withdrawn/archived gone',
  JSON.stringify(access(staffReader)) === JSON.stringify({ 'p-public': 'open', 'p-staff': 'open', 'p-withdrawn': 'gone', 'p-archived': 'gone', 'p-legacy': 'open', 'p-missing': 'closed' }),
  JSON.stringify(access(staffReader)))
check('member: soft-published paper is closed (sentence kept, no link), not gone',
  JSON.stringify(access(memberReader)) === JSON.stringify({ 'p-public': 'open', 'p-staff': 'closed', 'p-withdrawn': 'gone', 'p-archived': 'gone', 'p-legacy': 'open', 'p-missing': 'closed' }),
  JSON.stringify(access(memberReader)))
check('paperAccess agrees with assetPublication (the paper page check) on open',
  ['p-public', 'p-staff', 'p-withdrawn', 'p-archived', 'p-legacy', 'p-missing']
    .every(id => (memberReader.paperAccess(id) === 'open') === Boolean(memberReader.assetPublication(id))))

// 2. 补例句
const sentence = 'As grizzly bears expand their range, they are increasingly being sighted by humans.'
const row = (over = {}) => ({
  paperId: 'p-public', paperTitle: '2023年全国甲卷英语', groupId: 'group:p-public:reading-b', blockKey: 'b1',
  paragraphId: 'block:p-public:reading-b:3', questionId: null, sentence: 2, start: 67, end: 74,
  sentenceText: `  ${sentence}`, ambiguous: false, ...over,
})
const calls = []
const index = {
  ready: true,
  listsReady: () => true,
  listEntryOccurrences(entryId, options) {
    calls.push({ entryId, ...options })
    if (options.senseId === 'w:sight#s5') return { items: [row({ ambiguous: true }), row({ paperId: 'p-missing' }), row()] }
    if (options.senseId === 'w:sight#s6') return { items: [row({ sentenceText: 'Sighted.', start: 0, end: 7 })] }
    return { items: [] }
  },
}
const open = id => (id === 'p-missing' ? 'closed' : 'open')
const result = fillSenseExamples({ index, entryId: 'w:sight', senseIds: ['w:sight#s5', 'w:sight#s6', 'w:sight#s5'], viewer: { staff: false }, access: open })
const filled = result.examples['w:sight#s5']
check('fills a sense from a non-ambiguous row of an open paper, offsets follow the trimmed text',
  !result.pending && filled && filled.text === sentence && [...filled.text].slice(...filled.highlightRanges[0]).join('') === 'sighted'
  && filled.source.linkable === true && filled.source.locator.sentence === 2 && filled.source.label.endsWith('阅读 B'),
  JSON.stringify(filled))
check('too-short sentences (bare option words) are not used', !result.examples['w:sight#s6'])
check('reads without answers, passage role first', calls[0].viewer.answers === false && calls[0].role === 'passage' && calls[0].limit >= 1)
check('duplicate sense ids are asked once', calls.filter(call => call.senseId === 'w:sight#s5').length === 1)
calls.length = 0
fillSenseExamples({ index, entryId: 'w:x', senseIds: Array.from({ length: 9 }, (_, n) => `w:x#s${n}`), viewer: {}, access: open })
check(`at most ${MAX_SENSES} senses per entry`, new Set(calls.map(call => call.senseId)).size === MAX_SENSES)
check('index not ready: pending, nothing filled',
  fillSenseExamples({ index: { ready: false }, entryId: 'w:x', senseIds: ['w:x#s1'], viewer: {}, access: open }).pending === true)
check('lists not ready: pending',
  fillSenseExamples({ index: { ...index, listsReady: () => false }, entryId: 'w:x', senseIds: ['w:x#s1'], viewer: {}, access: open }).pending === true)

if (failed) {
  console.error(`${failed} check(s) failed`)
  process.exit(1)
}
console.log('verify-otter-entry-sources: all checks passed')
