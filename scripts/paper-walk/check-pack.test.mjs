// Fails if a title left at the foot of a page away from its table passes, an ordinary page end is called
// one, or a plan that breaks the planner's rules passes (BUB-734, BUB-530).
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkPlans } from './check-plan.mjs'
import { splitTitles } from './check-title-split.mjs'

const line = (text, top, left = 78, right = left + text.length * 5) => ({ text, top, bottom: top + 13, left, right })
const page = (lines, strokes = {}) => ({ lines, strokes: Array.from({ length: 842 }, (_, y) => strokes[y] ?? 0) })
const table = page([line('Age', 59.4, 61), line('1-3 years', 75)], { 60: 480, 74: 480 })
const foot = (text, right, strokes) => page([line('A paragraph above.', 680), line(text, 700, 78, right)], strokes)

test('a title whose table or picture starts the next page is found', () => {
  assert.deepEqual(splitTitles([foot('General recommendations for daily water intake'), table]), [{ page: 1, text: 'General recommendations for daily water intake' }])
  assert.equal(splitTitles([foot('2: Primary Activities (2023-2025)'), table]).length, 1)
  assert.equal(splitTitles([foot('Barriers to using shared mobility'), page([line('Shared mobility could be', 220)], { 80: 12 })]).length, 1, 'a picture')
  assert.equal(splitTitles([foot('The Silk Road'), page([], { 80: 12 })]).length, 1, 'a page that is one picture')
})

test('ordinary page ends are not', () => {
  const none = (name, ...pages) => assert.deepEqual(splitTitles(pages), [], name)
  none('text follows', foot('Event Overview'), page([line('Text goes on here', 59.4)], { 62: 9 }))
  none('a sentence', foot('The table shows how much.'), table)
  none('running text', foot('researchers used photos as a distraction during conversations and', 516), table)
  none('a list item', foot('• Key Theme: Cultural Dialogue'), table)
  none('a table that goes on', foot('15 credits', undefined, { 715: 480 }), table)
  none('a row of a table without borders', page([line('Adult', 700), line('£15', 700, 381)]), table)
  none('the last page', foot('General recommendations'))
})

const plan = extra => ({ pageCount: 8, tier: 'strict', blocks: 9, lineHeightPt: [17, 17], answerBoxHeightsMm: { application: 65, continuation: 57 }, ...extra })
const classes = (plans, old) => checkPlans(plans, old).problems.map(problem => problem.class)

test('plans are held to the planner rules', () => {
  const small = extra => ({ listening8: plan({ tier: 'continuous', ...extra }) })
  assert.deepEqual(classes(small({})), [])
  assert.deepEqual(classes(small({ lineHeightPt: [18, 18], answerBoxHeightsMm: { application: 40, continuation: 57 } })), ['R1 行距超过 17pt 但框没放满'])
  assert.deepEqual(classes(small({ pageCount: 7, lineHeightPt: [16, 16] })), ['R1 不足 8 页但行距或框没用满'])
  assert.deepEqual(classes(small({ answerBoxHeightsMm: { application: 30, continuation: 30 } }), small({ lineHeightPt: [16.75, 16.75] })), ['R1 行距升了但框减超过 50mm/档'])
  const large = (comfort, body = {}) => ({ noListening8: plan(body), listeningComfort: plan({ pageCount: 11, ...comfort }) })
  assert.deepEqual(classes(large({})), [])
  assert.deepEqual(classes(large({ answerBoxHeightsMm: { application: 40, continuation: 57 } })), ['R2 框比原计划小但不到 12 页'])
  assert.deepEqual(classes(large({ tier: 'flex15' })), ['R2 降档但没到 12 页或框没到下限'])
  assert.deepEqual(classes(large({ lineHeightPt: [16, 16] }), large({})), ['R2 同页数行距降、框没动'])
  assert.deepEqual(classes(null), ['拿不到分页计划'], 'no plan is no pass')
})

test('what the planner had to accept is listed to be looked at', () => {
  assert.deepEqual(checkPlans({ noListening8: plan({ clozeStartInfeasible: true }) }).warnings, ['noListening8 完形没能另起一页（clozeStartInfeasible）'])
})
