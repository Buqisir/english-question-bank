import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { groupGistIssues, groupKeywordIssues } from '../../server/paper-import-ai/groupKeywords.mjs'

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

// Keywords and the application gist come back with each summary part. Every problem is
// checked here for both fast-import finish and the batch rework loop. Notes are matched across
// parts: a redo that reuses parts by paragraph ID may move an application task to another part.
// Parts requested before keywords existed (no keywordPrompt) owe none (Owner 2026-12-07).
export function groupNotesCheck(fast, summaryParts) {
  const expected = new Map(), found = new Map(), problems = []
  const report = (part, message) => problems.push({ part, message: `part-${part} ${message}` })
  for (const part of summaryParts) {
    const index = path.basename(part.file).match(/\d+/u)[0]
    const partRequest = readJson(part.file)
    if (!partRequest.keywordPrompt) continue
    for (const group of partRequest.groups) expected.set(group.groupId, { part: index, gist: false })
    for (const group of partRequest.gistGroups || []) expected.set(group.groupId, { part: index, gist: true })
  }
  for (const part of summaryParts) {
    const index = path.basename(part.file).match(/\d+/u)[0]
    const file = path.join(fast, 'summaries-parts', `part-${index}.json`)
    let authored = {}
    try { if (existsSync(file)) authored = readJson(file) } catch (error) { report(index, `JSON 无法解析：${error.message}`); continue }
    for (const note of Array.isArray(authored.groupNotes) ? authored.groupNotes : []) {
      if (!expected.has(note?.groupId)) { report(index, `的 groupNotes 含本卷不需要关键词的题组 ${note?.groupId}`); continue }
      if (found.has(note.groupId)) { report(index, `的 ${note.groupId} 重复`); continue }
      found.set(note.groupId, { note, part: index })
    }
  }
  const notes = []
  for (const [groupId, { part, gist }] of expected) {
    const hit = found.get(groupId)
    if (!hit) { report(part, `缺 ${groupId} 的关键词`); continue }
    const { note } = hit
    const extra = Object.keys(note).filter((key) => !['groupId', 'keywords', 'gist'].includes(key))
    if (extra.length) report(hit.part, `${groupId} 多了字段 ${extra.join('、')}`)
    for (const issue of groupKeywordIssues(note.keywords)) report(hit.part, `${groupId}：${issue}`)
    if (gist) for (const issue of groupGistIssues(note.gist)) report(hit.part, `${groupId}：${issue}`)
    else if (Object.hasOwn(note, 'gist')) report(hit.part, `${groupId}：只有应用文写 gist`)
    notes.push({ groupId, keywords: note.keywords, ...(gist ? { gist: note.gist } : {}) })
  }
  return { notes, problems }
}

