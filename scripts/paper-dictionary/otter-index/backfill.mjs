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
// git 里 otter-data/occurrences/*.ndjson 已判义的行按锚点迁成 sense_annotation（source=legacy），不重判。
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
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

const index = openOtterIndex({ filePath })
if (index.ready) {
  console.error(`${filePath} 已启用，服务进程会自己对账；不重复补录`)
  process.exit(1)
}
const entries = readMatchEntries(rootDir)
index.syncEntries(entries)
index.setMeta('matcher_version', matcherVersionFor(entries))

// 1. git 旧标注 → sense_annotation
const occurrencesDir = path.join(rootDir, 'server/paper-dictionary/otter-data/occurrences')
let legacy = 0
for (const name of existsSync(occurrencesDir) ? readdirSync(occurrencesDir).filter(n => n.endsWith('.ndjson')).sort() : []) {
  const rows = readFileSync(path.join(occurrencesDir, name), 'utf8').split('\n').filter(line => line.trim()).map(JSON.parse)
    .filter(row => row.senseId && row.entryId)
    .map(row => ({ paperId: row.paperId, groupId: row.groupId, locator: row.paragraphId ?? row.questionId,
      sentence: row.sentence, start: row.start, end: row.end, entryId: row.entryId, senseId: row.senseId,
      surface: row.surface ?? null, blockHash: row.blockHash ?? null }))
  legacy += index.writeSenseAnnotations(rows, { source: 'legacy', recompute: false }).accepted
}
index.close()
console.error(`旧标注 ${legacy} 条已迁入`)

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
const applied = check.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE sense_source = 'legacy'").get().n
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
if (values.enable && !result.error) check.setMeta('index_enabled', '1')
console.log(JSON.stringify({
  filePath, enabled: Boolean(values.enable && !result.error), seconds: Math.round((Date.now() - started) / 1000), reconcile: result,
  status: check.status(), legacy: { imported: legacy, applied, papers: papersWithLegacy, notIndexedPapers: missingPapers },
  sample,
}, null, 2))
check.close()
