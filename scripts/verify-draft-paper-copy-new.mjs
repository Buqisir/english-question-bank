#!/usr/bin/env node
// 草稿卷第二轮线程 3（BUB-467）：卷名旁菜单「新建空白卷」「复制一份」的存储层。
// 真 ensureUserDatabaseShape + 真 store，临时库，不碰题库：题组行直接写进用户库。
// 查：新卷成当前卷、纸型沿用；复制带设置列、题组顺序和分页、id 全新、卷名「副本 / 副本 2」；
// 原卷不变；别人的卷和删了的卷 404 同一句；有内容块表时只带没移除的块。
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
const { ensureUserDatabaseShape } = await import(path.join(rootDir, 'server/api.mjs'))

const tempRoot = mkdtempSync(path.join(tmpdir(), 'eqb-verify-draft-copy-'))
const userDbPath = path.join(tempRoot, 'user-data.sqlite')

try {
  const boot = new DatabaseSync(userDbPath)
  ensureUserDatabaseShape(boot)
  boot.close()
  const openUserDatabase = ({ readOnly = false } = {}) => {
    const db = new DatabaseSync(userDbPath, { readOnly })
    db.exec('PRAGMA foreign_keys = ON')
    return db
  }
  const raw = () => openUserDatabase()
  const store = createDraftPaperStore({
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

  // 1. 新建空白卷：成当前卷；纸型沿用最近一份；卷名默认「MMDD 英语草稿卷」，给了就用给的
  const first = store.createBlankDraftPaper('u1', {})
  assert('blank draft created with default title', /^\d{4} 英语草稿卷$/.test(first.title), first.title)
  assert('blank draft is current', store.getCurrentDraftPaperRow(raw(), 'u1')?.id === first.id)
  let db = raw()
  db.prepare("UPDATE draft_papers SET print_form = 'a3', student_label = '高三 2 班' WHERE id = ?").run(first.id)
  // 题组行直接写进用户库（题库是假件）：三组，第二组前置分页
  const insert = db.prepare('INSERT INTO draft_paper_items (id, draft_paper_id, group_id, source_paper_id, order_index, page_break_before) VALUES (?, ?, ?, ?, ?, ?)')
  insert.run('draft-item-a', first.id, 'g-a', 'p1', 1, 0)
  insert.run('draft-item-b', first.id, 'g-b', 'p1', 2, 1)
  insert.run('draft-item-c', first.id, 'g-c', 'p2', 3, 0)
  db.close()
  const named = store.createBlankDraftPaper('u1', { title: '  周测  ' })
  assert('blank draft takes the given title (trimmed)', named.title === '周测', named.title)
  db = raw()
  const namedRow = db.prepare('SELECT print_form, current_marker FROM draft_papers WHERE id = ?').get(named.id)
  const firstRow = db.prepare('SELECT current_marker FROM draft_papers WHERE id = ?').get(first.id)
  db.close()
  assert('new blank draft inherits the most recent print form', namedRow.print_form === 'a3', namedRow.print_form)
  assert('only the new blank draft is current', namedRow.current_marker === 1 && firstRow.current_marker === 0)
  assert('blank draft has no items', named.items.length === 0)

  // 2. 复制一份
  db = raw()
  db.prepare("UPDATE draft_papers SET title = '期中卷', print_form = 'a4' WHERE id = ?").run(first.id)
  db.close()
  const copy = store.copyDraftPaper('u1', first.id)
  assert('copy gets a fresh id', copy.id !== first.id && /^draft-paper-/.test(copy.id))
  assert('copy title is 「X 副本」', copy.title === '期中卷 副本', copy.title)
  db = raw()
  const copyRow = db.prepare('SELECT * FROM draft_papers WHERE id = ?').get(copy.id)
  const copyItems = db.prepare('SELECT * FROM draft_paper_items WHERE draft_paper_id = ? ORDER BY order_index').all(copy.id)
  const sourceItems = db.prepare('SELECT * FROM draft_paper_items WHERE draft_paper_id = ? ORDER BY order_index').all(first.id)
  db.close()
  assert('copy carries settings columns (student label, print form)', copyRow.student_label === '高三 2 班' && copyRow.print_form === 'a4')
  assert('copy is the current draft', copyRow.current_marker === 1 && store.getCurrentDraftPaperRow(raw(), 'u1')?.id === copy.id)
  assert('copy keeps group order', copyItems.map(r => r.group_id).join() === 'g-a,g-b,g-c', copyItems.map(r => r.group_id).join())
  assert('copy keeps page breaks', copyItems.map(r => r.page_break_before).join() === '0,1,0')
  assert('copy keeps source paper ids', copyItems.map(r => r.source_paper_id).join() === 'p1,p1,p2')
  assert('copy items get fresh ids', copyItems.every(r => /^draft-item-/.test(r.id) && !sourceItems.some(s => s.id === r.id)))
  assert('source draft untouched', sourceItems.length === 3 && sourceItems.map(r => r.id).join() === 'draft-item-a,draft-item-b,draft-item-c')
  const copy2 = store.copyDraftPaper('u1', first.id)
  assert('second copy is 「X 副本 2」', copy2.title === '期中卷 副本 2', copy2.title)
  const copyOfCopy = store.copyDraftPaper('u1', copy.id)
  assert('copy of a copy is 「X 副本 副本」', copyOfCopy.title === '期中卷 副本 副本', copyOfCopy.title)

  // 3. 归属：别人的卷、删了的卷、不存在的卷都是同一句 not found
  throws("copying another user's draft says not found", () => store.copyDraftPaper('u2', first.id), /^Draft paper not found$/)
  db = raw()
  db.prepare("UPDATE draft_papers SET status = 'deleted' WHERE id = ?").run(copy2.id)
  db.close()
  throws('copying a deleted draft says not found', () => store.copyDraftPaper('u1', copy2.id), /^Draft paper not found$/)
  throws('copying a missing draft says not found', () => store.copyDraftPaper('u1', 'draft-paper-nope'), /^Draft paper not found$/)
  assert('failed copy leaves no extra draft and keeps current', (() => {
    const d = raw()
    const count = d.prepare("SELECT COUNT(*) AS n FROM draft_papers WHERE user_id = 'u1'").get().n
    const current = d.prepare("SELECT id FROM draft_papers WHERE user_id = 'u1' AND current_marker = 1").all()
    d.close()
    return count === 5 && current.length === 1 && current[0].id === copyOfCopy.id
  })())

  // 4. 内容块（语法单空块线程的表；本分支没有时这里自己建同样的表）：只带没移除的块，id 全新，顺序和分页照旧
  db = raw()
  const hasBlocks = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'draft_paper_blocks'").get()
  if (!hasBlocks) db.exec(`
    CREATE TABLE draft_paper_blocks (
      id TEXT PRIMARY KEY,
      draft_paper_id TEXT NOT NULL REFERENCES draft_papers(id) ON DELETE CASCADE,
      order_index INTEGER NOT NULL DEFAULT 0,
      page_break_before INTEGER NOT NULL DEFAULT 0 CHECK (page_break_before IN (0, 1)),
      kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      removed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
  const blockInsert = db.prepare('INSERT INTO draft_paper_blocks (id, draft_paper_id, order_index, page_break_before, kind, payload_json, removed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
  blockInsert.run('draft-block-live', first.id, 4, 1, 'grammar-single-blank', '{"itemIds":["x"]}', null)
  blockInsert.run('draft-block-gone', first.id, 5, 0, 'grammar-single-blank', '{"itemIds":["y"]}', '2026-12-10 00:00:00')
  db.close()
  // 有内容块表、但本分支的 store 不读它（块的读写在语法单空块线程）；这里只看复制有没有带对行
  let blockCopy
  try { blockCopy = store.copyDraftPaper('u1', first.id) } catch (error) { assert('copy with blocks table succeeds', false, String(error?.message)) }
  if (blockCopy) {
    db = raw()
    const blocks = db.prepare('SELECT * FROM draft_paper_blocks WHERE draft_paper_id = ?').all(blockCopy.id)
    db.close()
    assert('copy carries only live blocks', blocks.length === 1 && blocks[0].payload_json === '{"itemIds":["x"]}', JSON.stringify(blocks))
    assert('copied block keeps order and page break, fresh id', blocks[0]?.order_index === 4 && blocks[0]?.page_break_before === 1
      && blocks[0]?.id !== 'draft-block-live' && /^draft-block-/.test(blocks[0]?.id ?? ''))
  }

  // 新建空白卷重名加序号（Fable 第一轮验收 4）：卷名菜单里不出两条同名
  const again = store.createBlankDraftPaper('u1', { title: '周测' })
  const third = store.createBlankDraftPaper('u1', { title: '周测' })
  assert('a second blank draft with a taken name gets 「周测 2」', again.title === '周测 2', again.title)
  assert('a third gets 「周测 3」', third.title === '周测 3', third.title)
  const defaultOne = store.createBlankDraftPaper('u1')
  const defaultTwo = store.createBlankDraftPaper('u1')
  assert('the default name is numbered too when taken', defaultTwo.title === `${defaultOne.title} 2`, `${defaultOne.title} / ${defaultTwo.title}`)
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
