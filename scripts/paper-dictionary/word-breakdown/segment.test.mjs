import assert from 'node:assert/strict'
import test from 'node:test'
import { morpholexAgrees, parseMorpholex, segmentDerivation, verbRootForIon } from './segment.mjs'

const show = seg => seg && [...seg.prefixes.map(p => `${p}-`), seg.base, ...seg.suffixes.map(s => `-${s}`)].join(' ')

test('拼得回来的拆法', () => {
  assert.equal(show(segmentDerivation('unhappiness', 'happy')), 'un- happy -ness')
  assert.equal(show(segmentDerivation('unforgettable', 'forget')), 'un- forget -able')
  assert.equal(show(segmentDerivation('reconsider', 'consider')), 're- consider')
  assert.equal(show(segmentDerivation('carefully', 'careful')), 'careful -ly')
  assert.equal(show(segmentDerivation('truly', 'true')), 'true -ly')
  assert.equal(show(segmentDerivation('possibility', 'possible')), 'possible -ity')
  assert.equal(show(segmentDerivation('re-engineer', 'engineer')), 're- engineer')
  assert.equal(show(segmentDerivation('unreliable', 'rely')), 'un- rely -able')
})

test('拼不回来、或 -y 后面接错后缀的不拆', () => {
  assert.equal(segmentDerivation('ranger', 'ring'), null)
  assert.equal(segmentDerivation('differentiation', 'different'), null)
})

test('MorphoLex 核对：前缀、词根都要一致', () => {
  const morpholex = new Map([
    ['unhappiness', '<un<{(happy)}>ness>'], ['happy', '{(happy)}'],
    ['internationally', '<inter<{(nation)}>al>>ly>'], ['international', '<inter<{(nation)}>al>'],
    ['butter', '{(butter)}'], ['petty', '{(petty)}'], ['misunderstanding', '<mis<{(understand)}'],
  ])
  assert.deepEqual(parseMorpholex('<un<{(happy)}>ness>'), { prefixes: ['un'], roots: ['happy'], suffixes: ['ness'] })
  assert.equal(morpholexAgrees({ word: 'unhappiness', prefixes: ['un'], base: 'happy', suffixes: ['ness'] }, morpholex), true)
  assert.equal(morpholexAgrees({ word: 'internationally', prefixes: [], base: 'international', suffixes: ['ly'] }, morpholex), true)
  assert.equal(morpholexAgrees({ word: 'butter', prefixes: [], base: 'butt', suffixes: ['er'] }, morpholex), false)
  assert.equal(morpholexAgrees({ word: 'petty', prefixes: [], base: 'pet', suffixes: ['y'] }, morpholex), false)
  assert.equal(morpholexAgrees({ word: 'misunderstanding', prefixes: ['mis'], base: 'understand', suffixes: ['ing'] }, morpholex), true)
  assert.equal(morpholexAgrees({ word: 'nowhere-in-list', prefixes: [], base: 'list', suffixes: [] }, morpholex), null)
})

test('-ion 名词优先挂动词词根', () => {
  const known = new Set(['produce', 'product', 'describe', 'receive'])
  const isKnown = form => known.has(form) ? form : null
  assert.equal(show(verbRootForIon('reproduction', isKnown)), 're- produce -ion')
  assert.equal(show(verbRootForIon('production', isKnown)), 'produce -ion')
  assert.equal(show(verbRootForIon('description', isKnown)), 'describe -ion')
  assert.equal(show(verbRootForIon('reception', isKnown)), 'receive -ion')
  assert.equal(verbRootForIon('happiness', isKnown), null)
})
