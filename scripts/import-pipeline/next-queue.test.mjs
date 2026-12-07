import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { NEXT_SCHEMA, WORKER_TIERS, createNextFeed, proofreadTier, enqueue, logFromMessage, setNext, writeNextFile } from './lib-next-queue.mjs'

test('next.json carries the queue and the one next command', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eqb-next-'))
  try {
    const feed = createNextFeed()
    enqueue(feed, { kind: 'worker', round: 1, tier: WORKER_TIERS['ocr-proofread'], outputs: ['a.json'], prompt: 'p' })
    setNext(feed, 'node scripts/import-pipeline/fast-import.mjs after-proofread paper-x')
    const file = writeNextFile(dir, { paperId: 'paper-x', command: 'prep', status: 'ready', feed, now: new Date('2026-12-07T11:00:00.123Z') })
    const document = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(document.schemaVersion, NEXT_SCHEMA)
    assert.equal(document.writtenAt, '2026-12-07T11:00:00Z')
    assert.equal(document.queue.length, 1)
    assert.equal(document.queue[0].tier, 'small')
    assert.equal(proofreadTier(['question-source-1-p01', 'question-source-1-p02']), 'small')
    assert.equal(proofreadTier(['question-source-1-p08', 'official-answers-2-p01']), 'medium')
    assert.match(document.next, /after-proofread paper-x$/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('done clears next; failed keeps the log path; unknown status and kindless items are refused', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'eqb-next-'))
  try {
    const feed = createNextFeed()
    setNext(feed, 'anything')
    const done = JSON.parse(readFileSync(writeNextFile(dir, { paperId: 'paper-x', command: 'report', status: 'done', feed }), 'utf8'))
    assert.equal(done.next, null)
    const message = 'freeze 失败（exit 1），日志 imports/ocr-proofread/paper-x/fast/logs/freeze.log\nboom'
    assert.equal(logFromMessage(message), 'imports/ocr-proofread/paper-x/fast/logs/freeze.log')
    const failed = JSON.parse(readFileSync(writeNextFile(dir, { paperId: 'paper-x', command: 'finish', status: 'failed', feed,
      message, log: logFromMessage(message) }), 'utf8'))
    assert.equal(failed.log, 'imports/ocr-proofread/paper-x/fast/logs/freeze.log')
    assert.throws(() => writeNextFile(dir, { paperId: 'paper-x', command: 'prep', status: 'odd', feed }), /unknown/u)
    assert.throws(() => enqueue(feed, {}), /kind/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
