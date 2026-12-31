#!/usr/bin/env node
// 草稿卷撤销重做栈（app/src/features/draft-paper/draftHistory.ts，BUB-467）：纯逻辑，经 Vite SSR 载入。
// 查：记一步清重做；栈深 50；撤销 / 重做互转；失败放回；反向意图（移动、移除、加题、换篇、内容块键）；按题型排稳定。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
function assert(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

const vite = await createServer({ root: path.join(rootDir, 'app'), logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' })
try {
  const h = await vite.ssrLoadModule('/src/features/draft-paper/draftHistory.ts')
  const L = (...keys) => keys.map(k => ({ key: k.replace('|', ''), pageBreakBefore: k.endsWith('|') }))
  const move = (label, before, after) => ({ kind: 'layout', label, before: L(...before), after: L(...after) })

  const history = new h.DraftHistory()
  let notified = 0
  history.subscribe(() => { notified += 1 })
  assert('empty history cannot undo or redo', !history.getState().canUndo && !history.getState().canRedo && history.undo() === null && history.redo() === null)
  const s1 = move('下移 阅读 A', ['a', 'b', 'c'], ['b', 'a', 'c'])
  const s2 = { kind: 'remove', label: '移除 完形', key: 'c', orderIndex: 3, pageBreakBefore: true }
  history.record(s1)
  history.record(s2)
  assert('record notifies and labels the top', notified === 2 && history.getState().undoLabel === '移除 完形')
  assert('undo returns the latest step', history.undo() === s2 && history.getState().redoLabel === '移除 完形' && history.getState().canUndo)
  assert('redo returns it back', history.redo() === s2 && !history.getState().canRedo)
  history.undo()
  history.record({ kind: 'add', label: '加入 七选五', key: 'g7', orderIndex: 3, pageBreakBefore: false })
  assert('a new step clears redo', !history.getState().canRedo && history.getState().undoLabel === '加入 七选五')

  // 失败放回
  const top = history.undo()
  history.restore('undo', top)
  assert('failed undo puts the step back on the undo stack', history.getState().undoLabel === '加入 七选五' && !history.getState().canRedo)
  history.undo()
  const re = history.redo()
  history.restore('redo', re)
  assert('failed redo puts the step back on the redo stack', history.getState().redoLabel === '加入 七选五' && history.getState().undoLabel === '下移 阅读 A')

  // 栈深
  const deep = new h.DraftHistory()
  for (let i = 0; i < 60; i += 1) deep.record({ kind: 'remove', label: `移除 ${i}`, key: `g${i}`, orderIndex: 1, pageBreakBefore: false })
  let count = 0
  while (deep.undo()) count += 1
  assert('stack keeps the latest 50 steps', count === 50 && deep.getState().redoLabel === '移除 10', `${count} ${deep.getState().redoLabel}`)
  assert('limit constant is 50', h.DRAFT_HISTORY_LIMIT === 50)

  // 连续移除计数（提示条一次放回）
  const rm = new h.DraftHistory()
  rm.record(s1)
  rm.record({ kind: 'remove', label: '移除 x', key: 'x', orderIndex: 1, pageBreakBefore: false })
  rm.record({ kind: 'remove', label: '移除 y', key: 'y', orderIndex: 1, pageBreakBefore: false })
  assert('topRemovals counts the consecutive removals on top', rm.topRemovals() === 2)
  rm.clear()
  assert('clear empties both stacks', !rm.getState().canUndo && !rm.getState().canRedo)

  // 反向意图
  const inv = h.inverse(s1)
  assert('undo of a move restores the before layout', inv.kind === 'layout' && h.sameLayout(inv.to, L('a', 'b', 'c')) && h.sameLayout(inv.expectFrom, L('b', 'a', 'c')))
  assert('redo of a move goes to the after layout', h.sameLayout(h.forward(s1).to, L('b', 'a', 'c')))
  const invRemove = h.inverse(s2)
  assert('undo of a removal restores at the old place with the old page break', invRemove.kind === 'restore' && invRemove.key === 'c' && invRemove.orderIndex === 3 && invRemove.pageBreakBefore === true)
  assert('redo of a removal removes the same key', h.forward(s2).kind === 'remove' && h.forward(s2).key === 'c')
  const add = { kind: 'add', label: '加入', key: 'block:b1', orderIndex: 2, pageBreakBefore: false }
  assert('undo of an add removes it (block keys too)', h.inverse(add).kind === 'remove' && h.inverse(add).key === 'block:b1')
  assert('redo of an add restores it in place', h.forward(add).kind === 'restore' && h.forward(add).orderIndex === 2)
  const swap = { kind: 'replace', label: '换篇', fromKey: 'g1', toKey: 'g2' }
  assert('undo of a swap swaps back', h.inverse(swap).fromKey === 'g2' && h.inverse(swap).toKey === 'g1')
  assert('page-break toggles are layout steps', h.inverse(move('分页', ['a', 'b'], ['a', 'b|'])).to[1].pageBreakBefore === false)
  assert('block key helpers', h.blockKey('x') === 'block:x' && h.isBlockKey('block:x') && h.blockIdOf('block:x') === 'x' && h.blockIdOf('g1') === null)
  assert('announce text', h.announce('undo', s1) === '已撤销：下移 阅读 A' && h.announce('redo', s2) === '已重做：移除 完形')

  // 按题型排
  const entries = [
    { key: 'w', type: 'writing' }, { key: 'r1', type: 'reading' }, { key: 'l', type: 'listening' },
    { key: 'gb', type: 'block:grammar-single-blank' }, { key: 'o', type: 'other' }, { key: 'gc', type: 'grammar_cloze' },
    { key: 'r2', type: 'reading' }, { key: 'c', type: 'cloze' }, { key: 's', type: 'seven_choices' }, { key: 'cw', type: 'continuation' },
  ]
  const sorted = h.sortByTypeOrder(entries, e => h.typeRank(e.type)).map(e => e.key).join()
  assert('sort by type follows the exam order, stable within a type, unknown last', sorted === 'l,r1,r2,s,c,gc,gb,w,cw,o', sorted)
} finally {
  await vite.close()
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
