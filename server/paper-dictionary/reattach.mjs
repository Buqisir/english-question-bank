// 早先改过字重发的卷，旧判义没有跟过来（BUB-720 上线以前的存量）：拿以前各版的原文，把没改到的词的判义挂到现在的原文上。
// 以后的重发由 otterIndex movePlacesSteps 在重配时顺手做，这里只补存量，走改挂接口（senseMoves.mjs 的 plans 格式，先预演，能撤）。
// 旧判义当时按一截一块、splitSentences 的句序存。有块哈希的认哈希；没有的（git 旧数据）看那一版那一块里没有哈希的旧判义
// 写法是不是都对得上。位置怎么换见 textMoves.mjs。旧版本也认不出来的，看同一句里别的旧判义：离得最近的 2–4 个词按同一个位移
// 都对得上，而且全段只有一处对得上，才挂（判义线程 12-26 抽查 90 处没有挂错）。只挂现在还没判、词条仍是候选的地方。
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { agentPaperDetail } from '../agent-api/agentCatalog.mjs'
import { publishedAgentSource } from '../agent-api/agentSources.mjs'
import { resolvePaperAssetReadPaths } from '../paper-import/assetPaths.mjs'
import { mergeLineWrappedAnalysis } from '../../shared/listening-sentences/lineWraps.mjs'
import { plainBlocks } from './otterIndexer.mjs'
import { sentenceSpans } from './placeMoves.mjs'
import { REQUEUED_SOURCES } from './senseMoves.mjs'
import { createTextMover } from './textMoves.mjs'

const parse = file => JSON.parse(readFileSync(file, 'utf8'))
const placeKey = (...parts) => JSON.stringify(parts)
const annotationOf = row => ({ paperId: row.paper_id, groupId: row.group_id, locator: row.locator, sentence: row.sentence, start: row.start_cp,
  end: row.end_cp, entryId: row.entry_id, surface: row.surface, blockHash: row.block_hash, senseId: row.sense_id, source: row.source,
  ruleVersion: row.rule_version, annotatedAt: row.annotated_at })

/** 一份卷以前各版的块，新的在前，一版一版地读。读不出来的版本跳过。 */
export function createEditionReader({ openDatabase, paperAssetsDir }) {
  return function* (paperId) {
    const db = openDatabase({ readOnly: true })
    let refs
    try {
      refs = db.prepare('SELECT version_name, publication_digest FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 0').all(paperId)
    } finally { db.close() }
    refs.sort((a, b) => Number(b.version_name.slice(1)) - Number(a.version_name.slice(1)))
    for (const ref of refs) {
      const { baseDir, assetPath } = resolvePaperAssetReadPaths(paperAssetsDir, paperId, ref.version_name)
      try {
        const plan = parse(path.join(baseDir, 'canonical', 'canonical-paper-plan-v1.json'))
        const groupIds = plan.slotBindings.filter(slot => slot.state === 'bound').map(slot => slot.groupRef.groupId)
        const { groups } = agentPaperDetail({ paperId, title: paperId, asset: parse(assetPath), groupIds, readSource: () => publishedAgentSource(baseDir, ref.publication_digest) })
        const listening = path.join(baseDir, 'analyses', 'listening-analysis-v1.json')
        const analysis = existsSync(listening) ? parse(listening) : null
        yield { versionName: ref.version_name, blocks: plainBlocks({ paperId, groups, listeningAnalysis: analysis?.paperId === paperId ? mergeLineWrappedAnalysis(analysis) : null }) }
      } catch { continue }
    }
  }
}

const NEAR = 4
/** 只凭同一句里别的旧判义认位置：rows 是同一块同一句序的旧判义。返回 row → 块内 [起, 止)，认不准的不给。 */
function byNeighbours(block, rows) {
  const chars = block.chars.map(char => char === '‘' || char === '’' ? "'" : char)
  const letters = row => [...row.surface.replaceAll('‘', "'").replaceAll('’', "'")]
  const readsAt = (row, origin) => origin + row.start_cp >= 0 && letters(row).every((char, i) => chars[origin + row.start_cp + i] === char)
  const wordChar = at => at >= 0 && at < chars.length && /[\p{L}\p{M}\p{N}]/u.test(chars[at])
  const found = new Map()
  for (const row of rows) {
    const distance = other => Math.max(other.start_cp - row.end_cp, row.start_cp - other.end_cp)
    const near = [...new Map(rows.filter(other => distance(other) >= 0).map(other => [`${other.start_cp}:${other.end_cp}`, other])).values()]
      .sort((a, b) => distance(a) - distance(b)).slice(0, NEAR)
    if (near.length < 2) continue
    const origins = []
    for (let at = 0; at + row.end_cp - row.start_cp <= chars.length; at++) {
      const origin = at - row.start_cp
      if (wordChar(at - 1) || wordChar(at + row.end_cp - row.start_cp)) continue
      if (readsAt(row, origin) && near.every(other => readsAt(other, origin))) origins.push(origin)
    }
    if (origins.length === 1) found.set(row, [origins[0] + row.start_cp, origins[0] + row.end_cp])
  }
  return found
}

const KEPT_PAPERS = 16

/** moves：sense-moves.json 的 moves 表；fixes：人看过要改的几处（otter-data/reattach-fixes.json），to 为 null 是不挂；senseUsable(senseId)：现在还有没有这个义项。plan(paperId) 的形状同 createSenseMovePlanner。 */
export function createReattachPlanner(db, { editions, moves = {}, fixes = [], senseUsable = () => true, ruleVersion }) {
  const nextPaper = db.prepare('SELECT MIN(paper_id) AS id FROM paper_index WHERE paper_id > ?')
  const annotations = db.prepare('SELECT * FROM sense_annotation WHERE paper_id = ? ORDER BY group_id, locator, sentence, start_cp, end_cp, entry_id')
  const storedBlocks = db.prepare('SELECT block_key, group_id, locator, text, block_hash, aliases_json, sentence_rule FROM block WHERE paper_id = ?')
  const hits = db.prepare('SELECT entry_id, sense_id FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ? AND end_cp = ?')
  const held = db.prepare(`SELECT * FROM sense_annotation WHERE paper_id = ? AND group_id = ? AND locator = ? AND sentence = ? AND start_cp = ? AND end_cp = ? AND entry_id = ?`)
  /** 名单按前后文认地方：around 里方括号括着的就是这个词。 */
  const fixedAt = (item, to) => {
    const chars = [...to.next.text]
    const start = (to.next.spans ?? sentenceSpans(to.next.text, to.next.sentenceRule))[to.sentence - 1][0]
    const [before, rest] = item.around.split('[')
    const [word, after] = rest.split(']')
    return chars.slice(0, start + to.start).join('').endsWith(before) && to.surface === word && chars.slice(start + to.end).join('').startsWith(after)
  }
  function* paperIds() {
    for (let id = nextPaper.get('').id; id !== null; id = nextPaper.get(id).id) yield id
  }
  const withText = block => ({ ...block, spans: sentenceSpans(block.text, block.sentenceRule), chars: [...block.text] })
  const reads = (block, row) => {
    const origin = block.spans[row.sentence - 1]?.[0]
    return origin !== undefined && block.chars.slice(origin + row.start_cp, origin + row.end_cp).join('') === row.surface
  }
  const byLocator = blocks => {
    const map = new Map()
    for (const block of blocks) for (const locator of [...block.aliases ?? [], block.locator]) map.set(placeKey(block.groupId, locator), block)
    return map
  }

  // 旧版本读一遍就留着：预演和执行时的复核都要用，执行一批最多 15 份卷。
  const read = new Map()
  function keep(paperId, list) {
    read.delete(paperId)
    read.set(paperId, list)
    if (read.size > KEPT_PAPERS) read.delete(read.keys().next().value)
    return list
  }
  function stateOf(paperId) {
    const now = storedBlocks.all(paperId).map(row => ({ blockKey: row.block_key, groupId: row.group_id, locator: row.locator, text: row.text,
      blockHash: row.block_hash, aliases: JSON.parse(row.aliases_json ?? '[]') ?? [], sentenceRule: row.sentence_rule }))
    const current = byLocator(now.map(withText))
    const loose = []
    // 按现在的原文判的：出现行可能还没重配，不能只看它的 sense_id。
    const judged = new Set()
    for (const row of annotations.all(paperId)) {
      const block = current.get(placeKey(row.group_id, row.locator))
      if (!block || (row.block_hash ? row.block_hash !== block.blockHash : !reads(block, row))) loose.push(row)
      else judged.add(placeKey(block.blockKey, row.sentence, row.start_cp, row.end_cp))
    }
    return { now, current, loose, judged }
  }
  /** 一版一步地把旧版本读进来（写入线程每步之间让出）。 */
  function* prepare(paperId) {
    if (read.has(paperId) || !stateOf(paperId).loose.length) return
    yield
    const list = []
    for (const edition of editions(paperId)) {
      list.push(edition)
      yield
    }
    keep(paperId, list)
  }

  function plan(paperId) {
    const { now, current, loose, judged } = stateOf(paperId)
    const items = []
    const left = {}
    const used = new Set()
    if (!loose.length) return { paperId, rows: 0, items, rejected: [], left }
    const waiting = new Set(loose)
    const claimed = new Set()
    const reasons = new Map()
    const settle = (row, to) => {
      waiting.delete(row)
      if (typeof to === 'string') { reasons.set(row, to); return }
      const fix = fixes.find(item => item.paperId === paperId && item.senseId === row.sense_id && fixedAt(item, to))
      if (fix) used.add(fix)
      if (fix && fix.to === null) { reasons.set(row, 'fixed'); return }
      const senseId = fix ? fix.to : Object.hasOwn(moves, row.sense_id) ? moves[row.sense_id] : row.sense_id
      if (senseId === null || !senseUsable(senseId)) { reasons.set(row, 'retired'); return }
      const entryId = senseId.split('#')[0]
      if (REQUEUED_SOURCES.includes(row.source) && entryId !== row.entry_id) { reasons.set(row, 'retired'); return }
      const place = [to.sentence, to.start, to.end]
      const found = hits.all(paperId, to.next.blockKey, ...place)
      const key = placeKey(to.next.blockKey, ...place)
      if (claimed.has(key) || judged.has(key) || found.some(hit => hit.sense_id !== null)) { reasons.set(row, 'judged'); return }
      if (!found.some(hit => hit.entry_id === entryId)) { reasons.set(row, 'notCandidate'); return }
      claimed.add(key)
      const from = annotationOf(row)
      // 新位置上可能还躺着一条没生效的旧判义（别的版本留下的）：它自己这一批会搬走就不管，不然让位，记在这一处的日志里。
      const stale = held.get(paperId, to.next.groupId, to.locator, ...place, entryId)
      items.push({ stale: stale && annotationOf(stale), paperId, blockKey: to.next.blockKey, groupId: to.next.groupId, locator: to.locator, sentence: to.sentence, start: to.start, end: to.end,
        blockHash: to.next.blockHash, entryId, outcome: 'reattached', reason: null, to: senseId, oldRows: 1,
        ops: [{ op: 'delete', row: from }, { op: 'insert', row: { ...from, groupId: to.next.groupId, locator: to.locator, sentence: to.sentence,
          start: to.start, end: to.end, entryId, surface: to.surface, blockHash: to.next.blockHash, senseId, ruleVersion } }],
        occurrence: null, rematch: true })
    }
    for (const { blocks } of read.get(paperId) ?? keep(paperId, [...editions(paperId)])) {
      if (!waiting.size) break
      const old = byLocator(blocks.map(withText))
      const rowsAt = Map.groupBy(waiting, row => placeKey(row.group_id, row.locator))
      const mine = new Map()
      for (const [key, rows] of rowsAt) {
        const block = old.get(key)
        if (!block) continue
        const hashed = rows.filter(row => row.block_hash === block.blockHash)
        const plain = rows.filter(row => !row.block_hash)
        // 没有哈希的：这一块里至少三条，写法全对得上，才认是照这一版判的。
        const list = [...hashed, ...(plain.length >= 3 && plain.every(row => reads(block, row)) ? plain : [])]
        if (list.length) mine.set(block, [...mine.get(block) ?? [], ...list])
      }
      if (!mine.size) continue
      const olds = [...new Set(old.values())]
      const move = createTextMover([...mine.keys()], olds, now)
      for (const [block, rows] of mine) for (const row of rows) {
        const to = move(block, { sentence: row.sentence, start: row.start_cp, end: row.end_cp, surface: row.surface })
        if (to === null) continue
        settle(row, to)
      }
    }
    for (const [key, group] of Map.groupBy(waiting, row => placeKey(row.group_id, row.locator))) {
      const block = current.get(key)
      // 看不到旧原文，完形空那句改没改也就不知道：选项不凭邻词挂。
      if (!block || block.locator.includes('#option=')) continue
      for (const rows of Map.groupBy(group.filter(row => row.surface), row => placeKey(row.block_hash, row.sentence)).values()) {
        for (const [row, [start, end]] of byNeighbours(block, rows)) {
          const at = block.spans.findIndex(([from, to]) => start >= from && end <= to)
          if (at >= 0) settle(row, { next: block, locator: block.locator, sentence: at + 1, start: start - block.spans[at][0], end: end - block.spans[at][0],
            surface: block.chars.slice(start, end).join('') })
        }
      }
    }
    // 主键相同的一条既让位又自己搬走，只删一次。
    const same = row => placeKey(row.groupId, row.locator, row.sentence, row.start, row.end, row.entryId)
    const gone = new Set(items.map(item => same(item.ops[0].row)))
    for (const item of items) {
      const { stale } = item
      delete item.stale
      if (!stale || gone.has(same(stale))) continue
      gone.add(same(stale))
      item.ops.unshift({ op: 'delete', row: stale })
      item.oldRows++
      for (const row of loose) if (same(annotationOf(row)) === same(stale)) { waiting.delete(row); reasons.set(row, 'replaced') }
    }
    for (const row of waiting) reasons.set(row, 'noEdition')
    // 没有要挂的卷不占缓存；名单里这份卷没用上的条目数出来，多半是原文又改过、前后文对不上了。
    if (!items.length) read.delete(paperId)
    const unused = fixes.filter(item => item.paperId === paperId && !used.has(item)).length
    if (unused) left.unusedFix = unused
    for (const reason of reasons.values()) left[reason] = (left[reason] ?? 0) + 1
    return { paperId, rows: items.length, items, rejected: [], left, behind: reasons }
  }
  return { paperIds, prepare, plan }
}
