// 草稿卷内容块（draft_paper_blocks）：和题组同级的一项，但内容不是题库里的一个题组。
// 第一种是「单句语法填空」（kind = grammar-single-blank，语法单空题库入口一，规划线程 12-10 定、Owner 13:08 PT 同意）；
// 以后听句填词听写单等也做成块（kind 另起），所以表里没有任何某一种块专属的列：各种块自己的东西都在 payload_json。
//
// 规矩：
// - 块和题组共用一个序号空间（order_index），草稿卷的条目顺序 = 两张表按 order_index 合起来排。
// - payload 只存引用（单句语法填空：itemIds + answersAtEnd），不存题面、答案快照；显示和导出时现取。
//   取不到的（下线、没就绪、看不到）显示「这道题已下线」，导出时跳过、题号重排。
// - 移除是软删（removed_at），恢复用同一个 id，撤销 / 重做栈里记的 id 一直有效（草稿卷规划线程 12-10 建议）。
// - 这张表没有 user_id：和 draft_paper_items 一样，先在 draft_papers 上按 (id, user_id) 验过归属再碰它。

import { randomUUID } from 'node:crypto'
import { UNIT_PRACTICE_KIND, normalizePracticePayload, resolvePracticeEntry } from '../unit-pack/practice.mjs'

export const DRAFT_BLOCK_ID_PATTERN = /^draft-block-[0-9a-f-]{36}$/
/** 前端合进条目列表时，块的 groupId / 卷面锚点（data-group-id）用这个前缀，和题组 id 不撞。 */
export const DRAFT_BLOCK_ANCHOR_PREFIX = 'block:'

export function ensureDraftPaperBlocksShape(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS draft_paper_blocks (
      id TEXT PRIMARY KEY,
      draft_paper_id TEXT NOT NULL REFERENCES draft_papers(id) ON DELETE CASCADE,
      order_index INTEGER NOT NULL DEFAULT 0,
      page_break_before INTEGER NOT NULL DEFAULT 0 CHECK (page_break_before IN (0, 1)),
      kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      removed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_draft_paper_blocks_draft ON draft_paper_blocks(draft_paper_id, order_index);
  `)
}

// 只读打开的库（列表页）可能还没建表（新部署后第一次写之前）：没表就当没有块。
function hasBlocksTable(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'draft_paper_blocks'").get())
}

export function readDraftBlockRows(db, draftPaperId) {
  if (!hasBlocksTable(db)) return []
  return db.prepare(`
    SELECT id, draft_paper_id, order_index, page_break_before, kind, payload_json, created_at, updated_at
    FROM draft_paper_blocks
    WHERE draft_paper_id = ? AND removed_at IS NULL
    ORDER BY order_index ASC, created_at ASC
  `).all(draftPaperId)
}

/**
 * 草稿卷的全部条目（题组 + 块）按顺序排好：{ table, id, groupId, orderIndex, pageBreakBefore }。
 * 块的 groupId 是「block:<id>」——编辑指纹、前端合并后的列表都用这个形状。
 */
export function readDraftOrderRows(db, draftPaperId) {
  const items = db.prepare(`
    SELECT id, group_id, order_index, page_break_before, created_at
    FROM draft_paper_items WHERE draft_paper_id = ?
  `).all(draftPaperId).map(row => ({ table: 'draft_paper_items', id: row.id, groupId: row.group_id,
    orderIndex: Number(row.order_index || 0), pageBreakBefore: Number(row.page_break_before || 0) === 1, createdAt: row.created_at }))
  const blocks = readDraftBlockRows(db, draftPaperId).map(row => ({ table: 'draft_paper_blocks', id: row.id,
    groupId: `${DRAFT_BLOCK_ANCHOR_PREFIX}${row.id}`, orderIndex: Number(row.order_index || 0),
    pageBreakBefore: Number(row.page_break_before || 0) === 1, createdAt: row.created_at }))
  return [...items, ...blocks].sort((a, b) => a.orderIndex - b.orderIndex
    || String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id))
}

/** 两张表一起重编号 1..n（原来只编 draft_paper_items）。 */
export function renumberDraftOrder(db, draftPaperId) {
  const rows = readDraftOrderRows(db, draftPaperId)
  const update = {
    draft_paper_items: db.prepare("UPDATE draft_paper_items SET order_index = ?, updated_at = datetime('now') WHERE id = ?"),
    draft_paper_blocks: db.prepare("UPDATE draft_paper_blocks SET order_index = ?, updated_at = datetime('now') WHERE id = ?"),
  }
  rows.forEach((row, index) => {
    if (row.orderIndex !== index + 1) update[row.table].run(index + 1, row.id)
  })
}

/** 在第 index 项之后腾一个位置（插入用）：两张表里序号大于 index 的都往后挪一位。 */
export function shiftDraftOrderAfter(db, draftPaperId, index) {
  db.prepare("UPDATE draft_paper_items SET order_index = order_index + 1, updated_at = datetime('now') WHERE draft_paper_id = ? AND order_index > ?")
    .run(draftPaperId, index)
  if (hasBlocksTable(db)) {
    db.prepare("UPDATE draft_paper_blocks SET order_index = order_index + 1, updated_at = datetime('now') WHERE draft_paper_id = ? AND removed_at IS NULL AND order_index > ?")
      .run(draftPaperId, index)
  }
}

export function draftOrderCount(db, draftPaperId) {
  return readDraftOrderRows(db, draftPaperId).length
}

// ── 块的种类 ─────────────────────────────────────────────

const GRAMMAR_ITEM_ID = /^gsb-[0-9a-f]{16}$/
export const GRAMMAR_BLOCK_MAX_ITEMS = 50

function blockInputError(message) {
  return Object.assign(new Error(message), { code: 'DRAFT_BLOCK_INVALID' })
}

/**
 * 每种块：normalizePayload（入库前校验，只留认得的字段）、resolve（显示 / 导出时现取内容）。
 * resolveGrammarItems(itemIds) → Map<itemId, 题 | null>，由 api.mjs 注入（按本次请求的发布可见性）。
 * readUnitPack(unitKey, edition) → 单元包 | null，由 api.mjs 注入（单元页线程的 packStore，按本次请求的读者滤过）。
 * 每种块另有 present(entry)：显示信息里一道题给前端的样子（不带答案）。
 */
export function createDraftBlockKinds({ resolveGrammarItems, readUnitPack } = {}) {
  const grammar = {
    kind: 'grammar-single-blank',
    label: '单句语法填空',
    normalizePayload(payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw blockInputError('payload 无效')
      const raw = payload.itemIds
      if (!Array.isArray(raw) || raw.length === 0) throw blockInputError('至少要一道题')
      const itemIds = [...new Set(raw)]
      if (itemIds.length > GRAMMAR_BLOCK_MAX_ITEMS) throw blockInputError(`一块最多 ${GRAMMAR_BLOCK_MAX_ITEMS} 道`)
      if (itemIds.some(id => typeof id !== 'string' || !GRAMMAR_ITEM_ID.test(id))) throw blockInputError('题目 id 无效')
      // showFacetHeadings：块里有多个考点时按考点分组、印考点小标题（默认印；关掉就照勾的顺序、不分组）。只有一个考点时不印小标题。
      return { itemIds, answersAtEnd: payload.answersAtEnd !== false, showFacetHeadings: payload.showFacetHeadings !== false }
    },
    /** 显示用：每道题在不在（不在的给 offline），总数，考点（结构栏小字：只有一个考点时给它的名字）。 */
    resolve(payload) {
      const resolved = resolveGrammarItems ? resolveGrammarItems(payload.itemIds) : new Map()
      const items = payload.itemIds.map(itemId => {
        const item = resolved.get(itemId) ?? null
        return item ? { itemId, offline: false, item } : { itemId, offline: true, item: null }
      })
      const online = items.filter(entry => !entry.offline)
      const facetKeys = [...new Set(online.map(entry => entry.item.facetKey))]
      return {
        label: `单句语法填空 · ${online.length} 道`,
        itemCount: payload.itemIds.length,
        onlineCount: online.length,
        offlineCount: items.length - online.length,
        facetKeys,
        items,
      }
    },
    present(entry) {
      return { stem: entry.item.stem, facetKey: entry.item.facetKey, route: entry.item.route,
        contextKind: entry.item.contextKind, sources: entry.item.sources }
    },
  }
  // 单元包一键出纸（BUB-386）：payload 只存 {unitKey, entries:[{type, wordKey, sid}], answersAtEnd}，句子打印时从包现取。
  const unitPractice = {
    kind: UNIT_PRACTICE_KIND,
    label: '单元练习',
    normalizePayload: normalizePracticePayload,
    resolve(payload) {
      let pack = null
      try { pack = readUnitPack ? readUnitPack(payload.unitKey, payload.edition) : null } catch { pack = null }
      const items = payload.entries.map(ref => {
        const item = pack ? resolvePracticeEntry(pack, ref) : null
        return item ? { itemId: `${ref.type}:${ref.sid}`, offline: false, item } : { itemId: `${ref.type}:${ref.sid}`, offline: true, item: null }
      })
      const online = items.filter(entry => !entry.offline)
      const unit = pack?.unit ?? null
      return {
        label: `单元练习 · ${online.length} 道`,
        itemCount: items.length,
        onlineCount: online.length,
        offlineCount: items.length - online.length,
        facetKeys: [],
        unit: unit ? { unitKey: unit.unitKey, book: unit.book, unit: unit.unit, title: unit.title } : { unitKey: payload.unitKey },
        items,
      }
    },
    present(entry) {
      // 显示信息不带答案：句子里目标词的位置给出，词本身不给（前端画空）。
      const item = entry.item
      const chars = Array.from(item.text)
      return { type: item.type, before: chars.slice(0, item.target.start).join(''), after: chars.slice(item.target.end).join(''),
        firstLetter: item.type === 'form' ? '' : item.firstLetter, base: item.base ?? null, zh: item.zh ?? null,
        adapted: item.adapted, sourceTitle: item.sourceTitle }
    },
  }
  const kinds = new Map([[grammar.kind, grammar], [unitPractice.kind, unitPractice]])
  return {
    kinds,
    get(kind) {
      const entry = kinds.get(kind)
      if (!entry) throw blockInputError(`不认识的块：${kind}`)
      return entry
    },
  }
}

/** 一行块 → 接口里的样子。view 由种类现算（题面带上：卷面和工作台显示要用；答案只在导出答案页时用，不在这里给）。 */
export function presentDraftBlock(row, blockKinds) {
  const payload = JSON.parse(row.payload_json)
  const kind = blockKinds.kinds.get(row.kind)
  const view = kind ? kind.resolve(payload) : { label: '暂不支持的内容', itemCount: 0, onlineCount: 0, offlineCount: 0, facetKeys: [], items: [] }
  return {
    id: row.id,
    kind: row.kind,
    orderIndex: Number(row.order_index || 0),
    pageBreakBefore: Number(row.page_break_before || 0) === 1,
    payload,
    view: {
      ...view,
      // 题面给前端显示；答案、解析、依据不出（同 grammar-single-blank items 接口的答案隔离）。
      items: view.items.map(entry => entry.offline ? { itemId: entry.itemId, offline: true }
        : { itemId: entry.itemId, offline: false, ...kind.present(entry) }),
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function newDraftBlockId() {
  return `draft-block-${randomUUID()}`
}
