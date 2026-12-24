#!/usr/bin/env node
// BUB-615: the reviewed place of every printed line in the application writing box, when the import put
// a closing line, date or signature on top, or stored several lines as one (rule G2).
//   --roles "salutation,closing"   one role per printed line, in printed order:
//                                  title, salutation, opening (above the writing room), closing, signature (below).
//                                  `prompt` gives a line back to the prompt: the original prints it there,
//                                  right under the notice, above the writing room.
//                                  Without --roles: what the lines' places on the page say.
// Writes writing-givens-review-v1.json (ADR-0032) in the paper directory. The text stays the source's.
//
//   node scripts/import-pipeline/writing-given-places.mjs <paperDir> [--roles "…"] --reason "<原页怎么印的>" [--write]
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { deriveNck1MaterializationBundle } from '../../server/paper-canonical/nck1MaterializationAdapter.mjs'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { WRITING_GIVENS_REVIEW_FILE, WRITING_GIVENS_REVIEW_SCHEMA_VERSION } from '../../server/paper-import/writingGivensReview.mjs'
import { blockText, givenPlacement } from '../../shared/paper-canonical/applicationPromptGivens.mjs'
import { resolveWritingGivenBlocks } from '../../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { checkGivenPlaces, givenLines, roomBetween, WRITING_ROOM_LINES } from '../../shared/paper-qa/writingGivenRoles.mjs'

function fail(message) {
  // The repair command skips a finding stopped with this code, as for the prompt-settled parts.
  throw Object.assign(new Error(`写作框的位置没有改：${message}`), { code: 'WRITING_PROMPT_GIVENS_STOPPED' })
}

// The page itself must say so: each line sits on the page right under the prompt line before it.
export function requirePromptPlace(group, lines, wanted) {
  for (const [index, { blockId, line, text }] of lines.entries()) {
    if (wanted[index] !== 'prompt') continue
    if (line !== undefined) fail(`「${text}」和别的行粘成一段，只能整段放回题目`)
    const at = group.blocks.findIndex(block => block.blockId === blockId)
    const room = roomBetween(group.blocks[at - 1], group.blocks[at])
    if (room === null || room < -0.5 || room >= WRITING_ROOM_LINES) fail(`「${text}」在原页上没有紧跟着题目`)
  }
}

export function planWritingGivenPlaces({ paperDir, roles, reason }) {
  if (!reason?.trim()) fail('要写明依据（原页第几页、怎么印的）')
  const file = path.join(paperDir, WRITING_GIVENS_REVIEW_FILE)
  const { sourceInput: { writingGivensReviewBytes: _existing, ...sourceInput } } = loadNck1ReviewSource(paperDir)
  const derived = deriveNck1MaterializationBundle(sourceInput)
  if (derived.issues.length) fail(`原稿推导不通过：${derived.issues[0].message}`)
  const groups = derived.materialization.groups.filter(group => group.family === 'application-writing' && group.writingTask)
  if (groups.length !== 1) fail(`应用文题组有 ${groups.length} 个`)
  const [group] = groups
  const existing = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
  if (existing?.groups.some(entry => entry.givens)) fail('写作框里的文字是补上的，不是原稿里的')
  const skeleton = group.writingTask.givenSkeleton ?? []
  const blocks = resolveWritingGivenBlocks(group.blocks, group.writingTask, group.family, { allowMultipleApplicationNotices: true })
  if (!skeleton.length || blocks?.length !== skeleton.length) fail('写作框里没有原稿的给定内容')
  const givens = skeleton.map((part, index) => ({ text: part.text, role: part.role, source: blocks[index].source, blockId: blocks[index].blockId }))
  const wanted = roles ?? checkGivenPlaces(givens)[0]?.roles
  if (!wanted) fail('各行的位置没有问题；确实要改的用 --roles 写明每行的角色')
  const lines = givens.flatMap((given) => {
    const split = givenLines([given])
    return split.length > 1 ? split.map((line, index) => ({ blockId: given.blockId, line: index, text: line.text })) : [{ blockId: given.blockId, text: given.text }]
  })
  if (wanted.length !== lines.length) fail(`框里印了 ${lines.length} 行（${lines.map(line => line.text).join(' / ')}），角色给了 ${wanted.length} 个`)
  if (wanted.some(role => role !== 'prompt' && !givenPlacement(role))) fail('角色只能是 title、salutation、opening、closing、signature，或放回题目的 prompt')
  if (wanted.includes('prompt')) requirePromptPlace(group, lines, wanted)
  if (lines.length === givens.length && wanted.every((role, index) => role === givens[index].role)) fail('和现在的一样，不用改')
  const placed = lines.map(({ blockId, line }, index) => ({ blockId, ...(line === undefined ? {} : { line }), role: wanted[index] }))
  const review = { schemaVersion: WRITING_GIVENS_REVIEW_SCHEMA_VERSION, paperId: derived.materialization.paperId,
    materializationSha256: sha256(sourceInput.materializationBytes), reviewedBy: 'import_agent', groups: [{ groupId: group.groupId, placed, reason }] }
  const bytes = Buffer.from(`${JSON.stringify(review, null, 2)}\n`)
  const applied = deriveNck1MaterializationBundle({ ...sourceInput, writingGivensReviewBytes: new Uint8Array(bytes) })
  if (applied.issues.length) fail(`写入后推导不通过：${applied.issues[0].message}`)
  const after = applied.source.groups.find(candidate => candidate.groupId === group.groupId)
  const text = new Map(after.content.blocks.map(block => [block.nodeId, blockText(block)]))
  return { review, bytes, printed: (after.variant.givenSkeleton.parts ?? []).map(part => ({ role: part.role, placement: part.placement, text: text.get(part.blockRef) })) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { roles: { type: 'string' }, reason: { type: 'string' }, write: { type: 'boolean', default: false } } })
  try {
    if (positionals.length !== 1) fail('用法：writing-given-places.mjs <paperDir> [--roles "salutation,closing"] --reason "…" [--write]')
    const paperDir = path.resolve(positionals[0])
    const plan = planWritingGivenPlaces({ paperDir, roles: values.roles?.split(',').map(role => role.trim()), reason: values.reason })
    if (values.write) writeFileSync(path.join(paperDir, WRITING_GIVENS_REVIEW_FILE), plan.bytes)
    console.log(JSON.stringify({ written: values.write, file: WRITING_GIVENS_REVIEW_FILE, printed: plan.printed }, null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
