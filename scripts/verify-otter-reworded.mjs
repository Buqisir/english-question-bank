#!/usr/bin/env node
// 改过字重新发布的卷（BUB-720，契约 §3.2）：没改到的词的判义跟到新原文上，改了的、紧挨着改动的、认不准的留在原处写日志，
// 改回原来的字又显示。以前没跟过来的存量，按旧版原文（没有旧版的按同一句别的判义）挂回，能撤回原样。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { buildPaperIndex, createIndexMatcher, indexPaper, plainBlocks } from '../server/paper-dictionary/otterIndexer.mjs'
import { createOtterWriter } from '../server/paper-dictionary/otterWriter.mjs'
import { createReattachPlanner } from '../server/paper-dictionary/reattach.mjs'
import { createSenseMoveUndoPlanner } from '../server/paper-dictionary/senseMoves.mjs'
import { changedBlankSentences } from '../server/paper-dictionary/textMoves.mjs'

const word = (headword, forms = [], kind = 'word') => [`w:${headword.replaceAll(' ', '-')}`, { entryId: `w:${headword.replaceAll(' ', '-')}`,
  kind, headword, variants: [], forms: forms.map(form => ({ form, tags: [] })), lists: ['3000'], pattern: null, version: 1 }]
const entries = new Map([word('town'), word('map', ['maps']), word('coin', ['coins']), word('ring'), word('hat', ['hats']), word('boat'), word('river'), word('my'), word('life')])
const match = createIndexMatcher(entries)
const G = 'g:reworded'
const paragraph = (id, text) => ({ paragraphId: id, text })
const reading = (...paragraphs) => ({ groupId: G, groupType: 'reading', passage: { paragraphs: paragraphs.map((text, i) => paragraph(`p:${i + 1}`, text)) }, questions: [] })
const cloze = (text, options) => ({ groupId: G, groupType: 'cloze', passage: { paragraphs: [paragraph('p:1', text)] },
  questions: [{ questionId: 'q:41', number: 41, stem: '', options: options.map((text, i) => ({ label: 'ABCD'[i], text })), answer: 'A' }] })
let version = 0
const paperOf = group => ({ paperId: 'paper-mock-reworded', title: '改字 英语', tier: 'mock', year: 2026, versionName: `v${++version}`, publicationDigest: `sha256:${version}`,
  visibility: 'public', groups: [group] })

const directory = mkdtempSync(path.join(tmpdir(), 'eqb-otter-reworded-'))
let files = 0
const open = () => openOtterIndex({ filePath: path.join(directory, `${++files}.sqlite`) })
const write = (index, paper) => indexPaper(index, paper, { match, matcherVersion: 'm' })
const allRows = (index, sql, ...args) => index.db.prepare(sql).all(...args).map(row => ({ ...row }))
const annotations = index => allRows(index, 'SELECT * FROM sense_annotation ORDER BY sense_id')
/** 每一处判成一个各不相同的义项：后面按义项认它还在不在原来的词上。 */
function judge(index, paper, { source = 'agent' } = {}) {
  const { blocks, rows } = buildPaperIndex(paper, { match })
  const hash = new Map(blocks.map(block => [block.blockKey, block.blockHash]))
  const judged = rows.map((row, i) => ({ paperId: paper.paperId, blockKey: row.blockKey, sentence: row.sentence, start: row.start, end: row.end, entryId: row.entryId,
    senseId: `${row.entryId}#s${i + 1}`, blockHash: hash.get(row.blockKey) }))
  assert.equal(index.writeSenseAnnotations(judged, { source, ruleVersion: 'r1' }).accepted, judged.length)
}
/** 现在显示的判义：义项 → 块编号、块内的词、前面的字。 */
const shown = index => new Map(allRows(index, `SELECT b.locator, b.text, o.sentence_start + o.start_cp AS at, o.surface, o.sense_id FROM occurrence o
  JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.sense_id IS NOT NULL`)
  .map(row => [row.sense_id, { locator: row.locator, surface: row.surface, reads: row.text.slice(Math.max(0, row.at - 12), row.at + row.surface.length + 6) }]))
const reasons = index => Object.fromEntries(allRows(index, "SELECT kind, COUNT(*) AS n FROM place_move_log WHERE kind LIKE '%-left:%' GROUP BY kind ORDER BY kind").map(row => [row.kind.split(':')[1], row.n]))

/** 先发 before，全判好，再发 after。kept：还显示的判义数；left：留在原处的，按原因。两条路都走：重发时顺手跟过去；存量用旧版挂回。 */
const FOLLOW = 'follow'
const BACKLOG = 'backlog'
function republish(before, after, way) {
  const old = paperOf(before)
  const next = paperOf(after)
  const index = open()
  write(index, old)
  judge(index, old)
  const was = shown(index)
  if (way === FOLLOW) {
    const { places } = write(index, next)
    assert.equal((places?.reworded ?? 0) + (places?.behind ?? 0) > 0, true, JSON.stringify(places))
    return { index, was, now: shown(index), left: reasons(index), old, next }
  }
  // 存量：判义还在库里、块已经是新的，以前没有跟过来这一步。
  const saved = annotations(index)
  index.close()
  const later = open()
  write(later, next)
  const columns = Object.keys(saved[0])
  for (const row of saved) later.db.prepare(`INSERT INTO sense_annotation (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(row))
  const planner = createReattachPlanner(later.db, { editions: () => [{ versionName: 'v1', blocks: plainBlocks(old) }], ruleVersion: 'reattach-t' })
  const plan = planner.plan(old.paperId)
  const accepted = later.writeSenseMoves([plan], { actor: 'owner:u1', reason: '按原句挂回', ruleVersion: 'reattach-t', undo: false }).accepted
  assert.equal(accepted, plan.items.length)
  assert.equal(planner.plan(old.paperId).items.length, 0, '再跑一遍没有要挂的')
  for (const row of annotations(later)) if (row.rule_version === 'reattach-t') assert.equal(row.source, 'agent', '来源照旧，规则版本写明是挂回的')
  write(later, { ...next, publicationDigest: 'sha256:again' })
  return { index: later, was, now: shown(later), left: plan.left, old, next, saved, plan }
}

const FIRST = 'The old town has a map. People kept many coins there for years. A ring was lost near the river bank.'
const SECOND = 'His hat fell off when the boat turned. Nobody saw the hat again after that day.'
const cases = [
  ['改了一个词', reading(FIRST, SECOND), reading(FIRST.replace('many coins', 'several coins'), SECOND), { gone: ['coins'], left: { beside: 1 } }],
  ['判过的词自己改了', reading(FIRST, SECOND), reading(FIRST.replace('a map', 'a boat'), SECOND), { gone: ['map'], left: { edited: 1 } }],
  ['只改标点和引号', reading(FIRST, SECOND), reading(FIRST.replace('years. A ring', 'years; a ring').replace('map. ', 'map — '), SECOND), { casing: true }],
  ['一段拆成两段', reading(FIRST, SECOND), reading('The old town has a map. People kept many coins there for years.', 'A ring was lost near the river bank.', SECOND), { gone: [], left: {} }],
  ['两段并成一段', reading(FIRST, SECOND), reading(`${FIRST} ${SECOND}`), { gone: [], left: {} }],
  ['段落换了次序又插了一段', reading(FIRST, SECOND), reading('Here is something new.', SECOND, FIRST), { gone: [], left: {} }],
  ['重复的句子不认', reading('A boat came by.', SECOND), reading('A boat came by. A boat came by.', SECOND), { gone: ['boat'], only: 'A boat came', left: { edited: 1 } }],
  ['剩下的三个词只在别的段落里有', reading('He kept a map of the town all through the war.', 'It rained every day in spring.'), reading('He kept a plan for his boat.', 'It rained all day. We sat by the river of the town all morning.'),
    { gone: ['map', 'town'], left: { edited: 2 } }],
  ['短的缩写改动照样跟', reading('That way, they’re less good for the town though.', SECOND), reading('That way, they are less good for the town though.', SECOND), { gone: [], left: {} }],
  ['all of my life 改成 all my life，另一段有 of my life', reading('But I have been writing all of my life.', 'My map is new. It rained in my town in spring.'),
    reading('But I have been writing all my life.', 'My map is new. This was actually the turning point of my life. It rained in my town in spring.'), { gone: ['my', 'life'], left: { edited: 2 } }],
  ['新加的句子在同一段里', reading('But I have been writing all of my map. It rained in spring for many days.'),
    reading('But I have been writing all my map. This was actually the turning point of my map. It rained in spring for many days.'), { gone: ['my', 'map'], left: { edited: 2 } }],
  ['新加的句子接在后面', reading('I have kept all of my map of it since then.'), reading('I have kept all my map and it since then. One of my map of towns is lost.'), { gone: ['my', 'map'], left: { edited: 2 } }],
  ['完形：空那句改了，选项不挂', cloze('He lost the __41__ in town after a long day.', ['map', 'coin', 'ring', 'hat']),
    cloze('He dropped the __41__ in town after a long day.', ['coin', 'map', 'ring', 'boat']), { choice: true }],
]
try {
  for (const way of [FOLLOW, BACKLOG]) {
    for (const [name, before, after, want] of cases) {
      const { index, was, now, left } = republish(before, after, way)
      const what = `${way} ${name}`
      for (const [sense, place] of now) assert.equal(place.surface.toLowerCase(), was.get(sense).surface.toLowerCase(), `${what}: 还在原来的词上`)
      if (want.gone) {
        const gone = [...was].filter(([sense]) => !now.has(sense))
        assert.deepEqual(gone.map(([, place]) => place.surface), want.gone, `${what}: ${JSON.stringify(gone)}`)
        assert.deepEqual(left, want.left, what)
      }
      if (want.casing) assert.equal(now.size >= was.size - 1, true, `${what}: ${now.size}/${was.size} ${JSON.stringify(left)}`)
      if (want.choice) {
        // 原地没动、字也没变的那个选项（C）本来就还在，不算挂。
        assert.deepEqual([...now.values()].filter(place => place.locator.includes('option')).map(place => place.surface), ['ring'], what)
        assert([...now.values()].some(place => place.surface === 'town'), `${what}: 正文照挂`)
        assert(left.choice > 0, what)
        assert.deepEqual(changedBlankSentences(plainBlocks({ paperId: 'x', groups: [before] }), plainBlocks({ paperId: 'x', groups: [after] })).map(item => [item.number, item.before, item.after]),
          [[41, before.passage.paragraphs[0].text, after.passage.paragraphs[0].text]], '空那句改过的题列得出来')
      }
      index.close()
    }
    console.log(`ok ${way === FOLLOW ? '重发时跟过去' : '存量按旧版挂回'}：${cases.length} 种改法`)
  }

  // ---- 改字以后又改回来：留在原处的又显示，跟过去的跟回来 ----
  {
    const { index, was, now, old } = republish(reading(FIRST, SECOND), reading(FIRST.replace('a map', 'a boat'), SECOND), FOLLOW)
    assert.equal(now.size, was.size - 1)
    write(index, { ...old, publicationDigest: 'sha256:back' })
    assert.deepEqual(shown(index), was, '改回原来的字，每一处都回来')
    index.close()
  }

  // ---- 新判的不让位 ----
  {
    const text = FIRST.replace('The old town', 'The very old town')
    const next = open()
    const old = paperOf(reading(FIRST, SECOND))
    write(next, old)
    judge(next, old)
    const stale = annotations(next)
    const paper = paperOf(reading(text, SECOND))
    next.db.exec('DELETE FROM sense_annotation')
    write(next, paper)
    judge(next, paper, { source: 'editor' })
    const columns = Object.keys(stale[0])
    // 位置和新判的不同的（第一句整句后移）才放得进去。
    let put = 0
    for (const row of stale) put += next.db.prepare(`INSERT OR IGNORE INTO sense_annotation (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(row)).changes
    const plan = createReattachPlanner(next.db, { editions: () => [{ versionName: 'v1', blocks: plainBlocks(old) }], ruleVersion: 't' }).plan(old.paperId)
    assert.equal(plan.items.length, 0, '那一处已经有新判断，旧的不顶它')
    assert.deepEqual([put, plan.left], [2, { judged: 2 }])
    // 旧义项已经没有了。
    next.db.exec("DELETE FROM sense_annotation WHERE source = 'editor'")
    write(next, { ...paper, publicationDigest: 'sha256:fresh' })
    const retired = createReattachPlanner(next.db, { editions: () => [{ versionName: 'v1', blocks: plainBlocks(old) }], senseUsable: () => false, ruleVersion: 't' }).plan(old.paperId)
    assert.deepEqual([retired.items.length, retired.left], [0, { retired: 2 }])
    next.close()
  }

  // ---- 挂回能撤，撤完每一条和原来一样 ----
  {
    const { index, saved, plan, old } = republish(reading(FIRST, SECOND), reading(`${FIRST} ${SECOND}`), BACKLOG)
    assert(plan.items.length > 0)
    const undo = createSenseMoveUndoPlanner(index.db, { ruleVersion: 'reattach-t', senseExists: () => true }).plan(old.paperId)
    assert.deepEqual([undo.items.length, undo.rejected], [plan.items.length, []])
    index.writeSenseMoves([undo], { actor: 'owner:u1', reason: '撤回', ruleVersion: 'reattach-t', undo: true })
    assert.deepEqual(annotations(index), saved, '撤回以后一条不差')
    index.close()
  }

  // ---- 两版各判过、都没跟过来：新的那版先挂，没重配就再跑一批也不顶它；换过义项的能撤；名单里要改的照名单 ----
  {
    const index = open()
    const first = paperOf(reading('The town has a map of the river.'))
    const second = paperOf(reading('Look, the town has a map of the river.'))
    const third = paperOf(reading('Look here, the town has a map of the river.'))
    write(index, third)
    const { blocks: [oldest], rows } = buildPaperIndex(first, { match })
    const { blocks: [newer], rows: newerRows } = buildPaperIndex(second, { match })
    const put = (block, row, sense) => index.db.prepare(`INSERT INTO sense_annotation (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, block_hash, sense_id, surface, source, rule_version, annotated_at)
      VALUES (?, ?, 'p:1', 1, ?, ?, ?, ?, ?, ?, 'agent', 'r', '2026-11-01T00:00:00.000Z')`).run(first.paperId, G, row.start, row.end, row.entryId, block.blockHash, sense, row.surface)
    for (const row of rows) put(oldest, row, `${row.entryId}#old`)
    for (const row of newerRows) put(newer, row, `${row.entryId}#new`)
    const saved = annotations(index)
    const planner = () => createReattachPlanner(index.db, { editions: () => [{ blocks: plainBlocks(second) }, { blocks: plainBlocks(first) }], ruleVersion: 'two',
      moves: { 'w:map#new': 'w:map#s9' }, fixes: [{ paperId: first.paperId, senseId: 'w:river#new', around: 'map of the [river].', to: null }, { paperId: first.paperId, senseId: 'w:river#old', around: 'of the [river]', to: 'w:river#s7' }] })
    const plan = planner().plan(first.paperId)
    assert.deepEqual(plan.items.map(item => item.to).sort(), ['w:map#s9', 'w:river#s7', 'w:town#new'])
    assert.deepEqual(plan.left, { fixed: 1, beside: 1, judged: 1 })
    index.writeSenseMoves([plan], { actor: 'owner:u1', reason: 'x', ruleVersion: 'two', undo: false })
    const again = planner().plan(first.paperId)
    assert.deepEqual([again.items.length, again.left], [0, { unusedFix: 1, fixed: 1, beside: 1, judged: 1 }], '还没重配，再跑一批也不顶刚挂上的；挂完的名单条目算没用上')
    const undo = createSenseMoveUndoPlanner(index.db, { ruleVersion: 'two', senseExists: () => false })
    assert.deepEqual(undo.missingSenses, [], '放回去的是没生效的旧行，义项撤了也行')
    index.writeSenseMoves([undo.plan(first.paperId)], { actor: 'owner:u1', reason: 'x', ruleVersion: 'two', undo: true })
    assert.deepEqual(annotations(index), saved)
    index.close()
  }

  // ---- 走写入线程的接口：预演、执行、重配、撤回 ----
  {
    const root = path.join(directory, 'root')
    const data = path.join(root, 'server', 'paper-dictionary', 'otter-data')
    mkdirSync(path.join(data, 'entries'), { recursive: true })
    writeFileSync(path.join(data, 'sense-moves.json'), JSON.stringify({ version: 1, moves: {}, rehome: {} }))
    writeFileSync(path.join(data, 'reattach-fixes.json'), JSON.stringify({ version: 1, places: [] }))
    for (const id of entries.keys()) writeFileSync(path.join(data, 'entries', `${id.replace(':', '-')}.json`), JSON.stringify({ entryId: id, senses: [{ senseId: `${id}#s1` }] }))
    const paper = paperOf(reading('Long ago the town had a map and a ring and a hat.'))
    const bank = path.join(root, 'bank.sqlite')
    const db = new DatabaseSync(bank)
    db.exec('CREATE TABLE canonical_paper_publications (paper_id TEXT, version_name TEXT, publication_digest TEXT, visibility TEXT, is_current INTEGER)')
    db.prepare("INSERT INTO canonical_paper_publications VALUES (?, 'v2', 'sha256:v2', 'public', 1), (?, 'v1', 'sha256:v1', 'public', 0)").run(paper.paperId, paper.paperId)
    db.close()
    const filePath = path.join(root, 'otter.sqlite')
    const made = openOtterIndex({ filePath })
    made.setMeta('index_enabled', '1')
    const text = paper.groups[0].passage.paragraphs[0].text
    for (const surface of ['town', 'map', 'ring', 'hat']) {
      const at = text.indexOf(surface) - 'Long ago '.length
      made.db.prepare(`INSERT INTO sense_annotation (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, block_hash, sense_id, surface, source, rule_version, annotated_at)
        VALUES (?, ?, 'p:1', 1, ?, ?, ?, NULL, ?, ?, 'legacy', 'r0', '2026-11-01T00:00:00.000Z')`).run(paper.paperId, G, at, at + surface.length, `w:${surface}`, `w:${surface}#s1`, surface)
    }
    const saved = annotations(made)
    made.close()
    const writer = createOtterWriter({ rootDir: root, openDatabase: () => new DatabaseSync(bank, { readOnly: true }), paperAssetsDir: root, logger: { info() {}, warn() {} }, pauseMs: 0, sliceRestMaxMs: 0,
      entries, env: { QUESTION_BANK_OTTER_INDEX_PATH: filePath },
      loadPaper: async (_context, ref) => ({ ...structuredClone(paper), versionName: ref.version_name, publicationDigest: ref.publication_digest, visibility: ref.visibility }) })
    assert.equal((await writer.reconcile()).indexed, 1)
    const run = async action => {
      const options = { action, actor: 'owner:u1', reason: '挂回', ruleVersion: 'by-writer', maxPapers: 15 }
      const dry = await writer.senseMoves({ ...options, dryRun: true })
      const done = await writer.senseMoves({ ...options, expect: { rows: dry.rows, digest: dry.digest } })
      await writer.reconcile()
      const index = openOtterIndex({ filePath })
      const result = [done.accepted, shown(index).size, annotations(index)]
      index.close()
      return result
    }
    assert.deepEqual((await run('reattach')).slice(0, 2), [4, 4])
    assert.deepEqual(await run('undo'), [4, 0, saved])
    await writer.stop()
  }

  // ---- 没有块哈希、旧版本也没有：看同一句里别的判义 ----
  {
    const index = open()
    const text = 'Long ago the town had a map and a ring and a hat by the river.'
    const paper = paperOf(reading(text))
    write(index, paper)
    const shift = 'Long ago '.length
    const put = (surface, at, sense) => index.db.prepare(`INSERT INTO sense_annotation (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, block_hash, sense_id, surface, source, rule_version, annotated_at)
      VALUES (?, ?, 'p:1', 1, ?, ?, ?, NULL, ?, ?, 'legacy', 'r0', '2026-11-01T00:00:00.000Z')`).run(paper.paperId, G, at, at + surface.length, `w:${surface}`, sense, surface)
    for (const surface of ['town', 'map', 'ring', 'hat']) put(surface, text.indexOf(surface) - shift, `w:${surface}#s1`)
    put('river', 5, 'w:river#s1')
    const planner = createReattachPlanner(index.db, { editions: () => [], ruleVersion: 't' })
    const plan = planner.plan(paper.paperId)
    // town 离得最近的几条里没有 river 才认得出；四个里位移一致的才挂，不凑数。
    assert(plan.items.every(item => text.slice(item.start, item.end) === item.entryId.slice(2)), JSON.stringify(plan.items))
    assert(!plan.items.some(item => item.entryId === 'w:river'), '位移对不上的不挂')
    index.db.exec("DELETE FROM sense_annotation WHERE entry_id = 'w:river'")
    assert.deepEqual(planner.plan(paper.paperId).items.map(item => item.entryId).sort(), ['w:hat', 'w:map', 'w:ring', 'w:town'])
    index.close()
  }
  console.log('ok 改回去又显示，新判的不让位，挂回能撤，没有旧版的按同一句别的判义认')
} finally { rmSync(directory, { recursive: true, force: true }) }
