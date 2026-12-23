#!/usr/bin/env node
// 草稿保存模块（app/src/features/draft-paper/draftSession.ts，BUB-628）：纯逻辑，经 Vite SSR 载入，配一个假服务器，不开浏览器。
// 查：打开（先等 App 的写、读到一半换走就丢掉）；写入排队（一笔没成功不堵后面、会话结束不算出错、走 App 的总队列）；
// 改题组表的闸门（同时只一笔、排序在路上可以接一笔别的、落定后接着发）；待核实时不发；换草稿（旧的在后台落库并通知 App、
// 不动新的一份、换不过去留在原来那份并先核实）；随机换来换去，画面始终等于服务器。
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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

const vite = await createServer({ root: path.join(rootDir, 'app'), logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' })
try {
  const { DraftSession } = await vite.ssrLoadModule('/src/features/draft-paper/draftSession.ts')
  const loadHooks = (read, log = []) => ({ read, opened: (d) => log.push(`opened ${d.id}`), failed: (e) => log.push(`failed ${e.message}`) })
  async function opened(id = 'A') {
    const session = new DraftSession()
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
    const session = new DraftSession()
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
      const session = new DraftSession()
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
    const session = new DraftSession()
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
    const session = new DraftSession()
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
    const first = view.write('A', async () => { log.push('1'); await gate.promise; throw new Error('no') })
    const second = view.write('A', async () => { log.push('2') })
    await settle()
    assert.deepEqual(log, ['1'])
    gate.resolve()
    await assert.rejects(first, /no/)
    await second
    assert.deepEqual(log, ['1', '2'])
  })
  await check('an ended login session (AbortError) is not an error for the caller', async () => {
    const session = await opened()
    await viewOf(session, { runWrite: async () => { throw new DOMException('ended', 'AbortError') } }).write('A', async () => {})
  })
  await check('writes go through the app queue when there is one', async () => {
    const session = await opened()
    let app = Promise.resolve()
    const gate = defer()
    const log = []
    app = gate.promise.then(() => log.push('app'))
    const done = viewOf(session, { runWrite: (write) => (app = app.then(write)) }).write('A', async () => { log.push('ours') })
    await settle()
    assert.deepEqual(log, [])
    gate.resolve()
    await done
    assert.deepEqual(log, ['app', 'ours'])
  })
  await check('settled(id) waits for the last write of that draft, even a failed one', async () => {
    const session = await opened()
    const gate = defer()
    const write = viewOf(session).write('A', async () => { await gate.promise; throw new Error('no') })
    write.catch(() => {})
    let done = false
    const waiting = session.settled('A').then(() => { done = true })
    await session.settled('B')
    assert.equal(done, false)
    gate.resolve()
    await waiting
  })

  // ——闸门——
  await check('one edit at a time: a second edit or an order is refused while it is in flight', async () => {
    const session = await opened()
    const view = viewOf(session)
    const gate = defer()
    const ran = []
    const first = view.saveLayout('A', async () => { ran.push('edit'); await gate.promise }, 'edit')
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves], ['edit', 1])
    await view.saveLayout('A', async () => { ran.push('edit 2') }, 'edit', () => ran.push('idle 2'))
    await view.saveLayout('A', async () => { ran.push('order') }, 'order', () => ran.push('idle order'))
    gate.resolve()
    await first
    assert.deepEqual(ran, ['edit'])
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves], [null, 0])
  })
  await check('an edit joins behind an order in flight and keeps the slot when the order lands first', async () => {
    const session = await opened()
    const view = viewOf(session)
    const order = defer()
    const edit = defer()
    const log = []
    const first = view.saveLayout('A', () => order.promise, 'order', () => log.push('idle after order'))
    const second = view.saveLayout('A', () => edit.promise, 'edit', () => log.push('idle after edit'))
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves], ['edit', 2])
    order.resolve()
    await first
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves, log.length], ['edit', 1, 0])
    edit.resolve()
    await second
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves, log], [null, 0, ['idle after edit']])
  })
  await check('onIdle can start the next save at once, also after a failure', async () => {
    const session = await opened()
    const view = viewOf(session)
    const log = []
    let next
    const first = view.saveLayout('A', async () => { throw new Error('no') }, 'edit', () => {
      next = view.saveLayout('A', async () => { log.push('order') }, 'order')
      log.push(session.layoutOwner)
    })
    await assert.rejects(first, /no/)
    await next
    assert.deepEqual(log, ['order', 'order'])
    assert.equal(session.getState().layoutSaves, 0)
  })
  await check('nothing is sent while a result is unknown, including saves already queued', async () => {
    const session = await opened()
    const view = viewOf(session)
    const gate = defer()
    const ran = []
    const plain = view.write('A', () => gate.promise)
    const queued = view.saveLayout('A', async () => { ran.push('queued') }, 'edit')
    session.setUncertain(true)
    gate.resolve()
    await plain
    await queued
    await view.saveLayout('A', async () => { ran.push('new') }, 'edit')
    assert.deepEqual(ran, [])
    assert.deepEqual([session.layoutOwner, session.getState().layoutSaves], [null, 0])
  })

  // ——换草稿——
  await check('after a switch the write in flight lands and tells the app but leaves the new draft alone; queued ones are not sent', async () => {
    const session = await opened('A')
    const told = []
    const view = viewOf(session, { onDraftChanged: (d) => told.push(d?.title) })
    const gate = defer()
    const ran = []
    let accepted
    const inFlight = view.saveLayout('A', async () => { ran.push('sent'); await gate.promise; accepted = view.accept(draft('A', 'A saved')) }, 'edit', () => ran.push('idle'))
    const queued = view.write('A', async () => { ran.push('queued') })
    const log = []
    await settle()
    await session.switchTo('B', switchHooks(async (id) => draft(id), log))
    assert.deepEqual(log, ['opened B'])
    assert.equal(view.isCurrent(), false)
    const newer = viewOf(session).saveLayout('B', () => new Promise(() => {}), 'edit')
    void newer
    gate.resolve()
    await inFlight
    await queued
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
    const write = first.write('A', async () => { await gate.promise; title = 'A saved'; first.accept(draft('A', title)) })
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
    const write = viewOf(session).write('A', () => gate.promise)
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
      const session = new DraftSession()
      await session.load('A', loadHooks(() => read('A')))
      const work = []
      for (let step = 0; step < 8; step += 1) {
        if (rnd(3) === 0) {
          work.push(session.switchTo('ABC'[rnd(3)], switchHooks(async (id) => { if (rnd(6) === 0) throw new Error('down'); return read(id) }, [])))
        } else if (session.getState().draft) {
          const view = viewOf(session)
          const id = session.getState().draft.id
          const run = async () => { if (rnd(2)) await settle(); server.set(id, server.get(id) + 1); view.accept(draft(id, `${id}${server.get(id)}`)) }
          work.push(rnd(2) ? view.write(id, run) : view.saveLayout(id, run, rnd(2) ? 'edit' : 'order'))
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
} finally {
  await vite.close()
}
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
