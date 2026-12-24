#!/usr/bin/env node
// 语法单空题预制质检（预制环节用模型，运行时不调 AI；BUB-663，流程第二版，2026-12-23）。
//
// 每道题从「只给空所在的那一句」开始，在当前宽度上过三关：
//   1. 盲做：两个模型只看片段，各做一遍，都做对才往下走（英美拼写变体算同一个答案）。
//   2. 找别的答案：第三遍给出标准答案，让模型尽量列出别的也说得通的答案。盲做里做错过的答案也算候选。
//   3. 核别的答案：另一个模型逐个判候选放进这段话是否也成立。一个都不成立，答案才算唯一。
// 哪一关没过，就向前多带一句（最多两句，80 词以内），从盲做重来。
//   只给一句就过 → 单空题（tier single）；带了上下文才过 → 多空题（tier multi）；到头还不过 → 只留在原篇（tier passage）。
// 每一轮作答、每个候选答案的判断、模型名和切题规则版本都写进质检记录。
//
//   qc.mjs queue-local --assets <paper-assets 目录> --out queue.json [--all]
//     本地卷现切清单；线上清单用 review.mjs grammar-blank-qc-queue --out queue.json（导题账号）。
//   qc.mjs status    --queue q --state s                                       各阶段还剩多少
//   qc.mjs blind     --queue q --state s --out f.jsonl                         {"id","text"}，两个模型做同一份
//   qc.mjs grade     --queue q --state s --answers a --model A --answers2 b --model2 B      {"id","answer"}
//   qc.mjs challenge --queue q --state s --out f.jsonl                         {"id","text","answers"}
//   qc.mjs challenged --queue q --state s --answers a --model C [--answers2 b --model2 D]  {"id","others":[]}
//   qc.mjs verify    --queue q --state s --out f.jsonl                         {"id","text","answers","candidates"}
//   qc.mjs verified  --queue q --state s --answers a --model D                 {"id","verdicts":[{"answer","valid","reason"}]}
//   qc.mjs label     --queue q --state s --out f.jsonl                         {"id","kind","text"}，细类里程序算不出的
//   qc.mjs labelled  --queue q --state s --answers a --model E                 {"id","value"}
//   qc.mjs summary   --queue q --state s --out summary.md [--sample 30 --seed 1]
//   qc.mjs result    --queue q --state s --out qc-upload.json                  再用 review.mjs push-grammar-blank-qc 上传
// 盲做、找别的答案、核答案、标细类的提示词在 prompts/grammar-single-blank-{blind,unique,label}-v1.md。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGrammarSingleBlankStore, GRAMMAR_SINGLE_BLANK_QC_SCHEMA } from '../../server/grammar-single-blank/store.mjs'
import { answerMatchKind, CUT_RULE_VERSION } from '../../server/grammar-single-blank/cut.mjs'
import { AND_JOINS, PREPOSITION_PARTNERS } from '../../shared/grammar-single-blank/fine.mjs'

const answerForm = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
export const LABEL_VALUES = { partner: Object.keys(PREPOSITION_PARTNERS), joins: Object.keys(AND_JOINS), position: ['pre', 'post'] }

/** 盲做题的题面：一个空，有提示词就跟在空后面。 */
export function blindText(stem) {
  return `${stem.before}____${stem.hint ? ` (${stem.hint})` : ''}${stem.after}`
}

/** 一道题的初始状态。一句就超长、没有可做宽度的，直接留在原篇。 */
export function initialState(entry) {
  const base = { stage: 0, phase: 'blind', rounds: [], suspects: [], candidates: [], alternatives: [], failures: [], labels: {}, done: null }
  return entry.stages.length ? base : { ...base, phase: 'done', done: { status: 'review', expand: 'passage' } }
}

/** 这一宽度没过：向前多带一句重来；到头了就只留在原篇。why：'blind' 有人做错，'not-unique' 别的答案也成立。 */
function widen(entry, state, why) {
  const failures = [...state.failures, { stage: entry.stages[state.stage].expand, why }]
  if (state.stage + 1 < entry.stages.length) return { ...state, failures, candidates: [], phase: 'blind', stage: state.stage + 1 }
  return { ...state, failures, candidates: [], phase: 'done', done: { status: 'review', expand: 'passage' } }
}

const pass = (entry, state) => ({ ...state, candidates: [], phase: 'done', done: { status: 'ready', expand: entry.stages[state.stage].expand } })

const distinct = answers => [...new Map(answers.map(answer => [answerForm(answer), String(answer).trim()]).filter(([key]) => key)).values()]

/** 判一轮盲做。picks = [{model, answer}, {model, answer}]：都对 → 找别的答案；否则带上文重来，做错的答案留着等下一宽度核。 */
export function gradeRound(entry, state, picks) {
  const round = picks.map(({ model, answer }) => {
    const match = answerMatchKind(answer, entry.answers)
    return { stage: entry.stages[state.stage].expand, model, answer: String(answer ?? ''), correct: match !== null, match }
  })
  const suspects = distinct([...state.suspects, ...round.filter(pick => !pick.correct).map(pick => pick.answer)])
  const next = { ...state, rounds: [...state.rounds, ...round], suspects }
  return round.every(pick => pick.correct) ? { ...next, phase: 'challenge' } : widen(entry, next, 'blind')
}

// 题型要求：没有提示词只填一个词；有提示词只能写它的形式，能加的是助动词、be、to、more/most，不能另加关系词、连词、介词或主语。
const ADDS_A_WORD = /^(?:which|that|who|whom|and|or|but|so|of|by|for|in|with|i|we|you|he|she|it|they|one)\s/i
const fitsQuestionType = (answer, hint) => (hint ? !ADDS_A_WORD.test(answer) : !/\s/.test(answer))

/** 记下别的答案候选。和标准答案一样的、不合题型要求的不算。一个候选都没有就是唯一。 */
export function applyChallenge(entry, state, { model, others }) {
  const hint = entry.stages[state.stage].stem.hint
  const candidates = distinct([...state.suspects, ...(others ?? [])])
    .filter(answer => answerMatchKind(answer, entry.answers) === null && fitsQuestionType(answer, hint))
  const next = { ...state, challenger: model, candidates }
  return candidates.length ? { ...next, phase: 'verify' } : pass(entry, next)
}

/** 核候选：有一个成立就不唯一，带上文重来（成立的留到下一宽度再核）。漏判的候选不推进，返回 null。 */
export function applyVerify(entry, state, { model, verdicts }) {
  const byAnswer = new Map((verdicts ?? []).map(verdict => [answerForm(verdict.answer), verdict]))
  const checked = state.candidates.map(answer => {
    const verdict = byAnswer.get(answerForm(answer))
    return verdict && typeof verdict.valid === 'boolean'
      ? { stage: entry.stages[state.stage].expand, model, answer, valid: verdict.valid, reason: String(verdict.reason ?? '') } : null
  })
  if (checked.includes(null)) return null
  const valid = checked.filter(item => item.valid)
  const next = { ...state, alternatives: [...state.alternatives, ...checked], suspects: valid.map(item => item.answer) }
  return valid.length ? widen(entry, next, 'not-unique') : pass(entry, next)
}

export const tierOf = state => (state.done?.status !== 'ready' ? 'passage' : state.done.expand === 0 ? 'single' : 'multi')

/** 状态 → 写回侧库的一条质检记录；还没走完的不写。 */
export function qcEntryOf(state, { at = new Date().toISOString() } = {}) {
  if (state.phase !== 'done') return null
  const models = [...state.rounds.map(round => round.model), state.challenger, ...state.alternatives.map(item => item.model), state.labeller]
  return {
    ...state.done,
    cutRule: CUT_RULE_VERSION,
    checkedBy: [...new Set(models.filter(Boolean))].join(' + ').slice(0, 80) || 'none',
    tier: tierOf(state),
    rounds: state.rounds,
    alternatives: state.alternatives,
    ...state.labels,
    note: state.failures.map(({ stage, why }) => `${stage}:${why}`).join(', ') || null,
    at,
  }
}

const count = values => values.reduce((all, value) => ({ ...all, [value]: (all[value] ?? 0) + 1 }), {})

/** 小结：进度、单空 / 多空 / 留原篇、每个宽度没过的原因、第一轮每个模型的正确率。 */
export function summarize(queue, state) {
  const states = queue.items.map(entry => state[entry.fingerprint])
  const done = states.filter(value => value.phase === 'done')
  const firstRound = {}
  for (const value of states) {
    for (const round of value.rounds.slice(0, 2)) {
      firstRound[round.model] ??= { answered: 0, correct: 0 }
      firstRound[round.model].answered += 1
      if (round.correct) firstRound[round.model].correct += 1
    }
  }
  const tiers = count(done.map(tierOf))
  return {
    total: states.length,
    phases: count(states.map(value => value.phase)),
    tiers,
    passRate: done.length ? Math.round((((tiers.single ?? 0) + (tiers.multi ?? 0)) / done.length) * 1000) / 10 : null,
    failuresByWidth: count(states.flatMap(value => value.failures.map(({ stage, why }) => `${stage}:${why}`))),
    firstRound,
  }
}

function seededShuffle(items, seed) {
  let value = seed >>> 0 || 1
  const next = () => { value = (value * 1664525 + 1013904223) >>> 0; return value / 2 ** 32 }
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(next() * (index + 1))
    ;[copy[index], copy[other]] = [copy[other], copy[index]]
  }
  return copy
}

function fail(message) {
  console.error(message)
  process.exit(1)
}
const option = name => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] : null }
const required = name => option(name) || fail(`缺少 ${name}`)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const readLines = file => readFileSync(file, 'utf8').split('\n').map(line => line.trim()).filter(Boolean).map(line => JSON.parse(line))

function summaryMarkdown(queue, state) {
  const stats = summarize(queue, state)
  const lines = [`# 语法单空题质检小结（${CUT_RULE_VERSION}）`, '', '```json', JSON.stringify(stats, null, 1), '```']
  const size = Number(option('--sample') ?? 30)
  for (const [tier, title] of [['single', '单空题'], ['multi', '多空题'], ['passage', '只留在原篇']]) {
    const found = queue.items.filter(entry => state[entry.fingerprint].phase === 'done' && tierOf(state[entry.fingerprint]) === tier)
    const sample = seededShuffle(found, Number(option('--seed') ?? 1)).slice(0, size)
    lines.push('', `## ${title}：${found.length} 道，随机看 ${sample.length} 道`, '')
    sample.forEach((entry, index) => {
      const value = state[entry.fingerprint]
      const stage = entry.stages[value.stage]
      const others = value.alternatives.filter(item => item.valid).map(item => `${item.answer}（带 ${item.stage} 句上文时成立：${item.reason}）`)
      lines.push(`${index + 1}. ${stage ? blindText(stage.stem).replaceAll('\n', ' ⏎ ') : '（一句就超过 80 词）'}`,
        `   - 答案：${entry.answers.join(' / ')}；${entry.fine ?? entry.route ?? '—'}${value.failures.length ? `；没过：${value.failures.map(item => `${item.stage}:${item.why}`).join('，')}` : ''}${others.length ? `；别的答案：${others.join('；')}` : ''}`)
    })
  }
  return `${lines.join('\n')}\n`
}

function main() {
  const command = process.argv[2]
  if (command === 'queue-local') {
    const store = createGrammarSingleBlankStore({ paperAssetsDir: path.resolve(required('--assets')),
      rootDir: path.resolve(option('--qc-root') || path.join(tmpdir(), 'grammar-single-blank-local-qc')) })
    const queue = store.qcQueue({ onlyPending: !process.argv.includes('--all'), limit: 100000 })
    const { stats } = store.getSnapshot()
    writeFileSync(required('--out'), `${JSON.stringify({ ...queue, stats }, null, 1)}\n`)
    console.log(JSON.stringify({ items: queue.items.length, stats }))
    return
  }
  const queue = readJson(required('--queue'))
  if (queue.cutRule !== CUT_RULE_VERSION) fail(`清单是 ${queue.cutRule}，本工具是 ${CUT_RULE_VERSION}：重新取清单`)
  const byFingerprint = new Map(queue.items.map(entry => [entry.fingerprint, entry]))
  const stateFile = required('--state')
  const state = existsSync(stateFile) ? readJson(stateFile) : {}
  for (const entry of queue.items) state[entry.fingerprint] ??= initialState(entry)
  const save = () => writeFileSync(stateFile, `${JSON.stringify(state)}\n`)
  const idOf = entry => `${entry.fingerprint}#${state[entry.fingerprint].stage}`
  const textOf = entry => blindText(entry.stages[state[entry.fingerprint].stage].stem)

  const TASKS = {
    blind: ['blind', entry => ({ text: textOf(entry) })],
    challenge: ['challenge', entry => ({ text: textOf(entry), answers: entry.answers })],
    verify: ['verify', entry => ({ text: textOf(entry), answers: entry.answers, candidates: state[entry.fingerprint].candidates })],
  }
  if (TASKS[command]) {
    const [phase, shape] = TASKS[command]
    const lines = queue.items.filter(entry => state[entry.fingerprint].phase === phase).map(entry => JSON.stringify({ id: idOf(entry), ...shape(entry) }))
    writeFileSync(required('--out'), lines.map(line => `${line}\n`).join(''))
    save()
    console.log(JSON.stringify({ [command]: lines.length }))
    return
  }
  if (command === 'label') {
    // 标细类看最宽的片段、填好答案，和做题无关；已标过的不再出。
    const lines = queue.items.filter(entry => entry.needs && entry.stages.length && !state[entry.fingerprint].labels[entry.needs]).map(entry => {
      const { before, after } = entry.stages.at(-1).stem
      return JSON.stringify({ id: entry.fingerprint, kind: entry.needs, text: `${before}【${entry.answers[0]}】${after}` })
    })
    writeFileSync(required('--out'), lines.map(line => `${line}\n`).join(''))
    console.log(JSON.stringify({ label: lines.length }))
    return
  }

  // 读模型结果。id = 指纹#宽度序号；只认当前这一轮，旧轮次的答案（重复跑）跳过不算。
  const advance = (phase, lines, apply) => {
    let applied = 0
    let skipped = 0
    for (const line of lines) {
      const [fingerprint, stage] = String(line.id).split('#')
      const entry = byFingerprint.get(fingerprint)
      const value = state[fingerprint]
      const next = entry && value.phase === phase && Number(stage) === value.stage ? apply(entry, value, line) : null
      if (!next) { skipped += 1; continue }
      state[fingerprint] = next
      applied += 1
    }
    save()
    console.log(JSON.stringify({ applied, skipped, ...summarize(queue, state) }))
  }
  if (command === 'grade') {
    const models = [required('--model'), required('--model2')]
    if (models[0] === models[1]) fail('两个模型要不同')
    const second = new Map(readLines(required('--answers2')).map(line => [line.id, line.answer]))
    advance('blind', readLines(required('--answers')), (entry, value, { id, answer }) => (second.has(id)
      ? gradeRound(entry, value, [{ model: models[0], answer }, { model: models[1], answer: second.get(id) }]) : null))
    return
  }
  if (command === 'challenged') {
    const model = required('--model')
    // 两个模型都找时，两份并在一起核。
    const models = option('--answers2') ? `${model} + ${required('--model2')}` : model
    const second = new Map(option('--answers2') ? readLines(option('--answers2')).map(line => [line.id, line.others]) : [])
    advance('challenge', readLines(required('--answers')), (entry, value, { id, others }) => (Array.isArray(others) && (!second.size || Array.isArray(second.get(id)))
      ? applyChallenge(entry, value, { model: models, others: [...others, ...(second.get(id) ?? [])] }) : null))
    return
  }
  if (command === 'verified') {
    const model = required('--model')
    advance('verify', readLines(required('--answers')), (entry, value, { verdicts }) => applyVerify(entry, value, { model, verdicts }))
    return
  }
  if (command === 'labelled') {
    const model = required('--model')
    let applied = 0
    let skipped = 0
    for (const { id, value } of readLines(required('--answers'))) {
      const needs = byFingerprint.get(id)?.needs
      if (!needs || !LABEL_VALUES[needs].includes(value)) { skipped += 1; continue }
      state[id] = { ...state[id], labeller: model, labels: { ...state[id].labels, [needs]: value } }
      applied += 1
    }
    save()
    console.log(JSON.stringify({ applied, skipped }))
    return
  }
  if (command === 'status') { console.log(JSON.stringify(summarize(queue, state), null, 1)); return }
  if (command === 'summary') {
    writeFileSync(required('--out'), summaryMarkdown(queue, state))
    console.log(JSON.stringify(summarize(queue, state)))
    return
  }
  if (command === 'result') {
    const at = new Date().toISOString()
    const entries = Object.fromEntries(queue.items.map(entry => [entry.fingerprint, qcEntryOf(state[entry.fingerprint], { at })]).filter(([, entry]) => entry))
    writeFileSync(required('--out'), `${JSON.stringify({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries }, null, 1)}\n`)
    console.log(JSON.stringify({ entries: Object.keys(entries).length, pending: queue.items.length - Object.keys(entries).length }))
    return
  }
  fail('用法见文件头')
}

if (import.meta.url === `file://${process.argv[1]}`) main()
