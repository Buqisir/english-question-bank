#!/usr/bin/env node
// 专名标记（BUB-564，契约 §7.9）：先预演、对不上就不写、能整批撤；点词按位置读出来；返修时搬得走的跟过去，
// 搬不动、原文改了的不显示并记原因，改回来又显示；标了的几处不进待判，撤掉又回来；统计和 generation 不动。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { NAME_KINDS, planNameMarks, sentenceHasName } from '../server/paper-dictionary/nameMarks.mjs'
import { createNameMarkRoutes, parseNameMarkBody } from '../server/paper-dictionary/nameMarkRoutes.mjs'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper } from '../server/paper-dictionary/otterIndexer.mjs'
import { createOtterWriter } from '../server/paper-dictionary/otterWriter.mjs'
import { matchSideRows } from '../server/paper-dictionary/sideLookup.mjs'
import { pendingForPaper } from '../server/paper-dictionary/senseQueue.mjs'

const word = (headword, forms = []) => [`w:${headword}`, { entryId: `w:${headword}`, kind: 'word', headword, variants: [],
  forms: forms.map(form => ({ form, tags: [] })), lists: ['3000'], pattern: null, version: 1, senses: [{ senseId: `w:${headword}#s1`, pos: 'n.', glossZh: headword }] }]
const entries = new Map([word('rose'), word('rise', ['rose']), word('town'), word('bath'), word('battery'), word('ill'), word('map', ['maps']), word('leaf', ['leaves']), word('leave', ['leaves'])])
const match = createIndexMatcher(entries)
const directory = mkdtempSync(path.join(tmpdir(), 'eqb-otter-names-'))
const PAPER = 'paper-mock-names'
const G = 'g:names'
const FIRST = 'The town has a map. Then Rose went to Bath with a new map. She saw Battery Alexander Trailhead in town.'
const SECOND = 'Interlibrary Loan (ILL) is free in this town. Rose’s map was lost there.'
let version = 0
const paperOf = (paragraphs, stem = 'What does ILL offer?') => ({ paperId: PAPER, title: '专名 英语', tier: 'mock', year: 2026, versionName: `v${++version}`,
  publicationDigest: `sha256:${version}`, visibility: 'public', groups: [{ groupId: G, groupType: 'reading',
    passage: { paragraphs: paragraphs.map((text, i) => ({ paragraphId: `p:${i + 1}`, text })) },
    questions: [{ questionId: 'q:1', number: 1, stem, options: [], answer: 'A' }] }] })
const write = (index, paper) => indexPaper(index, paper, { match, matcherVersion: 'm' })
const all = (index, sql, ...args) => index.db.prepare(sql).all(...args).map(row => ({ ...row }))
const viewer = { staff: true, answers: true }
const spots = [
  ['Rose', 'person', { whole: 'Rose' }], ['Bath', 'place', { whole: 'Bath' }], ['Battery', 'place', { whole: 'Battery Alexander Trailhead' }],
  ['ILL', 'abbr', { whole: 'ILL', full: 'Interlibrary Loan', fullFrom: 'text' }],
]
/** 每个写法的头一处；extra.at 换别的一处。 */
function rowOf(index, surface, kind, extra = {}, locator = null) {
  const found = all(index, `SELECT o.block_key, o.sentence, o.start_cp, o.end_cp, b.block_hash FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.surface = ? AND (? IS NULL OR b.locator = ?) ORDER BY o.ordinal, o.sentence`, surface, locator, locator)[0]
  assert(found, surface)
  return { paperId: PAPER, blockKey: found.block_key, sentence: found.sentence, start: found.start_cp, end: found.end_cp, surface, blockHash: found.block_hash, kind, ...extra }
}
/** 卷面现在点得出来的标记：在哪一段、哪个词 → 类别和要写的名字。 */
const shown = index => Object.fromEntries(all(index, 'SELECT group_id, locator, block_hash, text FROM block ORDER BY ordinal').flatMap(block => {
  const { spans: [answer] } = index.occurrencesAt(PAPER, [{ groupId: block.group_id, locator: block.locator, blockHash: block.block_hash, from: 0, to: 9999 }], { viewer })
  return (answer.names ?? []).map(name => [`${block.locator} ${[...block.text].slice(name.from, name.to).join('')}`, name.text ? `${name.kind} ${name.text}` : name.kind])
}))
const reasons = index => all(index, "SELECT kind FROM place_move_log WHERE kind LIKE 'name%' ORDER BY id").map(row => row.kind)
const mark = (index, rows, ruleVersion = 'names-1') => {
  const plan = planNameMarks(index.db, rows, { action: 'mark', ruleVersion })
  assert.deepEqual(plan.rejected, [])
  return index.writeNameMarks(plan.accepted.map(({ groupId: _g, locator: _l, ...row }) => row), { action: 'mark', actor: 'owner:u1', reason: '归类', ruleVersion })
}
let files = 0
const fresh = paragraphs => {
  const index = openOtterIndex({ filePath: path.join(directory, `${++files}.sqlite`) })
  index.syncEntries(entries)
  write(index, paperOf(paragraphs))
  index.setMeta('index_enabled', '1')
  return index
}
const BEFORE = { 'p:1 Rose': 'person', 'p:1 Bath': 'place', 'p:1 Battery': 'place Battery Alexander Trailhead', 'p:2 ILL': 'abbr Interlibrary Loan' }

try {
  // 前端的类别名和存储允许的类别是同一份。
  const labels = readFileSync(new URL('../app/src/features/dictionary/otterLabels.ts', import.meta.url), 'utf8').match(/NAME_KIND_LABELS[^{]*\{([^}]*)\}/u)[1]
  assert.deepEqual([...labels.matchAll(/^\s*(\w+):/gmu)].map(found => found[1]).sort(), [...NAME_KINDS].sort())

  // ---- 写：权限、预演、对不上、拒收、整批撤 ----
  {
    const index = fresh([FIRST, SECOND])
    const rows = spots.map(spot => rowOf(index, ...spot))
    const call = async (session, body) => {
      const sent = {}
      await createNameMarkRoutes()[0].handle({ request: {}, response: { setHeader() {} }, url: new URL('http://x/api/paper-dictionary/name-marks'),
        context: { authMode: 'enforced', session, readJsonBody: async () => body, sendJson: (_r, status, payload) => Object.assign(sent, { status, payload }),
          otterIndex: { ready: true, db: index.db, planNameMarks: (...args) => writer.planNameMarks(...args), writeNameMarks: (...args) => writer.writeNameMarks(...args) } } })
      return sent
    }
    const bank = new DatabaseSync(path.join(directory, 'bank.sqlite'))
    const writer = createOtterWriter({ rootDir: directory, openDatabase: () => bank, paperAssetsDir: directory, logger: { info() {}, warn() {}, error() {} },
      pauseMs: 0, sliceRestMaxMs: 0, entries, env: { QUESTION_BANK_OTTER_INDEX_PATH: path.join(directory, '1.sqlite') } })
    const owner = { role: 'owner', accountKind: 'human', userId: 'u1' }
    const body = over => ({ action: 'mark', reason: '两人盲判一致', ruleVersion: 'names-1', rows, ...over })
    const counts = () => all(index, 'SELECT pending_count, occurrence_count FROM paper_index')[0]
    const stats = () => all(index, 'SELECT * FROM entry_stat ORDER BY entry_id, audience')
    const queued = () => pendingForPaper(index, entries, PAPER).items.map(item => `${item.blockKey} ${item.surface}`)
    assert.equal((await call({ role: 'member', accountKind: 'human' }, body({ dryRun: true }))).status, 403)
    assert.equal((await call({ role: 'owner', accountKind: 'agent' }, body({ dryRun: true }))).status, 403)
    for (const [over, says] of [[{}, /预演/], [{ dryRun: true, reason: ' ' }, /reason/], [{ dryRun: true, ruleVersion: undefined }, /ruleVersion/],
      [{ dryRun: true, action: 'delete' }, /action/], [{ dryRun: true, action: 'revoke' }, /rows/], [{ dryRun: true, rows: [] }, /rows/]]) {
      assert.throws(() => parseNameMarkBody(body(over)), says)
    }
    const [before, countsBefore, statsBefore, queuedBefore] = [index.generation, counts(), stats(), queued()]
    const dry = await call({ role: 'member', accountKind: 'import_agent', userId: 'a1' }, body({ dryRun: true }))
    assert.deepEqual([dry.status, dry.payload.rows, dry.payload.papers, dry.payload.rejected], [200, 4, 1, []])
    assert.deepEqual(shown(index), {}, '预演不写')
    const wrong = await call(owner, body({ expect: { rows: 4, digest: `sha256:${'0'.repeat(64)}` } }))
    assert.deepEqual([wrong.status, wrong.payload.code], [409, 'OTTER_NAME_PLAN_CHANGED'])
    const relabelled = await call(owner, body({ rows: rows.map(row => ({ ...row, kind: row.kind === 'person' ? 'animal' : row.kind })), expect: dry.payload }))
    assert.equal(relabelled.status, 409, '类别换过也算和预演不同')
    assert.deepEqual(shown(index), {}, '对不上什么也不写')
    const done = await call(owner, body({ expect: dry.payload }))
    assert.deepEqual([done.status, done.payload.accepted, done.payload.rejected], [200, 4, []])
    assert.deepEqual(shown(index), BEFORE)
    assert.deepEqual([index.generation, stats()], [before, statsBefore], '统计和 generation 不动')

    // 待判：这几处挂着的单词行都退出；清单和每卷计数一致。
    const marked = new Set(rows.map(row => `${row.blockKey} ${row.surface}`))
    const rowsAt = all(index, 'SELECT block_key, surface FROM occurrence').filter(row => marked.has(`${row.block_key} ${row.surface}`)).length
    assert(rowsAt >= 4)
    assert.equal(counts().pending_count, countsBefore.pending_count - rowsAt)
    assert.equal(counts().occurrence_count, countsBefore.occurrence_count)
    assert.deepEqual(queued(), queuedBefore.filter(item => !marked.has(item)))

    // 拒收：每种一行。
    const stemIll = rowOf(index, 'ILL', 'abbr', { full: 'Interlibrary Loan', fullFrom: 'text' }, 'q:1')
    const town = rowOf(index, 'town', 'place')
    index.writeSenseAnnotations([{ ...town, entryId: 'w:town', senseId: 'w:town#s1' }], { source: 'agent' })
    const refused = planNameMarks(index.db, [rows[0], { ...rows[1], kind: 'river' }, { ...rows[1], full: 'B', fullFrom: 'text' }, { ...rows[1], blockHash: 'deadbeef00' },
      { ...rows[2], surface: 'battery' }, { ...rows[2], start: rows[2].start + 1, end: rows[2].end + 1 }, { ...rows[3], blockKey: 'nowhere' }, stemIll, town,
      { ...rowOf(index, 'Rose', 'person', { whole: 'Rose Hill' }, 'p:2') }], { action: 'mark', ruleVersion: 'names-2' })
    assert.deepEqual(refused.rejected.map(item => item.reason), ['alreadyMarked', 'incomplete', 'incomplete', 'blockHashMismatch', 'surfaceMismatch', 'surfaceMismatch',
      'unknownBlock', 'fullOutsideText', 'annotated', 'wholeNotFound'])
    assert.equal(refused.rows, 0)
    mark(index, [{ ...stemIll, full: undefined, fullFrom: undefined }], 'names-2')
    assert.equal(shown(index)['q:1 ILL'], 'abbr', '题干里的缩写只写类别')

    // 整批撤：只撤那一批，待判数回来。
    const undoDry = await call(owner, { action: 'revoke', reason: '撤', ruleVersion: 'names-1', dryRun: true })
    assert.equal(undoDry.payload.rows, 4)
    const undone = await call(owner, { action: 'revoke', reason: '撤', ruleVersion: 'names-1', expect: undoDry.payload })
    assert.deepEqual([undone.status, undone.payload.accepted], [200, 4])
    assert.deepEqual(shown(index), { 'q:1 ILL': 'abbr' })
    assert.equal(counts().pending_count, countsBefore.pending_count - 2, '只剩判过的 town 和题干那处')
    await writer.stop()
    bank.close()
    index.close()
    console.log('ok 写：权限、预演、拒收、待判数、整批撤')
  }

  // ---- 点词对回选区 ----
  {
    const names = [{ from: 4, to: 8, kind: 'person', text: 'Rose Hill' }]
    const otter = { entryById: id => entries.get(id), judgedSense: () => ({ entry: entries.get('w:rose'), sense: { senseId: 'w:rose#s1' } }) }
    const row = { sentence: 1, sentenceStart: 0, start: 4, end: 8, surface: 'Rose', entryId: 'w:rose', senseId: null }
    const at = (from, to, surface, rows, answer = {}) => matchSideRows({ spans: [{ stream: {}, leaf: { kind: 'paragraph', id: 'p' }, from, to }],
      answers: [{ state: 'ok', rows, names, ...answer }], word: { surface }, otter }).name
    assert.deepEqual(at(4, 8, 'Rose', [row]), { kind: 'person', text: 'Rose Hill' })
    assert.deepEqual(at(4, 10, 'Rose’s', [row]), { kind: 'person', text: 'Rose Hill' }, '点到的是 Rose’s')
    assert.deepEqual(at(4, 8, 'Rose', [row, { ...row, entryId: 'w:rise' }]), { kind: 'person', text: 'Rose Hill' }, '两个词条拿不准也给')
    assert.deepEqual(at(4, 8, 'Rose', []), { kind: 'person', text: 'Rose Hill' }, '没有出现行也给')
    assert.deepEqual(at(9, 13, 'Rose', [row], { at: [4, 8] }), { kind: 'person', text: 'Rose Hill' }, '带空的段按换算后的位置')
    assert.equal(at(12, 16, 'Hill', []), null)
    // 名字里的标点照字面比；名单里的写法都要认得。
    for (const whole of ['Stratford-upon-Avon', 'C++ (Club) [A/B]', 'Eagle Eyes® Navigator™', 'What’s Up?', 'Smith & Sons']) {
      assert(sentenceHasName({ text: `We saw ${whole.replace('’', "'")} today.` }, 1, whole), whole)
      assert(!sentenceHasName({ text: `We sawx${whole}x today.` }, 1, whole), whole)
    }
    console.log('ok 点词按位置对回')
  }

  // ---- 听力练习页、题本页：只有词和前后文 ----
  {
const TALK = ['M: Hi, Rose.', 'Did you meet Rose Hill in town? [6]', 'W: Yes.', 'The rose is lovely.', 'M: Rose’s map is old.', 'W: So is the town of Bath.', 'They bear a lot of fruit.']
    const index = openOtterIndex({ filePath: path.join(directory, 'talk.sqlite') })
    index.syncEntries(entries)
    const paper = paperOf([])
    paper.groups = [{ groupId: G, groupType: 'listening', questions: [{ questionId: 'q:1', number: 1, stem: 'What is old?', options: [], answer: 'A' }] }]
    paper.listeningAnalysis = { materials: { s1: { questionIds: ['q:1'], sentences: TALK.map((en, i) => ({ id: `s${i + 1}`, en })) } } }
    write(index, paper)
    index.setMeta('index_enabled', '1')
    const places = all(index, "SELECT o.block_key, o.sentence, o.start_cp, o.end_cp, o.surface, b.block_hash, b.block_kind FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.surface IN ('Rose', 'Bath') GROUP BY 1, 2, 3 ORDER BY b.ordinal, o.start_cp")
    assert.deepEqual(places.map(place => `${place.block_kind} ${place.surface}`), ['transcript Rose', 'transcript Rose', 'transcript Rose', 'transcript Bath'])
    const rowAt = (place, kind, whole) => ({ paperId: PAPER, blockKey: place.block_key, sentence: place.sentence, start: place.start_cp, end: place.end_cp,
      surface: place.surface, blockHash: place.block_hash, kind, ...(whole ? { whole } : {}) })
    mark(index, [rowAt(places[0], 'person'), rowAt(places[1], 'place', 'Rose Hill'), rowAt(places[3], 'place')])
    const near = (word, before, after, as = viewer, groupId = G) => index.nameNear(PAPER, { groupId, word, before, after }, { viewer: as }).nameMark
    assert.deepEqual(near('Rose', 'M: Hi, ', '. Did you meet Rose Hill in town? W: Yes.'), { kind: 'person' }, '页面上去掉了题号也认得')
    assert.deepEqual(near('Rose', 'Did you meet ', ' Hill in town? 你在镇上'), { kind: 'place', text: 'Rose Hill' }, '只给这一句也认得')
    assert.deepEqual(near('Rose', 'M: Really?\nW: Did you meet ', ' Hill in town?\nM: Not yet.'), { kind: 'place', text: 'Rose Hill' }, '整段原文里带说话人和换行也认得')
    assert.deepEqual(near('Rose', 'Woman: Did you meet ', ' Hill in town? Man: Not yet.'), { kind: 'place', text: 'Rose Hill' })
    assert.equal(near('Rose', '', ''), null, '分不出是哪一处就不给')
    assert.equal(near('Rose’s', '', ' map is old.'), null, '没标的那处不给')
    assert.equal(near('rose', 'Yes. The ', ' is lovely.'), null, '小写的 rose 是普通词')
    assert.equal(near('Rose', 'I saw ', ' yesterday.'), null, '前后文对不上不给')
    assert.equal(near('Bath', 'the town of ', '.', viewer, 'g:other'), null)
    assert.deepEqual(near('Bath', 'the town of ', '.', {}), { kind: 'place' })
    index.writeSenseAnnotations([{ ...rowAt(places[3], 'place'), entryId: 'w:bath', senseId: 'w:bath#s1' }], { source: 'agent' })
    assert.equal(near('Bath', 'the town of ', '.'), null, '判过本文义的以本文义为准')
    // 判过的短语（BUB-765）：短语自己的词给编号，夹在中间的不给；没判过的不给；单词自己判过的，短语仍领头，单词的义一起给。
    const phraseAt = (word, before, after) => index.nameNear(PAPER, { groupId: G, word, before, after }, { viewer }).phrase
    const fruit = all(index, "SELECT block_key, group_id, ordinal FROM block WHERE text LIKE '%bear a lot%'")[0]
    index.db.prepare("INSERT INTO entry (entry_id, kind, headword, lists_json) VALUES ('w:bear-fruit', 'phrase', 'bear fruit', '[]')").run()
    index.db.prepare(`INSERT INTO occurrence (paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start, start_cp, end_cp, surface, entry_id, role, parts_json)
      VALUES (?, ?, ?, 'listening', ?, 1, 0, 5, 24, 'bear a lot of fruit', 'w:bear-fruit', 'transcript', '[[5,9],[19,24]]')`).run(PAPER, fruit.block_key, fruit.group_id, fruit.ordinal)
    assert.equal(phraseAt('bear', 'They ', ' a lot of fruit.'), null, '没判过的短语不给')
    index.db.exec("UPDATE occurrence SET sense_id = 'w:bear-fruit#s1' WHERE entry_id = 'w:bear-fruit'")
    assert.deepEqual(phraseAt('bear', 'They ', ' a lot of fruit.'), { entryId: 'w:bear-fruit', senseId: 'w:bear-fruit#s1' })
    assert.deepEqual(phraseAt('fruit', 'bear a lot of ', '.'), { entryId: 'w:bear-fruit', senseId: 'w:bear-fruit#s1' })
    assert.equal(phraseAt('lot', 'They bear a ', ' of fruit.'), null, '夹在中间的词不给')
    // 按词形挂在别的词条上的（bore 挂 w:bore，left 挂 w:left）：短语没夹别的词时也算短语自己的词。
    index.db.exec("UPDATE entry SET headword = 'carry a lot of fruit' WHERE entry_id = 'w:bear-fruit'; UPDATE occurrence SET parts_json = NULL WHERE entry_id = 'w:bear-fruit'")
    assert.deepEqual(phraseAt('bear', 'They ', ' a lot of fruit.'), { entryId: 'w:bear-fruit', senseId: 'w:bear-fruit#s1' })
    index.db.exec("UPDATE entry SET headword = 'bear fruit' WHERE entry_id = 'w:bear-fruit'; UPDATE occurrence SET parts_json = '[[5,9],[19,24]]' WHERE entry_id = 'w:bear-fruit'")
    index.db.prepare(`INSERT INTO occurrence (paper_id, block_key, group_id, group_type, ordinal, sentence, sentence_start, start_cp, end_cp, surface, entry_id, sense_id, role)
      VALUES (?, ?, ?, 'listening', ?, 1, 0, 5, 9, 'bear', 'w:bear', 'w:bear#s2', 'transcript')`).run(PAPER, fruit.block_key, fruit.group_id, fruit.ordinal)
    assert.deepEqual(index.nameNear(PAPER, { groupId: G, word: 'bear', before: 'They ', after: ' a lot of fruit.' }, { viewer }),
      { nameMark: null, phrase: { entryId: 'w:bear-fruit', senseId: 'w:bear-fruit#s1' }, sense: { entryId: 'w:bear', senseId: 'w:bear#s2' } })
    index.db.exec("UPDATE paper_index SET visibility = 'staff'")
    assert.equal(near('Rose', 'M: Hi, ', '. Did you meet', {}), null, '看不到这份卷的读者不给')
    index.close()

    // 每周导出：义项在前、专名标记接在后面，行数分开报。
    const file = path.join(directory, 'export.ndjson')
    const ran = spawnSync(process.execPath, [fileURLToPath(new URL('./paper-dictionary/otter-index/export-annotations.mjs', import.meta.url)), '--out', file],
      { encoding: 'utf8', env: { ...process.env, QUESTION_BANK_OTTER_INDEX_PATH: path.join(directory, 'talk.sqlite') } })
    assert.equal(ran.status, 0, ran.stderr)
    const { rows, nameMarks } = JSON.parse(ran.stdout)
    assert.deepEqual([rows, nameMarks], [1, 3])
    const lines = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(lines.map(line => line.table ?? 'sense'), ['sense', 'name_mark', 'name_mark', 'name_mark'])
    assert.deepEqual([lines[2].surface, lines[2].kind, lines[2].whole, lines[2].ruleVersion], ['Rose', 'place', 'Rose Hill', 'names-1'])
    console.log('ok 听力原文按前后文认名字、每周导出')
  }

  // ---- 替换：以前把名字判成普通意思的，撤旧判、标专名；整批撤回 ----
  {
    const TABLES = ['occurrence', 'sense_annotation', 'name_mark', 'entry_stat', 'sense_stat', 'entry_facet', 'entry_group', 'paper_index']
    const THIRD = 'Mr Leaves had a map.'
    const dump = index => Object.fromEntries(TABLES.map(table => [table, all(index, `SELECT * FROM ${table}`).map(row => JSON.stringify({ ...row, indexed_at: null })).sort()]))
    const statsRight = (index, why) => {
      const now = dump(index)
      index.recomputeAllStats()
      const again = dump(index)
      for (const table of ['occurrence', 'entry_stat', 'sense_stat', 'entry_facet', 'entry_group']) assert.deepEqual(again[table], now[table], `${why}：${table} 和整库重算一样`)
    }
    const options = { actor: 'owner:u1', reason: '名字判成了普通意思', ruleVersion: 'fix-1' }
    const run = (index, rows, action, more = {}) => index.writeNameMarks(rows, { ...options, action, ...more })
    const judge = (index, row, entry, source = 'agent') => index.writeSenseAnnotations([{ ...row, entryId: entry, senseId: `${entry}#s1` }], { source, ruleVersion: 'agent-v1' })
    const start = () => {
      const index = fresh([FIRST, SECOND, THIRD])
      const [rose, bath, battery] = spots.map(spot => rowOf(index, ...spot))
      const leaves = rowOf(index, 'Leaves', 'person')
      assert.equal(all(index, "SELECT COUNT(*) AS n FROM occurrence WHERE surface = 'Leaves'")[0].n, 2)
      judge(index, rose, 'w:rose')
      judge(index, bath, 'w:bath', 'legacy')
      judge(index, leaves, 'w:leaf') // Leaves 挂着 leaf、leave 两个候选，判义时 leave 那行删掉了
      mark(index, [battery], 'names-0')
      return { index, rows: [{ ...rose, old: 'w:rose#s1' }, { ...bath, old: 'w:bath#s1' }, { ...battery, whole: undefined, kind: 'org', old: { kind: 'place', whole: battery.whole } },
        { ...leaves, old: 'w:leaf#s1' }] }
    }
    const AFTER = { 'p:1 Rose': 'person', 'p:1 Bath': 'place', 'p:1 Battery': 'org', 'p:3 Leaves': 'person' }

    {
      const { index, rows } = start()
      const [before, generation] = [dump(index), index.generation]
      // 对不上的一处一处拒收，别的照写。
      const plan = planNameMarks(index.db, [{ ...rows[0], old: 'w:rose#s2' }, { ...rows[1], old: undefined }, { ...rows[2], old: { kind: 'place' } },
        { ...rowOf(index, 'town', 'place'), old: 'w:town#s1' }, { ...rowOf(index, 'ILL', 'abbr'), old: { kind: 'abbr' } }], { ...options, action: 'replace' })
      assert.deepEqual(plan.rejected.map(item => [item.reason, item.now]), [['oldMismatch', ['w:rose#s1']], ['incomplete', undefined],
        ['oldMismatch', { kind: 'place', whole: 'Battery Alexander Trailhead', full: null }], ['oldMismatch', []], ['oldMismatch', null]])
      const done = run(index, rows, 'replace')
      assert.deepEqual([done.accepted, done.rejected, done.senses], [4, [], 3])
      assert.deepEqual(shown(index), AFTER, '马上点得出名字')
      const { spans: [spot] } = index.occurrencesAt(PAPER, [{ groupId: G, locator: 'p:1', blockHash: rows[0].blockHash, from: 0, to: 9999 }], { viewer })
      assert.deepEqual(spot.rows.filter(row => ['Rose', 'Bath'].includes(row.surface)).map(row => [row.surface, row.senseId]), [['Rose', null], ['Bath', null]])
      assert.equal(index.generation, generation + 1)
      assert.equal(all(index, 'SELECT COUNT(*) AS n FROM sense_annotation')[0].n, 0)
      assert.equal(all(index, 'SELECT pending_count FROM paper_index')[0].pending_count, JSON.parse(before.paper_index[0]).pending_count, '撤了判义又标了名字，待判数不变')
      statsRight(index, '替换后')
      const logged = all(index, "SELECT entry_id, detail FROM sense_misfit_log WHERE action = 'name-replace' ORDER BY id")
      assert.deepEqual(logged.map(row => row.entry_id), ['w:rose', 'w:bath', '', 'w:leaf'])
      assert.deepEqual(JSON.parse(logged[1].detail).replaced.senses, before.sense_annotation.map(row => JSON.parse(row)).filter(row => row.entry_id === 'w:bath')
        .map(({ indexed_at: _, ...row }) => row), '旧行原样留在日志里')
      const undone = run(index, null, 'revoke')
      assert.deepEqual([undone.accepted, undone.notRestored, undone.senses], [4, [], 3])
      assert.deepEqual(dump(index), before, '撤回后和替换前逐行一样')
      statsRight(index, '撤回后')
      index.close()
    }

    // 替换后整卷重配过：leave 那行又回来了，撤回时和当初判义一样只留 leaf。
    {
      const { index, rows } = start()
      const before = dump(index)
      run(index, rows, 'replace')
      write(index, paperOf([FIRST, SECOND, THIRD]))
      assert.equal(all(index, "SELECT COUNT(*) AS n FROM occurrence WHERE surface = 'Leaves'")[0].n, 2)
      assert.deepEqual(shown(index), AFTER)
      run(index, null, 'revoke')
      const strip = rows => rows.map(row => JSON.stringify({ ...JSON.parse(row), id: null })).sort()
      assert.deepEqual([strip(dump(index).occurrence), dump(index).sense_annotation, dump(index).name_mark],
        [strip(before.occurrence), before.sense_annotation, before.name_mark])
      statsRight(index, '重配后撤回')
      index.close()
    }

    // 返修搬走后再撤回：旧义项跟到新位置；又判过的、改了字的、旧义项没有了的不放，标记照撤。
    {
      const { index, rows } = start()
      run(index, rows, 'replace')
      write(index, paperOf(['A new start here.', FIRST, SECOND, THIRD]))
      assert.deepEqual(shown(index), { 'p:2 Rose': 'person', 'p:2 Bath': 'place', 'p:2 Battery': 'org', 'p:4 Leaves': 'person' })
      run(index, null, 'revoke')
      assert.deepEqual(all(index, 'SELECT locator, entry_id, sense_id, source, rule_version FROM sense_annotation ORDER BY entry_id'), [
        { locator: 'p:2', entry_id: 'w:bath', sense_id: 'w:bath#s1', source: 'legacy', rule_version: 'agent-v1' },
        { locator: 'p:4', entry_id: 'w:leaf', sense_id: 'w:leaf#s1', source: 'agent', rule_version: 'agent-v1' },
        { locator: 'p:2', entry_id: 'w:rose', sense_id: 'w:rose#s1', source: 'agent', rule_version: 'agent-v1' }])
      assert.deepEqual(all(index, 'SELECT surface, sense_id FROM occurrence WHERE sense_id IS NOT NULL ORDER BY surface'),
        [{ surface: 'Bath', sense_id: 'w:bath#s1' }, { surface: 'Leaves', sense_id: 'w:leaf#s1' }, { surface: 'Rose', sense_id: 'w:rose#s1' }], '卷面上也判回来了')
      assert.deepEqual(shown(index), { 'p:2 Battery': 'place Battery Alexander Trailhead' }, '改过类别的回到原来的标记')
      statsRight(index, '搬走后撤回')
      const settled = dump(index)
      write(index, paperOf(['A new start here.', FIRST, SECOND, THIRD]))
      assert.deepEqual(dump(index).sense_annotation, settled.sense_annotation)
      index.close()
    }
    {
      const { index, rows } = start()
      run(index, rows, 'replace')
      judge(index, rows[0], 'w:rose', 'editor')
      const plan = planNameMarks(index.db, null, { ...options, action: 'revoke', senseUsable: senseId => senseId !== 'w:bath#s1' })
      assert.deepEqual(plan.notRestored.map(item => [item.row.surface, item.reason, item.old]), [['Rose', 'rejudged', 'w:rose#s1'], ['Bath', 'senseGone', 'w:bath#s1']])
      write(index, paperOf([FIRST.replace('went to Bath', 'drove to Bath'), SECOND, THIRD.replace('Mr Leaves', 'Mr Brown')]))
      assert.deepEqual(planNameMarks(index.db, null, { ...options, action: 'revoke' }).notRestored.map(item => item.reason).includes('reworded'), true)
      const undone = run(index, null, 'revoke')
      assert.deepEqual([undone.accepted, all(index, "SELECT COUNT(*) AS n FROM name_mark WHERE rule_version = 'fix-1'")[0].n], [4, 0], '放不回去的标记也撤')
      index.close()
    }
    // 卷撤下期间撤回：不动，等卷回来。
    {
      const { index, rows } = start()
      run(index, rows, 'replace')
      index.removePaper(PAPER)
      assert.deepEqual(planNameMarks(index.db, null, { ...options, action: 'revoke' }).rejected.map(item => item.reason), Array(4).fill('unknownBlock'))
      index.close()
    }
    // 写到一半出错：整批退回。
    {
      const { index, rows } = start()
      const before = dump(index)
      index.db.exec("CREATE TRIGGER stop_battery BEFORE INSERT ON name_mark WHEN NEW.surface = 'Battery' BEGIN SELECT RAISE(ABORT, 'stopped'); END")
      assert.throws(() => run(index, rows, 'replace'), /stopped/)
      assert.deepEqual(dump(index), before)
      index.close()
    }
    // 先标专名、后来又判了义：换掉、撤回，两样都在；同一批不许换两次；后来又被换掉的批次撤回时报出来；标了误配的如实报。
    {
      const index = fresh([FIRST, SECOND])
      const bath = rowOf(index, 'Bath', 'place')
      mark(index, [bath], 'names-0')
      index.writeSenseAnnotations([{ ...bath, entryId: 'w:bath', senseId: 'w:bath#s1' }], { source: 'agent' })
      const before = dump(index)
      const batch = (rows, action, ruleVersion) => index.writeNameMarks(rows, { ...options, action, ruleVersion })
      assert.equal(batch([{ ...bath, old: 'w:bath#s1' }], 'replace', 'fix-a').accepted, 1)
      assert.deepEqual(batch([{ ...bath, kind: 'org', old: { kind: 'place' } }], 'replace', 'fix-a').rejected.map(item => item.reason), ['sameBatch'])
      assert.equal(batch([{ ...bath, kind: 'org', old: { kind: 'place' } }], 'replace', 'fix-b').accepted, 1)
      assert.deepEqual(planNameMarks(index.db, null, { action: 'revoke', ruleVersion: 'fix-a' }).rejected.map(item => item.reason), ['replacedLater'])
      assert.equal(batch(null, 'revoke', 'fix-b').accepted, 1)
      assert.equal(batch(null, 'revoke', 'fix-a').accepted, 1)
      assert.deepEqual(dump(index), before, '判义和更早的标记都放回')
      batch([{ ...bath, old: 'w:bath#s1' }], 'replace', 'fix-a')
      index.writeSenseMisfits([{ ...bath, entryId: 'w:bath' }], { action: 'mark', actor: 'owner:u1', reason: 'x', ruleVersion: 'misfit' })
      assert.deepEqual(batch(null, 'revoke', 'fix-a').notRestored.map(item => item.reason), ['notACandidate'])
      statsRight(index, '误配后撤回')
      index.close()
    }
    // 早一版建的表没有 replaced_json：写入线程打开时补上，行都在。
    {
      const { index } = start()
      index.db.exec('ALTER TABLE name_mark DROP COLUMN replaced_json')
      index.close()
      const again = openOtterIndex({ filePath: path.join(directory, `${files}.sqlite`) })
      assert.deepEqual(shown(again), { 'p:1 Battery': 'place Battery Alexander Trailhead' })
      assert('replaced_json' in all(again, 'SELECT * FROM name_mark')[0])
      again.close()
    }
    assert.throws(() => parseNameMarkBody({ action: 'replace', reason: 'x', ruleVersion: 'fix-1', dryRun: true, rows: Array(21).fill({}) }), /20/)
    console.log('ok 替换：核对旧义项、统计、撤回、返修搬走后撤回、中途出错退回')
  }

  // ---- 返修 ----
  const cases = [
    ['搬走：前面插了一段、拆了一段', [FIRST, SECOND], ['A new start here.', 'The town has a map. Then Rose went to Bath with a new map.', 'She saw Battery Alexander Trailhead in town.', SECOND],
      { 'p:2 Rose': 'person', 'p:2 Bath': 'place', 'p:3 Battery': 'place Battery Alexander Trailhead', 'p:4 ILL': 'abbr Interlibrary Loan' }, []],
    ['同一段里改了别的句子', [FIRST, SECOND], [FIRST.replace('The town has a map', 'The old town has one map'), SECOND], BEFORE, []],
    ['搬不动：重复的句子认不准', ['Rose came in.', SECOND], ['Rose came in. Rose came in.', SECOND], { 'p:2 ILL': 'abbr Interlibrary Loan' }, ['name-left:edited']],
    ['名字自己改了', [FIRST, SECOND], [FIRST.replace('Bath', 'Paris'), SECOND], { ...BEFORE, 'p:1 Bath': undefined }, ['name-left:edited']],
    ['紧挨着的字改了', [FIRST, SECOND], [FIRST.replace('Then Rose', 'Later Rose'), SECOND], { ...BEFORE, 'p:1 Rose': undefined }, ['name-left:beside']],
    ['同一句里全称改了：只写缩写', [FIRST, SECOND], [FIRST, SECOND.replace('Interlibrary Loan', 'International Library Loan')], { ...BEFORE, 'p:2 ILL': 'abbr' }, []],
    ['整名的别的部分改了：点到的词没变也不显示', [FIRST, SECOND], [FIRST.replace('Trailhead', 'Park'), SECOND], { ...BEFORE, 'p:1 Battery': undefined }, ['name-left:edited']],
  ]
  for (const [name, before, after, want, left] of cases) {
    const index = fresh(before)
    const first = before[0] === FIRST ? spots : [spots[0], spots[3]]
    mark(index, first.map(spot => rowOf(index, ...spot)))
    const was = shown(index)
    const count = all(index, 'SELECT COUNT(*) AS n FROM name_mark')[0].n
    write(index, paperOf(after))
    assert.deepEqual(shown(index), Object.fromEntries(Object.entries(want).filter(([, value]) => value)), name)
    assert.deepEqual(reasons(index).filter(kind => kind.includes('-left:')), left, name)
    assert.equal(all(index, 'SELECT COUNT(*) AS n FROM name_mark')[0].n, count, `${name}: 一行没丢`)
    write(index, paperOf(before))
    assert.deepEqual(shown(index), was, `${name}: 改回来又都显示`)
    index.close()
  }
  // 全称在另一段、只改那一段：缩写这一段没动，也只写缩写。
  {
    const apart = ['The Interlibrary Loan service opened a map room.', 'You can ask ILL for a map.']
    const index = fresh(apart)
    mark(index, [rowOf(index, 'ILL', 'abbr', { full: 'interlibrary loan', fullFrom: 'text' }, 'p:2')])
    assert.deepEqual(shown(index), { 'p:2 ILL': 'abbr interlibrary loan' })
    write(index, paperOf([apart[0].replace('Interlibrary Loan', 'Reinterlibrary Loan'), apart[1]]))
    assert.deepEqual(shown(index), { 'p:2 ILL': 'abbr' }, '只是另一个词的后半截不算')
    write(index, paperOf([apart[0].replace('Interlibrary Loan', 'Book Loan'), apart[1]]))
    assert.deepEqual(shown(index), { 'p:2 ILL': 'abbr' })
    assert.deepEqual(planNameMarks(index.db, [rowOf(index, 'ILL', 'abbr', { full: 'Interlibrary Loan', fullFrom: 'text' }, 'q:1')], { action: 'mark', ruleVersion: 'x' }).rejected.map(item => item.reason), ['fullOutsideText'])
    write(index, paperOf(apart))
    assert.deepEqual(shown(index), { 'p:2 ILL': 'abbr interlibrary loan' })
    index.db.exec("DELETE FROM name_mark")
    assert.deepEqual(planNameMarks(index.db, [rowOf(index, 'ILL', 'abbr', { full: 'Illness Line', fullFrom: 'text' }, 'p:2')], { action: 'mark', ruleVersion: 'x' }).rejected.map(item => item.reason), ['fullNotFound'])
    index.close()
  }
  // 位置和存的写法对不上（旧块丢了、按别的切句规则还原）：不显示，重配时也不动它。
  {
    const index = fresh([FIRST, SECOND])
    mark(index, [rowOf(index, ...spots[0])])
    index.db.exec('UPDATE name_mark SET start_cp = start_cp + 1, end_cp = end_cp + 1')
    assert.deepEqual(shown(index), {})
    index.close()
  }
  console.log(`ok 返修：${cases.length} 种改法`)

  // ---- 撤下再上：没有别的判义时，旧块也要留着换位置 ----
  {
    const index = fresh([FIRST, SECOND])
    mark(index, spots.map(spot => rowOf(index, ...spot)))
    index.removePaper(PAPER)
    write(index, paperOf(['A new start here.', FIRST, SECOND]))
    assert.deepEqual(Object.keys(shown(index)), ['p:2 Rose', 'p:2 Bath', 'p:2 Battery', 'p:3 ILL'])
    index.close()
    console.log('ok 撤下再上')
  }

  // ---- 旧库文件还没有这张表时，只读连接照常点词 ----
  {
    const index = fresh([FIRST])
    index.db.exec('DROP TABLE name_mark')
    index.close()
    const readOnly = openOtterIndex({ filePath: path.join(directory, `${files}.sqlite`), readOnly: true })
    assert.deepEqual(shown(readOnly), {})
    assert(pendingForPaper(readOnly, entries, PAPER).items.length > 0)
    readOnly.close()
    console.log('ok 没有表时当没有标记')
  }
} finally {
  rmSync(directory, { recursive: true, force: true })
}
