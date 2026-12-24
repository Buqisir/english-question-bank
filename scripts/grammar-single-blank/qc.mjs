#!/usr/bin/env node
// 语法单空题预制质检（预制环节用模型，运行时不调 AI；BUB-663，流程第二版，2026-12-23）。
//
// 每道题从「只给空所在的那一句」开始：
//   1. 盲做：两个模型只看片段，各做一遍（英美拼写变体算同一个答案）。都做错的，先核错答案：有一个也该给分就不算信息不够，
//      都不是才向前多带一句重来，到头还都错就只留在原篇。
//      只有一个做错，是题难还是信息不够，由第 3 步核那个错答案来定。
//   2. 找别的答案：给出标准答案，让一个模型列出别的也可能成立的答案；盲做做错的答案也算候选。
//   3. 核别的答案，分三档：equal 同样该给分；edge 语法勉强通但不该给分；no 不对。edge 只记下，不影响唯一。
//      有 equal 才向前带 1 句、2 句再核，取 equal 剩得最少的最窄宽度；比本句少才算上文有用，否则退回本句。
//      带上文后要排除一个 equal，必须抄出新加的上文里和它冲突的原词（conflict）；抄不出、或本句里就有的，仍算 equal。
//   定下的宽度上还剩的 equal 写进 extraAnswers，判分时算对；剩 3 个以上的标 review 给人看。
// 只给本句是单空题（tier single），带上文是多空题（tier multi），留在原篇是 passage。
// 每一轮作答、每个候选答案的档次和理由、模型名和切题规则版本都写进质检记录。
//
//   qc.mjs queue-local --assets <paper-assets 目录> --out queue.json [--all]
//     本地卷现切清单；线上清单用 review.mjs grammar-blank-qc-queue --out queue.json（导题账号）。
//   qc.mjs status    --queue q --state s                                       各阶段还剩多少
//   qc.mjs blind     --queue q --state s --out f.jsonl                         {"id","text"}，两个模型做同一份
//   qc.mjs grade     --queue q --state s --answers a --model A --answers2 b --model2 B      {"id","answer","facet"?}
//   qc.mjs challenge --queue q --state s --out f.jsonl                         {"id","text","answers"}
//   qc.mjs challenged --queue q --state s --answers a --model C                  {"id","others":[]}
//   qc.mjs verify    --queue q --state s --out f.jsonl                         {"id","text","answers","candidates","added"?}，added 是带上文时新加的那几句
//   qc.mjs verified  --queue q --state s --answers a --model D                 {"id","verdicts":[{"answer","verdict","reason","conflict"?}]}
//   qc.mjs recheck   --queue q --state s                                       带上文后排除过 equal、却没抄出原词的题，退回去重新核
//   qc.mjs reject    --queue q --state s --answers a                           {"id","note"}，答案本身有错等，不进题库
//   qc.mjs decide    --queue q --state s --answers a                           {"id","note","expand","status","extraAnswers":[]}，人看过后定的去向
//   qc.mjs revise    --queue q --state s --answers a                           {"id","answer","verdict","reason"}，人看过后改一个答案的档次
//   qc.mjs facets    --queue q --state s --out f.jsonl                         {"id","text"}，盲做时写的考点和现有标签不同的，交另一个模型重判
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
  const base = { stage: 0, phase: 'blind', rounds: [], suspects: [], candidates: [], alternatives: [], labels: {}, facet: null, base: null, note: null, done: null }
  return entry.stages.length ? base : { ...base, phase: 'done', note: 'over-80-words', done: { status: 'review', expand: 'passage' } }
}

export const VERDICTS = ['equal', 'edge', 'no']
const REVIEW_EQUALS = 3
const MAX_CANDIDATES = 10 // 侧库一条最多收 10 个可接受答案

const distinct = answers => [...new Map(answers.map(answer => [answerForm(answer), String(answer).trim()]).filter(([key]) => key)).values()]

/** 判一轮盲做。picks = [{model, answer}, {model, answer}]：至少一个对 → 去找别的答案，做错的那个一起核；
 *  都错 → 先核错答案在这个宽度里是不是也该给分（missed），有一个是就不算信息不够，都不是才带上文重来。 */
export function gradeRound(entry, state, picks, facet = null) {
  const round = picks.map(({ model, answer }) => {
    const match = answerMatchKind(answer, entry.answers)
    return { stage: entry.stages[state.stage].expand, model, answer: String(answer ?? ''), correct: match !== null, match }
  })
  const next = { ...state, facet: state.facet ?? facet, rounds: [...state.rounds, ...round], suspects: round.filter(pick => !pick.correct).map(pick => pick.answer) }
  if (round.some(pick => pick.correct)) return { ...next, phase: 'challenge', base: state.stage }
  const candidates = eligible(entry, next, next.suspects)
  return candidates.length ? { ...next, phase: 'verify', base: state.stage, missed: true, candidates } : widenBlind(entry, next)
}

/** 这个宽度信息不够：带上文重新盲做，到头了就只留原篇。 */
function widenBlind(entry, state) {
  const next = { ...state, base: null, missed: false, candidates: [], suspects: [] }
  if (state.stage + 1 < entry.stages.length) return { ...next, phase: 'blind', stage: state.stage + 1 }
  return { ...next, phase: 'done', note: 'both-wrong', done: { status: 'review', expand: 'passage' } }
}

const equalsAt = (entry, state, stage) => distinct(state.alternatives.filter(item => item.stage === entry.stages[stage].expand && item.verdict === 'equal').map(item => item.answer))

/** 从开始核的宽度到当前宽度，取 equal 剩得最少的最窄宽度，定案。 */
function settle(entry, state) {
  let best = state.base
  for (let stage = state.base + 1; stage <= state.stage; stage += 1) {
    if (equalsAt(entry, state, stage).length < equalsAt(entry, state, best).length) best = stage
  }
  const extraAnswers = equalsAt(entry, state, best)
  const review = extraAnswers.length >= REVIEW_EQUALS
  return { ...state, stage: best, candidates: [], extraAnswers, phase: 'done', note: review ? 'many-equals' : null,
    done: { status: review ? 'review' : 'ready', expand: entry.stages[best].expand } }
}

// 题型要求：没有提示词只填一个词，而且是虚词（介词、连词、代词、冠词、限定词和起连接作用的副词，living、using 这类实义动词不算）；
// 有提示词只能写它的形式，能加的是助动词、be、to、more/most，不能另加关系词、连词、介词、主语或情态动词（will 算时态，可以）。
const CLOSED_CLASS = new Set(`a an the this that these those such some any no all both either neither each every another other several many much few little more most less enough
  i you he she it we they me him her us them my your his its our their mine yours hers ours theirs myself yourself himself herself itself ourselves yourselves themselves one ones none
  who whom whose which what when where why how whoever whomever whichever whatever whenever wherever however whereby wherein whereas whether
  somebody someone something anybody anyone anything nobody nothing everybody everyone everything
  about above across after against along alongside amid amidst among amongst around as at before behind below beneath beside besides between beyond by despite down during except for from
  in inside into like near of off on onto opposite out outside over past per plus round since through throughout till to toward towards under underneath unlike until up upon versus via with within without
  including excluding concerning regarding considering following providing notwithstanding aboard according due thanks regardless
  and but or nor so yet if unless though although albeit because while whilst once than lest provided
  not only just also too even still already ever never then thus hence therefore otherwise instead rather meanwhile moreover furthermore nevertheless nonetheless now ago earlier later here there first second next last same else again always often soon almost perhaps
  away back together apart ahead well far long oneself two half
  be been being is are was were do does did have has had will would can could may might must shall should`.split(/\s+/))
const MODAL = /\b(?:can|cannot|could|may|might|must|should|ought)(?:n['’]t)?\b/i
const ADDS_A_WORD = /^(?:which|that|who|whom|and|or|but|so|of|by|for|in|with|i|we|you|he|she|it|they|one)\s/i
export const fitsQuestionType = (answer, hint, answers) => (hint
  ? !ADDS_A_WORD.test(answer) && (!MODAL.test(answer) || answers.some(form => MODAL.test(form)))
  : CLOSED_CLASS.has(answerForm(answer)))
/** 可以拿去核的候选：不是标准答案、合题型要求、这个宽度还没核过。 */
function eligible(entry, state, answers) {
  const { hint } = entry.stages[state.stage].stem
  const checked = new Set(state.alternatives.filter(item => item.stage === entry.stages[state.stage].expand).map(item => answerForm(item.answer)))
  return distinct(answers).filter(answer => answerMatchKind(answer, entry.answers) === null && fitsQuestionType(answer, hint, entry.answers) && !checked.has(answerForm(answer)))
    .slice(0, MAX_CANDIDATES - equalsAt(entry, state, state.stage).length)
}

/** 当前宽度核完：有 equal 且还能带上文，就把 equal 放到下一宽度再核；否则定案。 */
function advanceEquals(entry, state) {
  const equals = equalsAt(entry, state, state.stage)
  if (equals.length && state.stage + 1 < entry.stages.length) return { ...state, phase: 'verify', stage: state.stage + 1, candidates: equals }
  return settle(entry, state)
}

/** 记下别的答案候选。和标准答案一样的、不合题型要求的、核过的不算。没有新候选就往下走。 */
export function applyChallenge(entry, state, { model, others }) {
  const candidates = eligible(entry, state, [...state.suspects, ...(others ?? [])])
  const next = { ...state, challenger: model, candidates }
  return candidates.length ? { ...next, phase: 'verify' } : advanceEquals(entry, next)
}

const plain = text => String(text ?? '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim()
const contains = (text, quote) => {
  const found = plain(text)
  for (let at = found.indexOf(quote); at >= 0; at = found.indexOf(quote, at + 1)) {
    if (!/[a-z0-9]/.test(found[at - 1] ?? '') && !/[a-z0-9]/.test(found[at + quote.length] ?? '')) return true
  }
  return false
}

/** 比开始核的宽度多带的那几句。 */
export function addedContext(entry, state) {
  const narrow = entry.stages[state.base].stem.before.trimStart()
  const wide = entry.stages[state.stage].stem.before
  const at = wide.lastIndexOf(narrow)
  return at < 0 ? wide : wide.slice(0, at)
}

// 只抄一个虚词（the、and、of）说明不了冲突。
const FUNCTION_WORDS = /^(?:an?|the|it|its|this|that|these|those|and|or|but|so|of|to|in|on|at|for|with|by|from|as)$/

/** 抄来的词确实在新加的上文里，而且本句里没有；整段照抄的（超过 12 个词）不算。 */
export function isContextConflict(entry, state, conflict) {
  const quote = plain(conflict)
  const size = quote.split(' ').length
  return Boolean(quote) && size <= 12 && !FUNCTION_WORDS.test(quote) && contains(addedContext(entry, state), quote) && !contains(blindText(entry.stages[state.base].stem), quote)
}

/** 带上文后排除过 equal、却没有凭据的题，退回到第一次带上文、重新核。人定过的、已有凭据的返回 null，所以重复跑不会冲掉结果。 */
export function reopenContext(entry, state) {
  if (state.phase !== 'done' || state.base === null || state.decided || state.done.status === 'rejected') return null
  const start = entry.stages[state.base].expand
  if (!state.alternatives.some(item => item.stage > start && item.verdict !== 'equal' && !item.conflict)) return null
  const alternatives = state.alternatives.filter(item => item.stage === start)
  return { ...state, phase: 'verify', stage: state.base + 1, alternatives, candidates: distinct(alternatives.filter(item => item.verdict === 'equal').map(item => item.answer)),
    extraAnswers: [], note: null, done: null, recheck: (state.recheck ?? 0) + 1 }
}

/** 核候选。有 equal 且还能带上文，就把这些 equal 放到下一宽度再核。漏判的候选不推进，返回 null。 */
export function applyVerify(entry, state, { model, verdicts }) {
  const byAnswer = new Map((verdicts ?? []).map(verdict => [answerForm(verdict.answer), verdict]))
  const checked = state.candidates.map(answer => {
    const found = byAnswer.get(answerForm(answer))
    if (!VERDICTS.includes(found?.verdict)) return null
    const item = { stage: entry.stages[state.stage].expand, model, answer, verdict: found.verdict, reason: String(found.reason ?? '') }
    if (state.stage === state.base || found.verdict === 'equal') return item
    return isContextConflict(entry, state, found.conflict) ? { ...item, conflict: String(found.conflict).trim() }
      : { ...item, verdict: 'equal', reason: `上文没有冲突的原词，仍算同样给分（原判 ${found.verdict}：${item.reason}）` }
  })
  if (checked.includes(null)) return null
  const next = { ...state, alternatives: [...state.alternatives, ...checked] }
  if (state.missed) {
    // 盲做两个都错，刚核完错答案：有一个也该给分就接着找别的答案，否则是信息不够。
    return checked.some(item => item.verdict === 'equal') ? { ...next, phase: 'challenge', missed: false, suspects: [], candidates: [] } : widenBlind(entry, next)
  }
  return advanceEquals(entry, next)
}

/** 人看过后改一个答案的档次，再重新定案。equal 在核过的每个宽度都算；edge、no 只记在开始的宽度。人定过去向的题只增减可接受答案。 */
export function applyRevision(entry, state, { answer, verdict, reason, model = 'reviewer' }) {
  if (state.phase !== 'done' || !answer || !VERDICTS.includes(verdict) || !reason || state.done.status === 'rejected') throw new Error(`${entry.fingerprint}：改判不完整`)
  if (answerMatchKind(answer, entry.answers) !== null || String(answer).trim().length > 80) throw new Error(`${entry.fingerprint}：${answer} 是标准答案或太长`)
  if (verdict === 'equal' && !state.decided && state.done.expand === 'passage') throw new Error(`${entry.fingerprint}：只留在原篇的题要出，用 decide`)
  const same = item => answerForm(item.answer) === answerForm(answer)
  if (verdict !== 'equal' && !state.alternatives.some(same) && !(state.extraAnswers ?? []).some(item => same({ answer: item }))) throw new Error(`${entry.fingerprint}：没有核过 ${answer}`)
  const start = state.base ?? 0
  const reached = Math.max(start, ...state.alternatives.map(item => entry.stages.findIndex(stage => stage.expand === item.stage)))
  const added = entry.stages.slice(start, (verdict === 'equal' ? reached : start) + 1).map(stage => ({ stage: stage.expand, model, answer: String(answer).trim(), verdict, reason }))
  const next = { ...state, alternatives: [...state.alternatives.filter(item => !same(item)), ...added] }
  if (state.decided || state.base === null) {
    const kept = (state.extraAnswers ?? []).filter(item => answerForm(item) !== answerForm(answer))
    return { ...next, extraAnswers: verdict === 'equal' ? [...kept, String(answer).trim()] : kept }
  }
  return settle(entry, { ...next, stage: reached })
}

/** 答案本身有错之类，人定的不进题库。 */
export const applyReject = (state, note) => ({ ...state, phase: 'done', candidates: [], extraAnswers: [], note, decided: true, done: { status: 'rejected', expand: 0 } })

/** 人看过后定的去向：出题的宽度、收下的答案。 */
export function applyDecision(entry, state, { note, expand, status, extraAnswers = [] }) {
  const stage = entry.stages.findIndex(item => item.expand === expand)
  if (!note || !['ready', 'review'].includes(status) || expand !== 'passage' && stage < 0 || expand === 'passage' && status === 'ready') throw new Error(`${entry.fingerprint}：定的去向不完整`)
  const extras = distinct(extraAnswers).filter(answer => answerMatchKind(answer, entry.answers) === null)
  if (extras.length > MAX_CANDIDATES || extras.some(answer => answer.length > 80)) throw new Error(`${entry.fingerprint}：可接受答案最多 ${MAX_CANDIDATES} 个、每个不超过 80 字`)
  return { ...state, phase: 'done', stage: Math.max(stage, 0), candidates: [], extraAnswers: extras, note, decided: true, done: { status, expand } }
}

export const tierOf = state => (state.done?.status === 'rejected' ? 'rejected' : state.done?.expand === 'passage' ? 'passage' : state.done?.expand === 0 ? 'single' : 'multi')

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
    extraAnswers: state.extraAnswers ?? [],
    ...state.labels,
    note: state.note,
    at,
  }
}

const count = values => values.reduce((all, value) => ({ ...all, [value]: (all[value] ?? 0) + 1 }), {})

/** 小结：进度、单空 / 多空 / 留原篇、要人看的原因、核过的候选各档多少、第一轮每个模型的正确率。 */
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
  return {
    total: states.length,
    phases: count(states.map(value => value.phase)),
    tiers: count(done.map(tierOf)),
    statuses: count(done.map(value => value.done.status)),
    notes: count(done.map(value => value.note).filter(Boolean)),
    withExtraAnswers: done.filter(value => value.extraAnswers?.length).length,
    verdicts: count(states.flatMap(value => value.alternatives.map(item => item.verdict))),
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
  for (const [tier, title] of [['single', '单空题'], ['multi', '多空题'], ['passage', '只留在原篇'], ['rejected', '不进题库']]) {
    const found = queue.items.filter(entry => state[entry.fingerprint].phase === 'done' && tierOf(state[entry.fingerprint]) === tier)
    const sample = seededShuffle(found, Number(option('--seed') ?? 1)).slice(0, size)
    lines.push('', `## ${title}：${found.length} 道，随机看 ${sample.length} 道`, '')
    sample.forEach((entry, index) => {
      const value = state[entry.fingerprint]
      const stage = entry.stages[value.stage]
      const edge = distinct(value.alternatives.filter(item => item.stage === value.done.expand && item.verdict === 'edge').map(item => item.answer))
      lines.push(`${index + 1}. ${stage ? blindText(stage.stem).replaceAll('\n', ' ⏎ ') : '（一句就超过 80 词）'}`,
        `   - 答案：${entry.answers.join(' / ')}${value.extraAnswers?.length ? `；也判对：${value.extraAnswers.join(' / ')}` : ''}${edge.length ? `；勉强：${edge.join(' / ')}` : ''}；${entry.fine ?? entry.route ?? '—'}${value.note ? `；${value.note}` : ''}`)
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
  const idOf = entry => {
    const { stage, recheck } = state[entry.fingerprint]
    return `${entry.fingerprint}#${stage}${recheck ? `#r${recheck}` : ''}`
  }
  const textOf = entry => blindText(entry.stages[state[entry.fingerprint].stage].stem)

  const TASKS = {
    blind: ['blind', entry => ({ text: textOf(entry) })],
    challenge: ['challenge', entry => ({ text: textOf(entry), answers: entry.answers })],
    verify: ['verify', entry => ({ text: textOf(entry), answers: entry.answers, candidates: state[entry.fingerprint].candidates,
      ...(state[entry.fingerprint].stage > state[entry.fingerprint].base ? { added: addedContext(entry, state[entry.fingerprint]).trim() } : {}) })],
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

  // 读模型结果。id = 指纹#宽度序号（退回重核过的再加 #r 次数）；只认当前这一轮，旧轮次的答案（重复跑）跳过不算。
  const advance = (phase, lines, apply) => {
    let applied = 0
    let skipped = 0
    for (const line of lines) {
      const [fingerprint] = String(line.id).split('#')
      const entry = byFingerprint.get(fingerprint)
      const value = state[fingerprint]
      const next = entry && value.phase === phase && line.id === idOf(entry) ? apply(entry, value, line) : null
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
    const second = new Map(readLines(required('--answers2')).map(line => [line.id, line]))
    advance('blind', readLines(required('--answers')), (entry, value, { id, answer, facet }) => (second.has(id)
      ? gradeRound(entry, value, [{ model: models[0], answer }, { model: models[1], answer: second.get(id).answer }], second.get(id).facet ?? facet ?? null) : null))
    return
  }
  if (command === 'challenged') {
    const model = required('--model')
    advance('challenge', readLines(required('--answers')), (entry, value, { others }) => (Array.isArray(others) ? applyChallenge(entry, value, { model, others }) : null))
    return
  }
  if (command === 'verified') {
    const model = required('--model')
    advance('verify', readLines(required('--answers')), (entry, value, { verdicts }) => applyVerify(entry, value, { model, verdicts }))
    return
  }
  if (command === 'reject') {
    const lines = readLines(required('--answers'))
    for (const { id, note } of lines) {
      if (!byFingerprint.has(id) || !note) fail(`${id}：不在清单里或没写 note`)
      state[id] = applyReject(state[id], note)
    }
    save()
    console.log(JSON.stringify({ rejected: lines.length }))
    return
  }
  if (command === 'decide') {
    const lines = readLines(required('--answers'))
    for (const line of lines) {
      if (!byFingerprint.has(line.id)) fail(`${line.id}：不在清单里`)
      state[line.id] = applyDecision(byFingerprint.get(line.id), state[line.id], line)
    }
    save()
    console.log(JSON.stringify({ decided: lines.length }))
    return
  }
  if (command === 'revise') {
    const lines = readLines(required('--answers'))
    for (const line of lines) {
      if (!byFingerprint.has(line.id)) fail(`${line.id}：不在清单里`)
      state[line.id] = applyRevision(byFingerprint.get(line.id), state[line.id], line)
    }
    save()
    console.log(JSON.stringify({ revised: lines.length }))
    return
  }
  if (command === 'recheck') {
    let reopened = 0
    for (const entry of queue.items) {
      const next = reopenContext(entry, state[entry.fingerprint])
      if (next) { state[entry.fingerprint] = next; reopened += 1 }
    }
    save()
    console.log(JSON.stringify({ reopened }))
    return
  }
  if (command === 'facets') {
    const lines = queue.items.filter(entry => state[entry.fingerprint].facet && `grammar-fill.${state[entry.fingerprint].facet.replace(/^grammar-fill\./, '')}` !== entry.facetKey
      && state[entry.fingerprint].rounds.some((round, index) => index % 2 === 1 && round.correct)).map(entry => {
      const { before, hint, after } = entry.stages.at(-1).stem
      return JSON.stringify({ id: entry.fingerprint, text: `${before}【${entry.answers[0]}】${hint ? ` (${hint})` : ''}${after}` })
    })
    writeFileSync(required('--out'), lines.map(line => `${line}\n`).join(''))
    console.log(JSON.stringify({ facets: lines.length }))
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
