import assert from 'node:assert/strict'
import test from 'node:test'
import { announcementCandidates, draftListeningCuts, listeningGroupsFromText, orderedAnnouncements } from './listening-draft-cuts.mjs'

// A synthetic recording: each material is announced ("Text N"), read once (1–5) or twice (6–10),
// separated by answer pauses. Words are 0.4 s long with 0.1 s gaps.
function recording({ skipAnnouncement = null, misheard = {} } = {}) {
  const words = [], quiet = []
  let t = 5
  const say = (text) => { words.push({ text, startSeconds: t, endSeconds: t + 0.4 }); t += 0.5 }
  const pause = (seconds) => { quiet.push({ startSeconds: t - 0.1 + 0.05, endSeconds: t + seconds - 0.05 }); t += seconds }
  for (let n = 1; n <= 10; n++) {
    if (n !== skipAnnouncement) { say(misheard[n] ?? 'Text'); say(String(n)) }
    pause(2)
    const body = [`alpha${n}`, `bravo${n}`, `charlie${n}`, `delta${n}`, `echo${n}`, `foxtrot${n}`]
    for (const word of body) say(word)
    if (n >= 6) { pause(3); for (const word of body) say(word) }
    pause(n === skipAnnouncement - 1 ? 12 : 8)
  }
  return { words, quiet, durationSeconds: t + 5 }
}

test('ten materials are found from their announcements; long ones cut at the first reading', () => {
  const { words, quiet, durationSeconds } = recording()
  const draft = draftListeningCuts({ words, edgePauses: quiet, durationSeconds })
  assert.deepEqual(draft.issues, [])
  assert.equal(draft.groups.length, 10)
  assert.deepEqual(draft.groups.map(group => group.segmentId), Array.from({ length: 10 }, (_, i) => `listening-text-${i + 1}`))
  assert.deepEqual(draft.groups[5].questionNumbers, [6, 7])
  assert.equal(draft.drafts[5].readings, 2)
  assert.equal(draft.drafts[7].text, 'alpha8 bravo8 charlie8 delta8 echo8 foxtrot8')
  for (const [i, group] of draft.groups.entries()) {
    const body = words.find(word => word.text === `alpha${i + 1}`)
    assert.ok(group.playback.startSeconds < body.startSeconds)
    assert.ok(group.playback.startSeconds > body.startSeconds - 1.01)
    assert.ok(quiet.some(q => q.startSeconds < group.playback.startSeconds && group.playback.startSeconds < q.endSeconds))
  }
})

test('a misheard announcement still counts; a missing one is bridged and noted', () => {
  const misheard = recording({ misheard: { 6: 'Tech' } })
  assert.deepEqual(draftListeningCuts({ words: misheard.words, edgePauses: misheard.quiet,
    durationSeconds: misheard.durationSeconds }).issues, [])
  const missing = recording({ skipAnnouncement: 7 })
  const draft = draftListeningCuts({ words: missing.words, edgePauses: missing.quiet, durationSeconds: missing.durationSeconds })
  assert.deepEqual(draft.issues, [])
  assert.equal(draft.notes[0].code, 'ANNOUNCEMENT_INFERRED')
  assert.equal(draft.drafts[6].text, 'alpha7 bravo7 charlie7 delta7 echo7 foxtrot7')
})

test('announcements out of order are dropped by the increasing chain', () => {
  const words = ['Text', '1', 'a', 'Text', '3', 'b', 'Text', '2', 'c', 'Text', '4'].map((text, i) =>
    ({ text, startSeconds: i, endSeconds: i + 0.5 }))
  assert.deepEqual(orderedAnnouncements(announcementCandidates(words)).map(item => item.number), [1, 3, 4])
})

test('question ranges come from the question paper text when it lists all five', () => {
  const text = '听第6段材料，回答第6、7题。\n听第7段材料，回答第8至10题。\n回答第11至13题\n回答第14至16题\n回答第17至20题'
  assert.deepEqual(listeningGroupsFromText(text).slice(5), [[6, 7], [8, 9, 10], [11, 12, 13], [14, 15, 16], [17, 18, 19, 20]])
  assert.equal(listeningGroupsFromText('回答第6、7题'), null)
  // The one line OCR could not read is the stretch the other four leave over (BUB-667).
  assert.deepEqual(listeningGroupsFromText('听第7 BOR, TSS 8. 9题。\n回答第6、7题\n回答第10至12题\n回答第13至16题\n回答第17至20题').slice(5),
    [[6, 7], [8, 9], [10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]])
  assert.equal(listeningGroupsFromText('回答第6、7题\n回答第8、9题\n回答第13至16题\n回答第18至20题'), null)
})

// Announced in Chinese (重庆, BUB-667): the first five read once, the others twice, a garbled prompt in between.
function chinesePrompts({ first = 5, garbled = [7] } = {}) {
  const words = [], quiet = [{ startSeconds: 0, endSeconds: 49.95 }]
  let t = 50
  const say = text => { words.push({ text, startSeconds: t, endSeconds: t + 0.4 }); t += 0.5 }
  const pause = seconds => { quiet.push({ startSeconds: t - 0.05, endSeconds: t + seconds - 0.05 }); t += seconds }
  for (let n = 6 - first; n <= 10; n++) {
    if (garbled.includes(n)) { for (const text of ['Since', 'nio', 'shim', 'shetien']) say(text); pause(12) }
    const body = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'].map(word => `${word}${n}`)
    for (const word of body) say(word)
    if (n >= 6) { pause(1.5); for (const word of body) say(word) }
    pause(12)
  }
  return { words, edgePauses: quiet, durationSeconds: t + 5 }
}

test('Chinese announcements: ten materials are read off the pauses, for the Agent to look at once', () => {
  const draft = draftListeningCuts(chinesePrompts())
  // A garbled prompt can take the place of a dialogue; only how each material opens shows it.
  assert.deepEqual(draft.issues.map(issue => issue.code), ['MATERIALS_BY_PAUSES'])
  assert.match(draft.issues[0].note, /1\. 50\.00–\S+ 秒「alpha1 bravo1 [^」]*」.*10\. .*「alpha10 /u)
  assert.deepEqual(draft.drafts.map(({ text, readings }) => [text.split(' ')[0], readings]),
    Array.from({ length: 10 }, (_, i) => [`alpha${i + 1}`, i < 5 ? 1 : 2]))
  assert.deepEqual(draft.notes.map(note => note.code), ['PROMPT_SKIPPED'])
})

test('Chinese announcements: anything but ten materials stops for the Agent', () => {
  for (const recorded of [chinesePrompts({ first: 4 }), chinesePrompts({ garbled: [3] }), { words: [], durationSeconds: 5 }]) {
    const draft = draftListeningCuts(recorded)
    assert.deepEqual(draft.issues.map(issue => issue.code), ['MATERIALS_NOT_FOUND'])
    assert.deepEqual(draft.groups, [])
  }
})
