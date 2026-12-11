#!/usr/bin/env node
// 听力作答底座 A：从日志整表重建派生状态（question_state、unit_state、listening_skill_state、practice_state_meta）。
// 只删、重算派生表，不动日志（listening_attempts、listening_dictations、practice_sessions）。
// 也是上线时的回填工具；不跑也行：每个人第一次读时发现没算过或标签变了会自己重算（state.mjs ensureFreshState）。
// 每个人重算后对账：「我的错题」按状态表读 = 按旧算法扫日志，不一致就回滚并以非零退出。
//
//   node scripts/listening-state-rebuild.mjs [--db <user-data.sqlite>] [--user <id>] [--dry-run]
//
// --dry-run 在事务里算完、对完账后回滚，只打印数字。对生产库写入（不带 --dry-run）属于数据库操作，按 AGENTS.md 需 Owner 单独授权。
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { currentMistakesFromLog, ensureListeningAttemptsShape, rebuildUserState } from '../server/listening-rec/attempts.mjs'
import { createListeningRecLabelStore } from '../server/listening-rec/labelStore.mjs'
import { currentMistakes, labelLookup, labelsVersionOf } from '../server/listening-rec/state.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const args = { db: process.env.USER_DATA_DB || path.join(root, 'data/user-data.sqlite'), user: null, dryRun: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--db') args.db = argv[++index]
    else if (arg === '--user') args.user = argv[++index]
    else if (arg === '--dry-run') args.dryRun = true
    else throw new Error(`不认识的参数 ${arg}`)
  }
  return args
}

const key = item => `${item.paperId}|${item.questionId}`
const comparable = list => JSON.stringify([...list]
  .map(({ stemType: _s, trap: _t, contentFp: _c, ...rest }) => rest)
  .sort((a, b) => (key(a) < key(b) ? -1 : 1)))

/** 库已打开时调用（测试也用）。返回 { users, questions, units, mismatched }。 */
export function rebuildAll(db, { user = null, dryRun = false, snapshot = null, now = new Date().toISOString(), log = () => {} } = {}) {
  ensureListeningAttemptsShape(db)
  const labelOf = labelLookup(snapshot)
  const labelsVersion = labelsVersionOf(snapshot)
  const users = user ? [user] : db.prepare(`SELECT user_id FROM listening_attempts UNION SELECT user_id FROM listening_dictations
    UNION SELECT user_id FROM practice_sessions ORDER BY 1`).all().map(row => row.user_id)
  const totals = { users: users.length, questions: 0, units: 0, mismatched: [] }
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const id of users) {
      const counts = rebuildUserState(db, id, { labelOf, labelsVersion, now })
      totals.questions += counts.questions
      totals.units += counts.units
      if (comparable(currentMistakes(db, id)) !== comparable(currentMistakesFromLog(db, id))) totals.mismatched.push(id)
    }
    if (dryRun || totals.mismatched.length) db.exec('ROLLBACK')
    else db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  log(`${dryRun ? '[dry-run] ' : ''}users=${totals.users} questions=${totals.questions} units=${totals.units} mistakes-mismatch=${totals.mismatched.length}`)
  return totals
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2))
  const paperAssetsDir = process.env.QUESTION_BANK_PAPER_ASSET_ROOT || path.join(root, 'app/public/paper-assets')
  const labelsDir = process.env.QUESTION_BANK_LISTENING_REC_ROOT || path.join(root, 'data/listening-rec')
  const snapshot = createListeningRecLabelStore({ paperAssetsDir, labelsDir }).getSnapshot()
  const db = new DatabaseSync(args.db)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const result = rebuildAll(db, { user: args.user, dryRun: args.dryRun, snapshot, log: line => console.log(line) })
    if (result.mismatched.length) {
      console.error(`「我的错题」对不上，已回滚：${result.mismatched.length} 人`)
      process.exitCode = 1
    }
  } finally { db.close() }
}
