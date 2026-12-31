#!/usr/bin/env node
// 正文错字先上线以后，把落后的 PDF 补上（BUB-766）。一次一份；先补新三款（读者平时下的），再补固定在版本里的旧款。
//   node scripts/import-pipeline/pdf-follow.mjs list
//     哪些卷的 PDF 还是上一版、从什么时候起、哪几款、补到哪一步。
//   node scripts/import-pipeline/pdf-upgrade-pack.mjs <卷号> --revision <修订号> [--accept-more-pages]
//     新三款在服务器上做，做好直接换上，不用重新发布。在用的出包时段里跑。
//   node scripts/import-pipeline/pdf-follow.mjs prepare --paper <卷号> --work <工作目录>
//     在这台机器上重出旧款，内容一个字不改，只准备、不上传。
//   node scripts/import-pipeline/pdf-follow.mjs push --work <工作目录> [--accept-more-pages]
//     上传；然后用 publish-queue.mjs submit 排队发（工作目录那一栏写 -）。
// 哪一款比上一版多了页，就停在上传前，等 Owner 点头；点了头才带 --accept-more-pages。
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { buildNck1SealedReviewProjection } from '../../server/import-review/revisionProjection.mjs'
import { PRODUCT_MANIFEST } from '../../server/paper-import/frozenProducts.mjs'
import { prepareSealedCandidate, pushPreparedCandidate } from './lecture-redo.mjs'
import { finishRepair, sameContent } from './lib-repair-finish.mjs'
import { reviewApi } from './review.mjs'

const BASE = '/api/import-agent-reviews'
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
const RECEIPT = 'merge-receipt.json' // pushPreparedCandidate reads it

export const morePages = ({ before, after }) => Object.keys(after).filter(name => after[name] > before[name])
  .map(name => ({ name, from: before[name], to: after[name] }))
const pagesSaid = rows => rows.map(({ name, from, to }) => `${name} ${from}→${to} 页`).join('，')

// 页面那句「更新版制作中」和一天的报警都看这个状态。说不上去不耽误做 PDF。
// 做 PDF 要忙好几秒，上一次的连接可能已被对方关掉，那一下发不出去。同一句说两遍没有影响，断了就再说一次。
async function tell(paperId, state, reason) {
  const say = () => reviewApi(`${BASE}/pdf-follow/${encodeURIComponent(paperId)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state, reason: reason?.slice(0, 200) }) })
  try {
    await say().catch(error => { if (error instanceof TypeError) return say(); throw error })
  } catch (error) { console.error(`⚠ 状态没记到服务器（${state}）：${error.message}`) }
}

async function make(work, paperId) {
  const { promotion } = await reviewApi(`${BASE}/papers/${encodeURIComponent(paperId)}`)
  const { base, sealed } = await prepareSealedCandidate(work, paperId)
  // 还没上线的新版不能借补 PDF 带上去。
  if (promotion?.state !== 'published' || promotion.revisionId !== base.id) throw new Error(`最新一版 ${base.id} 没有上线，先等它发完`)
  if (!readJson(path.join(sealed, PRODUCT_MANIFEST)).behind) throw new Error('这一版固定的 PDF 没有落后，不用补')
  await tell(paperId, 'making')
  const staging = mkdtempSync(path.join(work, '.making-'))
  try {
    const bundle = path.join(staging, 'bundle')
    cpSync(sealed, bundle, { recursive: true })
    const { manifest, projection, pdfPages, replanned, headings } = finishRepair({ bundle, sealed, base,
      change: { sourceKept: true, pdfs: 'all', reflow: 'all' } })
    sameContent(buildNck1SealedReviewProjection(sealed, base, { requireAnalyses: true }), projection,
      ['materialization', 'questions', 'answers', 'analysis', 'listeningReview'])
    if (readJson(path.join(bundle, PRODUCT_MANIFEST)).behind) throw new Error('重出以后还记着 PDF 落后')
    const held = morePages(pdfPages)
    writeJson(path.join(staging, 'manifest.json'), manifest)
    writeJson(path.join(staging, RECEIPT), { paperId, baseRevisionId: base.id, bundleDigest: manifest.bundleDigest, merged: ['products'], pdfPages, held, replanned, headings })
    renameSync(staging, path.join(work, 'ready'))
    if (held.length) await tell(paperId, 'held', pagesSaid(held))
    return { baseRevisionId: base.id, bundleDigest: manifest.bundleDigest, pdfPages, held }
  } catch (error) {
    await tell(paperId, 'failed', error.message)
    throw error
  } finally { rmSync(staging, { recursive: true, force: true }) }
}

async function prepare(work, paperId) {
  if (existsSync(path.join(work, 'ready'))) throw new Error('这个工作目录已经备好一份，直接 push，或换一个目录')
  mkdirSync(work, { recursive: true })
  const made = await make(work, paperId)
  console.log(JSON.stringify({ status: made.held.length ? 'held' : 'local_finalized', paperId, ...made }))
}

async function push(work, acceptMorePages) {
  const { held } = readJson(path.join(work, 'ready', RECEIPT))
  if (held.length && !acceptMorePages) throw new Error(`比上一版多了页，等 Owner 点头：${pagesSaid(held)}`)
  await pushPreparedCandidate(work)
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const { values } = parseArgs({ args, options: { paper: { type: 'string' }, work: { type: 'string' }, 'accept-more-pages': { type: 'boolean' } } })
  const given = Object.keys(values).sort().join()
  if (command === 'list' && !given) return console.log(JSON.stringify(await reviewApi(`${BASE}/pdf-follow`), null, 2))
  if (command === 'prepare' && given === 'paper,work') return prepare(path.resolve(values.work), values.paper)
  if (command === 'push' && ['work', 'accept-more-pages,work'].includes(given)) return push(path.resolve(values.work), values['accept-more-pages'])
  throw new Error('用法：pdf-follow.mjs list | prepare --paper ID --work DIR | push --work DIR [--accept-more-pages]')
}

if (import.meta.main) main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
