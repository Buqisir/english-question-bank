#!/usr/bin/env node
// 把写好的小卡表（卷、篇、词组、三句话）对到卷面上，出每卷一份上传文件（BUB-647）。
//   node scripts/reading-cards/build.mjs --cards <cards.json> --consumption <目录> --out <目录>
// <目录>/<paperId>.json 是那份卷的 GET /api/paper-canonical/consumption 回包。小卡表和产出都含考题词句，放仓库外面。
// 有一张对不上就逐张写明原因，退出码 1；不带 --out 只核对不写文件。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { validateReadingCards } from '../../server/reading-cards/store.mjs'
import { passageFingerprint } from '../../shared/content-fingerprint/fingerprint.mjs'
import { checkPaperGlyphs } from '../../shared/paper-qa/paperGlyphs.mjs'
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { findAnchor, locateReadingCards, READING_CARD_LEAF_KINDS, READING_CARDS_SCHEMA, readingCardSentenceHash } from '../../shared/reading-cards/cards.mjs'

// 小卡表里的篇名 → 题组号的尾巴（reading.a / reading-a 两种写法都有）。
const PASSAGES = {
  '阅读 A': /reading[.-]a$/u, '阅读 B': /reading[.-]b$/u, '阅读 C': /reading[.-]c$/u, '阅读 D': /reading[.-]d$/u,
  七选五: /seven-choices$/u, 完形填空: /cloze$/u, 语法填空: /grammar-fill$/u, 读后续写: /continuation$/u,
}

/** 题干整行、没有题干的题（完形）的选项整行，在卷面上是「选这道题」的按钮，里面放不了标记。 */
export function insideQuestionButton(leaf, source) {
  if (leaf.kind === 'question-stem') return true
  if (leaf.kind !== 'option') return false
  const questionId = leaf.id.slice(0, leaf.id.lastIndexOf(':'))
  return !source.streams.some(stream => stream.leaves.some(other => other.kind === 'question-stem' && other.id === questionId))
}

/** 标题用卷面的宋体粗体，里面没有的字会画成别的字体。没问题是 null。 */
export function titleGlyphProblem(title) {
  const chars = checkPaperGlyphs(title ?? '').map(({ index, length }) => title.slice(index, index + length))
  return chars.length ? `标题里的「${chars.join('')}」卷面字体没有，换个写法` : null
}

/** 小卡表里一份卷的卡 → { body, problems, notes }。body 是 PUT 的内容。 */
export function buildPaperCards({ paperId, rows, source, conceptIds = {} }) {
  const problems = []
  const notes = []
  const concepts = {}
  const cards = rows.flatMap(row => {
    // 导题写的行直接带题组号，手工写的表用篇名。
    const pattern = PASSAGES[row.passage]
    const leaves = source.streams.filter(stream => stream.groupId && (row.groupId ? stream.groupId === row.groupId : pattern?.test(stream.groupId)))
      .flatMap(stream => stream.leaves.filter(leaf => READING_CARD_LEAF_KINDS.includes(leaf.kind))
        .map(leaf => ({ groupId: stream.groupId, kind: leaf.kind, id: leaf.id, text: stream.text.slice(leaf.start, leaf.end) })))
    if (!leaves.length) { problems.push({ id: row.id, reason: `卷里没有${row.passage ?? row.groupId}` }); return [] }
    // 先找正文，正文没有再找选项和题干。
    const order = leaf => (['paragraph', 'table-cell'].includes(leaf.kind) ? 0 : leaf.kind === 'question-stem' ? 2 : 1)
    const hits = leaves.filter(leaf => findAnchor(leaf.text, row.anchor)).sort((a, b) => order(a) - order(b))
    if (!hits.length) { problems.push({ id: row.id, reason: `${row.passage ?? row.groupId}里找不到这个词组` }); return [] }
    const [leaf] = hits
    if (insideQuestionButton(leaf, source)) { problems.push({ id: row.id, reason: '词组在题干或完形选项里，那一行整行是按钮，标记放不进去（读屏走不到）' }); return [] }
    const missing = titleGlyphProblem(row.title)
    if (missing) { problems.push({ id: row.id, reason: missing }); return [] }
    let times = 0
    while (findAnchor(leaf.text, row.anchor, times)) times += 1
    if (hits.length > 1 || times > 1) notes.push({ id: row.id, note: `词组出现在 ${hits.length} 处，第一处所在段里 ${times} 次，标第一次` })
    const conceptId = conceptIds[row.id] ?? row.id
    concepts[conceptId] = { category: row.category, title: row.title, concept: row.concept, sources: row.sources ?? [] }
    return [{ id: row.id, conceptId, groupId: leaf.groupId, leafKind: leaf.kind, textHash: passageFingerprint(leaf.text),
      sentenceHash: readingCardSentenceHash(leaf.text, ...findAnchor(leaf.text, row.anchor)),
      anchor: row.anchor, nth: 0, here: row.here, questionNo: row.question ?? null, questionLine: row.questionLine ?? '',
      testsThis: row.flag === '考的就是它' }]
  })
  const body = { schemaVersion: READING_CARDS_SCHEMA, paperId, cards, concepts }
  validateReadingCards(body, paperId)
  for (const card of locateReadingCards(source, cards, { reattach: false }).missing) problems.push({ id: card.id, reason: '算好以后在卷面上又对不回去' })
  return { body, problems, notes }
}

/** 标题、类别和「这是什么」完全相同的几张卡共用一条。 */
export function sharedConceptIds(rows) {
  const first = new Map()
  return Object.fromEntries(rows.map(row => {
    const key = JSON.stringify([row.category, row.title, row.concept])
    if (!first.has(key)) first.set(key, row.id)
    return [row.id, first.get(key)]
  }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { cards: { type: 'string' }, consumption: { type: 'string' }, out: { type: 'string' } } })
  if (!values.cards || !values.consumption) throw new Error('要给 --cards 和 --consumption')
  const table = JSON.parse(readFileSync(values.cards, 'utf8'))
  const rows = Array.isArray(table) ? table : table.cards
  const conceptIds = sharedConceptIds(rows)
  let failed = 0
  for (const paper of [...new Set(rows.map(row => row.paper))]) {
    const own = rows.filter(row => row.paper === paper)
    const paperId = paper.startsWith('paper-') ? paper : `paper-gaokao-${paper}`
    const file = path.join(values.consumption, `${paperId}.json`)
    if (!existsSync(file)) { failed += own.length; console.log(`${paperId}: 没有卷面文件，${own.length} 张没对`); continue }
    const source = buildSelectionSourceFromConsumption(JSON.parse(readFileSync(file, 'utf8')))
    const { body, problems, notes } = buildPaperCards({ paperId, rows: own, source, conceptIds })
    failed += problems.length
    console.log(`${paperId}: ${body.cards.length - problems.filter(p => p.reason.startsWith('算好')).length}/${own.length} 对上`)
    for (const { id, reason } of problems) console.log(`  ✗ ${id} ${reason}`)
    for (const { id, note } of notes) console.log(`  · ${id} ${note}`)
    if (values.out) {
      mkdirSync(values.out, { recursive: true })
      writeFileSync(path.join(values.out, `${paperId}.json`), `${JSON.stringify(body, null, 1)}\n`)
    }
  }
  process.exit(failed ? 1 : 0)
}
