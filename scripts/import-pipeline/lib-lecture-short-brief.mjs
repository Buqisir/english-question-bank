// What a short-draft writer reads (BUB-784): the group's passage under its short names, and the production
// contract without the parts the short form replaces. The full request stays what the program checks against.
import { readFileSync } from 'node:fs'
import { lectureHasShortForm, paragraphAliases, pictureAliases, questionNumbers } from './lib-lecture-short.mjs'

const GUIDE = new URL('../../docs/agents/lecture-short-form.md', import.meta.url)
const GUIDE_SECTION = { seven: '七选五', cloze: '完形', grammar: '语法填空', application: '写作', continuation: '写作' }
const guideSection = key => key.startsWith('reading-') ? '阅读' : GUIDE_SECTION[key]
const STYLE = { reading: '### 阅读理解', seven: '### 七选五', cloze: '### 完形填空', grammar: '### 语法填空', application: '### 应用文写作', continuation: '### 读后续写' }

// Sections about envelopes, ids, offsets and copied text. Every one must still be there: a renamed heading
// would otherwise hand the writer two contradicting shapes.
const REPLACED = {
  reading: ['# Reading Choice Analysis Prompt', '## Purpose', '## Input', '## Output', '### JSON file output contract', '### Required top-level shape', '### Schema obedience rule', '## STRICTLY FORBIDDEN',
    '## Group Analysis Schema', '## Question Analysis Schema', '## Field Specifications', '### skill', '### stemTranslationZh', '### optionAnalysis', '### Correct Option Evidence', '## Trap Evidence', '### Example:',
    '## Analysis Meta', '## Validation Checklist', '## 旧卷写好的例子'],
  seven: ['# Seven Choices Analysis Prompt', '## Purpose', '## Output Requirement', '## Reasoning Rule', '## Legacy Fields the Server Derives', '## Required Top-Level Shape', '## Group Analysis', '## Required Per-Blank Shape',
    '## Option Fit', '## Context Evidence', '## Distractors', '## Final Literal-Substring Check', '## Strictly Forbidden', '## 旧卷写好的例子'],
  cloze: ['# Cloze Analysis Prompt', '## Purpose', '## Output Requirement', '## Legacy Fields the Server Derives', '## Required Top-Level Shape', '## Required Fields Per Blank', '## Group Analysis', '## Strictly Forbidden', '## 旧卷写好的例子'],
  grammar: ['# Grammar-Fill Analysis Prompt', '## Purpose', '## Output Requirement', '## Required Top-Level Shape', '## Required Fields Per Blank', '## Group Analysis', '### `teachingContent` structure', '## Answer Authority', '## Strictly Forbidden', '## 旧卷写好的例子'],
  application: ['# NCK1 Staged Application Analysis Packaging Contract'],
  continuation: ['# NCK1 Staged Narrative Continuation Packaging Contract'],
}
const TEACHING_SCHEMA = 'Exact required groups[groupId].teachingContent JSON Schema:'

function sections(text) {
  const parts = [{ heading: '', lines: [] }]
  let fenced = false
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced
    if (!fenced && (/^#{1,4} /u.test(line) || line === TEACHING_SCHEMA)) parts.push({ heading: line, lines: [] })
    parts.at(-1).lines.push(line)
  }
  return parts.map(({ heading, lines }) => ({ heading, text: lines.join('\n') }))
}

/** The production contract as the short-draft writer reads it. */
export function shortContract(key, outputContract) {
  const family = key.startsWith('reading-') ? 'reading' : key
  const objective = !['application', 'continuation'].includes(family)
  const dropped = [...REPLACED[family], ...(objective ? [TEACHING_SCHEMA, ...Object.values(STYLE).filter(heading => heading !== STYLE[family])] : [])]
  const parts = sections(outputContract)
  const matches = (heading, name) => heading === name || heading.startsWith(`${name} `)
  const missing = dropped.filter(name => !parts.some(({ heading }) => matches(heading, name)))
  if (missing.length) throw new Error(`${key} 的生产写法说明里没有这些标题，短稿写法要跟着核对：${missing.join('、')}`)
  return parts.filter(({ heading }) => !dropped.some(name => matches(heading, name))).map(({ text }) => text).join('\n')
    .replaceAll('[[paragraphId', '[[@段落').replace(/\n{3,}/gu, '\n\n').trim()
}

function guideText(key) {
  const parts = readFileSync(GUIDE, 'utf8').split(/^(?=## )/mu)
  const head = parts[0].trim().split('\n').at(-1)
  const chosen = guideSection(key) === '写作' ? ['写作'] : ['通用', guideSection(key)]
  return [head, ...chosen.map(name => parts.find(part => part.startsWith(`## ${name}\n`)).replace(/^## /u, '### ').trim())].join('\n\n')
}

function materialText(request) {
  const { group: key, sourceGroup: { material: { group, writingTask } }, underlined = [], pictureFiles = [] } = request
  const lines = []
  const pictures = pictureAliases(request)
  const named = new Map([...pictures].map(([alias, id]) => [id, alias]))
  const alias = new Map([...paragraphAliases(group)].map(([name, id]) => [id, name]))
  if (writingTask) {
    const { writingTaskId: _task, groupId: _group, ...task } = writingTask
    lines.push('## 题面', '', '```json', JSON.stringify({ ...task, paragraphs: group.paragraphs.map(({ text }) => text) }, null, 1), '```')
  } else {
    lines.push('## 原文', '')
    for (const { id, text, role } of group.paragraphs) {
      const [, row, column] = /:cell-(\d+)-(\d+)$/u.exec(id) ?? []
      const note = row ? `（表格第 ${row} 行第 ${column} 列）` : role === 'title' ? '（标题）' : ''
      lines.push(`${alias.get(id)}${note} ${text}`, '')
    }
    if (underlined.length) lines.push('原卷画线的字，问画线部分的题按它讲：', ...underlined.map(({ paragraphId, text }) => `- ${alias.get(paragraphId)}：${text}`), '')
    if (group.optionBank?.length) lines.push('## 选项', '', ...group.optionBank.map(({ label, text }) => `${label}. ${text}`), '')
    lines.push('## 题目和权威答案', '')
    for (const [number, question] of questionNumbers(key, group)) {
      const stem = question.stem === number ? '' : ` ${question.stem}`
      const hint = question.prompt ? `（提示词 ${question.prompt}）` : ''
      const options = Object.entries(question.options).map(([label, text]) => `${label}. ${text}${question.optionFigures?.[label] ? `（${named.get(question.optionFigures[label])}）` : ''}`)
      lines.push(`${number}.${stem}${hint} 答案：${question.answerKey}`, ...options, '')
    }
  }
  if (pictures.size) {
    lines.push('## 题图', '', '逐张打开看过再写。', ...[...pictures].map(([name, id]) => {
      const file = pictureFiles.find(({ mediaId }) => mediaId === id)?.path
      const words = (group.figures ?? []).filter(({ mediaId }) => mediaId === id).flatMap(({ figureParts = [] }) => figureParts.map(({ text }) => text))
      return `- ${name}：${file ?? '（没有文件）'}${words.length ? `；图里的字和部件：${words.join('；')}` : ''}`
    }), '')
  }
  return lines.join('\n').trim()
}

/** The one file the writer reads instead of the request. */
export function shortBrief(request) {
  const { group: key, outputContract } = request
  if (!lectureHasShortForm(key)) throw new Error(`这一组没有短稿写法：${key}`)
  return [`# 讲评短稿：${key}`, materialText(request), '## 短稿写法', guideText(key), '## 生产写法说明', shortContract(key, outputContract)].join('\n\n') + '\n'
}
