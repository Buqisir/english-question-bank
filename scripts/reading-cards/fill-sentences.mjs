#!/usr/bin/env node
// 给线上旧小卡补记「词组所在那句话」的指纹（BUB-694）。补了以后，返修只改别的句子时卡不会掉。
//   node scripts/reading-cards/fill-sentences.mjs plan  --dir <目录> [--paper <paperId>]…   只读：列出线上每份有卡的卷、几张、要补几张
//   node scripts/reading-cards/fill-sentences.mjs write --dir <目录>                          按 plan 的结果写；每份先核对线上没被别人改过，写完逐张读回
//   node scripts/reading-cards/fill-sentences.mjs restore --dir <目录> --paper <paperId>…     把那几份写回 plan 时的原样
// 只加 sentenceHash，别的字段一个不动，共用条目不碰。词组现在对不上位置的卡不补，列出来由人看。
// <目录> 里 before/ 是原样留底，after/ 是要写的内容；都含考题词句，放仓库外面。一份一份来，中间隔 3 秒。
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { locateReadingCards, sentenceHashAt } from '../../shared/reading-cards/cards.mjs'

/** 存着的一卷 → { document, added, missing }：document 只多了 sentenceHash。 */
export function addSentences(stored, source) {
  const { placed, missing } = locateReadingCards(source, stored.cards, { reattach: false })
  const hashes = new Map(placed.filter(hit => !hit.card.sentenceHash).map(hit => [hit.card.id, sentenceHashAt(source, hit)]).filter(([, hash]) => hash))
  const cards = stored.cards.map(card => (hashes.has(card.id) ? { ...card, sentenceHash: hashes.get(card.id) } : card))
  return { document: { ...stored, cards }, added: hashes.size, missing: missing.map(card => card.id) }
}

const ok = ({ status, body }, what) => {
  if (status !== 200 || !body) throw new Error(`${what}：HTTP ${status} ${body?.error ?? ''}`.trim())
  return body
}
const target = paperId => `/api/reading-cards/${encodeURIComponent(paperId)}`
const fileOf = (dir, when, paperId) => path.join(dir, when, `${paperId}.json`)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const papersIn = (dir, when) => (existsSync(path.join(dir, when)) ? readdirSync(path.join(dir, when)).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).sort() : [])

export async function plan({ dir, papers = [], get, wait, log }) {
  if (papersIn(dir, 'before').length) throw new Error(`${dir} 里已经有一次留底，换一个空目录，免得盖掉`)
  const all = ok(await get('/api/reading-cards/papers'), '读有卡的卷').papers
  const chosen = papers.length ? all.filter(({ paperId }) => papers.includes(paperId)) : all
  const totals = { papers: chosen.length, cards: 0, toAdd: 0, missing: 0 }
  for (const when of ['before', 'after']) mkdirSync(path.join(dir, when), { recursive: true })
  for (const { paperId, cards, withoutSentence } of chosen) {
    totals.cards += cards
    if (!withoutSentence) { log(`${paperId}：${cards} 张，都记过了`); continue }
    const stored = ok(await get(target(paperId)), paperId)
    const consumption = ok(await get(`/api/paper-canonical/consumption?paperId=${encodeURIComponent(paperId)}`), `${paperId} 卷面`)
    const { document, added, missing } = addSentences(stored, buildSelectionSourceFromConsumption(consumption))
    totals.toAdd += added
    totals.missing += missing.length
    log(`${paperId}：${cards} 张，要补 ${added} 张${missing.length ? `，⚠ 对不上位置、不补：${missing.join('、')}` : ''}`)
    if (added) {
      writeFileSync(fileOf(dir, 'before', paperId), `${JSON.stringify(stored, null, 1)}\n`)
      writeFileSync(fileOf(dir, 'after', paperId), `${JSON.stringify(document, null, 1)}\n`)
    }
    await wait()
  }
  return totals
}

// 从 from 换成 to：线上不是 from 就不写（已经是 to 的跳过，所以中断后能接着跑）。共用条目不传。
async function replace(paperId, from, to, { get, log }) {
  const online = ok(await get(target(paperId)), paperId)
  if (isDeepStrictEqual(online.cards, to.cards)) { log(`${paperId}：已经写好`); return }
  if (!isDeepStrictEqual(online.cards, from.cards)) throw new Error(`${paperId} 线上的卡和留底不一样，有人改过。没有写，停在这里`)
  const { concepts: _concepts, ...body } = to
  ok(await get.put(target(paperId), body), `写 ${paperId}`)
  const back = ok(await get(target(paperId)), `读回 ${paperId}`)
  if (!isDeepStrictEqual(back.cards, to.cards) || !isDeepStrictEqual(back.concepts, online.concepts)) throw new Error(`${paperId} 读回来和写的不一样，停在这里`)
  log(`${paperId}：${back.cards.length} 张，逐张读回一致`)
}

export async function write({ dir, get, wait, log }) {
  const papers = papersIn(dir, 'after')
  if (!papers.length) throw new Error(`${dir} 里没有要写的，先跑 plan`)
  for (const paperId of papers) {
    await replace(paperId, readJson(fileOf(dir, 'before', paperId)), readJson(fileOf(dir, 'after', paperId)), { get, log })
    await wait()
  }
  return { papers: papers.length }
}

export async function restore({ dir, papers, get, wait, log }) {
  if (!papers.length) throw new Error('restore 要点名 --paper')
  for (const paperId of papers) {
    await replace(paperId, readJson(fileOf(dir, 'after', paperId)), readJson(fileOf(dir, 'before', paperId)), { get, log })
    await wait()
  }
  return { papers: papers.length }
}

if (import.meta.main) {
  const { values, positionals: [mode] } = parseArgs({ allowPositionals: true, options: { dir: { type: 'string' }, paper: { type: 'string', multiple: true, default: [] } } })
  const run = { plan, write, restore }[mode]
  if (!run || !values.dir) throw new Error('用法：fill-sentences.mjs plan|write|restore --dir <目录> [--paper <paperId>]…')
  const { onlineSession } = await import('../import-pipeline/lib-done-sheet-read.mjs')
  const result = await run({ dir: path.resolve(values.dir), papers: values.paper, get: await onlineSession({ write: mode !== 'plan' }),
    wait: () => new Promise(resolve => setTimeout(resolve, 3000)), log: line => console.log(line) })
  console.log(JSON.stringify(result))
}
