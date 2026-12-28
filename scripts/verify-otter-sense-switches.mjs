#!/usr/bin/env node
// 换词条（BUB-401，契约 §7.10）：一个写法是两个词条、判到了错的那个。先预演、对不上就不写；撤旧写新，两边统计都对；
// agent 判的也能换；重配、重发、全量重建后不变回去；整批撤回逐行一样。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DIFFICULTY_BANDS, bandFingerprint, difficultyLexicon, frozenBandsOf, passageDifficulty } from '../server/paper-dictionary/otterInsights.mjs'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper } from '../server/paper-dictionary/otterIndexer.mjs'
import { createOtterWriter } from '../server/paper-dictionary/otterWriter.mjs'
import { planSenseSwitches, sharedFormEntries } from '../server/paper-dictionary/senseSwitch.mjs'
import { createSenseSwitchRoutes, parseSenseSwitchBody } from '../server/paper-dictionary/senseSwitchRoutes.mjs'
import { pendingForPaper } from '../server/paper-dictionary/senseQueue.mjs'

const word = (headword, forms = []) => [`w:${headword}`, { entryId: `w:${headword}`, kind: 'word', headword, variants: [], lists: ['3000'], pattern: null, version: 1,
  forms: forms.map(form => ({ form, tags: [] })), senses: ['s1', 's2'].map(id => ({ senseId: `w:${headword}#${id}`, pos: 'n.', glossZh: headword })) }]
const entries = new Map([word('meaning'), word('mean', ['meaning']), word('clean', ['cleaner']), word('cleaner'), word('town'), word('name')])
entries.sharedForms = { meaning: ['w:meaning', 'w:mean'], cleaner: ['w:clean', 'w:cleaner'] }
const match = createIndexMatcher(entries)
const directory = mkdtempSync(path.join(tmpdir(), 'eqb-otter-switch-'))
const dataDir = path.join(directory, 'server/paper-dictionary/otter-data')
mkdirSync(path.join(dataDir, 'entries'), { recursive: true })
writeFileSync(path.join(dataDir, 'shared-forms.json'), JSON.stringify({ forms: entries.sharedForms, exclusive: { town: ['w:town', 'w:name'] } }))
for (const entry of entries.values()) writeFileSync(path.join(dataDir, 'entries', `${entry.entryId.replace(':', '-')}.json`), JSON.stringify(entry))
const shared = sharedFormEntries(dataDir)
const PAPER = 'paper-mock-switch'
const G = 'g:switch'
const FIRST = 'The town has a name, meaning a crispy hill. She was a cleaner in town.'
const SECOND = 'The meaning of the name is lost.'
const THIRD = 'Meaning well is not enough for a town.'
let version = 0
const paperOf = (paragraphs, paperId = PAPER) => ({ paperId, title: '换词条 英语', tier: 'mock', year: 2026, versionName: `v${++version}`, publicationDigest: `sha256:${version}`,
  visibility: 'public', groups: [{ groupId: G, groupType: 'reading', passage: { paragraphs: paragraphs.map((text, i) => ({ paragraphId: `p:${i + 1}`, text })) }, questions: [] }] })
const write = (index, paper) => indexPaper(index, paper, { match, matcherVersion: 'm' })
const all = (index, sql, ...args) => index.db.prepare(sql).all(...args).map(row => ({ ...row }))
const rowOf = (index, surface, locator, paperId = PAPER) => {
  const found = all(index, `SELECT o.block_key, o.sentence, o.start_cp, o.end_cp, b.block_hash FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.surface = ? AND b.locator = ? AND o.paper_id = ? ORDER BY o.sentence`, surface, locator, paperId)[0]
  assert(found, surface)
  return { paperId, blockKey: found.block_key, sentence: found.sentence, start: found.start_cp, end: found.end_cp, surface, blockHash: found.block_hash }
}
const TABLES = ['occurrence', 'sense_annotation', 'entry_stat', 'sense_stat', 'entry_facet', 'entry_group', 'paper_index']
const dump = index => Object.fromEntries(TABLES.map(table => [table, all(index, `SELECT * FROM ${table}`).map(row => JSON.stringify({ ...row, indexed_at: null })).sort()]))
const loose = rows => rows.map(row => JSON.stringify({ ...JSON.parse(row), id: null })).sort()
const statsRight = (index, why) => {
  const now = dump(index)
  index.recomputeAllStats()
  const again = dump(index)
  for (const table of ['occurrence', 'entry_stat', 'sense_stat', 'entry_facet', 'entry_group']) assert.deepEqual(again[table], now[table], `${why}：${table} 和整库重算一样`)
}
const judge = (index, row, senseId, source = 'agent') => index.writeSenseAnnotations([{ ...row, entryId: senseId.split('#')[0], senseId }], { source, ruleVersion: 'old-1' })
const at = index => Object.fromEntries(all(index, `SELECT b.locator, o.surface, o.entry_id, o.sense_id, o.sense_source FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
  WHERE o.surface IN ('meaning', 'Meaning', 'cleaner') ORDER BY o.ordinal, o.entry_id`).map(row => [`${row.locator} ${row.surface} ${row.entry_id}`, `${row.sense_id} ${row.sense_source}`]))
let files = 0
const start = () => {
  const index = openOtterIndex({ filePath: path.join(directory, `${++files}.sqlite`) })
  index.syncEntries(entries)
  write(index, paperOf([FIRST, SECOND, THIRD]))
  index.setMeta('index_enabled', '1')
  const [verb, cleaner, noun, last] = [rowOf(index, 'meaning', 'p:1'), rowOf(index, 'cleaner', 'p:1'), rowOf(index, 'meaning', 'p:2'), rowOf(index, 'Meaning', 'p:3')]
  judge(index, verb, 'w:meaning#s1')
  judge(index, cleaner, 'w:clean#s1', 'neighbor')
  judge(index, noun, 'w:meaning#s1', 'legacy')
  judge(index, last, 'w:meaning#s2', 'legacy')
  return { index, noun, rows: [{ ...verb, from: 'w:meaning#s1', to: 'w:mean#s1' }, { ...cleaner, from: 'w:clean#s1', to: 'w:cleaner#s1' }, { ...last, from: 'w:meaning#s2', to: 'w:mean#s2' }] }
}
const options = { actor: 'owner:u1', reason: '判错词条', ruleVersion: 'switch-1', shared }
const run = (index, rows, action = 'switch', more = {}) => index.writeSenseSwitches(rows, { ...options, action, ...more })
const BEFORE = { 'p:1 meaning w:meaning': 'w:meaning#s1 agent', 'p:1 cleaner w:clean': 'w:clean#s1 neighbor', 'p:2 meaning w:meaning': 'w:meaning#s1 legacy', 'p:3 Meaning w:meaning': 'w:meaning#s2 legacy' }
const AFTER = { 'p:1 meaning w:mean': 'w:mean#s1 agent', 'p:1 cleaner w:cleaner': 'w:cleaner#s1 agent', 'p:2 meaning w:meaning': 'w:meaning#s1 legacy', 'p:3 Meaning w:mean': 'w:mean#s2 agent' }

try {
  // ---- 接口：权限、预演、对指纹、写、整批撤 ----
  {
    const { index, rows } = start()
    const bank = new DatabaseSync(path.join(directory, 'bank.sqlite'))
    const writer = createOtterWriter({ rootDir: directory, openDatabase: () => bank, paperAssetsDir: directory, logger: { info() {}, warn() {}, error() {} },
      pauseMs: 0, sliceRestMaxMs: 0, entries, env: { QUESTION_BANK_OTTER_INDEX_PATH: path.join(directory, '1.sqlite') } })
    const call = async (session, body) => {
      const sent = {}
      await createSenseSwitchRoutes()[0].handle({ request: {}, response: { setHeader() {} }, url: new URL('http://x/api/paper-dictionary/sense-switches'),
        context: { authMode: 'enforced', session, readJsonBody: async () => body, sendJson: (_r, status, payload) => Object.assign(sent, { status, payload }),
          otterIndex: { ready: true, db: index.db, planSenseSwitches: writer.planSenseSwitches, writeSenseSwitches: writer.writeSenseSwitches } } })
      return sent
    }
    const owner = { role: 'owner', accountKind: 'human', userId: 'u1' }
    const body = over => ({ action: 'switch', reason: '两人盲判一致', ruleVersion: 'switch-1', rows, ...over })
    const before = dump(index)
    const generation = index.generation
    assert.equal((await call({ role: 'member', accountKind: 'human' }, body({ dryRun: true }))).status, 403)
    for (const [over, says] of [[{}, /预演/], [{ dryRun: true, reason: '' }, /reason/], [{ dryRun: true, ruleVersion: null }, /ruleVersion/], [{ dryRun: true, action: 'mark' }, /action/],
      [{ dryRun: true, action: 'revoke' }, /rows/], [{ dryRun: true, rows: Array(21).fill(rows[0]) }, /20/]]) assert.throws(() => parseSenseSwitchBody(body(over)), says)
    const dry = await call({ role: 'member', accountKind: 'import_agent', userId: 'a1' }, body({ dryRun: true }))
    assert.deepEqual([dry.status, dry.payload.rows, dry.payload.rejected], [200, 3, []])
    const changed = await call(owner, body({ rows: [{ ...rows[0], to: 'w:mean#s2' }, ...rows.slice(1)], expect: dry.payload }))
    assert.deepEqual([changed.status, changed.payload.code], [409, 'OTTER_SWITCH_PLAN_CHANGED'])
    assert.deepEqual(dump(index), before, '预演、对不上都不写')
    const done = await call(owner, body({ expect: dry.payload }))
    assert.deepEqual([done.status, done.payload.accepted, done.payload.rejected], [200, 3, []])
    assert.deepEqual([at(index), index.generation], [AFTER, generation + 1])
    assert.deepEqual(pendingForPaper(index, entries, PAPER).items.filter(item => /meaning|cleaner/iu.test(item.surface)), [], '换过的几处不会又进待判')
    const undo = { action: 'revoke', reason: '撤', ruleVersion: 'switch-1' }
    const undoDry = await call(owner, { ...undo, dryRun: true })
    assert.deepEqual([undoDry.payload.rows, undoDry.payload.notRestored], [3, []])
    assert.equal((await call(owner, { ...undo, expect: undoDry.payload })).payload.accepted, 3)
    assert.deepEqual(dump(index), before, '撤回后逐行一样')
    await writer.stop()
    bank.close()
    index.close()
    console.log('ok 接口：权限、预演、写、撤回')
  }

  // ---- 拒收 ----
  {
    const { index, rows, noun } = start()
    const town = rowOf(index, 'town', 'p:1')
    judge(index, town, 'w:town#s1')
    index.writeSenseMisfits([{ ...rowOf(index, 'name', 'p:1'), entryId: 'w:name' }], { action: 'mark', actor: 'owner:u1', reason: 'x', ruleVersion: 'misfit' })
    const plan = planSenseSwitches(index.db, [{ ...rows[0], from: 'w:meaning#s2' }, { ...rows[1], from: undefined }, { ...noun, from: 'w:meaning#s1', to: 'w:meaning#s2' },
      { ...town, from: 'w:town#s1', to: 'w:name#s1' }, { ...rows[2], blockHash: 'deadbeef00' }, { ...noun, from: 'w:meaning#s1', to: 'w:mean#s9' },
      { ...noun, start: noun.start + 1, end: noun.end + 1, from: 'w:meaning#s1', to: 'w:mean#s1' }], { action: 'switch', ruleVersion: 'switch-1', shared, senseUsable: id => !id.endsWith('#s9') })
    assert.deepEqual(plan.rejected.map(item => item.reason), ['oldMismatch', 'incomplete', 'incomplete', 'notShared', 'blockHashMismatch', 'unknownSense', 'surfaceMismatch'])
    assert.deepEqual(plan.rejected[0].now, ['w:meaning#s1'])
    index.close()
    console.log('ok 拒收：旧义项对不上、没登记共有、原文变了、没有的义项')
  }

  // ---- 统计、重配、重发、全量重建后都不变回去 ----
  {
    const { index, rows } = start()
    const before = dump(index)
    const count = entryId => all(index, "SELECT * FROM entry_stat WHERE entry_id = ? ORDER BY audience", entryId)
    const [mean, meaning] = [count('w:mean'), count('w:meaning')]
    // 冻结的难度不动；没冻结现算的会变（cleaner 不算已知词时），说明这一步真的换了词条。「本卷词汇」读的出现行跟着换。
    const texts = [FIRST, SECOND, THIRD]
    const frozen = frozenBandsOf({ bandVersion: DIFFICULTY_BANDS.version, passages: { [bandFingerprint(texts)]: [0.95, 'hard'] }, groups: {} })
    const known = new Map([...entries].filter(([id]) => id !== 'w:cleaner'))
    const difficulty = kept => passageDifficulty(index, PAPER, { minTokens: 1, lexicon: difficultyLexicon(known, { frozen: kept }) }).passages.map(({ coverage, band }) => ({ coverage, band }))
    const vocabulary = () => index.listPaperOccurrences(PAPER, { viewer: { staff: true } }).rows.map(item => item.entryId).filter(id => id === 'w:mean' || id === 'w:cleaner').sort()
    const [kept, computed] = [difficulty(frozen), difficulty(null)]
    assert.deepEqual([kept, vocabulary()], [[{ coverage: 0.95, band: 'hard' }], []])
    run(index, rows)
    assert.deepEqual(difficulty(frozen), kept, '冻结的难度 0 变')
    assert.notDeepEqual(difficulty(null), computed)
    assert.deepEqual(vocabulary(), ['w:cleaner', 'w:mean', 'w:mean'], '本卷词汇读到新词条')
    assert.notDeepEqual(count('w:mean'), mean, '新词条的次数变了')
    assert.notDeepEqual(count('w:meaning'), meaning, '旧词条的次数变了')
    statsRight(index, '换后')
    const after = dump(index)
    write(index, paperOf([FIRST, SECOND, THIRD]))
    assert.deepEqual(at(index), AFTER, '整卷重配后')
    assert.deepEqual([loose(dump(index).occurrence), dump(index).sense_annotation], [loose(after.occurrence), after.sense_annotation])
    write(index, paperOf(['A new start here.', FIRST.replace('She was', 'He was'), SECOND, THIRD]))
    const moved = Object.fromEntries(Object.entries(AFTER).map(([key, value]) => [key.replace(/p:(\d)/u, (_, n) => `p:${+n + 1}`), value]))
    assert.deepEqual(at(index), moved, '返修搬走、同段改了别的字')
    statsRight(index, '返修后')
    run(index, null, 'revoke')
    assert.deepEqual(at(index), Object.fromEntries(Object.entries(BEFORE).map(([key, value]) => [key.replace(/p:(\d)/u, (_, n) => `p:${+n + 1}`), value])), '搬走后也撤得回，来源照旧')
    assert.deepEqual([...new Set(all(index, 'SELECT rule_version FROM sense_annotation').map(row => row.rule_version))], ['old-1'])
    statsRight(index, '搬走后撤回')
    write(index, paperOf([FIRST, SECOND, THIRD]))
    assert.deepEqual(at(index), BEFORE)
    assert.deepEqual(loose(dump(index).occurrence), loose(before.occurrence))
    // 全量重建：只留标注表，从空的出现行重新配。
    run(index, rows)
    index.db.exec('DELETE FROM occurrence')
    write(index, paperOf([FIRST, SECOND, THIRD]))
    assert.deepEqual(at(index), AFTER, '全量重建后')
    index.removePaper(PAPER)
    assert.deepEqual(planSenseSwitches(index.db, null, { ...options, action: 'revoke' }).rejected.map(item => item.reason), Array(3).fill('unknownBlock'), '撤下的卷等回来再撤')
    write(index, paperOf([FIRST, SECOND, THIRD]))
    assert.deepEqual(at(index), AFTER, '撤下再上')
    index.close()
    console.log('ok 统计、重配、返修、全量重建')
  }

  // ---- 撤不了的如实报、后一批压着前一批、盖住的旧行也放回、中途出错退回、早一版的表 ----
  {
    const { index, rows } = start()
    run(index, rows)
    index.writeSenseAnnotations([{ ...rows[0], entryId: 'w:mean', senseId: 'w:mean#s2' }], { source: 'agent', ruleVersion: 'later' })
    const plan = () => planSenseSwitches(index.db, null, { ...options, action: 'revoke', senseUsable: id => id !== 'w:clean#s1' })
    assert.deepEqual(plan().notRestored.map(item => [item.row.surface, item.reason]).sort(), [['cleaner', 'senseGone'], ['meaning', 'rejudged']])
    write(index, paperOf([FIRST, SECOND, THIRD.replace('Meaning well', 'Meaning badly')]))
    assert.deepEqual(plan().notRestored.map(item => item.reason).sort(), ['reworded', 'rejudged', 'senseGone'].sort())
    index.close()
  }
  {
    const { index, rows } = start()
    const [row] = rows
    // 同一位置、新词条、别的正文的旧行：换的时候盖掉，撤回时放回。
    index.db.prepare(`INSERT INTO sense_annotation SELECT paper_id, group_id, locator, sentence, start_cp, end_cp, 'w:mean', surface, 'other-wording', 'w:mean#s2', 'legacy', 'x', annotated_at, NULL
      FROM sense_annotation WHERE locator = 'p:1' AND entry_id = 'w:meaning'`).run()
    const before = dump(index)
    assert.equal(run(index, [row], 'switch', { ruleVersion: 'a' }).accepted, 1)
    const back = { ...row, from: 'w:mean#s1', to: 'w:meaning#s2' }
    assert.deepEqual(run(index, [back], 'switch', { ruleVersion: 'a' }).rejected.map(item => item.reason), ['sameBatch'])
    assert.equal(run(index, [back], 'switch', { ruleVersion: 'b' }).accepted, 1)
    assert.deepEqual(planSenseSwitches(index.db, null, { action: 'revoke', ruleVersion: 'a' }).rejected.map(item => item.reason), ['switchedLater'])
    assert.equal(run(index, null, 'revoke', { ruleVersion: 'b' }).accepted, 1)
    assert.equal(run(index, null, 'revoke', { ruleVersion: 'a' }).accepted, 1)
    assert.deepEqual(dump(index), before)
    index.db.exec("CREATE TRIGGER stop_last BEFORE INSERT ON sense_annotation WHEN NEW.surface = 'Meaning' BEGIN SELECT RAISE(ABORT, 'stopped'); END")
    assert.throws(() => run(index, rows), /stopped/)
    assert.deepEqual(dump(index), before, '中途出错整批退回')
    index.db.exec('DROP TRIGGER stop_last; ALTER TABLE sense_annotation DROP COLUMN switched_json')
    index.close()
    const again = openOtterIndex({ filePath: path.join(directory, `${files}.sqlite`) })
    assert.equal(run(again, rows).accepted, 3)
    assert.deepEqual(at(again), AFTER)
    again.close()
    console.log('ok 撤不了的如实报、先后两批、中途出错、早一版的表')
  }
} finally {
  rmSync(directory, { recursive: true, force: true })
}
