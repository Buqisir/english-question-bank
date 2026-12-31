#!/usr/bin/env node
// 獭獭词典判义（第 4 期）：近邻先判，剩下的交导题 Agent，判完经导题接口写回。
// 每份卷发布后在导题流程里跑一次（fast-import 走查之后），每日由云端定时任务跑 daily 兜底。
//
//   sense-judge.mjs run <paperId> [--work DIR] [--dry-run]   取待判清单 → 近邻/单义项写回 → 出 Agent 题包
//   sense-judge.mjs apply <work> [--max-rows M]                把 Agent 的答案写回（最多 M 处），并把新判的并进近邻样本库
//         改判已有判断另要 --allow-rejudge --rule-version <名字>，先有 Owner 批准
//   sense-judge.mjs open-names / open-names-settle / open-names-write  每日判义里的人名、地名、缩写另外两人盲判（openNames.mjs）
//   sense-judge.mjs open-plan / open-read / open-pack            按「线上还空着的实词」每日判义，只判不写（openPlaces.mjs）
//   sense-judge.mjs daily [--max N] [--max-rows M] [--max-auto A]  逐份 run（一次一份，卷之间停 3 秒；最多 N 卷、写回 M 处，近邻+单义项最多 A 处）
//   sense-judge.mjs review [--count 50] [--minority N] [--source neighbor|single-sense]  抽近邻（或单义项直判）判过的处出复核题包（不给出答案；少数义项至少 N 处）
//   sense-judge.mjs review-apply <work>                        对比复核作答，不一致的出盲裁题包
//   sense-judge.mjs review-settle <work>                       按裁决算错误率，只记账，不停用也不启用
//   sense-judge.mjs review-decide [--reenable]                 当天所有复核结算完后跑一次：按 7 天滚动决定近邻/Agent 停不停；--reenable 达标时重新启用
//   sense-judge.mjs agent-pack <work...> [--max-rows 1500] [--tier gaokao|mock|all] 把当天 daily 出的真题 Agent 题包并成一包：跳过虚词名单，同词条合组、义项只列一次
//   sense-judge.mjs agent-review [--count 30] [--since ISO]    抽 Agent 写回的处出盲审题包（作答交新起的子代理），再走 review-apply / review-settle
//
// Agent 题包 packet.ndjson 每行 { idx, marked（目标词用【】标出的句子）, sentence（句号，整数锚点）, start, end, ..., entries: [{ entryId, headword, senses }] }，
// 答案 answers.ndjson 每行 { idx, pick: senseId | "NONE" | "UNSURE", newSense?: { pos, glossZh }, note? }。
// NONE 的行不写回，进 new-senses.ndjson 交 Medium 复核（同 dict-update）。
//
// 环境：EQB_SENSE_BASE（默认 https://eqbank.cc）、EQB_WALK_USERNAME（默认 agent-cloud）、EQBANK_AGENT_CLOUD_PASSWORD、
// OTTER_SENSE_LIBRARY（样本库目录，默认 /mnt/project-files/otter-dictionary/sense-library；没有就跳过近邻、全交 Agent）、
// OTTER_SENSE_PYTHON（默认 python3，需装 requirements.txt）。
// 写回是生产写入：只有 Owner 授权后才在导题流程和定时任务里启用（2026-12-10 线程「提速判义并收录超纲词」）。
import { cloudSecret } from '../../lib/cloudEnv.mjs'
import { fetchThroughDeploy } from '../../lib/serverYielding.mjs'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { OPEN_SETTLED_FILE, OPEN_WAITING_FILE, dropWaiting, filledPlaces, openBooks, openPlan, placeKey, settleBooks, stillPending, stillWaiting } from './openPlaces.mjs'
import { OPEN_NAMES_FILE, latestNames, nameBatches, nameItems, nameRow, nameSheet, nameWords, settleNames, writtenNames } from './openNames.mjs'
import { blankLeak, lemmaTable } from './blankLeak.mjs'
import { formAltsOf, formMatches } from '../../../shared/paper-dictionary/formOnlySenseMatch.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const BASE = process.env.EQB_SENSE_BASE || 'https://eqbank.cc'
const LIBRARY = process.env.OTTER_SENSE_LIBRARY || '/mnt/project-files/otter-dictionary/sense-library'
const PYTHON = process.env.OTTER_SENSE_PYTHON || 'python3'
const RULES = { neighbor: 'neighbor-d-v1', 'single-sense': 'single-sense-v1', agent: 'agent-v1' }
// 改判（把已有判断换成另一个义项）要单独放行：接口默认退回 alreadyJudged，只有 apply --allow-rejudge 才带标记，
// 而且必须同时给一个自己的规则版本号（--rule-version），改过的行才能整批找出来、整批恢复。
export function rejudgeOptions(argv) {
  const at = argv.indexOf('--rule-version')
  const ruleVersion = at === -1 ? null : argv[at + 1]
  const allowRejudge = argv.includes('--allow-rejudge')
  if (at !== -1 && !/^[a-z0-9]+(-[a-z0-9]+)+$/.test(ruleVersion ?? '')) throw new Error(`--rule-version ${ruleVersion ?? ''} 不对：小写字母、数字和连字符`)
  if (allowRejudge && !ruleVersion) throw new Error('--allow-rejudge 要同时给 --rule-version')
  if (allowRejudge && Object.values(RULES).includes(ruleVersion)) throw new Error(`改判不能用日常的规则版本号 ${ruleVersion}`)
  if ((allowRejudge && argv[2] !== 'apply') || (ruleVersion && !['apply', 'open-names-write'].includes(argv[2]))) throw new Error('--allow-rejudge 只能用在 apply，--rule-version 只能用在 apply 和 open-names-write')
  return { allowRejudge, ruleVersion }
}
const REJUDGE = rejudgeOptions(process.argv)
export const annotationBody = (source, rows, { allowRejudge, ruleVersion } = REJUDGE) => ({ source, ruleVersion: ruleVersion ?? RULES[source],
  ...(allowRejudge || (rows.length && rows.every(row => row.staleSense)) ? { allowRejudge: true } : {}),
  rows: rows.map(row => ({ ...anchorOf(row), entryId: row.entryId, senseId: row.senseId, ...(row.staleSense ? { staleSense: row.staleSense } : {}) })) })
// 服务端真收下的行：发出去的减去被退回的。记抽查账、进样本库都只按它。
export function acceptedRows(sent, rejected) {
  const back = new Set(rejected.map(item => JSON.stringify(anchorOf(item.row))))
  return sent.filter(row => !back.has(JSON.stringify(anchorOf(row))))
}
// 新写 / 改判 / 相同（接口 12-23 起分开回；旧接口不回就不加）。
const WRITE_KINDS = ['added', 'rejudged', 'same']
const addKinds = (into, result) => { for (const kind of WRITE_KINDS) if (Number.isInteger(result[kind])) into[kind] = (into[kind] ?? 0) + result[kind]; return into }
const REVIEW_MIN_AGREEMENT = 0.95
const REVIEW_MIN_MINORITY_AGREEMENT = 0.90
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const say = line => process.stderr.write(`${line}\n`)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const readLines = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(line => line.trim()).map(JSON.parse) : []
const writeLines = (file, rows) => writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''))

let cookie = ''
async function login() {
  if (!cloudSecret('EQBANK_AGENT_CLOUD_PASSWORD')) throw new Error('没有 EQBANK_AGENT_CLOUD_PASSWORD，这台机器不能写回判义')
  let response
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    response = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: process.env.EQB_WALK_USERNAME || 'agent-cloud', password: cloudSecret('EQBANK_AGENT_CLOUD_PASSWORD') }) })
    if (![502, 503, 504].includes(response.status) || attempt === 6) break
    say(`登录 HTTP ${response.status}，站点可能在部署，${attempt * 30} 秒后重试`)
    await sleep(attempt * 30_000)
  }
  if (response.status !== 200) throw new Error(`登录失败：HTTP ${response.status}`)
  cookie = response.headers.getSetCookie().map(entry => entry.split(';')[0]).join('; ')
}

// 单次接口往返超过 30 秒就记下：daily 看到后停手，不接着压一个变慢的站点。
let slowSeen = false
// 最近一次请求到拿到响应头的毫秒数（近似服务端处理时间 + 往返），短语题包按它停手。
let lastHeaderMs = 0
let lastBodyBytes = 0
// 服务端进程启动时间（判义接口的 x-eqb-started-at 响应头，指导验收 12-21）：刚重启时页缓存是冷的，第一批读写会慢。
let serverStartedAt = null
// 重启后 5 分钟内碰到超时线（读头 >1 s、单块写 >15 s）：先等 2 分钟重试一次，再超线才停。
export const RESTART_GRACE_MS = 5 * 60_000
export const RESTART_RETRY_WAIT_MS = 2 * 60_000
export function justRestarted(startedAt, now = Date.now()) {
  const at = Date.parse(startedAt ?? '')
  return Number.isFinite(at) && now - at >= 0 && now - at < RESTART_GRACE_MS
}

// 停写标记（指导验收 12-21）：样本库目录里有 stop-writing.json（{ at, reason }）时，不发写回、也不读题，等到文件被人删掉。
// 等 Owner 点头或碰停止线时由人写上，脚本只看不删。不靠进程状态：暂停的进程被别的脚本放行、重启后，一样发不出请求。
export const STOP_FILE = 'stop-writing.json'
export async function waitStopFile({ file = path.join(LIBRARY, STOP_FILE), pause = sleep } = {}) {
  let told = false
  while (existsSync(file)) {
    if (!told) say(`停写标记在（${file}）：${readFileSync(file, 'utf8').trim()}，不读不写，等它被删掉`)
    told = true
    await pause(5_000)
  }
  if (told) say('停写标记已删，接着跑')
  return told
}

const isJudgingUrl = url => /\/api\/paper-dictionary\/(sense-|name-marks)/.test(url)
async function api(method, url, body, { restartRetry = CONCENTRATED } = {}) {
  if (isJudgingUrl(url)) await waitStopFile()
  if (HOLD_WRITES && method !== 'GET' && url.includes('/api/paper-dictionary/')) throw new Error(`--hold-writes 下不许写生产：${method} ${url}`)
  if (!cookie) await login()
  let started = 0
  const response = await fetchThroughDeploy(async () => {
    // 等部署可能等上 25 分钟，重发前再看一眼停写标记。
    if (isJudgingUrl(url)) {
      await waitStopFile()
      if (CONCENTRATED && method !== 'GET') await waitQuietWindow()
    }
    started = Date.now() // 等网站更新的时间不算进响应耗时
    return fetch(`${BASE}${url}`, { method, headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120_000) })
  })
  lastHeaderMs = Date.now() - started
  serverStartedAt = response.headers.get('x-eqb-started-at') ?? serverStartedAt
  const text = await response.text().catch(() => '')
  lastBodyBytes = Buffer.byteLength(text)
  let payload = {}
  try { payload = JSON.parse(text) } catch { /* 错误页或空回包：按状态码处理 */ }
  if (Date.now() - started > 30_000) slowSeen = true
  // 集中判：刚重启的服务端回 503（词典还在加载）时等 2 分钟重试一次（12-21 10:32 PT 部署时写回撞上一次）。
  // 503 的回包也带启动时间头，所以这里看到的是新进程的时间；503 不会写进任何行，重发是安全的。
  if (response.status === 503 && restartRetry && justRestarted(serverStartedAt)) {
    say(`${method} ${url} HTTP 503，服务端 ${serverStartedAt} 刚重启，等 2 分钟重试一次`)
    await sleep(RESTART_RETRY_WAIT_MS)
    // 重发前照样守停写/自检窗口；读卷重试也记进读题账本。
    if (method === 'GET') {
      const paper = /\/sense-queue\/([^/?]+)/.exec(url)?.[1]
      if (paper && !(await takeQueueRead(decodeURIComponent(paper)))) throw queueReadsExhausted()
    } else await waitQuietWindow()
    return api(method, url, body, { restartRetry: false })
  }
  if (!response.ok) throw Object.assign(new Error(`${method} ${url} HTTP ${response.status}：${payload.error ?? ''}`), { status: response.status })
  return payload
}

const anchorOf = row => ({ paperId: row.paperId, blockKey: row.blockKey, sentence: row.sentence, start: row.start, end: row.end,
  blockHash: row.blockHash, surface: row.surface })

// 发出过的写回行数（含被拒收、半路出错的批次）：每日上限按它算，不按服务端接受数算。
let rowsSent = 0
async function writeBack(source, rows, { dryRun }) {
  if (!rows.length) return { accepted: 0, rejected: [] }
  // 最后一道：任何来源都不写撤下的义项，也不写并进别的词条的旧词条。
  const withdrawn = rows.find(row => senseMoves().has(row.senseId))
  if (withdrawn) throw new Error(`${source} 要写撤下的义项 ${withdrawn.senseId}（sense-moves.json），整批不发`)
  const redirected = rows.find(row => entryRedirectTable().has(row.entryId))
  if (redirected) throw new Error(`${source} 要写并掉的旧词条 ${redirected.entryId}（entry-redirects.json），整批不发`)
  if (HOLD_WRITES) return { accepted: 0, rejected: [], heldBack: rows.length, sent: rows }
  rowsSent += rows.length
  if (dryRun) return { accepted: 0, rejected: [], dryRun: rows.length }
  if (CONCENTRATED) return writeBackConcentrated(source, rows)
  // 先记账再发：当天（PT）发出的总行数由代码自己扣，不靠人传数（Owner 上限每天 ≤5000）。
  appendFileSync(path.join(LIBRARY, 'sent-ledger.ndjson'),
    JSON.stringify({ at: new Date().toISOString(), day: ptDay(), source, rows: rows.length }) + '\n')
  let accepted = 0
  const kinds = {}
  const rejected = []
  for (const chunk of splitStale(rows).flatMap(part => slices(part, 1000))) {
    const result = await api('POST', '/api/paper-dictionary/sense-annotations', annotationBody(source, chunk))
    addKinds(kinds, result)
    accepted += result.accepted
    rejected.push(...result.rejected)
  }
  // 出问题也先返回：调用方记完账本、样本库（已被接受的行确实进了生产）再调 failWriteBack 抛错。
  return { accepted, rejected, kinds, problem: writeBackProblem(source, rows.length, accepted, rejected) }
}

// 服务端默认不改已有判断（alreadyJudged），义项相同也不更新来源。要重判的处（staleSense，BUB-604）本来就有旧判，
// 只有它们单独成批（annotationBody 给这种批带 allowRejudge），服务端只替换那一条旧判；混在一批里会让别的行也能改判。
export const splitStale = rows => [rows.filter(row => !row.staleSense), rows.filter(row => row.staleSense)]
const slices = (rows, size) => Array.from({ length: Math.ceil(rows.length / size) }, (_, at) => rows.slice(at * size, (at + 1) * size))

const failWriteBack = result => {
  if (result.problem) throw Object.assign(new Error(result.problem), { writeBack: true })
}

// 写回硬检查：任何一路提交了却 0 接受，或拒收超过 5%，就以失败结束，原因（服务端 reason 计数）写进错误。
// 12-13 Agent 一路因锚点被覆盖整批被拒 incomplete，之前只打印「拒收 N 处」、任务照常算跑完。
export function writeBackProblem(source, sent, accepted, rejected) {
  if (!sent) return null
  const reasons = {}
  for (const item of rejected) reasons[item.reason ?? 'unknown'] = (reasons[item.reason ?? 'unknown'] ?? 0) + 1
  const detail = Object.entries(reasons).map(([reason, count]) => `${reason} ${count}`).join('，') || '无拒收原因'
  if (!Number.isFinite(accepted)) return `写回失败：${source} 提交 ${sent} 处、服务端没回接受数（${detail}）`
  if (accepted === 0) return `写回失败：${source} 提交 ${sent} 处、接受 0 处（${detail}）`
  if (rejected.length / sent > 0.05) return `写回失败：${source} 提交 ${sent} 处、拒收 ${rejected.length} 处，超过 5%（${detail}）`
  return null
}

// 撤下的同形混入义项（BUB-561）：sense-moves.json 的 moves 表 12-10 就定了撤下 feeling#s6（应是 feel#s1）这类义项，
// 多数还在词条里。判义这边只读这张表，不另写名单：题包不列；选到有去处的写去处，选到 null（没有去处）的不写、交 Agent；
// 去处是短语词条的当 null（位置跨度对不上）；去处词条不在这一处的候选里就不写，计数 movedNoCandidate。
export function resolveMoves(moves, isPhrase = () => false) {
  const out = new Map()
  for (const from of Object.keys(moves)) {
    let to = moves[from]
    for (let hops = 0; to && Object.hasOwn(moves, to); hops += 1) {
      if (hops > 10) throw new Error(`sense-moves 的 ${from} 绕成了圈`)
      to = moves[to]
    }
    out.set(from, to && !isPhrase(to.split('#')[0]) ? to : null)
  }
  return out
}
let finalTable = null
function senseFinal() {
  return finalTable ??= process.env.OTTER_SENSE_FINAL ? readJson(process.env.OTTER_SENSE_FINAL) : { glosses: {}, merges: {} }
}
// 题面用定稿释义盖掉旧释义，cue（分辨标志）一起给作答的看；义项 id 不变。
export function withFinalGlosses(item, final = senseFinal()) {
  const merged = new Map(Object.values(final.merges).map(({ to, glossZh }) => [to, { glossZh }]))
  return { ...item, entries: item.entries.map(entry => ({ ...entry, senses: entry.senses.map(sense => {
    const next = final.glosses[sense.senseId] ?? merged.get(sense.senseId)
    return next ? { ...sense, glossZh: next.cue ? `${next.glossZh}〔看：${next.cue}〕` : next.glossZh } : sense
  }) })) }
}
let movesTable = null
export function senseMoves() {
  if (movesTable) return movesTable
  const data = path.join(here, '..', '..', '..', 'server', 'paper-dictionary', 'otter-data')
  // 近义项定稿（BUB-561）还没进 sense-moves.json 时，集中判用 OTTER_SENSE_FINAL 指到定稿文件，被并的义项一样当撤下处理。
  const moves = { ...readJson(path.join(data, 'sense-moves.json')).moves,
    ...Object.fromEntries(Object.entries(senseFinal().merges).map(([from, { to }]) => [from, to])) }
  const rehome = readJson(path.join(data, 'sense-moves.json')).rehome ?? {}
  const redirects = entryRedirectTable()
  const redirectedSenses = {}
  const targets = new Set(Object.values(moves).filter(Boolean).map(senseId => senseId.split('#')[0]))
  const phrases = new Set()
  for (const name of readdirSync(path.join(data, 'entries'))) {
    if (!name.endsWith('.json')) continue
    const entry = readJson(path.join(data, 'entries', name))
    if (targets.has(entry.entryId) && entry.kind === 'phrase') phrases.add(entry.entryId)
    // 并掉的旧词条：义项按 rehome 表换成保留词条的，表里没有或是 null 的算没有去处。
    if (redirects.has(entry.entryId)) for (const sense of entry.senses ?? []) redirectedSenses[sense.senseId] = rehome[sense.senseId] ?? null
  }
  movesTable = resolveMoves(moves, entryId => phrases.has(entryId))
  // 旧词条和保留词条同类（短语并短语、拼写并拼写），位置跨度一样，不套「去处是短语就当没有」。
  for (const [from, to] of resolveMoves({ ...moves, ...redirectedSenses })) if (!movesTable.has(from)) movesTable.set(from, to)
  return movesTable
}
let redirectTable = null
// 并进别的词条的旧词条 → 保留词条（entry-redirects.json）。题包可能是并之前出的，候选里还是旧编号。
export function entryRedirectTable() {
  return redirectTable ??= new Map(Object.entries(readJson(path.join(here, '..', '..', '..', 'server', 'paper-dictionary',
    'otter-data', 'entry-redirects.json')).redirects ?? {}).map(([from, { to }]) => [from, to]))
}
// 一处选中的义项 → 能写回的 { senseId } 或 { senseId: null, reason }。candidates 是这一处的候选词条。
export function movedPick(senseId, candidates, moves = senseMoves(), redirects = entryRedirectTable()) {
  if (!moves.has(senseId)) return { senseId }
  const to = moves.get(senseId)
  if (!to) return { senseId: null, reason: 'movedNull' }
  return candidates.some(entryId => (redirects.get(entryId) ?? entryId) === to.split('#')[0]) ? { senseId: to } : { senseId: null, reason: 'movedNoCandidate' }
}
// 样本库和 picks-ledger 的原文件不改，读出来时换成去处；没有去处的保留原样。
export function movedLedgerRow(row, moves = senseMoves()) {
  const to = moves.get(row.senseId)
  return to ? { ...row, senseId: to, entryId: to.split('#')[0] } : row
}
export const withoutMovedSenses = (item, moves = senseMoves()) => ({ ...item,
  entries: item.entries.map(entry => ({ ...entry, senses: entry.senses.filter(sense => !moves.has(sense.senseId)) })) })
// 单义项直判也先换：没有去处、或去处词条不在候选里的，不直判，按原因计数。
export function moveSingleSense(queue, moves = senseMoves()) {
  const counts = {}
  const items = (queue.items ?? []).map(item => {
    if (!item.singleSense) return item
    const { senseId, reason } = movedPick(item.singleSense, item.candidates ?? [], moves)
    if (reason) counts[reason] = (counts[reason] ?? 0) + 1
    return senseId === item.singleSense ? item : { ...item, singleSense: senseId }
  })
  return { queue: { ...queue, items }, counts }
}

// Agent 题包的一行。sentence 是句号（整数锚点，写回要用），加了【】的句子放 marked；
// 两者曾共用 sentence 字段，句号被覆盖成字符串，写回全部被拒（incomplete）。
export function packetItem(item, queue, idx) {
  const hit = formHit(item, queue.entries)
  return withoutMovedSenses({
    idx, ...anchorOf(item), sentenceText: item.sentenceText, marked: markSentence(item), tier: queue.paper.tier,
    // 读队列的时刻：之前写回的短语，队列已经算进去了（见 insideJudgedPhrase）。
    ...(queue.readAt ? { readAt: queue.readAt } : {}),
    // 要重判的处（BUB-604）：现挂的旧义项，和这个词条现在的全部义项编号（答 NONE 时记账用）。
    ...(item.staleSense ? { staleSense: item.staleSense, senseIds: senseIdsOf(queue.entries[item.candidates[0]]) } : {}),
    entries: item.candidates.map(entryId => ({ entryId, headword: queue.entries[entryId]?.headword ?? null,
      senses: judgeSenses(queue.entries[entryId]?.senses) })),
    // 题面标出词形（规划 12-20）：这处就是某个 form，带「仅 form」的义项是它专用的（常作形容词）。
    ...(hit.length ? { formNote: `本处词形 ${hit[0].form}：标「仅 ${hit[0].senseForm}」的义项只用于这个词形${hit[0].senseForm === hit[0].form ? '' : `（${hit[0].form} 是它的另一种拼法）`}（多作形容词），其余义项是原形的用法` } : {}),
  })
}

// 题包行 + Agent 选的义项 → 写回行。锚点不完整就当场报错，不让服务器静默拒收整批。
export function agentRow(item, entryId, senseId) {
  const anchor = anchorOf(item)
  for (const key of ['sentence', 'start', 'end']) {
    if (!Number.isInteger(anchor[key])) throw new Error(`题包 idx ${item.idx} 的 ${key} 不是整数（旧题包？用 queue.json 重建）`)
  }
  return { ...anchor, entryId, senseId, sentenceText: item.sentenceText, ...(item.readAt ? { readAt: item.readAt } : {}), ...(item.rowClass ? { rowClass: item.rowClass } : {}),
    ...(item.optionGroup ? { optionGroup: item.optionGroup, optionGroupSize: item.optionGroupSize } : {}),
    ...(item.staleSense ? { staleSense: item.staleSense } : {}) }
}

// 完形选项按题写（指导验收线程 12-26，取代 12-22 的「四项同进同出」）：每个选项都有明确结论才写这一题，
// 结论是判了义项、没有合适义（两个人都这么判）、没有词条、或按规则不判（虚词、被短语盖住）；还没判、拿不准、漏答的，整题不写。
// 前提是 BUB-594（shared/paper-selection/clozeOption.mjs）：选项的词卡不标「本文」，判过没判过一个样子，缺一项不会漏答案。
// 以后要在选项上恢复「本文」，先回来改这条。判的时候照旧四项一起看，放宽的只是写入。
// 题包里 rowClass 是 cloze-option 的行带 optionGroup（哪一题）和 optionGroupSize（这一题还要有结论的处数）；
// settled 是这包里两个人都判「没有合适义」的处数（optionKey → 处数），和写出的处数加起来要等于它，否则整包不发。
const optionKey = row => row.rowClass === 'cloze-option' ? `${row.paperId}|${row.optionGroup}` : null
export function settledOptions(answers, byIdx) {
  const settled = new Map()
  for (const idx of new Set(answers.filter(answer => answer.pick === 'NONE' && answer.second === 'NONE').map(answer => answer.idx))) {
    const item = byIdx.get(idx)
    // 短语答 NONE 只是放回里面的单词，单词还没判，不算有结论。
    if (item && optionKey(item) && !isPhraseRow(item)) settled.set(optionKey(item), (settled.get(optionKey(item)) ?? 0) + 1)
  }
  return settled
}
export function optionGroupProblem(rows, settled = new Map()) {
  const groups = new Map()
  for (const row of rows) {
    if (row.rowClass !== 'cloze-option') continue
    if (!row.optionGroup || !Number.isInteger(row.optionGroupSize)) return `选项行缺 optionGroup 或 optionGroupSize：${row.paperId} ${row.blockKey}`
    const group = groups.get(optionKey(row)) ?? { size: row.optionGroupSize, count: settled.get(optionKey(row)) ?? 0 }
    if (group.size !== row.optionGroupSize) return `同一题的 optionGroupSize 不一致：${row.paperId} ${row.optionGroup}`
    group.count += 1
    groups.set(optionKey(row), group)
  }
  for (const [key, group] of groups) if (group.count !== group.size) return `选项要每项都有结论才写：${key} 应有 ${group.size} 处，实际 ${group.count} 处`
  return null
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
    for (const line of readLines(path.join(LIBRARY, shard.meta))) {
      const { entryId: e, senseId: s } = movedLedgerRow({ entryId: line.e, senseId: line.s })
      const row = { e, s }
      const entry = counts.get(row.e) ?? new Map()
      entry.set(row.s, (entry.get(row.s) ?? 0) + 1)
      counts.set(row.e, entry)
    }
  }
  return new Map([...counts].map(([entry, senses]) => [entry, [...senses].sort((a, b) => b[1] - a[1])[0][0]]))
}

// 原句去掉这个词以后剩下的英文词数 < 3：上下文不够，自动判义不可靠（选项、答案块里的孤词，如「Excited.」「In a hotel.」）。
export function thinContext(item) {
  const chars = [...(item.sentenceText ?? '')]
  if (!chars.length || !Number.isInteger(item.start) || !Number.isInteger(item.end)) return false
  const rest = `${chars.slice(0, item.start).join('')} ${chars.slice(item.end).join('')}`
  return (rest.match(/[A-Za-z]+/g) ?? []).length < 3
}

// 唯一义项的词性是小词性（规划 12-20，第二批抽样 greetings：唯一义项是 int.，句中是名词「节日问候」）：
// 只有感叹/介词/连词/代词/限定词/助动词义项的单义项词条，不走单义项直判也不走近邻（近邻只能投这一个义项），交 Agent
// （缺义项判 NONE）。三类不拦：①虚词名单（agent-skip-entries.json）里的词条——它们本来就不进 Agent 题包，拦了就永远判不了；
// ②专名、缩写、数词（africa、uk、eight）——没有别的词性可错；③意思对得上的词形用法（reintroduced 是 adj. 义项、句中是被动）。
// 复数/-ing/-ed 词头配错词性这一类，全库扫过（12-20）只在小词性里出现（greetings），配开放词性的都是对的
// （grassroots adj.、nowadays adv.、indeed adv.、milkweed n.），所以不另设词形规则。
const OPEN_POS = new Set(['n.', 'noun', 'v.', 'adj.', 'adv.', 'modal v.', 'linking v.',
  '专名', 'name.', '缩写', 'abbr.', 'num.', '数词构式'])
const posTokens = pos => String(pos ?? '').split('/').map(token => token.trim()).filter(Boolean)
let functionWords = null
const functionWordIds = () => functionWords ??= new Set(readJson(path.join(here, 'agent-skip-entries.json')).groups.flatMap(group => group.entryIds))
export function posFormMismatch(entry, surface = null, skip = functionWordIds()) {
  if (!entry || entry.kind === 'phrase' || skip.has(entry.entryId)) return null
  const senses = sensesForSurface(entry.senses ?? [], surface)
  if (senses.length !== 1) return null
  const tokens = posTokens(senses[0].pos)
  if (!tokens.length || tokens.some(token => OPEN_POS.has(token))) return null
  return 'minor-pos'
}
// 这处（近邻或单义项的结果，带 entryId）挂的词条命中上面的规则就返回原因。
export function posMismatchOf(row, entries = {}) {
  const entry = entries[row.entryId]
  return entry ? posFormMismatch({ entryId: row.entryId, ...entry }, row.surface ?? null) : null
}

// 单义项直判不碰有折叠义的词条（BUB-509，规划线程 12-13 定）：服务端 singleSenseOf 修好之前，旧服务会把
// 「1 个常见义 + 几个折叠义」当单义项给出 singleSense；这里一律去掉，这些处交近邻/Agent。
export function dropFoldedSingleSense(queue, nameLike = singleSenseSkipEntries()) {
  // 只有一个义项（哪怕是折叠义）的词条照常直判；有两个以上义项且其中有折叠义的才去掉。
  // 带 form 的义项按表面形式算（规划 12-20）：表面形式就是 form 的不直判；别的词形不算那些 form 义项。
  const folded = (entryId, item) => {
    const senses = sensesForSurface(queue.entries?.[entryId]?.senses ?? [], item.surface)
    return senses.length > 1 && senses.some(sense => sense.folded)
  }
  return { ...queue, items: (queue.items ?? []).map(item => item.singleSense && ((item.candidates ?? []).some(entryId => folded(entryId, item) || nameLike.has(entryId))
    || capitalizedMidSentence(item) || formHit(item, queue.entries).length)
    ? { ...item, singleSense: null } : item) }
}

// 只用于某个词形的义项（sense.form，分词形容词义，BUB-518 / 规划 12-20）。
const surfaceOf = item => String(item.surface ?? '').toLowerCase()
// 这处的词形用得上的义项：不知道表面形式时全算；知道时去掉 form 不是它的义项。
export function sensesForSurface(senses, surface) {
  return String(surface ?? '') ? senses.filter(sense => !sense.form || formMatches(sense, surface)) : senses
}
// 这处的表面形式是哪些候选词条的 form（[{ entryId, form }]）。命中的行不走近邻和单义项直判，交 Agent，直到规划放回。
const queueSenses = (entries, entryId) => entries?.[entryId]?.senses ?? []
export function formHit(item, entries = {}) {
  const form = surfaceOf(item)
  if (!form) return []
  return (item.candidates ?? (item.entryId ? [item.entryId] : [])).filter(entryId => queueSenses(entries, entryId)
    .some(sense => formMatches(sense, form))).map(entryId => ({ entryId, form,
    senseForm: queueSenses(entries, entryId).find(sense => formMatches(sense, form)).form }))
}

// 同时是常见人名/地名的单义项词条（poppy、turner 等，名单 single-sense-skip-entries.json）不走单义项直判：
// 句首的专名（Poppy said…）大写规则抓不到（规划 12-18）。
export function singleSenseSkipEntries(file = path.join(here, 'single-sense-skip-entries.json')) {
  return new Set(readJson(file).entryIds)
}

// 句中大写开头、又不在句首的词（多半是专名：Mr Green、Blue Plate）不走单义项直判（规划 12-18，BUB-518 抽样 poppy 等）。
// 句首按句子里第一个字母的位置算，前面的引号、括号、空白不算。选项里的孤词由 thinContext 挡。
export function capitalizedMidSentence(item) {
  const chars = [...String(item.sentenceText ?? '')]
  if (!Number.isInteger(item.start) || !chars.length) return false
  const first = chars[item.start] ?? ''
  if (!/\p{Lu}/u.test(first)) return false
  const lead = chars.findIndex(ch => /\p{L}/u.test(ch))
  return item.start !== lead
}

// phrase-skip 里的短语处（短语题包判成误配 NONE 或拿不准 UNSURE）在 run/daily 里也拿掉（12-14 发现近邻照样判了 8 处）：
// 不交近邻、单义项、Agent。NONE（短语误配）拿掉后范围内的单词行放回照常判；UNSURE（短语没挂错、义项拿不准，
// 规划 12-18）的固定词继续挂起：这些短语处放进 heldPhrases，phraseHold 照样按它们挂，等补了义项删锚点重判。
export function dropSkippedPhrases(queue, skipped, unsure = new Set()) {
  const isPhrase = item => (item.candidates ?? [item.entryId]).some(id => queue.entries?.[id]?.kind === 'phrase')
  const drop = item => isPhrase(item) && skipped.has(skipKey(item))
  const items = queue.items ?? []
  return { ...queue, items: items.filter(item => !drop(item)),
    heldPhrases: items.filter(item => drop(item) && unsure.has(skipKey(item))) }
}

// 要重判的处（BUB-604：单义词条后来补了义项）Agent 答 NONE 的：旧义项也不对，但没有别的可挂。apply 记进 stale-none.ndjson，
// 之后不再出题，直到词条的义项编号集合变了（撤一个补一个时个数不变，所以比集合不比个数）。
// 撤旧判由存储线程按这份名单走清理接口（判义只交名单，12-22 定）。
export const STALE_NONE_FILE = 'stale-none.ndjson'
export const senseIdsOf = entry => (entry?.senses ?? []).map(sense => sense.senseId).sort()
export function dropStaleNone(queue, lines) {
  const answered = new Map(lines.map(line => [skipKey(line), line]))
  // 不看 staleSense：旧判清掉以后这处变回普通待判，不拦的话近邻会按旧样本把旧义项写回来。
  return { ...queue, items: (queue.items ?? []).filter(item => {
    const line = answered.get(skipKey(item))
    const candidates = item.candidates ?? [item.entryId]
    return !line || candidates.length !== 1 || candidates[0] !== line.entryId
      || JSON.stringify(line.senseIds) !== JSON.stringify(senseIdsOf(queue.entries?.[line.entryId]))
  }) }
}
export const dropStale = queue => ({ ...queue, items: (queue.items ?? []).filter(item => !item.staleSense) })
export const staleNoneLine = (item, at) => ({ at, ...anchorOf(item), entryId: item.entries[0].entryId, was: item.staleSense,
  senseIds: item.senseIds, sentenceText: item.sentenceText })
// 只和每处最后一次记的比（dropStaleNone 也只认最后一次）：义项集合 A→B→A 时要再记一行 A，否则反复出题。
export function newStaleNoneLines(known, lines) {
  const last = new Map(known.map(line => [skipKey(line), JSON.stringify(line.senseIds)]))
  return lines.filter(line => last.get(skipKey(line)) !== JSON.stringify(line.senseIds))
}

// daily --stale 读哪些卷：总表 stale > 0 就算，待判已清零（pending 0）的卷也读，先后同 queueOrder。
// 读过、但剩下的重判处一处都进不了 Agent 题包的卷（答过 NONE、7 天内 UNSURE、句子太短、挂在待判短语里）记进
// stale-swept.ndjson { at, paperId, stale }，7 天内不再读；stale 比记的多、或卷重建过就提前放回。
export const STALE_SWEPT_FILE = 'stale-swept.ndjson'
export function stalePapers(papers, sweptLines, now = Date.now()) {
  const swept = autoSweptPapers(sweptLines, papers, now)
  const left = new Map(sweptLines.map(line => [line.paperId, line.stale]))
  return queueOrder(papers.filter(paper => paper.stale > 0), paper => paper.stale)
    .filter(paper => !swept.has(paper.paperId) || paper.stale > left.get(paper.paperId))
}

// 没有合适义台账 no-sense.ndjson（指导验收线程 12-24）：Agent 判过「现有义项都不合适」的单词处，近邻、单义项、Agent 都不再判，
// 免得撤掉的错义被自动写回来。行里记下当时看过的全部义项 { at, reason, senseIds, ...锚点 }；词条之后多了没看过的义项，这处自动放回重判。
export const NO_SENSE_FILE = 'no-sense.ndjson'
// Agent 题包里单词答 NONE 的记账行；短语走 phrase-skip，要重判的走 stale-none。同一处同一组义项只记一次；
// 答案行带 second: 'NONE'（第二个人也这么判）的记 confirmed，完形选项只有这种才算有结论。
export function noSenseLines(answers, known, at) {
  const line = ({ item, note, second }) => ({ at, reason: note ?? 'agent-none', ...(second === 'NONE' ? { confirmed: true } : {}), senseIds: item.entries.flatMap(entry => entry.senses.map(sense => sense.senseId)).sort(), ...anchorOf(item) })
  const key = row => `${skipKey(row)}|${Boolean(row.confirmed)}|${[...row.senseIds ?? []].sort().join()}`
  const seen = new Set(known.map(key))
  return answers.filter(({ item }) => !item.staleSense && !isPhraseRow(item)).map(line).filter(row => row.senseIds.length && !seen.has(key(row)))
}
export function dropNoSense(queue, lines, moves = senseMoves()) {
  const seen = new Map()
  for (const line of lines) seen.set(skipKey(line), new Set([...seen.get(skipKey(line)) ?? [], ...line.senseIds ?? []]))
  const settled = item => {
    const known = seen.get(skipKey(item))
    const senses = (item.candidates ?? [item.entryId]).flatMap(id => (queue.entries?.[id]?.senses ?? []).map(sense => sense.senseId)).filter(id => !moves.has(id))
    return Boolean(known) && senses.length > 0 && senses.every(id => known.has(id))
  }
  return { ...queue, items: (queue.items ?? []).filter(item => !settled(item)) }
}

// 挂起只挂短语的固定词（存储线程 75a492c5e，规划 12-17）：短语处带 parts（有空位时每段固定词的 [start, end]，
// 句内偏移；连写短语为 null）就按 parts 挂，空位里的词照常判；没有 parts（旧接口）按整个范围。同块同句才比。
export function phraseHold(queue, isPhrase) {
  const phraseSpans = new Map()
  for (const item of [...(queue.items ?? []).filter(isPhrase), ...queue.heldPhrases ?? []]) {
    const key = `${item.blockKey}#${item.sentence}`
    const spans = Array.isArray(item.parts) && item.parts.length ? item.parts : [[item.start, item.end]]
    phraseSpans.set(key, [...phraseSpans.get(key) ?? [], ...spans])
  }
  return item => !isPhrase(item) && (phraseSpans.get(`${item.blockKey}#${item.sentence}`) ?? [])
    .some(([start, end]) => start <= item.start && item.end <= end)
}

// 近邻和单义项写回 + 记抽查账（无原句的行从队列里补原句）。
async function writeAuto(paperId, queue, picks, { dryRun = false } = {}) {
  const written = {}
  const sentences = new Map(queue.items.map(item => [JSON.stringify([item.blockKey, item.sentence, item.start, item.end]), item.sentenceText]))
  for (const source of ['single-sense', 'neighbor']) {
    const rows = picks.filter(pick => pick.source === source)
    written[source] = await writeBack(source, rows, { dryRun })
    // 集中模式中途停下时只记真发出去的行；没发的留在待判里（这份卷不记已扫过，下次照常读）。
    // 被退回的行没有写进去，不进抽查账（12-22 存储线程审查指出，以前会混进复核抽样）。
    const sentRows = acceptedRows(written[source].sent ?? rows, written[source].rejected)
    // Ledger for the daily review sample (no sentence text: the review re-reads it from the queue file).
    if (!dryRun && !HOLD_WRITES && existsSync(LIBRARY)) {
      appendFileSync(path.join(LIBRARY, 'picks-ledger.ndjson'), sentRows.map(row => JSON.stringify({
        at: new Date().toISOString(), paperId: row.paperId ?? paperId, source, entryId: row.entryId, senseId: row.senseId, anchor: anchorOf(row),
        sentenceText: sentences.get(JSON.stringify([row.blockKey, row.sentence, row.start, row.end])) ?? null })).join('\n') + (sentRows.length ? '\n' : ''))
    }
    failWriteBack(written[source])
  }
  return HOLD_WRITES ? { 'single-sense': { heldBack: written['single-sense'].heldBack ?? 0 }, neighbor: { heldBack: written.neighbor.heldBack ?? 0 } } : written
}

// 陆续写回：把 --hold-writes 判好、还没写的卷逐份写进生产，写完记 paper-done。任何一次出错就停，不重试。
// 连续 idleMinutes 没有新判好的卷就结束。
async function flush({ idleMinutes = 30 } = {}) {
  if (!CONCENTRATED || HOLD_WRITES) throw new Error('flush 要带 --concentrated，且不能带 --hold-writes')
  requireLedgers()
  let idleSince = Date.now()
  let papers = 0
  while (Date.now() - idleSince < idleMinutes * 60_000) {
    const next = heldToWrite(readLines(path.join(LIBRARY, 'paper-held.ndjson')), readLines(path.join(LIBRARY, 'paper-done.ndjson')))[0]
    if (!next) { await sleep(20_000); continue }
    const rows = readLines(path.join(next.work, 'auto-rows.ndjson'))
    const stale = staleRows(rows)
    if (stale.length) throw new Error(`${next.paperId} 有 ${stale.length} 处近邻不是按 ${RULES.neighbor} 判的（${next.work}），先按现行规则重算再写`)
    await writeAuto(next.paperId, readJson(path.join(next.work, 'queue.json')), rows)
    appendFileSync(path.join(LIBRARY, 'paper-done.ndjson'), JSON.stringify({ at: new Date().toISOString(), paperId: next.paperId, work: next.work }) + '\n')
    papers += 1
    say(`${next.paperId}：写回 ${rows.length} 处（第 ${papers} 份）`)
    idleSince = Date.now()
  }
  say(`${idleMinutes} 分钟没有新判好的卷，共写 ${papers} 份，结束`)
}
// 判好压着的近邻行带判它的规则；换了规则，旧结果不能照写（12-21 规则 B 换 D）。
export const staleRows = rows => rows.filter(row => row.source === 'neighbor' && row.rule !== RULES.neighbor)
export function heldToWrite(held, done) {
  const written = new Set(done.map(line => line.work))
  return held.filter(line => !written.has(line.work))
}

// 近邻和单义项的原始结果 → 能写的（autoReady）、要 Agent 按词条查的单义项（singleCheck）、交 Agent 的下标（rest）。纯函数。
export function splitPicks(queue, judged, skip = functionWordIds()) {
  // 落在待判短语范围内的单词行先挂起（2026-12-11 规划线程定）：不交近邻、单义项，也不进 Agent 题包，
  // 等同一处的短语行判完再说（短语判成义项 → 单词行不判义；短语误配 → 放回照常判）。
  // 队列项带 candidates，近邻结果只带 entryId。
  const isPhrase = item => (item.candidates ?? [item.entryId]).some(id => queue.entries[id]?.kind === 'phrase')
  const inPhrase = phraseHold(queue, isPhrase)
  const held = queue.items.filter(inPhrase).length
  // 原句去掉这个词后不到 3 个词的（选项、答案块里的孤词）不走近邻和单义项（规划线程 12-13 定），退回给 Agent 题包。
  const keyOf = row => JSON.stringify([row.blockKey, row.sentence, row.start, row.end])
  const indexOf = new Map(queue.items.map((item, i) => [keyOf(item), i]))
  const thinPicks = judged.picks.filter(pick => thinContext(queue.items[indexOf.get(keyOf(pick))] ?? {}))
  const thin = new Set(thinPicks.map(keyOf))
  // 唯一义项是小词性的（posFormMismatch）同样退回 Agent 题包，按原因计数进 summary。
  const itemOf = pick => queue.items[indexOf.get(keyOf(pick))] ?? {}
  const posPicks = judged.picks.filter(pick => !thin.has(keyOf(pick))
    && posMismatchOf({ entryId: pick.entryId, surface: itemOf(pick).surface }, queue.entries))
  const posMismatch = {}
  for (const pick of posPicks) {
    const why = posMismatchOf({ entryId: pick.entryId, surface: itemOf(pick).surface }, queue.entries)
    posMismatch[why] = (posMismatch[why] ?? 0) + 1
    thin.add(keyOf(pick))
  }
  thinPicks.push(...posPicks)
  // 短语不走单义项直判（指导验收 12-21：只有一个义项的短语照样会错配），交 Agent。
  const ready = judged.picks.filter(pick => !inPhrase(pick) && !thin.has(keyOf(pick)))
  const phraseSingles = ready.filter(pick => pick.source === 'single-sense' && isPhrase(pick))
  // 虚词近邻和单义项都不写，也不交 Agent（12-21 抽样 32/35），只计数。
  const words = ready.filter(pick => !(pick.source === 'single-sense' && isPhrase(pick)))
  const functionWords = words.filter(pick => skip.has(pick.entryId)).length
  const known = words.filter(pick => !skip.has(pick.entryId))
  const content = known.filter(pick => !leaksAnswer(itemOf(pick), pick.senseId))
  const blankLeaks = known.length - content.length
  // 单义项实词可能是词条缺义项（energetically、closely 之类，抽样 58/60）：不直接写，落 single-check.ndjson，
  // 按词条分组让 Agent 查「对不对得上」，对得上的才写。
  const singleCheck = content.filter(pick => pick.source === 'single-sense')
  const autoReady = content.filter(pick => pick.source !== 'single-sense')
  const rest = [...judged.rest, ...[...new Set([...thinPicks, ...phraseSingles].map(pick => indexOf.get(keyOf(pick))))].filter(i => i !== undefined)]
    .filter(i => !inPhrase(queue.items[i]))
  return { inPhrase, isPhrase, held, autoReady, singleCheck, rest, thinCount: thin.size - posPicks.length, posMismatch, functionWords, blankLeaks }
}

// 一义变多义的词条（指导验收 12-21）：补义项之前按「只有一个义项」直判写过的行可能是新义，列出来交 Agent 查。
// 每个（词条，新义项）只列一次。纯函数。
export function singleRowsToRecheck(entryIds, newSenses, ledgerLines, listed = []) {
  const done = new Set(listed.map(line => `${line.entryId}|${line.newSense}`))
  const due = new Map(entryIds.map(id => [id, (newSenses[id] ?? []).filter(sense => !done.has(`${id}|${sense}`))]).filter(([, senses]) => senses.length))
  if (!due.size) return []
  const rows = ledgerLines.filter(line => line.source === 'single-sense' && due.has(line.entryId))
  return [...due].flatMap(([entryId, senses]) => senses.map(newSense => ({ entryId, newSense,
    rows: rows.filter(row => row.entryId === entryId).map(row => ({ senseId: row.senseId, anchor: row.anchor, sentenceText: row.sentenceText })) })))
}

async function run(paperId, { work, dryRun = false, rowBudget = Infinity, stale = false } = {}) {
  requireLedgers()
  const dir = work ?? mkdtempSync(path.join(tmpdir(), `otter-sense-${paperId}-`))
  mkdirSync(dir, { recursive: true })
  if (!(await takeQueueRead(paperId))) throw queueReadsExhausted()
  const skipLines = readLines(path.join(LIBRARY, 'phrase-skip.ndjson'))
  const skipped = new Set(skipLines.map(skipKey))
  const unsure = new Set(skipLines.filter(line => line.pick === 'UNSURE').map(skipKey))
  const queueUrl = `/api/paper-dictionary/sense-queue/${encodeURIComponent(paperId)}?include=strays`
  const readAt = new Date().toISOString()
  // 集中判读题按 slowReadAction 处理变慢；返回 5xx 立刻停、不重试（指导验收 12-21）。
  const fetched = CONCENTRATED
    ? await readQueueConcentrated(paperId, async () => {
      const queue = await api('GET', queueUrl, undefined, { restartRetry: false })
      return { queue, headerMs: lastHeaderMs, bytes: lastBodyBytes }
    })
    : await api('GET', queueUrl)
  fetched.readAt = readAt
  const { queue: movedQueue, counts: movedSingle } = moveSingleSense(dropFoldedSingleSense(fetched))
  // 重判会改已有判断：只有 --stale 才出这些处，平常的 run / daily / phrases 不出（指导验收 12-23，要先报 Owner）。
  const answered = dropStaleNone(movedQueue, readLines(path.join(LIBRARY, STALE_NONE_FILE)))
  const asked = stale ? answered : dropStale(answered)
  const withoutPhrases = dropSkippedPhrases(asked, skipped, unsure)
  const skippedPhrases = asked.items.length - withoutPhrases.items.length
  const queue = dropNoSense(withoutPhrases, readLines(path.join(LIBRARY, NO_SENSE_FILE)))
  const skippedNoSense = withoutPhrases.items.length - queue.items.length
  if (skippedNoSense) say(`${paperId}：跳过 ${skippedNoSense} 处已判「没有合适义」的单词（${NO_SENSE_FILE}）`)
  if (skippedPhrases) say(`${paperId}：跳过 ${skippedPhrases} 处已判误配/拿不准的短语（phrase-skip）`)
  writeFileSync(path.join(dir, 'queue.json'), JSON.stringify(queue))
  const picksFile = path.join(dir, 'picks.json')
  const movesFile = path.join(dir, 'moves.json')
  writeFileSync(movesFile, JSON.stringify(Object.fromEntries(senseMoves())))
  const library = existsSync(path.join(LIBRARY, 'manifest.json')) ? ['--library', LIBRARY] : []
  if (!library.length) say(`没有近邻样本库（${LIBRARY}），近邻跳过，单义项照判，其余全交 Agent`)
  execFileSync(PYTHON, [path.join(here, 'neighbor.py'), 'judge', '--queue', path.join(dir, 'queue.json'), ...library, '--moves', movesFile, '--out', picksFile],
    { stdio: ['ignore', 'inherit', 'inherit'] })
  const judged = readJson(picksFile)
  const { inPhrase, isPhrase, held, autoReady, singleCheck, rest, thinCount, posMismatch, functionWords, blankLeaks } = splitPicks(queue, judged)
  // 有新义项、样本还不够的词条：近邻自动不判、交 Agent（neighbor.py sense_holds），够 9 条自动放回。
  const newSenseHeld = judged.newSenseHeld ?? {}
  if (Object.keys(newSenseHeld).length) say(`有新义项、样本不到 9 条，自动挂起 ${Object.keys(newSenseHeld).length} 个词条：${Object.keys(newSenseHeld).join('、')}`)
  if (!dryRun && judged.onceSingle?.length) {
    const file = path.join(LIBRARY, 'single-recheck.ndjson')
    const due = singleRowsToRecheck(judged.onceSingle, newSenseHeld, readLines(path.join(LIBRARY, 'picks-ledger.ndjson')), readLines(file))
    if (due.length) {
      appendFileSync(file, due.map(line => JSON.stringify({ at: new Date().toISOString(), ...line }) + '\n').join(''))
      say(`一义变多义 ${due.length} 个，原先单义项直判的 ${due.reduce((sum, line) => sum + line.rows.length, 0)} 行待查：${file}`)
    }
  }
  // 写回上限：超出的近邻结果不写，留在待判里明天再判。
  const picks = autoReady.slice(0, Math.max(0, rowBudget))
  if (blankLeaks) say(`本文义会给出空格答案、按规则不判的 ${blankLeaks} 处`)
  if (thinCount) say(`原句太短（孤词）的 ${thinCount} 处不走近邻/单义项，交 Agent 题包`)
  if (Object.keys(posMismatch).length) say(`唯一义项是小词性的 ${posMismatch['minor-pos']} 处不走近邻/单义项，交 Agent 题包（${JSON.stringify(posMismatch)}）`)
  // 判和写分开（--hold-writes，Owner 12-21 19:44 PT「一路判」「写也陆续去写」）：这里只落盘，由 flush 另起一个进程陆续写。
  if (HOLD_WRITES) writeLines(path.join(dir, 'auto-rows.ndjson'), picks)
  writeLines(path.join(dir, 'single-check.ndjson'), singleCheck)
  const written = await writeAuto(paperId, queue, picks, { dryRun })
  // 短语行排在前面：短语只走 Agent，积压期间先判它们，挂起的单词行才能放行。
  const packetItems = rest.map(i => queue.items[i]).filter(item => item.inBudget)
  const packet = [...packetItems.filter(isPhrase), ...packetItems.filter(item => !isPhrase(item))]
    .map((item, idx) => packetItem(item, queue, idx))
  writeLines(path.join(dir, 'packet.ndjson'), packet)
  const summary = { paperId, work: dir, tier: queue.paper.tier, pending: queue.items.length, skippedPhrases, skippedNoSense,
    singleSense: written['single-sense'], neighbor: written.neighbor, agentPacket: packet.length,
    outOfBudget: rest.length - packet.length, heldInPhrase: held, thinContext: thinCount, posMismatch, functionWords, blankLeaks, singleCheck: singleCheck.length, newSenseHeld,
    // 撤下的义项（BUB-561）：近邻投中没有去处的 → movedNull；单义项按原因计。都没写，留给 Agent。
    movedSenses: { neighbor: judged.moved ?? {}, singleSense: movedSingle },
    // 近邻开着、样本库在，这份卷却一处都没有近邻/单义项可判：daily 记进 auto-swept，7 天内不再读它。
    autoCandidates: autoReady.length, neighborOn: Boolean(library.length) && !readJson(path.join(LIBRARY, 'manifest.json')).disabled }
  writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2))
  // 近邻和单义项全部写完、题包也落盘了才算「写完」；续跑按这本账跳过，不按读题账本（读了没写完的要重读）。
  // 因写回上限（rowBudget）截掉一部分的不算。
  if (CONCENTRATED && !dryRun && picks.length === autoReady.length) {
    appendFileSync(path.join(LIBRARY, HOLD_WRITES ? 'paper-held.ndjson' : 'paper-done.ndjson'), JSON.stringify({ at: new Date().toISOString(), paperId, work: dir }) + '\n')
  }
  say(`${paperId}：待判 ${summary.pending} 处，单义项 ${picks.filter(p => p.source === 'single-sense').length}，`
    + `近邻 ${picks.filter(p => p.source === 'neighbor').length}，交 Agent ${packet.length}，预算外留待以后 ${summary.outOfBudget}，`
    + `短语里挂起 ${held}`)
  if (packet.length) say(`Agent 判 ${path.join(dir, 'packet.ndjson')}，答案写 ${path.join(dir, 'answers.ndjson')}，再跑 sense-judge.mjs apply ${dir}`)
  return summary
}

// 同一目录再跑 apply 时接着写：上次已收下的（written.ndjson，同一处同一义项）不重发、不再进样本库。
// 完形有一项没结论的整题扣下（held），别的行照写；按上限切开时也不拆题。先看题全不全，再去掉写过的。
const writtenKey = row => `${skipKey(row)}|${row.senseId}`
export function applyPlan(rows, written = [], maxRows = Infinity, settled = new Map()) {
  const counts = new Map(settled)
  for (const row of rows) if (optionKey(row)) counts.set(optionKey(row), (counts.get(optionKey(row)) ?? 0) + 1)
  const short = row => row.optionGroup && Number.isInteger(row.optionGroupSize) && counts.get(optionKey(row)) < row.optionGroupSize
  const held = rows.filter(row => optionKey(row) && short(row))
  const whole = rows.filter(row => !held.includes(row))
  const problem = optionGroupProblem(whole, settled)
  if (problem) throw new Error(problem)
  const done = new Set(written.map(writtenKey))
  const todo = whole.filter(row => !done.has(writtenKey(row)))
  const later = new Set(todo.slice(maxRows).map(optionKey).filter(Boolean))
  const send = todo.slice(0, maxRows).filter(row => !later.has(optionKey(row)))
  const sending = new Set(send)
  return { send, held, already: whole.length - todo.length, deferred: todo.filter(row => !sending.has(row)) }
}

async function apply(dir, { dryRun = false, maxRows = 5000, judgeOnly = false } = {}) {
  if (judgeOnly && (dryRun || !existsSync(path.join(dir, OPEN_BOOKS_FILE)))) throw new Error('--judge-only 只用在 open-read 出的题包，且不和 --dry-run 一起用')
  if (HOLD_WRITES && !dryRun) throw new Error('--hold-writes 下不能 apply；要核对答案用 --dry-run')
  if (!Number.isInteger(maxRows) || maxRows < 0 || (!CONCENTRATED && maxRows > 5000)) throw new Error('--max-rows 要是 0 到 5000 的整数')
  if (!dryRun) requireLedgers()
  if (!dryRun && existsSync(path.join(LIBRARY, 'manifest.json')) && readJson(path.join(LIBRARY, 'manifest.json')).agentDisabled) {
    throw new Error(`Agent 单词判义已停用（${readJson(path.join(LIBRARY, 'manifest.json')).agentDisabledReason ?? '盲审不达标'}），先报规划线程`)
  }
  const sentBefore = readSentToday().total
  if (judgeOnly) maxRows = Infinity // 不写库，不占当天写回上限
  else if (!CONCENTRATED && maxRows > DAILY_CAP - sentBefore) {
    maxRows = Math.max(0, DAILY_CAP - sentBefore)
    say(`今天已发出 ${sentBefore} 处，本次最多再写 ${maxRows} 处`)
  }
  const packet = readLines(path.join(dir, 'packet.ndjson'))
  const allAnswers = readLines(path.join(dir, 'answers.ndjson'))
  // 专名没结账就先记词义的账，这份卷下次不读，那几处就漏了。
  if (judgeOnly && !existsSync(path.join(dir, 'names', 'settled.json'))
    && nameItems(readLines(path.join(dir, NAMES_SKIPPED_FILE)), packet, allAnswers, openNamesLedger()).length) throw new Error(`专名还没结账：先跑 open-names ${dir}`)
  // 盲审不过、没审就在这里停，什么账都还没记。
  const byIdx = new Map(packet.map(item => [item.idx, item]))
  const answers = withoutLeaks(judgeOnly ? reviewedAnswers(dir, packet, allAnswers) : allAnswers, byIdx)
  const leaks = answers.filter(answer => answer.leak)
  writeLines(path.join(dir, 'blank-leaks.ndjson'), leaks.map(answer => ({ ...answer, item: byIdx.get(answer.idx) })))
  if (leaks.length) say(`本文义会给出空格答案、按规则不判：${leaks.length} 处（${path.join(dir, 'blank-leaks.ndjson')}）`)
  const rows = []
  const newSenses = []
  const unsure = []
  const withdrawn = []
  let rehomed = 0
  for (const answer of answers) {
    const item = byIdx.get(answer.idx)
    if (!item) throw new Error(`答案 idx ${answer.idx} 不在题包里`)
    // 专名（name: true）不是缺义项，由 open-names 另外认。
    if (answer.pick === 'NONE') { if (!answer.name) newSenses.push({ ...answer, item }); continue }
    if (answer.pick === 'UNSURE') { unsure.push(item); continue }
    const entry = item.entries.find(candidate => candidate.senses.some(sense => sense.senseId === answer.pick))
    if (!entry) throw new Error(`答案 idx ${answer.idx} 的 ${answer.pick} 不是这一处候选词条的义项`)
    const { senseId, reason } = movedPick(answer.pick, item.entries.map(candidate => candidate.entryId))
    if (!senseId) { withdrawn.push({ ...answer, reason, item }); continue }
    if (senseId !== answer.pick) rehomed += 1
    rows.push(agentRow(item, senseId.split('#')[0], senseId))
  }
  // 选项按题写，出包时已按短语拿掉单词，这里不再拆开它。
  const { inside } = splitInsidePhrase(rows.filter(row => row.rowClass !== 'cloze-option'), loadJudgedPhraseSpans(new Set(rows.map(row => row.paperId))))
  if (inside.length) {
    const drop = new Set(inside)
    rows.splice(0, rows.length, ...rows.filter(row => !drop.has(row)))
    say(`短语已判成义项、里面的单词行不写：${inside.length} 处（${path.join(dir, 'inside-phrase.ndjson')}）`)
  }
  writeLines(path.join(dir, 'inside-phrase.ndjson'), inside)
  writeLines(path.join(dir, 'withdrawn.ndjson'), withdrawn)
  if (rehomed || withdrawn.length) say(`撤下的义项（sense-moves）：改写成去处 ${rehomed} 处，没有去处、不写的 ${withdrawn.filter(row => row.reason === 'movedNull').length} 处，去处不在候选里、不写的 ${withdrawn.filter(row => row.reason === 'movedNoCandidate').length} 处`)
  if (withdrawn.length) say(`换不了的编号（明细在 ${path.join(dir, 'withdrawn.ndjson')}）：${[...new Set(withdrawn.map(row => row.pick))].join('、')}`)
  // 超出额度的答案存进 deferred.ndjson，下次用同一目录 apply 时不必重判。
  const writtenFile = path.join(dir, 'written.ndjson')
  const plan = applyPlan(rows, readLines(writtenFile), maxRows, settledOptions(answers, byIdx))
  const { deferred } = plan
  rows.splice(0, rows.length, ...plan.send)
  writeLines(path.join(dir, 'held-options.ndjson'), plan.held)
  if (plan.already) say(`上次已写回的 ${plan.already} 处不重发`)
  if (plan.held.length) say(`完形有选项没结论，整题扣下 ${plan.held.length} 处（${path.join(dir, 'held-options.ndjson')}）`)
  writeLines(path.join(dir, 'deferred.ndjson'), deferred)
  if (deferred.length) say(`只写回前 ${maxRows} 处，其余 ${deferred.length} 处存进 ${path.join(dir, 'deferred.ndjson')}，留待以后`)
  writeLines(path.join(dir, 'new-senses.ndjson'), newSenses)
  const staleNone = newSenses.filter(({ item }) => item.staleSense)
  if (!dryRun && staleNone.length && existsSync(LIBRARY)) {
    // 同一目录重跑 apply 不重复记。
    const file = path.join(LIBRARY, STALE_NONE_FILE)
    const lines = newStaleNoneLines(readLines(file), staleNone.map(({ item }) => staleNoneLine(item, new Date().toISOString())))
    if (lines.length) appendFileSync(file, lines.map(line => JSON.stringify(line)).join('\n') + '\n')
    say(`要重判的处里 ${staleNone.length} 处没有合适的义项，记进 ${file}，旧判等存储线程清理`)
  }
  const isAgentPack = existsSync(path.join(dir, 'summary.json')) && readJson(path.join(dir, 'summary.json')).agentPack
  if (!dryRun && isAgentPack && existsSync(LIBRARY)) {
    const file = path.join(LIBRARY, NO_SENSE_FILE)
    const lines = noSenseLines(newSenses, readLines(file), new Date().toISOString())
    if (lines.length) appendFileSync(file, lines.map(line => JSON.stringify(line)).join('\n') + '\n')
  }
  // 待判短语答了 NONE：挂在它里面的重判处放回可判，stale 数却没变，所以把这些卷从 stale-swept 放回。
  const freed = new Set(newSenses.filter(({ item }) => isPhraseRow(item)).map(({ item }) => item.paperId))
  if (!dryRun && freed.size && existsSync(LIBRARY)) {
    const at = new Date().toISOString()
    appendFileSync(path.join(LIBRARY, STALE_SWEPT_FILE), [...freed].map(paperId => JSON.stringify({ at, paperId, release: true }) + '\n').join(''))
  }
  // Agent 题包（agent-pack 出的目录）里判不出的处记账，7 天内不再出题包；同一目录重跑 apply 不重复记。
  const summaryFile = path.join(dir, 'summary.json')
  if (!dryRun && unsure.length && existsSync(LIBRARY) && existsSync(summaryFile) && readJson(summaryFile).agentPack) {
    const ledger = path.join(LIBRARY, AGENT_UNSURE_FILE)
    const known = new Set(readLines(ledger).map(agentItemKey))
    const at = new Date().toISOString()
    const lines = unsure.filter(item => !known.has(agentItemKey(item))).map(item => JSON.stringify({ at, pick: 'UNSURE',
      entryIds: item.entries.map(entry => entry.entryId), paperId: item.paperId, blockKey: item.blockKey, sentence: item.sentence,
      start: item.start, end: item.end, blockHash: item.blockHash }))
    if (lines.length) appendFileSync(ledger, lines.join('\n') + '\n')
  }
  if (judgeOnly) {
    // 每日判义只判不写：答案记进等写的账，写库另等 Owner 点头（open-pack 出写回包）。
    markPhraseSwept(dir, packet, answers)
    return settleOpen(dir, packet, answers, rows)
  }
  const result = await writeBack('agent', rows, { dryRun })
  // 集中模式中途停下（拒收或变慢）时，没发出去的答案放回 deferred.ndjson，不当成已写回记账、进样本库。
  const accepted = acceptedRows(result.sent ?? rows, result.rejected)
  if (!dryRun && accepted.length) appendFileSync(writtenFile, accepted.map(row => JSON.stringify({ ...anchorOf(row), senseId: row.senseId }) + '\n').join(''))
  if (result.unsent?.length) {
    deferred.push(...result.unsent)
    writeLines(path.join(dir, 'deferred.ndjson'), deferred)
    say(`写回中途停下，没发的 ${result.unsent.length} 处存进 ${path.join(dir, 'deferred.ndjson')}，下次 apply 接着写`)
  }
  // 上次 apply 留下的 agent-rows 不留着冒充这次的结果。
  rmSync(path.join(dir, 'agent-rows.ndjson'), { force: true })
  if (!dryRun && accepted.length && existsSync(LIBRARY)) {
    // Agent 写回也记进 picks-ledger（盲审 agent-review 从这里抽），并把这些卷从 auto-swept 放回：近邻样本变了。
    const at = new Date().toISOString()
    appendFileSync(path.join(LIBRARY, 'picks-ledger.ndjson'), accepted.map(row => JSON.stringify({ at, paperId: row.paperId,
      source: 'agent', entryId: row.entryId, senseId: row.senseId, anchor: anchorOf(row), sentenceText: row.sentenceText ?? null,
      ...(row.rowClass ? { rowClass: row.rowClass } : {}) })).join('\n') + '\n')
    appendFileSync(path.join(LIBRARY, 'auto-swept.ndjson'), [...new Set(accepted.map(row => row.paperId))]
      .map(paperId => JSON.stringify({ at, paperId, release: true })).join('\n') + '\n')
  }
  if (!dryRun && existsSync(path.join(LIBRARY, 'manifest.json'))) {
    if (accepted.length) writeLines(path.join(dir, 'agent-rows.ndjson'), accepted)
    // 短句和选项（带 rowClass 的行）不进近邻样本库：孤立的一两个词不是用法样本。
    // 先落 samples-pending 再入库，入库成功才删：这些行已记进 written，入库失败的话下次 apply 从这里补。
    const pending = path.join(dir, 'samples-pending.ndjson')
    const samples = accepted.filter(row => !row.rowClass)
    if (samples.length) appendFileSync(pending, samples.map(row => JSON.stringify(row) + '\n').join(''))
    if (existsSync(pending)) {
      execFileSync(PYTHON, [path.join(here, 'neighbor.py'), 'add', '--rows', pending, '--library', LIBRARY, '--source', 'agent'],
        { stdio: ['ignore', 'inherit', 'inherit'] })
      rmSync(pending)
    }
  }
  const { added, rejudged, same } = result.kinds ?? {}
  const kindNote = added === undefined ? '' : `（新写 ${added}，改判 ${rejudged ?? 0}，相同 ${same ?? 0}）`
  say(`写回 ${result.accepted} 处${kindNote}，拒收 ${result.rejected.length} 处，待补新义 ${newSenses.length} 处（${path.join(dir, 'new-senses.ndjson')}，交 Medium 复核）`)
  markPhraseSwept(dir, packet, answers, { dryRun, incomplete: Boolean(result.problem) || deferred.length > 0 })
  failWriteBack(result)
  return { accepted: result.accepted, rejected: result.rejected.length, newSenses: newSenses.length }
}

// 判义先后（规划线程 12-13 定）：真题卷优先（词条页、词频看板、教学功能用的是它），真题清完再轮到模拟卷；
// 模拟卷里已公开的在前，再按最近建索引的在前。同档内待判多的在前。
export function queueOrder(papers, countOf = paper => paper.pending) {
  const rank = paper => [paper.tier === 'gaokao' ? 0 : 1, paper.visibility === 'public' ? 0 : 1]
  return papers.filter(paper => countOf(paper) > 0).sort((a, b) => {
    const [ra, rb] = [rank(a), rank(b)]
    // 同一类（真题 / 可见模拟卷 / 其余模拟卷）里按年份从新到旧（指导验收线程 12-20），再按入库时间。
    return ra[0] - rb[0] || ra[1] - rb[1] || (b.year ?? 0) - (a.year ?? 0) || String(b.indexedAt ?? '').localeCompare(String(a.indexedAt ?? ''))
      || countOf(b) - countOf(a) || a.paperId.localeCompare(b.paperId)
  })
}

// 自动两路（近邻、单义项）的额度 = 上限 − Agent 当天已发出的行（规划线程 12-13 定）；
// 前提是 review-2 最近一次结算的 7 天滚动 ≥ 95% 且没停用，否则仍按 Owner 批的自动 3000 封顶。
export const AUTO_CAP_WHEN_UNPROVEN = 3000
export function autoBudget(maxRows, agentUsed, latest) {
  const room = Math.max(0, maxRows - agentUsed)
  const healthy = Boolean(latest?.decision) && !latest.decision.stop && latest.decision.agreement !== null
    && latest.decision.agreement >= REVIEW_MIN_AGREEMENT
  return { maxAuto: healthy ? room : Math.min(room, AUTO_CAP_WHEN_UNPROVEN), healthy, room }
}

// 最近一次 review-2 结算；超过 2 天没复核、或近邻停用着，就不算数（额度回到封顶 3000）。
const latestReview = () => {
  const manifestPath = path.join(LIBRARY, 'manifest.json')
  if (!existsSync(manifestPath) || readJson(manifestPath).disabled) return null
  // 12-19 起停用判断在 review-decide 里算（review-decisions.ndjson）；之前的结算行自带 decision，兜底用。
  const decisionsPath = path.join(LIBRARY, 'review-decisions.ndjson')
  const decided = existsSync(decisionsPath) ? readLines(decisionsPath).filter(row => row.rule === REVIEW_RULE && row.decision).at(-1) : null
  const last = decided ?? readLines(path.join(LIBRARY, 'review-results.ndjson')).filter(row => row.rule === REVIEW_RULE && row.decision).at(-1)
  return last && Date.now() - Date.parse(last.at) <= 2 * 86400_000 ? last : null
}

// 集中判（Owner 12-20 19:46 PT「能跑多快跑多快，以服务器扛得住为准」；指导验收线程 + 存储线程定的护栏）：
// 命令带 --concentrated 时，每天 12 次读题 / 5,000 行写回两条上限换成按滚动 1 小时算：
// 读题每小时 ≤ OTTER_SENSE_HOURLY_READS（默认 20）卷、串行、两次之间 ≥5 s、单次读 >1 s 就停；
// 写回每小时 ≤ OTTER_SENSE_HOURLY_ROWS（默认 10,000，存储线程逐档上调）行，每块 ≤500 行且 ≤4 卷，块间 ≥20 s 且按行数摊匀；
// PT 4:00–4:30 整库自检期间不写不读，等到 4:30。服务端 5xx 或没回应就停（调用方 break）。两本账照记，日报照算。
export const CONCENTRATED = process.argv.includes('--concentrated')
// 只判不写（--hold-writes，Owner 12-21 19:44 PT「全部判完，写回另说」）：结果落盘成 auto-rows.ndjson，任何写生产的请求都直接报错。
export const HOLD_WRITES = process.argv.includes('--hold-writes')
if (HOLD_WRITES && !CONCENTRATED) throw new Error('--hold-writes 要和 --concentrated 一起用')
// --tier gaokao|mock：daily / phrases 只读这一档的卷（集中判先清真题）。
const TIER = (() => {
  const at = process.argv.indexOf('--tier')
  if (at < 0) return null
  const tier = process.argv[at + 1]
  // agent-pack 另认 all（两档都收）；daily / phrases 读到 all 就是不按档筛。
  if (!['gaokao', 'mock', 'all'].includes(tier)) throw new Error(`--tier ${tier ?? ''} 不对：只能是 gaokao、mock 或 all`)
  return tier === 'all' ? null : tier
})()
export const CHUNK_ROWS = 500
// 额度写错（abc、0、小于一块）不能悄悄变成不限或永远等：直接报错。
export function hourlyLimit(raw, fallback, min, name) {
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min) throw new Error(`${name}=${raw} 不对：要整数且 ≥ ${min}`)
  return value
}
export const HOURLY_ROWS = hourlyLimit(process.env.OTTER_SENSE_HOURLY_ROWS, 10_000, CHUNK_ROWS, 'OTTER_SENSE_HOURLY_ROWS')
export const HOURLY_READS = hourlyLimit(process.env.OTTER_SENSE_HOURLY_READS, 20, 1, 'OTTER_SENSE_HOURLY_READS')
export const CHUNK_PAPERS = 4
const CHUNK_GAP_MS = 20_000
const SMALL_CHUNK_ROWS = 100
const SMALL_CHUNK_GAP_MS = 5_000
// 两块之间等多久：至少 20 秒，并且按上一块的行数摊开，短时间内也不超过每小时上限（存储线程 12-22 21:28 PT 量到前几分钟折合 5 万行/小时）。
// 能看到服务端状态时（small），上一块不到 100 行的只等 5 秒（指导验收、存储线程 12-29）。
export const chunkGapMs = (rows, hourly = HOURLY_ROWS, small = false) =>
  Math.max(small && rows <= SMALL_CHUNK_ROWS ? SMALL_CHUNK_GAP_MS : CHUNK_GAP_MS, Math.ceil(rows / hourly * HOUR_MS))
// 服务端状态：OTTER_SENSE_STATE_CMD 是一条只读命令，参数是上一块写回的毫秒时刻，打印 { dirty, stallMs, errors }（待重算词条数、
// 那以后最长的一次卡顿、那以后的 5xx 数）。每块发出前等上一块重算完（dirty 归 0），60 秒还没完就停。
// 出过一次 5xx 或超过 1 秒的卡顿，这一趟剩下的都回到 20 秒。没配这条命令时照旧 20 秒、不查。
const SETTLE_LIMIT_MS = 60_000
export function createSettle({ command = process.env.OTTER_SENSE_STATE_CMD, pause = sleep, now = Date.now,
  read = since => JSON.parse(execFileSync(command, [String(since)], { encoding: 'utf8', timeout: 45_000 })) } = {}) {
  let small = Boolean(command)
  return {
    small: () => small,
    async wait(since) {
      if (!command) return
      const started = now()
      for (;;) {
        const { dirty, stallMs, errors } = read(since)
        if (![dirty, stallMs, errors].every(Number.isInteger)) throw new Error('服务端状态没读全，停')
        if (small && (errors > 0 || stallMs > 1_000)) {
          small = false
          say(`上一块之后有 ${errors} 次 5xx、最长卡顿 ${stallMs} ms，剩下的块回到 20 秒间隔`)
        }
        if (dirty === 0) return
        if (now() - started >= SETTLE_LIMIT_MS) throw new Error(`上一块写完 60 秒了还有 ${dirty} 个词条没重算完，停`)
        await pause(3_000)
      }
    },
  }
}
const settle = createSettle()
let settledFor = 0
const READ_GAP_MS = 5_000
export const READ_SLOW_MS = 1_000
const HOUR_MS = 3_600_000
// 读题变慢怎么办（指导验收 12-21 20:46 PT）：客户端量到的耗时比服务端多约 600 ms（大回包的传输和代理），拿 1 秒当线会误停。
// 所以 1–3 秒只记进 read-slow.ndjson，结果照用、不歇；超过 3 秒或 5xx 才停。服务端是不是真的变慢，由存储线程按服务端日志盯。
export const READ_STOP_MS = 3_000
export const slowReadAction = headerMs => headerMs <= READ_SLOW_MS ? 'ok' : headerMs > READ_STOP_MS ? 'stop' : 'slow'
const READ_IDLE_MS = 5 * 60_000
const readLedgerFile = () => path.join(LIBRARY, 'queue-read-ledger.ndjson')
// fetchQueue 返回 { queue, headerMs, bytes }。其余参数可替换，检查里不连服务器、不碰账本。
export async function readQueueConcentrated(paperId, fetchQueue, { reads = () => readLines(readLedgerFile()),
  record = line => appendFileSync(path.join(LIBRARY, 'read-slow.ndjson'), JSON.stringify(line) + '\n') } = {}) {
  const { queue, headerMs, bytes } = await fetchQueue()
  const action = slowReadAction(headerMs)
  if (action === 'ok') return queue
  const ledger = reads()
  const afterIdle = ledger.length < 2 || Date.parse(ledger.at(-1).at) - Date.parse(ledger.at(-2).at) > READ_IDLE_MS
  record({ at: new Date().toISOString(), paperId, headerMs, bytes, afterIdle, action })
  const size = `${paperId} 读题用了 ${headerMs} ms（${bytes} 字节${afterIdle ? '，停了 5 分钟以上后的第一次' : ''}）`
  if (action === 'stop') throw Object.assign(new Error(`${size}，超过 3 秒，停`), { readSlow: true })
  say(`${size}，结果照用`)
  return queue
}
// 续跑点：since 之后写完的卷跳过；读过但没写完的列出来重读（12-21 按「读过」跳过，漏了 8 份断在半路的卷）。
export function resumePoint(reads, done, since) {
  const after = lines => new Set(lines.filter(line => Date.parse(line.at) >= Date.parse(since)).map(line => line.paperId))
  const finished = after(done)
  return { finished, unfinished: [...after(reads)].filter(paperId => !finished.has(paperId)) }
}
export function inQuietWindow(at = new Date()) {
  const [hour, minute] = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(at).filter(part => part.type === 'hour' || part.type === 'minute').map(part => Number(part.value))
  // PT 0:00–2:30 留给 PDF 批量（指导验收 12-21 定，判义只读不写）；PT 4:00–4:30 整库自检。
  return hour < 2 || (hour === 2 && minute < 30) || (hour === 4 && minute < 30)
}
// 读题只避开 4:00–4:30 自检；0:00–2:30 PDF 窗口里照常读（只读不写）。
export function inReadQuietWindow(at = new Date()) {
  const [hour, minute] = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(at).filter(part => part.type === 'hour' || part.type === 'minute').map(part => Number(part.value))
  return hour === 4 && minute < 30
}
// 滚动 1 小时内的写回行数 / 读题次数（按账本里的 at 算）。
export const rowsInLastHour = (lines, now = Date.now()) => lines.filter(line => now - Date.parse(line.at) < HOUR_MS).reduce((sum, line) => sum + (line.rows ?? 0), 0)
export const readsInLastHour = (lines, now = Date.now()) => lines.filter(line => now - Date.parse(line.at) < HOUR_MS).length
// 写回切块：按卷聚在一起，每块 ≤500 行、≤4 卷。
export function writeChunks(rows, maxRows = CHUNK_ROWS, maxPapers = CHUNK_PAPERS) {
  const chunks = []
  let chunk = []
  let papers = new Set()
  for (const row of [...rows].sort((a, b) => String(a.paperId).localeCompare(String(b.paperId)))) {
    if (chunk.length >= maxRows || (!papers.has(row.paperId) && papers.size >= maxPapers)) { chunks.push(chunk); chunk = []; papers = new Set() }
    chunk.push(row)
    papers.add(row.paperId)
  }
  if (chunk.length) chunks.push(chunk)
  return chunks
}
async function waitQuietWindow() {
  while (inQuietWindow()) { say('PT 0:00–2:30（PDF 批量）或 4:00–4:30（整库自检）停写，等到窗口结束'); await sleep(60_000) }
}
async function waitWriteSlot(rows) {
  const ledger = path.join(LIBRARY, 'sent-ledger.ndjson')
  for (;;) {
    if (await waitStopFile()) continue
    await waitQuietWindow()
    const lines = readLines(ledger)
    const last = lines.length ? Date.parse(lines.at(-1).at) : 0
    if (last && settledFor !== last && Date.now() - last < HOUR_MS) { await settle.wait(last); settledFor = last; continue }
    const gap = chunkGapMs(lines.at(-1)?.rows ?? 0, HOURLY_ROWS, settle.small()) - (Date.now() - last)
    if (gap > 0) { await sleep(gap); continue }
    const used = rowsInLastHour(lines)
    if (used + rows > HOURLY_ROWS) { say(`滚动 1 小时已写 ${used} 行（上限 ${HOURLY_ROWS}），等 60 s`); await sleep(60_000); continue }
    return
  }
}
let slowWriteRetried = false
// 返回 sent（真发出去的行）和 unsent（因拒收或变慢停下、没发的行）：调用方只按 sent 记 picks-ledger / 样本库，
// unsent 留待下次。出问题也先返回、不抛（和每日模式同一原则：调用方记完账再 failWriteBack）。
// send / waitSlot / record 可替换，检查里不连服务器、不碰账本、不等窗口。
const sendChunk = (source, chunk) => api('POST', '/api/paper-dictionary/sense-annotations', annotationBody(source, chunk))
const recordChunk = (source, chunk) => appendFileSync(path.join(LIBRARY, 'sent-ledger.ndjson'),
  JSON.stringify({ at: new Date().toISOString(), day: ptDay(), source, rows: chunk.length, concentrated: true }) + '\n')
export async function writeBackConcentrated(source, rows,
  { send = sendChunk, waitSlot = waitWriteSlot, record = recordChunk, pause = sleep } = {}) {
  let accepted = 0
  const kinds = {}
  const rejected = []
  const chunks = splitStale(rows).flatMap(part => writeChunks(part))
  const sent = []
  const stopAt = (index, problem) => ({ accepted, rejected, kinds, problem, sent, unsent: chunks.slice(index + 1).flat() })
  for (const [index, chunk] of chunks.entries()) {
    try {
      await waitSlot(chunk.length)
    } catch (error) {
      return { ...stopAt(index, error.message), unsent: chunks.slice(index).flat() } // 上一块没重算完：这一块没发
    }
    record(source, chunk)
    const started = Date.now()
    let result
    try {
      result = await send(source, chunk)
    } catch (error) {
      // 服务端出错或超时：前面各块照常记账；这一块是否写进去不确定，和后面的块一起算没发（写回按锚点覆盖，重发安全）。
      return { ...stopAt(index, error.message), unsent: chunks.slice(index).flat(), status: error.status }
    }
    accepted += result.accepted
    addKinds(kinds, result)
    rejected.push(...result.rejected)
    sent.push(...chunk)
    const took = Date.now() - started
    // 每块写完就查一次：这一块被大批拒收（接受 0 或拒收 >5%）就不再发后面的块。
    const problem = writeBackProblem(source, chunk.length, result.accepted, result.rejected)
    if (problem) return stopAt(index, problem)
    if (took > 15_000) {
      // 这一块已经写进去了（接受数照记）。刚重启时先等 2 分钟再发下一块，再超线才停。
      if (!slowWriteRetried && justRestarted(serverStartedAt)) {
        slowWriteRetried = true
        say(`单块写回用了 ${took} ms，服务端 ${serverStartedAt} 刚重启（冷缓存），等 2 分钟再写下一块`)
        await pause(RESTART_RETRY_WAIT_MS)
        continue
      }
      return stopAt(index, `单块写回用了 ${took} ms（> 15 秒），停`)
    }
  }
  return { accepted, rejected, kinds, problem: writeBackProblem(source, rows.length, accepted, rejected), sent, unsent: [] }
}

export const ptDay = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(at)
const ptHour = (at = new Date()) => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }).format(at))
export const DAILY_CAP = 5000
// 当天（PT）已发出的写回行数，按来源分。
export function sentToday(lines, day = ptDay()) {
  const by = { total: 0 }
  for (const line of lines) if (line.day === day) { by[line.source] = (by[line.source] ?? 0) + line.rows; by.total += line.rows }
  return by
}
// 两本账（写回行数、读卷次数）都在样本库目录里：目录不在就不跑（fail closed），不让上限悄悄失效。
function requireLedgers() {
  if (!existsSync(LIBRARY)) throw new Error(`样本库目录 ${LIBRARY} 不存在：每日上限的账本记不了，不跑（检查 /mnt/project-files 是否挂载或 OTTER_SENSE_LIBRARY）`)
}
const readSentToday = () => sentToday(readLines(path.join(LIBRARY, 'sent-ledger.ndjson')))

// 单卷待判队列接口在主线程同步执行、最大约 1.6 MB（12-13 实测），修好前 daily 和短语题包合计每天（PT）最多读 12 份卷
// （规划线程 12-13 定）。读之前记账，超了就不读。
export const QUEUE_READS_PER_DAY = 12
export function queueReadsLeft(lines, day = ptDay()) {
  return Math.max(0, QUEUE_READS_PER_DAY - lines.filter(line => line.day === day).length)
}
async function takeQueueRead(paperId) {
  const file = readLedgerFile()
  if (CONCENTRATED) {
    for (;;) {
      await waitStopFile()
      while (inReadQuietWindow()) { say('PT 4:00–4:30 整库自检，读题暂停到 4:30'); await sleep(60_000) }
      const lines = readLines(file)
      const gap = READ_GAP_MS - (Date.now() - (lines.length ? Date.parse(lines.at(-1).at) : 0))
      if (gap > 0) { await sleep(gap); continue }
      if (readsInLastHour(lines) >= HOURLY_READS) { say(`滚动 1 小时已读 ${HOURLY_READS} 卷，等 60 s`); await sleep(60_000); continue }
      break
    }
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), day: ptDay(), paperId, concentrated: true }) + '\n')
    return true
  }
  if (!queueReadsLeft(readLines(file))) return false
  appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), day: ptDay(), paperId }) + '\n')
  return true
}
const queueReadsExhausted = () => Object.assign(new Error(`今天已读 ${QUEUE_READS_PER_DAY} 份卷的待判队列（上限），今天到此为止`), { readCap: true })

// Owner 2026-12-10 07:40 PT 定的上限：每轮 ≤20 卷、≤5000 处，串行，5xx 或变慢即停。
// --max-auto：近邻和单义项合计的上限，其余额度留给当天 Agent（短语积压期间 3000，给 Agent 留 2000）。
async function daily({ max = 20, maxRows = 5000, maxAuto = maxRows, fill = false, stale = false, dryRun = false } = {}) {
  if (!Number.isInteger(max) || max < 1 || max > (CONCENTRATED ? 1000 : 20)) throw new Error('--max 要是 1 到 20 的整数（集中判 1 到 1000）')
  if (!Number.isInteger(maxRows) || maxRows < 1 || (!CONCENTRATED && maxRows > 5000)) throw new Error('--max-rows 要是 1 到 5000 的整数')
  requireLedgers()
  // 当天已发出的行（短语题包 apply 等）先从上限里扣掉，按账本算，不靠人传数。集中判不设每天上限，按滚动 1 小时限速。
  const before = readSentToday()
  if (!CONCENTRATED) maxRows = Math.min(maxRows, DAILY_CAP - before.total)
  // --fill：自动两路补满到剩余额度（规划线程 12-13 定），review-2 不达标时 autoBudget 封顶 3000。
  if (fill) {
    if (process.argv.includes('--max-auto')) throw new Error('--fill 和 --max-auto 不能同时给')
    const budget = autoBudget(DAILY_CAP, before.total, latestReview())
    say(`今天已发出 ${before.total}（Agent ${before.agent ?? 0}），自动两路额度 ${budget.maxAuto}`
      + `（review-2 ${budget.healthy ? '达标' : '不达标、停用或 2 天没复核，封顶 3000'}）`)
    maxAuto = budget.maxAuto
  }
  maxAuto = Math.min(maxAuto, maxRows)
  if (maxRows < 1) { say(`今天已发出 ${before.total} 处，额度用完`); return }
  if (!Number.isInteger(maxAuto) || maxAuto < 0 || maxAuto > maxRows) throw new Error('--max-auto 要是 0 到 --max-rows 的整数')
  const { papers } = await api('GET', `/api/paper-dictionary/sense-queue${stale ? '?include=stale' : ''}`)
  const sentBefore = rowsSent
  const autoLeft = () => maxAuto - (rowsSent - sentBefore)
  const left = () => maxRows - (rowsSent - sentBefore)
  const autoSweptFile = path.join(LIBRARY, 'auto-swept.ndjson')
  const swept = autoSweptPapers(readLines(autoSweptFile), papers)
  // --stale：只读还有要重判的处的卷（BUB-604），重判只走 Agent，所以不看 auto-swept，看自己的 stale-swept。
  if (stale && papers.some(paper => paper.stale == null)) throw new Error('总表还没给 stale 数（索引在建或服务忙），过一会儿再跑 --stale；一直这样就看服务日志里 single-sense index 和 agent-skip-entries 的告警')
  const ordered = queueOrder(papers)
  const staleSweptFile = path.join(LIBRARY, STALE_SWEPT_FILE)
  // 集中判中途停过再接着跑（--skip-done-since ISO）：这之后写完的卷不再读；读了没写完的照读。
  if (['--skip-read-since', '--skip-read-until'].some(flag => process.argv.includes(flag))) {
    throw new Error('--skip-read-since / --skip-read-until 已去掉（会漏掉读了没写完的卷），用 --skip-done-since')
  }
  const doneSince = option(process.argv, '--skip-done-since', null)
  if (doneSince !== null && Number.isNaN(Date.parse(doneSince))) throw new Error(`--skip-done-since ${doneSince} 不是合法时间（要 ISO，如 2026-12-21T15:58:00Z）`)
  const resume = doneSince ? resumePoint(readLines(path.join(LIBRARY, 'queue-read-ledger.ndjson')), [
    ...doneAfterRelease([...readLines(path.join(LIBRARY, 'paper-done.ndjson')), ...(HOLD_WRITES ? readLines(path.join(LIBRARY, 'paper-held.ndjson')) : [])],
      readLines(autoSweptFile))], doneSince)
    : { finished: new Set(), unfinished: [] }
  if (doneSince) say(`跳过 ${resume.finished.size} 份 ${doneSince} 之后写完的卷；读了没写完、这次重读的 ${resume.unfinished.length} 份${resume.unfinished.length ? `：${resume.unfinished.join('、')}` : ''}`)
  const todo = (stale ? stalePapers(papers, readLines(staleSweptFile)) : ordered.filter(paper => !swept.has(paper.paperId)))
    .filter(paper => !resume.finished.has(paper.paperId) && (!TIER || paper.tier === TIER)).slice(0, max)
  if (swept.size && !stale) say(`跳过 ${ordered.length - ordered.filter(paper => !swept.has(paper.paperId)).length} 份近 7 天自动两路已判光的卷（auto-swept）`)
  const results = []
  let failed = null
  for (const paper of todo) {
    if (!stale && autoLeft() <= 0) { say(`近邻和单义项已发出 ${maxAuto} 处写回，今天到此为止`); break }
    try {
      const result = await run(paper.paperId, { dryRun, rowBudget: autoLeft(), stale })
      results.push(result)
      if (!dryRun && !HOLD_WRITES && result.neighborOn && result.autoCandidates === 0) {
        appendFileSync(autoSweptFile, JSON.stringify({ at: new Date().toISOString(), paperId: paper.paperId, pending: result.pending }) + '\n')
      }
      if (stale && !dryRun) {
        const unsure = recentAgentUnsure(readLines(path.join(LIBRARY, AGENT_UNSURE_FILE)))
        const askable = agentPackItems([readLines(path.join(result.work, 'packet.ndjson')).filter(item => item.staleSense)], agentSkipEntries(), Infinity, new Set(), unsure,
          { phraseSpans: loadJudgedPhraseSpans(new Set([paper.paperId])) })
        if (!askable.length) appendFileSync(staleSweptFile, JSON.stringify({ at: new Date().toISOString(), paperId: paper.paperId, stale: paper.stale }) + '\n')
      }
    } catch (error) {
      say(`${paper.paperId} 失败：${error.message}`)
      results.push({ paperId: paper.paperId, error: error.message })
      if (error.readCap || error.readSlow) break
      // 写回被大批拒收：当天停下，任务以失败结束（见 writeBackProblem）。
      if (error.writeBack) { failed = error.message; break }
      // 服务端出错（5xx）就停下，不接着压生产。
      if (error.status >= 500) { say('服务端 5xx，今天到此为止'); break }
      // 没有状态码（超时中断、断网）也停：不知道站点怎样了。
      if (!error.status) { say('接口没有回应（超时或断网），今天到此为止'); break }
    }
    if (slowSeen) { say('接口单次超过 30 秒，站点变慢，今天到此为止'); break }
    await sleep(3000)
  }
  // rowsLeft 留给当天 Agent 题包的写回（apply --max-rows）。
  // 各档剩余待判（取自本次列表，不另调接口）：每日记一行，12-20 报规划线程。
  const pendingByTier = {}
  // 实词待判（去掉 agent-skip-entries.json 的虚词）：日报的「真题待判」报这个。任何一卷还是 null（服务还在数或名单没读到），
  // 该层记 null，不拿部分数冒充总数。口径是线上已部署的那版名单，本地改了名单而没发布时和这里的题包口径会不同。
  const pendingContentByTier = {}
  for (const paper of papers) {
    const tier = paper.tier ?? 'unknown'
    pendingByTier[tier] = (pendingByTier[tier] ?? 0) + (paper.pending ?? 0)
    const known = Object.hasOwn(pendingContentByTier, tier) ? pendingContentByTier[tier] : 0
    pendingContentByTier[tier] = known === null || paper.pendingContent == null ? null : known + paper.pendingContent
  }
  // 唯一义项是小词性、退回 Agent 的处数，按原因合计（日报去向计数，规划 12-20）。
  const posMismatch = {}
  for (const result of results) for (const [why, count] of Object.entries(result.posMismatch ?? {})) posMismatch[why] = (posMismatch[why] ?? 0) + count
  // 有新义项、自动挂起的词条（日报列出）。
  const newSenseHeld = Object.assign({}, ...results.map(result => result.newSenseHeld ?? {}))
  // 出题包失败只记下来，不挡当天日报；没记「出过包」，下次 daily 自动重来。
  const rebuilds = dryRun ? [] : unpackedRebuilds(REBUILD_DELTA).map(delta => {
    try { return rebuildPack(delta) } catch (error) { return { sources: [delta], error: error.message } }
  })
  console.log(JSON.stringify({ papers: todo.length, rebuilds, rowsLeft: Math.max(0, left()), pendingByTier, pendingContentByTier, posMismatch, newSenseHeld, results, failed }, null, 2))
  if (failed) throw new Error(failed)
}

// 短语专用题包（规划线程 12-13 定）：只出短语行，一包跨多份卷，按 queueOrder（真题先）。短语判完，
// 挂在它范围里的单词行下次 run 才放行，这是积压的瓶颈。题包格式同 run 的 Agent 题包（每行带 paperId 锚点），
// 照常用 apply <work> --max-rows 写回。只读每份卷的待判队列，不写回；串行，5xx/超时/变慢即停。
// 护栏（规划线程 12-13 定，写在代码里）：只在凌晨低峰（PT 2:00–6:00）跑；串行，两次读之间隔 ≥3 秒；
// 任何一次读到响应头超过 1 秒、5xx 或没有回应就停当天的读取；头两天最多 10 份卷（PHRASE_MAX_PAPERS），没问题再放到 20。
export const PHRASE_MAX_PAPERS = 10
// 默认 5 份（规划线程 12-14 定）：每天 12 次单卷读取里留 7 次给 daily 读真题卷；放回 10 要规划线程确认。
export const PHRASE_DEFAULT_PAPERS = 5
const PHRASE_SLOW_MS = 1000
const PHRASE_GAP_MS = 3000
// 短语题包收哪些行：短语行、不在 phrase-skip 里；选项块里整句去掉这个短语后不剩词的（完形、语法选项里光秃秃
// 一个短语）跳过（规划 12-18：124 处 UNSURE 里 83 处是这种，判不出），计数 skippedBare，留在待判里不占额度。
// 正文和听力原文里的短句（How about you?、All right.）照常进包；单词那边的 1–3 词规则（isBareItem）不变。
export function isBarePhraseOption(item) {
  let kind = item.blockKind
  if (!kind) { try { kind = JSON.parse(item.blockKey)[1] } catch { kind = null } }
  if (kind !== 'option') return false
  const text = [...String(item.sentenceText ?? '')]
  const rest = [...text.slice(0, item.start), ...text.slice(item.end)].join('')
  return !/[\p{L}\p{N}]/u.test(rest)
}
export function phrasePacketRows(queue, skipped) {
  const phraseRows = (queue.items ?? []).filter(item => (item.candidates ?? [item.entryId]).some(id => queue.entries?.[id]?.kind === 'phrase'))
    .filter(item => !skipped.has(skipKey(item)))
  const rows = phraseRows.filter(item => !isBarePhraseOption(item))
  return { rows, bare: phraseRows.length - rows.length }
}

// anyHour：集中判专用（规划 12-20），不看 PT 2:00–6:00 低峰；默认照旧。其余护栏（读头 >1 s 停、隔 3 s、12 次读）不变。
async function phrases({ max = PHRASE_DEFAULT_PAPERS, maxRows = 1500, work, anyHour = false } = {}) {
  if (!Number.isInteger(max) || max < 1 || max > PHRASE_MAX_PAPERS) throw new Error(`--max 要是 1 到 ${PHRASE_MAX_PAPERS} 的整数`)
  requireLedgers()
  const inWindow = () => { const hour = ptHour(); return anyHour || (hour >= 2 && hour < 6) }
  if (anyHour) say('--any-hour：集中判，不限 PT 2:00–6:00')
  if (!inWindow()) throw new Error(`短语题包只在 PT 2:00–6:00 低峰跑，现在 PT ${ptHour()} 点`)
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 5000) throw new Error('--max-rows 要是 1 到 5000 的整数')
  const dir = work ?? mkdtempSync(path.join(tmpdir(), 'otter-sense-phrases-'))
  mkdirSync(path.join(dir, 'queues'), { recursive: true })
  const { papers } = await api('GET', '/api/paper-dictionary/sense-queue')
  if (lastHeaderMs > PHRASE_SLOW_MS) throw new Error(`读卷列表用了 ${lastHeaderMs} ms（> 1 秒），今天不读`)
  await sleep(PHRASE_GAP_MS)
  const packet = []
  const perPaper = []
  let skippedBare = 0
  // 已扫过短语的卷（短语行都答过：判义、误配或拿不准）7 天内不再读，免得每天读的 12 份都花在同一批剩下的误配行上。
  const swept = recentlySwept(readLines(path.join(LIBRARY, 'phrase-swept.ndjson')))
  const skipped = new Set(readLines(path.join(LIBRARY, 'phrase-skip.ndjson')).map(skipKey))
  const staleNone = readLines(path.join(LIBRARY, STALE_NONE_FILE))
  for (const paper of queueOrder(papers).filter(paper => !swept.has(paper.paperId) && (!TIER || paper.tier === TIER)).slice(0, max)) {
    if (packet.length >= maxRows) break
    if (!inWindow()) { say('过了 PT 6:00，今天停止读取'); break }
    if (!(await takeQueueRead(paper.paperId))) { say(queueReadsExhausted().message); break }
    let queue
    const readAt = new Date().toISOString()
    try {
      // kind=phrase（存储线程 12-14 上线）：服务端只回短语处和它们的词条，响应小得多。
      queue = await api('GET', `/api/paper-dictionary/sense-queue/${encodeURIComponent(paper.paperId)}?kind=phrase`)
    } catch (error) {
      say(`${paper.paperId} 失败：${error.message}`)
      if (error.status >= 500 || !error.status) { say('服务端出错或没有回应，今天到此为止'); break }
      if (lastHeaderMs > PHRASE_SLOW_MS) { say(`这次用了 ${lastHeaderMs} ms（> 1 秒），今天停止读取`); break }
      await sleep(PHRASE_GAP_MS)
      continue
    }
    queue = { ...dropStale(dropStaleNone(queue, staleNone)), readAt }
    writeFileSync(path.join(dir, 'queues', `${paper.paperId}.json`), JSON.stringify(queue))
    const { rows: all, bare } = phrasePacketRows(queue, skipped)
    skippedBare += bare
    const items = all.slice(0, maxRows - packet.length)
    for (const item of items) packet.push(packetItem(item, queue, packet.length))
    // complete：这份卷的短语行全进了题包；apply 后据此记「已扫过」。
    perPaper.push({ paperId: paper.paperId, tier: paper.tier, phraseRows: items.length, complete: items.length === all.length,
      headerMs: lastHeaderMs })
    if (lastHeaderMs > PHRASE_SLOW_MS) { say(`读 ${paper.paperId} 用了 ${lastHeaderMs} ms（> 1 秒），今天停止读取`); break }
    await sleep(PHRASE_GAP_MS)
  }
  writeLines(path.join(dir, 'packet.ndjson'), packet)
  const summary = { work: dir, rows: packet.length, papers: perPaper, skippedBare }
  writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2))
  say(`短语题包 ${packet.length} 处，来自 ${perPaper.filter(row => row.phraseRows).length} 份卷：${path.join(dir, 'packet.ndjson')}；`
    + `答案写 answers.ndjson，再跑 sense-judge.mjs apply ${dir}`)
  return summary
}

// 虚词不判（Owner 12-16 03:13 PT 卡片定「虚词不判，只判实词」）：名单 agent-skip-entries.json，名单里的词条不出 Agent 题包、
// 不写任何标记；放回时从名单删掉即可。
export const AGENT_PACK_DEFAULT_ROWS = 1500
export function agentSkipEntries(file = path.join(here, 'agent-skip-entries.json')) {
  return new Set(readJson(file).groups.flatMap(group => group.entryIds))
}

// 当天 daily 出的 Agent 题包并成一包（规划线程 12-16 定）：只要真题，跳过虚词；同一组候选词条的处排在一起，
// grouped.md 里义项只列一次、下面逐行「idx｜句子」，题包小几倍。packet.ndjson 仍是每处一行（apply 照旧用它）。
// priority：缺例句义项所在的词条（规划 12-16：例句不出题干后 74 个义项没了例句），这些词条的处排最前，
// 也收模拟卷（daily 读到哪份收哪份），但只收正文和选项，不收题干（题干的处不会成为例句）。
export const isStemItem = item => { try { return JSON.parse(item.blockKey)[1] === 'stem' } catch { return false } }
// Agent 判不出（UNSURE）的处（规划 12-17：首日 1,500 处里 566 处 UNSURE）：apply 记进 agent-unsure.ndjson，
// 和 phrase-skip 同一套锚点字段外加 entryIds，7 天内不再出题包，免得每天把额度花在同一批判不出的处上。
// 只管 Agent 题包；近邻、单义项照常判这些处。
export const AGENT_UNSURE_FILE = 'agent-unsure.ndjson'
export const AGENT_UNSURE_DAYS = 7
export const agentItemKey = item => skipKey(item) + '|' + (item.entryIds ?? item.entries.map(entry => entry.entryId)).join(',')
export function recentAgentUnsure(lines, now = Date.now()) {
  return new Set(lines.filter(line => now - Date.parse(line.at) < AGENT_UNSURE_DAYS * 86400_000).map(agentItemKey))
}
// 已判短语里的单词行（规划 12-17）：契约是「短语判成义项 → 单词行不判义」。线上的待判队列已按库里现在的短语判义
// 拿掉这些单词行（server/paper-dictionary/phraseCover.mjs，12-17 起），所以这里只补一段空档：读过队列以后才写回的短语。
// 台账只增不减，短语判义在线上被清掉、改字重发或改认法后那行还在；读队列（readAt）之前的台账行不再当「已判」
// （指导验收 12-26：733 条这样的短语行挡着单词）。没有 readAt 的旧题包照旧看全部台账。
// 只挡短语的固定词：有 parts 按 parts 判；台账没有 parts，单词行的词条要是短语词条 id 里的一个词（take-up 里的
// take、up）。带空位的短语（set the alarm off）空位里的词（alarm）照常出题（规划 12-17）。
const phraseTokens = entryId => new Set(String(entryId).replace(/^[a-z]+:/, '').split('-').filter(Boolean))
export function judgedPhraseSpans({ occurrenceLines = [], ledgerLines = [], phraseIds = new Set() } = {}) {
  const spans = []
  for (const line of occurrenceLines) {
    if (!line.senseId || !line.sentenceText || !(phraseIds.has(line.entryId) || /\s/.test(line.surface ?? ''))) continue
    spans.push({ key: `${line.paperId}|text|${line.sentenceText}`, start: line.start, end: line.end, entryId: line.entryId,
      parts: Array.isArray(line.parts) && line.parts.length ? line.parts : null, tokens: phraseTokens(line.entryId) })
  }
  for (const line of ledgerLines) {
    if (!line.senseId || !phraseIds.has(line.entryId) || !line.anchor) continue
    const anchor = line.anchor
    spans.push({ key: `${anchor.paperId}|block|${anchor.blockKey}|${anchor.sentence}`, start: anchor.start, end: anchor.end,
      entryId: line.entryId, parts: null, tokens: phraseTokens(line.entryId), at: line.at ?? null })
  }
  const byKey = new Map()
  for (const span of spans) byKey.set(span.key, [...byKey.get(span.key) ?? [], span])
  return byKey
}
export function insideJudgedPhrase(item, spans) {
  const own = new Set(item.entries.map(entry => entry.entryId))
  const keys = [`${item.paperId}|text|${item.sentenceText}`, `${item.paperId}|block|${item.blockKey}|${item.sentence}`]
  const words = [...own].map(id => id.replace(/^[a-z]+:/, ''))
  const fixed = span => span.parts
    ? span.parts.some(([start, end]) => start < item.end && item.start < end)
    : words.some(word => span.tokens.has(word))
  return keys.some(key => (spans.get(key) ?? []).some(span => !own.has(span.entryId) && !(item.readAt && span.at && span.at < item.readAt) && span.start < item.end && item.start < span.end
    && span.end - span.start > item.end - item.start && fixed(span)))
}
// 句子只有 1–3 个词的处（答案、选项里单列的词）：Agent 判不出（12-17 有 160 处），跳过；缺例句优先的词条除外（规划 12-17）。
export const AGENT_MIN_WORDS = 4
export const isBareItem = item => String(item.sentenceText ?? '').trim().split(/\s+/).filter(Boolean).length < AGENT_MIN_WORDS
// 句中专名（指导验收 12-21 定，按类修）：词不在句首、首字母大写，且紧挨着另一个首字母大写的词（New York、Habitat Restoration Team），
// 词条词头本身小写、整句不是标题式大写、相邻词不是全大写缩写时，算专名，不进 Agent 题包（留在待判里），summary 计 skippedProperName。
// 单个大写人名（Mark、Rose）这条规则不管，照常进包。第一包实测：命中 23 处，Agent 都判了 NONE。
const CAP_WORD = /^[A-Z][a-z][\w'’.-]*$/
const SENTENCE_BREAK = /(^|[.!?:;"“”‘’(—–•·-])\s*$/
function titleCaseLine(text) {
  const words = (text.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []).slice(1).filter(word => word.length > 2)
  return words.length > 0 && words.filter(word => /^[A-Z]/.test(word)).length / words.length > 0.6
}
export function isProperNameItem(item) {
  const text = String(item.sentenceText ?? '')
  const word = text.slice(item.start, item.end)
  if (!CAP_WORD.test(word)) return false
  const before = text.slice(0, item.start)
  if (SENTENCE_BREAK.test(before)) return false
  if (item.entries.some(entry => /^[A-Z]/.test(entry.headword ?? ''))) return false
  if (/^\s*[•·*-]/.test(text) || titleCaseLine(text)) return false
  const prev = before.match(/([A-Za-z][\w'’.-]*)\s+$/)
  const prevOk = prev && CAP_WORD.test(prev[1]) && !SENTENCE_BREAK.test(before.slice(0, before.length - prev[0].length))
  const next = text.slice(item.end).match(/^\s+([A-Za-z][\w'’-]*)/)
  return Boolean(prevOk || (next && CAP_WORD.test(next[1])))
}
// gaokaoFirst：只在真题里排前的词条（规划 12-19：分词常作形容词的 26 个词条，未判义时快卡默认义容易不对）。
// 和 priority 不同：不收模拟卷，1–3 个词的句子照样跳过，只是在真题的处里排在前面。
export function agentPackItems(packets, skip, maxRows = AGENT_PACK_DEFAULT_ROWS, priority = new Set(), unsure = new Set(),
  { phraseSpans = new Map(), gaokaoFirst = new Set(), tiers = new Set(['gaokao']) } = {}) {
  const seen = new Set()
  const keep = []
  const urgent = item => item.entries.some(entry => priority.has(entry.entryId))
  const early = item => !urgent(item) && item.tier === 'gaokao' && item.entries.some(entry => gaokaoFirst.has(entry.entryId))
  const all = packets.flat()
  for (const item of [...all.filter(item => urgent(item) && !isStemItem(item)), ...all.filter(early),
    ...all.filter(item => !urgent(item) && !early(item))]) {
    // 要重判的处（BUB-604）只有 Agent 能判，模拟卷的也收。
    if (!tiers.has(item.tier) && !urgent(item) && !item.staleSense) continue
    if (item.entries.every(entry => skip.has(entry.entryId))) continue
    if (!urgent(item) && isBareItem(item)) continue
    if (!urgent(item) && isProperNameItem(item)) continue
    if (insideJudgedPhrase(item, phraseSpans)) continue
    const key = agentItemKey(item)
    if (seen.has(key) || unsure.has(key)) continue
    seen.add(key)
    keep.push(item)
  }
  const groupKey = item => item.entries.map(entry => entry.entryId).sort().join(' ')
  const groups = new Map()
  for (const item of keep) groups.set(groupKey(item), [...groups.get(groupKey(item)) ?? [], item])
  // 整组放进来，放不下的组留到明天；按组出现的先后（daily 的卷序）排。
  const picked = []
  for (const items of groups.values()) {
    if (picked.length + items.length > maxRows) { if (!picked.length) picked.push(...items.slice(0, maxRows)); continue }
    picked.push(...items)
  }
  return picked.map((item, idx) => ({ ...item, idx, sourceIdx: item.idx, sourceDir: item.sourceDir }))
}

// 优先名单：每行一个 entryId 的文本，或 JSON（数组，或 { entryIds | entries | items: [...] }，元素是 id 或带 entryId 的对象）。
export function readPriority(file) {
  const text = readFileSync(file, 'utf8')
  const ids = value => (Array.isArray(value) ? value : value.entryIds ?? value.entries ?? value.items ?? []).map(item => typeof item === 'string' ? item : item.entryId)
  try { return ids(JSON.parse(text)).filter(Boolean) } catch { return text.split(/\s+/).filter(line => line.startsWith('w:') || line.startsWith('x:')) }
}

export function groupedText(items) {
  const groups = new Map()
  for (const item of items) {
    const key = item.entries.map(entry => entry.entryId).sort().join(' ')
    groups.set(key, [...groups.get(key) ?? [], item])
  }
  const lines = []
  for (const items of groups.values()) {
    lines.push(`## ${items[0].entries.map(entry => entry.headword ?? entry.entryId).join(' / ')}（${items.length} 处）`)
    for (const entry of items[0].entries) for (const sense of entry.senses) {
      lines.push(`- ${sense.senseId}  ${sense.pos ?? ''} ${sense.glossZh ?? ''}${sense.folded ? '（折叠义）' : ''}${sense.form ? `（仅 ${sense.form}）` : ''}`)
    }
    for (const item of items) lines.push(`${item.idx}｜${item.marked}${item.formNote ? `　〔${item.formNote}〕` : ''}`)
    lines.push('')
  }
  return lines.join('\n')
}

const ENTRIES_DIR = path.resolve(here, '../../../server/paper-dictionary/otter-data/entries')
function loadJudgedPhraseSpans(paperIds) {
  const phraseIds = new Set()
  if (existsSync(ENTRIES_DIR)) for (const name of readdirSync(ENTRIES_DIR)) {
    if (!name.endsWith('.json')) continue
    const entry = readJson(path.join(ENTRIES_DIR, name))
    if (entry.kind === 'phrase') phraseIds.add(entry.entryId)
  }
  const ledgerLines = readLines(path.join(LIBRARY, 'picks-ledger.ndjson')).filter(line => paperIds.has(line.paperId))
  return judgedPhraseSpans({ ledgerLines, phraseIds })
}

function agentPack(dirs, { maxRows = AGENT_PACK_DEFAULT_ROWS, priorityFile = null, gaokaoFirstFile = null, tier = 'gaokao' } = {}) {
  // --tier gaokao（默认，每日任务照旧只收真题）| mock（集中判模拟卷，指导验收 12-21）| all
  if (!['gaokao', 'mock', 'all'].includes(tier)) throw new Error('agent-pack --tier 只能是 gaokao、mock 或 all')
  const tiers = new Set(tier === 'all' ? ['gaokao', 'mock'] : [tier])
  if (!dirs.length) throw new Error('agent-pack 要给当天 daily 的工作目录（daily 输出 results[].work）')
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 5000) throw new Error('--max-rows 要是 1 到 5000 的整数')
  const skip = agentSkipEntries()
  const packets = dirs.map(dir => readLines(path.join(dir, 'packet.ndjson')).map(item => ({ ...item, sourceDir: dir })))
  const all = packets.flat().length
  const priority = new Set(priorityFile ? readPriority(priorityFile) : [])
  const gaokaoFirst = new Set(gaokaoFirstFile ? readPriority(gaokaoFirstFile) : [])
  const unsure = recentAgentUnsure(readLines(path.join(LIBRARY, AGENT_UNSURE_FILE)))
  const phraseSpans = loadJudgedPhraseSpans(new Set(packets.flat().map(item => item.paperId)))
  // 旧工作目录的题面可能还列着撤下的义项，出包时再滤一遍。
  const items = agentPackItems(packets, skip, maxRows, priority, unsure, { phraseSpans, gaokaoFirst, tiers }).map(item => withFinalGlosses(withoutMovedSenses(item)))
  const unsureSkipped = packets.flat().filter(item => unsure.has(agentItemKey(item))).length
  const inPhraseSkipped = packets.flat().filter(item => insideJudgedPhrase(item, phraseSpans)).length
  const bareSkipped = packets.flat().filter(item => isBareItem(item) && !item.entries.some(entry => priority.has(entry.entryId))).length
  const properSkipped = packets.flat().filter(item => !isBareItem(item) && isProperNameItem(item) && !item.entries.some(entry => priority.has(entry.entryId))).length
  const dir = mkdtempSync(path.join(tmpdir(), 'otter-sense-agent-'))
  writeLines(path.join(dir, 'packet.ndjson'), items)
  writeFileSync(path.join(dir, 'grouped.md'), groupedText(items))
  const skipped = packets.flat().filter(item => item.entries.every(entry => skip.has(entry.entryId))).length
  const urgentRows = items.filter(item => item.entries.some(entry => priority.has(entry.entryId))).length
  writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ agentPack: true, sources: dirs, rows: items.length, inSources: all, skippedFunctionWords: skipped, skippedUnsure: unsureSkipped, skippedInJudgedPhrase: inPhraseSkipped, skippedBare: bareSkipped, skippedProperName: properSkipped, priorityRows: urgentRows,
    gaokaoFirstRows: items.filter(item => item.entries.some(entry => gaokaoFirst.has(entry.entryId))).length }, null, 2))
  if (priority.size) say(`缺例句词条优先：${urgentRows} 处`)
  say(`Agent 题包 ${items.length} 处（来自 ${dirs.length} 个目录共 ${all} 处，虚词跳过 ${skipped}，7 天内判不出的跳过 ${unsureSkipped}，已判短语里的单词跳过 ${inPhraseSkipped}，1–3 个词的句子跳过 ${bareSkipped}，句中专名跳过 ${properSkipped}）：看 ${path.join(dir, 'grouped.md')}，`
    + `答案按 idx 写 ${path.join(dir, 'answers.ndjson')}，再跑 sense-judge.mjs apply ${dir}`)
  return dir
}

// 全卷重建新增的待判处自动进清单（指导验收线程 12-24）。存储线程每次重建后把新增的处导进 <增量目录>/<日期>/papers/*.json
// （契约 §7.1「重建增量文件」）。以前新词条的处只靠每日任务一天读 12 份卷慢慢捞、模拟卷又不进 Agent 题包，攒了 4.5 万处才发现。
// 这里只读文件、不连服务器：真题模拟都收，虚词、已判短语里的词、台账里定过的处照样跳过，按来由分四类记数：
// cloze-option 完形选项（每项都有结论才写这一题）、new-entry 新词条、changed-text 这段文字没判过（多为返修段）、other 其余。
export const REBUILD_CLASSES = ['cloze-option', 'new-entry', 'changed-text', 'other']
const blockHashKey = row => `${row.paperId}|${row.blockKey}|${row.blockHash}`
const clozeQuestion = item => {
  let key
  try { key = JSON.parse(item.blockKey) } catch { return null }
  return /:cloze(\b|$)/.test(key[0]) && key[1] === 'option' ? String(key[2]).split(':').slice(0, -2).join(':') : null
}
export function rebuildClass(item, { seenEntries = {}, judgedBlocks = new Set() } = {}) {
  if (clozeQuestion(item)) return 'cloze-option'
  if ((item.newCandidates ?? []).some(id => !seenEntries[id])) return 'new-entry'
  return judgedBlocks.has(blockHashKey(item)) ? 'other' : 'changed-text'
}
export function rebuildItems(delta, { skipLines = [], noSense = [], functionWords = agentSkipEntries(), seenEntries = {}, judgedBlocks = new Set(), staleNone = [] } = {}) {
  // 增量文件只在顶层写 paperId，每处自己没有；不补的话写回全被拒（incomplete），各台账的键也对不上。
  const queue = { ...delta, items: delta.items.map(item => ({ ...item, paperId: delta.paper.paperId })) }
  const isPhrase = item => (item.candidates ?? []).some(id => queue.entries?.[id]?.kind === 'phrase')
  const kept = dropNoSense(dropStaleNone(dropSkippedPhrases(queue, new Set(skipLines.map(skipKey)),
    new Set(skipLines.filter(line => line.pick === 'UNSURE').map(skipKey))), staleNone),
    // 完形选项只有一个人判过「没有合适义」的重新出题，等第二个人判。
    noSense.filter(line => line.confirmed || !clozeQuestion(line)))
  const held = phraseHold(kept, isPhrase)
  const skipped = { functionWords: 0, inPendingPhrase: 0 }
  const items = kept.items.filter(item => {
    if (item.candidates.every(id => functionWords.has(id))) { skipped.functionWords += 1; return false }
    if (held(item)) { skipped.inPendingPhrase += 1; return false }
    return true
  })
  // 这一题还要有结论的处数：出题的，加上拿不准而挂起的短语（不在题包里，所以整题写不出去）。
  // 虚词、短语盖住的词、两个人都判没有合适义的，已有结论，不算。
  const sizes = new Map()
  for (const item of [...items, ...kept.heldPhrases ?? []]) { const question = clozeQuestion(item); if (question) sizes.set(question, (sizes.get(question) ?? 0) + 1) }
  return { skipped, items: items.map(item => {
    const question = clozeQuestion(item)
    return { ...packetItem(item, queue, 0), pendingClass: rebuildClass(item, { seenEntries, judgedBlocks }),
      ...(question ? { rowClass: 'cloze-option', optionGroup: question, optionGroupSize: sizes.get(question) }
        : isBareItem(item) ? { rowClass: 'short' } : {}) }
  }) }
}
const REBUILD_DELTA = process.env.OTTER_REBUILD_DELTA || path.join(LIBRARY, '..', 'rebuild-delta')
const REBUILD_PACKED = 'packed.json'
export const unpackedRebuilds = root => !existsSync(root) ? [] : readdirSync(root).sort()
  // summary.json 是导出的最后一步：没有它就是还没导完，等下次。
  .filter(name => existsSync(path.join(root, name, 'papers')) && existsSync(path.join(root, name, 'summary.json')) && !existsSync(path.join(root, name, REBUILD_PACKED))).map(name => path.join(root, name))
const rebuildContext = () => {
  const seenFile = path.join(LIBRARY, 'seen-senses.json')
  return { skipLines: readLines(path.join(LIBRARY, 'phrase-skip.ndjson')), noSense: readLines(path.join(LIBRARY, NO_SENSE_FILE)),
    staleNone: readLines(path.join(LIBRARY, STALE_NONE_FILE)), seenEntries: existsSync(seenFile) ? readJson(seenFile) : {},
    judgedBlocks: new Set(readLines(path.join(LIBRARY, 'picks-ledger.ndjson')).filter(row => row.anchor).map(row => blockHashKey(row.anchor))) }
}
export function rebuildPack(delta) {
  const context = rebuildContext()
  const files = readdirSync(path.join(delta, 'papers')).filter(name => name.endsWith('.json')).sort()
  // 增量是重建后导出的：重建前写回的短语以线上为准（见 insideJudgedPhrase）。
  const { rebuiltAt: readAt } = readJson(path.join(delta, 'summary.json'))
  const skipped = { functionWords: 0, inPendingPhrase: 0 }
  const rows = files.flatMap(name => {
    const result = rebuildItems({ ...readJson(path.join(delta, 'papers', name)), ...(readAt ? { readAt } : {}) }, context)
    for (const key of Object.keys(skipped)) skipped[key] += result.skipped[key]
    return result.items
  }).map((item, idx) => ({ ...item, idx }))
  const counts = Object.fromEntries(REBUILD_CLASSES.map(name => [name, rows.filter(row => row.pendingClass === name).length]))
  const summary = { agentPack: true, at: new Date().toISOString(), sources: [delta], papers: files.length, rows: rows.length, counts, skipped }
  const dir = path.join(delta, 'agent-pack')
  mkdirSync(dir, { recursive: true })
  writeLines(path.join(dir, 'packet.ndjson'), rows)
  writeFileSync(path.join(dir, 'grouped.md'), groupedText(rows))
  writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2))
  // 最后才记「出过包」：中途失败，下次重来。
  writeFileSync(path.join(delta, REBUILD_PACKED), JSON.stringify(summary, null, 2))
  say(`重建新增待判 ${rows.length} 处（${files.length} 份卷）：${REBUILD_CLASSES.map(name => `${name} ${counts[name]}`).join('，')}；虚词跳过 ${skipped.functionWords}，待判短语里的词先挂起 ${skipped.inPendingPhrase}。题包 ${dir}`)
  return summary
}

// —— 每日判义：按「线上还空着的实词」触发，只判不写（指导验收 12-26；口径和账本见 openPlaces.mjs）——
// open-plan   只读一次总表，列出今天要读哪几份、多出几处，不读卷、不写任何东西。
// open-read   按计划读卷（真题先），出一个题包；一份卷要么整份进包，要么今天不读。要 manifest.openDaily 为 true 才跑。
// apply <题包> --judge-only   答案记进等写的账和各台账，不发写回。
// open-pack --only phrase|word   Owner 点头后把等写的出成写回包，再照常 apply。先短语；出包前每份卷重读一次队列。
export const OPEN_BOOKS_FILE = 'open-books.json'
const picksLedger = () => readLines(path.join(LIBRARY, 'picks-ledger.ndjson')).filter(row => row.anchor)
const openWaiting = (ledger = picksLedger()) => stillWaiting(readLines(path.join(LIBRARY, OPEN_WAITING_FILE)), ledger)
function openSenses() {
  const catalog = senseCatalog()
  return id => (catalog.get(id)?.senses ?? []).map(sense => sense.senseId).sort().join(',')
}
async function openState() {
  requireLedgers()
  const { papers } = await api('GET', '/api/paper-dictionary/sense-queue')
  const ledger = picksLedger()
  const waiting = openWaiting(ledger)
  const settled = readLines(path.join(LIBRARY, OPEN_SETTLED_FILE))
  // 账本几十万行，只看最早一次读卷之后写的。
  const since = settled.reduce((min, line) => line.at < min ? line.at : min, '9')
  const filled = filledPlaces([...openNamesLedger().values()], ledger.filter(row => row.at > since))
  const sensesOf = openSenses()
  const wanted = papers.filter(paper => !TIER || paper.tier === TIER)
  const plan = openPlan([...queueOrder(wanted, paper => paper.pendingContent ?? 1), ...wanted.filter(paper => paper.pendingContent === 0)],
    { settled, waiting, filled, sensesOf })
  return { plan, waiting, sensesOf }
}
export const HELD_TOO_LONG_DAYS = 30
export const heldTooLong = (held, now = Date.now()) => held.filter(item => now - Date.parse(item.at) > HELD_TOO_LONG_DAYS * 86400_000).map(item => item.e)
function openSummary(plan, waiting) {
  const tiers = tier => {
    const rows = plan.filter(paper => paper.tier === tier)
    return { papers: rows.length, read: rows.filter(paper => paper.read).length, pending: rows.reduce((sum, paper) => sum + (paper.pending ?? 0), 0),
      fresh: rows.reduce((sum, paper) => sum + paper.fresh, 0), counting: rows.filter(paper => paper.why === 'counting').length }
  }
  const manifest = path.join(LIBRARY, 'manifest.json')
  return { gaokao: tiers('gaokao'), mock: tiers('mock'), waitingToWrite: waiting.length,
    namesToWrite: nameBatches(openNamesLedger()).flat().length,
    heldOver30Days: heldTooLong(existsSync(manifest) ? readJson(manifest).heldEntries ?? [] : []).length,
    toRead: plan.filter(paper => paper.read).map(({ paperId, tier, why, pending, known, fresh }) => ({ paperId, tier, why, pending, known, fresh })) }
}
async function openPlanCommand() {
  const { plan, waiting } = await openState()
  console.log(JSON.stringify(openSummary(plan, waiting), null, 2))
}
// 一份卷的队列 → 题（完形按题、1–3 个词的句子带标记；虚词、专名、7 天内拿不准的、等写的不出）和底账。纯函数。
// names：按规则当专名、不出词义题的处，交 open-names；words：专名那边两人都说是普通词的，照常出词义题。
export function openPaperItems(queue, { waiting = [], context = {}, functionWords = agentSkipEntries(), unsure = new Set(), words = new Set() } = {}) {
  const raw = dropStale(queue)
  const { items } = rebuildItems({ ...dropWaiting(raw, waiting), readAt: queue.readAt }, { ...context, functionWords })
  const isName = item => isProperNameItem(item) && !words.has(placeKey(item))
  const asked = items.filter(item => !isName(item) && !unsure.has(agentItemKey(item)))
  return { items: asked, names: items.filter(isName), books: openBooks(raw, new Set(asked.map(placeKey)), { functionWords, waiting }) }
}
async function openRead({ max = QUEUE_READS_PER_DAY, maxRows = AGENT_PACK_DEFAULT_ROWS } = {}) {
  if (!Number.isInteger(max) || max < 1 || max > 20) throw new Error('--max 要是 1 到 20 的整数')
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 5000) throw new Error('--max-rows 要是 1 到 5000 的整数')
  const manifest = path.join(LIBRARY, 'manifest.json')
  if (!existsSync(manifest) || readJson(manifest).openDaily !== true) throw new Error('每日判义没打开（manifest.openDaily）：恢复要 Owner 点头，先用 open-plan 看今天有什么')
  const { plan, waiting } = await openState()
  const context = rebuildContext()
  const unsure = recentAgentUnsure(readLines(path.join(LIBRARY, AGENT_UNSURE_FILE)))
  const words = nameWords(openNamesLedger())
  const rows = []
  const names = []
  const books = []
  const tooBig = []
  // 只是对账的（fewer）排在后面，别占掉有新空位的名额。
  const toRead = plan.filter(paper => paper.read)
  for (const paper of [...toRead.filter(paper => paper.why !== 'fewer'), ...toRead.filter(paper => paper.why === 'fewer')].slice(0, max)) {
    // 整份装不下的不读：新导的整卷走集中判，别拆开占掉几天。
    if (paper.fresh > maxRows - rows.length) { tooBig.push({ paperId: paper.paperId, fresh: paper.fresh }); continue }
    if (!(await takeQueueRead(paper.paperId))) { say(queueReadsExhausted().message); break }
    const readAt = new Date().toISOString()
    const queue = { ...await api('GET', `/api/paper-dictionary/sense-queue/${encodeURIComponent(paper.paperId)}`), readAt }
    const result = openPaperItems(queue, { waiting: waiting.filter(line => line.paperId === paper.paperId), context, unsure, words })
    rows.push(...result.items)
    names.push(...result.names)
    books.push({ paperId: paper.paperId, versionName: queue.paper.versionName ?? null, places: result.books })
    if (lastHeaderMs > PHRASE_SLOW_MS) { say(`读 ${paper.paperId} 用了 ${lastHeaderMs} ms（> 1 秒），今天停止读取`); break }
    await sleep(PHRASE_GAP_MS)
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'otter-sense-open-'))
  const packet = rows.map((item, idx) => ({ ...item, idx }))
  writeLines(path.join(dir, 'packet.ndjson'), packet)
  writeFileSync(path.join(dir, 'grouped.md'), groupedText(packet))
  writeFileSync(path.join(dir, OPEN_BOOKS_FILE), JSON.stringify(books))
  writeLines(path.join(dir, NAMES_SKIPPED_FILE), names)
  const summary = { agentPack: true, open: true, at: new Date().toISOString(), papers: books.length, rows: packet.length, tooBig, ...openSummary(plan, waiting) }
  writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2))
  say(`今天读 ${books.length} 份，出题 ${packet.length} 处${tooBig.length ? `，整份装不下、没读的 ${tooBig.length} 份` : ''}：看 ${path.join(dir, 'grouped.md')}，答案写 answers.ndjson，再跑 apply ${dir} --judge-only`)
  console.log(JSON.stringify({ work: dir, ...summary }, null, 2))
}
// 专名（BUB-564）：词义题答完以后跑。两个人各写 names/a.ndjson、names/b.ndjson，不一致的由第三个人写 names/c.ndjson。
//   open-names <题包>         出 names/packet.ndjson、names/grouped.md
//   open-names-settle <题包>  结账，记进 open-names.ndjson；要在 apply --judge-only 之前跑
//   open-names-write --concentrated --rule-version <名字> [--dry-run]  Owner 点头后写库：每批先预演，再按预演的 rows、digest 执行
const NAMES_SKIPPED_FILE = 'names-skipped.ndjson'
const openNamesLedger = () => latestNames(readLines(path.join(LIBRARY, OPEN_NAMES_FILE)))
const addNames = lines => { if (lines.length) appendFileSync(path.join(LIBRARY, OPEN_NAMES_FILE), lines.map(line => JSON.stringify(line) + '\n').join('')) }
function openNames(dir) {
  const answers = path.join(dir, 'answers.ndjson')
  const packet = readLines(path.join(dir, 'packet.ndjson'))
  if (packet.length && !existsSync(answers)) throw new Error('词义题还没答：判词义时认出的专名（pick NONE、name: true）要一起出')
  const folder = path.join(dir, 'names')
  if (existsSync(path.join(folder, 'packet.ndjson'))) throw new Error(`已经出过了：${folder}`)
  const items = nameItems(readLines(path.join(dir, NAMES_SKIPPED_FILE)), packet, readLines(answers), openNamesLedger())
  mkdirSync(folder, { recursive: true })
  writeLines(path.join(folder, 'packet.ndjson'), items)
  writeFileSync(path.join(folder, 'grouped.md'), nameSheet(items))
  say(`专名题 ${items.length} 处：${path.join(folder, 'grouped.md')}，两个互不看答案的人各写 a.ndjson、b.ndjson，再跑 open-names-settle ${dir}`)
}
function openNamesSettle(dir) {
  const folder = path.join(dir, 'names')
  const file = name => path.join(folder, name)
  if (!existsSync(file('packet.ndjson'))) throw new Error(`还没出专名题：先跑 open-names ${dir}`)
  if (existsSync(file('settled.json'))) throw new Error(`这一包已经结过账：${file('settled.json')}`)
  const { lines, disputed } = settleNames(readLines(file('packet.ndjson')), readLines(file('a.ndjson')), readLines(file('b.ndjson')),
    existsSync(file('c.ndjson')) ? readLines(file('c.ndjson')) : null)
  if (disputed.length && !existsSync(file('c.ndjson'))) {
    writeFileSync(file('disputed.md'), nameSheet(disputed))
    throw new Error(`两人不一致 ${disputed.length} 处，没记账：把 ${file('disputed.md')} 交给没看过答案的第三个人，写 c.ndjson 再跑`)
  }
  addNames(lines)
  const totals = {}
  for (const { state } of lines) totals[state] = (totals[state] ?? 0) + 1
  writeFileSync(file('settled.json'), JSON.stringify({ rows: lines.length, disputed: disputed.length, ...totals }))
  say(`专名 ${lines.length} 处记账：${JSON.stringify(totals)}，两人不一致 ${disputed.length} 处`)
}
// send / waitSlot / record 可替换，检查里不连服务器、不碰账本。拒收超过 5%、单批超过 15 秒就停；已写的照记。
export async function writeNames(batches, { ruleVersion, reason, dryRun = false },
  { send = body => api('POST', '/api/paper-dictionary/name-marks', body), waitSlot = waitWriteSlot, record = recordChunk, save = addNames } = {}) {
  const total = { accepted: 0, rejected: {} }
  for (const batch of batches) {
    const body = { action: 'mark', reason, ruleVersion, rows: batch.map(nameRow) }
    const plan = await send({ ...body, dryRun: true })
    let done = { accepted: plan.rows, rejected: plan.rejected }
    let took = 0
    if (!dryRun && plan.rows) {
      await waitSlot(plan.rows)
      record('name', batch)
      const started = Date.now()
      done = await send({ ...body, expect: { rows: plan.rows, digest: plan.digest } })
      took = Date.now() - started
    }
    if (!dryRun) save(writtenNames(batch, done.rejected))
    total.accepted += done.accepted
    for (const { reason: why } of done.rejected) total.rejected[why] = (total.rejected[why] ?? 0) + 1
    if (dryRun) continue
    if (done.rejected.length / batch.length > 0.05) throw new Error(`这一批 ${batch.length} 处拒收 ${done.rejected.length} 处，超过 5%，停：${JSON.stringify(total)}`)
    if (took > 15_000) throw new Error(`单批用了 ${took} ms（> 15 秒），停：${JSON.stringify(total)}`)
  }
  return total
}
async function openNamesWrite(ruleVersion, { dryRun }) {
  if (!CONCENTRATED) throw new Error('open-names-write 要带 --concentrated')
  if (!/^[a-z0-9]+(-[a-z0-9]+)+$/.test(ruleVersion ?? '')) throw new Error('open-names-write 要给 --rule-version：小写字母、数字和连字符，按它整批撤')
  requireLedgers()
  const total = await writeNames(nameBatches(openNamesLedger()), { ruleVersion, reason: '专名两人盲判一致（每日判义）', dryRun })
  console.log(JSON.stringify({ dryRun, ruleVersion, ...total }, null, 2))
}
// 结账用的答案：键 → 义项、NONE、UNSURE。能写的以 rows 为准（撤下的义项已换成去处）。
//   完形按题：有一项漏答、或只有一个人判「没有合适义」，整题没结论；有一项拿不准，整题留空。纯函数。
export function openPicks(packet, answers, rows) {
  const answer = new Map(answers.map(line => [line.idx, line]))
  const row = new Map(rows.map(line => [placeKey(line), line.senseId]))
  const own = item => {
    const line = answer.get(item.idx)
    if (!line) return null
    if (line.pick === 'NONE') return optionKey(item) && !isPhraseRow(item) && line.second !== 'NONE' ? null : 'NONE'
    return line.pick === 'UNSURE' ? 'UNSURE' : row.get(placeKey(item)) ?? null
  }
  const questions = new Map()
  for (const item of packet) if (optionKey(item)) questions.set(optionKey(item), [...questions.get(optionKey(item)) ?? [], own(item)])
  return new Map(packet.map(item => {
    const all = questions.get(optionKey(item)) ?? []
    return [placeKey(item), all.includes(null) ? null : all.includes('UNSURE') ? 'UNSURE' : own(item)]
  }).filter(([, pick]) => pick !== null))
}
// 盲审（指导验收 12-26）：每天判的题抽 10%、至少 20 处（不足全抽）给另一个人，只给题不给答案。
//   open-review <题包>  出 blind/packet.ndjson 和 blind/grouped.md；答案写 blind/answers.ndjson。没审过不能结账。
//   不一致的不进等写，记进 open-differ.ndjson，算没结论，下次重新出题，而且必进盲审（不占 10% 的名额）：
//   第二次一致就进等写，还不一致记「拿不准」留空，算有结论。这份卷重发、正文改了、词条换了义项，这笔账作废。
//   一致率只算随机抽的，< 85% 整包停下。
export const OPEN_DIFFER_FILE = 'open-differ.ndjson'
export const differKey = (item, versionName, sensesOf) => JSON.stringify([placeKey(item), versionName ?? null, item.entries.map(entry => [entry.entryId, sensesOf(entry.entryId)])])
export function openReviewSample(packet, again, seed) {
  const must = packet.filter(again).map(item => ({ ...item, again: true }))
  const rest = packet.filter(item => !again(item))
  return [...must, ...shuffled(rest, seed).slice(0, openReviewSize(rest.length))].sort((a, b) => a.idx - b.idx)
}
function openDiffer(dir) {
  const versions = new Map(readJson(path.join(dir, OPEN_BOOKS_FILE)).map(book => [book.paperId, book.versionName]))
  const sensesOf = openSenses()
  return item => differKey(item, versions.get(item.paperId), sensesOf)
}
export const OPEN_REVIEW_FLOOR = 0.85
export const openReviewSize = count => Math.min(count, Math.max(20, Math.ceil(count / 10)))
function openReview(dir) {
  const packet = readLines(path.join(dir, 'packet.ndjson'))
  const blind = path.join(dir, 'blind')
  if (existsSync(path.join(blind, 'packet.ndjson'))) throw new Error(`已经抽过了：${blind}，不重抽`)
  mkdirSync(blind, { recursive: true })
  const keyOf = openDiffer(dir)
  const differed = new Set(readLines(path.join(LIBRARY, OPEN_DIFFER_FILE)).map(line => line.key))
  const sample = openReviewSample(packet, item => differed.has(keyOf(item)), dir)
  writeFileSync(path.join(blind, 'grouped.md'), groupedText(sample))
  writeLines(path.join(blind, 'packet.ndjson'), sample)
  say(`抽 ${sample.length} / ${packet.length} 处（上次不一致、这次必审的 ${sample.filter(item => item.again).length}）：把 ${path.join(blind, 'grouped.md')} 交给没看过答案的人，答案写 ${path.join(blind, 'answers.ndjson')}`)
}
// 两边的答案 → 第一次不一致的（differ）、第二次还不一致的（unsettled）和一致率。漏答的报错，不当一致。纯函数。
export function openReviewResult(sample, answers, blind) {
  const mine = new Map(answers.map(line => [line.idx, line.pick]))
  const other = new Map(blind.map(line => [line.idx, line.pick]))
  const missing = sample.filter(item => !other.has(item.idx)).length
  if (missing) throw new Error(`盲审还有 ${missing} 处没答`)
  const judged = sample.filter(item => mine.has(item.idx))
  const differ = judged.filter(item => mine.get(item.idx) !== other.get(item.idx)).map(item => item.idx)
  const again = new Set(sample.filter(item => item.again).map(item => item.idx))
  const first = differ.filter(idx => !again.has(idx))
  const drawn = judged.filter(item => !again.has(item.idx)).length
  return { sampled: judged.length, differ: first, unsettled: differ.filter(idx => again.has(idx)), agreement: drawn ? (drawn - first.length) / drawn : 1 }
}
function reviewedAnswers(dir, packet, answers) {
  if (!packet.length) return answers
  const sample = readLines(path.join(dir, 'blind', 'packet.ndjson'))
  if (!sample.length) throw new Error(`还没盲审：先跑 open-review ${dir}`)
  const { sampled, differ, unsettled, agreement } = openReviewResult(sample, answers, readLines(path.join(dir, 'blind', 'answers.ndjson')))
  appendFileSync(path.join(LIBRARY, 'open-review.ndjson'), JSON.stringify({ at: new Date().toISOString(), work: dir, sampled, differ: differ.length, unsettled: unsettled.length, agreement }) + '\n')
  say(`盲审 ${sampled} 处，不一致 ${differ.length} 处，第二次还不一致、记拿不准的 ${unsettled.length} 处`)
  if (agreement < OPEN_REVIEW_FLOOR) throw new Error(`盲审一致率 ${(agreement * 100).toFixed(1)}%，低于 ${OPEN_REVIEW_FLOOR * 100}%：整包不记账，报指导验收线程`)
  const drop = new Set(differ)
  const keyOf = openDiffer(dir)
  const lines = packet.filter(item => drop.has(item.idx)).map(item => JSON.stringify({ at: new Date().toISOString(), key: keyOf(item), work: dir }) + '\n')
  if (lines.length) appendFileSync(path.join(LIBRARY, OPEN_DIFFER_FILE), lines.join(''))
  const unsure = new Set(unsettled)
  return answers.filter(line => !drop.has(line.idx)).map(line => unsure.has(line.idx) ? { idx: line.idx, pick: 'UNSURE' } : line)
}
function settleOpen(dir, packet, answers, rows) {
  const at = new Date().toISOString()
  const picks = openPicks(packet, answers, rows)
  const byKey = new Map(packet.map(item => [placeKey(item), item]))
  const sensesOf = openSenses()
  // 专名那边说是普通词的，还没判词义：算没结论，下次读到就出题。
  const words = nameWords(openNamesLedger())
  const settledLines = []
  const waitingLines = []
  const totals = { waiting: 0, settled: 0, open: 0 }
  for (const { paperId, versionName, places } of readJson(path.join(dir, OPEN_BOOKS_FILE))) {
    const { settled, places: left, open, waiting, senses } = settleBooks(
      places.map(place => place.state === 'settled' && words.has(place.key) ? { ...place, state: 'asked' } : place), picks, sensesOf)
    settledLines.push({ at, paperId, versionName, settled, places: left, senses })
    for (const [key, { rows: count, covers }] of waiting) {
      const item = byKey.get(key)
      waitingLines.push({ at, ...item, pick: picks.get(key), rows: count, covers, ...(isPhraseRow(item) ? { phrase: true } : {}) })
    }
    totals.waiting += waiting.size
    totals.settled += settled
    totals.open += open
  }
  // 先记等写的，再记剩下的：中途断了，下次只会多读一遍，不会漏读。
  const add = (file, lines) => { if (lines.length) appendFileSync(path.join(LIBRARY, file), lines.map(line => JSON.stringify(line) + '\n').join('')) }
  add(OPEN_WAITING_FILE, waitingLines)
  add(OPEN_SETTLED_FILE, settledLines)
  say(`只判不写：等写 ${totals.waiting} 处；留空有结论 ${totals.settled} 行，还没结论 ${totals.open} 行`)
  return totals
}
async function openPack(only) {
  if (!['phrase', 'word'].includes(only)) throw new Error('open-pack 要给 --only phrase 或 --only word')
  // 每份卷重读一次；按平常每天 12 份，攒下的卷要分几天才写完。Owner 点过的批次走集中读的上限，一个时段写完。
  if (!CONCENTRATED) throw new Error('open-pack 要带 --concentrated（集中读的上限）')
  requireLedgers()
  // external：走别的题包写的（集中判、单独请 Owner 点头的批次），这里只占账，不出包。
  const waiting = openWaiting().filter(line => !line.external)
  const phrases = waiting.filter(line => line.phrase)
  if (only === 'word' && phrases.length) throw new Error(`还有 ${phrases.length} 处短语没写，先写短语（open-pack --only phrase）`)
  const lines = only === 'phrase' ? phrases : waiting
  // 写之前重读：短语刚写进去，或这几天别处写过、重发过，已经不在待判里的不写。
  const queues = []
  for (const paperId of new Set(lines.map(line => line.paperId))) {
    if (!(await takeQueueRead(paperId))) { throw queueReadsExhausted() }
    queues.push({ ...await api('GET', `/api/paper-dictionary/sense-queue/${encodeURIComponent(paperId)}`), paperId, readAt: new Date().toISOString() })
    await sleep(PHRASE_GAP_MS)
  }
  const readAt = new Map(queues.map(queue => [queue.paperId, queue.readAt]))
  const { keep, gone } = stillPending(lines.filter(line => readAt.has(line.paperId)), queues)
  if (gone.length) {
    appendFileSync(path.join(LIBRARY, OPEN_WAITING_FILE), gone.map(line => JSON.stringify({ ...line, at: new Date().toISOString(), dropped: true }) + '\n').join(''))
    say(`重读以后不在待判里的 ${gone.length} 处不写`)
  }
  // 完形整题的结论在判的那天核过；这里按实际要写的几项重数，免得写回时当成缺项。
  const sizes = new Map()
  for (const line of keep) if (optionKey(line)) sizes.set(optionKey(line), (sizes.get(optionKey(line)) ?? 0) + 1)
  const dir = mkdtempSync(path.join(tmpdir(), 'otter-sense-agent-'))
  writeLines(path.join(dir, 'packet.ndjson'), keep.map((line, idx) => ({ ...line, idx, readAt: readAt.get(line.paperId), ...(optionKey(line) ? { optionGroupSize: sizes.get(optionKey(line)) } : {}) })))
  writeLines(path.join(dir, 'answers.ndjson'), keep.map((line, idx) => ({ idx, pick: line.pick })))
  writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ agentPack: true, at: new Date().toISOString(), only, rows: keep.length }, null, 2))
  say(`${only === 'phrase' ? '短语' : '单词'}写回包 ${keep.length} 处：${dir}，打好快照、排上时段后跑 apply ${dir} --concentrated --rule-version <名字>`)
}

export const skipKey = row => [row.paperId, row.blockKey, row.sentence, row.start, row.end, row.blockHash].join('|')
export const PHRASE_SWEEP_DAYS = 7
export function recentlySwept(lines, now = Date.now()) {
  return new Set(lines.filter(line => now - Date.parse(line.at) < PHRASE_SWEEP_DAYS * 86400_000).map(line => line.paperId))
}

// 自动两路判光的卷（规划线程 12-16 定）：和 phrase-swept 同一格式 { at, paperId }，7 天内 daily 不读，读取额度往后排。
// 提前放回：这份卷之后有 Agent 写回（apply 记 { at, paperId, release: true }），或卷重建过（列表的 indexedAt 晚于记账时间），
// 两种情况近邻样本或待判行都变了。编辑判义看不到，靠 7 天到期兜底。
export function autoSweptPapers(lines, papers = [], now = Date.now()) {
  const latest = new Map()
  for (const line of lines) if (!latest.has(line.paperId) || line.at >= latest.get(line.paperId).at) latest.set(line.paperId, line)
  const indexedAt = new Map(papers.map(paper => [paper.paperId, paper.indexedAt ? Date.parse(paper.indexedAt) : null]))
  return new Set([...recentlySwept([...latest.values()].filter(line => !line.release), now)]
    .filter(paperId => !(indexedAt.get(paperId) > Date.parse(latest.get(paperId).at))))
}

// 短语误配放回的卷：放回时间晚于「写完」的，那条「写完」不算数，这份卷要再读一遍（集中判的 --skip-done-since 也听它）。
const isPhraseRow = item => item.entries.some(entry => /\s/.test(entry.headword ?? ''))
export const PHRASE_NONE_RELEASE = 'phrase-none'
export function doneAfterRelease(doneLines, sweptLines) {
  const released = new Map()
  for (const line of sweptLines) {
    if (line.reason === PHRASE_NONE_RELEASE && !(released.get(line.paperId) >= line.at)) released.set(line.paperId, line.at)
  }
  return doneLines.filter(line => !(released.get(line.paperId) > line.at))
}
// 总表检查：短语已判误配、里面的实词还待判又没写原因的处，应当一处没有。reasonOf(row) 回这一处的原因，没有就回空。
export function unexplainedPhraseWords(skipLines, pending, reasonOf) {
  const key = line => `${line.paperId}|${line.blockKey}|${line.sentence}`
  const spans = new Map()
  for (const line of skipLines) if (line.pick === 'NONE') spans.set(key(line), [...spans.get(key(line)) ?? [], line])
  return pending.filter(row => (spans.get(key(row)) ?? []).some(span => span.start <= row.start && row.end <= span.end
    && span.end - span.start > row.end - row.start) && !reasonOf(row))
}
// 反过来：短语已判成义项的，里面固定词的单词行不再写（和出题包同一条规则）。返回能写的和拿掉的。
export function splitInsidePhrase(rows, spans) {
  const inside = row => insideJudgedPhrase({ ...row, entries: [{ entryId: row.entryId }] }, spans)
  return { keep: rows.filter(row => !inside(row)), inside: rows.filter(inside) }
}

// 短语题包（phrases 出的，目录里有 summary.json 的 papers）apply 后：整份卷的短语行都在题包里、且都有答案的，记为已扫过。
// 写回出问题（大批拒收）或有答案因额度留在 deferred.ndjson 时，不记已扫过，下次照常读这些卷。
export function markPhraseSwept(dir, packet, answers, { dryRun = false, incomplete = false } = {}) {
  const summaryPath = path.join(dir, 'summary.json')
  if (dryRun || !existsSync(summaryPath)) return
  // run/daily 的目录也有 summary.json，但没有 papers：只处理 phrases 出的短语题包，和 Agent 题包（agent-pack、rebuild-pack）里的短语行。
  const { papers: listed, agentPack } = readJson(summaryPath)
  if (!Array.isArray(listed) && !agentPack) return
  const papers = Array.isArray(listed) ? listed : []
  if (!Array.isArray(listed)) {
    const phraseIdx = new Set(packet.filter(isPhraseRow).map(item => item.idx))
    answers = answers.filter(answer => phraseIdx.has(answer.idx))
  }
  // 误配（NONE）、拿不准（UNSURE）的处记进跳过清单（规划线程 12-13 定：误配标记上线前每天跳过，清单落文件）。
  const byIdx = new Map(packet.map(item => [item.idx, item]))
  // 要重判的短语（BUB-604）答 NONE 只记 stale-none：phrase-skip 是永久跳过，义项集合变了也放不回来。
  const skip = answers.filter(answer => (answer.pick === 'NONE' && !byIdx.get(answer.idx).staleSense) || answer.pick === 'UNSURE').map(answer => {
    const item = byIdx.get(answer.idx)
    return JSON.stringify({ at: new Date().toISOString(), pick: answer.pick, entryIds: item.entries.map(entry => entry.entryId),
      ...anchorOf(item) })
  })
  // 同一目录重跑不重复记。
  const skipFile = path.join(LIBRARY, 'phrase-skip.ndjson')
  const known = new Set(readLines(skipFile).map(line => `${skipKey(line)}|${line.pick}`))
  const fresh = skip.filter(line => !known.has(`${skipKey(JSON.parse(line))}|${JSON.parse(line).pick}`))
  if (fresh.length) appendFileSync(skipFile, fresh.join('\n') + '\n')
  // 短语判成误配，里面挂起的实词要回到待判：放回这些卷，下次 daily 重读（指导验收 12-22；漏了这步，2,336 处一直没人判）。
  const released = [...new Set(answers.filter(answer => answer.pick === 'NONE').map(answer => byIdx.get(answer.idx).paperId))]
  if (released.length) appendFileSync(path.join(LIBRARY, 'auto-swept.ndjson'), released
    .map(paperId => JSON.stringify({ at: new Date().toISOString(), paperId, release: true, reason: PHRASE_NONE_RELEASE })).join('\n') + '\n')
  if (incomplete) return
  const answered = new Set(answers.map(answer => answer.idx))
  const at = new Date().toISOString()
  const lines = papers.filter(paper => paper.complete && packet.filter(item => item.paperId === paper.paperId)
    .every(item => answered.has(item.idx))).map(paper => JSON.stringify({ at, paperId: paper.paperId }))
  if (lines.length) appendFileSync(path.join(LIBRARY, 'phrase-swept.ndjson'), lines.join('\n') + '\n')
}

// 复核 review-2（2026-12-11 规划线程定）：只抽近邻结果；不一致的交第二次盲裁（看不到哪边是近邻），裁定近邻错才算错，
// 两种都说得通算「可接受」，挂错词条算「匹配问题」单列计数、不计近邻对错。停用看 7 天滚动合计：一致率 < 95%，
// 或少数义项（至少 10 处）< 90%；单日低于 85% 立即停。
const REVIEW_RULE = 'review-2'
// Agent 单词判义的盲审（规划线程 12-16 定）：每天随机抽 30 处，作答交新起的子代理，不一致再交另一个子代理盲裁；
// 和近邻 review-2 分开记、分开报；7 天滚动 < 95% 或单日 < 85% 停用 Agent 写回（manifest.agentDisabled）。
export const AGENT_REVIEW_RULE = 'agent-review-1'
// 单义项直判复核（规划线程 12-19 定）：单独一本账、单独报，不进 review-2 的滚动窗口（review-2 只衡量近邻）；
// 真题放行名单前三天错 1 处就停（清空 single-sense-gaokao-allow.json 再部署），review-decide 不替它停。
export const SINGLE_REVIEW_RULE = 'single-sense-review-1'
export const reviewRuleOf = source => ({ agent: AGENT_REVIEW_RULE, 'single-sense': SINGLE_REVIEW_RULE }[source] ?? REVIEW_RULE)
const REVIEW_DAILY_FLOOR = 0.85
const REVIEW_WINDOW_DAYS = 7

// 按种子打乱（同一天同一种子抽到同一批，便于重跑）。
function shuffled(rows, seed) {
  let x = [...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 2166136261) || 1
  const rnd = () => ((x = (x * 1103515245 + 12345) >>> 0) / 4294967296)
  return rows.map(row => [rnd(), row]).sort((a, b) => a[0] - b[0]).map(([, row]) => row)
}

export function reviewSource(source) {
  if (source !== 'neighbor' && source !== 'single-sense') throw new Error('review --source 只能是 neighbor 或 single-sense（Agent 用 agent-review）')
  return source
}

function review({ count = 50, minority = 0, since = null, seed = new Date().toISOString().slice(0, 10), source = 'neighbor' } = {}) {
  const ledger = readLines(path.join(LIBRARY, 'picks-ledger.ndjson'))
    .filter(row => row.sentenceText && row.source === source && (!since || row.at >= since))
    .map(row => movedLedgerRow(row))
  const reviewed = new Set(readLines(path.join(LIBRARY, 'review-ledger.ndjson')).map(row => JSON.stringify(row.anchor)))
  const open = shuffled(ledger.filter(row => !reviewed.has(JSON.stringify(row.anchor))), seed)
  const majority = libraryMajority()
  const minorityRows = open.filter(row => majority.has(row.entryId) && row.senseId !== majority.get(row.entryId))
  const picked = new Set(minorityRows.slice(0, minority).map(row => JSON.stringify(row.anchor)))
  const sample = [...open.filter(row => picked.has(JSON.stringify(row.anchor))),
    ...open.filter(row => !picked.has(JSON.stringify(row.anchor))).slice(0, Math.max(0, count - picked.size))]
  const dir = mkdtempSync(path.join(tmpdir(), source === 'agent' ? 'otter-sense-agent-review-' : 'otter-sense-review-'))
  writeFileSync(path.join(dir, 'review-meta.json'), JSON.stringify({ rule: reviewRuleOf(source) }))
  const catalog = senseCatalog()
  const sensesOf = entryId => judgeSenses(catalog.get(entryId)?.senses).filter(sense => !senseMoves().has(sense.senseId))
  writeLines(path.join(dir, 'packet.ndjson'), sample.map((row, idx) => ({ idx, sentence: markSentence({ ...row.anchor, sentenceText: row.sentenceText }),
    entries: [{ entryId: row.entryId, headword: catalog.get(row.entryId)?.headword ?? null, senses: sensesOf(row.entryId) }] })))
  writeLines(path.join(dir, 'review-key.ndjson'), sample.map((row, idx) => ({ idx, ...row,
    minority: majority.has(row.entryId) && row.senseId !== majority.get(row.entryId) })))
  if (source === 'agent') say('Agent 盲审：题包交一个新起的独立子代理作答（只给题，不给背景），不要自己答')
  if (source === 'single-sense') say('单义项复核：每处只有一个义项可选，词条里没有合适义项时答 NONE（不同意，按 pending 走裁决）')
  say(`复核题包 ${path.join(dir, 'packet.ndjson')}（${{ agent: 'Agent', 'single-sense': '单义项直判' }[source] ?? '近邻'} ${sample.length} 处，其中少数义项 ${sample.filter(row => picked.has(JSON.stringify(row.anchor))).length}，不含近邻答案）；`
    + `答完写 answers.ndjson（pick: senseId | UNSURE | MATCH 挂错词条），再跑 review-apply ${dir}`)
  return dir
}

// 题包给全部义项：常见义在前，词典里有、卷里还没计过数的折叠义排后面并带 folded: true，同样可选（BUB-509）。
// 只给未折叠义项时，全折叠的短语词条出空列表，Agent 只能填 NONE/UNSURE，折叠义永远判不到、也就永远展开不了。
// 本文义会给出空格答案的（blankLeak.mjs，指导验收 12-28）按规则不判。单词才查；短语缺了词本来就认不出来。
let leakCatalog = null
export function leaksAnswer(item, senseId, catalog = null) {
  if (!leakCatalog && !catalog) {
    const entries = senseCatalog()
    leakCatalog = { entries, lemmas: lemmaTable([...entries.values()].filter(entry => entry.kind !== 'phrase')) }
  }
  const { entries, lemmas } = catalog ?? leakCatalog
  const entry = entries.get(senseId.split('#')[0])
  const sense = entry?.senses.find(candidate => candidate.senseId === senseId)
  if (!sense || entry.kind === 'phrase') return null
  return blankLeak(item, { headword: entry.headword, glossZh: sense.glossZh, lemmas })
}
/** 答案里会给出空格答案的改成 UNSURE（留空、算有结论），leak 记下是哪个短语。 */
export function withoutLeaks(answers, byIdx, catalog = null) {
  return answers.map(answer => {
    const item = byIdx.get(answer.idx)
    const leak = item && !['NONE', 'UNSURE'].includes(answer.pick) ? leaksAnswer(item, answer.pick, catalog) : null
    return leak ? { ...answer, pick: 'UNSURE', leak, leakSense: answer.pick } : answer
  })
}

function judgeSenses(senses = []) {
  return [...senses.filter(sense => !sense.folded), ...senses.filter(sense => sense.folded)]
}

function senseCatalog() {
  const dir = path.join(here, '..', '..', '..', 'server', 'paper-dictionary', 'otter-data', 'entries')
  return new Map(readdirSync(dir).filter(name => name.endsWith('.json')).map(name => {
    const entry = readJson(path.join(dir, name))
    return [entry.entryId, { headword: entry.headword, kind: entry.kind, forms: entry.forms ?? [], senses: (entry.senses ?? []).map(({ senseId, pos, glossZh, folded, form }) => {
      if (typeof form !== 'string' || !form) return { senseId, pos, glossZh, folded: Boolean(folded) }
      const formAlts = formAltsOf(entry, form)
      return { senseId, pos, glossZh, folded: Boolean(folded), form: form.toLowerCase(), ...(formAlts.length ? { formAlts } : {}) }
    }) }]
  }))
}

// 按词形停用的放回进度（规划 12-20）：每个（词条，form）数样本库里带 f（新写入行的小写表面形式）的
// agent/editor 行，legacy 不算（标注时还没有 form 义项）。form 义项 ≥10 且同词形其他义项合计 ≥10 → ready；
// 头两周 ready 的列进日报，规划看过才写进 manifest.releasedForms（放回不自动生效）。
export const FORM_RELEASE_MIN = 10
export function formStatus(catalog, metas, released = []) {
  const slots = []
  for (const [entryId, entry] of catalog) for (const sense of entry.senses ?? []) {
    if (!sense.form) continue
    const slot = slots.find(item => item.entryId === entryId && formMatches(item.sense, sense.form))
    if (slot) slot.senses.add(sense.senseId)
    else slots.push({ entryId, form: sense.form, sense, senses: new Set([sense.senseId]), formSense: 0, other: 0 })
  }
  for (const row of metas) {
    if (!row.f || !['agent', 'editor'].includes(row.src)) continue
    const slot = slots.find(item => item.entryId === row.e && formMatches(item.sense, row.f))
    if (!slot) continue
    if (slot.senses.has(row.s)) slot.formSense++
    else slot.other++
  }
  return slots.map(slot => ({ entryId: slot.entryId, form: slot.form, formSenses: [...slot.senses], formSense: slot.formSense, other: slot.other,
    ready: slot.formSense >= FORM_RELEASE_MIN && slot.other >= FORM_RELEASE_MIN,
    released: released.some(item => item.e === slot.entryId && formMatches(slot.sense, item.form)) }))
}

function formStatusCommand() {
  const manifest = readJson(path.join(LIBRARY, 'manifest.json'))
  const metas = manifest.shards.flatMap(shard => readLines(path.join(LIBRARY, shard.meta)))
  const status = formStatus(senseCatalog(), metas, manifest.releasedForms ?? [])
  const ready = status.filter(item => item.ready && !item.released)
  say(`按词形停用：${status.length} 个（词条，词形），已放回 ${status.filter(item => item.released).length}，`
    + `够条件待规划放回 ${ready.length}${ready.length ? `：${ready.map(item => `${item.entryId} ${item.form}（${item.formSense}/${item.other}）`).join('，')}` : ''}`)
  console.log(JSON.stringify({ forms: status.length, ready }, null, 2))
  return status
}

// 复核作答和近邻一致的直接算对；不一致的出盲裁题包：两个义项随机排成 A / B，裁决填 A | B | both | match。
function reviewApply(dir) {
  const key = readLines(path.join(dir, 'review-key.ndjson')).map(row => movedLedgerRow(row))
  const answers = new Map(readLines(path.join(dir, 'answers.ndjson')).map(answer => [answer.idx, answer.pick]))
  const disputes = key.filter(row => answers.has(row.idx) && !['UNSURE', 'MATCH'].includes(answers.get(row.idx))
    && answers.get(row.idx) !== row.senseId)
  const catalog = senseCatalog()
  const gloss = senseId => {
    const sense = catalog.get(senseId.split('#')[0])?.senses.find(item => item.senseId === senseId)
    return sense ? `${sense.pos ?? ''}${sense.glossZh ?? ''}` : (senseId === 'NONE' ? '各义项都不适用' : senseId)
  }
  const order = shuffled(disputes.map(row => row.idx), `${dir}:ab`)
  const adjudication = disputes.map(row => {
    const neighborFirst = order.indexOf(row.idx) % 2 === 0
    const [a, b] = neighborFirst ? [row.senseId, answers.get(row.idx)] : [answers.get(row.idx), row.senseId]
    return { idx: row.idx, sentence: markSentence({ ...row.anchor, sentenceText: row.sentenceText }),
      A: { senseId: a, gloss: gloss(a) }, B: { senseId: b, gloss: gloss(b) }, neighborSide: neighborFirst ? 'A' : 'B' }
  })
  writeLines(path.join(dir, 'adjudicate-key.ndjson'), adjudication.map(({ idx, neighborSide }) => ({ idx, neighborSide })))
  writeLines(path.join(dir, 'adjudicate.ndjson'), adjudication.map(({ neighborSide, ...item }) => item))
  say(`${disputes.length} 处不一致，盲裁题包 ${path.join(dir, 'adjudicate.ndjson')}；裁决写 adjudicate-answers.ndjson`
    + `（{idx, verdict: "A"|"B"|"both"|"match"}），再跑 review-settle ${dir}`)
  if (!disputes.length) return reviewSettle(dir)
  return { disputes: disputes.length }
}

export function reviewVerdict(key, answers, adjudications = new Map(), rule = REVIEW_RULE) {
  const rows = key.map(row => {
    const pick = answers.get(row.idx)
    if (pick === undefined || pick === 'UNSURE') return { ...row, outcome: 'skipped' }
    if (pick === 'MATCH') return { ...row, outcome: 'match' }
    if (pick === row.senseId) return { ...row, outcome: 'agree' }
    const ruling = adjudications.get(row.idx)
    if (!ruling) return { ...row, outcome: 'pending' }
    if (ruling.verdict === 'match') return { ...row, outcome: 'match' }
    if (ruling.verdict === 'both') return { ...row, outcome: 'acceptable' }
    return { ...row, outcome: ruling.verdict === ruling.neighborSide ? 'agree' : 'wrong' }
  })
  const count = outcome => rows.filter(row => row.outcome === outcome).length
  const scored = rows.filter(row => ['agree', 'acceptable', 'wrong'].includes(row.outcome))
  const minority = scored.filter(row => row.minority)
  // 按词条拆开的计数（规划 12-20）：停用判断要能把 heldEntries 里词条的样本整条扣掉。
  const byEntry = {}
  for (const row of scored) {
    if (!row.entryId) continue
    const slot = byEntry[row.entryId] ??= { n: 0, wrong: 0, minorityN: 0, minorityWrong: 0 }
    slot.n++
    if (row.outcome === 'wrong') slot.wrong++
    if (row.minority) { slot.minorityN++; if (row.outcome === 'wrong') slot.minorityWrong++ }
  }
  return { rule, n: scored.length, wrong: count('wrong'), acceptable: count('acceptable'), match: count('match'),
    skipped: count('skipped'), pending: count('pending'), minorityN: minority.length,
    minorityWrong: minority.filter(row => row.outcome === 'wrong').length, byEntry, rows }
}

// 停用判断不算已停用词条（manifest.heldEntries，规划 12-20）：这些词条近邻已经不判，它们的旧样本对的错的都不该再拖着窗口。
// 结果行带 byEntry 才扣得掉；没带的（旧账）按原数算。
export function withoutHeld(row, held) {
  if (!held.size || !row.byEntry) return row
  const out = { ...row }
  for (const [entryId, slot] of Object.entries(row.byEntry)) {
    if (!held.has(entryId)) continue
    out.n -= slot.n; out.wrong -= slot.wrong; out.minorityN -= slot.minorityN; out.minorityWrong -= slot.minorityWrong
  }
  return out
}

// 7 天滚动合计（含本次）决定是否停用；--reenable：本次和滚动合计都达标时，把停用的近邻重新打开。
export function rollingDecision(history, today) {
  const rate = (n, wrong) => n ? (n - wrong) / n : null
  const sum = history.reduce((acc, row) => ({ n: acc.n + row.n, wrong: acc.wrong + row.wrong,
    minorityN: acc.minorityN + row.minorityN, minorityWrong: acc.minorityWrong + row.minorityWrong }),
  { n: 0, wrong: 0, minorityN: 0, minorityWrong: 0 })
  const agreement = rate(sum.n, sum.wrong)
  const minorityAgreement = rate(sum.minorityN, sum.minorityWrong)
  const todayAgreement = rate(today.n, today.wrong)
  const fail = (agreement !== null && agreement < REVIEW_MIN_AGREEMENT)
    || (sum.minorityN >= 10 && minorityAgreement < REVIEW_MIN_MINORITY_AGREEMENT)
  const collapse = todayAgreement !== null && todayAgreement < REVIEW_DAILY_FLOOR
  return { window: sum, agreement, minorityAgreement, todayAgreement, stop: fail || collapse, collapse }
}

// 结算只记账：停用判断一天只算一次，放在当天所有复核结算完之后（review-decide，规划线程 12-19 定）。
// 12-19 的教训：单义复核 10 处先结算，那一刻旧样本刚滚出窗口、当天 50 处还没进来，少数义只剩 38 处就触发了停用。
function reviewSettle(dir) {
  const key = readLines(path.join(dir, 'review-key.ndjson')).map(row => movedLedgerRow(row))
  const answers = new Map(readLines(path.join(dir, 'answers.ndjson')).map(answer => [answer.idx, answer.pick]))
  const sides = new Map(readLines(path.join(dir, 'adjudicate-key.ndjson')).map(row => [row.idx, row.neighborSide]))
  const adjudications = new Map(readLines(path.join(dir, 'adjudicate-answers.ndjson'))
    .map(row => [row.idx, { verdict: row.verdict, neighborSide: sides.get(row.idx) }]))
  const metaPath = path.join(dir, 'review-meta.json')
  const rule = existsSync(metaPath) ? readJson(metaPath).rule : REVIEW_RULE
  const { rows, ...verdict } = reviewVerdict(key, answers, adjudications, rule)
  if (verdict.pending) throw new Error(`还有 ${verdict.pending} 处不一致没裁决（${path.join(dir, 'adjudicate.ndjson')}）`)
  const now = new Date().toISOString()
  appendFileSync(path.join(LIBRARY, 'review-ledger.ndjson'), rows.map(row => JSON.stringify({ at: now, anchor: row.anchor,
    source: row.source, picked: row.senseId, reviewed: answers.get(row.idx) ?? null, outcome: row.outcome })).join('\n') + (rows.length ? '\n' : ''))
  appendFileSync(path.join(LIBRARY, 'review-results.ndjson'), JSON.stringify({ at: now, ...verdict }) + '\n')
  if (rule === SINGLE_REVIEW_RULE && verdict.wrong) {
    say(`单义项直判复核错 ${verdict.wrong}/${verdict.n}：按规划线程定，清空 single-sense-gaokao-allow.json 的 entryIds、排部署，生效前 daily 不跑；报规划线程`)
  } else say(`已记账（${rule}）；当天复核都结算完后跑一次 review-decide`)
  console.log(JSON.stringify(verdict, null, 2))
  return verdict
}

// 停用判断（一天一次）：review-2（只近邻）和 agent-review-1 各按 7 天滚动合计（含今天）算；今天 = PT 当日结算的全部批次合起来。
// 同一 PT 日同一规则只判一次；--reenable 是规划线程点头后的手动重启，要求今天合计和 7 天滚动都达标。纯函数，便于测试。
const DECIDED_RULES = [REVIEW_RULE, AGENT_REVIEW_RULE]
export function decideReviews(results, decisions, manifest, { now = new Date(), reenable = false } = {}) {
  const day = ptDay(now)
  const since = new Date(now.getTime() - REVIEW_WINDOW_DAYS * 86400_000).toISOString()
  const next = { ...manifest }
  const held = new Set((manifest.heldEntries ?? []).map(item => item.e))
  const records = []
  const sum = rows => rows.reduce((acc, row) => ({ n: acc.n + row.n, wrong: acc.wrong + row.wrong,
    minorityN: acc.minorityN + row.minorityN, minorityWrong: acc.minorityWrong + row.minorityWrong }),
  { n: 0, wrong: 0, minorityN: 0, minorityWrong: 0 })
  for (const rule of DECIDED_RULES) {
    const flag = rule === AGENT_REVIEW_RULE ? 'agentDisabled' : 'disabled'
    const reasonKey = rule === AGENT_REVIEW_RULE ? 'agentDisabledReason' : 'disabledReason'
    const history = results.filter(row => row.rule === rule && row.at >= since).map(row => withoutHeld(row, held))
    const todayRows = history.filter(row => ptDay(new Date(row.at)) === day)
    if (!todayRows.length) { records.push({ rule, day, action: 'no-review-today' }); continue }
    const today = sum(todayRows)
    const decision = rollingDecision(history, today)
    const decided = decisions.some(row => row.rule === rule && row.day === day && row.action !== 'no-review-today')
    const at = now.toISOString()
    const minorityOk = today.minorityN < 10 || (today.minorityN - today.minorityWrong) / today.minorityN >= REVIEW_MIN_MINORITY_AGREEMENT
    let action = 'keep'
    if (reenable) {
      if (next[flag] && !decision.stop && (today.n - today.wrong) / today.n >= REVIEW_MIN_AGREEMENT && minorityOk) {
        next[flag] = false
        delete next[reasonKey]
        if (flag === 'disabled') next.enabledReason = `${rule} 当天 ${today.n} 处错 ${today.wrong}，少数义项 ${today.minorityN} 处错 ${today.minorityWrong}（${at}）`
        action = 'reenable'
      } else action = next[flag] ? 'reenable-refused' : 'keep'
    } else if (decided) action = 'already-decided'
    else if (decision.stop && !next[flag]) {
      next[flag] = true
      next[reasonKey] = `${rule}：7 天合计一致率 ${decision.agreement}，少数义项 ${decision.minorityAgreement}，当日 ${decision.todayAgreement}（${at}）`
      action = 'stop'
    }
    records.push({ at, day, rule, today, decision, action })
  }
  return { manifest: next, records }
}

function reviewDecide({ reenable = false } = {}) {
  const manifestPath = path.join(LIBRARY, 'manifest.json')
  const decisionsPath = path.join(LIBRARY, 'review-decisions.ndjson')
  const decisions = existsSync(decisionsPath) ? readLines(decisionsPath) : []
  const { manifest, records } = decideReviews(readLines(path.join(LIBRARY, 'review-results.ndjson')), decisions, readJson(manifestPath), { reenable })
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  const kept = records.filter(row => row.action !== 'already-decided' && row.action !== 'no-review-today')
  if (kept.length) appendFileSync(decisionsPath, kept.map(row => JSON.stringify(row)).join('\n') + '\n')
  for (const row of records) {
    if (row.action === 'stop') say(`${row.rule === AGENT_REVIEW_RULE ? 'Agent 单词判义' : '近邻'}已停用：${manifest[row.rule === AGENT_REVIEW_RULE ? 'agentDisabledReason' : 'disabledReason']}。请告诉规划线程「规划并验收獭獭词典联动」。`)
    if (row.action === 'reenable') say(`${row.rule} 已重新启用`)
    if (row.action === 'reenable-refused') say(`${row.rule} 没达标，不重新启用`)
    if (row.action === 'already-decided') say(`${row.rule} 今天（PT ${row.day}）已经判过一次，不再判`)
  }
  console.log(JSON.stringify({ records, disabled: Boolean(manifest.disabled), agentDisabled: Boolean(manifest.agentDisabled) }, null, 2))
  return records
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
    run: () => run(target, { work: option(args, '--work'), stale: args.includes('--stale'), dryRun }),
    flush: () => flush({ idleMinutes: Number(option([command, ...args], '--idle-minutes', 30)) }),
    'rebuild-pack': () => rebuildPack(target),
    'open-plan': () => openPlanCommand(),
    'open-read': () => openRead({ max: Number(option(args, '--max', QUEUE_READS_PER_DAY)), maxRows: Number(option(args, '--max-rows', AGENT_PACK_DEFAULT_ROWS)) }),
    'open-review': () => openReview(target),
    'open-names': () => openNames(target),
    'open-names-settle': () => openNamesSettle(target),
    'open-names-write': () => openNamesWrite(REJUDGE.ruleVersion, { dryRun: [command, ...args].includes('--dry-run') }),
    'open-pack': () => openPack(option([command, ...args], '--only', null)),
    apply: () => apply(target, { dryRun, judgeOnly: args.includes('--judge-only'), maxRows: Number(option(args, '--max-rows', 5000)) }),
    daily: () => daily({ max: Number(option(args, '--max', 20)), maxRows: Number(option(args, '--max-rows', 5000)),
      maxAuto: Number(option(args, '--max-auto', option(args, '--max-rows', 5000))),
      fill: args.includes('--fill'), stale: args.includes('--stale'), dryRun }),
    phrases: () => phrases({ max: Number(option(args, '--max', PHRASE_DEFAULT_PAPERS)), maxRows: Number(option(args, '--max-rows', 1500)),
      work: option(args, '--work'), anyHour: args.includes('--any-hour') }),
    // --source single-sense：抽单义项直判写回的处（规划 12-19：真题放行名单前三天每天 ≥10 处，单独记账 single-sense-review-1，不进 review-2、日报单列）。
    review: () => review({ count: Number(option(args, '--count', 50)), minority: Number(option(args, '--minority', 0)),
      since: option(args, '--since', null), source: reviewSource(option(args, '--source', 'neighbor')) }),
    'review-apply': () => reviewApply(target),
    'review-settle': () => reviewSettle(target),
    'form-status': () => formStatusCommand(),
    'review-decide': () => reviewDecide({ reenable: [command, ...args].includes('--reenable') }),
    'agent-pack': () => agentPack(args.filter((arg, i) => !arg.startsWith('--') && !(args[i - 1] ?? '').startsWith('--')),
      { maxRows: Number(option(args, '--max-rows', AGENT_PACK_DEFAULT_ROWS)), priorityFile: option(args, '--priority', null),
        gaokaoFirstFile: option(args, '--gaokao-first', null), tier: option(args, '--tier', 'gaokao') }),
    'agent-review': () => review({ count: Number(option(args, '--count', 30)), since: option(args, '--since', null), source: 'agent' }),
  }[command]
  if (!main) {
    say('用法：sense-judge.mjs run <paperId> [--stale] | open-plan | open-read [--max 12] [--max-rows 1500] | open-review <题包> | open-names <题包> | open-names-settle <题包> | open-names-write | open-pack --only phrase|word --concentrated | flush --concentrated [--idle-minutes 30] | apply <work> [--max-rows M] [--judge-only] | daily [--max N] [--max-rows M] [--fill] [--stale] | phrases [--max N] [--max-rows M] [--work DIR] | review [--count 50] [--minority N] [--since ISO] [--source neighbor|single-sense] | review-apply <work> | review-settle <work> | review-decide [--reenable] | form-status | rebuild-pack <增量目录> | agent-pack <work...> [--max-rows 1500] [--priority FILE] [--gaokao-first FILE] [--tier gaokao|mock|all] | agent-review [--count 30] [--since ISO]（可加 --dry-run 不写回，但读卷仍占当天 12 份额度；daily 不加 --fill 时自动两路用满剩余额度、不走 review-2 封顶）')
    process.exit(2)
  }
  Promise.resolve().then(main).catch(error => { say(error.message); process.exit(1) })
}
