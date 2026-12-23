#!/usr/bin/env node
// 草稿保存模块（app/src/features/draft-paper/draftSession.ts，BUB-628）：纯逻辑，经 Vite SSR 载入，配一个假服务器，不开浏览器。
// 查：打开（先等 App 的写、读到一半换走就丢掉）；写入排队（一笔没成功不堵后面、会话结束不算出错、走 App 的总队列）；
// 改题组表的闸门（没搬进来的同时只一笔，排序在路上可以接）；移动合并、排在移除前后都不丢、带编辑指纹不硬套；移除还在路上就撤销；待核实时压着、核实完接着发；换草稿（旧的在后台落库
// 并通知 App、不动新的一份、换不过去留在原来那份并先核实）；搬进模块的每种改动（卷名、学生姓名、纸张、前置分页、移动、移除、放回）×
// 正常 / 回信丢失 / 没送到 / 被拒 / 重新读也失败；随机连按、随机丢回信、随机换草稿，画面始终等于服务器，没有一笔不声不响地丢。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { draftEditFingerprint } from '../shared/draftEditFingerprint.mjs'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
async function check(name, run) {
  try { await run(); passed += 1; console.log(`PASS ${name}`) } catch (error) { failed += 1; console.error(`FAIL ${name}\n  ${error.message}`) }
}
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const draft = (id, title = id, extra = {}) => ({ id, title, items: [], ...extra })
// 假服务器：每份草稿两组（可加），写入照服务器的规矩落库：移出后重新编号，放回的拿新 id，指纹对不上回 409。net(op) 决定这一次的命运：
// ok 正常；lost 存上了但没有回信；undelivered 没送到；refused 400 没动；gone 404 没动；down 读不到（只用于读）；ended 发到一半退出登录。
function fakeServer(net = () => 'ok', groups = 2) {
  let restored = 0
  const renumber = (items) => items.map((entry, index) => ({ ...entry, orderIndex: index + 1 }))
  const item = (id, n) => ({ id: `${id}-item-${n}`, groupId: `${id}-g${n}`, orderIndex: n, pageBreakBefore: false })
  const drafts = new Map(['A', 'B', 'C'].map((id) => [id, { id, title: `Draft ${id}`, studentLabel: null, printForm: 'a4', items: Array.from({ length: groups }, (_, n) => item(id, n + 1)) }]))
  const calls = []
  const reply = async (op, apply, id) => {
    const fate = net(op)
    calls.push(op)
    await settle()
    if (fate === 'ended') throw new DOMException('ended', 'AbortError')
    if (fate === 'refused') throw Object.assign(new Error('400'), { status: 400 })
    if (fate === 'gone') throw Object.assign(new Error('404'), { status: 404 })
    if (fate === 'undelivered' || fate === 'down') throw Object.assign(new Error('network'), { status: 0 })
    apply?.()
    if (fate === 'lost') throw Object.assign(new Error('lost reply'), { status: 502 })
    return structuredClone(drafts.get(id))
  }
  return {
    drafts, calls,
    transport: {
      read: (id) => reply('read', null, id),
      update: (id, input) => reply('update', () => {
        const { items, expectedFingerprint, ...fields } = input
        const now = drafts.get(id)
        if (items && (expectedFingerprint !== draftEditFingerprint(now) || items.length !== now.items.length)) throw Object.assign(new Error('409'), { status: 409 })
        const next = { ...now, ...fields, items: items ? renumber(items.map((entry) => ({ ...now.items.find(({ id: known }) => known === entry.id), ...entry }))) : now.items }
        next.title = next.title.trim()
        next.studentLabel = (next.studentLabel || '').trim() || null
        drafts.set(id, next)
      }, id),
      patchItem: (id, itemId, input) => reply('patchItem', () => {
        const d = drafts.get(id)
        drafts.set(id, { ...d, items: d.items.map((entry) => (entry.id === itemId ? { ...entry, ...input } : entry)) })
      }, id),
      removeItem: (id, itemId) => reply('removeItem', () => {
        const d = drafts.get(id)
        if (!d.items.some((entry) => entry.id === itemId)) throw Object.assign(new Error('404'), { status: 404 })
        drafts.set(id, { ...d, items: renumber(d.items.filter((entry) => entry.id !== itemId)) })
      }, id),
      restoreItem: (id, { groupId, orderIndex, pageBreakBefore }) => reply('restoreItem', () => {
        const d = drafts.get(id)
        if (d.items.some((entry) => entry.groupId === groupId)) throw Object.assign(new Error('409'), { status: 409 })
        const items = [...d.items]
        items.splice(orderIndex - 1, 0, { id: `restored-${restored += 1}`, groupId, orderIndex, pageBreakBefore })
        drafts.set(id, { ...d, items: renumber(items) })
      }, id),
    },
  }
}
const noNetwork = { read: async () => { throw new Error('unexpected read') }, update: async () => { throw new Error('unexpected update') }, patchItem: async () => { throw new Error('unexpected patch') } }

// 自己的依赖缓存：这份设置和开页面的检查不一样，共用 app/node_modules/.vite 会把它们正在用的依赖换掉，那边的页面就收到 504 白屏。
const cacheDir = mkdtempSync(path.join(tmpdir(), 'eqb-draft-session-vite-'))
const vite = await createServer({ root: path.join(rootDir, 'app'), cacheDir, logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' })
try {
  const { applyEdits, DraftSession } = await vite.ssrLoadModule('/src/features/draft-paper/draftSession.ts')
  const loadHooks = (read, log = []) => ({ read, opened: (d) => log.push(`opened ${d.id}`), failed: (e) => log.push(`failed ${e.message}`) })
  async function opened(id = 'A') {
    const session = new DraftSession(noNetwork)
    await session.load(id, loadHooks(async () => draft(id)))
    return session
  }
  const viewOf = (session, host = {}) => session.at(session.getState().generation, host)
  function switchHooks(read, log) {
    return {
      read,
      opened: (d) => log.push(`opened ${d.id}`),
      failed: (e) => log.push(`failed ${e.message}`),
      verified: (d) => log.push(`verified ${d.title}`),
      unverified: (retry) => { log.push('unverified'); log.retry = retry },
    }
  }

  // ——打开——
  await check('the first open waits for the app write queue, later opens do not', async () => {
    const session = new DraftSession(noNetwork)
    const gate = defer()
    const log = []
    let reads = 0
    let waits = 0
    const hooks = { ...loadHooks(async () => { reads += 1; return draft('A') }, log), waitFirst: () => { waits += 1; return gate.promise } }
    const loading = session.load('A', hooks)
    await settle()
    assert.equal(reads, 0)
    gate.resolve()
    await loading
    assert.deepEqual([reads, waits, session.confirmed.id, session.getState().draft.id], [1, 1, 'A', 'A'])
    assert.deepEqual(log, ['opened A'])
    await session.load('B', { ...loadHooks(async () => draft('B')), waitFirst: hooks.waitFirst })
    assert.equal(waits, 1)
  })
  await check('a read that comes back after another open is dropped, success or failure', async () => {
    for (const outcome of ['resolve', 'reject']) {
      const session = new DraftSession(noNetwork)
      const slow = defer()
      const log = []
      const first = session.load('A', loadHooks(() => slow.promise, log))
      await settle()
      await session.load('B', loadHooks(async () => draft('B'), log))
      if (outcome === 'resolve') slow.resolve(draft('A')); else slow.reject(new Error('late'))
      await first
      assert.deepEqual(log, ['opened B'])
      assert.equal(session.getState().draft.id, 'B')
    }
  })
  await check('a failed open reports the error; invalidate() silences it', async () => {
    const session = new DraftSession(noNetwork)
    const log = []
    await session.load('A', loadHooks(async () => { throw new Error('down') }, log))
    assert.deepEqual(log, ['failed down'])
    const slow = defer()
    const loading = session.load('A', loadHooks(() => slow.promise, log))
    await settle()
    session.invalidate()
    slow.reject(new Error('after unmount'))
    await loading
    assert.deepEqual(log, ['failed down'])
  })
  await check('opened() runs in the same tick as the state change', async () => {
    const session = new DraftSession(noNetwork)
    const seen = []
    session.subscribe(() => { if (session.getState().draft) queueMicrotask(() => seen.push('microtask')) })
    await session.load('A', { ...loadHooks(async () => draft('A')), opened: () => seen.push('opened') })
    assert.equal(seen[0], 'opened')
  })

  // ——排队——
  await check('writes run one after another; a failure reaches its caller and does not block the next', async () => {
    const session = await opened()
    const view = viewOf(session)
    const gate = defer()
    const log = []
    const first = view.saveLayout('A', async () => { log.push('1'); await gate.promise; throw new Error('no') })
    view.submit({ kind: 'title', value: 'T' }, { started: () => log.push('2'), finished: ({ status }) => log.push(status) })
    await settle()
    assert.deepEqual(log, ['1'])
    gate.resolve()
    await assert.rejects(first, /no/)
    await session.settled('A')
    assert.deepEqual(log, ['1', '2', 'unknown'])
  })
  await check('an ended login session (AbortError) is not an error for the caller', async () => {
    const session = await opened()
    await viewOf(session, { runWrite: async () => { throw new DOMException('ended', 'AbortError') } }).saveLayout('A', async () => {})
    assert.equal(session.getState().layoutSaves, 0)
  })
  await check('writes go through the app queue when there is one', async () => {
    const session = await opened()
    let app = Promise.resolve()
    const gate = defer()
    const log = []
    app = gate.promise.then(() => log.push('app'))
    const done = viewOf(session, { runWrite: (write) => (app = app.then(write)) }).saveLayout('A', async () => { log.push('ours') })
    await settle()
    assert.deepEqual(log, [])
    gate.resolve()
    await done
    assert.deepEqual(log, ['app', 'ours'])
  })
  await check('settled(id) waits for the last write of that draft, even a failed one', async () => {
    const session = await opened()
    const gate = defer()
    const write = viewOf(session).saveLayout('A', async () => { await gate.promise; throw new Error('no') })
    write.catch(() => {})
    let done = false
    const waiting = session.settled('A').then(() => { done = true })
    await session.settled('B')
    assert.equal(done, false)
    gate.resolve()
    await waiting
  })

  // ——闸门——
  // 一笔排序在路上：发出去以后等 gate 才回话。
  async function withOrderInFlight() {
    const gate = defer()
    const server = fakeServer()
    const { update } = server.transport
    server.transport.update = async (...args) => { await gate.promise; return update(...args) }
    const session = await sessionOn(server)
    viewOf(session).submit({ kind: 'order', keys: ['A-g2', 'A-g1'] }, { finished: () => {} })
    await settle()
    return { gate, server, session }
  }
  await check('one edit outside the module at a time: a second one is refused while it is in flight', async () => {
    const session = await opened()
    const view = viewOf(session)
    const gate = defer()
    const ran = []
    const first = view.saveLayout('A', async () => { ran.push('edit'); await gate.promise })
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves], ['edit', 1])
    await view.saveLayout('A', async () => { ran.push('edit 2') })
    gate.resolve()
    await first
    assert.deepEqual(ran, ['edit'])
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves], [null, 0])
  })
  await check('an edit joins behind an order in flight and keeps the slot when the order lands first', async () => {
    const { gate, session } = await withOrderInFlight()
    const edit = defer()
    const second = viewOf(session).saveLayout('A', () => edit.promise)
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves], ['edit', 2])
    gate.resolve()
    await settle()
    await settle()
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves, session.confirmed.items.map((i) => i.groupId)], ['edit', 1, ['A-g2', 'A-g1']])
    edit.resolve()
    await second
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves], [null, 0])
  })
  await check('while a result is unknown nothing new is taken, and what was queued is held and sent once it is verified', async () => {
    const { gate, session } = await withOrderInFlight()
    const view = viewOf(session)
    const ran = []
    const queued = view.saveLayout('A', async () => { ran.push('queued') })
    session.setUncertain(true)
    gate.resolve()
    await settle()
    await settle()
    await view.saveLayout('A', async () => { ran.push('new') })
    await settle()
    assert.deepEqual([ran.slice(), session.layoutOwner, session.getState().layoutSaves], [[], 'edit', 1])
    session.setUncertain(false)
    await queued
    assert.deepEqual([ran, session.layoutOwner, session.getState().layoutSaves], [['queued'], null, 0])
  })
  await check('a save held for verification is dropped, not stuck, when the draft is switched', async () => {
    const { gate, session } = await withOrderInFlight()
    const ran = []
    const queued = viewOf(session).saveLayout('A', async () => { ran.push('queued') })
    session.setUncertain(true)
    gate.resolve()
    await settle()
    await settle()
    await session.switchTo('B', switchHooks(async (id) => draft(id), []))
    await queued
    assert.deepEqual([ran, session.getState().layoutSaves, session.uncertain], [[], 0, false])
  })

  // ——搬进模块的改动——
  const EDITS = {
    title: { edit: { kind: 'title', value: ' New title ' }, shown: (d) => d.title.trim(), after: 'New title', before: 'Draft A' },
    studentLabel: { edit: { kind: 'studentLabel', value: 'Li' }, shown: (d) => d.studentLabel, after: 'Li', before: null },
    printForm: { edit: { kind: 'printForm', value: 'a3' }, shown: (d) => d.printForm, after: 'a3', before: 'a4' },
    pageBreak: { edit: { kind: 'pageBreak', key: 'A-g2', value: true }, shown: (d) => d.items[1].pageBreakBefore, after: true, before: false },
  }
  async function sessionOn(server) {
    const session = new DraftSession(server.transport)
    await session.load('A', loadHooks(async () => structuredClone(server.drafts.get('A'))))
    return session
  }
  const keysOf = (d) => d.items.map((entry) => entry.groupId).join(' ')
  Object.assign(EDITS, {
    order: { edit: { kind: 'order', keys: ['A-g2', 'A-g1'] }, shown: keysOf, after: 'A-g2 A-g1', before: 'A-g1 A-g2' },
    remove: { edit: { kind: 'remove', key: 'A-g1' }, shown: keysOf, after: 'A-g2', before: 'A-g1 A-g2' },
    restore: { edit: { kind: 'restore', key: 'X', orderIndex: 2, pageBreakBefore: true, item: { id: 'restoring', groupId: 'X' } }, shown: keysOf, after: 'A-g1 X A-g2', before: 'A-g1 A-g2' },
  })
  // 一次改动，等它有结果。fates 是写和读各自的命运。
  async function runEdit(edit, write, read = 'ok') {
    const server = fakeServer((op) => (op === 'read' ? server.readFate : write))
    server.readFate = read
    const session = await sessionOn(server)
    const results = []
    const told = []
    const seen = []
    const view = viewOf(session, { onDraftChanged: (d) => told.push(d) })
    assert.equal(view.submit(edit, { started: () => seen.push('started'), finished: (result) => results.push(result) }), true)
    return { server, session, results, told, seen, view }
  }
  const outcomes = [
    // [场景, 写, 读, 结果, 服务器存上了没有]
    ['a normal reply', 'ok', 'ok', 'saved', true],
    ['a lost reply', 'lost', 'ok', 'saved', true],
    ['a request that never arrived', 'undelivered', 'ok', 'failed', false],
    ['a refusal', 'refused', 'ok', 'failed', false],
    ['a lost reply and a failed re-read', 'lost', 'down', 'unknown', true],
    ['a request that never arrived and a failed re-read', 'undelivered', 'down', 'unknown', false],
  ]
  for (const [name, { edit, shown, after, before }] of Object.entries(EDITS)) {
    const layout = ['pageBreak', 'order', 'remove', 'restore'].includes(name)
    for (const [scene, write, read, status, landed] of outcomes) {
      await check(`${name}: ${scene} is ${status}`, async () => {
        const { server, session, results, told, seen } = await runEdit(edit, write, read)
        // 点下的同一刻眼前就是新的，确认稿还是旧的。
        assert.deepEqual([shown(session.shown), shown(session.confirmed), session.getState().layoutSaves], [after, before, layout ? 1 : 0])
        assert.deepEqual(shown(applyEdits(session.getState().draft, session.getState().pending)), after)
        await session.settled('A')
        assert.deepEqual(results.map((result) => result.status), [status])
        assert.equal(shown(server.drafts.get('A')), landed ? after : before)
        assert.equal(server.calls.filter((op) => op === 'read').length, write === 'ok' || write === 'refused' ? 0 : 1)
        assert.equal(session.getState().layoutSaves, 0)
        assert.equal(session.layoutOwner, null)
        if (status !== 'unknown') {
          assert.deepEqual([shown(session.shown), session.getState().pending.length, session.uncertain], [landed ? after : before, 0, false])
          assert.equal(told.length, write === 'refused' ? 0 : 1)
          assert.deepEqual(seen, ['started'])
          return
        }
        // 说不准：改动留在眼前；再读不到还是说不准；读到了就按服务器的说。
        assert.deepEqual([shown(session.shown), session.uncertain, told.length], [after, true, 0])
        await session.verify()
        assert.deepEqual([results.map((result) => result.status), session.uncertain], [['unknown', 'unknown'], true])
        server.readFate = 'ok'
        await session.verify()
        assert.equal(results.at(-1).status, landed ? 'saved' : 'failed')
        assert.deepEqual([shown(session.shown), session.getState().pending.length, session.uncertain, told.length], [landed ? after : before, 0, false, 1])
        assert.deepEqual(seen, ['started'])
      })
    }
  }
  await check('408 may have landed: it is read back, not reported as a refusal', async () => {
    const server = fakeServer()
    const { update } = server.transport
    server.transport.update = async (...args) => { await update(...args); throw Object.assign(new Error('408'), { status: 408 }) }
    const session = await sessionOn(server)
    const results = []
    viewOf(session).submit(EDITS.title.edit, { finished: (result) => results.push(result.status) })
    await session.settled('A')
    assert.deepEqual(results, ['saved'])
  })
  await check('404 means our copy is old: the draft is read again', async () => {
    const { session, results, server } = await runEdit(EDITS.pageBreak.edit, 'gone')
    server.drafts.set('A', { ...server.drafts.get('A'), title: 'Changed elsewhere', items: server.drafts.get('A').items.slice(0, 1) })
    await session.settled('A')
    assert.deepEqual([results.map(({ status }) => status), session.confirmed.title, session.confirmed.items.length], [['failed'], 'Changed elsewhere', 1])
  })
  await check('a page break finds its item by group when it is sent, and has nothing to send once the group is gone', async () => {
    const server = fakeServer()
    const session = await sessionOn(server)
    const view = viewOf(session)
    const statuses = []
    const first = view.saveLayout('A', async () => {
      const d = server.drafts.get('A')
      server.drafts.set('A', { ...d, items: [{ ...d.items[1], id: 'A-item-new' }] })
      view.accept(structuredClone(server.drafts.get('A')))
    }, 'order')
    view.submit({ kind: 'pageBreak', key: 'A-g2', value: true }, { finished: ({ status }) => statuses.push(status) })
    view.submit({ kind: 'pageBreak', key: 'A-g1', value: true }, { finished: ({ status }) => statuses.push(status) })
    await first
    await session.settled('A')
    assert.deepEqual([statuses, server.calls, server.drafts.get('A').items[0].pageBreakBefore], [['saved', 'saved'], ['patchItem'], true])
  })
  await check('page breaks may be pressed one after another; other edits of the item list wait until all have landed', async () => {
    const server = fakeServer()
    const session = await sessionOn(server)
    const view = viewOf(session)
    const log = []
    for (const [key, value] of [['A-g1', true], ['A-g2', true], ['A-g1', false]]) {
      view.submit({ kind: 'pageBreak', key, value }, { finished: () => log.push('saved') })
    }
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves, session.shown.items.map((i) => i.pageBreakBefore)], ['edit', 3, [false, true]])
    await view.saveLayout('A', async () => log.push('refused'))
    await session.settled('A')
    assert.deepEqual(log, ['saved', 'saved', 'saved'])
    assert.deepEqual(server.drafts.get('A').items.map((i) => i.pageBreakBefore), [false, true])
  })
  await check('edits queued behind an unknown one are held, stay on screen, and go out in order after it is verified', async () => {
    let first = true
    let readable = false
    const server = fakeServer((op) => (op === 'read' ? (readable ? 'ok' : 'down') : first ? (first = false, 'lost') : 'ok'))
    const session = await sessionOn(server)
    const view = viewOf(session)
    const log = []
    view.submit({ kind: 'title', value: 'T' }, { finished: ({ status }) => log.push(`title ${status}`) })
    view.submit({ kind: 'studentLabel', value: 'Li' }, { finished: ({ status }) => log.push(`student ${status}`) })
    view.submit({ kind: 'pageBreak', key: 'A-g2', value: true }, { finished: ({ status }) => log.push(`break ${status}`) })
    await session.settled('A')
    assert.deepEqual([log, server.calls], [['title unknown'], ['update', 'read']])
    // 待核实时又来一笔（卷名的 450ms 计时正好这时到）：也压着，不丢。
    assert.equal(view.submit({ kind: 'title', value: 'T2' }, { finished: ({ status }) => log.push(`title 2 ${status}`) }), true)
    await settle()
    assert.deepEqual(server.calls, ['update', 'read'])
    assert.deepEqual([session.shown.title, session.shown.studentLabel, session.shown.items[1].pageBreakBefore], ['T2', 'Li', true])
    readable = true
    await session.verify()
    await session.settled('A')
    assert.deepEqual(log, ['title unknown', 'title saved', 'student saved', 'break saved', 'title 2 saved'])
    assert.deepEqual([session.confirmed, session.getState().pending.length], [server.drafts.get('A'), 0])
  })
  await check('an edit pressed just before a switch is still stored and told to the app, without touching the new draft', async () => {
    const server = fakeServer()
    const session = await sessionOn(server)
    const told = []
    const seen = []
    const gate = defer()
    const view = viewOf(session, { onDraftChanged: (d) => told.push(d.id) })
    const slow = view.saveLayout('A', () => gate.promise)
    view.submit({ kind: 'title', value: 'T' }, { started: () => seen.push('started'), finished: () => seen.push('finished') })
    view.submit({ kind: 'pageBreak', key: 'A-g2', value: true }, { started: () => seen.push('started'), finished: () => seen.push('finished') })
    await settle()
    await session.switchTo('B', switchHooks(async (id) => structuredClone(server.drafts.get(id)), []))
    gate.resolve()
    await slow
    await session.settled('A')
    assert.deepEqual([server.drafts.get('A').title, server.drafts.get('A').items[1].pageBreakBefore], ['T', true])
    assert.deepEqual([told, seen, session.confirmed.id, session.getState().pending.length, session.getState().layoutSaves], [['A', 'A'], [], 'B', 0, 0])
  })
  await check('edits held for verification are also stored in the background after a switch', async () => {
    let first = true
    const server = fakeServer((op) => (op === 'read' ? 'down' : first ? (first = false, 'lost') : 'ok'))
    const session = await sessionOn(server)
    const view = viewOf(session)
    view.submit({ kind: 'title', value: 'T' }, { finished: () => {} })
    view.submit({ kind: 'studentLabel', value: 'Li' }, { finished: () => {} })
    await session.settled('A')
    assert.equal(session.uncertain, true)
    await session.switchTo('B', switchHooks(async (id) => structuredClone(server.drafts.get(id)), []))
    await session.settled('A')
    assert.deepEqual([server.drafts.get('A').title, server.drafts.get('A').studentLabel, session.uncertain], ['T', 'Li', false])
  })
  await check('a login session that ends takes the edit off the screen without an error', async () => {
    const server = fakeServer()
    const session = await sessionOn(server)
    const log = []
    viewOf(session, { runWrite: async () => { throw new DOMException('ended', 'AbortError') } })
      .submit(EDITS.pageBreak.edit, { finished: () => log.push('finished') })
    await settle()
    assert.deepEqual([log, session.getState().pending.length, session.getState().layoutSaves], [[], 0, 0])
  })
  for (const [name, { edit }] of Object.entries(EDITS)) {
    await check(`${name}: a login session that ends mid-request is not an error and is not re-read`, async () => {
      const server = fakeServer((op) => (op === 'read' ? 'ok' : 'ended'))
      const session = await sessionOn(server)
      const before = structuredClone(session.confirmed)
      const log = []
      viewOf(session).submit(edit, { started: () => log.push('started'), finished: () => log.push('finished') })
      await session.settled('A')
      await settle()
      const { draft: shown, pending, layoutSaves, uncertain } = session.getState()
      assert.deepEqual(log, ['started'])
      assert.deepEqual(server.calls.filter((op) => op === 'read'), [])
      assert.deepEqual([pending.length, layoutSaves, uncertain], [0, 0, false])
      assert.deepEqual([shown, session.shown], [before, before])
    })
  }

  // ——移动、移除、放回——
  const statusLog = (log, name) => ({ finished: ({ status }) => log.push(`${name} ${status}`) })
  const place = (d) => d.items.map((entry) => `${entry.groupId.slice(2)}${entry.pageBreakBefore ? '|' : ''}`).join(' ')
  // 工作台怎么按：移动时交的是眼前整份的先后；移除记下眼前的位置，撤销放回那里。
  const press = {
    move: (session, key, by, hooks) => {
      const keys = session.shown.items.map((entry) => entry.groupId)
      const at = keys.indexOf(key)
      keys.splice(at, 1)
      keys.splice(at + by, 0, key)
      viewOf(session).submit({ kind: 'order', keys }, hooks)
    },
    remove: (session, key, hooks) => {
      const at = session.shown.items.findIndex((entry) => entry.groupId === key)
      const item = session.shown.items[at]
      viewOf(session).submit({ kind: 'remove', key }, hooks)
      return { kind: 'restore', key, orderIndex: at + 1, pageBreakBefore: item.pageBreakBefore, item }
    },
  }
  await check('fast moves: one in flight, the rest become one request with the last order', async () => {
    const server = fakeServer(undefined, 4)
    const session = await sessionOn(server)
    const log = []
    for (let n = 0; n < 3; n += 1) {
      press.move(session, 'A-g4', -1, statusLog(log, `move ${n}`))
      if (n === 0) await settle()
    }
    assert.equal(place(session.shown), 'g4 g1 g2 g3')
    await session.settled('A')
    assert.deepEqual([server.calls, place(server.drafts.get('A')), log], [['update', 'update'], 'g4 g1 g2 g3', ['move 0 saved', 'move 2 saved']])
  })
  await check('moves before and after a removal all count, whatever is still in flight', async () => {
    const server = fakeServer(undefined, 5)
    const session = await sessionOn(server)
    press.move(session, 'A-g5', -1, statusLog([], ''))
    press.remove(session, 'A-g1', statusLog([], ''))
    press.remove(session, 'A-g2', statusLog([], ''))
    press.move(session, 'A-g4', -1, statusLog([], ''))
    press.move(session, 'A-g4', -1, statusLog([], ''))
    assert.equal(place(session.shown), 'g4 g3 g5')
    await session.settled('A')
    assert.deepEqual([place(server.drafts.get('A')), session.confirmed], ['g4 g3 g5', server.drafts.get('A')])
    assert.deepEqual(server.calls, ['update', 'removeItem', 'removeItem', 'update'])
  })
  await check('a move onto the order the server already has sends nothing', async () => {
    const server = fakeServer()
    const session = await sessionOn(server)
    const log = []
    viewOf(session).submit({ kind: 'order', keys: ['A-g1', 'A-g2'] }, statusLog(log, 'move'))
    await session.settled('A')
    assert.deepEqual([server.calls, log], [[], ['move saved']])
  })
  await check('a draft changed elsewhere refuses the move (409): it is read again, and moves queued behind it are not forced onto it', async () => {
    const server = fakeServer(undefined, 3)
    const session = await sessionOn(server)
    server.drafts.set('A', { ...server.drafts.get('A'), title: 'Elsewhere' })
    const results = []
    press.move(session, 'A-g3', -1, { finished: (result) => results.push(result) })
    await settle()
    press.remove(session, 'A-g1', { finished: (result) => results.push(result) })
    press.move(session, 'A-g3', -1, { finished: () => assert.fail('this one went with the first') })
    await session.settled('A')
    assert.deepEqual(results.map(({ status }) => status), ['failed', 'saved'])
    assert.deepEqual(results[0].dropped, [{ kind: 'order', keys: ['A-g3', 'A-g2'] }])
    assert.deepEqual([server.calls, place(session.shown), session.confirmed.title], [['update', 'read', 'removeItem'], 'g2 g3', 'Elsewhere'])
    assert.equal(session.getState().layoutSaves, 0)
  })
  await check('a refused removal puts the group back in its own place, not at the end, after a move made meanwhile', async () => {
    const server = fakeServer((op) => (op === 'removeItem' ? 'refused' : 'ok'), 4)
    const session = await sessionOn(server)
    press.remove(session, 'A-g2', { finished: () => {} })
    await settle()
    press.move(session, 'A-g4', -1, { finished: () => {} })
    assert.equal(place(session.shown), 'g1 g4 g3')
    await session.settled('A')
    assert.deepEqual([place(session.shown), place(server.drafts.get('A'))], ['g1 g2 g4 g3', 'g1 g2 g4 g3'])
  })
  await check('undo while the removal is still in flight: the group is back at once and restored right after', async () => {
    const server = fakeServer(undefined, 3)
    const session = await sessionOn(server)
    const back = press.remove(session, 'A-g2', { finished: () => {} })
    await settle()
    assert.equal(place(session.shown), 'g1 g3')
    viewOf(session).submit(back, { finished: () => {} })
    assert.equal(place(session.shown), 'g1 g2 g3')
    await session.settled('A')
    assert.deepEqual([server.calls, place(session.confirmed)], [['removeItem', 'restoreItem'], 'g1 g2 g3'])
  })
  await check('undo of a removal the server refused: nothing to restore, the group simply stays', async () => {
    const server = fakeServer((op) => (op === 'removeItem' ? 'refused' : 'ok'), 3)
    const session = await sessionOn(server)
    const log = []
    const back = press.remove(session, 'A-g2', statusLog(log, 'remove'))
    viewOf(session).submit(back, statusLog(log, 'restore'))
    await session.settled('A')
    assert.deepEqual([server.calls, log, place(session.shown)], [['removeItem'], ['remove failed', 'restore saved'], 'g1 g2 g3'])
  })
  await check('three removals undone together go back to the same places, page breaks included; a restored group is found by its new id', async () => {
    const server = fakeServer(undefined, 5)
    const session = await sessionOn(server)
    viewOf(session).submit({ kind: 'pageBreak', key: 'A-g3', value: true }, { finished: () => {} })
    const removed = ['A-g2', 'A-g3', 'A-g5'].map((key) => press.remove(session, key, { finished: () => {} }))
    assert.equal(place(session.shown), 'g1 g4')
    for (const back of removed.reverse()) viewOf(session).submit(back, { finished: () => {} })
    assert.equal(place(session.shown), 'g1 g2 g3| g4 g5')
    press.move(session, 'A-g3', -1, { finished: () => {} })
    press.remove(session, 'A-g2', { finished: () => {} })
    await session.settled('A')
    assert.deepEqual([place(server.drafts.get('A')), session.confirmed], ['g1 g3| g4 g5', server.drafts.get('A')])
  })
  await check('an undone removal shows its own page break at once, before the server answers', async () => {
    const server = fakeServer(() => 'ok', 3)
    const session = await sessionOn(server)
    const { item, ...back } = press.remove(session, 'A-g2', { finished: () => {} })
    await session.settled('A')
    viewOf(session).submit({ ...back, pageBreakBefore: true, item }, { finished: () => {} })
    const shows = () => session.shown.items.find((entry) => entry.groupId === 'A-g2').pageBreakBefore
    assert.equal(shows(), true)
    await session.settled('A')
    assert.equal(shows(), true)
  })
  await check('one failed restore in a batch undo stops the ones after it, and hands them back', async () => {
    const server = fakeServer((op) => (op === 'restoreItem' && server.calls.filter((call) => call === op).length === 1 ? 'refused' : 'ok'), 5)
    const session = await sessionOn(server)
    const batch = ['A-g2', 'A-g3', 'A-g5'].map((key) => press.remove(session, key, { finished: () => {} })).reverse()
    const results = []
    for (const back of batch) viewOf(session).submit(back, { chain: batch, finished: (result) => results.push(result) })
    press.move(session, 'A-g4', -1, { finished: () => {} })
    await session.settled('A')
    assert.deepEqual(results.map(({ status, dropped }) => [status, dropped?.map(({ key }) => key)]), [['saved', undefined], ['failed', ['A-g2']]])
    assert.deepEqual([place(session.shown), session.getState().layoutSaves, session.confirmed], ['g1 g4 g5', 0, server.drafts.get('A')])
  })
  await check('a group already removed elsewhere counts as removed, and says so', async () => {
    const server = fakeServer()
    const session = await sessionOn(server)
    server.drafts.set('A', { ...server.drafts.get('A'), items: server.drafts.get('A').items.slice(1) })
    const results = []
    press.remove(session, 'A-g1', { finished: (result) => results.push(result) })
    await session.settled('A')
    assert.deepEqual(results.map(({ status, error }) => [status, error.status]), [['saved', 404]])
  })
  await check('moves and removals pressed just before a switch are stored in the background', async () => {
    const server = fakeServer(undefined, 4)
    const session = await sessionOn(server)
    press.move(session, 'A-g4', -1, { finished: () => assert.fail('the old draft is gone') })
    press.remove(session, 'A-g1', { finished: () => assert.fail('the old draft is gone') })
    press.move(session, 'A-g4', -1, { finished: () => assert.fail('the old draft is gone') })
    await session.switchTo('B', switchHooks(async (id) => structuredClone(server.drafts.get(id)), []))
    await session.settled('A')
    assert.deepEqual([place(server.drafts.get('A')), session.getState().draft.id, session.getState().layoutSaves], ['g4 g2 g3', 'B', 0])
  })

  // ——换草稿——
  await check('after a switch the write in flight lands and tells the app but leaves the new draft alone', async () => {
    const session = await opened('A')
    const told = []
    const view = viewOf(session, { onDraftChanged: (d) => told.push(d?.title) })
    const gate = defer()
    const ran = []
    let accepted
    const inFlight = view.saveLayout('A', async () => { ran.push('sent'); await gate.promise; accepted = view.accept(draft('A', 'A saved')) })
    const log = []
    await settle()
    await session.switchTo('B', switchHooks(async (id) => draft(id), log))
    assert.deepEqual(log, ['opened B'])
    assert.equal(view.isCurrent(), false)
    const newer = viewOf(session).saveLayout('B', () => new Promise(() => {}))
    void newer
    gate.resolve()
    await inFlight
    assert.deepEqual([accepted, told, ran], [false, ['A saved'], ['sent']])
    assert.deepEqual([session.confirmed.id, session.getState().draft.id, session.layoutOwner, session.getState().layoutSaves], ['B', 'B', 'edit', 1])
  })
  await check('between leaving and arriving the old draft stays on screen but its handlers are dead', async () => {
    const session = await opened('A')
    const old = viewOf(session)
    const gate = defer()
    const switching = session.switchTo('B', switchHooks(() => gate.promise, []))
    assert.deepEqual([session.getState().draft.id, session.confirmed, old.isCurrent(), viewOf(session).isCurrent()], ['A', null, false, false])
    gate.resolve(draft('B'))
    await switching
    assert.equal(viewOf(session).isCurrent(), true)
  })
  await check('A to B to A: the first visit is not the second one, and A is read after its own write landed', async () => {
    const session = await opened('A')
    const first = viewOf(session)
    const gate = defer()
    let title = 'A'
    const write = first.saveLayout('A', async () => { await gate.promise; title = 'A saved'; first.accept(draft('A', title)) })
    await settle()
    await session.switchTo('B', switchHooks(async (id) => draft(id), []))
    const back = session.switchTo('A', switchHooks(async (id) => draft(id, title), []))
    await settle()
    assert.equal(session.getState().draft.id, 'B')
    gate.resolve()
    await write
    await back
    assert.equal(session.getState().draft.title, 'A saved')
    assert.equal(first.isCurrent(), false)
  })
  await check('a failed switch with nothing in flight stays on the old draft and stays editable', async () => {
    const session = await opened('A')
    const log = []
    await session.switchTo('B', switchHooks(async () => { throw new Error('down') }, log))
    assert.deepEqual(log, ['failed down'])
    assert.deepEqual([session.confirmed.id, session.uncertain, viewOf(session).isCurrent()], ['A', false, true])
  })
  await check('a failed switch with a write in flight verifies the old draft first, and can retry', async () => {
    const session = await opened('A')
    const gate = defer()
    const write = viewOf(session).saveLayout('A', () => gate.promise)
    const log = []
    let down = true
    await settle()
    const switching = session.switchTo('B', switchHooks(async (id) => { if (id === 'B' || down) throw new Error('down'); return draft(id, 'A saved') }, log))
    await settle()
    assert.deepEqual([log.slice(), session.uncertain, session.confirmed], [['failed down'], true, null])
    gate.resolve()
    await write
    await switching
    assert.deepEqual([log.slice(), session.uncertain], [['failed down', 'unverified'], true])
    down = false
    log.retry()
    await settle()
    assert.deepEqual([log.slice(), session.uncertain, session.confirmed.title], [['failed down', 'unverified', 'verified A saved'], false, 'A saved'])
  })
  await check('an unverified old draft is still verified when a second switch also fails', async () => {
    const session = await opened('A')
    session.setUncertain(true)
    const log = []
    const never = defer()
    void session.switchTo('B', switchHooks(() => never.promise, log))
    await session.switchTo('C', switchHooks(async (id) => { if (id === 'C') throw new Error('down'); return draft(id, 'A read') }, log))
    assert.deepEqual([log.slice(), session.confirmed.title, session.uncertain], [['failed down', 'verified A read'], 'A read', false])
  })

  // ——随机换来换去——
  await check('300 random runs of edits and switches: the screen always ends equal to the server', async () => {
    let seed = 7
    const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n
    for (let round = 0; round < 300; round += 1) {
      const server = new Map(['A', 'B', 'C'].map((id) => [id, 0]))
      const read = async (id) => { if (rnd(3)) await settle(); return draft(id, `${id}${server.get(id)}`) }
      const session = new DraftSession(noNetwork)
      await session.load('A', loadHooks(() => read('A')))
      const work = []
      for (let step = 0; step < 8; step += 1) {
        if (rnd(3) === 0) {
          work.push(session.switchTo('ABC'[rnd(3)], switchHooks(async (id) => { if (rnd(6) === 0) throw new Error('down'); return read(id) }, [])))
        } else if (session.getState().draft) {
          const view = viewOf(session)
          const id = session.getState().draft.id
          const run = async () => { if (rnd(2)) await settle(); server.set(id, server.get(id) + 1); view.accept(draft(id, `${id}${server.get(id)}`)) }
          work.push(view.saveLayout(id, run))
        }
        if (rnd(2)) await settle()
      }
      await Promise.all(work)
      const { draft: shown, layoutSaves, uncertain } = session.getState()
      if (uncertain) continue
      assert.equal(shown.title, `${shown.id}${server.get(shown.id)}`, `round ${round}`)
      assert.deepEqual([session.confirmed, layoutSaves, session.layoutOwner], [shown, 0, null], `round ${round}`)
    }
  })
  await check('400 random runs of fast presses, lost replies and switches: every press is stored or reported, screen equals server', async () => {
    let seed = 11
    const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n
    let unknowns = 0
    for (let round = 0; round < 400; round += 1) {
      const flaky = round % 4
      const server = fakeServer((op) => {
        if (op === 'read') return flaky === 3 && rnd(3) === 0 ? 'down' : 'ok'
        return flaky && rnd(3) === 0 ? ['lost', 'undelivered', 'refused'][rnd(3)] : 'ok'
      }, 4)
      const session = await sessionOn(server)
      const read = async (id) => structuredClone(server.drafts.get(id))
      let taken = 0
      let answered = 0
      let left = false
      const removed = []
      const start = structuredClone(session.confirmed)
      const pressed = []
      // 每份草稿、每个字段最后一次「存上」或服务器原样，应当就是服务器上的样子。
      for (let step = 0; step < 14; step += 1) {
        const { draft: on } = session.getState()
        const pick = rnd(12)
        if (pick === 0) { left = true; await session.switchTo('ABC'[rnd(3)], switchHooks(async (id) => { if (rnd(5) === 0) throw new Error('down'); return read(id) }, [])) }
        else if (pick === 1) await session.verify()
        else {
          const shown = session.shown?.items ?? []
          const keys = shown.map((entry) => entry.groupId)
          const spot = keys.length ? rnd(keys.length) : 0
          const layout = {
            order: () => { const next = [...keys]; next.splice(rnd(keys.length), 0, ...next.splice(spot, 1)); return { kind: 'order', keys: next } },
            remove: () => {
              const item = shown[spot]
              removed.push({ kind: 'restore', key: item.groupId, orderIndex: spot + 1, pageBreakBefore: item.pageBreakBefore, item })
              return { kind: 'remove', key: item.groupId }
            },
            restore: () => removed.pop(),
          }[['order', 'order', 'remove', 'restore'][rnd(4)]]
          const edit = (rnd(2) && keys.length && session.confirmed ? layout() : null) ?? [
            { kind: 'title', value: `t${step}` }, { kind: 'studentLabel', value: rnd(2) ? `s${step}` : '' },
            { kind: 'printForm', value: rnd(2) ? 'a3' : 'a4' }, { kind: 'pageBreak', key: `${on.id}-g${1 + rnd(4)}`, value: Boolean(rnd(2)) },
          ][rnd(4)]
          let last = null
          if (viewOf(session).submit(edit, { finished: ({ status }) => {
            if (status === 'unknown') { unknowns += last === null ? 1 : 0; last = status; return }
            if (edit.kind !== 'order') answered += 1
          } })) {
            pressed.push(edit)
            if (edit.kind !== 'order') taken += 1
          }
        }
        if (rnd(3) === 0) await settle()
      }
      for (let tries = 0; tries < 40; tries += 1) {
        for (const id of 'ABC') await session.settled(id)
        if (!session.getState().pending.length && !session.uncertain) break
        await session.verify()
      }
      if (session.uncertain && !session.confirmed) continue
      assert.deepEqual(session.confirmed, server.drafts.get(session.confirmed.id), `round ${round}`)
      assert.deepEqual([session.getState().draft, session.getState().pending.length, session.getState().layoutSaves, session.layoutOwner], [session.confirmed, 0, 0, null], `round ${round}`)
      if (!left) assert.equal(answered, taken, `round ${round}: every press got an answer`)
      // 网络没出错时，服务器上就是老师按下的每一步依次做完的样子。
      if (!left && !flaky) {
        const want = applyEdits(start, pressed)
        assert.deepEqual([place(session.confirmed), session.confirmed.title, session.confirmed.printForm], [place(want), want.title, want.printForm], `round ${round}: no press was lost`)
      }
    }
    assert.ok(unknowns > 20, `the runs did reach the unknown path (${unknowns})`)
  })
} finally {
  await vite.close()
  rmSync(cacheDir, { recursive: true, force: true })
}
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
