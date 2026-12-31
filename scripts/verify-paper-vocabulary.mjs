#!/usr/bin/env node
// 本卷词汇（paper-vocabulary-v1）规则和答案隔离的检查：用合成数据，不读生产；词条小卡那段载一次仓库里的真词典。
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import {
  blankExample,
  buildPaperVocabulary,
  buildPaperVocabularySteps,
  isFunctionWord,
  legacyPaperOccurrences,
  markBlanks,
  paperVocabularyViewer,
  paperVocabularyTableSteps,
  readPaperVocabulary,
  readPaperVocabularyInTurns,
  reportOffSyllabus,
  sharedCurriculumIndex,
  sharedSenseFamiliarity,
  supplementIndexOccurrences, supplementIndexOccurrencesSteps,
} from '../server/paper-dictionary/paperVocabulary.mjs'
import { openOtterDictionary } from '../server/paper-dictionary/otter.mjs'
import { createPaperDictionaryRoutes } from '../server/paper-dictionary/routes.mjs'
import { readScopeExclusions } from '../server/paper-dictionary/otterPublications.mjs'
import { shareInsightsClient } from '../server/paper-dictionary/otterInsightsClient.mjs'
import { baseRelation, vocabMarksOf, vocabVerdictAt } from '../app/src/features/paper-browse/selection/vocabMarks.ts'
import { otherReadingGlosses, shownReadings, vocabularyListText } from '../app/src/features/paper-vocabulary/paperVocabularyModel.ts'
import { reportSections } from '../app/src/features/paper-vocabulary/vocabReportModel.ts'

let failed = 0
let passed = 0
function check(name, condition, details = '') {
  if (condition) passed += 1
  else {
    failed += 1
    console.error(`FAIL ${name}${details ? `: ${details}` : ''}`)
  }
}

// 词汇报告（BUB-634）：卷面标色、查词卡那一行、报告页的分栏。
{
  const text = 'The rotted lip ran, scholars rather blurry.'
  const source = { streams: [{ streamId: 's', text, leaves: [{ kind: 'paragraph', id: 'b1', start: 0, end: text.length }] }] }
  const spot = word => ({ block: 0, start: 0, end: 0, word, nth: 0 })
  const passage = (status, family = 'reading-a') => ({ groupId: `group:p:${family}`, family, status, blocks: [{ paragraphId: 'b1' }],
    tokens: [{ ...spot('rotted'), class: 'off', colour: 'red' }, { ...spot('lip'), class: 'senior', colour: 'yellow' },
      { ...spot('scholars'), class: 'derived', base: 'school' }, { ...spot('rather'), class: 'senior' }, { ...spot('blurry'), class: 'pending' }],
    senses: [{ ...spot('ran'), senseId: 'w:run#s14', by: 'dictionary', here: '刊登', taught: '奔跑' }, { ...spot('rather'), senseId: 'w:rather#s2', by: 'pep-senior-2019', taught: null }] })
  const marks = vocabMarksOf({ passages: [passage('ready')] }, source)
  const at = (word, sense = null, from = marks) => {
    const start = text.indexOf(word)
    return vocabVerdictAt(from, { streamId: 's', start, end: start + word.length }, sense)
  }
  check('report: red, yellow and blue words are painted', marks.filter(mark => mark.colour).map(mark => `${text.slice(mark.start, mark.end)}/${mark.colour}`).join() === 'rotted/red,lip/yellow,ran/blue,rather/blue')
  check('report: an off-list word says so', at('rotted').line === '超纲词，3000、3100 词表都没有')
  check('report: an only-3100 word, inflected or not, has no base', at('lip').line === '只在 3100 词表里')
  const evolution = vocabMarksOf({ passages: [{ ...passage('ready'), tokens: [{ ...spot('scholars'), class: 'senior', base: 'evolve', colour: 'yellow' }] }] }, source)
  check('report: a word derived from an only-3100 word names both', at('scholars', null, evolution).line === '由 evolve 派生，evolve 只在 3100 词表里')
  check('report: a base longer than the word is kin, not its source',
    ['obvious obviously', 'scholars scholarship', 'agents agency', 'confident confidence', 'inspected inspection'].every(pair => baseRelation(...pair.split(' ')) === 'kin')
    && ['cheesy cheese', 'winged wing', 'evolution evolve', 'treasury treasure', 'unprotected protect', 'biker bike'].every(pair => baseRelation(...pair.split(' ')) === 'from')
    && baseRelation('ecosystem', 'ecology + system') === 'compound')
  check('report: a derived word is judged but gets no line', at('scholars')?.line === null)
  check('report: a pending or unlisted word has no verdict', at('blurry') === null && at('The') === null)
  check('report: the sense line needs the same sense on the card', at('ran', 'w:run#s14').line === '熟词生义，常用的意思是「奔跑」' && at('ran', 'w:run#s1').line === null && at('ran').line === null)
  check('report: no textbook gloss, no quote', at('rather', 'w:rather#s2').line === '熟词生义，和人教课本教的意思不同')
  // 整卷一次找几千处：卷面只切一遍，不为每个词重新走一遍（以前手机上要卡一两秒）。
  let walks = 0
  const counted = { streams: [{ ...source.streams[0], get leaves() { walks += 1; return source.streams[0].leaves } }] }
  vocabMarksOf({ passages: [passage('ready'), passage('ready', 'reading-b')] }, counted)
  check('report: the paper is cut once, not once per word', walks === 1, `${walks}`)
  const partial = vocabMarksOf({ passages: [passage('partial')] }, source)
  check('report: a passage still being checked is not painted, its judged words keep their line', !partial.some(mark => mark.colour) && at('rotted', null, partial).line !== null)
  {
    // 一篇里同一个用法只标第一处（Owner 2026-12-29）：按卷面先后，不按报告里的先后；单复数、时态算同一个；换了用法、换了一篇再标。
    const said = 'Reviews matter. A review ran. They review it, he runs reviews.'
    const twice = { streams: [{ streamId: 's', text: said, leaves: [{ kind: 'paragraph', id: 'b1', start: 0, end: 30 }, { kind: 'paragraph', id: 'b2', start: 30, end: said.length }] }] }
    const sense = (block, word, senseId) => ({ block, start: 0, end: 0, word, nth: 0, senseId, by: 'dictionary', here: null, taught: '复习' })
    const senses = [sense(1, 'reviews', 'w:review#n'), sense(0, 'review', 'w:review#n'), sense(0, 'Reviews', 'w:review#n'), sense(1, 'review', 'w:review#v'), sense(1, 'runs', 'w:run#s14'), sense(0, 'ran', 'w:run#s14')]
    const all = vocabMarksOf({ passages: [{ ...passage('ready'), blocks: [{ paragraphId: 'b1' }, { paragraphId: 'b2' }], tokens: [], senses }] }, twice)
    const blue = all.filter(mark => mark.colour === 'blue').sort((a, b) => a.start - b.start).map(mark => `${mark.start}:${said.slice(mark.start, mark.end)}`).join()
    check('report: one use of a word is painted once a passage, at its first place', blue === '0:Reviews,25:ran,35:review', blue)
    check('report: its later places keep their line', all.length === 6 && all.every(mark => mark.verdict.line === '熟词生义，常用的意思是「复习」'))
    // 超纲词、只在 3100 的词同一家的只标第一处；后面几处照样算超纲。
    const token = (block, word, extra) => ({ block, start: 0, end: 0, word, nth: 0, ...extra }), off = { class: 'off', colour: 'red' }, late = { class: 'senior', colour: 'yellow' }
    const tokens = [token(1, 'reviews', { ...off, kin: 'review' }), token(0, 'Reviews', { ...off, kin: 'review' }), token(0, 'matter', off), token(1, 'review', { ...off, kin: 'review' }), token(1, 'runs', { ...late, kin: 'run' }), token(0, 'ran', { ...late, kin: 'run' }), token(1, 'he', late)]
    const reds = vocabMarksOf({ passages: [{ ...passage('ready'), blocks: [{ paragraphId: 'b1' }, { paragraphId: 'b2' }], tokens, senses: [] }] }, twice)
    const painted = reds.filter(mark => mark.colour).sort((a, b) => a.start - b.start).map(mark => `${mark.start}:${said.slice(mark.start, mark.end)}/${mark.colour}`).join()
    check('report: one family of an off-list word is painted once a passage', painted === '0:Reviews/red,8:matter/red,25:ran/yellow,46:he/yellow', painted)
    check('report: its later places still count as off-list', reds.filter(mark => mark.verdict.off).length === 4)
    const two = vocabMarksOf({ passages: [passage('ready'), passage('ready', 'reading-b')] }, source).filter(mark => mark.colour === 'blue').length
    check('report: the next passage starts over', two === 4, String(two))
  }
  const sections = reportSections({ paperId: 'p', version: null }, [passage('ready'), passage('ready', 'reading-b')])
  check('report: sections in order, one row per word', sections.map(section => section.key).join() === 'off,late,senses,derived' && sections[0].items.length === 1 && sections[0].items[0].places.join() === '阅读 A,阅读 B' && sections[0].items[0].spots === 2)
  check('report: a partial passage lists no coloured words', reportSections({ paperId: 'p', version: null }, [passage('partial')]).map(section => section.key).join() === 'senses,derived')
}

const entries = new Map(Object.entries({
  'w:present': { entryId: 'w:present', kind: 'word', headword: 'present', lists: ['3000'], counts: { gaokao: 40, mock: 300 },
    senses: [
      { senseId: 'w:present#s1', pos: 'n.', glossZh: '礼物', folded: false, counts: { gaokao: 20, mock: 100 } },
      { senseId: 'w:present#s2', pos: 'v.', glossZh: '展示', folded: true, counts: { gaokao: 8, mock: 30 } }, // 判到的收起义也算熟词生义（BUB-552）
    ] },
  'w:goal': { entryId: 'w:goal', kind: 'word', headword: 'goal', lists: ['3000'], counts: { gaokao: 30, mock: 90 },
    senses: [{ senseId: 'w:goal#s1', pos: 'n.', glossZh: '目标', folded: false, counts: { gaokao: 30, mock: 90 } }] },
  'w:observe': { entryId: 'w:observe', kind: 'word', headword: 'observe', lists: ['3000'], counts: { gaokao: 12, mock: 40 },
    senses: [{ senseId: 'w:observe#s1', pos: 'v.', glossZh: '观察', folded: false, counts: { gaokao: 12, mock: 40 } }] },
  'w:strawberry': { entryId: 'w:strawberry', kind: 'word', headword: 'strawberry', lists: ['3000'], counts: { gaokao: 2, mock: 5 },
    senses: [{ senseId: 'w:strawberry#s1', pos: 'n.', glossZh: '草莓', folded: false, counts: { gaokao: 2, mock: 5 } }] },
  'w:membership': { entryId: 'w:membership', kind: 'word', headword: 'membership', lists: ['3000'], counts: { gaokao: 26, mock: 50 },
    senses: [{ senseId: 'w:membership#s1', pos: 'n.', glossZh: '会员资格', folded: false, counts: { gaokao: 26, mock: 50 } }] },
  'w:biodiversity': { entryId: 'w:biodiversity', kind: 'word', headword: 'biodiversity', lists: [], counts: { gaokao: 3, mock: 9 },
    senses: [{ senseId: 'w:biodiversity#s1', pos: 'n.', glossZh: '生物多样性', folded: false, counts: { gaokao: 3, mock: 9 } }] },
  // 课标词根（curriculumRoot，BUB-518）：lists 为空也算已知，不进超纲/低频（测试里借 came 当它的词形）。
  'w:come': { entryId: 'w:come', kind: 'word', headword: 'come', lists: [], curriculumRoot: true, counts: { gaokao: 5, mock: 9 },
    senses: [{ senseId: 'w:come#s1', pos: 'v.', glossZh: '来', folded: false, counts: { gaokao: 5, mock: 9 } }] },
  'w:according-to': { entryId: 'w:according-to', kind: 'phrase', headword: 'according to', lists: [], counts: { gaokao: 45, mock: 200 },
    pattern: { tokens: ['according', 'to'] },
    senses: [{ senseId: 'w:according-to#s1', pos: '短语', glossZh: '根据', folded: false, counts: { gaokao: 45, mock: 200 } }] },
  'w:a-few': { entryId: 'w:a-few', kind: 'phrase', headword: 'a few', lists: [], counts: { gaokao: 60, mock: 300 },
    pattern: { tokens: ['a', 'few'] },
    senses: [{ senseId: 'w:a-few#s1', pos: '短语', glossZh: '几个', folded: false, counts: { gaokao: 60, mock: 300 } }] },
}))
const curriculum = new Map([
  ['present', { headword: 'present', stage: 'high', rank: 300, level: 'initial', pos: 'n./v.', meanings: ['礼物', '现在的'] }],
  ['goal', { headword: 'goal', stage: 'high', rank: 400, level: 'initial', pos: 'n.', meanings: ['目标'] }],
  ['observe', { headword: 'observe', stage: 'mid', rank: 1500, level: 'required', pos: 'v.', meanings: ['观察'] }],
  ['strawberry', { headword: 'strawberry', stage: 'low', rank: 2900, level: 'initial', pos: 'n.', meanings: ['草莓'] }],
  ['membership', { headword: 'membership', stage: 'low', rank: 2800, level: 'elective', pos: 'n.', meanings: ['会员资格'] }],
  ['according', { headword: 'according', stage: 'high', rank: 200, level: 'required', pos: 'adj.', meanings: ['依照'] }],
  ['to', { headword: 'to', stage: 'high', rank: 2, level: 'initial', pos: 'prep.', meanings: ['到'] }],
  ['a', { headword: 'a', stage: 'high', rank: 3, level: 'initial', pos: 'art.', meanings: ['一'] }],
  ['the', { headword: 'the', stage: 'high', rank: 1, level: 'initial', pos: 'art.', meanings: ['这'] }],
  ['report', { headword: 'report', stage: 'high', rank: 500, level: 'required', pos: 'n./v.', meanings: ['报告'] }],
  ['use', { headword: 'use', stage: 'high', rank: 50, level: 'initial', pos: 'v./n.', meanings: ['使用'] }],
  ['rain', { headword: 'rain', stage: 'high', rank: 600, level: 'initial', pos: 'n.', meanings: ['雨'] }],
  ['coat', { headword: 'coat', stage: 'high', rank: 700, level: 'initial', pos: 'n.', meanings: ['外套'] }],
  ['few', { headword: 'few', stage: 'high', rank: 90, level: 'initial', pos: 'adj.', meanings: ['很少的'] }],
])
const familiarity = new Map([['w:present#s1', 'familiar'], ['w:present#s2', 'new']])
const findId = (text) => ({ observe: 'w:observe', goal: 'w:goal', use: 'w:use', the: 'w:the', arrangement: 'w:arrangement' })[String(text).toLowerCase()] ?? null

const passage = 'They presented the results. A few people came, according to the report about biodiversity and membership. Users wore raincoats near the ridges.'
const blocks = [
  { blockKey: 'p1', groupId: 'group:p:reading-a', groupType: 'reading', blockKind: 'paragraph', paragraphId: 'para:1', text: passage },
  { blockKey: 'c1', groupId: 'group:p:cloze', groupType: 'cloze', blockKind: 'paragraph', paragraphId: 'para:c1', text: 'She set big __41__ for herself. It was 13.1 miles long.' },
  { blockKey: 'o1', groupId: 'group:p:cloze', groupType: 'cloze', blockKind: 'option', questionId: 'question:p:41#option=B', text: 'goals' },
  { blockKey: 'g1', groupId: 'group:p:grammar', groupType: 'grammarFill', blockKind: 'paragraph', paragraphId: 'para:g1', text: 'Scientists __61__ (observe) the birds.' },
  { blockKey: 'a1', groupId: 'group:p:grammar', groupType: 'grammarFill', blockKind: 'answer', questionId: 'question:p:61', text: 'observed' },
]
const sentence3 = 'Users wore raincoats near the ridges.'
const stray = (surface, fold = surface.toLowerCase()) => {
  const start = sentence3.indexOf(surface)
  return { blockKey: 'p1', sentence: 3, sentenceStart: passage.indexOf(sentence3), start, end: start + surface.length, surface, fold, lemma: null }
}
function row(entryId, surface, extra = {}) {
  const start = passage.indexOf(surface)
  return { entryId, senseId: null, surface, blockKey: 'p1', groupId: 'group:p:reading-a', groupType: 'reading',
    blockKind: 'paragraph', paragraphId: 'para:1', questionId: null, sentence: 1, start, end: start + surface.length,
    role: 'passage', isCorrect: null, ambiguous: false, ...extra }
}
const occurrences = {
  paper: { paperId: 'paper-test', title: '测试卷', shortTitle: '测试卷', tier: 'gaokao', year: 2024 },
  blocks,
  rows: [
    row('w:present', 'presented', { senseId: 'w:present#s2' }),
    row('w:a-few', 'A few'),
    row('w:according-to', 'according to'),
    row('w:biodiversity', 'biodiversity'),
    row('w:come', 'came'),
    row('w:membership', 'membership'),
    row('w:strawberry', 'report', { ambiguous: true }),
    { ...row('w:the', 'the results'), surface: 'the', end: passage.indexOf('the results') + 3 },
    { entryId: 'w:goal', senseId: 'w:goal#s1', surface: 'goals', blockKey: 'o1', groupId: 'group:p:cloze', groupType: 'cloze',
      blockKind: 'option', paragraphId: null, questionId: 'question:p:41#option=B', sentence: 1, start: 0, end: 5,
      role: 'option', isCorrect: true, ambiguous: false },
    { entryId: 'w:observe', senseId: null, surface: 'observed', blockKey: 'a1', groupId: 'group:p:grammar', groupType: 'grammarFill',
      blockKind: 'answer', paragraphId: null, questionId: 'question:p:61', sentence: 1, start: 0, end: 8, sentenceText: 'observed',
      role: 'answer', isCorrect: null, ambiguous: false },
  ],
  // arranged：课标只列了 arrangement，底座把 lemma 记成 arrangement，不进超纲词。
  strays: [stray('Users', 'users'), stray('raincoats'), stray('ridges'), { ...stray('ridges'), surface: 'arranged', fold: 'arranged', lemma: 'arrangement' }],
}
entries.set('w:the', { entryId: 'w:the', kind: 'word', headword: 'the', lists: ['3000'], counts: { gaokao: 6000, mock: 9000 },
  senses: [{ senseId: 'w:the#s1', pos: 'det.', glossZh: '这', folded: false, counts: { gaokao: 6000, mock: 9000 } }] })
entries.set('w:use', { entryId: 'w:use', kind: 'word', headword: 'use', lists: ['3000'], counts: {}, senses: [] })
const facts = {
  numbers: new Map([['question:p:41', 41], ['question:p:61', 61]]),
  groupNumbers: new Map([['group:p:cloze', new Set([41])], ['group:p:grammar', new Set([61])]]),
  prompts: [{ questionId: 'question:p:61', groupId: 'group:p:grammar', prompt: 'observe' }],
}
const base = { occurrences, facts, entryById: (id) => entries.get(id) ?? null, findId, curriculum, familiarity }

// 短文改错的错句不当例句：别处有就用别处的，只有它时不给句子，释义和出处照出（BUB-599）。
{
  const correction = { blockKey: 'e1', groupId: 'group:p:writing-short-error-correction', groupType: 'errorCorrection', paragraphId: 'para:e1' }
  const error = (entryId, surface, extra) => ({ ...row(entryId, surface, extra), ...correction, start: 5, end: 5 + surface.length })
  const list = { ...occurrences, blocks: [{ ...correction, blockKind: 'paragraph', text: 'They presented an membership of biodiversity.' }, ...blocks],
    rows: [error('w:present', 'presented', { senseId: 'w:present#s2' }), error('w:membership', 'membership'), error('w:biodiversity', 'biodiversity'),
      ...occurrences.rows.filter(item => item.entryId !== 'w:biodiversity')], strays: [] }
  const items = new Map(buildPaperVocabulary({ ...base, occurrences: list, answers: true }).items.map(item => [item.entryId, item]))
  check('error-correction sentence gives way to another one', items.get('w:membership')?.example?.groupId === 'group:p:reading-a', JSON.stringify(items.get('w:membership')?.example))
  check('also for a new sense', items.get('w:present')?.example?.groupId === 'group:p:reading-a', JSON.stringify(items.get('w:present')?.example))
  const only = items.get('w:biodiversity')?.example
  check('a word found only in error correction keeps its gloss and place, without the sentence',
    only?.text === '' && only.label === '短文改错' && only.groupId === correction.groupId && only.paragraphId === 'para:e1' && items.get('w:biodiversity')?.gloss?.glossZh === '生物多样性', JSON.stringify(items.get('w:biodiversity')))
}
// 超纲词跟着词汇报告走（BUB-634）：判完的篇，正文只列报告标红的词；题干、选项去掉归在课标内的；没判完的照旧。
const offReport = (() => {
  const text = 'The zibble and biodiversity near a quoll. Bred ridges came.'
  const paragraph = { blockKey: 'q1', groupId: 'group:p:reading-b', groupType: 'reading', blockKind: 'paragraph', paragraphId: 'para:q1', text, blockHash: 'h1' }
  const stem = { blockKey: 'q2', groupId: 'group:p:reading-b', groupType: 'reading', blockKind: 'stem', questionId: 'question:p:9', text: 'quoll scholars flurbs' }
  const other = { blockKey: 'q3', groupId: 'group:p:reading-c', groupType: 'reading', blockKind: 'paragraph', paragraphId: 'para:q3', text: 'Some scholars glorped.', blockHash: 'h3' }
  const spot = (block, surface, lemma = null) => { const start = block.text.indexOf(surface); return { blockKey: block.blockKey, sentence: 1, sentenceStart: 0, start, end: start + surface.length, surface, fold: surface.toLowerCase(), lemma } }
  const second = text.indexOf('Bred')
  const list = { ...occurrences, paper: { ...occurrences.paper, versionName: 'v1' }, blocks: [paragraph, stem, other],
    rows: [{ ...row('w:biodiversity', 'biodiversity'), ...spot(paragraph, 'biodiversity'), groupId: paragraph.groupId, paragraphId: 'para:q1' },
      { ...row('w:come', 'came'), ...spot(paragraph, 'came'), sentence: 2, sentenceStart: second, start: text.indexOf('came') - second, end: text.indexOf('came') + 4 - second, groupId: paragraph.groupId, paragraphId: 'para:q1' }],
    strays: [spot(paragraph, 'zibble'), spot(paragraph, 'quoll'), spot(stem, 'quoll'), spot(stem, 'scholars'), spot(stem, 'flurbs'), spot(other, 'scholars', 'scholar'), spot(other, 'glorped')] }
  const token = (surface, cls, sentence = 1, sentenceStart = 0) => ({ block: 0, start: text.indexOf(surface), end: text.indexOf(surface) + surface.length, sentence, sentenceStart, word: surface, class: cls })
  const judged = { rulesVersion: 'r1', versionName: 'v1', passages: [
    { groupId: paragraph.groupId, status: 'ready', blocks: [{ paragraphId: 'para:q1', blockHash: 'h1' }],
      tokens: [token('zibble', 'explained'), token('biodiversity', 'derived'), token('quoll', 'excluded'), token('Bred', 'off', 2, second), token('ridges', 'off', 2, second), token('came', 'off', 2, second)] },
    { groupId: other.groupId, status: 'partial', blocks: [{ paragraphId: 'para:q3', blockHash: 'h3' }], tokens: [] }] }
  return { list, judged, words: offSyllabus => buildPaperVocabulary({ ...base, occurrences: list, facts: {}, offSyllabus }).items
    .filter(item => item.categories.includes('outOfSyllabus')).map(item => item.headword).sort().join() }
})()
{
  const { list, judged, words } = offReport
  const tables = { words: new Map([['scholars', ['derived']]]) }
  check('off list without a report keeps the old rule', words(null) === 'biodiversity,flurb,glorped,quoll,scholar,zibble', words(null))
  // came 挂在课标词根上、Bred 在句首大写，旧口径都不列；报告标红就列。zibble 有注释、quoll 是猜词题：正文和同组题干都不列。
  check('off list follows the report', words(reportOffSyllabus(judged, list, tables)) === 'bred,come,flurb,glorped,ridge,scholar', words(reportOffSyllabus(judged, list, tables)))
  // 升了词条的超纲词（indexTier offSyllabus，BUB-596）和还是游离词时列得一样，次数也一样。第二句的两个词样卷里只有报告知道。
  {
    const heads = new Map([['zibble', 'zibble'], ['quoll', 'quoll'], ['flurbs', 'flurb'], ['glorped', 'glorped'], ['ridges', 'ridge'], ['Bred', 'bred'], ['scholars', 'scholar']])
    const more = new Map([...entries, ...[...heads.values()].map(word => [`w:${word}`, { entryId: `w:${word}`, kind: 'word', headword: word, lists: [], indexTier: 'offSyllabus', forms: [], counts: {}, senses: [] }])])
    const found = surface => [...heads].some(([form, word]) => form.toLowerCase() === surface || word === surface) ? `w:${[...heads].find(([form, word]) => form.toLowerCase() === surface || word === surface)[1]}` : findId(surface)
    const blockOf = new Map(list.blocks.map(block => [block.blockKey, block]))
    const lead = list.blocks[0].text.indexOf('Bred')
    const inText = [...list.strays, ...['Bred', 'ridges'].map(surface => { const start = list.blocks[0].text.indexOf(surface) - lead
      return { blockKey: 'q1', sentence: 2, sentenceStart: lead, start, end: start + surface.length, surface, fold: surface.toLowerCase() } })]
    const rows = inText.map(item => { const block = blockOf.get(item.blockKey); return { ...row(`w:${heads.get(item.surface)}`, item.surface), ...item,
      groupId: block.groupId, groupType: block.groupType, paragraphId: block.paragraphId ?? null, questionId: block.questionId ?? null, role: block.blockKind === 'stem' ? 'stem' : 'passage' } })
    const table = (promotedRows, offSyllabus) => buildPaperVocabulary({ ...base, findId: promotedRows ? found : findId, entryById: id => (promotedRows ? more : entries).get(id) ?? null, facts: {}, offSyllabus,
      occurrences: promotedRows ? { ...list, rows: [...list.rows, ...rows.filter(item => offSyllabus || item.sentence === 1)], strays: [] } : list }).items
      .filter(item => item.categories.includes('outOfSyllabus')).map(item => `${item.headword}:${item.hits}`).sort().join()
    const report = reportOffSyllabus(judged, list, tables)
    check('promoted off-syllabus words follow the report like words without an entry', table(true, report) === table(false, report), `${table(true, report)} / ${table(false, report)}`)
    check('and like the old rule without a report', table(true, null) === table(false, null), `${table(true, null)} / ${table(false, null)}`)
  }
  check('a paper with no judged passage keeps the old rule', reportOffSyllabus({ ...judged, passages: judged.passages.slice(1) }, list, tables) === null)
  check('a report on another version or text is not used', reportOffSyllabus({ ...judged, versionName: 'v2' }, list, tables) === null
    && reportOffSyllabus(judged, { ...list, blocks: list.blocks.map(block => ({ ...block, blockHash: 'x' })) }, tables) === null)
}
const withAnswers = buildPaperVocabulary({ ...base, answers: true })
const byId = new Map(withAnswers.items.map((item) => [item.entryId, item]))
check('schema', withAnswers.schema === 'paper-vocabulary-v1')
check('answersIncluded', withAnswers.answersIncluded === true)
check('newSense uses the labeled sense', byId.get('w:present')?.newSense?.senseId === 'w:present#s2', JSON.stringify(byId.get('w:present')))
check('newSense example is bolded', JSON.stringify(byId.get('w:present')?.example?.ranges) === JSON.stringify([[5, 14]]))
check('basic phrase dropped', !byId.has('w:a-few'))
check('phrase kept', byId.get('w:according-to')?.categories.includes('phrase'))
check('out of syllabus', byId.get('w:biodiversity')?.categories.includes('outOfSyllabus'))
check('curriculum root is known: not out of syllabus, not low frequency', !byId.has('w:come'), JSON.stringify(byId.get('w:come')?.categories))
check('low frequency elective', byId.get('w:membership')?.categories.includes('lowFrequency'))
check('ambiguous row skipped', !byId.has('w:strawberry'))
check('cloze answer keyword', byId.get('w:goal')?.categories[0] === 'cloze' && byId.get('w:goal')?.keywords.some((k) => k.kind === 'cloze' && k.number === 41))
check('cloze example fills the blank', byId.get('w:goal')?.example?.text === 'She set big goals for herself.', JSON.stringify(byId.get('w:goal')?.example))
check('cloze example label', byId.get('w:goal')?.example?.label === '完形填空 第 41 题', byId.get('w:goal')?.example?.label)
check('grammar answer keyword with prompt', byId.get('w:observe')?.categories.includes('grammar')
  && byId.get('w:observe')?.keywords.some((k) => k.kind === 'grammarFill' && k.prompt === 'observe' && k.surface === 'observed'))
check('grammar example filled', byId.get('w:observe')?.example?.text === 'Scientists observed (observe) the birds.', byId.get('w:observe')?.example?.text)
check('function word not a category by itself', !byId.has('w:the'))
check('default selected: required word yes', byId.get('w:observe')?.defaultSelected === true)
check('default selected: junior cloze word no', byId.get('w:goal')?.defaultSelected === false && byId.get('w:goal')?.dictation === false)
check('new sense junior word still selected', byId.get('w:present')?.defaultSelected === true)
check('dictation only curriculum words', byId.get('w:membership')?.dictation === true && byId.get('w:according-to')?.dictation === false)
check('stray: real off-list word kept as base form', byId.get('stray:ridge')?.categories[0] === 'outOfSyllabus' && byId.get('stray:ridge')?.headword === 'ridge', [...byId.keys()].join(','))
check('stray: no invented gloss', byId.get('stray:ridge')?.gloss === null && byId.get('stray:ridge')?.dictation === false)
check('stray: capitalised and derived forms dropped', !byId.has('stray:users') && !byId.has('stray:raincoats') && !byId.has('stray:raincoat'))
check('stray: root of a listed derivative dropped', !byId.has('stray:arranged') && !byId.has('stray:arrangement'))
check('paper order', withAnswers.items.findIndex((item) => item.entryId === 'w:goal') > withAnswers.items.findIndex((item) => item.entryId === 'w:present'))
check('counts match items', Object.entries(withAnswers.counts).every(([category, count]) =>
  withAnswers.items.filter((item) => item.categories.includes(category)).length === count))

// 超纲词升了词条（indexTier offSyllabus，BUB-596）：列不列和它还是游离词时一样，只是带上词条的释义和编号。
{
  const promoted = (id, headword, surfaces) => [id, { entryId: id, kind: 'word', headword, lists: [], indexTier: 'offSyllabus',
    forms: surfaces, counts: { gaokao: 1, mock: 1 }, senses: [{ senseId: `${id}#s1`, pos: 'n.', glossZh: '山脊', folded: false, counts: { gaokao: 1, mock: 1 } }] }]
  const more = new Map([...entries, promoted('w:ridge', 'ridge', ['ridges']), promoted('w:user', 'user', ['Users']), promoted('w:ridges', 'ridges', [])])
  const at = (entryId, item, extra = {}) => ({ ...row(entryId, item.surface), sentence: item.sentence, start: item.start, end: item.end, ...extra })
  const findMore = surface => surface === 'ridge' || surface === 'ridges' ? 'w:ridge' : surface === 'user' ? 'w:user' : findId(surface)
  const build = rows => new Map(buildPaperVocabulary({ ...base, findId: findMore, entryById: id => more.get(id) ?? null, answers: true,
    occurrences: { ...occurrences, strays: [stray('raincoats')], rows: [...occurrences.rows, ...rows] } }).items.map(item => [item.entryId, item]))
  const listed = build([at('w:ridge', stray('ridges')), at('w:user', stray('Users'))])
  check('promoted off-syllabus word still listed as off-syllabus', listed.get('w:ridge')?.categories.join() === 'outOfSyllabus' && listed.get('w:ridge')?.gloss?.glossZh === '山脊')
  check('promoted off-syllabus word: capitalised use stays out', !listed.has('w:user') && !listed.has('stray:raincoat'))
  const both = build([at('w:ridge', stray('ridges'), { ambiguous: true }), at('w:ridges', stray('ridges'), { ambiguous: true })])
  check('ambiguous between off-syllabus entries: counted once, by the written form', both.has('w:ridges') && !both.has('w:ridge'))
  const mixed = build([at('w:ridge', stray('ridges'), { ambiguous: true }), at('w:goal', stray('ridges'), { ambiguous: true })])
  check('ambiguous with a known word: not off-syllabus', !mixed.has('w:ridge'))
}

const anonymous = buildPaperVocabulary({ ...base, answers: false })
const anonById = new Map(anonymous.items.map((item) => [item.entryId, item]))
check('no answers flag', anonymous.answersIncluded === false)
check('no cloze keyword without answers', !anonById.has('w:goal'), JSON.stringify(anonById.get('w:goal')))
check('grammar prompt still shown (visible on paper)', anonById.get('w:observe')?.keywords.every((k) => k.kind === 'grammarFillPrompt'))
check('no answer surface leaks', !JSON.stringify(anonymous).includes('observed'))
check('no cloze answer leaks', !JSON.stringify(anonymous).includes('big goals'))
check('grammar prompt example shows blank only', anonById.get('w:observe')?.example?.text === 'Scientists __61__ (observe) the birds.', anonById.get('w:observe')?.example?.text)

check('markBlanks bare numbers', markBlanks({ text: 'making my 45 seem small, 13.1 miles', ranges: [[0, 6]] }, new Set([45, 13])).text === 'making my __45__ seem small, 13.1 miles')
check('markBlanks keeps ranges', JSON.stringify(markBlanks({ text: 'my 45 dog', ranges: [[6, 9]] }, new Set([45])).ranges) === JSON.stringify([[10, 13]]))
check('blankExample prefers the underscored blank', blankExample([
  { groupId: 'g', blockKind: 'paragraph', text: 'He ran 41 miles last year. She set big __41__ for herself.' },
], 'g', 41, 'goals')?.text === 'She set big goals for herself.')
check('blankExample falls back to a bare number', blankExample([
  { groupId: 'g', blockKind: 'paragraph', text: 'It was 13.1 miles. She set big 41 for herself.' },
], 'g', 41, 'goals')?.text === 'She set big goals for herself.')
check('blankExample no number', blankExample(blocks, 'group:p:cloze', null) === null)
check('isFunctionWord', isFunctionWord({ pos: 'prep./conj.' }) && !isFunctionWord({ pos: 'n./v.' }) && isFunctionWord({ pos: 'art.' }))

check('viewer: enforced, signed out', paperVocabularyViewer({ authMode: 'enforced', session: null }).answers === false)
check('viewer: signed in', paperVocabularyViewer({ authMode: 'enforced', session: { userId: 'u', role: 'teacher' } }).answers === true)
check('viewer: owner human is staff', paperVocabularyViewer({ authMode: 'enforced', session: { userId: 'o', role: 'owner', accountKind: 'human' } }).staff === true)
check('viewer: agent is not staff', paperVocabularyViewer({ authMode: 'enforced', session: { userId: 'a', role: 'owner', accountKind: 'import_agent' } }).staff === false)

// readPaperVocabulary：读权限由 withReadablePaperGroupWorkset 判断；底座就绪时按 viewer 取行。
let indexedViewer = null
let indexedCalls = 0
const consumption = { paperId: 'paper-test', publicationDigest: 'digest-1', visibleStructure: {} }
const context = {
  authMode: 'enforced',
  session: { userId: 'u', role: 'teacher' },
  withReadablePaperGroupWorkset: (input, callback) => {
    if (input.paperId !== 'paper-test') throw Object.assign(new Error('not readable'), { code: 'PUBLICATION_NOT_FOUND' })
    return callback({ consumption })
  },
  otterIndex: {
    ready: true,
    generation: 1,
    listPaperOccurrences: (paperId, { viewer }) => {
      indexedCalls += 1
      indexedViewer = viewer
      return occurrences
    },
    entryStats: (ids) => Object.fromEntries(ids.map((id) => [id, { gaokao: 1, mock: 2 }])),
  },
}
const otter = { entryById: base.entryById, findId, paperRows: () => null }
const read = readPaperVocabulary({ context, paperId: 'paper-test', otter })
check('index path used', read?.source === 'index')
const callsAfterFirst = indexedCalls
readPaperVocabulary({ context, paperId: 'paper-test', otter })
check('cache: same generation is served from cache', indexedCalls === callsAfterFirst)
context.otterIndex.generation = 2
readPaperVocabulary({ context, paperId: 'paper-test', otter })
check('cache: a new index generation recomputes', indexedCalls === callsAfterFirst + 1)
check('viewer passed to index', indexedViewer?.answers === true && indexedViewer?.staff === false)
let refused = false
try {
  readPaperVocabulary({ context, paperId: 'paper-hidden', otter })
} catch (error) {
  refused = error.code === 'PUBLICATION_NOT_FOUND'
}
check('unreadable paper refused', refused)

// 两张共享表启动后先读好，一张一步，由服务的后台队列来跑（verify-startup-turns 看它真的跑了）（BUB-554）。
{
  const steps = paperVocabularyTableSteps()
  const labels = [steps.next().value]
  const first = sharedCurriculumIndex()
  labels.push(steps.next().value)
  check('preload: both tables, one a step', labels.join() === 'curriculum,sense-familiarity' && steps.next().done && first.size > 0 && sharedSenseFamiliarity().size > 0)
}

// 接口用的分步读法（BUB-554）：中途让出主线程，所以要守住版本、读权限，同时来的请求只算一次。
{
  const at = (generation, extra = {}) => ({ ...context, otterIndex: { ...context.otterIndex, generation, ...extra } })
  const ask = (ctx, options) => readPaperVocabularyInTurns({ context: ctx, paperId: 'paper-test', otter }, options)
  const plain = at('turns-plain')
  const inTurns = JSON.stringify(await ask(plain))
  plain.otterIndex.generation = 'turns-sync'
  check('in turns: the same answer as in one go', inTurns === JSON.stringify(readPaperVocabulary({ context: plain, paperId: 'paper-test', otter })))

  let before = indexedCalls
  const shared = at('turns-shared')
  const other = { ...shared, session: { userId: 'u2', role: 'teacher' } }
  const [first, second] = await Promise.all([ask(shared), ask(other)])
  check('in turns: two readers at once, computed once', indexedCalls === before + 1 && first === second, `${indexedCalls - before}`)
  before = indexedCalls
  await Promise.all([ask(at('turns-roles')), ask({ ...at('turns-roles'), session: { userId: 'o', role: 'owner', accountKind: 'human' } })])
  check('in turns: staff and learner are never mixed', indexedCalls === before + 2, `${indexedCalls - before}`)

  // 合用的那次出错：两个人都报错，下一个人重新算，不会一直拿到那次的错。
  let broken = true
  const failing = at('turns-failing', { listPaperOccurrences: (...args) => { if (broken) throw new Error('index broke'); return context.otterIndex.listPaperOccurrences(...args) } })
  const outcomes = await Promise.allSettled([ask(failing), ask(failing)])
  broken = false
  check('in turns: a failed computation is not kept', outcomes.every(item => item.status === 'rejected') && (await ask(failing))?.source === 'index')

  // 算到一半底座换代：重算；每次都变就一口气算完，不无限重来。
  const changing = times => {
    let left = times
    const ctx = at('turns-changing-' + times)
    const stats = ctx.otterIndex.entryStats
    let round = 0
    ctx.otterIndex.listPaperOccurrences = (...args) => { round += 1; return context.otterIndex.listPaperOccurrences(...args) }
    ctx.otterIndex.entryStats = ids => { if (left > 0) { left -= 1; ctx.otterIndex.generation += '+' } return Object.fromEntries(Object.keys(stats(ids)).map(id => [id, { gaokao: round, mock: 0 }])) }
    return { ctx, rounds: () => round }
  }
  const rounds = async times => {
    const { ctx, rounds: done } = changing(times)
    const result = await ask(ctx)
    return `${done()}/${result.items.find(item => !item.stray).counts.gaokao}`
  }
  check('in turns: no change, one pass', await rounds(0) === '1/1', await rounds(0))
  check('in turns: the index moved on, computed again on the new one', await rounds(1) === '2/2')
  check('in turns: it keeps moving, ends with one pass in one go', await rounds(9) === '3/3')

  // 算的途中卷被撤下：这次就不给。
  let readable = true
  const withdrawn = { ...at('turns-withdrawn'), withReadablePaperGroupWorkset: (input, callback) => {
    if (!readable) throw Object.assign(new Error('not readable'), { code: 'PUBLICATION_NOT_FOUND' })
    return callback({ consumption })
  } }
  let code = null
  try { await ask(withdrawn, { refreshAccess: () => { readable = false } }) } catch (error) { code = error.code }
  check('in turns: a paper withdrawn meanwhile is not sent', code === 'PUBLICATION_NOT_FOUND', String(code))
}

// 词条小卡（BUB-554）：本卷词汇一次要几百个词条，不许再读词条文件；它读到的字段，小卡和词条文件要一样。
{
  const real = openOtterDictionary(path.resolve(import.meta.dirname, '..'))
  const all = real.listEntries()
  // 几种读音的词（BUB-781）：一份卷里几种读音的意思都用到时，页面写几个读音就给几条释义；写出来一样的读音只写一次。
  {
    const itemOf = (entryId, senseIds) => buildPaperVocabulary({ ...base, facts: {}, entryById: id => ({ ...real.entryById(id), lists: [], indexTier: undefined, curriculumRoot: false }),
      occurrences: { ...occurrences, strays: [], rows: senseIds.map(senseId => row(entryId, 'report', { senseId })) } }).items[0]
    const several = all.flatMap(({ entryId, kind }) => kind === 'phrase' ? [] : real.entryById(entryId) ?? []).filter(({ pronunciations }) => pronunciations?.length > 1)
    const wrong = several.flatMap(({ entryId, senses }) => {
      const each = [...new Map(senses.map(sense => [sense.pronunciationId, sense.senseId])).values()]
      const item = itemOf(entryId, each)
      if (!item) return [] // a、the 这类不进词表
      const shown = shownReadings(item)
      return shown.length && new Set(shown.map(({ text }) => text)).size === shown.length && shown.length === 1 + otherReadingGlosses(item).length
        && (shown.length > 1 ? shown.every(({ label }) => label) : !shown[0].label) ? [] : [`${entryId} ${JSON.stringify(shown)}`]
    })
    check('word with several readings: one gloss per reading shown, no reading twice', several.length > 130 && !wrong.length, `${several.length} ${wrong.slice(0, 8).join('; ')}`)
    const record = itemOf('w:record', ['w:record#s1', 'w:record#s3']), prospect = itemOf('w:prospect', real.entryById('w:prospect').senses.map(({ senseId }) => senseId))
    check('record: noun and verb each with a gloss', shownReadings(record).map(({ text }) => text).join() === '/ˈrekərd/,/rɪˈkɔːrd/' && otherReadingGlosses(record)[0].senseId === 'w:record#s3'
      && vocabularyListText([record]) === 'record  n. 留下来的资料、记载或档案；v. 把事情、数据或经历记下来', vocabularyListText([record]))
    check('prospect: two British readings, one American, written once', prospect.readings.length === 2 && shownReadings(prospect).length === 1, JSON.stringify(shownReadings(prospect)))
    check('a word used in one sense keeps one reading', !itemOf('w:resume', ['w:resume#s2']).readings && itemOf('w:resume', ['w:resume#s2']).ipa.us === '/ˈrezəmeɪ/')
  }
  const every = all.filter((entry, at) => at % 9 === 0 || entry.indexTier || entry.kind === 'phrase' && at % 3 === 0)
  const blocksOf = Math.ceil(every.length / 40)
  const big = {
    paper: { paperId: 'paper-cards', title: 'cards' },
    blocks: Array.from({ length: blocksOf }, (_, at) => ({ blockKey: `b${at}`, groupId: 'group:p:reading-a', groupType: 'reading', blockKind: 'paragraph', paragraphId: `p${at}`, text: 'One short sentence.' })),
    rows: every.map((entry, at) => ({ entryId: entry.entryId, senseId: real.senseEntries.get(entry.entryId)?.senses.at(-1)?.senseId ?? null, surface: entry.headword,
      blockKey: `b${Math.floor(at / 40)}`, groupId: 'group:p:reading-a', groupType: 'reading', blockKind: 'paragraph', paragraphId: `p${Math.floor(at / 40)}`,
      questionId: null, optionLabel: null, sentence: 1, start: at % 40, end: at % 40 + 1, sentenceText: 'One short sentence.', role: 'passage', isCorrect: null, ambiguous: false })),
    strays: [],
  }
  const build = entryById => buildPaperVocabulary({ occurrences: big, entryById, findId: real.findId, answers: true })
  const files = new Map()
  const { readFileSync } = fs
  fs.readFileSync = (file, ...rest) => { if (String(file).includes(`${path.sep}entries${path.sep}`)) files.set(String(file), 1); return readFileSync(file, ...rest) }
  syncBuiltinESMExports()
  let cards
  let fileReads
  try { cards = build(real.wordCardById); fileReads = files.size } finally { fs.readFileSync = readFileSync; syncBuiltinESMExports() }
  check('word cards: no entry file is read', fileReads === 0, `${fileReads}`)
  let opened = 0
  const byCards = readPaperVocabulary({ context: { ...context, otterIndex: { ...context.otterIndex, generation: 'cards' } }, paperId: 'paper-test',
    otter: { ...otter, wordCardById: otter.entryById, entryById: () => { opened += 1; return null } } })
  check('the paper vocabulary asks for word cards, not entries', opened === 0 && byCards.items.length > 0, `${opened}`)
  // 不列字段名：凡是读到了、词条文件里有而小卡里没有或不同的，都算漏。
  const missed = new Set()
  const guard = (card, full, at) => new Proxy(card, { get(target, key) {
    const mine = target[key]
    const theirs = full?.[key]
    if (typeof key === 'symbol' || typeof mine === 'function') return mine
    if (mine && theirs && typeof mine === 'object') return guard(mine, theirs, `${at}.${Array.isArray(target) ? '*' : key}`)
    // 词条文件里没写和小卡里的空值（空清单、false、null）是同一个意思。
    const empty = value => value === undefined || value === null || value === false || value === '' || Array.isArray(value) && !value.length
    // 只有一个读音时小卡不带读音表，和 ipa 是同一条（BUB-781）。
    if (key === 'pronunciations' && empty(mine) && theirs.length === 1 && theirs[0].ipa.uk === (full.ipa?.uk ?? null)) return mine
    if (mine !== theirs && !(empty(mine) && empty(theirs))) missed.add(`${at}.${key}`)
    return mine
  } })
  const full = new Map(every.map(entry => [entry.entryId, real.entryById(entry.entryId)]))
  const guarded = build(id => {
    const card = real.wordCardById(id)
    return card && guard(card, full.get(id) ?? real.entryById(id), card.kind)
  })
  check('word cards: every field that is read is the same as in the entry file', missed.size === 0, [...missed].slice(0, 8).join())
  check('word cards: same vocabulary as from the entry files', cards.items.length > 500 && JSON.stringify(cards) === JSON.stringify(build(id => full.get(id) ?? real.entryById(id)))
    && JSON.stringify(guarded) === JSON.stringify(cards), `${cards.items.length}`)
  const mergedIds = Object.keys(JSON.parse(readFileSync(new URL('../server/paper-dictionary/otter-data/entry-redirects.json', import.meta.url), 'utf8')).redirects)
  check('word cards: a merged entry gives the kept entry', mergedIds.length > 0 && mergedIds.every(id => real.wordCardById(id)?.entryId === real.entryById(id)?.entryId
    && real.wordCardById(id).entryId !== id), `${mergedIds.length}`)
  check('word cards: an unknown entry has none', real.wordCardById('w:no-such-entry') === null && real.wordCardById('x:no-such-entry') === null)
  let steps = 0
  let largest = 0
  const statsFor = ids => { largest = Math.max(largest, ids.length); return {} }
  for (const steady = buildPaperVocabularySteps({ occurrences: big, entryById: real.wordCardById, findId: real.findId, answers: true, statsFor }); !steady.next().done;) steps += 1
  check('built in small steps', largest <= 50 && steps >= 2 * Math.floor(every.length / 50), `${steps} steps for ${every.length} entries, ${largest} at once`)
}

// 接口：先向词典 worker 要报告；要不到就照旧口径，不报错，下一次还会再要。
{
  const { list, judged } = offReport
  let answer = async () => judged
  let asked = 0
  let wantedPaper = 'paper-test'
  const route = createPaperDictionaryRoutes().find(item => item.method === 'GET' && item.pattern.test('/api/paper-dictionary/papers/paper-test/vocabulary'))
  shareInsightsClient(() => ({ call: async (index, op, args) => { asked += 1; check('route asks for this paper as this viewer', op === 'vocabReport' && args.paperId === wantedPaper && args.viewer.staff === false); return answer() } }))
  const offWords = async more => {
    let body = null
    const url = new URL('http://localhost/api/paper-dictionary/papers/paper-test/vocabulary')
    await route.handle({ request: { url: url.pathname }, response: { setHeader() {}, writeHead() {}, end(value) { body = JSON.parse(value) } }, match: route.pattern.exec(url.pathname), url,
      context: { ...context, paperDictionary: { otter: { ...otter, available: true } }, otterIndex: { ...context.otterIndex, generation: 'route', listPaperOccurrences: () => list }, ...more } })
    return body.items.filter(item => item.categories.includes('outOfSyllabus')).map(item => item.headword).sort().join()
  }
  answer = async () => { throw new Error('worker down') }
  const warn = console.warn
  console.warn = () => {}
  const without = await offWords()
  console.warn = warn
  answer = async () => judged
  const withReport = await offWords()
  check('route falls back when the worker is down, then uses the report', asked === 2 && /quoll/u.test(without) && /bred/u.test(withReport) && !/quoll/u.test(withReport), `${asked} ${without} / ${withReport}`)
  // 报告和开卷同时开始（BUB-707）；先回来的报告不能先发，读不了的人什么也拿不到。
  const running = []
  let openPaper
  let giveReport
  let reads = 0
  answer = () => { running.push('report'); return new Promise(resolve => { giveReport = () => resolve(judged) }) }
  const waiting = offWords({
    prepareCanonicalTargets: targets => { running.push(targets.map(target => `${target.paperId}/${target.consumerId}`).join()); return new Promise(resolve => { openPaper = resolve }) },
    withReadablePaperGroupWorkset: (input, callback) => { reads += 1; return callback({ consumption }) },
    otterIndex: { ...context.otterIndex, generation: 'route-together', listPaperOccurrences: () => list },
  })
  await new Promise(resolve => setTimeout(resolve, 5))
  check('route: the report and the paper start together', running.sort().join() === 'paper-test/screen,report', `${running}`)
  giveReport?.()
  await new Promise(resolve => setTimeout(resolve, 5))
  check('route: a report that is back first waits for the paper', reads === 0, `${reads}`)
  answer = async () => judged
  openPaper()
  check('route: then the same answer', await waiting === withReport && reads > 0)
  let sent = null
  wantedPaper = 'paper-hidden'
  await route.handle({ request: {}, response: { setHeader() {}, writeHead(status) { sent = [status] }, end(value) { sent.push(value) } }, match: route.pattern.exec('/api/paper-dictionary/papers/paper-hidden/vocabulary'),
    url: new URL('http://localhost/api/paper-dictionary/papers/paper-hidden/vocabulary'),
    context: { ...context, paperDictionary: { otter: { ...otter, available: true } }, prepareCanonicalTargets: async () => {} } }).catch(error => { sent = [String(error)] })
  check('route: a reader without this paper gets 404 and none of the report', sent[0] === 404 && !/quoll|bred|passages/u.test(sent[1]), sent.join())
  // 没进词典的两种：名单里不收的卷说不收，别的说还没进（BUB-712）。名单就是建索引用的那一份。
  const [excluded] = readScopeExclusions(path.join(import.meta.dirname, '..'))
  const missing = async paperId => {
    let reply = null
    const headers = {}
    wantedPaper = paperId
    const { pathname } = new URL(`http://localhost/api/paper-dictionary/papers/${paperId}/vocabulary`)
    const response = { setHeader(name, value) { headers[name] = value }, writeHead(status) { reply = { status } }, end(value) { Object.assign(reply, JSON.parse(value)) } }
    await route.handle({ request: { url: pathname }, response, match: route.pattern.exec(pathname), url: new URL(pathname, 'http://localhost'),
      context: { ...context, withReadablePaperGroupWorkset: (input, callback) => callback({ consumption }), paperDictionary: { otter: { ...otter, paperRows: () => null, available: true } },
        otterIndex: { ...context.otterIndex, generation: 'route-missing', listPaperOccurrences: () => null, listPaperOccurrencesSteps: undefined } } })
    return { ...reply, timing: headers['Server-Timing'] ?? '' }
  }
  const out = await missing(excluded)
  const notYet = await missing('paper-not-yet')
  check('route: an excluded paper says it is out of scope, another says not indexed', out.status === 404 && out.code === 'PAPER_VOCABULARY_OUT_OF_SCOPE'
    && notYet.status === 404 && notYet.code === 'PAPER_VOCABULARY_NOT_INDEXED', JSON.stringify([out, notYet]))
  check('route: the wait for the report, the paper and the computing are timed apart', ['vocab_report', 'vocab_wait', 'vocab_compute', 'vocab_busy'].every(name => out.timing.includes(`${name};`)), out.timing)
  shareInsightsClient(null)
}

// 底座行缺义项、缺考点时由 git 数据补；没答案权限不补考点。
const bare = { paper: { paperId: 'paper-test' }, blocks: [], rows: [{ entryId: 'w:x', groupId: 'g', paragraphId: 'p', sentence: 1, senseId: null }] }
const supplementOtter = { paperRows: () => null, findId }
// 分步算的那段（BUB-712）：读 git 旧数据、投影每个题组、拼行各是一步，卷面只投影一次。
{
  const store = new URL('../test-fixtures/paper-canonical/publications/ticket-32-remaining-v1/store/', import.meta.url)
  const db = new DatabaseSync(new URL('publication.sqlite', store).pathname, { readOnly: true })
  const real = createCanonicalConsumerRuntime({ rootDir: store.pathname, db }).load({ paperId: 'paper-2022-ii', consumerId: 'screen', version: 'v1' })
  db.close()
  const { blocks } = legacyPaperOccurrences({ paperId: real.paperId, rows: [], consumption: real })
  const block = blocks.find(item => item.blockKind === 'paragraph')
  const row = { entryId: 'w:x', senseId: 's1', groupId: block.groupId, paragraphId: block.paragraphId, sentence: 1 }
  const steps = supplementIndexOccurrencesSteps({ paper: {}, blocks: [], rows: [{ ...row, senseId: null }] },
    { paperId: real.paperId, otter: { paperRows: () => [row], findId }, consumption: real, answers: true, officialAnswers: {} })
  const labels = []
  let step = steps.next()
  for (; !step.done; step = steps.next()) labels.push(step.value)
  const groups = real.visibleStructure.filter(item => item?.kind === 'group').length
  check('supplement: one step per question group, projected once', labels.filter(label => label === 'streams').length === groups && groups > 5, labels.join())
  check('supplement: reading and joining are steps of their own', ['legacy:read', 'legacy:blocks', 'legacy:rows', 'legacy:senses'].every(label => labels.includes(label)), labels.join())
  check('supplement: the judged sense is filled in', step.value.rows[0].senseId === 's1' && step.value.rows[0].senseSource === 'legacy')
}
const signedOut = supplementIndexOccurrences(bare, { paperId: 'paper-test', otter: supplementOtter, consumption, answers: false, officialAnswers: null })
check('supplement: signed out adds no key rows', signedOut.rows.length === 1 && signedOut.blocks.length === 0)
check('supplement: keeps an index senseId', supplementIndexOccurrences({ ...bare, rows: [{ ...bare.rows[0], senseId: 's1' }] },
  { paperId: 'paper-test', otter: supplementOtter, consumption, answers: false }).rows[0].senseId === 's1')

console.log(`paper vocabulary: ${passed} passed, ${failed} failed`)
if (failed) process.exitCode = 1
