#!/usr/bin/env node
// 单元包改编句的机器检查（规格「改编的机器检查」五条；预制时跑，不过就丢弃这句）。
//   check  --tasks adapt-tasks.jsonl --adapted model-adapted.jsonl --out checked.jsonl --blind blind-tasks.jsonl
//          跑检查 1–4，通过的出盲填任务（检查 5 用）
//   grade  --checked checked.jsonl --answers a.jsonl --model <名> --answers2 b.jsonl --model2 <名> --out adapted.jsonl
//          两个模型各自盲填目标词的空，都填对才通过；输出给 build.mjs --adapted
// 模型改写的输入输出格式见 prompts/unit-pack-adapt-v1.md，盲填见 prompts/unit-pack-blind-v1.md。
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { loadData } from './lib.mjs'
import { checkAdaptation } from './checks.mjs'

const [command, ...rest] = process.argv.slice(2)
const { values } = parseArgs({ args: rest, options: {
  tasks: { type: 'string' }, adapted: { type: 'string' }, out: { type: 'string' }, blind: { type: 'string' },
  checked: { type: 'string' }, 'judge-tasks': { type: 'string' }, judge: { type: 'string' }, 'judge-model': { type: 'string' }, human: { type: 'string' }, answers: { type: 'string' }, model: { type: 'string' }, answers2: { type: 'string' }, model2: { type: 'string' },
} })
const readJsonl = file => readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
const writeJsonl = (file, rows) => writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''))
const cp = text => Array.from(text)

const blankOf = (text, target) => {
  const chars = cp(text)
  const word = chars.slice(target.start, target.end).join('')
  // 只给首字母，不给字母数，和「原句挖空」题面一致（Fable 验收 12-10）。
  return chars.slice(0, target.start).join('') + `${cp(word)[0]}______` + chars.slice(target.end).join('')
}

if (command === 'check') {
  const data = loadData()
  const tasks = new Map(readJsonl(values.tasks).map(t => [t.taskId, t]))
  const out = []
  const blind = []
  const judge = []
  for (const row of readJsonl(values.adapted)) {
    const task = tasks.get(row.taskId)
    if (!task) throw new Error(`没有这个任务：${row.taskId}`)
    if (!row.adapted) { out.push({ taskId: row.taskId, passed: false, skipped: row.reason ?? 'model-declined' }); continue }
    const result = checkAdaptation(task, row.adapted, data)
    out.push({ taskId: row.taskId, unitKey: task.unitKey, targetKey: task.targetKey, senseId: task.senseId, original: task.sentence,
      originalSid: task.originalSid, adapted: row.adapted, source: task.source, adaptModel: row.model ?? null, machinePass: result.pass,
      checks: result.checks, words: result.words, hints: result.hints, adaptedTarget: result.adaptedTarget })
    if (result.pass) blind.push({ taskId: row.taskId, blanked: blankOf(row.adapted, result.adaptedTarget) })
      judge.push({ taskId: row.taskId, original: task.sentence, adapted: row.adapted, target: task.target.surface })
  }
  writeJsonl(values.out, out)
  if (values.blind) writeJsonl(values.blind, blind)
  if (values['judge-tasks']) writeJsonl(values['judge-tasks'], judge)
  const pass = out.filter(r => r.machinePass).length
  console.log(JSON.stringify({ adapted: out.length, machinePass: pass, failed: Object.fromEntries(['allKnown', 'targetKept', 'onlyBeyondChanged', 'smallChange', 'provenance', 'quoteKept']
    .map(k => [k, out.filter(r => r.checks && !r.checks[k].pass).length])), blindTasks: blind.length }))
} else if (command === 'grade') {
  const norm = s => String(s ?? '').trim().toLowerCase().replace(/[’‘]/gu, "'")
  const a = new Map(readJsonl(values.answers).map(r => [r.taskId, r.answer]))
  const b = new Map(readJsonl(values.answers2).map(r => [r.taskId, r.answer]))
  // 较强模型判「原意是否保持」「是否地道」（prompts/unit-pack-judge-v1.md），任一不过就丢弃；人工否掉的（--human）也丢弃。
  const judged = new Map(values.judge ? readJsonl(values.judge).map(r => [r.taskId, r]) : [])
  const human = new Map(values.human ? readJsonl(values.human).map(r => [r.taskId, r]) : [])
  const out = []
  for (const row of readJsonl(values.checked)) {
    if (!row.machinePass) { out.push({ ...row, passed: false }); continue }
    const want = norm(row.adaptedTarget.surface)
    const blind = { [values.model]: a.get(row.taskId) ?? null, [values.model2]: b.get(row.taskId) ?? null }
    const ok = norm(a.get(row.taskId)) === want && norm(b.get(row.taskId)) === want
    const j = judged.get(row.taskId)
    const judgeOk = Boolean(j?.meaningKept && j?.natural)
    const h = human.get(row.taskId)
    const humanOk = !h || h.verdict !== 'reject'
    out.push({ ...row, checks: { ...row.checks, blindFill: { pass: ok, answers: blind },
      judge: { pass: judgeOk, meaningKept: j?.meaningKept ?? null, natural: j?.natural ?? null, note: j?.note ?? null, model: values['judge-model'] ?? null },
      ...(h ? { human: { pass: humanOk, by: h.by ?? null, note: h.note ?? null } } : {}) },
      models: { adapt: row.adaptModel, blind: [values.model, values.model2], judge: values['judge-model'] ?? null }, passed: ok && judgeOk && humanOk })
  }
  writeJsonl(values.out, out)
  console.log(JSON.stringify({ checked: out.length, passed: out.filter(r => r.passed).length, blindFailed: out.filter(r => r.machinePass && !r.checks.blindFill.pass).length,
    judgeFailed: out.filter(r => r.machinePass && !r.checks.judge?.pass).length, humanRejected: out.filter(r => r.checks?.human && !r.checks.human.pass).length }))
} else {
  console.error('用法：adapt.mjs check|grade …')
  process.exit(2)
}
