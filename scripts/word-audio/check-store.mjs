#!/usr/bin/env node
// 核对音频目录和登记（BUB-785）：登记里每条录音的文件都在、大小和 SHA-256 相符；登记里没有的文件列出来，不删。
//   node scripts/word-audio/check-store.mjs --dir data/word-audio
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { audioIdOf, readLedger } from './ledger.mjs'

export function checkStore(dir, rows) {
  const listed = new Map(rows.map(row => [`${audioIdOf(row.sha256)}.mp3`, row]))
  const names = new Set(readdirSync(dir))
  const missing = [], damaged = []
  for (const [name, row] of listed) {
    if (!names.has(name)) { missing.push(name); continue }
    const bytes = readFileSync(path.join(dir, name))
    if (bytes.length !== Number(row.bytes) || createHash('sha256').update(bytes).digest('hex') !== row.sha256) damaged.push(name)
  }
  return { listed: listed.size, missing, damaged, extra: [...names].filter(name => !listed.has(name)).sort() }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[process.argv.indexOf('--dir') + 1]
  if (!process.argv.includes('--dir') || !dir) throw new Error('要写 --dir <音频目录>')
  const { listed, missing, damaged, extra } = checkStore(dir, readLedger())
  for (const [label, names] of Object.entries({ 缺: missing, 坏: damaged, 没登记: extra })) if (names.length) console.log(`${label} ${names.length}：${names.slice(0, 20).join(' ')}`)
  console.log(`登记 ${listed} 个文件，缺 ${missing.length}，坏 ${damaged.length}，没登记 ${extra.length}`)
  if (missing.length || damaged.length) process.exitCode = 1
}
