import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WALK_PARTS, buildWalkFindings as buildWithParts, compareWalkRounds, hardPublishWalkReport, listeningWalkPart, openedRevision, routeOf, walkFindingsMarkdown, walkPartsNotRun } from './walkFindings.mjs'

const ALL_RAN = WALK_PARTS.map(([part]) => ({ part, status: 'ran' }))
const partsWith = (part, status, reason) => ALL_RAN.map((entry) => entry.part === part ? { part, status, reason } : entry)
const buildWalkFindings = (input) => buildWithParts({ parts: ALL_RAN, ...input })

test('rules route by root cause: paper content to repair, site code to a ticket', () => {
  assert.deepEqual(routeOf('T1.straight-double-quote'), { rootCause: 1, route: 'repair' })
  assert.deepEqual(routeOf('T5.section-heading-spacing'), { rootCause: 6, route: 'code-ticket' })
  assert.deepEqual(routeOf('W8.paragraph-not-split'), { rootCause: 2, route: 'repair' })
  assert.deepEqual(routeOf('W7.mobile-chrome-covers'), { rootCause: 5, route: 'code-ticket' })
  assert.deepEqual(routeOf('P1.title-orphan'), { rootCause: 5, route: 'code-ticket' })
  assert.deepEqual(routeOf('L1.cue-tone-residue'), { rootCause: 3, route: 'repair' })
  assert.deepEqual(routeOf('W0.page-not-loaded'), { rootCause: 5, route: 'owner' })
  assert.deepEqual(routeOf('X9.something-new'), { rootCause: 8, route: 'owner' })
})

test('answer changes repair only when the Owner allowed that rule; content candidates go to repair', () => {
  const rows = [
    { ruleId: 'A1.grammar-answer-capitalized-mid-sentence', level: 'fail', source: '答案', excerpt: '60 Compared' },
    { ruleId: 'T1.straight-double-quote', level: 'fail', source: '网页', excerpt: 'said, "Go' },
    { ruleId: 'T1.straight-double-quote', level: 'fail', source: '网页', excerpt: 'said, "Go' },
    { ruleId: 'W8.paragraph-not-split', level: 'candidate', source: '网页', excerpt: 'long paragraph' },
    { ruleId: 'W7.mobile-chrome-covers', level: 'fail', source: '手机', excerpt: '39%' },
  ]
  const asked = buildWalkFindings({ paperId: 'p', rows })
  assert.equal(asked.findings.length, 4, 'the same finding twice is one entry')
  assert.equal(asked.findings.find((f) => f.ruleId.startsWith('A1')).route, 'owner')
  assert.equal(asked.findings.find((f) => f.ruleId.startsWith('W8')).route, 'repair')
  assert.deepEqual(asked.counts, { fail: 3, candidate: 1, repair: 2, owner: 1, codeTicket: 1, notRun: 0 })
  assert.equal(asked.clean, false)

  const allowed = buildWalkFindings({ paperId: 'p', rows, approvedAnswerRules: ['A1.grammar-answer-capitalized-mid-sentence'] })
  assert.equal(allowed.findings.find((f) => f.ruleId.startsWith('A1')).route, 'repair')
})

test('a paper with only site-wide code findings is clean', () => {
  const report = buildWalkFindings({ paperId: 'p', version: 'v2', rows: [
    { ruleId: 'W7.mobile-chrome-covers', level: 'fail', source: '手机', excerpt: '39%' },
    { ruleId: 'T7.unbalanced-quotes', level: 'candidate', source: '网页', excerpt: '“a' },
  ] })
  assert.equal(report.clean, true)
  assert.match(walkFindingsMarkdown(report), /自身没有不合格项/u)
  assert.match(walkFindingsMarkdown(report), /\| W7\.mobile-chrome-covers \| 不合格 \| 全站代码单 \| 5 \| 1 \| 手机 \|/u)
})

test('a PDF layout failure blocks promotion; the hard-publish report carries the two gate numbers', () => {
  const report = buildWalkFindings({ paperId: 'p', revisionId: 'rev-1', rows: [
    { ruleId: 'P1.title-orphan', level: 'fail', source: 'PDF', excerpt: 'p3' },
    { ruleId: 'W7.mobile-chrome-covers', level: 'fail', source: '手机', excerpt: '39%' },
  ] })
  assert.equal(report.blockers, 0)
  assert.equal(report.layoutFailures, 1)
  assert.equal(report.clean, false)
  const compact = hardPublishWalkReport(report)
  assert.deepEqual([compact.paperId, compact.revisionId, compact.blockers, compact.layoutFailures], ['p', 'rev-1', 0, 1])
  assert.equal(compact.rules.length, 2)
})

test('a repair round is judged by the earlier repair items and any new paper-owned fail', () => {
  const quote = { ruleId: 'T1.straight-double-quote', level: 'fail', source: '网页', excerpt: 'said, "Go' }
  const dash = { ruleId: 'T2.hyphen-as-dash', level: 'fail', source: '网页', excerpt: 'him - and' }
  const site = { ruleId: 'W7.mobile-chrome-covers', level: 'fail', source: '手机', excerpt: '39%' }
  const broke = { ruleId: 'T3.space-before-punctuation', level: 'fail', source: '网页', excerpt: 'him , and' }
  const before = buildWalkFindings({ paperId: 'p', rows: [quote, dash, site] })
  const after = buildWalkFindings({ paperId: 'p', rows: [dash, site, broke] })
  const diff = compareWalkRounds(before, after)
  assert.equal(diff.fixed.length, 1)
  assert.match(diff.fixed[0], /^T1\./u)
  assert.match(diff.remaining[0], /^T2\./u)
  assert.deepEqual(diff.regressions.map((key) => key.split('|')[0]), ['T3.space-before-punctuation'])
})

test('a blank number spaced from its mark: PDF extraction artifact dropped, web text repaired', () => {
  const report = buildWalkFindings({ paperId: 'p', rows: [
    { ruleId: 'T3.space-before-punctuation', level: 'fail', source: 'largeComplete', excerpt: 'thers: 36 . But if you over' },
    { ruleId: 'T3.space-before-punctuation', level: 'fail', source: 'economy8', excerpt: 'heir 44 , the garden beco' },
    { ruleId: 'T3.space-before-punctuation', level: 'fail', source: 'largeComplete', excerpt: 'he looked at him , and said so' },
    { ruleId: 'T3.space-before-punctuation', level: 'fail', source: '网页', excerpt: 's story as an 46 . It reminds her ' },
  ] })
  assert.deepEqual(report.findings.map((f) => `${f.source}:${f.route}`).sort(), ['largeComplete:repair', '网页:repair'])
})

test('renderer spacing and known false positives do not reach repair (太原二模 2026-12-10)', () => {
  const report = buildWalkFindings({ paperId: 'p', rows: [
    { ruleId: 'T3.option-label-spacing', level: 'fail', source: '网页', excerpt: 'last paragraph? A.Trendy products' },
    { ruleId: 'T2.em-dash-in-english', level: 'fail', source: 'answerOnly', excerpt: '写作示例： Wait — had I forgotten' },
    { ruleId: 'T2.em-dash-in-english', level: 'fail', source: '网页', excerpt: 'he said — and left' },
    { ruleId: 'L1.sound-before-first-word', level: 'candidate', source: '听力', excerpt: 'listening-text-8：开头首词前有 0.45 秒人声' },
    { ruleId: 'S1.paragraph-split', level: 'candidate', source: '网页', excerpt: 'story-inspired ⏎ artworks' },
  ] })
  const route = (id, source) => report.findings.find((f) => f.ruleId === id && (!source || f.source === source))?.route
  assert.equal(route('T3.option-label-spacing'), 'code-ticket')
  assert.equal(route('T2.em-dash-in-english', 'answerOnly'), undefined)
  assert.equal(route('T2.em-dash-in-english', '网页'), 'repair')
  assert.equal(route('L1.sound-before-first-word'), 'repair')
  assert.equal(route('S1.paragraph-split'), 'repair')
})

test('a listening step that threw, or a paper with listening but no segments, is not a pass (BUB-627)', () => {
  const thrown = buildWalkFindings({ paperId: 'p', revisionId: 'rev-1', parts: partsWith('listening', 'failed', 'ffmpeg 失败'),
    rows: [{ ruleId: 'X0.listening-check-failed', level: 'candidate', source: '听力', excerpt: 'ffmpeg 失败' }] })
  assert.equal(thrown.clean, false)
  assert.equal(thrown.blockers, 1, 'the number the hard publish gate reads')
  assert.equal(hardPublishWalkReport(thrown).parts.at(-1).status, 'failed')
  assert.match(walkFindingsMarkdown(thrown), /不算通过。没跑成：听力（ffmpeg 失败）/u)

  const asset = { content: { groups: { 'group:listening:text-1': {} } } }
  const audio = { url: '/a.mp3', segments: [{ segmentId: 's1' }] }
  assert.equal(listeningWalkPart({ audio, asset }), null, 'segments present: check them')
  assert.equal(listeningWalkPart({ audio: { ...audio, segments: [] }, asset }).status, 'failed')
  assert.equal(listeningWalkPart({ audio: null, asset }).status, 'failed')
  assert.equal(listeningWalkPart({ audio, asset, skipped: true }).status, 'failed')
  const none = listeningWalkPart({ audio: null, asset: { content: { groups: { 'group:reading:a': {} } } } })
  assert.equal(none.status, 'not_needed')
  assert.equal(buildWalkFindings({ paperId: 'p', rows: [], parts: partsWith('listening', none.status, none.reason) }).clean, true)
})

test('a part nobody reported counts as not run, also in a report from before the parts existed', () => {
  assert.equal(buildWithParts({ paperId: 'p', rows: [] }).clean, false)
  assert.deepEqual(walkPartsNotRun({ clean: true }).map(({ part }) => part), WALK_PARTS.map(([part]) => part))
})

test('an earlier listening item is not called fixed when listening did not run again', () => {
  const cut = { ruleId: 'L1.sound-before-first-word', level: 'candidate', source: '听力', excerpt: 's1' }
  const quote = { ruleId: 'T1.straight-double-quote', level: 'fail', source: '网页', excerpt: '"Go' }
  const before = buildWalkFindings({ paperId: 'p', rows: [cut, quote] })
  const diff = compareWalkRounds(before, buildWalkFindings({ paperId: 'p', rows: [], parts: partsWith('listening', 'failed') }))
  assert.deepEqual([diff.fixed.length, diff.remaining.length], [1, 1])
  assert.match(diff.remaining[0], /^L1\./u)
})

test('the report names the revision the page opened; another one than asked for proves nothing', () => {
  const open = { productReview: { detail: { published: { revisionId: 'rev-new' } } }, reviewRevision: null }
  const parts = WALK_PARTS.map(([part]) => ({ part, status: 'ran' }))
  assert.deepEqual(openedRevision({ open, expected: 'rev-new', parts }), { revisionId: 'rev-new', parts })
  assert.equal(openedRevision({ open, parts }).revisionId, 'rev-new', 'nothing asked for: report what was open')
  const old = openedRevision({ open, expected: 'rev-old', parts })
  assert.equal(old.revisionId, 'rev-new')
  assert.equal(old.parts.every(({ status, reason }) => status === 'failed' && /rev-old/u.test(reason)), true)
  assert.equal(openedRevision({ open: {}, expected: 'rev-old', parts }).parts[0].status, 'failed', 'a page that does not say is not proof')
})
