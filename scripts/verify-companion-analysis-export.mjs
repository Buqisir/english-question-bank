#!/usr/bin/env node

import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildCompanionAnalysisHtml,
  companionAnalysisFileName,
  loadCompanionAnalysisSource,
} from '../server/exports/companionAnalysisRenderer.mjs'
import { createExportImplementation } from '../server/exports/exportImplementation.mjs'
import { projectContinuationAnalysisDisplay } from '../shared/writing/continuationAnalysis.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const paperAssetsDir = path.join(rootDir, 'test-fixtures', 'retired-paper-assets')
const source = loadCompanionAnalysisSource({
  paperAssetsDir,
  paperId: 'paper-2025-i',
})
const html = buildCompanionAnalysisHtml(source)
const historicalContinuationSource = loadCompanionAnalysisSource({
  paperAssetsDir: path.join(rootDir, 'app/public/paper-assets'),
  paperId: 'paper-mock-gd-2026-m1',
})
const historicalContinuationHtml = buildCompanionAnalysisHtml(historicalContinuationSource)
const historicalWriting = Object.values(historicalContinuationSource.analyses.writing.groups)
  .map(({ writing }) => writing)
  .find(({ taskType }) => taskType === 'continuation')
const historicalEvidence = historicalWriting.continuationAnalysis.storyUnderstanding
  .centralSituation.evidence[0].excerpt
assert.equal((historicalContinuationHtml.match(/data-continuation-section=/gu) || []).length, 4)
assert.ok(historicalContinuationHtml.includes(historicalEvidence))
assert.ok(historicalContinuationHtml.includes('历史分析保留'))
assert.ok(!historicalContinuationHtml.includes('语言对齐'))

const v2ContinuationSource = structuredClone(historicalContinuationSource)
const v2Writing = Object.values(v2ContinuationSource.analyses.writing.groups)
  .map(({ writing }) => writing)
  .find(({ taskType }) => taskType === 'continuation')
const projected = projectContinuationAnalysisDisplay(v2Writing.continuationAnalysis)
v2Writing.continuationAnalysis = {
  schemaVersion: 'continuation-analysis-v2',
  storyUnderstanding: projected.storyUnderstanding,
  continuationContract: projected.continuationContract,
  developmentPlan: projected.developmentPlan,
}
v2Writing.continuationAnalysis.developmentPlan.paragraphs[0].emotionChanges = [{
  trigger: 'EMOTION_TRIGGER_SENTINEL。',
  from: 'uncertain',
  to: 'resolved',
  visibleAction: 'VISIBLE_ACTION_SENTINEL。',
}]
v2Writing.continuationAnalysis.developmentPlan.paragraphs[0].cluePayoffs = [{
  clue: { source: 'material', excerpt: 'CLUE_SENTINEL' }, payoff: 'PAYOFF_SENTINEL',
}]
Object.assign(v2Writing.continuationAnalysis.developmentPlan, {
  qualityRisks: ['QUALITY_RISK_SENTINEL'], reviewNotes: ['REVIEW_NOTE_SENTINEL'], internal: 'INTERNAL_SENTINEL',
})
v2Writing.officialModelAnswer = 'LEGACY_SOURCE_SENTINEL'
v2Writing.modelAnswer = 'GENERATED_MODEL_SENTINEL'
const v2ContinuationHtml = buildCompanionAnalysisHtml(v2ContinuationSource)
assert.equal((v2ContinuationHtml.match(/data-continuation-section=/gu) || []).length, 4)
assert.match(v2ContinuationHtml, /<p>触发：EMOTION_TRIGGER_SENTINEL<\/p><p>变化：uncertain → resolved<\/p><p>表现：VISIBLE_ACTION_SENTINEL<\/p>/u)
assert.match(v2ContinuationHtml, /<li><p class="continuation-evidence"><span class="inline-label">原文依据<\/span><span lang="en">“CLUE_SENTINEL”<\/span><\/p><p>PAYOFF_SENTINEL<\/p><\/li>/u)
// Evidence is one run-in line everywhere: no bullet list, no colon after the label.
assert.doesNotMatch(v2ContinuationHtml, /<ul class="continuation-evidence">|<b>(?:原文|题干)<\/b>：/u)
assert.doesNotMatch(v2ContinuationHtml, /质量风险|QUALITY_RISK_SENTINEL|REVIEW_NOTE_SENTINEL|INTERNAL_SENTINEL/u)
assert.ok(v2ContinuationHtml.includes('LEGACY_SOURCE_SENTINEL'))
assert.ok(v2ContinuationHtml.includes('GENERATED_MODEL_SENTINEL'))
assert.match(v2ContinuationHtml, /<h4>参考范文<\/h4>[\s\S]*LEGACY_SOURCE_SENTINEL[\s\S]*<h4>参考范文（AI 撰写）<\/h4>[\s\S]*GENERATED_MODEL_SENTINEL/u)
assert.ok(!v2ContinuationHtml.includes('continuationDesign'))
assert.ok(!v2ContinuationHtml.includes('highlightExpressions'))
const [continuationGroupId] = Object.entries(v2ContinuationSource.analyses.writing.groups)
  .find(([, { writing }]) => writing === v2Writing)
const writingProjection = {
  paperAsset: v2ContinuationSource.paperAsset,
  analysisSidecars: { 'writing-analysis-v1.json': v2ContinuationSource.analyses.writing },
  consumption: { visibleStructure: [
    { kind: 'part' }, { kind: 'section' },
    { kind: 'group', groupId: continuationGroupId, slotId: 'writing.continuation' },
  ] },
  sourceReferences: { groups: [{ groupId: continuationGroupId, taskType: 'continuation', essays: { entries: [] } }] },
}
delete v2Writing.officialModelAnswer
const sourceEssay = ['参考范文', 'SOURCE_ESSAY_SENTINEL']
const aiEssay = ['参考范文（AI 撰写）', 'GENERATED_MODEL_SENTINEL']
for (const [hasSource, hasAi, expected] of [
  [true, true, [sourceEssay, aiEssay]], [true, false, [sourceEssay]],
  [false, true, [aiEssay]], [false, false, []],
]) {
  writingProjection.sourceReferences.groups[0].essays.entries = hasSource
    ? [{ provenance: 'unofficial', paragraphs: [
      { text: 'paragraph1:' }, { text: `Para 1. ${sourceEssay[1]}` }, { text: 'Paragraph 2: SECOND_SOURCE_PARAGRAPH' },
    ] }] : []
  v2Writing.modelAnswer = hasAi ? aiEssay[1] : ''
  const revision = buildCompanionAnalysisHtml({ projection: writingProjection })
  assert.deepEqual([...revision.matchAll(/<h4>([^<]*范文[^<]*)<\/h4><p class="model-paragraph">([^<]+)<\/p>/gu)]
    .map(([, label, text]) => [label, text]), expected)
  if (hasSource) assert.ok(revision.includes('SOURCE_ESSAY_SENTINEL</p></div><p class="model-paragraph">SECOND_SOURCE_PARAGRAPH</p>'))
  assert.equal(revision.includes('data-continuation-section="modelAnswer"'), expected.length > 0)
}
{
  // BUB-655: 参考范文 prints the reviewed wording. Corrections bind the raw official answer, which
  // breaks lines differently from the reference paragraphs.
  const { printedOfficialEssays, reviewedEssays } = await import('../server/paper-import/sourceReferences.mjs')
  const raw = 'Dear Kevin,\nWe sat in two second’s\nsilence. The class — if\nany — left.\nSame.\nSame.'
  const correction = (before, after) => ({ start: raw.indexOf(before), before, after })
  const paragraphs = ['Dear Kevin,', 'We sat in two second’s silence.', 'The class — if any — left.', 'Same.', 'Same.']
    .map((text, index) => ({ paragraphId: `p${index}`, text }))
  const sourceReferences = { groups: [{ groupId: continuationGroupId, taskType: 'continuation', essays: { entries: [
    { paragraphs: paragraphs.slice(0, 2) }, { blocks: paragraphs.slice(2).map(paragraph => ({ kind: 'paragraph', paragraph })) },
  ] } }] }
  const reviewed = reviewedEssays({ sourceReferences,
    materialization: { groups: [{ groupId: 'other' }, { groupId: continuationGroupId, writingTask: { officialModelAnswer: raw } }] },
    spellingReview: { targets: [{ jsonPointer: '/groups/1/writingTask/officialModelAnswer', corrections: [
      correction('second’s', 'seconds’'), correction('class — if', 'class – if'), correction('any — left', 'any – left'), correction('Same', 'Twice'),
    ] }] } })
  // Wording that occurs twice in the answer keeps its printed text, and is reported.
  assert.deepEqual(reviewed, { paragraphs: { p1: 'We sat in two seconds’ silence.', p2: 'The class – if any – left.' },
    unplaced: [{ groupId: continuationGroupId, before: 'Same', after: 'Twice', paragraphIds: ['p3', 'p4'] }] })
  // What the page shows: the printed paragraphs with the reviewed wording, one line each; several
  // essays are numbered. A group with an unplaced correction, or without essays, has none.
  const printed = printedOfficialEssays({ reviewed: { ...reviewed, unplaced: [] }, sourceReferences: { groups: [...sourceReferences.groups,
    { groupId: 'one', essays: { entries: [{ paragraphs: [{ paragraphId: 'q', text: 'Broken\nline.' }, { paragraphId: 'r', text: ' ' }] }] } },
    { groupId: 'mixed', essays: { entries: [{ paragraphs: [{ paragraphId: 's', text: 'Official.' }] },
      { provenance: 'unofficial', paragraphs: [{ paragraphId: 't', text: 'Teacher.' }] }] } },
    { groupId: 'none', essays: { entries: [] } }] } })
  assert.deepEqual(printed, { one: 'Broken line.', mixed: 'Official.',
    [continuationGroupId]: '范文 1\nDear Kevin,\nWe sat in two seconds’ silence.\n范文 2\nThe class – if any – left.\nSame.\nSame.' })
  assert.deepEqual(printedOfficialEssays({ sourceReferences, reviewed }), {})
  // Spaces at the edge of a correction go with it; neighbours stay apart; wording
  // that runs over two paragraphs is reported, never half changed.
  const place = (texts, answer, changes) => {
    let from = 0
    const corrections = changes.map(([before, after]) => {
      const start = answer.indexOf(before, from)
      from = start + before.length
      return { start, before, after }
    })
    const printed = texts.map((text, index) => ({ paragraphId: `p${index}`, text }))
    const result = reviewedEssays({ sourceReferences: { groups: [{ groupId: 'g', essays: { entries: [{ paragraphs: printed }] } }] },
      materialization: { groups: [{ groupId: 'g', writingTask: { officialModelAnswer: answer } }] },
      spellingReview: { targets: [{ jsonPointer: '/groups/0/writingTask/officialModelAnswer', corrections }] } })
    return [printed.map(({ paragraphId, text }) => result.paragraphs[paragraphId] ?? text), result.unplaced.map(item => item.paragraphIds)]
  }
  assert.deepEqual(place(['the rules. ” Then “ go on'], 'the rules. ” Then\n“ go on', [[' ”', '”'], ['“ ', '“']]), [['the rules.” Then “go on'], []])
  assert.deepEqual(place(['“ Stop. ”'], '“ Stop. ”', [['“ ', '“'], [' ”', '”']]), [['“Stop.”'], []])
  assert.deepEqual(place(['wait , then'], 'wait , then', [[' ', '']]), [['wait, then'], []])
  assert.deepEqual(place(['one two three'], 'one \ntwo three', [['one ', 'One '], ['\ntwo', 'too']]), [['One too three'], []])
  assert.deepEqual(place(['😀 Hi.', 'I saw teh cat.'], '😀 Hi.\nI saw teh cat.', [['teh', 'the']]), [['😀 Hi.', 'I saw the cat.'], []])
  assert.deepEqual(place(['He left.', 'She ran.'], 'He left.\nShe ran.', [['left.\nShe', 'left. she']]), [['He left.', 'She ran.'], [['p0', 'p1']]])
  const html = buildCompanionAnalysisHtml({ projection: { ...writingProjection, sourceReferences, reviewedEssays: reviewed } })
  assert.ok(html.includes('We sat in two seconds’ silence.') && html.includes('The class – if any – left.'))
  assert.ok(!html.includes('two second’s'))
  assert.equal(paragraphs[1].text, 'We sat in two second’s silence.')
}
{
  // BUB-640: the PDF itself refuses a raw blank mark, before any browser starts.
  const { renderCompanionAnalysisPdf } = await import('../server/exports/companionAnalysisRenderer.mjs')
  const answer = v2Writing.modelAnswer
  v2Writing.modelAnswer = 'A model __39__ answer.'
  assert.throws(() => renderCompanionAnalysisPdf(writingProjection), { code: 'COMPANION_ANALYSIS_RAW_BLANK' })
  v2Writing.modelAnswer = answer
}
const translatedSource = structuredClone(source)
for (const group of Object.values(translatedSource.analyses.reading.groups)) {
  group.fullTranslationZh = '这是阅读文章的完整中文译文。'
}
translatedSource.analyses.sevenChoices.groups['group-2025-i-seven-choices'].fullTranslationZh =
  Array.from({ length: 5 }, (_, index) => `[${36 + index}]七选五译文。`).join('')
translatedSource.analyses.cloze.groups['group-2025-i-cloze'].fullTranslationZh =
  Array.from({ length: 15 }, (_, index) => `[${41 + index}]完形填空译文。`).join('')
translatedSource.analyses.grammarFill.groups['group-2025-i-grammar-fill'].fullTranslationZh =
  Array.from({ length: 10 }, (_, index) => `[${56 + index}]语法填空译文。`).join('')
translatedSource.analyses.reading.groups['group-2025-i-reading-b'].selectedLongSentences = [{
  paragraphId: 'para-2025-i-reading-b-1',
  sourceText: 'More than once, I found myself wondering just how my students knew their subjects so well.',
  displayText: 'More than once, I found myself wondering just how my students knew their subjects so well.',
  relatedQuestionIds: ['q-2025-i-024'],
  translationZh: '我不止一次地思索，我的学生怎么会如此了解他们笔下的人物。',
  analysisZh: '主干是 I found myself wondering；how 引出的部分说明 wondering 的具体内容。',
  underlineTexts: ['I found myself wondering', 'how my students knew their subjects so well'],
}]
const translatedHtml = buildCompanionAnalysisHtml(translatedSource)

assert.match(html, /^<!DOCTYPE html>/u)
assert.ok(html.includes('<body><!--\nTHESIS:'), 'direction contract remains in emitted HTML')
assert.ok(html.includes('<title>2025年新课标I卷｜配套解析</title>'))
assert.equal(companionAnalysisFileName(source.paperAsset), '2025年新课标I卷-配套解析.pdf')

assert.ok(html.includes('答案速查'))
assert.ok(!html.includes('配套解析 · 依据已发布答案与解析编排'))
assert.ok(!html.includes('解析先还原题目所在语境'))
assert.ok(!html.includes('.edition-line'))
assert.ok(!html.includes('.front-note'))
assert.ok(html.includes('第二部分 阅读'))
assert.ok(html.includes('第三部分 语言运用'))
assert.ok(html.includes('第四部分 写作'))
assert.ok(html.indexOf('第二部分 阅读') < html.indexOf('第三部分 语言运用'))
assert.ok(html.indexOf('第三部分 语言运用') < html.indexOf('第四部分 写作'))
assert.equal((html.match(/class="question question--/gu) || []).length, 45)

assert.ok(html.includes('篇章大意'))
assert.ok(!html.includes('干扰项辨析'))
assert.match(html, /class="reading-distractor-item"><b>[A-D] 项<\/b>(?:（[^）]*）)?错在：/u)
assert.match(html, /class="cloze-distractor-item"><b>[A-D] 项<\/b>（[^）]*）意为：/u)
assert.equal((html.match(/class="reading-distractor-item"/gu) || []).length, 45)
assert.equal((html.match(/class="cloze-distractor-item"/gu) || []).length, 45)
assert.ok(html.includes('原文依据'))
assert.ok(!html.includes('--paper-soft'))
assert.ok(!html.includes('background: var(--paper-soft)'))
assert.ok(html.includes('class="context-chain"'))
assert.ok(!html.includes('.context-chain-answer {\n  background:'))
assert.ok(html.includes('class="distractor distractor--cloze"'))
assert.ok(!html.includes('词义对照'))
assert.ok(!html.includes('option-glosses'))
assert.ok(html.includes('string-set: running-group attr(data-running)'), 'group heading feeds the dictionary-style running head')
assert.ok(html.includes('参考范文'))
assert.ok(!html.includes('精选表达'))
assert.ok(!html.includes('续写路线'))
assert.ok(html.includes('参考范文（AI 撰写）'))
assert.equal((translatedHtml.match(/class="full-translation"/gu) || []).length, 7)
assert.equal((translatedHtml.match(/class="translation-marker"/gu) || []).length, 0)
assert.ok(translatedHtml.includes('[36]七选五译文。'))
assert.ok(translatedHtml.includes('全文译文'))
assert.equal((translatedHtml.match(/class="long-sentences"/gu) || []).length, 1)
assert.ok(translatedHtml.includes('长难句解析'))
assert.ok(translatedHtml.includes('<span class="source-underline">I found myself wondering</span>'))
assert.ok(translatedHtml.includes('<span class="inline-label">句子解析</span>'))
assert.ok(translatedHtml.includes('<span class="inline-label">参考译文</span>'))

assert.ok(!html.includes('primaryMechanismFacet'))
assert.ok(!html.includes('signatureFacet'))
assert.ok(!html.includes('facetKey'))
assert.ok(!html.includes('semanticField'))

assert.ok(html.includes('size: A4 portrait'))
assert.ok(html.includes('margin: 17mm 14.2mm 18mm 18mm'))
assert.ok(html.includes('@page:left'))
assert.ok(html.includes('--fs: 10pt'), 'body size stays at 10pt (old layout was 9pt)')
assert.ok(html.includes('--lh: 15pt'))
assert.ok(html.includes('class="analysis-body"'))
assert.ok(html.includes('column-count: 2'))
assert.ok(html.includes('column-gap: calc(2 * var(--char))'))
assert.ok(html.includes('column-rule: 0.35pt solid var(--line)'))
assert.ok(html.includes('--green: #596a58'))
assert.ok(html.includes('--green-deep: #3b4e3d'))
assert.ok(!html.includes('--green-pale'))
assert.ok(html.includes('orphans: 2'))
assert.ok(html.includes('widows: 2'))
// Repository fonts only, in the exam paper's own stack, and kept out of
// Paged.js's CSS parser (a full OTF bundle drops every author rule after it).
assert.ok(html.includes('--zh: "EQB Termes", "EQB Source Han Serif", serif'))
assert.match(html, /<style data-pagedjs-ignore>\n@font-face \{ font-family: 'EQB Termes'/u)
const authorCss = html.slice(html.indexOf('<style>\n'), html.indexOf('</head>'))
assert.ok(!/sans-serif|PingFang|Songti|Noto|Helvetica|Arial/u.test(authorCss), 'no system-font fallbacks')
// Paged.js justifies the last line of split fragments unless told otherwise.
assert.ok(html.includes('text-align-last: start'))

const sevenGroupId = 'group-2025-i-seven-choices'
const [sevenQuestionId, nextSevenQuestionId] = source.paperAsset.content.groups[sevenGroupId].questionIds
{
  const { contextChainRows, renderSevenChoicesGroup } = await import('../server/exports/companion-analysis/sevenChoices.mjs')
  const previousSentence = 'Make time for Jean·Luc by keeping an hour free every afternoon before you leave for work.'
  const paragraphs = [
    { paragraphId: 'p1', text: `· ${previousSentence}` },
    { paragraphId: 'p2', text: '· __38__ Start here. End here __39__.' },
    { paragraphId: 'p3', text: '· Next Steps' },
  ]
  assert.deepEqual([
    contextChainRows({ lock: ['Jean·Luc'] }, paragraphs, 38).before,
    contextChainRows({ lock: ['Next Steps'] }, paragraphs, 39).after,
  ], [
    { label: '上段末尾', text: previousSentence },
    { label: '小标题', text: 'Next Steps' },
  ])
  const shortParagraph = 'Talk to your doctor before you start.'
  assert.deepEqual(contextChainRows({ lock: ['Talk to your doctor'] }, [
    { paragraphId: 'p1', text: `· ${shortParagraph}` },
    { paragraphId: 'p2', text: '__38__ Begin slowly.' },
  ], 38).before, { label: '上段末尾', text: shortParagraph })
  assert.deepEqual(contextChainRows({ lock: ['Talk to your doctor'] }, [
    { paragraphId: 'subtitle', role: 'subtitle', text: shortParagraph },
    { paragraphId: 'p2', role: 'body', text: '__38__ Begin slowly.' },
  ], 38).before, { label: '小标题', text: shortParagraph })
  const { buildNck1AnalysisGroup } = await import('../server/import-review/nck1AnalysisProjection.mjs')
  const { assertSevenChoicesTeachingLines } = await import('../server/paper-import-ai/sevenChoicesTeaching.mjs')
  const subtitle = 'First step. Next step.'
  const validationGroup = buildNck1AnalysisGroup({
    content: { groups: { g: { passage: { paragraphs: [
      { paragraphId: 'heading', role: 'subtitle', text: subtitle },
      { paragraphId: 'blank', role: 'body', text: '__38__ Begin slowly.' },
    ] }, questionIds: ['q'] } }, questions: { q: { questionNo: 38 } } },
    answerKey: { answers: { q: { answer: 'A' } } },
  }, { groupId: 'g', family: 'seven-choices', questions: [{ questionId: 'q' }], blocks: [] }, 1)
  assertSevenChoicesTeachingLines({ questions: { q: {
    contextEvidence: { paragraphId: 'blank' },
    lock: ['First step'],
    find: { text: `看「${subtitle}」`, quotes: [subtitle] },
    explain: '先看小标题给出的步骤。',
    distractors: [],
  } } }, validationGroup)
  const previousQuote = 'In fact, such sports seem to improve mental well-being.'
  assert.deepEqual(contextChainRows({ contextEvidence: { beforeQuote: previousQuote } }, [
    { paragraphId: 'p1', text: `_____37_____ ${previousQuote}` },
    { paragraphId: 'p2', text: '_____38_____ Begin slowly.' },
  ], 38).before, { label: '上段末尾', text: previousQuote })

  const group = source.paperAsset.content.groups[sevenGroupId]
  const renderExtra = text => renderSevenChoicesGroup({
    group, paperAsset: source.paperAsset, answers: [], openingHeadings: '',
    analysis: {
      questions: { [sevenQuestionId]: { find: { text: '找法' }, explain: '讲解' } },
      groups: { [sevenGroupId]: { extraOptions: { C: { target: 36, secondary: 39, text } } } },
    },
  })
  assert.match(renderExtra('说明。'), /说明。也可能误填第 39 空。/u)
  assert.match(renderExtra('也可能误填第39题。'), /也可能误填第39题。<\/p>/u)

  // 篇章结构 for seven choices (Owner 2026-12-02): the reading block, placed
  // before the translation, one row per unit named by where it sits on the
  // paper. Subheads are not paragraphs; a subhead that is a blank prints
  // restored, marked as the translation marks a filled answer. 作用 follows
  // the summary when the analysis gives one.
  const { sevenDiscourseRows } = await import('../server/exports/companion-analysis/sevenChoices.mjs')
  const headed = { passage: { paragraphs: [
    { paragraphId: 't', text: 'Unexpected Benefits of Volunteering' },
    { paragraphId: 'i', text: 'Are you looking for a way to bring your family together? Volunteering may be the answer for you.' },
    { paragraphId: 'h1', text: '●You’ll feel like you have more time.' },
    { paragraphId: 'b1', text: 'People often feel they are too busy to volunteer. __37__ Helping others can make you feel less pressed.' },
    { paragraphId: 'h2', text: '●  __39__  4' },
    { paragraphId: 'b2', text: 'Volunteering during teenage years has been linked to a lower chance of risky behaviour later.' },
    { paragraphId: 'b3', text: 'and it carries on into adult life, where the habit of giving stays with people for years.' },
    { paragraphId: 'b4', text: 'Families who volunteer together say they talk more at home and plan more things together.' },
  ] }, questionIds: ['q37', 'q39'], optionBank: [{ label: 'C', text: 'Volunteering has a lifelong effect on teenagers.' }] }
  const headedAsset = {
    content: { questions: { q37: { questionNo: 37 }, q39: { questionNo: 39 } } },
    answerKey: { answers: { q37: { answer: 'G' }, q39: { answer: 'C' } } },
  }
  const unit = (...paragraphIds) => ({ paragraphIds, summary: '讲一件事。' })
  const restored = '<b class="blank-no">[39]</b><span class="answer-fill" lang="en">Volunteering has a lifelong effect on teenagers.</span>'
  assert.deepEqual(sevenDiscourseRows({ units: [unit('t', 'i'), unit('h1', 'b1'), unit('h2', 'b2', 'b3'), unit('b4'), unit('h2')] }, headed, headedAsset)
    .map(row => row.placeHtml), ['开头', 'You’ll feel like you have more time.', `${restored} 第 1 段`, `${restored} 第 2 段`, restored],
  'subheads, blank subheads and a page-break half are not counted as paragraphs; a blank subhead prints restored')
  // BUB-655: the analysis gives the closing paragraph no heading, so it is not counted into the last section.
  const named = (...paragraphIds) => ({ ...unit(...paragraphIds), heading: '小节' })
  assert.deepEqual(sevenDiscourseRows({ units: [unit('t', 'i'), named('h1', 'b1'), named('h2', 'b2', 'b3'), unit('b4')] }, headed, headedAsset)
    .map(row => row.placeHtml), ['开头', 'You’ll feel like you have more time.', restored, '结尾'], 'the closing paragraph is no part of the last section')
  assert.equal(sevenDiscourseRows({ units: [unit('h2')] }, headed)[0].placeHtml, '小标题（第 39 空）',
    'a blank subhead whose answer is not on the paper is named by its blank')
  assert.equal(sevenDiscourseRows({ units: [unit('h1')] }, { passage: { paragraphs: [
    { paragraphId: 'h0', text: '●Tom & Jerry' }, { paragraphId: 'b0', text: headed.passage.paragraphs[3].text },
    { paragraphId: 'h1', text: '●<Plan> ahead' }, { paragraphId: 'b1', text: headed.passage.paragraphs[5].text },
  ] } })[0].placeHtml, '&lt;Plan&gt; ahead', 'subhead text is escaped')
  // BUB-640: a list item that holds a blank is not a subhead, and no place
  // prints the stored blank mark.
  const long = 'This paragraph goes on for long enough to be the body under the line that stands above it on the page.'
  const passageOf = (...items) => ({ passage: { paragraphs: items.map(([text, role], index) => ({
    paragraphId: `p${index}`, text, ...(role ? { role } : {}) })) }, questionIds: headed.questionIds, optionBank: headed.optionBank })
  const placesOf = group => sevenDiscourseRows({ units: group.passage.paragraphs.map(({ paragraphId }) => unit(paragraphId)) }, group, headedAsset)
    .map(row => row.placeHtml)
  const college = [['Eat healthy and get enough rest.'], [long], ['Use the safety department.'], [`${long} Officers will routinely:`],
    ['Escort you to your dorm.'], ['__39__ (especially in a city).'], [`Investigate crimes. ${long}`], ['Look for work.'], [long]]
  assert.deepEqual(placesOf(passageOf(['How to Be Successful in College'], [long], ...college)),
    ['标题', '开头', 'Eat healthy and get enough rest.', 'Eat healthy and get enough rest.', 'Use the safety department.',
      ...[1, 2, 3, 4].map(n => `Use the safety department. 第 ${n} 段`), 'Look for work.', 'Look for work.'],
    'the short lines a colon opens are its list, with or without a blank')
  assert.deepEqual(placesOf(passageOf([`${long} Here are some tips:`], ['Start small.'], [long], ['__39__'], [long])),
    ['开头', 'Start small.', 'Start small.', restored, restored], 'one short line after a colon is still the first subhead')
  assert.deepEqual(placesOf(passageOf([long], ['Start small', 'subtitle'], [long], ['Anna Clark'], [long], ['__39__'], [long])),
    ['开头', 'Start small', ...[1, 2, 3].map(n => `Start small 第 ${n} 段`), restored, restored],
    'marked subheads are the subheads; only a line that is nothing but a blank joins them')
  assert.deepEqual(placesOf(passageOf([long], ['Safety', 'subtitle'], [`${long} Officers will:`], ['Escort you home.'], ['__39__'], ['Investigate crimes.'], [long], ['Work', 'subtitle'], [long])),
    ['开头', 'Safety', ...[1, 2, 3, 4, 5].map(n => `Safety 第 ${n} 段`), 'Work', 'Work'], 'a blank among list items is an item, marked passage or not')
  assert.deepEqual(placesOf(passageOf([long], ['Be early.'], [`${long} Bring:`], ['A pen.'], ['A notebook.'], ['__39__'], [long], ['Sleep well.'], [long])),
    ['开头', 'Be early.', ...[1, 2, 3].map(n => `Be early. 第 ${n} 段`), restored, restored, 'Sleep well.', 'Sleep well.'], 'a blank right above a long paragraph is the next subhead')
  // Known limit: with no marks, a worded subhead right under a list reads as its last item.
  assert.equal(placesOf(passageOf([long], ['Be early.'], [`${long} Bring:`], ['A pen.'], ['A notebook.'], ['Stay calm.'], [long], ['Sleep well.'], [long]))[5], 'Be early. 第 4 段')
  assert.deepEqual(placesOf(passageOf([`${long.slice(0, -1)} and people`], ['use it to draft emails.'], [`${long.slice(0, -1)} with the`], ['tool, in its own format.'], [long])),
    ['第 1 段', '第 1 段', '第 2 段', '第 2 段', '第 3 段'], 'the rest of a sentence is not a subhead')
  assert.deepEqual(placesOf(passageOf([long], ['Step 1: __39__'], [long], ['Step 2: __38__'], [long])).slice(1),
    [`Step 1: ${restored}`, `Step 1: ${restored}`, 'Step 2: （第 38 空）', 'Step 2: （第 38 空）'], 'a blank inside a subhead prints restored')
  const { renderContextChain } = await import('../server/exports/companion-analysis/sevenChoices.mjs')
  const chainHtml = renderContextChain({ lock: ['Start'], contextEvidence: { paragraphId: 'p0' } }, 'An answer.',
    { passage: { paragraphs: [{ paragraphId: 'p0', text: '__39__ Start here __40__' }] } }, 40, no => no === 39 ? 'Restored.' : '')
  assert.match(chainHtml, /\[39\]<\/b><span class="answer-fill" lang="en">Restored\.<\/span> <b>Start<\/b> here/u)
  assert.doesNotMatch(chainHtml, /__\d+__/u)
  const { assertNoRawBlankMarks } = await import('../server/exports/companionAnalysisRenderer.mjs')
  assertNoRawBlankMarks('<head><style>.a__39__{}</style></head><body><!-- __39__ --><p data-id="__39__">[39] filled ____</p></body>')
  assert.throws(() => assertNoRawBlankMarks('<body><p>见 <b>__39__</b> (especially)</p></body>'),
    { code: 'COMPANION_ANALYSIS_RAW_BLANK', message: /见 __39__ \(especially\)/u })
  assertNoRawBlankMarks('<body><p>Name: ____ 3 ____</p><p>a ____</p><p>12 ____</p></body>')
  const plain = { passage: { paragraphs: [
    { paragraphId: 't', text: 'An Unsung Hero' },
    ...[1, 2, 3, 4].map(n => ({ paragraphId: `p${n}`, text: `Paragraph ${n} of the story goes on for a while. __${35 + n}__ Then it ends.` })),
  ] } }
  assert.deepEqual(sevenDiscourseRows({ units: [unit('t', 'p1'), unit('p2', 'p3', 'p4')] }, plain).map(row => row.placeHtml),
    ['第 1 段', '第 2—4 段'], 'the title is not a paragraph')
  assert.deepEqual(sevenDiscourseRows({ units: [unit('p1', 'p9')] }, plain), [],
    'units written against another split of the passage print no rows')
  const renderDiscourse = (groupAnalysis) => renderSevenChoicesGroup({
    group, paperAsset: source.paperAsset, answers: [], openingHeadings: '',
    analysis: { questions: {}, groups: { [sevenGroupId]: groupAnalysis } },
  })
  const firstParagraph = group.passage.paragraphs[0].paragraphId
  const withDiscourse = renderDiscourse({
    overview: '文章介绍志愿服务的好处。', fullTranslationZh: '译文。',
    discourseStructure: { summary: '文章介绍志愿服务的好处。先总说，再分点。', units: [
      { unitId: 'u1', heading: 'not printed', paragraphIds: [firstParagraph], summary: '引出话题。' },
      { unitId: 'u2', paragraphIds: [firstParagraph], summary: '列出第一个好处。', function: '承接引言，给出第一条理由' },
    ] },
  })
  const discourseBlock = withDiscourse.match(/<section class="reading-discourse">.*?<\/section>/su)?.[0] ?? ''
  assert.equal(discourseBlock, '<section class="reading-discourse"><div class="heading-lead"><h4>篇章结构</h4><p>先总说，再分点。</p></div>'
    + `<p><b>${sevenDiscourseRows({ units: [{ paragraphIds: [firstParagraph] }] }, group, source.paperAsset)[0].placeHtml}</b> 引出话题。</p>`
    + `<p><b>${sevenDiscourseRows({ units: [{ paragraphIds: [firstParagraph] }] }, group, source.paperAsset)[0].placeHtml}</b> 列出第一个好处；作用：承接引言，给出第一条理由</p></section>`,
  'the summary drops the sentence that repeats 篇章大意; the unit heading is not printed; 作用 prints as in reading')
  assert.ok(withDiscourse.indexOf('reading-discourse') < withDiscourse.indexOf('full-translation'), '篇章结构 comes before the translation')
  assert.doesNotMatch(renderDiscourse({ overview: '文章介绍志愿服务的好处。', fullTranslationZh: '译文。' }), /reading-discourse|篇章结构/u,
    'a group without discourse data prints no heading')
  assert.doesNotMatch(renderDiscourse({ overview: '只有大意。', discourseStructure: { summary: '只有大意。', units: [] } }), /篇章结构/u,
    'a summary that only repeats 篇章大意 prints nothing')
}
const listeningGroupId = 'listening-fixture'
const listeningQuestionId = 'question:listening:1'
const listeningIds = [1, 3, 4].map(number => `question:listening:${number}`)
const revisionAsset = structuredClone(source.paperAsset)
revisionAsset.content.groups[sevenGroupId].passage.paragraphs = [{
  paragraphId: 'seven-fixture', text: 'Earlier. __36__ Later.',
}]
revisionAsset.content.groups[listeningGroupId] = { groupId: listeningGroupId, groupType: 'listening',
  questionIds: listeningIds }
for (const id of listeningIds) {
  revisionAsset.content.questions[id] = { questionNo: Number(id.at(-1)) }
  revisionAsset.answerKey.answers[id] = { answer: 'C' }
}
const sevenAnalysis = structuredClone(source.analyses.sevenChoices)
sevenAnalysis.questions[sevenQuestionId].contextEvidence = {
  paragraphId: 'seven-fixture', beforeQuote: 'Later.', afterQuote: 'Later.',
}
sevenAnalysis.groups[sevenGroupId].fullTranslationZh = '甲乙'
sevenAnalysis.groups[sevenGroupId].teachingContent = {
  schemaVersion: 'objective-teaching-content-v1',
  translation: { textId: 'translation', paragraphs: [{ paragraphId: 'p', quote: '甲乙' }] },
  annotations: [
    ['answer-insertion', sevenQuestionId, 2, '甲乙'],
    ['evidence', nextSevenQuestionId, 1, '甲'],
  ].map(([kind, id, end, quote]) => ({
    kind, questionIds: [id], translationRanges: [{ textId: 'translation', paragraphId: 'p', start: 0, end, quote }],
  })),
}
const revisionHtml = buildCompanionAnalysisHtml({ projection: {
  paperAsset: revisionAsset,
  materialization: { listening: {
    answers: [{ canonicalNumber: 1, value: 'C', provenance: 'unofficial' }],
    transcript: [{ segmentId: 'm' }, { segmentId: 'missing' }, { segmentId: 'n' }],
  } },
  consumption: { visibleStructure: [
    { kind: 'part' }, { kind: 'section' },
    { kind: 'group', groupId: listeningGroupId, slotId: 'listening.short-dialogue' },
    { kind: 'section' }, { kind: 'group', groupId: sevenGroupId, slotId: 'seven-choices' },
  ] },
  analysisSidecars: {
    'seven-choices-analysis-v1.json': sevenAnalysis,
    'listening-analysis-v1.json': {
      materials: {
        n: { segmentId: 'n', questionIds: [listeningIds[2], listeningIds[1]], topic: {} },
        m: { segmentId: 'm', questionIds: [listeningQuestionId], topic: {} },
      },
      questions: { [listeningQuestionId]: {} },
    },
  },
} })
assert.doesNotMatch(revisionHtml, /<span>空前<\/span><p lang="en">Later\.<\/p>/)
assert.match(revisionHtml, /<span>空后<\/span><p lang="en">Later\.<\/p>/)
assert.match(revisionHtml, /<h3>听力<small>听力答案（非官方，据录音整理）<\/small><\/h3>/)
assert.match(revisionHtml, /<small>听力答案（非官方，据录音整理）<\/small>/)
assert.match(revisionHtml, /第 1 段材料（第 1 题）[\s\S]*第 3 段材料（第 3–4 题）/u)
const sevenTranslation = revisionHtml.match(/<section class="full-translation">.*?<\/section>/su)?.[0] ?? ''
assert.doesNotMatch(sevenTranslation, /class="clue-no"/u)
assert.match(sevenTranslation, /class="blank-no">\[36\]<\/b>/u)
const answerCells = markup => [...markup.matchAll(/data-question-id="([^"]+)"><b>([^<]+)<\/b> <span>([^<]+)<\/span>/gu)]
  .map(([, id, number, answer]) => [id, `${number} ${answer}`])
for (const document of [html, revisionHtml]) {
  const [frontmatter, body] = document.split('<div class="analysis-body">')
  const groups = [...body.matchAll(/<div class="group-key-answers[^"]*">(.*?)<\/div>/gu)]
  assert.deepEqual(groups.flatMap(([, cells]) => answerCells(cells)), answerCells(frontmatter))
}
assert.doesNotMatch(html, /[。．.!！?？]）：|[。．.!！?？]；作用：/)

const tempDir = mkdtempSync(path.join(tmpdir(), 'verify-companion-analysis-'))
try {
  const implementation = createExportImplementation({
    rootDir,
    exportDir: tempDir,
    getQuestionGroupDetail: () => null,
    buildPrintHtml: () => '',
    paperAssetsDir,
    timestampPrefix: () => 'verification',
  })
  const htmlResult = implementation.exportCompanionAnalysisHtml({ paperId: 'paper-2025-i' })
  assert.equal(htmlResult.fileName, '2025年新课标I卷-配套解析.html')
  assert.equal(htmlResult.body, html)
  // 2026-12-09 (体检 S5/B6): the Vivliostyle PDF export left with @vivliostyle/cli;
  // the companion-analysis route already answers 410.
  assert.equal('exportCompanionAnalysisPdf' in implementation, false)
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}

console.log('Companion analysis HTML export: PASS')

// One function, one component, one look: every class on the page and every
// class the stylesheet styles belongs to a component in components.mjs.
{
  const { analysisComponentByClass } = await import('../server/exports/companion-analysis/components.mjs')
  const { companionAnalysisStyles } = await import('../server/exports/companion-analysis/styles.mjs')
  for (const document of [html, revisionHtml]) {
    const body = document.slice(document.indexOf('<body'))
    for (const [, classes] of body.matchAll(/class="([^"]+)"/gu)) {
      for (const className of classes.split(/\s+/u)) {
        assert.ok(analysisComponentByClass.has(className), `class "${className}" belongs to no component`)
      }
    }
  }
  const css = companionAnalysisStyles({ houseMark: 'X', paginated: true }).replace(/\/\*[\s\S]*?\*\//gu, '')
  for (const [, className] of css.matchAll(/\.([a-z][a-z0-9-]*)/gu)) {
    if (className.startsWith('pagedjs')) continue
    assert.ok(analysisComponentByClass.has(className), `styles.mjs styles "${className}", which belongs to no component`)
  }
  // No horizontal rule in the body: the column rule is the only line, the
  // masthead's short bar the only rule outside it.
  assert.deepEqual([...css.matchAll(/^\s*([^{}]+?)\s*\{[^}]*border(?:-top|-bottom)?:\s*[^;]*solid/gmu)].map(([, selector]) => selector), ['.title-rule'])
}
console.log('Companion analysis components: PASS')

// No dot separators anywhere the renderer writes its own text: answers align in
// columns, lists use 、, labels use ：. (A 间隔号 inside a translated foreign
// name such as 马克·吐温 comes from the analysis text and is correct.)
for (const file of readdirSync(new URL('../server/exports/companion-analysis/', import.meta.url))) {
  const source = readFileSync(new URL(`../server/exports/companion-analysis/${file}`, import.meta.url), 'utf8')
  assert.ok(!source.includes('·'), `${file} writes a · separator`)
}

// No passage is reprinted. Grammar fill prints, under each question, the one
// sentence with every blank filled: this question's answer carries [n] and
// bold, its clue (moved over from the original passage) is tinted, and the
// other blanks are filled in plain. A paragraph whose texts do not line up
// prints no sentence rather than a wrong one.
{
  const { renderGrammarFillGroup } = await import('../server/exports/companion-analysis/grammarFill.mjs')
  const original = 'I grew up in a city. Yet now I live in the countryside, __56__ tea grows, and __57__ (center) heating fails. It is cold.'
  const completed = 'I grew up in a city. Yet now I live in the countryside, where tea grows, and central heating fails. It is cold.'
  const at = (text, quote) => { const start = Array.from(text.slice(0, text.indexOf(quote))).length; return { start, end: start + Array.from(quote).length, quote } }
  const teaching = (completedText, source = original) => ({
    schemaVersion: 'objective-teaching-content-v1',
    sourceTextId: 'src',
    completedSourceTexts: [{ textId: 'done', paragraphId: 'p1', text: completedText }],
    annotations: [
      { annotationId: 'e56', kind: 'answer-evidence', questionIds: ['q56'], sourceRanges: [{ textId: 'src', paragraphId: 'p1', ...at(source, 'the countryside') }] },
      { annotationId: 'i56', kind: 'answer-insertion', questionIds: ['q56'], sourceRanges: [{ textId: 'done', paragraphId: 'p1', ...at(completedText, 'where') }] },
      { annotationId: 'i57', kind: 'answer-insertion', questionIds: ['q57'], sourceRanges: [{ textId: 'done', paragraphId: 'p1', ...at(completedText, 'central') }] },
      { annotationId: 'e57', kind: 'answer-evidence', questionIds: ['q57'], sourceRanges: [{ textId: 'src', paragraphId: 'p1', ...at(source, 'heating fails') }] },
    ],
  })
  const group = { groupId: 'g', groupType: 'grammarFill', questionIds: ['q56', 'q57'], passage: { paragraphs: [{ paragraphId: 'p1', text: original }] } }
  const paper = {
    content: { questions: { q56: { questionNo: 56 }, q57: { questionNo: 57 } } },
    answerKey: { answers: { q56: { answer: 'where' }, q57: { answer: 'central' } } },
  }
  const render = (completedText, source = original) => renderGrammarFillGroup({
    group: { ...group, passage: { paragraphs: [{ paragraphId: 'p1', text: source }] } }, title: '语法填空', paperAsset: paper, answers: [], openingHeadings: '',
    analysis: { groups: { g: { teachingContent: teaching(completedText, source) } }, blanks: {
      q56: { reason: 'R56', facetKey: 'grammar-fill.no-hint.conjunction.relative-clause' },
      q57: { reason: 'R57', facetKey: 'grammar-fill.given.conversion.noun-to-adjective' },
    } },
  })
  const html = render(completed)
  assert.doesNotMatch(html, /source-relationships|原题|答案补全|__56__/u, 'no passage is reprinted')
  const lines = [...html.matchAll(/<p class="question-stem question-stem--en" lang="en">([\s\S]*?)<\/p>/gu)].map((match) => match[1])
  assert.equal(lines.length, 2, 'one sentence line per question')
  const plain = (line) => line.replace(/<[^>]+>/gu, '')
  for (const line of lines) assert.equal(plain(line), 'Yet now I live in the countryside, where tea grows, and central heating fails.', 'the line is the answer\'s sentence, completed')
  const [line56, line57] = lines
  // The line sits under its own question block, so it prints no [56] and no
  // superscript (Owner 2026-11-23): the answer is bold, the clue tinted.
  for (const line of lines) assert.doesNotMatch(line, /blank-no|clue-no|\[5[67]\]/u, 'no question numbers in the sentence line')
  assert.match(line56, /<span class="source-relationship answer-fill"[^>]*>where<\/span>/u)
  assert.match(line56, /data-annotation-kinds="answer-evidence"[^>]*>the countryside/u)
  assert.doesNotMatch(line56, /\[57\]|data-annotation-ids="(?:i57|e57)"/u, 'the other blank is filled in plain')
  assert.match(line57, /answer-fill"[^>]*>central /u)
  // Paged.js drops whitespace-only text nodes: the space between the answer
  // and the clue after it ("central heating") must live inside a mark.
  assert.doesNotMatch(line57, /<\/span>[\t\n\r ]+<(?:span class="source-relationship|b class="blank-no)/u)
  assert.match(line57, /answer-fill"[^>]*>central <\/span><span class="source-relationship source-underline"/u)
  const line56At = html.indexOf('<p class="question-stem question-stem--en"')
  assert.ok(html.indexOf('R56') > line56At, 'the sentence comes before the explanation')
  // The line runs to the end of the sentence, not to an abbreviation inside it (BUB-655).
  const dated = (text) => text.replace('Yet now I live', 'Since Jan. 25 Mr. Li and I live')
  assert.match(plain(render(dated(completed), dated(original))),
    /Since Jan\. 25 Mr\. Li and I live in the countryside, where tea grows, and central heating fails\./u)
  // 考点 runs in after the heading, before the sentence line, spelled from
  // the facet fields; a facet the export does not know prints no line.
  const topic56 = '<p class="grammar-topic"><span class="inline-label">考点</span>定语从句</p>'
  assert.ok(html.includes(topic56) && html.indexOf(topic56) < line56At)
  assert.ok(html.includes('<span class="inline-label">考点</span>词形转换（名词变形容词）</p>'))
  const { grammarTopic } = await import('../server/exports/companion-analysis/grammarTopic.mjs')
  const finite = 'grammar-fill.given.verb.finite'
  assert.equal(grammarTopic({ facetKey: finite, tense: 'progressive', answer: 'was fixing' }), '谓语动词（过去进行时）')
  assert.equal(grammarTopic({ facetKey: finite, tense: 'present', voice: 'active', answer: 'are', similarityProfile: { route: 'present-progressive-current-action' } }), '谓语动词（现在进行时）', 'are ____ now questioning')
  assert.equal(grammarTopic({ facetKey: finite, tense: 'other', voice: 'passive' }), '谓语动词（情态动词后，被动）')
  assert.equal(grammarTopic({ facetKey: finite, tense: 'other', voice: 'active' }), '谓语动词', 'an unsettled detail is left out')
  assert.equal(grammarTopic({ facetKey: 'grammar-fill.given.verb.non-finite', role: 'attributive', form: 'done', similarityForm: 'done' }), '非谓语动词（作定语，done）')
  assert.equal(grammarTopic({ facetKey: 'grammar-fill.given.pronoun', similarityProfile: { route: 'reflexive-pronoun' } }), '代词（有提示词，反身代词）')
  assert.equal(grammarTopic({ facetKey: 'grammar-fill.no-hint.article', answer: 'an' }), '冠词（不定冠词）')
  assert.equal(grammarTopic({ facetKey: 'grammar-fill.no-hint.preposition', answer: 'for' }), '介词')
  assert.equal(grammarTopic({ facetKey: 'grammar-fill.no-hint.preposition', answer: 'ago' }), '副词', 'ago is an adverb')
  assert.equal(grammarTopic({ facetKey: 'grammar-fill.something-new' }), '')
  const nonFinite = { facetKey: 'grammar-fill.given.verb.non-finite', role: 'subject', form: 'to-be-done' }
  assert.equal(grammarTopic(nonFinite, 'It is also common for them '), '非谓语动词（作真正主语，to be done）')
  assert.equal(grammarTopic(nonFinite, 'These days, it is not unusual for children '), '非谓语动词（作真正主语，to be done）')
  assert.equal(grammarTopic({ ...nonFinite, form: 'to-do' }, 'It can be easy '), '非谓语动词（作真正主语，to do）')
  assert.equal(grammarTopic(nonFinite, ''), '非谓语动词（作主语，to be done）')
  assert.equal(grammarTopic({ ...nonFinite, role: 'object' }, 'It is clear that we hope '), '非谓语动词（作宾语，to be done）')
  assert.equal(grammarTopic({ facetKey: 'grammar-fill.given.conversion.noun-to-noun' }), '词形转换（名词加后缀）')
  // attractive → unattractive printed as a suffix (BUB-655).
  const adjective = { facetKey: 'grammar-fill.given.conversion.adjective-to-adjective' }
  assert.equal(grammarTopic({ ...adjective, similarityProfile: { route: 'negative-prefix' } }), '词形转换（形容词加否定前缀）')
  assert.equal(grammarTopic({ ...adjective, similarityProfile: { route: 'suffix-derivation' } }), '词形转换（形容词加后缀）')
  // "see them conduct a check": the verb as given is do; put and cut stay done (BUB-655).
  const complement = { facetKey: 'grammar-fill.given.verb.non-finite', role: 'object-complement', form: 'done', similarityForm: 'done' }
  assert.equal(grammarTopic({ ...complement, role: 'object', hint: 'stable', answer: 'stabilize' }), '非谓语动词（作宾语，do）')
  assert.equal(grammarTopic({ ...complement, hint: 'conduct', answer: 'conduct' }), '非谓语动词（作宾补，do）')
  assert.equal(grammarTopic({ ...complement, hint: 'cut', answer: 'cut' }), '非谓语动词（作宾补，done）')
  assert.equal(grammarTopic({ ...complement, hint: 'leave', answer: 'left' }), '非谓语动词（作宾补，done）')
  // An application essay's title is centred; a salutation, a speech's opening line and a story are not.
  const { renderWritingModels } = await import('../server/exports/companion-analysis/writing.mjs')
  const essayOf = (first, isContinuation = false) =>
    renderWritingModels(null, '', `${first}\nThe first paragraph is here.\nThe second one closes it.`, isContinuation)
  for (const title of ['My Ideal AI Learning Partner', 'Which Quality Matters Most?', 'A “Small But Beautiful” Study Tour']) {
    assert.match(essayOf(title), new RegExp(`<p class="model-paragraph model-title">${title.replace('?', '\\?')}</p>`, 'u'), title)
  }
  const versioned = essayOf('Version 1\nGrowth')
  assert.match(versioned, /<p class="model-paragraph">Version 1<\/p>/u)
  assert.match(versioned, /<p class="model-paragraph model-title">Growth<\/p>/u)
  assert.match(essayOf('参考范文一（92 词）\nGrowth'), /<p class="model-paragraph">参考范文一（92 词）<\/p>\s*<\/div>\s*<p class="model-paragraph model-title">Growth<\/p>/u)
  for (const line of ['Respected teachers and classmates', 'Monday, December 5', '【示例一】\nDear Mark,', '一、评分原则\n（一）三方面考虑', 'Good morning, everyone', 'Version 1\nDear Peter,', 'Dear Peter,', 'Dear Sir or Madam', 'Hello, everyone!', 'I love “my school.”']) assert.doesNotMatch(essayOf(line), /model-title/u, line)
  assert.doesNotMatch(essayOf('My Ideal Partner', true), /model-title/u)
  const unaligned = render('I grew up in a city. Yet now I live in the countryside, where tea grows, and central heating often fails. It is cold.')
  assert.doesNotMatch(unaligned, /question-stem--en/u, 'texts that do not line up print no sentence')
  assert.match(unaligned, /R56/u)
  // Reading quotes its clues once, in each question's 原文依据, and prints no
  // passage of its own, even when the passage carries clue marks.
  const { renderReadingGroup } = await import('../server/exports/companion-analysis/reading.mjs')
  const readingHtml = renderReadingGroup({
    group: { groupId: 'g', groupType: 'reading', title: '阅读 A', questionIds: [], passage: group.passage },
    paperAsset: paper, analysis: { groups: { g: { teachingContent: teaching(completed) } } }, answers: [], openingHeadings: '',
  })
  assert.match(readingHtml, /analysis-group--reading/u)
  assert.doesNotMatch(readingHtml, /source-relationships|原文证据段落/u)
}
console.log('Companion analysis grammar-fill sentence lines, no reprinted passage and separators: PASS')

{
  // 定位: stem words found in the clue paragraph, and the paragraph counted the
  // way the exam paper counts it.
  const { stemLocators, passagePlace, renderReadingGroup } = await import('../server/exports/companion-analysis/reading.mjs')
  const { buildNck1CompatibilityPaperAsset } = await import('../server/import-review/revisionProjection.mjs')
  const { revisionAnalysisSource } = await import('../server/exports/companion-analysis/source.mjs')
  const groupId = 'group:location-fixture:reading.a'
  const blocks = [
    ['title', 'title', 'A Long Title That Uses Many More Than Twelve Words to Ask a Question?'],
    ['lead', 'body', 'This is the first paragraph.'],
    ['quote', 'body', '“This is the second paragraph.”'],
    ['signature', 'body', 'Alex R.'],
    ['heading', 'subtitle', 'What can you do?'],
    ['bullet', 'body', '- Talk to your adviser'],
    ['numbered', 'body', '1. Ask for options'],
    ['dot', 'body', '· Review the handbook'],
    ['round', 'body', '• Check the timetable'],
    ['heading2', 'subtitle', 'When can you apply?'],
    ['answer', 'body', 'The deadline is in July.'],
  ].map(([blockId, role, text]) => ({ kind: 'paragraph', blockId, role, content: [{ kind: 'text', text }] }))
  const materialization = {
    paperId: 'location-fixture', answers: [], listening: { state: 'absent' },
    groups: [{ groupId, family: 'reading', slotId: 'reading.a', questions: [], optionBank: [], blocks }],
  }
  const paperAsset = buildNck1CompatibilityPaperAsset({
    config: { provenance: { paperName: 'Location fixture' } },
    materialization,
    sourceAssetVersion: 1,
  })
  const original = JSON.stringify(paperAsset)
  const projected = revisionAnalysisSource({ paperAsset, materialization, analysisSidecars: {} }).paperAsset.content.groups[groupId]
  assert.deepEqual(projected.passage.paragraphs.map(({ paragraphId, role, text }) => [paragraphId, role, text]),
    blocks.map(block => [block.blockId, block.role === 'body' ? undefined : block.role, block.content[0].text]))
  assert.equal(JSON.stringify(paperAsset), original, 'analysis roles must not change the sealed compatibility asset')
  assert.deepEqual(projected.passage.paragraphs.map(({ paragraphId }) => passagePlace(projected, paragraphId)), [
    '标题', '开头第 1 段', '开头第 2 段', '开头第 2 段', '小标题',
    'What can you do? 第 1 段', 'What can you do? 第 2 段', 'What can you do? 第 3 段', 'What can you do? 第 4 段',
    '小标题', 'When can you apply?',
  ])
  assert.deepEqual(stemLocators('Where can you find an original copy of the Magna Carta?',
    'It’s also home to an ancient library. One of the four original copies of the Magna Carta is displayed there.'),
  ['Magna Carta', 'original copy'])
  assert.deepEqual(stemLocators('Why does Dr. Doswell mention the tornadoes?', 'Dr. Doswell saw tornadoes in 1999.'), ['Dr. Doswell', 'tornadoes'])
  assert.deepEqual(stemLocators('Which is the best title for the text?', 'A title.'), [])
  const plain = { passage: { paragraphs: [
    { paragraphId: 'p1', text: 'First paragraph ends here.' },
    { paragraphId: 'p2', text: 'Second paragraph is cut at a page break and goes on' },
    { paragraphId: 'p3', text: 'in lower case after the break.' },
    { paragraphId: 'p4', text: 'Third paragraph.' },
  ] } }
  assert.equal(passagePlace(plain, 'p3'), '第 2 段', 'a page-break half counts as the paragraph it continues')
  assert.equal(passagePlace(plain, 'p4'), '第 3 段')
  const titled = { passage: { paragraphs: [{ paragraphId: 't', text: 'A Title Without a Full Stop' }, ...plain.passage.paragraphs] } }
  assert.equal(passagePlace(titled, 't'), '标题')
  assert.equal(passagePlace(titled, 'p4'), '第 3 段', 'the title is not a paragraph')
  const sectioned = { passage: { paragraphs: [
    { paragraphId: 't', text: 'Market Towns to Visit' },
    { paragraphId: 'i', text: 'An opening paragraph.' },
    { paragraphId: 'h1', text: 'Hereford, Herefordshire' },
    { paragraphId: 'b1', text: 'Hereford has a cathedral.' },
    { paragraphId: 'h2', text: 'Ludlow, Shropshire' },
    { paragraphId: 'b2', text: 'Ludlow has food.' },
  ] } }
  assert.equal(passagePlace(sectioned, 'b1'), 'Hereford, Herefordshire')
  assert.equal(passagePlace(sectioned, 'h2'), '小标题')
  assert.equal(passagePlace(sectioned, 'i'), '开头')
  const listed = { passage: { paragraphs: [
    { paragraphId: 't', text: 'Explorers Camp' },
    { paragraphId: 'a', text: '• Full day camp for kids aged 5 -- 13.' },
    { paragraphId: 'w1', text: 'Week 1 | July 8 -- 12' },
    { paragraphId: 'w2', text: 'Week 2 | July 15 -- 19' },
    { paragraphId: 'r', text: '• The last day to cancel is June 15.' },
  ] } }
  assert.equal(passagePlace(listed, 'r'), '第 4 段', 'short lines of one shape in a row are a list, not section heads')
  assert.equal(passagePlace(listed, 'w2'), '第 3 段')
  const fields = { passage: { paragraphs: [
    { paragraphId: 't', text: 'Weekend Walks' },
    { paragraphId: 'h1', text: 'Walk 1: The Natural World' },
    { paragraphId: 'a1', text: 'This walk takes you along the river.' },
    { paragraphId: 'd1', text: 'Walk Duration: 6 hours' },
    { paragraphId: 'h2', text: 'Walk 2: Hills' },
    { paragraphId: 'a2', text: 'This walk climbs the hill.' },
    { paragraphId: 'd2', text: 'Walk Duration: 5 hours' },
  ] } }
  assert.equal(passagePlace(fields, 'd2'), 'Walk 2: Hills 第 2 段', 'a Label: value line whose label repeats is an info line, not a head')
  const datedPosts = { passage: { paragraphs: [
    { paragraphId: 'h1', role: 'subtitle', text: 'Beach Cleanup – Channel Islands' },
    { paragraphId: 'd1', text: 'On-Site Position; 1/20/2025' },
    { paragraphId: 'b1', text: 'This position is seeking passionate individuals.' },
    { paragraphId: 'h2', role: 'subtitle', text: 'OBJECTIVES:' },
    { paragraphId: 'd2', text: 'INSTRUCTOR: Dr. Elise Morrison' },
    { paragraphId: 'b2', text: 'The course improves your speaking.' },
  ] } }
  assert.deepEqual(['d1', 'b1', 'd2', 'b2'].map(id => passagePlace(datedPosts, id)),
    ['Beach Cleanup – Channel Islands 第 1 段', 'Beach Cleanup – Channel Islands 第 2 段', 'OBJECTIVES: 第 1 段', 'OBJECTIVES: 第 2 段'],
    'where the import marks the section heads, a date or name line is not one (BUB-288, BUB-640)')
  const { readingProseText } = await import('../shared/analysis/readingProse.mjs')
  const cell = (row, column) => `block:p:reading-a:figure-1:cell-${row}-${column}`
  const priced = (...heads) => ({ passage: { paragraphs: [
    { paragraphId: 'b0', text: 'Welcome to our bike shop in the city.' }, ...heads,
    { paragraphId: cell(1, 1), text: 'Hand Brake' }, { paragraphId: cell(1, 2), text: '1 hour' }, { paragraphId: cell(2, 1), text: 'Any day. Any time.' },
    { paragraphId: 'b1', text: 'Prices include a helmet for every rider.' },
  ] } })
  const pricedPlaces = group => [cell(1, 1), cell(1, 2), cell(2, 1), 'b1'].map(id => passagePlace(group, id))
  assert.deepEqual(pricedPlaces(priced({ paragraphId: 'h', role: 'subtitle', text: 'Prices' })), ['Prices', 'Prices', 'Prices', 'Prices'],
    'a table cell is named by its section and is not counted as a paragraph')
  assert.deepEqual(pricedPlaces(priced()), ['表格', '表格', '表格', '第 2 段'])
  assert.equal(passagePlace({ passage: { paragraphs: [{ paragraphId: 'a', text: 'A long first paragraph.' },
    { paragraphId: 'cell:p:reading-a:1:2:3', text: 'Hand Brake' }] } }, 'cell:p:reading-a:1:2:3'), '表格', 'a Word table cell is a cell too')
  assert.equal(readingProseText(`见[[${cell(2, 1)}|Any time.]]`, priced()), '见表格', 'a cell has no sentence number')
  const packing = { passage: { paragraphs: ['A Trip', 'We leave at dawn from the school gate. Please bring:', 'Warm clothes', 'A strong torch', 'Plenty of water',
    'The bus is back by six in the evening.'].map((text, index) => ({ paragraphId: `k${index}`, text })) } }
  assert.deepEqual([2, 3, 4, 5].map(index => passagePlace(packing, `k${index}`)), ['第 2 段', '第 3 段', '第 4 段', '第 5 段'], 'the short lines a colon opens are its list')
  const glued = { passage: { paragraphs: [
    { paragraphId: 't', text: 'Theatres' },
    { paragraphId: 'h1', text: 'St David’s Hall' },
    { paragraphId: 'b1', text: 'St David’s Hall is the National Concert Hall of Wales.' },
    { paragraphId: 'g1', text: 'The Hayes, Cardiff CF10 1AHwww. stdavidshallcardiff. co. ukThe Glee Club' },
    { paragraphId: 'b2', text: 'Every weekend this is a comedy club.' },
    { paragraphId: 'c', text: '©2026 The Glee Club' },
    { paragraphId: 'b3', text: 'Tickets sell fast at weekends, so book early.' },
    { paragraphId: 'e', text: 'Mermaid Quay, Cardiff CF10 5BZ' },
  ] } }
  assert.equal(passagePlace(glued, 'b2'), 'The Glee Club 第 1 段', 'a line with the next head glued on names that head by the glued part')
  assert.equal(passagePlace(glued, 'g1'), 'St David’s Hall 第 2 段', 'the address before the glued head stays in the section above')
  assert.equal(passagePlace(glued, 'b3'), 'The Glee Club 第 3 段', 'a source credit is not a head')
  assert.equal(passagePlace(glued, 'e'), 'The Glee Club 第 4 段', 'a short last line heads nothing')
  assert.equal(passagePlace(fields, 'h1'), '小标题')
  const { passageHtml } = await import('../server/exports/companion-analysis/text.mjs')
  assert.equal(passageHtml('Raeburn\u2028Thursday 30 Oct. <b>'), 'Raeburn<br>Thursday 30 Oct. &lt;b&gt;', 'a line separator in passage words prints as a line break')

  const optionsGroup = { groupId: 'g', groupType: 'reading', title: 'reading.a', questionIds: ['q1'], passage: plain.passage }
  const optionsHtml = renderReadingGroup({ group: optionsGroup, answers: [], openingHeadings: '',
    paperAsset: { content: { questions: { q1: { questionId: 'q1', questionNo: 21, groupId: 'g', stem: 'Which is true?', options: [] } } }, answerKey: { answers: { q1: { answer: 'B' } } } },
    analysis: { groups: {}, questions: { q1: { locateBy: 'options', stemTranslationZh: '哪项正确？', similarityProfile: { family: 'detail' }, locationParaphrases: [],
      optionAnalysis: [{ label: 'B', status: 'correct', evidence: [{ paragraphId: 'p4', quote: 'Third paragraph.' }, { paragraphId: 'p1', quote: 'First paragraph ends here.' }] }] } } } })
  if (optionsHtml.includes('question-number')) {
    assert.match(optionsHtml, /按选项回原文<span class="locate-where">正确项出自第 1 段、第 3 段<\/span>/u, 'the options line names where the correct option comes from')
  }

  const skeleton = (locateBy, family, locateFindZh) => renderReadingGroup({ group: optionsGroup, answers: [], openingHeadings: '',
    paperAsset: { content: { questions: { q1: { questionId: 'q1', questionNo: 21, groupId: 'g', stem: 'Which is true?', options: [] } } }, answerKey: { answers: { q1: { answer: 'B' } } } },
    analysis: { groups: {}, questions: { q1: { locateBy, locateFindZh, stemTranslationZh: '哪项正确？', similarityProfile: { family }, locationParaphrases: [],
      optionAnalysis: [{ label: 'B', status: 'correct', evidence: [{ paragraphId: 'p4', quote: 'Third paragraph.' }] }] } } } })
  const checked = skeleton('options', 'detail', '各带地名回原文，[[p4]]写着 free')
  if (checked.includes('question-number')) {
    assert.match(checked, /定位<\/span>核对选项<span class="locate-find">各带地名回原文，第 3 段写着 free<\/span><\/p>/u,
      'with a short line the 定位 line is the skeleton and that line, the paragraph printed the page’s way')
    assert.match(skeleton('passage', 'main-idea', '盯住反复出现的 trust'), /定位<\/span>看全文<span class="locate-find">盯住反复出现的 trust<\/span>/u)
    const same = renderReadingGroup({ group: optionsGroup, answers: [], openingHeadings: '',
      paperAsset: { content: { questions: { q1: { questionId: 'q1', questionNo: 21, groupId: 'g', stem: 'What happens here?', options: [] } } }, answerKey: { answers: { q1: { answer: 'B' } } } },
      analysis: { groups: {}, questions: { q1: { locateBy: 'stem', locateFindZh: '', stemTranslationZh: '这里发生了什么？', similarityProfile: { family: 'detail' },
        locationParaphrases: [{ sourceText: 'here', sourceRole: 'stem', targetText: 'First paragraph ends here.', targetParagraphId: 'p1', relationType: 'locationCue', answerText: 'First paragraph ends' }],
        optionAnalysis: [{ label: 'B', status: 'correct', evidence: [{ paragraphId: 'p1', quote: 'First paragraph ends here.' }] }] } } } })
    assert.match(same, /定位<\/span><b lang="en">here<\/b> →<span class="locate-note">第 1 段<\/span><\/p>/u,
      'when the passage repeats the stem word the skeleton prints it once and the arrow leads to the paragraph; an empty line under it prints nothing, not 原词')
  }

  const group = { groupId: 'g', groupType: 'reading', title: 'reading.a', questionIds: ['q1'], passage: plain.passage }
  const paper = { content: { questions: { q1: { questionId: 'q1', questionNo: 21, groupId: 'g', stem: 'What does the third paragraph say?', options: [] } } },
    answerKey: { answers: { q1: { answer: 'B' } } } }
  const html = renderReadingGroup({ group, paperAsset: paper, answers: [], openingHeadings: '', analysis: { groups: {}, questions: { q1: {
    stemTranslationZh: '第三段说了什么？', similarityProfile: { family: 'detail' },
    optionAnalysis: [{ label: 'B', status: 'correct', evidence: [{ paragraphId: 'p4', quote: 'Third paragraph.' }] }],
    locationParaphrases: [{ sourceText: 'The third one.', sourceRole: 'correctOption', targetText: 'Third paragraph.', relationType: 'paraphrase', note: 'NOTE_SENTINEL' }],
  } } } })
  if (html.includes('question-number')) {
    assert.match(html, /<p class="evidence-locate"><span class="inline-label">定位<\/span><b lang="en">third<\/b> → 第 3 段<\/p>/u)
    assert.match(html, /<p class="evidence-paraphrase"><span class="inline-label">正确选项<\/span><b>B 项<\/b> <span lang="en">The third one\.<\/span><\/p>/u)
    assert.ok(html.indexOf('evidence-locate') < html.indexOf('evidence-quote')
      && html.indexOf('evidence-quote') < html.indexOf('evidence-paraphrase')
      && html.indexOf('evidence-paraphrase') < html.indexOf('NOTE_SENTINEL'), '定位 → 原文依据 → 正确选项 → 分析')
  } else assert.fail(`reading fixture did not render a question: ${html.slice(0, 200)}`)

  // 2026-11-23, learnt from the 答案详解 book on our own lines: the 定位 note
  // carries the 定位句's place in its paragraph, the correct option prints
  // its translation like a wrong one, and options ruled out by one sentence
  // share one line.
  const three = { groupId: 'g', groupType: 'reading', title: 'reading.a', questionIds: ['q1'], passage: { paragraphs: [
    { paragraphId: 'p1', text: 'Ann runs a farm. Her cows give milk. She sells cheese.' }] } }
  const learnt = renderReadingGroup({ group: three, answers: [], openingHeadings: '',
    paperAsset: { content: { questions: { q1: { questionId: 'q1', questionNo: 21, groupId: 'g', stem: 'What do the cows give?', options: [] } } }, answerKey: { answers: { q1: { answer: 'B' } } } },
    analysis: { groups: {}, questions: { q1: { locateBy: 'stem', locateFindZh: '', stemTranslationZh: '牛产什么？', similarityProfile: { family: 'detail' },
      locationParaphrases: [
        { sourceText: 'cows', sourceRole: 'stem', targetText: 'Her cows give milk.', targetParagraphId: 'p1', relationType: 'locationCue', answerText: 'milk' },
        { sourceText: 'Milk.', sourceRole: 'correctOption', targetText: 'milk', relationType: 'paraphrase', note: '讲解' }],
      optionAnalysis: [
        { label: 'A', status: 'wrong', optionTranslationZh: '肉。', trap: { explanation: '原文只说产奶和奶酪。' } },
        { label: 'B', status: 'correct', optionTranslationZh: '牛奶。', evidence: [{ paragraphId: 'p1', quote: 'Her cows give milk.' }] },
        { label: 'C', status: 'wrong', optionTranslationZh: '羊毛。', trap: { explanation: '原文只说产奶和奶酪。' } },
        { label: 'D', status: 'wrong', optionTranslationZh: '蛋。', trap: { explanation: '另一个理由。' } }] } } } })
  if (learnt.includes('question-number')) {
    assert.match(learnt, /<span class="locate-note">第 1 段第 2 句<\/span>/u, 'the 定位 note names the 定位句: 首句, 末句 or 第 M 句')
    assert.match(learnt, /正确选项<\/span><b>B 项<\/b>（牛奶）<span lang="en">Milk\.<\/span>/u, 'the correct option prints its translation once, as a wrong one does')
    assert.match(learnt, /<b>A、C 项<\/b>（肉；羊毛）错在：原文只说产奶和奶酪。/u, 'two options with one sentence share one line')
    assert.equal((learnt.match(/class="reading-distractor-item"/gu) || []).length, 2)
  } else assert.fail('the 定位 + 同义替换 fixture did not render a question')

  const initialQuote = 'They met Félix W. Ortiz on Friday.'
  const renderInitialLocate = (targetText, answerText, evidence, bridgeZh) => renderReadingGroup({
    group: { ...group, passage: { paragraphs: [{ paragraphId: 'p1', text: `${targetText} Everyone went home.` }] } },
    paperAsset: { ...paper, content: { questions: { q1: { ...paper.content.questions.q1, stem: 'What does the passage say about Félix?' } } } },
    answers: [], openingHeadings: '',
    analysis: { questions: { q1: {
      locateBy: 'stem',
      locationParaphrases: [{ sourceText: 'Félix', sourceRole: 'stem', targetText, targetParagraphId: 'p1',
        relationType: 'locationCue', answerText, bridgeZh }],
      optionAnalysis: [{ label: 'B', status: 'correct', evidence: [{ paragraphId: 'p1', quote: evidence }] }],
    } } },
  })
  for (const targetText of [initialQuote, 'They met Félix W. Smith B. Ortiz on Friday.', 'They met Félix\u00a0W. Ortiz on Friday.']) {
    const quoteHtml = renderInitialLocate(targetText, 'met Félix', targetText)
    const [, quote] = quoteHtml.match(/<div class="evidence-quote"><span class="micro-heading">原文依据<\/span><p lang="en">(.*?)<\/p>/u) ?? []
    assert.ok(quote, 'the locate excerpt is rendered')
    assert.equal(quote.replace(/<[^>]+>/gu, ''), `“${targetText}”`)
    assert.match(quote, /<span class="source-underline"><b class="locate-cue">Félix<\/b><\/span>/u)
    if (targetText === initialQuote) console.log(`Companion analysis evidence excerpt: ${quote}`)
  }
  // 引语在句中就收了：首引号留着，加粗和下划线仍落在原来的词上。
  const spoken = '“They met Félix W. Ortiz,” she said.'
  for (const [answer, evidence, expected] of [
    ['met Félix', spoken, '“‘They met Félix W. Ortiz,’ she said.”'],
    ['went home', 'Everyone went home.', '“‘They met Félix W. Ortiz,’ she said. Everyone went home.”'],
  ]) {
    const [, quote] = renderInitialLocate(spoken, answer, evidence, evidence === spoken ? undefined : '他们随后回了家。')
      .match(/<div class="evidence-quote"><span class="micro-heading">原文依据<\/span><p lang="en">(.*?)<\/p>/u) ?? []
    assert.equal(quote?.replace(/<[^>]+>/gu, ''), expected)
    assert.equal([...quote.matchAll(/<span class="source-underline">(.*?)<\/span>/gu)].map(([, html]) => html.replace(/<[^>]+>/gu, '')).join(''), answer)
    assert.match(quote, /<b class="locate-cue">Félix<\/b>/u)
  }
  const nextSentence = renderInitialLocate(initialQuote, 'went home', 'Everyone went home.', '他们随后回了家。')
  assert.match(nextSentence, /<span class="locate-where">答案不在定位句，在下一句<\/span>/u)

  // BUB-640: a table cell has no sentence place and is no paragraph of its neighbours.
  const cellLocate = (answerId) => renderReadingGroup({
    group: { ...group, passage: { paragraphs: [
      { paragraphId: 'h', role: 'subtitle', text: 'Prices' },
      { paragraphId: 'cell:p:reading-a:1:1:1', text: 'Any day. They met Félix on Friday.' },
      { paragraphId: 'cell:p:reading-a:1:2:1', text: 'It costs ten pounds.' },
      { paragraphId: 'p1', text: 'It costs ten pounds.' }] } },
    paperAsset: { ...paper, content: { questions: { q1: { ...paper.content.questions.q1, stem: 'What does the passage say about Félix?' } } } },
    answers: [], openingHeadings: '',
    analysis: { questions: { q1: { locateBy: 'stem',
      locationParaphrases: [{ sourceText: 'Félix', sourceRole: 'stem', targetText: 'They met Félix on Friday.', targetParagraphId: 'cell:p:reading-a:1:1:1',
        relationType: 'locationCue', answerText: 'ten pounds', bridgeZh: '票价是十镑。' }],
      optionAnalysis: [{ label: 'B', status: 'correct', evidence: [{ paragraphId: answerId, quote: 'It costs ten pounds.' }] }],
    } } },
  })
  assert.match(cellLocate('cell:p:reading-a:1:2:1'), /<span class="locate-note">Prices<\/span>/u)
  assert.match(cellLocate('cell:p:reading-a:1:2:1'), /答案不在定位句，在表格另一格</u)
  assert.match(cellLocate('p1'), /答案不在定位句，在表格后文</u)

  // BUB-534: a 定位句 inside quoted speech and the answer elsewhere in the same quote.
  const quotedSpeech = '“We met Félix at noon. He brought the maps,” said Ana.'
  const renderQuoted = (targetText, answerText) => renderReadingGroup({
    group: { ...group, passage: { paragraphs: [{ paragraphId: 'p1', text: `It rained. ${quotedSpeech} Everyone went home.` }] } },
    paperAsset: { ...paper, content: { questions: { q1: { ...paper.content.questions.q1, stem: 'What does the passage say about Félix?' } } } },
    answers: [], openingHeadings: '',
    analysis: { questions: { q1: {
      locateBy: 'stem',
      locationParaphrases: [{ sourceText: 'Félix', sourceRole: 'stem', targetText, targetParagraphId: 'p1',
        relationType: 'locationCue', answerText, bridgeZh: '同一段话里接着说他带了地图' }],
      optionAnalysis: [{ label: 'B', status: 'correct', evidence: [{ paragraphId: 'p1', quote: quotedSpeech }] }],
    } } },
  })
  assert.match(renderQuoted('We met Félix at noon.', 'brought the maps'),
    /<span class="locate-where">答案不在定位句，在同一段引语的后文<\/span>/u)

  // 2026-11-24 (Owner): the correct option prints as the paper prints it under
  // 「正确选项」; a 定位词 and the passage's other words for it each carry a
  // gloss; words the stem already has (cut short) print once; the prose
  // names paragraphs and sentences by mark and the page counts them; 看第 N
  // 段 and a 找法 that opens on the same paragraph say it once.
  const round2 = (entry, stem = 'When did the cows start?') => renderReadingGroup({ group: three, answers: [], openingHeadings: '',
    paperAsset: { content: { questions: { q1: { questionId: 'q1', questionNo: 21, groupId: 'g', stem,
      options: [{ label: 'A', text: 'Meat.' }, { label: 'B', text: 'Fresh milk.' }] } } }, answerKey: { answers: { q1: { answer: 'B' } } } },
    analysis: { groups: {}, questions: { q1: { stemTranslationZh: '牛什么时候开始？', similarityProfile: { family: 'detail' }, ...entry,
      optionAnalysis: [
        { label: 'A', status: 'wrong', optionTranslationZh: '肉。', trap: { explanation: '[[p1|sells cheese]]卖的是奶酪，不是肉。' } },
        { label: 'B', status: 'correct', optionTranslationZh: '鲜奶。', evidence: [{ paragraphId: 'p1', quote: 'Her cows give milk.' }] }] } } } })
  const glossed = round2({ locateBy: 'stem', locateFindZh: '', locationParaphrases: [
    { sourceText: 'cows start', sourceZh: '奶牛开始', sourceRole: 'stem', targetText: 'Her cows give milk.', targetParagraphId: 'p1',
      relationType: 'locationCue', targetCue: 'give milk', targetCueZh: '产奶', answerText: 'milk' },
    { sourceText: 'Milk.', sourceRole: 'correctOption', targetText: 'milk', relationType: 'paraphrase', note: '[[p1|give milk]]说牛产奶，[[p1]]末尾才说奶酪。' }] })
  if (glossed.includes('question-number')) {
    assert.match(glossed, /<b lang="en">cows start<\/b><span class="locate-gloss">（奶牛开始）<\/span> → <b lang="en">give milk<\/b><span class="locate-gloss">（产奶）<\/span><span class="locate-note">第 1 段第 2 句<\/span>/u,
      'both sides of a 定位 that changes words carry their gloss')
    assert.match(glossed, /正确选项<\/span><b>B 项<\/b>（鲜奶）<span lang="en">Fresh milk\.<\/span>/u, 'the correct option prints as the paper prints it')
    assert.match(glossed, /<p class="analysis-prose">第 1 段第 2 句说牛产奶，第 1 段末尾才说奶酪。<\/p>/u, 'marks in the 讲解 print as the page counts them')
    assert.match(glossed, /错在：第 1 段末句卖的是奶酪，不是肉。/u, 'marks in a 错项 reason print the same way')
  } else assert.fail('the round-2 fixture did not render a question')
  const cutShort = round2({ locateBy: 'stem', locateFindZh: '', locationParaphrases: [
    { sourceText: 'Ann’s cows', sourceRole: 'stem', targetText: 'Her cows give milk.', targetParagraphId: 'p1', relationType: 'locationCue', targetCue: 'cows', answerText: 'milk' }] },
  'What do Ann’s cows give?')
  if (cutShort.includes('question-number')) {
    assert.match(cutShort, /定位<\/span><b lang="en">Ann’s cows<\/b> →<span class="locate-note">第 1 段第 2 句<\/span>/u, 'passage words the stem already has print once')
  } else assert.fail('the cut-short fixture did not render a question')
  const mainIdea = renderReadingGroup({ group: three, answers: [], openingHeadings: '',
    paperAsset: { content: { questions: { q1: { questionId: 'q1', questionNo: 21, groupId: 'g', stem: 'What is the paragraph about?', options: [] } } }, answerKey: { answers: { q1: { answer: 'B' } } } },
    analysis: { groups: {}, questions: { q1: { locateBy: 'passage', locateFindZh: '[[p1]]先说农场，再说奶和奶酪', stemTranslationZh: '这段讲什么？',
      similarityProfile: { family: 'main-idea', subtype: 'paragraph-main-idea' }, locationParaphrases: [],
      optionAnalysis: [{ label: 'B', status: 'correct', evidence: [{ paragraphId: 'p1', quote: 'Ann runs a farm.' }] }] } } } })
  if (mainIdea.includes('question-number')) {
    assert.match(mainIdea, /定位<\/span>看第 1 段<span class="locate-find">先说农场，再说奶和奶酪<\/span>/u, '看第 N 段 and a 找法 on the same paragraph name it once')
  }

  const { renderAnswerRuns, uniqueQuotes } = await import('../server/exports/companion-analysis/blocks.mjs')
  assert.deepEqual(uniqueQuotes(['offers discounts', 'Buy early.', 'The show offers discounts.', 'Buy early.']),
    ['The show offers discounts.', 'Buy early.'], 'a clause and its whole sentence print once')
  assert.deepEqual(uniqueQuotes(['The show offers discounts.', 'offers discounts']), ['The show offers discounts.'])
  assert.deepEqual(uniqueQuotes(['Adults: $15', 'Family of four, Adults: $150 in all']), ['Adults: $15', 'Family of four, Adults: $150 in all'])
  const runs = renderAnswerRuns(Array.from({ length: 12 }, (_, index) => ({ questionId: `q${index}`, number: index + 1, value: 'A' })))
  assert.equal((runs.match(/<div class="answer-run">/gu) || []).length, 3, 'answers come five to a block')
  const { companionAnalysisStyles } = await import('../server/exports/companion-analysis/styles.mjs')
  const numberRule = companionAnalysisStyles({ houseMark: '', paginated: true }).match(/\.question-number \{[^}]*\}/u)?.[0] || ''
  assert.match(numberRule, /text-align-last: center;/u, 'the body’s text-align-last: start would pin the figures to the block’s left edge')
}
console.log('Companion analysis 定位, paragraph count and answer table: PASS')

// 应用文 V4 and 读后续写 V3 print their lecture in the spec D6 order; groups
// in the older formats keep printing as before (the snapshot verifier pins
// their bytes).
{
  const { validateApplicationAnalysisV4 } = await import('../server/paper-import-ai/applicationWritingWorkflow.mjs')
  const { validateContinuationAnalysisV3 } = await import('../server/paper-import-ai/analyzeNarrativeContinuation.mjs')
  const { analysisComponentByClass } = await import('../server/exports/companion-analysis/components.mjs')
  const readFixture = (relativePath) => JSON.parse(readFileSync(path.join(rootDir, relativePath), 'utf8'))
  const appFixture = readFixture('docs/cuts/application-writing-v4/qa/fixtures/paper-gaokao-2026-i.json')
  const contFixture = readFixture('docs/cuts/continuation-writing-v3/qa/fixtures/round3-paper-2026-i.json')
  const appWriting = validateApplicationAnalysisV4({
    analysis: appFixture.output, writingTask: appFixture.writingTask, groupPassage: appFixture.groupPassage,
  }).writing
  const contWriting = validateContinuationAnalysisV3({ analysis: contFixture.output, writingTask: contFixture.writingTask }).writing
  // The 2026 Ⅰ fixture carries no writing analysis; give it the trial outputs.
  const lectureSource = loadCompanionAnalysisSource({ paperAssetsDir, paperId: 'paper-2026-i' })
  const appGroupId = 'group-2026-i-writing-application'
  const contGroupId = 'group-2026-i-writing-continuation'
  lectureSource.analyses.writing = {
    schemaVersion: 'writing-analysis-v1',
    paperId: 'paper-2026-i',
    groups: { [appGroupId]: { writing: appWriting }, [contGroupId]: { writing: contWriting } },
  }
  const lectureHtml = buildCompanionAnalysisHtml(lectureSource)
  const writingPart = (document, groupId) => {
    const sections = document.split('<section class="analysis-group analysis-group--writing">').slice(1)
    return sections[groupId === appGroupId ? 0 : 1]
  }
  const blocksOf = (part) => [...part.matchAll(/data-writing-lecture-block="(\w+)"/gu)].map(([, name]) => name)
  const appPart = writingPart(lectureHtml, appGroupId)
  const contPart = writingPart(lectureHtml, contGroupId)
  assert.deepEqual(blocksOf(appPart), ['taskCard', 'standardEssay', 'notes', 'expressions', 'advancedEssay', 'beyondStandard'])
  assert.deepEqual(blocksOf(contPart),
    ['reading', 'taskCard', 'standardEssay', 'notes', 'expressions', 'pitfalls', 'advancedEssay', 'beyondStandard'])
  // Neither the V2 card nor the V1/V2 continuation sections print for the new formats.
  assert.doesNotMatch(appPart, /review-card|参考范文（AI 撰写）/u)
  assert.doesNotMatch(contPart, /data-continuation-section="(?:storyUnderstanding|continuationContract|developmentPlan)"/u)
  // The group heading opens the first block, never stands alone.
  assert.match(appPart, /^\s*<section class="writing-block lecture-block lecture-front" data-writing-lecture-block="taskCard"><div class="heading-lead">[\s\S]*?<h3 class="group-title"/u)
  // Every note, expression, pitfall and both essays are on the page.
  const text = (part) => part.replace(/<[^>]+>/gu, '').replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&')
  for (const [writing, part] of [[appWriting.applicationAnalysis, appPart], [contWriting.continuationAnalysis, contPart]]) {
    const plain = text(part)
    for (const note of writing.standard.notes) {
      for (const item of note.items) assert.ok(plain.includes(item.explain), `note missing: ${item.explain}`)
    }
    for (const item of writing.standard.expressions) assert.ok(plain.includes(item.expression))
    for (const item of writing.advanced.beyondStandard) assert.ok(plain.includes(item.explain))
    for (const essay of [writing.standard.essay, writing.advanced.essay]) {
      for (const paragraph of essay.split(/\n\s*\n|\n/u).map((line) => line.trim()).filter(Boolean)) {
        assert.ok(plain.includes(paragraph), `essay paragraph missing: ${paragraph.slice(0, 40)}`)
      }
    }
  }
  for (const item of contWriting.continuationAnalysis.standard.pitfalls) assert.ok(text(contPart).includes(item.why))
  for (const item of contWriting.continuationAnalysis.reading.questions) assert.ok(text(contPart).includes(item.answer))
  assert.match(contPart, /原文这里可以借[\s\S]*?审题卡[\s\S]*?必须做到[\s\S]*?可以换/u)
  assert.doesNotMatch(lectureHtml, /<p[^>]*>\s*<\/p>/u)
  const body = lectureHtml.slice(lectureHtml.indexOf('<body'))
  for (const [, classes] of body.matchAll(/class="([^"]+)"/gu)) {
    for (const className of classes.split(/\s+/u)) {
      assert.ok(analysisComponentByClass.has(className), `class "${className}" belongs to no component`)
    }
  }
}
console.log('Companion analysis writing lecture (application V4, continuation V3): PASS')

{
  // 摘句外面会再套一层引号：只去掉整段正好的一对，或另一半不在摘句里的那一个。
  const { trimOuterQuotes } = await import('../server/exports/companion-analysis/text.mjs')
  const trimmed = (value) => { const { start, end } = trimOuterQuotes(value); return value.slice(start, end) }
  for (const [value, expected] of [
    ['“I like tea.”', 'I like tea.'],
    ['“I like tea,” he said.', '“I like tea,” he said.'],
    ['He said, “I like tea.”', 'He said, “I like tea.”'],
    ['“I like tea,” he said. “It’s warm.”', '“I like tea,” he said. “It’s warm.”'],
    ['“I like tea.', 'I like tea.'],
    ['I like tea.”', 'I like tea.'],
    ['It’s warm,” he said. “I like it.', 'It’s warm,” he said. “I like it.'],
    ['"I like tea," he said.', '"I like tea," he said.'],
    ['"I like tea."', 'I like tea.'],
    ['‘I like tea,’ he said.', '‘I like tea,’ he said.'],
    ['‘It’s the dogs’ tea.’', 'It’s the dogs’ tea.'],
    ['It was the dogs’', 'It was the dogs’'],
    ['“‘Tea,’ he said.”', '‘Tea,’ he said.'],
    ['', ''],
  ]) assert.equal(trimmed(value), expected)
}
console.log('Companion analysis quoted excerpts: PASS')
