#!/usr/bin/env node
// 离线生成超纲词条 server/paper-dictionary/otter-data/extra-entries.json（ECDICT，MIT）。
//
//   curl -LO https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv
//   python3 -I scripts/paper-dictionary/extra-entries/build-lemmas.py ecdict.csv lemma.en.txt   # 先重建词形表
//   node scripts/paper-dictionary/extra-entries/build-extra-entries.mjs ecdict.csv
//
// 收哪些词：分类器判成超纲（offList）的词，且 ECDICT 有中文释义，且是考试词（中考、高考、四六级、考研、
// 雅思、托福、GRE 任一标签）或在 seen-lemmas.txt 里（2026-12 导出的 323 份卷中出现过的超纲词原形，一行一个）。
// 新收的词先在 otter-data/vocab-report/words.json 归类（契约第 9 节「加单词词条之前先归类」），不然 verify-vocab-report 会红。
// 输入文件钉死 sha256，输出排序固定、version 取内容哈希：同样的输入重跑逐字节一致。
// 释义只留词性行，去掉 [网络] [经] 这类领域行（没有词性行时才留一行），最多三行；只有人名地名或缩写释义的词不收；
// 不是考试词又没有词频的词不收。
// gloss-overrides.json 的 glosses 里有的词用那里的释义（按卷子用法改写过的），音标、词频和收不收仍按 ECDICT；
// added 里的词是另外补的，见下面那段。
// 重生成不许悄悄少词：上一版有、这一版没有的，除非已有 w: 词条（或是它的变形），或写进 gloss-overrides.json 的
// withdrawn（词 → 撤的原因），否则列出来报错、不写文件。
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createStrayClassifier, knownWordForms, phraseWordForms } from '../../../shared/paper-dictionary/strayWord.mjs'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { isStandardSearchForm } from '../../../server/paper-dictionary/store.mjs'
import { lostEntries } from './lost-entries.mjs'

const rootDir = path.resolve(import.meta.dirname, '../../..')
const csvFile = process.argv[2]
if (!csvFile) throw new Error('usage: build-extra-entries.mjs ecdict.csv')
const ECDICT_SHA256 = 'd1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc'
const sha256 = data => createHash('sha256').update(data).digest('hex')
const text = readFileSync(csvFile, 'utf8')
if (sha256(text) !== ECDICT_SHA256) throw new Error(`ecdict.csv is not the pinned file (sha256 ${ECDICT_SHA256})`)
const seen = new Set(readFileSync(path.join(import.meta.dirname, 'seen-lemmas.txt'), 'utf8').split('\n').map(line => line.trim()).filter(Boolean))
const readJson = file => JSON.parse(readFileSync(path.join(rootDir, file), 'utf8'))

const overridesText = readFileSync(path.join(import.meta.dirname, 'gloss-overrides.json'), 'utf8')
const { glosses: overrideGlosses, names = [], added = {}, withdrawn = {} } = JSON.parse(overridesText)
const nameWords = new Set(names)
const overrides = new Map(Object.entries(overrideGlosses))

const matchEntries = readMatchEntries(rootDir)
// 已经有 w: 词条的词（教材词 beg、due 这类，以及各词条的变体、短语词条写成一个词的形式 laughingstock）不再出 x: 词条。
const ownEntries = new Set([...[...matchEntries.values()].filter(entry => entry.kind !== 'phrase')
  .flatMap(entry => [entry.headword, ...(entry.variants ?? [])]).map(word => word.toLowerCase()),
...phraseWordForms(matchEntries, isStandardSearchForm).keys()])
const classify = createStrayClassifier({
  known: knownWordForms(matchEntries, isStandardSearchForm),
  lemmas: readJson('shared/paper-dictionary/data/ecdict-lemmas.json').lemmas,
})

// RFC 4180 rows (ECDICT quotes fields that hold commas; newlines inside fields are written as \n).
function* csvRows(text) {
  let at = 0
  while (at < text.length) {
    const row = []
    for (;;) {
      let value = ''
      if (text[at] === '"') {
        at++
        for (;;) {
          const quote = text.indexOf('"', at)
          value += text.slice(at, quote)
          at = quote + 1
          if (text[at] === '"') { value += '"'; at++ } else break
        }
      } else {
        const end = text.slice(at).search(/[,\n]/u)
        value = end < 0 ? text.slice(at) : text.slice(at, at + end)
        at = end < 0 ? text.length : at + end
      }
      row.push(value)
      if (text[at] === ',') { at++; continue }
      at++
      break
    }
    yield row
  }
}

const EXAM_TAGS = ['zk', 'gk', 'cet4', 'cet6', 'ky', 'ielts', 'toefl', 'gre']
const NAME_ONLY = /^(?:n\.\s*)?[(（]?[^)）]*[)）]?\s*(?:人名|地名|姓氏)[^；;,，]*$/u
const short = line => {
  const [pos, rest] = /^([a-z]+\.)\s*(.*)$/u.exec(line)?.slice(1) ?? ['', line]
  const parts = rest.split(/[；;]/u).map(part => part.trim()).filter(Boolean)
  let zh = ''
  for (const part of parts) {
    const next = zh ? `${zh}；${part}` : part
    if (next.length > 40 && zh) break
    zh = next
  }
  return { pos, zh }
}

function glossesOf(translation) {
  const lines = translation.split('\\n').map(line => line.trim()).filter(Boolean)
  const posLines = lines.filter(line => /^[a-z]+\.\s*\S/u.test(line))
  const kept = (posLines.length ? posLines : lines.filter(line => !line.startsWith('[网络]')).slice(0, 1))
    .filter(line => !NAME_ONLY.test(line) && !line.startsWith('abbr.') && !line.includes('人名'))
  return kept.slice(0, 3).map(short).filter(({ zh }) => zh)
}

const rows = csvRows(text)
const header = rows.next().value
const col = Object.fromEntries(header.map((name, i) => [name, i]))
const entries = {}
const phoneticOf = new Map()
let considered = 0
for (const row of rows) {
  const word = row[col.word]
  if (row[col.phonetic] && Object.hasOwn(added, word.toLowerCase())) phoneticOf.set(word, row[col.phonetic])
  if (!word || !/^[a-z][a-z'-]*[a-z]$/u.test(word) || !row[col.translation]) continue
  const tags = (row[col.tag] ?? '').split(' ').filter(tag => EXAM_TAGS.includes(tag))
  if (!tags.length && !seen.has(word)) continue
  const ranks = [Number(row[col.bnc]), Number(row[col.frq])].filter(rank => rank > 0)
  // 不是考试词、又没有词频的（neuro、https、easyjet）多半是缩写、片段或专名，不收。
  if (!tags.length && !ranks.length) continue
  considered++
  const kind = classify(word)
  if (kind.kind !== 'offList' || kind.lemma !== word || ownEntries.has(word)) continue
  const glosses = overrides.get(word) ?? glossesOf(row[col.translation])
  if (!glosses.length) continue
  entries[`x:${word}`] = {
    headword: nameWords.has(word) ? word.replace(/^./u, letter => letter.toUpperCase()) : word,
    ...(row[col.phonetic] ? { phonetic: row[col.phonetic] } : {}),
    glosses,
    ...(tags.length ? { tags } : {}),
    ...(ranks.length ? { rank: Math.min(...ranks) } : {}),
    ...(nameWords.has(word) ? { name: true } : {}),
  }
}

// 补的词：上面的条件收不进来（ECDICT 没有释义或词频、被当成别的词的变形），卷子里又有、有固定中文说法的：
// 口语词、常用缩写、国名地名、公历月份这类。已经有 w: 词条或是它的变形的跳过，升成词条后自动让位。
// name 标专名（国名地名、民族语言、人物、机构网站、缩写、月份）：查得到，但不是超纲词，界面不标「超纲」，单元包照旧算专名。
// 既是普通词又是人名的（Lily、Grace）不标。
const knownForms = knownWordForms(matchEntries, isStandardSearchForm)
let supplied = 0
for (const [word, { headword = word, name, glosses }] of Object.entries(added)) {
  if (entries[`x:${word}`] || ownEntries.has(word) || knownForms.has(word)) continue
  const sound = phoneticOf.get(headword) ?? phoneticOf.get(word)
  entries[`x:${word}`] = { headword, ...(sound ? { phonetic: sound } : {}), glosses, ...(name ? { name } : {}) }
  supplied++
}

const outFile = path.join(rootDir, 'server/paper-dictionary/otter-data/extra-entries.json')
const lost = lostEntries(existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')).entries : {}, entries,
  word => ownEntries.has(word) || knownForms.has(word) || Object.hasOwn(withdrawn, word))
if (lost.length) throw new Error(`比上一版少了 ${lost.length} 个词，没写：${lost.join(' ')}`)
const sorted = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
const entriesSha256 = sha256(JSON.stringify(sorted))
const out = {
  version: Number.parseInt(entriesSha256.slice(0, 8), 16),
  source: 'ECDICT (https://github.com/skywind3000/ECDICT), MIT License, Copyright (c) 2025 Linwei',
  inputs: { 'ecdict.csv': `sha256:${ECDICT_SHA256}`, 'gloss-overrides.json': `sha256:${sha256(overridesText)}` },
  note: '超纲词条：课标词条和构词法都覆盖不到的词。由 scripts/paper-dictionary/extra-entries/build-extra-entries.mjs 生成，不要手改（校验会比对 entriesSha256）。',
  entriesSha256,
  entries: sorted,
}
writeFileSync(outFile, `${JSON.stringify(out, null, 0).replace(/,"x:/gu, ',\n"x:')}\n`)
console.log(`considered ${considered}, wrote ${Object.keys(entries).length} extra entries (${supplied} supplied by hand)`)
