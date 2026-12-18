import { deepStrictEqual, equal, ok } from 'node:assert/strict'
import test from 'node:test'
import { paragraphJoinSourceLocator } from '../../shared/paper-canonical/crossPageParagraphJoin.mjs'
import {
  blockText, indentedLines, lineStarts, mergeParagraphSummaries, remapLecturesForJoin, verifyParagraphJoin, verifyParagraphNotSplit,
} from './lib-structure-repair.mjs'

// One paragraph item: each line is [x, words…]; lines are 0.02 apart from top.
function item(page, itemId, top, lines) {
  const observations = lines.flatMap(([x, ...words], row) => words.map((text, index) => ({
    observationId: `${itemId}:w${row}-${index}`, text,
    region: { x: x + index * 0.08, y: top + row * 0.02, width: 0.07, height: 0.009 },
  })))
  const confirmed = { itemId, observationIds: observations.map(entry => entry.observationId), text: lines.map(line => line.slice(1).join(' ')).join(' ') }
  const source = paragraphJoinSourceLocator('doc', page, confirmed, observations)
  const block = { blockId: `block:${itemId}`, kind: 'paragraph', role: 'body', source, content: [{ kind: 'text', text: confirmed.text }] }
  return { page, observations, confirmed, block }
}

function sources(items) {
  const pages = [...new Set(items.map(entry => entry.page))]
  return {
    materialization: { groups: [{ groupId: 'group:g', blocks: items.map(entry => entry.block) }] },
    evidence: { documents: [{ documentId: 'doc', pages: pages.map(page => ({ page, observations: items.filter(entry => entry.page === page).flatMap(entry => entry.observations) })) }] },
    confirmation: { documents: [{ documentId: 'doc', pages: pages.map(page => ({ page, orderedItems: items.filter(entry => entry.page === page).map(entry => entry.confirmed) })) }] },
  }
}

test('lineStarts keeps a short dash and descenders on their line', () => {
  const box = (x, y, height) => ({ region: { x, y, width: 0.05, height } })
  deepStrictEqual(lineStarts([box(0.1, 0.5, 0.009), box(0.4, 0.5055, 0.0006), box(0.5, 0.5, 0.012), box(0.09, 0.52, 0.009)]),
    [{ x: 0.1, y: 0.5, right: 0.55 }, { x: 0.09, y: 0.52, right: 0.14 }])
  deepStrictEqual(indentedLines([{ x: 0.13, y: 0 }, { x: 0.09, y: 1 }, { x: 0.125, y: 2 }]), [{ line: 3, indent: 0.035 }])
  equal(indentedLines([{ x: 0.13, y: 0 }]), null)
})

test('a paragraph broken across pages joins only when the next page starts at the margin', () => {
  const upper = item(2, 'i1', 0.8, [[0.13, 'Join', 'the', 'class'], [0.09, 'into', 'story-inspired']])
  const lower = item(3, 'i2', 0.1, [[0.09, 'artworks.', 'Dive', 'in'], [0.09, 'and', 'home.']])
  const finding = { excerpt: 'into story-inspired ⏎ artworks. Dive' }
  const join = verifyParagraphJoin(sources([upper, lower]), finding)
  deepStrictEqual(join.itemIds, ['i1', 'i2'])
  deepStrictEqual(join.blockIds, ['block:i1', 'block:i2'])

  const indented = item(3, 'i2', 0.1, [[0.13, 'artworks.', 'Dive', 'in'], [0.09, 'and', 'home.']])
  ok(/缩进/u.test(verifyParagraphJoin(sources([upper, indented]), finding).reason))
  const samePage = item(2, 'i2', 0.9, [[0.09, 'artworks.', 'Dive', 'in'], [0.09, 'and', 'home.']])
  ok(/相邻两页/u.test(verifyParagraphJoin(sources([upper, samePage]), finding).reason))
  const ended = item(2, 'i1', 0.8, [[0.13, 'Join', 'the', 'class'], [0.09, 'into', 'stories.']])
  const capital = item(3, 'i2', 0.1, [[0.09, 'Artworks', 'dive', 'in'], [0.09, 'and', 'home.']])
  ok(/真分段/u.test(verifyParagraphJoin(sources([ended, capital]), { excerpt: 'into stories. ⏎ Artworks dive' }).reason))
  ok(/没找到/u.test(verifyParagraphJoin(sources([upper, lower]), { excerpt: 'nowhere ⏎ else' }).reason))

  // A title at the foot of a page and a capital first line on the next: never one paragraph.
  const title = item(2, 'i1', 0.9, [[0.4, 'Night', 'at', 'Library']])
  const body = item(3, 'i2', 0.1, [[0.09, 'The', 'library', 'opened'], [0.09, 'its', 'doors.']])
  ok(/真分段/u.test(verifyParagraphJoin(sources([title, body]), { excerpt: 'at Library ⏎ The library' }).reason))
  // Another paragraph of content between the half and the page end: not a page break.
  const after = item(2, 'i3', 0.95, [[0.09, 'More', 'words', 'here'], [0.09, 'and', 'more.']])
  after.block.blockId = 'block:other'
  const mixed = sources([upper, lower])
  mixed.materialization.groups.push({ groupId: 'group:h', blocks: [after.block] })
  mixed.evidence.documents[0].pages[0].observations.push(...after.observations)
  mixed.confirmation.documents[0].pages[0].orderedItems.push(after.confirmed)
  ok(/不是跨页续段/u.test(verifyParagraphJoin(mixed, finding).reason))

  // A half stopping on a comma or a function word continues whatever the next line starts with.
  const shortIn = item(2, 'i1', 0.8, [[0.13, 'Join', 'the', 'class'], [0.09, 'the', 'trust', 'in']])
  const name = item(3, 'i2', 0.1, [[0.09, 'AI’s', 'capacity.', 'Dive'], [0.09, 'and', 'home.']])
  deepStrictEqual(verifyParagraphJoin(sources([shortIn, name]), { excerpt: 'trust in ⏎ AI’s capacity' }).itemIds, ['i1', 'i2'])
  const comma = item(2, 'i1', 0.8, [[0.13, 'Join', 'the', 'class'], [0.09, 'before', 'VAR,']])
  const number = item(3, 'i2', 0.1, [[0.09, '82%', 'of', 'the'], [0.09, 'calls', 'stood.']])
  deepStrictEqual(verifyParagraphJoin(sources([comma, number]), { excerpt: 'before VAR, ⏎ 82% of' }).itemIds, ['i1', 'i2'])
})

test('W8 is a false alarm when only the first line is indented', () => {
  const one = item(4, 'i1', 0.5, [[0.13, 'The', 'suggestion', 'that', 'we'], [0.09, 'should', 'outsource'], [0.09, 'our', 'memory']])
  equal(verifyParagraphNotSplit(sources([one]), { detail: { head: 'The suggestion that we should' } }).verdict, 'one')
  const two = item(4, 'i1', 0.5, [[0.13, 'The', 'suggestion', 'that', 'we'], [0.09, 'should', 'outsource'], [0.13, 'Of', 'course']])
  const split = verifyParagraphNotSplit(sources([two]), { detail: { head: 'The suggestion that we should' } })
  equal(split.verdict, 'split')
  ok(split.reason.includes('第 3 行'))
  equal(verifyParagraphNotSplit(sources([one]), { detail: { head: 'short' } }).verdict, 'unknown')
})

test('blank numbers print in paragraph text and summaries merge once', () => {
  equal(blockText({ content: [{ kind: 'text', text: 'great' }, { kind: 'blank_ref', blankId: 'blank:p:50' }, { kind: 'text', text: 'to' }] }), 'great 50 to')
  const document = { groups: [{ paragraphs: [{ paragraphId: 'a', summary: '上半段。' }, { paragraphId: 'b', summary: '接上段：下半段。' }] }] }
  const merged = mergeParagraphSummaries(document, 'a', 'b')
  equal(merged.groups[0].paragraphs[0].summary, '上半段；下半段。')
  deepStrictEqual(mergeParagraphSummaries(merged, 'a', 'b'), merged)
})

test('lecture references follow a join: mentions, ranges and a located sentence cut by the break', () => {
  const documents = { 'analysis-reading-c.json': {
    notes: ['见[[p:3|new made-up]]与[[p:30]]', { relationNote: '出自[[p:3]]' }],
    locate: { targetParagraphId: 'p:2', targetText: 'researchers asked people to translate sentences into a' },
    tail: { targetParagraphId: 'p:3', targetText: 'made-up language.' },
    range: { paragraphId: 'p:3', start: 0, end: 3, quote: 'new' },
  } }
  const { documents: next } = remapLecturesForJoin(documents, { keptId: 'p:2', droppedId: 'p:3',
    keptText: 'In a study, researchers asked people to translate sentences into a', droppedText: 'new made-up language. Subjects erred less.' })
  const doc = next['analysis-reading-c.json']
  deepStrictEqual(doc.notes, ['见[[p:2|new made-up]]与[[p:30]]', { relationNote: '出自[[p:2]]' }])
  equal(doc.locate.targetText, 'researchers asked people to translate sentences into a new made-up language.')
  equal(doc.range.start, 'In a study, researchers asked people to translate sentences into a '.length)
  equal(doc.range.paragraphId, 'p:2')
  equal(doc.tail.targetParagraphId, 'p:2')
})
