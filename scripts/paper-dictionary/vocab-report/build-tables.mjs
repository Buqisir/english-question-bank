#!/usr/bin/env node
// 词汇报告（BUB-634）三张判断表：由判定原料出 otter-data/vocab-report/{words,passages,senses}.json。
// 用法：node scripts/paper-dictionary/vocab-report/build-tables.mjs <判定原料.json> [下一批.json ...]（按批次顺序；同一个词、同一篇以先判的为准，冲突就报错）
// 原料里有考题正文和课本释义，只放项目文件夹，不进 git。写出来的表只有词形、归类、基础词、每篇专名、猜词题考的词、
// 义项编号和正文指纹；split-form-entries.mjs 另给原形新立的 8 条义抄了判断（BUB-789），整表重建后要补回来；scripts/verify-vocab-report.mjs 守着。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { splitSentences } from '../../../shared/paper-selection/segmentation.mjs'
import { VOCAB_REPORT_DATA_DIR, passageTextSha, readJuniorGlosses, sentenceSha, wordForm } from '../../../server/paper-dictionary/vocabReport.mjs'

const rootDir = path.resolve(import.meta.dirname, '../../..')
const batches = process.argv.slice(2).map(file => JSON.parse(readFileSync(file, 'utf8')))
const raw = { words: {}, passages: {}, unfamiliar: {}, judged: [] }
for (const batch of batches) {
  for (const part of ['words', 'passages', 'unfamiliar']) {
    for (const [key, item] of Object.entries(batch[part])) {
      if (raw[part][key] && JSON.stringify(raw[part][key]) !== JSON.stringify(item)) throw new Error(`两批判得不一样：${part} ${key}`)
      raw[part][key] = item
    }
  }
  raw.judged.push(...batch.judged)
}
// 红词是哪一家的，写在第二格（自成一家的不写）：报告按家数个数。
for (const [head, forms] of Object.entries(JSON.parse(readFileSync(new URL('./off-families.json', import.meta.url), 'utf8')).families)) {
  for (const form of forms) if (raw.words[form]?.[0] === 'off') raw.words[form] = ['off', head]
}
for (const row of Object.values(raw.words)) if (row[1]) row[1] = row[1].split('+').map(part => part.trim()).join(' + ')
const sorted = object => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)))
const wordsIn = text => new Set(text.toLowerCase().match(/[a-z]+/gu) ?? [])

// 写明意思的那一句：含这个词，且和判定时摘的定义重合最多。
function definingSentence(text, form, definition) {
  const wanted = wordsIn(definition)
  let best = null
  for (const { text: sentence } of text.split('\n').flatMap(line => splitSentences(line))) {
    const own = wordsIn(sentence)
    if (![...sentence.matchAll(/[A-Za-zÀ-ÿ’'-]+/gu)].some(([word]) => wordForm(word) === form || word.toLowerCase().split('-').includes(form))) continue
    const score = [...wanted].filter(word => own.has(word)).length
    if (!best || score > best.score) best = { sentence, score }
  }
  if (!best) throw new Error(`找不到写明 ${form} 意思的句子`)
  return sentenceSha(best.sentence)
}

const passages = {}
for (const [key, item] of Object.entries(raw.passages)) {
  const [paper, family] = key.split(':')
  const defined = sorted(Object.fromEntries(Object.entries(item.defs).map(([form, definition]) => [form, definingSentence(item.text, form, definition)])))
  passages[`${paper.startsWith('paper-') ? paper : `paper-gaokao-${paper}`}:${family}`] = {
    textSha: passageTextSha(item.text),
    ...(item.names.length ? { names: [...new Set(item.names)].sort() } : {}),
    ...(item.noted.length ? { noted: item.noted } : {}),
    ...(item.glossed?.length ? { glossed: item.glossed } : {}),
    ...(Object.keys(defined).length ? { defined } : {}),
    ...(item.asked.length ? { asked: item.asked } : {}),
    ...(item.pinyin ? { pinyin: item.pinyin } : {}),
    ...(item.at?.length ? { at: item.at } : {}),
  }
}

// 学过的意思从哪来：人教初中旧版五册（按词条编号，仓库里的词表）、人教高中（按词头，运行时从单元包读），两边都有就合着给；
// 两边都没收的用词典里常见的义项。
const JUNIOR = new Set(readJuniorGlosses(rootDir).keys())
const unfamiliar = {}
for (const [senseId, item] of Object.entries(raw.unfamiliar)) {
  const junior = JUNIOR.has(senseId.split('#')[0])
  unfamiliar[senseId] = junior || item.by === '人教'
    ? { by: junior ? 'pep-junior-old' : 'pep-senior-2019', ...(item.by === '人教' ? { headword: item.head.toLowerCase() } : {}) }
    : { by: 'dictionary', taught: item.ids }
}
const judged = {}
for (const senseId of raw.judged) {
  if (unfamiliar[senseId]) continue
  const [entryId, id] = senseId.split('#')
  ;(judged[entryId] ??= []).push(id)
}

const write = (name, value, keep) => {
  const body = Object.entries(value).map(([key, item]) => {
    if (!keep.includes(key)) return `  ${JSON.stringify(key)}: ${JSON.stringify(item)}`
    return `  ${JSON.stringify(key)}: {\n${Object.entries(sorted(item)).map(([id, row]) => `    ${JSON.stringify(id)}: ${JSON.stringify(row)}`).join(',\n')}\n  }`
  }).join(',\n')
  writeFileSync(path.join(rootDir, VOCAB_REPORT_DATA_DIR, name), `{\n${body}\n}\n`)
}
write('words.json', { schema: 'vocab-report-words-v1', words: raw.words }, ['words'])
write('passages.json', { schema: 'vocab-report-passages-v1', passages }, ['passages'])
write('senses.json', { schema: 'vocab-report-senses-v1', sources: ['pep-junior-old', 'pep-senior-2019', 'dictionary'], unfamiliar, judged }, ['unfamiliar', 'judged'])
console.log(`词 ${Object.keys(raw.words).length}，篇 ${Object.keys(passages).length}，生义 ${Object.keys(unfamiliar).length}，判过不算 ${Object.values(judged).flat().length}`)
