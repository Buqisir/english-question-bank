#!/usr/bin/env node
// 单元包：不重读语料，按新规则整理已建好的包（Fable 验收 12-10 第二轮的三处，供生产包事后修正用；新建的包 build 已按这些规则出）。
//   1. 出处短标题统一成「年份 + 卷名」（lib.cleanTitle）
//   2. 给中文写英文：paragraph-split 来源的只留目标词是名词/动词且译文里有释义关键词的（lib.zhKeywordOk）
//   4. 句子标点：弯引号成对、原卷中文括号注改成「word (中文)」，偏移重算（lib.normalizePunctuation）
//   5. 已学词：专项表词的复数（seconds）去掉加注，B 句没注了升 A
//   6. 删句：目标词落在词典固定短语里（in advance）；人审确认的不成句片段（--fragments）
//   7. 改编句也进 exercises.blank（带 label、original）
//   3. 话题配套：按主标签重排、标主推/备选、改成 {status, items}（lib.rankTopicPicks）；注意只能在包里已有的候选里重排
// 用法：node scripts/unit-pack/refine-packs.mjs --packs <包目录> [--fragments <fragments-reviewed.jsonl>] [--fragment-tasks <未审候选.jsonl>]
// 顺序：build → apply-glosses（按原偏移对键）→ refine-packs 放最后（会改偏移）。可重复跑，结果不变。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { cleanTitle, coveringPhrase, fragmentReason, loadData, normalizeCarrier, normalizePunctuation, rankTopicPicks, specialPlurals, zhKeywordOk } from './lib.mjs'

const { values } = parseArgs({ options: { packs: { type: 'string' }, fragments: { type: 'string' }, 'fragment-tasks': { type: 'string' } } })
if (!values.packs) throw new Error('需要 --packs')
const data = loadData()
const readJsonl = f => readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
const reviewed = new Map((values.fragments ? readJsonl(values.fragments) : []).map(r => [normalizePunctuation(r.text).text, r]))
const plurals = new Set(specialPlurals(data.textbook.yiwuSpecialForms))
const fragmentTasks = new Map()
const stats = { packs: 0, normalized: 0, pluralNotes: 0, relevelA: 0, droppedFragment: 0, droppedInPhrase: 0, adaptedExercises: 0, fragmentTasks: 0, titles: 0, zhBefore: 0, zhAfter: 0, mainPicks: 0, altOnlyKinds: 0 }
const retitle = obj => {
  if (Array.isArray(obj)) { obj.forEach(retitle); return }
  if (!obj || typeof obj !== 'object') return
  const paperId = obj.paperId ?? obj.link?.paper
  if (paperId && typeof obj.shortTitle === 'string') {
    const next = cleanTitle({ paperId, title: obj.title, shortTitle: obj.shortTitle, year: obj.year })
    if (next !== obj.shortTitle) stats.titles++
    obj.shortTitle = next
    if (typeof obj.title === 'string') obj.title = next
  }
  for (const v of Object.values(obj)) retitle(v)
}
for (const file of readdirSync(values.packs).filter(f => f.endsWith('.json')).sort()) {
  const full = path.join(values.packs, file)
  const pack = JSON.parse(readFileSync(full, 'utf8'))
  if (pack.schema !== 'unit-pack-v1') continue
  stats.packs++
  retitle(pack.words)
  retitle(pack.listening)
  for (const word of pack.words) {
    const entry = word.entryId ? data.entries.get(word.entryId) : null
    stats.zhBefore += word.exercises.zh.length
    word.exercises.zh = word.exercises.zh.filter(z => z.zhMethod !== 'paragraph-split' || zhKeywordOk(entry, z.zh))
    stats.zhAfter += word.exercises.zh.length
  }
  pack.summary.exercises.zh = pack.words.reduce((n, w) => n + w.exercises.zh.length, 0)
  for (const word of pack.words) for (const c of [...word.contexts, ...Object.values(word.exercises ?? {}).flat()]) if (normalizeCarrier(c)) stats.normalized++
  for (const item of pack.listening?.items ?? []) if (typeof item.text === 'string') item.text = normalizePunctuation(item.text).text
  for (const word of pack.words) {
    const carriers = () => [...word.contexts, ...Object.values(word.exercises ?? {}).flat()]
    for (const c of carriers()) {
      const before = c.notes?.length ?? 0
      if (before) c.notes = c.notes.filter(n => !plurals.has(String(n.surface).toLowerCase()))
      stats.pluralNotes += before - (c.notes?.length ?? 0)
      if (before && !c.notes.length && c.level === 'B') { c.level = 'A'; stats.relevelA++ }
    }
    const drop = c => {
      if (c.level !== 'adapted' && !word.isPhrase && coveringPhrase(c.text, c.target, data, word.entryId)) return 'in-phrase'
      const r = reviewed.get(c.text)
      if (r?.drop) return 'fragment'
      if (!r && fragmentReason(c.text, data)) fragmentTasks.set(c.text, { text: c.text, reason: fragmentReason(c.text, data), drop: null })
      return null
    }
    const keep = list => list.filter(c => {
      const why = drop(c)
      if (why === 'fragment') stats.droppedFragment++
      if (why === 'in-phrase') stats.droppedInPhrase++
      return !why
    })
    word.contexts = keep(word.contexts)
    for (const k of Object.keys(word.exercises)) word.exercises[k] = keep(word.exercises[k])
    // 改编句也出挖空题，带 label 和 original（Owner 12-10 13:11 PT）。
    for (const c of word.contexts.filter(c => c.level === 'adapted')) {
      if (word.exercises.blank.some(b => b.sid === c.sid)) continue
      const answer = Array.from(c.text).slice(c.target.start, c.target.end).join('')
      const parts = answer.split(/\s+/u)
      const { words, checks, models, senseId, ...rest } = c
      word.exercises.blank.push({ sid: c.sid, answer, ...(parts.length > 1 ? { firstLetters: parts.map(w => Array.from(w)[0]), phrase: true } : { firstLetter: Array.from(answer)[0] }), ...rest })
      stats.adaptedExercises++
    }
  }
  for (const k of ['blank', 'form', 'zh']) pack.summary.exercises[k] = pack.words.reduce((n, w) => n + w.exercises[k].length, 0)
  const picks = pack.topics?.picks
  if (picks?.status === 'ok') {
    const legacy = Array.isArray(picks.reading) || Array.isArray(picks.clozeOrSeven)
    for (const kind of ['reading', 'clozeOrSeven', 'listening']) {
      const rows = Array.isArray(picks[kind]) ? picks[kind] : picks[kind]?.items ?? []
      retitle(rows)
      const items = rankTopicPicks(rows.map(({ hitsPrimary, role, ...r }) => r), pack.topics.labels)
      if (items[0]?.role === 'main') stats.mainPicks++
      else if (items.length) stats.altOnlyKinds++
      picks[kind] = { status: items.length ? 'ok' : kind === 'listening' ? 'needs-labels' : 'none', items }
    }
    if (legacy) picks.note = '生产包事后重排：只在原先选出的 3 篇里按主标签重排；下次重建按新规则从全部候选里选'
  }
  writeFileSync(full, JSON.stringify(pack, null, 1) + '\n')
}
stats.fragmentTasks = fragmentTasks.size
if (values['fragment-tasks']) writeFileSync(values['fragment-tasks'], [...fragmentTasks.values()].map(t => JSON.stringify(t)).join('\n') + (fragmentTasks.size ? '\n' : ''))
console.log(JSON.stringify(stats))
