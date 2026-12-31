// O6 (BUB-683, BUB-691): model essays the answer book prints but the sealed paper lost — a first line kept
// inside its label, one essay stored as two, or a whole essay given up as "not supplied". The capture runs
// again on the sealed page text with the declarations the finding adds; nothing is typed in by hand.
// It also takes off what was captured too much (BUB-597): `duplicates: true` when the answer book prints one essay
// twice and both were kept (2021 新高考Ⅱ), and `tails` for a page mark read into the last line of an essay
// (南开 2026-01 「…the cold air. LAI English」).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { buildSourceReferences } from './ocr-proofread.mjs'
import { missingEssays } from './lib-essay-absence.mjs'
import { NCK1_OCR_CONFIRMATION_FILE_NAME, NCK1_OCR_EVIDENCE_FILE_NAME } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { sourceReferenceBlocks, sourceReferenceSourceView } from '../../server/paper-import/sourceReferences.mjs'
import { readWritingRoleEntries, validateWritingRoleDeclarations } from '../../server/paper-import/sourceReferenceRoleDeclarations.mjs'
import { chineseLinesOf, enumerateSpellingTargets } from '../../server/paper-import/spellingReview.mjs'
import { checkSourceEssays } from '../../shared/paper-qa/sourceEssays.mjs'

export const RECAPTURE_ESSAYS_RULE = 'O6.recapture-essays'

const given = value => typeof value === 'string' && value !== '' && value.trim() === value
const flat = value => value.replace(/\s+/gu, '')
const textOf = block => block.kind === 'paragraph' ? [block.paragraph.text]
  : block.kind === 'table' ? (block.rows ?? []).flatMap(row => (row.cells ?? row).map(cell => cell.text ?? '')) : []
// The stored essay may leave out a line that only says which paragraph follows.
const PARAGRAPH_LABEL = /^para(?:graph)?\.?\s*(?:\d|one|two)\s*[:：.]?$/iu
const own = entry => entry.provenance !== 'unofficial'
const essaysOf = group => (group?.essays.entries ?? []).filter(own).map(entry => sourceReferenceBlocks(entry).flatMap(textOf)
  .map(text => text.replace(/\s*\n\s*/gu, ' ').trim()).filter(Boolean).join('\n'))
// Labels and scoring count too: a line may move from a label into the essay, but none may vanish.
const printedIn = group => flat(['essays', 'scoring'].flatMap(kind => (group?.[kind].entries ?? [])
  .flatMap(entry => [entry.sourceLabel ?? '', ...sourceReferenceBlocks(entry).flatMap(textOf)])).join(''))
const kept = group => new Set(essaysOf(group).map(flat))
// `group` holds every essay `before` held, once each, and nothing was in the essays that went but repeats.
const onlyRepeatsGone = (before, group) => {
  const [old, now] = [before, group].map(kept)
  // Sealed files sort their keys, a fresh capture does not.
  return isDeepStrictEqual(before.scoring, group.scoring) && old.size === now.size && [...old].every(essay => now.has(essay)) && essaysOf(group).length === now.size && essaysOf(before).length > now.size
}

/** Corrections that take the page marks named in `tails` off the end of a printed essay; or { reason }. */
export function tailCorrections(tails, sourceReferences, materialization) {
  if (!Array.isArray(tails) || !tails.length) return { reason: 'tails 要写 paragraphId 和 remove' }
  const corrections = []
  for (const { paragraphId, remove } of tails) {
    const holder = sourceReferences.groups.flatMap(group => group.essays.entries.filter(own).map(entry => ({ group, paragraphs: sourceReferenceBlocks(entry).filter(block => block.kind === 'paragraph').map(block => block.paragraph) })))
      .find(({ paragraphs }) => paragraphs.some(entry => entry.paragraphId === paragraphId))
    const text = holder?.paragraphs.at(-1)?.paragraphId === paragraphId ? holder.paragraphs.at(-1).text : null
    if (!text || !given(remove) || !text.endsWith(` ${remove}`)) return { reason: `${paragraphId} 不是范文最后一段，或末尾不是「${remove}」` }
    const rest = text.slice(0, -remove.length).trimEnd()
    const stored = materialization.groups.find(entry => entry.groupId === holder.group.groupId)?.writingTask?.officialModelAnswer
    // The stored essay, read without the mark, is the proof that the mark is no part of it.
    if (!/[.!?”"]$/u.test(rest) || !flat(stored ?? '').endsWith(flat(rest)) || flat(stored).includes(flat(remove))) return { reason: `「${remove}」去掉后和源稿存的范文对不上，交人工` }
    const word = rest.split(/\s/u).at(-1)
    corrections.push({ paragraphId, before: `${word} ${remove}`, after: word, reason: `「${remove}」是页面上的标记，不是范文` })
  }
  return { corrections }
}
const letters = text => [...text.toLowerCase()].filter(char => /[a-z]/u.test(char)).length

/** The declared lines of one finding on the sealed page text; a declaration replaces an earlier one for its line. */
export function mergeDeclarations(sealed = [], added, confirmation) {
  const lines = confirmation.documents.flatMap(document => document.pages.flatMap((page, index) => (page.orderedItems ?? [])
    .map(item => ({ itemId: item.itemId, page: page.page ?? index + 1, quote: item.text }))))
  const at = new Map(lines.map((line, index) => [line.itemId, index]))
  const entries = new Map(sealed.map(entry => [entry.itemId, entry]))
  for (const entry of added) {
    if (!at.has(entry.itemId)) return { reason: `答案册确认稿里找不到这一行：${entry.itemId}` }
    entries.set(entry.itemId, { ...lines[at.get(entry.itemId)], ...entry })
  }
  return { declarations: [...entries.values()].sort((a, b) => at.get(a.itemId) - at.get(b.itemId)) }
}

/** Corrections name an essay paragraph by its place; an essay put back together moves the places. null: a paragraph has no single match. */
export function followParagraphs(corrections, before, after) {
  const paragraphs = groups => groups.flatMap(group => group.essays.entries.flatMap(sourceReferenceBlocks).filter(block => block.kind === 'paragraph').map(block => block.paragraph))
  const [old, now] = [paragraphs(before), paragraphs(after)]
  const moved = corrections.map(correction => {
    const text = flat(old.find(entry => entry.paragraphId === correction.paragraphId)?.text ?? '')
    const hits = now.filter(entry => text && flat(entry.text).includes(text))
    return hits.length === 1 ? { ...correction, paragraphId: hits[0].paragraphId } : null
  })
  return moved.every(Boolean) ? moved : null
}

/** The stored essay after its lost opening is put back; a correction keeps its place in the wording. */
export function restoreOfficialEssay(stored, corrections, essay) {
  if (!stored?.trim()) return { text: essay, corrections: [] }
  if ([essay, essay.split('\n').filter(line => !PARAGRAPH_LABEL.test(line)).join('\n')].some(text => flat(stored).includes(flat(text)))) return null
  if (!flat(essay).endsWith(flat(stored)) && !flat(essay).startsWith(flat(stored))) return corrections.length ? { reason: '存着的范文有更正，又和重收的对不上，交人工' } : { text: essay, corrections: [] }
  if (flat(essay).startsWith(flat(stored))) return corrections.length ? { reason: '存着的范文有更正，后面又缺字，交人工' } : { text: essay, corrections: [] }
  const missing = flat(essay).length - flat(stored).length
  let count = 0, cut = 0
  while (count < missing) if (!/\s/u.test(essay[cut++])) count += 1
  const head = `${essay.slice(0, cut).trim()}\n`
  return { text: `${head}${stored}`, corrections: corrections.map(entry => ({ ...entry, start: entry.start + head.length })) }
}

/**
 * Plans one finding (detail: { declarations?, tails?, duplicates?, reason, ownerRef? | coordinatorRef? }). Returns { reason } when it
 * cannot be proved, else new copies of the documents it changes and the tasks whose essays changed.
 */
export function planRecapture({ materialization, confirmation, evidence, review, report, sourceReferences: sealed, sourceInput, manifest }, finding,
  { capture = buildSourceReferences } = {}) {
  const { declarations: added = [], tails, duplicates, reason, ownerRef, coordinatorRef } = finding.detail ?? {}
  if (!Array.isArray(added) || !added.length && tails === undefined) return { reason: '没给出要声明的行（declarations）' }
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if (!given(ownerRef) && !given(coordinatorRef)) return { reason: '范文算答案，要写明谁批准（detail.ownerRef，或协调安排的 detail.coordinatorRef）' }
  if (!sealed?.groups) return { reason: '这份卷没有封存的参考范文文件' }
  // Our own sample essay (v7) stands beside what the page prints: it is set aside and put back untouched.
  const sourceReferences = sourceReferenceSourceView(sealed)
  const written = new Map(sealed.groups.map(group => [group.groupId, group.essays.entries.filter(entry => !own(entry))]))
  if (sourceReferences.wholeDocumentWritingAbsence || sourceReferences.schemaVersion === 'source-references-v6') return { reason: '这份卷的参考范文带人工复核，交人工' }
  const seen = withCorrectedAnswers(materialization, review)
  const run = (writingRoleDeclarations, essayTextCorrections = sourceReferences.essayTextCorrections ?? []) => capture(seen, evidence, confirmation, { sourceDocuments: sourceInput.documents, sourceInput,
    paperName: materialization.paperName, referenceSourceManifest: manifest, figureExclusions: sourceReferences.figureExclusions ?? [],
    essayTextCorrections, ...(writingRoleDeclarations?.length ? { writingRoleDeclarations } : {}) })
  const plain = value => JSON.parse(JSON.stringify(value))
  // What the finding changes must be the only change: without it the capture gives the sealed groups back.
  if (!isDeepStrictEqual(plain(run(sourceReferences.writingRoleDeclarations).groups), plain(sourceReferences.groups))) return { reason: '不加声明重收，和封存的参考范文就不一样，交人工' }
  const merged = mergeDeclarations(sourceReferences.writingRoleDeclarations, added, confirmation)
  if (merged.reason) return merged
  let captured, corrections = sourceReferences.essayTextCorrections ?? []
  try {
    if (merged.declarations.length) readWritingRoleEntries({ entries: merged.declarations })
    const declarations = !merged.declarations.length ? [] : validateWritingRoleDeclarations(merged.declarations, { materialization, confirmation })
    if (corrections.length) corrections = followParagraphs(corrections, run(sourceReferences.writingRoleDeclarations, []).groups, run(declarations, []).groups)
    if (!corrections) return { reason: '范文更正指着的那一段，重收后认不出是哪一段，交人工' }
    if (tails !== undefined) {
      const cut = tailCorrections(tails, { groups: run(declarations, corrections).groups }, materialization)
      if (cut.reason) return cut
      corrections = [...corrections, ...cut.corrections]
    }
    captured = run(declarations, corrections)
  } catch (error) { return { reason: `声明用不了：${error.message}` } }
  const changed = captured.groups.filter(group => !isDeepStrictEqual(plain(group), plain(sourceReferences.groups.find(old => old.groupId === group.groupId))))
  if (!changed.length) return { reason: '重收后和原来一样，没有可改的' }
  for (const group of changed) {
    const old = sourceReferences.groups.find(entry => entry.groupId === group.groupId)
    const before = printedIn(old)
    const marks = letters((tails ?? []).filter(({ paragraphId }) => JSON.stringify(old).includes(JSON.stringify(paragraphId))).map(({ remove }) => remove).join(''))
    if (duplicates === true && onlyRepeatsGone(old, group)) continue
    if (letters(printedIn(group)) + marks < letters(before)) return { reason: `${group.taskType} 重收后英文比原来少，交人工` }
  }
  if (changed.some(group => written.get(group.groupId)?.length && group.essays.entries.length)) return { reason: '这一题有自写范文，原卷范文补回后要先决定留哪篇，交人工' }
  const missing = missingEssays(captured, confirmation, materialization).filter(({ taskType }) => changed.some(group => group.taskType === taskType))
  if (missing.length) return { reason: `重收后仍缺范文：${missing.map(entry => entry.taskType).join('、')}` }
  const next = structuredClone({ materialization, review })
  const removed = []
  for (const group of changed) {
    const index = materialization.groups.findIndex(entry => entry.groupId === group.groupId)
    const pointer = `/groups/${index}/writingTask/officialModelAnswer`
    const essays = essaysOf(group)
    if (!essays.length) continue
    const target = next.review.targets.find(entry => entry.jsonPointer === pointer)
    const stored = materialization.groups[index].writingTask.officialModelAnswer
    // null is the producer's own word for "not kept here"; the lecture then quotes the references. For a paper
    // whose source bytes must stay: 2023 新高考 I joins a paragraph across pages, and today's producer reads the
    // questions reprinted in its answer book as a second key, which that join may not carry.
    // Several printed essays also stay there: the source field holds one essay, never two run together.
    if (stored == null && (finding.detail.sourceKept || essays.length > 1)) continue
    // The raw field keeps one essay when the page prints several; only its own opening is put back.
    const essay = essays.find(text => stored && flat(text).endsWith(flat(stored))) ?? (stored && essays.some(text => flat(stored).includes(flat(text))) ? stored : essays.length === 1 ? essays[0] : null)
    if (essay === null) return { reason: '原卷印了几篇范文，和源稿存的哪一篇都对不上，交人工' }
    const planned = restoreOfficialEssay(stored, target?.corrections ?? [], essay)
    if (!planned) continue
    if (planned.reason) return planned
    if (report?.entries.some(entry => entry.materializationTarget?.jsonPointer === pointer)) return { reason: 'OCR 更正记录指着这一篇，交人工' }
    next.materialization.groups[index].writingTask.officialModelAnswer = planned.text
    if (target) Object.assign(target, { before: planned.text, corrections: planned.corrections })
    removed.push({ pointer, before: stored ?? null })
  }
  // A task that had no essay had no review target either.
  const reviewed = new Map(next.review.targets.map(target => [target.jsonPointer, target]))
  next.review.targets = enumerateSpellingTargets(next.materialization, { named: chineseLinesOf(next.review) }).map(target => reviewed.get(target.jsonPointer)
    ?? { ...target, decision: 'unchanged', note: '', corrections: [] })
  const { groups, structuredScoring, schemaVersion, figureExclusions, producerVersion, alternateAnswerScope, writingRoleDeclarations } = captured
  const { writingRoleDeclarations: _, essayTextCorrections: __, ...kept } = sourceReferences
  const references = { ...kept, schemaVersion: schemaVersion ?? (structuredScoring ? 'source-references-v2' : 'source-references-v1'), groups, producerVersion, ...(corrections.length ? { essayTextCorrections: corrections } : {}),
    ...(figureExclusions ? { figureExclusions } : {}), ...(writingRoleDeclarations?.length ? { writingRoleDeclarations } : {}), ...(alternateAnswerScope ? { alternateAnswerScope } : {}) }
  if (sealed !== sourceReferences) {
    Object.assign(references, { schemaVersion: sealed.schemaVersion, sourceSchemaVersion: references.schemaVersion })
    references.groups = references.groups.map(group => ({ ...group, essays: { ...group.essays, entries: [...group.essays.entries, ...(written.get(group.groupId) ?? [])] } }))
  }
  const officials = new Map(next.materialization.groups.map(group => [group.groupId, group.writingTask?.officialModelAnswer]))
  const open = checkSourceEssays(references, officials)
  if (open.length) return { reason: `重收后数据检查没过：${open.map(entry => `${entry.ruleId} ${entry.excerpt}`).join('；')}` }
  return { materialization: next.materialization, review: next.review, sourceReferences: references, sourceChanged: removed.length > 0,
    essays: changed.map(group => ({ groupId: group.groupId, taskType: group.taskType, essays: essaysOf(group) })), removed }
}

// A corrected essay paragraph is checked against the answer as the review reads it, so the capture sees the corrected answers.
function withCorrectedAnswers(materialization, review) {
  const copy = structuredClone(materialization)
  for (const { jsonPointer, corrections = [] } of review.targets) {
    const task = copy.groups[Number(/^\/groups\/(\d+)\/writingTask\/officialModelAnswer$/u.exec(jsonPointer)?.[1] ?? -1)]?.writingTask
    if (task) for (const { start, before, after } of [...corrections].sort((a, b) => b.start - a.start)) task.officialModelAnswer = `${task.officialModelAnswer.slice(0, start)}${after}${task.officialModelAnswer.slice(start + before.length)}`
  }
  return copy
}

/** Reads what the capture needs from a sealed bundle. */
export function recaptureInput(bundle, manifest) {
  const at = file => path.join(bundle, file)
  const bytes = file => readFileSync(at(path.join('materialization', file)))
  return { manifest, sourceInput: { documents: manifest.documents.map(document => ({ ...document, bytes: new Uint8Array(readFileSync(at(document.path))) })),
    ocrSourceBytes: { evidenceBytes: bytes(NCK1_OCR_EVIDENCE_FILE_NAME), confirmationBytes: bytes(NCK1_OCR_CONFIRMATION_FILE_NAME) } },
  evidence: JSON.parse(bytes(NCK1_OCR_EVIDENCE_FILE_NAME)) }
}
