#!/usr/bin/env node
// 草稿卷内容块（draft_paper_blocks，server/draft-paper/draftPaperBlocks.mjs）：
// 建表、加块（当前草稿卷 / 指定位置）、题组和块共用序号、PATCH 混排、编辑指纹含块、软删和同 id 恢复、
// payload 校验、归属、只读库没表时照常读、显示信息不带答案。真 ensureUserDatabaseShape + 真 store，临时库。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
function assert(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}
function throws(name, action, pattern) {
  try { action(); assert(name, false, 'did not throw') } catch (error) { assert(name, pattern.test(String(error?.message)), String(error?.message)) }
}

const { createDraftPaperStore } = await import(path.join(rootDir, 'server/draft-paper/draftPaperStore.mjs'))
const { createDraftBlockKinds } = await import(path.join(rootDir, 'server/draft-paper/draftPaperBlocks.mjs'))
const { ensureUserDatabaseShape } = await import(path.join(rootDir, 'server/api.mjs'))
const { draftEditFingerprint } = await import(path.join(rootDir, 'shared/draftEditFingerprint.mjs'))

const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-draft-blocks-'))
const userDbPath = path.join(tempRoot, 'user-data.sqlite')
const ID = n => `gsb-${String(n).padStart(16, '0')}`
const OFFLINE = ID(9)
// 题库假件：ID(9) 当作已下线，其余在线。答案只在题对象里，显示信息里不该出现。
const resolveGrammarItems = ids => new Map(ids.map(id => [id, id === OFFLINE ? null : {
  itemId: id, stem: { before: 'He ', hint: 'go', after: ' home.' }, facetKey: 'grammar-fill.given.verb.finite', route: 'past-context-cue',
  contextKind: 'single', sources: [], answers: ['went'], reason: 'SECRET-REASON', evidence: [],
}]))

try {
  const boot = new DatabaseSync(userDbPath)
  ensureUserDatabaseShape(boot)
  const cols = boot.prepare('PRAGMA table_info(draft_paper_blocks)').all().map(row => row.name)
  assert('ensureUserDatabaseShape creates draft_paper_blocks', cols.includes('payload_json') && cols.includes('removed_at') && cols.includes('kind'))
  assert('draft_paper_blocks has no kind-specific columns', !cols.some(name => /item|grammar|facet/.test(name)), cols.join(','))
  boot.close()

  const openUserDatabase = ({ readOnly = false } = {}) => {
    const db = new DatabaseSync(userDbPath, { readOnly })
    db.exec('PRAGMA foreign_keys = ON')
    return db
  }
  const store = createDraftPaperStore({
    draftBlockKinds: createDraftBlockKinds({ resolveGrammarItems }),
    exportDir: tempRoot,
    getPrintReadyByGroupId: () => new Map(),
    getQuestionGroupDetail: () => null,
    groupTypeLabels: {},
    isGroupPrintReady: () => ({ ok: false, reason: '题组不存在' }),
    openDatabase: () => ({ close() {} }),
    openUserDatabase,
    paperAssetsDir: tempRoot,
    rootDir: tempRoot,
    selectQuestionGroupCards: () => [],
  })

  // 1. 加到当前草稿卷：没有就新建
  const first = store.addBlockToCurrentDraftPaper('u1', { kind: 'grammar-single-blank', payload: { itemIds: [ID(1), ID(2), OFFLINE, ID(1)], extra: 'x' } })
  const draftId = first.draftPaper.id
  const b1 = first.draftPaper.blocks[0]
  assert('addBlockToCurrentDraftPaper creates the draft and returns the block', Boolean(draftId) && b1?.id === first.addedBlockId)
  assert('payload keeps only itemIds (deduped) + answersAtEnd default true', JSON.stringify(b1.payload) === JSON.stringify({ itemIds: [ID(1), ID(2), OFFLINE], answersAtEnd: true }), JSON.stringify(b1.payload))
  assert('view counts online / offline and labels the block', b1.view.label === '单句语法填空 · 2 道' && b1.view.offlineCount === 1 && b1.view.itemCount === 3, JSON.stringify(b1.view))
  assert('view marks the offline item', b1.view.items.find(entry => entry.itemId === OFFLINE)?.offline === true)
  assert('view never carries answers or reasons', !JSON.stringify(first.draftPaper).includes('SECRET-REASON') && !JSON.stringify(b1.view).includes('"answers"'))
  assert('items stay groups-only (old consumers untouched)', Array.isArray(first.draftPaper.items) && first.draftPaper.items.length === 0)

  // 2. 题组和块共用序号：塞两条题组条目（不过题库）
  const raw = openUserDatabase()
  raw.prepare('INSERT INTO draft_paper_items (id, draft_paper_id, group_id, order_index) VALUES (?, ?, ?, ?)').run('draft-item-a', draftId, 'g-a', 2)
  raw.prepare('INSERT INTO draft_paper_items (id, draft_paper_id, group_id, order_index) VALUES (?, ?, ?, ?)').run('draft-item-b', draftId, 'g-b', 3)
  raw.close()
  const second = store.addDraftPaperBlock('u1', draftId, { kind: 'grammar-single-blank', payload: { itemIds: [ID(3)], answersAtEnd: false }, insertIndex: 1 })
  const orderOf = dp => [...dp.items.map(item => [item.id, item.orderIndex]), ...dp.blocks.map(block => [block.id, block.orderIndex])]
    .sort((a, b) => a[1] - b[1]).map(([id]) => id)
  const b2 = second.addedBlockId
  assert('insertIndex 1 puts the new block second, shared numbering 1..4',
    JSON.stringify(orderOf(second.draftPaper)) === JSON.stringify([b1.id, b2, 'draft-item-a', 'draft-item-b']), JSON.stringify(orderOf(second.draftPaper)))
  assert('answersAtEnd false is kept', second.draftPaper.blocks.find(block => block.id === b2)?.payload.answersAtEnd === false)

  // 3. PATCH items 混排 + 指纹含块
  const merged = dp => [...dp.items.map(item => ({ id: item.id, groupId: item.groupId, orderIndex: item.orderIndex, pageBreakBefore: item.pageBreakBefore })),
    ...dp.blocks.map(block => ({ id: block.id, groupId: `block:${block.id}`, orderIndex: block.orderIndex, pageBreakBefore: block.pageBreakBefore }))]
    .sort((a, b) => a.orderIndex - b.orderIndex)
  const fp = draftEditFingerprint({ ...second.draftPaper, items: merged(second.draftPaper) })
  const groupsOnlyFp = draftEditFingerprint({ ...second.draftPaper, items: second.draftPaper.items })
  try {
    store.updateDraftPaper('u1', draftId, { expectedFingerprint: groupsOnlyFp, items: [] })
    assert('a fingerprint that ignores blocks is rejected (409)', false)
  } catch (error) { assert('a fingerprint that ignores blocks is rejected (409)', error?.code === 'DRAFT_EDIT_CONFLICT', String(error?.message)) }
  const reordered = store.updateDraftPaper('u1', draftId, {
    expectedFingerprint: fp,
    items: [{ id: 'draft-item-b' }, { id: b1.id, pageBreakBefore: true }, { id: 'draft-item-a' }, { id: b2 }],
  })
  assert('PATCH items reorders groups and blocks together',
    JSON.stringify(orderOf(reordered)) === JSON.stringify(['draft-item-b', b1.id, 'draft-item-a', b2]), JSON.stringify(orderOf(reordered)))
  assert('PATCH items sets pageBreakBefore on a block', reordered.blocks.find(block => block.id === b1.id)?.pageBreakBefore === true)

  // 4. 软删 + 同 id 恢复
  const removed = store.deleteDraftPaperBlock('u1', draftId, b1.id)
  assert('delete hides the block and renumbers', removed.draftPaper.blocks.every(block => block.id !== b1.id)
    && JSON.stringify(orderOf(removed.draftPaper)) === JSON.stringify(['draft-item-b', 'draft-item-a', b2]), JSON.stringify(orderOf(removed.draftPaper)))
  assert('delete reports where the block was', removed.removed?.blockId === b1.id && removed.removed.orderIndex === 2 && removed.removed.pageBreakBefore === true, JSON.stringify(removed.removed))
  throws('deleting it again is not found', () => store.deleteDraftPaperBlock('u1', draftId, b1.id), /Draft item not found/)
  const restored = store.restoreDraftPaperBlock('u1', draftId, b1.id, {})
  assert('restore brings back the same id at its old place with its page break',
    JSON.stringify(orderOf(restored.draftPaper)) === JSON.stringify(['draft-item-b', b1.id, 'draft-item-a', b2])
    && restored.draftPaper.blocks.find(block => block.id === b1.id)?.pageBreakBefore === true, JSON.stringify(orderOf(restored.draftPaper)))
  throws('restoring a live block is not found', () => store.restoreDraftPaperBlock('u1', draftId, b1.id, {}), /Draft item not found/)

  // 5. 改内容（移除已下线的题）+ 校验
  const patched = store.patchDraftPaperBlock('u1', draftId, b1.id, { payload: { itemIds: [ID(1), ID(2)], answersAtEnd: true } })
  assert('patch payload drops the offline item', patched.draftPaper.blocks.find(block => block.id === b1.id)?.view.offlineCount === 0)
  throws('unknown kind is rejected', () => store.addDraftPaperBlock('u1', draftId, { kind: 'nope', payload: {} }), /不认识的块/)
  throws('bad item id is rejected', () => store.addDraftPaperBlock('u1', draftId, { kind: 'grammar-single-blank', payload: { itemIds: ['x'] } }), /题目 id 无效/)
  throws('empty block is rejected', () => store.addDraftPaperBlock('u1', draftId, { kind: 'grammar-single-blank', payload: { itemIds: [] } }), /至少要一道题/)
  throws('more than 50 is rejected', () => store.addDraftPaperBlock('u1', draftId, { kind: 'grammar-single-blank', payload: { itemIds: Array.from({ length: 51 }, (_, i) => ID(100 + i)) } }), /最多 50/)
  throws('malformed block id is not found', () => store.deleteDraftPaperBlock('u1', draftId, 'draft-item-a'), /Draft item not found/)

  // 6. 归属
  throws('another user cannot add to this draft', () => store.addDraftPaperBlock('u2', draftId, { kind: 'grammar-single-blank', payload: { itemIds: [ID(1)] } }), /Draft paper not found/)
  throws('another user cannot delete this block', () => store.deleteDraftPaperBlock('u2', draftId, b1.id), /Draft paper not found/)
  assert('another user does not see the draft', store.listDraftPapers('u2').length === 0)

  // 7. 只读库没有块表（新部署后还没写过）时列表照常
  const db2Path = path.join(tempRoot, 'legacy.sqlite')
  const legacy = new DatabaseSync(db2Path)
  ensureUserDatabaseShape(legacy)
  legacy.exec('DROP TABLE draft_paper_blocks')
  legacy.prepare("INSERT INTO draft_papers (id, user_id, title) VALUES ('d-old', 'u9', '旧卷')").run()
  legacy.close()
  const legacyStore = createDraftPaperStore({
    exportDir: tempRoot, getPrintReadyByGroupId: () => new Map(), getQuestionGroupDetail: () => null, groupTypeLabels: {},
    isGroupPrintReady: () => ({ ok: false }), openDatabase: () => ({ close() {} }),
    openUserDatabase: ({ readOnly = false } = {}) => new DatabaseSync(db2Path, { readOnly }),
    paperAssetsDir: tempRoot, rootDir: tempRoot, selectQuestionGroupCards: () => [],
  })
  const legacyList = legacyStore.listDraftPapers('u9')
  assert('read-only list works without the blocks table', legacyList.length === 1 && legacyList[0].title === '旧卷', JSON.stringify(legacyList))
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
