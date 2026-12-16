#!/usr/bin/env node
// BUB-520: 部署时 release 的 data/ 整个换成指向 /opt/eqb/shared/data 的链接（deploy/eqb-deploy-controller.mjs
// sealRelease），shared/data 是 2026-08-19 bootstrap 时迁过去的，之后不同步。所以仓库里提交在 data/ 下的文件
// （data/vocabulary、data/sql）到不了生产：服务端读到的一直是 8 月的旧副本（12-16 生产只读比对：高考词表
// 3000 词里 69/85 个词条是旧的）。服务端运行时要读的仓库数据放 server/ 下（如 server/vocabulary-data/、
// server/paper-dictionary/otter-data/），跟着 release 走、回滚也一致。这个检查拦住服务端代码再去读 data/ 下的仓库文件。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// data/ 下提交进仓库的子目录（.gitignore 里的 !data/<dir>/** 例外）。新加例外时这里跟着加。
const REPO_DATA_DIRS = ['vocabulary', 'sql']
const gitignore = readFileSync(path.join(root, '.gitignore'), 'utf8')
const unignored = [...gitignore.matchAll(/^!data\/([^/*\s]+)\/\*\*$/gmu)].map((match) => match[1]).sort()
assert.deepEqual(unignored, [...REPO_DATA_DIRS].sort(),
  `.gitignore 里提交进仓库的 data/ 子目录变了（${unignored.join(', ')}）：生产 data/ 是共享目录、不随部署更新，服务端要读的放 server/ 下，再更新 REPO_DATA_DIRS`)

const patterns = REPO_DATA_DIRS.flatMap((dir) => [
  new RegExp(`data/${dir}(?=/|['"\`]|$)`, 'u'),
  new RegExp(`['"\`]data['"\`]\\s*,\\s*['"\`]${dir}['"\`]`, 'u'),
])

const SOURCE = /\.(mjs|cjs|js|ts|mts)$/u
const TEST = /(\.test\.|\.spec\.|\/__tests__\/|\/test\/|\/tests\/)/u
function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* sources(full)
    else if (SOURCE.test(entry.name) && !TEST.test(full)) yield full
  }
}

const offenders = []
let scanned = 0
for (const top of ['server', 'shared']) {
  const dir = path.join(root, top)
  if (!existsSync(dir)) continue
  for (const file of sources(dir)) {
    scanned += 1
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, index) => {
      const code = line.trim()
      if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return
      if (patterns.some((pattern) => pattern.test(line))) {
        offenders.push(`${path.relative(root, file)}:${index + 1}: ${code.slice(0, 160)}`)
      }
    })
  }
}
assert.ok(scanned > 100, `只扫到 ${scanned} 个服务端源文件，目录结构变了？`)
assert.deepEqual(offenders, [], [
  '服务端代码在读 data/ 下的仓库文件。生产 release 的 data/ 是共享目录的链接，部署不更新它，读到的是旧副本。',
  '把文件挪到 server/ 下（例如 server/vocabulary-data/），脚本路径一起改。',
  ...offenders,
].join('\n'))

// 挪进 server/vocabulary-data/ 的六个文件：服务端运行时读它们，不能再回到 data/vocabulary/。
const MOVED = [
  'gaokao-frequency-source-content-v1.json',
  'gaokao-frequency-learning-reviewed-v1.json',
  'gaokao-frequency-headword-overrides-v1.json',
  'gaokao-frequency-full-american-audio-manifest-v1.json',
  'gaokao-frequency-full-british-audio-manifest-v1.json',
  'wanwei-american-phonetics-v1.json',
]
for (const name of MOVED) {
  assert.ok(existsSync(path.join(root, 'server/vocabulary-data', name)), `server/vocabulary-data/${name} 缺了`)
  assert.ok(!existsSync(path.join(root, 'data/vocabulary', name)), `data/vocabulary/${name} 又出现了：生产读不到这份，留一份在 server/vocabulary-data/`)
}

console.log(`release data paths: ${scanned} server/shared sources clean; ${MOVED.length} runtime vocabulary files under server/vocabulary-data/`)
