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

test('v5 replay contract: proposals for a fixed text stay byte-identical', () => {
  const text = 'He said, "It\'s the dogs\' ability - not luck." The word \'home\' -- \'90s--yes 5\'6" tall.'
  assert.equal(JSON.stringify(proposeGoldenTypography(text)), JSON.stringify(SNAPSHOT))
})

const SNAPSHOT = [
  {
    "start": 9,
    "before": "\"",
    "after": "“",
    "ruleId": "G1.straight-double-quote",
    "reason": "直双引号按金样改为开引号 “（后接文字）。"
  },
  {
    "start": 12,
    "before": "'",
    "after": "’",
    "ruleId": "G2.straight-apostrophe",
    "reason": "词内撇号（缩写或所有格）按金样用 ’。"
  },
  {
    "start": 23,
    "before": "'",
    "after": "’",
    "ruleId": "G2.straight-apostrophe",
    "reason": "词尾撇号或闭单引号按金样用 ’。"
  },
  {
    "start": 32,
    "before": " - ",
    "after": " – ",
    "ruleId": "G3.hyphen-as-dash",
    "reason": "英文词语间用连字符「 - 」当破折号，按金样改为前后各一空格的 en dash「 – 」。"
  },
  {
    "start": 44,
    "before": "\"",
    "after": "”",
    "ruleId": "G1.straight-double-quote",
    "reason": "直双引号按金样改为闭引号 ”（前接文字）。"
  },
  {
    "start": 55,
    "before": "'",
    "after": "‘",
    "ruleId": "G2.straight-apostrophe",
    "reason": "直单引号按金样改为开单引号 ‘（后文有对应的闭引号）。"
  },
  {
    "start": 60,
    "before": "'",
    "after": "’",
    "ruleId": "G2.straight-apostrophe",
    "reason": "词尾撇号或闭单引号按金样用 ’。"
  },
  {
    "start": 61,
    "before": " -- ",
    "after": " – ",
    "ruleId": "G3.hyphen-as-dash",
    "reason": "英文词语间用连字符「 -- 」当破折号，按金样改为前后各一空格的 en dash「 – 」。"
  },
  {
    "start": 65,
    "before": "'",
    "after": "’",
    "ruleId": "G2.straight-apostrophe",
    "reason": "年代省略撇号（如 ’90s）按金样用 ’。"
  },
  {
    "start": 69,
    "before": "--",
    "after": " – ",
    "ruleId": "G3.hyphen-as-dash",
    "reason": "英文词语间用连字符「--」当破折号，按金样改为前后各一空格的 en dash「 – 」。"
  }
]
