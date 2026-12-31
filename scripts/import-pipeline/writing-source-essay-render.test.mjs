// BUB-683：原卷范文自带标题、称呼和落款，所以它只能在作答框下面单独成篇；
// 作答框里只有题目给定的内容和接着给定内容写的 AI 范文，每样只出现一次。
import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { createRequire } from 'node:module'
import { createServer } from '../../app/node_modules/vite/dist/node/index.js'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
let vite, WritingPaperPage, EssayVariantBar, referenceEssaysToShow
before(async () => {
  vite = await createServer({ root: new URL('../../app', import.meta.url).pathname,
    logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom',
    cacheDir: new URL('../../.scratch/tmp/vite-source-essay-test', import.meta.url).pathname })
  ;({ WritingPaperPage } = await vite.ssrLoadModule('/src/features/paper-intelligence/WritingPaperPage.tsx'))
  ;({ referenceEssaysToShow } = await vite.ssrLoadModule('/src/features/paper-browse/RetainedWritingLecture.tsx'))
  ;({ EssayVariantBar } = await vite.ssrLoadModule('/src/features/paper-browse/WritingLectureV4.tsx'))
})
after(async () => { await vite?.close() })

const inlines = text => [{ kind: 'text', nodeId: `n:${text}`, text, marks: [] }]
const given = (role, text) => ({ inlines: inlines(text), givenPartId: `given:${role}`, role, text, placement: role === 'closing' || role === 'signature' ? 'bottom' : 'top' })
const render = (kind, givenTop, givenBottom, props) => {
  const html = renderToStaticMarkup(createElement(WritingPaperPage, { children: null, pageModel: { blocks: [{
    kind: 'answerBox', label: '作答框', answerRegionRef: `writing.${kind}-box`, givenTop, givenBottom }] }, ...props }))
  const text = part => part.replace(/<[^>]*>/gu, '\n').replaceAll('&#x27;', '\'').split('\n').map(line => line.trim()).filter(Boolean)
  const at = html.indexOf('data-model-answer-source="official"')
  const start = at < 0 ? html.length : html.lastIndexOf('<section', at)
  return { html, box: text(html.slice(0, start)), below: text(html.slice(start)) }
}
const times = (lines, wanted) => lines.filter(line => line === wanted).length

test('application: the box prints each given line once; the source essay stands below it, word for word', () => {
  const top = [given('title', 'Notice'), given('salutation', 'Dear Mr. Smith,')]
  const bottom = [given('closing', 'Yours,'), given('signature', 'Li Hua')]
  const source = 'Notice\n\nDear Smith,\n\nSource body.\n\nYours,\n\nLi Hua'
  const essay = body => `Notice\n\nDear Mr. Smith,\n\n${body}\n\nYours,\nLi Hua`
  for (const [shown, other] of [['Short.', 'A longer second version.'], ['A longer second version.', 'Short.']]) {
    const { html, box, below } = render('application', top, bottom, { lectureSourceEssay: source,
      lectureEssay: { essay: essay(shown), otherEssay: essay(other), bar: null } })
    for (const line of ['Notice', 'Dear Mr. Smith,', 'Yours,', 'Li Hua', shown]) assert.equal(times(box, line), 1, line)
    assert(!box.includes('Source body.') && !box.includes('Dear Smith,'), 'the source essay is not in the box')
    assert(!box.includes(other), 'the version not chosen only holds the height')
    assert(html.includes(`data-text="${other}"`), 'the version not chosen still holds the height')
    assert.deepEqual(below, ['参考范文', 'Notice', 'Dear Smith,', 'Source body.', 'Yours,', 'Li Hua'])
  }
})

test('older lectures: source essay alone leaves the box as printed; AI essay alone joins the given title', () => {
  const top = [given('title', 'Save the Food')]
  const alone = render('application', top, [], { lectureSourceEssay: 'Save the Food\nSource body.' })
  assert.deepEqual(alone.box, ['Save the Food'])
  assert.deepEqual(alone.below, ['参考范文', 'Save the Food', 'Source body.'])
  const ai = render('application', top, [], { lectureEssay: { essay: 'Save the Food\n\nAI body.', bar: createElement(EssayVariantBar) } })
  assert.equal(times(ai.box, 'Save the Food'), 1)
  assert.equal(times(ai.box, 'AI body.'), 1)
  assert(!ai.html.includes('role="radio"'), 'one version needs no switch')
})

test('older AI essays keep one paragraph per line after a given opening sentence', () => {
  const top = [given('title', 'Should We Join?'), given('opening', 'Good morning, everyone.')]
  const { box } = render('application', top, [], { lectureEssay: { bar: null,
    essay: 'Should We Join?\nGood morning, everyone. First reason.\nSecond reason.\nThank you for listening!' } })
  assert.deepEqual(box, ['Should We Join?', 'Good morning, everyone.', 'First reason.', 'Second reason.', 'Thank you for listening!'])
})

const entry = (id, texts) => ({ referenceId: id, authority: 'source_reference',
  paragraphs: texts.map((text, index) => ({ paragraphId: `${id}-${index}`, role: 'body', text })) })

test('continuation: one essay stored as two halves prints as one; two alternative essays stay two', () => {
  const starters = ['First start.', 'Second start.'].map((text, index) => ({ starterId: `s${index}`, contentRef: `c${index}`, text, inlines: inlines(text) }))
  const show = entries => render('continuation', starters, [], { unofficialReferenceEssays: entries }).below
  assert.deepEqual(show([entry('one', ['Para 1', 'First start. A.']), entry('two', ['Second start. B.'])]),
    ['参考范文', 'First start. A.', 'Second start. B.'])
  assert.deepEqual(show([entry('one', ['First start. A. Second start. B.']), entry('two', ['First start. C. Second start. D.'])]),
    ['参考范文', 'First start. A. Second start. B.', '参考范文', 'First start. C. Second start. D.'])
  assert.deepEqual(show([entry('empty', [])]), [], 'an entry without text prints no heading')
})

test('a lecture that stores only AI essays still shows the source essay of the paper', () => {
  const source = entry('source', ['Source body.']), unofficial = { ...entry('extra', ['Extra.']), provenance: 'unofficial' }
  assert.deepEqual(referenceEssaysToShow([source, unofficial], { modelAnswer: 'AI.' }), [source, unofficial])
  assert.deepEqual(referenceEssaysToShow([source, unofficial], { modelAnswer: 'AI.', officialModelAnswer: 'Source body.' }), [unofficial])
})

test('a source essay stored both in the lecture and in the paper prints once below the box', () => {
  const { below } = render('application', [given('title', 'Notice')], [], { lectureSourceEssay: 'Notice\n\nSource  body.',
    unofficialReferenceEssays: [entry('same', ['Notice', 'Source body.']), entry('second', ['Another essay.'])] })
  assert.deepEqual(below, ['参考范文', 'Notice', 'Source  body.', '参考范文', 'Another essay.'])
})

test('continuation: starters appear once in the box and the source essay stands below it', () => {
  const starters = ['One day it rained.', 'At last we met.'].map((text, index) => ({ starterId: `s${index}`, contentRef: `c${index}`, text, inlines: inlines(text) }))
  const { html, box, below } = render('continuation', starters, [], {
    lectureSourceEssay: 'One day it rained. Source one.\n\nAt last we met. Source two.',
    lectureEssay: { essay: 'One day it rained. AI one.\n\nAt last we met. AI two.',
      otherEssay: 'One day it rained. Other one.\n\nAt last we met. Other two.', bar: null } })
  for (const line of ['One day it rained.', 'At last we met.', 'AI one.', 'AI two.']) assert.equal(times(box, line), 1, line)
  assert(!box.some(line => line.includes('Source') || line.includes('Other')))
  assert(html.includes('data-text="One day it rained. Other one."'))
  assert(html.includes('pi-writing-essay-face" aria-hidden="true"'), 'the other version is a whole box of its own')
  assert.deepEqual(below, ['参考范文', 'One day it rained. Source one.', 'At last we met. Source two.'])
})

test('continuation: paragraph labels and quote styles do not make a starter print twice', () => {
  const starters = ['Para 1. One day it rained.', 'Turning back, he walked to the woman’s house.']
    .map((text, index) => ({ starterId: `s${index}`, contentRef: `c${index}`, text, inlines: inlines(text) }))
  const { html, box } = render('continuation', starters, [], { lectureEssay: { bar: null,
    essay: "Para 1. One day it rained. AI one.\n\nTurning back, he walked to the woman's house. AI two." } })
  assert(!html.includes('data-writing-answer-supplement'), 'both paragraphs join their starter')
  assert.deepEqual(box, ['Para 1. One day it rained.', 'AI one.', 'Turning back, he walked to the woman’s house.', 'AI two.'])
})
