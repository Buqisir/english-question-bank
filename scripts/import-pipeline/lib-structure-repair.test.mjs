import { deepStrictEqual, equal, match, ok } from 'node:assert/strict'
import test from 'node:test'
import { paragraphJoinSourceLocator } from '../../shared/paper-canonical/crossPageParagraphJoin.mjs'
import {
  blockText, chainJoinPairs, indentedLines, joinSeparator, lineStarts, mergeParagraphSummaries, joinMainLine, remapLecturesForJoin, verifyApprovedJoin, verifyParagraphJoin, verifyParagraphNotSplit,
} from './lib-structure-repair.mjs'
import { GROUP_QUOTES, QUESTION_QUOTES, lectureQuotes } from './lib-lecture-quotes.mjs'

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

test('a sentence that ends on the last full line of a page goes on when the next page opens at the margin', () => {
  const words = 'aa bb cc dd ee ff gg hh ii'.split(' ')
  const upper = item(2, 'i1', 0.8, [[0.13, ...words], [0.09, ...words, 'done.']])
  const rest = top => [0, 0.1, 0.2].map(add => item(3, `p${add}`, top + add, [[0.13, ...words], [0.09, ...words, 'zz'], [0.09, 'end.']]))
  const finding = { excerpt: 'done. ⏎ This was' }
  const run = (x, others) => verifyParagraphJoin(sources([upper, item(3, 'i2', 0.1, [[x, 'This', 'was', 'one.']]), ...others]), finding)
  deepStrictEqual(run(0.09, rest(0.2)).itemIds, ['i1', 'i2'])
  ok(/真分段/u.test(run(0.13, rest(0.2)).reason), 'an indented line opens a paragraph')
  // One short line goes on only when it closes its own sentence: a heading, a greeting and a signature stay apart.
  for (const line of [['Safety', 'First'], ['Dear', 'Sam,'], ['Yours,'], ['Li', 'Hua']]) {
    const alone = verifyParagraphJoin(sources([upper, item(3, 'i2', 0.1, [[0.09, ...line]]), ...rest(0.2)]), { excerpt: `done. ⏎ ${line.join(' ')}` })
    ok(/真分段/u.test(alone.reason), line.join(' '))
  }
  const flush = rest(0.2).map((entry, index) => item(3, `q${index}`, 0.2 + index / 10, [[0.09, ...words], [0.09, ...words, 'zz']]))
  ok(/真分段/u.test(run(0.09, flush).reason), 'a page without indents shows nothing')
})

test('an Owner-approved join waives the layout, not the sentence', () => {
  const ownerRef = `cmsg_${'0'.repeat(46)}`, reason = '原卷把一句话分成两段'
  const upper = item(2, 'i1', 0.1, [[0.13, 'They', 'leave', 'the', 'streets'], [0.09, 'and', 'meanwhile']])
  const lower = item(2, 'i2', 0.14, [[0.13, 'we', 'teach', 'them'], [0.09, 'to', 'paint.']])
  const ask = (items, detail = {}, more = {}) => verifyApprovedJoin(sources(items),
    { ruleId: 'S1.paragraph-split', excerpt: 'and meanwhile⏎we teach', detail: { ownerRef, reason, ...detail }, ...more }, { wrapReason: '下段首行比上段左边界靠右' })
  ok(verifyParagraphJoin(sources([upper, lower]), { excerpt: 'and meanwhile⏎we teach' }).reason)
  deepStrictEqual(ask([upper, lower]), { groupId: 'group:g', itemIds: ['i1', 'i2'], blockIds: ['block:i1', 'block:i2'],
    reason: `Owner 批准合段：${reason}（${ownerRef}）；原卷版面：下段首行比上段左边界靠右` })

  const nextPage = item(3, 'i2', 0.1, [[0.13, 'we', 'teach', 'them'], [0.09, 'to', 'paint.']])
  match(ask([upper, nextPage]).reason, /原卷版面：下段首行在原卷里缩进/u)
  match(ask([upper, item(4, 'i2', 0.1, [[0.13, 'we', 'teach']])]).reason, /^两段不在同一页或相邻两页$/u)

  const stopped = item(2, 'i1', 0.1, [[0.13, 'They', 'left'], [0.09, 'and', 'meanwhile.']])
  match(ask([stopped, lower], {}, { excerpt: 'and meanwhile.⏎we teach' }).reason, /句末标点/u)
  const blankThenStop = structuredClone(upper)
  blankThenStop.block.content = [{ kind: 'text', text: 'They leave ' }, { kind: 'blank_ref', blankId: 'blank:61' }, { kind: 'text', text: '.' }]
  match(ask([blankThenStop, lower], {}, { excerpt: '61.⏎we teach' }).reason, /句末标点/u)
  const capital = item(2, 'i2', 0.14, [[0.13, 'We', 'teach', 'them']])
  match(ask([upper, capital], {}, { excerpt: 'and meanwhile⏎We teach' }).reason, /不是小写开头/u)
  const [again, more] = [item(2, 'i3', 0.2, [[0.13, 'and', 'meanwhile']]), item(2, 'i4', 0.24, [[0.13, 'we', 'teach']])]
  match(ask([upper, lower, again, more]).reason, /不止一次/u)

  for (const bad of ['cmsg_…', 'Owner 同意', '', null]) match(ask([upper, lower], { ownerRef: bad }).reason, /完整编号/u)
  match(ask([upper, lower], { reason: 'one sentence' }).reason, /中文理由/u)
  match(ask([upper, lower], {}, { ruleId: 'S2.line-wrap-split' }).reason, /只走 S1/u)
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

test('a join folds per-paragraph entries but only moves long sentences', () => {
  const sentence = (id, paragraphId, text, question) => ({ sentenceId: id, paragraphId, sourceText: text, displayText: text,
    relatedQuestionIds: [question], translationZh: '译。', analysisZh: '析。', underlineRanges: [{ start: 0, end: 5, quote: text.slice(0, 5) }] })
  const documents = { 'analysis-reading-a.json': {
    selectedLongSentences: [sentence('s:1', 'p:2', 'Upper long sentence here.', 'q21'), sentence('s:2', 'p:3', 'Lower long sentence there.', 'q22')],
    paragraphs: [{ paragraphId: 'p:2', summary: '上。' }, { paragraphId: 'p:3', summary: '下。' }],
  } }
  const { documents: next } = remapLecturesForJoin(documents, { keptId: 'p:2', droppedId: 'p:3',
    keptText: 'Upper long sentence here. and', droppedText: 'more. Lower long sentence there.' })
  const doc = next['analysis-reading-a.json']
  deepStrictEqual(doc.selectedLongSentences.map(entry => [entry.sentenceId, entry.paragraphId, entry.relatedQuestionIds[0], entry.sourceText]),
    [['s:1', 'p:2', 'q21', 'Upper long sentence here.'], ['s:2', 'p:2', 'q22', 'Lower long sentence there.']])
  deepStrictEqual(doc.selectedLongSentences[1].underlineRanges, [{ start: 0, end: 5, quote: 'Lower' }])
  deepStrictEqual(doc.paragraphs, [{ paragraphId: 'p:2', summary: '上；下。' }])
})

test('same-page detector joins full lines at the margin and keeps indented or short ones apart', async () => {
  const { detect, chains } = await import('./detect-line-wrap-splits.mjs')
  // Each OCR item is one printed line; full lines reach 0.09 + 10 × 0.08 = 0.89.
  const full = words => [0.09, ...words]
  const lines = [
    item(1, 'l1', 0.10, [full(['The', 'forest', 'grew', 'behind', 'the', 'old', 'school', 'and', 'all', 'along'])]),
    item(1, 'l2', 0.12, [full(['every', 'road', 'in', 'town', 'that', 'the', 'children', 'walked', 'to', 'class'])]),
    item(1, 'l3', 0.14, [full(['each', 'day', 'until', 'nobody', 'could', 'remember', 'a', 'time', 'before', 'it.'])]),
    item(1, 'l4', 0.16, [[0.13, 'Then', 'one', 'winter', 'the', 'town', 'decided', 'to', 'cut', 'it']]),
    item(1, 'l5', 0.18, [[0.09, 'down', 'quietly.']]),
  ]
  const { found, rejected } = detect(sources(lines))
  // l3 ends a sentence and l4 opens indented: a new paragraph, which itself wraps onto l5.
  deepStrictEqual(found.map(entry => entry.blockIds), [['block:l1', 'block:l2'], ['block:l2', 'block:l3'], ['block:l4', 'block:l5']])
  deepStrictEqual(chains(found), [3, 2])
  equal(rejected.some(entry => entry.blockIds[0] === 'block:l3'), false)
  // An indented continuation is a new paragraph, whatever the line above.
  const indented = [lines[0], item(1, 'l2', 0.12, [[0.13, 'every', 'road', 'in', 'town']])]
  deepStrictEqual(detect(sources(indented)).found, [])
  equal(detect(sources(indented)).rejected[0].reason, '下段首行比上段左边界靠右')
  // A short upper line ends its paragraph.
  const short = [item(1, 'l1', 0.10, [[0.09, 'The', 'forest', 'grew', 'behind', 'the']]), lines[1]]
  equal(detect(sources(short)).rejected[0].reason.startsWith('上段末行只写到'), true)
})

test('pairs chain in reading order and lecture references follow the paragraph kept so far', () => {
  const text = { a: 'The forest grew behind', b: 'the school and along', c: 'every road in town.', d: 'Then it', e: 'was cut down.' }
  const position = new Map(Object.keys(text).map((id, index) => [id, index]))
  const pair = (upper, lower, key) => ({ groupId: 'g', blockIds: [upper, lower], itemIds: [`i${upper}`, `i${lower}`], keys: [key], reason: key })
  const documents = { 'analysis-reading-a.json': {
    range: { paragraphId: 'c', start: 0, end: 5, quote: 'every' },
    blocked: { paragraphId: 'e', start: 0, end: 3, quote: 'XXX' },
  } }
  // Given out of order: b→c before a→b.
  const out = chainJoinPairs([pair('b', 'c', 'k2'), pair('d', 'e', 'k3'), pair('a', 'b', 'k1')], { position, documents, textOf: id => text[id] })
  deepStrictEqual(out.chains.map(chain => [chain.blockIds, chain.itemIds, chain.keys]), [[['a', 'b', 'c'], ['ia', 'ib', 'ic'], ['k1', 'k2']]])
  deepStrictEqual(out.fixed, ['k1', 'k2'])
  deepStrictEqual(out.owner.map(entry => entry.key), ['k3'])
  const range = out.documents['analysis-reading-a.json'].range
  equal(range.paragraphId, 'a')
  equal(`${text.a} ${text.b} ${text.c}`.slice(range.start, range.end), 'every')
  equal(documents['analysis-reading-a.json'].range.paragraphId, 'c')
})

test('a located sentence completed by a join drops a bridge that pointed across the break', () => {
  const documents = { 'analysis-reading-b.json': { questions: { q25: { locationParaphrases: [{
    targetText: 'Klein creates the character of Ned, a fictional witness to the progress brought about by',
    targetParagraphId: 'p:6', answerText: 'during one man’s lifetime', bridgeZh: '都在他一个人的一生之内' }] } } } }
  const { documents: next } = remapLecturesForJoin(documents, { keptId: 'p:6', droppedId: 'p:7',
    keptText: 'To frame his story, Klein creates the character of Ned, a fictional witness to the progress brought about by',
    droppedText: 'two revolutions during one man’s lifetime. Ned grew up on a farm.' })
  const entry = next['analysis-reading-b.json'].questions.q25.locationParaphrases[0]
  equal(entry.targetText, 'Klein creates the character of Ned, a fictional witness to the progress brought about by two revolutions during one man’s lifetime.')
  equal('bridgeZh' in entry, false)
})

test('evidence quotes in both halves stay two entries after a join', () => {
  const documents = { 'analysis-reading-b.json': { evidence: [
    { role: 'primary', paragraphId: 'p:2', quote: 'figure out how you can make the', anchor: '问题' },
    { role: 'supporting', paragraphId: 'p:3', quote: 'change in a household.', anchor: '改变' },
  ], completedSourceTexts: [{ paragraphId: 'p:2', textId: 't:2', text: 'make the' }, { paragraphId: 'p:3', textId: 't:3', text: 'change.' }] } }
  const { documents: next } = remapLecturesForJoin(documents, { keptId: 'p:2', droppedId: 'p:3',
    keptText: 'figure out how you can make the', droppedText: 'change in a household.' })
  const doc = next['analysis-reading-b.json']
  deepStrictEqual(doc.evidence.map(entry => [entry.paragraphId, entry.quote]), [['p:2', 'figure out how you can make the'], ['p:2', 'change in a household.']])
  deepStrictEqual(doc.completedSourceTexts, [{ paragraphId: 'p:2', textId: 't:2', text: 'make the change.' }])
})

test('a range in the completed text of the lower half moves by the completed text (BUB-537)', () => {
  const documents = { 'analysis-cloze.json': { annotations: [
    { kind: 'answer-insertion', sourceRanges: [{ textId: 'done-p:4', paragraphId: 'p:4', start: 17, end: 28, quote: 'description' }] },
    { kind: 'answer-evidence', sourceRanges: [{ textId: 'src', paragraphId: 'p:4', start: 0, end: 8, quote: 'reposted' }] },
  ], completedSourceTexts: [
    { textId: 'done-p:3', paragraphId: 'p:3', text: 'a new price ($0) and' },
    { textId: 'done-p:4', paragraphId: 'p:4', text: 'reposted it. The description: “I hate this vase.”' },
  ] } }
  const { documents: next, reason } = remapLecturesForJoin(documents, { keptId: 'p:3', droppedId: 'p:4',
    keptText: 'a new __47__ ($0) and', droppedText: 'reposted it. The __48__: “I hate this vase.”' })
  equal(reason, undefined)
  const doc = next['analysis-cloze.json']
  const done = 'a new price ($0) and reposted it. The description: “I hate this vase.”'
  deepStrictEqual(doc.completedSourceTexts, [{ textId: 'done-p:3', paragraphId: 'p:3', text: done }])
  const [insertion] = doc.annotations[0].sourceRanges
  deepStrictEqual([insertion.textId, insertion.paragraphId, done.slice(insertion.start, insertion.end)], ['done-p:3', 'p:3', 'description'])
  const [evidence] = doc.annotations[1].sourceRanges
  deepStrictEqual([evidence.textId, evidence.paragraphId, evidence.start], ['src', 'p:3', 'a new __47__ ($0) and '.length])
})

test('when only the lower half has a completed text, it becomes the joined one (BUB-537)', () => {
  const documents = { 'analysis-cloze.json': { annotations: [
    { kind: 'answer-insertion', sourceRanges: [{ textId: 'done-p:4', paragraphId: 'p:4', start: 10, end: 18, quote: 'striking' }] },
  ], completedSourceTexts: [{ textId: 'done-p:4', paragraphId: 'p:4', text: 'dyes with striking colours.' }] } }
  const { documents: next, reason } = remapLecturesForJoin(documents, { keptId: 'p:3', droppedId: 'p:4',
    keptText: 'They use', droppedText: 'dyes with __47__ colours.' })
  equal(reason, undefined)
  const doc = next['analysis-cloze.json']
  deepStrictEqual(doc.completedSourceTexts, [{ textId: 'done-p:4', paragraphId: 'p:3', text: 'They use dyes with striking colours.' }])
  const [range] = doc.annotations[0].sourceRanges
  equal(doc.completedSourceTexts[0].text.slice(range.start, range.end), 'striking')
  deepStrictEqual([range.textId, range.paragraphId], ['done-p:4', 'p:3'])
})

test('a completed text under any textId takes in a lower half without a blank (BUB-537)', () => {
  const documents = { 'analysis-seven.json': { groups: { g: { teachingContent: { completedSourceTexts: [
    { textId: 'seven-completed-5', paragraphId: 'p:5', text: 'It is also acceptable to' },
  ], annotations: [{ sourceRanges: [{ textId: 'src', paragraphId: 'p:6', start: 0, end: 6, quote: 'use AI' }] }] } } } } }
  const { documents: next, reason } = remapLecturesForJoin(documents, { keptId: 'p:5', droppedId: 'p:6',
    keptText: 'It is also acceptable to', droppedText: 'use AI to draft emails.' })
  equal(reason, undefined)
  const content = next['analysis-seven.json'].groups.g.teachingContent
  deepStrictEqual(content.completedSourceTexts, [{ textId: 'seven-completed-5', paragraphId: 'p:5', text: 'It is also acceptable to use AI to draft emails.' }])
  deepStrictEqual(content.annotations[0].sourceRanges[0], { textId: 'src', paragraphId: 'p:5', start: 25, end: 31, quote: 'use AI' })
})

test('a merged cloze main line past 30 units goes to a person; a short one merges (BUB-537)', () => {
  const doc = lines => ({ 'analysis-cloze.json': { groups: { g: { mainLine: { paragraphs: lines.map((text, index) => ({ paragraphId: `p:${index + 3}`, text })) } } } } })
  const halves = { keptId: 'p:3', droppedId: 'p:4', keptText: 'a new price and', droppedText: 'reposted it.' }
  const long = remapLecturesForJoin(doc(['花瓶标价十美元少人问津，搬家日临近她改为免费。', '配上自嘲的描述重发，一位女士立刻高兴地取走花瓶。']), halves)
  ok(/主线合并后 \d+ 字，超过 30，主线行需人工改短后再合段/u.test(long.reason))
  const short = remapLecturesForJoin(doc(['花瓶降为免费。', '重发后被取走。']), halves)
  deepStrictEqual(short.documents['analysis-cloze.json'].groups.g.mainLine.paragraphs, [{ paragraphId: 'p:3', text: '花瓶降为免费；重发后被取走。' }])
})

test('a reviewed shorter main line replaces the two lines it names, still within 30 units (BUB-551)', () => {
  const lines = ['花瓶标价十美元少人问津，搬家日临近她改为免费。', '配上自嘲的描述重发，一位女士立刻高兴地取走花瓶。']
  const doc = { 'analysis-cloze.json': { groups: { g: { mainLine: { paragraphs: lines.map((text, index) => ({ paragraphId: `p:${index + 3}`, text })) } } } } }
  const halves = { keptId: 'p:3', droppedId: 'p:4', keptText: 'a new price and', droppedText: 'reposted it.' }
  const text = '花瓶低价少人问津，改为免费并配自嘲描述，立刻有人取走。'
  const run = (mainLine, documents = doc) => remapLecturesForJoin(documents, { ...halves, mainLine })
  deepStrictEqual(run({ from: lines, text }).documents['analysis-cloze.json'].groups.g.mainLine.paragraphs, [{ paragraphId: 'p:3', text }])
  ok(/不一样/u.test(run({ from: [lines[0], '别的一行。'], text }).reason))
  ok(/超过 30/u.test(run({ from: lines, text: lines.join('') }).reason))
  ok(/没有各自的主线行/u.test(run({ from: lines, text }, { 'analysis-cloze.json': { groups: { g: {} } } }).reason))
  ok(/不止一处/u.test(run({ from: lines, text }, { ...doc, 'other.json': structuredClone(doc['analysis-cloze.json']) }).reason))
  // A main line that finds nothing to replace never counts as written, even when no lecture names the lower half.
  const pair = { groupId: 'g', blockIds: ['p:3', 'p:4'], itemIds: ['a', 'b'], keys: ['k'], reason: 'r', mainLine: { from: lines, text } }
  const chained = chainJoinPairs([pair], { position: new Map([['p:3', 0], ['p:4', 1]]), textOf: () => 'words', documents: { 'analysis-cloze.json': { groups: { g: {} } } } })
  deepStrictEqual([chained.fixed, chained.owner.length], [[], 1])
  deepStrictEqual(joinMainLine({ detail: {} }), { mainLine: null })
  ok(/reviewedBy/u.test(joinMainLine({ detail: { mainLine: { from: lines, text } } }).reason))
})

test('a blank next to the break no longer stops a join; list brackets still do (BUB-537)', async () => {
  const { detect, exclusion } = await import('./detect-line-wrap-splits.mjs')
  const full = words => [0.09, ...words]
  const upper = item(1, 'l1', 0.10, [full(['But', 'we', 'watched', 'her', 'die', 'and', 'even', 'the', 'birds', 'were'])])
  const lower = item(1, 'l2', 0.12, [[0.09, '47', '.', 'I', 'saw', 'no', 'nest.']])
  lower.block.content = [{ kind: 'blank_ref', blankId: 'blank:47' }, { kind: 'text', text: ' . I saw no nest.' }]
  deepStrictEqual(detect(sources([upper, lower])).found.map(entry => entry.blockIds), [['block:l1', 'block:l2']])
  const block = text => ({ content: [{ kind: 'text', text }] })
  const wide = 'In the UK they sell for £17.50 each and more'
  equal(exclusion(block(wide), block('($23.20), while the office versions sell')), null)
  equal(exclusion(block(wide), block('(农产品) are sold in town')), null)
  for (const head of ['(1) Bring a pen', '(a) Bring a pen', '(A) Bring a pen', '(ii) Bring a pen', '（一）Bring a pen', '“Hello,” she said']) {
    equal(exclusion(block(wide), block(head)), '下段以项目符号、编号、选项字母或引号开头', head)
  }
})

test('a Chinese writing prompt joins only when it is cut in mid-sentence', async () => {
  const { exclusion } = await import('./detect-line-wrap-splits.mjs')
  const block = text => ({ content: [{ kind: 'text', text }] })
  const prompt = '假定你是李华，你校英语报最近开设了“A Letter to the Principal (校长)”栏目，助力缓解'
  equal(exclusion(block(prompt), block('高中学生心理压力。请你向该栏目投稿，内容包括：')), null)
  equal(exclusion(block('你校正在举办创意写作大赛(Creative'), block('Writing Contest)。请你写一则广播稿')), null)
  equal(exclusion(block(prompt), block('内容包括：1. 压力的成因')), '中文为主（题目要求等）')
  equal(joinSeparator(prompt, '高中学生心理压力。'), '')
})

test('a line-end hyphen joins with no space and keeps the hyphen', () => {
  equal(joinSeparator('include AI-', 'generated images'), '')
  equal(joinSeparator('the well-', 'Known Road'), ' ')
  equal(joinSeparator('the tree was __41__', 'when'), ' ')
  equal(joinSeparator('the birds were', '__47__. I saw'), ' ')
  equal(joinSeparator('ends here ', 'next'), '')
  equal(joinSeparator('restock（补', '给）. Then'), '', 'a Chinese gloss cut in two (BUB-605)')
  equal(joinSeparator('art lovers—', 'just like you'), '')
  equal(joinSeparator('art lovers —', 'just like you'), ' ')
})

test('walk rows list proved wraps the overlay has not joined yet (BUB-537)', async () => {
  const { lineWrapWalkRows } = await import('./detect-line-wrap-splits.mjs')
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const full = words => [0.09, ...words]
  const lines = [
    item(1, 'l1', 0.10, [full(['The', 'forest', 'grew', 'behind', 'the', 'old', 'school', 'and', 'all', 'along'])]),
    item(1, 'l2', 0.12, [full(['every', 'road', 'in', 'town', 'that', 'the', 'children', 'walked', 'to', 'class'])]),
    item(1, 'l3', 0.14, [[0.09, 'each', 'day.']]),
  ]
  const dir = mkdtempSync(path.join(tmpdir(), 'wrap-rows-'))
  try {
    const src = sources(lines)
    mkdirSync(path.join(dir, 'materialization'))
    const write = (name, value) => writeFileSync(path.join(dir, 'materialization', name), JSON.stringify(value))
    write('nck1-source-materialization-v1.json', src.materialization)
    write('nck1-ocr-source-evidence-v1.json', src.evidence)
    write('nck1-ocr-source-confirmation-v1.json', src.confirmation)
    const rows = lineWrapWalkRows(dir)
    deepStrictEqual(rows.map(row => [row.ruleId, row.excerpt]), [
      ['S2.line-wrap-split', 'school and all along⏎every road in town'], ['S2.line-wrap-split', 'children walked to class⏎each day.']])
    writeFileSync(path.join(dir, 'paragraph-join-review-v1.json'), JSON.stringify({ joins: [{ fragments: [{ blockId: 'block:l1' }, { blockId: 'block:l2' }] }] }))
    deepStrictEqual(lineWrapWalkRows(dir).map(row => row.detail.blockIds), [['block:l2', 'block:l3']])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a break after a full stop joins only where the page shows no new paragraph (BUB-605)', async () => {
  const { detect } = await import('./detect-line-wrap-splits.mjs')
  const full = (x, tail) => [x, ...Array.from({ length: x > 0.1 ? 8 : 9 }, (_, n) => `word${'abcdefghi'[n]}`), tail]
  // Every other paragraph of the page opens indented, so a flush line cannot open one.
  const page = (lowerX, upperTail = 'times.') => [
    item(1, 'p1', 0.10, [full(0.17, 'and'), full(0.09, 'end.')]),
    item(1, 'p2', 0.16, [full(0.17, 'but'), full(0.09, upperTail)]),
    item(1, 'p3', 0.20, [full(lowerX, 'so'), [0.09, 'then', 'he', 'left.']]),
    item(1, 'p4', 0.26, [full(0.17, 'yet'), full(0.09, 'done.')]),
  ]
  const run = items => detect(sources(items)).found.filter(entry => entry.afterStop).map(entry => entry.blockIds)
  deepStrictEqual(run(page(0.09)), [['block:p2', 'block:p3']])
  deepStrictEqual(run(page(0.17)), [], 'an indented line opens a paragraph')
  const short = page(0.09)
  short[1] = item(1, 'p2', 0.16, [full(0.17, 'but'), [0.09, 'it', 'was', 'time.']])
  deepStrictEqual(run(short), [], 'a short last line ends one')
  const label = page(0.09)
  label[2].block.content = [{ kind: 'text', text: 'Open: Mon to Sat' }]
  deepStrictEqual(run(label), [], 'a label line')
  const shifted = page(0.09)
  shifted[1].block.content = [{ kind: 'text', text: 'The block says something else and ends with another popularity.' }]
  deepStrictEqual(run(shifted), [], 'the block is tied to other lines of the page')
  const plain = page(0.09).map((entry, index) => index === 2 ? entry : item(1, `p${index + 1}`, [0.10, 0.16, 0, 0.26][index], [full(0.09, 'and'), full(0.09, 'end.')]))
  deepStrictEqual(run(plain), [], 'a page that never indents proves nothing')
})

test('a capital, a quote or a lowercase line after a colon continues where the page says so (BUB-605)', async () => {
  const { detect, exclusion } = await import('./detect-line-wrap-splits.mjs')
  const block = text => ({ content: [{ kind: 'text', text }] })
  // An aside between two dashes runs on; a single leading dash is still a bullet or an attribution.
  equal(exclusion(block('A thousand fibers connect us.” The judge'), block('— her poetry circle regular — pronounced the rent increase unreasonable')), null)
  for (const head of ['— her poetry circle regular', '— Free fine wines — spirits, champagne', '– open to all']) {
    equal(exclusion(block('A thousand fibers connect us and the judge'), block(head)), '下段以项目符号、编号、选项字母或引号开头', head)
  }
  // Neither a dashed list, a quote's author nor a line of dialogue follows running prose.
  for (const [above, below] of [['Things you should bring on the trip', '– warm clothes – it gets cold at night'],
    ['– warm clothes. It gets cold – at night', '– strong boots – the path is often wet'],
    ['To be or not to be that is the question', '— from Hamlet — a play by Shakespeare'],
    ['Are you coming to the party with us tonight', '— no — my mother is ill at home']]) {
    equal(exclusion(block(above), block(below)), '下段以项目符号、编号、选项字母或引号开头', below)
  }
  equal(exclusion(block('Its mind was limited to associative memories:'), block('recollections of the past')), null)
  equal(exclusion(block('Bring the things on this list with you:'), block('Water and food')), '上段以冒号结尾')
  equal(exclusion(block('van Beethoven, often referred to as the'), block('“Viennese Classical School”.')), null)
  const words = 'the red carpet together is a moment waiting still'.split(' ')
  const upper = item(1, 'u', 0.16, [[0.17, ...words]])
  const lower = item(1, 'l', 0.18, [[0.09, 'Eleanor', 'the', 'Great']])
  const other = item(1, 'o', 0.10, [[0.17, ...words], [0.09, ...words, 'and'], [0.09, ...words, 'end.']])
  deepStrictEqual(detect(sources([other, upper, lower])).found.map(entry => entry.blockIds), [['block:u', 'block:l']])
  const clue = item(1, 'l', 0.18, [[0.09, '13', 'Can', 'swim']])
  deepStrictEqual(detect(sources([upper, clue])).found, [], 'a numbered clue')
})

test('the full-stop rule keeps letters, lists, headings and labels apart (BUB-605)', async () => {
  const { detect } = await import('./detect-line-wrap-splits.mjs')
  const words = n => Array.from({ length: n }, (_, at) => `word${'abcdefghi'[at]}`)
  const run = lower => detect(sources([
    item(1, 'p1', 0.10, [[0.17, ...words(8), 'and'], [0.09, ...words(9), 'end.']]),
    item(1, 'p2', 0.16, [[0.17, ...words(8), 'but'], [0.09, ...words(9), 'times.']]),
    item(1, 'p3', 0.20, [[0.09, ...lower]]),
    item(1, 'p4', 0.26, [[0.17, ...words(8), 'yet'], [0.09, ...words(9), 'done.']]),
  ])).found.map(entry => entry.blockIds)
  for (const lower of [['Yours', 'sincerely,'], ['Dear', 'Tom,'], ['1.', 'Wash', 'your', 'hands.'], ['•', 'Wash', 'your', 'hands.'],
    ['B.', 'Wash', 'your', 'hands.'], ['Practical', 'Tips'], ['What', 'to', 'bring']]) deepStrictEqual(run(lower), [], lower.join(' '))
  deepStrictEqual(run(['“Sorry,”', 'I', 'said.']), [['block:p2', 'block:p3']])
})

test('a colon or a bullet is measured against the page, not against its own short lines (BUB-605)', async () => {
  const { detect } = await import('./detect-line-wrap-splits.mjs')
  const words = n => Array.from({ length: n }, (_, at) => `word${'abcdefghi'[at]}`)
  const long = item(1, 'p1', 0.10, [[0.17, ...words(8), 'and'], [0.09, ...words(9), 'end.']])
  const run = (...items) => detect(sources(items)).found.map(entry => entry.blockIds)
  const lead = item(1, 'a', 0.2, [[0.09, 'You', 'should', 'bring:']])
  const pencil = item(1, 'b', 0.22, [[0.09, 'a', 'pencil']])
  deepStrictEqual(run(lead, pencil), [])
  deepStrictEqual(run(long, lead, pencil), [])
  const bullet = item(1, 'a', 0.2, [[0.09, '•', 'sleeping', 'bag', 'and', 'tent']])
  deepStrictEqual(run(long, bullet, item(1, 'b', 0.22, [[0.11, 'warm', 'clothes']])), [])
})

test('an OCR of one item per printed line shows breaks after a full stop, and a line cut in two (BUB-605)', async () => {
  const { detect } = await import('./detect-line-wrap-splits.mjs')
  const words = n => Array.from({ length: n }, (_, at) => `word${'abcdefghi'[at]}`)
  const line = (id, row, x, tail) => item(1, id, 0.1 + row * 0.02, [[x, ...words(x > 0.1 ? 8 : 9), tail]])
  const lines = [line('l1', 0, 0.17, 'and'), line('l2', 1, 0.09, 'times.'), line('l3', 2, 0.09, 'times.'), line('l4', 3, 0.17, 'or'),
    line('l5', 4, 0.09, 'times.'), line('l6', 5, 0.17, 'or'), item(1, 'l7', 0.22, [[0.09, 'a', 'list', 'I', 'miss:']]), item(1, 'l8', 0.22, [[0.41, 'the', 'salt', 'scent.']])]
  deepStrictEqual(detect(sources(lines)).found.map(entry => entry.blockIds.map(id => id.slice(-2)).join('+')), ['l1+l2', 'l2+l3', 'l4+l5', 'l6+l7', 'l7+l8'])
})

test('a filled blank after a tight dash keeps the space the server prints (BUB-605)', () => {
  const documents = { a: { completedSourceTexts: [{ textId: 'done-k', paragraphId: 'k', text: 'art lovers—' }, { textId: 'done-d', paragraphId: 'd', text: 'just like you' }] },
    b: { completedSourceTexts: [{ textId: 'done-k', paragraphId: 'k', text: 'to restock（补' }, { textId: 'done-d', paragraphId: 'd', text: '给）. Then __' }] } }
  const { documents: next } = remapLecturesForJoin({ a: documents.a }, { keptId: 'k', droppedId: 'd', keptText: 'art lovers—', droppedText: '__2__ like you' })
  equal(next.a.completedSourceTexts[0].text, 'art lovers— just like you')
  const gloss = remapLecturesForJoin({ b: documents.b }, { keptId: 'k', droppedId: 'd', keptText: 'to restock（补', droppedText: '给）. Then __3__' })
  equal(gloss.documents.b.completedSourceTexts[0].text, 'to restock（补给）. Then __')
})

test('a flush passage under blank lines, tips and table columns stay apart (BUB-605 review)', async () => {
  const { detect } = await import('./detect-line-wrap-splits.mjs')
  const words = n => Array.from({ length: n }, (_, at) => `word${'abcdefghi'[at]}`)
  const para = (id, top, x, tail) => item(1, id, top, [[x, ...words(x > 0.1 ? 8 : 9), 'and'], [0.09, ...words(9), tail]])
  const run = (...items) => detect(sources(items)).found.map(entry => entry.blockIds)
  const indented = [para('a1', 0.1, 0.17, 'end.'), para('a2', 0.14, 0.17, 'end.')]
  // Passage B opens flush and leaves a blank line between paragraphs.
  deepStrictEqual(run(...indented, para('b1', 0.24, 0.09, 'times.'), para('b2', 0.32, 0.09, 'times.')), [])
  const other = sources([...indented, para('b1', 0.24, 0.09, 'times.'), para('b2', 0.28, 0.09, 'times.')])
  const [a1, a2, ...b] = other.materialization.groups[0].blocks
  other.materialization.groups = [{ groupId: 'group:a', blocks: [a1, a2] }, { groupId: 'group:b', blocks: b }]
  deepStrictEqual(detect(other).found, [], 'indents of another passage prove nothing')
  for (const [tail, lower] of [['times.', ['Listen', 'carefully.']], ['follow:', ['Never', 'leave', 'the', 'group.']]]) {
    deepStrictEqual(run(...indented, para('b1', 0.18, 0.17, tail), item(1, 'b2', 0.22, [[0.09, ...lower]])), [], lower.join(' '))
  }
  deepStrictEqual(run(...indented, item(1, 'l', 0.24, [[0.09, 'Adults', 'ten', 'pounds', 'each']]), item(1, 'r', 0.24, [[0.415, 'Children', 'five', 'pounds']])), [])
})

// One example of every quote field in the shared table, so a field added there is covered here as well (BUB-637).
function quoteExample(path, quote, paragraphKeys, paragraphId) {
  return path.split('.').reduceRight((child, step) => {
    const [, key, many] = /^([^[{]+)(\[\]|\{\})?$/u.exec(step)
    const beside = typeof child === 'string' ? Object.fromEntries(paragraphKeys.map(name => [name, paragraphId])) : {}
    if (many) return { ...beside, [key]: many === '[]' ? [child] : { A: child } }
    return { ...beside, [key]: child }
  }, quote)
}

test('after a join every quote field still quotes the joined paragraph, under its id', () => {
  const halves = { keptId: 'p:2', droppedId: 'p:3', keptText: 'The town cut the forest down. Nobody could remember', droppedText: 'a time before it. Then the birds came back.' }
  const joined = `${halves.keptText} ${halves.droppedText}`
  const samples = [['p:2', 'The town cut the forest down.'], ['p:2', 'Nobody could remember'], ['p:3', 'a time before it.'], ['p:3', 'Then the birds came back.']]
  for (const [collection, fields] of [['questions', QUESTION_QUOTES], ['groups', GROUP_QUOTES]]) {
    for (const field of fields) {
      for (const [paragraphId, quote] of samples) {
        const item = quoteExample(field.path, quote, field.para ?? [], paragraphId)
        const { documents, reason } = remapLecturesForJoin({ lecture: { [collection]: { 'q:21': item } } }, halves)
        equal(reason, undefined, field.path)
        const quotes = [...lectureQuotes(documents.lecture)].filter(entry => entry.field === field)
        equal(quotes.length, 1, field.path)
        const [{ holder, key, owner }] = quotes
        equal(joined.includes(holder[key]), true, `${field.path}：${holder[key]}`)
        for (const name of field.para ?? []) equal(owner[name], 'p:2', field.path)
      }
    }
  }
})
