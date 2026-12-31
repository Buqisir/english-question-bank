import test from 'node:test'
import assert from 'node:assert/strict'
import { applyReviewedParagraphJoins, effectiveParagraphJoins, verifyParagraphJoinReview } from './paragraphJoinReview.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'

const encode = value => new TextEncoder().encode(JSON.stringify(value))
// Binary-exact numbers: the locator recomputes width and height from the boxes.
const box = (y, height = 0.0625) => ({ x: 0.25, y, width: 0.5, height })
const paperId = 'paper-test'
const groupId = `group:${paperId}:reading-a`

// Page 1: heading (h), two body items (i1, i2) and a running foot (f1); page 2: i3, then a cloze line (c1).
function fixture(extra = {}, confirmationVersion) {
  const observation = (id, region) => ({ observationId: id, region })
  const evidence = { paperId, evidenceDigest: `sha256:${'e'.repeat(64)}`, documents: [{ documentId: 'q', pages: [
    { page: 1, observations: [observation('o-h', box(0.03125)), observation('o1', box(0.125)), observation('o2', box(0.25)), observation('o-f', box(0.875))] },
    { page: 2, observations: [observation('o3', box(0.125)), observation('o4', box(0.375))] },
  ] }] }
  const item = (itemId, observationId, text) => ({ itemId, observationIds: [observationId], text })
  const confirmation = { ...(confirmationVersion ? { schemaVersion: confirmationVersion } : {}), paperId, confirmed: true, evidenceDigest: evidence.evidenceDigest, documents: [{ documentId: 'q', pages: [
    { page: 1, visualClassifications: [], orderedItems: [item('h', 'o-h', 'A'), item('i1', 'o1', 'The forest grew behind'), item('i2', 'o2', 'the school and along'), item('f1', 'o-f', '1')] },
    { page: 2, visualClassifications: [], orderedItems: [item('i3', 'o3', 'every road in town.'), item('c1', 'o4', 'She __1__ home.')] },
  ] }] }
  const source = (page, y, height) => ({ kind: 'page_region', documentId: 'q', page, region: box(y, height) })
  const paragraph = (n, text, src) => ({ kind: 'paragraph', blockId: `block:${paperId}:reading-a:${n}`, role: 'body',
    content: [{ kind: 'text', text }], source: src })
  const materialization = { paperId, schemaVersion: 'nck1-source-materialization-v4', ...extra, groups: [
    { groupId, slotId: 'reading.a', blocks: [
      { kind: 'paragraph', blockId: `block:${paperId}:reading-a:0`, role: 'title', content: [{ kind: 'text', text: 'A' }], source: source(1, 0.03125) },
      paragraph(1, 'The forest grew behind', source(1, 0.125)),
      paragraph(2, 'the school and along', source(1, 0.25)),
      paragraph(3, 'every road in town.', source(2, 0.125)),
      { kind: 'paragraph', blockId: `block:${paperId}:reading-a:4`, role: 'body', source: source(2, 0.375),
        content: [{ kind: 'text', text: 'She ' }, { kind: 'blank_ref', blankId: 'blank:1' }, { kind: 'text', text: ' home.' }] },
    ] },
  ] }
  const materializationBytes = encode(materialization)
  const ocrSourceBytes = { evidenceBytes: encode(evidence), confirmationBytes: encode(confirmation) }
  const review = joins => ({ schemaVersion: 'paragraph-join-review-v1', paperId, materializationSha256: sha256(materializationBytes),
    evidenceDigest: evidence.evidenceDigest, confirmationSha256: sha256(ocrSourceBytes.confirmationBytes), reviewedBy: 'import_agent', joins })
  const verify = (joins, change = value => value) => verifyParagraphJoinReview({ reviewBytes: encode(change(review(joins))),
    materializationBytes, materialization, ocrSourceBytes })
  return { materialization, verify }
}

const fragment = (n, itemId) => ({ blockId: `block:${paperId}:reading-a:${n}`, itemId })
const join = (fragments, kind = 'cross_page', joinId = 'join:reading-a:1') => ({ joinId, groupId, kind, fragments, reason: 'OCR split one paragraph' })
const rejects = (run, rule) => assert.throws(run, error => error.code === 'PARAGRAPH_JOIN_REVIEW_INVALID' && error.rule === rule, rule)

test('a three-fragment chain across a page, with only furniture between, is accepted', () => {
  const { verify } = fixture()
  const [verified] = verify([join([fragment(1, 'i1'), fragment(2, 'i2'), fragment(3, 'i3')])])
  assert.equal(verified.origin, 'review')
  assert.deepEqual(verified.fragments.map(entry => entry.itemId), ['i1', 'i2', 'i3'])
  assert.equal(verify([join([fragment(1, 'i1'), fragment(2, 'i2')], 'same_page')]).length, 1)
})

test('each rejection names the join, the fragment and the rule', () => {
  const { verify } = fixture()
  rejects(() => verify([join([fragment(1, 'i1'), fragment(2, 'i2')])], review => ({ ...review, materializationSha256: `sha256:${'0'.repeat(64)}` })), 'R3.materialization')
  rejects(() => verify([join([fragment(1, 'i2'), fragment(2, 'i1')], 'same_page')]), 'F8.region')
  rejects(() => verify([join([fragment(1, 'i1'), fragment(3, 'i3')])]), 'A1.adjacent')
  rejects(() => verify([join([fragment(1, 'i1'), fragment(2, 'i2')], 'same_page'), join([fragment(2, 'i2'), fragment(3, 'i3')], 'cross_page', 'join:reading-a:2')]), 'F2.owned')
  rejects(() => verify([join([fragment(1, 'i1'), fragment(2, 'i2')], 'cross_page')]), 'A4.kind')
  rejects(() => verify([join([fragment(2, 'i2'), fragment(3, 'i3')], 'same_page')]), 'A4.kind')
  try { verify([join([fragment(1, 'i1'), fragment(3, 'i3')])]) } catch (error) {
    assert.match(error.message, /join join:reading-a:1 fragment 2 \(block:paper-test:reading-a:3\): rule A1\.adjacent/u)
  }
})

test('a paragraph with cloze blanks joins; marks, figures or blank-only content do not (BUB-537)', () => {
  const { materialization, verify } = fixture()
  assert.equal(verify([join([fragment(3, 'i3'), fragment(4, 'c1')], 'same_page')]).length, 1)
  const cloze = materialization.groups[0].blocks[4]
  for (const content of [
    [{ kind: 'text', text: 'She ' }, { kind: 'emphasis', text: 'went' }],
    [{ kind: 'blank_ref', blankId: 'blank:1' }],
    [{ kind: 'text', text: '  ' }, { kind: 'blank_ref', blankId: 'blank:1' }],
    [{ kind: 'text', text: 'She ' }, { kind: 'blank_ref' }],
    [],
  ]) {
    cloze.content = content
    rejects(() => verify([join([fragment(3, 'i3'), fragment(4, 'c1')], 'same_page')]), 'F5.plain')
  }
})

test('content between the halves is never skipped', () => {
  const { materialization, verify } = fixture()
  // The running foot becomes a paragraph someone reads: the halves are no longer adjacent in the source.
  materialization.groups.push({ groupId: `group:${paperId}:note`, blocks: [{ kind: 'paragraph', blockId: 'note', role: 'body',
    content: [{ kind: 'text', text: '1' }], source: { kind: 'page_region', documentId: 'q', page: 1, region: box(0.875) } }] })
  rejects(() => verify([join([fragment(2, 'i2'), fragment(3, 'i3')])]), 'A5.between')
})

test('a question read from a wider region between the halves is content too', () => {
  const { materialization, verify } = fixture()
  // Stem and options share one region that is no single OCR item's locator.
  materialization.groups[0].questions = [{ questionId: 'q21', source: { kind: 'page_region', documentId: 'q', page: 1,
    region: { x: 0, y: 0.75, width: 1, height: 0.25 } } }]
  rejects(() => verify([join([fragment(2, 'i2'), fragment(3, 'i3')])]), 'A5.between')
})

test('a materialization join and a review join never share a block', () => {
  const { materialization, verify } = fixture()
  materialization.paragraphJoins = [{ joinId: 'material', groupId, fragments: [{ blockId: fragment(2).blockId }, { blockId: fragment(3).blockId }] }]
  rejects(() => verify([join([fragment(1, 'i1'), fragment(2, 'i2')], 'same_page')]), 'F2.owned')
  assert.deepEqual(effectiveParagraphJoins(materialization, []).map(entry => entry.origin), ['materialization'])
})

test('joins the Canonical never applied are not listed as joined, and a review may join those halves (BUB-682)', () => {
  const versions = { 'nck1-source-materialization-v15': [], 'nck1-source-materialization-v12': ['materialization'] }
  for (const [schemaVersion, origins] of Object.entries(versions)) {
    const { materialization, verify } = fixture({ schemaVersion }, 'nck1-ocr-source-confirmation-v2')
    materialization.paragraphJoins = [{ joinId: 'material', groupId, fragments: [{ blockId: fragment(2).blockId }, { blockId: fragment(3).blockId }] }]
    assert.deepEqual(effectiveParagraphJoins(materialization, [], { schemaVersion: 'nck1-ocr-source-confirmation-v2' }).map(entry => entry.origin), origins)
    assert.deepEqual(effectiveParagraphJoins(materialization, [], { schemaVersion: 'nck1-ocr-source-confirmation-v3' }).length, 1)
    const halves = () => verify([join([fragment(2, 'i2'), fragment(3, 'i3')])])
    if (origins.length) rejects(halves, 'F2.owned')
    else assert.equal(halves().length, 1)
  }
})

test('joining keeps every inline, adds one separator and carries source refs', () => {
  const block = (n, text) => ({ kind: 'paragraph', nodeId: `b${n}`, inlines: [{ kind: 'text', nodeId: `t${n}`, text }] })
  const source = { groups: [{ groupId, content: { blocks: [block(1, 'The forest grew behind'), block(2, 'the school and along'), block(3, ' every road.')] },
    sourceSpanRefsByTarget: { 'content_node:b1': ['s1'], 'content_node:b2': ['s2'], 'content_node:b3': ['s3'] } }] }
  applyReviewedParagraphJoins(source, [{ joinId: 'j', groupId, fragments: [{ blockId: 'b1' }, { blockId: 'b2' }, { blockId: 'b3' }] }])
  const [group] = source.groups
  assert.equal(group.content.blocks.length, 1)
  assert.equal(group.content.blocks[0].inlines.map(inline => inline.text).join(''), 'The forest grew behind the school and along every road.')
  assert.deepEqual(group.sourceSpanRefsByTarget, { 'content_node:b1': ['s1', 's2', 's3'] })
  assert.deepEqual(group.content.blocks[0].inlines.map(inline => inline.nodeId), ['t1', 'text:paragraph-join:j:separator:1', 't2', 't3'])
})

test('a joined writing prompt moves its situation, requirement and word count refs', () => {
  const block = (n, text) => ({ kind: 'paragraph', nodeId: `b${n}`, inlines: [{ kind: 'text', nodeId: `t${n}`, text }] })
  const ref = n => ({ blockId: `b${n}`, inlineNodeIds: [`t${n}`] })
  const source = { groups: [{ groupId, content: { blocks: [block(1, '请给你认识的'), block(2, '英国朋友写一封邮件。'), block(3, '词数80左右。')] }, sourceSpanRefsByTarget: {},
    variant: { family: 'application-writing', promptBlockRefs: ['b1', 'b2', 'b3'], situation: { writerRole: ref(1), deliverable: ref(2) },
      contentRequirements: [1, 2, 3].map(n => ({ requirementId: `r${n}`, contentRef: ref(n) })), wordCountRuling: { target: 80, sourceRef: ref(2) } } }] }
  applyReviewedParagraphJoins(source, [{ joinId: 'j', groupId, fragments: [{ blockId: 'b1' }, { blockId: 'b2' }], noSpaceBefore: [1] }])
  const { content, variant } = source.groups[0]
  assert.equal(content.blocks[0].inlines.map(inline => inline.text).join(''), '请给你认识的英国朋友写一封邮件。')
  assert.deepEqual(variant.promptBlockRefs, ['b1', 'b3'])
  assert.deepEqual(variant.situation, { writerRole: ref(1), deliverable: { ...ref(2), blockId: 'b1' } })
  assert.deepEqual(variant.contentRequirements.map(entry => entry.contentRef), [ref(1), { ...ref(2), blockId: 'b1' }, ref(3)])
  assert.deepEqual(variant.wordCountRuling.sourceRef, { ...ref(2), blockId: 'b1' })
})

test('a longer chain and a continuation prompt move their refs too', () => {
  const block = n => ({ kind: 'paragraph', nodeId: `b${n}`, inlines: [{ kind: 'text', nodeId: `t${n}`, text: `part ${n}` }] })
  const ref = n => ({ blockId: `b${n}`, inlineNodeIds: [`t${n}`] })
  const joined = variant => {
    const source = { groups: [{ groupId, content: { blocks: [1, 2, 3, 4].map(block) }, sourceSpanRefsByTarget: {}, variant }] }
    applyReviewedParagraphJoins(source, [{ joinId: 'j', groupId, fragments: [{ blockId: 'b1' }, { blockId: 'b2' }, { blockId: 'b3' }] }])
    return source.groups[0].variant
  }
  const application = joined({ promptBlockRefs: ['b1', 'b2', 'b3', 'b4'], contentRequirements: [1, 2, 3, 4].map(n => ({ requirementId: `r${n}`, contentRef: ref(n) })) })
  assert.deepEqual(application.promptBlockRefs, ['b1', 'b4'])
  assert.deepEqual(application.contentRequirements.map(entry => entry.contentRef.blockId), ['b1', 'b1', 'b1', 'b4'])
  const continuation = joined({ materialBlockRefs: ['b1', 'b2', 'b3', 'b4'], wordCountRuling: { target: 150, sourceRef: ref(3) } })
  assert.deepEqual(continuation, { materialBlockRefs: ['b1', 'b4'], wordCountRuling: { target: 150, sourceRef: { ...ref(3), blockId: 'b1' } } })
})

test('blanks move into the kept paragraph in order, with a space at a blank boundary (BUB-537)', () => {
  const text = (id, value) => ({ kind: 'text', nodeId: id, text: value })
  const blank = n => ({ kind: 'blank_ref', nodeId: `blank-ref:blank:${n}`, blankId: `blank:${n}` })
  const source = { groups: [{ groupId, content: { blocks: [
    { kind: 'paragraph', nodeId: 'b1', inlines: [text('t1', 'The tree was '), blank(41), text('t2', ' when the birds were')] },
    { kind: 'paragraph', nodeId: 'b2', inlines: [blank(47), text('t3', '. I saw no nest, so I ')] },
    { kind: 'paragraph', nodeId: 'b3', inlines: [text('t4', 'cut her as she '), blank(48)] },
    { kind: 'paragraph', nodeId: 'b4', inlines: [text('t5', 'grew old.')] },
  ] }, sourceSpanRefsByTarget: {} }] }
  applyReviewedParagraphJoins(source, [{ joinId: 'j', groupId, fragments: ['b1', 'b2', 'b3', 'b4'].map(blockId => ({ blockId })) }])
  const [paragraph] = source.groups[0].content.blocks
  assert.equal(source.groups[0].content.blocks.length, 1)
  assert.deepEqual(paragraph.inlines.filter(inline => inline.kind === 'blank_ref').map(inline => inline.blankId), ['blank:41', 'blank:47', 'blank:48'])
  assert.equal(paragraph.inlines.map(inline => inline.kind === 'text' ? inline.text : `[${inline.blankId.split(':')[1]}]`).join(''),
    'The tree was [41] when the birds were [47]. I saw no nest, so I cut her as she [48] grew old.')
})

test('a derived paragraph with anything but text and blanks is refused at compile time', () => {
  const source = { groups: [{ groupId, content: { blocks: [
    { kind: 'paragraph', nodeId: 'b1', inlines: [{ kind: 'text', nodeId: 't1', text: 'One' }, { kind: 'emphasis', nodeId: 'e1', text: 'two' }] },
    { kind: 'paragraph', nodeId: 'b2', inlines: [{ kind: 'text', nodeId: 't2', text: 'three' }] },
  ] }, sourceSpanRefsByTarget: {} }] }
  assert.throws(() => applyReviewedParagraphJoins(source, [{ joinId: 'j', groupId, fragments: [{ blockId: 'b1' }, { blockId: 'b2' }] }]),
    error => error.rule === 'C3.plain')
})

test('a line-end hyphen joins with no space only where the review marks it (BUB-537)', () => {
  const run = (left, right, noSpaceBefore) => {
    const source = { groups: [{ groupId, content: { blocks: [
      { kind: 'paragraph', nodeId: 'b1', inlines: [{ kind: 'text', nodeId: 't1', text: left }] },
      { kind: 'paragraph', nodeId: 'b2', inlines: [{ kind: 'text', nodeId: 't2', text: right }] },
    ] }, sourceSpanRefsByTarget: {} }] }
    applyReviewedParagraphJoins(source, [{ joinId: 'j', groupId, fragments: [{ blockId: 'b1' }, { blockId: 'b2' }], ...(noSpaceBefore ? { noSpaceBefore } : {}) }])
    return source.groups[0].content.blocks[0].inlines.map(inline => inline.text).join('')
  }
  assert.equal(run('include AI-', 'generated images', [1]), 'include AI-generated images')
  // Without the mark the join is as before: earlier overlays compile to the same text.
  assert.equal(run('include AI-', 'generated images'), 'include AI- generated images')
  // A Chinese gloss cut in two and a dash set tight against its word take no space either (BUB-605).
  assert.equal(run('manufacturers（制', '造商) so they', [1]), 'manufacturers（制造商) so they')
  assert.equal(run('art lovers—', 'just like you', [1]), 'art lovers—just like you')
  assert.throws(() => run('art lovers —', 'just like you', [1]), error => error.rule === 'C7.hyphen')
  assert.throws(() => run('include AI', 'generated images', [1]), error => error.rule === 'C7.hyphen')
  const { verify } = fixture()
  rejects(() => verify([{ ...join([fragment(1, 'i1'), fragment(2, 'i2')], 'same_page'), noSpaceBefore: [0] }]), 'J4.hyphen')
  rejects(() => verify([{ ...join([fragment(1, 'i1'), fragment(2, 'i2')], 'same_page'), noSpaceBefore: [] }]), 'J4.hyphen')
  assert.deepEqual(verify([{ ...join([fragment(1, 'i1'), fragment(2, 'i2')], 'same_page'), noSpaceBefore: [1] }])[0].noSpaceBefore, [1])
})

test('an empty text run at the break reads through to the text before it', () => {
  const source = { groups: [{ groupId, content: { blocks: [
    { kind: 'paragraph', nodeId: 'b1', inlines: [{ kind: 'text', nodeId: 't1', text: 'were ' }, { kind: 'text', nodeId: 't0', text: '' }] },
    { kind: 'paragraph', nodeId: 'b2', inlines: [{ kind: 'text', nodeId: 't2', text: 'gone.' }] },
  ] }, sourceSpanRefsByTarget: {} }] }
  applyReviewedParagraphJoins(source, [{ joinId: 'j', groupId, fragments: [{ blockId: 'b1' }, { blockId: 'b2' }] }])
  assert.equal(source.groups[0].content.blocks[0].inlines.map(inline => inline.text).join(''), 'were gone.')
})
