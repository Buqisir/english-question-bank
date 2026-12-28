// 换词条（BUB-401，契约 docs/cuts/otter-index/contract.md §7.10）：一个写法是两个词条的（meaning → w:meaning、w:mean），
// 判到了错的那个。判义时另一个候选的出现行已经删掉，直接改判会被拒 notACandidate；这里在一个事务里撤旧判义、写新判义，
// 出现行原地换词条，不排整卷重配。旧行原样存在新行的 switched_json 里，跟着返修一起搬，整批撤回靠它。
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { judgementsReader } from './nameMarks.mjs'
import { sentenceSpans } from './placeMoves.mjs'

export const SWITCH_ACTIONS = Object.freeze(['switch', 'revoke'])
const PLAN_ROWS = 20
const SENSE = /^[^#]+#[^#]+$/u
const AT = 'paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ? AND end_cp = ?'
const entryOf = senseId => senseId.split('#')[0]
const switchOf = annotation => annotation.switched_json ? JSON.parse(annotation.switched_json) : null
/** 这条判义下面压着的几层里，有没有 ruleVersion 换的。 */
const madeBefore = (switched, ruleVersion) => switched.senses.map(switchOf).some(lower => lower && (lower.ruleVersion === ruleVersion || madeBefore(lower, ruleVersion)))

/** 早一版建的表没有 switched_json：补上（可空，瞬时）。 */
export function migrateSenseSwitch(db) {
  if (!db.prepare('PRAGMA table_info(sense_annotation)').all().some(column => column.name === 'switched_json')) db.exec('ALTER TABLE sense_annotation ADD COLUMN switched_json TEXT')
}

/** shared-forms.json 里两边都是候选的写法：小写写法 → 词条编号的集合。exclusive、sole 只归一个词条，不在内。 */
export function sharedFormEntries(dataDir) {
  const file = path.join(dataDir, 'shared-forms.json')
  const { forms = {}, contested = {} } = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  const table = new Map(Object.entries({ ...forms, ...contested }).filter(([, ids]) => ids.length > 1).map(([form, ids]) => [form.normalize('NFC').toLowerCase(), new Set(ids)]))
  return surface => table.get(surface.normalize('NFC').toLowerCase()) ?? null
}

const digestOf = (header, rows) => `sha256:${createHash('sha256').update(`${header}\n${rows.map(row => JSON.stringify(row)).sort().join('\n')}`).digest('hex')}`
const BLOCK = 'SELECT block_key, group_id, locator, block_hash, text, sentence_rule, aliases_json FROM block WHERE paper_id = ?'
function readsAt(block, sentence, start, end) {
  const [origin, until] = sentenceSpans(block.text, block.sentence_rule ?? null)[sentence - 1] ?? []
  return origin === undefined || origin + end > until ? null : [...block.text].slice(origin + start, origin + end).join('')
}
const misfitReader = db => {
  const active = db.prepare(`SELECT 1 FROM sense_misfit WHERE ${AT} AND entry_id = ? AND status = 'active' LIMIT 1`)
  return (paperId, block, place, entryId) => [block.locator, ...JSON.parse(block.aliases_json ?? '[]') ?? []]
    .some(locator => active.get(paperId, block.group_id, locator, ...place, entryId))
}

/** 撤一批。这一批动过哪些卷从日志里找（判义表按卷存，不按规则版本整张扫）。places 给了就只看那几处（写入时按块再核）。
 *  撤不了的一处保持现状，列在 notRestored：rejudged 后来又判过，reworded 原文变了，senseGone 旧义项词条里没有了，misfit 旧词条在这一处标了误配。 */
function* planRevokeSteps(db, places, { ruleVersion, senseUsable = () => true }) {
  const papers = places ? [...new Set(places.map(row => row.paperId))]
    : db.prepare("SELECT DISTINCT paper_id FROM sense_misfit_log WHERE rule_version = ? AND action = 'sense-switch' ORDER BY paper_id").all(ruleVersion).map(row => row.paper_id)
  const only = places && new Set(places.map(row => JSON.stringify([row.paperId, row.groupId, row.locator, row.sentence, row.start, row.end])))
  const switched = db.prepare('SELECT * FROM sense_annotation WHERE paper_id = ? AND switched_json IS NOT NULL')
  const blockAt = db.prepare(`${BLOCK} AND group_id = ? AND locator = ?`)
  const hasBlocks = db.prepare('SELECT 1 FROM block WHERE paper_id = ? LIMIT 1')
  const judgementsAt = judgementsReader(db)
  const misfitAt = misfitReader(db)
  const accepted = []
  const rejected = []
  const notRestored = []
  for (const paperId of papers) {
    for (const now of switched.all(paperId)) {
      const { group_id: groupId, locator, sentence, start_cp: start, end_cp: end, surface } = now
      const row = { paperId, groupId, locator, sentence, start, end, surface }
      if (only && !only.has(JSON.stringify([paperId, groupId, locator, sentence, start, end]))) continue
      const switched = switchOf(now)
      const { at, senses, under } = switched
      if (switched.ruleVersion !== ruleVersion) {
        // 这一批换过、后来又被别的批换掉：先撤后一批。
        if (madeBefore(switched, ruleVersion)) rejected.push({ row, reason: 'switchedLater' })
        continue
      }
      if (!hasBlocks.get(paperId)) { rejected.push({ row, reason: 'unknownBlock' }); continue }
      const block = blockAt.get(paperId, groupId, locator)
      const old = senses[0]
      const same = block?.block_hash === now.block_hash && readsAt(block, sentence, start, end) === surface
      const judged = same && judgementsAt(paperId, block, [sentence, start, end], surface)
      const reason = !same ? 'reworded'
        : now.rule_version !== ruleVersion || judged.annotations.length !== 1 || judged.occurrences.length !== 1 || judged.occurrences[0].sense_id !== now.sense_id ? 'rejudged'
          : !senseUsable(old.sense_id) ? 'senseGone'
            : misfitAt(paperId, block, [sentence, start, end], old.entry_id) ? 'misfit' : null
      if (reason) { notRestored.push({ row, reason, old: old.sense_id }); continue }
      // 没搬过：旧行逐行原样放回。搬过：放回那一条，跟着现在的位置和原文走。
      const here = { group_id: groupId, locator, sentence, start_cp: start, end_cp: end, block_hash: now.block_hash }
      const stayed = Object.entries(here).every(([column, value]) => at[column] === value)
      accepted.push({ ...row, blockKey: block.block_key, blockHash: now.block_hash, from: now.sense_id, to: old.sense_id, source: old.source,
        restore: stayed ? [...senses, ...under ? [under] : []] : [{ ...old, ...here, surface }] })
    }
    yield
  }
  return { accepted, rejected, notRestored }
}

/**
 * 预演和执行共用，只读。switch 的 rows 每行 { paperId, blockKey, sentence, start, end, surface, blockHash, from, to }：from 是现在的义项编号，
 * to 是另一个词条的义项；来源不限（agent 判的也能换，靠 from 写明）。revoke 不传行，撤 ruleVersion 那一批。
 * shared(surface) 给出这个写法登记的词条集合。每 PLAN_ROWS 行 yield 一次，让调用方让出线程。
 */
export function* planSenseSwitchSteps(db, rows, { action, ruleVersion, senseUsable = () => true, shared = () => null }) {
  if (!SWITCH_ACTIONS.includes(action)) throw new TypeError(`unknown sense switch action ${action}`)
  const done = (accepted, rejected, more = {}) => ({ action, accepted, rejected, rows: accepted.length,
    papers: new Set(accepted.map(row => row.paperId)).size, digest: digestOf(`${action} ${ruleVersion}`, accepted), ...more })
  if (action === 'revoke') {
    const { accepted, rejected, notRestored } = yield* planRevokeSteps(db, rows, { ruleVersion, senseUsable })
    return done(accepted, rejected, { notRestored })
  }
  const blockAt = db.prepare(`${BLOCK} AND block_key = ?`)
  const judgementsAt = judgementsReader(db)
  const misfitAt = misfitReader(db)
  const underAt = db.prepare(`SELECT * FROM sense_annotation WHERE ${AT} AND entry_id = ?`)
  const entryAt = db.prepare("SELECT 1 FROM entry WHERE entry_id = ? AND kind <> 'phrase'")
  const accepted = []
  const rejected = []
  const seen = new Set()
  for (const [i, row] of rows.entries()) {
    if (i && i % PLAN_ROWS === 0) yield
    const refuse = (reason, more = {}) => { rejected.push({ row, reason, ...more }) }
    const valid = row && [row.paperId, row.blockKey, row.surface, row.blockHash].every(value => typeof value === 'string' && value)
      && [row.sentence, row.start, row.end].every(Number.isInteger) && row.sentence >= 1 && row.start >= 0 && row.end > row.start
      && [row.from, row.to].every(value => typeof value === 'string' && SENSE.test(value)) && entryOf(row.from) !== entryOf(row.to)
    if (!valid) { refuse('incomplete'); continue }
    const key = JSON.stringify([row.paperId, row.blockKey, row.sentence, row.start, row.end])
    if (seen.has(key)) { refuse('duplicate'); continue }
    seen.add(key)
    const block = blockAt.get(row.paperId, row.blockKey)
    if (!block) { refuse('unknownBlock'); continue }
    if (block.block_hash !== row.blockHash) { refuse('blockHashMismatch'); continue }
    if (readsAt(block, row.sentence, row.start, row.end) !== row.surface) { refuse('surfaceMismatch'); continue }
    const [fromEntry, toEntry] = [entryOf(row.from), entryOf(row.to)]
    const entries = shared(row.surface)
    if (!entries?.has(fromEntry) || !entries.has(toEntry)) { refuse('notShared'); continue }
    if (!entryAt.get(toEntry) || !senseUsable(row.to)) { refuse('unknownSense'); continue }
    const place = [row.sentence, row.start, row.end]
    const { annotations, occurrences } = judgementsAt(row.paperId, block, place, row.surface)
    if (occurrences.length !== 1 || occurrences[0].sense_id !== row.from || annotations[0]?.sense_id !== row.from
      || annotations.some(item => item.entry_id !== fromEntry)) {
      refuse('oldMismatch', { now: occurrences.map(item => item.sense_id) })
      continue
    }
    // 同一批在同一处换两次，整批撤回只退得了一层。
    if (annotations.some(item => switchOf(item)?.ruleVersion === ruleVersion)) { refuse('sameBatch'); continue }
    if (misfitAt(row.paperId, block, place, toEntry)) { refuse('misfit'); continue }
    const at = { group_id: block.group_id, locator: block.locator, sentence: row.sentence, start_cp: row.start, end_cp: row.end, block_hash: block.block_hash }
    // 新词条在同一位置存着别的正文的旧行（现在不生效）：会被盖掉，一起留着。
    const under = underAt.get(row.paperId, block.group_id, block.locator, ...place, toEntry)
    accepted.push({ paperId: row.paperId, blockKey: row.blockKey, groupId: block.group_id, locator: block.locator, sentence: row.sentence,
      start: row.start, end: row.end, surface: row.surface, blockHash: block.block_hash, from: row.from, to: row.to, switched: { ruleVersion, at, senses: annotations, ...under ? { under: { ...under } } : {} } })
  }
  return done(accepted, rejected)
}

/** 一口气算完：写入的事务里再核一遍、检查用。 */
export function planSenseSwitches(db, rows, options) {
  const steps = planSenseSwitchSteps(db, rows, options)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** 在调用方的事务里写，统计由调用方按这几处的差额更新。rows：planSenseSwitches 的 accepted。哪一步对不上就抛错，整个事务退回。 */
export function applySenseSwitches(db, rows, { action, actor, reason, ruleVersion, at }) {
  const one = (result, what) => { if (Number(result.changes) !== 1) throw new Error(`sense switch ${what}: ${result.changes} rows changed, expected 1`) }
  const put = row => {
    const columns = Object.keys(row)
    one(db.prepare(`INSERT OR REPLACE INTO sense_annotation (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(row)), 'insert')
  }
  const drop = db.prepare(`DELETE FROM sense_annotation WHERE ${AT} AND entry_id = ? AND sense_id = ?`)
  for (const row of rows) {
    const place = [row.paperId, row.groupId, row.locator, row.sentence, row.start, row.end]
    const position = [row.paperId, row.blockKey, row.sentence, row.start, row.end]
    const source = action === 'switch' ? 'agent' : row.source
    if (action === 'switch') {
      for (const old of row.switched.senses) one(drop.run(old.paper_id, old.group_id, old.locator, old.sentence, old.start_cp, old.end_cp, old.entry_id, old.sense_id), 'old sense')
      put({ paper_id: row.paperId, group_id: row.groupId, locator: row.locator, sentence: row.sentence, start_cp: row.start, end_cp: row.end,
        entry_id: entryOf(row.to), surface: row.surface, block_hash: row.blockHash, sense_id: row.to, source, rule_version: ruleVersion, annotated_at: at,
        switched_json: JSON.stringify(row.switched) })
    } else {
      one(drop.run(...place, entryOf(row.from), row.from), 'new sense')
      for (const old of row.restore) put(old)
    }
    db.prepare('DELETE FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ? AND end_cp = ? AND entry_id = ?').run(...position, entryOf(row.to))
    one(db.prepare(`UPDATE occurrence SET entry_id = ?, sense_id = ?, sense_source = ? WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ?
      AND end_cp = ? AND entry_id = ? AND sense_id = ?`).run(entryOf(row.to), row.to, source, ...position, entryOf(row.from), row.from), 'occurrence')
    db.prepare(`INSERT INTO sense_misfit_log (at, action, paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, block_hash, actor, reason,
      rule_version, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(at, action === 'switch' ? 'sense-switch' : 'sense-switch-undo', ...place,
      entryOf(row.from), row.blockHash, actor, reason, ruleVersion, JSON.stringify({ from: row.from, to: row.to, rows: row.switched?.senses ?? row.restore }))
  }
  return rows.length
}
