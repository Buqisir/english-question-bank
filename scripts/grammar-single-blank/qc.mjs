#!/usr/bin/env node
// 语法单空题盲做质检（预制环节用模型，运行时不调 AI；规格「质检」一节，2026-12-10）。
// 流程：取待质检清单 → 出盲做题（只有片段和提示词，没有答案、考点、解析）→ 模型按
// prompts/grammar-single-blank-blind-v1.md 作答 → 判分：做对了就定下这个宽度；做错就换下一个宽度
// （向前多带一句；基础片段超长的先试「只要本句」「本句加最近一句依据」）；都错标「需整篇」待人看 → 写回侧库。
//
//   node scripts/grammar-single-blank/qc.mjs queue-local --assets <paper-assets 目录> --out queue.json
//     本地卷现切出待质检清单（和线上 GET /api/grammar-single-blank/qc-queue 同一格式）；
//     线上清单用 node scripts/import-pipeline/review.mjs grammar-blank-qc-queue --out queue.json（导题账号）。
//   node scripts/grammar-single-blank/qc.mjs blind --queue queue.json --state state.json --out blind.jsonl
//     给每道还没定的题出它当前宽度的盲做题，一行一道：{"id","text"}。
//   node scripts/grammar-single-blank/qc.mjs grade --queue queue.json --state state.json --answers answers.jsonl --model <模型名>
//     读模型的作答（一行一道：{"id","answer"}），判分并推进到下一个宽度。可反复 blind → grade 直到没有题。
//   node scripts/grammar-single-blank/qc.mjs result --queue queue.json --state state.json --out qc-upload.json
//     出写回文件；上传用 node scripts/import-pipeline/review.mjs push-grammar-blank-qc --file qc-upload.json。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGrammarSingleBlankStore, GRAMMAR_SINGLE_BLANK_QC_SCHEMA } from '../../server/grammar-single-blank/store.mjs'
import { CUT_RULE_VERSION, matchesGrammarFillAnswer } from '../../server/grammar-single-blank/cut.mjs'

function fail(message) {
  console.error(message)
  process.exit(1)
}

function option(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : null
}

const required = name => option(name) || fail(`缺少 ${name}`)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const readLines = file => readFileSync(file, 'utf8').split('\n').map(line => line.trim()).filter(Boolean).map(line => JSON.parse(line))

/** 盲做题的题面：一个空，有提示词就跟在空后面。 */
export function blindText(stem) {
  return `${stem.before}____${stem.hint ? ` (${stem.hint})` : ''}${stem.after}`
}

/**
 * 判一道题当前宽度的盲做答案，返回新的状态。
 * state = { stage, blindAnswers: [], done: null | { status, expand } }
 */
export function gradeStage(entry, state, answer) {
  const stage = entry.stages[state.stage]
  const blindAnswers = [...state.blindAnswers, String(answer ?? '')]
  if (stage && matchesGrammarFillAnswer(answer, entry.answers)) {
    return { stage: state.stage, blindAnswers, done: { status: 'ready', expand: stage.expand } }
  }
  const next = state.stage + 1
  if (next < entry.stages.length) return { stage: next, blindAnswers, done: null }
  return { stage: state.stage, blindAnswers, done: { status: 'review', expand: 'passage' } }
}

function initialState(entry) {
  // 没有可做的宽度（基础片段超长、也没有窄的候选）：直接需整篇。
  return entry.stages.length ? { stage: 0, blindAnswers: [], done: null } : { stage: 0, blindAnswers: [], done: { status: 'review', expand: 'passage' } }
}

function loadState(file, queue) {
  const state = existsSync(file) ? readJson(file) : {}
  for (const entry of queue.items) state[entry.fingerprint] ??= initialState(entry)
  return state
}

function main() {
  const command = process.argv[2]
  if (command === 'queue-local') {
    const assets = path.resolve(required('--assets'))
    const store = createGrammarSingleBlankStore({ paperAssetsDir: assets, rootDir: path.resolve(option('--qc-root') || path.join(tmpdir(), 'grammar-single-blank-local-qc')) })
    const queue = store.qcQueue({ onlyPending: !process.argv.includes('--all'), limit: 100000 })
    writeFileSync(required('--out'), `${JSON.stringify({ ...queue, stats: store.getSnapshot().stats }, null, 1)}\n`)
    console.log(JSON.stringify({ items: queue.items.length, stats: store.getSnapshot().stats }))
    return
  }
  const queue = readJson(required('--queue'))
  if (queue.cutRule !== CUT_RULE_VERSION) fail(`清单是 ${queue.cutRule}，本工具是 ${CUT_RULE_VERSION}：重新取清单`)
  const byFingerprint = new Map(queue.items.map(entry => [entry.fingerprint, entry]))
  const stateFile = required('--state')
  const state = loadState(stateFile, queue)
  if (command === 'blind') {
    const lines = []
    for (const entry of queue.items) {
      const current = state[entry.fingerprint]
      if (current.done) continue
      lines.push(JSON.stringify({ id: `${entry.fingerprint}#${current.stage}`, text: blindText(entry.stages[current.stage].stem) }))
    }
    writeFileSync(required('--out'), lines.length ? `${lines.join('\n')}\n` : '')
    writeFileSync(stateFile, `${JSON.stringify(state)}\n`)
    console.log(JSON.stringify({ blind: lines.length }))
    return
  }
  if (command === 'grade') {
    const model = required('--model')
    let graded = 0
    let stale = 0
    for (const { id, answer } of readLines(required('--answers'))) {
      const [fingerprint, stageText] = String(id).split('#')
      const entry = byFingerprint.get(fingerprint)
      const current = state[fingerprint]
      // 只认当前这一轮出的题：旧轮次的答案（重复跑）不算。
      if (!entry || !current || current.done || Number(stageText) !== current.stage) { stale += 1; continue }
      state[fingerprint] = { ...gradeStage(entry, current, answer), model }
      graded += 1
    }
    writeFileSync(stateFile, `${JSON.stringify(state)}\n`)
    const counts = Object.values(state).reduce((all, value) => {
      const key = value.done ? `${value.done.status}:${value.done.expand}` : `pending:stage${value.stage}`
      return { ...all, [key]: (all[key] ?? 0) + 1 }
    }, {})
    console.log(JSON.stringify({ graded, stale, counts }))
    return
  }
  if (command === 'result') {
    const entries = {}
    for (const entry of queue.items) {
      const current = state[entry.fingerprint]
      if (!current?.done) continue
      entries[entry.fingerprint] = {
        status: current.done.status, expand: current.done.expand, cutRule: CUT_RULE_VERSION,
        checkedBy: current.model || option('--model') || 'unknown', blindAnswers: current.blindAnswers,
        note: current.done.status === 'review' ? '各宽度盲做都没做对，需整篇或人工看' : null,
        at: new Date().toISOString(),
      }
    }
    writeFileSync(required('--out'), `${JSON.stringify({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries }, null, 1)}\n`)
    console.log(JSON.stringify({ entries: Object.keys(entries).length, pending: queue.items.length - Object.keys(entries).length }))
    return
  }
  fail('用法见文件头：queue-local | blind | grade | result')
}

if (import.meta.url === `file://${process.argv[1]}`) main()
