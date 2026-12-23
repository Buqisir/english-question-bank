#!/usr/bin/env node
// 每份卷的超纲口径快照（BUB-596）：本卷超纲词、篇章难度、单元包里每个超纲写法的状态。
// 加 x: 词条、把超纲词升成正式词条，这三样都不该变；verify-off-syllabus-stable.mjs 拿仓库里的样卷和基线比。
// 模块和数据都从 --root 读，所以能对两个检出各跑一次再比：
//   node scripts/paper-dictionary/off-syllabus/snapshot.mjs --root <检出> --out before.json [--corpus <题组 json>]
//   node scripts/paper-dictionary/off-syllabus/snapshot.mjs --compare before.json after.json
// --corpus：题组数组 [{ id, paperId, sourceType, family, materialText }]（卷库导出，不进仓库）；不给就用仓库里的样卷。
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const HERE = path.resolve(import.meta.dirname, '../../..')
const TEXTBOOK_FIXTURE = 'test-fixtures/unit-pack/textbook-fixture-v1.json'
const PAPER_ROOTS = ['app/public/paper-assets', 'test-fixtures/paper-assets', 'test-fixtures/retired-paper-assets']
const FAMILY_TYPE = { reading: 'reading', cloze: 'cloze', 'grammar-fill': 'grammarFill', 'seven-choices': 'sevenChoices' }
const readOptional = file => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null

function* assetDirs(dir) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir).sort()) {
    const child = path.join(dir, name)
    if (!statSync(child).isDirectory()) continue
    if (existsSync(path.join(child, 'paper-asset.json'))) yield child
    else yield* assetDirs(child)
  }
}

export async function samplePapers(root, load) {
  const { localPaper } = await load('scripts/paper-dictionary/dict-update/source.mjs')
  const papers = new Map()
  for (const base of PAPER_ROOTS) {
    for (const dir of assetDirs(path.join(root, base))) {
      let paper
      try { paper = localPaper(dir) } catch { continue }
      if (papers.has(paper.paperId)) continue
      const answers = readOptional(path.join(dir, 'answer-key.json'))?.answers ?? {}
      for (const group of paper.groups) for (const question of group.questions ?? []) question.answer = answers[question.questionId]?.answer ?? null
      papers.set(paper.paperId, { ...paper, tier: paper.type === 'real' ? 'gaokao' : 'mock' })
    }
  }
  return [...papers.values()]
}

function corpusPapers(file) {
  const papers = new Map()
  for (const group of JSON.parse(readFileSync(file, 'utf8'))) {
    const groupType = FAMILY_TYPE[group.family]
    if (!groupType || !group.materialText?.trim()) continue
    if (!papers.has(group.paperId)) {
      papers.set(group.paperId, { paperId: group.paperId, title: group.paperName, tier: group.sourceType === '真题' ? 'gaokao' : 'mock', groups: [] })
    }
    papers.get(group.paperId).groups.push({ groupId: group.id, groupType, questions: [], passage: { paragraphs:
      group.materialText.split('\n').filter(text => text.trim()).map((text, at) => ({ paragraphId: `${group.id}:p${at + 1}`, text })) } })
  }
  return [...papers.values()]
}

/** → { [paperId]: { words: {词: 次数}, difficulty: {题组: {coverage, band, proper, off}}, unit: {状态 词: 次数} } } */
export async function snapshot({ root = HERE, corpus = null } = {}) {
  process.env.EQB_UNIT_PACK_TEXTBOOK ||= path.join(root, TEXTBOOK_FIXTURE)
  const load = file => import(pathToFileURL(path.join(root, file)))
  const { openOtterIndex } = await load('server/paper-dictionary/otterIndex.mjs')
  const { indexPaper } = await load('server/paper-dictionary/otterIndexer.mjs')
  const { openOtterDictionary } = await load('server/paper-dictionary/otter.mjs')
  const { buildPaperVocabulary } = await load('server/paper-dictionary/paperVocabulary.mjs')
  const { difficultyLexicon, passageDifficulty } = await load('server/paper-dictionary/otterInsights.mjs')
  const { createIndexMatcher, readMatchEntries } = await load('server/paper-dictionary/otterIndexer.mjs')
  const { createStrayLemmatizer, fillStrayLemmas } = await load('server/paper-dictionary/extraEntries.mjs')
  const { splitSentences } = await load('shared/paper-selection/segmentation.mjs')
  const { analyzeSentence, knownAt, loadData } = await load('scripts/unit-pack/lib.mjs')
  const { lemmas } = JSON.parse(readFileSync(path.join(root, 'shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8'))
  const papers = corpus ? corpusPapers(corpus) : await samplePapers(root, load)
  const entries = readMatchEntries(root)
  const match = createIndexMatcher(entries)
  const otter = openOtterDictionary(root)
  const lexicon = difficultyLexicon(entries, { lemmas })
  const unitData = loadData()
  const known = knownAt(unitData, Number.MAX_SAFE_INTEGER)
  const directory = mkdtempSync(path.join(os.tmpdir(), 'off-syllabus-'))
  const index = openOtterIndex({ filePath: path.join(directory, 'otter.sqlite') })
  index.syncEntries(entries)
  index.setMeta('index_enabled', '1')
  const viewer = { staff: true, answers: true }
  const out = {}
  try {
    for (const paper of papers) {
      indexPaper(index, { ...paper, versionName: 'v1', publicationDigest: 'sha256:local', visibility: 'public' },
        { match, matcherVersion: 'off-syllabus', recompute: false })
    }
    fillStrayLemmas(index, createStrayLemmatizer(entries)) // 和生产一样按原形数（emphasized → emphasize）
    for (const { paperId } of papers) {
      const occurrences = index.listPaperOccurrences(paperId, { viewer })
      const strays = occurrences.strays ?? index.listPaperStrays(paperId, { viewer }) ?? []
      const vocabulary = buildPaperVocabulary({ occurrences: { ...occurrences, strays }, entryById: otter.entryById, findId: otter.findId,
        ...(otter.isOffSyllabus ? { isOffSyllabus: otter.isOffSyllabus } : {}), answers: true })
      const words = {}
      for (const item of vocabulary.items) {
        if (item.categories.includes('outOfSyllabus')) words[item.headword.toLowerCase()] = item.hits
      }
      const difficulty = {}
      for (const passage of passageDifficulty(index, paperId, { viewer, lexicon })?.passages ?? []) {
        difficulty[passage.groupId] = { coverage: passage.coverage, band: passage.band, proper: passage.properNouns,
          off: Object.fromEntries(passage.offSyllabus.map(({ word, count }) => [word, count])) }
      }
      const unit = {}
      for (const block of occurrences.blocks) {
        if (block.blockKind !== 'paragraph') continue
        for (const part of splitSentences(block.text)) {
          for (const token of analyzeSentence(typeof part === 'string' ? part : part.text, unitData, known).tokens) {
            if (token.status !== 'beyond' && token.status !== 'proper') continue
            const key = `${token.status} ${token.fold}`
            unit[key] = (unit[key] ?? 0) + 1
          }
        }
      }
      out[paperId] = { words: sorted(words), difficulty, unit: sorted(unit) }
    }
  } finally {
    index.close?.()
    rmSync(directory, { recursive: true, force: true })
  }
  return out
}
const sorted = counts => Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)))

/** 两份快照差在哪：[{ paperId, at, word, before, after }]，at 是 超纲词 / 单元包 / 难度 <题组> <项>。 */
export function compareSnapshots(before, after) {
  const rows = []
  const counts = (paperId, at, old = {}, now = {}) => {
    for (const word of new Set([...Object.keys(old), ...Object.keys(now)])) {
      if (old[word] !== now[word]) rows.push({ paperId, at, word, before: old[word] ?? 0, after: now[word] ?? 0 })
    }
  }
  for (const paperId of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [old, now] = [before[paperId], after[paperId]]
    if (!old || !now) { rows.push({ paperId, at: '整卷', word: '', before: old ? 1 : 0, after: now ? 1 : 0 }); continue }
    counts(paperId, '超纲词', old.words, now.words)
    counts(paperId, '单元包', old.unit, now.unit)
    for (const groupId of new Set([...Object.keys(old.difficulty), ...Object.keys(now.difficulty)])) {
      const [a, b] = [old.difficulty[groupId] ?? {}, now.difficulty[groupId] ?? {}]
      for (const field of ['coverage', 'band', 'proper']) {
        if (a[field] !== b[field]) rows.push({ paperId, at: `难度 ${groupId} ${field}`, word: '', before: a[field] ?? null, after: b[field] ?? null })
      }
      counts(paperId, `难度 ${groupId} 超纲词`, a.off, b.off)
    }
  }
  return rows
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const value = name => args.includes(name) ? args[args.indexOf(name) + 1] : null
  if (args.includes('--compare')) {
    const at = args.indexOf('--compare')
    const [before, after] = [args[at + 1], args[at + 2]].map(file => JSON.parse(readFileSync(file, 'utf8')))
    const rows = compareSnapshots(before, after)
    const papers = new Set(rows.map(row => row.paperId))
    console.log(`${Object.keys(after).length} 份卷，${papers.size} 份有变，共 ${rows.length} 处`)
    const by = new Map()
    for (const row of rows) {
      const key = `${row.at.replace(/^难度 \S+ /u, '难度 ')}\t${row.word}`
      const item = by.get(key) ?? by.set(key, { papers: new Set(), before: 0, after: 0 }).get(key)
      item.papers.add(row.paperId); item.before += Number(row.before) || 0; item.after += Number(row.after) || 0
    }
    for (const [key, item] of [...by].sort((a, b) => b[1].papers.size - a[1].papers.size)) {
      console.log(`${key}\t${item.papers.size} 份卷\t${item.before} → ${item.after}`)
    }
  } else {
    const started = performance.now()
    const result = await snapshot({ root: path.resolve(value('--root') ?? HERE), corpus: value('--corpus') })
    writeFileSync(value('--out') ?? 'off-syllabus-snapshot.json', `${JSON.stringify(result)}\n`)
    console.log(`${Object.keys(result).length} 份卷，${Math.round((performance.now() - started) / 1000)} 秒`)
  }
}
