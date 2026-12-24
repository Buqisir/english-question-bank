#!/usr/bin/env node
// 线上这份卷的阅读小卡还剩几张对得上（BUB-694）。只读，一次一份或点名的几份，不要拿去遍历题库。
//   node scripts/reading-cards/check-online.mjs <paperId> [<paperId> …]
// 返修重发后自动跑一遍（repair.mjs、review.mjs soft-publish）。那句话没变的卡页面自己会跟过去（shared/reading-cards/cards.mjs），
// 这里列出来的是跟不过去的：词组或它那句话改了，卡上的解释可能也不对了，要人看过再改卡、用 build.mjs 重新对位上传。
// 全对得上退出 0，有对不上的退出 1，没查成退出 2。
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { findAnchor, locateReadingCards } from '../../shared/reading-cards/cards.mjs'

/** 一张对不上的卡为什么对不上。 */
export function whyMissing(source, card) {
  const leaves = source.streams.filter(stream => stream.groupId === card.groupId)
    .flatMap(stream => stream.leaves.filter(leaf => leaf.kind === card.leafKind).map(leaf => stream.text.slice(leaf.start, leaf.end)))
  if (!leaves.length) return '这一篇里没有这种位置了'
  const hits = leaves.filter(text => findAnchor(text, card.anchor)).length
  if (!hits) return '词组不在这一篇里了'
  return card.sentenceHash ? '词组还在，它那句话改了，或者有两处' : '段落改过，这张卡没记下它那句话，不能自动跟'
}

/** get(target) → { status, body }。没有卡时不去读整份卷。 */
export async function checkOnlineCards(paperId, get) {
  const read = async target => {
    const { status, body } = await get(target)
    if (status !== 200 || !body) throw new Error(`${target.split('?')[0]}：HTTP ${status}`)
    return body
  }
  const id = encodeURIComponent(paperId)
  const { cards } = await read(`/api/reading-cards?paperId=${id}`)
  if (!cards.length) return { paperId, cards: 0, placed: 0, bySentence: [], missing: [] }
  const source = buildSelectionSourceFromConsumption(await read(`/api/paper-canonical/consumption?paperId=${id}`))
  const { placed, missing } = locateReadingCards(source, cards)
  return { paperId, cards: cards.length, placed: placed.length, bySentence: placed.filter(hit => hit.bySentence).map(hit => hit.card.id),
    missing: missing.map(card => ({ id: card.id, groupId: card.groupId, anchor: card.anchor, reason: whyMissing(source, card) })) }
}

export function reportOf({ paperId, cards, placed, bySentence, missing }) {
  if (!cards) return `${paperId}：线上没有阅读小卡`
  return [`${missing.length ? '⚠ ' : ''}${paperId}：阅读小卡 ${placed}/${cards} 对得上${missing.length ? '，下面几张页面不显示，要人看' : ''}`,
    ...(bySentence.length ? [`  · 段落改过、靠原句找回 ${bySentence.length} 张：${bySentence.join('、')}`] : []),
    ...missing.map(card => `  ✗ ${card.id}「${card.anchor}」（${card.groupId.split(':').at(-1)}）：${card.reason}`)].join('\n')
}

/** 软发布以后查一遍。只提醒：查不成、有卡掉了，都不影响已经发布的卷。 */
export function checkReadingCardsAfterPublish(paperId, { env = process.env, exec = execFileSync, warn = message => console.error(message) } = {}) {
  if (env.EQB_SKIP_READING_CARDS_CHECK === '1') return 'skipped'
  try {
    const report = exec(process.execPath, [fileURLToPath(import.meta.url), paperId], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5 * 60 * 1000 })
    if (report.includes('靠原句找回')) warn(report.trim())
    return 'ok'
  } catch (error) {
    if (error.status === 1 && error.stdout) { warn(String(error.stdout).trim()); return 'missing' }
    warn(`⚠ 没查成阅读小卡（不影响软发布）：${String(error.stderr || error.message).trim().split('\n')[0]}。之后运行 node scripts/reading-cards/check-online.mjs ${paperId}`)
    return 'failed'
  }
}

if (import.meta.main) {
  const papers = process.argv.slice(2)
  try {
    if (!papers.length || papers.some(paper => !/^paper-[a-z0-9._-]+$/u.test(paper))) throw new Error('用法：check-online.mjs <paperId> [<paperId> …]')
    const { onlineSession } = await import('../import-pipeline/lib-done-sheet-read.mjs')
    const get = await onlineSession()
    for (const [index, paper] of papers.entries()) {
      if (index) await new Promise(resolve => setTimeout(resolve, 1500))
      const result = await checkOnlineCards(paper, get)
      console.log(reportOf(result))
      if (result.missing.length) process.exitCode = 1
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
