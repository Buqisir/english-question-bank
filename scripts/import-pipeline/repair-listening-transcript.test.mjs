import { deepStrictEqual, throws } from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { LISTENING_STAGED_ANALYSIS_FILE_NAME } from '../../server/paper-import-ai/analyzeListening.mjs'
import { lectureLeftOut, refreshAnalysis } from './repair-listening-transcript.mjs'

const lines = (texts, speaker) => {
  let start = 0
  return texts.map((en, index) => {
    const row = { id: `s${index + 1}`, en, utf16Start: start, utf16End: start + en.length, passes: [], ...speaker }
    start += en.length + 1
    return row
  })
}

function refresh(t, before, after, { speakers = [], from = {}, to = { speaker: null } } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'repair-transcript-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, LISTENING_STAGED_ANALYSIS_FILE_NAME)
  writeFileSync(file, JSON.stringify({ materials: { seg: { segmentId: 'seg', questionIds: [], transcript: before.join(' '),
    sentences: lines(before, from).map((row, index) => ({ ...row, zh: `译${index + 1}` })) } }, questions: {} }))
  const text = after.join(' ')
  const aligned = [{ segment: 'seg', degraded: false, sentences: lines(after, to) }]
  const untranslated = refreshAnalysis(dir, { listening: { transcript: [{ segmentId: 'seg', text }] } },
    aligned, new Set(['seg']), new Set(speakers))
  return { untranslated, zh: JSON.parse(readFileSync(file, 'utf8')).materials.seg.sentences.map(row => row.zh ?? null) }
}

test('editing one sentence of a monologue keeps the other translations and names the one to redo', t => {
  deepStrictEqual(refresh(t, ['Hello all.', 'We meet at too.', 'Thank you.'], ['Hello all.', 'We meet at two.', 'Thank you.']), {
    untranslated: [{ segmentId: 'seg', id: 's2', en: 'We meet at two.' }], zh: ['译1', null, '译3'],
  })
})

test('a sentence that gained a speaker never inherits the unlabelled translation', t => {
  throws(() => refresh(t, ['Hello all.', 'Thank you.'], ['Hello all.', 'Thank you.'], { speakers: ['seg'], to: { speaker: 'M' } }),
    /缺少逐句译文/u)
})

test('names the unedited segments whose authored lecture is left out', () => {
  const lecture = (zh, reasonZh, start) => ({ materials: Object.fromEntries(['a', 'b', 'c'].map(id => [id, { segmentId: id, questionIds: [`q-${id}`],
    transcript: 'Hello.', translationZh: '你好。', sentences: [{ id: 's1', en: 'Hello.', utf16Start: start, ...id === 'b' && zh ? { zh } : {} }] }])),
  questions: { 'q-a': { reasonZh: '甲' }, 'q-b': { reasonZh: '乙' }, 'q-c': { reasonZh } } })
  const before = lecture(null, '丙', 0)
  deepStrictEqual(lectureLeftOut(before, lecture(null, '丙', 3), new Set()), [])
  deepStrictEqual(lectureLeftOut(before, lecture('你好。', '新', 0), new Set()), ['b', 'c'])
  deepStrictEqual(lectureLeftOut(before, lecture('你好。', '新', 0), new Set(['b'])), ['c'])
  const words = lecture(null, '丙', 0)
  words.materials.a.words = [{ en: 'hello', zh: '你好' }]
  deepStrictEqual(lectureLeftOut(before, words, new Set()), ['a'])
})
