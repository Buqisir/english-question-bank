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
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { openOtterIndex, otterIndexPath } from '../../../server/paper-dictionary/otterIndex.mjs'
import { matcherVersionFor, readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { createOtterIndexService } from '../../../server/paper-dictionary/otterService.mjs'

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
const service = createOtterIndexService({
  rootDir, openDatabase, paperAssetsDir, env: { QUESTION_BANK_OTTER_INDEX_PATH: filePath },
  pauseMs: Number(values.pause), ignoreEnabled: true, entries,
  logger: { info: message => console.error(message), warn: message => console.error(message) },
})
const started = Date.now()
const result = await service.reconcile()
service.stop()

// 3. 报告：旧标注套回比例；抽样词条新旧计数对比（git 词条 counts 是旧口径）
const check = openOtterIndex({ filePath })
const applied = check.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE sense_source IN ('legacy', 'legacy-moved')").get().n
const papersWithLegacy = check.db.prepare('SELECT COUNT(DISTINCT paper_id) AS n FROM sense_annotation').get().n
const missingPapers = check.db.prepare(`SELECT DISTINCT a.paper_id FROM sense_annotation a
  LEFT JOIN paper_index p ON p.paper_id = a.paper_id WHERE p.paper_id IS NULL`).all().map(row => row.paper_id)
const sample = []
const entryDir = path.join(rootDir, 'server/paper-dictionary/otter-data/entries')
const names = existsSync(entryDir) ? readdirSync(entryDir).filter(n => n.endsWith('.json')).sort() : []
const step = Math.max(1, Math.floor(names.length / Number(values.sample)))
for (let at = 0; at < names.length && sample.length < Number(values.sample); at += step) {
  const entry = JSON.parse(readFileSync(path.join(entryDir, names[at]), 'utf8'))
  const now = check.entryStats([entry.entryId], { viewer: { staff: true } })[entry.entryId]
  sample.push({ entryId: entry.entryId, git: entry.counts, index: now ? { gaokao: now.gaokao, mock: now.mock } : null })
}
// 达标标准（规划线程 2026-12-10 建议，Owner 卡片写明）：无失败卷；已建索引的卷里旧标注套回 ≥ 95%；
// 抽样词条真题、模拟计数与 git 旧计数各相差不超过 5% 或 2 处。
const annotationsOfIndexed = check.db.prepare(`SELECT COUNT(*) AS n FROM sense_annotation a
  JOIN paper_index p ON p.paper_id = a.paper_id WHERE p.status = 'indexed'`).get().n
const legacyRatio = annotationsOfIndexed ? applied / annotationsOfIndexed : 1
const close = (a = 0, b = 0) => Math.abs(a - b) <= Math.max(2, 0.05 * Math.max(a, b))
const sampleOff = sample.filter(item => !close(item.git?.gaokao, item.index?.gaokao) || !close(item.git?.mock, item.index?.mock))
const passed = !result.error && result.failed === 0 && legacyRatio >= 0.95 && sampleOff.length === 0
if (values.enable && passed) check.setMeta('index_enabled', '1')
console.log(JSON.stringify({
  filePath, passed, enabled: Boolean(values.enable && passed), legacyRatio, sampleOff: sampleOff.map(item => item.entryId), seconds: Math.round((Date.now() - started) / 1000), reconcile: result,
  status: check.status(), legacy: { imported: legacy, moved, dropped, applied, papers: papersWithLegacy, notIndexedPapers: missingPapers },
  sample,
}, null, 2))
check.close()
