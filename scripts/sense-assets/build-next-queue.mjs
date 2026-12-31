#!/usr/bin/env node
// 词图排队（BUB-519，第二版 BUB-545）：从真题考过的义项里排出下一批要画的图。
//
// 第二版（规划线程 12-19 PT 方案 4.1–4.4，Owner 12-19「直接开做」）：
// - 顺序按背词顺序：第一档 = 高中词书（gaokao-core）卡上的义项，按书里的顺序（bookRank）；第二档其余按分。
//   书上的卡就算真题次数是 0 也排（圈二要每张卡补到三张图，先得有主图）。
// - 短语逐条判档（phrase-drawability-v1.json，只看整体意思不看成分词）；能直接画出来的动作短语（action）分 ×1.5 提前。
// - 没判过的单词按具体度粗估档（word-concreteness-estimate-v1.json，estGrade），只用来排先后，grade 仍是 unrated、不写进 drawability；
//   真正判档由画图线程每批出批时逐条做（规划线程 12-19 验收）。
// - 已升正式词条的派生词、合成词、意思跑偏的词（indexTier）义项还没按真题判过次数，按 scope 的真题卷数进队
//   （countSource=word-papers）；透明派生词借词根图的（derived-borrow-v1.json）已在资产表里有图，不进队，
//   不借的（带理由）照常排。
// - rotationQueue：高中词书每张卡补到三张图（圈二）还差几张，按书里顺序。
// 构建期脚本，读义项资产表和预制判断，写 data/vocabulary/word-books/image-prompts/next-queue-v1.json。
//
//   node scripts/sense-assets/build-next-queue.mjs           生成
//   node scripts/sense-assets/build-next-queue.mjs --check   核对已提交的文件
//
// 第三档（圈三画完后加，BUB-544）：只在模拟卷考过、没折叠的义项，按分排在最后；各批 held 里等合并、等词典核对的不排（heldMockOnly 记数）；三档都不排近义合并里要撤的一边（sense-merges-pending-v1.json，mergeWithdrawn 记数）。
// 范围：真题次数 > 0 或第三档、没被撤下的义项，去掉资产表里已有可显示图的、第 002 批里已排（画、库存图、不配图）的。
// 能不能画：sense-drawability-v1.json（模型逐条判，A 具体 / B 场景 / C 抽象配图注 / N 不配图）；没判的记 unrated，
//   排到前面时再判。N 不进队，出清单给 Owner 抽看。
// 排序：先比档（见下面 tier），再比分。分 = （真题次数 + 模拟次数 × 0.05）× 等级系数（A 1、B 0.8、C 0.45、unrated 0.6）× 学段系数 × 指令词系数，
//   同分按 senseId。学段（规划线程 12-16 验收）：课标 3000 词里必修、选必的词 1，初中词 0.4（3000 词里 initial，
//   或不在 3000 里但在义务教育词表），其余课标以外 0.5；短语取挂它的词条（relatedPhrases）里最高的那个，没人挂按课标以外。
//   指令词：instruction-words-v1.json 里的义项（speaker、text、the author…）真题次数多半来自题干，乘 0.2。
// 概念层：sense-concepts-v1.json 里同一组的义项共用一张图。组里有能借的可显示图（direct-sense，或组里写了 borrowable）的，
//   队里的成员记 reuse（不画，direct-sense 的等规划逐张批进 borrowable 再借）；组里有人有图但不能借（sentence-scene）的，各画各的；
//   整组都没图的，只让分最高的那个进画图队，其余记 sharesWith（画的时候要画成 direct-sense，才借得出去）。
// 已有但不显示的旧图（Koboyo 复查不过、后补批次停用）照写在 hiddenImage，画之前先看能不能换个库存图。

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { ROOT, readJson, loadOtterEntries, loadGaokao, buildHeadwordIndex, matchOtterEntry } from '../word-books/sources.mjs'

const problems0 = []

const P = 'data/vocabulary/word-books/image-prompts'
const OUT_REL = `${P}/next-queue-v1.json`
const CHECK = process.argv.includes('--check')
const WEIGHT = { A: 1, B: 0.8, C: 0.45, unrated: 0.6 }
const STAGE = { senior: 1, junior: 0.4, offSyllabus: 0.5 }

const otter = loadOtterEntries()
const moves = readJson('server/paper-dictionary/otter-data/sense-moves.json').moves
// 批次和判档表按画的时候的义项编号记；义项撤下、改挂以后跟到新家（paint 的「画作」→ painting），没有去处的（null）不算。
const liveSense = (senseId) => {
  let id = senseId
  for (let i = 0; i < 6 && id && Object.prototype.hasOwnProperty.call(moves, id); i += 1) id = moves[id]
  return id
}
const redirects = readJson('server/paper-dictionary/otter-data/entry-redirects.json').redirects
const assets = new Map(readJson('server/paper-dictionary/otter-data/sense-assets-v2.json').rows.map((row) => [row.senseId, row]))
const batch2 = new Map(readJson(`${P}/batch-002.json`).items.map((item) => [item.otterSenseId, item]))
// 所有批次（batch-00N.json）里还在画、还没有自己能显示的图的义项（规划线程 12-16 PT：001 和 003 撞了 26 个义项，
// 出批次时没排除已排进别的批次的义项）：不进排队；同一义项不能同时在两个批次里画；--check 时有重叠直接报错。
const inFlight = new Map()
for (let n = 1; existsSync(new URL(`${P}/batch-${String(n).padStart(3, '0')}.json`, ROOT)); n += 1) {
  for (const item of readJson(`${P}/batch-${String(n).padStart(3, '0')}.json`).items) {
    if (!['draw', 'library-pick'].includes(item.drawStatus ?? 'draw')) continue
    const senseId = liveSense(item.otterSenseId)
    const image = assets.get(senseId)?.image
    if (!senseId || (image?.display && !image.conceptFrom)) continue
    inFlight.set(senseId, [...(inFlight.get(senseId) ?? []), n])
  }
}
const grades = new Map(readJson(`${P}/sense-drawability-v1.json`).rows.map((row) => [liveSense(row.senseId), row.grade]).filter(([senseId]) => senseId))
const phraseRows = readJson(`${P}/phrase-drawability-v1.json`).rows
const actionPhrases = new Set(phraseRows.filter((row) => row.action).map((row) => row.senseId))
for (const row of phraseRows) {
  if (grades.has(row.senseId)) problems0.push({ kind: 'phrase-judged-twice', senseId: row.senseId })
  grades.set(row.senseId, row.grade)
}
// 撤图（批次 withdrawn[]，指导线程 12-21 PT）：scope 缺省 'sense' = 整个义项判 N，不进画图队、不补轮换图（之前撤掉的又被排回队首，比如 figure 数字义排第 2）；
// 'vocab-only' 在这里同 'sense'（过生词照旧用原图，见 build-vocabulary-visuals）；'image' = 只撤那一张坏图，义项照常排。
// --check 时：整个撤了的义项还在别的批次里有条目，报错。
const withdrawnScope = new Map()
const batchSenses = new Map()
for (let n = 1; existsSync(new URL(`${P}/batch-${String(n).padStart(3, '0')}.json`, ROOT)); n += 1) {
  const batch = readJson(`${P}/batch-${String(n).padStart(3, '0')}.json`)
  for (const w of batch.withdrawn ?? []) {
    const scope = w.scope ?? 'sense'
    if (scope !== 'image') withdrawnScope.set(w.otterSenseId, 'sense')
  }
  for (const item of batch.items) batchSenses.set(item.otterSenseId, [...(batchSenses.get(item.otterSenseId) ?? []), n])
}
for (const [senseId, scope] of withdrawnScope) {
  if (scope !== 'sense') continue
  grades.set(senseId, 'N')
  if (batchSenses.has(senseId)) problems0.push({ kind: 'withdrawn-sense-still-in-batch', senseId, batches: batchSenses.get(senseId) })
}
const ACTION_BOOST = 1.5
const concreteness = readJson(`${P}/word-concreteness-estimate-v1.json`).words
const derivedBorrow = new Map(readJson(`${P}/derived-borrow-v1.json`).rows.map((row) => [row.senseId, row]))
// 已升正式词条的派生/合成/跑偏词：词条义项次数还没判，按 338 卷正文里出现的卷数（真题卷数、总卷数）进队。
const wordPapers = new Map(readJson(`${P}/derived-word-papers-v1.json`).words.map((w) => [w.word, w]))
// 背词顺序：高中词书卡上的义项按书里的顺序（词的顺序，再按词里卡的顺序）。
const bookRank = new Map()
const cardSense = new Map(readJson('data/vocabulary/word-books/cards-v1.json').cards.map((card) => [card.key, card.senseId]))
for (const item of readJson('data/vocabulary/word-books/books/gaokao-core-v1.json').items) {
  for (const key of item.cards) if (!bookRank.has(cardSense.get(key))) bookRank.set(cardSense.get(key), bookRank.size + 1)
}
const concepts = readJson(`${P}/sense-concepts-v1.json`).groups
const instruction = readJson(`${P}/instruction-words-v1.json`)
const instructionSenses = new Set(instruction.senses)

// 学段：先按 3000 词源表的 curriculumTag（initial 初中、required 必修、elective 选必），再看义务教育词表。
const curriculumOf = new Map()
const headwordIndex = buildHeadwordIndex(otter)
for (const word of loadGaokao()) {
  const entry = matchOtterEntry(word, headwordIndex)
  if (!entry) continue
  const stage = word.curriculumTag === 'initial' ? 'junior' : 'senior'
  if (curriculumOf.get(entry.entryId) !== 'senior') curriculumOf.set(entry.entryId, stage)
}
const wordStage = (entry) => curriculumOf.get(entry.entryId) ?? (entry.yiwuLists?.length ? 'junior' : 'offSyllabus')
const parentsOf = new Map()
// 短语和短语也互相指（come up / come up with，BUB-552），那只是给读者的链接，不算上级；上级只认单词。
for (const entry of otter.values()) {
  if (entry.kind === 'phrase') continue
  for (const id of entry.relatedPhrases || []) parentsOf.set(id, [...(parentsOf.get(id) || []), entry])
}
function stageOf(entry) {
  if ((entry.kind || 'word') !== 'phrase') return wordStage(entry)
  const stages = (parentsOf.get(entry.entryId) || []).map(wordStage)
  return ['senior', 'offSyllabus', 'junior'].find((stage) => stages.includes(stage)) ?? 'offSyllabus'
}

const problems = problems0
const senseById = new Map()
for (const entry of otter.values()) for (const sense of entry.senses) senseById.set(sense.senseId, { entry, sense })
for (const id of grades.keys()) if (!senseById.has(id)) problems.push({ kind: 'graded-sense-missing', senseId: id })
for (const id of instructionSenses) if (!senseById.has(id)) problems.push({ kind: 'instruction-sense-missing', senseId: id })

const hasImage = (senseId) => Boolean(assets.get(senseId)?.image?.display) || ['draw', 'library-pick'].includes(batch2.get(senseId)?.drawStatus)
const canBorrowFrom = (group, sourceId, memberId) => {
  const image = assets.get(sourceId)?.image
  if (!image?.display || image.conceptFrom) return false
  if ((group.notBorrowable ?? []).some((b) => b.image === sourceId && b.members.includes(memberId))) return false
  return image.mode === 'direct-sense' || (group.borrowable ?? []).some((b) => b.image === sourceId && b.members.includes(memberId))
}
const conceptOf = new Map()
for (const group of concepts) {
  for (const id of group.members) {
    if (!senseById.has(id)) problems.push({ kind: 'concept-sense-missing', conceptId: group.conceptId, senseId: id })
    if (conceptOf.has(id)) problems.push({ kind: 'concept-overlap', senseId: id })
    conceptOf.set(id, group)
  }
  // 硬性条件：同组同词性（一张图配各自的图注，词性不同讲不通）。
  const posSet = new Set(group.members.map((id) => senseById.get(id)?.sense.pos))
  if (posSet.size > 1) problems.push({ kind: 'concept-mixed-pos', conceptId: group.conceptId, pos: [...posSet] })
  if (group.members.length < 2) problems.push({ kind: 'concept-single-member', conceptId: group.conceptId })
}

// 各批 held：同义共用别的图的（登记后已有图）、等词典合并或核对释义的，都不重新排进第三档。
const heldSenses = new Set()
for (let n = 1; existsSync(new URL(`${P}/batch-${String(n).padStart(3, '0')}.json`, ROOT)); n += 1) {
  for (const row of readJson(`${P}/batch-${String(n).padStart(3, '0')}.json`).held ?? []) heldSenses.add(row.senseId)
}
let heldMockOnly = 0
// 等上线的近义合并（词典线程的清单）：撤的一边不进画图队。第 048 批就是没认这份清单，把 4 个要撤的义项排进来画了。
const merges = readJson(`${P}/sense-merges-pending-v1.json`).rows.filter((row) => senseById.has(row.withdraw))
const mergeWithdraw = new Set(merges.map((row) => row.withdraw))
const mergeKeep = new Set(merges.map((row) => row.keep))
let mergeWithdrawn = 0

const items = []
for (const { entry, sense } of senseById.values()) {
  if (Object.prototype.hasOwnProperty.call(redirects, entry.entryId) || Object.prototype.hasOwnProperty.call(moves, sense.senseId)) continue
  let gaokao = sense.counts?.gaokao || 0
  let mock = sense.counts?.mock || 0
  let countSource = null
  // 升正式词条的派生/合成/跑偏词：第一个义项按卷数进队（义项次数判过以后自然改用义项自己的次数）。
  const papers = entry.indexTier && !gaokao && entry.senses[0].senseId === sense.senseId ? wordPapers.get(entry.headword) : null
  if (papers?.realPapers > 0) { gaokao = papers.realPapers; mock = papers.papers - papers.realPapers; countSource = 'word-papers' }
  const rank = bookRank.get(sense.senseId) ?? null
  const mockOnly = !gaokao && !rank
  if (mockOnly && (!mock || sense.folded || entry.folded)) continue
  const asset = assets.get(sense.senseId)
  if (asset?.image?.display || asset?.noImage || batch2.has(sense.senseId) || inFlight.has(sense.senseId)) continue
  if (mergeWithdraw.has(sense.senseId)) { mergeWithdrawn += 1; continue }
  if (mockOnly && heldSenses.has(sense.senseId)) { heldMockOnly += 1; continue }
  const judged = grades.get(sense.senseId)
  const estimate = !judged && (entry.kind || 'word') === 'word' ? concreteness[entry.headword.toLowerCase()] : null
  const grade = judged ?? 'unrated'
  const orderGrade = judged ?? estimate ?? 'unrated'
  const stage = stageOf(entry)
  const instructionFactor = instructionSenses.has(sense.senseId) ? instruction.factor : 1
  const action = actionPhrases.has(sense.senseId)
  const borrow = derivedBorrow.get(sense.senseId)
  items.push({
    senseId: sense.senseId,
    headword: entry.headword,
    kind: entry.kind || 'word',
    pos: sense.pos || null,
    gloss: sense.glossZh,
    counts: { gaokao, mock },
    grade,
    ...(estimate ? { estGrade: estimate } : {}),
    ...(action ? { action: true } : {}),
    stage,
    ...(rank ? { bookRank: rank } : {}),
    ...(countSource ? { countSource, indexTier: entry.indexTier } : {}),
    ...(borrow ? { derivedNoBorrow: `${borrow.code} ${borrow.reason}` } : {}),
    ...(instructionFactor !== 1 ? { instruction: true } : {}),
    score: orderGrade === 'N' ? 0 : Math.round((gaokao + mock * 0.05) * WEIGHT[orderGrade] * STAGE[stage] * instructionFactor * (action ? ACTION_BOOST : 1) * 100) / 100,
    caption: asset?.caption ? { english: asset.caption.english, source: asset.caption.source } : null,
    hiddenImage: asset?.image ? `${asset.image.set}/${asset.image.file} (${asset.image.displayReason})` : null,
  })
}
// 分三档：第一档 = 高中词书卡上的义项，按书里的顺序（第二版，规划线程 12-19 方案 4.1「背词顺序」）；第二档 = 其余真题考过的，按分；第三档 = 只在模拟卷考过的，按分。
for (const item of items) item.tier = item.bookRank ? 1 : item.counts.gaokao ? 2 : 3
items.sort((a, b) => a.tier - b.tier || (a.bookRank ?? 0) - (b.bookRank ?? 0) || b.score - a.score || b.counts.gaokao - a.counts.gaokao || a.senseId.localeCompare(b.senseId))

// 概念层：同组只画一次。
const queued = []
const noImage = []
let reused = 0
let shared = 0
const drawnConcept = new Map()
for (const item of items) {
  if (item.grade === 'N') { noImage.push(item); continue }
  const group = conceptOf.get(item.senseId)
  if (group) {
    item.concept = group.conceptId
    // 能借的图（规划线程 12-16 PT）：direct-sense 的图，或组里逐张写了 borrowable 的；sentence-scene 的默认不借。
    const owner = group.members.find((id) => id !== item.senseId && canBorrowFrom(group, id, item.senseId))
    if (owner) { item.reuse = owner; reused += 1; queued.push(item); continue }
    // 组里已经有人有自己的（不能借的）图，就各画各的；整组都还没图时才只画分最高的那个。
    if (group.members.some((id) => id !== item.senseId && hasImage(id))) { queued.push(item); continue }
    if (drawnConcept.has(group.conceptId)) { item.sharesWith = drawnConcept.get(group.conceptId); shared += 1; queued.push(item); continue }
    drawnConcept.set(group.conceptId, item.senseId)
  }
  queued.push(item)
}
let rank = 0
for (const item of queued) if (!item.reuse && !item.sharesWith) item.drawRank = ++rank
for (const [senseId, batches] of inFlight) if (batches.length > 1) problems.push({ kind: 'sense-in-two-batches', senseId, batches })
for (const item of queued) if (item.drawRank && inFlight.has(item.senseId)) problems.push({ kind: 'queued-sense-in-batch', senseId: item.senseId, batches: inFlight.get(item.senseId) })

const toDraw = queued.filter((item) => item.drawRank)

// 圈二：高中词书每张卡补到三张图（主图 + 两张轮换图），按书里顺序；轮换图一律 v3（规划线程 12-19 验收）。
// 主图是借来的（概念组、派生）或 Owner 定不配图的不补；判为 N 的不补。
// 主图是 Koboyo 图标的：图标不算数、也不进轮换，要画 3 张 v3，第一张画好后升为主图（replacesPrimary）。
// 主图是原装 eqb-v1/v2 或 v3 的：主图算 1 张，补到 3 张；主图已是 v3 的不重画。
// 还没主图的：主图在上面的画图队里，这里只记 2 张轮换图（needsPrimary）。
const ROTATION_TARGET = 3
const rotationQueue = []
// 纯关系义、比率义不出轮换图（指导线程 12-21 PT，017 抽检：regard 关于、per 每）：按圈一的 N 口径，介词/连词的关系义和比率、平均、倍数这类数值义，
// 主图留着不动，只是不再补第二、三张。表空间方位的介词（onto 到……上面、across 穿过）照常补。
const RELATIONAL_POS = /^(prep|conj)/i
const RELATIONAL_GLOSS = /关于|有关|涉及|至于|就.{0,4}而言|对于|按照|依照|根据|由于|因为|除了|除.{0,4}之外|作为|尽管|虽然|如果|假如|以便|为了|而不是|代替|取决|鉴于/
const RATIO_GLOSS = /^每一?(?:[；;，,]|$)|每一$|比率|比例|平均|倍数|百分比|统计数据|统计数字|总数|总计/
// 连接副词也不补（指导线程 12-21 PT）。跳过的都进 rotationSkipped，写明 reason 和去处 next，主图一律不动：
// - judged-n：判了不配图、但早就有主图的（within、tend 这类）。以前直接丢掉、哪儿都不记，第 052 批才发现漏了 11 张卡（指导线程 12-22 PT）。
// - merging：等近义合并的两边（sense-merges-pending-v1.json）：合并上线后撤掉一边的图会挂到留下的一边，那时再算还差几张。
// 变形义项（advanced、freezing）原来按「等派生词条」暂停，12-22 起照常补（指导线程）：图跟着义项走，以后挂到派生词条也不丢。
// - connective：连接副词的关系义（thus、therefore、moreover、otherwise、nevertheless、hence），和 regard（关于）、per（每）同一口径，不再补。
const CONNECTIVE_GLOSS = /^(?:因此|由此|此外|而且|否则|不然|尽管如此|然而|而是|不过)/
const SKIP_NEXT = { relational: '不再补轮换图', connective: '不再补轮换图', 'judged-n': '主图不动；写得出看得见的画面的，由写批次的人挑出来补', merging: '合并上线后按留下的义项重新算' }
const rotationSkipped = []
for (const [senseId, rank] of [...bookRank].sort((a, b) => a[1] - b[1])) {
  const asset = assets.get(senseId)
  const image = asset?.image?.display ? asset.image : null
  const judgedN = grades.get(senseId) === 'N'
  if (asset?.noImage || (judgedN && !image)) continue
  if (image && (image.conceptFrom || image.derivedFrom)) continue
  const rotation = asset?.rotation?.length ?? 0
  const koboyo = image?.style === 'koboyo-icon'
  const need = !image ? ROTATION_TARGET - 1 - rotation : koboyo ? ROTATION_TARGET - rotation : ROTATION_TARGET - 1 - rotation
  if (need <= 0) continue
  const { entry, sense } = senseById.get(senseId)
  const skip = mergeWithdraw.has(senseId) || mergeKeep.has(senseId) ? 'merging' : (RELATIONAL_POS.test(sense.pos ?? '') && RELATIONAL_GLOSS.test(sense.glossZh ?? '')) || RATIO_GLOSS.test(sense.glossZh ?? '') ? 'relational'
    : /^adv/i.test(sense.pos ?? '') && CONNECTIVE_GLOSS.test(sense.glossZh ?? '') ? 'connective'
      : judgedN ? 'judged-n' : null
  if (skip) { rotationSkipped.push({ senseId, headword: entry.headword, pos: sense.pos, gloss: sense.glossZh, need, reason: skip, next: SKIP_NEXT[skip] }); continue }
  rotationQueue.push({ bookRank: rank, senseId, headword: entry.headword, gloss: sense.glossZh, need,
    ...(!image ? { needsPrimary: true } : koboyo ? { replacesPrimary: true } : { primaryScene: image.scene ?? null, primaryPeople: image.people ?? null, primaryStyle: image.style }) })
}
const stats = {
  candidates: items.length,
  judged: items.filter((item) => item.grade !== 'unrated').length,
  byGrade: Object.fromEntries(['A', 'B', 'C', 'N', 'unrated'].map((g) => [g, items.filter((item) => item.grade === g).length])),
  byStage: Object.fromEntries(Object.keys(STAGE).map((s) => [s, items.filter((item) => item.stage === s).length])),
  stageInFirst200: Object.fromEntries(Object.keys(STAGE).map((s) => [s, toDraw.slice(0, 200).filter((item) => item.stage === s).length])),
  instructionDownweighted: items.filter((item) => item.instruction).length,
  tier1ToDraw: toDraw.filter((item) => item.tier === 1).length,
  tier3ToDraw: toDraw.filter((item) => item.tier === 3).length,
  heldMockOnly,
  mergeWithdrawn,
  phraseCandidates: items.filter((item) => item.kind === 'phrase').length,
  phrasesByGrade: Object.fromEntries(['A', 'B', 'C', 'N', 'unrated'].map((g) => [g, items.filter((item) => item.kind === 'phrase' && item.grade === g).length])),
  actionPhrasesToDraw: toDraw.filter((item) => item.action).length,
  orderedByConcreteness: items.filter((item) => item.estGrade).length,
  promotedWordsFromPapers: items.filter((item) => item.countSource === 'word-papers').length,
  derivedNotBorrowedQueued: items.filter((item) => item.derivedNoBorrow).length,
  rotationNeeded: rotationQueue.reduce((n, row) => n + row.need, 0),
  rotationCards: rotationQueue.length,
  rotationSkipped: Object.fromEntries(Object.keys(SKIP_NEXT).map((reason) => [reason, rotationSkipped.filter((row) => row.reason === reason).length])),
  rotationReplacesKoboyo: rotationQueue.filter((row) => row.replacesPrimary).length,
  rotationNeedsPrimaryFirst: rotationQueue.filter((row) => row.needsPrimary).length,
  noImage: noImage.length,
  toDraw: toDraw.length,
  conceptReuseExistingImage: reused,
  conceptSharedNewImage: shared,
  savedByConcepts: reused + shared,
  phrasesInFirst300: toDraw.slice(0, 300).filter((item) => item.kind === 'phrase').length,
  withHiddenImage: toDraw.filter((item) => item.hiddenImage).length,
  withCaption: toDraw.filter((item) => item.caption).length,
  inFlightBatchSenses: inFlight.size,
  problems: problems.length,
}

const head = {
  schemaVersion: 'next-image-queue-v2',
  note: '词图排队（第二版）。queue 先按 tier（1=高中词书卡上的义项，按书里顺序 bookRank；2=其余真题考过的；3=只在模拟卷考过的），再按分排，drawRank 是画图顺序；grade 是判过的档，estGrade 是没判过的单词按具体度粗估的档、只用来排先后（画图线程出批时逐条判）；action 是动作短语（分 ×1.5）；countSource=word-papers 是升正式词条的派生/合成词按卷数进队；derivedNoBorrow 是不借词根图的理由。rotationQueue 是高中词书每张卡补到三张图还差几张（圈二，轮换图一律 v3），primaryScene/primaryPeople 是主图的场景和有没有人，轮换图要和它不同；replacesPrimary 是主图为 Koboyo 图标的卡，第一张 v3 画好升主图、图标不再显示；needsPrimary 是还没主图的卡（主图在 queue 里，这里只算两张轮换）；rotationSkipped 是不补轮换图的卡（reason 和去处 next）（reuse=借概念组里已有的图，sharesWith=和同组已排的那个共用一张，都不画）。分 = 真题次数×能画等级×学段×指令词系数。grade 见 sense-drawability-v1.json；unrated 排到时再判。noImage 是判为不配图的（规划线程已看过）。生成：node scripts/sense-assets/build-next-queue.mjs。',
  weights: WEIGHT,
  stageWeights: STAGE,
  instructionFactor: instruction.factor,
  actionBoost: ACTION_BOOST,
  stats,
  problems,
}
const line = (row) => JSON.stringify(row)
const text = `${JSON.stringify(head, null, 1).replace(/\n}$/, '')},\n "queue": [\n${queued.map(line).join(',\n')}\n ],\n "noImage": [\n${noImage.map(line).join(',\n')}\n ],\n "rotationQueue": [\n${rotationQueue.map(line).join(',\n')}\n ],\n "rotationSkipped": [\n${rotationSkipped.map(line).join(',\n')}\n ]\n}\n`
const url = new URL(OUT_REL, ROOT)
if (CHECK) {
  const current = existsSync(url) ? readFileSync(url, 'utf8') : ''
  if (problems.length) { console.error(problems.slice(0, 20)); process.exit(1) }
  if (current !== text) { console.error(`${OUT_REL} 和重新生成的不一致：先跑 node scripts/sense-assets/build-next-queue.mjs`); process.exit(1) }
  console.log('next-queue ok', JSON.stringify(stats))
} else {
  writeFileSync(url, text)
  console.log(JSON.stringify(stats, null, 1))
  if (problems.length) console.log(problems)
}
