import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { hashPhraseBlock, indexPhraseOccurrence } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import { splitOtterOccurrences } from '../split-otter-occurrences.mjs'

export const text = 'She gave it up and made up her mind.'
export const laterText = 'Rain fell. Due to fog, we waited. Due to rain, we stayed.'
const takeOffSentence = 'They took off.'
export const takeOffText = `The 🦦 stayed. ${takeOffSentence} ${takeOffSentence}`
export const officeText = 'They took office.'
export const source = {
  paperId: 'paper-phrases', sourceRevision: 'rev-1',
  streams: [{
    streamId: 'passage', groupId: 'g', role: 'passage-body', text,
    leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: text.length }],
  }, {
    streamId: 'later', groupId: 'g', role: 'passage-body', text: laterText,
    leaves: [{ kind: 'paragraph', id: 'p2', start: 0, end: laterText.length }],
  }, {
    streamId: 'office', groupId: 'g', role: 'passage-body', text: officeText,
    leaves: [{ kind: 'paragraph', id: 'office', start: 0, end: officeText.length }],
  }, ...['anchored', 'ambiguous'].map(streamId => ({
    streamId, groupId: 'g', role: 'passage-body', text: takeOffText,
    leaves: [{ kind: 'paragraph', id: streamId, start: 0, end: takeOffText.length }],
  }))],
}

export function installOtterPhraseFixture(root) {
  const dir = path.join(root, 'server/paper-dictionary/otter-data')
  mkdirSync(path.join(dir, 'entries'), { recursive: true })
  const counts = { gaokao: 1, mock: 0 }
  const entries = [
    { entryId: 'w:give', headword: 'give', forms: [{ form: 'gave' }], relatedPhrases: ['w:give-up'], glossZh: '给' },
    { entryId: 'w:run', headword: 'run', glossZh: '跑' },
    { entryId: 'w:child', headword: 'child', glossZh: '孩子' },
    { entryId: 'w:account', headword: 'account', glossZh: '考虑到（take into account）' },
    { entryId: 'w:saw', headword: 'saw', glossZh: '锯子' },
    { entryId: 'w:see', headword: 'see', forms: [{ form: 'saw' }], glossZh: '看见' },
    { entryId: 'w:cant', headword: "can't", glossZh: '不能' },
    { entryId: 'w:make', headword: 'make',
      forms: [...['made', 'makes', 'making'].map(form => ({ form })), { form: 'maked', tags: ['nonstandard'] }], glossZh: '做' },
    { entryId: 'w:make-sure', headword: 'make sure', kind: 'phrase', glossZh: '确保' },
    { entryId: 'w:give-up', headword: 'give up', kind: 'phrase', variants: ['gave up'], relatedPhrases: ['w:give'], glossZh: '放弃' },
    { entryId: 'w:make-up-ones-mind', headword: "make up one's mind", kind: 'phrase',
      variants: ["made up one's mind"], glossZh: '下定决心' },
    { entryId: 'w:due-to', headword: 'due to', kind: 'phrase', glossZh: '由于',
      exampleText: 'Due to fog, we waited.', locator: { paragraphId: 'p2', sentence: 2 } },
    { entryId: 'w:take-off', headword: 'take off', kind: 'phrase', glossZh: '起飞',
      variants: ['took off'],
      exampleText: takeOffSentence, locator: { paragraphId: 'ambiguous', sentence: 2 } },
  ]
  const rows = [
    { entryId: 'w:give', start: 4, end: 8 },
    { entryId: 'w:give-up', start: 4, end: 14, parts: [[4, 8], [12, 14]] },
    { entryId: 'w:make-up-ones-mind', start: 19, end: 35 },
  ]
  for (const { glossZh, exampleText = text, locator = { paragraphId: 'p1', sentence: 1 }, ...entry } of entries) {
    writeFileSync(path.join(dir, 'entries', `${entry.entryId}.json`), JSON.stringify({
      version: 1, lists: entry.kind === 'phrase' ? [] : ['3000'], variants: [], forms: [], pronunciations: [], counts, ...entry,
      senses: [{ senseId: `${entry.entryId}#s1`, pos: entry.kind === 'phrase' ? '短语' : 'v.', glossZh, origin: 'gaokao', counts, folded: false,
        examples: [{ exampleId: `${entry.entryId}#e1`, text: exampleText, source: {
          paperId: source.paperId, groupId: 'g', paperTitle: '短语测试卷', locator,
        } }] }],
    }))
  }
  const occurrences = rows.map(row => ({
    ...row, ...indexPhraseOccurrence(text, { start: 0, text }, [row.start, row.end], row.parts),
    paperId: source.paperId, groupId: 'g', paragraphId: 'p1', sentence: 1,
    senseId: `${row.entryId}#s1`,
  }))
  occurrences.push({
    paperId: source.paperId, groupId: 'g', paragraphId: 'p2', sentence: 2,
    start: 0, end: 6, surface: 'Due to', entryId: 'w:due-to', senseId: 'w:due-to#s1',
  })
  const sentenceStart = takeOffText.lastIndexOf(takeOffSentence)
  const start = takeOffText.lastIndexOf('took off')
  const takeOff = { paperId: source.paperId, groupId: 'g', sentence: 2, entryId: 'w:take-off', senseId: 'w:take-off#s1' }
  occurrences.push({
    ...takeOff, paragraphId: 'anchored', blockHash: hashPhraseBlock(takeOffText),
    ...indexPhraseOccurrence(takeOffText, { start: sentenceStart, text: takeOffSentence }, [start, start + 8]),
  }, {
    ...takeOff, paragraphId: 'ambiguous', start: 5, end: 13, surface: 'took off',
  }, {
    ...takeOff, paragraphId: 'office', sentence: 1, start: 5, end: 13, surface: 'took off',
    sentenceText: 'They took off',
  })
  writeFileSync(path.join(dir, 'occurrence-senses.ndjson'), occurrences.map(row => JSON.stringify(row)).join('\n'))
  splitOtterOccurrences(dir, path.join(dir, 'occurrences'))
}
