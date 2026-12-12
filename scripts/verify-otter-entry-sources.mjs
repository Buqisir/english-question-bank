#!/usr/bin/env node
// BUB-479：词条页例句出处只在卷子打得开时给链接；缺例句的义项从词典索引补一句。
// 1) createPublicationReader().paperAccess：open / closed（生产里没有、软发布而不是员工）/ gone（撤下）。
// 2) fillSenseExamples：只补给定义项、每个 1 句、最多 MAX_SENSES 个，跳过歧义行、打不开的卷、太短的句子；索引未就绪不补。
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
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
  paragraphId: 'block:p-public:reading-b:3', questionId: null, sentence: 2, start: 65, end: 72,
  sentenceText: sentence, ambiguous: false, ...over,
})
const calls = []
const index = {
  ready: true,
  listsReady: () => true,
  sampleSenseOccurrences(entryId, senseId, options) {
    calls.push({ entryId, senseId, ...options })
    if (senseId === 'w:sight#s5') return { items: [row({ ambiguous: true }), row({ paperId: 'p-missing' }), row()] }
    if (senseId === 'w:sight#s6') return { items: [row({ sentenceText: 'Sighted.', start: 0, end: 7 })] }
    return { items: [] }
  },
}
const open = id => (id === 'p-missing' ? 'closed' : 'open')
const result = await fillSenseExamples({ index, entryId: 'w:sight', senseIds: ['w:sight#s5', 'w:sight#s6', 'w:sight#s5'], viewer: { staff: false }, access: open })
const filled = result.examples['w:sight#s5']
check('fills a sense from a non-ambiguous row of an open paper, offsets index the sentence',
  !result.pending && filled && filled.text === sentence && [...filled.text].slice(...filled.highlightRanges[0]).join('') === 'sighted'
  && filled.source.linkable === true && filled.source.locator.sentence === 2 && filled.source.label.endsWith('阅读 B'),
  JSON.stringify(filled))
check('too-short sentences (bare option words) are not used', !result.examples['w:sight#s6'])
check('reads without answers, one query per sense', calls[0].viewer.answers === false && calls.length === 2)
check('duplicate sense ids are asked once', calls.filter(call => call.senseId === 'w:sight#s5').length === 1)
calls.length = 0
await fillSenseExamples({ index, entryId: 'w:x', senseIds: Array.from({ length: 9 }, (_, n) => `w:x#s${n}`), viewer: {}, access: open })
check(`at most ${MAX_SENSES} senses per entry`, new Set(calls.map(call => call.senseId)).size === MAX_SENSES)
check('index not ready: pending, nothing filled',
  (await fillSenseExamples({ index: { ready: false }, entryId: 'w:x', senseIds: ['w:x#s1'], viewer: {}, access: open })).pending === true)
check('lists not ready: pending',
  (await fillSenseExamples({ index: { ...index, listsReady: () => false }, entryId: 'w:x', senseIds: ['w:x#s1'], viewer: {}, access: open })).pending === true)
// 让出：两个义项之间事件循环能跑别的请求。
let ticks = 0
const timer = setInterval(() => { ticks += 1 }, 0)
const slow = { ...index, sampleSenseOccurrences: (...args) => { const until = Date.now() + 5; while (Date.now() < until) { /* busy */ } return index.sampleSenseOccurrences(...args) } }
await fillSenseExamples({ index: slow, entryId: 'w:x', senseIds: ['w:x#s1', 'w:x#s2', 'w:x#s3'], viewer: {}, access: open })
clearInterval(timer)
check('yields to the event loop between senses', ticks >= 1, `ticks ${ticks}`)

// 3. 真实 otter 索引：sampleSenseOccurrences 的可见性、答案隔离、歧义、同文去重、正文优先
const dir = mkdtempSync(path.join(tmpdir(), 'otter-entry-sources-'))
try {
  const real = openOtterIndex({ filePath: path.join(dir, 'otter.sqlite') })
  real.db.prepare("INSERT INTO meta (key, value) VALUES ('index_enabled', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run()
  const add = real.db.prepare(`INSERT INTO paper_index VALUES (?, 'v1', 'd', ?, ?, ?, ?, ?, 'm', 'now', 'indexed', NULL)`)
  add.run('p-pub', 'public', 'gaokao', 2024, '2024年新课标I卷', '2024 新课标 I 卷')
  add.run('p-old', 'public', 'gaokao', 2020, '2020年新课标I卷', '2020 新课标 I 卷')
  add.run('p-soft', 'staff', 'mock', 2026, '2026 模拟', '2026 模拟')
  const block = real.db.prepare(`INSERT INTO block (paper_id, block_key, ordinal, group_id, group_type, block_kind, locator, paragraph_id, text, block_hash)
    VALUES (?, ?, 1, ?, 'reading', ?, '[]', ?, ?, 'h')`)
  const text = `Intro sentence here. ${sentence}`
  for (const paper of ['p-pub', 'p-old', 'p-soft']) {
    block.run(paper, 'b-text', `group:${paper}:reading-b`, 'paragraph', `block:${paper}:reading-b:3`, text)
    block.run(paper, 'b-ans', `group:${paper}:reading-b`, 'answer', null, text)
    block.run(paper, 'b-opt', `group:${paper}:reading-b`, 'option', null, text)
  }
  const occ = real.db.prepare(`INSERT INTO occurrence (paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start, start_cp, end_cp,
    surface, entry_id, sense_id, role, ambiguous, rep_public, rep_all) VALUES (?, ?, ?, 'reading', 1, 2, 21, 65, 72, 'sighted', 'w:sight', ?, ?, ?, ?, 1)`)
  occ.run('p-old', 'b-text', 'group:p-old:reading-b', 'w:sight#s5', 'passage', 0, 1)
  occ.run('p-pub', 'b-opt', 'group:p-pub:reading-b', 'w:sight#s5', 'option', 0, 1)
  occ.run('p-pub', 'b-text', 'group:p-pub:reading-b', 'w:sight#s5', 'passage', 1, 1)
  occ.run('p-pub', 'b-ans', 'group:p-pub:reading-b', 'w:sight#s5', 'answer', 0, 1)
  occ.run('p-soft', 'b-text', 'group:p-soft:reading-b', 'w:sight#s5', 'passage', 0, 1)
  occ.run('p-pub', 'b-text', 'group:p-pub:reading-b', 'w:sight#s6', 'passage', 0, 0)
  const member = real.sampleSenseOccurrences('w:sight', 'w:sight#s5', { viewer: { staff: false, answers: false } })
  check('real index: member sees public, non-answer, non-ambiguous rows; passage first, newer first',
    !member.pending && member.items.map(item => `${item.paperId}:${item.role}`).join() === 'p-old:passage,p-pub:option'
    && member.items[0].sentenceText === sentence && member.items[0].start === 65, JSON.stringify(member.items.map(i => [i.paperId, i.role, i.sentenceText])))
  const staff = real.sampleSenseOccurrences('w:sight', 'w:sight#s5', { viewer: { staff: true, answers: false } })
  check('real index: staff also sees soft-published rows, gaokao before mock',
    staff.items.map(item => `${item.paperId}:${item.role}`).join() === 'p-old:passage,p-soft:passage,p-pub:option', JSON.stringify(staff.items.map(i => i.paperId)))
  check('real index: rows de-duplicated away for the audience are skipped',
    real.sampleSenseOccurrences('w:sight', 'w:sight#s6', { viewer: { staff: false } }).items.length === 0)
  const filledReal = await fillSenseExamples({ index: real, entryId: 'w:sight', senseIds: ['w:sight#s5'], viewer: { staff: false }, access: () => 'open' })
  const ex = filledReal.examples['w:sight#s5']
  check('real index: filled example bolds the word in the sentence', ex && [...ex.text].slice(...ex.highlightRanges[0]).join('') === 'sighted'
    && ex.source.paperId === 'p-old', JSON.stringify(filledReal))
  real.close?.()
} finally {
  rmSync(dir, { recursive: true, force: true })
}

if (failed) {
  console.error(`${failed} check(s) failed`)
  process.exit(1)
}
console.log('verify-otter-entry-sources: all checks passed')
