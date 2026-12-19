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
import { readCommittedAssetJson, requestPublicationReader } from '../paper-canonical/visibility.mjs'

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
    return { no: question.questionNo, answer, paras }
  }).filter(Boolean)
  const listening = []
  const no = id => asset.content.questions?.[id]?.questionNo
  const materials = Object.values(isObject(analysis?.materials) ? analysis.materials : {})
    .filter(material => array(material?.questionIds).some(id => ids.has(id)))
    .sort((x, y) => (Math.min(...array(x.questionIds).map(no).filter(Number.isFinite)) || 0) - (Math.min(...array(y.questionIds).map(no).filter(Number.isFinite)) || 0))
  materials.forEach((material, index) => {
    const numbers = array(material.questionIds).map(no).filter(Number.isFinite).sort((x, y) => x - y)
    const range = numbers.length > 1 ? `第 ${numbers[0]}–${numbers.at(-1)} 题` : numbers.length ? `第 ${numbers[0]} 题` : ''
    listening.push(para(b(`第 ${index + 1} 段材料${range ? `（${range}）` : ''}`)))
    for (const text of lines(material.transcript)) listening.push(para(r(text)))
    const zh = lines(material.translationZh)
    if (zh.length) listening.push(para(b('译文：'), r(zh.join(' '))))
  })
  return { items, guide: [], listening, sentences: [], translation: [] }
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
      facets: built.facets ?? [],
    }
  }
  return { paperId: asset.paper?.paperId, groups }
}
