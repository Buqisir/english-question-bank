#!/usr/bin/env node
// BUB-630 自动保存模块（app/src/features/shared/autosave.ts）：假服务器、假时钟，把每条规矩单独走一遍，
// 再用固定种子随机连改几千轮。随机出错时打印种子和经过，`node scripts/verify-autosave.mjs <种子>` 单独重放。
import assert from 'node:assert/strict'
import { createAutosave } from '../app/src/features/shared/autosave.ts'

/** 假时钟：到点才响，响之间把 Promise 跑干净。 */
function clock() {
  let now = 0, next = 0
  const jobs = new Map()
  const idle = async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve() }
  return {
    idle, now: () => now,
    set(run, ms) { jobs.set(++next, { run, at: now + ms }); return next },
    clear(handle) { jobs.delete(handle) },
    wait(ms) { return new Promise(resolve => this.set(resolve, ms)) },
    async advance(ms) {
      const end = now + ms
      for (;;) {
        await idle()
        const due = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
        if (!due) break
        jobs.delete(due[0]); now = due[1].at; due[1].run()
      }
      now = end
      await idle()
    },
    pending: () => jobs.size,
  }
}
const lost = () => new TypeError('Failed to fetch')
const refuse = (status, extra) => Object.assign(new Error(`HTTP ${status}`), { status, ...extra })

/** fate(操作) 决定这一次的命运：ok 正常；lost 存上了、回信丢了；down 没送到；数字是服务器退回。 */
function setup({ initial = null, fate = () => 'ok', latency = () => 100 } = {}) {
  const time = clock()
  const server = { doc: initial && { value: initial, revision: 1 }, created: initial ? 1 : 0, log: [], flying: 0, most: 0, fate }
  const request = async (name, act) => {
    server.flying += 1; server.most = Math.max(server.most, server.flying)
    const outcome = server.fate(name)
    server.log.push(outcome === 'ok' ? name : `${name}!${outcome}`)
    try {
      await time.wait(latency() / 2)
      if (outcome === 'down') throw lost()
      if (typeof outcome === 'number') throw refuse(outcome)
      const result = act()
      await time.wait(latency() / 2)
      if (outcome === 'lost') throw lost()
      return result
    } finally { server.flying -= 1 }
  }
  let made = null
  const store = {
    save: (value, base) => request(`${base ? 'PUT' : 'POST'} ${value.text}`, () => {
      if (!base) {
        // 同一个防重编号：建过就给回原来那份。
        if (made) return { ref: { revision: server.doc.revision }, stale: true }
        made = true; server.created += 1; server.doc = { value, revision: 1 }
        return { ref: { revision: 1 } }
      }
      if (base.revision !== server.doc.revision) throw refuse(409, { conflict: { revision: server.doc.revision } })
      server.doc = { value, revision: base.revision + 1 }
      return { ref: { revision: server.doc.revision } }
    }),
    check: (sent, base) => base === null ? Promise.resolve({ kind: 'unsaved' }) : request('GET', () => {
      if (server.doc.value.text === sent.text) return { kind: 'saved', ref: { revision: server.doc.revision } }
      return server.doc.revision === base.revision ? { kind: 'unsaved' } : { kind: 'changed', ref: { revision: server.doc.revision } }
    }),
    conflict: error => error.conflict ?? null,
  }
  let conflicts = 0, wake = () => {}, listening = 0
  const saver = createAutosave({ store, delayMs: 800, timers: time, initial: initial && { value: initial, ref: { revision: 1 } },
    onConflict: () => { conflicts += 1 }, onWake: run => { wake = run; listening += 1; return () => { listening -= 1 } } })
  const seen = []
  saver.subscribe(() => {
    const { status, saved } = saver.getState()
    seen.push(status)
    if (status === 'saved') assert.equal(saved.value, current, '说「已保存」时还有更新的内容')
  })
  let current = initial
  const stop = saver.start()
  /** 关网页：最新内容另外发一次（到不到看 arrives），不等回信；网页随后又回来。 */
  async function close(arrives, delay = 0) {
    const left = saver.unsaved()
    saver.assumeSent()
    if (!left || !arrives) return
    if (delay) await time.wait(delay)
    if (!left.ref) { if (!made) { made = true; server.created += 1; server.doc = { value: left.value, revision: 1 } } }
    else if (left.ref.revision === server.doc.revision) server.doc = { value: left.value, revision: left.ref.revision + 1 }
  }
  return { time, server, saver, seen, stop, close, wake: () => wake(), conflicts: () => conflicts, listening: () => listening,
    change(text) { current = { text }; saver.change(current); return current },
    /** 撤销：改回那边存着的那一份，是同一个对象。 */
    revert() { current = saver.getState().saved.value; saver.change(current); return current } }
}
const status = t => t.saver.getState().status
const old = { text: '旧' }
let passed = 0
async function test(name, run) {
  try { await run(); passed += 1; console.log(`PASS ${name}`) } catch (error) { console.error(`FAIL ${name}\n${error.stack}`); process.exitCode = 1 }
}
/** 前几次按剧本，之后都正常。 */
const plan = (...steps) => () => steps.shift() ?? 'ok'

await test('停手 0.8 秒才存；连改几次只发最后一份', async () => {
  const t = setup({ initial: old })
  t.change('甲'); await t.time.advance(700); t.change('乙'); await t.time.advance(700)
  assert.deepEqual([t.server.log.length, status(t)], [0, 'dirty'])
  await t.time.advance(300)
  assert.deepEqual([t.server.log, status(t)], [['PUT 乙'], 'saved'])
})
await test('路上又改：不另发，落定后只发最新一份，中间不说「已保存」', async () => {
  const t = setup({ initial: old, latency: () => 3000 })
  t.change('甲'); await t.time.advance(900)
  t.change('乙'); await t.time.advance(900); t.change('丙'); await t.time.advance(900)
  assert.deepEqual(t.server.log, ['PUT 甲'])
  await t.time.advance(10_000)
  assert.deepEqual([t.server.log, t.server.most, status(t)], [['PUT 甲', 'PUT 丙'], 1, 'saved'])
  assert.equal(t.seen.filter(each => each === 'saved').length, 1)
})
await test('路上又改、还没停手：等停手再发', async () => {
  const t = setup({ initial: old })
  t.change('甲'); await t.time.advance(850); t.change('乙'); await t.time.advance(300)
  assert.deepEqual([t.server.log, status(t)], [['PUT 甲'], 'dirty'])
  await t.time.advance(1000)
  assert.deepEqual(t.server.log, ['PUT 甲', 'PUT 乙'])
})
await test('新建：第一份慢，也只建一份', async () => {
  const t = setup({ latency: () => 5000 })
  t.change('甲'); await t.time.advance(2000); t.change('乙'); await t.time.advance(20_000)
  assert.deepEqual([t.server.created, t.server.doc.value.text, status(t)], [1, '乙', 'saved'])
})
await test('新建丢了回信又改：还是一份，内容是最新的', async () => {
  const t = setup({ fate: plan('lost', 'down') })
  t.change('甲'); await t.time.advance(1200); assert.equal(status(t), 'error')
  t.change('乙'); await t.time.advance(5000)
  assert.deepEqual([t.server.created, t.server.doc.value.text, status(t)], [1, '乙', 'saved'])
})
await test('存上了但丢了回信：核对一次就知道，不重发、不误报别处改过', async () => {
  const t = setup({ initial: old, fate: plan('lost') })
  t.change('甲'); await t.time.advance(1500)
  assert.deepEqual([t.server.log, status(t), t.conflicts()], [['PUT 甲!lost', 'GET'], 'saved', 0])
  t.change('乙'); await t.time.advance(1500)
  assert.deepEqual([t.server.doc, t.conflicts()], [{ value: { text: '乙' }, revision: 3 }, 0])
})
await test('没送到：核对后马上再发一次', async () => {
  const t = setup({ initial: old, fate: plan('down') })
  t.change('甲'); await t.time.advance(1500)
  assert.deepEqual([t.server.log, status(t)], [['PUT 甲!down', 'GET', 'PUT 甲'], 'saved'])
})
await test('存上了、丢了回信、核对也失败，期间又改：先核对清楚再发，不误报', async () => {
  const t = setup({ initial: old, fate: plan('lost', 'down') })
  t.change('甲'); await t.time.advance(1000); assert.equal(status(t), 'error')
  t.change('乙'); await t.time.advance(5000)
  assert.deepEqual([t.server.log, t.conflicts(), status(t)], [['PUT 甲!lost', 'GET!down', 'GET', 'PUT 乙'], 0, 'saved'])
})
await test('一直断网：间隔拉长地重试；网好了马上存上', async () => {
  let down = true
  const t = setup({ initial: old, fate: () => down ? 'down' : 'ok' })
  t.change('甲'); await t.time.advance(10 * 60_000)
  assert.equal(status(t), 'error')
  assert.ok(t.server.log.length < 25, `十分钟发了 ${t.server.log.length} 次`)
  down = false; t.wake(); await t.time.advance(500)
  assert.deepEqual([status(t), t.server.doc.value.text], ['saved', '甲'])
})
await test('被明确退回：不自动重试，叫醒也不试；再改就再存', async () => {
  const t = setup({ initial: old, fate: plan(413) })
  t.change('太长'); await t.time.advance(10 * 60_000); t.wake(); await t.time.advance(1000)
  assert.deepEqual([t.server.log, status(t)], [['PUT 太长!413'], 'error'])
  t.change('短'); await t.time.advance(1500)
  assert.equal(status(t), 'saved')
})
await test('退回的是旧的那份、后面又改过：新的照常存', async () => {
  const t = setup({ initial: old, fate: plan(413), latency: () => 3000 })
  t.change('太长'); await t.time.advance(1000); t.change('短'); await t.time.advance(10_000)
  assert.deepEqual([t.server.doc.value.text, status(t)], ['短', 'saved'])
})
await test('别处真的改过：留这边的，提示一次', async () => {
  for (const steps of [[], ['down']]) {
    const t = setup({ initial: old, fate: plan(...steps) })
    t.server.doc = { value: { text: '别处' }, revision: 2 }
    t.change('这边'); await t.time.advance(5000)
    assert.deepEqual([t.server.doc, t.conflicts(), status(t)], [{ value: { text: '这边' }, revision: 3 }, 1, 'saved'])
  }
})
await test('离开：马上发最后一笔，发完不再听网络', async () => {
  const t = setup({ initial: old })
  t.change('甲'); t.stop(); await t.time.advance(150)
  assert.deepEqual([t.server.doc.value.text, t.listening(), t.time.pending()], ['甲', 0, 0])
})
await test('离开时断网：后台接着试到存上；被退回就停', async () => {
  let down = true
  const t = setup({ initial: old, fate: () => down ? 'down' : 'ok' })
  t.change('甲'); t.stop(); await t.time.advance(60_000); assert.equal(t.listening(), 1)
  down = false; t.wake(); await t.time.advance(500)
  assert.deepEqual([t.server.doc.value.text, t.listening(), t.time.pending()], ['甲', 0, 0])
  const refused = setup({ initial: old, fate: () => 404 })
  refused.change('甲'); refused.stop(); await refused.time.advance(60_000)
  assert.deepEqual([refused.server.log.length, refused.listening(), refused.time.pending()], [1, 0, 0])
})
await test('cancel：交回没存上的和说不准的那份，之后不再发', async () => {
  const t = setup({ initial: old, latency: () => 3000 })
  const first = t.change('甲'); await t.time.advance(1000)
  const second = t.change('乙')
  assert.deepEqual(t.saver.cancel(), { value: second, ref: { revision: 1 }, uncertain: first })
  await t.time.advance(60_000)
  assert.deepEqual([t.server.log, t.listening()], [['PUT 甲'], 0])
})
await test('关网页时另发的那份到了，网页又回来：核对后就算存上，不误报别处改过', async () => {
  const t = setup({ initial: old })
  t.change('甲'); void t.close(true); t.wake(); await t.time.advance(500)
  assert.deepEqual([t.server.log, status(t), t.conflicts()], [['GET'], 'saved', 0])
  const missed = setup({ initial: old })
  missed.change('甲'); void missed.close(false); missed.wake(); await missed.time.advance(500)
  assert.deepEqual([missed.server.log, status(missed)], [['GET', 'PUT 甲'], 'saved'])
})
await test('关网页时路上还有一笔：不管哪份先到，都不误报', async () => {
  for (const fate of ['ok', 'lost', 'down']) for (const delay of [0, 80, 300]) {
    const t = setup({ initial: old, fate: plan(fate), latency: () => 200 })
    t.change('甲'); await t.time.advance(820); t.change('乙'); void t.close(true, delay)
    await t.time.advance(10_000)
    assert.deepEqual([t.server.doc.value.text, status(t), t.conflicts()], ['乙', 'saved', 0], `${fate} ${delay}`)
  }
})
await test('关网页后又回来，别处真的改过：照样提示', async () => {
  const t = setup({ initial: old })
  t.change('甲'); t.server.doc = { value: { text: '别处' }, revision: 2 }; void t.close(true); t.wake(); await t.time.advance(3000)
  assert.deepEqual([t.server.doc.value.text, t.conflicts()], ['甲', 1])
})
await test('路上就撤销、随即离开：那边最后是撤销后的，不停在路上那份', async () => {
  for (const fate of ['ok', 'lost', 'down']) for (const leaveNow of [true, false]) {
    const t = setup({ initial: old, fate: plan(fate) })
    t.change('换成的'); void t.saver.flush(); await t.time.advance(20)
    t.revert(); assert.ok(t.saver.unsaved(), '撤销的还没存上')
    if (leaveNow) t.stop()
    await t.time.advance(10_000)
    assert.deepEqual([t.server.doc.value.text, status(t), t.conflicts()], ['旧', 'saved', 0], `${fate} ${leaveNow}`)
  }
})
await test('路上有一笔时关网页又回来，马上改回已存的那份：那边最后是改回后的，不管另发的那份什么时候到', async () => {
  for (const fate of ['ok', 'lost', 'down']) for (const delay of [0, 30, 80, 200, 300, 600]) {
    const t = setup({ initial: old, fate: plan(fate) })
    t.change('甲'); void t.saver.flush(); await t.time.advance(20)
    t.change('乙'); void t.close(true, delay); t.revert()
    await t.time.advance(10_000)
    assert.deepEqual([t.server.doc.value.text, status(t), t.conflicts()], ['旧', 'saved', 0], `${fate} ${delay}`)
  }
})
await test('flush 等到这一轮落定', async () => {
  const t = setup({ initial: old })
  t.change('甲')
  let done = false
  void t.saver.flush().then(() => { done = true })
  await t.time.advance(50); assert.equal(done, false)
  await t.time.advance(100); assert.deepEqual([done, status(t)], [true, 'saved'])
})

function random(seed) {
  let a = seed
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 }
}
async function chaos(seed) {
  const next = random(seed), pick = list => list[Math.floor(next() * list.length)]
  const elsewhere = next() < 0.3
  const t = setup({ initial: next() < 0.5 ? old : null, latency: () => 20 + next() * 2500,
    fate: () => next() < 0.6 ? 'ok' : pick(['lost', 'down', 503, 'lost']) })
  let text = null, others = 0, left = false
  for (let i = 0; i < 25; i += 1) {
    const roll = next()
    if (roll < 0.55) text = t.change(`${seed}-${i}`).text
    else if (roll < 0.65) t.wake()
    else if (roll < 0.72) void t.saver.flush()
    else if (roll >= 0.86 && roll < 0.93 && t.saver.getState().saved) text = t.revert().text
    else if (roll >= 0.93) void t.close(next() < 0.6)
    else if (elsewhere && roll < 0.78 && t.server.doc) { others += 1; t.server.doc = { value: { text: `别处${i}` }, revision: t.server.doc.revision + 1 } }
    await t.time.advance(next() * 2000)
  }
  if (next() < 0.4) { left = true; t.stop() }
  t.server.fate = () => 'ok'
  await t.time.advance(200_000)
  const report = `种子 ${seed}：${t.server.log.join('；')}`
  assert.ok(t.server.most <= 1, `同时有 ${t.server.most} 个请求。${report}`)
  assert.ok(t.server.created <= 1, `建了 ${t.server.created} 份。${report}`)
  if (text === null) return
  assert.equal(status(t), 'saved', report)
  if (!others) { assert.equal(t.server.doc.value.text, text, report); assert.equal(t.conflicts(), 0, `误报别处改过。${report}`) }
  if (left) assert.deepEqual([t.listening(), t.time.pending()], [0, 0], `离开后没收拾干净。${report}`)
}
const only = process.argv[2]
await test(only ? `随机连改，种子 ${only}` : '随机连改 3000 轮（种子 1–3000）', async () => {
  if (only) return chaos(Number(only))
  for (let seed = 1; seed <= 3000; seed += 1) await chaos(seed)
})
console.log(process.exitCode ? 'FAIL 自动保存' : `PASS 自动保存：${passed} 组`)
