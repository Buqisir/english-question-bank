import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { VOCAB_REPORT_DATA_DIR, passageTextSha, sentenceSha, vocabLexicon } from '../../../server/paper-dictionary/vocabReport.mjs'
import { listeningLines, lowercasedByFamily, reportTexts, vocabGaps } from '../../../server/paper-dictionary/vocabGaps.mjs'
import { streamsFromProjectedGroup } from '../../../shared/paper-selection/sourceProjection.mjs'
import { liveVocabTables } from './live-tables.mjs'
import { draftPassage, readPending, recordGaps } from './pending.mjs'

test('the list keeps the day a gap was found, drops what is judged, and is not started without the project folder', t => {
  const home = mkdtempSync(path.join(tmpdir(), 'vocab-pending-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = path.join(home, 'pending')
  const gap = (family, reason) => ({ family, reason, words: ['quoll'] })
  const record = (gaps, day, more = {}) => recordGaps({ paperId: 'paper-a', version: 'v1', gaps, ...more }, { dir, now: new Date(`2026-12-${day}T20:00:00Z`) })
  assert.equal(recordGaps({ paperId: 'paper-a', version: 'v1', gaps: [gap('cloze', 'changed')] }, { dir: path.join(home, 'none', 'pending') }), null)
  record([gap('cloze', 'changed')], 27, { texts: { cloze: 'He saw.', 'reading-a': 'Not asked for.' } })
  // A second look without the texts (the library scan) keeps the ones of the same version.
  record([gap('cloze', 'changed'), gap('reading-b', 'unjudged')], 28)
  const [paper] = readPending(dir)
  assert.deepEqual(paper.gaps.map(({ family, found }) => [family, found]), [['cloze', '2026-12-27'], ['reading-b', '2026-12-28']])
  assert.deepEqual(paper.texts, { cloze: 'He saw.' })
  record([gap('cloze', 'changed')], 28, { version: 'v2' })
  assert.equal(readPending(dir)[0].texts, undefined, 'the text of an older version is not judged')
  const file = record([], 28, { version: 'v2' })
  assert.deepEqual([existsSync(file), readPending(dir)], [false, []])
})

// A checkout days old lists what is already live; the branch that judges a paper says it is judged while the page still shows 待核.
test('the list follows the tables on main, whichever way this checkout differs, and stays as it is when main cannot be fetched', t => {
  const home = mkdtempSync(path.join(tmpdir(), 'vocab-live-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const [origin, here, dir] = ['origin', 'here', 'pending'].map(name => path.join(home, name))
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' })
  const texts = { cloze: 'He saw.' }
  const write = (repository, judged) => {
    mkdirSync(path.join(repository, VOCAB_REPORT_DATA_DIR), { recursive: true })
    const passages = judged ? { 'paper-a:cloze': { textSha: passageTextSha(texts.cloze) } } : {}
    for (const [name, value] of [['vocab-report/words', { words: {} }], ['vocab-report/passages', { passages }], ['vocab-report/senses', {}], ['sense-moves', { moves: {} }]]) writeFileSync(path.join(repository, VOCAB_REPORT_DATA_DIR, '..', `${name}.json`), JSON.stringify(value))
  }
  const push = judged => { write(origin, judged); git(origin, 'add', '-A'); git(origin, 'commit', '-qm', String(judged)) }
  const check = () => {
    const { tables: { passages }, local } = liveVocabTables(here)
    const gaps = vocabGaps({ paperId: 'paper-a', texts, passages })
    recordGaps({ paperId: 'paper-a', version: 'v1', gaps, local }, { dir })
    return [gaps.length, local, readPending(dir).length]
  }
  mkdirSync(origin)
  git(origin, 'init', '-q', '-b', 'main')
  push(false)
  git(home, 'clone', '-q', origin, here)
  write(here, true)
  assert.deepEqual(check(), [1, false, 1], 'judged here, not on main')
  renameSync(origin, `${origin}-away`)
  assert.deepEqual(check(), [0, true, 1], 'without main nothing is taken off')
  renameSync(`${origin}-away`, origin)
  push(true)
  write(here, false)
  assert.deepEqual(check(), [0, false, 0], 'judged on main, not here')
  renameSync(origin, `${origin}-away`)
  assert.deepEqual(check(), [1, true, 0], 'without main nothing is added')
})

const entry = headword => ({ entryId: `w:${headword}`, kind: 'word', headword, variants: [], lists: ['3000'], yiwuLists: ['yw2022-3'], forms: [] })
const lexicon = vocabLexicon(['he', 'saw', 'and', 'rose', 'bill', 'the', 'was', 'on', 'a', 'called', 'is', 'hill'].map(entry))
const tables = { words: new Map([['zibble', ['off']]]), judged: new Map(), unfamiliar: {}, passages: {} }

test('a passage changed in one sentence asks only about that sentence', () => {
  const old = { names: ['Marvo', 'Rose', 'Zed'], noted: ['zibble'], asked: ['the zibble'], defs: { grue: 'x' }, at: [['bill', sentenceSha('He saw the bill and the zibble.'), 0, 'excluded', 'name'], ['a', sentenceSha('Zed saw a grue.'), 0, 'junior', 'list']],
    text: 'He saw Marvo and Rose.\nHe saw the bill and the zibble.\nZed saw a grue.' }
  const text = 'He saw Marvo and Rose.\nHe saw the bill and the zibble.\nHe saw Hill and a quoll.'
  const { item, todo, dropped } = draftPassage({ family: 'reading-a', text, old, tables, lexicon })
  assert.deepEqual([item.names, item.noted, item.asked, item.defs, item.at.length, item.text], [['Marvo', 'Rose'], ['zibble'], ['the zibble'], {}, 1, text])
  assert.deepEqual(todo.map(({ word }) => word), ['Hill', 'quoll'])
  assert.deepEqual(dropped, ['专名 Zed', '按位置定的 a', '写明意思的 grue'])
  assert.deepEqual(draftPassage({ family: 'reading-a', text, tables, lexicon }).todo.map(({ word }) => word), ['Marvo', 'Rose', 'Hill', 'quoll'], 'nothing judged before: every name is asked')
})

test('a note after two words asks how far it reaches', () => {
  const text = 'He was a zibble rose (玫瑰).\nHe saw a zibble. He rose (起身).'
  const spans = old => draftPassage({ family: 'reading-a', text, old, tables, lexicon }).todo.filter(({ why }) => why === 'note-span').map(({ word }) => word)
  assert.deepEqual(spans(null), ['zibble rose (玫瑰)'])
  const old = { names: [], noted: [], asked: [], glossed: ['zibble rose', 'gone rose'], defs: {}, text: 'He was here.' }
  assert.deepEqual(spans(old), [], 'already judged')
  assert.deepEqual(draftPassage({ family: 'reading-a', text, old, tables, lexicon }).item.glossed, ['zibble rose'])
})

// The done sheet reads the page, the index reads the stored groups: another order or a lost line would call every listening part changed.
test('the listening text read off the page is the one the index holds, and its lower-case words stay its own', () => {
  const groups = [['short-dialogues', [1, 2]], ['long-form', [6]]].map(([name, numbers]) => ({ groupId: `group:paper-a:listening.${name}`, groupType: 'listening',
    questions: numbers.map(number => ({ questionId: `question:paper-a:listening:${number}`, number, stem: `What is ${number}?`, options: [{ label: 'A', content: 'A book.' }, { label: 'B', content: 'A desk.' }] })) }))
  const spoken = (number, en) => ({ questionIds: [`question:listening:${number}`], sentences: [{ id: 's1', en }] })
  const listeningAnalysis = { materials: { 'text-6': spoken(6, 'M: The bill is here.'), 'text-1': spoken(1, 'W: Is it a book?') } }
  const streams = groups.flatMap(group => streamsFromProjectedGroup({ ...group, questions: group.questions.map(question => ({ ...question, options: question.options.map(({ label, content }) => ({ label, text: content })) })) }))
  const { listening } = reportTexts({ paperId: 'paper-a', groups, listeningAnalysis })
  assert.equal(listening, ['What is 1?', 'A book.', 'A desk.', 'What is 2?', 'A book.', 'A desk.', 'What is 6?', 'A book.', 'A desk.', 'M: The bill is here.', 'W: Is it a book?'].join('\n'))
  assert.equal(listeningLines(streams, listeningAnalysis).join('\n'), listening)
  assert.equal(listeningLines(streams, null).join('\n'), listening.split('\nM: ')[0], 'no transcript online: questions and options only')
  const lowercased = lowercasedByFamily({ listening, cloze: 'Bill rose.' })
  assert.deepEqual([lowercased('listening').has('bill'), lowercased('cloze').has('bill')], [true, false])
})
