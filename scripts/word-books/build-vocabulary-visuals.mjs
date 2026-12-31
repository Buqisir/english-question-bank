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
import { ROOT, readJson, loadOtterEntries } from './sources.mjs'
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
const stats = { words: 0, withOwnExample: 0, withBoundExample: 0, unchanged: 0, sceneSkipped: 0, missing: 0, vocabOnlyKept: 0, captionReviewKept: 0, otherSense: 0, firstMeaning: 0, offMeaning: 0 }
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

// ---------- 单词纸上印的是教学义：图要对得上，先对第一个中文意思（指导线程 12-22 PT，BUB-544） ----------
// 单字教学义只有动词才认双字释义（缝 → 缝纫；银 → 银牌 不是一回事）。
// 一个教学义对上的义项 = 对照表 sense-alignment 给的 + 同词条里中文释义说的是一回事的 + 图注复核把教学图挪过去的（bow 鞠躬 s2 → s1）。
const otter = loadOtterEntries()
const glossParts = (text) => String(text ?? '').replace(/[（(].*?[）)]|…+/gu, '').split(/[；，、;,/\s]+/u).map((x) => x.replace(/[的地]+$/u, '') || x).filter(Boolean)
const sameGloss = (a, b, verb) => glossParts(a).some((x) => glossParts(b).some((y) => x === y || (x.length > 1 && y.includes(x)) || (y.length > 1 && x.includes(y))
  || (verb && x.length === 1 && y.length === 2 && y.startsWith(x))))
// 换进来的图词性也要对得上：同词性，或教学义是名词、义项是形容词（混凝土 ← 混凝土制的），或去掉「的」一字不差（帮助 v. = 帮助 n.）。
// 其余对上了中文、对不上词性的记在 group.loose：已经用着的图不动，但不拿它来换图，
// 例如 spare 备用的 ← 备用品，button 纽扣 ← 扣上纽扣，live 现场直播的 ← 现场直播地（指导线程 12-22 PT）。
const posOf = (sense) => new Set(String(sense?.pos ?? '').split(/[\s/、,，.]+/u).filter(Boolean))
const wholeParts = (text) => String(text ?? '').replace(/[（(].*?[）)]|…+/gu, '').split(/[；，、;,/\s]+/u).map((x) => x.replace(/的$/u, '') || x).filter(Boolean)
const teachingFile = new Map(readJson('data/vocabulary/gaokao-frequency-visual-selection-v1.json').entries.map((e) => [`${e.entryId}|${e.teachingSense}`, e.asset?.path?.split('/').pop()]))
const captionMoves = new Map(readJson('data/vocabulary/word-books/image-prompts/primary-caption-review-v1.json').rows.filter((r) => r.action === 'move').map((r) => [`${r.senseId}|${r.file}`, r.to]))
const taughtGroups = new Map()
for (const row of readJson('data/vocabulary/word-books/sense-alignment-v1.json').rows) {
  const group = new Set(row.senseId ? [row.senseId] : [])
  const moved = captionMoves.get(`${row.senseId}|${teachingFile.get(`${row.gaokaoEntryId}|${row.teachingSense}`)}`)
  if (moved) group.add(moved)
  const senses = otter.get(row.entryId)?.senses ?? []
  const taughtPos = posOf(senses.find((sense) => sense.senseId === row.senseId))
  const loose = new Set()
  for (const sense of senses) {
    if (group.has(sense.senseId) || !sameGloss(row.teachingSense, sense.glossZh, sense.pos?.startsWith('v'))) continue
    group.add(sense.senseId)
    const samePos = !taughtPos.size || [...posOf(sense)].some((p) => taughtPos.has(p) || (p === 'adj' && taughtPos.has('n')))
    if (!samePos && !wholeParts(row.teachingSense).some((x) => wholeParts(sense.glossZh).includes(x))) loose.add(sense.senseId)
  }
  if (!taughtGroups.has(row.gaokaoEntryId)) taughtGroups.set(row.gaokaoEntryId, [])
  taughtGroups.get(row.gaokaoEntryId).push(Object.assign(group, { teachingSense: row.teachingSense, loose }))
}
// 字面对不上、但逐条看过说的是一回事的（win 赢 / 获胜），算进 teachingSense 写的那个中文意思。
for (const row of readJson('data/vocabulary/word-books/vocab-same-meaning-v1.json').rows) {
  const group = taughtGroups.get(row.entryId)?.find((x) => x.teachingSense === row.teachingSense)
  if (!group) throw new Error(`vocab-same-meaning-v1.json：${row.entryId} 没有教学义「${row.teachingSense}」`)
  // replaces：对照表指错的那个义项，从这个意思里去掉（great 伟大的 不是「程度大的」）。
  if (row.replaces) group.delete(row.replaces)
  group.add(row.senseId)
  group.loose.delete(row.senseId)
}
const assetRows = new Map(readJson('server/paper-dictionary/otter-data/sense-assets-v2.json').rows.map((row) => [row.senseId, row]))
const shows = (image) => image?.display && image.wordBooks !== false && !image.conceptFrom && !image.derivedFrom && !image.sharedFrom
/** 这组义项自己的图：主图在前、轮换图在后；动词先挑有人在做动作的那张；句子里词前面有 don't、never、not 的，画的常是反面（forget ← 记得锁门），排最后。v3Only=false 时也收第一批图和图标。 */
function groupVisual(id, group, v3Only, current) {
  const list = [...group].filter((senseId) => !group.loose?.has(senseId)).flatMap((senseId) => {
    const row = assetRows.get(senseId)
    const verb = /v/u.test(otter.get(senseId.split('#')[0])?.senses.find((x) => x.senseId === senseId)?.pos ?? '')
    return row ? [{ image: row.image, caption: row.caption, verb, late: 0 }, ...(row.rotation ?? []).map((image) => ({ image, caption: image.caption, verb, late: 1 }))] : []
  }).filter(({ image, caption }) => shows(image) && (!v3Only || image.style === 'eqb-v3')
    && (image.mode !== 'sentence-scene' || (caption?.english && highlightFound(caption) && APPROVED.has(sentenceType(image)))))
  const still = ({ verb, image }) => (verb && image.people === 'none' ? 1 : 0)
  // 只看否定词在这个词前面的：so dark that I couldn't see 说的还是「暗」。
  const negative = ({ image, caption }) => (image.mode === 'sentence-scene' && /\b(?:not|never|cannot)\b|n['’]t\b/iu.test(String(caption?.english ?? '').split(caption?.highlight || '\0')[0]) ? 1 : 0)
  const best = list.sort((a, b) => negative(a) - negative(b) || a.late - b.late || still(a) - still(b))[0]
  if (!best) return null
  const { image, caption } = best
  const base = { path: `${VISUAL_BASE}/${image.set}/${image.file}`, alt: image.alt || current.alt, version: `word-books-${image.set}` }
  return image.mode === 'sentence-scene' ? { ...base, example: sceneExample(id, caption) } : { ...base, binding: DIRECT }
}
const sensesOfFile = new Map()
for (const row of assetRows.values()) for (const image of [row.image, ...(row.rotation ?? [])]) if (image) sensesOfFile.set(image.file, (sensesOfFile.get(image.file) ?? new Set()).add(row.senseId))

for (const item of items) {
  const id = item.gaokaoEntryId
  const current = manifest.get(id)
  if (!current) { problems.push({ kind: 'not-in-manifest', id }); continue }
  stats.words += 1
  const taught = taughtGroups.get(id) ?? []
  const drawnSenses = (path) => [...(sensesOfFile.get(path?.split('/').pop()) ?? [])]
  // 复核前那张画的是别的意思（cartoon 漫画 ← 动画片）就不保，按下面的规则重选。
  const keptSenses = captionKeep.has(id) ? drawnSenses((captionKeep.get(id) ?? current).path) : []
  const keepOff = keptSenses.length > 0 && !taught.some((group) => keptSenses.some((senseId) => group.has(senseId)))
  if (captionKeep.has(id) && !(keepOff && groupVisual(id, taught[0] ?? new Set(), true, current))) {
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
  const kept = Boolean(chosen)
  if (chosen) stats.vocabOnlyKept += 1
  const fromCards = (keys) => {
    for (const key of keys) {
      const image = cards.get(key)?.image
      if (!image?.display) continue
      const base = { path: `${VISUAL_BASE}/${image.set}/${image.file}`, alt: image.alt || current.alt, version: `word-books-${image.set}` }
      if (image.mode !== 'sentence-scene') return { ...base, binding: DIRECT }
      const bound = image.boundExample
      if (!bound?.english || !APPROVED.has(sentenceType(image)) || !highlightFound(bound)) { stats.sceneSkipped += 1; continue }
      return { ...base, example: sceneExample(id, bound) }
    }
    return null
  }
  // 教学义之外、高考没考过的义项（圈三起才有图：oil 油 ← 石油、silver 银 ← 银牌），图排到最后，前面都没有才顶上。
  const spare = (key) => taught.length > 0 && !taught.some((group) => group.has(cards.get(key)?.senseId)) && !(cards.get(key)?.counts?.gaokao > 0)
  chosen ??= fromCards(item.cards.filter((key) => !spare(key)))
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
    chosen = fromCards(item.cards.filter(spare))
    if (chosen) stats.otherSense += 1
  }
  // 选出来的图画的不是第一个中文意思：那个意思自己有 v3 图就换过去（主图、轮换图都行）；
  // 连别的教学义也对不上的，依次退到其余教学义的 v3 图、第一个意思的第一批图或图标、其余教学义的图标。
  if (!kept) {
    const drawn = drawnSenses(chosen?.path)
    const matches = (group) => drawn.some((senseId) => group.has(senseId))
    if (taught.length && !matches(taught[0])) {
      const others = (v3Only) => taught.slice(1).map((group) => groupVisual(id, group, v3Only, current)).find(Boolean)
      const better = groupVisual(id, taught[0], true, current)
        ?? (taught.some(matches) ? null : others(true) ?? groupVisual(id, taught[0], false, current) ?? others(false))
      if (better) { chosen = better; stats.firstMeaning += 1 } else if (!taught.some(matches)) stats.offMeaning += 1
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

// 每次登记都列出来看（指导线程 12-23 PT）：vocab-same-meaning 里手写的行，对照表指的义项后来有了自己的新图，单词纸却还用另一个义项的；
// 或对照表已经改成同一个义项、这行多余了。看过要留的写 keep（原因），不再列；只提醒，不算错。
const aligned = new Map(readJson('data/vocabulary/word-books/sense-alignment-v1.json').rows.map((row) => [`${row.gaokaoEntryId}|${row.teachingSense}`, row.senseId]))
const sameMeaningToCheck = readJson('data/vocabulary/word-books/vocab-same-meaning-v1.json').rows.flatMap((row) => {
  const target = aligned.get(`${row.entryId}|${row.teachingSense}`)
  if (row.keep || row.replaces || !target) return []
  if (target === row.senseId) return [`${row.entryId}「${row.teachingSense}」：对照表已指到 ${target}，这行可以删`]
  const own = manifest.has(row.entryId) ? groupVisual(row.entryId, new Set([target]), true, manifest.get(row.entryId)) : null
  const used = (entries[row.entryId] ?? manifest.get(row.entryId))?.path
  return own && !sensesOfFile.get(used?.split('/').pop())?.has(target) ? [`${row.entryId}「${row.teachingSense}」：${target} 有自己的图 ${own.path.split('/').pop()}，单词纸用的是 ${used?.split('/').pop()}`] : []
})
if (sameMeaningToCheck.length) console.log(`vocab-same-meaning 要看的 ${sameMeaningToCheck.length} 行：\n  ${sameMeaningToCheck.join('\n  ')}`)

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
