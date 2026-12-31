import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { assertListeningLectureReviewed } from './batch-run.mjs'
import { advanceListeningLectureReview, listeningDraftDigest, listeningLectureReviewers, listeningLectureStop } from './lib-listening-lecture-review.mjs'

const write = (file, value) => writeFileSync(file, JSON.stringify(value))
const resume = 'fast-import.mjs preview-local x'

const paperId = 'paper-mock-x'

function workspace(t) {
  const fast = mkdtempSync(path.join(os.tmpdir(), 'listening-lecture-'))
  t.after(() => rmSync(fast, { recursive: true, force: true }))
  const ctx = { paperId, fast, paperDir: path.join(fast, 'paper'), state: { steps: {}, data: {} } }
  const draft = path.join(fast, 'listening-analysis-authored.json')
  const review = path.join(fast, 'listening-lecture-review')
  write(path.join(fast, 'listening-analysis-request.json'), { sourceGroup: { groupKey: 'listening-unit' }, authoritativeAnswers: { 'q-1': 'A' }, outputContract: '写稿说明' })
  return {
    ctx, review,
    save: (text, recLabels = {}) => write(draft, { requestDigest: 'r', analysis: { text }, recLabels }),
    // What `finish` records when it installs the draft.
    install: () => { ctx.state.steps['listening-sentences'] = { result: { draftSha256: listeningDraftDigest(draft) } } },
    stop: () => listeningLectureStop(ctx, advanceListeningLectureReview(ctx), { resume }),
    read: (reviewer, findings, round = 1) => {
      mkdirSync(review, { recursive: true })
      write(path.join(review, `round-${round}-reviewer-${reviewer}.json`), { groups: ['listening-unit'], findings })
    },
    decide: decisions => write(path.join(review, 'decisions.json'), { decisions }),
  }
}

test('the preview waits for every reader, for a decision and for the corrected draft to be installed', t => {
  const paper = workspace(t)
  paper.save('日记本')
  paper.install()
  const waiting = paper.stop()
  assert.deepEqual(waiting.details.stops.map(({ worker }) => [worker.kind, worker.tier, worker.outputs[0].split('/').at(-1)]),
    [['lecture-review', 'strong', 'round-1-reviewer-1.json'], ['lecture-review', 'strong', 'round-1-reviewer-2.json']], 'every paper has two readers')
  assert.match(waiting.details.stops[0].worker.prompt, /round-1-listening-unit\.sheet\.json/u)
  assert.deepEqual(JSON.parse(readFileSync(path.join(paper.review, 'round-1-listening-unit.sheet.json'), 'utf8')),
    { sourceGroup: { groupKey: 'listening-unit' }, authoritativeAnswers: { 'q-1': 'A' }, lecture: { text: '日记本' } }, 'neither the writing instructions nor recLabels')
  paper.read(1, [{ group: 'listening-unit', question: '8', problem: 'diary 是日程本' }])
  assert.equal(paper.stop().details.stops.length, 1, 'the second reading is still missing')
  paper.read(2, [])
  assert.match(paper.stop().message, /逐条定采纳或不采纳[\s\S]*第 8 题：diary 是日程本/u)
  const adopted = { id: '1-1-1', decision: 'adopt', reason: '上下文在对日期', changed: '第 8 题「日记本」改成「日程本」' }
  paper.decide([adopted])
  assert.match(paper.stop().message, /采纳的意见还没改进/u)
  paper.save('日程本')
  const reinstall = paper.stop()
  assert.match(reinstall.message, /还没装进本卷/u, 'the products still carry the old text')
  assert.match(reinstall.details.resume, / finish paper-mock-x$/u)
  paper.install()
  assert.equal(paper.stop(), null)
})

test('corrected recommendation labels need no second reading, a changed explanation does', t => {
  const paper = workspace(t)
  paper.save('讲解')
  paper.install()
  paper.stop()
  paper.read(1, [])
  paper.read(2, [])
  assert.equal(paper.stop(), null)
  paper.save('讲解', { q1: 'fixed' })
  assert.equal(paper.stop(), null)
  paper.save('另一版讲解')
  paper.install()
  assert.deepEqual(listeningLectureReviewers(paper.ctx, advanceListeningLectureReview(paper.ctx)).map(({ label }) => label), ['听力讲解复核 2-1', '听力讲解复核 2-2'])
})

test('papers without a new draft, and versions sealed or online before this review, are left alone', t => {
  const paper = workspace(t)
  assert.equal(advanceListeningLectureReview(paper.ctx), null)
  paper.save('讲解')
  const { steps, data } = paper.ctx.state
  data.feedbackFix = {}
  assert.equal(advanceListeningLectureReview(paper.ctx), null, 'a repair of an online version')
  delete data.feedbackFix
  for (const step of ['push', 'local-preview']) {
    steps[step] = { finishedAt: '2026-12-24T00:00:00.000Z' }
    assert.equal(advanceListeningLectureReview(paper.ctx), null, step)
    delete steps[step]
  }
  // A paper whose review has begun keeps it, sealed or not.
  assert.equal(advanceListeningLectureReview(paper.ctx).action, 'review')
  steps['local-preview'] = { finishedAt: '2026-12-24T00:00:00.000Z' }
  assert.equal(advanceListeningLectureReview(paper.ctx).action, 'review')
  // A re-cut keeps the explanation and never records a draft digest.
  data.listeningRedo = {}
  assert.equal(paper.stop(), null)
  delete data.listeningRedo
  rmSync(path.join(paper.ctx.fast, 'listening-analysis-authored.json'))
  assert.match(paper.stop().message, /讲解稿 .* 不见了/u, 'a begun review never passes without its draft')
})

test('the batch check blocks this one paper and does not pause the batch', t => {
  const paper = workspace(t)
  paper.save('讲解')
  paper.install()
  assert.throws(() => assertListeningLectureReviewed(paper.ctx), { kind: 'needs_listening_review', message: /还没复核完/u })
  paper.read(1, [])
  paper.read(2, [])
  assertListeningLectureReviewed(paper.ctx)
})
