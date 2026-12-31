#!/usr/bin/env node
// 搜法回补（BUB-382）：给已发布的旧卷补写「可能的搜法」。输入是待补清单的条目（每行一组：paperId、groupId、
// family、reason、profileText、profileHash、hasKeywords），产出是每卷一个 search-phrases-v1.json 和一份干跑报告。
// 旧卷回补和返修后补写（repair.mjs 软发布后，scripts/search-phrases/after-publish.mjs）走同一条路。
//
//   node scripts/import-pipeline/review.mjs search-phrases-pending --out <profiles.jsonl> [--paper <paperId>]
//     → 用导题账号串行翻 GET /api/similar-vectors/pending?kind=search-phrases（每页 ≤200，页间至少 3 秒，出错即停）。
//
//   node scripts/search-phrases/backfill.mjs inputs <profiles.jsonl> <workDir> [--shards 8]
//     → workDir/in-<k>.jsonl，每行 {"i", "groupId", "text": 画像文本}；按 prompts/group-search-phrases-v1.md
//       每个分片派两个互不相干的生成 worker，分别写 workDir/run-1/out-<k>.jsonl 和 workDir/run-2/out-<k>.jsonl，
//       每行 {"i", "q": [8 条中文], "en": [1–2 条小写英文]}。已有搜法且画像没变的组用 --skip <dir> 跳过。
//   node scripts/search-phrases/backfill.mjs assemble <profiles.jsonl> <workDir> <outDir> --generator <模型名>
//     → outDir/<paperId>.json（两次取并集、已校验）+ outDir/report.json（多少卷、多少组、清理掉多少、要重写的组）。
//       要重写的组写进 workDir/run-<r>/rewrite.jsonl，派那一次的 worker 重写成 run-<r>/rewrite-out.jsonl 后再 assemble。
//   node scripts/import-pipeline/review.mjs backfill-search-phrases --dir <outDir> [--first-only] [--interval 3]
//     → 用导题账号（一个进程、一次登录）逐卷 PUT ?merge=1（只传待补的组，这卷别的组保留），再 GET 读回核对（组数、哈希、条数、fresh）。串行，卷间至少间隔
//       --interval 秒；每次请求 30 秒超时；任何失败、核对不符或单次明显变慢（PUT 或 GET 超过已传各卷中位数 3 倍且超过
//       5 秒；不满 3 卷时超过 15 秒；续跑时中位数从日志恢复）立刻停，不重试。--first-only 只传第一卷。
//       进度记在 outDir/upload-log.jsonl，重跑跳过已核对的卷。Owner 同意（12-10 20:14 PT，逐卷上传）只覆盖那一次回补。
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  SEARCH_PHRASES_PROMPT_VERSION, SEARCH_PHRASES_RUNS, buildSearchPhrasesDocumentFromProfiles, validateSearchPhrasesDocument,
} from '../../shared/search-phrases/searchPhrases.mjs'

const [command, ...rest] = process.argv.slice(2)
const option = (name, fallback = null) => { const index = rest.indexOf(name); return index >= 0 ? rest[index + 1] : fallback }
const positional = rest.filter((arg, index) => !arg.startsWith('--') && !(index > 0 && rest[index - 1].startsWith('--')))
const readLines = (file) => readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line))

export function readExport(file) {
  return readLines(file).filter((row) => row.groupId)
}

function skipSet(dir) {
  const skip = new Set()
  if (!dir || !existsSync(dir)) return skip
  for (const name of readdirSync(dir).filter((item) => item.endsWith('.json') && item !== 'report.json')) {
    const document = JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
    for (const [groupId, group] of Object.entries(document.groups || {})) skip.add(`${groupId} ${group.profileHash}`)
  }
  return skip
}

export function writeInputs(rows, workDir, shards, skip = new Set()) {
  mkdirSync(workDir, { recursive: true })
  const todo = rows.map((row, i) => ({ i, groupId: row.groupId, text: row.profileText }))
    .filter((item) => !skip.has(`${item.groupId} ${rows[item.i].profileHash}`))
  const per = Math.max(1, Math.ceil(todo.length / shards))
  for (let k = 0; k * per < todo.length; k += 1) {
    writeFileSync(path.join(workDir, `in-${k}.jsonl`), todo.slice(k * per, (k + 1) * per).map((item) => JSON.stringify(item)).join('\n') + '\n')
  }
  return { groups: rows.length, todo: todo.length, shards: Math.ceil(todo.length / per) }
}

function readRun(dir) {
  const written = new Map()
  if (!existsSync(dir)) return written
  for (const name of readdirSync(dir).filter((item) => /^(out-\d+|rewrite-out)\.jsonl$/u.test(item)).sort()) {
    for (const row of readLines(path.join(dir, name))) written.set(row.i, row) // rewrite-out 排在后面，覆盖原稿
  }
  return written
}

export function assemble(rows, workDir, outDir, generator) {
  const runs = Array.from({ length: SEARCH_PHRASES_RUNS }, (_, index) => readRun(path.join(workDir, `run-${index + 1}`)))
  const byPaper = new Map()
  rows.forEach((row, i) => {
    if (!byPaper.has(row.paperId)) byPaper.set(row.paperId, [])
    byPaper.get(row.paperId).push({ ...row, i })
  })
  mkdirSync(outDir, { recursive: true })
  const report = { promptVersion: SEARCH_PHRASES_PROMPT_VERSION, generator, papers: 0, groups: rows.length, stored: 0, oneRun: 0,
    phrases: 0, phrasesEn: 0, dropped: {}, notWritten: 0, problems: { format: 0, 'too-few': 0, 'no-profile': 0 } }
  const rewrite = runs.map(() => [])
  for (const [paperId, groups] of byPaper) {
    const profiles = new Map(groups.map((group) => [group.groupId, group]))
    const notes = runs.map((written) => groups.filter((group) => written.has(group.i))
      .map((group) => ({ groupId: group.groupId, searchPhrases: written.get(group.i).q, phrasesEn: written.get(group.i).en ?? null })))
    const { document, problems } = buildSearchPhrasesDocumentFromProfiles({ paperId, profiles, runs: notes, generator })
    report.notWritten += groups.filter((group) => !document.groups[group.groupId] && !problems.some((problem) => problem.groupId === group.groupId)).length
    for (const problem of problems) {
      report.problems[problem.reason] = (report.problems[problem.reason] || 0) + 1
      const group = profiles.get(problem.groupId)
      // too-few 是两次合起来还不够：两次都重写。
      for (const run of problem.run ? [problem.run] : runs.map((_, index) => index + 1)) {
        if (group) rewrite[run - 1].push({ i: group.i, groupId: group.groupId, text: group.profileText, problem: problem.issues || problem.reason })
      }
    }
    for (const group of Object.values(document.groups)) {
      report.stored += 1
      report.oneRun += group.runs < SEARCH_PHRASES_RUNS ? 1 : 0
      report.phrases += group.phrases.length
      report.phrasesEn += group.phrasesEn.length
      for (const { reason } of group.dropped) report.dropped[reason] = (report.dropped[reason] || 0) + 1
    }
    if (!Object.keys(document.groups).length) continue
    validateSearchPhrasesDocument(document, paperId)
    writeFileSync(path.join(outDir, `${paperId}.json`), `${JSON.stringify(document)}\n`)
    report.papers += 1
  }
  rewrite.forEach((items, index) => {
    const dir = path.join(workDir, `run-${index + 1}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'rewrite.jsonl'), items.map((item) => JSON.stringify(item)).join('\n') + (items.length ? '\n' : ''))
  })
  report.rewrite = rewrite.map((items) => items.length)
  writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  return report
}

/** 读回结果和本地文件逐组核对，返回不符之处。 */
export function compareReadBack(document, back) {
  const issues = []
  const local = Object.entries(document.groups)
  // 上传带 merge=1：读回是整卷，本地没传的组是这卷原来就有的，必须仍然 fresh；返修删掉的组读回是
  // no-profile（读的时候本来就忽略），不算问题。stale / unpublished 算问题。
  for (const [groupId, remote] of Object.entries(back.groups || {})) {
    if (!document.groups[groupId] && !['fresh', 'no-profile'].includes(remote.status)) issues.push(`${groupId}（没上传的原有组）状态 ${remote.status}`)
  }
  for (const [groupId, group] of local) {
    const remote = back.groups?.[groupId]
    if (!remote) { issues.push(`${groupId} 没读回来`); continue }
    if (remote.profileHash !== group.profileHash) issues.push(`${groupId} 哈希不符`)
    if (remote.phrases !== group.phrases.length || remote.phrasesEn !== group.phrasesEn.length) issues.push(`${groupId} 条数不符`)
    if (remote.status !== 'fresh') issues.push(`${groupId} 状态 ${remote.status}`)
  }
  return issues
}

// call(['push-search-phrases', paperId, '--file', file]) / call(['read-search-phrases', paperId]) → {json, seconds}；
// review.mjs backfill-search-phrases 传进程内的实现（共用一次登录）。
export async function upload(outDir, { firstOnly = false, interval = 3, call, wait = (ms) => new Promise((done) => setTimeout(done, ms)), log = console.log } = {}) {
  if (typeof call !== 'function') throw new Error('upload 要从 review.mjs backfill-search-phrases 调')
  const logFile = path.join(outDir, 'upload-log.jsonl')
  const previous = existsSync(logFile) ? readLines(logFile) : []
  const done = new Set(previous.filter((row) => row.ok).map((row) => row.paperId))
  const files = readdirSync(outDir).filter((name) => name.endsWith('.json') && name !== 'report.json').sort()
  const times = previous.filter((row) => row.ok).map((row) => Math.max(row.putSeconds, row.readSeconds))
  let uploaded = 0
  for (const name of files) {
    const paperId = name.replace(/\.json$/u, '')
    if (done.has(paperId)) continue
    if (uploaded || done.size) await wait(interval * 1000)
    const file = path.join(outDir, name)
    const document = JSON.parse(readFileSync(file, 'utf8'))
    const put = await call(['push-search-phrases', paperId, '--file', file])
    const back = await call(['read-search-phrases', paperId])
    const issues = compareReadBack(document, back.json)
    const row = { paperId, ok: !issues.length, groups: Object.keys(document.groups).length, putSeconds: put.seconds, readSeconds: back.seconds, issues, at: new Date().toISOString() }
    appendFileSync(logFile, `${JSON.stringify(row)}\n`)
    log(JSON.stringify(row))
    if (issues.length) throw new Error(`${paperId} 读回核对不符，停：${issues.join('；')}`)
    const median = times.length >= 3 ? [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)] : null
    const slowest = Math.max(put.seconds, back.seconds)
    // 前三卷还没有中位数时，单次超过 15 秒就算变慢。
    if (median ? slowest > 5 && slowest > median * 3 : slowest > 15) throw new Error(`${paperId} 上传或读回用了 ${slowest.toFixed(1)} 秒，明显变慢，停`)
    times.push(slowest)
    uploaded += 1
    if (firstOnly) break
  }
  return { uploaded, skipped: done.size, total: files.length }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (command === 'inputs' && positional.length >= 2) {
    console.log(JSON.stringify(writeInputs(readExport(positional[0]), positional[1], Number(option('--shards', 8)), skipSet(option('--skip')))))
  } else if (command === 'assemble' && positional.length >= 3) {
    const generator = option('--generator')
    if (!generator) { console.error('assemble 要写 --generator <生成用的模型>'); process.exit(2) }
    console.log(JSON.stringify(assemble(readExport(positional[0]), positional[1], positional[2], generator), null, 2))
  } else {
    console.error('用法见文件开头注释：inputs <profiles.jsonl> <workDir> | assemble <profiles.jsonl> <workDir> <outDir> --generator <模型>')
    process.exit(2)
  }
}
