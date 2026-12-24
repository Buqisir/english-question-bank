#!/usr/bin/env node
// 人教版初中课本分单元词表（BUB-643）：server/vocabulary-data/pep-junior-lists-v1.json，旧版 5 册在前，新版 6 册在后，每条带獭獭词条编号。
// 只按 entryId 查，不写词条的 textbookLists：那个字段参与匹配，写了要重配全部卷。接不上的条目 entryIds 为空，不为它们新建词条。
//   node scripts/paper-dictionary/pep-junior-lists.mjs --from <目录>   从整理稿（books.json、old-*.tsv、new-*.tsv）重建
//   node scripts/paper-dictionary/pep-junior-lists.mjs                 词条变了以后重算 entryIds
//   node scripts/paper-dictionary/pep-junior-lists.mjs --check         只核对：entryIds 指向不存在的词条时退出码 1；有新词条能接上只提示（别的线程加词条时不该因此变红）
//   加 --report 列出每册接上的比例和接不上的条目
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fold } from '../../server/paper-dictionary/otterMatch.mjs'
import { readMatchEntries } from '../../server/paper-dictionary/otterIndexer.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const file = path.join(root, 'server/vocabulary-data/pep-junior-lists-v1.json')
const BOOKS = ['old-7a', 'old-7b', 'old-8a', 'old-8b', 'old-9', 'new-7a', 'new-7b', 'new-8a', 'new-8b', 'new-9a', 'new-9b']

// 课本词头的几种写法：a (an)、color (=colour)、be strict (with sb.)、turn right/left、call (sb.) back、turn ... into。
export function readings(headword) {
  const text = headword.replace(/[’‘]/gu, "'").replace(/…|\.{3}/gu, ' ~ ').replace(/[!?]/gu, '').trim()
  const alias = text.match(/^(.+?)\s*\((?:=\s*)?([^()~]+)\)$/u)
  const list = alias && (text.includes('(=') || (!/\s/u.test(alias[1]) && !/\s/u.test(alias[2]))) ? [alias[1], alias[2]]
    : /\(/u.test(text) ? [text.replace(/[()]/gu, ' '), text.replace(/\([^()]*\)/gu, ' ')] : [text]
  return list.flatMap(item => {
    const slash = item.match(/^(.*?)(\S+)\s*\/\s*(\S+)(.*)$/u)
    return slash ? [`${slash[1]}${slash[2]}${slash[4]}`, `${slash[1]}${slash[3]}${slash[4]}`] : [item]
  }).map(item => item.replace(/\s+/gu, ' ').trim()).filter(Boolean)
}
const SLOT = /^(?:sb|sth|oneself|myself|yourself|himself|herself|themselves|doing|~)$/u
// 所有格的位置不能省：take sb's place 不是 take place。
const OWNER = /^(?:sb's|one's|my|your|his|her|our|their)$/u
// 写法撞上、其实不是一个词的（对着释义看过）。
const NOT_LINKED = new Map([['stroke', 'w:strike'], ['Gymnasium', 'w:gym'], ['oh', 'w:oh-my'], ['put up', 'w:put-up-or-shut-up'],
  ['AM', 'w:be'], ['kick sb. off', 'w:kick-off'], ['cut sth in / into sth', 'w:cut-in']])
const words = text => fold(text).replace(/(?<=\b(?:sb|sth))\./gu, '').split(/[\s-]+/u).filter(Boolean)
const slotted = text => words(text).map(word => SLOT.test(word) ? '~' : OWNER.test(word) ? "~'s" : word).join(' ')
const bare = text => slotted(text).split(' ').filter(word => word !== '~').join(' ').replace(/^(?:be|the|a|an|to) (?=\S)/u, '')

const unhyphenated = text => fold(text).replace(/-/gu, '')

export function entryLinker(entries) {
  const index = { exact: new Map(), form: new Map(), slotted: new Map(), bare: new Map() }
  const add = (map, key, entryId) => { if (key) map.set(key, (map.get(key) ?? new Set()).add(entryId)) }
  for (const entry of entries.values()) {
    const heads = [entry.headword, ...entry.variants]
    if (entry.kind !== 'phrase') {
      for (const head of heads) add(index.exact, head, entry.entryId)
      for (const { form } of entry.forms) add(index.form, fold(form), entry.entryId)
      continue
    }
    const patterns = (entry.pattern?.alternatives ?? []).map(pattern => pattern.map(token => typeof token === 'string' ? token : '~').join(' '))
    for (const text of [...heads, ...patterns]) {
      add(index.slotted, slotted(text), entry.entryId)
      add(index.bare, bare(text), entry.entryId)
    }
  }
  const lower = new Map()
  const joined = new Map()
  for (const [head, ids] of index.exact) for (const id of ids) {
    add(lower, fold(head), id)
    add(joined, unhyphenated(head), id)
  }
  // 从严到宽，先对上的为准；变形和去掉占位的写法只在指向一个词条时才算。
  return ({ headword, isProper }) => {
    const found = new Set()
    for (const text of readings(headword)) {
      // 人名 Brown、Green 不是颜色：专名要连大小写都一样。
      const steps = isProper ? [index.exact.get(text), /\s/u.test(text) ? index.slotted.get(slotted(text)) : null]
        : [index.exact.get(text), lower.get(fold(text)), index.slotted.get(slotted(text)), joined.get(unhyphenated(text)),
          ...[index.form.get(fold(text)), index.bare.get(bare(text))].map(ids => ids?.size === 1 ? ids : null)]
      for (const id of steps.find(ids => ids?.size) ?? []) found.add(id)
    }
    return [...found].filter(id => NOT_LINKED.get(headword) !== id).sort()
  }
}

function fromDrafts(directory) {
  const flag = value => value === '1'
  const rows = BOOKS.flatMap(book => {
    const [head, ...lines] = readFileSync(path.join(directory, `${book}.tsv`), 'utf8').replace(/\r/gu, '').trimEnd().split('\n')
    const fields = head.split('\t')
    return lines.map(line => {
      const row = Object.fromEntries(line.split('\t').map((value, at) => [fields[at], value]))
      assert.equal(row.bookId, book)
      return { book, unit: row.unit, seq: Number(row.seq), headword: row.headword, pos: row.pos, glossZh: row.glossZh,
        ...(flag(row.isPhrase) ? { phrase: true } : {}), ...(flag(row.isProper) ? { proper: true } : {}), ...(flag(row.bold) ? { bold: true } : {}),
        page: row.bookPage }
    })
  })
  const books = JSON.parse(readFileSync(path.join(directory, 'books.json'), 'utf8'))
  return {
    schemaVersion: 'pep-junior-lists-v1',
    source: '人教版初中英语课本分单元词表：旧版（2012–2014 年审定）5 册，新版（2024 年起）6 册',
    note: '旧版在前。bold 是课本黑体的重点词。entryIds 是对应的獭獭词条，接不上的为空。只按 entryId 查，不写词条的 textbookLists。scripts/paper-dictionary/pep-junior-lists.mjs 生成和核对。',
    books: BOOKS.map(id => {
      const { title, edition, approvalYear, unitCounts, totalCount } = books.find(book => book.bookId === id)
      return { id, title, edition, approvalYear, units: Object.keys(unitCounts), count: totalCount }
    }),
    words: rows,
  }
}

function verify(table) {
  assert.equal(table.schemaVersion, 'pep-junior-lists-v1')
  assert.deepEqual(table.books.map(book => book.id), BOOKS)
  assert.deepEqual([...new Set(table.words.map(word => word.book))], BOOKS, '旧版在前，按册排')
  for (const book of table.books) {
    const own = table.words.filter(word => word.book === book.id)
    assert.equal(own.length, book.count, `${book.id} 的条数`)
    assert.deepEqual([...new Set(own.map(word => word.unit))], book.units, `${book.id} 的单元顺序`)
    for (const unit of book.units) own.filter(word => word.unit === unit).forEach((word, at) => assert.equal(word.seq, at + 1, `${book.id} ${unit} 第 ${at + 1} 条`))
  }
  for (const word of table.words) assert(word.headword && word.glossZh, `缺词头或释义：${word.book} ${word.unit} ${word.seq}`)
}

const serialize = ({ books, words: rows, ...head }) => `${JSON.stringify(head, null, 1).slice(0, -2)},
 "books": [\n${books.map(book => `  ${JSON.stringify(book)}`).join(',\n')}\n ],
 "words": [\n${rows.map(word => `  ${JSON.stringify(word)}`).join(',\n')}\n ]\n}\n`

if (process.argv[1] === import.meta.filename) {
  const from = process.argv.includes('--from') ? process.argv[process.argv.indexOf('--from') + 1] : null
  const table = from ? fromDrafts(from) : JSON.parse(readFileSync(file, 'utf8'))
  verify(table)
  const entries = readMatchEntries(root)
  const link = entryLinker(entries)
  const check = process.argv.includes('--check')
  const gone = table.words.flatMap(word => (word.entryIds ?? []).filter(id => !entries.has(id)))
  const stale = []
  for (const word of table.words) {
    const entryIds = link({ headword: word.headword, isProper: Boolean(word.proper) })
    if (JSON.stringify(word.entryIds) !== JSON.stringify(entryIds)) stale.push(`${word.book} ${word.headword}`)
    if (!check) word.entryIds = entryIds
  }
  if (check) {
    assert.deepEqual(gone, [], `初中课本词表指向的词条不存在：${gone.join(', ')}；运行 node scripts/paper-dictionary/pep-junior-lists.mjs`)
    if (stale.length) console.log(`提示：词条变了，${stale.length} 条可以重新接：${stale.slice(0, 10).join(', ')}；运行 node scripts/paper-dictionary/pep-junior-lists.mjs`)
  } else writeFileSync(file, serialize(table))
  console.log(`初中课本词表${check ? '指向的词条都在' : '已写入'}：${table.words.length} 条，接上 ${table.words.filter(word => word.entryIds.length).length} 条`)
  if (process.argv.includes('--report')) {
    for (const { id } of table.books) {
      const own = table.words.filter(word => word.book === id)
      const part = (name, list) => `${name} ${list.filter(word => word.entryIds.length).length}/${list.length}`
      console.log(id, part('单词', own.filter(word => !word.phrase && !word.proper)), part('短语', own.filter(word => word.phrase && !word.proper)), part('专名', own.filter(word => word.proper)))
    }
    for (const [name, test] of [['单词', word => !word.phrase && !word.proper], ['短语', word => word.phrase && !word.proper], ['专名', word => word.proper]]) {
      console.log(`\n接不上的${name}：${[...new Set(table.words.filter(word => test(word) && !word.entryIds.length).map(word => word.headword))].join('；')}`)
    }
  }
}
