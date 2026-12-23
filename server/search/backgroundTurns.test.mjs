// BUB-559: background builds take turns on the main thread (backgroundTurns.mjs).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBackgroundTurns } from './backgroundTurns.mjs'
import { runSliced } from './libraryScan.mjs'

const tasks = ['first', 'second', 'third']

/** Builds that yield `count` steps; every step is written to `order`. sliceMs 0: a turn after each step. */
function setup(options = {}) {
  const order = []
  const events = []
  const turns = createBackgroundTurns({ tasks, log: (event, fields) => events.push({ event, ...fields }), ...options })
  const build = (task, count, extra = {}) => runSliced((function* () {
    for (let step = 0; step < count; step += 1) {
      order.push(task)
      extra.onStep?.(step)
      yield `step-${step}`
    }
    return `${task} built`
  })(), { task, sliceMs: 0, turns, ...extra })
  return { build, events, order, turns }
}

const runsOf = order => order.filter((task, index) => task !== order[index - 1])

test('builds that start together run one after another, most important first', async () => {
  const { build, order } = setup()
  assert.deepEqual(await Promise.all([build('third', 4), build('first', 4), build('second', 4)]),
    ['third built', 'first built', 'second built'])
  // "third" entered an idle queue, so it may run a first slice before the others ask.
  const runs = runsOf(order)
  assert.deepEqual(runs.slice(-3), ['first', 'second', 'third'])
  assert.ok(runs.length <= 4, `interleaved: ${order.join(' ')}`)
})

test('a request gets its index at the next slice, and the interrupted build resumes where it was', async () => {
  const { build, order, turns } = setup()
  let waited
  const long = build('first', 50, { onStep(step) {
    if (step === 5) { turns.hurry('third'); waited = build('third', 3) }
  } })
  await long
  await waited
  const at = order.indexOf('third')
  assert.ok(at >= 6 && at <= 9, `third started after ${at} steps`)
  assert.deepEqual(order.slice(at, at + 3), ['third', 'third', 'third'])
  assert.equal(order.filter(task => task === 'first').length, 50, 'no step is lost or repeated')
})

test('hurry reaches a build that is already waiting in line', async () => {
  const { build, order, turns } = setup()
  const long = build('first', 60, { onStep(step) { if (step === 10) turns.hurry('third') } })
  const waiting = build('third', 2)
  await Promise.all([long, waiting])
  const last = order.lastIndexOf('third')
  assert.ok(last < 20, `third finished after ${last} steps`)
})

test('hurry with onlyRunning leaves nothing behind for a later build', async () => {
  const { build, order, turns } = setup()
  turns.hurry('third', { onlyRunning: true })
  await Promise.all([build('first', 5), build('third', 5)])
  assert.deepEqual(runsOf(order).slice(-1), ['third'])
  assert.throws(() => turns.hurry('unknown'), /Unknown background task/)
})

test('the next build starts in another event-loop turn, so two long steps do not add up', async () => {
  const { turns } = setup()
  let loop = 0
  let counting = true
  const count = () => { loop += 1; if (counting) setImmediate(count) }
  setImmediate(count)
  const at = []
  await Promise.all(tasks.map(async task => {
    const ticket = turns.enter(task)
    await ticket.turn()
    at.push(loop) // one long step, then done
    ticket.leave()
  }))
  counting = false
  assert.equal(new Set(at).size, tasks.length, `loop turns ${at.join(', ')}`)
})

test('a failed build does not stop the line', async () => {
  const { build, order } = setup()
  const failing = build('first', 5, { onStep(step) { if (step === 2) throw new Error('broken paper') } })
  const next = build('second', 3)
  await assert.rejects(failing, /broken paper/)
  assert.equal(await next, 'second built')
  assert.equal(order.at(-1), 'second')
})

test('an outdated build leaves the line', async () => {
  const { build, turns } = setup()
  let stale = false
  const outdated = build('first', 50, { isStale: () => stale, onStep(step) { if (step === 2) stale = true } })
  assert.equal(await outdated, null)
  assert.equal(await build('second', 2), 'second built')
  assert.equal(turns.active(), null)
})

test('a build over its time limit goes to the end of the line and still finishes', async () => {
  let clock = 0
  const { build, events, order } = setup({ limitMs: 100, now: () => clock })
  const slow = build('first', 20, { onStep() { clock += 20 } })
  const next = build('third', 3)
  assert.deepEqual(await Promise.all([slow, next]), ['first built', 'third built'])
  assert.ok(order.lastIndexOf('third') < order.lastIndexOf('first'))
  assert.deepEqual(events.map(({ event, task, reason }) => [event, task, reason]), [['background-turn-passed', 'first', 'limit']])
})

test('a build that holds the turn while it waits for something else loses it, and gets it back', async () => {
  const { build, events, turns } = setup({ stuckMs: 30 })
  const ticket = turns.enter('first')
  await ticket.turn()
  let back = false
  const elsewhere = new Promise(resolve => setTimeout(resolve, 200)).then(() => ticket.turn()).then(() => { back = true })
  assert.equal(await build('third', 3), 'third built')
  assert.equal(back, false)
  await elsewhere
  assert.equal(turns.active(), 'first')
  ticket.leave()
  assert.equal(turns.active(), null)
  assert.deepEqual(events.map(({ task, reason }) => [task, reason]), [['first', 'stuck']])
})

test('an unknown task name is refused', async () => {
  const { turns } = setup()
  assert.throws(() => turns.enter('fourth'), /add it to BACKGROUND_TASKS/)
})

test('a task that rests while it reads files lets the others run, and goes first again afterwards', async () => {
  const { build, order, turns } = setup()
  const ticket = turns.enter('first')
  await ticket.turn()
  const other = build('second', 30)
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(order.length, 0, 'the holder has not given the turn up')
  let opened
  const file = new Promise(resolve => { opened = resolve })
  ticket.rest()
  while (order.length < 5) await new Promise(resolve => setImmediate(resolve))
  opened()
  await file
  await ticket.turn()
  const during = order.length
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(order.length, during, 'it has the turn back')
  assert.ok(during < 30, 'the other build was interrupted')
  ticket.leave()
  assert.equal(await other, 'second built')
})

test('idle resolves when the last task leaves, or at its limit', async () => {
  const { build, turns } = setup()
  await turns.idle()
  let idle = false
  const building = Promise.all([build('first', 5), build('second', 5)])
  const waiting = turns.idle().then(() => { idle = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(idle, false)
  await building
  await waiting
  const ticket = turns.enter('third')
  await turns.idle({ maxWaitMs: 5 })
  ticket.leave()
})
