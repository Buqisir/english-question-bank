#!/usr/bin/env node
// BUB-577: which characters the published papers draw, and how many font shards each paper
// needs. The paper page waits for every shard it needs before it shows the sheet, and one
// character outside core+supplement costs a whole fallback shard (~90 KB).
//
//   node scripts/census-paper-font-corpus.mjs <paper-assets root> [--manifest paperWebFonts.json [older.json]]
//
// Read-only: opens each paper's newest version once, prints counts only (characters and the
// number of papers that use them; no paper text). Needs nothing but Node, so it can be piped to
// the production host: `node - <root> --manifest <file> < scripts/census-paper-font-corpus.mjs`.
// Copy the "library" line into scripts/paper-font-corpus.json, then run
// scripts/generate-paper-web-fonts.py.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const MAX_BYTES = 8 * 1024 * 1024
const [root, ...rest] = process.argv.slice(2)
if (!root) {
  console.error('用法：census-paper-font-corpus.mjs <paper-assets 根目录> [--manifest paperWebFonts.json [older.json]]')
  process.exit(2)
}
const manifests = rest[0] === '--manifest' ? rest.slice(1).map(file => JSON.parse(readFileSync(file, 'utf8'))) : []
const readSmall = file => {
  if (statSync(file).size > MAX_BYTES) throw new Error(`too large: ${path.basename(file)}`)
  return JSON.parse(readFileSync(file, 'utf8'))
}
const isBold = node => (typeof node.role === 'string' && node.role !== 'body')
  || (Array.isArray(node.marks) && node.marks.some(mark => /bold|strong/u.test(JSON.stringify(mark))))

function charactersOf(questionGroups, title, mock) {
  const regular = new Set()
  // Fixed bold chrome of every sheet, and the one-line name a mock paper prints instead of 英 语.
  const bold = new Set(`英语注意事项：${mock ? title : ''}`)
  const stack = [[questionGroups, false]]
  while (stack.length) {
    const [value, inBold] = stack.pop()
    if (typeof value === 'string') {
      for (const char of value) {
        regular.add(char)
        if (inBold) bold.add(char)
      }
    } else if (value && typeof value === 'object') {
      const nodeBold = inBold || isBold(value)
      for (const [key, child] of Object.entries(value)) stack.push([child, nodeBold || key === 'headings'])
    }
  }
  return { 400: regular, 700: bold }
}

const counts = { 400: new Map(), 700: new Map() }
const papers = []
const skipped = {}
for (const paperId of readdirSync(root).sort()) {
  try {
    const versions = path.join(root, paperId, 'versions')
    const newest = readdirSync(versions).filter(name => /^v\d+$/u.test(name))
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).pop()
    const title = readSmall(path.join(versions, newest, 'paper-asset.json')).paper?.title ?? ''
    const groups = readSmall(path.join(versions, newest, 'canonical/canonical-question-groups-v1.json'))
    const characters = charactersOf(groups, title, paperId.startsWith('paper-mock'))
    papers.push(characters)
    for (const weight of ['400', '700']) {
      for (const char of characters[weight]) {
        if (char.codePointAt(0) > 0x7e) counts[weight].set(char, (counts[weight].get(char) ?? 0) + 1)
      }
    }
  } catch (error) { skipped[paperId] = error.code ?? error.message }
}

const byCount = map => {
  const grouped = new Map()
  for (const [char, count] of map) grouped.set(count, [...(grouped.get(count) ?? []), char])
  return Object.fromEntries([...grouped].sort((a, b) => b[0] - a[0])
    .map(([count, chars]) => [`x${count}`, chars.sort().join('')]))
}
console.log(JSON.stringify({ papers: papers.length, skipped }))
if (!papers.length) {
  console.error('一份卷也没读到：检查根目录和权限，别用这份结果')
  process.exit(1)
}
const spread = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = q => sorted[Math.floor((sorted.length - 1) * q)]
  return { min: at(0), p50: at(0.5), p90: at(0.9), max: at(1) }
}
const totals = manifests.map(manifest => {
  const total = papers.map(() => 0) // Chinese font bytes per paper: core, supplement and the fallback files it needs
  for (const face of manifest) {
    const shardOf = new Map()
    for (const [index, shard] of face.shards.entries()) {
      if (!/fallback/u.test(shard.path)) continue
      for (const [from, to] of shard.ranges) for (let code = from; code <= to; code += 1) shardOf.set(code, index)
    }
    const needed = papers.map(characters => new Set([...characters[face.weight]]
      .map(char => shardOf.get(char.codePointAt(0))).filter(index => index !== undefined)))
    const everyPaper = face.shards.filter(shard => !/fallback/u.test(shard.path)).reduce((sum, shard) => sum + shard.byteLength, 0)
    needed.forEach((set, paper) => { total[paper] += [...set].reduce((sum, index) => sum + face.shards[index].byteLength, everyPaper) })
    console.log(JSON.stringify({ weight: face.weight, fallbackFilesPerPaper: spread(needed.map(set => set.size)),
      papersWithout: needed.filter(set => set.size === 0).length }))
  }
  const kilobytes = total.map(bytes => Math.round(bytes / 1024))
  console.log(JSON.stringify({ chineseFontKBPerPaper: { ...spread(kilobytes),
    mean: Math.round(kilobytes.reduce((sum, value) => sum + value, 0) / kilobytes.length) } }))
  return kilobytes
})
if (totals.length > 1) {
  const change = totals[0].map((value, paper) => value - totals[1][paper])
  console.log(JSON.stringify({ papersLarger: change.filter(value => value > 0).length, changeKB: spread(change) }))
}
console.log(JSON.stringify({ library: { papers: papers.length, 400: byCount(counts['400']), 700: byCount(counts['700']) } }))
