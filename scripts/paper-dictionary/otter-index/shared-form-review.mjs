#!/usr/bin/env node
// 共有词形变了，旧判要重看（BUB-401，契约 §8.1）。一个写法新登记成两个词条共有时，以前的判义只见过其中一个词条，不会自己退回；
// 词条被撤、被并，或一个写法改归别的词条时，旧判挂在已经不认领它的词条上。shared-forms.json 每次改动都要对着
// shared-forms-reviewed.json（看过的那一版）列出变了的写法，看完旧判再记账；没记账，推前检查（verify-shared-form-review.mjs）就红。
//   node shared-form-review.mjs                                   列出变了的写法
//   node shared-form-review.mjs --sql q.sql                       出只读查询；在服务器上跑一次：sqlite3 -readonly otter.sqlite < q.sql > rows.ndjson
//   node shared-form-review.mjs --rows rows.ndjson                每个写法有多少行旧判要重看，按词条分
//   node shared-form-review.mjs --rows rows.ndjson --todo t.ndjson 要重看的行（卷、位置、现在的义项）；判错词条的上线后用 sense-switches 改（契约 §7.10）
//   node shared-form-review.mjs --rows rows.ndjson --record [--note 'form=判完 12 行，改 1 行'] [--note-all '…']   记账；有旧判的写法必须写说明
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readSharedForms } from '../../../server/paper-dictionary/sharedForms.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
export const reviewedPath = root => path.join(root, 'server', 'paper-dictionary', 'otter-data', 'shared-forms-reviewed.json')

/** 现在每个写法归谁：{ 写法: [词条…] }。两边都作候选的列全部，独占的只列认领的那一个；pointed 里同一写法可能按前后文归几个词条。 */
export function claimsOf({ forms, exclusive, sole, contested, pointed }) {
  const claims = new Map()
  const add = (form, ids) => { const key = form.normalize('NFC').toLowerCase(); claims.set(key, [...new Set([...claims.get(key) ?? [], ...ids])].sort()) }
  for (const { entry, surfaces } of pointed) for (const surface of surfaces) add(surface, [entry])
  for (const [form, ids] of [...forms, ...contested, ...sole]) add(form, ids)
  for (const [form, [owner]] of exclusive) add(form, [owner])
  return Object.fromEntries([...claims].sort(([a], [b]) => (a < b ? -1 : 1)))
}

/** 和看过的那一版比。added：多出来的词条（整个写法是新登记的，就是全部）；removed：不再认领它的词条。 */
export function changedForms(claims, reviewed) {
  const same = (a, b) => a?.length === b?.length && a.every((id, i) => id === b[i])
  return [...new Set([...Object.keys(claims), ...Object.keys(reviewed)])].sort().filter(form => !same(claims[form], reviewed[form])).map(form => {
    const [now, before] = [claims[form] ?? [], reviewed[form] ?? []]
    return { form, now, before, added: now.filter(id => !before.includes(id)), removed: before.filter(id => !now.includes(id)) }
  })
}

/** 一行旧判要不要重看：多了候选，判的时候没见过它，都要看；没多，只看挂在已经不认领它的词条上的。整个写法撤出登记的，全看。 */
export const needsReview = (change, entryId) => change.now.length === 0 || change.added.some(id => id !== entryId) || !change.now.includes(entryId)

const quote = text => `'${text.replaceAll("'", "''")}'`
/** 只读查询，一次跑完：按词条取行（occurrence_entry 索引），再挑写法。 */
export function reviewSql(changes) {
  const forms = changes.map(({ form }) => quote(form)).join(', ')
  const ids = [...new Set(changes.flatMap(({ now, before }) => [...now, ...before]))].sort().map(quote).join(', ')
  return `SELECT json_object('form', lower(surface), 'entry', entry_id, 'sense', sense_id, 'source', sense_source, 'paper', paper_id, 'block', block_key,
  'sentence', sentence, 'start', start_cp, 'end', end_cp, 'surface', surface) FROM occurrence INDEXED BY occurrence_entry
WHERE entry_id IN (${ids}) AND sense_id IS NOT NULL AND lower(surface) IN (${forms}) ORDER BY paper_id, ordinal, sentence, start_cp;\n`
}

export function reviewRows(changes, rows) {
  const byForm = new Map(changes.map(change => [change.form, change]))
  return rows.filter(row => byForm.has(row.form) && needsReview(byForm.get(row.form), row.entry))
}

const at = (values, name) => { const i = values.indexOf(name); return i < 0 ? null : values[i + 1] ?? null }

function main(argv) {
  const known = new Set(['--sql', '--rows', '--todo', '--record', '--note', '--note-all'])
  const stray = argv.find(value => value.startsWith('--') && !known.has(value))
  if (stray) throw new Error(`不认识的参数 ${stray}`)
  const file = reviewedPath(rootDir)
  const ledger = JSON.parse(readFileSync(file, 'utf8'))
  const claims = claimsOf(readSharedForms(rootDir))
  const changes = changedForms(claims, ledger.reviewed)
  if (!changes.length) { console.log('共有词形和看过的那一版一样，没有要重看的'); return }
  for (const { form, now, before } of changes) console.log(`${form}：${before.join('、') || '（没登记）'} → ${now.join('、') || '（撤出）'}`)
  if (at(argv, '--sql')) { writeFileSync(at(argv, '--sql'), reviewSql(changes)); console.log(`查询写在 ${at(argv, '--sql')}`); return }
  const rowsFile = at(argv, '--rows')
  if (!rowsFile) {
    if (argv.includes('--record')) throw new Error('--record 要带 --rows：先在服务器上跑一次查询')
    return
  }
  const todo = reviewRows(changes, readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)))
  const per = Map.groupBy(todo, row => row.form)
  for (const [form, rows] of per) {
    console.log(`${form}：${rows.length} 行旧判要重看（${[...Map.groupBy(rows, row => row.entry)].map(([entry, own]) => `${entry} ${own.length}`).join('，')}）`)
  }
  console.log(`一共 ${per.size} 个写法、${todo.length} 行`)
  if (at(argv, '--todo')) writeFileSync(at(argv, '--todo'), todo.map(row => `${JSON.stringify(row)}\n`).join(''))
  if (!argv.includes('--record')) return
  const notes = new Map(argv.flatMap((value, i) => value === '--note' ? [[argv[i + 1].split('=')[0], argv[i + 1].split('=').slice(1).join('=')]] : []))
  const noteOf = form => (notes.get(form) ?? at(argv, '--note-all') ?? '').trim()
  const bare = [...per.keys()].filter(form => !noteOf(form))
  if (bare.length) throw new Error(`这些写法有旧判，要写说明（判完几行、改几行，或为什么不用看）：${bare.join('、')}`)
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date())
  for (const { form, now } of changes) {
    if (now.length) ledger.reviewed[form] = now
    else delete ledger.reviewed[form]
    if (per.has(form)) ledger.notes[form] = { date, rows: per.get(form).length, note: noteOf(form) }
  }
  ledger.reviewed = Object.fromEntries(Object.entries(ledger.reviewed).sort(([a], [b]) => (a < b ? -1 : 1)))
  writeFileSync(file, `${JSON.stringify(ledger, null, 1)}\n`)
  console.log('已记账')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
