#!/usr/bin/env node
// 冻结的阅读难度（BUB-596，临时做法）：补词条、改词条不能让已有阅读篇的「词汇 易/中/难」标签和覆盖率变。
// 防住的错误：冻结文件没接上、接错篇；改过正文的篇还拿旧结果；分界线换了版本还用旧档；换了文件缓存不重算。
// 用仓库里的样卷走服务里同一条路（createInsightsEngine().bands），再报三个数。生产库上看三个数：
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite>
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { DIFFICULTY_BANDS, bandFingerprint, difficultyLexicon, frozenBandsOf, passageDifficulty } from '../server/paper-dictionary/otterInsights.mjs'
import { FROZEN_BANDS_FILE, createInsightsEngine } from '../server/paper-dictionary/otterInsightsEngine.mjs'
import { currentBands, frozenReport, loadLexicon, reportLine } from './paper-dictionary/off-syllabus/frozen-bands.mjs'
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
  assert.equal(passageOf('p-edited', frozen).band, 'easy', 'an edited passage is computed with the current entries')
  assert.equal(passageOf('p-same', null).band, 'easy', 'no frozen file: computed')
  assert.equal(passageOf('p-cloze', frozen).frozen, undefined, 'only banded group types are frozen')
  assert.equal(frozenBandsOf({ ...body, bandVersion: 'vocab-band-0' }), null, 'new band lines drop the frozen results')
  for (const broken of [null, {}, { bandVersion: DIFFICULTY_BANDS.version }]) assert.throws(() => frozenBandsOf(broken), /broken/u, 'a broken file never means unfrozen')
  const short = passageDifficulty(index, 'p-same', { minTokens: 100_000, lexicon: difficultyLexicon(entries, { lemmas, frozen }) }).passages
  assert.deepEqual(short.map(item => item.band), ['hard'], 'a frozen passage keeps its label below the length gate')
  console.log('ok frozen bands: by English letters only, edited text recomputed, void after new band lines')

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
    for (const row of report.used) assert.deepEqual(bands[row.groupId], { coverage: real.get(row.fingerprint).coverage, band: real.get(row.fingerprint).band })
    for (const row of report.missed) assert.deepEqual(bands[row.groupId], { coverage: row.coverage, band: row.band })
    console.log(`ok frozen bands on sample papers: ${reportLine(report)}（样卷只是全库的一部分，全库的三个数用 frozen-bands.mjs --index 看）`)
  } else {
    for (const row of rows) assert.deepEqual(bands[row.groupId], { coverage: row.coverage, band: row.band })
    console.log('ok no frozen file: every passage is computed with the current entries')
  }
} finally {
  index.close?.()
  rmSync(directory, { recursive: true, force: true })
}
