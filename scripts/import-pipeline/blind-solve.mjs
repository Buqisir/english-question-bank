// The solver's own check: format and quotes only, never right or wrong (BUB-624).
// Two reports on the list of print errors (BUB-754): what waits for the Owner, ten at a time with the page to
// take the picture from, and the lines for the ledger that it does not have yet.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { solveProblems } from './lib-blind-solve.mjs'
import { flat } from './lib-blind-solve-text.mjs'
import { OWNER_BATCH, ledgerRows, waitingFirst, waitingLine } from './lib-unreadable.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const work = paperId => path.join(root, 'imports/ocr-proofread', paperId)
const entries = paperId => readJson(path.join(work(paperId), 'fast/blind-solve/unreadable.json')).entries

function pageOf(paperId, { page, now }) {
  const drafts = path.join(work(paperId), 'drafts')
  if (page || !existsSync(drafts)) return page ?? '页码自己找'
  const wanted = now.split(/__\d+__/u).map(flat).sort((left, right) => right.length - left.length)[0]
  return readdirSync(drafts).filter(name => name.endsWith('.json')).find(name => flat(readJson(path.join(drafts, name)).items?.map(({ text }) => text ?? '').join('\n')).includes(wanted))
    ?.replace(/\.json$/u, '') ?? '页码自己找'
}

const [command, ...args] = process.argv.slice(2)
if (command === 'check' && args.length === 2) {
  const problems = solveProblems(readJson(args[0]), readJson(args[1]), { unreadableRequired: true })
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log('PASS')
} else if (command === 'waiting' && args.length) {
  const lines = args.flatMap(paperId => waitingFirst(entries(paperId)).map(entry => ({ entry, text: `${paperId} ${waitingLine(entry)}〔截图 ${pageOf(paperId, entry)}〕` })))
    // Unsure ones of every paper come before the rest.
    .map((item, order) => ({ ...item, order })).sort((left, right) => /^https?:/u.test(left.entry.origin) - /^https?:/u.test(right.entry.origin) || left.order - right.order)
  for (let index = 0; index < lines.length; index += OWNER_BATCH) {
    console.log(`第 ${index / OWNER_BATCH + 1} 次（一次最多 ${OWNER_BATCH} 处）\n${lines.slice(index, index + OWNER_BATCH).map(({ text }, at) => `${index + at + 1}. ${text}`).join('\n')}\n`)
  }
  if (!lines.length) console.log('没有等 Owner 的')
} else if (command === 'ledger' && args.length === 2) {
  const had = new Set(readFileSync(args[1], 'utf8').split('\n')), list = entries(args[0])
  for (const row of ledgerRows(args[0], list).filter(row => !had.has(row))) console.log(row)
  const waiting = waitingFirst(list).length
  if (waiting) console.error(`还有 ${waiting} 处等 Owner，他定了再跑一次`)
} else {
  console.error('Usage: node scripts/import-pipeline/blind-solve.mjs check <request.json> <answers.json> | waiting <paperId> [...] | ledger <paperId> <台账.tsv>')
  process.exit(1)
}
