import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { checkUnmarkedHeadings } from './fast-import.mjs'
import { glanceMessage, sentenceHeadsToGlanceAt, headingLikeLines, shortLinesToGlanceAt, untitledFamilyMessage, unmarkedHeadingMessage, unmarkedHeadings } from './lib-unmarked-headings.mjs'

const LONG = 'These museums are always free, or free on specific days of the week, so plan your visit around them and take a friend along.'
const FULL = { x: 0.09, width: 0.82 }
const line = (text, { role = 'body', region = FULL, page = 2 } = {}) => ({ text, role, region, page })
const paper = (lines, { family = 'reading', slot = 'reading-a' } = {}) => ({ groups: [{
  groupId: `group:paper-x:${slot}`, family,
  blocks: lines.map(({ text, role, region, page }, index) => ({
    kind: 'paragraph', blockId: `block:paper-x:${slot}:${index + 1}`, role,
    content: text.split(/(__\d+__)/u).filter(Boolean).map(part => /^__\d+__$/u.test(part)
      ? { kind: 'blank_ref', blankId: `blank:paper-x:${part.replaceAll('_', '')}` } : { kind: 'text', text: part }),
    source: region ? { kind: 'page_region', documentId: 'question-source-1', page, region: { y: index / 20, height: 0.01, ...region } } : { kind: 'docx' },
  })) }] })
const texts = lines => lines.map(({ text }) => text)

test('a centred title printed as body text stops, with its page', () => {
  // 南开 2024-10 先导卷第一版的阅读 A 篇名。
  const found = headingLikeLines(paper([
    line('Harvard On-Campus Information Sessions & Tours', { region: { x: 0.32, width: 0.36 } }), line(LONG), line(LONG)]))
  assert.deepEqual(found.map(({ text, place, page, centred }) => ({ text, place, page, centred })),
    [{ text: 'Harvard On-Campus Information Sessions & Tours', place: '篇名', page: 2, centred: true }])
  assert.match(unmarkedHeadingMessage(found), /reading-a 第 2 页 · 像篇名（居中）：Harvard/u)
  assert.match(unmarkedHeadingMessage(found), /--redo-from subtitles-watermarks/u)
})

test('a centred line counts whatever it ends with', () => {
  const at = { region: { x: 0.28, width: 0.44 } }
  for (const text of ['Will I Face Reverse (反向的) Culture Shock?', 'Emoji（表情符号）'])
    assert.deepEqual(texts(headingLikeLines(paper([line(text, at), line(LONG)]))), [text])
})

test('the column decides what is centred on a page of two columns', () => {
  const column = { x: 0.53, width: 0.42 }
  const body = [line(LONG, { region: column }), line(LONG, { region: column })]
  assert.equal(headingLikeLines(paper([line('Open every day of the week.', { region: { x: 0.65, width: 0.18 } }), ...body])).length, 1)
  // In the middle of the page, at the left edge of its column.
  assert.equal(headingLikeLines(paper([line('Open every day of the week.', { region: { x: 0.53, width: 0.1 } }), ...body])).length, 0)
})

test('lines the lecture would guess to be heads stop, without a position too', () => {
  const found = headingLikeLines(paper([line(LONG, { region: null }), line('Penn Accessible Transit', { region: null }),
    line(LONG, { region: null }), line('Indego', { region: null }), line(LONG, { region: null })]))
  assert.deepEqual(texts(found), ['Penn Accessible Transit', 'Indego'])
  assert.ok(found.every(({ place, centred }) => place === '小标题' && !centred))
})

test('marks and a reasoned "not a heading" answer; an answer without a reason does not', () => {
  const lines = role => paper([line('Free NYC Museums', { role, region: { x: 0.44, width: 0.15 } }), line(LONG), line(LONG)])
  assert.deepEqual(unmarkedHeadings(lines('title'), []), [])
  const flag = extra => [{ notHeadings: [{ page: 'question-source-1-p02', text: 'Free  NYC Museums', ...extra }] }]
  assert.deepEqual(unmarkedHeadings(lines('body'), flag({ reason: '广告语' })), [])
  assert.equal(unmarkedHeadings(lines('body'), flag({})).length, 1)
  assert.equal(unmarkedHeadings(lines('body'), [{ titles: [{ text: 'Free NYC Museums' }] }]).length, 1)
})

test('a passage with marked heads asks only about centred lines', () => {
  const found = headingLikeLines(paper([line('Children’s Discovery Museum', { role: 'title' }),
    line('General Information about Group Play', { region: { x: 0.35, width: 0.3 } }), line(LONG),
    line('Private Group Play', { role: 'subtitle' }), line('Group Play $7/person', { region: { x: 0.09, width: 0.2 } }), line(LONG)]))
  assert.deepEqual(texts(found), ['General Information about Group Play'])
})

test('other short lines of a marked passage are shown, not stopped, until somebody says what they are', () => {
  const marked = paper([line(LONG), line('The Hayes Hall', { role: 'subtitle' }), line('Park Place, Cardiff CF10 3LN'), line(LONG)])
  assert.deepEqual(unmarkedHeadings(marked, []), [])
  assert.deepEqual(texts(shortLinesToGlanceAt(marked, [])), ['Park Place, Cardiff CF10 3LN'])
  assert.match(glanceMessage(shortLinesToGlanceAt(marked, [])), /1 行短行没标[^]*reading-a 第 2 页：Park Place/u)
  assert.deepEqual(shortLinesToGlanceAt(marked, [{ notHeadings: [{ text: 'Park Place, Cardiff CF10 3LN', reason: '地址' }] }]), [])
  assert.deepEqual(shortLinesToGlanceAt(paper([line(LONG), line('Park Place, Cardiff CF10 3LN'), line(LONG)]), []), [])
})

test('a short question alone above the passage is asked about at the left too', () => {
  assert.deepEqual(texts(headingLikeLines(paper([line('Is Conservation volunteer work in Peru right for me?', { region: { x: 0.09, width: 0.45 } }), line(LONG)]))),
    ['Is Conservation volunteer work in Peru right for me?'])
  assert.deepEqual(headingLikeLines(paper([line(LONG), line('Will it work?', { region: { x: 0.09, width: 0.2 } }), line(LONG)])), [])
})

test('cut sentences, table cells, listening and writing do not stop', () => {
  assert.deepEqual(headingLikeLines(paper([line(LONG), line('through several distinct periods'), line(LONG)])), [])
  assert.deepEqual(headingLikeLines(paper([line('To whom it may concern'), line(LONG)], { family: 'application-writing', slot: 'writing-application' })), [])
  const cells = paper([line(LONG), line('Opening Hours', { region: { x: 0.4, width: 0.2 } }), line(LONG)])
  cells.groups[0].blocks[1].blockId = 'block:paper-x:reading-a:2:cell-1-1'
  assert.deepEqual(headingLikeLines(cells), [])
})

test('the import stops until the lines are answered, and leaves a settled paper alone', t => {
  const paperDir = mkdtempSync(path.join(os.tmpdir(), 'eqb-headings-'))
  t.after(() => rmSync(paperDir, { recursive: true, force: true }))
  const ctx = (steps, status) => ({ paperId: 'p', paperDir, work: paperDir, fast: paperDir, state: { steps, data: { status } } })
  const done = { finishedAt: '2026-12-24T00:00:00Z' }
  mkdirSync(path.join(paperDir, 'materialization'))
  mkdirSync(path.join(paperDir, 'source-flags'))
  const flags = value => writeFileSync(path.join(paperDir, 'source-flags/p01.json'), JSON.stringify(value))
  writeFileSync(path.join(paperDir, 'materialization/nck1-source-materialization-v1.json'), JSON.stringify(paper([line('Win Theatre Tokens'), line(LONG)])))
  flags({})
  const check = (steps, status) => checkUnmarkedHeadings(ctx(steps, status), [])
  assert.throws(() => check({ 'subtitles-watermarks': done }), error => /Win Theatre Tokens/u.test(error.message)
    && error.details.resume === 'node scripts/import-pipeline/fast-import.mjs after-proofread p --redo-from subtitles-watermarks')
  assert.equal(check({ 'subtitles-watermarks': done, 'round2-requests': done }), undefined)
  assert.equal(check({ 'subtitles-watermarks': done }, 'local_ready'), undefined)
  // Written after the marking step ran: asked until that step runs again; told to a step that stopped: not asked twice.
  flags({ titles: [{ text: 'Win Theatre Tokens' }] })
  assert.throws(() => check({ 'subtitles-watermarks': done }))
  assert.equal(check({}), undefined)
})

test('the title of a cloze or grammar passage is named and never stops', () => {
  const grammar = paper([line('Chinese Landscape Painting'), line(LONG)], { family: 'grammar-fill', slot: 'grammar-fill' })
  assert.deepEqual(unmarkedHeadings(grammar, []), [])
  assert.match(untitledFamilyMessage(grammar), /grammar-fill 第 2 页：Chinese Landscape Painting/u)
  assert.equal(untitledFamilyMessage(paper([line('Win Theatre Tokens'), line(LONG)])), '')
})

test('two short sentences standing above their own paragraphs are shown as possible heads, one is not', () => {
  const heads = ['Eat healthy, exercise, and get enough rest.', '__38__.', 'Look for work-study opportunities.']
  const passage = paper([line('How to Be Successful in College', { role: 'title' }), ...heads.flatMap(text => [line(text), line(LONG)])], { family: 'seven-choices', slot: 'seven-choices' })
  assert.deepEqual(texts(sentenceHeadsToGlanceAt(passage, [])), heads)
  assert.deepEqual(unmarkedHeadings(passage, []), [])
  assert.deepEqual(sentenceHeadsToGlanceAt(paper([line(LONG), line('Trost thinks so.'), line(LONG)]), []), [])
})
