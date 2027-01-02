#!/usr/bin/env node
// 服务端每个带定时器的文件都要给它做的事起名（runNamed），或在这里写明为什么不用（BUB-650）：没名字的活卡住主线程时，
// 日志里认不出是谁。原来是 verify-server-observability.mjs 的一段，拆出来是因为它只读源码、不到一秒，
// 要能在开预检之前先跑（BUB-757）。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const rootDir = path.resolve(import.meta.dirname, '..')
let failed = 0
function check(name, wrong) {
  if (wrong.length > 0) failed += 1
  console.log([`${wrong.length > 0 ? 'FAIL' : 'PASS'} ${name}`, ...wrong.map((file) => `  ${file}`)].join('\n'))
}

// Every server file with a timer runs work under a name or is listed here with why it needs none. Per file: a second,
// nameless timer in a file that already names one is not caught.
const NO_NAME = {
  deadline: ['server/ai-providers/completionRunner.mjs', 'server/draft-paper/chromiumPool.mjs', 'server/grammar-single-blank/store.mjs', 'server/healthRoutes.mjs',
    'server/import-review/importReviewStore.mjs', 'server/import-review/reviewBuildIdentity.mjs',
    'server/import-review/runChangeSheetWorker.mjs', 'server/import-review/runFinalizeWorker.mjs', 'server/import-review/runReviewDetailWorker.mjs', 'server/import-review/runReviewListWorker.mjs',
    'server/listening-dictation/audio.mjs', 'server/listening-notebook/shareAudio.mjs', 'server/paper-browse/paperBrowseOpen.mjs',
    'server/paper-canonical/runCanonicalValidationWorker.mjs', 'server/paper-fonts.mjs', 'server/paper-import/blobStore.mjs', 'server/paper-import/pdfUpgradePackChild.mjs', 'server/paper-import/runAnswerSourceWorker.mjs',
    'server/paper-translation/scheduler.mjs', 'server/search/libraryScan.mjs', 'server/workshop/copybookPdf.mjs',
    'server/paper-dictionary/otterInsightsClient.mjs'],
  'its own thread or process': ['server/import-review/promotionSupervisor.mjs', 'server/paper-dictionary/otterWriter.mjs', 'server/search/passageLocateWriter.mjs'],
  'starts a build that takes turns, which names it': ['server/paper-dictionary/runtime.mjs', 'server/search/groupSearchIndex.mjs', 'server/search/paperFacetIndexes.mjs',
    'server/search/similarVectors.mjs', 'server/search/backgroundTurns.mjs',
    'server/question-bank/questionGroupList.mjs'],
  'reads one small file, then waits for named builds': ['server/monitoring/vectorHealth.mjs'],
  'waits, or restarts a worker thread': ['server/import-review/promotionMemoryGate.mjs', 'server/reading-cards/titleFont.mjs', 'server/workers/supervisedWorker.mjs'],
  'writes one log line': ['server/securityEvents.mjs', 'server/observability.mjs'],
  'deletes old day files, off the thread': ['server/search/dailyJsonLog.mjs'],
  'off: api.mjs starts it without `enabled`': ['server/import-review/runReviewCompatibilityWorker.mjs'],
}
const listed = new Set(Object.values(NO_NAME).flat())
const files = execFileSync('git', ['ls-files', 'server/*.mjs'], { cwd: rootDir, encoding: 'utf8' }).split('\n').filter(file => file && !file.endsWith('.test.mjs'))
const timed = files.filter(file => /\bset(?:Interval|Timeout)\(/u.test(readFileSync(path.join(rootDir, file), 'utf8')))
const nameless = timed.filter(file => !listed.has(file) && !/\brunNamed\(/u.test(readFileSync(path.join(rootDir, file), 'utf8')))
check('every server file with a timer names its work (runNamed) or is listed with a reason', nameless)
const gone = [...listed].filter(file => !timed.includes(file))
check('the list of nameless timers has no stale entry', gone)
if (failed > 0) process.exit(1)
