#!/usr/bin/env node
// 月度（初期按季度）精选篇章的候选单（社区共建 C2「题组也能评」；规划：数据出候选，官方定稿）。
// 只读：只开用户库读，只出汇总数（题组编号、新评人数、显示值、下界、近 90 天用过人数），没有任何个人记录。
// 在服务器上跑一次即可，不调任何生产接口（项目规则：严禁批量遍历生产接口）。
//
//   USER_DATA_DB=/path/to/user-data.sqlite node scripts/community-rating-candidates.mjs --since 2027-01-01 --until 2027-04-01 [--limit 10] [--exclude g1,g2] [--kind group|paper]
import { DatabaseSync } from 'node:sqlite'
import { ratingCandidates } from '../server/community/ratings.mjs'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}
const dbPath = process.env.USER_DATA_DB
if (!dbPath) {
  console.error('USER_DATA_DB is required')
  process.exit(2)
}
const day = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) {
    console.error('--since and --until take YYYY-MM-DD')
    process.exit(2)
  }
  return `${value}T00:00:00.000Z`
}
const db = new DatabaseSync(dbPath, { readOnly: true })
try {
  const rows = ratingCandidates(db, {
    since: day(option('since')),
    until: day(option('until')),
    limit: Number(option('limit', '10')),
    exclude: (option('exclude', '') || '').split(',').filter(Boolean),
    kind: option('kind', 'group') === 'paper' ? 'paper' : 'group',
  })
  console.log(JSON.stringify(rows, null, 2))
} finally {
  db.close()
}
