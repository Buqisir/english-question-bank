// Listening in the other repair commands (repair-commands-whole.test.mjs): the script, the lecture, an answer, and the record
// of the clips after a repair elsewhere on the paper. The recording is made of tones; what was heard in it is written down beforehand.
import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test, { after as afterAll, before } from 'node:test'
import { commandDesk } from '../../test-fixtures/paper-import/repair-whole-v1/commands.mjs'
import { answerPages, capturePaper, PAPER_ID, questionPages, REVISION_ID } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { recordingCheckFile } from '../../test-fixtures/paper-import/repair-whole-v1/listening.mjs'
import { workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { buildNck1ReviewProjection } from '../../server/import-review/revisionProjection.mjs'
import { nck1CrossPageJoinV2AuthorityRef } from '../../shared/paper-canonical/authority.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'

const shop = workshop()
const LECTURE = 'analysis-listening.json', LISTENING = 'listening-review-v1.json', CHECK = 'listening-recording-check-v1.json', SPELLING = 'spelling-review-v1.json', ANSWERS = 'answer-corrections.json'
const SUMMARIES = 'paragraph-summaries-v1.json', METADATA = 'public-search-metadata-v1.json', REFERENCES = 'source-references-v1.json', CONFIRMATION = 'materialization/nck1-ocr-source-confirmation-v1.json'
const TEXT = 'listening-text-4', WORD = 'Neighbours brought seeds, tools and plenty of water.'

let paper, desk
before(async () => {
  const captured = capturePaper({ questions: questionPages({ listening: true }), answers: answerPages({ listening: true }) });
  [desk, paper] = await Promise.all([commandDesk(), shop.seal('heard', captured, { recording: {} })])
})
afterAll(async () => { shop.close(); await desk.close() })

const bound = (after, { sourceDigest, candidateDigest }, files) => {
  equal(candidateDigest === paper.read(SUMMARIES).candidateDigest, false)
  for (const file of files) deepStrictEqual({ ...after.read(file), materializationDigest: null }, { ...paper.read(file), sourceDigest, candidateDigest, materializationDigest: null }, `${file} 要跟着改绑，别的不动`)
}

/** `worm` for `warm`, the way the person who compared the script with the recording writes it down. */
function edits(engines = ['parakeet-v2', 'whisper-turbo'], after = 'warm') {
  const { subject, groups } = paper.read(LISTENING), { text } = paper.materialization.listening.transcript[3]
  const { startSeconds, endSeconds } = groups.find(({ segmentId }) => segmentId === TEXT).occurrences[0], occurrence = { startSeconds, endSeconds }
  return { listeningEdits: [{ segmentId: TEXT, start: text.indexOf('worm'), before: 'worm', after, audioSha256: subject.playbackAudioSha256, occurrence, startSeconds, endSeconds,
    evidence: Object.fromEntries(engines.map(engine => [engine, `Travelers often buy ${after} bread near the station`])), reason: `两种识别都听到 ${after}` }] }
}
const dryRun = (seat, edited, heard) => ['--dry-run', '--paper', PAPER_ID, '--revision', REVISION_ID, '--edits', seat.file('edits.json', edited), '--work-dir', seat.work, '--recording-check', heard]

test('repair-listening-transcript: a misheard word is put right; the lecture, its times and every record of the paper follow', async () => {
  const seat = desk.on(paper, 'repair-listening-transcript')
  // Its sentence is another one now, so the lecture that comes with the edit gives the translation again.
  const lecture = JSON.parse(JSON.stringify(paper.read(LECTURE)).replaceAll('worm bread', 'warm bread'))
  await seat.run(...dryRun(seat, edits(), recordingCheckFile(paper.directory, PAPER_ID, [TEXT])), '--analysis', seat.file('lecture.json', lecture))
  const { changed, manifest, after, frozen, refused } = seat.left(seat.work)
  deepStrictEqual([changed, frozen], [[LECTURE, CHECK, LISTENING, SUMMARIES, METADATA, REFERENCES, SPELLING], [['--parallel']]])
  deepStrictEqual([manifest.expectedBaseRevisionId, refused], [REVISION_ID, []])
  // What it declares to the shared finish: what it changed, and by name what it does not check.
  deepStrictEqual(seat.asked(), { finishRepair: { printed: false, without: ['editions', 'pages', 'headings', 'structure'],
    change: { files: [LECTURE, CHECK, LISTENING, SUMMARIES, METADATA, REFERENCES, SPELLING], sourceKept: false, pdfs: 'all' }, push: {} }, sameContent: ['listeningGroups', 'answers', 'questions'] })
  match(after.materialization.listening.transcript[3].text, /buy warm bread/u)
  bound(after, manifest, [SUMMARIES, METADATA, REFERENCES])
  equal(after.read(REFERENCES).materializationDigest, digestJson(after.materialization))
  const [sentence] = after.read(LECTURE).materials[TEXT].sentences
  deepStrictEqual([sentence.en, sentence.zh], ['Travelers often buy warm bread near the station.', paper.read(LECTURE).materials[TEXT].sentences[0].zh])
  deepStrictEqual(after.read(LISTENING).groups, paper.read(LISTENING).groups)
})

test('repair-listening-transcript: another lecture brought along with --analysis-dir is taken as it is, and counts as changed on purpose', async () => {
  const other = 'analysis-application.json'
  const written = await shop.seal('written', capturePaper({ questions: questionPages({ listening: true }), answers: answerPages({ listening: true }) }), { recording: { lectures: true } })
  const seat = desk.on(written, 'repair-listening-transcript'), directory = path.join(path.dirname(seat.file('lecture.json', '')), 'lectures')
  mkdirSync(directory)
  const lecture = JSON.parse(JSON.stringify(written.read(LECTURE)).replaceAll('worm bread', 'warm bread'))
  writeFileSync(path.join(directory, other), `${JSON.stringify(written.read(other))}\n\n`)
  await seat.run(...dryRun(seat, edits(), recordingCheckFile(written.directory, PAPER_ID, [TEXT])), '--analysis', seat.file('lecture.json', lecture), '--analysis-dir', directory)
  equal(seat.left(seat.work).changed.includes(other), true)
})

test('repair-listening-transcript: a paper whose answer pages hold no essay keeps the second reader’s word for it', async () => {
  const absent = await shop.seal('absent', capturePaper({ questions: questionPages({ listening: true }), answers: answerPages({ listening: true, essays: false }) }), { recording: {}, essaysAbsent: true })
  const seat = desk.on(absent, 'repair-listening-transcript')
  const lecture = JSON.parse(JSON.stringify(absent.read(LECTURE)).replaceAll('worm bread', 'warm bread'))
  await seat.run(...dryRun(seat, edits(), recordingCheckFile(absent.directory, PAPER_ID, [TEXT])), '--analysis', seat.file('lecture.json', lecture))
  const review = ({ read }) => read(REFERENCES).wholeDocumentWritingAbsence.review
  const { reviewedSubjectDigest: was, ...old } = review(absent), { reviewedSubjectDigest: is, ...kept } = review(seat.left(seat.work).after)
  deepStrictEqual(kept, old)
  equal(is === was, false, '复核要改绑到返修后的卷')
})

test('repair-listening-transcript, mark-redo: a paper sealed under other import rules than today’s stays on them, and so does its review of absent essays', async () => {
  const sealed = (name, essaysAbsent) => shop.seal(name, capturePaper({ questions: questionPages({ listening: true }), answers: answerPages({ listening: true, essays: !essaysAbsent }) }),
    { recording: {}, essaysAbsent, authorityRef: nck1CrossPageJoinV2AuthorityRef })
  const rules = ({ directory }) => buildNck1ReviewProjection(directory, { requireAnalyses: true }).consumption.authorityRef
  const [absent, early] = await Promise.all([sealed('early-absent', true), sealed('early', false)])
  for (const paper of [absent, early]) deepStrictEqual(rules(paper), nck1CrossPageJoinV2AuthorityRef)
  const seat = desk.on(absent, 'repair-listening-transcript')
  const lecture = JSON.parse(JSON.stringify(absent.read(LECTURE)).replaceAll('worm bread', 'warm bread'))
  await seat.run(...dryRun(seat, edits(), recordingCheckFile(absent.directory, PAPER_ID, [TEXT])), '--analysis', seat.file('lecture.json', lecture))
  deepStrictEqual(rules(seat.left(seat.work).after), nck1CrossPageJoinV2AuthorityRef)
  const mark = desk.on(early, 'mark-redo')
  await mark.run('prepare', '--paper', PAPER_ID, '--work', mark.work)
  await mark.run('fix', '--work', mark.work, '--block', early.blockId(WORD), '--from', 'none', '--to', '19,24', '--text', 'seeds')
  await mark.run('merge', '--work', mark.work)
  deepStrictEqual(rules(mark.left().after), nck1CrossPageJoinV2AuthorityRef)
})

test('repair-listening-transcript: what the import finds wrong with the changed script stops it', async () => {
  const seat = desk.on(paper, 'repair-listening-transcript', { issue: '导题报的问题' })
  match(await seat.refused(...dryRun(seat, edits(), recordingCheckFile(paper.directory, PAPER_ID, [TEXT]))), /导题报的问题/u)
})

test('repair-listening-transcript: a file nobody asked to change stops it', async () => {
  const seat = desk.on(paper, 'repair-listening-transcript', { spoils: 'universal-source-manifest.json' })
  const lecture = JSON.parse(JSON.stringify(paper.read(LECTURE)).replaceAll('worm bread', 'warm bread'))
  match(await seat.refused(...dryRun(seat, edits(), recordingCheckFile(paper.directory, PAPER_ID, [TEXT])), '--analysis', seat.file('lecture.json', lecture)), /不该改的文件：universal-source-manifest\.json/u)
})

test('repair-listening-transcript, lecture-redo: a translated sentence that comes back without its Chinese is refused', async () => {
  const lecture = JSON.parse(JSON.stringify(paper.read(LECTURE)).replaceAll('worm bread', 'warm bread'))
  delete lecture.materials[TEXT].sentences[0].zh
  const script = desk.on(paper, 'repair-listening-transcript')
  match(await script.refused(...dryRun(script, edits(), recordingCheckFile(paper.directory, PAPER_ID, [TEXT])), '--analysis', script.file('lecture.json', lecture)), /原来有逐句译文，改完没有了/u)
  const redo = desk.on(paper, 'lecture-redo')
  await redo.run('prepare', '--paper', PAPER_ID, '--work', redo.work)
  const draft = paper.read(LECTURE)
  delete draft.materials[TEXT].sentences[0].zh
  writeFileSync(path.join(redo.work, 'drafts', `${PAPER_ID}__00000000__listening-unit.json`), JSON.stringify(draft))
  match(await redo.refused('merge', '--work', redo.work, '--only', 'listening-unit'), /听力逐句译文缺 1 句/u)
})

test('repair-listening-transcript: a word only one engine heard is refused', async () => {
  const seat = desk.on(paper, 'repair-listening-transcript')
  match(await seat.refused(...dryRun(seat, edits(['parakeet-v2']), recordingCheckFile(paper.directory, PAPER_ID, [TEXT]))), /two engines/u)
})

test('repair-listening-transcript: a word the recording does not say stops it, whatever the edit claims was heard', async () => {
  const seat = desk.on(paper, 'repair-listening-transcript')
  const lecture = JSON.parse(JSON.stringify(paper.read(LECTURE)).replaceAll('worm bread', 'cold bread'))
  match(await seat.refused(...dryRun(seat, edits(undefined, 'cold'), recordingCheckFile(paper.directory, PAPER_ID, [TEXT], true)), '--analysis', seat.file('lecture.json', lecture)), /听力原文和录音有 1 处对不上/u)
})

test('mark-redo: an underline on a paper with a recording: the clips stay, their review stays the kind it was and names the new paper', async () => {
  const captured = capturePaper({ questions: questionPages({ listening: true }), answers: answerPages({ listening: true }) })
  const kept = await shop.seal('kept', captured, { recording: { method: 'retained_navigation' } })
  for (const base of [paper, kept]) {
    const seat = desk.on(base, 'mark-redo')
    await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)
    await seat.run('fix', '--work', seat.work, '--block', base.blockId(WORD), '--from', 'none', '--to', '19,24', '--text', 'seeds')
    await seat.run('merge', '--work', seat.work)
    const { changed, manifest, after } = seat.left()
    deepStrictEqual(changed, [LISTENING, CONFIRMATION, SUMMARIES, METADATA, REFERENCES])
    bound(after, manifest, [SUMMARIES, METADATA, REFERENCES])
    // Nobody touched the script, so nothing but the name of the paper is another: neither the clips nor how they were compared.
    const { sourceDigest, candidateDigest } = manifest, before = base.read(LISTENING)
    deepStrictEqual(after.read(LISTENING), { ...before, subject: { ...before.subject, sourceDigest, candidateDigest } })
  }
})

test('lecture-redo: one Chinese phrase of the listening lecture is put right and nothing else', async () => {
  const seat = desk.on(paper, 'lecture-redo')
  await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)
  await seat.run('merge', '--work', seat.work, '--only', '', '--listening-translation', seat.file('fix.json', { paperId: PAPER_ID, edits: ['translationZh', `sentences/${TEXT}:1`].map(field => ({ target: TEXT, field, before: '热面包', after: '新出炉的面包', reason: '对照原文' })) }))
  const { changed, after } = seat.left()
  deepStrictEqual(changed, [LECTURE])
  deepStrictEqual(after.read(LECTURE), JSON.parse(JSON.stringify(paper.read(LECTURE)).replaceAll('热面包', '新出炉的面包')))
})

test('repair: a listening answer is corrected with the lecture that explains it', async () => {
  const questionId = 'question:listening:4', lecture = paper.read(LECTURE), seat = desk.on(paper, 'repair')
  lecture.questions[questionId] = { ...lecture.questions[questionId], officialAnswer: 'B', reasonZh: '改对的讲解。' }
  await seat.run('prepare', '--work', seat.work, '--request', seat.file('request.json', { schemaVersion: 'repair-request-v1', paperId: PAPER_ID, baseRevisionId: REVISION_ID, listeningLecture: path.basename(seat.file('lecture.json', lecture)),
    items: [{ id: 'a', kind: 'answer_correction', questionId, officialAnswer: 'A', correctedAnswer: 'B', reason: '录音', approval: { by: 'owner', ref: '合成依据', at: '2026-12-02T00:00:00Z' } }] }))
  await seat.run('apply', '--work', seat.work)
  const { changed, after, receipt } = seat.left()
  deepStrictEqual(changed, [LECTURE, ANSWERS, METADATA])
  deepStrictEqual(after.read(LECTURE), lecture)
  deepStrictEqual(receipt('repair-receipt.json').replacedQuestions, [questionId])
})
