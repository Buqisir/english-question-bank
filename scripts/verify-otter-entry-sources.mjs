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
import { fillSenseExamples, MAX_PAGES, MAX_SENSES } from '../server/paper-dictionary/senseExamples.mjs'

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
const fakeRows = {
  'w:sight#s5': [row({ id: 1, ambiguous: true }), row({ id: 2, paperId: 'p-missing' }), row({ id: 3 })],
  'w:sight#s6': [row({ id: 4, sentenceText: 'Sighted.', start: 0, end: 7 })],
  'w:sight#s7': [row({ id: 5, role: 'stem' })],
}
const index = {
  ready: true,
  listsReady: () => true,
  pageSenseOccurrences(entryId, senseId, options) {
    calls.push({ entryId, senseId, ...options })
    return { rows: (fakeRows[senseId] ?? []).map(({ id, role }) => ({ id, role: role ?? 'passage', tier: 'gaokao', year: 2024 })), after: 99, done: true }
  },
  senseOccurrencesById: (entryId, senseId, ids) => (fakeRows[senseId] ?? []).filter(item => ids.includes(item.id)),
}
const open = id => (id === 'p-missing' ? 'closed' : 'open')
const result = await fillSenseExamples({ index, entryId: 'w:sight', senseIds: ['w:sight#s5', 'w:sight#s6', 'w:sight#s5'], viewer: { staff: false }, access: open })
const filled = result.examples['w:sight#s5']
check('fills a sense from a non-ambiguous row of an open paper, offsets index the sentence',
  !result.pending && filled && filled.text === sentence && [...filled.text].slice(...filled.highlightRanges[0]).join('') === 'sighted'
  && filled.source.linkable === true && filled.source.locator.sentence === 2 && filled.source.label.endsWith('阅读 B'),
  JSON.stringify(filled))
check('too-short sentences (bare option words) are not used', !result.examples['w:sight#s6'])
check('reads without answers, one page per sense when the sense is read out', calls[0].viewer.answers === false && calls.length === 2)
check('duplicate sense ids are asked once', calls.filter(call => call.senseId === 'w:sight#s5').length === 1)
{
  const stems = await fillSenseExamples({ index, entryId: 'w:sight', senseIds: ['w:sight#s7'], viewer: { staff: false }, access: open })
  check('question stems are not used (planning 12-10)', !stems.pending && !stems.examples['w:sight#s7'], JSON.stringify(stems))
  calls.length = 0
}
{
  // 半截句（长句、结尾没有标点）：有完整句就让开，只有它时照出。
  const half = 'As grizzly bears expand their range, they are increasingly being sighted by humans'
  const halves = { ...index, senseOccurrencesById: (entryId, senseId, ids) => [row({ id: 8, sentenceText: half }), row({ id: 9 })].filter(item => ids.includes(item.id)) }
  const pick = async ids => (await fillSenseExamples({ index: { ...halves, pageSenseOccurrences: () => ({ after: 99, done: true,
    rows: ids.map(id => ({ id, role: 'passage', tier: id === 8 ? 'gaokao' : 'mock', year: 2024 })) }) },
  entryId: 'w:sight', senseIds: ['w:sight#s8'], viewer: { staff: false }, access: open })).examples['w:sight#s8']?.text
  check('a sentence cut off without end punctuation gives way to a whole one', await pick([8, 9]) === sentence)
  check('it is still used when the sense has nothing else', await pick([8]) === half)
  // 从中间切开的后半截：选项里的短语不能顶掉它，正文里的完整句能（BUB-572）。
  const cut = 'she praised his sighted friend for acting on stage.'
  const cuts = { ...index, senseOccurrencesById: (entryId, senseId, ids) => [row({ id: 8, sentenceText: cut, start: 16, end: 23 }),
    row({ id: 10, sentenceText: 'His remarkable sighted friend.', role: 'option', start: 15, end: 22 }), row({ id: 9 })].filter(item => ids.includes(item.id)) }
  const pickCut = async ids => (await fillSenseExamples({ index: { ...cuts, pageSenseOccurrences: () => ({ after: 99, done: true,
    rows: ids.map(id => ({ id, role: id === 10 ? 'option' : 'passage', tier: 'mock', year: 2024 })) }) },
  entryId: 'w:sight', senseIds: ['w:sight#s8'], viewer: { staff: false }, access: open })).examples['w:sight#s8']?.text
  check('an option phrase does not replace the tail of a cut sentence', await pickCut([8, 10]) === cut)
  check('a whole sentence of the passage does', await pickCut([8, 10, 9]) === sentence)
}
{
  // 短文改错的错句、被 Mrs. 切断的句子：只有它也不出。
  for (const over of [{ groupId: 'group:p-public:writing-short-error-correction' }, { cutAtTitle: true }]) {
    const bad = { ...index, senseOccurrencesById: (entryId, senseId, ids) => [row({ id: 8, ...over }), row({ id: 9, sentenceText: `${sentence} ` })].filter(item => ids.includes(item.id)) }
    const pick = async ids => (await fillSenseExamples({ index: { ...bad, pageSenseOccurrences: () => ({ after: 99, done: true,
      rows: ids.map(id => ({ id, role: 'passage', tier: id === 8 ? 'gaokao' : 'mock', year: 2024 })) }) },
    entryId: 'w:sight', senseIds: ['w:sight#s8'], viewer: { staff: false }, access: open })).examples['w:sight#s8']?.text
    check(`${Object.keys(over)[0]}: never an example, the next row is used`, await pick([8]) === undefined && await pick([8, 9]) === sentence)
  }
  // 真题句里挖了好几个空：让位给读得通的，哪怕排在后面一批；只有它时照出。语法填空括号里的提示词从不当例句。
  const crowded = 'They __55__ learned that the sighted man they __56__ was a painter.'
  const blanks = { ...index, senseOccurrencesById: (entryId, senseId, ids) => ids.map(id => row({ id, ...(id < 7 ? { sentenceText: crowded, start: 28, end: 35 } : {}),
    ...(id === 8 ? { sentenceText: 'It is not unusual for graders __56__ (sight) birds in the park.', start: 38, end: 43 } : {}) })) }
  const pickBlanks = async ids => (await fillSenseExamples({ index: { ...blanks, pageSenseOccurrences: () => ({ after: 99, done: true,
    rows: ids.map(id => ({ id, role: 'passage', tier: id < 7 ? 'gaokao' : 'mock', year: 2024 })) }) },
  entryId: 'w:sight', senseIds: ['w:sight#s8'], viewer: { staff: false }, access: open })).examples['w:sight#s8']?.text
  check('a sentence with several blanks gives way to a readable one', await pickBlanks([1, 2, 3, 4, 5, 6, 7]) === sentence)
  check('it is still used when the sense has nothing else', await pickBlanks([1, 2]) === crowded)
  check('the bracketed prompt of a blank is never an example', await pickBlanks([8]) === undefined)
  // 七选五句首的空是前面整整一句：去掉，加粗和回到卷面的位置跟着算。
  const seven = { ...index, senseOccurrencesById: () => [row({ id: 8, groupId: 'group:p-public:seven-choices', sentenceText: '__38__ The sighted man helped them all.', start: 11, end: 18 })],
    pageSenseOccurrences: () => ({ after: 99, done: true, rows: [{ id: 8, role: 'passage', tier: 'mock', year: 2024 }] }) }
  const cutBlank = (await fillSenseExamples({ index: seven, entryId: 'w:sight', senseIds: ['w:sight#s8'], viewer: { staff: false }, access: open })).examples['w:sight#s8']
  check('the blank in front of a seven-choices sentence is cut', cutBlank?.text === 'The sighted man helped them all.' && cutBlank.textOffset === 7
    && cutBlank.text.slice(...cutBlank.highlightRanges[0]) === 'sighted', JSON.stringify(cutBlank))
  // 头六条都不能用：接着看第七条，不是就此没有例句。
  const many = { ...index, pageSenseOccurrences: () => ({ after: 99, done: true, rows: [1, 2, 3, 4, 5, 6, 7].map(id => ({ id, role: 'passage', tier: id < 7 ? 'gaokao' : 'mock', year: 2024 })) }),
    senseOccurrencesById: (entryId, senseId, ids) => ids.map(id => row({ id, ...(id < 7 ? { cutAtTitle: true } : {}) })) }
  check('six unusable rows in front do not leave the sense without an example', (await fillSenseExamples({ index: many, entryId: 'w:sight',
    senseIds: ['w:sight#s8'], viewer: { staff: false }, access: open })).examples['w:sight#s8']?.text === sentence)
}
calls.length = 0
await fillSenseExamples({ index, entryId: 'w:x', senseIds: Array.from({ length: MAX_SENSES + 4 }, (_, n) => `w:x#s${n}`), viewer: {}, access: open })
check(`at most ${MAX_SENSES} senses per entry`, new Set(calls.map(call => call.senseId)).size === MAX_SENSES)
check('index not ready: pending, nothing filled',
  (await fillSenseExamples({ index: { ready: false }, entryId: 'w:x', senseIds: ['w:x#s1'], viewer: {}, access: open })).pending === true)
check('lists not ready: pending',
  (await fillSenseExamples({ index: { ...index, listsReady: () => false }, entryId: 'w:x', senseIds: ['w:x#s1'], viewer: {}, access: open })).pending === true)
// 让出：两个义项之间事件循环能跑别的请求。
let ticks = 0
const timer = setInterval(() => { ticks += 1 }, 0)
const slow = { ...index, pageSenseOccurrences: (...args) => { const until = Date.now() + 5; while (Date.now() < until) { /* busy */ } return index.pageSenseOccurrences(...args) } }
await fillSenseExamples({ index: slow, entryId: 'w:x', senseIds: ['w:x#s1', 'w:x#s2', 'w:x#s3'], viewer: {}, access: open })
clearInterval(timer)
check('yields to the event loop between senses', ticks >= 1, `ticks ${ticks}`)

// 翻页：页与页之间让出、凑够即停、MAX_PAGES 上限。
{
  const pages = []
  let pageTicks = 0
  const pageTimer = setInterval(() => { pageTicks += 1 }, 0)
  const paged = {
    ready: true,
    listsReady: () => true,
    pageSenseOccurrences(entryId, senseId, { after }) {
      pages.push({ senseId, after })
      const busyUntil = Date.now() + 3
      while (Date.now() < busyUntil) { /* busy */ }
      const base = after + 1
      // s-many：每页 1 条真题正文；s-none：永远是看不到的空页、但没读完
      const rows = senseId === 'w:p#s-many' ? [{ id: base, role: 'passage', tier: 'gaokao', year: 2024 }] : []
      return { rows, after: after + 200, done: false }
    },
    senseOccurrencesById: (entryId, senseId, ids) => ids.map(id => row({ id, paperId: 'p-public' })),
  }
  const r = await fillSenseExamples({ index: paged, entryId: 'w:p', senseIds: ['w:p#s-many', 'w:p#s-none'], viewer: {}, access: open })
  clearInterval(pageTimer)
  check('paging stops once enough gaokao passage rows are found', pages.filter(p => p.senseId === 'w:p#s-many').length === 6, JSON.stringify(pages))
  check(`paging stops at ${MAX_PAGES} pages when nothing turns up`, pages.filter(p => p.senseId === 'w:p#s-none').length === MAX_PAGES
    && !r.examples['w:p#s-none'] && Boolean(r.examples['w:p#s-many']))
  check('a sense that hit the page cap without an example is reported (for the log)', JSON.stringify(r.capped) === '["w:p#s-none"]', JSON.stringify(r.capped))
  check('paging yields between pages', pageTicks >= pages.length - 1, `ticks ${pageTicks}, pages ${pages.length}`)
}

// 3. 真实 otter 索引：pageSenseOccurrences / senseOccurrencesById 的可见性、答案隔离、歧义、同文去重、正文优先
const dir = mkdtempSync(path.join(tmpdir(), 'otter-entry-sources-'))
try {
  const real = openOtterIndex({ filePath: path.join(dir, 'otter.sqlite') })
  real.db.prepare("INSERT INTO meta (key, value) VALUES ('index_enabled', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run()
  const add = real.db.prepare(`INSERT INTO paper_index (paper_id, version_name, publication_digest, visibility, tier, year, title, short_title,
    matcher_version, indexed_at, status, error) VALUES (?, 'v1', 'd', ?, ?, ?, ?, ?, 'm', 'now', 'indexed', NULL)`)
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
  const page = (senseId, viewer) => real.pageSenseOccurrences('w:sight', senseId, { viewer, page: 200 })
  const member = page('w:sight#s5', { staff: false, answers: false })
  check('real index: member page keeps public, non-answer, non-ambiguous rows',
    !member.pending && member.done && member.rows.map(r => r.role).sort().join() === 'option,passage', JSON.stringify(member))
  const staff = page('w:sight#s5', { staff: true, answers: false })
  check('real index: staff page also keeps soft-published rows', staff.rows.length === 3, JSON.stringify(staff))
  check('real index: rows de-duplicated away for the audience are skipped', page('w:sight#s6', { staff: false }).rows.length === 0)
  const read = real.senseOccurrencesById('w:sight', 'w:sight#s5', staff.rows.map(r => r.id), { viewer: { staff: false, answers: false } })
  check('real index: reading rows by id re-checks visibility', read.length === 2 && read.every(item => item.paperId !== 'p-soft')
    && read.find(item => item.role === 'passage').sentenceText === sentence, JSON.stringify(read.map(i => [i.paperId, i.role])))
  check('real index: reading by id drops rows whose sense changed after paging',
    real.senseOccurrencesById('w:sight', 'w:sight#s9', staff.rows.map(r => r.id), { viewer: { staff: true } }).length === 0
    && real.senseOccurrencesById('w:other', 'w:sight#s5', staff.rows.map(r => r.id), { viewer: { staff: true } }).length === 0)
  // 短文改错的行不进候选（不占名额）；称呼后面切断的句子回读时标出来。
  occ.run('p-old', 'b-text', 'group:p-old:reading-b', 'w:sight#s4', 'passage', 0, 1)
  const [s4] = page('w:sight#s4', { staff: false }).rows
  const readS4 = () => real.senseOccurrencesById('w:sight', 'w:sight#s4', [s4.id], { viewer: { staff: false } })[0].cutAtTitle
  const cutBefore = readS4()
  real.db.prepare('UPDATE block SET text = ? WHERE paper_id = ? AND block_key = ?').run(`Intro words, by Mrs. ${sentence}`, 'p-old', 'b-text')
  check('real index: a sentence cut after Mrs. is flagged', cutBefore === false && readS4() === true)
  real.db.prepare('UPDATE block SET text = ? WHERE paper_id = ? AND block_key = ?').run(text, 'p-old', 'b-text')
  real.db.prepare("UPDATE occurrence SET group_type = 'errorCorrection' WHERE id = ?").run(s4.id)
  check('real index: error-correction rows are no candidates', page('w:sight#s4', { staff: false }).rows.length === 0)
  // 翻页不漏：前 300 行学生看不到（软发布卷），第 301 行起才有公开真题。
  for (let n = 0; n < 300; n += 1) occ.run('p-soft', 'b-text', 'group:p-soft:reading-b', 'w:sight#s7', 'passage', 0, 1)
  occ.run('p-old', 'b-text', 'group:p-old:reading-b', 'w:sight#s7', 'passage', 0, 1)
  // 真题优先不止在第一页：前 200 行是模拟卷（员工可见），后面才有真题。
  add.run('p-mock', 'public', 'mock', 2026, '2026 模拟', '2026 模拟')
  block.run('p-mock', 'b-text', 'group:p-mock:reading-b', 'paragraph', 'block:p-mock:reading-b:3', text)
  for (let n = 0; n < 200; n += 1) occ.run('p-mock', 'b-text', 'group:p-mock:reading-b', 'w:sight#s8', 'passage', 0, 1)
  occ.run('p-pub', 'b-text', 'group:p-pub:reading-b', 'w:sight#s8', 'passage', 0, 1)
  const deep = await fillSenseExamples({ index: real, entryId: 'w:sight', senseIds: ['w:sight#s7', 'w:sight#s8'], viewer: { staff: false }, access: () => 'open' })
  check('real index: visible gaokao row after 300 invisible rows is still found for a student',
    deep.examples['w:sight#s7']?.source.paperId === 'p-old', JSON.stringify(deep.examples['w:sight#s7']))
  check('real index: gaokao row after 200 mock rows wins over the mock rows',
    deep.examples['w:sight#s8']?.source.paperId === 'p-pub', JSON.stringify(deep.examples['w:sight#s8']))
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
