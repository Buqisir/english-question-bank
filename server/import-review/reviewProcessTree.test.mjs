// BUB-651: absence of a process may only be concluded from a complete listing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readReviewProcessTree, reviewProcessesForOperation } from './reviewProcessTree.mjs'

const id = randomUUID()
const self = `${process.pid} S node test`

test('finds the exact live process that carries the operation ID and forgets it once it exits', async () => {
  assert.deepEqual(await reviewProcessesForOperation(id), [])
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', id, 'execute'], { stdio: 'ignore' })
  const closed = new Promise(resolve => child.once('close', resolve))
  try {
    await new Promise(resolve => child.once('spawn', resolve))
    assert.deepEqual(await reviewProcessesForOperation(id), [child.pid])
    assert.deepEqual(await reviewProcessesForOperation(randomUUID()), [])
  } finally { child.kill('SIGKILL'); await closed }
  assert.deepEqual(await reviewProcessesForOperation(id), [])
})

test('a zombie does not count; an incomplete, unreadable or failed listing throws', async () => {
  const list = text => ({ list: async () => text })
  assert.deepEqual(await reviewProcessesForOperation(id, list(`${self}\n 7 Z node ${id}\n 8 Ssl node x ${id} execute\n`)), [8])
  await assert.rejects(reviewProcessesForOperation(id, list(' 7 S node other\n')), /Incomplete/)
  await assert.rejects(reviewProcessesForOperation(id, list(`${self}\ngarbage\n`)), /Incomplete/)
  await assert.rejects(reviewProcessesForOperation(id, list('')), /Incomplete/)
  await assert.rejects(reviewProcessesForOperation(id, { list: async () => { throw new Error('ps') } }), /ps/)
  await assert.rejects(reviewProcessesForOperation('x'), /Invalid operation ID/)
})

test('memory a parent and its children share is counted once when asked', { skip: process.platform !== 'linux' }, async () => {
  // fork without exec: three processes, one 200 MB block between them.
  const child = spawn('python3', ['-c', 'import os,sys,time\nheld=b"x"*200_000_000\nfor _ in range(2):\n  if os.fork()==0: time.sleep(60)\nprint("up",flush=True)\ntime.sleep(60)'],
    { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
  const closed = new Promise(resolve => child.once('close', resolve))
  try {
    await new Promise((resolve, reject) => { child.once('error', reject); child.stdout.once('data', resolve) })
    const each = await readReviewProcessTree(child.pid), once = await readReviewProcessTree(child.pid, { sharedOnce: true })
    assert.equal(once.pids.length, 3)
    assert(once.rssBytes >= 200e6 && once.rssBytes < 300e6, `${once.rssBytes}`)
    assert(each.rssBytes > once.rssBytes + 5e6, `${each.rssBytes} ${once.rssBytes}`)
  } finally { process.kill(-child.pid, 'SIGKILL'); await closed }
})
