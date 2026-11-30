import { exactKeys } from './stable.mjs'

export const LISTENING_SOURCE_DECISION_VERSION = 'listening-source-decision-v1'
export const LISTENING_SOURCE_DECISION_VERSION_V2 = 'listening-source-decision-v2'
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const digest = value => /^sha256:[a-f0-9]{64}$/u.test(value || '')
export const listeningDecisionFailure = message => { throw new Error(`Listening source decision: ${message}`) }

// Whole printed lines: a diamond marker, an English headword/phrase, then
// Chinese gloss text. Source admission separately proves location and order.
const vocabularyNote = /^◆[ \t]*[A-Za-z]+(?:['’-][A-Za-z]+)*(?:[ \t]+[A-Za-z]+(?:['’-][A-Za-z]+)*)*[ \t\u3000]+\p{Script=Han}[\p{Script=Han} \t\u3000、，；。！？（）]*$/u

export function printedVocabularyNoteStart(text, notes) {
  const suffix = `\n${notes.map(note => note.text).join('\n')}`
  return text.length > suffix.length && text.endsWith(suffix) ? text.length - suffix.length + 1 : -1
}

// A closed source-reader decision, not a second transcript/Canonical model.
export function validateListeningSourceDecision(value) {
  const fail = listeningDecisionFailure
  if (!exactKeys(value, ['schemaVersion', 'documentId', 'sourceSetDigest', 'evidenceDigest',
    'confirmationSha256', 'heading', 'start', 'end', 'roles', 'sourceReview',
    ...(Object.hasOwn(value ?? {}, 'markers') ? ['markers'] : [])])
    || ![LISTENING_SOURCE_DECISION_VERSION, LISTENING_SOURCE_DECISION_VERSION_V2].includes(value.schemaVersion)
    || !nonempty(value.documentId)
    || ![value.sourceSetDigest, value.evidenceDigest, value.confirmationSha256].every(digest)
    || !exactKeys(value.sourceReview, ['reviewedBy', 'originalPagesReviewed', 'allSpeechRetained', 'reason'])
    || value.sourceReview.reviewedBy !== 'import_agent' || value.sourceReview.originalPagesReviewed !== true
    || value.sourceReview.allSpeechRetained !== true || !nonempty(value.sourceReview.reason)
    || !Array.isArray(value.roles) || value.roles.length > 256) fail('invalid closed decision or original-page review')
  for (const [key, address] of [['heading', value.heading], ['start', value.start], ['end', value.end]]) {
    if (key !== 'start' && address === null) continue
    if (!exactKeys(address, ['itemId', 'text']) || !nonempty(address.itemId) || !nonempty(address.text)) {
      fail(`${key} needs one complete source item`)
    }
  }
  if (Object.hasOwn(value, 'markers')) {
    if (!Array.isArray(value.markers) || value.markers.length !== 10
      || value.markers.some((marker, index) => !exactKeys(marker, ['number', 'itemId', 'page', 'text'])
        || marker.number !== index + 1 || !nonempty(marker.itemId) || !nonempty(marker.text)
        || !Number.isInteger(marker.page) || marker.page < 1)) fail('invalid declared Text 1–10 markers')
  }
  const notesEnabled = value.schemaVersion === LISTENING_SOURCE_DECISION_VERSION_V2
  if (notesEnabled && !value.roles.some(role => role?.role === 'vocabulary_note')) fail('v2 requires a printed vocabulary note role')
  for (const role of value.roles) {
    const isNote = role?.role === 'vocabulary_note'
    if (!exactKeys(role, ['role', 'nextTextNumber', 'questionNumbers', 'fragments'])
      || !['example', 'cue', 'speech', 'vocabulary_note'].includes(role.role)
      || !(role.nextTextNumber === null || Number.isInteger(role.nextTextNumber) && role.nextTextNumber >= 1 && role.nextTextNumber <= 10)
      || !Array.isArray(role.questionNumbers)
      || role.questionNumbers.some(number => !Number.isInteger(number) || number < 1 || number > 20)
      || new Set(role.questionNumbers).size !== role.questionNumbers.length
      || role.role !== 'cue' && !isNote && (role.nextTextNumber !== null || role.questionNumbers.length)
      || isNote && (!notesEnabled || role.questionNumbers.length || role.nextTextNumber === 1)
      || !Array.isArray(role.fragments) || !role.fragments.length || role.fragments.length > 256) fail('invalid source role')
    for (const fragment of role.fragments) {
      if (!exactKeys(fragment, ['itemId', 'start', 'end', 'text', ...(isNote ? ['page'] : [])]) || !nonempty(fragment.itemId)
        || !Number.isInteger(fragment.start) || !Number.isInteger(fragment.end) || fragment.start < 0
        || fragment.end <= fragment.start || typeof fragment.text !== 'string'
        || fragment.text.length !== fragment.end - fragment.start) fail('invalid UTF-16 fragment')
      if (isNote && (!Number.isInteger(fragment.page) || fragment.page < 1
        || fragment.start !== 0 || !vocabularyNote.test(fragment.text))) fail('invalid printed vocabulary note fragment')
    }
  }
  return value
}
