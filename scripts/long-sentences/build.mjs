#!/usr/bin/env node
// 把写好的长难句分析拼成每份卷一个上传文件，或者上传（BUB-723）。
//   node scripts/long-sentences/build.mjs build <out 目录> <done-*.json> …
//   node scripts/long-sentences/build.mjs upload <out 目录里的文件> …      用导题账号，一份接一份写，每份写完读回来对一遍
// done-*.json 的每一行：{ id, papers: [paperId…], t: 填好空的整句, src?: 带「__63__」的那句, a: 分析 }。
// 一句在几份卷里都有，就写进每一份。这些文件含考题原句，只放项目共享文件夹，不进仓库。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { validateLongSentences } from '../../server/long-sentences/store.mjs'
import { TOKENIZER_VERSION } from '../../shared/sentence-analysis/constants.mjs'
import { LONG_SENTENCES_SCHEMA, packAnalysis, sentenceKey, shownText } from '../../shared/sentence-analysis/premade.mjs'

/** [行] → { uploads: Map(paperId → PUT 的内容), problems }。每份都过一遍服务器用的那套校验。 */
export function buildUploads(rows) {
  const papers = new Map()
  const problems = []
  for (const row of rows) {
    const sentence = { id: row.id, text: row.t, ...(/__\d{1,3}__/u.test(row.src ?? '') ? { shown: row.src } : {}), analysis: packAnalysis(row.a) }
    for (const paperId of row.papers) {
      const own = papers.get(paperId) ?? new Map()
      const key = sentenceKey(shownText(sentence))
      // 同一句写了两遍：留先来的，报出来让人看。
      if (own.has(key)) problems.push(`${paperId}：${row.id} 和 ${own.get(key).id} 是同一句，留 ${own.get(key).id}`)
      else own.set(key, sentence)
      papers.set(paperId, own)
    }
  }
  const uploads = new Map()
  for (const [paperId, own] of [...papers].sort(([one], [other]) => one.localeCompare(other))) {
    const body = { schemaVersion: LONG_SENTENCES_SCHEMA, tokenizerVersion: TOKENIZER_VERSION, paperId, sentences: [...own.values()] }
    try { uploads.set(paperId, validateLongSentences(body, paperId)) } catch (error) { problems.push(`${paperId}：${error.message}`) }
  }
  return { uploads, problems }
}

/** 写完读回来，存着的和要写的一样才算成。 */
export async function uploadPaper(body, get) {
  const target = `/api/long-sentences/${encodeURIComponent(body.paperId)}`
  const wrote = await get.put(target, body)
  if (wrote.status !== 200) throw new Error(`${body.paperId}：写入 HTTP ${wrote.status} ${wrote.body?.error ?? ''}`)
  const back = await get(target)
  if (back.status !== 200 || JSON.stringify(back.body) !== JSON.stringify(body)) throw new Error(`${body.paperId}：读回来和写进去的不一样`)
  return body.sentences.length
}

async function main([command, ...args]) {
  if (command === 'build' && args.length > 1) {
    const [out, ...files] = args
    const { uploads, problems } = buildUploads(files.flatMap(file => JSON.parse(readFileSync(file, 'utf8'))))
    mkdirSync(out, { recursive: true })
    for (const [paperId, body] of uploads) {
      const file = path.join(out, `${paperId}.json`)
      writeFileSync(`${file}.tmp`, `${JSON.stringify(body)}\n`)
      renameSync(`${file}.tmp`, file)
    }
    for (const problem of problems) console.error(`✗ ${problem}`)
    console.log(`${uploads.size} 份卷，${[...uploads.values()].reduce((sum, body) => sum + body.sentences.length, 0)} 句，写到 ${out}`)
    if (problems.length) process.exitCode = 1
  } else if (command === 'upload' && args.length) {
    const [{ onlineSession }, { cloudSecret }] = await Promise.all([import('../import-pipeline/lib-done-sheet-read.mjs'), import('../lib/cloudEnv.mjs')])
    const get = await onlineSession({ username: process.env.QUESTION_BANK_IMPORT_OPS_AGENT_USERNAME || 'droid-import', password: cloudSecret('QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD'),
      account: '导题账号', write: true })
    for (const [index, file] of args.entries()) {
      if (index) await new Promise(resolve => setTimeout(resolve, 1500))
      const body = JSON.parse(readFileSync(file, 'utf8'))
      console.log(`✓ ${body.paperId}：${await uploadPaper(body, get)} 句`)
    }
  } else {
    console.error('用法：build.mjs build <out 目录> <done-*.json> … ｜ build.mjs upload <文件> …')
    process.exitCode = 2
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
}
