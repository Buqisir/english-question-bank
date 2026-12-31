// 线上小卡对不对得上：判断、报告，和软发布以后自动查的那一步（BUB-694）。
// 命令行在 check-online.mjs。这里不能放命令行，也不能引用它：导卡和完工单都用这里的 whyMissing，
// 而命令行要等完工单的登录，放在一起就互相等，每次都查不成。
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { findAnchor, locateReadingCards, tellsMisprint } from '../../shared/reading-cards/cards.mjs'

const CLI = path.join(import.meta.dirname, 'check-online.mjs')

/** 一张对不上的卡为什么对不上。 */
export function whyMissing(source, card) {
  const leaves = source.streams.filter(stream => stream.groupId === card.groupId)
    .flatMap(stream => stream.leaves.filter(leaf => leaf.kind === card.leafKind).map(leaf => stream.text.slice(leaf.start, leaf.end)))
  if (!leaves.length) return '这一篇里没有这种位置了'
  const hits = leaves.filter(text => findAnchor(text, card.anchor)).length
  if (!hits) return '词组不在这一篇里了'
  return tellsMisprint(card) ? '词组还在，它那句话改了；说明像在讲原卷印错，要人看还对不对' : '词组还在，它那句话改了，这一篇里不能只认出一处'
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
  if (!cards.length) return { paperId, cards: 0, placed: 0, bySentence: [], byAnchor: [], missing: [] }
  const source = buildSelectionSourceFromConsumption(await read(`/api/paper-canonical/consumption?paperId=${id}`))
  const { placed, missing } = locateReadingCards(source, cards)
  return { paperId, cards: cards.length, placed: placed.length, bySentence: placed.filter(hit => hit.bySentence).map(hit => hit.card.id),
    byAnchor: placed.filter(hit => hit.byAnchor).map(({ card }) => ({ id: card.id, anchor: card.anchor, here: card.here ?? '' })),
    missing: missing.map(card => ({ id: card.id, groupId: card.groupId, anchor: card.anchor, reason: whyMissing(source, card) })) }
}

export function reportOf({ paperId, cards, placed, bySentence, byAnchor, missing }) {
  if (!cards) return `${paperId}：线上没有阅读小卡`
  return [`${missing.length ? '⚠ ' : ''}${paperId}：阅读小卡 ${placed}/${cards} 对得上${missing.length ? '，下面几张页面不显示，要人看' : ''}`,
    ...(bySentence.length ? [`  · 段落改过、靠原句找回 ${bySentence.length} 张：${bySentence.join('、')}`] : []),
    ...(byAnchor.length ? [`  · 那句话改过、靠词组接回 ${byAnchor.length} 张，请看一眼说明还对不对：${byAnchor.map(card => `${card.id}「${card.anchor}」${card.here}`).join('；')}`] : []),
    ...missing.map(card => `  ✗ ${card.id}「${card.anchor}」（${card.groupId.split(':').at(-1)}）：${card.reason}`)].join('\n')
}

// 查不成的攒到命令退出时一起说：发卷后面还有几步输出，夹在中间的一行没人看见。
const unchecked = new Map()
const remindAtExit = (paperId, reason) => {
  if (!unchecked.size) process.once('exit', () => console.error(uncheckedReport(unchecked)))
  unchecked.set(paperId, reason)
}

export function uncheckedReport(papers) {
  const line = '='.repeat(60)
  return ['', line, `⚠⚠ ${papers.size} 份卷已软发布，但阅读小卡没查成，不知道有没有掉卡：`,
    ...[...papers].map(([paperId, reason]) => `  ✗ ${paperId}：${reason}`),
    `补查：node scripts/reading-cards/check-online.mjs ${[...papers.keys()].join(' ')}`, line].join('\n')
}

/** 软发布以后查一遍。只提醒：查不成、有卡掉了，都不影响已经发布的卷。 */
export function checkReadingCardsAfterPublish(paperId, { env = process.env, exec = execFileSync, warn = message => console.error(message),
  failed = remindAtExit } = {}) {
  if (env.EQB_SKIP_READING_CARDS_CHECK === '1') return 'skipped'
  try {
    const report = exec(process.execPath, [CLI, paperId], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5 * 60 * 1000 })
    if (/靠原句找回|靠词组接回/u.test(report)) warn(report.trim())
    return 'ok'
  } catch (error) {
    if (error.status === 1 && error.stdout) { warn(String(error.stdout).trim()); return 'missing' }
    failed(paperId, String(error.stderr || error.message).trim().split('\n')[0])
    return 'failed'
  }
}
