import assert from 'node:assert/strict'
import test from 'node:test'
import { applyGoldenTypography, proposeGoldenTypography } from './goldenTypography.mjs'
import { checkGoldenText } from './goldenText.mjs'

const fix = (text) => applyGoldenTypography(text)

test('double quotes take their direction from the neighbours', () => {
  assert.equal(fix('that your dog can "tell" whether you look.'), 'that your dog can “tell” whether you look.')
  assert.equal(fix('"We can rule out chance," she said.'), '“We can rule out chance,” she said.')
  assert.equal(fix('He said, "Go!"'), 'He said, “Go!”')
  assert.equal(fix('("Yes")'), '(“Yes”)')
})

test('ambiguous and measurement quotes are left for a person', () => {
  assert.equal(fix('a stray " here'), 'a stray " here')
  assert.equal(fix('He is 5\'6" tall.'), 'He is 5\'6" tall.')
  assert.equal(fix('Look at the \'em dash'), 'Look at the \'em dash')
})

test('apostrophes: contractions, possessives, single quotes, decades', () => {
  assert.equal(fix("tested the dogs' ability"), 'tested the dogs’ ability')
  assert.equal(fix("what about 8 o'clock? I don't know."), 'what about 8 o’clock? I don’t know.')
  assert.equal(fix("the word 'home' means"), 'the word ‘home’ means')
  assert.equal(fix("music of the '90s and 1990's"), 'music of the ’90s and 1990’s')
})

test('hyphens used as dashes become spaced en dashes; ranges and arithmetic stay', () => {
  assert.equal(fix('his uncle - a well-known actor - came'), 'his uncle – a well-known actor – came')
  assert.equal(fix('wait--what?'), 'wait – what?')
  assert.equal(fix('pages 10-12 and 5 - 3 = 2'), 'pages 10-12 and 5 - 3 = 2')
  assert.equal(fix('a well-known man'), 'a well-known man')
})

test('after fixing, the golden text checker finds no T1/T2 issue in the fixed spans', () => {
  const text = 'He said, "It\'s fine - really." The dogs\' owners laughed.'
  const fixed = fix(text)
  assert.deepEqual(checkGoldenText(fixed).filter((f) => /^T[12]\./u.test(f.ruleId)), [])
  for (const proposal of proposeGoldenTypography(text)) assert.match(proposal.reason, /\p{Script=Han}/u)
})
