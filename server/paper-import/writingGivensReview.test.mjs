import assert from 'node:assert/strict'
import test from 'node:test'
import { locatePromptGivens } from '../../scripts/import-pipeline/writing-prompt-givens.mjs'
import { settledGivenText } from '../../shared/paper-canonical/applicationPromptGivens.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { applyWritingGivensReview, verifyWritingGivensReview } from './writingGivensReview.mjs'

const encode = value => new TextEncoder().encode(JSON.stringify(value))
const groupId = 'group:p:writing-application'
const absenceRef = 'observation:absence'
const LETTER = ['假定你是李华，请你给外教Ms. Jenkins写一封邮件，内容包括：', '注意：', '（2）请按如下格式作答。']
const TITLED = ['请以Be smart为题写一篇发言稿。', '注意：', '2.题目和首句已为你写好。']

function fixture(texts, { family = 'application-writing', writingTask = {} } = {}) {
  const paragraphs = texts.map((text, index) => ({ kind: 'paragraph', nodeId: `block:${index}`, inlines: [{ kind: 'text', text }] }))
  const materialization = { paperId: 'p', groups: [{ groupId, family, writingTask, blocks: paragraphs.map(block => ({ blockId: block.nodeId, source: {} })) }] }
  const materializationBytes = encode(materialization)
  const source = {
    groups: [{ groupId, content: { blocks: paragraphs }, variant: { family, promptBlockRefs: paragraphs.map(block => block.nodeId),
      givenSkeleton: { presence: 'none', answerRegionAbsenceAssertionRef: absenceRef } } }],
    observations: [{ observationId: absenceRef }],
  }
  const verify = (groups, change = {}) => verifyWritingGivensReview({ materializationBytes, materialization, reviewBytes: encode({
    schemaVersion: 'writing-givens-review-v1', paperId: 'p', materializationSha256: sha256(materializationBytes), reviewedBy: 'import_agent', groups, ...change }) })
  const apply = groups => applyWritingGivensReview(source, groups, (observationId, kind, value) => source.observations.push({ observationId, kind, value }))
  return { paragraphs, source, verify, apply }
}
const rejects = (run, rule) => assert.throws(run, error => error.code === 'WRITING_GIVENS_REVIEW_INVALID' && error.rule === rule, rule)
const stops = (texts, input, message) => assert.throws(() => locatePromptGivens(fixture(texts).paragraphs, input), message)

test('a letter gets its salutation and ending from the names in the prompt', () => {
  const { paragraphs, source, verify, apply } = fixture(LETTER)
  const givens = locatePromptGivens(paragraphs, { letterTo: 'Ms. Jenkins' })
  assert.deepEqual(givens.map(part => [part.role, part.text]), [['salutation', 'Dear Ms. Jenkins,'], ['closing', 'Yours,'], ['signature', 'Li Hua']])
  apply(verify([{ groupId, givens, reason: 'r' }]))
  const { givenSkeleton } = source.groups[0].variant
  assert.equal(givenSkeleton.presence, 'provided')
  assert.deepEqual(givenSkeleton.parts.map(part => [part.source, part.placement]),
    [['prompt_composed', 'answer_region_top'], ['prompt_composed', 'answer_region_bottom'], ['prompt_composed', 'answer_region_bottom']])
  assert.ok(!source.observations.some(entry => entry.observationId === absenceRef), 'the false empty-box assertion is gone')
  assert.equal(source.observations.length, 3)
})

test('a letter to one of the writer\'s own friends is a letter', () => {
  for (const ask of ['假定你是李华，请给你的英国朋友Tom写一封信。', '你的朋友Tom写信告诉你他要来，请你回信。', '请给你最好的朋友Tom写一封信。',
    '请给你英国笔友Tom写一封邮件。', '请给你在英国的朋友Tom回信。', '请写信邀请你最好的朋友Tom。', '外教Tom发来邮件，请你写一封回信。', '请根据Tom的来信写一封回信。',
    '请根据Tom的来信给他回信。', '请给来信的Tom回一封邮件。', '请根据他的来信写回信，收信人Tom。']) {
    const texts = ['假定你是李华。', ask, ...LETTER.slice(1)]
    assert.equal(locatePromptGivens(fixture(texts).paragraphs, { letterTo: 'Tom' })[0].text, 'Dear Tom,', ask)
  }
})

test('a stated title is the exact prompt text', () => {
  const { paragraphs } = fixture(TITLED)
  assert.equal(locatePromptGivens(paragraphs, { title: 'Be smart' })[0].text, 'Be smart')
})

test('a title the Owner supplied is stored as typed and marked as such', () => {
  const { paragraphs, source, verify, apply } = fixture(['请以向学校英文报投稿的方式写一次经历。', '注意：', '2. 开头和结尾已给出。'])
  const givens = locatePromptGivens(paragraphs, { ownerParts: [{ role: 'title', text: 'Learning a New Skill' }], ownerRef: 'BUB-558' })
  apply(verify([{ groupId, givens, reason: 'r' }]))
  const [part] = source.groups[0].variant.givenSkeleton.parts
  assert.deepEqual([part.role, part.source, part.text, part.promptRef], ['title', 'owner_provided', 'Learning a New Skill', undefined])
  assert.equal(source.observations[0].value.ownerRef, 'BUB-558')
  assert.throws(() => locatePromptGivens(paragraphs, { ownerParts: [{ role: 'title', text: 'Learning a New Skill' }] }), /--owner-ref/u)
  const page = locatePromptGivens(paragraphs, { ownerRef: 'BUB-558', ownerParts: [{ role: 'signature', text: 'Li Hua' }, { role: 'salutation', text: 'Dear Editor,' }] })
  assert.deepEqual(page.map(part => part.role), ['salutation', 'signature'], 'printed order, whatever order the Owner gave')
  assert.throws(() => locatePromptGivens(paragraphs, { ownerRef: 'BUB-558', ownerParts: [{ role: 'greeting', text: 'Hi' }] }), /写明是哪一项/u)
  for (const text of ['学一项新技能', ' Learning', 'two\nlines']) {
    const bad = fixture(['写一次经历。', '注意：', '2. 开头和结尾已给出。'])
    rejects(() => bad.apply(bad.verify([{ groupId, givens: [{ role: 'title', text, ownerRef: 'BUB-558' }], reason: 'r' }])), 'C2.text')
  }
})

test('the command refuses whatever the prompt does not settle', () => {
  stops(LETTER, { letterTo: 'Chris' }, /题干里没有「Chris」/u)
  stops(LETTER, { letterTo: '外教' }, /不能直接当收信人/u)
  stops([LETTER[0].replace('李华', '王明'), ...LETTER.slice(1)], { letterTo: 'Ms. Jenkins' }, /题干里没有「李华」/u)
  stops(['假定你是李华，请为Chris写一篇文章投稿。', ...LETTER.slice(1)], { letterTo: 'Chris' }, /没有要求写信或写邮件/u)
  stops(['你的朋友Chris写信告诉你他要来。请为校报写一篇通知。', ...LETTER.slice(1)], { letterTo: 'Chris' }, /没有要求写信或写邮件/u)
  stops(['假定你是李华，外教Chris给你写了封邮件，请你写一篇发言稿。', ...LETTER.slice(1)], { letterTo: 'Chris' }, /没有要求写信或写邮件/u)
  for (const background of ['Chris发邮件向你询问情况。', '你的朋友Chris写信向你咨询。']) {
    stops([`${background}请写一篇发言稿。`, ...LETTER.slice(1)], { letterTo: 'Chris' }, /没有要求写信或写邮件/u)
  }
  stops(['外教Chris发来邮件，请你写一篇发言稿。', ...LETTER.slice(1)], { letterTo: 'Chris' }, /没有要求写信或写邮件/u)
  stops([LETTER[0].replace('Ms. Jenkins', 'Christine'), ...LETTER.slice(1)], { letterTo: 'Chris' }, /题干里没有「Chris」/u)
  stops([LETTER[0], '注意：', '词数80左右。'], { letterTo: 'Ms. Jenkins' }, /没有说框里印有给定内容/u)
  stops(TITLED, { title: 'Be wise' }, /题干里没有/u)
  stops(LETTER.with(2, '2. 结束语已为你写好。'), { title: 'Ms. Jenkins' }, /没有说题目已写好/u)
  stops(TITLED, { title: 'Be smart', letterTo: 'x' }, /正好给一种/u)
})

test('the overlay is rejected whole on a stale binding, a wrong shape or typed text', () => {
  const { paragraphs, verify, apply } = fixture(LETTER)
  const givens = locatePromptGivens(paragraphs, { letterTo: 'Ms. Jenkins' })
  const group = { groupId, givens, reason: 'r' }
  rejects(() => verify([group], { materializationSha256: `sha256:${'0'.repeat(64)}` }), 'R3.materialization')
  rejects(() => verify([group], { reviewedBy: 'someone' }), 'R2.envelope')
  rejects(() => verify([{ ...group, reason: ' ' }]), 'G1.shape')
  rejects(() => verify([group, group]), 'G2.unique')
  rejects(() => verify([{ ...group, givens: [givens[0], givens[0]] }]), 'P1.shape')
  rejects(() => verify([{ ...group, givens: [{ ...givens[0], role: 'opening' }] }]), 'P1.shape')
  rejects(() => verify([{ ...group, givens: [{ role: 'title', text: 'T', ownerRef: ' ' }] }]), 'P1.shape')
  rejects(() => apply([{ ...group, givens: [{ ...givens[0], text: 'Dear Miss Jenkins,' }] }]), 'C2.text')
  rejects(() => fixture(LETTER, { family: 'continuation' }).verify([group]), 'G3.group')
  rejects(() => fixture(LETTER, { writingTask: { givenSkeleton: [{}] } }).verify([group]), 'G4.owned')
  apply([group])
  rejects(() => apply([group]), 'C1.box')
})

test('a stored part prints nothing when its source, place or range does not fit its role', () => {
  const { paragraphs } = fixture(LETTER)
  const blocks = new Map(paragraphs.map(block => [block.nodeId, block]))
  const start = LETTER[0].indexOf('Ms.')
  const part = { role: 'salutation', source: 'prompt_composed', placement: 'answer_region_top', promptRef: { blockRef: 'block:0', start, end: start + 11 } }
  assert.equal(settledGivenText(part, blocks), 'Dear Ms. Jenkins,')
  for (const wrong of [{ source: 'prompt_derived' }, { placement: 'answer_region_bottom' }, { role: 'opening' }, { role: 'signature', placement: 'answer_region_bottom' },
    { promptRef: { ...part.promptRef, end: 999 } }, { promptRef: { ...part.promptRef, note: 'x' } }]) {
    assert.equal(settledGivenText({ ...part, ...wrong }, blocks), null, JSON.stringify(wrong))
  }
})

function boxed(lines, roles) {
  const texts = ['请写一篇发言稿。', '注意：', ...lines]
  const paragraphs = texts.map((text, index) => ({ kind: 'paragraph', nodeId: `block:${index}`, inlines: [{ kind: 'text', nodeId: `text:${index}`, text }] }))
  const materialization = { paperId: 'p', groups: [{ groupId, family: 'application-writing', writingTask: { givenSkeleton: lines.map((text, index) => ({ text, role: roles[index] })) },
    blocks: paragraphs.map(block => ({ blockId: block.nodeId, source: {} })) }] }
  const materializationBytes = encode(materialization)
  const parts = lines.map((_, index) => ({ givenPartId: `given-part:${groupId}:${index + 1}`, role: roles[index], placement: 'answer_region_top', blockRef: `block:${index + 2}`, authorityAssertionRef: `o:${index}` }))
  const source = { observations: [{ observationId: 'other' }, ...parts.map(part => ({ observationId: part.authorityAssertionRef }))],
    groups: [{ groupId, content: { blocks: paragraphs }, variant: { family: 'application-writing', promptBlockRefs: ['block:0', 'block:1'], contentRequirements: [], givenSkeleton: { presence: 'provided', parts } } }] }
  const verify = placed => verifyWritingGivensReview({ materializationBytes, materialization, reviewBytes: encode({
    schemaVersion: 'writing-givens-review-v1', paperId: 'p', materializationSha256: sha256(materializationBytes), reviewedBy: 'import_agent', groups: [{ groupId, placed, reason: 'r' }] }) })
  const apply = placed => applyWritingGivensReview(source, verify(placed), (observationId, kind, value, blockId) => source.observations.push({ observationId, kind, value, blockId }))
  return { source, verify, apply }
}

test('a reviewed place moves a source line without touching its text (BUB-615)', () => {
  const { source, apply } = boxed(['Dear fellow students,', 'Thank you!'], ['salutation', 'opening'])
  apply([{ blockId: 'block:2', role: 'salutation' }, { blockId: 'block:3', role: 'closing' }])
  const [group] = source.groups
  assert.deepEqual(group.variant.givenSkeleton.parts.map(part => [part.role, part.placement, part.blockRef]),
    [['salutation', 'answer_region_top', 'block:2'], ['closing', 'answer_region_bottom', 'block:3']])
  assert.equal(group.content.blocks.length, 4)
  assert.deepEqual(source.observations.map(entry => entry.observationId), ['other', ...group.variant.givenSkeleton.parts.map(part => part.authorityAssertionRef)])
})

test('a prompt line stored in the box goes back to the prompt, whole and in its place (BUB-655)', () => {
  const hint = '感恩父母教育活动：the SGTOP campaign'
  const alone = boxed([hint], ['title'])
  alone.source.groups[0].content.blocks[2].role = 'title'
  const wholeText = JSON.stringify(alone.source.groups[0].content.blocks.map(block => block.inlines))
  alone.apply([{ blockId: 'block:2', role: 'prompt' }])
  const [group] = alone.source.groups
  assert.deepEqual(group.variant.promptBlockRefs, ['block:0', 'block:1', 'block:2'])
  assert.deepEqual(group.variant.givenSkeleton, { presence: 'none', answerRegionAbsenceAssertionRef: `observation:application:${groupId}:answer-region-empty` })
  assert.equal(alone.source.observations.at(-1).kind, 'application_answer_region_absence')
  assert.equal(group.variant.contentRequirements.at(-1).contentRef.blockId, 'block:2')
  assert.equal(group.content.blocks[2].role, undefined)
  assert.equal(JSON.stringify(group.content.blocks.map(block => block.inlines)), wholeText, 'no word changes')

  const mixed = boxed([hint, 'Dear friends,'], ['title', 'opening'])
  mixed.apply([{ blockId: 'block:2', role: 'prompt' }, { blockId: 'block:3', role: 'salutation' }])
  assert.deepEqual(mixed.source.groups[0].variant.givenSkeleton.parts.map(part => [part.role, part.blockRef]), [['salutation', 'block:3']])
  const rejected = boxed([hint, 'Dear friends,'], ['title', 'opening'])
  rejects(() => rejected.verify([{ blockId: 'block:2', role: 'salutation' }, { blockId: 'block:3', role: 'prompt' }]), 'L2.prompt')
  rejects(() => rejected.verify([{ blockId: 'block:2', line: 0, role: 'prompt' }]), 'L1.shape')
  rejects(() => rejected.apply([{ blockId: 'block:2', role: 'prompt' }]), 'C4.lines')
  for (const line of ['Dear Smith,', 'A Better Break Between Classes']) {
    rejects(() => boxed([line], ['title']).apply([{ blockId: 'block:2', role: 'prompt' }]), 'C5.prompt')
  }
})

test('several printed lines stored as one paragraph become one part each (嘉兴 2025-12)', () => {
  const { source, apply } = boxed(['Dear Mr. Smith,\n\nYours,\nLi Hua'], ['title'])
  apply(['salutation', 'closing', 'signature'].map((role, line) => ({ blockId: 'block:2', line, role })))
  const [group] = source.groups
  const text = new Map(group.content.blocks.map(block => [block.nodeId, block.inlines.map(inline => inline.text).join('')]))
  assert.deepEqual(group.variant.givenSkeleton.parts.map(part => [part.role, text.get(part.blockRef)]),
    [['salutation', 'Dear Mr. Smith,'], ['closing', 'Yours,'], ['signature', 'Li Hua']])
  assert.equal(new Set(group.content.blocks.flatMap(block => block.inlines.map(inline => inline.nodeId))).size, 5)
})

test('a place list that is not the printed lines, once each and in order, is rejected', () => {
  const lines = ['Dear fellow students,', 'Thank you!']
  const box = () => boxed(lines, ['salutation', 'opening'])
  const [top, bottom] = [{ blockId: 'block:2', role: 'salutation' }, { blockId: 'block:3', role: 'closing' }]
  rejects(() => box().verify([]), 'L1.shape')
  rejects(() => box().verify([top, top]), 'L1.shape')
  rejects(() => box().verify([top, { ...bottom, role: 'ending' }]), 'L1.shape')
  rejects(() => box().verify([top, { ...bottom, text: 'Thanks' }]), 'L1.shape')
  rejects(() => box().verify([top, { ...bottom, blockId: 'block:9' }]), 'L1.shape')
  rejects(() => box().apply([bottom, top]), 'C4.lines')
  rejects(() => box().apply([bottom]), 'C4.lines')
  rejects(() => box().apply([top, { ...bottom, line: 0 }]), 'C4.lines')
  rejects(() => boxed([], []).verify([top]), 'G5.empty')
})
