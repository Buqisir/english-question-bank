#!/usr/bin/env node
// 过生词（高中 3000 词 program）词卡和单词纸的配图换成词书审过的好图。
// 构建期脚本，运行时只读生成的 server/vocabulary/visual-overrides-v1.json（server/vocabulary/visualOverrides.mjs）。
//
//   node scripts/word-books/build-vocabulary-visuals.mjs           生成
//   node scripts/word-books/build-vocabulary-visuals.mjs --check   只核对已提交的文件是否和重新生成的一致
//
// 背景（Owner 2026-12-17 20:36 PT）：过生词导出的单词纸每个词都要有好图。生产库 vocabulary_entries.visual_path
// 是导入时从 visual-manifest 写进去的旧选图（含 Owner 判不合格的后补批次），sentence-scene 图又只在显示它绑定的那句
// 例句时才出现，所以单词纸上要么是坏图、要么没图。这里不改库：服务端读词条时按本表换图。
//
// 选图（每个 3000 词条一张）：
//   1. 词书（高中书 / 初中查漏书）里这个词的卡按书里的顺序（主义项卡在前），第一张能显示的图（重画批次、库存图、审过的第一批图）；
//   2. 没有的话，这个词自己的第一批图在 image-review-v1.json 判 ok 就用它；
//   3. 还没有就不换（等第 004 批重画），report 里列出来。
// 怎么显示（规划线程 12-17 PT 验收意见）：direct-sense 图可以单独和词头一起出；sentence-scene 图离开它画的那句就看不懂，
// 所以连同例句一起换：卡上的例句换成图绑定的那句（中英两行），单词纸上图和句子一起出现。绑定句不是已批例句
// （3000 词已审例句 approved、Owner 批的 new-owner-approved、真题句 exam-sentence）、或高亮在句子里找不到时，不换这张图。
// 原来 sentence-scene 图绑的是 b/c 句，生词集按集随机挑 a/b/c，挑不中就被单词纸略掉；现在一律跟着绑定句走。

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { ROOT, readJson } from './sources.mjs'
import { REGISTERED_BATCHES } from '../sense-assets/registered-batches.mjs'

const OUT_REL = 'server/vocabulary/visual-overrides-v1.json'
const VISUAL_BASE = '/vocabulary-assets/gaokao-frequency-v1/visuals'
const CHECK = process.argv.includes('--check')
const DIRECT = { mode: 'direct-sense', displayContract: 'image_may_appear_with_headword_only' }
const SCENE_CONTRACT = 'image_and_exact_sentence_with_target_highlight'
const APPROVED = new Set(['approved', 'new-owner-approved', 'exam-sentence'])
// 和前端 vocabularyExampleHighlightStart 同一条规则：高亮要在句子里以整词出现。
const highlightFound = ({ english, highlight }) => Boolean(highlight)
  && new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${highlight.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}\\p{M}\\p{N}])`, 'u').test(english)

const manifest = new Map(readJson('data/vocabulary/gaokao-frequency-visual-manifest-v1.json').entries.map((e) => [e.entryId, e]))
const review = new Map(readJson('data/vocabulary/word-books/image-review-v1.json').rows.map((r) => [r.gaokaoEntryId, r]))
const cards = new Map(readJson('data/vocabulary/word-books/cards-v1.json').cards.map((c) => [c.key, c]))
const items = [
  ...readJson('data/vocabulary/word-books/books/gaokao-core-v1.json').items.map((i) => ({ ...i, book: 'core' })),
  ...readJson('data/vocabulary/word-books/books/junior-screen-v1.json').items.map((i) => ({ ...i, book: 'junior' })),
]

const problems = []
const entries = {}
const stats = { words: 0, withOwnExample: 0, withBoundExample: 0, unchanged: 0, sceneSkipped: 0, missing: 0, vocabOnlyKept: 0, captionReviewKept: 0 }
const missing = []
const publicFile = (path) => existsSync(new URL(`app/public${path}`, ROOT))
const learning = new Map(readJson('server/vocabulary-data/gaokao-frequency-learning-reviewed-v1.json').entries.map((e) => [e.entryId, e]))
// 重画批次图的绑定句类型（按出图文件名查）；第一批图绑的都是 3000 词已审例句。
const batchSentenceType = new Map()
for (const n of REGISTERED_BATCHES) {
  const rel = `data/vocabulary/word-books/image-prompts/batch-${String(n).padStart(3, '0')}.json`
  if (!existsSync(new URL(rel, ROOT))) continue
  for (const item of readJson(rel).items ?? []) {
    for (const file of [item.draw?.outputFile, item.outputFile, item.library?.file, item.library?.outputFile].filter(Boolean)) batchSentenceType.set(file.split('/').pop(), item.sentence?.type ?? null)
    // 重画没画好前显示的旧图（draw.replaces），绑的是旧句（换句的记在 draw.replacesSentence）。
    if (item.draw?.redraw && item.draw.replaces && !batchSentenceType.has(item.draw.replaces)) batchSentenceType.set(item.draw.replaces, (item.draw.replacesSentence ?? item.sentence)?.type ?? null)
  }
}
const sentenceType = (image) => (image.batch ? batchSentenceType.get(image.file) ?? null : 'approved')
// 义项资产表里图注是某个 3000 词条自己已审例句（exampleId = 词条:a/b/c）、词书可取、能显示的图，按词条记第一张。
const assetsByExample = new Map()
for (const row of readJson('server/paper-dictionary/otter-data/sense-assets-v2.json').rows) {
  const exampleId = row.caption?.exampleId
  if (!exampleId || !row.image?.display || !row.image.wordBooks || !['teaching-example', 'owner-approved-new'].includes(row.caption.source)) continue
  const id = exampleId.slice(0, exampleId.lastIndexOf(':'))
  if (!assetsByExample.has(id)) assetsByExample.set(id, row)
}
// 绑定句是这个词条自己的 a/b/c 句就用那个字母，否则用 v（只在读时出现，不进库也不进快照）。
function sceneExample(id, bound) {
  const own = learning.get(id)?.examples.find((x) => x.english === bound.english)
  return { candidateId: own?.candidateId ?? 'v', english: bound.english, chinese: bound.chinese, highlight: bound.highlight }
}

// 过生词保图例外（指导线程 12-21 PT）：判了 N 的义项在词典和背词里撤图（withdrawn scope 'vocab-only'），
// 但这个词在过生词 3000 词表里、原来有图的，单词纸照旧显示撤图前的那张（vocabKeep，抄自撤图前线上的覆盖表）。
const vocabKeep = new Map()
for (const n of REGISTERED_BATCHES) {
  const rel = `data/vocabulary/word-books/image-prompts/batch-${String(n).padStart(3, '0')}.json`
  if (!existsSync(new URL(rel, ROOT))) continue
  for (const w of readJson(rel).withdrawn ?? []) {
    if (w.scope !== 'vocab-only' || !w.vocabKeep) continue
    const { entryId, ...keep } = w.vocabKeep
    vocabKeep.set(entryId, keep)
  }
}

// 主图例句对照兄弟义项的复核（primary-caption-review-v1.json）只改词典和背词：图从 A 义项挪到 B 义项、换了图注，
// 过生词单词纸照旧显示复核前的那张和那句（图和它自己的句子本来就配，指导线程 12-21 PT）。visual 为 null = 复核前就没换图。
const captionKeep = new Map((readJson('data/vocabulary/word-books/image-prompts/primary-caption-review-v1.json').vocabKeep ?? []).map((row) => [row.entryId, row.visual]))

for (const item of items) {
  const id = item.gaokaoEntryId
  const current = manifest.get(id)
  if (!current) { problems.push({ kind: 'not-in-manifest', id }); continue }
  stats.words += 1
  if (captionKeep.has(id)) {
    stats.captionReviewKept += 1
    const visual = captionKeep.get(id)
    if (visual && !publicFile(visual.path)) problems.push({ kind: 'file-missing', id, path: visual.path })
    else if (visual) entries[id] = visual
    if (visual?.example) stats.withBoundExample += 1
    else stats.withOwnExample += 1
    if (!visual) stats.unchanged += 1
    continue
  }
  let chosen = vocabKeep.get(id) ?? null
  if (chosen) stats.vocabOnlyKept += 1
  for (const key of chosen ? [] : item.cards) {
    const image = cards.get(key)?.image
    if (!image?.display) continue
    const base = { path: `${VISUAL_BASE}/${image.set}/${image.file}`, alt: image.alt || current.alt, version: `word-books-${image.set}` }
    if (image.mode !== 'sentence-scene') { chosen = { ...base, binding: DIRECT }; break }
    const bound = image.boundExample
    if (!bound?.english || !APPROVED.has(sentenceType(image)) || !highlightFound(bound)) { stats.sceneSkipped += 1; continue }
    chosen = { ...base, example: sceneExample(id, bound) }
    break
  }
  // 第 004 批：图挂在这个词自己例句的义项上，而这个义项在书里没有卡（初中书卡挂的是别的义项），
  // 就按这个词自己的已审例句（exampleId）直接从义项资产表取图，图和那句一起出。
  if (!chosen) {
    const row = assetsByExample.get(id)
    if (row && highlightFound(row.caption)) {
      chosen = { path: `${VISUAL_BASE}/${row.image.set}/${row.image.file}`, alt: row.image.alt || current.alt, version: `word-books-${row.image.set}` }
      if (row.image.mode === 'sentence-scene') chosen.example = sceneExample(id, row.caption)
      else chosen.binding = DIRECT
    }
  }
  if (!chosen && review.get(id)?.verdict === 'ok') {
    const binding = current.binding
    if ((binding?.mode ?? 'direct-sense') === 'direct-sense') chosen = { path: current.path, alt: current.alt, version: current.version, binding: DIRECT }
    else {
      const own = learning.get(id)?.examples.find((x) => `candidate-${x.candidateId}` === binding.sentenceId)
      if (own && highlightFound(own)) chosen = { path: current.path, alt: current.alt, version: current.version, example: { candidateId: own.candidateId, english: own.english, chinese: own.chinese, highlight: own.highlight } }
    }
  }
  if (!chosen) {
    stats.missing += 1
    missing.push({ id, book: item.book, headword: item.headword, set: current.path.split('/')[4], review: review.get(id)?.reason || review.get(id)?.verdict || null })
    continue
  }
  if (!publicFile(chosen.path)) { problems.push({ kind: 'file-missing', id, path: chosen.path }); continue }
  if (chosen.example) {
    stats.withBoundExample += 1
    chosen.binding = { mode: 'sentence-scene', sentenceId: `candidate-${chosen.example.candidateId}`, displayContract: SCENE_CONTRACT }
  } else stats.withOwnExample += 1
  // 原图已是 direct-sense 好图就不进表（withOwnExample 里含这些）。
  if (chosen.path === current.path && !chosen.example && (current.binding?.mode ?? 'direct-sense') === 'direct-sense') { stats.unchanged += 1; continue }
  entries[id] = chosen
}

const out = {
  schemaVersion: 'vocabulary-visual-overrides-v1',
  note: '过生词 3000 词条的配图覆盖：服务端读词条（含已冻结的单词纸快照）时把 visual 换成这里的图；带 example 的是 sentence-scene 图，卡上例句一并换成图绑定的那句。withOwnExample=图配卡上自己的例句（direct-sense），withBoundExample=图配绑定例句，unchanged 不在表里（原图已是 direct-sense 好图），vocabOnlyKept=过生词保图例外（词典和背词撤图、单词纸照旧用撤图前的图，批次 withdrawn scope vocab-only），captionReviewKept=主图例句复核只改词典和背词、单词纸照旧（primary-caption-review-v1.json 的 vocabKeep）。由 scripts/word-books/build-vocabulary-visuals.mjs 从词书生成，不要手改。',
  stats,
  missing,
  entries,
}
const text = `${JSON.stringify(out, null, 1)}\n`
const outUrl = new URL(OUT_REL, ROOT)
if (problems.length) {
  console.error(JSON.stringify(problems.slice(0, 20), null, 1))
  throw new Error(`${problems.length} problems`)
}
if (CHECK) {
  const committed = existsSync(outUrl) ? readFileSync(outUrl, 'utf8') : ''
  if (committed !== text) throw new Error(`${OUT_REL} 和重新生成的不一致：先跑 node scripts/word-books/build-vocabulary-visuals.mjs`)
  console.log('vocabulary visual overrides ok')
} else {
  writeFileSync(outUrl, text)
  console.log(JSON.stringify(stats, null, 1))
}
