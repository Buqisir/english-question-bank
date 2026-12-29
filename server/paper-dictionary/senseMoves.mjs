// 旧义项改挂（BUB-561）：sense-moves.json 的 moves 表列出从同形词条里撤下的义项和去处（found 里「找到」→ w:find 的义项，
// null = 没有对应义项）。这里只读：逐行归类、列出每一处要做的改动；写入在 otterIndex.writeSenseMoves，按卷一个事务。
// 归类（一处 = 同一块同一起止位置的同一个旧词条；七选五选项块的判义可能挂在别名定位上，几条一起算）：
//   merged     去处在同一词条里：原地改义项，来源不限，不用重新匹配
//   moved      去处在别的词条、那个词条是这一处的候选：判义换过去，来源、规则版本、判义时间照抄
//   targetKept 去处词条在这一处已经判过：只删旧判义
//   requeued   退回待判：去处为 null（null）、旧数据来源（legacy，抽查两轮不合格）、去处是短语（phrase）、
//              去处不是这一处的候选（notCandidate）
//   duplicate  同一处的另一条旧判义（别名定位），跟着上面那条一起删
//   rejected   卷里没有这一块（unknownBlock）、块的文字变了（blockHashMismatch）、去处占着一条旧文字的判义（staleTarget）
// 只退指定行（requeue，BUB-714）：义项不撤、只有几处判错时，调用方逐处点名，planSenseRequeue 核对后退回待判。
// 撤回（undo）按 ruleVersion 读日志恢复原行；这一处后来又判过的不动。
import { createHash } from 'node:crypto'
import { MISFIT_REMATCH_MAX_PAPERS } from './otterIndex.mjs'

export const SENSE_MOVE_ACTIONS = Object.freeze(['move', 'reattach', 'requeue', 'undo'])
export const SENSE_MOVE_MAX_PAPERS = MISFIT_REMATCH_MAX_PAPERS
// 只退指定行：一次最多几行。
export const SENSE_REQUEUE_MAX_ROWS = 20
export const REQUEUED_SOURCES = Object.freeze(['legacy', 'legacy-moved'])
// BUB-561 之前的写入线程按 rehome 复制标注（旧行留着）时，表里就有的键。以前的库没有「处理过哪些键」的记录，这些键一律算处理过：
// 去处缺判义的行可能是后来特意清掉的，不能拿旧行补回去。表以后只加新键，这里不用再改。
export const REHOMED_BEFORE_RECORD = Object.freeze([
  'w:used-to-do#s1', 'w:feel-like-doing-sth#s1', 'w:feel-like-doing-sth#s2', 'w:look-to-do#s1',
  'w:set-about-doing-sth#s1', 'w:set-about-doing#s1', 'w:meant-to#s1', 'w:meant-to#s2',
  'w:meant-to#s3', 'w:meant-to#s4', 'w:how-about-doing-sth#s1', 'w:heat-up-sth#s1',
  'w:as-many-as-phrase#s1', 'w:no-such-thing-as-slot#s1', 'w:cant-help-doing-sth#s1', 'w:bring-sth-to-life#s1',
  'w:bring-sth-to-life#s2', 'w:get-out-of-doing-sth#s1', 'w:had-better-do-sth#s1', 'w:be-based-on#s1',
  'w:look-forward-to-doing-sth#s1', 'w:turn-sb-off#s1', 'w:take-sb-in#s1', 'w:take-sb-in#s2',
  'w:keep-sth-in-mind#s1', 'w:free-up#s1', 'w:little-ones#s1', 'w:left-over#s1',
])
const entryOf = senseId => senseId.split('#')[0]
const parse = text => { try { return JSON.parse(text) } catch { return null } }
const annotationOf = row => ({ paperId: row.paper_id, groupId: row.group_id, locator: row.locator, sentence: row.sentence,
  start: row.start_cp, end: row.end_cp, entryId: row.entry_id, surface: row.surface, blockHash: row.block_hash,
  senseId: row.sense_id, source: row.source, ruleVersion: row.rule_version, annotatedAt: row.annotated_at })
const placeKey = (...parts) => JSON.stringify(parts)
const ANNOTATION_AT = `SELECT * FROM sense_annotation WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ?
  AND start_cp = ? AND end_cp = ?`

function blockReader(db) {
  const read = db.prepare('SELECT block_key, group_id, block_kind, locator, text, block_hash, aliases_json FROM block WHERE paper_id = ?')
  return paperId => {
    const byKey = new Map()
    const byLocator = new Map()
    const aliases = []
    for (const row of read.all(paperId)) {
      const own = row.aliases_json ? parse(row.aliases_json) ?? [] : []
      const block = { blockKey: row.block_key, groupId: row.group_id, kind: row.block_kind, locator: row.locator, text: row.text,
        blockHash: row.block_hash, locators: [row.locator, ...own.filter(locator => locator !== row.locator)] }
      byKey.set(block.blockKey, block)
      byLocator.set(placeKey(block.groupId, block.locator), block)
      for (const locator of own) aliases.push([placeKey(block.groupId, locator), block])
    }
    for (const [key, block] of aliases) if (!byLocator.has(key)) byLocator.set(key, block)
    return { byKey, at: (groupId, locator) => byLocator.get(placeKey(groupId, locator)) ?? null }
  }
}

/** moves：{ 旧义项: 去处 | null }；match：现行匹配器（createIndexMatcher）。plan(paperId) 只看这一份卷。 */
export function createSenseMovePlanner(db, { moves, match }) {
  const blocksOf = blockReader(db)
  const annotationsAt = db.prepare(`${ANNOTATION_AT} AND entry_id = ?`)
  const misfitAt = db.prepare(`SELECT block_hash, surface FROM sense_misfit WHERE paper_id = ? AND group_id = ? AND locator = ?
    AND sentence = ? AND start_cp = ? AND end_cp = ? AND entry_id = ? AND status = 'active'`)
  const surfaceAt = db.prepare(`SELECT surface FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ? AND end_cp = ? LIMIT 1`)
  // 一份卷一份卷地找，先按词条在主键索引里筛，只有表里的词条才去读整行：一句扫完整张标注表在生产上占住写线程十几秒，
  // 期间别的写入都得等（同 otterIndex rehomePlans）。义项的词条就是这一行的词条，按词条筛不会漏。
  const oldRows = db.prepare(`SELECT * FROM sense_annotation WHERE rowid IN (SELECT rowid FROM sense_annotation
    WHERE paper_id = ? AND entry_id IN (SELECT value FROM json_each(?)))
    ORDER BY group_id, sentence, start_cp, end_cp, entry_id, locator`)
  const movedEntries = JSON.stringify([...new Set(Object.keys(moves).map(entryOf))])
  const nextPaper = db.prepare('SELECT MIN(paper_id) AS id FROM sense_annotation WHERE paper_id > ?')
  // 有标注的卷都给出来，没有旧义项的卷 plan 里读完行就返回。
  function* paperIds() {
    for (let id = nextPaper.get('').id; id !== null; id = nextPaper.get(id).id) yield id
  }

  function plan(paperId) {
    const rows = oldRows.all(paperId, movedEntries).filter(row => Object.hasOwn(moves, row.sense_id)).map(annotationOf)
    if (!rows.length) return { paperId, rows: 0, items: [], rejected: [] }
    const blocks = blocksOf(paperId)
    const matched = new Map()
    const candidatesOf = block => {
      if (!matched.has(block.blockKey)) {
        matched.set(block.blockKey, new Set(match(paperId, { raw: block.text, groupId: block.groupId, kind: block.kind, id: block.locator, hash: block.blockHash })
          .map(row => placeKey(row.sentence, row.start, row.end, row.entryId))))
      }
      return matched.get(block.blockKey)
    }
    const items = []
    const rejected = []
    const claimed = new Set()
    const seen = new Set()
    for (const row of rows) {
      const block = blocks.at(row.groupId, row.locator)
      if (!block) { rejected.push({ row, reason: 'unknownBlock' }); continue }
      const surface = surfaceAt.get(paperId, block.blockKey, row.sentence, row.start, row.end)?.surface ?? null
      const applies = annotation => annotation.blockHash ? annotation.blockHash === block.blockHash : surface !== null && annotation.surface === surface
      if (!applies(row)) { rejected.push({ row, reason: 'blockHashMismatch' }); continue }
      const place = [row.sentence, row.start, row.end]
      const key = placeKey(block.blockKey, ...place, row.entryId)
      if (seen.has(key)) continue
      seen.add(key)
      const rowsOf = (entryId, all = false) => block.locators.flatMap(locator => annotationsAt.all(paperId, block.groupId, locator, ...place, entryId))
        .map(annotationOf).filter(annotation => all || applies(annotation))
      const own = rowsOf(row.entryId)
      const old = own.filter(annotation => Object.hasOwn(moves, annotation.senseId))
      const [current] = own
      const base = { paperId, blockKey: block.blockKey, groupId: block.groupId, sentence: row.sentence, start: row.start, end: row.end,
        blockHash: block.blockHash, entryId: row.entryId }
      const sameEntry = annotation => moves[annotation.senseId] !== null && entryOf(moves[annotation.senseId]) === annotation.entryId
      if (!Object.hasOwn(moves, current.senseId)) {
        // 生效的那条不在表里：别名定位上的旧判义本来就没生效，只清理。
        items.push({ ...base, outcome: 'duplicate', reason: null, oldRows: old.length,
          ops: old.map(annotation => sameEntry(annotation) ? { op: 'sense', row: annotation, to: moves[annotation.senseId] } : { op: 'delete', row: annotation }),
          occurrence: null, rematch: false })
        continue
      }
      const target = moves[current.senseId]
      if (sameEntry(current)) {
        items.push({ ...base, outcome: 'merged', reason: null, oldRows: old.length, to: target,
          ops: old.map(annotation => sameEntry(annotation) ? { op: 'sense', row: annotation, to: moves[annotation.senseId] } : { op: 'delete', row: annotation }),
          occurrence: { op: 'sense', from: current.senseId, to: target }, rematch: false })
        continue
      }
      const targetEntry = target === null ? null : entryOf(target)
      const targetKey = placeKey(block.blockKey, ...place, targetEntry)
      const misfit = () => block.locators.some(locator => {
        const mark = misfitAt.get(paperId, block.groupId, locator, ...place, targetEntry)
        return mark && applies({ blockHash: mark.block_hash, surface: mark.surface })
      })
      let outcome = 'moved'
      let reason = null
      if (target === null) reason = 'null'
      else if (REQUEUED_SOURCES.includes(current.source)) reason = 'legacy'
      else if (match.phraseIds.has(targetEntry)) reason = 'phrase'
      else if (!candidatesOf(block).has(placeKey(...place, targetEntry)) || misfit()) reason = 'notCandidate'
      if (reason) outcome = 'requeued'
      else if (claimed.has(targetKey) || rowsOf(targetEntry).length) outcome = 'targetKept'
      const written = outcome === 'moved' ? { ...current, entryId: targetEntry, senseId: target } : null
      if (written) {
        if (annotationsAt.get(paperId, block.groupId, written.locator, ...place, targetEntry)) {
          for (const annotation of old) rejected.push({ row: annotation, reason: 'staleTarget' })
          continue
        }
        claimed.add(targetKey)
      }
      items.push({ ...base, outcome, reason, oldRows: old.length, to: outcome === 'requeued' ? null : target,
        // 这个词条在这一处的判义全删（别名定位上另有不在表里的也删，不然它会顶上来）。
        ops: [...own.map(annotation => ({ op: 'delete', row: annotation })), ...(written ? [{ op: 'insert', row: written }] : [])],
        occurrence: { op: 'clear', from: current.senseId }, rematch: true })
    }
    const placed = items.reduce((sum, item) => sum + item.oldRows, 0)
    if (placed + rejected.length !== rows.length) {
      throw new Error(`sense moves do not balance in ${paperId}: ${rows.length} rows, ${placed} placed, ${rejected.length} rejected`)
    }
    return { paperId, rows: rows.length, items, rejected }
  }
  return { paperIds, plan }
}

/**
 * 只退指定行：rows 每行 { paperId, blockKey, sentence, start, end, senseId, blockHash }，来源不限。位置、原义项、块指纹
 * 三样都对上才算；有一行对不上就整批不退：plans 为空，rejected 写明哪一行、为什么。只读这几份卷，不用匹配器。
 */
export function planSenseRequeue(db, rows, { ruleVersion }) {
  const blocksOf = blockReader(db)
  const annotationsAt = db.prepare(`${ANNOTATION_AT} AND entry_id = ?`)
  const surfaceAt = db.prepare('SELECT surface FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ? AND end_cp = ? LIMIT 1')
  const papers = new Map()
  const seen = new Set()
  const rejected = []
  const waiting = new Set(db.prepare("SELECT paper_id FROM paper_index WHERE matcher_version = ''").all().map(row => row.paper_id))
  for (const row of rows) {
    const { paperId, blockKey, sentence, start, end, senseId } = row
    const reject = reason => rejected.push({ row, reason })
    const place = [sentence, start, end]
    const entryId = entryOf(senseId)
    const key = placeKey(paperId, blockKey, ...place, entryId)
    if (seen.has(key)) { reject('duplicate'); continue }
    seen.add(key)
    if (!papers.has(paperId)) papers.set(paperId, { blocks: blocksOf(paperId), items: [] })
    const { blocks, items } = papers.get(paperId)
    const block = blocks.byKey.get(blockKey)
    if (!block) { reject('unknownBlock'); continue }
    if (block.blockHash !== row.blockHash) { reject('blockHashMismatch'); continue }
    const surface = surfaceAt.get(paperId, blockKey, ...place)?.surface ?? null
    // 别名定位上的旧判义也算这一处：生效的是第一条，要退就一起退，不然下一条会顶上来。
    const own = block.locators.flatMap(locator => annotationsAt.all(paperId, block.groupId, locator, ...place, entryId)).map(annotationOf)
      .filter(annotation => annotation.blockHash ? annotation.blockHash === block.blockHash : surface !== null && annotation.surface === surface)
    if (!own.length) { reject('notJudged'); continue }
    if (own[0].senseId !== senseId) { reject('senseMismatch'); continue }
    waiting.add(paperId)
    if (waiting.size > MISFIT_REMATCH_MAX_PAPERS) { reject('tooManyPapers'); continue }
    items.push({ paperId, blockKey, groupId: block.groupId, sentence, start, end, blockHash: block.blockHash, entryId, outcome: 'requeued', reason: 'named',
      oldRows: own.length, to: null, ops: own.map(annotation => ({ op: 'delete', row: annotation })), occurrence: { op: 'clear', from: senseId }, rematch: true })
  }
  const plans = rejected.length ? [] : [...papers].sort(([a], [b]) => a < b ? -1 : 1)
    .map(([paperId, { items }]) => ({ paperId, rows: items.reduce((sum, item) => sum + item.oldRows, 0), items, rejected: [] }))
  return { action: 'requeue', plans, rejected, papers: plans.length, rows: plans.reduce((sum, plan) => sum + plan.items.length, 0),
    counts: countsOf(plans), digest: digestOf('requeue', ruleVersion, plans) }
}

/** 撤回：读 move / move-requeue 的日志。senseExists(senseId)：旧义项现在还能不能用（词条文件里有、词条没被并掉）。 */
export function createSenseMoveUndoPlanner(db, { ruleVersion, senseExists }) {
  const undone = new Set(db.prepare(`SELECT detail FROM sense_misfit_log WHERE action = 'move-undo'`).all()
    .flatMap(row => parse(row.detail)?.undoes ?? []))
  const logs = db.prepare(`SELECT * FROM sense_misfit_log WHERE action IN ('move', 'move-requeue') AND rule_version = ? ORDER BY id`)
    .all(ruleVersion).filter(row => !undone.has(row.id)).map(row => ({ ...row, detail: parse(row.detail) }))
  const byPaper = Map.groupBy(logs, row => row.paper_id)
  // 挂回（reattach）删掉的旧行本来就没生效，义项撤了也能原样放回去。
  const missingSenses = [...new Set(logs.filter(row => row.detail.outcome !== 'reattached').flatMap(row => row.detail.ops.filter(op => op.op !== 'insert').map(op => op.row.senseId)))]
    .filter(senseId => !senseExists(senseId)).sort()
  const blocksOf = blockReader(db)
  const anyAt = db.prepare(ANNOTATION_AT)
  const rowAt = db.prepare(`${ANNOTATION_AT} AND entry_id = ?`)
  // 日志里是当时的位置。这一块后来换过位置（合段、换切句规则，placeMoves.mjs）就认不回去了，哈希没变也一样，只能靠快照。
  const movedAfter = db.prepare(`SELECT 1 FROM place_move_log WHERE paper_id = ? AND kind = 'block' AND group_id = ? AND old_locator = ? AND at >= ? LIMIT 1`)

  function plan(paperId) {
    const blocks = blocksOf(paperId)
    const items = []
    const rejected = []
    // 挂回（reattach）的新位置可能就是同一批里某一条的旧位置：占着的要是这批自己写进去的、也一起撤，就不算后来改过。
    const spot = row => placeKey(row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId)
    const inserted = new Map((byPaper.get(paperId) ?? []).flatMap(log => log.detail.ops.filter(op => op.op === 'insert').map(op => [spot(op.row), { id: log.id, senseId: op.row.senseId }])))
    const needs = new Map()
    // 同一处连着改过几次的，后改的先撤。
    for (const log of [...byPaper.get(paperId) ?? []].reverse()) {
      const { blockKey, ops, occurrence, rematch } = log.detail
      const block = blocks.byKey.get(blockKey)
      const item = { paperId, blockKey, groupId: log.group_id, sentence: log.sentence, start: log.start_cp, end: log.end_cp,
        blockHash: log.block_hash, entryId: log.entry_id }
      const reject = reason => rejected.push({ row: { ...item, logId: log.id }, reason })
      if ([...new Set([log.locator, ...block?.locators ?? []])].some(locator => movedAfter.get(paperId, log.group_id, locator, log.at))) {
        reject('placesMoved')
        continue
      }
      if (blockKey && !block) { reject('unknownBlock'); continue }
      if (block && block.blockHash !== log.block_hash) { reject('blockHashMismatch'); continue }
      const place = [log.sentence, log.start_cp, log.end_cp]
      const now = new Map((block?.locators ?? [log.locator]).flatMap(locator => anyAt.all(paperId, log.group_id, locator, ...place))
        .map(annotationOf).map(row => [placeKey(row.locator, row.entryId), row]))
      // 按每条自己的位置找：挂回（reattach）的旧位置和新位置不是同一处。
      const at = row => {
        const stored = rowAt.get(paperId, row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId)
        return stored && annotationOf(stored)
      }
      if ([...now.values()].some(row => row.annotatedAt > log.at)) { reject('rejudged'); continue }
      const freed = row => {
        const stored = at(row)
        if (!stored) return true
        const mine = inserted.get(spot(row))
        if (mine?.senseId !== stored.senseId) return false
        if (mine.id !== log.id) needs.set(log.id, [...needs.get(log.id) ?? [], mine.id])
        return true
      }
      const intact = ops.every(op => op.op === 'delete' ? freed(op.row)
        : at(op.row)?.senseId === (op.op === 'sense' ? op.to : op.row.senseId))
      if (!intact) { reject('changed'); continue }
      items.push({ ...item, outcome: 'undone', reason: null, oldRows: ops.filter(op => op.op !== 'insert').length, undoes: log.id,
        // 先删写进去的，再放回原来的（同一主键不会撞）。
        ops: [...ops.filter(op => op.op === 'insert').map(op => ({ op: 'delete', row: op.row })),
          ...ops.filter(op => op.op === 'delete').map(op => ({ op: 'insert', row: op.row })),
          ...ops.filter(op => op.op === 'sense').map(op => ({ op: 'sense', row: { ...op.row, senseId: op.to }, to: op.row.senseId }))],
        occurrence: !occurrence ? null : occurrence.op === 'sense' ? { op: 'sense', from: occurrence.to, to: occurrence.from }
          : { op: 'clear', from: null, entries: ops.filter(op => op.op === 'insert').map(op => op.row.entryId) },
        rematch: Boolean(rematch) })
    }
    // 占着旧位置的那一条自己撤不了，这一条也撤不了。
    for (let again = true; again;) {
      const kept = new Set(items.map(item => item.undoes))
      const at = items.findIndex(item => (needs.get(item.undoes) ?? []).some(id => !kept.has(id)))
      again = at >= 0
      if (again) for (const { undoes, blockKey, groupId, sentence, start, end, blockHash, entryId } of items.splice(at, 1)) {
        rejected.push({ row: { paperId, blockKey, groupId, sentence, start, end, blockHash, entryId, logId: undoes }, reason: 'changed' })
      }
    }
    return { paperId, rows: byPaper.get(paperId)?.length ?? 0, items, rejected }
  }
  return { paperIds: () => [...byPaper.keys()].sort(), plan, missingSenses }
}

const countsOf = plans => {
  const counts = { rows: 0, places: 0, outcomes: {}, requeued: {}, rejected: {}, duplicates: 0 }
  const add = (object, key, n) => { object[key] = (object[key] ?? 0) + n }
  for (const plan of plans) {
    counts.rows += plan.rows
    for (const item of plan.items) {
      counts.places++
      // 一处有几条旧判义时，一条算这一处的归类，其余算重复。
      const extra = item.outcome === 'duplicate' ? item.oldRows : item.outcome === 'undone' ? 0 : item.oldRows - 1
      counts.duplicates += extra
      if (item.outcome !== 'duplicate') add(counts.outcomes, item.outcome, 1)
      if (item.reason) add(counts.requeued, item.reason, 1)
    }
    for (const { reason } of plan.rejected) add(counts.rejected, reason, 1)
  }
  return counts
}

const digestOf = (action, ruleVersion, plans) => `sha256:${createHash('sha256').update(JSON.stringify([action, ruleVersion,
  plans.map(({ paperId, items }) => [paperId, items])])).digest('hex')}`

/**
 * 挑一批：按卷号顺序取前 maxPapers 份有改动的卷，连同已在等重新匹配的卷不超过 15 份（同误配接口，超过 20 份会走整库重建）。
 * all：把剩下的卷也归类计数（预演看全表）；执行时不用。生成器：每份卷让出一次。
 */
export function* senseMoveBatchSteps(db, planner, { action, ruleVersion, maxPapers = SENSE_MOVE_MAX_PAPERS, all = false }) {
  const waiting = new Set(db.prepare("SELECT paper_id FROM paper_index WHERE matcher_version = ''").all().map(row => row.paper_id))
  const plans = []
  const later = []
  const refused = []
  const rejected = []
  const left = {}
  let full = false
  for (const paperId of planner.paperIds()) {
    if (full && !all) break
    if (planner.prepare) yield* planner.prepare(paperId)
    const plan = planner.plan(paperId)
    yield
    rejected.push(...plan.rejected)
    for (const [reason, n] of Object.entries(plan.left ?? {})) left[reason] = (left[reason] ?? 0) + n
    if (!plan.items.length) { if (plan.rejected.length) refused.push(plan); continue }
    const rematch = plan.items.some(item => item.rematch) && !waiting.has(paperId)
    if (plans.length >= maxPapers || (rematch && waiting.size >= MISFIT_REMATCH_MAX_PAPERS)) {
      full = plans.length >= maxPapers
      later.push(plan)
      continue
    }
    if (rematch) waiting.add(paperId)
    plans.push(plan)
  }
  const digest = digestOf(action, ruleVersion, plans)
  return { action, plans, rejected, papers: plans.length, rows: plans.reduce((sum, plan) => sum + plan.items.length, 0),
    counts: countsOf(plans), digest,
    // 挂回：看过的卷里没挂的旧判义，按原因计数（reattach.mjs）。
    ...(Object.keys(left).length ? { left } : {}),
    // 整卷都拒收的卷没有要改的，不进这一批也不进剩下的；单列出来，几份数加起来才等于表里的总行数。
    rejectedOnly: { papers: refused.length, ...countsOf(refused) },
    ...(all ? { remaining: { papers: later.length, ...countsOf(later) } } : {}) }
}
export { countsOf as senseMoveCounts, digestOf as senseMoveDigest }
