#!/usr/bin/env node
// 单元包预制：每个教材单元一份只读 JSON（unit-pack-v1）。预制时跑，运行时只读文件，不调模型。
// 用法：
//   node scripts/unit-pack/build.mjs --index <otter.sqlite> --out <目录> [--units b1-welcome,b1-u1,…|--book b1|--all]
//     [--audience public|staff] [--sentence-source gaokao|gaokao-then-mock] [--adapted <改编通过表.jsonl>] [--adapt-tasks <输出改编任务.jsonl>]
//     [--topic-catalog <话题目录.json>] [--translations <句级译文.json，extract-translations.mjs 产出>] [--fragments <人审片段表.jsonl>]
// 出现索引只读打开；生产上跑要另行授权（读生产库属生产只读操作）。
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { openOtterIndex } from '../../server/paper-dictionary/otterIndex.mjs'
import { PACK_SCHEMA, RULE_VERSION, analyzeSentence, collectOccurrences, coveringPhrase, normalizePunctuation, frequencyOf, knownAt, loadData, noteFor,
  normalizeSentence, rejectReason, tidySentence, isMockTitle, cleanTitle, glossDecision, rankTopicPicks, zhKeywordOk } from './lib.mjs'
import { createTranslationLookup } from './translations.mjs'

const { values } = parseArgs({ options: {
  index: { type: 'string' }, out: { type: 'string' }, units: { type: 'string' }, book: { type: 'string' }, all: { type: 'boolean' },
  audience: { type: 'string', default: 'public' }, 'sentence-source': { type: 'string', default: 'gaokao-then-mock' }, adapted: { type: 'string' },
  'adapt-tasks': { type: 'string' }, 'topic-catalog': { type: 'string' }, glosses: { type: 'string' }, 'gloss-tasks': { type: 'string' }, translations: { type: 'string' }, fragments: { type: 'string' },
} })
if (!values.index || !values.out) throw new Error('需要 --index 和 --out')

const data = loadData()
const index = openOtterIndex({ filePath: path.resolve(values.index), readOnly: true })
if (!index.ready) throw new Error(`出现索引没就绪：${values.index}`)
const indexStatus = index.status()
// 句子来源层级（Fable 12-10）：gaokao = 只用高考真题（默认）；gaokao-then-mock = 真题可用句不足 2 句时用模拟卷补，来源 tier 标 mock。
const sentenceSource = values['sentence-source'] ?? 'gaokao-then-mock'
if (!['gaokao', 'gaokao-then-mock'].includes(sentenceSource)) throw new Error(`--sentence-source 只能是 gaokao 或 gaokao-then-mock：${sentenceSource}`)
const tiers = sentenceSource === 'gaokao-then-mock' ? ['gaokao', 'mock'] : ['gaokao']
const isMockOcc = o => o.tier === 'mock' || isMockTitle(o.title)
const audience = values.audience === 'staff' ? 'staff' : 'public'
const latestYear = index.db.prepare("SELECT year, title FROM paper_index WHERE status = 'indexed' AND tier = 'gaokao'").all()
  .filter(p => !isMockTitle(p.title)).reduce((max, p) => Math.max(max, p.year ?? 0), 0) || null
const readJsonl = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const adapted = values.adapted ? readJsonl(values.adapted) : []
// 人审确认过的不成句片段（fragments-reviewed.jsonl，drop: true 的不用；候选由 lib.fragmentReason 找）。
const fragmentDrops = new Set((values.fragments ? readJsonl(values.fragments) : []).filter(r => r.drop).map(r => normalizePunctuation(r.text).text))
// 模型在预制时给的语境释义（义项选择或短释义），键 = 句子 sid:起点:词形。
const glosses = new Map((values.glosses ? readJsonl(values.glosses) : []).map(g => [g.key, g]))
const glossTasks = []
const translationData = values.translations ? JSON.parse(readFileSync(values.translations, 'utf8')) : null
const zhFor = translationData ? createTranslationLookup(translationData.papers) : () => null
const zhMethods = {}
const topicCatalog = values['topic-catalog'] ? JSON.parse(readFileSync(values['topic-catalog'], 'utf8')) : null
const paperMeta = new Map(index.db.prepare('SELECT paper_id, status, tier, year, title, short_title, visibility FROM paper_index').all().map(p => [p.paper_id, p]))

let units = data.textbook.units
if (values.units) { const keys = new Set(values.units.split(',')); units = units.filter(u => keys.has(u.unitKey)) }
else if (values.book) units = units.filter(u => u.bookKey === values.book)
else if (!values.all) throw new Error('需要 --units、--book 或 --all')

const sid = text => createHash('sha256').update(normalizeSentence(text)).digest('hex').slice(0, 16)
const cpLen = text => Array.from(text).length

// 目标词在句中的位置（code point）。索引给的偏移以原句为准；对不上时按词形找。
function locateTarget(text, occ) {
  const chars = Array.from(text)
  if (chars.slice(occ.start, occ.end).join('') === occ.surface) return { start: occ.start, end: occ.end }
  const at = text.indexOf(occ.surface)
  if (at < 0) return null
  const start = cpLen(text.slice(0, at))
  return { start, end: start + cpLen(occ.surface) }
}

function sourceOf(occ) {
  return { paperId: occ.paperId, versionName: occ.versionName, title: cleanTitle(occ), shortTitle: cleanTitle(occ), year: occ.year,
    tier: isMockOcc(occ) ? 'mock' : occ.tier, visibility: occ.visibility, groupId: occ.groupId, groupType: occ.groupType, paragraphId: occ.paragraphId,
    sentence: occ.sentence, blockHash: occ.blockHash }
}

// 索引里这一句已判的义项（start_cp → senseId），加注取这句里的义项用。
const senseRows = index.db.prepare(`SELECT start_cp AS start, surface, entry_id AS entryId, sense_id AS senseId FROM occurrence
  WHERE paper_id = ? AND block_key = ? AND sentence = ? AND sense_id IS NOT NULL AND ambiguous = 0`)
function sentenceRecord(occ, analysis, target, level) {
  const judged = senseRows.all(occ.paperId, occ.blockKey, occ.sentence)
  const senseOf = token => judged.find(r => r.start === token.start && r.surface === token.surface)
    ?? judged.find(r => r.surface === token.surface && token.entryIds?.includes(r.entryId))
  const notes = level === 'B' ? analysis.beyond.map(token => {
    const row = senseOf(token)
    return { surface: token.surface, start: token.start, end: token.end,
      ...noteFor(data, row ? { ...token, entryIds: [row.entryId] } : token, row?.senseId ?? null) }
  }) : []
  return {
    sid: sid(occ.text), text: occ.text, level, words: analysis.words, target: { surface: occ.surface, ...target },
    senseId: occ.senseId ?? null,
    notes,
    hints: analysis.tokens.filter(t => t.status === 'inferable').map(t => ({ surface: t.surface, start: t.start, end: t.end, base: t.base, affix: t.affix })),
    glossedInSource: analysis.tokens.filter(t => t.status === 'glossed').map(t => t.surface),
    source: sourceOf(occ),
  }
}

// 同一级里的排序：常考义项在前、近五年在前、独立可读在前、句子短的在前（规格「同一级里的排序」）。
function rankKey(record, freq) {
  const sense = !freq?.topSenseId || !record.senseId ? 0.5 : record.senseId === freq.topSenseId ? 0 : 1
  const recent = record.source.year && latestYear && record.source.year >= latestYear - 4 ? 0 : 1
  const pronoun = /^["“‘']?(?:He|She|They|It|This|That|These|Those|His|Her|Their|Its)\b/u.test(record.text) ? 1 : 0
  return [{ A: 0, B: 1, C: 2 }[record.level], sense, recent, pronoun, record.words]
}
const compareKeys = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0 }

// 同一套卷的句子不连着出。
function interleave(records) {
  const out = []
  const rest = [...records]
  while (rest.length) {
    const i = rest.findIndex(r => r.source.paperId !== out.at(-1)?.source.paperId)
    out.push(...rest.splice(i < 0 ? 0 : i, 1))
  }
  return out
}

const FORM_OK = tags => tags.includes('participle') || tags.includes('past')
function formExercise(entry, record) {
  const fold = record.target.surface.toLowerCase()
  if (!entry || entry.kind === 'phrase' || fold === entry.headword.toLowerCase()) return null
  const form = (entry.forms ?? []).find(f => String(f.form).toLowerCase() === fold)
  if (!form) return null
  const tags = form.tags ?? []
  const sensePos = entry.senses?.find(s => s.senseId === record.senseId)?.pos ?? ''
  const thirdPersonVerb = tags.includes('third-person') && tags.includes('singular') && /^v/u.test(sensePos)
  if (!FORM_OK(tags) && !thirdPersonVerb) return null
  if (tags.includes('plural') && !tags.includes('participle') && !tags.includes('past') && !thirdPersonVerb) return null
  return { sid: record.sid, answer: record.target.surface, base: entry.headword, formTags: tags }
}

function blankExercise(entry, record) {
  if (entry?.kind === 'phrase' || /\s/u.test(record.target.surface)) {
    // 短语挖掉整个短语，给每个词的首字母（Fable 验收 12-10）；分开的短语（take … up）先不出。
    const words = record.target.surface.split(/\s+/u)
    if (words.length < 2 || !record.text.includes(record.target.surface)) return null
    if (record.text.split(record.target.surface).length !== 2) return null
    return { sid: record.sid, answer: record.target.surface, firstLetters: words.map(w => Array.from(w)[0]), phrase: true }
  }
  const re = new RegExp(`(?<![\\p{L}])${record.target.surface.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}])`, 'giu')
  if ((record.text.match(re) ?? []).length !== 1) return null
  return { sid: record.sid, answer: record.target.surface, firstLetter: Array.from(record.target.surface)[0] }
}

const adaptTasks = []
const summary = []
mkdirSync(values.out, { recursive: true })

for (const unit of units) {
  const known = knownAt(data, unit.order)
  // 同一词条的多个教材项（词 + 挂在它下面的短语）合成一个目标。
  const targets = new Map()
  for (const item of unit.items) {
    if (item.properNoun) continue
    const key = item.entryId ?? `t:${item.headword.toLowerCase()}`
    if (!targets.has(key)) targets.set(key, { key, entryId: item.entryId ?? null, headword: item.headword, isPhrase: item.isPhrase,
      bold: item.bold, textbookGloss: item.glossZh ?? null, items: [] })
    const target = targets.get(key)
    target.items.push({ seq: item.seq, headword: item.headword, isPhrase: item.isPhrase, bold: item.bold, glossZh: item.glossZh ?? null, match: item.match })
    if (item.bold) target.bold = true
  }
  const words = []
  const listening = []
  const tally = { A: 0, B: 0, C: 0, rejected: {} }
  const where = o => `${o.paperId}|${o.blockKey}|${o.sentence}`
  const occurrencesOf = new Map()
  for (const target of targets.values()) {
    const entry = target.entryId ? data.entries.get(target.entryId) : null
    occurrencesOf.set(target.key, collectOccurrences(index, data, { ...target, headword: entry?.headword ?? target.headword }, { audience, tiers })
      .filter(o => tiers.includes('mock') || !isMockOcc(o)))
  }
  // 一句话命中本单元的短语词条时只归短语，不再归主词（Fable 验收 12-10）。
  const phraseSpans = new Map()
  for (const target of targets.values()) {
    if (data.entries.get(target.entryId)?.kind !== 'phrase') continue
    for (const o of occurrencesOf.get(target.key)) {
      if (!phraseSpans.has(where(o))) phraseSpans.set(where(o), [])
      phraseSpans.get(where(o)).push([o.start, o.end])
    }
  }
  for (const target of targets.values()) {
    const entry = target.entryId ? data.entries.get(target.entryId) : null
    const freq = target.entryId ? frequencyOf(data, target.entryId) : null
    const isPhraseEntry = entry?.kind === 'phrase'
    const occurrences = occurrencesOf.get(target.key)
      .filter(o => isPhraseEntry || !(phraseSpans.get(where(o)) ?? []).some(([a, b]) => o.start < b && a < o.end))
    const byText = new Map()
    const counts = { A: 0, B: 0, C: 0, rejected: 0 }
    for (let occ of occurrences) {
      if (occ.blockKind === 'transcript') {
        if (!isMockOcc(occ)) listening.push({ entryId: target.entryId, headword: target.headword, text: occ.text, surface: occ.surface,
          zh: zhFor(occ, occ.text)?.zh ?? null,
          link: { paper: occ.paperId, seg: occ.paragraphId, sent: occ.sourceSentenceId }, year: occ.year, shortTitle: cleanTitle(occ) })
        continue
      }
      const located = occ.text ? locateTarget(occ.text, occ) : null
      const tidy = located ? tidySentence(occ.text, located) : null
      if (!tidy) { counts.rejected++; tally.rejected.unlocated = (tally.rejected.unlocated ?? 0) + 1; continue }
      const zhPair = occ.text.trim() === tidy.text ? zhFor(occ, occ.text) : null
      occ = { ...occ, text: tidy.text }
      const at = tidy.at
      const analysisWords = (occ.text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length
      const reason = rejectReason(occ.text, analysisWords)
      if (reason) { counts.rejected++; tally.rejected[reason] = (tally.rejected[reason] ?? 0) + 1; continue }
      // 目标词落在词典固定短语里（in advance 里的 advance）只归短语（12-10 Fable）；人审确认过的不成句片段不用。
      const skipWhy = !isPhraseEntry && coveringPhrase(occ.text, at, data, target.entryId) ? 'in-phrase'
        : fragmentDrops.has(normalizePunctuation(occ.text).text) ? 'fragment' : null
      if (skipWhy) { counts.rejected++; tally.rejected[skipWhy] = (tally.rejected[skipWhy] ?? 0) + 1; continue }
      const key = normalizeSentence(occ.text)
      if (byText.has(key)) { byText.get(key).alsoIn++; continue }
      const analysis = analyzeSentence(occ.text, data, known, { target: at })
      const record = { ...sentenceRecord(occ, analysis, at, analysis.level), alsoIn: 0, beyond: analysis.beyond.map(b => b.lemma),
        beyondTokens: analysis.beyond.map(({ surface, start, end }) => ({ surface, start, end })),
        // 整理过的句子（去了列表符号、拆了粘连句）和原句不一样时，整句译文对不上，上面已置空。
        zhPair }
      byText.set(key, record)
      if (record.source.tier === 'mock') { counts.mock = (counts.mock ?? 0) + 1; continue }
      counts[analysis.level]++
      tally[analysis.level]++
    }
    const pool = interleave([...byText.values()].sort((a, b) => compareKeys(rankKey(a, freq), rankKey(b, freq))))
    // 改编和统计只用真题句；模拟卷句只在真题可用句不足 2 句时补进语境（gaokao-then-mock）。
    const realPool = pool.filter(r => r.source.tier !== 'mock')
    const realUsable = realPool.filter(r => r.level !== 'C')
    const mockUsable = pool.filter(r => r.source.tier === 'mock' && r.level !== 'C')
    const usable = realUsable.length >= 2 ? realUsable : [...realUsable, ...mockUsable]
    // 语境句 1–3 句：常考义项（占比 ≥ 20%）各至少一句，再按排序补满。
    const contexts = []
    const commonSenses = (freq?.senses ?? []).filter(s => (s.share ?? 0) >= 0.2).sort((a, b) => b.gaokao - a.gaokao).slice(0, 3)
    for (const sense of commonSenses) {
      const pick = usable.find(r => r.senseId === sense.senseId && !contexts.includes(r))
      if (pick) contexts.push(pick)
    }
    for (const r of usable) { if (contexts.length >= 3) break; if (!contexts.includes(r)) contexts.push(r) }
    contexts.sort((a, b) => compareKeys(rankKey(a, freq), rankKey(b, freq)))
    const ordered = [...contexts, ...usable.filter(r => !contexts.includes(r))]
    // 每道题自带句子原文、目标词位置、加注、出处（一键出纸 12-10 报：挖空/变形题的 sid 常不在本词 contexts 里，拿不到原句）。
    const withSentence = (ex, r) => ex && { ...ex, ...sentenceFields(r) }
    // 先选题再挂句子字段：挂字段会登记加注待办，没选上的句子不该进待办（12-10 第三次生产运行多出 5,883 条）。
    const pickEx = (make, n) => ordered.map(r => [make(entry, r), r]).filter(([ex]) => ex).slice(0, n).map(([ex, r]) => withSentence(ex, r))
    const blank = pickEx(blankExercise, 3)
    const form = pickEx(formExercise, 2)
    // 给中文写英文：有句级译文的可用句（A/B），给中文和挖了目标词的英文句，写出目标词（首字母提示同挖空题）。
    const zh = ordered.filter(r => r.zhPair && r.source.tier !== 'mock' && (r.zhPair.method !== 'paragraph-split' || zhKeywordOk(entry, r.zhPair.zh)))
      .map(r => [blankExercise(entry, r), r]).filter(([b]) => b).slice(0, 2)
      .map(([b, r]) => ({ ...b, ...sentenceFields(r), zh: r.zhPair.zh, zhMethod: r.zhPair.method }))
    for (const z of zh) zhMethods[z.zhMethod] = (zhMethods[z.zhMethod] ?? 0) + 1
    const mine = adapted.filter(a => a.unitKey === unit.unitKey && a.targetKey === target.key && a.passed && realPool.some(r => r.sid === a.originalSid))
    // 改编：一句可用句都没有的词；或可用句少于 2 句、真题出现 10 次以上的高频词（Fable 验收 12-10）。
    const wantsAdapt = !usable.length || (usable.length < 2 && (freq?.gaokao ?? 0) >= 10)
    const cPool = realPool.filter(r => r.level === 'C')
    let adaptation = { status: !wantsAdapt ? 'not-needed' : mine.length ? 'passed' : cPool.length ? 'pending' : usable.length ? 'not-needed' : 'no-candidate' }
    if (wantsAdapt && mine.length) {
      adaptation = { status: 'passed', count: mine.length }
      for (const a of mine.slice(0, 3 - contexts.length)) contexts.push({ sid: sid(a.adapted), text: a.adapted, level: 'adapted', label: '改编',
        words: a.words, target: a.adaptedTarget, senseId: a.senseId ?? null, notes: [], hints: a.hints ?? [], glossedInSource: [],
        original: { text: a.original, sid: a.originalSid }, source: { ...a.source, title: cleanTitle(a.source), shortTitle: cleanTitle(a.source) }, checks: a.checks, models: a.models })
      // 改编句也出挖空题（Owner 12-10 13:11 PT：改编句进打印件并印「改编」），题目带 label 和 original。
      for (const c of contexts.filter(c => c.level === 'adapted')) { const b = blankExercise(entry, c); if (b) blank.push({ ...b, ...sentenceFields(c) }) }
    } else if (wantsAdapt && cPool.length) {
      // 取超进度词最少的两句 C 句交模型改编（预制时）。
      const candidates = [...cPool].sort((a, b) => a.beyond.length - b.beyond.length || a.words - b.words).slice(0, 2)
      for (const c of candidates) {
        adaptTasks.push({ taskId: `${unit.unitKey}:${target.key}:${c.sid}`, unitKey: unit.unitKey, unitOrder: unit.order,
          targetKey: target.key, entryId: target.entryId, headword: target.headword, senseId: c.senseId,
          sentence: c.text, originalSid: c.sid, target: c.target, beyond: c.beyond, beyondTokens: c.beyondTokens, source: c.source })
      }
    }
    const untested = !occurrences.length && !(freq?.gaokao)
    words.push({
      key: target.key, entryId: target.entryId, headword: entry?.headword ?? target.headword, isPhrase: target.isPhrase, bold: target.bold,
      textbookGloss: target.textbookGloss, textbookItems: target.items,
      freq: freq ? { gaokao: freq.gaokao, mock: freq.mock, polysemous: freq.polysemous, topSenseId: freq.topSenseId,
        senses: freq.senses.filter(s => s.gaokao || s.mock).map(({ senseId, pos, glossZh, gaokao, share }) => ({ senseId, pos, glossZh, gaokao, share })) } : null,
      corpus: { sentences: occurrences.length, papers: new Set(occurrences.map(o => o.paperId)).size,
        recent5: occurrences.filter(o => o.year && latestYear && o.year >= latestYear - 4).length, ...counts },
      untested,
      contexts: contexts.map(({ beyond, beyondTokens, alsoIn, zhPair, ...r }) => ({ ...r, notes: r.notes.map(n => applyGloss(r, n)).filter(Boolean), alsoIn: alsoIn ?? 0 })),
      exercises: { blank, form, zh },
      adaptation,
    })
  }
  // 高考价值排序：词条的真题出现次数（全库统计，词条已有），再按本语料出现句数。
  words.sort((a, b) => (b.freq?.gaokao ?? 0) - (a.freq?.gaokao ?? 0) || b.corpus.sentences - a.corpus.sentences || a.headword.localeCompare(b.headword))
  const grammar = data.grammar.units.find(g => g.unitKey === unit.unitKey)
  const topic = data.topics.units.find(t => t.unitKey === unit.unitKey)
  const pack = {
    schema: PACK_SCHEMA, ruleVersion: RULE_VERSION, edition: data.textbook.edition,
    // 整包可见范围：按 staff 建的包只给 staff 看，不把软发布卷的句子露给普通会员；卷子硬发布后按 public 重建。
    visibility: audience,
    unit: { unitKey: unit.unitKey, bookKey: unit.bookKey, book: unit.book, unit: unit.unit, order: unit.order, title: unit.title, structure: unit.structure },
    built: { at: new Date().toISOString(), audience, tiers, sentenceSource, index: { matcherVersion: indexStatus.matcherVersion, generation: indexStatus.generation,
      papers: indexStatus.papers, asOf: indexStatus.asOf }, latestGaokaoYear: latestYear,
      mappings: { topics: data.topics.status, grammar: data.grammar.status } },
    known: { entries: known.entries.size, forms: known.forms.size },
    summary: {
      words: words.length,
      withA: words.filter(w => w.corpus.A).length,
      bestB: words.filter(w => !w.corpus.A && w.corpus.B).length,
      needAdapt: words.filter(w => ['pending', 'passed'].includes(w.adaptation.status)).length,
      adapted: words.filter(w => w.adaptation.status === 'passed').length,
      noUsableSentence: words.filter(w => !w.contexts.length).length,
      untested: words.filter(w => w.untested).length,
      sentences: { A: tally.A, B: tally.B, C: tally.C, rejected: tally.rejected },
      exercises: { blank: words.reduce((n, w) => n + w.exercises.blank.length, 0), form: words.reduce((n, w) => n + w.exercises.form.length, 0), zh: words.reduce((n, w) => n + w.exercises.zh.length, 0) },
      listening: listeningItems(listening).length,
    },
    words,
    listening: { status: listening.length ? 'ok' : 'no-transcripts-in-index', items: listeningItems(listening) },
    zh: translationData ? { status: 'ok', note: '题在 words[].exercises.zh；zhMethod = listening / annotation / long-sentence / paragraph-split（可信度从高到低）' }
      : { status: 'needs-translation-data', note: '「给中文写英文」要真题全文译文，预制环境里没有；有数据后在这里补' },
    grammar: grammar ? { coverage: grammar.coverage, displayAs: grammar.displayAs ?? null, targets: grammar.targets, why: grammar.why,
      api: grammar.coverage === 'none' ? null : '/api/grammar-single-blank/items',
      message: grammar.coverage === 'none' ? '本单元语法在高考语法填空里不单独设空' : null } : null,
    topics: topic ? { labels: topic.labels, why: topic.why, picks: pickTopicPassages(topic.labels, known) } : null,
  }
  const file = path.join(values.out, `${unit.unitKey}.json`)
  writeFileSync(file, JSON.stringify(pack, null, 1) + '\n')
  summary.push({ unitKey: unit.unitKey, title: unit.title, ...pack.summary })
}

// 听力里怎么读：同一个词最多 3 句，新年份在前；同一句只留一次。
function listeningItems(items) {
  const seen = new Set()
  const perWord = new Map()
  return [...items].sort((a, b) => (b.year ?? 0) - (a.year ?? 0)).filter(item => {
    const key = `${item.link.paper}|${item.link.seg}|${item.link.sent}|${item.entryId ?? item.headword}`
    if (seen.has(key)) return false
    seen.add(key)
    const n = perWord.get(item.entryId ?? item.headword) ?? 0
    if (n >= 3) return false
    perWord.set(item.entryId ?? item.headword, n + 1)
    return true
  })
}

// 单元话题配套真题：按话题标签从话题目录取阅读、完形/七选五、听力各最多 3 篇，排序和主推/备选见 lib.rankTopicPicks。
function pickTopicPassages(labels, known) {
  if (!topicCatalog) return { status: 'needs-topic-catalog', note: '话题标签在生产题库（question_group_topic_labels），预制环境没有；用 topic-catalog.sql 只读导出后传 --topic-catalog' }
  const wanted = new Set(labels)
  const kinds = { reading: ['reading'], clozeOrSeven: ['cloze', 'sevenChoices'], listening: ['listening'] }
  const out = { status: 'ok' }
  for (const [kind, types] of Object.entries(kinds)) {
    const rows = topicCatalog.groups.filter(g => types.includes(g.groupType) && g.labels.some(l => wanted.has(l)))
      .map(g => ({ ...g, paper: paperMeta.get(g.paperId) }))
      .filter(g => g.paper && g.paper.status === 'indexed' && tiers.includes(g.paper.tier) && (audience === 'staff' || g.paper.visibility === 'public')
        && (tiers.includes('mock') || !isMockTitle(g.paper.title)))
      .map(g => ({ ...g, tier: isMockTitle(g.paper.title) ? 'mock' : g.paper.tier, year: g.paper.year ?? g.year, shortTitle: cleanTitle({ paperId: g.paperId, title: g.paper.title, shortTitle: g.paper.short_title, year: g.paper.year }),
        beyondWords: beyondInGroup(g, known) }))
    const items = rankTopicPicks(rows.map(({ paperId, groupId, groupType, year, tier, shortTitle, labels: l, beyondWords }) =>
      ({ paperId, groupId, groupType, year, tier, shortTitle, labels: l, beyondWords })), labels).slice(0, 3)
    // 生产话题目录里听力题组没有话题标签（12-10 推断）：空着标 needs-labels，页面不显示这一类。
    out[kind] = { status: items.length ? 'ok' : kind === 'listening' ? 'needs-labels' : 'none', items }
  }
  return out
}

function beyondInGroup(group, known) {
  const rows = index.db.prepare(`SELECT DISTINCT entry_id FROM occurrence WHERE paper_id = ? AND group_id = ? AND role = 'passage'`).all(group.paperId, group.groupId)
  return rows.filter(r => !known.entries.has(r.entry_id) && !data.match.phraseIds.has(r.entry_id)).length
}

// 题目自带的句子字段：和 contexts[] 同形（text、level、target 偏移、加注、提示、出处；改编句另有 label、original）。
function sentenceFields(r) {
  const out = { text: r.text, level: r.level, target: r.target, notes: r.notes.map(n => applyGloss(r, n)).filter(Boolean),
    hints: r.hints, glossedInSource: r.glossedInSource, source: r.source }
  if (r.label) Object.assign(out, { label: r.label, original: r.original })
  return out
}

// 加注释义：词条判过义项的直接用；其余交模型在预制时按语境选义项或写短释义（glossTasks），有结果就套上。
function applyGloss(record, note) {
  const key = `${record.sid}:${note.start}:${note.surface}`
  const done = glosses.get(key)
  const decided = glossDecision(done, note)
  if (decided !== undefined) return decided
  if (note.source !== 'sense' && !glossTasks.some(t => t.key === key)) {
    const entry = note.entryId?.startsWith('w:') ? data.entries.get(note.entryId) : null
    glossTasks.push({ key, sentence: record.text, surface: note.surface,
      candidates: (entry?.senses ?? []).map(s => ({ senseId: s.senseId, pos: s.pos ?? null, glossZh: s.glossZh })),
      current: note.glossZh ?? null })
  }
  return note
}

if (values['gloss-tasks']) writeFileSync(values['gloss-tasks'], glossTasks.map(t => JSON.stringify(t)).join('\n') + (glossTasks.length ? '\n' : ''))
if (values['adapt-tasks']) writeFileSync(values['adapt-tasks'], adaptTasks.map(t => JSON.stringify(t)).join('\n') + (adaptTasks.length ? '\n' : ''))
console.table(summary.map(({ sentences, exercises, ...s }) => ({ ...s, A: sentences.A, B: sentences.B, C: sentences.C, blank: exercises.blank, form: exercises.form })))
console.log(JSON.stringify({ zhMethods, units: summary.length, adaptTasks: adaptTasks.length, glossTasks: glossTasks.length, index: indexStatus.papers, latestYear }))
index.close()
