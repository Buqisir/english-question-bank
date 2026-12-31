#!/usr/bin/env node
// 第二版上线前的逐条比对（BUB-545）：词典词条页对每个义项给出的图和图注，旧表有的新表必须一模一样、一条不少；
// 新表多出来的只能是派生词借词根的图（derivedFrom）。
//   node scripts/sense-assets/compare-display.mjs <旧表.json> [新表.json]
// 旧表用 git show <提交>:server/paper-dictionary/otter-data/sense-assets-v1.json > /tmp/old.json 取出来。
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { compactSenseAssets } from '../../server/paper-dictionary/senseAssets.mjs'

const [oldFile, newFile = new URL('../../server/paper-dictionary/otter-data/sense-assets-v2.json', import.meta.url)] = process.argv.slice(2)
if (!oldFile) { console.error('用法：compare-display.mjs <旧表.json> [新表.json]'); process.exit(2) }
const before = compactSenseAssets(JSON.parse(readFileSync(oldFile, 'utf8')))
const after = compactSenseAssets(JSON.parse(readFileSync(newFile, 'utf8')))
const diffs = []
let addedDerived = 0
for (const id of new Set([...before.keys(), ...after.keys()])) {
  if (!before.has(id) && after.get(id).image.derivedFrom) { addedDerived += 1; continue }
  if (!isDeepStrictEqual(before.get(id), after.get(id))) diffs.push({ senseId: id, before: before.get(id) ?? null, after: after.get(id) ?? null })
}
console.log(JSON.stringify({ before: before.size, after: after.size, unchanged: before.size - diffs.filter((d) => d.before).length, addedDerived, differ: diffs.length }))
if (diffs.length) { console.log(JSON.stringify(diffs.slice(0, 20), null, 1)); process.exit(1) }
