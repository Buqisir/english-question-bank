#!/usr/bin/env node
// 游离词原文义侧表（BUB-518）：从卷子正文里挑「查词给不出整词义」的词，连原句一起出包，交预制代理按原文写意思。
//
//   node scripts/paper-dictionary/stray-gloss/scan-candidates.mjs <export.json> <out.json> [--limit 100] [--batch sg-xxx]
//
// export.json：只读导出的题组数组（每组 { id, paperId, sourceType, materialText }，如 12-10 的 big-inv-338papers.json）。
// 不读生产接口。「查得到」与生产同口径：otter.search(词, null)（生产没有 eqb sqlite）或 extra-entries 有这个词或它的原形。
// 不进包的（规划线程 12-16 定）：人名/网址/只以大写出现的词；拆词表 rootOf（课标词根）和屈折形；数量词组合（规则现算）；
// 以短语开头的词（查词进短语）；分词形容词和动名词（原形词条在，归分词形容词义那条线）；已在侧表里的词。
// 复数并回单数；按 真题卷数×3 + 总卷数 排。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { splitSentences } from '../../../shared/paper-selection/segmentation.mjs'
import { measureCompound, numberCompound } from '../../../shared/paper-dictionary/numberCompound.mjs'
import { createStrayClassifier, knownWordForms } from '../../../shared/paper-dictionary/strayWord.mjs'
import { openOtterDictionary } from '../../../server/paper-dictionary/otter.mjs'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { isStandardSearchForm } from '../../../server/paper-dictionary/store.mjs'
import { createWordBreakdowns } from '../../../server/paper-dictionary/wordBreakdown.mjs'

const rootDir = path.resolve(import.meta.dirname, '../../..')
const args = process.argv.slice(2)
const [exportFile, outFile] = args.filter(arg => !arg.startsWith('--') && !/^\d+$/u.test(arg) && !/^sg-/u.test(arg))
if (!exportFile || !outFile) throw new Error('usage: scan-candidates.mjs <export.json> <out.json> [--limit 100] [--batch sg-xxx]')
const option = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : null }
const limit = Number(option('--limit') ?? 100)
const batchId = option('--batch') ?? 'sg-next'
const readJson = file => JSON.parse(readFileSync(path.join(rootDir, file), 'utf8'))

const otter = openOtterDictionary(rootDir)
const breakdowns = createWordBreakdowns({ entryById: id => otter.entryById(id), find: form => otter.find(form) })
const lemmas = readJson('shared/paper-dictionary/data/ecdict-lemmas.json').lemmas
const extra = new Set(Object.keys(readJson('server/paper-dictionary/otter-data/extra-entries.json').entries))
const stray = readJson('server/paper-dictionary/otter-data/stray-glosses.json').words
const inStray = new Set(Object.entries(stray).flatMap(([lemma, row]) => [lemma, ...(row.forms ?? [])]))
const classify = createStrayClassifier({ known: knownWordForms(readMatchEntries(rootDir), isStandardSearchForm), lemmas })
const found = word => otter.search(word, null) || extra.has(`x:${word}`) || (Object.hasOwn(lemmas, word) && extra.has(`x:${lemmas[word]}`))

const words = new Map()
const lowerSeen = new Set()
for (const group of JSON.parse(readFileSync(exportFile, 'utf8'))) {
  if (!group.materialText) continue
  for (const piece of splitSentences(group.materialText)) {
    const sentence = (typeof piece === 'string' ? piece : piece.text).trim()
    for (const match of sentence.matchAll(/[A-Za-z0-9À-ÿ]+(?:[-‐‑][A-Za-z0-9À-ÿ]+)*/gu)) {
      const surface = match[0]
      const word = surface.toLowerCase().replace(/[‐‑]/gu, '-')
      if (word.length < 3 || /['’]/u.test(sentence[match.index + surface.length] ?? '')) continue
      if (/^(?:www|com|org|net|edu|gov|http|https)$/u.test(word) || /^\d+$/u.test(word)) continue
      if (/^[A-Z]/u.test(surface) && match.index > 0) continue
      if (/^[a-z]/u.test(surface)) lowerSeen.add(word)
      const row = words.get(word) ?? words.set(word, { count: 0, papers: new Set(), realPapers: new Set(), examples: [] }).get(word)
      row.count++
      row.papers.add(group.paperId)
      if (group.sourceType === '真题') row.realPapers.add(group.paperId)
      if (row.examples.length < 3 && !row.examples.some(example => example.paperId === group.paperId)) {
        row.examples.push({ paperId: group.paperId, groupId: group.id, sentence })
      }
    }
  }
}

const stems = word => { const match = word.match(/^(.+?)(?:ing|ed)$/u); if (!match) return []
  const stem = match[1]; return [stem, `${stem}e`, stem.replace(/i$/u, 'y'), stem.replace(/(.)\1$/u, '$1')].filter(form => form.length >= 3) }
const PROMOTE = new Set(['cannot', 'anymore'])
const tally = { none: 0, guessed: 0, glossOnly: 0, skipped: {} }
const skip = (reason, word) => { (tally.skipped[reason] ??= []).push(word) }
const pool = []
for (const [word, row] of words) {
  if (!lowerSeen.has(word) || found(word) || inStray.has(word)) continue
  const card = await breakdowns.lookup(word)
  if (card?.kind === 'rootOf') { skip('rootOf', word); continue }
  if (card && !card.guessed) { if (!card.parts) tally.glossOnly++; continue }
  tally[card ? 'guessed' : 'none']++
  const kind = classify(word)?.kind
  if (kind === 'rootOfListed' || kind === 'inflection') { skip(kind, word); continue }
  if (numberCompound(word) || measureCompound(word) || /\d/u.test(word) || /^year-olds?$/u.test(word)) { skip('number', word); continue }
  // 常用词却没有词条的（cannot、anymore）：列进升词条候选，走 dict-update，不进侧表。
  if (PROMOTE.has(word)) { skip('promote', word); continue }
  if (!word.includes('-') && stems(word).some(found)) { skip('participle', word); continue }
  pool.push({ word, count: row.count, papers: row.papers.size, realPapers: row.realPapers.size, examples: row.examples,
    parts: card?.parts?.map(part => part.text) ?? null })
}
const spellings = new Set(pool.map(row => row.word))
const lemmaOf = word => {
  const last = word.split('-').at(-1)
  const head = word.slice(0, word.length - last.length)
  const lemma = lemmas[last] ?? last
  if ((last.endsWith('s') && [last.slice(0, -1), last.slice(0, -2), `${last.slice(0, -3)}y`].includes(lemma))
    || (/men$/u.test(last) && lemma === `${last.slice(0, -3)}man`) || /children$/u.test(last)) return head + lemma
  return word.endsWith('s') && spellings.has(word.slice(0, -1)) ? word.slice(0, -1) : word
}
const groups = new Map()
for (const row of pool) {
  const lemma = lemmaOf(row.word)
  const group = groups.get(lemma) ?? groups.set(lemma, { lemma, forms: [], count: 0, papers: 0, realPapers: 0, examples: [], parts: row.parts }).get(lemma)
  group.forms.push(row.word)
  group.count += row.count
  group.papers = Math.max(group.papers, row.papers)
  group.realPapers = Math.max(group.realPapers, row.realPapers)
  for (const example of row.examples) if (group.examples.length < 3) group.examples.push(example)
}
for (const [lemma, group] of groups) {
  if (!lemma.includes('-') && stems(lemma).some(found)) { skip('participle', group.forms.join('/')); groups.delete(lemma) }
}
const ranked = [...groups.values()].sort((a, b) => (b.realPapers * 3 + b.papers) - (a.realPapers * 3 + a.papers) || b.count - a.count)
writeFileSync(outFile, `${JSON.stringify({ batchId, source: path.basename(exportFile), words: ranked.slice(0, limit) }, null, 1)}\n`)
console.log(JSON.stringify({ ...tally, skipped: Object.fromEntries(Object.entries(tally.skipped).map(([key, list]) => [key, list.length])),
  candidates: ranked.length, written: Math.min(limit, ranked.length) }))
