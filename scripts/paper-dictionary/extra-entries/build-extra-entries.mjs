#!/usr/bin/env node
// 离线生成超纲词条 server/paper-dictionary/otter-data/extra-entries.json（ECDICT，MIT）。
//
//   curl -LO https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv
//   node scripts/paper-dictionary/extra-entries/build-extra-entries.mjs ecdict.csv [--seen lemmas.txt]
//
// 收哪些词：分类器判成超纲（offList）的词，且 ECDICT 有中文释义，且是考试词（中考、高考、四六级、考研、
// 雅思、托福、GRE 任一标签）或在 --seen 清单里（卷子里出现过的超纲词原形，一行一个）。
// 释义只留词性行，去掉 [网络] [经] 这类领域行（没有词性行时才留一行），最多三行；只有人名地名的词不收。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createStrayClassifier, curriculumWords, knownWordForms } from '../../../shared/paper-dictionary/strayWord.mjs'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { isStandardSearchForm } from '../../../server/paper-dictionary/store.mjs'

const rootDir = path.resolve(import.meta.dirname, '../../..')
const args = process.argv.slice(2)
const csvFile = args.find(arg => !arg.startsWith('--') && args[args.indexOf(arg) - 1] !== '--seen')
if (!csvFile) throw new Error('usage: build-extra-entries.mjs ecdict.csv [--seen lemmas.txt]')
const seenAt = args.indexOf('--seen')
const seen = new Set(seenAt >= 0 ? readFileSync(args[seenAt + 1], 'utf8').split('\n').map(line => line.trim()).filter(Boolean) : [])
const readJson = file => JSON.parse(readFileSync(path.join(rootDir, file), 'utf8'))

const classify = createStrayClassifier({
  known: knownWordForms(readMatchEntries(rootDir), isStandardSearchForm),
  curriculum: curriculumWords(readJson('shared/paper-dictionary/data/curriculum-3100.json')),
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
  const kept = (posLines.length ? posLines : lines.filter(line => !line.startsWith('[网络]')).slice(0, 1)).filter(line => !NAME_ONLY.test(line))
  return kept.slice(0, 3).map(short).filter(({ zh }) => zh)
}

const text = readFileSync(csvFile, 'utf8')
const rows = csvRows(text)
const header = rows.next().value
const col = Object.fromEntries(header.map((name, i) => [name, i]))
const entries = {}
let considered = 0
for (const row of rows) {
  const word = row[col.word]
  if (!word || !/^[a-z][a-z'-]*[a-z]$/u.test(word) || !row[col.translation]) continue
  const tags = (row[col.tag] ?? '').split(' ').filter(tag => EXAM_TAGS.includes(tag))
  if (!tags.length && !seen.has(word)) continue
  considered++
  const kind = classify(word)
  if (kind.kind !== 'offList' || kind.lemma !== word) continue
  const glosses = glossesOf(row[col.translation])
  if (!glosses.length) continue
  const ranks = [Number(row[col.bnc]), Number(row[col.frq])].filter(rank => rank > 0)
  entries[`x:${word}`] = {
    headword: word,
    ...(row[col.phonetic] ? { phonetic: row[col.phonetic] } : {}),
    glosses,
    ...(tags.length ? { tags } : {}),
    ...(ranks.length ? { rank: Math.min(...ranks) } : {}),
  }
}

const out = {
  version: Number(new Date().toISOString().slice(0, 10).replaceAll('-', '')),
  source: 'ECDICT (https://github.com/skywind3000/ECDICT), MIT License, Copyright (c) 2017 Linwei',
  note: '超纲词条：课标 3100 词和构词法都覆盖不到的词。由 scripts/paper-dictionary/extra-entries/build-extra-entries.mjs 生成，不要手改。',
  entries: Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))),
}
writeFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/extra-entries.json'), `${JSON.stringify(out, null, 0).replace(/,"x:/gu, ',\n"x:')}\n`)
console.log(`considered ${considered}, wrote ${Object.keys(entries).length} extra entries`)
