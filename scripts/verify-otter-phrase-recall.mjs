#!/usr/bin/env node
// 短语召回的金标（BUB-509）：otter-data/occurrences 里人工或 Agent 判过义的每一处短语，用当前词条和匹配器在原句上重跑，
// 看词条拿没拿到这一处。漏挂数只许降：改匹配器、词条形态后变多就报错，并列出是哪些词条；变少了把 MAX 改小。
// 漏掉的分两种：nomatch 没匹配上；beaten 匹配上了，但和别的短语重叠时没被选中。被更长的短语整个包住的（fall in love 让给
// fall in love with，made a lot of sense 里的 a lot of）本来就该让，只报数，不算漏。
// 金标是老匹配器找到过的位置，所以管不到 pattern.inflects、pattern.modifiers 新找到的那些；那两类由 verify-otter-index 的例句守。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashPhraseBlock } from '../shared/paper-dictionary/phraseOccurrence.mjs'
import { createIndexMatcher, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { phraseWinners } from '../server/paper-dictionary/otterMatch.mjs'

const MAX = { nomatch: 13, beaten: 50 }
// BUB-568 前是 15：前后文条件换掉下面 8 处，另有 2 处找回来了，所以按老口径是 21。
// 前后文条件（pattern.contexts，BUB-568）有意放掉的判过的位置：句子里没有能和误配分开的线索。只许减，不许为了过检查往里加；
// 要加先看清是哪一类误配换来的，写在这里。前四条 be to（计划、命令）和 the goal is to do 分不开；make it（撑过两周）和 make it easy 分不开；后三条在句子里本来就是字面意思。
const TRADED = [
  ['w:be-to', 'The arugula (芝麻菜)was to make'], ['w:be-to', 'LKAB said the move was necessary'], ['w:be-to', 'It is to be moved as a whole'],
  ['w:be-to', 'The clinicians are to shape'], ['w:make-it', 'Seeing Smith setting off with only $500'],
  ['w:its-nothing', 'Therefore, it’s nothing to worry about'],
  ['w:step-in', 'You’ll step in the celebrated stadium'], ['w:kind-of', '“I am not interested in being some weak sauce'],
]
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(rootDir, 'server/paper-dictionary/otter-data/occurrences')
const entries = readMatchEntries(rootDir)
const match = createIndexMatcher(entries)
const keptId = id => { const entry = entries.get(id); return entry?.redirectTo ?? id }

const gold = new Map()
for (const name of readdirSync(dir)) {
  for (const line of readFileSync(path.join(dir, name), 'utf8').split('\n')) {
    if (!line.includes('"sentenceText"')) continue
    const row = JSON.parse(line)
    const want = keptId(row.entryId)
    if (entries.get(want)?.kind !== 'phrase') continue
    gold.set(JSON.stringify([row.paperId, row.groupId, row.sentenceText, row.start, row.end, want]), { ...row, want })
  }
}
const bySentence = new Map()
const rowsOf = raw => {
  if (!bySentence.has(raw)) {
    const all = match('gold', { raw, groupId: 'group:gold:reading-a', kind: 'paragraph', id: 'p', hash: hashPhraseBlock(raw) })
      .filter(row => match.phraseIds.has(row.entryId))
    bySentence.set(raw, { all, won: phraseWinners(all) })
  }
  return bySentence.get(raw)
}
const missed = { nomatch: [], beaten: [] }
const traded = new Set()
let inside = 0
for (const row of gold.values()) {
  const { all, won } = rowsOf(row.sentenceText)
  const hit = rows => rows.some(found => found.entryId === row.want
    && found.sentenceStart + found.start < row.end && row.start < found.sentenceStart + found.end)
  if (hit(won)) continue
  if (hit(all) && won.some(found => found.sentenceStart + found.start <= row.start && row.end <= found.sentenceStart + found.end
    && found.end - found.start > row.end - row.start)) { inside++; continue }
  const trade = hit(all) ? -1 : TRADED.findIndex(([id, start]) => id === row.want && row.sentenceText.startsWith(start))
  if (trade >= 0) { traded.add(trade); continue }
  missed[hit(all) ? 'beaten' : 'nomatch'].push(`${row.want}「${row.surface}」${row.sentenceText.slice(0, 80)}`)
}
assert.equal(traded.size, TRADED.length, `不再漏的从 TRADED 删掉：${TRADED.filter((_, i) => !traded.has(i)).join(' / ')}`)
assert(gold.size > 18000, `gold rows ${gold.size}`)
for (const [kind, rows] of Object.entries(missed)) {
  assert(rows.length <= MAX[kind], `${kind} ${rows.length} > ${MAX[kind]}：匹配改动让判过的短语位置丢了\n${rows.join('\n')}`)
  if (rows.length < MAX[kind]) console.log(`${kind} ${rows.length} < ${MAX[kind]}：漏挂变少了，把 MAX.${kind} 改成 ${rows.length}`)
}
console.log(`ok otter phrase recall: ${gold.size} judged phrase places, nomatch ${missed.nomatch.length}, beaten ${missed.beaten.length}, inside a longer phrase ${inside}, traded for contexts ${traded.size}`)
