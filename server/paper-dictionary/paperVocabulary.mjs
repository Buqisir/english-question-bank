// 本卷词汇表：从一份卷的出现位置里只筛出值得教的词（獭獭词典第五期第一档）。
//
// 六类：熟词生义、完形考点、低频课标词、短语、超纲词、语法填空考点。高频课标词没命中熟词生义或考点的一律不列。
// 虚词和初中词默认不勾选、不进听写（规划线程 2026-12-10 验收意见）。
// 方案：https://claude.ai/artifact/TvFuuk9coXXsHdFKJ1tyT8 （Owner 2026-12-10 点名做）。
//
// 数据有两个来源，形状相同（出现索引接口 v1，/mnt/project-files/otter-dictionary/otter-index-contract-v1.md）：
// - context.otterIndex.listPaperOccurrences：底座线程的 otter.sqlite，生产补录之前 ready=false；
// - legacyPaperOccurrences：git 里 otter-data/occurrences/<卷>.ndjson 加这份卷的 screen consumption。
// 答案派生的行（role answer、选项 isCorrect）只在 viewer.answers 时才用；答案隔离是高风险项。
import { pronunciationsFor } from '../../shared/paper-dictionary/pronunciations.mjs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { sentencesByRule } from '../../shared/paper-selection/indexSentences.mjs'
import { selectionStreamSteps } from '../../shared/paper-selection/sourceProjection.mjs'
import { knownTier } from '../../shared/paper-dictionary/strayWord.mjs'
import { gaokaoHeadwordVariants } from './gaokao.mjs'
import { sectionLabel, shortPaperTitle } from './otter.mjs'
import { onSyllabus, sharedVocabTables } from './vocabReport.mjs'
import { immutablePublicationSourceForConsumption } from '../paper-canonical/publication.mjs'
import { startNamed } from '../observability.mjs'
import { recordServerPhase, timeServerPhase } from '../serverTiming.mjs'
import { runSteps, runStepsSync } from './steps.mjs'

const REPO_ROOT = path.join(import.meta.dirname, '../..')
export const PAPER_VOCABULARY_SCHEMA = 'paper-vocabulary-v1'
export const PAPER_VOCABULARY_RULE_VERSION = 'paper-vocabulary-rules-v4'
// 一个词同时属于几类时，「全部」视图里按这个顺序决定它排在哪一节（规划线程定的类别优先顺序）。
export const PAPER_VOCABULARY_CATEGORIES = ['newSense', 'cloze', 'lowFrequency', 'phrase', 'outOfSyllabus', 'grammar']

// 可调的门槛（规划线程建议做成可配置）：都在这里，不散在规则里。
export const PAPER_VOCABULARY_THRESHOLDS = Object.freeze({
  // 初中就学过的常用短语（每个词都是初中词、真题里又很常见，如 a few、listen to）不进表。
  basicPhraseMinGaokao: 10,
  // 超纲词：卷面上不在词典里的词，至少这么长才算（排掉 pm、am 这类缩写）。
  strayMinLength: 4,
})

// 虚词：词频表词性全是这些的（the、as、of、and、they）。
const FUNCTION_POS = new Set(['art', 'prep', 'pron', 'conj', 'det', 'aux', 'num', 'int', 'interj', 'modal', 'v.aux'])
export function isFunctionWord(curriculumItem) {
  const parts = String(curriculumItem?.pos ?? '').toLowerCase().split(/[^a-z.]+/u)
    .map(part => part.replace(/\.+$/u, '')).filter(Boolean)
  return parts.length > 0 && parts.every(part => FUNCTION_POS.has(part))
}

// 本卷词汇只写美音（没有才写英音），录音给写出来的那种口音（BUB-785）。
const shownAudio = ({ ipa, audio }) => (audio ? (ipa?.us || !ipa?.uk ? audio.us : audio.uk) ?? null : null)
const STAGES = { high_frequency: 'high', mid_frequency: 'mid', low_frequency: 'low' }

// ---- 课标词频表（过生词「高考 3000 词频」，Owner 审过）----

export function buildCurriculumIndex(source) {
  const byHeadword = new Map()
  for (const entry of source?.entries ?? []) {
    const item = {
      headword: entry.headword,
      stage: STAGES[entry.frequencyStage] ?? null,
      rank: entry.frequencyRank ?? null,
      // initial = 初中已学，required = 必修，elective = 选择性必修（课标附录的分级）。
      level: entry.curriculumTag ?? null,
      pos: entry.partOfSpeech ?? '',
      meanings: (entry.sourceMeanings ?? []).map(meaning => String(meaning).replace(/\s+/gu, '')).filter(Boolean),
    }
    for (const { folded } of gaokaoHeadwordVariants(entry.headword)) {
      if (!byHeadword.has(folded)) byHeadword.set(folded, item)
    }
  }
  return byHeadword
}

// 义项是不是「课本义」：Agent 按词频表释义一次性判过（判义线程以后维护）。没判过的义项不算生义。
export function readSenseFamiliarity(url = new URL('./otter-data/sense-familiarity.json', import.meta.url)) {
  try {
    const data = JSON.parse(readFileSync(url, 'utf8'))
    return new Map(Object.entries(data.senses ?? {}).map(([senseId, value]) =>
      [senseId, typeof value === 'string' ? value : value?.label]))
  } catch (error) {
    if (error.code === 'ENOENT') return new Map()
    throw error
  }
}

let sharedFamiliarity
export function sharedSenseFamiliarity() {
  sharedFamiliarity ??= readSenseFamiliarity()
  return sharedFamiliarity
}

let sharedCurriculum
export function sharedCurriculumIndex() {
  sharedCurriculum ??= buildCurriculumIndex(JSON.parse(readFileSync(
    new URL('../../server/vocabulary-data/gaokao-frequency-source-content-v1.json', import.meta.url), 'utf8')))
  return sharedCurriculum
}

/** 服务启动后先读好上面两张表，一张一步，免得重启后头一份卷来读（BUB-554）。读坏了什么都不做：用到时再报。 */
export function* paperVocabularyTableSteps() {
  try { sharedCurriculumIndex() } catch { /* 用到时照旧 */ }
  yield 'curriculum'
  try { sharedSenseFamiliarity() } catch { /* 用到时照旧 */ }
  yield 'sense-familiarity'
}

// 释义里的汉字二字组（单字释义就用单字），括号里的补充说明不算。
function hanGrams(text) {
  const han = String(text).replace(/[（(][^）)]*[）)]/gu, '').replace(/[^\p{Script=Han}]+/gu, ' ').trim()
  const grams = new Set()
  for (const run of han.split(' ').filter(Boolean)) {
    if (run.length === 1) grams.add(run)
    for (let i = 0; i + 1 < run.length; i += 1) grams.add(run.slice(i, i + 2))
  }
  return grams
}

// 这个义项算不算课本义：和词频表里任一中文释义有共同的二字组（单字释义要求整字出现）。
export function senseMatchesCurriculum(glossZh, meanings) {
  const gloss = String(glossZh ?? '').replace(/\s+/gu, '')
  if (!gloss) return true
  const glossGrams = hanGrams(gloss)
  for (const meaning of meanings) {
    const grams = hanGrams(meaning)
    if (grams.size === 0) continue
    for (const gram of grams) {
      if (gram.length === 1 ? gloss.includes(gram) : glossGrams.has(gram)) return true
    }
  }
  return false
}

// ---- 偏移：索引里是句内 code point，前端加粗用 UTF-16 ----

function utf16Offset(text, codePoints) {
  let units = 0
  let seen = 0
  for (const char of text) {
    if (seen >= codePoints) break
    units += char.length
    seen += 1
  }
  return units
}

function sentenceOf(block, sentenceNo) {
  const sentence = sentencesByRule(block?.text ?? '', block?.sentenceRule)[sentenceNo - 1]
  return sentence ? sentence.text : null
}

// 完形、七选五、语法填空正文里的空号：底座的块里是「__45__」，git 旧数据里有时是裸数字「making my 45 seem small」，
// 裸数字统一换成「__45__」（老师讲评按题号说）。13.1-mile 这种小数不动。
const BLANK_GROUPS = new Set(['cloze', 'sevenChoices', 'grammarFill'])
const blankMark = number => `__${number}__`
export function markBlanks(example, blankNumbers) {
  if (!example || !blankNumbers?.size) return example
  let { text } = example
  let ranges = example.ranges.map(range => [...range])
  const pattern = /(^|[\s(“"'‘])(\d{1,2})(?=$|[\s,;:!?)”"'’]|\.(?!\d))/gu
  const edits = []
  for (const match of text.matchAll(pattern)) {
    if (!blankNumbers.has(Number(match[2]))) continue
    edits.push({ at: match.index + match[1].length, length: match[2].length })
  }
  for (const edit of edits.reverse()) {
    const mark = blankMark(text.slice(edit.at, edit.at + edit.length))
    text = `${text.slice(0, edit.at)}${mark}${text.slice(edit.at + edit.length)}`
    const delta = mark.length - edit.length
    ranges = ranges.map(([start, end]) => [start >= edit.at + edit.length ? start + delta : start,
      end >= edit.at + edit.length ? end + delta : end])
  }
  return { text, ranges }
}

// 考点词的例句：这道题的空所在那一句。有答案时把答案填回空里加粗（「making my **dreams** seem small」），
// 没答案时只加粗空号。语法填空的提示词「(engineer)」留在句子里。
export function blankExample(blocks, groupId, number, fill = null) {
  if (!number) return null
  // 先在整组里找「__41__」，找不到再退回裸数字（git 旧数据），免得把正文里的「ran 41 miles」当成空。
  return blankIn(blocks, groupId, number, fill, new RegExp(`(^|[^\\d_])(_+${number}_+)(?![\\d_])`, 'u'))
    ?? blankIn(blocks, groupId, number, fill, new RegExp(`(^|[^\\d_.])(${number})(?=\\s)`, 'u'))
}

function blankIn(blocks, groupId, number, fill, marker) {
  for (const block of blocks) {
    if (block.groupId !== groupId || block.blockKind !== 'paragraph') continue
    const sentences = sentencesByRule(block.text ?? '', block.sentenceRule)
    for (let index = 0; index < sentences.length; index += 1) {
      const raw = sentences[index].text.trim()
      const match = marker.exec(raw)
      if (!match) continue
      const at = match.index + match[1].length
      const shown = fill ?? blankMark(number)
      return {
        text: `${raw.slice(0, at)}${shown}${raw.slice(at + match[2].length)}`,
        ranges: [[at, at + shown.length]],
        block,
        sentence: index + 1,
      }
    }
  }
  return null
}

// 把一处命中转成「原句 + 加粗范围」；偏移对不上就在句子里找词形，还找不到就不加粗。
const isErrorTask = row => row.groupType === 'errorCorrection'
const NO_SENTENCE = { text: '', ranges: [] }

function exampleFor(row, sentenceText) {
  if (!sentenceText) return null
  const trimmed = sentenceText.trimStart()
  const text = trimmed.trimEnd()
  // 选项、答案本身只有这个词，不算例句。
  if (text.toLowerCase() === String(row.surface).toLowerCase()) return null
  let start = utf16Offset(trimmed, row.start)
  let end = utf16Offset(trimmed, row.end)
  if (text.slice(start, end).toLowerCase() !== String(row.surface).toLowerCase()) {
    const found = text.toLowerCase().indexOf(String(row.surface).toLowerCase())
    if (found >= 0) {
      start = found
      end = found + row.surface.length
    } else {
      start = end = 0
    }
  }
  return { text, ranges: end > start ? [[start, end]] : [] }
}

function questionNumber(questionId, numbers) {
  if (!questionId) return null
  const bare = String(questionId).split('#')[0]
  if (numbers?.has(bare)) return numbers.get(bare)
  const tail = /:(\d+)$/.exec(bare)?.[1]
  return tail ? Number(tail) : null
}

function locationLabel(row, numbers) {
  const section = sectionLabel(row.groupId) ?? ''
  const number = questionNumber(row.questionId, numbers)
  if (number && row.blockKind !== 'paragraph') {
    return `${section} 第 ${number} 题${row.optionLabel ? ` ${row.optionLabel} 项` : ''}`.trim()
  }
  return section
}

// ---- 题面事实：题号、语法填空提示词（screen consumption 里不含答案）----

export function consumptionFacts(consumption) {
  const numbers = new Map()
  const prompts = []
  const grammarQuestions = new Map()
  const groupNumbers = new Map()
  const addGroupNumber = (groupId, number) => {
    if (!groupId) return
    if (!groupNumbers.has(groupId)) groupNumbers.set(groupId, new Set())
    groupNumbers.get(groupId).add(number)
  }
  const visit = (node, groupId) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) visit(item, groupId)
      return
    }
    const scope = typeof node.groupId === 'string' ? node.groupId : groupId
    if (Array.isArray(node.numbering)) {
      for (const item of node.numbering) {
        if (item?.questionId && Number.isInteger(item.number)) {
          numbers.set(item.questionId, item.number)
          addGroupNumber(scope, item.number)
        }
      }
      if (node.familyContractId === 'grammar-fill' && scope) {
        grammarQuestions.set(scope, node.numbering.map(item => item?.questionId).filter(Boolean))
      }
    }
    if (Array.isArray(node.blanks)) {
      for (const blank of node.blanks) {
        if (blank?.questionId && typeof blank.prompt === 'string' && blank.prompt.trim()) {
          prompts.push({ questionId: blank.questionId, groupId: scope, prompt: blank.prompt.trim() })
        }
      }
    }
    if (typeof node.questionId === 'string' && Number.isInteger(node.number)) {
      numbers.set(node.questionId, node.number)
      addGroupNumber(scope, node.number)
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') visit(value, scope)
    }
  }
  visit(consumption?.selections, null)
  const seen = new Set()
  return {
    numbers,
    grammarQuestions,
    groupNumbers,
    prompts: prompts.filter(item => !seen.has(item.questionId) && seen.add(item.questionId)),
  }
}

// ---- 兜底：git 旧数据 → 接口 v1 的形状 ----

const GROUP_TYPES = [
  [/:reading-[a-d]$/i, 'reading'],
  [/:cloze$/, 'cloze'],
  [/:grammar-fill$/, 'grammarFill'],
  [/:seven-choices$/, 'sevenChoices'],
  [/:listening[.:]/, 'listening'],
  [/:writing-short-error-correction$/, 'errorCorrection'],
  [/:writing-/, 'writing'],
]
export function groupTypeOf(groupId) {
  return GROUP_TYPES.find(([pattern]) => pattern.test(String(groupId)))?.[1] ?? 'other'
}

function leafKey(stream, leaf) {
  if (leaf.kind === 'option') {
    const [, questionId, label] = /^(.*):([A-Z])$/.exec(leaf.id) ?? []
    return questionId ? { questionId: `${questionId}#option=${label}`, blockKind: 'option', optionLabel: label } : null
  }
  if (leaf.kind === 'option-bank') return { questionId: `option-bank:${leaf.id}`, blockKind: 'bank', optionLabel: leaf.id }
  if (leaf.kind === 'paragraph') return { paragraphId: leaf.id, blockKind: 'paragraph' }
  return { questionId: leaf.id, blockKind: 'stem' }
}

// officialAnswers：发布记录里的答案（questionId → 'C' 或语法填空的词形），只在 answers 为真时传进来。
export const legacyPaperOccurrences = input => runStepsSync(legacyPaperOccurrencesSteps(input))

// streams：selectionStreamSteps 的结果，已经算过就传进来，不重投影。
function* legacyPaperOccurrencesSteps({ paperId, rows, consumption, streams = null, answers = false, officialAnswers = null,
  findId = () => null, paperTitle = null, versionName = null }) {
  if (!rows) return null
  const facts = consumptionFacts(consumption)
  const answerOf = questionId => (answers ? officialAnswers?.[questionId] ?? null : null)
  const blocks = new Map()
  for (const stream of streams ?? (yield* selectionStreamSteps(consumption))) {
    if (!stream.groupId) continue
    for (const leaf of stream.leaves) {
      const key = leafKey(stream, leaf)
      if (!key) continue
      const id = key.paragraphId ?? key.questionId
      blocks.set(JSON.stringify([stream.groupId, id]), {
        blockKey: JSON.stringify([stream.groupId, id]),
        groupId: stream.groupId,
        groupType: groupTypeOf(stream.groupId),
        ...key,
        text: stream.text.slice(leaf.start, leaf.end),
      })
    }
  }
  const tier = /^paper-gaokao-/.test(paperId) ? 'gaokao' : 'mock'
  const year = Number(/-(20\d\d)(?=-|$)/.exec(paperId)?.[1]) || null
  // 语法填空答案原文也做成 answer 块（和底座同口径），答案没认成词条时考点里照样能写出来。
  if (answers && officialAnswers) {
    for (const [groupId, questionIds] of facts.grammarQuestions) {
      for (const questionId of questionIds) {
        const answer = String(answerOf(questionId) ?? '').trim()
        if (!answer) continue
        const blockKey = JSON.stringify([groupId, questionId])
        blocks.set(blockKey, { blockKey, groupId, groupType: 'grammarFill', blockKind: 'answer', questionId, text: answer })
      }
    }
  }
  yield 'legacy:blocks'
  const placed = rows.map((row) => {
    const id = row.paragraphId ?? row.questionId
    const block = blocks.get(JSON.stringify([row.groupId, id]))
    const optionLabel = /#option=([A-Z])$/.exec(row.questionId ?? '')?.[1]
      ?? (/^option-bank:([A-Z])$/.exec(row.questionId ?? '')?.[1] ?? null)
    const blockKind = block?.blockKind ?? (row.paragraphId ? 'paragraph' : optionLabel ? 'option' : 'stem')
    const bareQuestion = row.questionId?.split('#')[0]
    return {
      entryId: row.entryId,
      senseId: row.senseId ?? null,
      senseSource: row.senseId ? 'legacy' : null,
      surface: row.surface,
      blockKey: JSON.stringify([row.groupId, id]),
      groupId: row.groupId,
      groupType: groupTypeOf(row.groupId),
      blockKind,
      paragraphId: row.paragraphId ?? null,
      questionId: row.questionId ?? null,
      optionLabel,
      sentence: row.sentence,
      start: row.start,
      end: row.end,
      sentenceText: row.sentenceText ?? null,
      role: blockKind === 'paragraph' ? 'passage' : blockKind === 'option' || blockKind === 'bank' ? 'option' : 'stem',
      isCorrect: answers && blockKind === 'option' && answerOf(bareQuestion) != null
        ? String(answerOf(bareQuestion)).trim().toUpperCase() === optionLabel : null,
      ambiguous: false,
    }
  })
  yield 'legacy:rows'
  return {
    paper: { paperId, versionName, tier, year, title: paperTitle,
      shortTitle: paperTitle ? shortPaperTitle(paperId, paperTitle) : null, visibility: null },
    blocks: [...blocks.values()],
    rows: [...placed, ...grammarAnswerRows(), ...clozeAnswerRows()],
  }

  // 完形填空的正确选项：git 旧数据只存了判过义的词（多数选项不在里面），按发布记录的答案从选项原文补一行。
  function clozeAnswerRows() {
    if (!answers || !officialAnswers) return []
    const indexed = new Set(rows.map(row => row.questionId))
    const out = []
    for (const block of blocks.values()) {
      if (block.groupType !== 'cloze' || block.blockKind !== 'option' || indexed.has(block.questionId)) continue
      const bareQuestion = block.questionId.split('#')[0]
      if (String(answerOf(bareQuestion) ?? '').trim().toUpperCase() !== block.optionLabel) continue
      const text = block.text.trim()
      if (!/^[A-Za-z][A-Za-z' -]*$/u.test(text)) continue
      const entryId = findId(text) ?? findId(text.toLowerCase())
      if (!entryId) continue
      out.push({ entryId, senseId: null, senseSource: null, surface: text, blockKey: block.blockKey,
        groupId: block.groupId, groupType: 'cloze', blockKind: 'option', paragraphId: null, questionId: block.questionId,
        optionLabel: block.optionLabel, sentence: 1, start: 0, end: [...text].length, sentenceText: text,
        role: 'option', isCorrect: true, ambiguous: false })
    }
    return out
  }

  // 语法填空的文字答案：git 旧数据里没有，按发布记录的答案补成 role answer 的行（接口 v1 同口径）。
  function grammarAnswerRows() {
    if (!answers || !officialAnswers) return []
    const out = []
    for (const [groupId, questionIds] of facts.grammarQuestions) {
      for (const questionId of questionIds) {
        const answer = String(answerOf(questionId) ?? '').trim()
        if (!/^[A-Za-z][A-Za-z' -]*$/u.test(answer)) continue
        const entryId = findId(answer) ?? findId(answer.toLowerCase())
        if (!entryId) continue
        out.push({ entryId, senseId: null, senseSource: null, surface: answer, blockKey: JSON.stringify([groupId, questionId]),
          groupId, groupType: 'grammarFill', blockKind: 'answer', paragraphId: null, questionId, optionLabel: null,
          sentence: 1, start: 0, end: [...answer].length, sentenceText: answer, role: 'answer', isCorrect: null, ambiguous: false })
      }
    }
    return out
  }
}

// ---- 筛词 ----

function isBasicPhrase(entry, curriculum, thresholds) {
  if ((entry.counts?.gaokao ?? 0) < thresholds.basicPhraseMinGaokao) return false
  const tokens = entry.pattern?.tokens ?? String(entry.headword).split(/\s+/u)
  const words = tokens.map(token => String(token).toLowerCase()).filter(token => /^[a-z]+$/u.test(token)
    && !['sb', 'sth', 'one', "one's", 'do'].includes(token))
  return words.length > 0 && words.every(word => curriculum.get(word)?.level === 'initial')
}

function senseOf(entry, senseId) {
  return senseId ? entry.senses?.find(sense => sense.senseId === senseId) ?? null : null
}

function primaryGloss(entry) {
  const sense = entry.senses?.find(item => !item.folded) ?? entry.senses?.[0]
  return sense ? { pos: sense.pos ?? '', glossZh: sense.glossZh ?? '' } : null
}

function rowOrder(a, b) {
  return a.order - b.order
}

// ---- 超纲词跟着词汇报告走（BUB-634）----
// 报告判完的篇，正文里只有报告标红的词算超纲，这里不另写规则；猜词题考的、文中下了定义或注释过的，正文和同一题组的题干、选项都不列。
// 题干、选项和听力报告不判：判断表归在课标内的去掉，其余照旧。没判完的篇、整份没判的卷全照旧（返回 null）。

const paragraphKey = (groupId, paragraphId, blockHash) => JSON.stringify([groupId, paragraphId ?? null, blockHash ?? null])

export function reportOffSyllabus(report, occurrences, tables = sharedVocabTables(REPO_ROOT)) {
  if (!report?.passages?.some(passage => passage.status === 'ready')) return null
  if (report.versionName !== occurrences?.paper?.versionName) return null
  const paragraphs = new Map(occurrences.blocks.filter(block => block.blockKind === 'paragraph')
    .map(block => [paragraphKey(block.groupId, block.paragraphId, block.blockHash), block]))
  const judged = new Set()
  const unfinished = new Set()
  const off = []
  for (const passage of report.passages) {
    if (passage.status !== 'ready') { unfinished.add(passage.groupId); continue }
    const blocks = passage.blocks.map(block => paragraphs.get(paragraphKey(passage.groupId, block.paragraphId, block.blockHash)))
    // 报告和出现行不是同一版正文：位置对不上，整份照旧。
    if (blocks.some(block => !block)) return null
    for (const block of blocks) judged.add(block.blockKey)
    for (const token of passage.tokens) {
      if (token.class !== 'off') continue
      const block = blocks[token.block]
      const lead = token.sentenceStart ?? 0
      off.push({ surface: token.word, blockKey: block.blockKey, groupId: block.groupId, groupType: block.groupType, blockKind: 'paragraph',
        paragraphId: block.paragraphId ?? null, questionId: null, optionLabel: null, sentence: token.sentence ?? 1, sentenceStart: lead,
        start: token.start - lead, end: token.end - lead, role: 'passage', isCorrect: null, senseId: null, senseSource: null, ambiguous: false })
    }
  }
  const offAt = new Map()
  for (const row of off) offAt.set(row.blockKey, [...offAt.get(row.blockKey) ?? [], row])
  const covers = (row, spot) => row.sentenceStart + row.start <= spot.sentenceStart + spot.start && row.sentenceStart + row.end >= spot.sentenceStart + spot.end
  return {
    off, covers,
    inJudged: row => judged.has(row.blockKey),
    isOff: row => (offAt.get(row.blockKey) ?? []).some(spot => covers(row, spot)),
    /** 一个词的几处里，正文外还算超纲的：knownBefore = 按旧口径本来就不算。 */
    outside(rows, knownBefore = false) {
      if (knownBefore) return []
      const cleared = new Set(rows.filter(row => judged.has(row.blockKey)).map(row => row.groupId))
      return rows.filter(row => !judged.has(row.blockKey) && !cleared.has(row.groupId) && (unfinished.has(row.groupId) || !onSyllabus(tables, String(row.surface))))
    },
  }
}

export function buildPaperVocabulary(input) {
  return runStepsSync(buildPaperVocabularySteps(input))
}

// 分步：每 yield 一次，主线程上可以让出一次（BUB-554）。
const STEP_ENTRIES = 50
export function* buildPaperVocabularySteps({
  occurrences,
  facts = { numbers: new Map(), prompts: [] },
  entryById,
  findId = () => null,
  isOffSyllabus = entryId => entryById(entryId)?.indexTier === 'offSyllabus',
  curriculum = sharedCurriculumIndex(),
  familiarity = sharedSenseFamiliarity(),
  statsFor = null,
  answers = false,
  source = 'index',
  thresholds = PAPER_VOCABULARY_THRESHOLDS,
  // reportOffSyllabus 的结果；null = 这份卷照旧口径。
  offSyllabus = null,
}) {
  if (!occurrences) return null
  // 卷面顺序：块在 blocks 里的先后（底座按 ordinal 排好）；答案行不在块里，用同一题组第一块的位置。
  const blockIndex = new Map(occurrences.blocks.map((block, index) => [block.blockKey, index]))
  const groupIndex = new Map()
  occurrences.blocks.forEach((block, index) => { if (!groupIndex.has(block.groupId)) groupIndex.set(block.groupId, index) })
  const positionOf = row => (blockIndex.get(row.blockKey) ?? groupIndex.get(row.groupId) ?? occurrences.blocks.length) * 100_000
    + (row.sentence ?? 0) * 1_000 + Math.min(row.start ?? 0, 999)
  const blockByKey = new Map(occurrences.blocks.map(block => [block.blockKey, block]))
  const sentenceText = row => row.sentenceText
    ?? sentenceOf(blockByKey.get(row.blockKey), row.sentence)
  const byEntry = new Map()
  // 升了词条的超纲词（indexTier offSyllabus，BUB-596）仍按「超纲词」那套口径收：大写开头、被短语盖住的照旧不列；
  // 有词条的按词条的档算，不再按构词法拆。glow/glowing 两边都作候选、候选全是超纲词时只有一个词条能选，取词头就是这个写法的那条，不因歧义整个漏掉。
  const strayRows = new Set(strayWords(occurrences, { findId, entryById, isOffSyllabus, curriculum, thresholds, answers }).offSyllabusRows)
  const picked = pickOffSyllabusCandidates(occurrences.rows, { isOffSyllabus, entryById })
  yield 'build:rows'
  const offSyllabusListed = new Set([...strayRows].filter(row => !row.ambiguous || picked.has(row)).map(row => row.entryId))
  occurrences.rows.forEach((row, order) => {
    if (row.ambiguous && !picked.has(row)) return
    const counted = !isOffSyllabus(row.entryId) || strayRows.has(row)
    if (!answers && (row.role === 'answer' || row.isCorrect != null)) {
      // 没有看答案的权限时，答案派生的信息一律丢掉（底座按 viewer 也不会给，这里再挡一道）。
      if (row.role === 'answer') return
      row = { ...row, isCorrect: null }
    }
    if (!byEntry.has(row.entryId)) byEntry.set(row.entryId, [])
    byEntry.get(row.entryId).push({ ...row, order, counted })
  })

  const listed = entry => curriculum.has(String(entry.headword).toLowerCase()) || (entry.lists ?? []).length > 0
  // 报告标红的每一处挂到它的词条上（有释义、有音标）；没有词条的留给下面的「词典里没有的词」。
  const offWithoutEntry = []
  if (offSyllabus) {
    const usable = id => { const entry = id ? entryById(id) : null; return entry && entry.kind !== 'phrase' && !listed(entry) }
    const rowsAt = new Map()
    for (const row of occurrences.rows) if (offSyllabus.inJudged(row)) rowsAt.set(row.blockKey, [...rowsAt.get(row.blockKey) ?? [], row])
    for (const spot of offSyllabus.off) {
      const here = (rowsAt.get(spot.blockKey) ?? []).filter(row => usable(row.entryId) && offSyllabus.covers(row, spot))
      if (here.some(row => !row.ambiguous || picked.has(row))) continue
      const entryId = here[0]?.entryId ?? [findId(spot.surface.toLowerCase())].find(usable)
      if (!entryId) { offWithoutEntry.push(spot); continue }
      if (!byEntry.has(entryId)) byEntry.set(entryId, [])
      byEntry.get(entryId).push({ ...spot, entryId, order: occurrences.rows.length, counted: true })
    }
    // 升了词条的超纲词和没有词条的同一口径：判完的篇只数报告标红的，别处照旧规则数过再去掉课标内的。
    for (const [entryId, rows] of byEntry) {
      if (!isOffSyllabus(entryId)) continue
      const kept = new Set([...rows.filter(offSyllabus.isOff), ...offSyllabus.outside(rows.filter(row => row.counted))])
      for (const row of rows) row.counted = kept.has(row)
    }
  }

  yield 'build:entries'
  // 语法填空的答案原文（块类型 answer，只在能看答案时才有）。
  const answerText = new Map(answers ? occurrences.blocks.filter(block => block.blockKind === 'answer' && block.questionId)
    .map(block => [String(block.questionId).split('#')[0], String(block.text ?? '').trim()]) : [])

  // 正确选项本身是个短语（turned to）时，只列短语，不再把 turn、to 单列成完形考点。
  const phraseAnswerBlocks = new Set()
  for (const rows of byEntry.values()) {
    for (const row of rows) {
      if (row.isCorrect === true && entryById(row.entryId)?.kind === 'phrase') phraseAnswerBlocks.add(row.blockKey)
    }
  }

  // 语法填空的提示词（题面可见，不算答案）：observe → 第 61 题。
  const promptsByEntry = new Map()
  for (const prompt of facts.prompts ?? []) {
    const entryId = findId(prompt.prompt)
    if (!entryId) continue
    if (!promptsByEntry.has(entryId)) promptsByEntry.set(entryId, [])
    promptsByEntry.get(entryId).push(prompt)
  }
  for (const entryId of promptsByEntry.keys()) if (!byEntry.has(entryId)) byEntry.set(entryId, [])

  const stats = {}
  if (statsFor) {
    const ids = [...byEntry.keys()]
    for (let at = 0; at < ids.length; at += STEP_ENTRIES) {
      yield 'build:entries'
      Object.assign(stats, statsFor(ids.slice(at, at + STEP_ENTRIES)))
    }
  }
  const items = []
  let entriesDone = 0
  for (const [entryId, rows] of byEntry) {
    if (entriesDone++ % STEP_ENTRIES === 0) yield 'build:entries'
    const entry = entryById(entryId)
    if (!entry) continue
    rows.sort(rowOrder)
    const kind = entry.kind === 'phrase' ? 'phrase' : 'word'
    const curriculumItem = kind === 'word' ? curriculum.get(String(entry.headword).toLowerCase()) ?? null : null
    const inCurriculumList = kind === 'word' && (Boolean(curriculumItem) || (entry.lists ?? []).length > 0)
    // 课标只收了派生词的词根（curriculumRoot，contribute ← contribution）：升词条前按 rootOfListed 算认识、不进词表，
    // 升了词条也一样，不算超纲、不算低频（BUB-518，规划线程 12-16 定）。
    // 由课标词派生、合成的常用词升的词条（indexTier，BUB-518 12-17）同一口径：算已知。
    const offTier = kind === 'word' && isOffSyllabus(entryId)
    const curriculumRoot = kind === 'word' && (entry.curriculumRoot === true || knownTier(entry))
    const categories = new Set()
    if (kind === 'phrase' && !isBasicPhrase(entry, curriculum, thresholds)) categories.add('phrase')
    const beyondList = kind === 'word' && (entry.outOfSyllabus === true || !inCurriculumList)
    if (offSyllabus && beyondList) {
      const prompts = (promptsByEntry.get(entryId) ?? []).map(prompt => ({ groupId: prompt.groupId, surface: prompt.prompt }))
      if (offTier ? rows.some(row => row.counted) : rows.some(offSyllabus.isOff) || offSyllabus.outside([...rows, ...prompts], curriculumRoot).length) categories.add('outOfSyllabus')
    } else if (curriculumRoot) { /* 已知词，只看下面的考点 */ }
    else if (offTier) { if (offSyllabusListed.has(entryId)) categories.add('outOfSyllabus') }
    else if (beyondList) categories.add('outOfSyllabus')
    else if (kind === 'word' && (!curriculumItem
      || (curriculumItem.stage === 'low' && curriculumItem.level !== 'initial'))) categories.add('lowFrequency')

    let newSense = null
    if (kind === 'word' && curriculumItem && curriculumItem.stage !== 'low') {
      for (const row of rows) {
        if (row.role === 'answer') continue
        const sense = senseOf(entry, row.senseId)
        // 这一处已经判到这个义，不看词条文件里写死的收起标记（BUB-552）。
        if (!sense) continue
        if (familiarity.get(sense.senseId) === 'new') {
          // 短文改错那一处的句子不能当例句：先记着，后面有正常的句子就换。
          if (!newSense || !isErrorTask(row)) newSense = { row, sense }
          if (!isErrorTask(row)) break
        }
      }
      if (newSense) categories.add('newSense')
    }

    const keywords = []
    if (answers) {
      for (const row of rows) {
        if (row.groupType === 'cloze' && row.role === 'option' && row.isCorrect === true
          && (kind === 'phrase' || !phraseAnswerBlocks.has(row.blockKey))) {
          // 考点写整个选项（turned to），不只写这个词。
          const option = (blockByKey.get(row.blockKey)?.text ?? row.sentenceText ?? row.surface).trim()
          keywords.push({ kind: 'cloze', number: questionNumber(row.questionId, facts.numbers), surface: option, prompt: null, row })
        }
        if (row.groupType === 'grammarFill' && row.role === 'answer') {
          const prompt = (facts.prompts ?? []).find(item => item.questionId === String(row.questionId).split('#')[0])
          keywords.push({ kind: 'grammarFill', number: questionNumber(row.questionId, facts.numbers),
            surface: row.surface, prompt: prompt?.prompt ?? null, row })
        }
      }
    }
    for (const prompt of promptsByEntry.get(entryId) ?? []) {
      const number = questionNumber(prompt.questionId, facts.numbers)
      if (keywords.some(item => item.kind === 'grammarFill' && item.number === number)) continue
      // 答案没认成词条（to give、functional）时，答案块里的原文照样能写进考点。
      const answer = answers ? answerText.get(prompt.questionId) : null
      keywords.push(answer
        ? { kind: 'grammarFill', number, prompt: prompt.prompt, surface: answer, row: null, groupId: prompt.groupId }
        : { kind: 'grammarFillPrompt', number, prompt: prompt.prompt, surface: prompt.prompt, row: null, groupId: prompt.groupId })
    }
    if (keywords.some(item => item.kind === 'cloze')) categories.add('cloze')
    if (keywords.some(item => item.kind !== 'cloze')) categories.add('grammar')
    if (categories.size === 0) continue

    // 例句：熟词生义用生义那一处；考点词用题里那一处；其余用正文里第一处（正文优先于选项、题干）。
    // 短文改错的原句是故意写错的，不当例句：别处有就用别处的；只有它时不给句子（text 为空），出处照给，点了能回到卷面。
    const passageRow = rows.find(row => row.role === 'passage' && !isErrorTask(row))
      ?? rows.find(row => row.role !== 'answer' && !isErrorTask(row)) ?? rows.find(row => row.role !== 'answer') ?? null
    const exampleRow = newSense?.row ?? passageRow ?? keywords.find(item => item.row)?.row ?? null
    // 主类是完形、语法填空考点的：例句用那道题的空所在的句子，有答案就填回去。
    const primary = PAPER_VOCABULARY_CATEGORIES.find(category => categories.has(category))
    const keyword = primary === 'cloze' || primary === 'grammar'
      ? keywords.find(item => (primary === 'cloze') === (item.kind === 'cloze')) : null
    const keywordGroup = keyword?.row?.groupId ?? keyword?.groupId
    const blank = keyword ? blankExample(occurrences.blocks, keywordGroup, keyword.number,
      keyword.kind === 'grammarFillPrompt' ? null : keyword.surface) : null
    // 找不到原句（旧数据缺句子）就不给例句，页面只显示释义。
    const exampleText = blank ? { text: blank.text, ranges: blank.ranges }
      : exampleRow && isErrorTask(exampleRow) ? NO_SENTENCE : exampleRow ? markBlanks(exampleFor(exampleRow, sentenceText(exampleRow)),
        BLANK_GROUPS.has(exampleRow.groupType) ? facts.groupNumbers?.get(exampleRow.groupId) : null) : null
    const exampleAt = blank ? {
      groupId: blank.block.groupId, paragraphId: blank.block.paragraphId ?? null, questionId: null, sentence: blank.sentence,
      label: `${sectionLabel(blank.block.groupId) ?? ''} 第 ${keyword.number} 题`.trim(),
    } : exampleRow ? {
      groupId: exampleRow.groupId, paragraphId: exampleRow.paragraphId ?? null, questionId: exampleRow.questionId ?? null,
      sentence: exampleRow.sentence, label: locationLabel(exampleRow, facts.numbers),
    } : null
    const functionWord = kind === 'word' && isFunctionWord(curriculumItem)
    const junior = curriculumItem?.level === 'initial'
    // 语法填空考的是词形：释义只取答案形在本句判过的义项，没判过就不给，不拿词条第一义顶上（close ≠ closed）。
    const grammarPrimary = primary === 'grammar'
    const exampleSense = grammarPrimary ? senseOf(entry, keyword?.row?.senseId)
      : senseOf(entry, exampleRow?.senseId) ?? (newSense?.sense ?? null)
    const fallback = grammarPrimary ? null : primaryGloss(entry)
    const entryStats = stats?.[entryId]
    // 音标跟意思走：先给页面上那条释义的；这份卷里别处的意思读音不同，也列出来，各带一条释义（BUB-781）。
    const usedSenses = [newSense?.sense.senseId, exampleSense?.senseId, ...rows.map(row => row.senseId)].filter(Boolean)
    const readings = pronunciationsFor(entry, usedSenses, rows.map(row => row.surface))
    const readingGloss = ({ pronunciationId }) => {
      const sense = (usedSenses.length ? usedSenses.map(id => senseOf(entry, id)) : (entry.senses ?? []).filter(item => !item.folded))
        .find(item => item?.pronunciationId === pronunciationId)
      return sense && (exampleSense || fallback) ? { gloss: { pos: sense.pos ?? '', glossZh: sense.glossZh ?? '', senseId: sense.senseId } } : {}
    }
    items.push({
      entryId,
      headword: entry.headword,
      kind,
      ipa: readings[0]?.ipa ?? null,
      audio: readings.length ? shownAudio(readings[0]) : shownAudio({ audio: entry.audio }),
      ...(readings.length > 1 ? { readings: readings.map(item => ({ ipa: item.ipa, label: item.label, audio: shownAudio(item), ...readingGloss(item) })) } : {}),
      categories: PAPER_VOCABULARY_CATEGORIES.filter(category => categories.has(category)),
      stage: curriculumItem?.stage ?? null,
      level: curriculumItem?.level ?? null,
      gloss: exampleSense
        ? { pos: exampleSense.pos ?? '', glossZh: exampleSense.glossZh ?? '', senseId: exampleSense.senseId }
        : fallback ? { ...fallback, senseId: null } : null,
      curriculumMeanings: curriculumItem?.meanings ?? [],
      newSense: newSense
        ? { senseId: newSense.sense.senseId, pos: newSense.sense.pos ?? '', glossZh: newSense.sense.glossZh ?? '',
          counts: { gaokao: newSense.sense.counts?.gaokao ?? 0, mock: newSense.sense.counts?.mock ?? 0 } }
        : null,
      keywords: keywords.map(({ row, groupId, ...keyword }) => keyword),
      // 超纲词只数「超纲词」口径里的那几处（句首大写、被短语盖住的不数），升词条前后次数一样。
      hits: rows.filter(row => row.role !== 'answer' && (row.counted || !categories.has('outOfSyllabus'))).length,
      functionWord,
      // 默认勾不勾、能不能进听写：虚词不勾；初中词只在熟词生义里勾（要讲的是新意思）；听写只收课标里的非虚词、非初中词。
      // 熟词生义一律勾（进这一节就是因为义项不寻常，between 也是），但听写仍排除虚词和初中词。
      defaultSelected: categories.has('newSense') || (!functionWord && !junior),
      dictation: kind === 'word' && Boolean(curriculumItem) && !functionWord && !junior,
      position: blank ? positionOf({ blockKey: blank.block.blockKey, sentence: blank.sentence, start: keyword.number })
        : Math.min(...rows.map(positionOf), ...keywords.map(item => questionPosition(item.number))),
      papers: entryStats?.papers ?? null,
      counts: {
        gaokao: entryStats?.gaokao ?? entry.counts?.gaokao ?? 0,
        mock: entryStats?.mock ?? entry.counts?.mock ?? 0,
      },
      example: exampleText && exampleAt ? { ...exampleText, ...exampleAt } : null,
    })
  }
  yield 'build:entries'
  items.push(...strayItems(occurrences, { findId, entryById, isOffSyllabus, curriculum, thresholds, sentenceText, facts, positionOf, answers, offSyllabus, offWithoutEntry }))

  // 没有正文行的语法填空提示词：按题号排在它那一组的位置。
  function questionPosition(number) {
    return number ? (occurrences.blocks.length + 1) * 100_000 + number : Number.MAX_SAFE_INTEGER
  }

  // 默认按卷面顺序（老师顺着卷子讲评）；前端可以切成按真题频次。
  items.sort((a, b) => a.position - b.position || a.headword.localeCompare(b.headword, 'en'))
  const counts = Object.fromEntries(PAPER_VOCABULARY_CATEGORIES.map(category =>
    [category, items.filter(item => item.categories.includes(category)).length]))
  return {
    schema: PAPER_VOCABULARY_SCHEMA,
    ruleVersion: PAPER_VOCABULARY_RULE_VERSION,
    source,
    answersIncluded: Boolean(answers),
    paper: occurrences.paper,
    counts,
    items,
  }
}

// ---- 超纲词：卷面上词典里没有的词（底座 stray_word）----

// 课标把规则派生词、合成词算在词表里：去掉屈折和常见派生词缀、拆开合成词后能查到的，不算超纲
// （users、researchers、historical、home-grown、raincoat）。
const STRAY_SUFFIXES = [
  ['ies', 'y'], ['ied', 'y'], ['ier', 'y'], ['iest', 'y'], ['ily', 'y'], ['iness', 'y'], ['iful', 'y'],
  ['ing', ''], ['ing', 'e'], ['ed', ''], ['ed', 'e'], ['es', ''], ['s', ''], ['ly', ''], ['ally', ''], ['ically', 'ic'],
  ['ers', ''], ['ers', 'e'], ['er', ''], ['er', 'e'], ['est', ''], ['ness', ''], ['ments', ''], ['ment', ''],
  ['ful', ''], ['less', ''], ['al', ''], ['al', 'e'], ['ical', 'y'], ['ical', 'ic'], ['ation', 'e'], ['ation', ''],
  ['ations', 'e'], ['ion', 'e'], ['ion', ''], ['ions', 'e'], ['ions', ''], ['ity', ''], ['ity', 'e'], ['ive', 'e'],
  ['ive', ''], ['ative', 'e'], ['able', ''], ['able', 'e'], ['ably', 'e'], ['ably', ''], ['ible', 'e'], ['ance', ''],
  ['ance', 'e'], ['ence', 'ent'], ['ency', 'ent'], ['ist', ''], ['ist', 'y'], ['ists', 'y'], ['ists', ''], ['ize', ''],
  ['ise', ''], ['izing', ''], ['ized', ''], ['ship', ''], ['hood', ''], ['ward', ''], ['wards', ''], ['ic', 'y'],
  ['al', 'ary'], ['y', ''], ['y', 'e'], ['en', ''], ['th', ''], ['ee', ''], ['ess', ''], ['age', ''], ['age', 'e'],
  ['ihood', 'y'], ['hood', ''],
]
const STRAY_PREFIXES = ['un', 'in', 'im', 'il', 'ir', 'dis', 're', 'over', 'out', 'under', 'multi', 'non', 'mis', 'pre',
  'co', 'self', 'inter', 'super', 'sub', 'up', 'down', 'on', 'off', 'mid', 'bi', 'tri']

function knownWordForm(word, lookup, depth = 0) {
  const { findId, isOffSyllabus = () => false, curriculum } = lookup
  // 超纲词升的词条不算认识：glow 有了词条，glowing 不因此从超纲词里消失。
  const listed = id => Boolean(id) && !isOffSyllabus(id)
  const known = candidate => candidate.length > 1 && (listed(findId(candidate)) || curriculum.has(candidate))
  if (known(word)) return true
  if (depth > 2) return false
  // 连字符合成词：每一段都认识。
  if (word.includes('-')) return word.split('-').every(part => part && knownWordForm(part, lookup, depth + 1))
  for (const [suffix, replacement] of STRAY_SUFFIXES) {
    if (!word.endsWith(suffix) || word.length - suffix.length + replacement.length < 3) continue
    const stem = word.slice(0, -suffix.length)
    if (knownWordForm(stem + replacement, lookup, depth + 1)) return true
    // 双写辅音：stopped → stop、bigger → big。
    if (/([b-df-hj-np-tv-z])\1$/u.test(stem) && known(stem.slice(0, -1))) return true
  }
  for (const prefix of STRAY_PREFIXES) {
    if (word.startsWith(prefix) && word.length - prefix.length >= 4
      && knownWordForm(word.slice(prefix.length), lookup, depth + 1)) return true
  }
  // 不带连字符的合成词：两半都是认识的词（每半至少 3 个字母）。
  for (let cut = 3; cut <= word.length - 3; cut += 1) {
    if (known(word.slice(0, cut)) && knownWordForm(word.slice(cut), lookup, depth + 1)) return true
  }
  return false
}

// 底座还没填 lemma 时的兜底：复数还原成原形（ridges → ridge、veterinarians → veterinarian）。
function singular(word) {
  if (/ies$/u.test(word) && word.length > 4) return `${word.slice(0, -3)}y`
  if (/(ss|us|is)$/u.test(word)) return word
  if (/(s|x|z|ch|sh)es$/u.test(word)) return word.slice(0, -2)
  if (/s$/u.test(word) && word.length > 3) return word.slice(0, -1)
  return word
}

// 卷面紧跟在词后面的中文括注（acupuncture（针灸））就是出题人给的释义。
const PAPER_GLOSS = /^\s*[（(]\s*([\p{Script=Han}][\p{Script=Han}，、；;·\s]{0,15})\s*[）)]/u
function paperGlossAfter(sentence, end) {
  return PAPER_GLOSS.exec(sentence.slice(end))?.[1]?.trim() ?? null
}

// 同一处写法的候选全是超纲词条时选一条：词头就是这个写法的优先，否则 entryId 最小的。
function pickOffSyllabusCandidates(rows, { isOffSyllabus, entryById }) {
  const spots = new Map()
  for (const row of rows) {
    if (!row.ambiguous) continue
    const key = `${row.blockKey}|${row.sentence}|${row.start}|${row.end}`
    if (!spots.has(key)) spots.set(key, [])
    spots.get(key).push(row)
  }
  const picked = new Set()
  for (const candidates of spots.values()) {
    if (!candidates.every(row => isOffSyllabus(row.entryId))) continue
    const own = candidates.find(row => String(entryById(row.entryId)?.headword).toLowerCase() === row.surface.toLowerCase())
    picked.add(own ?? candidates.reduce((a, b) => (a.entryId <= b.entryId ? a : b)))
  }
  return picked
}

// 卷面上的超纲词：byWord 是没有词条的（词 → 各处），offSyllabusRows 是升了词条、口径上仍该列的行。
function strayWords(occurrences, { findId, entryById, isOffSyllabus, curriculum, thresholds, answers, offSyllabus = null, offWithoutEntry = [] }) {
  const blocks = new Map(occurrences.blocks.map(block => [block.blockKey, block]))
  // 落在已匹配词条（多半是短语，如 according to）范围里的不算。
  const covered = new Map()
  for (const row of occurrences.rows) {
    if (isOffSyllabus(row.entryId)) continue
    const key = `${row.blockKey}|${row.sentence}`
    if (!covered.has(key)) covered.set(key, [])
    covered.get(key).push([row.start, row.end])
  }
  const byWord = new Map()
  const offSyllabusRows = []
  for (const stray of [...occurrences.strays ?? [], ...occurrences.rows.filter(row => isOffSyllabus(row.entryId))]) {
    const block = blocks.get(stray.blockKey)
    if (!block || (block.blockKind === 'answer' && !answers)) continue
    const surface = String(stray.surface ?? '')
    // 人名地名（大写开头）、缩写（带撇号）、带数字的都不算；句首大写的普通词会漏掉，宁缺勿滥。
    if (!/^[a-z][a-z-]*[a-z]$/u.test(surface)) continue
    if ((covered.get(`${stray.blockKey}|${stray.sentence}`) ?? []).some(([start, end]) => stray.start >= start && stray.end <= end)) continue
    const word = String((stray.entryId ? entryById(stray.entryId)?.headword : stray.lemma) || singular(String(stray.fold || surface).toLowerCase())).toLowerCase()
    if (word.length < thresholds.strayMinLength) continue
    // 有词条的看词条自己的标记，不再按词尾猜一遍：edition、colony 标着超纲，会被 edit、colonial 猜成已知（BUB-596）。
    if (stray.entryId) {
      offSyllabusRows.push(stray)
      continue
    }
    if (knownWordForm(word, { findId, isOffSyllabus, curriculum })) continue
    const row = {
      ...stray,
      groupId: stray.groupId ?? block.groupId,
      groupType: stray.groupType ?? block.groupType ?? groupTypeOf(block.groupId),
      blockKind: block.blockKind,
      paragraphId: stray.paragraphId ?? block.paragraphId ?? null,
      questionId: stray.questionId ?? block.questionId ?? null,
      optionLabel: stray.optionLabel ?? block.optionLabel ?? null,
      role: stray.role ?? (block.blockKind === 'paragraph' ? 'passage' : 'stem'),
    }
    if (!byWord.has(word)) byWord.set(word, [])
    byWord.get(word).push(row)
  }
  if (offSyllabus) {
    for (const [word, rows] of byWord) {
      const kept = offSyllabus.outside(rows)
      if (kept.length) byWord.set(word, kept)
      else byWord.delete(word)
    }
    // 报告标红、词典没有词条的：原形取底座填好的；没有就去掉所有格、还原复数（lens 这种短词不动）。
    const plain = surface => { const word = surface.toLowerCase().replace(/[’']s?$/u, ''); return word.length > 4 ? singular(word) : word }
    const at = spot => [spot.blockKey, spot.sentenceStart + spot.start, spot.sentenceStart + spot.end].join('|')
    const lemmas = new Map((occurrences.strays ?? []).map(stray => [at(stray), stray.lemma]))
    for (const spot of offWithoutEntry) {
      const word = String(lemmas.get(at(spot)) || plain(spot.surface)).toLowerCase()
      byWord.set(word, [...byWord.get(word) ?? [], spot])
    }
  }
  // 复数并进单数（thesauruses → thesaurus）。
  for (const word of [...byWord.keys()]) {
    const single = [word.replace(/es$/u, ''), word.replace(/s$/u, '')].find(stem => stem !== word && byWord.has(stem))
    if (single) {
      byWord.get(single).push(...byWord.get(word))
      byWord.delete(word)
    }
  }
  return { byWord, offSyllabusRows }
}

function strayItems(occurrences, { findId, entryById, isOffSyllabus, curriculum, thresholds, sentenceText, facts, positionOf, answers, offSyllabus, offWithoutEntry }) {
  const { byWord } = strayWords(occurrences, { findId, entryById, isOffSyllabus, curriculum, thresholds, answers, offSyllabus, offWithoutEntry })
  const items = []
  for (const [word, rows] of byWord) {
    rows.sort((a, b) => positionOf(a) - positionOf(b))
    const exampleRow = rows.find(row => row.role === 'passage' && !isErrorTask(row)) ?? rows.find(row => !isErrorTask(row)) ?? rows[0]
    const exampleText = isErrorTask(exampleRow) ? NO_SENTENCE : markBlanks(exampleFor(exampleRow, sentenceText(exampleRow)),
      BLANK_GROUPS.has(exampleRow.groupType) ? facts.groupNumbers?.get(exampleRow.groupId) : null)
    const paperGloss = rows.map(row => {
      const text = sentenceText(row)
      return text ? paperGlossAfter(text.trimStart(), utf16Offset(text.trimStart(), row.end)) : null
    }).find(Boolean) ?? null
    items.push({
      entryId: `stray:${word}`,
      stray: true,
      headword: word,
      kind: 'word',
      ipa: null,
      categories: ['outOfSyllabus'],
      stage: null,
      level: null,
      // 只用卷面括注，不自己造释义（ECDICT 兜底等 Owner 定）。
      gloss: paperGloss ? { pos: '', glossZh: paperGloss, senseId: null, source: 'paper' } : null,
      curriculumMeanings: [],
      newSense: null,
      keywords: [],
      hits: rows.length,
      functionWord: false,
      defaultSelected: true,
      dictation: false,
      position: positionOf(rows[0]),
      papers: null,
      counts: { gaokao: 0, mock: 0 },
      example: exampleText ? {
        ...exampleText,
        groupId: exampleRow.groupId,
        paragraphId: exampleRow.paragraphId,
        questionId: exampleRow.questionId,
        sentence: exampleRow.sentence,
        label: locationLabel(exampleRow, facts.numbers),
      } : null,
    })
  }
  return items
}

// ---- 接口：GET /api/paper-dictionary/papers/:paperId/vocabulary ----

const vocabularyCache = new Map()
const VOCABULARY_CACHE_ENTRIES = 64

export function paperVocabularyViewer(context) {
  const signedIn = context?.authMode !== 'enforced' || Boolean(context?.session?.userId)
  return {
    // 站内卷面（screen consumption）对所有能读这份卷的登录用户都带答案，考点词沿用同一条规则。
    answers: signedIn,
    // 和 createPublicationReader（server/paper-canonical/visibility.mjs）同一口径。
    staff: context?.session?.role === 'owner' && context?.session?.accountKind === 'human' && !context?.agent,
  }
}

// 底座行补两样 git 数据（底座还没有时）：人工判过的义项（熟词生义靠它）、考点行（完形正确项、语法填空答案）。
// 只补空的；考点只在 answers 时补，且底座已有正确项的题不重复。
export const supplementIndexOccurrences = (occurrences, options) => runStepsSync(supplementIndexOccurrencesSteps(occurrences, options))

export function* supplementIndexOccurrencesSteps(occurrences, options) {
  // 补不上（卷面结构读不出）就原样用底座的，不让整个接口失败。
  try {
    return yield* supplementFromGit(occurrences, options)
  } catch (error) {
    console.warn('[paper-vocabulary] index supplement failed', options?.paperId, error?.code ?? error?.message)
    return occurrences
  }
}

function* supplementFromGit(occurrences, { paperId, otter, consumption, answers, officialAnswers }) {
  const legacyRows = otter.paperRows(paperId)
  yield 'legacy:read'
  const streams = legacyRows || answers ? yield* selectionStreamSteps(consumption) : null
  const judged = yield* legacyPaperOccurrencesSteps({ paperId, rows: legacyRows, consumption, streams, findId: otter.findId })
  const keyOf = (row, questionId) => `${row.entryId}|${row.groupId}|${row.paragraphId ?? questionId}|${row.sentence}`
  const senses = new Map((judged?.rows ?? []).filter((row) => row.senseId)
    .map((row) => [keyOf(row, String(row.questionId).split('#')[0]), row.senseId]))
  const rows = occurrences.rows.map((row) => row.senseId ? row : { ...row, ...(senses.has(keyOf(row, row.questionId))
    ? { senseId: senses.get(keyOf(row, row.questionId)), senseSource: 'legacy' } : { senseId: null }) })
  if (!answers) return { ...occurrences, rows }
  yield 'legacy:senses'
  const keyed = yield* legacyPaperOccurrencesSteps({ paperId, rows: [], consumption, streams, answers: true, officialAnswers, findId: otter.findId })
  if (!keyed) return { ...occurrences, rows }
  const answeredGroups = new Set(rows.filter((row) => row.role === 'answer').map((row) => row.groupId))
  const extra = keyed.rows
    .filter((row) => row.role === 'answer'
      ? !answeredGroups.has(row.groupId)
      : row.isCorrect && !rows.some((have) => have.questionId === String(row.questionId).split('#')[0] && have.isCorrect))
    .map((row) => row.role === 'answer' ? row : { ...row, questionId: String(row.questionId).split('#')[0] })
  const extraBlocks = new Set(extra.map((row) => row.blockKey))
  return {
    ...occurrences,
    // 答案块整块补（答案没认成词条时考点也要有原文），底座已有答案行的题组不补。
    blocks: [...occurrences.blocks, ...keyed.blocks.filter((block) => extraBlocks.has(block.blockKey)
      || (block.blockKind === 'answer' && !answeredGroups.has(block.groupId)))],
    rows: [...rows, ...extra],
  }
}

// 这个人能不能读这份卷（withReadablePaperGroupWorkset 判，软发布卷只给员工；读不了就抛错），和这时的缓存键。
// 键里有这份卷的发布摘要和底座的代次（接口契约第 5 节）：判义写回、返修、补录开启后旧结果自动作废。
function openPaperVocabulary({ context, paperId, version = null, report = null }) {
  const viewer = paperVocabularyViewer(context)
  const input = { paperId, consumerId: 'screen', ...(version ? { version } : {}) }
  const consumption = context.withReadablePaperGroupWorkset
    ? context.withReadablePaperGroupWorkset(input, ({ consumption: result }) => result)
    : context.loadCanonicalConsumption(input)
  const index = context.otterIndex
  const key = JSON.stringify([paperId, consumption.publicationDigest ?? consumption.sourceAssetVersion,
    viewer.answers, viewer.staff, PAPER_VOCABULARY_RULE_VERSION, report?.rulesVersion ?? null, index?.ready ? index.generation ?? 'index' : 'legacy'])
  return { viewer, consumption, index, key }
}

// 回 { result, keep }；keep 为 false 的只用这一次，不留缓存。
function* paperVocabularySteps({ viewer, consumption, index }, { paperId, otter, version = null, report = null }) {
  const facts = consumptionFacts(consumption)
  let occurrences = null
  let source = 'legacy'
  if (index?.ready) {
    yield 'facts'
    // 出现行、块、游离词在同一步里读完，中间不让出。
    occurrences = index.listPaperOccurrencesSteps ? yield* index.listPaperOccurrencesSteps(paperId, { viewer, strays: true })
      : index.listPaperOccurrences(paperId, { viewer })
    // 底座只存当前版；请求的是别的版本（?version=v1）就退回 git 数据，免得题号和正文对不上。
    const wanted = immutablePublicationSourceForConsumption(consumption)?.versionName
    if (occurrences && version && wanted && occurrences.paper?.versionName && occurrences.paper.versionName !== wanted) occurrences = null
    if (occurrences) {
      source = 'index'
      if (!occurrences.strays && typeof index.listPaperStrays === 'function') {
        occurrences = { ...occurrences, strays: index.listPaperStrays(paperId, { viewer }) ?? [] }
      }
    }
  }
  yield 'rows'
  const publication = immutablePublicationSourceForConsumption(consumption)
  if (occurrences && source === 'index') {
    occurrences = yield* supplementIndexOccurrencesSteps(occurrences, { paperId, otter, consumption, answers: viewer.answers,
      officialAnswers: viewer.answers ? publication?.answers ?? null : null })
  }
  if (!occurrences) {
    occurrences = yield* legacyPaperOccurrencesSteps({
      paperId, rows: otter.paperRows(paperId), consumption, answers: viewer.answers,
      officialAnswers: viewer.answers ? publication?.answers ?? null : null,
      findId: otter.findId, paperTitle: publication?.paperTitle ?? null, versionName: publication?.versionName ?? null,
    })
  }
  if (occurrences && !occurrences.paper.title && publication?.paperTitle) {
    occurrences = { ...occurrences, paper: { ...occurrences.paper, title: publication.paperTitle,
      shortTitle: occurrences.paper.shortTitle ?? shortPaperTitle(paperId, publication.paperTitle) } }
  }
  yield 'join-rows'
  const offSyllabus = source === 'index' ? reportOffSyllabus(report, occurrences) : null
  // 两张表进程里只读一次；头一次各占一步。
  yield 'off-syllabus'
  sharedCurriculumIndex()
  yield 'curriculum'
  sharedSenseFamiliarity()
  yield 'sense-familiarity'
  const result = yield* buildPaperVocabularySteps({
    occurrences,
    facts,
    entryById: otter.wordCardById ?? otter.entryById,
    findId: otter.findId,
    ...otter.isOffSyllabus ? { isOffSyllabus: otter.isOffSyllabus } : {},
    statsFor: source === 'index' ? ids => index.entryStats(ids, { viewer }) : null,
    answers: viewer.answers,
    source,
    offSyllabus,
  })
  // 报告判完了却对不上正文（算的时候索引刚好换版）：这一次照旧口径，不留缓存。
  const misaligned = source === 'index' && !offSyllabus && report?.passages?.some(passage => passage.status === 'ready')
  return { result, keep: Boolean(result) && !misaligned }
}

function keepPaperVocabulary(key, { result, keep }) {
  if (!keep) return
  vocabularyCache.set(key, result)
  while (vocabularyCache.size > VOCABULARY_CACHE_ENTRIES) vocabularyCache.delete(vocabularyCache.keys().next().value)
}

// report：这份卷的词汇报告（worker 算好的），取不到时为 null，超纲词照旧口径。
// 一口气算完；听写出题这类同步的地方用。接口用 readPaperVocabularyInTurns。
export function readPaperVocabulary(request) {
  const opened = openPaperVocabulary(request)
  const cached = vocabularyCache.get(opened.key)
  if (cached) return cached
  const made = runStepsSync(paperVocabularySteps(opened, request))
  keepPaperVocabulary(opened.key, made)
  return made.result
}

const vocabularyInTurns = new Map()
const TURN_SLICE_MS = 8

// 用时记进请求日志（BUB-712）：compute 是从开算到算完，其中 busy 是自己占着主线程的，差的是让出去等别人的。
async function computeInTurns(opened, request) {
  let endNamed = startNamed('paper-vocabulary', { db: 'otter' })
  const timing = {}
  const longestStep = () => ({ longestStepMs: timing.sliceStep?.ms ?? 0, step: timing.sliceStep?.label ?? '' })
  const pause = async () => {
    endNamed({ parts: longestStep() })
    await new Promise(resolve => setImmediate(resolve))
    endNamed = startNamed('paper-vocabulary', { db: 'otter' })
  }
  try { return await runSteps(paperVocabularySteps(opened, request), { sliceMs: TURN_SLICE_MS, pause, timing, lastStep: 'build:finish' }) } finally {
    endNamed({ parts: longestStep() })
    recordServerPhase('vocab_compute', timing.ms)
    recordServerPhase('vocab_busy', timing.busyMs)
    recordServerPhase('vocab_longest_slice', timing.worstSliceMs)
  }
}

/**
 * 同 readPaperVocabulary，分步算，中途让出主线程（BUB-554）。同一份卷、同一种身份同时来的请求合用一次计算。
 * 每个请求算完后都再判一次能不能读。键变了（底座换代、卷换版）说明前后几步可能读到两个版本：重算一次；再变就一口气算完。
 * refreshAccess：再判之前调，让发布读取器放下这次请求开头记住的可见范围。
 */
export async function readPaperVocabularyInTurns(request, { refreshAccess = () => {} } = {}) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const opened = timeServerPhase('vocab_open', () => openPaperVocabulary(request))
    const cached = vocabularyCache.get(opened.key)
    if (cached) return cached
    let running = vocabularyInTurns.get(opened.key)
    const joined = Boolean(running)
    if (!running) {
      running = computeInTurns(opened, request).finally(() => vocabularyInTurns.delete(opened.key))
      vocabularyInTurns.set(opened.key, running)
    }
    const waited = performance.now()
    const made = await running
    if (joined) recordServerPhase('vocab_joined', performance.now() - waited)
    refreshAccess()
    // 合用的那次报告对不上正文，只够发起它的请求用：自己带着自己的报告再算。
    if (joined && made.result && !made.keep) continue
    if (openPaperVocabulary(request).key === opened.key) {
      keepPaperVocabulary(opened.key, made)
      return made.result
    }
  }
  return readPaperVocabulary(request)
}
