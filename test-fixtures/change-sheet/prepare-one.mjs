// 假的备卷程序（BUB-767 的检查用）：格式和 scripts/change-sheet/prepare-one.mjs 一样，改动只有「给应用文范文加一句」。
// 每条改动的 detail.fake 说要演哪一种：returned 退回这一条，sheet-returned 整张退回，failed 说自己出错，
// die 做到一半进程没了，hang-once 头一次一直不结束；没有就是套上。真的返修规则由那边自己的检查管。
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { readSheet } from '../../scripts/change-sheet/sheet.mjs'
import { freezeReviewFixture, reviewFixtureManifest } from '../../scripts/lib/reviewPublicationFixture.mjs'
import { reviewBundleDigest } from '../../server/import-review/importReviewStore.mjs'

const jobFile = path.resolve(process.argv[2])
if (realpathSync(jobFile) !== jobFile) throw new Error('任务文件夹经过软链接：真的备卷程序会以 SEALED_PATH_UNSAFE 停下')
const job = JSON.parse(readFileSync(jobFile, 'utf8'))
const sheet = readSheet(readFileSync(job.sheetFile))
const base = JSON.parse(readFileSync(path.join(job.baseDirectory, 'signals/review-restore.json'), 'utf8')).sealedRevision
const wants = kind => sheet.findings.filter(finding => finding.detail?.fake === kind)
const finish = result => {
  const out = path.join(path.dirname(jobFile), 'result.json')
  writeFileSync(`${out}.tmp`, JSON.stringify({ schemaVersion: 'change-sheet-result-v1', paperId: sheet.paperId, baseRevisionId: base.id,
    askedRevisionId: sheet.revisionId, sheetSha256: sheet.sha256, applied: [], returned: [], pdfBehind: false, peakMiB: 0, ...result }))
  renameSync(`${out}.tmp`, out)
  process.exit(0)
}

if (wants('die').length) { console.error('fake: the process dies here'); process.exit(3) }
// 真程序出错时只写原因，不写是哪张单。
if (wants('failed').length) finish({ outcome: 'failed', code: 'FAKE_FAULT', reason: '假的：没想到的错', paperId: undefined, sheetSha256: undefined })
if (wants('sheet-returned').length) finish({ outcome: 'returned', code: 'BASE_CHANGED', reason: '假的：底稿变了，动的是同一处' })
const marker = wants('hang-once')[0]?.detail.marker
if (marker && !existsSync(marker)) {
  writeFileSync(marker, String(process.pid))
  await new Promise(resolve => setTimeout(resolve, 600_000))
}

const returned = wants('returned').map(({ key }) => ({ key, reason: '假的：这一条套不上' }))
const applied = sheet.findings.filter(({ key }) => !returned.some(entry => entry.key === key))
const staging = path.join(job.workDirectory, 'staging'), bundle = path.join(staging, 'bundle')
rmSync(job.workDirectory, { recursive: true, force: true })
mkdirSync(staging, { recursive: true })
cpSync(job.baseDirectory, bundle, { recursive: true, filter: source => path.basename(source) !== 'signals' })
const file = path.join(bundle, 'materialization/nck1-source-materialization-v1.json')
const materialization = JSON.parse(readFileSync(file, 'utf8'))
const task = materialization.groups.find(({ slotId }) => slotId === 'writing.application').writingTask
for (const { suggestion } of applied) task.officialModelAnswer += ` ${suggestion}`
writeFileSync(file, JSON.stringify(materialization))
rmSync(path.join(bundle, 'source-references-v1.json')) // bound to the text as it was; the fixture binds it anew
const projection = freezeReviewFixture(bundle)
const manifest = { ...reviewFixtureManifest(bundle, projection), expectedBaseRevisionId: base.id }
manifest.bundleDigest = reviewBundleDigest(manifest)
writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest))
const ready = path.join(job.workDirectory, 'ready')
renameSync(staging, ready)
finish({ outcome: 'ready', applied: applied.map(({ key }) => key), returned, ready: { directory: ready, bundleDigest: manifest.bundleDigest, changedFiles: [] } })
