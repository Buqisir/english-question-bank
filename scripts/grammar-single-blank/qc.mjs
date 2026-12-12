#!/usr/bin/env node
// 语法单空题盲做质检（预制环节用模型，运行时不调 AI；规格「质检」一节，口径 Fable 2026-12-10 12:44 PT 定）。
//
// 三档：
//   1. 两个模型只看片段盲做，都做对 → ready（tier both-correct）。英美拼写变体算同一个答案（spelling.mjs）。
//   2. 只有一个做对 → 较强模型裁决「做错那个答案放进这段话是否也语法、语义都成立」：
//      不成立 → ready（tier judge-ready）；成立 → review。
//   3. 都做错 → 向前多带一句再盲做（基础片段超长的先试「只要本句」「本句加最近一句依据」）；
//      扩一句后两个模型的答案都和上一轮一样就停（再扩也没用）；扩到头或停下 → review。
//   review 由 Agent 处理，三种出路：accept-alt（另一个答案也算对，题面注明可有多个答案）、
//   expand（换一个更宽的宽度能消歧）、reject（rejected，不出题）；另有 keep（裁决判成立、Agent 复核认为不成立，维持原答案）。人只抽检。
//   每道题的每一轮作答、裁决结论、加的可接受答案、模型名和切题规则版本都写进质检记录。
//
//   node scripts/grammar-single-blank/qc.mjs queue-local --assets <paper-assets 目录> --out queue.json
//     本地卷现切出待质检清单；线上清单用 node scripts/import-pipeline/review.mjs grammar-blank-qc-queue --out queue.json（导题账号）。
//   node scripts/grammar-single-blank/qc.mjs blind --queue queue.json --state state.json --out blind.jsonl
//     给每道在盲做阶段的题出当前宽度的盲做题，一行一道 {"id","text"}；两个模型做同一份。
//   node scripts/grammar-single-blank/qc.mjs grade --queue q --state s --answers a.jsonl --model A --answers2 b.jsonl --model2 B
//     两个模型的作答（一行一道 {"id","answer"}）一起判；两份里都有的题才推进。可反复 blind → grade。
//   node scripts/grammar-single-blank/qc.mjs judge-tasks --queue q --state s --out judge.jsonl
//     只有一个做对的题出裁决题 {"id","text","answers","candidate"}（提示词 prompts/grammar-single-blank-judge-v1.md）。
//   node scripts/grammar-single-blank/qc.mjs judge --queue q --state s --verdicts v.jsonl --model <裁决模型>
//     读裁决 {"id","valid","reason"}。
//   node scripts/grammar-single-blank/qc.mjs review-export --queue q --state s --out review.json
//   node scripts/grammar-single-blank/qc.mjs resolve --queue q --state s --decisions d.jsonl --by <Agent 名>
//     Agent 的处理 {"id","action":"accept-alt"|"expand"|"keep"|"reject","answers"?:[],"expand"?:1,"rule"?:"hint-copied"|"form-violation","note"}。
//     expand 会回到盲做：新宽度上照样走三档（都对 ready；一对一错再裁决；都错只能 reject）。
//     accept-alt 只用于裁决判成立、且 Agent 复核也认为成立的题，只能加裁决判的那个答案，理由必填。
//   node scripts/grammar-single-blank/qc.mjs summary --queue q --state s --out summary.md [--sample 30 --seed 1]
//   node scripts/grammar-single-blank/qc.mjs result --queue q --state s --out qc-upload.json
//     出写回文件；上传用 node scripts/import-pipeline/review.mjs push-grammar-blank-qc --file qc-upload.json。
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createGrammarSingleBlankStore, GRAMMAR_SINGLE_BLANK_QC_SCHEMA } from '../../server/grammar-single-blank/store.mjs'
import { answerMatchKind, CUT_RULE_VERSION } from '../../server/grammar-single-blank/cut.mjs'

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
const answerForm = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/** 盲做题的题面：一个空，有提示词就跟在空后面。 */
export function blindText(stem) {
  return `${stem.before}____${stem.hint ? ` (${stem.hint})` : ''}${stem.after}`
}

/** 一道题的初始状态。没有可做的宽度（基础片段超长、也没有窄的候选）：直接需整篇。 */
export function initialState(entry) {
  const base = { stage: 0, rounds: [], judge: null, extraAnswers: [], phase: 'blind', tier: null, reason: null, done: null }
  return entry.stages.length ? base : { ...base, phase: 'done', tier: 'passage', done: { status: 'review', expand: 'passage' } }
}

/**
 * 判一轮两个模型的盲做答案，返回新状态。
 * picks = [{ model, answer }, { model, answer }]
 */
export function gradeRound(entry, state, picks) {
  const stage = entry.stages[state.stage]
  const round = picks.map(({ model, answer }) => {
    const match = answerMatchKind(answer, entry.answers)
    return { stage: stage.expand, model, answer: String(answer ?? ''), correct: match !== null, match }
  })
  const rounds = [...state.rounds, ...round]
  const correct = round.filter(pick => pick.correct).length
  // Agent 选的更宽宽度：新宽度上照样走三档（Fable 12:56 PT）。都对 → ready；一对一错 → 在新片段上再裁决；
  // 都错 → review（expand-failed，只能 reject）。
  if (state.agentExpand) {
    if (correct === 2) return { ...state, rounds, agentExpand: false, expanded: true, phase: 'done', tier: 'review-expand', done: { status: 'ready', expand: stage.expand } }
    if (correct === 1) return { ...state, rounds, agentExpand: false, expanded: true, judge: null, phase: 'judge', candidate: round.find(pick => !pick.correct).answer }
    return { ...state, rounds, agentExpand: false, expanded: true, phase: 'review', reason: 'expand-failed' }
  }
  if (correct === 2) return { ...state, rounds, phase: 'done', tier: 'both-correct', done: { status: 'ready', expand: stage.expand } }
  if (correct === 1) return { ...state, rounds, phase: 'judge', candidate: round.find(pick => !pick.correct).answer }
  // 都错：扩一句后两个模型的答案都和上一轮一样就停。
  const previous = state.rounds.slice(-2)
  if (previous.length === 2 && round.every((pick, index) => answerForm(pick.answer) === answerForm(previous[index].answer))) {
    return { ...state, rounds, phase: 'review', reason: 'widen-unchanged' }
  }
  if (state.stage + 1 < entry.stages.length) return { ...state, rounds, stage: state.stage + 1 }
  return { ...state, rounds, phase: 'review', reason: 'widen-exhausted' }
}

/** 裁决：做错那个答案不成立 → ready；也成立 → review。 */
export function applyJudge(entry, state, { model, valid, reason }) {
  const judge = { model, answer: state.candidate, valid: Boolean(valid), reason: String(reason ?? '') }
  if (!judge.valid) return { ...state, judge, phase: 'done', tier: state.expanded ? 'review-expand' : 'judge-ready', done: { status: 'ready', expand: entry.stages[state.stage].expand } }
  return { ...state, judge, phase: 'review', reason: 'alt-valid' }
}

export const KEEP_RULES = Object.freeze(['hint-copied', 'form-violation'])

/** Agent 处理 review：accept-alt / expand / keep / reject。 */
export function applyDecision(entry, state, decision) {
  const expand = entry.stages[state.stage]?.expand ?? 'passage'
  const note = String(decision.note ?? '').slice(0, 300) || null
  // accept-alt 要同时满足：裁决判这个答案成立 + Agent 复核也认为成立并写明理由；两者不一致就 reject（Fable 12:56 PT）。
  // expand-failed（新宽度上两个都错）不会变成 accept-alt。
  if (decision.action === 'accept-alt') {
    const answers = (decision.answers ?? []).map(answer => String(answer).trim()).filter(Boolean)
    if (!answers.length) throw new Error(`${entry.fingerprint}: accept-alt 要给 answers`)
    if (state.reason !== 'alt-valid' || !state.judge?.valid) throw new Error(`${entry.fingerprint}: accept-alt 只用于裁决判成立的题`)
    if (!answers.every(answer => answerForm(answer) === answerForm(state.judge.answer))) throw new Error(`${entry.fingerprint}: accept-alt 只能加裁决判成立的那个答案（${state.judge.answer}）`)
    if (!note) throw new Error(`${entry.fingerprint}: accept-alt 要写 Agent 复核理由 note`)
    return { ...state, extraAnswers: answers, phase: 'done', tier: 'review-accept-alt', note, done: { status: 'ready', expand } }
  }
  // 换更宽的宽度：不能只凭 Agent 读着觉得能消歧，回到盲做，两个模型在新宽度上都对才 ready（Fable 12:52 PT）。
  if (decision.action === 'expand') {
    if (state.expanded) throw new Error(`${entry.fingerprint}: 已经扩过一次，只能按裁决结果 accept-alt 或 reject`)
    const stage = entry.stages.findIndex(item => item.expand === decision.expand)
    if (stage < 0) throw new Error(`${entry.fingerprint}: 没有宽度 ${decision.expand}`)
    return { ...state, phase: 'blind', stage, agentExpand: true, note }
  }
  // keep：裁决判「也成立」，但那个答案是提示词原样照抄，或违反题型要求（给了提示词却没变形、无提示词处填了两个以上的词）：
  // 维持原答案，ready。只限这两种，理由必填（Fable 12:52 PT）。
  if (decision.action === 'keep') {
    if (state.reason !== 'alt-valid') throw new Error(`${entry.fingerprint}: keep 只用于裁决判成立的题`)
    if (!KEEP_RULES.includes(decision.rule)) throw new Error(`${entry.fingerprint}: keep 要给 rule：${KEEP_RULES.join(' / ')}`)
    if (!note) throw new Error(`${entry.fingerprint}: keep 要写理由 note`)
    if (expand === 'passage') throw new Error(`${entry.fingerprint}: 需整篇的题不能 keep`)
    return { ...state, phase: 'done', tier: 'review-keep', note: `${decision.rule}: ${note}`.slice(0, 300), done: { status: 'ready', expand } }
  }
  if (decision.action === 'reject') return { ...state, phase: 'done', tier: 'review-rejected', note, done: { status: 'rejected', expand } }
  throw new Error(`${entry.fingerprint}: action 应为 accept-alt / expand / keep / reject`)
}

/** 状态 → 写回侧库的一条质检记录；还在盲做或裁决的不写，未处理的 review 写成 status review。 */
export function qcEntryOf(entry, state, { at = new Date().toISOString() } = {}) {
  if (state.phase === 'blind' || state.phase === 'judge') return null
  const models = [...new Set(state.rounds.map(round => round.model))]
  const done = state.done ?? { status: 'review', expand: entry.stages[state.stage]?.expand ?? 'passage' }
  return {
    status: done.status,
    expand: done.expand,
    cutRule: CUT_RULE_VERSION,
    checkedBy: [...models, state.judge?.model, state.decidedBy].filter(Boolean).join(' + ').slice(0, 80) || 'none',
    tier: state.done ? state.tier : 'review-pending',
    rounds: state.rounds,
    judge: state.judge,
    extraAnswers: state.extraAnswers,
    note: state.note ?? (state.done ? null : `待 Agent 处理：${state.reason}`),
    at,
  }
}

function loadState(file, queue) {
  const state = existsSync(file) ? readJson(file) : {}
  for (const entry of queue.items) {
    // 旧版工具的状态（单模型 blindAnswers）不认，从头来。
    if (!state[entry.fingerprint]?.phase) state[entry.fingerprint] = initialState(entry)
  }
  return state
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

/** 小结：三档各多少、第一轮两模型对错、裁决结论、review 三种出路、ready 比例。 */
export function summarize(queue, state) {
  const count = (list, key) => list.reduce((all, value) => ({ ...all, [key(value)]: (all[key(value)] ?? 0) + 1 }), {})
  const values = queue.items.map(entry => ({ entry, current: state[entry.fingerprint] }))
  const outcome = current => (current.phase === 'done' ? current.tier : `${current.phase}${current.reason ? `:${current.reason}` : ''}`)
  const firstRound = values.filter(({ current }) => current.rounds.length >= 2)
  const firstCorrect = count(firstRound, ({ current }) => current.rounds.slice(0, 2).filter(round => round.correct).length)
  const perModel = {}
  for (const { current } of firstRound) {
    for (const round of current.rounds.slice(0, 2)) {
      perModel[round.model] ??= { answered: 0, correct: 0, spelling: 0 }
      perModel[round.model].answered += 1
      if (round.correct) perModel[round.model].correct += 1
      if (round.match === 'spelling') perModel[round.model].spelling += 1
    }
  }
  const judged = values.filter(({ current }) => current.judge)
  const ready = values.filter(({ current }) => current.done?.status === 'ready')
  return {
    total: values.length,
    outcomes: count(values, ({ current }) => outcome(current)),
    firstRound: { bothCorrect: firstCorrect[2] ?? 0, oneCorrect: firstCorrect[1] ?? 0, bothWrong: firstCorrect[0] ?? 0 },
    perModelFirstRound: perModel,
    judge: { total: judged.length, altInvalid: judged.filter(({ current }) => !current.judge.valid).length, altValid: judged.filter(({ current }) => current.judge.valid).length },
    readyWidened: ready.filter(({ entry, current }) => current.done.expand !== entry.stages[0]?.expand).length,
    ready: ready.length,
    readyRatio: values.length ? Math.round((ready.length / values.length) * 1000) / 10 : 0,
  }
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
  const save = () => writeFileSync(stateFile, `${JSON.stringify(state)}\n`)
  const outcomes = () => summarize(queue, state).outcomes
  // id = 指纹#宽度序号；只认当前这一轮，旧轮次的答案（重复跑）不算。
  const current = (id, phase) => {
    const [fingerprint, stageText] = String(id).split('#')
    const value = state[fingerprint]
    if (!byFingerprint.has(fingerprint) || !value || value.phase !== phase || Number(stageText) !== value.stage) return null
    return { fingerprint, entry: byFingerprint.get(fingerprint), value }
  }
  const writeLines = (lines, extra) => {
    writeFileSync(required('--out'), lines.length ? `${lines.join('\n')}\n` : '')
    console.log(JSON.stringify({ [extra]: lines.length }))
  }

  if (command === 'blind') {
    save()
    writeLines(queue.items.filter(entry => state[entry.fingerprint].phase === 'blind')
      .map(entry => JSON.stringify({ id: `${entry.fingerprint}#${state[entry.fingerprint].stage}`, text: blindText(entry.stages[state[entry.fingerprint].stage].stem) })), 'blind')
    return
  }
  if (command === 'grade') {
    const models = [required('--model'), required('--model2')]
    if (models[0] === models[1]) fail('两个模型要不同')
    const second = new Map(readLines(required('--answers2')).map(line => [line.id, line.answer]))
    let graded = 0
    let skipped = 0
    for (const { id, answer } of readLines(required('--answers'))) {
      const found = current(id, 'blind')
      if (!found || !second.has(id)) { skipped += 1; continue }
      state[found.fingerprint] = gradeRound(found.entry, found.value, [{ model: models[0], answer }, { model: models[1], answer: second.get(id) }])
      graded += 1
    }
    save()
    console.log(JSON.stringify({ graded, skipped, outcomes: outcomes() }))
    return
  }
  if (command === 'judge-tasks') {
    writeLines(queue.items.filter(entry => state[entry.fingerprint].phase === 'judge').map(entry => {
      const value = state[entry.fingerprint]
      return JSON.stringify({ id: `${entry.fingerprint}#${value.stage}`, text: blindText(entry.stages[value.stage].stem), answers: entry.answers, candidate: value.candidate })
    }), 'judge')
    return
  }
  if (command === 'judge') {
    const model = required('--model')
    let judged = 0
    let skipped = 0
    for (const verdict of readLines(required('--verdicts'))) {
      const found = current(verdict.id, 'judge')
      if (!found || typeof verdict.valid !== 'boolean') { skipped += 1; continue }
      state[found.fingerprint] = applyJudge(found.entry, found.value, { model, valid: verdict.valid, reason: verdict.reason })
      judged += 1
    }
    save()
    console.log(JSON.stringify({ judged, skipped, outcomes: outcomes() }))
    return
  }
  if (command === 'review-export') {
    const items = queue.items.filter(entry => state[entry.fingerprint].phase === 'review').map(entry => {
      const value = state[entry.fingerprint]
      return {
        id: `${entry.fingerprint}#${value.stage}`, reason: value.reason, facetKey: entry.facetKey, route: entry.route, answers: entry.answers,
        currentExpand: entry.stages[value.stage].expand, rounds: value.rounds, judge: value.judge,
        stages: entry.stages.map(stage => ({ expand: stage.expand, text: blindText(stage.stem), sentenceCount: stage.sentenceCount })),
      }
    })
    writeFileSync(required('--out'), `${JSON.stringify(items, null, 1)}\n`)
    console.log(JSON.stringify({ review: items.length }))
    return
  }
  if (command === 'resolve') {
    const by = required('--by')
    let resolved = 0
    let skipped = 0
    for (const decision of readLines(required('--decisions'))) {
      const found = current(decision.id, 'review')
      if (!found) { skipped += 1; continue }
      try {
        state[found.fingerprint] = { ...applyDecision(found.entry, found.value, decision), decidedBy: by }
        resolved += 1
      } catch (error) {
        console.error(error.message)
        skipped += 1
      }
    }
    save()
    console.log(JSON.stringify({ resolved, skipped, outcomes: outcomes() }))
    return
  }
  if (command === 'summary') {
    const stats = summarize(queue, state)
    const ready = queue.items.filter(entry => state[entry.fingerprint].done?.status === 'ready')
    const sample = seededShuffle(ready, Number(option('--seed') ?? 1)).slice(0, Number(option('--sample') ?? 30))
    const lines = [`# 语法单空题质检小结（${CUT_RULE_VERSION}）`, '', '```json', JSON.stringify(stats, null, 1), '```', '', `## 随机 ${sample.length} 道 ready 题`, '']
    sample.forEach((entry, index) => {
      const value = state[entry.fingerprint]
      const stage = entry.stages.find(item => item.expand === value.done.expand) ?? entry.stages[value.stage]
      const extra = value.extraAnswers.length ? `；加的可接受答案：${value.extraAnswers.join(' / ')}` : ''
      lines.push(`${index + 1}. ${blindText(stage.stem)}`, `   - 答案：${entry.answers.join(' / ')}${extra}；${entry.facetKey} · ${entry.route ?? '—'}；宽度 ${value.done.expand}；${value.tier}`)
    })
    // keep 和 accept-alt 的题全部进人工抽检名单（Fable 12:52 PT）。
    const spot = queue.items.filter(entry => ['review-keep', 'review-accept-alt'].includes(state[entry.fingerprint].tier))
    lines.push('', `## 人工抽检名单（keep / accept-alt，${spot.length} 道）`, '')
    spot.forEach((entry, index) => {
      const value = state[entry.fingerprint]
      const stage = entry.stages.find(item => item.expand === value.done.expand) ?? entry.stages[value.stage]
      lines.push(`${index + 1}. ${blindText(stage.stem)}`, `   - ${value.tier}；答案：${entry.answers.join(' / ')}${value.extraAnswers.length ? `；加：${value.extraAnswers.join(' / ')}` : ''}；裁决：${value.judge ? `${value.judge.answer} ${value.judge.valid ? '成立' : '不成立'}（${value.judge.reason}）` : '—'}；理由：${value.note ?? '—'}`)
    })
    writeFileSync(required('--out'), `${lines.join('\n')}\n`)
    console.log(JSON.stringify(stats))
    return
  }
  if (command === 'result') {
    const at = new Date().toISOString()
    const entries = {}
    for (const entry of queue.items) {
      const record = qcEntryOf(entry, state[entry.fingerprint], { at })
      if (record) entries[entry.fingerprint] = record
    }
    writeFileSync(required('--out'), `${JSON.stringify({ schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries }, null, 1)}\n`)
    console.log(JSON.stringify({ entries: Object.keys(entries).length, pending: queue.items.length - Object.keys(entries).length }))
    return
  }
  fail('用法见文件头：queue-local | blind | grade | judge-tasks | judge | review-export | resolve | summary | result')
}

if (import.meta.url === `file://${process.argv[1]}`) main()
