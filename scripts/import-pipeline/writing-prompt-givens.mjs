#!/usr/bin/env node
// ADR-0032: print into the application writing box what the prompt settles, when the notice promises
// printed text and the import never received the answer sheet that carried it:
//   --title "<题干里的题目>"        a title the prompt states word for word (「以 X 为题」);
//   --letter-to "<题干里的收信人>"  a letter or email: 「Dear X,」 on top, 「Yours,」「Li Hua」 at the end.
//   --owner-part "<role>=<text>" (repeatable) --owner-ref "<出处>"   text the Owner found and supplied;
//                                  roles: title, salutation, opening, closing, signature.
// Writes writing-givens-review-v1.json in the paper directory. Names must stand in the prompt; a
// recipient the prompt does not name stops the command. Run again to add a part that is still missing
// (a first sentence found later): parts already in the file stay as they are and cannot be replaced.
//
//   node scripts/import-pipeline/writing-prompt-givens.mjs <paperDir> (--title "…" | --letter-to "…" | --owner-part "role=…" --owner-ref "…") --reason "<依据>" [--write]
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { deriveNck1MaterializationBundle } from '../../server/paper-canonical/nck1MaterializationAdapter.mjs'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { WRITING_GIVENS_REVIEW_FILE, WRITING_GIVENS_REVIEW_SCHEMA_VERSION } from '../../server/paper-import/writingGivensReview.mjs'
import { blockText, PROMPT_GIVENS } from '../../shared/paper-canonical/applicationPromptGivens.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { promisedParts } from '../../shared/paper-qa/writingGivens.mjs'

function fail(message) {
  throw Object.assign(new Error(`题干给定内容没有写入：${message}`), { code: 'WRITING_PROMPT_GIVENS_STOPPED' })
}

// The writer asks for a letter or email in these words; an article or a speech prints no 「Dear」. The
// letter somebody else wrote (「Chris 写信告诉你」「给你写了封邮件」) is background, not the task.
const LETTER = /(?:封|写|回|发)[^，。；\n]{0,12}(?:信|邮件)|\b(?:letter|email|e-mail)\b/iu
const LETTER_TO_STUDENT = new RegExp([
  '(?:[给向]|(?:信|邮件)(?:告诉|邀请|询问|问|想?请))你(?!的|[^，。；]{0,8}(?:朋友|笔友|外教|老师|同学|伙伴))', '(?:发|寄|写)来',
  '\\b(?:sent|wrote|written) you\\b'].join('|'), 'u')
const asksForLetter = text => text.split(/[，。；：,;:\n]/u).map(clause => clause.replace(/来(?:信|邮件)/gu, ''))
  .some(clause => LETTER.test(clause) && !LETTER_TO_STUDENT.test(clause))

const ROLE_ORDER = ['title', 'salutation', 'opening', 'closing', 'signature']

// 「Chris」 is not in 「Christine」.
export function cutsWord(text, start, end) {
  const letter = character => /[A-Za-z]/u.test(character ?? '')
  return letter(text[start]) && letter(text[start - 1]) || letter(text[end - 1]) && letter(text[end])
}

function wholeWords(text, named) {
  for (let start = text.indexOf(named); start >= 0; start = text.indexOf(named, start + 1)) {
    if (!cutsWord(text, start, start + named.length)) return start
  }
  return -1
}

function locate(paragraphs, role, named) {
  if (!named?.trim() || named !== named.trim()) fail('题目或收信人不能为空，首尾不能有空格')
  for (const block of paragraphs) {
    const start = wholeWords(blockText(block), named)
    if (start < 0) continue
    const text = PROMPT_GIVENS.get(role).compose(named)
    if (text === null) fail(`「${named}」不能直接当${role === 'salutation' ? '收信人' : '署名'}印上`)
    return { role, blockId: block.nodeId, start, end: start + named.length, text }
  }
  return fail(`题干里没有「${named}」`)
}

/** The parts the prompt settles, for a group whose notice promises printed text. */
export function locatePromptGivens(paragraphs, { title, letterTo, ownerParts, ownerRef }) {
  if ([title, letterTo, ownerParts].filter(value => value !== undefined).length !== 1) fail('--title、--letter-to、--owner-part 要正好给一种')
  if ((ownerParts === undefined) !== (ownerRef === undefined)) fail('--owner-part 要和 --owner-ref（Owner 在哪里给的）一起用')
  const texts = paragraphs.map(blockText)
  const promises = promisedParts(texts)
  if (!promises.length) fail('「注意」没有说框里印有给定内容')
  if (ownerParts !== undefined) {
    const roles = ownerParts.map(part => ROLE_ORDER.indexOf(part.role))
    if (!roles.length || roles.includes(-1) || new Set(roles).size !== roles.length) fail(`Owner 给的每一项要写明是哪一项，不能重复：${ROLE_ORDER.join(' / ')}`)
    return ownerParts.map(({ role, text }) => ({ role, text, ownerRef })).sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role))
  }
  if (title !== undefined) {
    if (!promises.some(part => part.roles.includes('title'))) fail('「注意」没有说题目已写好')
    return [locate(paragraphs, 'title', title)]
  }
  if (!texts.some(asksForLetter)) fail('题干没有要求写信或写邮件')
  return [locate(paragraphs, 'salutation', letterTo), locate(paragraphs, 'closing', '李华'), locate(paragraphs, 'signature', '李华')]
}

function deriveWithGivens(sourceInput, bytes) {
  const applied = deriveNck1MaterializationBundle({ ...sourceInput, writingGivensReviewBytes: new Uint8Array(bytes) })
  if (applied.issues.length) fail(`写入后推导不通过：${applied.issues[0].message}`)
  return applied
}

/** The first quoted part whose word goes on past its place in the prompt, or undefined. */
export function grownGiven(blocks, givens) {
  for (const { blockId, start, end } of givens) {
    if (blockId === undefined) continue
    const text = blockText(blocks.find(block => block.nodeId === blockId))
    if (cutsWord(text, start, end)) return text.slice(start, end)
  }
}

/** The bytes of an earlier overlay bound to the materialization as it is now. The derivation checks
 * that every part still reads the same at its place in the prompt; a word that grew there (Black, now
 * Blackwell) is refused here. Placed lines are judged by eye. */
export function replayWritingPromptGivens({ paperDir, review }) {
  if (review.groups.some(group => group.placed)) fail('框里各行的位置要对照原页重新看，运行 writing-given-places.mjs')
  const { sourceInput: { writingGivensReviewBytes: _stale, ...sourceInput } } = loadNck1ReviewSource(paperDir)
  const bytes = Buffer.from(`${JSON.stringify({ ...review, materializationSha256: sha256(sourceInput.materializationBytes) }, null, 2)}\n`)
  const applied = deriveWithGivens(sourceInput, bytes)
  for (const { groupId, givens } of review.groups) {
    const blocks = applied.source.groups.find(group => group.groupId === groupId).content.blocks
    const grown = grownGiven(blocks, givens)
    if (grown) fail(`题干里「${grown}」现在是另一个词的一部分`)
  }
  return bytes
}

/** Plan the overlay without writing it. */
export function planWritingPromptGivens({ paperDir, title, letterTo, ownerParts, ownerRef, reason }) {
  if (!reason?.trim()) fail('要写明依据')
  const file = path.join(paperDir, WRITING_GIVENS_REVIEW_FILE)
  const existing = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
  const { sourceInput: { writingGivensReviewBytes: _existing, ...sourceInput } } = loadNck1ReviewSource(paperDir)
  const derived = deriveNck1MaterializationBundle(sourceInput)
  if (derived.issues.length) fail(`原稿推导不通过：${derived.issues[0].message}`)
  const groups = derived.source.groups.filter(group => group.variant?.family === 'application-writing')
  if (groups.length !== 1) fail(`应用文题组有 ${groups.length} 个`)
  const [group] = groups
  if (group.variant.givenSkeleton?.presence !== 'none') fail('写作框里已有给定内容；原材料里有的走 ocr-proofread.mjs writing-givens')
  const paragraphs = group.variant.promptBlockRefs.map(ref => group.content.blocks.find(block => block.nodeId === ref))
    .filter(block => block.kind === 'paragraph')
  const added = locatePromptGivens(paragraphs, { title, letterTo, ownerParts, ownerRef })
  const kept = existing?.groups.find(entry => entry.groupId === group.groupId)
  const repeated = added.filter(part => kept?.givens.some(old => old.role === part.role))
  if (repeated.length) fail(`${repeated.map(part => part.role).join('、')} 已经补过；已补的不改写，只能加还缺的项`)
  const givens = [...(kept?.givens ?? []), ...added].sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role))
  const review = {
    schemaVersion: WRITING_GIVENS_REVIEW_SCHEMA_VERSION, paperId: derived.materialization.paperId,
    materializationSha256: sha256(sourceInput.materializationBytes), reviewedBy: 'import_agent',
    groups: [{ groupId: group.groupId, givens, reason: kept ? `${kept.reason}；${reason}` : reason }],
  }
  const bytes = Buffer.from(`${JSON.stringify(review, null, 2)}\n`)
  const applied = deriveWithGivens(sourceInput, bytes)
  return { review, bytes, givenSkeleton: applied.source.groups.find(candidate => candidate.groupId === group.groupId).variant.givenSkeleton }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    title: { type: 'string' }, 'letter-to': { type: 'string' }, 'owner-part': { type: 'string', multiple: true }, 'owner-ref': { type: 'string' }, reason: { type: 'string' }, write: { type: 'boolean', default: false } } })
  try {
    if (positionals.length !== 1) fail('用法：writing-prompt-givens.mjs <paperDir> (--title "…" | --letter-to "…" | --owner-part "role=…" --owner-ref "…") --reason "…" [--write]')
    const paperDir = path.resolve(positionals[0])
    const plan = planWritingPromptGivens({ paperDir, title: values.title, letterTo: values['letter-to'],
      ownerParts: values['owner-part']?.map(part => ({ role: part.split('=')[0], text: part.slice(part.indexOf('=') + 1) })), ownerRef: values['owner-ref'], reason: values.reason })
    if (values.write) writeFileSync(path.join(paperDir, WRITING_GIVENS_REVIEW_FILE), plan.bytes)
    console.log(JSON.stringify({ written: values.write, file: WRITING_GIVENS_REVIEW_FILE, ...plan.review.groups[0] }, null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
