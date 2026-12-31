#!/usr/bin/env node
// 獭獭词典出现索引：旧卷补录（方案第 1 期）。在服务器本机跑，直接读本机题库库和 paper-assets，
// 不经过任何 HTTP 接口；逐卷调用和发布后对账同一个建索引函数，每卷之间停一下。
//
// 两种用法：
//   演练（不动生产词典库）：--out /tmp/otter-rehearsal.sqlite
//     写到指定的临时文件，不启用。用来比对新旧结果，报告写到 stdout。
//   正式补录（要 Owner 单独授权，见 AGENTS.md「Production actions」）：--enable
//     写到 QUESTION_BANK_OTTER_INDEX_PATH（默认 data/paper-dictionary/otter.sqlite），完成后
//     置 index_enabled=1，此后由服务进程按发布自动对账。
//
// 环境变量和服务进程一致：QUESTION_BANK_DB、QUESTION_BANK_PAPER_ASSET_ROOT。
// 在生产主机上跑时限内存、降优先级、低峰（加州上午约 10 点，避开 11:30 PT 的 R2 备份）：
//   systemd-run --scope -p MemoryMax=1G nice -n 19 ionice -c3 node --max-old-space-size=768 \
//     scripts/paper-dictionary/otter-index/backfill.mjs --out /tmp/otter-rehearsal.sqlite
// 演练前先只读核实落盘位置：在 /opt/eqb/current 下 readlink -f data 应为 /opt/eqb/shared/data（跨发布保留），
// 该目录属主是服务账号 eqb 且可写（sudo -u eqb test -w），.env 里若设了 QUESTION_BANK_OTTER_INDEX_PATH 以它为准。
// 用 sudo -u eqb 跑本脚本，让 --enable 写出的库属主就是服务账号。
// 演练文件核对完就删。题库库只用只读连接打开。目标盘剩余不足 2 GB 时拒绝运行。
// git 里 otter-data/occurrences/*.ndjson 已判义的行按锚点迁成 sense_annotation（source=legacy），不重判。
// 服务进程里写库的只有它的写入线程（otterWriterWorker）；本脚本是命令行，直接用同一个写入方（createOtterWriter）。
// 两边都设了 busy_timeout 5 s：服务正在写同一个文件时，本脚本最多等 5 s 拿写锁，拿不到报 SQLITE_BUSY 退出，
// 重跑即可。库未启用（index_enabled 不是 1）时服务不写它，正式补录不会撞上。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { openOtterIndex, otterIndexPath } from '../../../server/paper-dictionary/otterIndex.mjs'
import { matcherVersionFor, readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { createOtterWriter } from '../../../server/paper-dictionary/otterWriter.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const { values } = parseArgs({ options: {
  out: { type: 'string' }, enable: { type: 'boolean', default: false }, pause: { type: 'string', default: '200' },
  sample: { type: 'string', default: '20' },
} })
if (Boolean(values.out) === values.enable) {
  console.error('用法：--out <临时文件>（演练）或 --enable（正式补录，需 Owner 授权），二选一')
  process.exit(2)
}
const dbPath = process.env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite')
const paperAssetsDir = process.env.QUESTION_BANK_PAPER_ASSET_ROOT || path.join(rootDir, 'app/public/paper-assets')
const filePath = values.out ? path.resolve(values.out) : otterIndexPath(rootDir)
if (values.out) for (const suffix of ['', '-wal', '-shm']) rmSync(filePath + suffix, { force: true })
const openDatabase = () => new DatabaseSync(dbPath, { readOnly: true })
mkdirSync(path.dirname(filePath), { recursive: true })
const disk = statfsSync(path.dirname(filePath))
const freeBytes = disk.bavail * disk.bsize
if (freeBytes < 2 * 1024 ** 3) {
  console.error(`${path.dirname(filePath)} 剩余 ${(freeBytes / 1024 ** 3).toFixed(1)} GB，不足 2 GB，不运行`)
  process.exit(1)
}

const index = openOtterIndex({ filePath })
if (index.ready) {
  console.error(`${filePath} 已启用，服务进程会自己对账；不重复补录`)
  process.exit(1)
}
const entries = readMatchEntries(rootDir)
index.syncEntries(entries)
index.setMeta('matcher_version', matcherVersionFor(entries))

// 1. git 旧标注 → sense_annotation；同形词条清理的改挂表 sense-moves.json（null = 作废，留作待判）
const movesFile = path.join(rootDir, 'server/paper-dictionary/otter-data/sense-moves.json')
const moves = existsSync(movesFile) ? JSON.parse(readFileSync(movesFile, 'utf8')).moves ?? {} : {}
let moved = 0
let dropped = 0
const occurrencesDir = path.join(rootDir, 'server/paper-dictionary/otter-data/occurrences')
let legacy = 0
for (const name of existsSync(occurrencesDir) ? readdirSync(occurrencesDir).filter(n => n.endsWith('.ndjson')).sort() : []) {
  const rows = readFileSync(path.join(occurrencesDir, name), 'utf8').split('\n').filter(line => line.trim()).map(JSON.parse)
    .filter(row => row.senseId && row.entryId)
    .flatMap(row => {
      if (!Object.hasOwn(moves, row.senseId)) return [row]
      const target = moves[row.senseId]
      if (target === null) { dropped++; return [] }
      return [{ ...row, senseId: target, entryId: target.split('#')[0], moved: true }]
    })
    .map(row => ({ paperId: row.paperId, groupId: row.groupId, locator: row.paragraphId ?? row.questionId,
      sentence: row.sentence, start: row.start, end: row.end, entryId: row.entryId, senseId: row.senseId,
      surface: row.surface ?? null, blockHash: row.blockHash ?? null, moved: row.moved === true }))
  // Re-homed annotations keep their own source until reviewed (not neighbour training samples).
  legacy += index.writeSenseAnnotations(rows.filter(row => !row.moved), { source: 'legacy', recompute: false }).accepted
  const movedAccepted = index.writeSenseAnnotations(rows.filter(row => row.moved), { source: 'legacy-moved', recompute: false }).accepted
  moved += movedAccepted
  legacy += movedAccepted
}
index.close()
console.error(`旧标注 ${legacy} 条已迁入（改挂 ${moved}，作废 ${dropped}）`)

// 2. 逐卷建索引（与发布后对账同一段代码）
const service = createOtterWriter({
  rootDir, openDatabase, paperAssetsDir, env: { QUESTION_BANK_OTTER_INDEX_PATH: filePath },
  pauseMs: Number(values.pause), ignoreEnabled: true, entries,
  logger: { info: message => console.error(message), warn: message => console.error(message) },
})
const started = Date.now()
const result = await service.reconcile()
await service.stop()

// 3. 报告：旧标注套回比例；抽样词条新旧计数对比（git 词条 counts 是旧口径）
const check = openOtterIndex({ filePath })
const applied = check.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE sense_source IN ('legacy', 'legacy-moved')").get().n
const papersWithLegacy = check.db.prepare('SELECT COUNT(DISTINCT paper_id) AS n FROM sense_annotation').get().n
const missingPapers = check.db.prepare(`SELECT DISTINCT a.paper_id FROM sense_annotation a
  LEFT JOIN paper_index p ON p.paper_id = a.paper_id WHERE p.paper_id IS NULL`).all().map(row => row.paper_id)
// 旧标注按块归一：七选五共享选项旧数据按题各记一份（question:…#option=X），新索引是一块，去重后再算。
const blockOf = new Map()
for (const block of check.db.prepare(`SELECT b.paper_id, b.block_key, b.group_id, b.locator, b.aliases_json FROM block b
  JOIN paper_index p ON p.paper_id = b.paper_id WHERE p.status = 'indexed'`).iterate()) {
  for (const locator of [block.locator, ...JSON.parse(block.aliases_json ?? '[]')]) {
    blockOf.set(JSON.stringify([block.paper_id, block.group_id, locator]), block.block_key)
  }
}
const settled = new Set()
for (const row of check.db.prepare(`SELECT paper_id, block_key, sentence, start_cp, end_cp, entry_id, sense_id FROM occurrence
  WHERE sense_source IN ('legacy', 'legacy-moved')`).iterate()) {
  settled.add(JSON.stringify([row.paper_id, row.block_key, row.sentence, row.start_cp, row.end_cp, row.entry_id, row.sense_id]))
}
const expected = new Map()
for (const row of check.db.prepare(`SELECT a.* FROM sense_annotation a JOIN paper_index p ON p.paper_id = a.paper_id
  WHERE p.status = 'indexed' AND a.source IN ('legacy', 'legacy-moved')`).iterate()) {
  const blockKey = blockOf.get(JSON.stringify([row.paper_id, row.group_id, row.locator])) ?? `missing:${row.locator}`
  const key = JSON.stringify([row.paper_id, blockKey, row.sentence, row.start_cp, row.end_cp, row.entry_id, row.sense_id])
  expected.set(key, row.entry_id)
}
const perEntry = new Map()
let found = 0
for (const [key, entryId] of expected) {
  const hit = settled.has(key)
  if (hit) found++
  const tally = perEntry.get(entryId) ?? { expected: 0, found: 0 }
  tally.expected++
  if (hit) tally.found++
  perEntry.set(entryId, tally)
}
// 抽样：在已建索引的卷里有旧判义的词条中等距取 N 个（按 entryId 排序，结果可复现）。
const sample = []
const entryDir = path.join(rootDir, 'server/paper-dictionary/otter-data/entries')
const judged = [...perEntry.keys()].sort()
const step = Math.max(1, Math.floor(judged.length / Number(values.sample)))
for (let at = 0; at < judged.length && sample.length < Number(values.sample); at += step) {
  const entryId = judged[at]
  const file = path.join(entryDir, `${entryId.replace(/^w:/, 'w-')}.json`)
  const git = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).counts ?? null : null
  const now = check.entryStats([entryId], { viewer: { staff: true } })[entryId]
  sample.push({ entryId, legacyInIndexedPapers: perEntry.get(entryId), git, index: now ? { gaokao: now.gaokao, mock: now.mock } : null })
}
// 达标标准（规划线程 2026-12-10 建议，Owner 卡片写明）：无失败卷；已建索引的卷里旧标注套回 ≥ 95%；
// 抽样词条在已建索引的卷里：旧判义处数与新索引套回处数相差不超过 5% 或 2 处。
// git 的 counts 覆盖 git 里全部旧卷，生产当前卷少于它时两者不可比，只随报告列出。
const legacyRatio = expected.size ? found / expected.size : 1
const close = (a = 0, b = 0) => Math.abs(a - b) <= Math.max(2, 0.05 * Math.max(a, b))
const sampleOff = sample.filter(item => !close(item.legacyInIndexedPapers.expected, item.legacyInIndexedPapers.found))
// 至少建成一份卷，且没有读不出来而跳过的卷（资产目录配错时整库会空着「通过」）。
const indexedPapers = check.db.prepare("SELECT COUNT(*) AS n FROM paper_index WHERE status = 'indexed'").get().n
const passed = !result.error && result.failed === 0 && result.skipped === 0 && indexedPapers > 0 && legacyRatio >= 0.95 && sampleOff.length === 0
if (values.enable && passed) check.setMeta('index_enabled', '1')
console.log(JSON.stringify({
  filePath, passed, enabled: Boolean(values.enable && passed), indexedPapers, legacyRatio, sampleOff: sampleOff.map(item => item.entryId), seconds: Math.round((Date.now() - started) / 1000), reconcile: result,
  status: check.status(), legacy: { imported: legacy, moved, dropped, applied, expected: expected.size, found, papers: papersWithLegacy, notIndexedPapers: missingPapers },
  sample,
}, null, 2))
check.close()
