import test from 'node:test'
import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { TRANSCRIPT_TAIL_RULE, planTranscriptTail } from './lib-transcript-tail.mjs'

const keepEnd = 'love for culture!'
const tail = ['A', '主题语境：人与社会', '21. D 文中发言相悖']
const spoken = `W: The shop – welcome.\nCome in — a ${keepEnd}`
function fixture() {
  const text = [spoken, ...tail].join('\n')
  const page = { page: 3, orderedItems: ['Text 10', ...spoken.split('\n'), ...tail.slice(0, 2)].map(line => ({ text: line })) }
  return {
    materialization: { listening: { transcript: [{ segmentId: 't10', text, source: { documentId: 'answers', page: 3 } }] } },
    confirmation: { documents: [{ documentId: 'answers', pages: [page, { page: 4, orderedItems: [{ text: tail[2] }] }] }] },
    review: { targets: [{ jsonPointer: '/listening/transcript/0/text', before: text, corrections: [{ start: 30, before: '—' }, { start: text.length - 2, before: '相' }] }] },
    analysis: { questions: {}, materials: { t10: { transcript: text, translationZh: `店。\n更爱文化。\nA\n主题语境`,
      sentences: [{ id: 'a', utf16Start: 0, utf16End: spoken.length }, { id: 'b', utf16Start: spoken.length + 1, utf16End: text.length }] } } },
  }
}
const finding = extra => ({ key: 'k', ruleId: TRANSCRIPT_TAIL_RULE,
  detail: { segmentId: 't10', keepEnd, translationKeepEnd: '更爱文化。', reason: '后面是阅读解析，录音里没有', ...extra } })

test('the transcript, its review and its lecture end where the recording does', () => {
  const planned = planTranscriptTail(fixture(), finding())
  equal(planned.materialization.listening.transcript[0].text, spoken)
  deepStrictEqual([planned.review.targets[0].before, planned.review.targets[0].corrections.length], [spoken, 1])
  const { transcript, translationZh, sentences } = planned.analysis.materials.t10
  deepStrictEqual([transcript, translationZh, sentences.map(entry => entry.id)], [spoken, '店。\n更爱文化。', ['a']])
  deepStrictEqual(planned.removed, tail)
})

test('a tail that is not exactly the next confirmed lines, or could be speech, stays', () => {
  const cases = [
    [input => { input.confirmation.documents[0].pages[1].orderedItems[0].text = '别的行' }, {}, /对不上/u],
    [input => { input.materialization.listening.transcript[0].text += '\n多出一行' }, {}, /对不上/u],
    [input => { input.review.targets[0].before += 'x' }, {}, /复核记录不同/u],
    [input => { input.review.targets[0].corrections[0] = { start: spoken.length - 1, before: '!\nA' } }, {}, /跨过/u],
    [input => { input.review.listeningEdits = [{ segmentId: 't10' }] }, {}, /听力更正/u],
    [input => { input.analysis.questions.q = { quote: `见${tail[1]}` } }, {}, /还引着/u],
    [() => {}, { keepEnd: 'not here' }, /唯一一处/u],
    [() => {}, { translationKeepEnd: undefined }, /译文/u],
    [() => {}, { reason: 'tail' }, /中文理由/u],
  ]
  for (const [change, detail, reason] of cases) {
    const input = fixture()
    change(input)
    match(planTranscriptTail(input, finding(detail)).reason ?? '没有拒收', reason)
  }
  const speech = fixture()
  const line = 'M: 你好你好，再见'
  speech.materialization.listening.transcript[0].text = `${spoken}\n${line}`
  speech.review.targets[0].before = `${spoken}\n${line}`
  speech.review.targets[0].corrections = []
  speech.confirmation.documents[0].pages[0].orderedItems[3].text = line
  match(planTranscriptTail(speech, finding()).reason, /像是录音/u)
  // A monologue cut one line too early: the lost line names no speaker.
  const early = fixture()
  match(planTranscriptTail(early, finding({ keepEnd: 'welcome.' })).reason, /像是录音/u)
})
