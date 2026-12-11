#!/usr/bin/env node
// 单元包：把模型在预制时补的加注释义回填进已经建好的包（不用重读语料）。
// 用法：node scripts/unit-pack/apply-glosses.mjs --packs <包目录> --glosses <加注结果.jsonl> [--tasks <剩余任务.jsonl>]
// 规则和 build.mjs 同一个函数（lib.glossDecision）：带汉字且 ≤12 字的套上；模型给 null（专名）的去掉这条注。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { glossDecision, loadData } from './lib.mjs'

const { values } = parseArgs({ options: { packs: { type: 'string' }, glosses: { type: 'string' }, tasks: { type: 'string' } } })
if (!values.packs || !values.glosses) throw new Error('需要 --packs 和 --glosses')
const glosses = new Map(readFileSync(values.glosses, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(g => [g.key, g]))
const data = values.tasks ? loadData() : null
const candidatesOf = entryId => (entryId?.startsWith('w:') ? data?.entries.get(entryId)?.senses ?? [] : []).map(s => ({ senseId: s.senseId, pos: s.pos ?? null, glossZh: s.glossZh }))
const stats = { packs: 0, notes: 0, applied: 0, dropped: 0, pending: 0 }
const pending = []
const pendingKeys = new Set()
for (const file of readdirSync(values.packs).filter(f => f.endsWith('.json')).sort()) {
  const full = path.join(values.packs, file)
  const pack = JSON.parse(readFileSync(full, 'utf8'))
  if (pack.schema !== 'unit-pack-v1') continue
  stats.packs++
  for (const word of pack.words) {
    // 语境句和题目自带的句子（exercises.*[]，同形）都要回填；同一句同一处只记一条待办。
    const carriers = [...word.contexts, ...Object.values(word.exercises ?? {}).flat()].filter(c => Array.isArray(c.notes))
    for (const ctx of carriers) {
      ctx.notes = ctx.notes.map(note => {
        stats.notes++
        const key = `${ctx.sid}:${note.start}:${note.surface}`
        const decided = glossDecision(glosses.get(key), note)
        if (decided === undefined) {
          if (!['sense', 'model', 'model-sense'].includes(note.source) && !pendingKeys.has(key)) { pendingKeys.add(key); stats.pending++; pending.push({ key, sentence: ctx.text, surface: note.surface, candidates: candidatesOf(note.entryId), current: note.glossZh ?? null }) }
          return note
        }
        if (decided === null) { stats.dropped++; return null }
        stats.applied++
        return decided
      }).filter(Boolean)
    }
  }
  writeFileSync(full, JSON.stringify(pack, null, 1) + '\n')
}
if (values.tasks) writeFileSync(values.tasks, pending.map(t => JSON.stringify(t)).join('\n') + (pending.length ? '\n' : ''))
console.log(JSON.stringify(stats))
