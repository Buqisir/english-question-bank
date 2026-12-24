// 找题搜索记录的只读导出（BUB-631）。在服务器上跑，只读 data/logs/search-queries/*.jsonl，不改、不删、不联网：
//   node scripts/search-log/export.mjs [--dir DIR] [--since 2026-12-24] [--until 2027-01-31]
//     [--types teacher] [--limit 200] [--json]
// 只用 node 自带模块，所以也能经 stdin 送上去跑（node --input-type=module - --dir … < export.mjs）。日期按加州时间算。
//
// 默认只看老师（--types teacher,student,owner,agent 可加）。分三堆：
//   noResult      没结果
//   notOpened     有结果，但没点开也没加入。中键或按住修饰键开新标签的记不到，也会落在这一堆
//   reworded      这次没点，10 分钟内在同一次打开的页面里换了说法，后面那次点到了：原说法 → 想要的篇章。
//                 前后两次可能根本不是找同一样东西，用之前要看一眼。
//   点到/加入也包括：搜索结果还在时，从相似篇章或词典加入的命中篇章，以及同一份卷里没命中的篇章（sibling）。
// 贴英文找原卷的（pasted）只有字数，只进计数。
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const FILE_PATTERN = /^search-queries-\d{4}-\d{2}-\d{2}\.jsonl$/
const REWORD_WINDOW_MS = 10 * 60_000
const normalized = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })
export const pacificDay = time => pacific.format(new Date(time))

export function readSearchLog(dir) {
  const entries = []
  let badLines = 0
  if (!existsSync(dir)) throw new Error(`没有这个目录：${dir}`)
  for (const name of readdirSync(dir).filter(file => FILE_PATTERN.test(file)).sort()) {
    for (const line of readFileSync(path.join(dir, name), 'utf8').split('\n')) {
      if (!line) continue
      // 正在写的最后一行可能只有半行，跳过并计数。
      try { entries.push(JSON.parse(line)) } catch { badLines += 1 }
    }
  }
  return { entries, badLines }
}

/** 同一说法（不分大小写、空格）并成一行，按次数从多到少。 */
function tally(searches) {
  const rows = new Map()
  for (const search of searches) {
    const key = normalized(search.query)
    const row = rows.get(key) || { query: search.query, times: 0, hits: search.hits, sources: [], topGroupIds: search.topGroupIds }
    row.times += 1
    if (!row.sources.includes(search.source)) row.sources.push(search.source)
    rows.set(key, row)
  }
  return [...rows.values()].sort((a, b) => b.times - a.times)
}

export function analyzeSearchLog(entries, { types = ['teacher'], since = null, until = null } = {}) {
  const actions = new Map()
  for (const entry of entries) {
    if (entry.event !== 'opened' && entry.event !== 'added') continue
    if (!actions.has(entry.searchId)) actions.set(entry.searchId, [])
    actions.get(entry.searchId).push(entry)
  }
  const inRange = entry => (!since || pacificDay(entry.time) >= since) && (!until || pacificDay(entry.time) <= until)
  const all = entries.filter(entry => entry.event === 'search' && inRange(entry))
  const searches = all.filter(entry => types.includes(entry.accountType)).sort((a, b) => a.time.localeCompare(b.time))
  const worded = searches.filter(entry => typeof entry.query === 'string')
  const acted = search => actions.has(search.searchId)

  const byVisit = new Map()
  for (const search of worded) byVisit.set(search.visit, [...(byVisit.get(search.visit) || []), search])
  const reworded = []
  for (const list of byVisit.values()) {
    list.forEach((search, index) => {
      if (acted(search)) return
      const later = list.slice(index + 1).find(acted)
      if (!later || normalized(later.query) === normalized(search.query)) return
      if (new Date(later.time) - new Date(search.time) > REWORD_WINDOW_MS) return
      reworded.push({ from: search.query, fromHits: search.hits, to: later.query,
        chosen: actions.get(later.searchId).map(({ event, groupId, paperId, rank, sibling }) => ({ event, ...(groupId ? { groupId } : { paperId }), rank, ...(sibling ? { sibling } : {}) })) })
    })
  }
  const countBy = key => all.reduce((counts, entry) => ({ ...counts, [entry[key]]: (counts[entry[key]] || 0) + 1 }), {})
  return {
    summary: {
      types, searches: searches.length, pasted: searches.length - worded.length,
      distinctQueries: new Set(worded.map(search => normalized(search.query))).size,
      withAction: searches.filter(acted).length,
      allByAccountType: countBy('accountType'), bySource: searches.reduce((counts, { source }) => ({ ...counts, [source]: (counts[source] || 0) + 1 }), {}),
    },
    noResult: tally(worded.filter(search => search.hits === 0)),
    notOpened: tally(worded.filter(search => search.hits > 0 && !acted(search))),
    reworded,
  }
}

function main() {
  const { values } = parseArgs({ options: {
    dir: { type: 'string', default: process.env.QUESTION_BANK_SEARCH_QUERY_LOG_ROOT || 'data/logs/search-queries' },
    since: { type: 'string' }, until: { type: 'string' }, types: { type: 'string', default: 'teacher' },
    limit: { type: 'string', default: '200' }, json: { type: 'boolean', default: false },
  } })
  for (const key of ['since', 'until']) if (values[key] && !/^\d{4}-\d{2}-\d{2}$/.test(values[key])) throw new Error(`--${key} 要写成 2026-12-24`)
  const types = values.types.split(',')
  if (types.some(type => !['teacher', 'student', 'owner', 'agent'].includes(type))) throw new Error('--types 只能是 teacher、student、owner、agent')
  const limit = Number(values.limit)
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit 要是正整数')
  const { entries, badLines } = readSearchLog(values.dir)
  const result = analyzeSearchLog(entries, { types, since: values.since, until: values.until })
  result.summary.badLines = badLines
  const piles = ['noResult', 'notOpened', 'reworded']
  result.summary.rows = Object.fromEntries(piles.map(key => [key, result[key].length]))
  for (const key of piles) result[key] = result[key].slice(0, limit)
  if (values.json) {
    console.log(JSON.stringify(result))
    return
  }
  console.log(JSON.stringify(result.summary, null, 2))
  const print = (title, key, format) => {
    const total = result.summary.rows[key]
    console.log(`\n## ${title}（${total} 条${total > limit ? `，只列前 ${limit}` : ''}）`)
    for (const row of result[key]) console.log(format(row))
  }
  print('没结果', 'noResult', row => `${row.times}×  ${row.query}`)
  print('有结果没点', 'notOpened', row => `${row.times}×  ${row.query}  → ${row.hits} 条（${row.sources.join('、')}）`)
  print('换了说法才点到', 'reworded', row => `${row.from}  ⇒  ${row.to}  → ${row.chosen.map(item => `${item.groupId || item.paperId}（${item.paperId || item.sibling ? '第几份卷' : '第几个命中'}：${item.rank}${item.sibling ? '，同卷未命中' : ''}）`).join('、')}`)
}

if (!process.argv[1] || process.argv[1] === '-' || import.meta.url === pathToFileURL(process.argv[1]).href) main()
