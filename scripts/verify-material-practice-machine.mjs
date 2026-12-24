#!/usr/bin/env node
// Pure-state guard for the listening material practice state machine (听力题本规划 D):
// the transitions MaterialPractice relied on before the split into a machine and three views.
import assert from 'node:assert/strict'
import {
  changedAnswers, initialMaterialPractice, materialPracticeReducer as step, playbackCapped, questionResult,
} from '../app/src/features/listening-notebook/materialPracticeMachine.ts'

const blank = { choice: null, checked: false }
const run = (state, ...events) => events.reduce(step, state)

// Opening: answer phase unless every question was already checked; review opens on focusWrong.
const session = { id: 's1', startedAt: '2026-12-10T00:00:00Z' }
let state = initialMaterialPractice([blank, blank], session)
assert.equal(state.phase, 'answer')
assert.equal(state.focusWrong, false)
const reopened = initialMaterialPractice([{ choice: 'a', checked: true }, { choice: 'b', checked: true }], session)
assert.equal(reopened.phase, 'review')
assert.equal(reopened.focusWrong, true, 'reopening a checked material lands on the first wrong question')
assert.equal(initialMaterialPractice([{ choice: 'a', checked: true }, blank], session).phase, 'answer')
assert.deepEqual(state.session, { ...session, plays: 0, revealed: false })
assert.equal(initialMaterialPractice([{ ...blank, revealed: true }, blank], session).session.revealed, true, 'leaving a redo and coming back is still a redo after seeing the review')

// Picking only touches its own question and keeps it unchecked.
const picked = run(state, { type: 'pick', index: 1, optionId: 'q2:B' })
assert.deepEqual(picked.answers, [blank, { choice: 'q2:B', checked: false }])
assert.deepEqual(changedAnswers(state.answers, picked.answers), [1], 'only the picked answer is re-saved')

// Plays from the start are counted in the answer phase only.
assert.equal(run(picked, { type: 'played' }, { type: 'played' }).session.plays, 2)

// Exam-style single play: capped after hearing once unless unlimited.
state = run(picked, { type: 'heardOnce' })
assert.equal(playbackCapped(state), true)
assert.equal(playbackCapped(run(state, { type: 'toggleUnlimited' })), false)
assert.equal(run(state, { type: 'heardOnce' }), state, 'hearing again is a no-op')

// Checking marks only the chosen questions as checked, opens review at the lowest sheet and refocuses.
const checked = run({ ...state, snap: 'full', selected: 'x' }, { type: 'openReview', checking: true })
assert.equal(checked.phase, 'review')
assert.deepEqual(checked.answers, [blank, { choice: 'q2:B', checked: true }])
assert.equal(checked.snap, 'peek')
assert.equal(checked.selected, null)
assert.equal(checked.focusWrong, true)
assert.deepEqual(changedAnswers(state.answers, checked.answers), [0, 1], 'checking re-saves every question like before')
// Skipping straight to the lecture leaves answers untouched (nothing saved, nothing recorded).
const skipped = run(state, { type: 'openReview', checking: false })
assert.equal(skipped.answers, state.answers)
assert.deepEqual(changedAnswers(state.answers, skipped.answers), [])
// Picking in review does nothing.
assert.equal(run(checked, { type: 'pick', index: 0, optionId: 'q1:A' }), checked)

// Select keeps the transcript position when the evidence sentence is unknown.
let review = run(checked, { type: 'focusWrongDone' }, { type: 'select', id: 'item-2', sentence: 3 })
assert.equal(review.focusWrong, false)
assert.deepEqual(review.reviewedSentence, { index: 3 })
const again = run(review, { type: 'select', id: 'item-2', sentence: 3 })
assert.notEqual(again.reviewedSentence, review.reviewedSentence, 're-selecting scrolls to the sentence again')
assert.equal(run(review, { type: 'select', id: 'item-1', sentence: undefined }).reviewedSentence, review.reviewedSentence)
assert.equal(run(review, { type: 'deselect' }).selected, null)

// Dictation hides the transcript; on a phone it collapses the sheet; raising only from peek.
review = run(review, { type: 'startDictation', id: 'item-2', collapseSheet: true })
assert.equal(review.dictating, 'item-2')
assert.equal(review.snap, 'peek')
assert.equal(review.dictationCompared, false)
assert.equal(run(review, { type: 'raiseSheet' }).snap, 'half')
assert.equal(run({ ...review, snap: 'full' }, { type: 'raiseSheet' }).snap, 'full')
assert.equal(run(review, { type: 'startDictation', id: 'item-1', collapseSheet: false }).snap, 'peek', 'wide keeps the sheet snap')
review = run(review, { type: 'dictationCompared', compared: true }, { type: 'closeDictation' })
assert.equal(review.dictating, null)

// Redo blanks every answer with fresh objects, forgets the single play and returns to answering.
const redone = run({ ...review, session: { ...session, plays: 3 } }, { type: 'redo', session: { id: 's2', startedAt: 't2' } })
assert.equal(redone.phase, 'answer')
assert.equal(redone.heardOnce, false)
assert.equal(redone.selected, null)
assert.equal(redone.dictating, null)
assert.deepEqual(redone.answers, [{ ...blank, revealed: true }, { ...blank, revealed: true }])
assert.equal(run(redone, { type: 'pick', index: 0, optionId: 'q1:A' }).answers[0].revealed, true)
assert.deepEqual(redone.session, { id: 's2', startedAt: 't2', plays: 0, revealed: true }, 'redo starts a new practice session')
assert.equal(run(checked, { type: 'played' }), checked, 'plays are not counted in review')
assert.deepEqual(changedAnswers(review.answers, redone.answers), [0, 1], 'redo re-saves every question')
assert.deepEqual(changedAnswers(redone.answers, run(redone, { type: 'redo', session }).answers), [0, 1], 'a second redo saves again')

// Share-page unlock flags.
let unlock = run(state, { type: 'unlockStart' })
assert.equal(unlock.unlocking, true)
unlock = run(unlock, { type: 'unlockFailed' })
assert.deepEqual([unlock.unlocking, unlock.unlockFailed], [false, true])
unlock = run(unlock, { type: 'unlockStart' }, { type: 'unlockDone' })
assert.deepEqual([unlock.unlocking, unlock.unlockFailed], [false, false])

// Results.
const entry = { question: { answer: 'B', options: [{ optionId: 'o1', label: 'A' }, { optionId: 'o2', label: 'B' }] } }
assert.equal(questionResult(entry, { choice: 'o2', checked: true }), '对')
assert.equal(questionResult(entry, { choice: 'o1', checked: true }), '错')
assert.equal(questionResult(entry, { choice: 'o1', checked: false }), '没作答')
assert.equal(questionResult(entry, { choice: null, checked: true }), '没作答')

console.log('material practice machine checks passed')
