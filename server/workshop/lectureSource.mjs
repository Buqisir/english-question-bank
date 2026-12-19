// 讲义台「讲评初稿给满」的数据（BUB-535 第二批 A）：一份卷的讲评内容，整理成讲义能直接用的段落。
//
//   GET /api/workshop/lecture-source?paperId=
//
// 读法和草稿卷教师版解析（server/draft-paper/analysisText.mjs）同一套：用这次请求的出版读者找到这份卷
// 当前能读的出版行，readCommittedAssetJson 读这一版的 paper-asset.json 和 analyses/*.json；看不见的卷就当没有。
// 一次只读一份卷。
//
// 打印口径和配套解析（server/exports/companion-analysis）一致，不另写判断：
// - 错项：trap.suspension 为 row 的整行不出（readingDistractors）；不印陷阱类型名，句尾的类型名也去掉
//   （stripTrapName，Owner 2026-11-22 定）；写成「A 项（译文）错在：说明」。
// - 讲评文字里的段落记号 [[paragraphId]] 换成段落位置（shared/analysis/readingProse.mjs，讲评册同一套）。
// - 题型名（细节理解…）、语法考点名用现有叫法（shared/deck/labels.mjs、配套解析的 grammarTopic）。
// 实心色块标签不上卷面：题型和考点一律是加重字。

import { passagePlace, readingProseText } from '../../shared/analysis/readingProse.mjs'
import { GRAMMAR_POINT_LABELS, SKILL_LABELS } from '../../shared/deck/labels.mjs'
import { readingDistractors } from '../exports/companion-analysis/reading.mjs'
import { grammarTopic } from '../exports/companion-analysis/grammarTopic.mjs'
import { stripTrapName } from '../paper-import/trapNameTail.mjs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { committedAssetPaths, readCommittedAssetJson, requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { shortPaperTitle } from '../../shared/paper-title/shortPaperTitle.mjs'
import { isLineWrapBreak } from '../../shared/listening-sentences/lineWraps.mjs'

export const LECTURE_ANALYSIS_FILES = Object.freeze({
  reading: 'reading-choice-analysis-v1.json',
  sevenChoices: 'seven-choices-analysis-v1.json',
  cloze: 'cloze-analysis-v1.json',
  grammarFill: 'grammar-fill-analysis-v1.json',
  writing: 'writing-analysis-v1.json',
  listening: 'listening-analysis-v1.json',
})

const PAPER_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/u
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const array = value => (Array.isArray(value) ? value : [])
const str = value => (typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '')
const lines = value => (typeof value === 'string' ? value.split(/\n+/u).map(line => line.replace(/[ \t]+/gu, ' ').trim()).filter(Boolean) : [])
const b = t => ({ t, m: ['b'] })
const r = t => ({ t })
const para = (...runs) => runs.filter(item => item && item.t)

export function lectureSourceError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

/** 读这份卷当前能读的出版版本（资产 + 讲评文件）。读不到返回 null（和看不见一样，不说为什么）。 */
export function loadLectureFiles({ paperAssetsDir, paperId, reader = requestPublicationReader() }) {
  if (!PAPER_ID.test(String(paperId || '')) || String(paperId).includes('..')) throw lectureSourceError(400, 'lecture_source_invalid', '卷子编号不对。')
  const row = reader?.assetPublication(paperId)
  if (!row) return null
  const asset = readCommittedAssetJson(paperAssetsDir, paperId, row, 'paper-asset.json')
  if (!asset?.content?.groups) return null
  const analyses = {}
  for (const [key, file] of Object.entries(LECTURE_ANALYSIS_FILES)) {
    let value = null
    try { value = readCommittedAssetJson(paperAssetsDir, paperId, row, `analyses/${file}`) } catch { value = null }
    analyses[key] = isObject(value) && value.paperId === paperId ? value : null
  }
  return { asset, analyses }
}

function answerOf(asset, questionId) {
  return str(asset.answerKey?.answers?.[questionId]?.answer)
}

function questionsOf(asset, group) {
  return array(group.questionIds).map(id => asset.content.questions?.[id]).filter(Boolean)
    .sort((x, y) => (x.questionNo ?? 0) - (y.questionNo ?? 0))
}

/** 依据句截在半句时，用原文这一段补到句末（找不到原文就照旧）。 */
function wholeQuote(group, evidence) {
  const quote = str(evidence?.quote)
  if (!quote || /[.!?。！？]["”’)]?$/u.test(quote)) return quote
  const paragraph = array(group.passage?.paragraphs).find(item => item?.paragraphId === evidence.paragraphId)
  const text = str(paragraph?.text)
  const at = text.indexOf(quote)
  if (at < 0) return quote
  const tail = /^[^.!?]{0,240}?[.!?]["”’)]?/u.exec(text.slice(at + quote.length))
  return tail ? quote + tail[0] : quote
}

/** 题目里这一项的选项原文（分析数据里的选项文字只当备用）。 */
function optionText(question, label) {
  return str(array(question?.options).find(option => str(option?.label) === str(label))?.text)
}

function head(no, answer, tag = '') {
  return para(b(`${no}. ${answer}`), tag ? b(`\u3000${tag}`) : null)
}

// ---------- 各题型 ----------

function readingGroup(asset, group, analysis) {
  const ga = analysis?.groups?.[group.groupId]
  const prose = value => readingProseText(value, group)
  const items = questionsOf(asset, group).map(question => {
    const a = analysis?.questions?.[question.questionId]
    const answer = answerOf(asset, question.questionId)
    if (!answer) return null
    const out = [head(question.questionNo, answer, SKILL_LABELS[a?.skill?.primary] ?? '')]
    if (!a) return { no: question.questionNo, answer, paras: out }
    const correct = array(a.optionAnalysis).find(option => option?.status === 'correct')
    const quotes = array(correct?.evidence).map(item => wholeQuote(group, item)).filter(Boolean)
    if (quotes.length) out.push(para(b('依据：'), r(`“${quotes.join('”“')}”`)))
    else if (str(a.questionFocus)) out.push(para(r(prose(a.questionFocus))))
    // 同一句话排除的几项并成一行（配套解析的 distractorRows 同一做法）。
    const rows = new Map()
    for (const option of readingDistractors(a)) {
      const note = prose(stripTrapName(option.trap).text)
      if (!note) continue
      if (!rows.has(note)) rows.set(note, [])
      rows.get(note).push(option)
    }
    for (const [note, options] of rows) {
      const labels = options.map(option => str(option.label)).filter(Boolean)
      const zh = options.map(option => str(option.optionTranslationZh).replace(/[。.]$/u, '')).filter(Boolean)
      out.push(para(b(`${labels.join('、')} 项`), r(`${zh.length ? `（${zh.join('；')}）` : ''}错在：${note}`)))
    }
    return { no: question.questionNo, answer, paras: out }
  }).filter(Boolean)
  const guide = []
  if (str(ga?.overview)) guide.push(para(b('概述：'), r(prose(ga.overview))))
  // 讲评按句子块写大意，同一段的几块并成一行：「第 2 段　……；……」（一块时带作用）。
  const byPlace = []
  for (const entry of array(ga?.discourseStructure?.paragraphs)) {
    const place = passagePlace(group, entry?.paragraphId)
    const summary = prose(entry?.summary).replace(/[。；;]+$/u, '')
    if (!summary || !place) continue
    // 小标题、配图占位那几行不进导读（Fable 12-19 验收）。
    const source = str(array(group.passage?.paragraphs).find(item => item?.paragraphId === entry?.paragraphId)?.text)
    if (place === '小标题' || /^\[图[:：]/u.test(source)) continue
    const last = byPlace.at(-1)
    if (last?.place === place) last.parts.push(summary)
    else byPlace.push({ place, parts: [summary], fn: prose(entry?.function) })
  }
  for (const { place, parts, fn } of byPlace) {
    guide.push(para(b(`${place}\u3000`), r(`${parts.join('；')}。`), parts.length === 1 && fn ? r(`（${fn}）`) : null))
  }
  return { items, guide, ...extras(ga, prose) }
}

/** 长难句、全文翻译：阅读和完形的组讲评里都可能有。 */
function extras(ga, prose = str) {
  const sentences = array(ga?.selectedLongSentences)
    .filter(sentence => str(sentence?.displayText) && str(sentence?.translationZh))
    .flatMap(sentence => [
      para(r(str(sentence.displayText))),
      para(b('译文：'), r(str(sentence.translationZh))),
      ...(str(sentence.analysisZh) ? [para(b('分析：'), r(prose(sentence.analysisZh)))] : []),
    ])
  const teaching = ga?.teachingContent?.schemaVersion === 'objective-teaching-content-v1' ? ga.teachingContent : null
  const translation = teaching
    ? array(teaching.translation?.paragraphs).map(item => str(item?.quote)).filter(Boolean).map(text => para(r(text)))
    : lines(ga?.fullTranslationZh).map(text => para(r(text)))
  return { sentences, translation }
}

function clozeGroup(asset, group, analysis) {
  const ga = analysis?.groups?.[group.groupId]
  const prose = value => readingProseText(value, group)
  const blanks = Object.values(isObject(analysis?.blanks) ? analysis.blanks : {})
  const items = questionsOf(asset, group).map(question => {
    const answer = answerOf(asset, question.questionId)
    if (!answer) return null
    const a = (isObject(analysis?.blanks?.[question.questionId]) ? analysis.blanks[question.questionId] : null)
      ?? blanks.find(blank => blank?.blankNo === question.questionNo)
    const paras = [head(question.questionNo, answer)]
    if (a) {
      if (str(a.correctFit?.reason)) paras.push(para(r(prose(a.correctFit.reason))))
      const clue = array(a.evidence).map(item => str(item?.signalText)).filter(Boolean)
      if (clue.length) paras.push(para(b('线索：'), r(clue.join('；'))))
      const glosses = array(a.distractorGlosses).filter(item => str(item?.optionLabel) && str(item?.meaning))
        .map(item => `${item.optionLabel} ${optionText(question, item.optionLabel) || str(item.optionText)} ${str(item.meaning)}`.replace(/\s+/gu, ' '))
      if (glosses.length) paras.push(para(b('干扰项：'), r(glosses.join('；'))))
    }
    return { no: question.questionNo, answer, paras }
  }).filter(Boolean)
  const guide = []
  if (str(ga?.overview)) guide.push(para(b('概述：'), r(prose(ga.overview))))
  if (str(ga?.affectiveArc)) guide.push(para(b('情感线：'), r(prose(ga.affectiveArc))))
  return { items, guide, ...extras(ga, prose) }
}

function grammarGroup(asset, group, analysis) {
  const ga = analysis?.groups?.[group.groupId]
  const prose = value => readingProseText(value, group)
  const blanks = Object.values(isObject(analysis?.blanks) ? analysis.blanks : {})
  const facets = []
  const items = questionsOf(asset, group).map(question => {
    const a = (isObject(analysis?.blanks?.[question.questionId]) ? analysis.blanks[question.questionId] : null)
      ?? blanks.find(blank => blank?.blankNo === question.questionNo)
    const answer = answerOf(asset, question.questionId) || str(a?.answer)
    if (!answer) return null
    const topic = a ? (grammarTopic({ ...a, answer }) || GRAMMAR_POINT_LABELS[a.facetKey] || '') : ''
    if (a?.facetKey && GRAMMAR_POINT_LABELS[a.facetKey] && !facets.includes(a.facetKey)) facets.push(a.facetKey)
    const paras = [head(question.questionNo, answer, topic)]
    if (str(a?.reason)) paras.push(para(r(prose(a.reason))))
    return { no: question.questionNo, answer, paras, facet: a?.facetKey ?? null }
  }).filter(Boolean)
  const guide = str(ga?.overview) ? [para(b('概述：'), r(prose(ga.overview)))] : []
  return { items, guide, facets, ...extras(ga, prose) }
}

function sevenGroup(asset, group, analysis) {
  const ga = analysis?.groups?.[group.groupId]
  const prose = value => readingProseText(value, group)
  const items = questionsOf(asset, group).map(question => {
    const answer = answerOf(asset, question.questionId)
    if (!answer) return null
    const a = analysis?.questions?.[question.questionId]
    const paras = [head(question.questionNo, answer)]
    if (str(a?.optionFit?.fitSummary)) paras.push(para(r(prose(a.optionFit.fitSummary))))
    for (const clue of array(a?.optionFit?.matchedClues)) {
      if (!str(clue?.contextSide) || !str(clue?.optionSide)) continue
      paras.push(para(b('对应：'), r(`上下文“${str(clue.contextSide)}”↔ 选项“${str(clue.optionSide)}”${str(clue.relation) ? `，${prose(clue.relation)}` : ''}`)))
    }
    return { no: question.questionNo, answer, paras }
  }).filter(Boolean)
  const guide = []
  if (str(ga?.overview)) guide.push(para(b('概述：'), r(prose(ga.overview))))
  array(ga?.discourseStructure?.units).forEach((unit, index) => {
    if (str(unit?.summary)) guide.push(para(b(`${str(unit.heading) || `第 ${index + 1} 部分`}\u3000`), r(prose(unit.summary))))
  })
  return { items, guide, ...extras(ga, prose) }
}

function listeningGroup(asset, group, analysis) {
  const ids = new Set(array(group.questionIds))
  const items = questionsOf(asset, group).map(question => {
    const answer = answerOf(asset, question.questionId)
    if (!answer) return null
    const a = analysis?.questions?.[question.questionId]
    const paras = [head(question.questionNo, answer)]
    if (str(a?.evidence?.quote)) paras.push(para(b('依据：'), r(`“${str(a.evidence.quote)}”`)))
    if (str(a?.reasonZh)) paras.push(para(r(str(a.reasonZh))))
    // 干扰项：和阅读同一写法「B 项（译文）错在：」，不印陷阱名（Owner 11-22）。
    for (const option of array(a?.distractors)) {
      const label = str(option?.label), note = str(option?.explanationZh)
      if (!label || !note) continue
      const zh = str(a?.optionTranslationsZh?.[label]).replace(/[。.]$/u, '')
      paras.push(para(b(`${label} 项`), r(`${zh ? `（${zh}）` : ''}错在：${note}`)))
    }
    return { no: question.questionNo, answer, paras }
  }).filter(Boolean)
  const listening = []
  const blocks = []
  const no = id => asset.content.questions?.[id]?.questionNo
  const materials = Object.values(isObject(analysis?.materials) ? analysis.materials : {})
    .filter(material => array(material?.questionIds).some(id => ids.has(id)))
    .sort((x, y) => (Math.min(...array(x.questionIds).map(no).filter(Number.isFinite)) || 0) - (Math.min(...array(y.questionIds).map(no).filter(Number.isFinite)) || 0))
  materials.forEach((material, index) => {
    const numbers = array(material.questionIds).map(no).filter(Number.isFinite).sort((x, y) => x - y)
    const range = numbers.length > 1 ? `第 ${numbers[0]}–${numbers.at(-1)} 题` : numbers.length ? `第 ${numbers[0]} 题` : ''
    // 段号按整卷听力的段（listening-text-6 是第 6 段），第二节不从 1 重数；认不出来才按组内顺序。
    const segment = Number(/(\d+)$/u.exec(str(material.segmentId))?.[1]) || index + 1
    const label = `第 ${segment} 段材料${range ? `（${range}）` : ''}`
    const transcript = transcriptTurns(material.transcript)
    const zh = lines(material.translationZh)
    // 一段材料一个单位：原文（带段标题）、译文（整段一段，跟「全文翻译」开关走）、这段几道题的题号。
    blocks.push({ label, nos: numbers, transcript: [para(b(label)), ...transcript], translation: zh.length ? [para(b(`${label}译文：`), r(zh.join(' ')))] : [] })
    listening.push(para(b(label)), ...transcript)
  })
  return { items, guide: [], listening, materials: blocks, sentences: [], translation: [] }
}

// 听力原文按话轮分段：带 W:/M:（Man:、Woman:、A:、Speaker 1:）的，一个话轮一段、标签加重；
// 印刷折行（上一行没句末标点、下一行不是标签）并回一段。没有标签就照原文一行一段（不补也不猜）。
const TURN_LABEL = /^((?:[A-Z]\d?|Speaker \d+|Man|Woman):)\s*(.*)$/u
const INLINE_TURN = /\s+(?=(?:W|M|Man|Woman):\s)/u
function transcriptTurns(value) {
  const rows = lines(value).flatMap(line => line.split(INLINE_TURN).map(part => part.trim()).filter(Boolean))
  const labelled = rows.some(row => TURN_LABEL.test(row))
  if (!labelled) return rows.map(row => para(r(row)))
  const turns = []
  for (const row of rows) {
    const last = turns.at(-1)
    if (last && !TURN_LABEL.test(row) && isLineWrapBreak(last.text, row)) { last.text += ` ${row}`; continue }
    turns.push({ text: row })
  }
  return turns.map(({ text }) => {
    const match = TURN_LABEL.exec(text)
    return match ? para(b(match[1]), r(` ${match[2]}`)) : para(r(text))
  })
}

function writingGroup(asset, group, analysis) {
  const w = analysis?.groups?.[group.groupId]?.writing
  const writing = []
  if (!isObject(w)) return { items: [], guide: [], writing }
  const v4 = isObject(w.applicationAnalysis?.standard) ? w.applicationAnalysis : isObject(w.continuationAnalysis?.standard) ? w.continuationAnalysis : null
  const essay = (label, text) => {
    const body = lines(text)
    if (!body.length) return
    writing.push(para(b(label)))
    for (const line of body) writing.push(para(r(line)))
  }
  const card = w.reviewCard
  if (isObject(card)) {
    const points = array(card.points).map(point => (typeof point === 'string' ? point : str(point?.text) || str(point?.point))).filter(Boolean)
    if (points.length) {
      writing.push(para(b('要点')))
      points.forEach((point, index) => writing.push(para(r(`${index + 1}. ${point}`))))
    }
  }
  // 范文只印一篇（第二批收尾 2）：卷子自带的官方范文优先；没有才印站内 AI 那篇。标注照站内写法（RetainedWritingLecture writingReferenceLabels）。
  if (lines(w.officialModelAnswer).length) essay('官方范文', w.officialModelAnswer)
  else essay('AI 参考范文', v4 ? v4.standard.essay : w.modelAnswer)
  if (v4) {
    const expressions = array(v4.standard.expressions).filter(item => str(item?.expression))
    if (expressions.length) {
      writing.push(para(b('本题可用表达')))
      for (const item of expressions) writing.push(para(b(str(item.expression)), r(str(item.function) ? `\u3000${str(item.function)}` : '')))
    }
  }
  const highlights = array(w.highlightExpressions).map(item => (typeof item === 'string' ? item : str(item?.expression))).filter(Boolean)
  if (highlights.length) writing.push(para(b('亮点表达：'), r(highlights.join('；'))))
  return { items: [], guide: [], writing }
}

const BUILDERS = {
  reading: ['reading', readingGroup],
  cloze: ['cloze', clozeGroup],
  grammarFill: ['grammarFill', grammarGroup],
  sevenChoices: ['sevenChoices', sevenGroup],
  listening: ['listening', listeningGroup],
  writing: ['writing', writingGroup],
}

/**
 * 整理成讲义要的样子（纯函数）。每组：
 *   items        每题一项 { no, answer, paras }：解析（第一段是题号答案，加重）
 *   guide        篇章导读段落；sentences 长难句；translation 全文翻译；listening 听力原文；writing 写作范文
 *   facets       语法填空这组出现的考点（同考点补练用）
 * 段落是讲义的 runs（{ t, m? }），可以直接放进能改的字里。
 */
export function lectureSourceFromFiles({ asset, analyses }) {
  const groups = {}
  for (const group of Object.values(asset.content.groups)) {
    if (!group?.groupId) continue
    const builder = BUILDERS[group.groupType]
    if (!builder) continue
    const [key, build] = builder
    const built = build(asset, group, analyses[key])
    groups[group.groupId] = {
      kind: group.groupType,
      items: built.items ?? [],
      guide: built.guide ?? [],
      sentences: built.sentences ?? [],
      translation: built.translation ?? [],
      listening: built.listening ?? [],
      writing: built.writing ?? [],
      ...(built.materials?.length ? { materials: built.materials } : {}),
      facets: built.facets ?? [],
    }
  }
  return { paperId: asset.paper?.paperId, groups }
}

// ---------- 例题卡：题组里的小题（阅读、完形；规划 12-19 定） ----------
//
//   GET /api/workshop/example-items?paperId=&groupId=
//
// 一次一份卷（同 lecture-source 的读法和可见性）。每道能做成例题卡的小题给好卡里的字：
//   题面：定位段（正确项依据所在段，依据句下划线）+ 题干 + 选项；完形是本空所在段（线索在相邻段时两段都放），
//         同段别的空填成答案、本空留空带题号。阅读定位段合计超 150 词时，每段截成依据句前后各一句，省掉处写「……」。
//   解析：同讲评（第一行改成「答案：X　题型」），不印陷阱类型名。
// 取不到定位段的、要看全文的小题（主旨、标题、写作目的、篇章结构）不给，列表里就不出现。

const EXAMPLE_MAX_WORDS = 150
const WHOLE_TEXT_SKILLS = new Set(['mainIdea', 'authorPurpose', 'title', 'structure'])
const POS_LABELS = { noun: '名词', verb: '动词', adjective: '形容词', adverb: '副词', preposition: '介词', conjunction: '连词', pronoun: '代词', phrase: '短语' }
const loose = text => String(text || '').toLowerCase().replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"').replace(/\s+/gu, ' ').trim()
const wordCount = text => String(text || '').split(/\s+/u).filter(Boolean).length

function examplePaperName(asset) {
  const paperId = str(asset.paper?.paperId)
  const title = str(asset.paper?.title) || paperId
  let short = title
  try { short = shortPaperTitle(paperId, title) || title } catch { /* 用原名 */ }
  return short.replace(/^(20(\d\d)) \2\.\d{1,2}\s*/u, '$1 ')
}

/** 依据句在段里的位置（找不到返回 null）。 */
function quoteAt(text, quote) {
  if (!quote) return null
  let at = text.indexOf(quote)
  if (at < 0) {
    // 引号、空白写法不同时按宽松写法找一次，再映射回原文长度相同的位置。
    const hay = loose(text), needle = loose(quote)
    if (hay.length !== text.length || !hay.includes(needle)) return null
    at = hay.indexOf(needle)
  }
  return { start: at, end: at + quote.length }
}

/** 截成依据句前后各一句；省掉的地方用「……」。 */
function trimAround(text, span) {
  const sentences = []
  const re = /[^.!?]+(?:[.!?]+["”’)]*|$)\s*/gu
  let match
  while ((match = re.exec(text)) && match[0]) sentences.push({ start: match.index, end: match.index + match[0].length })
  const first = sentences.findIndex(item => item.end > span.start)
  const last = sentences.findIndex(item => item.end >= span.end)
  if (first < 0 || last < 0) return { text, span }
  const from = sentences[Math.max(0, first - 1)].start
  const to = sentences[Math.min(sentences.length - 1, last + 1)].end
  const head = from > 0 ? '……' : ''
  const tail = to < text.length ? '……' : ''
  const body = text.slice(from, to).trim()
  const shift = head.length - from - (text.slice(from, to).length - text.slice(from, to).trimStart().length)
  return { text: `${head}${body}${tail}`, span: { start: span.start + shift, end: span.end + shift } }
}

function optionRows(question) {
  const options = array(question.options).map(option => `${str(option.label)}. ${str(option.text)}`)
  return options.every(item => item.length <= 32) ? [para(r(options.join('\u3000')))] : options.map(item => para(r(item)))
}

function readingExamples(asset, group, analysis) {
  const built = readingGroup(asset, group, analysis).items
  const paragraphs = array(group.passage?.paragraphs)
  return questionsOf(asset, group).flatMap((question) => {
    const a = analysis?.questions?.[question.questionId]
    const answer = answerOf(asset, question.questionId)
    if (!a || !answer || WHOLE_TEXT_SKILLS.has(a.skill?.primary)) return []
    const correct = array(a.optionAnalysis).find(option => option?.status === 'correct')
    if (!correct || str(correct.label) !== answer) return []
    const evidence = array(correct.evidence).filter(item => str(item?.paragraphId) && str(item?.quote))
    if (!evidence.length) return []
    const order = paragraphs.map(item => item?.paragraphId)
    const ids = [...new Set(evidence.map(item => item.paragraphId))].sort((x, y) => order.indexOf(x) - order.indexOf(y))
    const pieces = []
    for (const id of ids) {
      const text = str(paragraphs.find(item => item?.paragraphId === id)?.text)
      const span = quoteAt(text, str(evidence.find(item => item.paragraphId === id).quote))
      if (!text || !span) return []
      pieces.push({ id, text, span })
    }
    const long = pieces.reduce((sum, piece) => sum + wordCount(piece.text), 0) > EXAMPLE_MAX_WORDS
    const stem = pieces.map((piece) => {
      const { text, span } = long ? trimAround(piece.text, piece.span) : piece
      const place = passagePlace(group, piece.id)
      return para(place ? b(`（${place}）`) : null, r(text.slice(0, span.start)), { t: text.slice(span.start, span.end), m: ['u'] }, r(text.slice(span.end)))
    })
    stem.push(para(r(`${question.questionNo}. ${str(question.stem)}`)), ...optionRows(question))
    const skill = str(a.skill?.primary)
    const item = built.find(entry => entry.no === question.questionNo)
    const analysisParas = [para(b(`答案：${answer}`), r(SKILL_LABELS[skill] ? `\u3000${SKILL_LABELS[skill]}` : '')), ...(item?.paras.slice(1) ?? [])]
    return [{ questionId: question.questionId, no: question.questionNo, kind: skill, kindLabel: SKILL_LABELS[skill] ?? '', preview: str(question.stem), stem, analysis: analysisParas }]
  })
}

const BLANK_MARK = /__\s*(\d{1,3})\s*__|\(\s*(\d{1,3})\s*\)|\b(\d{1,3})\s*_{2,}/gu

function clozeExamples(asset, group, analysis) {
  const built = clozeGroup(asset, group, analysis).items
  const paragraphs = array(group.passage?.paragraphs)
  const questions = questionsOf(asset, group)
  const byNo = new Map(questions.map(question => [question.questionNo, question]))
  const filled = no => {
    const question = byNo.get(no)
    const answer = question ? answerOf(asset, question.questionId) : ''
    return optionText(question, answer) || answer
  }
  const marksIn = text => [...text.matchAll(BLANK_MARK)].map(match => Number(match[1] ?? match[2] ?? match[3])).filter(no => byNo.has(no))
  return questions.flatMap((question) => {
    const a = isObject(analysis?.blanks?.[question.questionId]) ? analysis.blanks[question.questionId] : null
    const answer = answerOf(asset, question.questionId)
    if (!a || !answer) return []
    const own = paragraphs.findIndex(item => marksIn(str(item?.text)).includes(question.questionNo))
    if (own < 0) return []
    const at = new Set([own])
    for (const signal of array(a.evidence).map(item => str(item?.signalText)).filter(Boolean)) {
      const index = paragraphs.findIndex(item => loose(item?.text).includes(loose(signal)))
      if (index < 0) return []
      at.add(index)
    }
    const stem = [...at].sort((x, y) => x - y).map((index) => {
      const runs = []
      let last = 0
      const text = str(paragraphs[index].text)
      for (const match of text.matchAll(BLANK_MARK)) {
        const no = Number(match[1] ?? match[2] ?? match[3])
        if (!byNo.has(no)) continue
        runs.push(r(text.slice(last, match.index)))
        runs.push(no === question.questionNo ? { t: `\u2002\u2002${no}\u2002\u2002`, m: ['u'] } : r(filled(no)))
        last = match.index + match[0].length
      }
      runs.push(r(text.slice(last)))
      return para(...runs)
    })
    stem.push(para(r(`${question.questionNo}. ${array(question.options).map(option => `${str(option.label)}. ${str(option.text)}`).join('\u3000')}`)))
    const pos = str(a.pos)
    const item = built.find(entry => entry.no === question.questionNo)
    const word = optionText(question, answer)
    const analysisParas = [para(b(`答案：${answer}${word ? ` ${word}` : ''}`), r(POS_LABELS[pos] ? `\u3000${POS_LABELS[pos]}` : '')), ...(item?.paras.slice(1) ?? [])]
    return [{ questionId: question.questionId, no: question.questionNo, kind: pos || 'cloze', kindLabel: POS_LABELS[pos] ?? '', preview: `${question.questionNo}. ${array(question.options).map(option => str(option.text)).join(' / ')}`, stem, analysis: analysisParas }]
  })
}

/** 一份卷里能做成例题卡的小题（纯函数；groupId 给了就只要那一组）。 */
export function lectureExampleItemsFromFiles({ asset, analyses }, { groupId = null } = {}) {
  const paperId = str(asset.paper?.paperId)
  const name = examplePaperName(asset)
  const groups = []
  for (const group of Object.values(asset.content.groups)) {
    if (!group?.groupId || (groupId && group.groupId !== groupId)) continue
    const items = group.groupType === 'reading' ? readingExamples(asset, group, analyses.reading)
      : group.groupType === 'cloze' ? clozeExamples(asset, group, analyses.cloze) : null
    if (!items) continue
    groups.push({
      groupId: group.groupId, groupType: group.groupType, title: str(group.title),
      items: items.map(item => ({ ...item, source: [r(`${name} 第 ${item.no} 题`)] })),
    })
  }
  return { paperId, paperName: name, groups }
}

// ---------- 选卷处分清有没有解析（规划 12-19：大多数卷没有阅读等题型的解析，Owner 选了不补） ----------
//
//   POST /api/workshop/lecture-coverage { paperIds: [...] }  →  { papers: { [paperId]: { has: [分析键], needs: [分析键], examples: { [groupId]: 小题数 } } } }
//
// 只看这次请求能读到的出版版本目录里有没有各类分析文件；有阅读或完形分析的卷再数一遍能做成例题卡的小题。看不见的卷不出现在结果里。
// needs 是这份卷有的题型对应的分析键（写作、听力……），has 是其中有文件的；按版本缓存。

const GROUP_ANALYSIS_KEY = { reading: 'reading', cloze: 'cloze', grammarFill: 'grammarFill', sevenChoices: 'sevenChoices', writing: 'writing', listening: 'listening' }
const coverageCache = new Map()
const COVERAGE_MAX_PAPERS = 600

export function lectureCoverage({ paperAssetsDir, paperIds, reader = requestPublicationReader() }) {
  const ids = [...new Set(array(paperIds).filter(id => typeof id === 'string' && PAPER_ID.test(id) && !id.includes('..')))].slice(0, COVERAGE_MAX_PAPERS)
  const papers = {}
  for (const paperId of ids) {
    const row = reader?.assetPublication(paperId)
    if (!row) continue
    const key = `${paperId}\u0000${row.version_name}\u0000${row.publication_digest ?? row.sourceHash ?? ''}`
    if (!coverageCache.has(key)) {
      const paths = committedAssetPaths(paperAssetsDir, paperId, row, false)
      if (!paths) continue
      let groups = null
      try { groups = readCommittedAssetJson(paperAssetsDir, paperId, row, 'paper-asset.json', { preferLatest: false })?.content?.groups } catch { groups = null }
      if (!isObject(groups)) continue
      const needs = [...new Set(Object.values(groups).map(group => GROUP_ANALYSIS_KEY[group?.groupType]).filter(Boolean))]
      const has = needs.filter(name => existsSync(join(paths.baseDir, 'analyses', LECTURE_ANALYSIS_FILES[name])))
      // 每个阅读、完形题组能做成例题卡的小题数（0 就在「题组里的小题」里置灰）。没这两类分析的卷不读内容。
      const examples = {}
      for (const group of Object.values(groups)) {
        if (group?.groupId && (group.groupType === 'reading' || group.groupType === 'cloze')) examples[group.groupId] = 0
      }
      if (has.includes('reading') || has.includes('cloze')) {
        let files = null
        try { files = loadLectureFiles({ paperAssetsDir, paperId, reader }) } catch { files = null }
        for (const group of files ? lectureExampleItemsFromFiles(files).groups : []) examples[group.groupId] = group.items.length
      }
      if (coverageCache.size > 2000) coverageCache.clear()
      coverageCache.set(key, { has, needs, examples })
    }
    papers[paperId] = coverageCache.get(key)
  }
  return { papers }
}
