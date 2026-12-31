// O5 (BUB-612): the import stored one task's model essay a second time under the other writing task
// (柯桥 2026-05: the continuation held the application essay). The essay the paper prints for the
// task goes in its place. Two records must agree on it: the confirmed page text and the declared
// source reference of the same task. A wording change is not this; a missing essay is not either.
import { sourceReferenceBlocks } from '../../server/paper-import/sourceReferences.mjs'

export const MISPLACED_ESSAY_RULE = 'O5.misplaced-essay'

const ESSAY = /^\/groups\/(\d+)\/writingTask\/officialModelAnswer$/u
const given = value => typeof value === 'string' && value !== '' && value.trim() === value
const flat = value => value.replace(/\s+/gu, '')

/**
 * Plans one finding (detail: { jsonPointer, firstItemId, lastItemId, reason, ownerRef? | coordinatorRef? }).
 * Returns { reason } when it cannot be proved, else new copies of the documents it changes.
 */
export function planMisplacedEssay({ materialization, confirmation, review, report, sourceReferences, documents = {} }, finding) {
  const { jsonPointer, firstItemId, lastItemId, reason, ownerRef, coordinatorRef } = finding.detail ?? {}
  if (![jsonPointer, firstItemId, lastItemId].every(given)) return { reason: '没给出范文的位置和原卷上的首行、末行（jsonPointer、firstItemId、lastItemId）' }
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  if (!given(ownerRef) && !given(coordinatorRef)) return { reason: '范文算答案，要写明谁批准（detail.ownerRef，或协调安排的 detail.coordinatorRef）' }
  const [, index] = jsonPointer.match(ESSAY) ?? []
  const group = materialization.groups[index]
  const stored = group?.writingTask?.officialModelAnswer
  if (typeof stored !== 'string' || !stored) return { reason: `${jsonPointer} 没有参考范文` }
  if (!materialization.groups.some(other => other !== group && flat(other.writingTask?.officialModelAnswer ?? '') === flat(stored))) {
    return { reason: '这一篇和另一道写作题的范文不同，不是放重了，交人工' }
  }
  const answers = new Set(materialization.documents.filter(document => document.role === 'official_answers').map(document => document.documentId))
  const pages = confirmation.documents.filter(document => answers.has(document.documentId)).map(document => document.pages.flatMap(page => page.orderedItems))
  const items = pages.find(list => list.some(item => item.itemId === firstItemId)) ?? []
  const [first, last] = [firstItemId, lastItemId].map(id => items.findIndex(item => item.itemId === id))
  if (first < 0 || last < first) return { reason: '答案册确认稿里找不到这几行，或首行排在末行后面' }
  const printed = items.slice(first, last + 1).map(item => item.text).join('\n')
  if (flat(printed) === flat(stored)) return { reason: '现在放的就是原卷这几行，放重的是另一道' }
  // The page breaks lines where the paper ends; the declared paragraphs do not, and those are what a reader sees.
  const essay = (sourceReferences?.groups.find(entry => entry.groupId === group.groupId)?.essays.entries ?? [])
    .filter(entry => entry.provenance !== 'unofficial')
    .map(entry => sourceReferenceBlocks(entry).flatMap(block => (block.kind === 'paragraph' ? [block.paragraph.text.replace(/\s*\n\s*/gu, ' ').trim()] : [])).join('\n'))
    .find(text => flat(text) === flat(printed))
  if (!essay) return { reason: '这几行和这道题登记的参考范文不同，交人工' }
  if (Object.values(documents).some(document => document?.taskType && group.family.startsWith(document.taskType) || JSON.stringify(document).includes(JSON.stringify(group.groupId)))) return { reason: '讲评写着这道写作题，要先对一遍，交人工' }
  const next = structuredClone({ materialization, review })
  const target = next.review.targets.find(entry => entry.jsonPointer === jsonPointer)
  if (target?.before !== stored || target.corrections.length) return { reason: `${jsonPointer} 已有更正，或和原文审查对不上` }
  if (report?.entries.some(entry => entry.materializationTarget?.jsonPointer === jsonPointer)) return { reason: 'OCR 更正记录指着这一篇，交人工' }
  next.materialization.groups[index].writingTask.officialModelAnswer = essay
  target.before = essay
  return { ...next, pointer: jsonPointer, removed: stored }
}
