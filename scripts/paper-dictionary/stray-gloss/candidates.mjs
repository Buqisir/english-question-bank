// 游离词原文义侧表（BUB-518）：挑「查词给不出整词义」的词的同一套过滤，存量出包（scan-candidates.mjs）和
// 每日增量（daily.mjs）共用。
//
// 「查得到」与生产同口径：otter.search(词, null)（生产没有 eqb sqlite）或 extra-entries 有这个词或它的原形。
// 不进包的（规划线程 12-16 定）：人名/网址/只以大写出现的词；拆词表 rootOf（课标词根）和屈折形；数量词组合（规则现算）；
// 分词形容词和动名词（原形词条在，归分词形容词义那条线）；已在侧表里的词；调用方给的 exclude（账本里处理过的词）。
// 复数并回单数；按 真题卷数×3 + 总卷数 排。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { splitSentences } from '../../../shared/paper-selection/segmentation.mjs'
import { measureCompound, numberCompound } from '../../../shared/paper-dictionary/numberCompound.mjs'
import { createStrayClassifier, knownWordForms } from '../../../shared/paper-dictionary/strayWord.mjs'
import { openOtterDictionary } from '../../../server/paper-dictionary/otter.mjs'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { isStandardSearchForm } from '../../../server/paper-dictionary/store.mjs'
import { createWordBreakdowns } from '../../../server/paper-dictionary/wordBreakdown.mjs'

export const rootDir = path.resolve(import.meta.dirname, '../../..')
export const STRAY_FILE = 'server/paper-dictionary/otter-data/stray-glosses.json'
const readJson = file => JSON.parse(readFileSync(path.join(rootDir, file), 'utf8'))

const DASH_JOIN = /-(?:a|an|the|but|and|or|yet|i|he|she|we|they|you)$|^(?:but|and|or|yet)-/u
const WORD = /[A-Za-z0-9À-ÿ]+(?:[-‐‑][A-Za-z0-9À-ÿ]+)*/gu

// 原句 → 词。sentences：可迭代的 { paperId, groupId, real, sentence }。同一个词最多留 maxExamples 句，每卷一句。
export function collectWords(sentences, { maxExamples = 3 } = {}) {
  const words = new Map()
  const lowerSeen = new Set()
  for (const { paperId, groupId, real, sentence } of sentences) {
    for (const match of sentence.matchAll(WORD)) {
      const surface = match[0]
      const word = surface.toLowerCase().replace(/[‐‑]/gu, '-')
      // 撇号前后连着的是一个词的一截（po‘ouli 的 ouli、can't 的 can），不单拿出来。
      if (word.length < 3 || /['’‘]/u.test(sentence[match.index + surface.length] ?? '') || /['’‘]/u.test(sentence[match.index - 1] ?? '')) continue
      if (/^(?:www|com|org|net|edu|gov|http|https)$/u.test(word) || /^\d+$/u.test(word)) continue
      if (/^[A-Z]/u.test(surface) && match.index > 0) continue
      if (/^[a-z]/u.test(surface)) lowerSeen.add(word)
      const row = words.get(word) ?? words.set(word, { count: 0, papers: new Set(), realPapers: new Set(), examples: [] }).get(word)
      row.count++
      row.papers.add(paperId)
      if (real) row.realPapers.add(paperId)
      if (row.examples.length < maxExamples && !row.examples.some(example => example.paperId === paperId || example.sentence === sentence)) {
        row.examples.push({ paperId, groupId, sentence })
      }
    }
  }
  words.lowerSeen = lowerSeen
  return words
}

// 导出的题组数组（每组 { id, paperId, sourceType, materialText }）→ collectWords 要的原句。
export function* exportSentences(groups, { papers = null } = {}) {
  for (const group of groups) {
    if (!group.materialText || (papers && !papers.has(group.paperId))) continue
    for (const piece of splitSentences(group.materialText)) {
      const sentence = (typeof piece === 'string' ? piece : piece.text).trim()
      if (sentence) yield { paperId: group.paperId, groupId: group.id, real: group.sourceType === '真题', sentence }
    }
  }
}

export function createCandidateFilter() {
  const otter = openOtterDictionary(rootDir)
  const breakdowns = createWordBreakdowns({ entryById: id => otter.entryById(id), find: form => otter.find(form) })
  const lemmas = readJson('shared/paper-dictionary/data/ecdict-lemmas.json').lemmas
  const extra = new Set(Object.keys(readJson('server/paper-dictionary/otter-data/extra-entries.json').entries))
  const stray = readJson(STRAY_FILE).words
  const inStray = new Set(Object.entries(stray).flatMap(([lemma, row]) => [lemma, ...(row.forms ?? [])]))
  const classify = createStrayClassifier({ known: knownWordForms(readMatchEntries(rootDir), isStandardSearchForm), lemmas })
  const found = word => otter.search(word, null) || extra.has(`x:${word}`) || (Object.hasOwn(lemmas, word) && extra.has(`x:${lemmas[word]}`))
  const stems = word => { const match = word.match(/^(.+?)(?:ing|ed)$/u); if (!match) return []
    const stem = match[1]; return [stem, `${stem}e`, stem.replace(/i$/u, 'y'), stem.replace(/(.)\1$/u, '$1')].filter(form => form.length >= 3) }
  // 复数、比较级、-ly 的原形候选（规划 12-16：原形是正式词条就走词条，不出侧表释义）。
  // 返回 { bases, lemma }：bases 里任何一个查得到就跳过；都查不到时，lemma（有把握的原形）用来并组。
  const baseForms = word => {
    if (word.includes('-')) return { bases: [], lemma: null }
    const bases = []
    let lemma = Object.hasOwn(lemmas, word) && lemmas[word] !== word ? lemmas[word] : null
    if (lemma) bases.push(lemma)
    let match
    if ((match = word.match(/^(.{3,})i(?:er|est)$/u))) { bases.push(`${match[1]}y`); lemma ??= `${match[1]}y` }
    if ((match = word.match(/^(.{3,})ily$/u))) bases.push(`${match[1]}y`)
    else if ((match = word.match(/^(.{3,})ly$/u))) bases.push(match[1], `${match[1]}le`)
    if (/s$/u.test(word) && !/(?:ss|us|is|ous|ics)$/u.test(word)) {
      const singular = /ies$/u.test(word) ? `${word.slice(0, -3)}y` : /(?:s|x|ch|sh)es$/u.test(word) ? word.slice(0, -2) : word.slice(0, -1)
      if (singular.length >= 3) { bases.push(singular); lemma ??= singular }
    }
    return { bases, lemma }
  }

  // words = collectWords(...)；exclude = 不再出的词（账本里处理过的、人工清单）。返回 { ranked, tally }。
  async function rank(words, { exclude = new Set() } = {}) {
    const tally = { none: 0, guessed: 0, glossOnly: 0, skipped: {} }
    const skip = (reason, word) => { (tally.skipped[reason] ??= []).push(word) }
    const pool = []
    for (const [word, row] of words) {
      if (!words.lowerSeen.has(word) || found(word) || inStray.has(word)) continue
      const card = await breakdowns.lookup(word)
      if (card?.kind === 'rootOf') { skip('rootOf', word); continue }
      if (card && !card.guessed) { if (!card.parts) tally.glossOnly++; continue }
      tally[card ? 'guessed' : 'none']++
      const kind = classify(word)?.kind
      if (kind === 'rootOfListed' || kind === 'inflection') { skip(kind, word); continue }
      if (numberCompound(word) || measureCompound(word) || /\d/u.test(word) || /^year-olds?$/u.test(word)) { skip('number', word); continue }
      if (!word.includes('-') && stems(word).some(found)) { skip('participle', word); continue }
      // 破折号写成连字符、两个词粘在一起（thing-a、careful-but），不是合成词。
      if (DASH_JOIN.test(word)) { skip('dash', word); continue }
      const { bases, lemma } = baseForms(word)
      if (bases.some(found)) { skip('inflection', word); continue }
      pool.push({ word, lemma, count: row.count, papers: row.papers.size, realPapers: row.realPapers.size, examples: row.examples,
        parts: card?.parts?.map(part => part.text) ?? null })
    }
    const spellings = new Set(pool.map(row => row.word))
    const lemmaOf = word => {
      const last = word.split('-').at(-1)
      const head = word.slice(0, word.length - last.length)
      const lemma = lemmas[last] ?? last
      if ((last.endsWith('s') && [last.slice(0, -1), last.slice(0, -2), `${last.slice(0, -3)}y`].includes(lemma))
        || (/men$/u.test(last) && lemma === `${last.slice(0, -3)}man`) || /children$/u.test(last)) return head + lemma
      // 连字符词末段的规则复数（hand-holds → hand-hold）：ECDICT 原形表不收规则变化，末段单数查得到就并。
      if (head && /[^s]s$/u.test(last) && found(last.slice(0, -1))) return head + last.slice(0, -1)
      // 前缀 co-/re- + 动词变形（co-founded → co-found、re-elected → re-elect）；well-dressed、pre-seeded、over-touristed 这类形容词不动。
      if (/^(?:co|re)-$/u.test(head)) {
        const stem = stems(last).find(found)
        if (stem) return head + stem
      }
      return word.endsWith('s') && spellings.has(word.slice(0, -1)) ? word.slice(0, -1) : word
    }
    const groups = new Map()
    for (const row of pool) {
      const lemma = row.lemma ?? lemmaOf(row.word)
      const group = groups.get(lemma) ?? groups.set(lemma, { lemma, forms: [], count: 0, papers: 0, realPapers: 0, examples: [], parts: row.parts }).get(lemma)
      group.forms.push(row.word)
      group.count += row.count
      group.papers = Math.max(group.papers, row.papers)
      group.realPapers = Math.max(group.realPapers, row.realPapers)
      for (const example of row.examples) if (group.examples.length < 3) group.examples.push(example)
    }
    for (const [lemma, group] of groups) {
      if (!lemma.includes('-') && stems(lemma).some(found)) { skip('participle', group.forms.join('/')); groups.delete(lemma); continue }
      if (exclude.has(lemma) || group.forms.some(form => exclude.has(form))) { skip('ledger', lemma); groups.delete(lemma) }
    }
    const ranked = [...groups.values()].sort((a, b) => (b.realPapers * 3 + b.papers) - (a.realPapers * 3 + a.papers) || b.count - a.count)
    return { ranked, tally }
  }
  return { rank }
}

export const tallySummary = tally => ({ ...tally, skipped: Object.fromEntries(Object.entries(tally.skipped).map(([key, list]) => [key, list.length])) })
