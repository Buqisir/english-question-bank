#!/usr/bin/env node
// 冻结的阅读难度（BUB-596，临时做法）：补词条、改词条不能让已有阅读篇的「词汇 易/中/难」标签和覆盖率变。
// 防住的错误：冻结文件没接上、接错篇；重发改了几个字、补了表格就丢旧档（BUB-732）；换了文章还拿旧档；分界线换了版本还用旧档；换了文件缓存不重算。
// 用仓库里的样卷走服务里同一条路（createInsightsEngine().bands），再报各有几篇。生产库上看：
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite>
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { DIFFICULTY_BANDS, bandFingerprint, difficultyLexicon, frozenBandOf, frozenBandsOf, frozenGroupMatch, frozenGroupRow, passageDifficulty } from '../server/paper-dictionary/otterInsights.mjs'
import { FROZEN_BANDS_FILE, createInsightsEngine } from '../server/paper-dictionary/otterInsightsEngine.mjs'
import { addPassages, bandsText, currentBands, frozenReport, loadLexicon, reportLine } from './paper-dictionary/off-syllabus/frozen-bands.mjs'
import { samplePapers } from './paper-dictionary/off-syllabus/snapshot.mjs'

const rootDir = path.resolve(import.meta.dirname, '..')
const directory = mkdtempSync(path.join(tmpdir(), 'eqb-frozen-bands-'))
const entries = readMatchEntries(rootDir)
const match = createIndexMatcher(entries)
const index = openOtterIndex({ filePath: path.join(directory, 'otter.sqlite') })
try {
  index.syncEntries(entries)
  index.setMeta('index_enabled', '1')
  const options = { match, matcherVersion: 'frozen-bands', recompute: false }
  const add = (paperId, groupId, groupType, texts) => indexPaper(index, { paperId, title: paperId, tier: 'mock', versionName: 'v1', publicationDigest: 'sha256:x',
    visibility: 'public', groups: [{ groupId, groupType, questions: [], passage: { paragraphs: texts.map((text, at) => ({ paragraphId: `${groupId}:${at}`, text })) } }] }, options)

  // ---- 合成的几篇：只认正文，不认编号 ----
  const sentence = 'The children walk to school and read a good book with their teacher every day.'
  const texts = [Array(5).fill(sentence).join(' '), `${sentence} They are happy.`]
  add('p-same', 'g-same', 'reading', texts)
  add('p-space', 'g-space', 'reading', [`“${texts[0].replaceAll(' and ', '  and\n')}”`, texts[1].replace('school', 'school（学校）')])
  add('p-edited', 'g-edited', 'reading', [texts[0], `${sentence} They are sad.`])
  add('p-cloze', 'g-cloze', 'cloze', texts)
  const body = { bandVersion: DIFFICULTY_BANDS.version, passages: { [bandFingerprint(texts)]: [0.901, 'hard'] } }
  const lemmas = JSON.parse(readFileSync(path.join(rootDir, 'shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')).lemmas
  const passageOf = (paperId, frozen) => passageDifficulty(index, paperId, { lexicon: difficultyLexicon(entries, { lemmas, frozen }) }).passages[0]
  const frozen = frozenBandsOf(body)
  for (const paperId of ['p-same', 'p-space']) {
    const { coverage, band, frozen: used } = passageOf(paperId, frozen)
    assert.deepEqual({ coverage, band, used }, { coverage: 0.901, band: 'hard', used: true }, `${paperId} keeps the frozen result`)
  }
  assert.equal(passageOf('p-edited', frozen).band, 'easy', 'an edited passage with no group row is computed with the current entries')
  assert.equal(passageOf('p-same', null).band, 'easy', 'no frozen file: computed')
  assert.equal(passageOf('p-cloze', frozen).frozen, undefined, 'only banded group types are frozen')
  assert.equal(frozenBandsOf({ ...body, bandVersion: 'vocab-band-0' }), null, 'new band lines drop the frozen results')
  for (const broken of [null, {}, { bandVersion: DIFFICULTY_BANDS.version }]) assert.throws(() => frozenBandsOf(broken), /broken/u, 'a broken file never means unfrozen')
  const short = passageDifficulty(index, 'p-same', { minTokens: 100_000, lexicon: difficultyLexicon(entries, { lemmas, frozen }) }).passages
  assert.deepEqual(short.map(item => item.band), ['hard'], 'a frozen passage keeps its label below the length gate')

  // ---- 按题组编号沿用（BUB-732）：重发改字、补表格沿用旧档，换文章、旧档只按小半篇算的不沿用 ----
  const story = ['The little fox ran across the frozen river. It was looking for food in the snow.', 'An old farmer saw the fox from his window. He put some bread near the door.',
    'Every night the fox came back to the farm. The farmer began to wait for it.', 'When spring came, the fox did not return. The farmer still left bread by the door.']
  const table = Array.from({ length: 6 }, (_, at) => `Summer camp number ${at} | Monday to Friday | Green Hill School`)
  const other = ['Scientists have built a small robot. It can swim under the ice for many hours.', 'The robot takes pictures of the sea floor. It sends them to a ship every day.',
    'Nobody has seen these animals before. They live without any light at all.', 'The team will go back next year. They hope to find a warmer place.']
  const group = frozenBandsOf({ ...body, groups: { 'g-story': frozenGroupRow(story, { coverage: 0.95, band: 'medium' }) } })
  const carried = texts => frozenBandOf(group, 'g-story', texts)
  const old = { coverage: 0.95, band: 'medium' }
  assert.deepEqual(carried(story.map((text, at) => at === 1 ? text.replace('farmer', 'farmers') : text)), old, 'a fixed typo keeps the old band')
  assert.deepEqual(carried([story.slice(0, 2).join(' '), story[2].replace('back', 'b ack'), story[3]]), old, 'joined paragraphs and broken words keep the old band')
  assert.deepEqual(carried([...story, ...table.slice(0, 2)]), old, 'a printed table added as text keeps the old band')
  assert.equal(frozenGroupMatch(group.groups.get('g-story'), [...story, ...table.slice(0, 2)]).kept, 1, 'only text added: nothing for people to read')
  assert.equal(carried([...story, ...table, ...other]), null, 'the old band came from less than 60% of the words: computed')
  assert.equal(carried(other), null, 'another passage under the same group id: computed')
  assert.equal(frozenBandOf(group, 'g-other', story.slice(1)), null, 'the group id must match')
  assert.equal(frozenBandOf(group, 'g-story', []), null)
  add('p-story', 'g-story', 'reading', [...story, table[0]])
  assert.deepEqual([passageOf('p-story', group)].map(({ coverage, band, frozen: used }) => ({ coverage, band, used })), [{ ...old, used: true }], 'the same way through the site')

  // 只补（--add）：已有的一条不改，没有的按现算的补，题组表补齐；写出来的和现有文件同一种格式。
  const own = currentBands(index, difficultyLexicon(entries, { lemmas }))
  const before = structuredClone(body)
  const { body: filled, added, groups: addedGroups } = addPassages(body, own)
  assert.deepEqual(body, before, 'the given file is not changed in place')
  const idOf = paperId => own.find(row => row.paperId === paperId)
  assert.deepEqual(added, [idOf('p-edited').fingerprint, idOf('p-story').fingerprint].sort(), 'only the passages that are not in the file yet')
  assert.deepEqual(addedGroups, ['g-edited', 'g-same', 'g-space', 'g-story'])
  assert.deepEqual(filled.passages[bandFingerprint(texts)], [0.901, 'hard'], 'a frozen passage stays as it was')
  assert.deepEqual(filled.groups['g-space'].slice(0, 2), [0.901, 'hard'], 'the group table takes the frozen result, not the computed one')
  assert.deepEqual(filled.groups['g-edited'].slice(0, 2), [idOf('p-edited').coverage, 'easy'])
  const report = rows => frozenReport(rows, frozenBandsOf(filled))
  const names = result => Object.fromEntries(['used', 'carried', 'recomputed', 'lost', 'fresh'].map(key => [key, result[key].map(row => row.groupId)]).filter(([, ids]) => ids.length))
  assert.deepEqual(names(report(own)), { used: own.map(row => row.groupId) }, 'nothing left unfrozen')
  const again = addPassages(filled, own)
  assert.deepEqual([again.added, again.groups, again.body], [[], [], filled], 'a second run adds nothing')
  assert.throws(() => addPassages({ ...body, bandVersion: 'vocab-band-0' }, own), /分界线/u)
  // 报告分几类；题组编号换了的才算没过，补的时候沿用旧档。
  const rowOf = (groupId, texts) => ({ paperId: 'p', groupId, texts, fingerprint: bandFingerprint(texts), coverage: 0.5, band: 'hard' })
  const rest = own.filter(row => row.groupId !== 'g-story')
  assert.deepEqual(names(report([...rest, rowOf('g-story', story)])).carried, ['g-story'])
  assert.deepEqual(names(report([...rest, rowOf('g-story', other)])).recomputed, ['g-story'])
  assert.deepEqual(names(report([...own, rowOf('g-new', other)])).fresh, ['g-new'])
  const renamed = [...rest, rowOf('g-renamed', story)]
  assert.deepEqual(names(report(renamed)).lost, ['g-renamed'])
  assert.deepEqual(addPassages(filled, renamed).body.groups['g-renamed'].slice(0, 2), [idOf('p-story').coverage, idOf('p-story').band], 'a renamed group takes its old band')
  assert.deepEqual(names(report([...own, rowOf('g-copy', story)])).fresh, ['g-copy'], 'a copy next to the old group is a new passage')
  // 同一正文：一篇正在沿用、一篇全新。补进去不能让沿用的那篇跳档。
  const fixed = story.map((text, at) => at === 1 ? text.replace('farmer', 'farmers') : text)
  const twins = [...rest, rowOf('g-story', fixed), rowOf('g-twin', fixed)]
  const bandsNow = (file, rows) => rows.map(row => frozenBandOf(frozenBandsOf(file), row.groupId, row.texts))
  const twinned = addPassages(filled, twins).body
  assert.deepEqual(bandsNow(twinned, twins.slice(0, -1)), bandsNow(filled, twins.slice(0, -1)), '--add never changes a band that is carried')
  assert.deepEqual(bandsNow(twinned, twins.slice(-1)), [{ coverage: 0.5, band: 'hard' }])
  // 同卷两篇互换编号、又都改了字：算编号换了，各拿各的旧档。
  const swapFile = { ...filled, groups: { ...filled.groups, 'g-robot': frozenGroupRow(other, { coverage: 0.93, band: 'medium' }) } }
  const swapped = [...rest, rowOf('g-robot', fixed), rowOf('g-story', other.map(text => text.replace('robot', 'robots')))]
  assert.deepEqual(names(frozenReport(swapped, frozenBandsOf(swapFile))).lost, ['g-robot', 'g-story'])
  assert.deepEqual(bandsNow(addPassages(swapFile, swapped).body, swapped.slice(-1)), [{ coverage: 0.93, band: 'medium' }])
  if (existsSync(FROZEN_BANDS_FILE)) {
    const text = readFileSync(FROZEN_BANDS_FILE, 'utf8')
    assert.equal(bandsText(JSON.parse(text)), text, 'the same layout, so adding passages only adds lines')
  }
  console.log('ok frozen bands: by English letters, then by group id while the old text is still there, void after new band lines')

  // 命令行：--check 有题组编号换了的篇就非零退出，--add 补完再查为 0；全新的篇只列出来，不算没过；两个开关一起给要报错。
  const lostFile = path.join(directory, 'lost.json')
  const { 'g-story': storyRow, ...groupRows } = filled.groups
  const storyPrint = bandFingerprint([...story, table[0]])
  const { [storyPrint]: storyBand, ...passageRows } = filled.passages
  assert(storyRow && storyBand)
  writeFileSync(lostFile, bandsText({ ...filled, note: '', frozenAt: '', passages: passageRows, groups: { ...groupRows, 'g-before-rename': storyRow } }))
  const toolFrom = (root, ...flags) => spawnSync(process.execPath, [path.join(root, 'scripts/paper-dictionary/off-syllabus/frozen-bands.mjs'),
    '--index', path.join(directory, 'otter.sqlite'), ...flags], { encoding: 'utf8' })
  const tool = (...flags) => toolFrom(rootDir, ...flags)
  const check = tool('--frozen', lostFile, '--check')
  assert.equal(check.status, 1, check.stderr)
  assert.match(check.stderr, /换了题组编号/u)
  assert.match(check.stdout, /g-story 原来是 g-before-rename/u)
  // 服务器上的 /opt/eqb/current 是软链接：从那里跑也要真的查，不能不声不响退出 0。
  const current = path.join(directory, 'current')
  symlinkSync(rootDir, current, 'dir')
  const linked = toolFrom(current, '--frozen', lostFile, '--check')
  assert.deepEqual([linked.status, linked.stdout, linked.stderr], [1, check.stdout, check.stderr], 'the same report from a symlinked checkout')
  const output = path.join(directory, 'frozen.json')
  const addRun = tool('--frozen', lostFile, '--add', output)
  assert.equal(addRun.status, 0, addRun.stderr)
  const rechecked = tool('--frozen', output, '--check')
  assert.deepEqual([rechecked.status, rechecked.stderr], [0, ''], rechecked.stdout)
  if (existsSync(FROZEN_BANDS_FILE)) {
    const fresh = tool('--check')
    assert.deepEqual([fresh.status, fresh.stderr], [0, ''], 'new passages are listed, not refused')
    assert.match(fresh.stdout, /全新 g-same/u)
  }
  writeFileSync(lostFile, JSON.stringify({ ...filled, groups: {} }))
  const noGroups = tool('--frozen', lostFile, '--check')
  assert.equal(noGroups.status, 1)
  assert.match(noGroups.stderr, /没有题组表/u)
  assert.match(tool('--add', path.join(directory, 'x.json'), '--check').stderr, /一次只给一个/u)
  console.log('ok frozen bands tool: --check fails when a group id changed (also from a symlinked checkout), --add only adds')

  // ---- 样卷：服务里同一条路 ----
  const load = file => import(pathToFileURL(path.join(rootDir, file)))
  for (const paper of await samplePapers(rootDir, load)) {
    indexPaper(index, { ...paper, versionName: 'v1', publicationDigest: 'sha256:local', visibility: 'public' }, options)
  }
  const bands = (await createInsightsEngine({ rootDir }).bands(index)).groups
  const rows = currentBands(index, loadLexicon())
  assert(rows.length > 100, `sample passages ${rows.length}`)
  assert.equal(Object.keys(bands).length, rows.length)
  if (existsSync(FROZEN_BANDS_FILE)) {
    const real = frozenBandsOf(JSON.parse(readFileSync(FROZEN_BANDS_FILE, 'utf8')))
    assert(real, 'frozen file matches the current band lines; delete it when switching')
    const report = frozenReport(rows, real)
    assert(report.used.length > 50, `sample passages on frozen results ${report.used.length}`)
    for (const row of report.used) assert.deepEqual(bands[row.groupId], real.passages.get(row.fingerprint))
    for (const row of report.carried) assert.deepEqual(bands[row.groupId], row.old)
    for (const row of [...report.recomputed, ...report.lost, ...report.fresh]) assert.deepEqual(bands[row.groupId], { coverage: row.coverage, band: row.band })
    console.log(`ok frozen bands on sample papers: ${reportLine(report)}（样卷只是全库的一部分，全库的用 frozen-bands.mjs --index 看）`)
  } else {
    for (const row of rows) assert.deepEqual(bands[row.groupId], { coverage: row.coverage, band: row.band })
    console.log('ok no frozen file: every passage is computed with the current entries')
  }
} finally {
  index.close?.()
  rmSync(directory, { recursive: true, force: true })
}
