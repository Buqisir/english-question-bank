import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkGivenPlaces, classifyWritingGivens, givenLines, isClosingLine, roomBetween } from './writingGivenRoles.mjs'

// Places are those of the live papers named in each row (question page, fractions of the page).
const at = (x, y, width, height, page = 9) => ({ kind: 'page_region', documentId: 'question-source-1', page, region: { x, y, width, height } })
const given = (role, text, source) => ({ role, text, source })
const MISPLACED = [
  ['安徽六校 2025-02', [given('opening', 'Hello, everyone!', at(.0915, .7227, .1159, .0113)), given('opening', 'That’s all. Thank you!', at(.1268, .8985, .1545, .0119))], ['opening', 'closing']],
  ['莆田 2026-05', [given('salutation', 'Dear fellow students,', at(.0907, .7274, .1738, .0131)), given('opening', 'Thank you!', at(.1285, .8599, .0882, .0131))], ['salutation', 'closing']],
  ['江西三新 2026-12', [given('salutation', 'Dear teachers and friends,', at(.0907, .7916, .22, .0125)), given('opening', 'Thank you!', at(.1285, .8557, .0949, .0125))], ['salutation', 'closing']],
  ['淄博 2026-05', [given('salutation', 'Dear teachers and fellow students,', at(.0907, .791, .2846, .0131)), given('opening', 'Thank you for listening!', at(.1285, .8682, .1914, .0131))], ['salutation', 'closing']],
  ['绍兴 2025-11', [given('salutation', 'Dear fellow students,', at(.0907, .712, .1746, .0125)), given('opening', 'Thank you.', at(.1268, .8818, .0898, .0131))], ['salutation', 'closing']],
  ['嘉兴 2025-12', [given('title', 'Dear Mr. Smith,\n\nYours,\nLi Hua', at(.0924, .7274, .817, .1591))], ['salutation', 'closing', 'signature']],
  ['only the end of the letter is printed', [given('opening', 'Yours,', at(.8, .84, .05, .012)), given('opening', 'Li Hua', at(.8, .86, .05, .012))], ['closing', 'signature']],
  ['南昌 2025-09', [given('title', 'If I have to use a word to define my previous year, it will be', at(.1226, .1645, .4215, .016))], ['opening']],
]
const RIGHT = [
  ['大连 2025-07: the diary date is printed on top', [given('title', 'What success means to me', at(.4064, .519, .1906, .0089)), given('opening', 'Friday, July 18, 2025', at(.7817, .538, .1276, .0095))]],
  ['安徽 A10 2025-09', [given('title', 'Notice', at(.4769, .519, .047, .0089)), given('salutation', 'Dear schoolmates,', at(.0915, .5422, .1318, .0101)),
    given('signature', 'English Corner', at(.8002, .6395, .11, .0113)), given('signature', 'September 26, 2025', at(.7666, .658, .1436, .0113))]],
  ['青岛 2026-02 高二: two topics to choose from', [given('title', 'A Thank-You Note to ________', at(.34, .5, .18, .01)), given('title', 'An Apology to ________', at(.37, .6, .12, .01))]],
  ['腾云 2025-08: thanks for something opens the letter', [given('salutation', 'Dear Kathy,', at(.09, .7, .1, .012)), given('opening', 'Thank you for creating a new elective.', at(.126, .72, .3, .012))]],
  ['thanks for the support right under the salutation', [given('salutation', 'Dear Jim,', at(.09, .7, .1, .012)), given('opening', 'Thank you for your support.', at(.126, .72, .3, .012))]],
  ['a topic that reads like thanks', [given('title', 'Many Thanks', at(.44, .5, .12, .01))]],
  ['a letter without writing lines', [given('salutation', 'Dear Jack,', at(.09, .7, .1, .012)), given('opening', 'I took part last week.', at(.126, .72, .3, .012)), given('closing', 'Yours,', at(.8, .74, .05, .012)), given('signature', 'Li Hua', at(.8, .76, .05, .012))]],
  ['a centred title', [given('title', 'The future depends on what you do today', at(.33, .5, .34, .01))]],
  ['六校联考 2025-10: a long title', [given('title', '感恩父母教育活动：the SGTOP campaign (the Show Gratitude to Our Parents campaign)', at(.13, .5, .62, .01))]],
]

test('a line printed below the writing room but stored on top is found, with the role its place says', () => {
  for (const [name, givens, roles] of MISPLACED) {
    const findings = checkGivenPlaces(givens)
    assert.equal(findings.length, 1, name)
    assert.deepEqual(findings[0].roles, roles, name)
    const lines = givenLines(givens)
    assert.deepEqual(checkGivenPlaces(lines.map((line, index) => ({ ...line, role: roles[index] }))), [], `${name}: repaired`)
  }
})

test('a box whose lines are in place passes', () => {
  for (const [name, givens] of RIGHT) assert.deepEqual(checkGivenPlaces(givens), [], name)
})

test('the import reads the place first and the wording second', () => {
  for (const [name, givens, roles] of MISPLACED.filter(([, givens]) => givens.length > 1)) {
    assert.deepEqual(classifyWritingGivens(givens).map(entry => entry.assumed), roles, name)
  }
  assert.deepEqual(classifyWritingGivens(RIGHT[1][1]).map(entry => entry.assumed), ['title', 'salutation', 'signature', 'signature'])
  assert.deepEqual(classifyWritingGivens(RIGHT[0][1]).map(entry => entry.assumed), ['title', 'opening'], 'a date on top stays on top')
  assert.deepEqual(classifyWritingGivens([{ text: 'Many Thanks', source: at(.44, .5, .12, .01) }]), [{ role: 'title', assumed: 'title' }])
  assert.deepEqual(classifyWritingGivens([{ text: 'Dear Jim,', source: at(.09, .7, .1, .012) }, { text: 'Thank you for your support.', source: at(.126, .72, .3, .012) }])[1], { role: 'opening', assumed: 'opening' })
  // A DOCX part has no place: the wording alone still knows an ending, and asks about the rest.
  const part = text => ({ text, source: { kind: 'docx_part' } })
  assert.deepEqual(classifyWritingGivens([part('Dear all,'), part('Thank you!')]).map(entry => entry.role), ['salutation', 'closing'])
  assert.deepEqual(classifyWritingGivens([part('Dear all,'), part('English Corner')]).map(entry => entry.role), ['salutation', null])
})

test('closing lines are whole lines', () => {
  for (const text of ['Yours,', 'Yours sincerely,', 'Warm regards,', 'Thank you !', 'Thanks for listening!', 'That\'s all. Thank you!', 'Thank you for your attention.']) assert.ok(isClosingLine(text), text)
  for (const text of ['Thank you for creating a new elective.', 'Thanks for sharing the case with me.', 'Love', 'Best Friends', 'Li Hua']) assert.ok(!isClosingLine(text), text)
})

test('lines on different pages have no measurable room between them', () => {
  assert.equal(roomBetween(given('opening', 'a', at(.1, .9, .1, .01, 8)), given('closing', 'b', at(.1, .1, .1, .01, 9))), null)
})
