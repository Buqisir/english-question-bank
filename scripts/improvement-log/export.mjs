// 改进日志的只读导出（BUB-639）。在服务器上跑，只读 data/logs/improvement/*.jsonl，不改、不删、不联网：
//   node scripts/improvement-log/export.mjs [--dir DIR] [--since 2026-12-24] [--until 2027-01-31]
//     [--types teacher,student,guest,owner] [--limit 50] [--json]
// 只用 node 自带模块，所以也能经 stdin 送上去跑（node --input-type=module - --dir … < export.mjs）。日期按加州时间算。
// 只出汇总，不逐条列。默认去掉 Agent（--types 里加 agent 才有）。
//   notFound     查不到的词，按次数排，带在哪几份卷里；lookupErrors 查词出错，按错误码
//   problems     页面报错和卡顿，按签名（同一种错、同一个位置）合并，按碰到的页面打开次数排
//   removed      删得最多的篇：删的次数减去撤销的次数
//   printed      导出最多的篇：出现在几次导出里（同一份没改过不重复算）；每次导出的完整篇目看原始日志
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const PREFIXES = { lookups: 'lookups', draftItems: 'draft-items', client: 'client-events' }
const TYPES = ['teacher', 'student', 'guest', 'owner', 'agent']
const pacific = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })

export function readImprovementLog(dir) {
  if (!existsSync(dir)) throw new Error(`没有这个目录：${dir}`)
  const names = readdirSync(dir).sort()
  let badLines = 0
  const read = prefix => names.filter(name => new RegExp(`^${prefix}-\\d{4}-\\d{2}-\\d{2}\\.jsonl$`).test(name))
    .flatMap(name => readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean).flatMap(line => {
      // 正在写的最后一行可能只有半行，跳过并计数。
      try { return [JSON.parse(line)] } catch { badLines += 1; return [] }
    }))
  const logs = Object.fromEntries(Object.entries(PREFIXES).map(([key, prefix]) => [key, read(prefix)]))
  return { ...logs, badLines }
}

function groupBy(entries, keyOf) {
  const groups = new Map()
  for (const entry of entries) {
    const key = keyOf(entry)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(entry)
  }
  return [...groups.values()]
}
const distinct = (entries, key) => [...new Set(entries.map(entry => entry[key]).filter(Boolean))]
const countBy = (entries, key) => entries.reduce((counts, entry) => ({ ...counts, [entry[key]]: (counts[entry[key]] || 0) + 1 }), {})

export function analyzeImprovementLog(logs, { types = TYPES.filter(type => type !== 'agent'), since = null, until = null } = {}) {
  const wanted = entries => entries.filter(entry => {
    const day = pacific.format(new Date(entry.time))
    return types.includes(entry.accountType) && (!since || day >= since) && (!until || day <= until)
  })
  const lookups = wanted(logs.lookups)
  const draftItems = wanted(logs.draftItems)
  const client = wanted(logs.client)
  const failed = lookups.filter(entry => entry.result === 'not-found')
  return {
    summary: {
      types, badLines: logs.badLines,
      lookups: { total: lookups.length, byResult: countBy(lookups, 'result'), byFrom: countBy(lookups, 'from') },
      draftItems: countBy(draftItems, 'event'),
      client: { total: client.length, byEvent: countBy(client, 'event') },
    },
    notFound: groupBy(failed.filter(entry => entry.word), entry => entry.word.toLowerCase())
      .map(list => ({ word: list[0].word, times: list.length, papers: distinct(list, 'paperId') })).sort((a, b) => b.times - a.times),
    lookupErrors: groupBy(lookups.filter(entry => entry.result === 'error'), entry => entry.code || '')
      .map(list => ({ code: list[0].code || '（没有错误码）', times: list.length, words: distinct(list, 'word').slice(0, 5) })).sort((a, b) => b.times - a.times),
    problems: groupBy(client, ({ event, kind, name, message, at, file, path: api }) => JSON.stringify([event, kind, name, message, at, file, api]))
      .map(list => {
        const { event, kind, name, message, at, file, path: api } = list[0]
        const ms = list.map(entry => entry.ms).filter(Number.isFinite).sort((a, b) => a - b)
        return {
          what: [event, kind, name, message, file, api, at && `@${at}`].filter(Boolean).join(' '),
          times: list.length, visits: distinct(list, 'visit').length, views: distinct(list, 'view'), papers: distinct(list, 'paperId').slice(0, 5),
          devices: countBy(list, 'device'), ...(ms.length ? { medianMs: ms[Math.floor((ms.length - 1) / 2)], maxMs: ms.at(-1) } : {}),
        }
      }).sort((a, b) => b.visits - a.visits || b.times - a.times),
    removed: groupBy(draftItems.filter(entry => entry.groupId), entry => entry.groupId).map(list => {
      const { removed = 0, restored = 0 } = countBy(list, 'event')
      return { groupId: list[0].groupId, removed, restored, net: Math.max(0, removed - restored) }
    }).filter(row => row.net > 0).sort((a, b) => b.net - a.net),
    printed: groupBy(draftItems.filter(entry => entry.event === 'printed').flatMap(entry => entry.groupIds.map(groupId => ({ groupId }))), entry => entry.groupId)
      .map(list => ({ groupId: list[0].groupId, times: list.length })).sort((a, b) => b.times - a.times),
  }
}

function main() {
  const { values } = parseArgs({ options: {
    dir: { type: 'string', default: process.env.QUESTION_BANK_IMPROVEMENT_LOG_ROOT || 'data/logs/improvement' },
    since: { type: 'string' }, until: { type: 'string' }, types: { type: 'string' },
    limit: { type: 'string', default: '50' }, json: { type: 'boolean', default: false },
  } })
  for (const key of ['since', 'until']) if (values[key] && !/^\d{4}-\d{2}-\d{2}$/.test(values[key])) throw new Error(`--${key} 要写成 2026-12-24`)
  const types = values.types?.split(',')
  if (types?.some(type => !TYPES.includes(type))) throw new Error(`--types 只能是 ${TYPES.join('、')}`)
  const limit = Number(values.limit)
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit 要是正整数')
  const result = analyzeImprovementLog(readImprovementLog(values.dir), { types, since: values.since, until: values.until })
  const piles = [
    ['查不到的词', 'notFound', row => `${row.times}×  ${row.word}${row.papers.length ? `  （${row.papers.join('、')}）` : ''}`],
    ['查词出错', 'lookupErrors', row => `${row.times}×  ${row.code}  如 ${row.words.join('、')}`],
    ['页面报错和卡顿', 'problems', row => `${row.visits} 次打开 / ${row.times} 条  ${row.what}  [${row.views.join('、')}]${row.maxMs ? `  中位 ${row.medianMs} ms，最长 ${row.maxMs} ms` : ''}`],
    ['删得最多的篇', 'removed', row => `净删 ${row.net}（删 ${row.removed}，撤销 ${row.restored}）  ${row.groupId}`],
    ['导出最多的篇', 'printed', row => `${row.times}×  ${row.groupId}`],
  ]
  result.summary.rows = Object.fromEntries(piles.map(([, key]) => [key, result[key].length]))
  for (const [, key] of piles) result[key] = result[key].slice(0, limit)
  if (values.json) {
    console.log(JSON.stringify(result))
    return
  }
  console.log(JSON.stringify(result.summary, null, 2))
  for (const [title, key, format] of piles) {
    const total = result.summary.rows[key]
    console.log(`\n## ${title}（${total} 行${total > limit ? `，只列前 ${limit}` : ''}）`)
    for (const row of result[key]) console.log(format(row))
  }
}

if (!process.argv[1] || process.argv[1] === '-' || import.meta.url === pathToFileURL(process.argv[1]).href) main()
