#!/usr/bin/env node
// 下一批词图排队（BUB-519）：第 002 批 723 张画完以后，从真题考过的义项里按「真题次数 × 能不能画」排。
// 构建期脚本，读义项资产表和预制判断，写 data/vocabulary/word-books/image-prompts/next-queue-v1.json。
//
//   node scripts/sense-assets/build-next-queue.mjs           生成
//   node scripts/sense-assets/build-next-queue.mjs --check   核对已提交的文件
//
// 范围：真题次数 > 0、没被撤下的义项，去掉资产表里已有可显示图的、第 002 批里已排（画、库存图、不配图）的。
// 能不能画：sense-drawability-v1.json（模型逐条判，A 具体 / B 场景 / C 抽象配图注 / N 不配图）；没判的记 unrated，
//   排到前面时再判。N 不进队，出清单给 Owner 抽看。
// 排序：分 = （真题次数 + 模拟次数 × 0.05）× 等级系数（A 1、B 0.8、C 0.45、unrated 0.6），同分按 senseId。
// 概念层：sense-concepts-v1.json 里同一组的义项共用一张图。组里已有可显示图（或第 002 批会画）的，队里的成员
//   记 reuse（不画，登记时借那张图配自己的图注）；都没有的，只让分最高的那个进画图队，其余记 sharesWith。
// 已有但不显示的旧图（Koboyo 复查不过、后补批次停用）照写在 hiddenImage，画之前先看能不能换个库存图。

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { ROOT, readJson, loadOtterEntries } from '../word-books/sources.mjs'

const P = 'data/vocabulary/word-books/image-prompts'
const OUT_REL = `${P}/next-queue-v1.json`
const CHECK = process.argv.includes('--check')
const WEIGHT = { A: 1, B: 0.8, C: 0.45, unrated: 0.6 }

const otter = loadOtterEntries()
const moves = readJson('server/paper-dictionary/otter-data/sense-moves.json').moves
const redirects = readJson('server/paper-dictionary/otter-data/entry-redirects.json').redirects
const assets = new Map(readJson('data/vocabulary/sense-assets-v1.json').rows.map((row) => [row.senseId, row]))
const batch2 = new Map(readJson(`${P}/batch-002.json`).items.map((item) => [item.otterSenseId, item]))
const grades = new Map(readJson(`${P}/sense-drawability-v1.json`).rows.map((row) => [row.senseId, row.grade]))
const concepts = readJson(`${P}/sense-concepts-v1.json`).groups

const problems = []
const senseById = new Map()
for (const entry of otter.values()) for (const sense of entry.senses) senseById.set(sense.senseId, { entry, sense })
for (const id of grades.keys()) if (!senseById.has(id)) problems.push({ kind: 'graded-sense-missing', senseId: id })

const hasImage = (senseId) => Boolean(assets.get(senseId)?.image?.display) || ['draw', 'library-pick'].includes(batch2.get(senseId)?.drawStatus)
const conceptOf = new Map()
for (const group of concepts) {
  for (const id of group.members) {
    if (!senseById.has(id)) problems.push({ kind: 'concept-sense-missing', conceptId: group.conceptId, senseId: id })
    if (conceptOf.has(id)) problems.push({ kind: 'concept-overlap', senseId: id })
    conceptOf.set(id, group)
  }
}

const items = []
for (const { entry, sense } of senseById.values()) {
  if (Object.prototype.hasOwnProperty.call(redirects, entry.entryId) || Object.prototype.hasOwnProperty.call(moves, sense.senseId)) continue
  const gaokao = sense.counts?.gaokao || 0
  if (!gaokao) continue
  const asset = assets.get(sense.senseId)
  if (asset?.image?.display || asset?.noImage || batch2.has(sense.senseId)) continue
  const grade = grades.get(sense.senseId) ?? 'unrated'
  const mock = sense.counts?.mock || 0
  items.push({
    senseId: sense.senseId,
    headword: entry.headword,
    kind: entry.kind || 'word',
    pos: sense.pos || null,
    gloss: sense.glossZh,
    counts: { gaokao, mock },
    grade,
    score: grade === 'N' ? 0 : Math.round((gaokao + mock * 0.05) * WEIGHT[grade] * 100) / 100,
    caption: asset?.caption ? { english: asset.caption.english, source: asset.caption.source } : null,
    hiddenImage: asset?.image ? `${asset.image.set}/${asset.image.file} (${asset.image.displayReason})` : null,
  })
}
items.sort((a, b) => b.score - a.score || b.counts.gaokao - a.counts.gaokao || a.senseId.localeCompare(b.senseId))

// 概念层：同组只画一次。
const queued = []
const noImage = []
let reused = 0
let shared = 0
const drawnConcept = new Map()
for (const item of items) {
  if (item.grade === 'N') { noImage.push(item); continue }
  const group = conceptOf.get(item.senseId)
  if (group) {
    item.concept = group.conceptId
    const owner = group.members.find((id) => id !== item.senseId && hasImage(id))
    if (owner) { item.reuse = owner; reused += 1; queued.push(item); continue }
    if (drawnConcept.has(group.conceptId)) { item.sharesWith = drawnConcept.get(group.conceptId); shared += 1; queued.push(item); continue }
    drawnConcept.set(group.conceptId, item.senseId)
  }
  queued.push(item)
}
let rank = 0
for (const item of queued) if (!item.reuse && !item.sharesWith) item.drawRank = ++rank

const toDraw = queued.filter((item) => item.drawRank)
const stats = {
  candidates: items.length,
  judged: items.filter((item) => item.grade !== 'unrated').length,
  byGrade: Object.fromEntries(['A', 'B', 'C', 'N', 'unrated'].map((g) => [g, items.filter((item) => item.grade === g).length])),
  noImage: noImage.length,
  toDraw: toDraw.length,
  conceptReuseExistingImage: reused,
  conceptSharedNewImage: shared,
  savedByConcepts: reused + shared,
  phrasesInFirst300: toDraw.slice(0, 300).filter((item) => item.kind === 'phrase').length,
  withHiddenImage: toDraw.filter((item) => item.hiddenImage).length,
  withCaption: toDraw.filter((item) => item.caption).length,
  problems: problems.length,
}

const head = {
  schemaVersion: 'next-image-queue-v1',
  note: '第 002 批画完后的词图排队。queue 按分排，drawRank 是画图顺序（reuse=借概念组里已有的图，sharesWith=和同组已排的那个共用一张，都不画）。grade 见 sense-drawability-v1.json；unrated 排到时再判。noImage 是判为不配图的，给 Owner 抽看。生成：node scripts/sense-assets/build-next-queue.mjs。',
  weights: WEIGHT,
  stats,
  problems,
}
const line = (row) => JSON.stringify(row)
const text = `${JSON.stringify(head, null, 1).replace(/\n}$/, '')},\n "queue": [\n${queued.map(line).join(',\n')}\n ],\n "noImage": [\n${noImage.map(line).join(',\n')}\n ]\n}\n`
const url = new URL(OUT_REL, ROOT)
if (CHECK) {
  const current = existsSync(url) ? readFileSync(url, 'utf8') : ''
  if (current !== text) { console.error(`${OUT_REL} 和重新生成的不一致：先跑 node scripts/sense-assets/build-next-queue.mjs`); process.exit(1) }
  if (problems.length) { console.error(problems.slice(0, 20)); process.exit(1) }
  console.log('next-queue ok', JSON.stringify(stats))
} else {
  writeFileSync(url, text)
  console.log(JSON.stringify(stats, null, 1))
  if (problems.length) console.log(problems)
}
