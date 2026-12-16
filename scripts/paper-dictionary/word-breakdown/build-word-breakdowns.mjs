#!/usr/bin/env node
// 离线生成拆词表 server/paper-dictionary/otter-data/word-breakdowns.json（BUB-518 拆词卡，派生词）。
//
//   bash scripts/fetch-paper-dictionary.sh                      # 建 data/paper-dictionary/eqb-dictionary.sqlite
//   curl -LO https://raw.githubusercontent.com/hugomailhot/MorphoLex-en/master/MorphoLEX_en.xlsx
//   python3 -I scripts/paper-dictionary/word-breakdown/morpholex-tsv.py MorphoLEX_en.xlsx morpholex.tsv
//   node scripts/paper-dictionary/word-breakdown/build-word-breakdowns.mjs morpholex.tsv
//
// 收哪些词：底层词典 eqb-dictionary.sqlite 的单词词头里，獭獭词典没有词条（w:、x:、变体、词形、短语写法都不算）、
// strayWord 分类器判成派生（derivation）、且有常用义（priority core/common，不含「旧义」「古」「废」）的词。
// 生产上没有 eqb-dictionary.sqlite（git 忽略、只在云端建），所以释义在这里预制进表，运行时只读这张表。
// 拆解只给「拼得回来」（segment.mjs）且和 MorphoLex-en 人工拆分一致的词；其余只给释义和「由 X 派生」。
// 输出排序固定，version 取内容哈希：同样的输入重跑逐字节一致。
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { STRAY_CLASSIFIER_VERSION, createStrayClassifier, knownWordForms, phraseWordForms } from '../../../shared/paper-dictionary/strayWord.mjs'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { isStandardSearchForm } from '../../../server/paper-dictionary/store.mjs'
import { morpholexAgrees, nearestBase, segmentDerivation } from './segment.mjs'

export const WORD_BREAKDOWN_RULES = 'breakdown-1'
const rootDir = path.resolve(import.meta.dirname, '../../..')
const morpholexFile = process.argv[2]
if (!morpholexFile) throw new Error('usage: build-word-breakdowns.mjs morpholex.tsv')
const readJson = file => JSON.parse(readFileSync(path.join(rootDir, file), 'utf8'))
const sha256 = data => createHash('sha256').update(data).digest('hex')

const morpholexText = readFileSync(morpholexFile, 'utf8')
const morpholex = new Map(morpholexText.split('\n').filter(Boolean).map(line => line.split('\t')))
const dictionaryFile = path.join(rootDir, 'data/paper-dictionary/eqb-dictionary.sqlite')
const manifest = readJson('data/paper-dictionary/manifest.json')

const matchEntries = readMatchEntries(rootDir)
const known = knownWordForms(matchEntries, isStandardSearchForm)
const classify = createStrayClassifier({ known, lemmas: readJson('shared/paper-dictionary/data/ecdict-lemmas.json').lemmas })
const extra = readJson('server/paper-dictionary/otter-data/extra-entries.json')
// 查词本来就能查到的写法：词条的词头、变体、词形，短语写成一个词的形式，超纲词条。
const own = new Set([
  ...[...matchEntries.values()].flatMap(entry => [entry.headword, ...(entry.variants ?? []),
    ...(entry.forms ?? []).map(({ form }) => form)]).map(word => word.toLowerCase()),
  ...phraseWordForms(matchEntries, isStandardSearchForm).keys(),
  ...Object.values(extra.entries).map(entry => entry.headword.toLowerCase()),
])
const headwordOf = id => matchEntries.get(id)?.headword ?? null

const POS = { noun: 'n.', verb: 'v.', adj: 'adj.', adv: 'adv.', prep: 'prep.', pron: 'pron.', conj: 'conj.', num: 'num.' }
const OLD = /旧义|古旧|古义|古语|废弃|已废|过时/u
const db = new DatabaseSync(dictionaryFile, { readOnly: true })
const rows = db.prepare(`
  SELECT e.normalized_headword AS word, p.pos, p.pos_group_index AS g, s.meaning_index AS m, s.priority, s.short_gloss AS zh
  FROM entries e JOIN pos_groups p ON p.entry_id = e.entry_id
  JOIN senses s ON s.entry_id = e.entry_id AND s.pos_group_index = p.pos_group_index
  WHERE e.headword = e.normalized_headword AND s.priority IN ('core', 'common') AND s.short_gloss IS NOT NULL
  ORDER BY e.normalized_headword, p.pos_group_index, s.priority = 'common', s.meaning_index`).all()

// 每个词：按词性组，每组最多两条常用义；最多三条。
const glosses = new Map()
for (const row of rows) {
  if (!/^[a-z]+(?:-[a-z]+)?$/u.test(row.word) || row.word.length < 5 || OLD.test(row.zh) || !POS[row.pos]) continue
  if (own.has(row.word)) continue
  const list = glosses.get(row.word) ?? []
  const pos = POS[row.pos]
  if (list.length >= 3 || list.filter(item => item.pos === pos).length >= 2 || list.some(item => item.zh === row.zh)) continue
  list.push({ pos, zh: row.zh })
  glosses.set(row.word, list)
}

const INFLECTED = /(?:s|ed|ing)$/u
const INFLECTION_GLOSS = /第三人称|现在分词|过去分词|过去式|复数形式|的复数|单数/u
const uninflect = word => [word.replace(/ies$/u, 'y'), word.replace(/e?s$/u, ''), word.replace(/s$/u, ''), word.replace(/ed$/u, ''),
  word.replace(/d$/u, ''), word.replace(/ing$/u, ''), word.replace(/ing$/u, 'e')].find(form => form !== word && glosses.has(form)) ?? word
// 拼得回来、MorphoLex 也同意，但意思从部件推不出来的词（抽样发现一个加一个）。只出释义。
const NOT_TRANSPARENT = new Set(['diversion', 'medallion', 'undermining', 'undermine', 'intercourse'])
const words = {}
const tally = { candidates: glosses.size, derivation: 0, parts: 0, unsegmented: 0, notInMorpholex: 0, disagree: 0 }
for (const [word, senses] of [...glosses].sort(([a], [b]) => a.localeCompare(b))) {
  const result = classify(word)
  // 屈折形（rebuilds、re-cites）不单收：运行时先还原成原形再查表。
  // -ing、-ed 形有名词、形容词义的照收（misunderstanding 误解），只有动词义的不收。
  if (result.kind !== 'derivation' || !result.base) continue
  const inflected = INFLECTED.test(word) && uninflect(word) !== word
  if (inflected && (word.endsWith('s') || !senses.some(sense => sense.pos === 'n.' || sense.pos === 'adj.'))) continue
  if (senses.every(sense => INFLECTION_GLOSS.test(sense.zh))) continue
  const baseHeadword = headwordOf(result.base)
  if (!baseHeadword) continue
  tally.derivation++
  const first = NOT_TRANSPARENT.has(word) ? null : segmentDerivation(word, baseHeadword.toLowerCase())
  const segmented = first && nearestBase(word, first, form => {
    const id = known.get(form)
    const entry = id && matchEntries.get(id)
    return entry && [entry.headword, ...(entry.variants ?? [])].some(spelling => spelling.toLowerCase() === form) ? form : null
  })
  let parts = null
  let baseId = result.base
  if (!segmented) tally.unsegmented++
  else {
    // 带连字符的前缀 + 课标词本身（re-engineer、self-satisfaction）一眼就透明，MorphoLex 里没有也收。
    // in- 带连字符时多是介词「在……里」（in-flight、in-lamb），不是「不」，不走这条。
    const plainHyphen = segmented.prefixes.length === 1 && !segmented.suffixes.length && !/^i[nmlr]$/u.test(segmented.prefixes[0])
      && word === `${segmented.prefixes[0]}-${segmented.base}`
    const agrees = plainHyphen || morpholexAgrees({ word, ...segmented }, morpholex)
    if (agrees === null) tally.notInMorpholex++
    else if (!agrees) tally.disagree++
    else {
      tally.parts++
      baseId = known.get(segmented.base) ?? result.base
      parts = [
        ...segmented.prefixes.map(text => [text, 'prefix']),
        [segmented.base, 'base'],
        ...segmented.suffixes.map(text => [text, 'suffix']),
      ]
    }
  }
  // 拆不出可信拆法的只给释义，不说「由 X 派生」（petty 不是 pet 派生的）。
  words[word] = parts ? { base: baseId, parts, senses } : { senses }
}

const body = JSON.stringify(words)
const output = {
  version: `${WORD_BREAKDOWN_RULES}-${sha256(body).slice(0, 12)}`,
  note: '拆词卡（BUB-518）：獭獭词典没有词条的派生词。base 是课标词条；parts 只给拼得回来且和 MorphoLex-en 一致的拆法；'
    + 'senses 取自 eqb-dictionary.sqlite 的常用义（不含旧义）。由 scripts/paper-dictionary/word-breakdown/build-word-breakdowns.mjs 生成，别手改。',
  inputs: {
    dictionary: manifest.dictionary_version,
    dictionaryLicense: manifest.license,
    strayClassifier: STRAY_CLASSIFIER_VERSION,
    morpholexTsvSha256: sha256(morpholexText),
  },
  words,
}
writeFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/word-breakdowns.json'), `${JSON.stringify(output, null, 0)}\n`)
console.log(JSON.stringify({ ...tally, words: Object.keys(words).length, bytes: body.length }))
