// 几个数据库文件的位置，以及怎么打开题库。建表和索引在 api.mjs 的 ensureDatabaseShape。
// 放在这个目录里：部署时靠保护路径判断要不要先备份再停机，这里的改动必须被看到（scripts/lib/ampOrbDeploy.mjs）。
import { existsSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { rootDir } from '../config.mjs'

export const dbPath = process.env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite')
export const userDataDbPath = process.env.USER_DATA_DB || path.join(rootDir, 'data/user-data.sqlite')
export const importReviewDbPath = process.env.QUESTION_BANK_IMPORT_OPS_DB || path.join(rootDir, 'data/import-ops.sqlite')

export function openDatabase({ readOnly = true } = {}) {
  if (!existsSync(dbPath)) {
    throw new Error(`Database not found at ${dbPath}. Run scripts/init-db.sh first.`)
  }

  const db = new DatabaseSync(dbPath, { readOnly })
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout=0')
  return db
}
