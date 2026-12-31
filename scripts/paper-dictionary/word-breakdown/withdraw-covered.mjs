// 词有了正式词条（或成了某词条的写法、变形），拆词表和侧表里的行就用不上了：一起撤，两张表的 version 跟内容哈希走
// （同 build-word-breakdowns.mjs 和 stray-gloss/daily.mjs 的 stamp）。不是判错，不记 withdrawn。
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const contentHash = words => createHash('sha256').update(JSON.stringify(words)).digest('hex').slice(0, 12)

export function withdrawCovered(dataDir, words) {
  const covered = new Set(words)
  const breakdownFile = path.join(dataDir, 'word-breakdowns.json')
  const strayFile = path.join(dataDir, 'stray-glosses.json')
  const breakdowns = JSON.parse(readFileSync(breakdownFile, 'utf8'))
  const strays = JSON.parse(readFileSync(strayFile, 'utf8'))
  const rows = Object.keys(breakdowns.words).filter(word => covered.has(word))
  for (const word of rows) delete breakdowns.words[word]
  if (rows.length) {
    breakdowns.version = `${breakdowns.version.replace(/-[0-9a-f]{12}$/u, '')}-${contentHash(breakdowns.words)}`
    writeFileSync(breakdownFile, `${JSON.stringify(breakdowns)}\n`)
  }
  const lemmas = Object.entries(strays.words).filter(([lemma, row]) => [lemma, ...row.forms ?? []].some(form => covered.has(form))).map(([lemma]) => lemma)
  for (const lemma of lemmas) delete strays.words[lemma]
  if (lemmas.length) writeFileSync(strayFile, `${JSON.stringify({ ...strays, version: `stray-1-${contentHash(strays.words)}` }, null, 1)}\n`)
  return { breakdowns: rows, strays: lemmas }
}
