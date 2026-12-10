// 周读词表口径：用词典的超纲分类器（shared/paper-dictionary/strayWord.mjs，课标 3100 词 + 构词法 +
// ECDICT 词形还原，和本卷词汇表、导题超纲检查同一个口径）：屈折、派生、合成都算课标内，只有 offList
// 是真超纲。专名不计。难度星也从这里算。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStrayClassifier, knownWordForms } from '../../shared/paper-dictionary/strayWord.mjs'
import { readMatchEntries } from '../../server/paper-dictionary/otterIndexer.mjs'
import { isStandardSearchForm } from '../../server/paper-dictionary/store.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const matchEntries = readMatchEntries(root)
const classify = createStrayClassifier({
  known: knownWordForms(matchEntries, isStandardSearchForm),
  lemmas: JSON.parse(readFileSync(path.join(root, 'shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')).lemmas,
})
const listedPhrases = new Set([...matchEntries.values()].filter((e) => e.kind === 'phrase' && (e.lists ?? []).length)
  .map((e) => e.headword.toLowerCase()))

// 词汇栏的课标外记号由分类器定，不手写：词组里有一个词超纲就标。
export function markOffList(issue) {
  for (const a of issue.articles) {
    for (const g of a.glossary) g.offList = g.word.toLowerCase().split(/\s+/u).some((w) => classify(w).kind === 'offList')
  }
}

export function articleCoverage(a) {
  const text = a.paragraphs.join(' ')
  const tokens = [...text.matchAll(/\p{L}[\p{L}’'-]*/gu)].map((m) => ({ w: m[0].replace(/[’'-]+$/u, ''), at: m.index }))
  const sentenceStart = (at) => at === 0 || /[.!?“"]\s*$/u.test(text.slice(Math.max(0, at - 3), at))
  // 专名：句中出现过大写的词；句首大写且后面紧跟大写词的（John Mustard）。序数后缀和单字母（17th、D.C.）不计。
  const proper = new Set(tokens.filter(({ w, at }, i) => /^\p{Lu}/u.test(w)
    && (!sentenceStart(at) || /^\p{Lu}/u.test(tokens[i + 1]?.w ?? ''))).map(({ w }) => w))
  const counted = tokens.filter(({ w, at }) => !proper.has(w) && w.length > 1 && !/\d$/u.test(text.slice(at - 1, at)))
  // 课标短语（according to）整体在表内。
  const results = counted.map(({ w }, i) => {
    const fold = w.toLowerCase().replace(/’/gu, "'")
    if (listedPhrases.has(`${fold} ${counted[i + 1]?.w.toLowerCase()}`)) return { w: fold, kind: 'phrase', lemma: fold }
    return { w: fold, ...classify(fold) }
  })
  const off = results.filter((r) => r.kind === 'offList')
  const glossed = new Set(a.glossary.flatMap((g) => g.word.toLowerCase().split(/\s+/u)))
  const isGlossed = (r) => glossed.has(r.w) || glossed.has(r.lemma)
  const offUnique = [...new Map(off.map((r) => [r.lemma || r.w, r])).values()]
  const coverage = Number(((results.length - off.length) / results.length * 100).toFixed(1))
  // 平均句长：按 . ! ? 切句，数词。
  const sentences = text.split(/(?<=[.!?][”"]?)\s+(?=[“"A-Z])/u).filter(Boolean)
  const avgSentence = Number((tokens.length / sentences.length).toFixed(1))
  return {
    tokens: results.length,
    coverage,
    avgSentence,
    stars: starsFor(coverage, avgSentence),
    kinds: results.reduce((acc, r) => ({ ...acc, [r.kind]: (acc[r.kind] || 0) + 1 }), {}),
    offListGlossed: offUnique.filter(isGlossed).map((r) => r.lemma || r.w),
    offListNotGlossed: offUnique.filter((r) => !isGlossed(r)).map((r) => r.lemma || r.w),
    glossaryMarkedOffButListed: a.glossary.filter((g) => g.offList && !g.word.includes(' ') && classify(g.word.toLowerCase()).kind !== 'offList').map((g) => g.word),
  }
}

// 难度星（三星制，本期内相对）：覆盖率 ≥ 98% 且平均句长 ≤ 18 词一星；覆盖率 < 96.5% 或平均句长 > 24 词三星；其余两星。
// 只是样张口径，正式刊期要用读者实测难度校准。
export function starsFor(coverage, avgSentence) {
  if (coverage >= 98 && avgSentence <= 18) return 1
  if (coverage < 96.5 || avgSentence > 24) return 3
  return 2
}
