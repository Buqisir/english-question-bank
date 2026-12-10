#!/usr/bin/env node
// 獭獭词典判义（第 4 期）：近邻先判，剩下的交导题 Agent，判完经导题接口写回。
// 每份卷发布后在导题流程里跑一次（fast-import 走查之后），每日由云端定时任务跑 daily 兜底。
//
//   sense-judge.mjs run <paperId> [--work DIR] [--dry-run]   取待判清单 → 近邻/单义项写回 → 出 Agent 题包
//   sense-judge.mjs apply <work> [--max-rows M]                把 Agent 的答案写回（最多 M 处），并把新判的并进近邻样本库
//   sense-judge.mjs daily [--max N] [--max-rows M]             有待判的卷逐份 run（一次一份，卷之间停 3 秒；最多 N 卷、写回 M 处）
//   sense-judge.mjs review [--count 50]                        抽近邻/单义项判过的处出复核题包（不给出近邻的答案）
//   sense-judge.mjs review-apply <work>                        对比复核结果；不达标就停用近邻
//
// Agent 题包 packet.ndjson 每行 { idx, sentence（目标词用【】标出）, entries: [{ entryId, headword, senses }] }，
// 答案 answers.ndjson 每行 { idx, pick: senseId | "NONE" | "UNSURE", newSense?: { pos, glossZh }, note? }。
// NONE 的行不写回，进 new-senses.ndjson 交 Medium 复核（同 dict-update）。
//
// 环境：EQB_SENSE_BASE（默认 https://eqbank.cc）、EQB_WALK_USERNAME（默认 agent-cloud）、EQBANK_AGENT_CLOUD_PASSWORD、
// OTTER_SENSE_LIBRARY（样本库目录，默认 /mnt/project-files/otter-dictionary/sense-library；没有就跳过近邻、全交 Agent）、
// OTTER_SENSE_PYTHON（默认 python3，需装 requirements.txt）。
// 写回是生产写入：只有 Owner 授权后才在导题流程和定时任务里启用（2026-12-10 线程「提速判义并收录超纲词」）。
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const BASE = process.env.EQB_SENSE_BASE || 'https://eqbank.cc'
const LIBRARY = process.env.OTTER_SENSE_LIBRARY || '/mnt/project-files/otter-dictionary/sense-library'
const PYTHON = process.env.OTTER_SENSE_PYTHON || 'python3'
const RULES = { neighbor: 'neighbor-b-v1', 'single-sense': 'single-sense-v1', agent: 'agent-v1' }
const REVIEW_MIN_AGREEMENT = 0.95
const REVIEW_MIN_MINORITY_AGREEMENT = 0.90
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const say = line => process.stderr.write(`${line}\n`)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const readLines = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(line => line.trim()).map(JSON.parse) : []
const writeLines = (file, rows) => writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''))

let cookie = ''
async function login() {
  if (!process.env.EQBANK_AGENT_CLOUD_PASSWORD) throw new Error('没有 EQBANK_AGENT_CLOUD_PASSWORD，这台机器不能写回判义')
  let response
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    response = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: process.env.EQB_WALK_USERNAME || 'agent-cloud', password: process.env.EQBANK_AGENT_CLOUD_PASSWORD }) })
    if (![502, 503, 504].includes(response.status) || attempt === 6) break
    say(`登录 HTTP ${response.status}，站点可能在部署，${attempt * 30} 秒后重试`)
    await sleep(attempt * 30_000)
  }
  if (response.status !== 200) throw new Error(`登录失败：HTTP ${response.status}`)
  cookie = response.headers.getSetCookie().map(entry => entry.split(';')[0]).join('; ')
}

// 单次接口往返超过 30 秒就记下：daily 看到后停手，不接着压一个变慢的站点。
let slowSeen = false

async function api(method, url, body) {
  if (!cookie) await login()
  const started = Date.now()
  const response = await fetch(`${BASE}${url}`, { method, headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120_000) })
  const payload = await response.json().catch(() => ({}))
  if (Date.now() - started > 30_000) slowSeen = true
  if (!response.ok) throw Object.assign(new Error(`${method} ${url} HTTP ${response.status}：${payload.error ?? ''}`), { status: response.status })
  return payload
}

const anchorOf = row => ({ paperId: row.paperId, blockKey: row.blockKey, sentence: row.sentence, start: row.start, end: row.end,
  blockHash: row.blockHash, surface: row.surface })

// 发出过的写回行数（含被拒收、半路出错的批次）：每日上限按它算，不按服务端接受数算。
let rowsSent = 0
async function writeBack(source, rows, { dryRun }) {
  if (!rows.length) return { accepted: 0, rejected: [] }
  rowsSent += rows.length
  if (dryRun) return { accepted: 0, rejected: [], dryRun: rows.length }
  let accepted = 0
  const rejected = []
  for (let at = 0; at < rows.length; at += 1000) {
    const result = await api('POST', '/api/paper-dictionary/sense-annotations', { source, ruleVersion: RULES[source],
      rows: rows.slice(at, at + 1000).map(row => ({ ...anchorOf(row), entryId: row.entryId, senseId: row.senseId })) })
    accepted += result.accepted
    rejected.push(...result.rejected)
  }
  return { accepted, rejected }
}

export function markSentence(item) {
  const points = [...(item.sentenceText ?? '')]
  return `${points.slice(0, item.start).join('')}【${points.slice(item.start, item.end).join('')}】${points.slice(item.end).join('')}`
}

// The library's most common sense per entry, to tell "minority" senses apart in the review.
function libraryMajority() {
  const manifestPath = path.join(LIBRARY, 'manifest.json')
  if (!existsSync(manifestPath)) return new Map()
  const counts = new Map()
  for (const shard of readJson(manifestPath).shards) {
    for (const row of readLines(path.join(LIBRARY, shard.meta))) {
      const entry = counts.get(row.e) ?? new Map()
      entry.set(row.s, (entry.get(row.s) ?? 0) + 1)
      counts.set(row.e, entry)
    }
  }
  return new Map([...counts].map(([entry, senses]) => [entry, [...senses].sort((a, b) => b[1] - a[1])[0][0]]))
}

async function run(paperId, { work, dryRun = false, rowBudget = Infinity } = {}) {
  const dir = work ?? mkdtempSync(path.join(tmpdir(), `otter-sense-${paperId}-`))
  mkdirSync(dir, { recursive: true })
  const queue = await api('GET', `/api/paper-dictionary/sense-queue/${encodeURIComponent(paperId)}`)
  writeFileSync(path.join(dir, 'queue.json'), JSON.stringify(queue))
  const picksFile = path.join(dir, 'picks.json')
  const library = existsSync(path.join(LIBRARY, 'manifest.json')) ? ['--library', LIBRARY] : []
  if (!library.length) say(`没有近邻样本库（${LIBRARY}），近邻跳过，单义项照判，其余全交 Agent`)
  execFileSync(PYTHON, [path.join(here, 'neighbor.py'), 'judge', '--queue', path.join(dir, 'queue.json'), ...library, '--out', picksFile],
    { stdio: ['ignore', 'inherit', 'inherit'] })
  const judged = readJson(picksFile)
  // 写回上限：超出的近邻/单义项结果不写，留在待判里明天再判。
  const picks = judged.picks.slice(0, Math.max(0, rowBudget))
  const { rest } = judged
  const written = {}
  for (const source of ['single-sense', 'neighbor']) {
    const rows = picks.filter(pick => pick.source === source)
    written[source] = await writeBack(source, rows, { dryRun })
    // Ledger for the daily review sample (no sentence text: the review re-reads it from the queue file).
    if (!dryRun && existsSync(LIBRARY)) {
      appendFileSync(path.join(LIBRARY, 'picks-ledger.ndjson'), rows.map(row => JSON.stringify({
        at: new Date().toISOString(), paperId, source, entryId: row.entryId, senseId: row.senseId, anchor: anchorOf(row),
        sentenceText: queue.items.find(item => item.blockKey === row.blockKey && item.sentence === row.sentence
          && item.start === row.start && item.end === row.end)?.sentenceText ?? null })).join('\n') + (rows.length ? '\n' : ''))
    }
  }
  const packet = rest.map(i => queue.items[i]).filter(item => item.inBudget).map((item, idx) => ({
    idx, ...anchorOf(item), sentenceText: item.sentenceText, sentence: markSentence(item), tier: queue.paper.tier,
    entries: item.candidates.map(entryId => ({ entryId, headword: queue.entries[entryId]?.headword ?? null,
      senses: (queue.entries[entryId]?.senses ?? []).filter(sense => !sense.folded) })),
  }))
  writeLines(path.join(dir, 'packet.ndjson'), packet)
  const summary = { paperId, work: dir, tier: queue.paper.tier, pending: queue.items.length,
    singleSense: written['single-sense'], neighbor: written.neighbor, agentPacket: packet.length,
    outOfBudget: rest.length - packet.length }
  writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2))
  say(`${paperId}：待判 ${summary.pending} 处，单义项 ${picks.filter(p => p.source === 'single-sense').length}，`
    + `近邻 ${picks.filter(p => p.source === 'neighbor').length}，交 Agent ${packet.length}，预算外留待以后 ${summary.outOfBudget}`)
  if (packet.length) say(`Agent 判 ${path.join(dir, 'packet.ndjson')}，答案写 ${path.join(dir, 'answers.ndjson')}，再跑 sense-judge.mjs apply ${dir}`)
  return summary
}

async function apply(dir, { dryRun = false, maxRows = 5000 } = {}) {
  if (!Number.isInteger(maxRows) || maxRows < 0 || maxRows > 5000) throw new Error('--max-rows 要是 0 到 5000 的整数')
  const packet = readLines(path.join(dir, 'packet.ndjson'))
  const answers = readLines(path.join(dir, 'answers.ndjson'))
  const byIdx = new Map(packet.map(item => [item.idx, item]))
  const rows = []
  const newSenses = []
  for (const answer of answers) {
    const item = byIdx.get(answer.idx)
    if (!item) throw new Error(`答案 idx ${answer.idx} 不在题包里`)
    if (answer.pick === 'NONE') { newSenses.push({ ...answer, item }); continue }
    if (answer.pick === 'UNSURE') continue
    const entry = item.entries.find(candidate => candidate.senses.some(sense => sense.senseId === answer.pick))
    if (!entry) throw new Error(`答案 idx ${answer.idx} 的 ${answer.pick} 不是这一处候选词条的义项`)
    rows.push({ ...anchorOf(item), entryId: entry.entryId, senseId: answer.pick, sentenceText: item.sentenceText })
  }
  // 超出额度的答案存进 deferred.ndjson，下次用同一目录 apply 时不必重判。
  const deferred = rows.splice(maxRows)
  writeLines(path.join(dir, 'deferred.ndjson'), deferred)
  if (deferred.length) say(`只写回前 ${maxRows} 处，其余 ${deferred.length} 处存进 ${path.join(dir, 'deferred.ndjson')}，留待以后`)
  const result = await writeBack('agent', rows, { dryRun })
  writeLines(path.join(dir, 'new-senses.ndjson'), newSenses)
  const rejected = new Set(result.rejected.map(item => JSON.stringify(anchorOf(item.row))))
  const accepted = rows.filter(row => !rejected.has(JSON.stringify(anchorOf(row))))
  if (!dryRun && accepted.length && existsSync(path.join(LIBRARY, 'manifest.json'))) {
    const file = path.join(dir, 'agent-rows.ndjson')
    writeLines(file, accepted)
    execFileSync(PYTHON, [path.join(here, 'neighbor.py'), 'add', '--rows', file, '--library', LIBRARY, '--source', 'agent'],
      { stdio: ['ignore', 'inherit', 'inherit'] })
  }
  say(`写回 ${result.accepted} 处，拒收 ${result.rejected.length} 处，待补新义 ${newSenses.length} 处（${path.join(dir, 'new-senses.ndjson')}，交 Medium 复核）`)
  return { accepted: result.accepted, rejected: result.rejected.length, newSenses: newSenses.length }
}

// Owner 2026-12-10 07:40 PT 定的上限：每轮 ≤20 卷、≤5000 处，串行，5xx 或变慢即停。
async function daily({ max = 20, maxRows = 5000, dryRun = false } = {}) {
  if (!Number.isInteger(max) || max < 1 || max > 20) throw new Error('--max 要是 1 到 20 的整数')
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 5000) throw new Error('--max-rows 要是 1 到 5000 的整数')
  const { papers } = await api('GET', '/api/paper-dictionary/sense-queue')
  const sentBefore = rowsSent
  const left = () => maxRows - (rowsSent - sentBefore)
  const todo = papers.filter(paper => paper.pending > 0).slice(0, max)
  const results = []
  for (const paper of todo) {
    if (left() <= 0) { say(`已发出 ${maxRows} 处写回，今天到此为止`); break }
    try {
      results.push(await run(paper.paperId, { dryRun, rowBudget: left() }))
    } catch (error) {
      say(`${paper.paperId} 失败：${error.message}`)
      results.push({ paperId: paper.paperId, error: error.message })
      // 服务端出错（5xx）就停下，不接着压生产。
      if (error.status >= 500) { say('服务端 5xx，今天到此为止'); break }
      // 没有状态码（超时中断、断网）也停：不知道站点怎样了。
      if (!error.status) { say('接口没有回应（超时或断网），今天到此为止'); break }
    }
    if (slowSeen) { say('接口单次超过 30 秒，站点变慢，今天到此为止'); break }
    await sleep(3000)
  }
  // rowsLeft 留给当天 Agent 题包的写回（apply --max-rows）。
  console.log(JSON.stringify({ papers: todo.length, rowsLeft: Math.max(0, left()), results }, null, 2))
}

function review({ count = 50, work } = {}) {
  const ledger = readLines(path.join(LIBRARY, 'picks-ledger.ndjson')).filter(row => row.sentenceText)
  const reviewed = new Set(readLines(path.join(LIBRARY, 'review-ledger.ndjson')).map(row => JSON.stringify(row.anchor)))
  const open = ledger.filter(row => !reviewed.has(JSON.stringify(row.anchor)))
  const sample = []
  for (let i = 0; i < open.length && sample.length < count; i += Math.max(1, Math.floor(open.length / count))) sample.push(open[i])
  const dir = work ?? mkdtempSync(path.join(tmpdir(), 'otter-sense-review-'))
  const queueEntries = senseCatalog()
  writeLines(path.join(dir, 'packet.ndjson'), sample.map((row, idx) => ({ idx, ...row.anchor, sentenceText: row.sentenceText,
    sentence: markSentence({ ...row.anchor, sentenceText: row.sentenceText }),
    entries: [{ entryId: row.entryId, headword: queueEntries.get(row.entryId)?.headword ?? null,
      senses: (queueEntries.get(row.entryId)?.senses ?? []).filter(sense => !sense.folded) }] })))
  writeLines(path.join(dir, 'review-key.ndjson'), sample.map((row, idx) => ({ idx, ...row })))
  say(`复核题包 ${path.join(dir, 'packet.ndjson')}（${sample.length} 处，不含近邻答案）；Agent 答完写 answers.ndjson，再跑 review-apply ${dir}`)
  return dir
}

function senseCatalog() {
  const dir = path.join(here, '..', '..', '..', 'server', 'paper-dictionary', 'otter-data', 'entries')
  return new Map(readdirSync(dir).filter(name => name.endsWith('.json')).map(name => {
    const entry = readJson(path.join(dir, name))
    return [entry.entryId, { headword: entry.headword, senses: (entry.senses ?? []).map(({ senseId, pos, glossZh, folded }) =>
      ({ senseId, pos, glossZh, folded: Boolean(folded) })) }]
  }))
}

export function reviewVerdict(key, answers, majority) {
  const byIdx = new Map(answers.map(answer => [answer.idx, answer.pick]))
  const scored = key.filter(row => byIdx.has(row.idx) && !['UNSURE'].includes(byIdx.get(row.idx)))
  const agree = scored.filter(row => byIdx.get(row.idx) === row.senseId)
  const minority = scored.filter(row => byIdx.get(row.idx) !== majority.get(row.entryId))
  const minorityAgree = minority.filter(row => byIdx.get(row.idx) === row.senseId)
  const rate = scored.length ? agree.length / scored.length : null
  const minorityRate = minority.length ? minorityAgree.length / minority.length : null
  const bySource = Object.fromEntries(['neighbor', 'single-sense'].map(source => {
    const rows = scored.filter(row => row.source === source)
    return [source, { n: rows.length, agree: rows.filter(row => byIdx.get(row.idx) === row.senseId).length }]
  }))
  const stop = (rate !== null && rate < REVIEW_MIN_AGREEMENT) || (minority.length >= 10 && minorityRate < REVIEW_MIN_MINORITY_AGREEMENT)
  return { scored: scored.length, agreement: rate, minority: minority.length, minorityAgreement: minorityRate, bySource, stop }
}

function reviewApply(dir) {
  const key = readLines(path.join(dir, 'review-key.ndjson'))
  const answers = readLines(path.join(dir, 'answers.ndjson'))
  const verdict = reviewVerdict(key, answers, libraryMajority())
  appendFileSync(path.join(LIBRARY, 'review-ledger.ndjson'), key.map(row => JSON.stringify({ at: new Date().toISOString(),
    anchor: row.anchor, source: row.source, picked: row.senseId, reviewed: answers.find(answer => answer.idx === row.idx)?.pick ?? null }))
    .join('\n') + (key.length ? '\n' : ''))
  appendFileSync(path.join(LIBRARY, 'review-results.ndjson'), JSON.stringify({ at: new Date().toISOString(), ...verdict }) + '\n')
  if (verdict.stop) {
    const manifestPath = path.join(LIBRARY, 'manifest.json')
    const manifest = readJson(manifestPath)
    manifest.disabled = true
    manifest.disabledReason = `复核一致率 ${verdict.agreement}，少数义项 ${verdict.minorityAgreement}（${new Date().toISOString()}）`
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
    say(`近邻已停用：${manifest.disabledReason}。请告诉规划线程「规划獭獭词典与卷子词汇联动」。`)
  }
  console.log(JSON.stringify(verdict, null, 2))
  return verdict
}

const option = (args, name, fallback) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : fallback
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, target, ...rest] = process.argv.slice(2)
  const args = [target, ...rest]
  const dryRun = args.includes('--dry-run')
  const main = {
    run: () => run(target, { work: option(args, '--work'), dryRun }),
    apply: () => apply(target, { dryRun, maxRows: Number(option(args, '--max-rows', 5000)) }),
    daily: () => daily({ max: Number(option(args, '--max', 20)), maxRows: Number(option(args, '--max-rows', 5000)), dryRun }),
    review: () => review({ count: Number(option(args, '--count', 50)) }),
    'review-apply': () => reviewApply(target),
  }[command]
  if (!main) {
    say('用法：sense-judge.mjs run <paperId> | apply <work> [--max-rows M] | daily [--max N] [--max-rows M] | review [--count 50] | review-apply <work>（可加 --dry-run 不写回）')
    process.exit(2)
  }
  Promise.resolve().then(main).catch(error => { say(error.message); process.exit(1) })
}
