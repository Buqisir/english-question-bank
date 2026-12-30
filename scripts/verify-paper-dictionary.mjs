#!/usr/bin/env node
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { classifyCompleteEnglishWord, wordAtSelection } from '../shared/paper-dictionary/wordToken.mjs'
import {
  MIRROR_PUBLIC_PATH,
  acceptedLicense,
  cleanAuthor,
  commonsOriginalUrl,
  dialectOf,
  matchPronunciations,
  mirrorPathFor,
} from './paper-dictionary-audio.mjs'
import { allowedAudioUrl, allowedUpstreamAudioUrl } from '../shared/paper-dictionary/audioUrl.mjs'
import { learnerIpa } from '../shared/paper-dictionary/ipa.mjs'
import { lookupSurface, openPaperDictionary } from '../server/paper-dictionary/store.mjs'
import {
  buildSenseCandidates,
  buildSenseDomains,
  createSensePickAdapter,
  matchCopiedGloss,
} from '../server/paper-dictionary/sensePick.mjs'
import { initializeUsageLedger } from '../server/paper-translation/usageLedger.mjs'
import { createPaperDictionaryRoutes, createPaperDictionaryRuntime } from '../server/paper-dictionary/routes.mjs'
import { enrichWithGaokao } from '../server/paper-dictionary/gaokao.mjs'
import { MAX_DICTIONARY_RESPONSE_BYTES } from '../shared/paper-dictionary/constants.mjs'
import { installOtterPhraseFixture, laterText, officeText, takeOffText, source as phraseSource, text as phraseText } from './fixtures/otter-phrases.mjs'
import { sourcePartsOfInlines, streamsFromProjectedGroup } from '../shared/paper-selection/sourceProjection.mjs'
import { isClozeOption } from '../shared/paper-selection/clozeOption.mjs'
import { selectionSpans } from '../server/paper-dictionary/sideLookup.mjs'
import { extraIpa } from '../server/paper-dictionary/extraEntryCards.mjs'
import { isStemExample } from '../server/paper-dictionary/exampleRules.mjs'
import { withWordAudio } from '../server/paper-dictionary/wordAudio.mjs'
import { openOtterDictionary, openOtterDictionaryAsync, OTTER_OCCURRENCE_CACHE_SIZE } from '../server/paper-dictionary/otter.mjs'
import { createOtterFrequency, groupTypeOf, levelOf } from '../server/paper-dictionary/frequency.mjs'
import { shareInsightsClient } from '../server/paper-dictionary/otterInsightsClient.mjs'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { readSharedForms } from '../server/paper-dictionary/sharedForms.mjs'
import { createOtterReads } from '../server/paper-dictionary/otterReads.mjs'
import { hashPhraseBlock, indexPhraseOccurrence, locatePhraseOccurrence, normalizePhraseText } from '../shared/paper-dictionary/phraseOccurrence.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = mkdtempSync(path.join(tmpdir(), 'eqb-paper-dictionary-'))
let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`)
  }
}

const SENTENCE = 'The school adopted a new policy.'
const adoptedAt = SENTENCE.indexOf('adopted')

check('adopted is one complete word', (() => {
  const word = classifyCompleteEnglishWord(SENTENCE, adoptedAt, adoptedAt + 'adopted'.length)
  return word?.surface === 'adopted' && word.start === adoptedAt
})())
check('a slice inside adopted is not expanded', classifyCompleteEnglishWord(SENTENCE, adoptedAt + 2, adoptedAt + 5) == null)
check('outer punctuation shrinks onto the word', (() => {
  const text = 'The school adopted, today.'
  const start = text.indexOf('adopted,')
  const word = classifyCompleteEnglishWord(text, start, start + 'adopted,'.length)
  return word?.surface === 'adopted' && text.slice(word.start, word.end) === 'adopted'
})())
check('two words stay out of the dictionary', classifyCompleteEnglishWord(SENTENCE, SENTENCE.indexOf('new policy'), SENTENCE.indexOf('new policy') + 'new policy'.length) == null)
check("teachers' keeps the possessive", classifyCompleteEnglishWord("the teachers' room", 4, 13)?.surface === "teachers'")
// An apostrophe is part of the word only when a letter stands on its other side: browsers select `players` without the
// mark of players’, and a closing or opening quote is no part of the word inside.
for (const [text, word, whole] of [
  ['the players’ room', 'players', true], ["the players' room", 'players', true], ['the players’ room', 'players’', true],
  ['a ‘hidden’ door', 'hidden', true], ["a 'hidden' door", 'hidden', true],
  ['rock ’n’ roll', 'n', true], ['rock ’n’ roll', 'rock', true], ['rock ’n’ roll', 'roll', true],
  ['the author’s view', 'author', false], ["the author's view", 'author', false], ['the author’s view', 's', false], ['it doesn’t', 'doesn', false], ['raison d’être', 'd', false], ['看word词', 'word', true],
]) {
  const at = text.indexOf(word, word === 's' ? text.indexOf('’') : 0)
  const found = classifyCompleteEnglishWord(text, at, at + word.length)
  check(`“${word}” in “${text}” is ${whole ? 'a whole word' : 'half a word'}`, whole ? found?.surface === word && found.start === at : found == null, JSON.stringify(found))
}
check('quotes selected along with the word are dropped, half a word is still refused', ['‘hidden’', 'hidden’'].every(word =>
  classifyCompleteEnglishWord('a ‘hidden’ door', 'a ‘hidden’ door'.indexOf(word), 'a ‘hidden’ door'.indexOf(word) + word.length)?.surface === 'hidden')
  && classifyCompleteEnglishWord('it’s', 0, 3) == null)
// Browsers select one piece of a hyphenated word on double-click (two-week → two): the page looks up the whole word.
for (const [text, picked, whole] of [
  ['a two-week trip', 'two', 'two-week'], ['a two-week trip', 'week', 'two-week'], ['a two-week trip', 'two-', 'two-week'],
  ['state-of-the-art tools', 'of-the', 'state-of-the-art'], ['a 10-minute walk', 'minute', '10-minute'], ['a 10-minute walk', '10', '10-minute'],
  ['a 19th-century house', 'century', '19th-century'], ['a 19th-century house', 'th-century', null], ['3D-printed parts', '3D-printed', '3D-printed'],
  ['during COVID-19, we', 'COVID', 'COVID-19'], ['her mother-in-law’s car', 'law’s', 'mother-in-law’s'], ['her mother-in-law’s car', 'law', null],
  ['her mother-in-law’s car', 'mother', 'mother-in-law’s'], ['the passers-by’ view', 'by', 'passers-by'],
  ['a two-week trip', 'wo', null], ['a two-week trip', 'two-we', null], ['the author’s view', 'author', null], ['a two-week trip', 'a two', null],
  ['short- and long-term', 'short', 'short'], ['he said--then left', 'said', 'said'], ['he said--then left', 'then', 'then'],
  ['pages 10-12 only', '10', null], ['adopted it', 'dopt', null], ['adopted it', 'adopted', 'adopted'],
]) {
  const at = text.indexOf(picked)
  const found = wordAtSelection(text, at, at + picked.length)
  check(`picking “${picked}” in “${text}” is ${whole ?? 'not a word'}`, whole ? found?.surface === whole && text.slice(found.start, found.end) === whole : found == null, JSON.stringify(found))
}
check('the server still refuses a piece of a hyphenated word', ['two', 'week', 'two-'].every(piece =>
  classifyCompleteEnglishWord('a two-week trip', 'a two-week trip'.indexOf(piece), 'a two-week trip'.indexOf(piece) + piece.length) == null))
check('a 129-letter token is rejected', classifyCompleteEnglishWord(` ${'a'.repeat(129)} `, 0, 131) == null)
{
  const rows = [
    { key: 'uk', headword: 'dictionary', pos: 'noun', ipa: '', dialect: 'UK' },
    { key: 'us', headword: 'dictionary', pos: 'noun', ipa: '', dialect: 'US' },
    { key: 'read-present', headword: 'read', pos: 'verb', ipa: '/riːd/', dialect: 'UK' },
    { key: 'read-past', headword: 'read', pos: 'verb', ipa: '/rɛd/', dialect: 'UK' },
    { key: 'adopt', headword: 'adopt', pos: 'verb', ipa: '/əˈdɒpt/', dialect: 'UK' },
    { key: 'us-word', headword: 'us', pos: 'pron', ipa: '', dialect: 'US' },
  ]
  const uk = 'https://upload.wikimedia.org/wikipedia/commons/1/1f/En-uk-dictionary.ogg'
  const us = 'https://upload.wikimedia.org/wikipedia/commons/c/cf/En-us-dictionary.ogg'
  const assigned = matchPronunciations(rows, [
    { word: 'dictionary', pos: 'noun', ipa: '', dialect: 'UK', playUrl: uk, fileName: 'En-uk-dictionary.ogg' },
    { word: 'dictionary', pos: 'noun', ipa: '', dialect: 'US', playUrl: us, fileName: 'En-us-dictionary.ogg' },
    { word: 'read', pos: 'verb', ipa: '', dialect: 'UK', playUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/a0/En-uk-read.ogg', fileName: 'En-uk-read.ogg' },
    { word: 'adopted', pos: 'verb', ipa: '', dialect: 'UK', playUrl: 'https://upload.wikimedia.org/wikipedia/commons/b/b0/En-uk-adopted.ogg', fileName: 'En-uk-adopted.ogg' },
    { word: 'US', pos: 'noun', ipa: '', dialect: 'US', playUrl: 'https://upload.wikimedia.org/wikipedia/commons/d/d0/En-us-US.ogg', fileName: 'En-us-US.ogg' },
  ])
  check('UK and US recordings stay on their own dialect', assigned.get('uk')?.playUrl === uk && assigned.get('us')?.playUrl === us)
  check('an unlabelled read recording is not glued onto both pronunciations', !assigned.has('read-present') && !assigned.has('read-past'))
  check('adopted audio is not played as adopt', !assigned.has('adopt'))
  check('an uppercase US recording is not merged onto us', !assigned.has('us-word'))
  const readAssigned = matchPronunciations(rows.filter((row) => row.key === 'read-present'), [
    { word: 'read', pos: 'verb', ipa: '/riːd/', dialect: 'UK', playUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/a0/En-uk-read.ogg', fileName: 'En-uk-read.ogg' },
  ])
  check('matching IPA can attach a read recording', readAssigned.get('read-present')?.fileName === 'En-uk-read.ogg')
  check('California En-us audio counts as US, not a second UK', dialectOf(['California'], 'En-us-dictionary.ogg') === 'US' && dialectOf(['Received-Pronunciation'], 'En-uk-dictionary.ogg') === 'UK')
  check('an assumed Commons uploader is not stored as the author', cleanAuthor('No machine-readable author provided. Celestianpower assumed (based on copyright claims).') == null)
  check('public domain is kept and fair use is not', acceptedLicense('Public domain') && !acceptedLicense('Fair use'))
  check('a Commons transcode maps back to its original file', commonsOriginalUrl(
    'https://upload.wikimedia.org/wikipedia/commons/transcoded/5/56/LL-Q7979-Soundguys--ham.wav/LL-Q7979-Soundguys--ham.wav.mp3',
  ) === 'https://upload.wikimedia.org/wikipedia/commons/5/56/LL-Q7979-Soundguys--ham.wav'
    && commonsOriginalUrl('https://upload.wikimedia.org/wikipedia/commons/c/c9/En-us-Abigail.mp3') === 'https://upload.wikimedia.org/wikipedia/commons/c/c9/En-us-Abigail.mp3')
  check('Wiktionary narrow IPA is shown in learner notation', learnerIpa('/ɪkˈspɹɛs/') === '/ɪkˈspres/'
    && learnerIpa('/ˈwɔː.tɚ/') === '/ˈwɔːtər/'
    && learnerIpa('/t͡ʃɝt͡ʃ/') === '/tʃɜːrtʃ/'
    && learnerIpa('/hɛː/') === '/heə/'
    && learnerIpa('/ˈpɹɛzn̩s/') === '/ˈprezns/'
    && learnerIpa('/əˈbaʊ̯t/') === '/əˈbaʊt/'
    && learnerIpa('/ˌɔːtəˈmætɪk(ə.)li/') === '/ˌɔːtəˈmætɪk(ə)li/'
    && learnerIpa('/ˈkʰɒt(ə)n/') === '/ˈkɒt(ə)n/'
    && learnerIpa('/ˌæplɨˈkeɪʃən/') === '/ˌæplɪˈkeɪʃən/'
    && learnerIpa('/twelfθ/ [tw̥elfθ]') === '/twelfθ/'
    && learnerIpa('/ɪkˈspres/') === '/ɪkˈspres/'
    && learnerIpa('[ˈbiː]') === '/ˈbiː/'
    && learnerIpa('/ˈwɔːtər/ [ˈwɔːɾɚ]') === '/ˈwɔːtər/')
  check('US IPA without length marks gets learner length marks', learnerIpa('/ɹid/') === '/riːd/'
    && learnerIpa('/əˈbɔɹd/') === '/əˈbɔːrd/'
    && learnerIpa('/ˈdɑkjəmənt/') === '/ˈdɑːkjəmənt/'
    && learnerIpa('/mjuˈziəm/') === '/mjuːˈziːəm/'
    && learnerIpa('/ˈvælju/') === '/ˈvæljuː/'
    && learnerIpa('/ˈhæpinəs/') === '/ˈhæpinəs/'
    && learnerIpa('/bɔɪ/') === '/bɔɪ/'
    && learnerIpa('/ˈbɹeɪk ði ˈaɪs/') === '/ˈbreɪk ði ˈaɪs/'
    && learnerIpa('/ˈkɒt(ə)n/') === '/ˈkɒt(ə)n/')
  check('mirror paths are stable and servable', mirrorPathFor(uk) === mirrorPathFor(uk)
    && mirrorPathFor(uk) !== mirrorPathFor(us)
    && allowedAudioUrl(mirrorPathFor(uk)) === mirrorPathFor(uk))
  const candidates = buildSenseCandidates([{
    entryId: 'stand', headword: 'stand',
    posGroups: [{
      posGroupIndex: 1, posLabel: 'v.',
      senses: [
        { senseId: 's1', priority: 'common', shortGloss: '忍受' },
        { senseId: 's2', priority: 'core', shortGloss: '站立' },
        { senseId: 's3', priority: 'rare', shortGloss: '  ' },
      ],
    }],
  }])
  check('sense candidates are core-first, skip empty glosses, and keep their ids', candidates.length === 2
    && candidates[0].n === 1 && candidates[0].senseId === 's2'
    && candidates[1].n === 2 && candidates[1].senseId === 's1')
  const picked = matchCopiedGloss('站立', candidates)
  check('Flash can only keep a gloss copied from the list', picked.kind === 'sense' && picked.candidate.senseId === 's2'
    && matchCopiedGloss('静止了', candidates).kind === 'none'
    && matchCopiedGloss('站立。', candidates).kind === 'none'
    && matchCopiedGloss('站立 | 忍受', candidates).candidate.senseId === 's2'
    && matchCopiedGloss('时间静止了 | 站立', candidates).kind === 'none')
  const domains = buildSenseDomains({ candidates })
  check('Flash domains list the glosses and leave the sentence out', domains.startsWith('High-school English exam.')
    && domains.includes('站立')
    && domains.includes('忍受')
    && !domains.includes('stood'))
}

{
  // 本站副本随代码发布：只收单声道小文件，总量设上限，防止误把原始 wav 或整批重复文件提交进仓库。
  const mirrorDir = path.join(rootDir, 'app/public', MIRROR_PUBLIC_PATH)
  const files = existsSync(mirrorDir) ? readdirSync(mirrorDir) : []
  const sizes = files.map((name) => statSync(path.join(mirrorDir, name)).size)
  const total = sizes.reduce((sum, size) => sum + size, 0)
  check('mirrored audio files are named by hash and stay small', files.every((name) => /^[0-9a-f]{16}\.mp3$/.test(name))
    && sizes.every((size) => size > 0 && size <= 200 * 1024), `${files.length} files`)
  check('mirrored audio stays within the 60 MB budget', total <= 60 * 1024 * 1024, `${(total / 1048576).toFixed(1)} MB`)
  const realDictionary = path.join(rootDir, 'data/paper-dictionary/eqb-dictionary.sqlite')
  if (existsSync(realDictionary)) {
    const db = new DatabaseSync(realDictionary, { readOnly: true })
    const urls = db.prepare('SELECT DISTINCT audio_url AS url FROM pronunciations WHERE audio_url IS NOT NULL').all().map((row) => row.url)
    db.close()
    const missing = urls.filter((url) => !allowedAudioUrl(url) || !existsSync(path.join(rootDir, 'app/public', url)))
    check('every recording in the local dictionary is a mirrored file that exists', missing.length === 0,
      `${missing.length}/${urls.length} missing, e.g. ${missing.slice(0, 2).join(' ')}`)
  } else {
    console.log('SKIP local dictionary audio files: data/paper-dictionary/eqb-dictionary.sqlite not built here')
  }
}

function buildFixture(filePath, { huge = false } = {}) {
  const db = new DatabaseSync(filePath)
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE entries (entry_id TEXT PRIMARY KEY, headword TEXT NOT NULL, normalized_headword TEXT NOT NULL);
    CREATE TABLE pos_groups (
      entry_id TEXT NOT NULL, pos_group_index INTEGER NOT NULL, pos TEXT NOT NULL, etymology_id TEXT,
      PRIMARY KEY (entry_id, pos_group_index)
    );
    CREATE TABLE forms (
      entry_id TEXT NOT NULL, pos_group_index INTEGER NOT NULL, form_text TEXT NOT NULL,
      form_fold TEXT NOT NULL, tags_json TEXT NOT NULL
    );
    CREATE TABLE senses (
      entry_id TEXT NOT NULL, pos_group_index INTEGER NOT NULL, sense_id TEXT NOT NULL,
      meaning_index INTEGER NOT NULL, priority TEXT NOT NULL, short_gloss TEXT, learner_explanation TEXT,
      PRIMARY KEY (entry_id, pos_group_index, sense_id)
    );
    CREATE TABLE pronunciations (
      entry_id TEXT NOT NULL, pos_group_index INTEGER NOT NULL, pronunciation_index INTEGER NOT NULL,
      ipa TEXT, tags_json TEXT NOT NULL, audio_url TEXT, audio_source TEXT, audio_author TEXT,
      audio_license TEXT, audio_license_url TEXT,
      PRIMARY KEY (entry_id, pos_group_index, pronunciation_index)
    );
    INSERT INTO meta (key, value) VALUES
      ('schema_version', 'eqb-dictionary-v1'),
      ('dictionary_version', 'fixture-v1'),
      ('attribution', 'Open Dictionary / Wiktionary 衍生数据，含模型生成释义');
  `)
  const entry = db.prepare('INSERT INTO entries (entry_id, headword, normalized_headword) VALUES (?, ?, ?)')
  const group = db.prepare('INSERT INTO pos_groups (entry_id, pos_group_index, pos, etymology_id) VALUES (?, ?, ?, ?)')
  const form = db.prepare('INSERT INTO forms (entry_id, pos_group_index, form_text, form_fold, tags_json) VALUES (?, ?, ?, ?, ?)')
  const sense = db.prepare('INSERT INTO senses (entry_id, pos_group_index, sense_id, meaning_index, priority, short_gloss, learner_explanation) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const pron = db.prepare('INSERT INTO pronunciations (entry_id, pos_group_index, pronunciation_index, ipa, tags_json, audio_url, audio_source, audio_author, audio_license, audio_license_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const add = (id, headword, pos, forms, senses, prons = []) => {
    entry.run(id, headword, headword.toLowerCase())
    group.run(id, 1, pos, 'et1')
    for (const item of forms) form.run(id, 1, item.text, item.text.toLowerCase(), JSON.stringify(item.tags))
    senses.forEach((item, index) => sense.run(id, 1, item.id, index, item.priority, item.gloss, item.explanation || item.gloss))
    prons.forEach((item, index) => pron.run(id, 1, index + 1, item.ipa, JSON.stringify(item.tags), item.audio || null, item.source || null, item.author || null, item.license || null, item.licenseUrl || null))
  }
  add('adopt', 'adopt', 'verb', [
    { text: 'adopt', tags: ['lemma'] },
    { text: 'adopted', tags: ['past'] },
    { text: 'adopted', tags: ['participle', 'past'] },
  ], [
    { id: 's1', priority: 'core', gloss: '采用；采纳' },
    { id: 's2', priority: 'rare', gloss: '连续十次击败' },
  ], [
    { ipa: '/əˈdɒpt/', tags: ['UK'] },
    { ipa: '/əˈdɑpt/', tags: ['US'] },
  ])
  add('child', 'child', 'noun', [
    { text: 'child', tags: ['lemma'] },
    { text: 'children', tags: ['plural'] },
  ], [{ id: 's1', priority: 'core', gloss: '孩子' }])
  add('see', 'see', 'verb', [
    { text: 'see', tags: ['lemma'] },
    { text: 'saw', tags: ['past'] },
  ], [{ id: 's1', priority: 'core', gloss: '看见' }])
  add('saw', 'saw', 'noun', [
    { text: 'saw', tags: ['lemma'] },
  ], [{ id: 's1', priority: 'common', gloss: '锯子' }])
  add('saw-verb', 'saw', 'verb', [{ text: 'sawed', tags: ['past'] }],
    [{ id: 's1', priority: 'common', gloss: '锯开' }])
  add('found', 'found', 'verb', [{ text: 'founded', tags: ['past'] }],
    [{ id: 's1', priority: 'common', gloss: '创立' }])
  add('quickly', 'quickly', 'adv', [{ text: 'quickly', tags: ['lemma'] }],
    [{ id: 's1', priority: 'common', gloss: '迅速地' }])
  add('mary', 'Mary', 'name', [{ text: 'Mary', tags: ['lemma'] }],
    [{ id: 's1', priority: 'common', gloss: '玛丽' }])
  add('good', 'good', 'adj', [
    { text: 'good', tags: ['lemma'] },
    { text: 'better', tags: ['comparative'] },
  ], [{ id: 's1', priority: 'core', gloss: '好的' }])
  add('better', 'better', 'adj', [
    { text: 'better', tags: ['lemma'] },
  ], [{ id: 's1', priority: 'common', gloss: '更好的人' }])
  add('us', 'us', 'pronoun', [{ text: 'us', tags: ['lemma'] }], [{ id: 's1', priority: 'core', gloss: '我们' }])
  add('US', 'US', 'noun', [{ text: 'US', tags: ['lemma'] }], [{ id: 's1', priority: 'common', gloss: '美国' }])
  add('run', 'run', 'verb', [
    { text: 'run', tags: ['lemma'] },
    { text: 'running', tags: ['participle', 'present'] },
  ], [{ id: 's1', priority: 'core', gloss: '跑' }])
  add('running', 'running', 'noun', [{ text: 'running', tags: ['lemma'] }], [{ id: 's1', priority: 'common', gloss: '跑步' }])
  entry.run('read', 'read', 'read')
  group.run('read', 1, 'verb', 'et1')
  group.run('read', 2, 'noun', 'et2')
  form.run('read', 1, 'read', 'read', '["lemma"]')
  form.run('read', 2, 'read', 'read', '["lemma"]')
  sense.run('read', 1, 's1', 0, 'core', '阅读', '阅读')
  sense.run('read', 2, 's1', 0, 'common', '读物', '读物')
  pron.run('read', 1, 1, '/riːd/', '["UK"]', null, null, null, null, null)
  pron.run('read', 2, 1, '/rɛd/', '["US"]', null, null, null, null, null)
  add('rareonly', 'rareonly', 'noun', [{ text: 'rareonly', tags: ['lemma'] }], [
    { id: 's1', priority: 'rare', gloss: '少见义' },
  ])
  add('stand', 'stand', 'verb', [
    { text: 'stand', tags: ['lemma'] },
    { text: 'stood', tags: ['past'] },
  ], [
    { id: 's1', priority: 'core', gloss: '站着' },
    { id: 's2', priority: 'common', gloss: '忍受' },
  ])
  add('stand-still', 'stand still', 'verb', [
    { text: 'stand still', tags: ['lemma'] },
    { text: 'stood still', tags: ['past'] },
  ], [
    { id: 's1', priority: 'core', gloss: '站着不动；保持静止' },
    { id: 's2', priority: 'rare', gloss: '停顿' },
  ])
  add('spoken', 'spoken', 'verb', [{ text: 'spoken', tags: ['lemma'] }], [{ id: 's1', priority: 'core', gloss: '说话' }], [
    { ipa: '/ˈspəʊkən/', tags: ['UK'], audio: '/dictionary-audio/wikimedia-v1/0123456789abcdef.mp3', source: 'Wikimedia Commons: File:En-uk-spoken word.ogg', author: 'Example Speaker', license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/' },
  ])
  add('evilword', 'evilword', 'noun', [{ text: 'evilword', tags: ['lemma'] }], [{ id: 's1', priority: 'core', gloss: '坏链' }], [
    { ipa: '/ev/', tags: ['US'], audio: 'https://evil.example/secret.mp3' },
    { ipa: '/iːv/', tags: ['UK'], audio: 'https://upload.wikimedia.org/wikipedia/commons/a/a0/En-uk-evil.ogg' },
  ])
  if (huge) {
    add('huge', 'huge', 'noun', [{ text: 'huge', tags: ['lemma'] }], [
      { id: 's1', priority: 'core', gloss: '大', explanation: '释'.repeat(80_000) },
    ])
  }
  db.close()
}

const fixturePath = path.join(temp, 'dictionary.sqlite')
buildFixture(fixturePath)
{
  const opened = openPaperDictionary(fixturePath)
  const folded = lookupSurface(opened.db, 'Adopted')
  check('sentence-initial Adopted still finds adopt', folded.status === 'found' && folded.entries[0]?.headword === 'adopt')
  const mixed = lookupSurface(opened.db, 'Us')
  check('an unseen casing keeps every stored casing', mixed.status === 'ambiguous'
    && mixed.entries.map((entry) => entry.headword).sort().join('/') === 'US/us')
  opened.db.close()
}
const source = {
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  streams: [{
    streamId: 'passage',
    text: SENTENCE,
    role: 'passage-body',
    groupId: 'g',
    leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: SENTENCE.length }],
  }],
}

function createResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    parsed: null,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
    },
    end(text) {
      this.body = text
      this.parsed = text ? JSON.parse(text) : null
    },
  }
}

function makeRequest({ origin = 'http://127.0.0.1:5173', contentType = 'application/json', body, raw, headers = {} }) {
  const payload = Buffer.from(raw || JSON.stringify(body || {}))
  return {
    headers: { origin, host: '127.0.0.1:5173', 'content-type': contentType, ...headers },
    on(event, handler) {
      if (event === 'data') handler(payload)
      if (event === 'end') handler()
    },
    destroy() {},
  }
}

const routes = createPaperDictionaryRoutes()
const routeBy = (method, pathname) => routes.find((route) => route.method === method && pathname.match(route.pattern))
const runtime = createPaperDictionaryRuntime({
  rootDir: temp,
  env: {
    QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath,
    QUESTION_BANK_PUBLIC_ORIGIN: 'http://127.0.0.1:5173',
  },
  loadSource: () => source,
})
const context = {
  authMode: 'open',
  session: null,
  resolveDataUserId() { return 'local' },
  paperDictionary: runtime,
}

async function lookup(body, contextOverride = context, requestOverride = {}) {
  const response = createResponse()
  await routeBy('POST', '/api/paper-dictionary/lookup').handle({
    request: makeRequest({ body, ...requestOverride }),
    response,
    context: contextOverride,
  })
  return response
}

{
  const response = createResponse()
  routeBy('GET', '/api/paper-dictionary/status').handle({ response, context })
  check('status is private and available', response.statusCode === 200
    && response.headers['cache-control'] === 'private, no-store'
    && response.parsed.available === true
    && response.parsed.dictionaryVersion === 'fixture-v1')
}

const adopted = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: adoptedAt, end: adoptedAt + 7, selectedText: 'adopted' }],
})
check('adopted resolves to adopt with both inflections', adopted.statusCode === 200
  && adopted.parsed.status === 'found'
  && adopted.parsed.entries.length === 1
  && adopted.parsed.entries[0].headword === 'adopt'
  && adopted.parsed.entries[0].posGroups[0].morphologyLabels.join('/') === '过去式/过去分词'
  && adopted.parsed.entries[0].posGroups[0].pronunciations.map((item) => item.dialectLabel).join('/') === '英/美')
check('rare sense is kept beside the core gloss', adopted.parsed.entries[0].posGroups[0].senses.map((item) => item.priority).join('/') === 'core/rare')

const saw = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: 0, end: 3, selectedText: 'saw' }],
})
check('saw stays ambiguous between see and the noun', (() => {
  // The fixture sentence does not contain saw; this request must fail source check.
  return saw.statusCode === 409
})())

const sawSource = {
  ...source,
  streams: [{ ...source.streams[0], text: 'They saw better tools in the US.', leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: 'They saw better tools in the US.'.length }] }],
}
const sawRuntime = createPaperDictionaryRuntime({
  rootDir: temp,
  env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath },
  loadSource: () => sawSource,
})
const sawContext = { ...context, paperDictionary: sawRuntime }
const sawText = 'They saw better tools in the US.'
async function lookupSaw(surface) {
  const start = sawText.indexOf(surface)
  return lookup({
    schemaVersion: 'paper-dictionary-request-v1',
    paperId: 'paper-example',
    sourceRevision: 'rev-1',
    segments: [{ streamId: 'passage', start, end: start + surface.length, selectedText: surface }],
  }, sawContext)
}
const sawHit = await lookupSaw('saw')
check('saw returns see and saw', sawHit.statusCode === 200
  && sawHit.parsed.status === 'ambiguous'
  && sawHit.parsed.entries.map((entry) => entry.headword).sort().join('/') === 'saw/see')
const betterHit = await lookupSaw('better')
check('better keeps its own entry and good', betterHit.parsed.status === 'ambiguous'
  && betterHit.parsed.entries.map((entry) => entry.headword).sort().join('/') === 'better/good')
const usHit = await lookupSaw('US')
// US 由释义卡答（缩写表，BUB-617），旧词典也不查。
check('US does not collapse into us', usHit.parsed.status === 'not-found' && usHit.parsed.entries.length === 0 && !usHit.parsed.otter)
const childrenText = 'The children ran.'
const childRuntime = createPaperDictionaryRuntime({
  rootDir: temp,
  env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath },
  loadSource: () => ({
    ...source,
    streams: [{ ...source.streams[0], text: childrenText, leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: childrenText.length }] }],
  }),
})
const childStart = childrenText.indexOf('children')
const childHit = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: childStart, end: childStart + 'children'.length, selectedText: 'children' }],
}, { ...context, paperDictionary: childRuntime })
check('children maps to child by the form index', childHit.parsed.status === 'found'
  && childHit.parsed.entries[0].headword === 'child'
  && childHit.parsed.entries[0].posGroups[0].morphologyLabels.includes('复数'))

const readRuntime = createPaperDictionaryRuntime({
  rootDir: temp,
  env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath },
  loadSource: () => ({
    ...source,
    streams: [{ ...source.streams[0], text: 'Please read it.', leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: 'Please read it.'.length }] }],
  }),
})
const readHit = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: 7, end: 11, selectedText: 'read' }],
}, { ...context, paperDictionary: readRuntime })
check('read keeps separate pronunciations', readHit.parsed.entries[0].posGroups.length === 2
  && new Set(readHit.parsed.entries[0].posGroups.flatMap((group) => group.pronunciations.map((item) => item.ipa))).size === 2)

{
  const own = (text) => ({ url: `/vocabulary-assets/gaokao-frequency-v1/audio/x/${text}.mp3`, text })
  const info = {
    frequencyRank: 120,
    frequencyStage: 'high',
    posLabels: new Set(['v.']),
    pronunciationFallback: true,
    phonetics: { american: '/hæŋ/', british: '/hæŋ/' },
    audio: { american: own('hang'), british: own('hang') },
  }
  const vocabulary = { find: (headword) => (headword === 'hang' || headword === 'toward' ? info : null) }
  const human = { url: '/dictionary-audio/wikimedia-v1/0123456789abcdef.mp3', source: 'Wikimedia Commons: File:En-us-hang.ogg' }
  const entry = (headword, groups) => ({ headword, posGroups: groups.map((pronunciations, index) => ({ posGroupIndex: index + 1, pos: 'verb', posLabel: 'v.', pronunciations })) })
  const [hang] = enrichWithGaokao([entry('hang', [[
    { pronunciationId: '1:1', ipa: '/hæŋ/', dialect: 'US', audio: human },
    { pronunciationId: '1:2', ipa: '/hæŋ/', dialect: 'UK', audio: null },
  ]])], vocabulary)
  const byDialect = new Map(hang.posGroups[0].pronunciations.map((item) => [item.dialect, item]))
  check('gaokao words carry their frequency stage', hang.gaokao?.frequencyStage === 'high' && hang.gaokao.frequencyRank === 120)
  check('a human recording wins over our synthetic audio', byDialect.get('US')?.audio?.url === human.url
    && !byDialect.get('US').audio.synthetic)
  check('a human recording carries the same-accent synthetic audio as its playback fallback',
    byDialect.get('US')?.audio?.fallbackUrl === own('hang').url)
  check('a dialect without a human recording falls back to our synthetic audio', byDialect.get('UK')?.audio?.synthetic === true
    && hang.posGroups[0].pronunciations.filter((item) => item.dialect === 'UK').length === 1)
  const [split] = enrichWithGaokao([entry('hang', [
    [{ pronunciationId: '1:1', ipa: '/riːd/', dialect: 'UK', audio: null }],
    [{ pronunciationId: '2:1', ipa: '/rɛd/', dialect: 'US', audio: null }],
  ])], vocabulary)
  check('per-POS pronunciations block the single gaokao fallback', split.gaokao && !JSON.stringify(split).includes('gaokao-'))
  const [toward] = enrichWithGaokao([entry('toward', [[{ pronunciationId: '1:1', ipa: '/təˈwɔːd/', dialect: 'UK', audio: null }]])], vocabulary)
  check('audio recorded for another spelling is not attached', !JSON.stringify(toward).includes('gaokao-'))
  const [plain] = enrichWithGaokao([entry('adopt', [[]])], vocabulary)
  check('words outside the gaokao list stay unchanged', plain.gaokao === undefined)
}

const missing = await lookupSaw('tools')
check('an unlisted word is 200 not-found', missing.statusCode === 200 && missing.parsed.status === 'not-found' && missing.parsed.entries.length === 0)
const slice = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: adoptedAt + 2, end: adoptedAt + 5, selectedText: 'opt' }],
})
check('opt inside adopted is rejected', slice.statusCode === 400 && slice.parsed.code === 'DICTIONARY_NOT_A_WORD')
const forged = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  lemma: 'adopt',
  segments: [{ streamId: 'passage', start: adoptedAt, end: adoptedAt + 7, selectedText: 'adopted' }],
})
check('client lemma is rejected', forged.statusCode === 400)
const mismatch = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-other',
  segments: [{ streamId: 'passage', start: adoptedAt, end: adoptedAt + 7, selectedText: 'adopted' }],
})
check('source revision mismatch is 409', mismatch.statusCode === 409)
const csrf = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: adoptedAt, end: adoptedAt + 7, selectedText: 'adopted' }],
}, context, { origin: 'https://evil.example' })
check('cross origin lookup is 403', csrf.statusCode === 403)
const locked = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: adoptedAt, end: adoptedAt + 7, selectedText: 'adopted' }],
}, { ...context, authMode: 'enforced', session: null })
check('enforced auth without a session is 401', locked.statusCode === 401)
const tooBig = await lookup(null, context, { raw: `{"pad":"${'a'.repeat(9000)}"}` })
check('oversized body is 413', tooBig.statusCode === 413)

const spoken = await lookupSaw('US')
void spoken
const audioHit = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: 0, end: 6, selectedText: 'spoken' }],
}, {
  ...context,
  paperDictionary: createPaperDictionaryRuntime({
    rootDir: temp,
    env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath },
    loadSource: () => ({
      ...source,
      streams: [{ ...source.streams[0], text: 'spoken evilword', leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: 'spoken evilword'.length }] }],
    }),
  }),
})
{
  const audio = audioHit.parsed.entries[0].posGroups[0].pronunciations[0].audio
  check('a mirrored Commons recording is returned with its credit', audio?.author === 'Example Speaker'
    && audio.url === '/dictionary-audio/wikimedia-v1/0123456789abcdef.mp3')
  check('the credit links back to the Commons file page', audio?.sourceUrl === 'https://commons.wikimedia.org/wiki/File:En-uk-spoken_word.ogg')
}
const evilHit = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: 7, end: 15, selectedText: 'evilword' }],
}, { ...context, paperDictionary: audioHit.parsed ? context.paperDictionary : context })

const evilRuntime = createPaperDictionaryRuntime({
  rootDir: temp,
  env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath },
  loadSource: () => ({
    ...source,
    streams: [{ ...source.streams[0], text: 'spoken evilword', leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: 'spoken evilword'.length }] }],
  }),
})
const evil = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: 7, end: 15, selectedText: 'evilword' }],
}, { ...context, paperDictionary: evilRuntime })
check('a foreign audio url is dropped', evil.parsed.entries[0].posGroups[0].pronunciations.every((item) => item.audio == null)
  && !JSON.stringify(evil.parsed).includes('evil.example'))
check('a direct Wikimedia url is never served to the browser', !JSON.stringify(evil.parsed).includes('wikimedia.org'))
check('upstream Commons urls are still accepted at build time', allowedUpstreamAudioUrl('https://upload.wikimedia.org/wikipedia/commons/a/a0/En-uk-evil.ogg') != null
  && allowedUpstreamAudioUrl('https://evil.example/a.ogg') == null
  && allowedAudioUrl('https://upload.wikimedia.org/wikipedia/commons/a/a0/En-uk-evil.ogg') == null)

const hugePath = path.join(temp, 'huge.sqlite')
buildFixture(hugePath, { huge: true })
const hugeRuntime = createPaperDictionaryRuntime({
  rootDir: temp,
  env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: hugePath },
  loadSource: () => ({
    ...source,
    streams: [{ ...source.streams[0], text: 'A huge ship.', leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: 'A huge ship.'.length }] }],
  }),
})
const huge = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: 2, end: 6, selectedText: 'huge' }],
}, { ...context, paperDictionary: hugeRuntime })
check('oversized entries are marked truncated and stay within 64 KiB', huge.statusCode === 200
  && huge.parsed.truncated === true
  && Buffer.byteLength(JSON.stringify(huge.parsed)) <= MAX_DICTIONARY_RESPONSE_BYTES)

const missingRuntime = createPaperDictionaryRuntime({
  rootDir: temp,
  env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: path.join(temp, 'missing.sqlite') },
  loadSource: () => source,
})
const missingStatus = createResponse()
routeBy('GET', '/api/paper-dictionary/status').handle({
  response: missingStatus,
  context: { ...context, paperDictionary: missingRuntime },
})
const missingLookup = await lookup({
  schemaVersion: 'paper-dictionary-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: adoptedAt, end: adoptedAt + 7, selectedText: 'adopted' }],
}, { ...context, paperDictionary: missingRuntime })
check('a missing dictionary stays unavailable without crashing', missingStatus.statusCode === 200
  && missingStatus.parsed.available === false
  && missingLookup.statusCode === 503)

let ticks = 0
const clockRuntime = createPaperDictionaryRuntime({
  rootDir: temp,
  env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath },
  loadSource: () => source,
  now: () => 1_000,
})
let limited = null
for (let index = 0; index < 61; index += 1) {
  limited = await lookup({
    schemaVersion: 'paper-dictionary-request-v1',
    paperId: 'paper-example',
    sourceRevision: 'rev-1',
    segments: [{ streamId: 'passage', start: adoptedAt, end: adoptedAt + 7, selectedText: 'adopted' }],
  }, { ...context, paperDictionary: clockRuntime })
  ticks += 1
}
check('lookup rate limit returns 429', ticks === 61 && limited.statusCode === 429)
void evilHit

// 本文义：模型只能在词典义项里选，或指出固定搭配；走翻译同一个 Key、账本月度额度和限流。
const SENSE_ENV = {
  QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath,
  QUESTION_BANK_PUBLIC_ORIGIN: 'http://127.0.0.1:5173',
  QUESTION_BANK_PAPER_TRANSLATION_ENABLED: '1',
  QUESTION_BANK_PAPER_TRANSLATION_ALLOW_OPEN_AUTH: '1',
  DASHSCOPE_API_KEY: 'test-key',
  QWEN_MT_WORKSPACE_ID: 'ws-test',
  QWEN_MT_MONTHLY_BUDGET_CNY: '5',
}

async function senseRequest(body, contextOverride = context, requestOverride = {}) {
  const response = createResponse()
  await routeBy('POST', '/api/paper-dictionary/sense').handle({
    request: makeRequest({ body, ...requestOverride }),
    response,
    context: contextOverride,
  })
  return response
}

function makeSenseRuntime(pickSense, loadSrc = () => source) {
  const dir = mkdtempSync(path.join(temp, 'sense-'))
  initializeUsageLedger({ filePath: path.join(dir, 'translation-usage.sqlite') })
  const calls = []
  const runtime = createPaperDictionaryRuntime({
    rootDir: temp,
    env: { ...SENSE_ENV, QUESTION_BANK_PAPER_TRANSLATION_DATA_DIR: dir },
    loadSource: loadSrc,
    sensePickAdapter: {
      pickSense: async (input) => {
        calls.push(input)
        return pickSense(input)
      },
    },
  })
  return { runtime, calls, dir }
}

const adoptedSenseBody = {
  schemaVersion: 'paper-dictionary-sense-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: adoptedAt, end: adoptedAt + 7, selectedText: 'adopted' }],
}

const senseA = makeSenseRuntime((input) => ({
  kind: 'sense',
  candidate: input.candidates[0],
  usage: { promptTokens: 120, completionTokens: 4, totalTokens: 124 },
  model: 'qwen-turbo',
}))
const senseContextA = { ...context, paperDictionary: senseA.runtime }
const senseHit = await senseRequest(adoptedSenseBody, senseContextA)
check('本文义 picks a dictionary sense for the surface form', senseHit.statusCode === 200
  && senseHit.parsed.status === 'ok'
  && senseHit.parsed.selectedText === 'adopted'
  && senseHit.parsed.match?.senseId === 's1'
  && senseHit.parsed.match?.gloss === '采用；采纳'
  && senseHit.parsed.phrase === null)
check('the model sees the word, the sentence, and core senses first', senseA.calls.length === 1
  && senseA.calls[0].surface === 'adopted'
  && senseA.calls[0].headwords.join('/') === 'adopt'
  && senseA.calls[0].occurrence.includes('The school adopted a new policy.')
  && senseA.calls[0].candidates[0].senseId === 's1'
  && senseA.calls[0].candidates.map((item) => item.n).join('/') === '1/2')
const senseHitAgain = await senseRequest(adoptedSenseBody, senseContextA)
check('a repeated 本文义 is served from cache', senseHitAgain.statusCode === 200
  && senseHitAgain.parsed.match?.senseId === 's1' && senseA.calls.length === 1)
const optionSense = makeSenseRuntime(() => { throw new Error('asked the model about an option') },
  () => ({ ...source, streams: source.streams.map(item => ({ ...item, optionClass: 'cloze-option' })) }))
const optionSenseHit = await senseRequest(adoptedSenseBody, { ...context, paperDictionary: optionSense.runtime })
check('an option word (cloze-option) gets no 本文义 and no upstream call', optionSenseHit.statusCode === 200
  && optionSenseHit.parsed.status === 'none' && optionSenseHit.parsed.otterSenseId === null && optionSense.calls.length === 0)
const senseStatus = createResponse()
routeBy('GET', '/api/paper-dictionary/status').handle({ response: senseStatus, context: senseContextA })
check('status advertises 本文义 availability', senseStatus.parsed.sensePick?.enabled === true)
const ledgerRows = new DatabaseSync(path.join(senseA.dir, 'translation-usage.sqlite'), { readOnly: true })
  .prepare('SELECT status, rate_version, actual_input_tokens FROM translation_receipts').all()
check('本文义 settles into the shared ledger under its own rate version', ledgerRows.length === 1
  && ledgerRows[0].status === 'settled'
  && ledgerRows[0].rate_version === 'qwen-sense-pick-cn-beijing-2026-10-21'
  && ledgerRows[0].actual_input_tokens === 120)
const notFoundSense = await senseRequest({
  ...adoptedSenseBody,
  segments: [{ streamId: 'passage', start: 4, end: 10, selectedText: 'school' }],
}, senseContextA)
check('an unlisted word gets no 本文义 and no upstream call', notFoundSense.statusCode === 200
  && notFoundSense.parsed.status === 'none' && senseA.calls.length === 1)
const senseLocked = await senseRequest(adoptedSenseBody, { ...senseContextA, authMode: 'enforced', session: null })
check('本文义 requires a session under enforced auth', senseLocked.statusCode === 401)
const senseCsrf = await senseRequest(adoptedSenseBody, senseContextA, { origin: 'https://evil.example' })
check('cross origin 本文义 is 403', senseCsrf.statusCode === 403)

const stillText = 'Until suddenly, time stood still.'
const stoodAt = stillText.indexOf('stood')
const stillSource = {
  ...source,
  streams: [{
    ...source.streams[0],
    text: stillText,
    leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: stillText.length }],
  }],
}
const senseStood = makeSenseRuntime((input) => {
  const own = input.candidates.find((item) => item.gloss === '站着')
  if (!own) throw new Error('missing the circled word sense')
  if (input.surface !== 'stood') throw new Error('sense pick saw more than the circled word')
  if (input.candidates.some((item) => item.gloss.includes('站着不动'))) {
    throw new Error('following phrase leaked into the circled word')
  }
  return {
    kind: 'sense',
    candidate: own,
    usage: { promptTokens: 40, completionTokens: 2, totalTokens: 42 },
    model: 'qwen-mt-flash',
  }
}, () => stillSource)
const stoodHit = await senseRequest({
  schemaVersion: 'paper-dictionary-sense-request-v1',
  paperId: 'paper-example',
  sourceRevision: 'rev-1',
  segments: [{ streamId: 'passage', start: stoodAt, end: stoodAt + 5, selectedText: 'stood' }],
}, { ...context, paperDictionary: senseStood.runtime })
check('circled stood uses its own sense, not stood still', stoodHit.statusCode === 200
  && stoodHit.parsed.status === 'ok'
  && stoodHit.parsed.selectedText === 'stood'
  && stoodHit.parsed.phrase === null
  && stoodHit.parsed.match?.gloss === '站着'
  && senseStood.calls.length === 1
  && senseStood.calls[0].surface === 'stood')

{
  let recorded = null
  const adapter = createSensePickAdapter({
    endpoint: 'https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
    apiKey: 'test-key',
    model: 'qwen-mt-flash',
    fetchImpl: async (_url, init) => {
      recorded = JSON.parse(init.body)
      const gloss = recorded.messages[0].content === 'hanging' ? '悬挂着' : '时间静止了'
      return new Response(JSON.stringify({
        model: 'qwen-mt-flash',
        choices: [{ message: { content: gloss }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 30, completion_tokens: 3, total_tokens: 33 },
      }))
    },
  })
  const menu = [
    { n: 1, gloss: '悬挂着', senseId: 'h1' },
    { n: 2, gloss: '绞刑', senseId: 'h2' },
  ]
  const copied = await adapter.pickSense({ surface: 'hanging', occurrence: 'hanging onto a wire', candidates: menu })
  check('Flash copies one listed gloss through the translation endpoint', copied.kind === 'sense'
    && copied.candidate.senseId === 'h1'
    && recorded.model === 'qwen-mt-flash'
    && recorded.messages.length === 1
    && recorded.messages[0].role === 'user'
    && recorded.messages[0].content === 'hanging'
    && recorded.translation_options.domains.includes('悬挂着')
    && !recorded.translation_options.domains.includes('hanging onto a wire'))
  const missed = await adapter.pickSense({ surface: 'stood', occurrence: 'time stood still', candidates: menu })
  check('a gloss Flash invents is not shown', missed.kind === 'none' && missed.usage.totalTokens === 33)
  const truncated = createSensePickAdapter({
    endpoint: 'https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
    apiKey: 'test-key',
    model: 'qwen-mt-flash',
    fetchImpl: async () => new Response(JSON.stringify({
      model: 'qwen-mt-flash',
      choices: [{ message: { content: '站着；处在某处 | 有望；很可能 |' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 80, completion_tokens: 64, total_tokens: 144 },
    })),
  })
  const kept = await truncated.pickSense({
    surface: 'stood',
    occurrence: 'time stood still',
    candidates: [{ n: 1, gloss: '站着；处在某处', senseId: 'stand-1' }, { n: 2, gloss: '有望；很可能', senseId: 'stand-2' }],
  })
  check('a truncated menu still keeps the circled word sense', kept.kind === 'sense' && kept.candidate.gloss === '站着；处在某处')
}

const senseC = makeSenseRuntime(() => ({
  kind: 'none',
  usage: { promptTokens: 120, completionTokens: 2, totalTokens: 122 }, model: 'qwen-turbo',
}))
const noneHit = await senseRequest(adoptedSenseBody, { ...context, paperDictionary: senseC.runtime })
check('the model may decline to pick', noneHit.statusCode === 200
  && noneHit.parsed.status === 'none' && noneHit.parsed.match === null && noneHit.parsed.phrase === null)

const senseD = makeSenseRuntime(() => {
  const error = new Error('busy')
  error.code = 'SENSE_RATE_LIMITED'
  error.status = 429
  error.retryable = true
  throw error
})
const busyHit = await senseRequest(adoptedSenseBody, { ...context, paperDictionary: senseD.runtime })
check('a busy 本文义 provider maps to a friendly 429', busyHit.statusCode === 429
  && busyHit.parsed.error === '本文义正忙，请稍后再试')

const senseOffRuntime = createPaperDictionaryRuntime({
  rootDir: temp,
  env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath },
  loadSource: () => source,
})
const senseOff = await senseRequest(adoptedSenseBody, { ...context, paperDictionary: senseOffRuntime })
const senseOffStatus = createResponse()
routeBy('GET', '/api/paper-dictionary/status').handle({
  response: senseOffStatus,
  context: { ...context, paperDictionary: senseOffRuntime },
})
check('without the translation switch 本文义 is off', senseOff.statusCode === 503
  && senseOff.parsed.code === 'SENSE_UNAVAILABLE'
  && senseOffStatus.parsed.sensePick?.enabled === false)
senseOffRuntime.close()
senseA.runtime.close()
senseStood.runtime.close()
senseC.runtime.close()
senseD.runtime.close()

runtime.close()
sawRuntime.close()
childRuntime.close()
readRuntime.close()
hugeRuntime.close()
missingRuntime.close()
clockRuntime.close()
evilRuntime.close()

{
  installOtterPhraseFixture(temp)
  const shardDir = path.join(temp, 'server/paper-dictionary/otter-data/occurrences')
  const shardPath = paperId => path.join(shardDir, `${paperId}.ndjson`)
  const rows = readFileSync(shardPath(phraseSource.paperId), 'utf8')
  const otherPapers = Array.from({ length: OTTER_OCCURRENCE_CACHE_SIZE }, (_, i) => `paper-shard-${i}`)
  const writeShard = paperId => writeFileSync(shardPath(paperId), rows.replaceAll(phraseSource.paperId, paperId))
  const dict = openOtterDictionary(temp)
  const stream = phraseSource.streams[0]
  const surface = 'gave'
  const start = phraseText.indexOf(surface)
  const wordAt = { surface, start, end: start + surface.length }
  const occurrence = paperId => dict.findOccurrence(paperId, stream, wordAt)
  check('missing shards fall back while general phrase entries remain available',
    !occurrence('paper-absent') && !dict.findPhrases('paper-absent', stream, wordAt, true).length
    && dict.find('give up')?.headword === 'give up')
  otherPapers.forEach(writeShard)
  writeFileSync(shardPath('paper-corrupt'), `${rows.replaceAll(phraseSource.paperId, 'paper-corrupt')}{\n`)
  check('a corrupt shard falls back without serving partial matches', !occurrence('paper-corrupt'))
  check('shards added after opening are read on demand and keep word and phrase rows together',
    occurrence(otherPapers[0])?.senseId === 'w:give#s1'
    && dict.findPhrases(otherPapers[0], stream, wordAt, true)[0]?.entry.entryId === 'w:give-up')
  check('the same locator in another paper uses its own shard', occurrence(phraseSource.paperId)?.senseId === 'w:give#s1')
  rmSync(shardPath(otherPapers[0]))
  rmSync(shardPath(phraseSource.paperId))
  check('a cached shard stays available and moves to the front on access', occurrence(otherPapers[0])?.senseId === 'w:give#s1')
  otherPapers.slice(1).forEach(occurrence)
  check('the 40-paper cache evicts the least recently used shard',
    occurrence(otherPapers[0])?.senseId === 'w:give#s1' && !occurrence(phraseSource.paperId))
  writeFileSync(shardPath(phraseSource.paperId), rows)

  let activeSource = phraseSource
  const phraseRuntime = createPaperDictionaryRuntime({
    rootDir: temp, loadSource: () => activeSource,
    env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath, QUESTION_BANK_PUBLIC_ORIGIN: 'http://127.0.0.1:5173' },
  })
  const phraseContext = { ...context, paperDictionary: phraseRuntime }
  const select = async (selectedText, start = phraseText.indexOf(selectedText), streamId = 'passage') => (await lookup({
    schemaVersion: 'paper-dictionary-request-v1', paperId: phraseSource.paperId, sourceRevision: phraseSource.sourceRevision,
    segments: [{ streamId, start, end: start + selectedText.length, selectedText }],
  }, phraseContext)).parsed
  const word = await select('gave')
  check('a fixed word keeps its own entry and shows the contextual phrase', word.otter?.entryId === 'w:give'
    && word.phrases?.[0]?.glossZh === '放弃')
  check('a word in the separable gap does not match the phrase', !(await select('it')).phrases)
  {
    // 预制短语索引没收到的位置（选项 Sprang up 这类）：现场比对紧跟着的短语，带出两条常用义。
    const optionStream = { groupId: 'g-near', text: 'They gave up. They gave it up.', leaves: [{ kind: 'option', id: 'q-near:C', start: 0, end: 30 }] }
    const at = (from) => ({ surface: 'gave', start: optionStream.text.indexOf('gave', from), end: optionStream.text.indexOf('gave', from) + 4 })
    const near = dict.nearbyPhrases(optionStream, at(0), dict.find('give'))
    check('a phrase right after the word is offered even without an indexed occurrence',
      near.length === 1 && near[0].entry.entryId === 'w:give-up' && near[0].glossZh === '放弃' && near[0].source.questionId === 'q-near')
    check('a separated phrase is not guessed at lookup time', !dict.nearbyPhrases(optionStream, at(10), dict.find('give')).length)
  }
  check('the second fixed part matches the separable phrase', (await select('up')).phrases?.[0]?.entryId === 'w:give-up')
  const exact = await select('gave it up')
  check('an exact phrase selects its entry and sense', exact.otter?.entryId === 'w:give-up' && exact.otterSenseId === 'w:give-up#s1')
  const longer = await select(phraseText)
  check('a larger selection returns both phrases without a primary entry', !longer.otter
    && longer.phrases?.map(hit => hit.entryId).join(',') === 'w:give-up,w:make-up-ones-mind')
  {
    // 这份卷没有短语出现记录（新卷、软发布卷不在 git 分片里）：选中的正好是一个短语时，按字面给短语词条，不给本文义。
    activeSource = { ...phraseSource, paperId: 'paper-no-phrase-rows' }
    const bare = async selectedText => (await lookup({
      schemaVersion: 'paper-dictionary-request-v1', paperId: 'paper-no-phrase-rows', sourceRevision: phraseSource.sourceRevision,
      segments: [{ streamId: 'passage', start: phraseText.indexOf(selectedText), end: phraseText.indexOf(selectedText) + selectedText.length, selectedText }],
    }, phraseContext)).parsed
    const mind = await bare('made up her mind')
    check('a selected phrase without an indexed occurrence still opens its entry by its wording',
      mind.otter?.entryId === 'w:make-up-ones-mind' && mind.otterSenseId === null && mind.status === 'found')
    check('a selection larger than a phrase is not guessed by its wording', !(await bare(phraseText)).otter)
    activeSource = phraseSource
  }
  const across = (await lookup({
    schemaVersion: 'paper-dictionary-request-v1', paperId: phraseSource.paperId, sourceRevision: phraseSource.sourceRevision,
    segments: [
      { streamId: 'passage', start: 0, end: phraseText.length, selectedText: phraseText },
      { streamId: 'later', start: 0, end: laterText.length, selectedText: laterText },
    ],
  }, phraseContext)).parsed
  check('each contextual phrase carries its own paragraph locator across a selection',
    across.phrases?.map(hit => hit.source.paragraphId).join(',') === 'p1,p1,p2')
  {
    // 卷面点词、划选读词典底座的出现行（规划线程 12-19）：worker 的 otterAt 在这里同步答（同一个 otterReads.at），
    // 判过义的给本文义，没判义的照样给词条，块哈希对不上、读者看不到、worker 超时都退到按字面/词形查词条并带上原因。
    const sideFile = path.join(temp, 'otter-side-lookup.sqlite')
    const sideIndex = openOtterIndex({ filePath: sideFile })
    sideIndex.setMeta('index_enabled', '1')
    const paperMeta = (paperId, visibility = 'public') => ({ paperId, versionName: 'v1', publicationDigest: 'd', visibility, tier: 'gaokao',
      year: 2025, title: paperId, shortTitle: paperId, matcherVersion: 'm' })
    const sideBlocks = (hash = null) => [
      { blockKey: 'k-p1', ordinal: 0, groupId: 'g', groupType: 'reading', blockKind: 'paragraph', locator: 'p1',
        text: hash ? `${phraseText} More.` : phraseText, blockHash: hash ?? hashPhraseBlock(phraseText) },
      { blockKey: 'k-p2', ordinal: 1, groupId: 'g', groupType: 'reading', blockKind: 'paragraph', locator: 'p2', text: laterText,
        blockHash: hashPhraseBlock(laterText) },
    ]
    const sideRows = [
      { blockKey: 'k-p1', sentence: 1, sentenceStart: 0, start: 4, end: 8, surface: 'gave', entryId: 'w:give' },
      { blockKey: 'k-p1', sentence: 1, sentenceStart: 0, start: 4, end: 14, surface: 'gave it up', entryId: 'w:give-up', parts: [[4, 8], [12, 14]] },
      { blockKey: 'k-p1', sentence: 1, sentenceStart: 0, start: 19, end: 23, surface: 'made', entryId: 'w:make' },
      { blockKey: 'k-p1', sentence: 1, sentenceStart: 0, start: 19, end: 35, surface: 'made up her mind', entryId: 'w:make-up-ones-mind' },
      { blockKey: 'k-p2', sentence: 2, sentenceStart: 11, start: 0, end: 6, surface: 'Due to', entryId: 'w:due-to' },
    ]
    const judge = paperId => sideIndex.writeSenseAnnotations([
      { paperId, blockKey: 'k-p1', sentence: 1, start: 4, end: 8, entryId: 'w:give', senseId: 'w:give#s1', blockHash: hashPhraseBlock(phraseText) },
      { paperId, blockKey: 'k-p1', sentence: 1, start: 4, end: 14, entryId: 'w:give-up', senseId: 'w:give-up#s1', blockHash: hashPhraseBlock(phraseText) },
    ], { source: 'editor' })
    sideIndex.replacePaper(paperMeta(phraseSource.paperId), sideBlocks(), sideRows)
    judge(phraseSource.paperId)
    sideIndex.replacePaper(paperMeta('paper-side-only'), sideBlocks(), sideRows)
    judge('paper-side-only')
    sideIndex.replacePaper(paperMeta('paper-side-stale'), sideBlocks('H-old'), sideRows)
    sideIndex.replacePaper(paperMeta('paper-side-joined'), sideBlocks(), sideRows)
    judge('paper-side-joined')
    sideIndex.replacePaper(paperMeta('paper-side-staff', 'staff'), sideBlocks(), sideRows)
    sideIndex.replacePaper(paperMeta('paper-side-amb'), sideBlocks(), [
      { ...sideRows[0], ambiguous: true }, { ...sideRows[0], entryId: 'w:run', ambiguous: true }])
    const reads = createOtterReads({ rootDir: temp })
    let mode = 'answer'
    let halted = false
    const sideCalls = []
    const lastAt = () => sideCalls.filter(item => item.op === 'otterAt').at(-1)
    shareInsightsClient(() => ({
      inFlight: () => ['bands'],
      halted: () => halted,
      call: async (index, op, args, { timeoutMs } = {}) => {
        sideCalls.push({ op, args, timeoutMs })
        if (mode === 'slow') return new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('词典计算超时'), { code: 'OTTER_INSIGHTS_TIMEOUT' })), timeoutMs))
        return structuredClone(reads.at(index, args))
      },
    }))
    const warned = []
    const warn = console.warn
    const info = console.info
    console.warn = (...args) => warned.push(args.join(' '))
    console.info = (...args) => warned.push(args.join(' '))
    // 另算一个人的查词次数：一分钟 60 次，和下面的一起数会超。
    const sideContext = { ...phraseContext, otterIndex: sideIndex, resolveDataUserId: () => 'side-rows' }
    const onPaper = async (paperId, selectedText, streamId = 'passage', headers = {}) => {
      activeSource = { ...phraseSource, paperId }
      const textOf = streamId === 'passage' ? phraseText : laterText
      const start = textOf.indexOf(selectedText)
      const body = (await lookup({ schemaVersion: 'paper-dictionary-request-v1', paperId, sourceRevision: phraseSource.sourceRevision,
        segments: [{ streamId, start, end: start + selectedText.length, selectedText }] }, sideContext, { headers })).parsed
      activeSource = phraseSource
      return body
    }
    try {
      const judged = await onPaper(phraseSource.paperId, 'gave')
      check('side rows: a judged word gives its entry and in-text sense, and the phrase it belongs to',
        judged.otter?.entryId === 'w:give' && judged.otterSenseId === 'w:give#s1' && judged.lookupSource === 'side-rows'
        && judged.phrases?.[0]?.entryId === 'w:give-up' && lastAt()?.timeoutMs === 300,
        JSON.stringify(judged))
      check('side rows: the worker gets the block locator, hash, code point range and the text as shown on the page',
        JSON.stringify(lastAt()?.args.spans) === JSON.stringify([{ groupId: 'g', locator: 'p1', blockHash: hashPhraseBlock(phraseText), from: 4, to: 8,
          page: { text: phraseText, blanks: [] } }]))
      const unjudged = await onPaper(phraseSource.paperId, 'made')
      check('side rows: an unjudged word still gives its entry, without an in-text sense',
        unjudged.otter?.entryId === 'w:make' && unjudged.otterSenseId === null && unjudged.lookupSource === 'side-rows', JSON.stringify(unjudged))
      const phrase = await onPaper(phraseSource.paperId, 'gave it up')
      check('side rows: an exact judged phrase gives the phrase entry and its sense',
        phrase.otter?.entryId === 'w:give-up' && phrase.otterSenseId === 'w:give-up#s1' && phrase.lookupSource === 'side-rows', JSON.stringify(phrase))
      const mind = await onPaper(phraseSource.paperId, 'made up her mind')
      check('side rows: an exact unjudged phrase gives the phrase entry without a sense',
        mind.otter?.entryId === 'w:make-up-ones-mind' && mind.otterSenseId === null && mind.lookupSource === 'side-rows', JSON.stringify(mind))
      const due = await onPaper(phraseSource.paperId, 'Due to', 'later')
      check('side rows: a phrase in a later sentence is placed by its sentence start',
        due.otter?.entryId === 'w:due-to' && due.lookupSource === 'side-rows', JSON.stringify(due))
      const fresh = await onPaper('paper-side-only', 'gave it up')
      check('side rows: a phrase on a paper the git shards do not have is found with its sense',
        fresh.otter?.entryId === 'w:give-up' && fresh.otterSenseId === 'w:give-up#s1' && fresh.lookupSource === 'side-rows', JSON.stringify(fresh))
      const stale = await onPaper('paper-side-stale', 'gave')
      check('side rows: a block whose hash moved falls back to the word form, says why, and is logged',
        stale.otter?.entryId === 'w:give' && stale.otterSenseId === null && stale.lookupSource === 'surface'
        && stale.lookupSideState === 'stale' && warned.some(line => line.includes('stale-block') && line.includes('paper-side-stale')), JSON.stringify(stale))
      {
        // 印刷折行合成的段落：卷面是一段（p1 + 空格 + p2），底座仍是 p1、p2 两块。
        const joinedText = `${phraseText} ${laterText}`
        const second = phraseText.length + 1
        const inlines = [
          { kind: 'text', nodeId: 'text:block:x:p1:1', text: phraseText },
          { kind: 'text', nodeId: 'text:paragraph-join:join:g:1:separator:1', text: ' ' },
          { kind: 'text', nodeId: 'text:block:x:p2:1', text: laterText.slice(0, 5) },
          { kind: 'text', nodeId: 'text:block:x:p2:2', text: laterText.slice(5) },
        ]
        check('a joined paragraph keeps the source block of each half, skipping the join space',
          JSON.stringify(sourcePartsOfInlines(inlines)) === JSON.stringify([
            { id: 'block:x:p1', start: 0, end: phraseText.length }, { id: 'block:x:p2', start: second, end: joinedText.length }])
          && sourcePartsOfInlines(inlines.slice(0, 1)) === null
          && sourcePartsOfInlines([{ kind: 'text', nodeId: 'text:odd', text: 'a' }, ...inlines]) === null
          && sourcePartsOfInlines([{ ...inlines[0], nodeId: 'text:block:x:p1:1:run-2' }, ...inlines.slice(1)])?.[0]?.id === 'block:x:p1')
        {
          // 从投影走一遍：前面还有一段时，叶子偏移和原块区间都要对。
          const streams = streamsFromProjectedGroup({ groupId: 'g', groupType: 'reading', questions: [], blocks: [
            { kind: 'paragraph', nodeId: 'block:x:p0', role: 'body', text: 'Intro.', inlines: [{ kind: 'text', nodeId: 'text:block:x:p0:1', text: 'Intro.' }] },
            { kind: 'paragraph', nodeId: 'block:x:p1', role: 'body', text: joinedText, inlines },
            { kind: 'paragraph', nodeId: 'block:x:p9', role: 'body', text: 'Other text.', inlines: [{ kind: 'text', nodeId: 'text:block:x:p9:1', text: 'Other' }] },
          ] })
          const leaves = streams[0]?.leaves ?? []
          const joinedLeaf = leaves[1]
          const due = joinedText.indexOf('Due to')
          const spans = selectionSpans([{ stream: streams[0], segment: { start: joinedLeaf.start + due, end: joinedLeaf.start + due + 6 } }])
          check('the projection puts source parts on a joined body paragraph only, and a span asks for the whole paragraph with its source block behind it',
            !leaves[0].sourceParts && !leaves[2]?.sourceParts && joinedLeaf.start === 7
            && JSON.stringify(spans.map(({ locator, from, to, whole }) => ({ locator, from, to, whole })))
              === JSON.stringify([{ locator: 'block:x:p1', from: due, to: due + 6, whole: true }])
            && JSON.stringify(spans[0].parts.map(({ locator, from, to, whole }) => ({ locator, from, to, whole })))
              === JSON.stringify([{ locator: 'block:x:p2', from: laterText.indexOf('Due to'), to: laterText.indexOf('Due to') + 6, whole: true }]),
            JSON.stringify({ leaves, spans: spans.map(({ locator, from, to }) => ({ locator, from, to })) }))
        }
        activeSource = { ...phraseSource, paperId: 'paper-side-joined', streams: [{ streamId: 'joined', text: joinedText, role: 'passage-body',
          groupId: 'g', flow: true, length: joinedText.length, leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: joinedText.length,
            sourceParts: [{ id: 'p1', start: 0, end: phraseText.length }, { id: 'p2', start: second, end: joinedText.length }] }] }] }
        const onJoined = async selectedText => {
          const start = joinedText.indexOf(selectedText)
          return (await lookup({ schemaVersion: 'paper-dictionary-request-v1', paperId: 'paper-side-joined', sourceRevision: phraseSource.sourceRevision,
            segments: [{ streamId: 'joined', start, end: start + selectedText.length, selectedText }] }, sideContext)).parsed
        }
        const gave = await onJoined('gave')
        const due = await onJoined('Due to')
        const dueSpans = lastAt()?.args.spans
        activeSource = phraseSource
        check('side rows: a word in the first half of a joined paragraph gives its in-text sense',
          gave.otter?.entryId === 'w:give' && gave.otterSenseId === 'w:give#s1' && gave.lookupSource === 'side-rows', JSON.stringify(gave))
        check('side rows: a phrase in a later half is asked for in the whole paragraph, and found in its own source block while the paper is not rebuilt',
          due.otter?.entryId === 'w:due-to' && due.lookupSource === 'side-rows'
          && JSON.stringify(dueSpans) === JSON.stringify([{ groupId: 'g', locator: 'p1', blockHash: hashPhraseBlock(joinedText),
            from: joinedText.indexOf('Due to'), to: joinedText.indexOf('Due to') + 6, page: { text: joinedText, blanks: [] },
            parts: [{ groupId: 'g', locator: 'p2', blockHash: hashPhraseBlock(laterText),
              from: laterText.indexOf('Due to'), to: laterText.indexOf('Due to') + 6, page: { text: laterText, blanks: [] } }] }]), JSON.stringify({ due, dueSpans }))
      }
      {
        // 点 give's（名词所有格）：前端给的选区带 's，底座的行只盖 give，要对得上；没有行时按去尾后的词查词条。
        const ownText = "The give's price. It's give. The run’s end. Both gives’ cost is ‘given’ here."
        const plural = ownText.indexOf('Both')
        sideIndex.replacePaper(paperMeta('paper-side-possessive'), [{ blockKey: 'k-o', ordinal: 0, groupId: 'g', groupType: 'reading',
          blockKind: 'paragraph', locator: 'p1', text: ownText, blockHash: hashPhraseBlock(ownText) }],
        [{ blockKey: 'k-o', sentence: 1, sentenceStart: 0, start: 4, end: 8, surface: 'give', entryId: 'w:give' },
        { blockKey: 'k-o', sentence: 4, sentenceStart: plural, start: 5, end: 10, surface: 'gives', entryId: 'w:give' },
        { blockKey: 'k-o', sentence: 4, sentenceStart: plural, start: 21, end: 26, surface: 'given', entryId: 'w:give' }])
        sideIndex.writeSenseAnnotations([[1, 4, 8], [4, 5, 10], [4, 21, 26]].map(([sentence, start, end]) => ({ paperId: 'paper-side-possessive',
          blockKey: 'k-o', sentence, start, end, entryId: 'w:give', senseId: 'w:give#s1', blockHash: hashPhraseBlock(ownText) })), { source: 'editor' })
        activeSource = { ...phraseSource, paperId: 'paper-side-possessive', streams: [{ streamId: 'own', text: ownText, role: 'passage-body',
          groupId: 'g', flow: true, length: ownText.length, leaves: [{ kind: 'paragraph', id: 'p1', start: 0, end: ownText.length }] }] }
        const onOwn = async selectedText => {
          const start = ownText.indexOf(selectedText)
          return (await lookup({ schemaVersion: 'paper-dictionary-request-v1', paperId: 'paper-side-possessive', sourceRevision: phraseSource.sourceRevision,
            segments: [{ streamId: 'own', start, end: start + selectedText.length, selectedText }] }, sideContext)).parsed
        }
        const own = await onOwn("give's")
        const noRow = await onOwn('run’s')
        const contraction = await onOwn("It's")
        const beside = []
        for (const text of ['gives', 'gives’', 'given']) beside.push([text, await onOwn(text)])
        activeSource = phraseSource
        check('side rows: a possessive selection finds the row of its noun, with the in-text sense',
          own.otter?.entryId === 'w:give' && own.otterSenseId === 'w:give#s1' && own.lookupSource === 'side-rows', JSON.stringify(own))
        check('side rows: a word beside an apostrophe (gives’, ‘given’) takes the row and its in-text sense, with or without the mark',
          beside.every(([, item]) => item.otter?.entryId === 'w:give' && item.otterSenseId === 'w:give#s1' && item.lookupSource === 'side-rows'),
          JSON.stringify(beside.map(([text, item]) => [text, item.otter?.entryId, item.otterSenseId, item.lookupSource, item.reason])))
        check('a possessive without a row falls back to the noun by its word form; a contraction does not',
          noRow.otter?.entryId === 'w:run' && noRow.lookupSource === 'surface' && !contraction.otter, JSON.stringify({ noRow, contraction }))
      }
      {
        // 完形、七选五、语法选择的选项（cloze-option，BUB-594）：判过的和没判过的，词卡要看不出区别。
        const questions = [{ questionId: 'q1', stem: 'Stem', options: [{ label: 'A', text: 'gave it up' }, { label: 'B', text: 'made up her mind' }] }]
        const optionBank = { options: [{ label: 'A', text: 'gave it up' }] }
        const optionStreams = group => streamsFromProjectedGroup({ groupId: 'g', paragraphs: [], questions, ...group })
          .filter(item => item.role === 'option' || item.role === 'option-bank')
        const families = { cloze: { groupType: 'cloze' }, 'seven-choices': { groupType: 'sevenChoices', questions: [], optionBank },
          'grammar choice': { groupType: 'grammarChoice' } }
        check('options of cloze, seven-choices and grammar choice are cloze-option; reading and listening options and any passage text are not',
          Object.values(families).every(group => optionStreams(group).length && optionStreams(group).every(isClozeOption))
          && ['reading', 'listening'].every(groupType => optionStreams({ groupType }).length === 2 && !optionStreams({ groupType }).some(isClozeOption))
          && streamsFromProjectedGroup({ groupId: 'g', groupType: 'cloze', questions,
            paragraphs: [{ paragraphId: 'p', nodes: [{ type: 'text', text: 'Passage.' }] }] })
            .filter(item => item.role !== 'option').every(item => !isClozeOption(item)))
        const optionRows = (blockKey) => [
          { blockKey, sentence: 1, sentenceStart: 0, start: 0, end: 4, surface: 'gave', entryId: 'w:give' },
          { blockKey, sentence: 1, sentenceStart: 0, start: 0, end: 10, surface: 'gave it up', entryId: 'w:give-up', parts: [[0, 4], [8, 10]] }]
        // 单独一个 runtime：不占外面那个每分钟 60 次的查词额度。
        const optionRuntime = createPaperDictionaryRuntime({ rootDir: temp, loadSource: () => activeSource,
          env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath, QUESTION_BANK_PUBLIC_ORIGIN: 'http://127.0.0.1:5173' } })
        const clean = item => { const { requestId: _request, ...rest } = item; return JSON.stringify(rest) }
        for (const [name, group] of Object.entries(families)) {
          const [stream] = optionStreams(group)
          const [span] = selectionSpans([{ stream, segment: { start: 0, end: stream.text.length } }])
          const ask = async (paperId, selectedText, text = stream) => {
            activeSource = { ...phraseSource, paperId, streams: [text] }
            const result = (await lookup({ schemaVersion: 'paper-dictionary-request-v1', paperId, sourceRevision: phraseSource.sourceRevision,
              segments: [{ streamId: text.streamId, start: text.text.indexOf(selectedText), end: text.text.indexOf(selectedText) + selectedText.length, selectedText }] }, { ...sideContext, paperDictionary: optionRuntime })).parsed
            activeSource = phraseSource
            return result
          }
          const slug = name.replace(' ', '-')
          for (const kind of ['judged', 'open', 'phrase-only']) {
            const paperId = `paper-option-${slug}-${kind}`
            sideIndex.replacePaper(paperMeta(paperId), [{ blockKey: 'k-x', ordinal: 0, groupId: 'g', groupType: slug, blockKind: 'option',
              locator: span.locator, text: stream.text, blockHash: span.blockHash }], optionRows('k-x'))
            if (kind !== 'open') sideIndex.writeSenseAnnotations((kind === 'judged' ? [[4, 'w:give'], [10, 'w:give-up']] : [[10, 'w:give-up']]).map(([end, entryId]) => ({ paperId, blockKey: 'k-x',
              sentence: 1, start: 0, end, entryId, senseId: `${entryId}#s1`, blockHash: span.blockHash })), { source: 'editor' })
          }
          const judgedWord = await ask(`paper-option-${slug}-judged`, 'gave')
          const openWord = await ask(`paper-option-${slug}-open`, 'gave')
          const judgedPhrase = await ask(`paper-option-${slug}-judged`, 'gave it up')
          check(`${name} option: a judged sense only leads (leadSenseId) and is never the in-text sense, for a word and for a phrase`,
            judgedWord.lookupSource === 'side-rows' && judgedWord.otterSenseId === null && judgedWord.leadSenseId === 'w:give#s1'
            && judgedPhrase.otter?.entryId === 'w:give-up' && judgedPhrase.otterSenseId === null && judgedPhrase.leadSenseId === 'w:give-up#s1'
            && judgedWord.optionClass === 'cloze-option' && judgedWord.phrases?.[0]?.inText === false, JSON.stringify(judgedWord))
          check(`${name} option: apart from leadSenseId, a judged and an unjudged option answer the same`,
            openWord.leadSenseId === null && clean({ ...judgedWord, leadSenseId: null }) === clean(openWord), JSON.stringify({ judgedWord, openWord }))
          // 短语判过、单词没判：正文里会先给短语（BUB-765），选项里不给，回包和全没判过的一样。
          const phraseOnly = await ask(`paper-option-${slug}-phrase-only`, 'gave')
          check(`${name} option: a judged phrase does not lead and nothing is said about blanks`,
            clean(phraseOnly) === clean(openWord) && !/"(?:lead|leak|blankLeaks)":/u.test(clean(judgedWord) + clean(phraseOnly)), JSON.stringify({ phraseOnly, openWord }))
          const git = await ask(phraseSource.paperId, 'gave', { ...phraseSource.streams[0], optionClass: 'cloze-option' })
          check(`${name} option: no in-text sense whichever index answers`, git.otterSenseId === null && git.optionClass === 'cloze-option')
        }
        {
          // 小卡主行（BUB-765）：短语判过就先给短语，单词自己判过的也一样；会写出旁边空的答案的义给编号；选项里两样都没有。
          sideIndex.replacePaper(paperMeta('paper-side-lead'), sideBlocks(), sideRows)
          sideIndex.writeSenseAnnotations([{ paperId: 'paper-side-lead', blockKey: 'k-p1', sentence: 1, start: 4, end: 14, entryId: 'w:give-up', senseId: 'w:give-up#s1',
            blockHash: hashPhraseBlock(phraseText) }], { source: 'editor' })
          const gapText = 'It was taken 62 account by 62 people.'
          const gap = { streamId: 'gap', text: gapText, role: 'passage-body', groupId: 'g', flow: true, length: gapText.length,
            leaves: [{ kind: 'paragraph', id: 'p9', start: 0, end: gapText.length, blanks: [{ start: 13, end: 15, no: '62' }] }] }
          const ask = async (paperId, stream, selectedText) => {
            activeSource = { ...phraseSource, paperId, streams: [stream] }
            const start = stream.text.indexOf(selectedText)
            const result = (await lookup({ schemaVersion: 'paper-dictionary-request-v1', paperId, sourceRevision: phraseSource.sourceRevision,
              segments: [{ streamId: stream.streamId, start, end: start + selectedText.length, selectedText }] }, { ...sideContext, paperDictionary: optionRuntime })).parsed
            activeSource = phraseSource
            return result
          }
          const [passage] = phraseSource.streams
          const lead = await ask('paper-side-lead', passage, 'gave')
          const between = await ask('paper-side-lead', passage, 'it')
          const judged = await ask(phraseSource.paperId, passage, 'gave')
          const open = await ask('paper-side-lead', passage, 'made')
          check('quick card: a judged phrase leads for its own words only, also over a judged word, whose own sense stays in the reply',
            lead.otterSenseId === null && lead.phrases?.[0]?.lead === true && !between.phrases && judged.otterSenseId === 'w:give#s1'
            && judged.phrases[0].lead === true && !('blankLeaks' in judged) && open.phrases?.length === 1 && !('lead' in open.phrases[0]), JSON.stringify({ lead, between, judged, open }))
          const leak = await ask('paper-side-lead', gap, 'account')
          const written = await ask('paper-side-lead', { ...gap, leaves: [{ ...gap.leaves[0], blanks: undefined }] }, 'account')
          const inOption = await ask('paper-side-lead', { ...gap, optionClass: 'cloze-option' }, 'account')
          check('quick card: a sense that spells out the blank beside the word is named; a printed number is no blank; options carry nothing new',
            JSON.stringify(leak.blankLeaks) === '[{"senseId":"w:account#s1","nos":["62"]}]' && !('blankLeaks' in written) && !('blankLeaks' in inOption), JSON.stringify({ leak, written, inOption }))
        }
        optionRuntime.close()
        const inPassage = await onPaper(phraseSource.paperId, 'gave')
        check('the same word in a passage still carries its in-text sense and a phrase link marked in text',
          inPassage.otterSenseId === 'w:give#s1' && !('optionClass' in inPassage) && !('leadSenseId' in inPassage) && inPassage.phrases?.[0]?.inText === true)
      }
      const staffOnly = await onPaper('paper-side-staff', 'made up her mind')
      check('side rows: a staff-only paper gives a student no rows (literal fallback, says hidden)',
        lastAt()?.args.staff === false && staffOnly.otter?.entryId === 'w:make-up-ones-mind' && staffOnly.otterSenseId === null
          && staffOnly.lookupSource === 'literal' && staffOnly.lookupSideState === 'hidden', JSON.stringify(staffOnly))
      const amb = await onPaper('paper-side-amb', 'gave')
      check('side rows: one place carrying two entries is not guessed (word form, no sense)',
        amb.otter?.entryId === 'w:give' && amb.otterSenseId === null && amb.lookupSource === 'surface', JSON.stringify(amb))
      {
        // 专名标记（BUB-564）按位置给，不管词条对没对上；判过本文义的、完形类选项、学生看不到的卷不给。
        const name = (paperId, blockKey, text) => ({ paperId, blockKey, sentence: 1, start: text.indexOf('gave'), end: text.indexOf('gave') + 4, surface: 'gave',
          blockHash: hashPhraseBlock(text), kind: 'person', whole: 'gave it' })
        const written = sideIndex.writeNameMarks([name('paper-side-amb', 'k-p1', phraseText), name('paper-side-staff', 'k-p1', phraseText)],
          { action: 'mark', actor: 'owner:t', ruleVersion: 'names-t' })
        // 先标专名、后来又判了本文义。
        sideIndex.db.prepare(`INSERT INTO name_mark SELECT ?, group_id, locator, sentence, start_cp, end_cp, surface, block_hash, kind, whole_text, full_text, full_from,
          actor, reason, rule_version, marked_at, replaced_json FROM name_mark WHERE paper_id = 'paper-side-amb'`).run(phraseSource.paperId)
        const named = await onPaper('paper-side-amb', 'gave')
        const others = [await onPaper(phraseSource.paperId, 'gave'), await onPaper('paper-side-staff', 'gave'), await onPaper('paper-side-amb', 'made')]
        activeSource = { ...phraseSource, paperId: 'paper-side-amb', streams: phraseSource.streams.map(stream => ({ ...stream, optionClass: 'cloze-option' })) }
        const at = phraseText.indexOf('gave')
        others.push((await lookup({ schemaVersion: 'paper-dictionary-request-v1', paperId: 'paper-side-amb', sourceRevision: phraseSource.sourceRevision,
          segments: [{ streamId: 'passage', start: at, end: at + 4, selectedText: 'gave' }] }, sideContext)).parsed)
        activeSource = phraseSource
        check('side rows: a place marked as a name says so even when its entry is not settled; a judged place, a cloze option, a hidden paper and other words do not',
          written.accepted === 2 && JSON.stringify(named.nameMark) === JSON.stringify({ kind: 'person', text: 'gave it' })
          && others.every(item => item.otter && !('nameMark' in item)), JSON.stringify({ written, named: named.nameMark, others: others.map(item => item.nameMark ?? null) }))
      }
      halted = true
      const atBefore = sideCalls.filter(item => item.op === 'otterAt').length
      const stopped = await onPaper(phraseSource.paperId, 'gave')
      check('side rows: a halted worker is not woken, the git shards answer',
        sideCalls.filter(item => item.op === 'otterAt').length === atBefore && stopped.lookupSource === 'git-rows', JSON.stringify(stopped))
      halted = false
      mode = 'slow'
      const slow = await onPaper(phraseSource.paperId, 'gave')
      check('side rows: a worker that does not answer in 300 ms falls back and logs what it was busy with',
        slow.otter?.entryId === 'w:give' && slow.otterSenseId === null && slow.lookupSideState === 'timeout'
        && warned.some(line => line.includes('lookup side-rows timeout') && line.includes('"inFlight":["bands"]')), JSON.stringify(slow))
      // 没查完和查过没有要分得开（BUB-765）：前端看 placePending 再查一次，那次多等一会儿、另记一行。
      const firstWait = lastAt().timeoutMs
      const again = await onPaper(phraseSource.paperId, 'gave', 'passage', { 'x-eqb-retry': 'place' })
      check('side rows: an unanswered place is marked, and the asked-again one waits longer and logs how it went',
        slow.placePending === true && again.placePending === true && firstWait === 300 && lastAt().timeoutMs === 1500
        && warned.some(line => line.includes('place retry {"from":"paper","ok":false')), JSON.stringify({ firstWait, waited: lastAt().timeoutMs, warned: warned.slice(-3) }))
      mode = 'answer'
      const settled = await onPaper(phraseSource.paperId, 'gave', 'passage', { 'x-eqb-retry': 'place' })
      const noRow = await onPaper('paper-side-missing', 'gave')
      check('side rows: an answered place carries no mark, with or without rows',
        settled.otterSenseId === 'w:give#s1' && !('placePending' in settled) && noRow.otterSenseId === null && !('placePending' in noRow)
        && warned.some(line => line.includes('place retry {"from":"paper","ok":true')), JSON.stringify({ settled: settled.otterSenseId, noRow: noRow.lookupSideState }))
      const gitRuntime = createPaperDictionaryRuntime({ rootDir: temp, loadSource: () => activeSource,
        env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath, QUESTION_BANK_PUBLIC_ORIGIN: 'http://127.0.0.1:5173', QUESTION_BANK_OTTER_LOOKUP: 'git' } })
      const callsBefore = sideCalls.filter(item => item.op === 'otterAt').length
      const rolled = (await lookup({ schemaVersion: 'paper-dictionary-request-v1', paperId: phraseSource.paperId, sourceRevision: phraseSource.sourceRevision,
        segments: [{ streamId: 'passage', start: 4, end: 8, selectedText: 'gave' }] }, { ...sideContext, paperDictionary: gitRuntime })).parsed
      check('QUESTION_BANK_OTTER_LOOKUP=git keeps the git shard read for one release cycle',
        sideCalls.filter(item => item.op === 'otterAt').length === callsBefore && rolled.otterSenseId === 'w:give#s1' && rolled.lookupSource === 'git-rows', JSON.stringify(rolled))
      gitRuntime.close()
    } finally {
      console.warn = warn
      console.info = info
      shareInsightsClient(null)
      activeSource = phraseSource
      sideIndex.close()
    }
  }
  {
    // 同形词（shared-forms.json 的 forms：confused、bored、found……）两个词条都是候选时的卷面点词，用真词条、真匹配器全表过一遍：
    // 已判的位置重建后仍收成一行、带本文义（判给哪个词条就是哪个）；没判的给词头和词形完全相同的词条，不标本文义。
    const { forms } = readSharedForms(rootDir)
    const matchReal = createIndexMatcher(readMatchEntries(rootDir))
    const realRuntime = createPaperDictionaryRuntime({ rootDir, loadSource: () => activeSource,
      env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath, QUESTION_BANK_PUBLIC_ORIGIN: 'http://127.0.0.1:5173' } })
    const entrySense = entryId => JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/entries', `${entryId.replace(':', '-')}.json`), 'utf8')).senses[0].senseId
    const cases = [...forms].flatMap(([form, [own, ...others]]) => [
      { form, text: `Look, ${form} again.`, judged: null, want: own },
      ...[own, ...others].map(entryId => ({ form, text: `Look, ${form} again.`, judged: entryId, sense: entrySense(entryId), want: entryId })),
    ]).map((item, at) => ({ ...item, at, start: item.text.indexOf(item.form) }))
    const index = openOtterIndex({ filePath: path.join(temp, 'otter-shared-forms.sqlite') })
    index.setMeta('index_enabled', '1')
    const paperId = 'paper-shared-forms'
    const meta = { paperId, versionName: 'v1', publicationDigest: 'd', visibility: 'public', tier: 'gaokao', year: 2025, title: paperId, shortTitle: paperId, matcherVersion: 'm' }
    const blocks = cases.map(({ at, text }) => ({ blockKey: `k-${at}`, ordinal: at, groupId: 'g', groupType: 'reading', blockKind: 'paragraph',
      locator: `p${at}`, text, blockHash: hashPhraseBlock(text) }))
    const rowsNow = cases.flatMap(({ at, text }) => matchReal(paperId, { raw: text, groupId: 'g', kind: 'paragraph', id: `p${at}`, hash: hashPhraseBlock(text) })
      .filter(row => !matchReal.phraseIds.has(row.entryId)).map(row => ({ ...row, blockKey: `k-${at}` })))
    const twoCandidates = cases.filter(({ at, form }) => rowsNow.filter(row => row.blockKey === `k-${at}` && row.surface === form && row.ambiguous).length < 2)
    check('every form in shared-forms.json is matched to both of its entries', !twoCandidates.length, JSON.stringify(twoCandidates.slice(0, 5)))
    // 先按只有一个词条认领时的样子建好、判好，再用现在的匹配结果重建。
    index.replacePaper(meta, blocks, cases.map(({ at, form, start, want }) => ({ blockKey: `k-${at}`, sentence: 1, sentenceStart: 0, start, end: start + form.length, surface: form, entryId: want })))
    index.writeSenseAnnotations(cases.filter(item => item.judged).map(({ at, form, text, start, judged, sense }) => ({ paperId, blockKey: `k-${at}`, sentence: 1, start,
      end: start + form.length, entryId: judged, senseId: sense, blockHash: hashPhraseBlock(text) })), { source: 'editor' })
    index.replacePaper(meta, blocks, rowsNow)
    const reads = createOtterReads({ rootDir })
    shareInsightsClient(() => ({ inFlight: () => [], halted: () => false, call: async (side, op, args) => structuredClone(reads.at(side, args)) }))
    const wrong = []
    try {
      activeSource = { ...phraseSource, paperId, streams: cases.map(({ at, text }) => ({ streamId: `s${at}`, text, role: 'passage-body', groupId: 'g', flow: true,
        length: text.length, leaves: [{ kind: 'paragraph', id: `p${at}`, start: 0, end: text.length }] })) }
      for (const { at, form, start, sense = null, want } of cases) {
        const body = (await lookup({ schemaVersion: 'paper-dictionary-request-v1', paperId, sourceRevision: phraseSource.sourceRevision,
          segments: [{ streamId: `s${at}`, start, end: start + form.length, selectedText: form }] },
        { ...phraseContext, paperDictionary: realRuntime, otterIndex: index, resolveDataUserId: () => `shared-${at}` })).parsed
        if (body?.otter?.entryId !== want || body.otterSenseId !== sense || body.lookupSource !== (sense ? 'side-rows' : 'surface')) {
          wrong.push({ form, want, sense, got: body?.otter?.entryId, gotSense: body?.otterSenseId, from: body?.lookupSource ?? body?.error })
        }
      }
    } finally {
      shareInsightsClient(null)
      activeSource = phraseSource
      realRuntime.close()
      index.close()
    }
    check('a judged shared form keeps its in-text sense after a rebuild; an unjudged one opens the entry spelled like it',
      !wrong.length, `${wrong.length}/${cases.length} ${JSON.stringify(wrong.slice(0, 8))}`)
  }
  const get = (pathname, params) => {
    const response = createResponse()
    const url = new URL(`http://localhost/api/paper-dictionary/${pathname}?${new URLSearchParams(params)}`)
    routeBy('GET', url.pathname).handle({ response, url, context: phraseContext })
    return response
  }
  // The entry route awaits its frequency badge (read switch: it may come from the insights worker).
  const getEntry = async params => {
    const response = createResponse()
    const url = new URL(`http://localhost/api/paper-dictionary/entry?${new URLSearchParams(params)}`)
    await routeBy('GET', url.pathname).handle({ response, url, context: phraseContext })
    return response
  }
  check('search accepts inflected phrases with possessive variants',
    ["Make up one’s mind", 'MADE UP YOUR MIND', 'made up her mind', 'Making Up Their Mind', 'makes up Amy’s mind']
      .every(w => get('search', { w }).parsed?.entryId === 'w:make-up-ones-mind'))
  check('search resolves exact and inflected phrase forms', [
    ['gave up', 'w:give-up'], ['MAKE SURE', 'w:make-sure'], ['made sure', 'w:make-sure'],
  ].every(([w, id]) => get('search', { w }).parsed?.entryId === id))
  const saw = get('search', { w: 'saw' }).parsed
  check('search returns alternate IDs and labels in its own response', saw?.entryId === 'w:saw'
    && saw.alternatives.length === 1 && saw.alternatives[0].entryId === 'w:see'
    && saw.alternatives[0].headword === 'see')
  check('tagged nonstandard forms do not enter either search index',
    get('search', { w: 'maked' }).statusCode === 404 && get('search', { w: 'maked sure' }).statusCode === 404)
  check('search uses the configured lexical database for forms missing from bundled entries',
    get('search', { w: 'Running' }).parsed?.entryId === 'w:run'
    && get('search', { w: 'children' }).parsed?.entryId === 'w:child')
  check('word fallback keeps straight and curly apostrophe forms distinct like main',
    (await getEntry({ w: "can't" })).parsed?.entryId === 'w:cant'
    && (await getEntry({ w: 'can’t' })).statusCode === 404)
  check('an absent phrase returns 404', get('search', { w: 'unknown phrase' }).statusCode === 404)
  check('entry by ID resolves related phrase links', (await getEntry({ id: 'w:give' })).parsed?.relatedPhraseLinks?.[0]?.headword === 'give up')
  check('a phrase entry links back to its word entry', (await getEntry({ id: 'w:give-up' })).parsed?.relatedPhraseLinks?.[0]?.entryId === 'w:give')
  check('a word page lists the phrases built on it without a hand-made link', (await getEntry({ id: 'w:make' })).parsed?.relatedPhraseLinks
    ?.map(link => link.entryId).join() === 'w:make-sure,w:make-up-ones-mind')
  const highlighted = async id => (await getEntry({ id })).parsed?.senses[0].examples[0].highlightRanges
    ?.map(([start, end]) => phraseText.slice(start, end)).join('|')
  check('phrase examples use the indexed fixed parts or contiguous range',
    await highlighted('w:give-up') === 'gave|up' && await highlighted('w:make-up-ones-mind') === 'made up her mind')
  check('word examples retain the original highlighting path', await highlighted('w:give') === undefined)
  const second = await select('Due to', laterText.indexOf('Due to'), 'later')
  const third = await select('Due to', laterText.lastIndexOf('Due to'), 'later')
  const selectEdited = (text) => {
    activeSource = { ...phraseSource, streams: phraseSource.streams.map(stream => stream.streamId === 'later'
      ? { ...stream, text, leaves: [{ ...stream.leaves[0], end: text.length }] } : stream) }
    return select('Due to', text.indexOf('Due to'), 'later')
  }
  const thirdAfterEdit = await selectEdited(laterText.replace('Due to fog, we waited.', 'They left early.'))
  const changedSecond = await selectEdited(laterText.replace('fog, we waited', 'hail, they left'))
  check('legacy phrase offsets apply only to the indexed second sentence',
    second.otterSenseId === 'w:due-to#s1'
    && !third.otterSenseId && !third.phrases
    && !thirdAfterEdit.otterSenseId && !thirdAfterEdit.phrases)
  check('a changed example sentence falls back even with the same phrase and offset',
    !changedSecond.otterSenseId && !changedSecond.phrases)
  const firstTakeOff = takeOffText.indexOf('took off')
  const secondTakeOff = takeOffText.lastIndexOf('took off')
  const anchored = await select('took off', secondTakeOff, 'anchored')
  const other = await select('took off', firstTakeOff, 'anchored')
  check('an absolute sentence origin assigns a phrase only to the indexed copy of a repeated sentence',
    anchored.otterSenseId === 'w:take-off#s1' && !other.otterSenseId && !other.phrases)
  const legacyMatches = await Promise.all([firstTakeOff, secondTakeOff]
    .map(start => select('took off', start, 'ambiguous')))
  check('a legacy phrase in a repeated sentence returns no contextual sense or phrase',
    legacyMatches.every(result => !result.otterSenseId && !result.phrases))
  const officeMatches = await Promise.all(['took office', 'took off', 'took']
    .map(surface => select(surface, officeText.indexOf(surface), 'office')))
  check('took office cannot expose the took off contextual sense or phrase',
    officeMatches.every(result => !result.otterSenseId && !result.phrases))
  // 线上实况：獭獭词典在、旧词典文件缺失。没收录的词要答「暂未加入」，不能 503。
  const otterOnlyRuntime = createPaperDictionaryRuntime({
    rootDir: temp, loadSource: () => phraseSource,
    env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: path.join(temp, 'missing-legacy.sqlite'), QUESTION_BANK_PUBLIC_ORIGIN: 'http://127.0.0.1:5173' },
  })
  const otterOnly = async (selectedText) => {
    const start = phraseText.indexOf(selectedText)
    return lookup({
      schemaVersion: 'paper-dictionary-request-v1', paperId: phraseSource.paperId, sourceRevision: phraseSource.sourceRevision,
      segments: [{ streamId: 'passage', start, end: start + selectedText.length, selectedText }],
    }, { ...context, paperDictionary: otterOnlyRuntime })
  }
  const unknownWord = await otterOnly('She')
  const knownWord = await otterOnly('gave')
  check('without the legacy file an unlisted word answers not-found instead of 503',
    !dict.find('she') && otterOnlyRuntime.status().available === true
    && unknownWord.statusCode === 200 && unknownWord.parsed.status === 'not-found'
    && !unknownWord.parsed.otter && unknownWord.parsed.entries.length === 0)
  check('without the legacy file a listed word still answers from the otter dictionary',
    knownWord.statusCode === 200 && knownWord.parsed.otter?.entryId === 'w:give')
  otterOnlyRuntime.close()
  phraseRuntime.close()
}

{
  const indexedSentence = "They can't wait."
  const start = indexedSentence.indexOf("can't")
  const indexed = indexPhraseOccurrence(indexedSentence, { start: 0, text: indexedSentence }, [start, start + 5])
  const prefix = 'The 🦦 stayed. '
  const normalized = `${prefix}They   can’t wait.`
  const anchored = { ...indexed, sentence: 2, sentenceStart: [...prefix].length }
  const cant = { headword: "can't", variants: [], forms: [] }
  check('an absolute origin preserves apostrophe and whitespace normalization in source offsets',
    locatePhraseOccurrence(normalizePhraseText(normalized), anchored, indexed.sentenceText, cant)?.from === normalized.indexOf('can’t') - 1)
  check('a stale absolute origin does not fall back to another copy of the saved sentence',
    locatePhraseOccurrence(normalizePhraseText(`${prefix}They won’t wait. They can’t wait.`), anchored, indexed.sentenceText, cant) === null)
  check('an indexed phrase cannot use offsets beyond its saved sentence',
    locatePhraseOccurrence(normalizePhraseText(normalized), { ...anchored, end: 99 }, indexed.sentenceText, cant) === null)
  const giveUp = { headword: 'give up', variants: ['gave up'], forms: [] }
  const locateParts = (sentenceText, surface) => locatePhraseOccurrence(normalizePhraseText(sentenceText),
    { sentence: 1, start: 4, end: 4 + surface.length, surface, parts: [[4, 8], [12, 14]] }, sentenceText, giveUp)
  const cutPart = 'She made it upper for them.'
  check('each separable part must stop at a word boundary even inside a valid outer span',
    locatePhraseOccurrence(normalizePhraseText(cutPart), {
      sentence: 1, start: 4, end: 21, surface: 'made it upper for', parts: [[4, 8], [12, 14], [18, 21]],
    }, cutPart, { headword: 'make up for', variants: ['made up for'], forms: [] }) === null)
  check('fixed parts must spell a registered word form',
    locateParts('She gave it in.', 'gave it in') === null
    && locateParts('She gave it up.', 'gave it up')?.parts.length === 2)
  const takeOff = { headword: 'take off', variants: ['took off'], forms: [] }
  const takeOffRow = { sentence: 1, start: 5, end: 13, surface: 'took off' }
  const bothAnchorModes = [takeOffRow, { ...takeOffRow, sentenceStart: 0 }]
  check('a stored sentence cannot apply its sense to the prefix of a longer sentence',
    bothAnchorModes.every(row => !locatePhraseOccurrence(normalizePhraseText('They took off their coats.'), row, 'They took off', takeOff)))
  check('a complete stored sentence still matches with or without an absolute origin',
    bothAnchorModes.every(row => locatePhraseOccurrence(normalizePhraseText('They took off. We waited.'), row, 'They took off.', takeOff)?.from === 5))
  check('a stored suffix must start at a sentence boundary',
    !locatePhraseOccurrence(normalizePhraseText('We know they took off.'), takeOffRow, 'they took off.', takeOff))
  check('neither ellipsis spelling establishes a sentence boundary before more text',
    ['…', '...'].every(ellipsis => bothAnchorModes.every(row =>
      !locatePhraseOccurrence(normalizePhraseText(`They took off${ellipsis} their coats.`), row, `They took off${ellipsis}`, takeOff))
      && !locatePhraseOccurrence(normalizePhraseText(`He said${ellipsis} they took off.`), takeOffRow, 'they took off.', takeOff)))
  check('the block hash uses SHA-256 hex and the same apostrophe and whitespace normalization as lookup',
    hashPhraseBlock('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    && hashPhraseBlock('  They\tcan’t  wait.\n') === hashPhraseBlock("They can't wait."))
  const hashedBlock = 'They took off. We waited.'
  check('a block hash mismatch rejects the row even when its sentence and offsets still match',
    bothAnchorModes.every(row => {
      const hashed = { ...row, blockHash: hashPhraseBlock(hashedBlock) }
      return locatePhraseOccurrence(normalizePhraseText(hashedBlock), hashed, 'They took off.', takeOff)?.from === 5
        && locatePhraseOccurrence(normalizePhraseText('They took off. We left.'), hashed, 'They took off.', takeOff) === null
    }))
  const nationalA = JSON.parse(readFileSync(path.join(rootDir, 'test-fixtures/retired-paper-assets/paper-2023-jia/latest/paper-asset.json'), 'utf8'))
  const nationalAText = nationalA.content.groups['group-2023-jia-reading-d'].passage.paragraphs
    .find(paragraph => paragraph.paragraphId === 'para-2023-jia-reading-d-4').text
    .replaceAll('U. S.', 'U.S.')
  const entry = JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/entries/w-due-to.json'), 'utf8'))
  const examples = entry.senses.flatMap(sense => sense.examples)
  const dict = openOtterDictionary(rootDir)
  const overrides = JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-entry-overrides.json'), 'utf8'))
  check('local rebuild overrides agree with the shipped entries',
    overrides.entries.every(entry => JSON.stringify(withWordAudio(entry)) === JSON.stringify(dict.entryById(entry.entryId)))
    && Object.entries(overrides.excludedForms).every(([id, forms]) =>
      !dict.entryById(id).forms.some(({ form }) => forms.includes(form))))
  for (const [phrase, tail] of [['as soon as', 'you arrive'], ['as well as', 'she could'], ['as long as', 'it works']]) {
    const id = `w:${phrase.replaceAll(' ', '-')}`
    check(`fixed phrase ${phrase} excludes wildcard matches, including with a tail`, [phrase, `${phrase} ${tail}`]
      .every(query => {
        const result = dict.search(query)
        return result?.entryId === id && !result.alternatives.some(link => link.entryId === 'w:as-as')
      }))
  }
  // 词头以宾语空位收尾的短语，查不带空位的固定词也能到（卷面划选 do away with、by virtue of）。
  check('a phrase whose headword ends in an object slot is found by its fixed words',
    dict.search('do away with')?.entryId === 'w:do-away-with-sth' && dict.search('by virtue of')?.entryId === 'w:by-virtue-of-sth'
    && dict.search('look forward to')?.entryId === 'w:look-forward-to' && !dict.search('away with it'))
  // 没有自己词条、只写在单词释义括号里的短语，查它进那个单词（BUB-611）。
  check('a phrase that only a word gloss carries is found by that word',
    dict.search('another string to her bow')?.entryId === 'w:bow' && dict.search('another string to one’s bow')?.entryId === 'w:bow'
    && dict.search('on her own terms')?.entryId === 'w:on-ones-own-terms'
    && dict.search('on her own')?.entryId === 'w:on-ones-own' && !dict.search('own terms on'))
  check('laid resolves to lay without suggesting lie', dict.search('laid')?.entryId === 'w:lay'
    && !dict.search('laid').alternatives.some(link => link.entryId === 'w:lie'))
  for (const [label, searches] of Object.entries({
    'word inflections': [
      ['took', 'take'], ['lain', 'lie'], ['left', 'left'], ['saw', 'saw'],
      ['stopped', 'stop'], ['making', 'make'], ['studied', 'study'],
      ['children', 'child'], ['mice', 'mouse'], ['better', 'better'], ['bigger', 'big'], ['happier', 'happy'],
    ],
    'phrase inflections': [
      ['gone on', 'go-on'], ['brought up', 'bring-up'], ['there were', 'there-be'], ['coming and gone', 'come-and-go'],
    ],
    'ellipsis slots': [
      ['not only but also', 'not-only-but-also'], ['not only...but also', 'not-only-but-also'],
      ['not only smart but also kind', 'not-only-but-also'], ['so warm that we left', 'so-that'],
      ['too cold to swim', 'too-to'], ['either read or write', 'either-or'], ['as cold as ice', 'as-as'],
      ['not only a b c d e f but also', 'not-only-but-also'], ['not only a b c d e f g but also', null],
    ],
    'declared slots': [
      ['makes up Amy’s mind', 'make-up-ones-mind'], ['applying herself', 'apply-oneself'],
      ['Amy’s heart sinks', 'ones-heart-sinks'], ['did it up', 'do-up'],
      ['knock him down/over', 'knock-sb-sth-down-over'],
      ['ask him out', 'ask-out'], ['bring the book to life', 'bring-to-life'],
      ['is about to read', 'be-about-to-do'], ['look forward to reading', 'look-forward-to'],
    ],
    'separable objects': [['turn it off', 'turn-off'], ['picked her up', 'pick-up']],
    'spelling variants': [
      ['  ICE   CREAM  ', 'ice-cream'], ['ice-cream', 'ice-cream'],
      ['COLOR', 'colour'], ['realize', 'realise'], ['Let’s go', 'lets-go'],
    ],
    'partial and extra text': [
      ['make up', 'make-up'], ['up one’s mind', null], ['took off yesterday', null],
      ['look forward to quickly book', null],
    ],
  })) {
    for (const [query, expected] of searches) {
      check(`Otter search ${label}: ${query}`, dict.searchId(query) === (expected && `w:${expected}`),
        `got ${dict.searchId(query)}`)
    }
  }
  {
    // 题干例句不出（12-16 规划：w:base-on#s2 的「What is Norman's story based on?」是听力设问）。
    const baseOn = dict.entryById('w:base-on')
    const s2 = baseOn?.senses.find(sense => sense.senseId === 'w:base-on#s2')
    check('Otter git examples leave out question stems', Boolean(s2)
      && !s2.examples.some(example => /Norman.s story based on/.test(example.text))
      && baseOn.senses.flatMap(sense => sense.examples).every(example => !isStemExample(example))
      && isStemExample({ source: { locator: { question: 15, questionId: 'question:listening:15', sentence: 1 } } })
      && !isStemExample({ source: { locator: { option: 'A', question: 1, questionId: 'question:1', sentence: 1 } } }))
  }
  for (const [query, primary, alternate] of [
    ['based on', 'w:base-on'], ['BASED ON', 'w:base-on'], ['base on', 'w:base-on'],
    ['left', 'w:left', 'w:leave'], ['saw', 'w:saw', 'w:see'], ['found', 'w:found', 'w:find'],
    ['lay', 'w:lay', 'w:lie'], ['rose', 'w:rose', 'w:rise'],
  ]) {
    const result = dict.search(query)
    const alternativeIds = result?.alternatives.map(link => link.entryId) ?? []
    check(`Otter search ranks ${query} and keeps its alternate`, result?.entryId === primary
      && (alternate ? alternativeIds.includes(alternate) && dict.entryById(alternate) : alternativeIds.length === 0)
      && alternativeIds.length <= 3 && !alternativeIds.includes(primary))
  }
  const searchLexicon = openPaperDictionary(fixturePath).db
  try {
    for (const [query, expected] of [
      ['sawed off', null], ['founded out', null],
      ['saw her off', 'w:see-sb-off'], ['found out', 'w:find-out'],
      ['ask Quickly out', null], ['ask Mary out', 'w:ask-out'],
      ['ask Mary Wrenfall out', 'w:ask-out'], ['ask Mary Quickly out', null],
    ]) {
      check(`Otter search canonical forms and names: ${query}`, dict.searchId(query, searchLexicon) === expected)
    }
  } finally {
    searchLexicon.close()
  }
  for (const [query, expected] of [
    ['ask Mary out', 'w:ask-out'], ['ask Mary Wrenfall out', 'w:ask-out'],
    ['ask Quickly out', null], ['ask Licence out', 'w:ask-out'], ['ask Mary Quickly out', null],
  ]) {
    check(`Otter search without the offline lexicon: ${query}`, dict.searchId(query) === expected)
  }
  {
    // 没有词条的词退到超纲词条（BUB-595）：词形还原、写法、让着谁、接口都在这里。
    const extraDoc = JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/extra-entries.json'), 'utf8'))
    const extraIds = Object.keys(extraDoc.entries)
    const cards = extraIds.map(id => dict.entryById(id))
    const usedPos = new Set(['n.', 'v.', 'adj.', 'adv.', 'prep.', 'conj.', 'pron.', 'num.', 'interj.', 'aux.', '前缀', ''])
    check(`all ${extraIds.length} extra entries make a card: own headword, a gloss, the dictionary's part-of-speech names, no example or count`,
      extraIds.length > 5000 && cards.every((card, at) => card?.entryId === extraIds[at] && card.headword && card.senses.length
        && card.senses.every(sense => usedPos.has(sense.pos) && sense.glossZh && !/^\[[计医化]\]/u.test(sense.glossZh) && !sense.examples.length)
        && card.lists.length === 0 && card.counts.gaokao + card.counts.mock === 0),
      JSON.stringify(cards.find(card => !card?.senses.every(sense => usedPos.has(sense.pos)))))
    const shown = cards.map(card => card.pronunciations[0].ipa.uk).filter(Boolean)
    check('extra entry IPA is written like the dictionary (no ECDICT look-alike letters or marks)',
      shown.length > extraIds.length * 0.9 && shown.every(ipa => /^\/[^әєε:'.,;^@?\\]+\/$/u.test(ipa)) && extraIpa("ә'nælәsis") === '/əˈnæləsɪs/'
      && extraIpa("kәn'v\\\\:tә(r)") === '/kənˈvɜːtə/' && extraIpa("dai'lju:ʃәn, di'l-") === '/daɪˈljuːʃən/' && extraIpa('-fitʃә') === null, shown.length)
    for (const [surface, expected] of [
      ['abhorrent', 'x:abhorrent'], ['Abhorrent', 'x:abhorrent'], ['accordions', 'x:accordion'], ['abalone’s', 'x:abalone'], ['abalones’', 'x:abalone'],
      ['accolades', 'x:accolade'], ['checkup', 'w:check-up'], ['anymore', 'w:any-more'], ['Galápagos', 'x:galapagos'], ['Beijing', 'x:beijing'], ['lamé', null], ['Mars', 'x:mars'], ['acronym', 'x:acronym'],
      ['barbed', null], ['demeaning', null], ['deranged', null], ['gaping', null], ['hallowed', null],
      ['according', null], ['been', 'w:be'], ['don’t', null], ['it’s', null], ['abhorrent skills', null], ['zzxqy', null], ['', null],
    ]) check(`without an entry, "${surface}" falls back to ${expected}`, dict.findFallbackId(surface, null) === expected, dict.findFallbackId(surface, null))
    check('a leading part of speech or subject tag inside an ECDICT gloss is dropped', cards.every(card => card.senses.every(sense =>
      !/^(?:vt|vi|v|n|a|ad|adv|adj)\.\s*\S/u.test(sense.glossZh) && !/^\[(?:农|微|乐|汽车)\]/u.test(sense.glossZh))))
    check('the word forms two entries share are the known ones, each answers with one entry and names the other',
      dict.sharedFormKeys().join(' ') === 'ad ads analyses authorised axes bases bathed bathes bathing centered diagnoses halves leaves lives paralysed paralyses shelves sunburnt', dict.sharedFormKeys().join(' '))
    check('been and skies belong to be and sky only', dict.findId('been') === 'w:be' && dict.findId('skies') === 'w:sky')
    check('country and place names are flagged so the card does not call them 超纲', dict.entryById('x:beijing')?.properName === true
      && dict.entryById('x:beijing').headword === 'Beijing' && dict.entryById('x:abhorrent').properName === undefined)
    const accented = 'a café in the Galápagos'
    check('letters with accents belong to the word', classifyCompleteEnglishWord(accented, 2, 6)?.surface === 'café' && classifyCompleteEnglishWord(accented, 2, 5) === null
      && classifyCompleteEnglishWord(accented, 14, 23)?.surface === 'Galápagos' && classifyCompleteEnglishWord('读word书', 1, 5)?.surface === 'word')
    const searched = query => { const hit = dict.searchAll(query, null); return hit && [hit.entryId, ...hit.alternatives.map(item => item.entryId)].join(' ') }
    check('the search box finds extra entries, a phrase starting with the word goes to the alternatives, listed words are untouched',
      searched('abhorrent') === 'x:abhorrent' && searched('accordions') === 'x:accordion' && searched('agony') === 'x:agony w:agony-aunt'
      && searched('anymore') === 'w:any-more' && searched('according') === 'w:according-to' && searched('value') === JSON.parse(JSON.stringify(dict.search('value', null).entryId))
      && dict.search('abhorrent', null) === null, JSON.stringify(['abhorrent', 'agony', 'value'].map(searched)))
    check('a stored extra id whose word got its own entry answers with that entry; an unknown one with nothing',
      dict.entryById('x:value')?.entryId === 'w:value' && dict.entryById('x:value').redirectedFrom === 'x:value' && dict.entryById('x:zzxqy') === null)
    const loaded = await openOtterDictionaryAsync(rootDir)
    check('the asynchronous open carries the same extra entries',
      JSON.stringify(loaded.entryById('x:abhorrent')) === JSON.stringify(dict.entryById('x:abhorrent')) && loaded.findFallbackId('accordions') === 'x:accordion')

    const extraText = 'Abhorrent skills matter, and she gave accordions advice. My brother lives in Rome and it changed our lives. It’s been said.'
    const extraSource = { paperId: 'paper-extra', sourceRevision: 'rev-extra', streams: [
      { streamId: 'g/body', text: extraText, role: 'passage-body', groupId: 'g', flow: true, leaves: [{ kind: 'paragraph', id: 'p', start: 0, end: extraText.length }] },
      { streamId: 'g/option', text: 'abhorrent', role: 'option', groupId: 'g', optionClass: 'cloze-option', leaves: [{ kind: 'option', id: 'q1:A', start: 0, end: 9 }] }] }
    const extraRuntime = createPaperDictionaryRuntime({ rootDir, loadSource: () => extraSource,
      env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: path.join(temp, 'missing-legacy.sqlite'), QUESTION_BANK_PUBLIC_ORIGIN: 'http://127.0.0.1:5173' } })
    const extraContext = { ...context, paperDictionary: extraRuntime }
    const pick = async (selectedText, stream = extraSource.streams[0]) => (await lookup({ schemaVersion: 'paper-dictionary-request-v1',
      paperId: extraSource.paperId, sourceRevision: extraSource.sourceRevision, segments: [{ streamId: stream.streamId,
        start: stream.text.indexOf(selectedText), end: stream.text.indexOf(selectedText) + selectedText.length, selectedText }] }, extraContext)).parsed
    const [abhorrent, accordions, gave, option] = [await pick('Abhorrent'), await pick('accordions'), await pick('gave'), await pick('abhorrent', extraSource.streams[1])]
    check('a word on the paper without an entry answers with the extra entry and no in-text sense; a listed word is untouched',
      abhorrent.status === 'found' && abhorrent.lookupSource === 'extra' && abhorrent.otter.senses[0].glossZh.startsWith('令人憎恨的') && abhorrent.otterSenseId === null
      && accordions.otter?.entryId === 'x:accordion' && gave.otter?.entryId === 'w:give' && gave.lookupSource === 'surface', JSON.stringify(abhorrent))
    const sideOf = (form, before, after) => dict.sharedForm(form, { before, after })?.entryId
    check('analyses and diagnoses are plurals unless the words around say verb; bathed goes to bathe',
      sideOf('analyses', 'data', 'suggest') === 'w:analysis' && sideOf('analyses', 'that', 'camera') === 'w:analyse' && sideOf('analyses', 'her', 'showed') === 'w:analysis'
      && sideOf('diagnoses', 'doctor', 'her') === 'w:diagnose' && sideOf('diagnoses', 'complex', 'and') === 'w:diagnosis'
      && sideOf('bathed', 'sit', 'in') === 'w:bathe' && dict.sharedForm('bathed').alternatives[0]?.entryId === 'w:bath')
    const shareds = [await pick('lives'), await pick('been')]
    check('a form shared by two entries answers by the words around it and lists the other entry; been answers with be',
      shareds[0].otter?.entryId === 'w:live' && shareds[0].alternatives?.[0]?.entryId === 'w:life' && shareds[0].status === 'found'
      && shareds[1].otter?.entryId === 'w:be' && !shareds[1].alternatives, JSON.stringify([shareds[0].otter?.entryId, shareds[0].alternatives, shareds[1].otter?.entryId]))
    check('an option word answers with the same extra entry and no lead sense', option.optionClass === 'cloze-option' && option.leadSenseId === null
      && JSON.stringify(option.otter) === JSON.stringify(abhorrent.otter))
    // 缩写和序数词（BUB-595 收尾）：10 am 不是 be，LED 不是 lead，U. S. 先给「美国」。
    const shortStream = { ...extraSource.streams[0], streamId: 'g/short', text: 'From 10 am in the U. S. the LED lamps of the 20th century.' }
    const plainStream = { ...extraSource.streams[0], streamId: 'g/plain', text: 'I am here.' }
    extraSource.streams.push(shortStream, plainStream)
    const [morning, america, lamp, century, be] = [await pick('am', shortStream), await pick('U. S.', shortStream), await pick('LED', shortStream), await pick('20th', shortStream),
      await pick('am', plainStream)]
    check('abbreviations on the paper answer by the table, not by the letters',
      morning.otter?.entryId === 'w:a.m.' && america.otter === null && america.leadSenseId === undefined
      && lamp.otter?.entryId === 'w:led' && century.status === 'not-found' && !century.otter && be.otter?.entryId === 'w:be',
      JSON.stringify([morning, america, lamp, century].map(hit => [hit.status, hit.otter?.entryId, hit.leadSenseId])))
    const get = async (route, query) => {
      const response = createResponse()
      await routeBy('GET', `/api/paper-dictionary/${route}`).handle({ response, url: new URL(`http://x/api/paper-dictionary/${route}?${new URLSearchParams(query)}`), context: extraContext })
      return response
    }
    const byId = await get('entry', { id: 'x:abhorrent' })
    const byWord = await get('entry', { w: 'accordions' })
    const found = await get('search', { w: 'abhorrent' })
    check('the entry and search endpoints serve extra entries by id and by word',
      byId.parsed.headword === 'abhorrent' && byWord.parsed.entryId === 'x:accordion' && found.parsed.entryId === 'x:abhorrent'
      && (await get('entry', { id: 'x:zzxqy' })).statusCode === 404 && (await get('entry', { w: 'zzxqy' })).statusCode === 404)
    // 缩写逐词给链接，读法都列（BUB-595）。
    const read = parts => parts.map(part => `${part.text}${part.entryId ? '*' : ''}`).join('+')
    for (const [word, expected] of [['don’t', 'contraction do*+not*'], ["It's", 'contraction it*+is* / it*+has*'], ['people’re', 'contraction people*+are*'],
      ['everyone’s', "possessive everyone*+'s"], ['gonna', 'contraction going*+to*'], ['zzxqy’s', null]]) {
      const card = (await get('breakdown', { w: word })).parsed
      const got = card?.parts ? `${card.kind} ${[card.parts, ...(card.alsoParts ?? [])].map(read).join(' / ')}` : null
      check(`“${word}” is taken apart as ${expected}`, got === expected, got)
    }
    for (const [word, expected] of [['LED', '缩写 发光二极管（light-emitting diode）'], ['D. C.', '缩写 哥伦比亚特区（Washington, D.C. 指美国首都华盛顿；District of Columbia）'], ['CO₂', '缩写 二氧化碳（carbon dioxide）'], ['No.', '缩写 第……号（number）'],
      ['U. S.', '缩写 美国（United States）'], ['2.5 m', '缩写 米（metre）'], ['£520m', '缩写 百万（million）'], ['20th', 'num. 第二十（twentieth）'], ['1980s', 'n. 20 世纪 80 年代']]) {
      const card = (await get('breakdown', { w: word })).parsed
      const got = card?.senses?.map(sense => `${sense.pos} ${sense.zh}`).join('；')
      check(`“${word}” has a gloss card`, card?.kind === 'gloss' && !card.parts && got === expected, got)
    }
    // 连字符词逐段给（BUB-595）：* 有链接，~ 前缀，其余照原样写。
    const pieces = async word => (await get('breakdown', { w: word })).parsed?.parts?.map(part => `${part.text}${part.entryId ? '*' : part.kind === 'prefix' ? '~' : ''}`).join('+') ?? null
    for (const [word, expected] of [
      ['visa-free', 'visa*+free*'], ['self-esteem', 'self~+esteem*'], ['10-gram', '10+gram*'], ['hunter-gatherer', 'hunter*+gatherer'],
      ['Stratford-upon-Avon', 'stratford*+upon*+avon'], ['bird’s-eye', "bird's*+eye*"], ['hunter-gatherer’s', 'hunter*+gatherer'], ['Hanley-Dafoe', null], ['COVID-19', null],
    ]) check(`the pieces of “${word}” are ${expected}`, await pieces(word) === expected, await pieces(word))
    extraRuntime.close()
  }
  const lookupDueTo = (example, text = example.text) => {
    const { paperId, groupId, locator } = example.source
    const start = text.indexOf('due to')
    return dict.findPhrases(paperId, {
      groupId, text,
      leaves: [{ kind: 'paragraph', id: locator.paragraphId, start: 0, end: text.length }],
    }, { start, end: start + 6 }, false)
  }
  const somerset = examples.find(item => item.text.includes('Mr. Somerset was due to return'))
  const somersetBlock = `${somerset.text} After a while, he spotted her on the other side of that fence. As he approached, he instantly understood what attracted her out – the green grass. Thoughtfully, he looked at the rich pastures (草场) beyond.`
  const grizzlies = examples.find(item => item.source.paperId === 'paper-gaokao-2023-national-a')
  check('the bundled Somerset phrase keeps its indexed sentence and sense after Mr.',
    lookupDueTo(somerset, somersetBlock).some(hit => hit.exact && hit.sense.senseId === 'w:due-to#s2')
    && !lookupDueTo(somerset, `He had waited. ${somersetBlock}`).length)
  check('the bundled National A Reading D phrase uses its archived second sentence after U.S.',
    grizzlies.source.locator.sentence === 2
    && lookupDueTo(grizzlies, nationalAText).some(hit => hit.exact && hit.sense.senseId === 'w:due-to#s1'))
}

async function verifyBrowser() {
  const requireFromApp = createRequire(new URL('../app/package.json', import.meta.url))
  const { chromium } = requireFromApp('playwright')
  const { createServer } = await import('../app/node_modules/vite/dist/node/index.js')
  const text = 'The school adopted a new policy.'
  const harness = `
    import React, { useRef } from 'react'
    import { createRoot } from 'react-dom/client'
    import { usePaperSelectionTranslation } from '/@fs/${rootDir}/app/src/features/paper-browse/selection/usePaperSelectionTranslation.tsx'
    const calls = { dictionary: [], sense: [] }
    window.__dictCalls = calls
    const originalFetch = window.fetch
    window.fetch = (url, init) => {
      const disabled = location.search.includes('translation=off')
      if (url === '/api/paper-dictionary/status') {
        return Promise.resolve(new Response(JSON.stringify({
          schemaVersion: 'paper-dictionary-status-v1', enabled: true, available: true,
          dictionaryVersion: 'fixture', reason: 'ok', limits: {},
          phrasesAvailable: location.search.includes('cross-block'),
          sensePick: { enabled: !disabled, reason: disabled ? 'disabled' : 'ok' },
        }), { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      if (url === '/api/paper-translation/status') {
        return Promise.resolve(new Response(JSON.stringify({
          schemaVersion: 'paper-selection-status-v1', enabled: !disabled, keyAvailable: !disabled,
          canRequestNew: !disabled, reason: disabled ? 'disabled' : 'ok',
          promptVersion: 'selection-prompt-v5', contextPolicy: 'adjacent-v1',
          sourceProjectionVersion: 'paper-selection-source-v2', limits: {},
        }), { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      if (url === '/api/paper-dictionary/lookup') {
        const body = JSON.parse(init.body)
        return new Promise((resolve) => {
          calls.dictionary.push({ body, signal: init.signal, complete(payload) {
            resolve(new Response(JSON.stringify({
              schemaVersion: 'paper-dictionary-response-v1', requestId: 'd', sourceRevision: body.sourceRevision,
              dictionaryVersion: 'fixture', selectedText: body.segments[0].selectedText,
              status: 'found', truncated: false,
              attribution: 'Open Dictionary / Wiktionary 衍生数据，含模型生成释义',
              otter: payload.otter,
              phrases: payload.phrases,
              ...(payload.optionClass ? { optionClass: payload.optionClass, leadSenseId: payload.leadSenseId } : {}),
              otterSenseId: payload.otterSenseId, nameMark: payload.nameMark, placePending: payload.placePending,
              entries: payload.otter || payload.phrases ? [] : [{
                entryId: 'adopt', headword: payload.headword, posGroups: [{
                  posGroupIndex: 1, pos: 'verb', posLabel: 'v.', etymologyId: 'et1',
                  morphologyLabels: payload.labels, matchedForm: body.segments[0].selectedText,
                  senses: [{ senseId: 's1', priority: 'core', shortGloss: payload.gloss, learnerExplanation: payload.gloss }],
                  pronunciations: [
                    { pronunciationId: 'uk', ipa: '/əˈdɒpt/', dialect: 'UK', dialectLabel: '英', spokenForm: payload.headword, audio: null },
                  ],
                }],
              }],
            }), { status: 200, headers: { 'content-type': 'application/json' } }))
          }})
        })
      }
      if (url === '/api/paper-dictionary/sense') {
        const body = JSON.parse(init.body)
        return new Promise((resolve) => {
          calls.sense.push({ body, signal: init.signal, complete(payload) {
            resolve(new Response(JSON.stringify({
              schemaVersion: 'paper-dictionary-sense-response-v1', requestId: 's', sourceRevision: body.sourceRevision,
              selectedText: body.segments[0].selectedText, status: payload.status || 'ok',
              match: payload.match || null, phrase: payload.phrase || null,
              otterSenseId: payload.otterSenseId,
            }), { status: 200, headers: { 'content-type': 'application/json' } }))
          }})
        })
      }
      return originalFetch(url, init)
    }
    const sourceText = new URLSearchParams(location.search).get('text') ?? ${JSON.stringify(text)}
    const secondParagraph = 'Both efforts failed due to rain.'
    function Fixture() {
      const hostRef = useRef(null)
      const selection = usePaperSelectionTranslation({
        paperId: 'paper-example',
        consumption: { selectionSource: {
          paperId: 'paper-example', sourceRevision: 'rev-1', streams: [{
            streamId: 'passage', text: sourceText + '\\n' + secondParagraph, role: 'passage-body', groupId: 'g',
            leaves: [
              { kind: 'paragraph', id: 'p1', start: 0, end: sourceText.length },
              { kind: 'paragraph', id: 'p2', start: sourceText.length + 1, end: sourceText.length + 1 + secondParagraph.length },
            ],
          }],
        } },
        hostRef,
      })
      return React.createElement(React.Fragment, null,
        React.createElement('div', { id: 'host', ref: hostRef, className: 'paper-browse-group-card', 'data-paper-browse-anchor': 'g' },
          React.createElement('p', { id: 'passage', 'data-paper-paragraph-id': 'p1' }, sourceText),
          React.createElement('p', { id: 'second-paragraph', 'data-paper-paragraph-id': 'p2' }, secondParagraph)),
        selection.overlay)
    }
    createRoot(document.getElementById('root')).render(React.createElement(Fixture))
    window.__select = (surface) => {
      const node = document.getElementById('passage').firstChild
      const start = node.textContent.indexOf(surface)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.setBaseAndExtent(node, start, node, start + surface.length)
    }
  `
  // 真题词频看板：喂一页假数据，查默认排序、层级开关改请求和地址、手机上没有表头。
  const boardHarness = `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import '/@fs/${rootDir}/app/src/index.css'
    import { WordFrequencyBoard } from '/@fs/${rootDir}/app/src/features/dictionary/WordFrequencyBoard.tsx'
    window.__boardCalls = []
    window.fetch = (url) => {
      window.__boardCalls.push(String(url))
      const params = new URL(String(url), location.origin).searchParams
      const phrase = params.get('level') === 'phrase'
      const item = (rank, headword, papers) => ({ rank, entryId: 'w:' + headword, headword, kind: phrase ? 'phrase' : 'word',
        level: phrase ? 'phrase' : 'required', counts: { real: papers * 2, recent: papers, mock: 9, papers, options: 1,
        byYear: { 2024: 1, 2026: 3 }, byType: { reading: papers } } })
      // __boardMode：'updating' 词典索引在更新；'hidden' 学生看不到任何真题卷（读侧库后）。
      const mode = window.__boardMode
      const items = mode ? [] : phrase ? [item(1, 'take off', 4)] : [item(1, 'improve', 26), item(2, 'challenge', 23)]
      return Promise.resolve(new Response(JSON.stringify({ total: items.length, sort: params.get('sort') || 'papers',
        level: params.get('level') || 'senior', levels: mode ? {} : { required: 2, elective: 1, phrase: 1, initial: 3 },
        years: [2020, 2021, 2022, 2023, 2024, 2025, 2026], realPapers: mode ? 0 : 37, items,
        ...(mode === 'updating' ? { pending: true, updating: true } : {}) }),
        { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    createRoot(document.getElementById('root')).render(React.createElement(WordFrequencyBoard, { onOpenWord: id => { window.__opened = id } }))
  `
  // 词条页（BUB-512）：用被并的旧 id 打开，服务器给保留词条和 redirectedFrom；地址换成保留 id，不多一条历史；词头下写「也写作」。
  const entryHarness = `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import '/@fs/${rootDir}/app/src/index.css'
    import { DictionaryEntry } from '/@fs/${rootDir}/app/src/features/dictionary/DictionaryEntry.tsx'
    import { DictionaryFallback, SentencePhrases } from '/@fs/${rootDir}/app/src/features/paper-browse/selection/DictionaryCard.tsx'
    import { Notice } from '/@fs/${rootDir}/app/src/shared-ui/Notice.tsx'
    import '/@fs/${rootDir}/app/src/features/paper-browse/selection/selectionOverlay.css'
    window.__entryCalls = []
    const sense = { senseId: 'w:base-on#s1', pos: '短语', glossZh: '以……为基础', origin: 'gaokao', folded: false,
      counts: { gaokao: 3, mock: 1 }, examples: [] }
    window.fetch = (url) => {
      window.__entryCalls.push(String(url))
      const body = String(url).includes('/entry?')
        ? { entryId: 'w:base-on', version: 1, headword: 'base sth on sth', lists: [], variants: [], forms: [], pronunciations: [],
          counts: { gaokao: 3, mock: 1 }, senses: [sense], kind: 'phrase', redirectedFrom: 'w:be-based-on', mergedHeadwords: ['be based on sth'] }
        : mark === 'rich' ? richBody(new URL(String(url), location.href)) : { pending: true, examples: {} }
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    const word = new URLSearchParams(location.search).get('w')
    // ?mark=：同一个「超纲」词条，有判定行；mark=person 时这一处是人名（BUB-564）。
    const mark = new URLSearchParams(location.search).get('mark')
    // mark=rich：各节都有内容的词条（BUB-786），量字号、看「在卷子里」的分组和完形的空。
    const example = { paperId: 'p1', groupId: 'g1', label: '2025 新高考 I 卷 · 阅读 C', text: 'A wild rose grew there.', highlights: [[2, 11]] }
    const place = (sentenceText, more) => ({ sentenceText, highlightRanges: null, senseId: 'w:rose#s1', glossZh: '玫瑰花', paragraphId: 'p', questionId: null, sentence: 1, ...more })
    const option = place('rose', { questionId: 'q:41', blank: { text: 'He bought a ____ for her.', ranges: [[12, 16]] } })
    const passage = (groupId, source, type, sentences) => ({ groupId, paperId: 'p1', source, year: 2025, type, hits: sentences.length, tested: type === 'cloze', paperLabel: '2025 新高考 I 卷', sectionLabel: '完形填空', sentences })
    const richBody = url => {
      if (url.pathname.endsWith('/passages')) {
        const cloze = url.searchParams.get('type') === 'cloze'
        const items = [passage('g1', 'real', 'cloze', [option]), passage('g2', 'mock', 'cloze', [place('The rose is red.'), option]),
          ...(cloze ? [] : [passage('g3', 'mock', 'reading', [place('A rose is a rose.')])])]
        return { entryId: 'w:rose', headword: 'rose', counts: {}, years: [2025], recentFrom: 2021, realPapers: 37, total: items.length, bySource: { real: 1, mock: cloze ? 1 : 2 },
          facets: { source: { real: 1, mock: 2 }, type: { cloze: 2, reading: 1 }, years: {}, senses: { 'w:rose#s1': 3 } }, items }
      }
      if (url.pathname.endsWith('/heard')) return { items: [{ paperId: 'p1', groupId: 'g1', label: '2025 新高考 I 卷 · 听力', tier: 'gaokao', year: 2025, sentenceId: 's1', text: 'I like the rose.', target: [11, 15], start: 0, end: 1, audioUrl: '/a.mp3', marks: [{ type: 'linking', from: 7, to: 15, heard: 'ðə rəʊz' }] }] }
      if (url.pathname.endsWith('/collocations')) return { before: [{ entryId: 'w:wild', form: 'wild rose', articles: 3, examples: [example] }], after: [] }
      if (url.pathname.endsWith('/co-options')) return { items: [{ entryId: 'w:lily', headword: 'lily', times: 2 }] }
      return { pending: false, examples: {} }
    }
    const rose = { entryId: 'x:rose', version: 1, headword: 'rose', lists: [], variants: [], forms: [], pronunciations: [], offSyllabus: true,
      counts: { gaokao: 0, mock: 0 }, senses: [{ ...sense, senseId: 'x:rose#s1', pos: 'n.', glossZh: '玫瑰花' }] }
    const marked = { entry: rose, surface: 'Rose', verdict: { line: '超纲词：判定行', off: true }, nameMark: mark === 'person' ? { kind: 'person', text: 'Rose Hill' } : null,
      ...(/leak/i.test(mark) ? { blankLeaks: new Map([['x:rose#s1', (about = '这里的意思') => '打开讲评可看' + about]]) } : {}),
      // 短语领头（BUB-765）：单词自己也判过；phraseAlone 没判过，按词性给的是排第二的那个义。
      ...(mark === 'phraseAlone' ? { entry: { ...rose, senses: [{ ...rose.senses[0], senseId: 'x:rose#s0', glossZh: '莲蓬头' }, ...rose.senses] } } : {}),
      ...(/^phrase/.test(mark) ? { senseId: mark === 'phraseAlone' ? null : 'x:rose#s1', leadPhrase: { headword: 'rose garden', glossZh: '玫瑰园', href: '?w=rose-garden',
        ...(mark === 'phraseAlone' ? { word: { senseId: 'x:rose#s1', known: false } } : {}),
        leakNote: mark === 'phraseLeak' ? (about => '打开讲评可看' + about) : null } } : {}) }
    if (mark === 'rich') {
      Object.assign(marked, { verdict: undefined, entry: { ...rose, entryId: 'w:rose', offSyllabus: false, lists: ['3000'], variants: ['roses'],
        pronunciations: [{ pronunciationId: 'p1', label: null, ipa: { uk: '/rəʊz/', us: '/roʊz/' }, audio: { uk: null, us: null } }],
        senses: [{ ...rose.senses[0], senseId: 'w:rose#s1', counts: { gaokao: 1, mock: 2 }, examples: [{ exampleId: 'e1', text: 'The rose is red.', highlightRanges: [[4, 8]],
          source: { paperId: 'p1', label: '2025 新高考 I 卷 · 阅读 C', groupId: 'g1', locator: {} } }] }] } })
    }
    const slots = mark === 'rich' ? {
      phrases: React.createElement(SentencePhrases, { phrases: [{ entryId: 'w:rose-garden', headword: 'rose garden', glossZh: '玫瑰园' }], href: () => '?w=rose-garden', leakNote: () => null }),
      notice: React.createElement(Notice, { kind: 'info' }, '该词暂未加入'),
      fallback: React.createElement(DictionaryFallback, { surface: 'roses', playErrorId: '', sense: { status: 'ok', text: '玫瑰', matchKey: 'e' }, onRetrySense() {}, onPlayError() {},
        result: { attribution: 'Wiktionary', truncated: true, entries: [{ entryId: 'e', headword: 'rose', posGroups: [{ posGroupIndex: 0, posLabel: 'n.', matchedForm: 'roses', morphologyLabels: ['复数'], pronunciations: [],
          senses: [{ senseId: 'a', shortGloss: '玫瑰', learnerExplanation: '一种花', labels: [] }, { senseId: 'b', shortGloss: '粉红色', learnerExplanation: null, labels: [] }] }] }] } }) } : {}
    createRoot(document.getElementById('root')).render(mark
      ? React.createElement(React.Fragment, null,
        React.createElement(DictionaryEntry, { ...marked, density: 'quick', pending: false, menu: null, actions: null, ...slots }),
        React.createElement(DictionaryEntry, { ...marked, density: 'full' }))
      : React.createElement(DictionaryEntry, { word, density: 'full' }))
  `
  const plugin = {
    name: 'paper-dictionary-harness',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id === '/__dict-harness.js') return '\0dict-harness'
      if (id === '/__board-harness.js') return '\0board-harness'
      if (id === '/__entry-harness.js') return '\0entry-harness'
      if (id.endsWith('/sourceProjection.mjs') && importer?.endsWith('/selection/usePaperSelectionTranslation.tsx')) {
        return '\0dict-source'
      }
    },
    load(id) {
      if (id === '\0dict-harness') return harness
      if (id === '\0board-harness') return boardHarness
      if (id === '\0entry-harness') return entryHarness
      if (id === '\0dict-source') {
        return `export function buildSelectionSourceFromConsumption(consumption) {
          if (!consumption?.selectionSource) throw new Error('missing')
          return consumption.selectionSource
        }`
      }
      return null
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = request.url?.split('?')[0]
        if (pathname !== '/dict' && pathname !== '/board' && pathname !== '/entry') return next()
        const script = pathname === '/board' ? '/__board-harness.js' : pathname === '/entry' ? '/__entry-harness.js' : '/__dict-harness.js'
        const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="${script}"></script></body></html>`
        void server.transformIndexHtml(request.url, html).then((transformed) => {
          response.setHeader('content-type', 'text/html; charset=utf-8')
          response.end(transformed)
        }, next)
      })
    },
  }
  const vite = await createServer({
    root: path.join(rootDir, 'app'),
    logLevel: 'error',
    server: { host: '127.0.0.1', fs: { allow: [rootDir] } },
    appType: 'custom',
    plugins: [plugin],
  })
  const port = await new Promise((resolve, reject) => {
    const server = createNetServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(address.port))
    })
    server.on('error', reject)
  })
  await vite.listen(port)
  const browser = await chromium.launch({ headless: true, channel: 'chromium' })
  const page = await browser.newPage()
  page.on('pageerror', (error) => console.error(`PAGE ${error.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(`CONSOLE ${msg.text()}`)
  })
  try {
    await page.goto(`http://127.0.0.1:${port}/board`)
    await page.waitForSelector('.word-frequency-row', { timeout: 15000 })
    const firstUrl = await page.evaluate(() => window.__boardCalls[0])
    check('word frequency board loads with the default (papers) sort and lists rows with 7 year bars',
      /[?&]sort=papers/.test(firstUrl) && !page.url().includes('sort=') && await page.locator('.word-frequency-row').count() === 2
      && await page.locator('.word-frequency-row').first().locator('.eqb-frequency-bar').count() === 7
      && (await page.locator('.word-frequency-row').first().innerText()).includes('26'))
    check('each board row is a link to the word page with a readable name',
      await page.getByRole('link', { name: /improve，出现在 26 份真题卷/ }).getAttribute('href') === '?view=word&w=w%3Aimprove')
    await page.getByRole('button', { name: '短语', exact: true }).click()
    await page.waitForFunction(() => document.body.innerText.includes('take off'))
    check('the 短语 switch refetches phrases and writes the filter into the address',
      (await page.evaluate(() => window.__boardCalls.at(-1))).includes('level=phrase') && page.url().includes('level=phrase'))
    await page.setViewportSize({ width: 390, height: 800 })
    check('on a phone the board drops the column header', !(await page.locator('.word-frequency-columns').isVisible()))
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.evaluate(() => { window.__boardMode = 'updating' })
    await page.getByRole('button', { name: '阅读', exact: true }).click()
    await page.waitForSelector('.eqb-empty-state', { timeout: 8000 })
    check('while the dictionary index updates the board shows 更新中 with a refresh, not empty rows',
      (await page.locator('.eqb-empty-state').innerText()).includes('更新中，稍后刷新')
      && await page.locator('.word-frequency-row').count() === 0)
    await page.evaluate(() => { window.__boardMode = 'hidden' })
    await page.getByRole('button', { name: '刷新' }).click()
    await page.waitForFunction(() => document.body.innerText.includes('真题出处整理中'))
    check('with no readable real paper the board says 真题出处整理中 and never shows 0/37',
      !(await page.locator('.word-frequency').innerText()).includes('0 份') && !/\/\s*0\b/.test(await page.locator('.word-frequency').innerText()))

    await page.goto(`http://127.0.0.1:${port}/entry?view=word&w=w%3Abe-based-on`)
    await page.waitForFunction(() => document.body.innerText.includes('base sth on sth'), null, { timeout: 15000 })
    const historyLength = await page.evaluate(() => history.length)
    await page.waitForFunction(() => new URLSearchParams(location.search).get('w') === 'w:base-on', null, { timeout: 5000 })
    check('opening a merged entry id lands on the kept entry and the address says the kept id, with no extra history entry',
      new URL(page.url()).searchParams.get('view') === 'word' && await page.evaluate(() => history.length) === historyLength
      && (await page.evaluate(() => window.__entryCalls[0])).includes('id=w%3Abe-based-on'))
    check('the kept entry lists the merged headword under 也写作',
      (await page.locator('.otter-alternatives').innerText()).includes('也写作：be based on sth'))

    // 名字不谈超纲（BUB-564）：有专名标记时小卡和完整词条都不出「超纲」标签和判定行；没有标记时照旧。
    const lines = text => text.replace(/\s+/gu, ' ').trim()
    const markedText = async mark => {
      await page.goto(`http://127.0.0.1:${port}/entry?mark=${mark}`)
      await page.locator('.otter-entry--full').getByText('玫瑰花').first().waitFor({ timeout: 15000 })
      return { quick: await page.locator('.otter-entry--quick').innerText(), full: await page.locator('.otter-entry--full').innerText() }
    }
    const asName = await markedText('person')
    const asWord = await markedText('none')
    check('a name card says 人名 and never 超纲, in the quick card and the full entry; the same word unmarked still does',
      asName.quick.includes('人名') && asName.quick.includes('Rose Hill') && !/超纲/u.test(asName.quick + asName.full)
      && asWord.quick.includes('超纲词：判定行') && asWord.full.includes('超纲'), JSON.stringify({ asName, asWord }))
    // 词条里只有三档字号（DESIGN.md「The Reading Ramp」，BUB-786）：28 词头、16 读的、13 辅助；共享组件带进来的别的号也算。
    await markedText('rich')
    for (const name of ['在卷子里', '听录音里怎么读', '常和它一起出现', '完形常同组选项']) await page.getByRole('region', { name }).getByRole('heading', { name }).waitFor({ timeout: 8000 })
    const stray = await page.evaluate(() => [...document.querySelectorAll('.otter-entry')].flatMap(root => {
      const found = []
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const size = getComputedStyle(node.parentElement).fontSize
        if (node.data.trim() && node.parentElement.getClientRects().length && !['28px', '16px', '13px'].includes(size)) found.push(`${size} ${node.data.trim().slice(0, 20)}`)
      }
      return found
    }))
    check('the quick card and the full entry use only the three reading sizes, 28 / 16 / 13', stray.length === 0, JSON.stringify(stray))
    // 「在卷子里」：分组的篇数跟着筛选走；完形的选项给空所在的原句，折在「本篇几处」里的也一样。
    const corpus = page.getByRole('region', { name: '在卷子里' })
    const groupHeads = async () => (await corpus.locator('.otter-occurrences-group').allInnerTexts()).map(lines).join('|')
    const headsAll = await groupHeads()
    await corpus.getByRole('button', { name: '题型' }).click()
    await page.getByRole('menuitemcheckbox', { name: /完形/u }).click()
    await page.waitForFunction(() => !document.querySelector('.otter-occurrences[data-stale]') && document.querySelector('.otter-occurrences-count')?.textContent.includes('2'))
    const headsCloze = await groupHeads()
    await corpus.getByRole('button', { name: /本篇 2 处/u }).click()
    const clozeText = lines(await corpus.innerText())
    check('the passages list counts its two groups after the filters', headsAll === '真题 1 篇|模拟卷 2 篇' && headsCloze === '真题 1 篇|模拟卷 1 篇', JSON.stringify({ headsAll, headsCloze }))
    check('a cloze option shows the sentence its blank is in, also among the folded places',
      clozeText.split('He bought a ____ for her.').length === 3 && clozeText.split('选项 rose').length === 3, clozeText)
    const asLeak = await markedText('leak')
    check('a sense that would give away the blank beside it is replaced by the note in the quick card; the full entry keeps it',
      asLeak.quick.includes('打开讲评可看这里的意思') && !asLeak.quick.includes('玫瑰花') && asLeak.full.includes('玫瑰花')
      && asWord.quick.includes('玫瑰花'), JSON.stringify(asLeak))
    // 点到的词在判过的短语里（BUB-765）：短语挂「本文」在前，单词自己的义写「这个词在这里」在后，小卡和完整词条一样。
    const asPhrase = await markedText('phrase')
    check('a judged phrase leads with 本文 and the word\'s own sense follows as 这个词在这里, in the quick card and the full entry',
      [asPhrase.quick, asPhrase.full].every(text => /本文 rose garden 玫瑰园.*这个词在这里 rose n\. 玫瑰花/u.test(lines(text)) && text.split('本文').length === 2), JSON.stringify(asPhrase))
    const asAlone = await markedText('phraseAlone')
    check('a word not judged here still has its line behind the phrase, as 单独用时 and with the sense picked for the phrase',
      [asAlone.quick, asAlone.full].every(text => /本文 rose garden 玫瑰园 单独用时 rose n\. 玫瑰花/u.test(lines(text)) && !text.includes('这个词在这里')) && !asAlone.quick.includes('莲蓬头'), JSON.stringify(asAlone))
    const asWordLeak = await markedText('phraseWordLeak')
    const asBothLeak = await markedText('phraseLeak')
    check('behind a leading phrase a leaking word sense is replaced by the note; when both leak the note is written once',
      /玫瑰园.*这个词在这里 rose 打开讲评可看单词的意思/u.test(lines(asWordLeak.quick)) && !asWordLeak.quick.includes('玫瑰花')
      && asBothLeak.quick.split('打开讲评').length === 2 && /本文 rose garden 这个词在这里 rose 打开讲评可看短语和单词的意思/u.test(lines(asBothLeak.quick)) && !/玫瑰[园花]/u.test(asBothLeak.quick), JSON.stringify({ asWordLeak, asBothLeak }))

    await page.goto(`http://127.0.0.1:${port}/dict`)
    await page.waitForSelector('#passage', { timeout: 8000 })
    await page.evaluate(() => window.__select('adopted'))
    // 选中即查（獭獭词典第 3 期）：选中一个完整单词直接出词条卡，不再经过「查词」键。
    await page.waitForSelector('.paper-dictionary-card')
    await page.waitForFunction(() => window.__dictCalls.dictionary.length === 1)
    check('a complete word opens the card directly with one lookup and no early sense call', await page.evaluate(() => window.__dictCalls.sense.length) === 0
      && await page.evaluate(() => window.__dictCalls.dictionary.length) === 1)
    await page.evaluate(() => window.__dictCalls.dictionary[0].complete({ headword: 'adopt', gloss: '采用；采纳', labels: ['过去式', '过去分词'] }))
    await page.waitForFunction(() => document.body.innerText.includes('采用；采纳'))
    const cardText = await page.locator('.paper-dictionary-card').innerText()
    check('the card shows the lemma, the surface, and the gloss', cardText.includes('adopt') && cardText.includes('adopted') && cardText.includes('采用；采纳'))
    check('the card drops the kicker and the empty-recording placeholders', !cardText.includes('暂无录音') && !cardText.includes('暂无音标')
      && await page.locator('.paper-dictionary-card .paper-selection-card-kicker').count() === 0)
    await page.waitForFunction(() => window.__dictCalls.sense.length === 1)
    const senseBody = await page.evaluate(() => window.__dictCalls.sense[0].body)
    check('本文义 asks for the surface form, not the lemma', senseBody.segments[0].selectedText === 'adopted')
    await page.evaluate(() => window.__dictCalls.sense[0].complete({
      match: { entryId: 'adopt', posGroupIndex: 1, senseId: 's1', gloss: '采用；采纳' },
    }))
    await page.waitForFunction(() => document.body.innerText.includes('本文义') && document.body.innerText.includes('采用'))
    check('本文义 stays inside the dictionary card', (await page.locator('.paper-dictionary-sense-text').innerText()).includes('采用'))
    check('本文义 marks the picked sense, not a text lookalike', await page.locator('.paper-dictionary-sense[data-context]').count() === 1)

    await page.evaluate(() => window.__select('new policy'))
    await page.waitForSelector('.paper-selection-translate')
    check('several words keep the translate button', await page.locator('.paper-dictionary-card').count() === 0)

    const before = await page.evaluate(() => window.__dictCalls.dictionary.length)
    await page.evaluate(() => window.__select('opt'))
    await page.waitForTimeout(80)
    check('a slice of adopted does not look the word up', await page.evaluate((n) => window.__dictCalls.dictionary.length === n, before)
      && await page.locator('.paper-selection-translate').count() === 1)

    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
      window.__select('policy')
    })
    await page.waitForSelector('.paper-dictionary-card')
    await page.waitForFunction((n) => window.__dictCalls.dictionary.length === n + 1, before)
    check('a keyboard word selection opens the card with one lookup', await page.evaluate(() => window.__dictCalls.sense.length) === 1)
    await page.evaluate((n) => window.__dictCalls.dictionary[n].complete({ otter: {
      entryId: 'w:policy', version: 1, headword: 'policy', lists: [], variants: [], forms: [], pronunciations: [],
      senses: [
        { senseId: 'w:policy#s1', pos: 'n.', glossZh: '保单' },
        { senseId: 'w:policy#s2', pos: 'n.', glossZh: '政策' },
      ],
    } }), before)
    const otterGloss = page.locator('.paper-dictionary-card .otter-gloss')
    await otterGloss.waitFor()
    check('a keyboard-opened card leaves focus in the text', await page.locator('.paper-dictionary-card button', { hasText: '完整词条' }).count() === 1
      && await page.evaluate(() => !document.activeElement?.closest('.paper-dictionary-card')))
    check('an Otter card opens without a context label before the answer', !(await otterGloss.innerText()).includes('本文'))
    await page.waitForFunction(() => window.__dictCalls.sense.length === 2)
    await page.evaluate(() => window.__dictCalls.sense[1].complete({ otterSenseId: 'w:policy#s2' }))
    await otterGloss.getByText('本文', { exact: true }).waitFor()
    check('the Otter context label marks the selected sense', (await otterGloss.innerText()).includes('政策'))

    // 词形义（BUB-518 form）：未判义处词形等于某义项 form 时两条都列；前一个词是冠词/所有格/修饰语时 adj. 在前，否则 v. 在前。
    const experience = {
      entryId: 'w:experience', version: 1, headword: 'experience', lists: [], variants: [], forms: [], pronunciations: [],
      senses: [
        { senseId: 'w:experience#s1', pos: 'n.', glossZh: '亲身经历' },
        { senseId: 'w:experience#s3', pos: 'v.', glossZh: '经历；体验' },
        { senseId: 'w:experience#s4', pos: 'adj.', glossZh: '有经验的', form: 'experienced' },
      ],
    }
    for (const [text, firstPos, secondPos] of [['An experienced technology team.', 'adj.', 'v.'], ['He experienced another surgery.', 'v.', 'adj.']]) {
      await page.goto(`http://127.0.0.1:${port}/dict?text=${encodeURIComponent(text)}`)
      await page.waitForSelector('#passage')
      await page.evaluate(() => window.__select('experienced'))
      await page.waitForSelector('.paper-dictionary-card')
      await page.waitForFunction(() => window.__dictCalls.dictionary.length === 1)
      await page.evaluate((otter) => window.__dictCalls.dictionary[0].complete({ otter }), experience)
      const formGloss = page.locator('.paper-dictionary-card .otter-gloss')
      await formGloss.first().waitFor()
      await page.waitForFunction(() => window.__dictCalls.sense.length >= 1)
      await page.evaluate(() => window.__dictCalls.sense.at(-1).complete({ otterSenseId: null }))
      await page.waitForTimeout(200)
      const first = await formGloss.first().innerText()
      const second = await page.locator('.paper-dictionary-card [data-form-second]').innerText().catch(() => '')
      check(`unjudged "${text}" puts ${firstPos} first and ${secondPos} second, without 本文`,
        first.trim().startsWith(firstPos) && second.trim().startsWith(secondPos) && !first.includes('本文'))
    }

    // 选项里的词（BUB-594）：判过的义项排第一；和没判过的卡片同样的行、同样的标签，都没有「本文」，也不去问本文义。
    const optionCard = async (word, otter, leadSenseId, answer = { optionClass: 'cloze-option', leadSenseId }) => {
      await page.goto(`http://127.0.0.1:${port}/dict?text=${encodeURIComponent(`${word} here.`)}`)
      await page.waitForSelector('#passage')
      await page.evaluate(surface => window.__select(surface), word)
      await page.waitForFunction(() => window.__dictCalls.dictionary.length === 1)
      await page.evaluate(payload => window.__dictCalls.dictionary[0].complete(payload), { otter, ...answer })
      await page.locator('.paper-dictionary-card .otter-gloss').first().waitFor()
      await page.waitForTimeout(500)
      return page.evaluate(() => {
        const card = document.querySelector('.paper-dictionary-card')
        const shape = node => [node.tagName, node.className, ...[...node.children].map(shape)]
        return { shape: JSON.stringify(shape(card)), text: card.innerText, senseCalls: window.__dictCalls.sense.length,
          glosses: [...card.querySelectorAll('.otter-gloss')].map(item => item.innerText.trim()) }
      })
    }
    for (const [word, otter, lead, first] of [
      ['policy', { ...experience, entryId: 'w:policy', headword: 'policy', senses: [
        { senseId: 'w:policy#s1', pos: 'n.', glossZh: '保单' }, { senseId: 'w:policy#s2', pos: 'n.', glossZh: '政策' }] }, 'w:policy#s2', '政策'],
      ['experienced', experience, 'w:experience#s4', '有经验的'],
      ['experienced', experience, 'w:experience#s1', '亲身经历'],
      // 只有 form 义没折叠：没判过的卡片只有一行，判给折叠的动词义时也只能一行。
      ['educated', { ...experience, entryId: 'w:educate', headword: 'educate', senses: [
        { senseId: 'w:educate#s1', pos: 'adj.', glossZh: '受过教育的', form: 'educated' },
        { senseId: 'w:educate#s2', pos: 'v.', glossZh: '教育', folded: true }] }, 'w:educate#s2', '教育'],
    ]) {
      const judged = await optionCard(word, otter, lead)
      const open = await optionCard(word, otter, null)
      check(`option "${word}": the judged sense (${first}) comes first, and the card is built like an unjudged one, without 本文 or a sense call`,
        judged.glosses[0].includes(first) && judged.glosses.length === new Set(judged.glosses).size && judged.shape === open.shape
        && !judged.text.includes('本文') && !open.text.includes('本文') && judged.senseCalls === 0 && open.senseCalls === 0,
        JSON.stringify({ judged, open }))
    }
    const phraseHref = async (word, inText, answer) => {
      await optionCard(word, experience, null, { ...answer, phrases: [{ entryId: 'w:give-up', headword: 'give up', senseId: 'w:give-up#s1',
        glossZh: '放弃', inText, source: { groupId: 'g' } }] })
      return page.locator('.paper-dictionary-card a[href*="w%3Agive-up"]').first().getAttribute('href')
    }
    check('a phrase link from an option opens the entry without an in-text sense; from a passage with it',
      !(await phraseHref('experienced', false, { optionClass: 'cloze-option', leadSenseId: null })).includes('wordSense')
      && (await phraseHref('experienced', true, {})).includes('wordSense='))
    // 超纲词条（BUB-595）：同一张卡，标「超纲」，没有「本文」，不去问本文义。
    const extraWordCard = await optionCard('abhorrent', { ...openOtterDictionary(rootDir).entryById('x:abhorrent'), offSyllabus: true }, null, { otterSenseId: null })
    check('an extra entry uses the usual card: 超纲, IPA, part of speech and gloss, no 本文 and no sense call',
      ['超纲', '/əbˈhɒrənt/', 'adj.', '令人憎恨的', '完整词条'].every(text => extraWordCard.text.includes(text))
      && !extraWordCard.text.includes('本文') && extraWordCard.senseCalls === 0, JSON.stringify(extraWordCard))
    check('the same sense outside an option is still marked 本文',
      (await optionCard('experienced', experience, null, { otterSenseId: 'w:experience#s4' })).glosses[0].includes('本文'))

    // 服务器忙、这一处没查完（BUB-765）：卡先占着位置，自动再查一次再填，中间一个字的释义都不出；再查也没成才列「单独用时」；关了就不再查。
    const lot = { ...experience, entryId: 'w:lot', headword: 'lot', senses: [{ senseId: 'w:lot#s1', pos: 'n.', glossZh: '地块' }, { senseId: 'w:lot#s2', pos: 'n.', glossZh: '许多' }] }
    const lotPhrase = { phrases: [{ entryId: 'w:a-lot-of', headword: 'a lot of', senseId: 'w:a-lot-of#s1', glossZh: '许多的', inText: true, lead: true,
      word: { senseId: 'w:lot#s2', known: true }, source: { groupId: 'g' } }] }
    const pendingCard = async (answers) => {
      await page.goto(`http://127.0.0.1:${port}/dict?text=${encodeURIComponent('A lot of trees.')}`)
      await page.waitForSelector('#passage')
      await page.evaluate(() => {
        window.__seen = []
        new MutationObserver(() => { const card = document.querySelector('.paper-dictionary-card'); if (card) window.__seen.push(card.innerText) })
          .observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })
        window.__select('lot')
      })
      for (const [at, answer] of answers.entries()) {
        await page.waitForFunction(n => window.__dictCalls.dictionary.length === n + 1, at)
        await page.evaluate(([n, payload]) => window.__dictCalls.dictionary[n].complete(payload), [at, { otter: lot, ...answer }])
      }
      await page.locator('.paper-dictionary-card .otter-gloss').first().waitFor()
      await page.waitForTimeout(700)
      return page.evaluate(() => ({ seen: window.__seen, calls: window.__dictCalls.dictionary.length, senseCalls: window.__dictCalls.sense.length,
        glosses: [...document.querySelectorAll('.paper-dictionary-card .otter-gloss')].map(item => item.innerText.replace(/\s+/gu, ' ').trim()) }))
    }
    const filled = await pendingCard([{ placePending: true }, lotPhrase])
    check('an unanswered place shows no sense until the second answer fills in the phrase and the word together',
      filled.calls === 2 && filled.glosses.length === 2 && filled.glosses[0].includes('a lot of 许多的') && filled.glosses[1].includes('单独用时') && filled.glosses[1].includes('许多')
      && !filled.seen.some(text => text.includes('地块')) && filled.seen.every(text => !text.includes('单独用时') || text.includes('a lot of')), JSON.stringify(filled))
    const unknown = await pendingCard([{ placePending: true }, { placePending: true }])
    check('still unanswered the second time: the usual sense, marked 单独用时, asked no third time and not judged as the sense here',
      unknown.calls === 2 && unknown.senseCalls === 0 && unknown.glosses[0].startsWith('单独用时') && unknown.glosses[0].includes('地块') && !unknown.seen.some(text => text.includes('本文')), JSON.stringify(unknown))
    await page.goto(`http://127.0.0.1:${port}/dict?text=${encodeURIComponent('A lot of trees.')}`)
    await page.waitForSelector('#passage')
    await page.evaluate(() => window.__select('lot'))
    await page.waitForFunction(() => window.__dictCalls.dictionary.length === 1)
    await page.evaluate(otter => window.__dictCalls.dictionary[0].complete({ otter, placePending: true }), lot)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(900)
    check('closing the card drops the second lookup', await page.evaluate(() => window.__dictCalls.dictionary.length) === 1 && await page.locator('.paper-dictionary-card').count() === 0)

    // 手机上名字的卡（BUB-564）：点「看 full 的词条」展开后，那个键收走，焦点落在下面词条的词头。
    await page.goto('about:blank')
    await page.setViewportSize({ width: 390, height: 800 })
    await optionCard('Fuller', { ...experience, entryId: 'x:full', headword: 'full', counts: { gaokao: 1, mock: 0 }, senses: [
      { senseId: 'x:full#s1', pos: 'adj.', glossZh: '满的', origin: 'gaokao', counts: { gaokao: 1, mock: 0 }, examples: [] }] }, null, { nameMark: { kind: 'person', text: 'Gary Fuller' }, otterSenseId: null })
    const openWord = page.locator('.otter-sheet').getByRole('button', { name: '看 full 的词条' })
    const offered = await openWord.count()
    await openWord.click()
    await page.waitForFunction(() => document.activeElement?.closest('.otter-sheet .otter-entry--full'), null, { timeout: 3000 }).catch(() => {})
    check('on a phone 看 full 的词条 goes away once the entry is open, and focus moves to its headword',
      offered === 1 && await openWord.count() === 0 && await page.evaluate(() => document.activeElement?.textContent) === 'full',
      JSON.stringify({ offered, left: await openWord.count(), focus: await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200)) }))
    // 「在卷子里」的题型、意思是挂在 body 上的菜单：选一项、按 Esc 都只动菜单，查词卡留着（BUB-786）。
    const places = [['g1', 'cloze'], ['g2', 'reading']].map(([groupId, type]) => ({ groupId, paperId: 'p1', source: 'real', year: 2025, type, hits: 1, tested: false, paperLabel: '2025 新高考 I 卷', sectionLabel: type,
      sentences: [{ sentenceText: 'The bus is full.', highlightRanges: [[11, 15]], senseId: 'w:full#s1', glossZh: '满的', paragraphId: 'p', questionId: null, sentence: 1 }] }))
    await page.route(/\/entries\/[^/]+\/passages/, route => {
      const type = new URL(route.request().url()).searchParams.get('type')
      const items = places.filter(place => !type || place.type === type)
      return route.fulfill({ json: { entryId: 'w:full', headword: 'full', counts: {}, years: [2025], recentFrom: 2021, realPapers: 37, total: items.length, bySource: { real: items.length, mock: 0 },
        facets: { source: { real: 2, mock: 0 }, type: { cloze: 1, reading: 1 }, years: {}, senses: { 'w:full#s1': 2 } }, items } })
    })
    await page.goto('about:blank')
    await optionCard('Fuller', { ...experience, entryId: 'w:full', headword: 'full', counts: { gaokao: 1, mock: 0 }, senses: [
      { senseId: 'w:full#s1', pos: 'adj.', glossZh: '满的', origin: 'gaokao', counts: { gaokao: 1, mock: 0 }, examples: [] }] }, null, { otterSenseId: 'w:full#s1' })
    const sheet = page.locator('.otter-sheet')
    await sheet.getByRole('button', { name: '完整词条' }).click()
    const typePicker = sheet.locator('.otter-occurrence-picker').first()
    await typePicker.click()
    await page.getByRole('menu').waitFor({ timeout: 5000 })
    await page.keyboard.press('Escape')
    await page.getByRole('menu').waitFor({ state: 'detached', timeout: 5000 })
    await page.waitForTimeout(400)
    const afterEscape = await sheet.count() ? await sheet.getAttribute('data-snap') : 'peek'
    if (afterEscape !== 'peek') {
      await typePicker.click()
      await page.getByRole('menuitemcheckbox', { name: /完形/u }).click()
      await page.waitForTimeout(800)
    }
    const picked = await sheet.count() ? await sheet.locator('.otter-occurrences h3').innerText() : '卡关掉了'
    check('on a phone picking a filter or Escape in its menu leaves the word card open', afterEscape !== 'peek' && /1 篇/u.test(picked), JSON.stringify({ afterEscape, picked }))
    await page.unroute(/\/entries\/[^/]+\/passages/)
    await page.setViewportSize({ width: 1280, height: 800 })

    await page.goto(`http://127.0.0.1:${port}/dict?translation=off`)
    await page.waitForSelector('#passage')
    await page.evaluate(() => window.__select('adopted'))
    await page.waitForSelector('.paper-dictionary-card')
    await page.waitForFunction(() => window.__dictCalls.dictionary.length === 1)
    await page.evaluate(() => window.__dictCalls.dictionary[0].complete({ headword: 'adopt', gloss: '采用；采纳', labels: ['过去式', '过去分词'] }))
    await page.waitForTimeout(400)
    check('dictionary hides the 本文义 row when it is off, with no upstream call', await page.evaluate(() => window.__dictCalls.sense.length) === 0
      && await page.locator('.paper-dictionary-card .paper-dictionary-sense-block').count() === 0
      && (await page.locator('.paper-dictionary-card').innerText()).includes('采用；采纳'))

    await page.goto(`http://127.0.0.1:${port}/dict?cross-block=1&paperId=paper-example&focusParagraphId=p1`)
    await page.waitForSelector('#second-paragraph')
    await page.evaluate(() => {
      const first = document.querySelector('#passage').firstChild
      const second = document.querySelector('#second-paragraph').firstChild
      window.getSelection().setBaseAndExtent(first, 0, second, second.textContent.length)
    })
    await page.waitForFunction(() => window.__dictCalls.dictionary.length === 1)
    const request = await page.evaluate(() => {
      const lookup = window.__dictCalls.dictionary[0]
      lookup.complete({ phrases: [{
        entryId: 'w:due-to', senseId: 'w:due-to#s1', headword: 'due to', glossZh: '由于',
        source: { groupId: 'g', paragraphId: 'p2' },
      }] })
      return lookup.body
    })
    const link = page.getByRole('link', { name: 'due to', exact: true })
    await link.waitFor()
    const href = new URL(await link.getAttribute('href'), page.url())
    check('a phrase link from a cross-paragraph selection returns to its own paragraph',
      request.segments.length === 1 && request.segments[0].selectedText.includes('\n')
      && href.searchParams.get('focusParagraphId') === 'p2'
      && href.searchParams.get('focusGroupId') === 'g')
  } finally {
    await browser.close()
    await vite.close()
  }
}

// —— 真题词频看板、按词找篇章（2026-12-10）——
{
  const row = (paperId, group, entryId, extra = {}) => ({ paperId, groupId: `group:${paperId}:${group}`, entryId,
    paragraphId: `block:${paperId}:${group}:1`, sentence: 1, start: 0, ...extra })
  const shards = [
    { paperId: 'paper-gaokao-2020-i', rows: [row('paper-gaokao-2020-i', 'reading-a', 'w:adopt')] },
    { paperId: 'paper-gaokao-2025-i', rows: [
      row('paper-gaokao-2025-i', 'reading-b', 'w:adopt'),
      row('paper-gaokao-2025-i', 'reading-b', 'w:adopt'), // 同一处重复的行只算一次
      row('paper-gaokao-2025-i', 'reading-b', 'w:adopt', { start: 9 }),
      row('paper-gaokao-2025-i', 'cloze', 'w:adopt', { paragraphId: undefined, questionId: 'question:41#option=B' }),
      row('paper-gaokao-2025-i', 'reading-b', 'w:paragraph', { paragraphId: undefined, questionId: 'question:paper-gaokao-2025-i:24' }),
      row('paper-gaokao-2025-i', 'seven-choices', 'w:the'),
    ] },
    { paperId: 'paper-gaokao-2026-ii', rows: [row('paper-gaokao-2026-ii', 'listening.long-form', 'w:adopt')] },
    { paperId: 'paper-mock-x-2026-05-test', rows: [row('paper-mock-x-2026-05-test', 'reading-c', 'w:adopt')] },
  ]
  const entries = [
    { entryId: 'w:adopt', headword: 'adopt', kind: 'word', lists: ['3000'], counts: { gaokao: 5, mock: 7 } },
    { entryId: 'w:paragraph', headword: 'paragraph', kind: 'word', lists: ['3000'], counts: { gaokao: 0, mock: 0 } },
    { entryId: 'w:the', headword: 'the', kind: 'word', lists: ['3000'], counts: { gaokao: 1, mock: 0 } },
  ]
  const otter = {
    listEntries: () => entries,
    paperLabel: paperId => paperId.replace('paper-', ''),
  }
  const levels = new Map([['adopt', 'required'], ['paragraph', 'elective'], ['the', 'initial']])
  const frequency = createOtterFrequency({ otter, readShards: () => shards, levels })
  const board = (await frequency.list({}))
  const adopt = board.items.find(item => item.entryId === 'w:adopt')
  check('frequency board counts real occurrences once per position, by year and type',
    adopt?.counts.real === 5 && adopt.counts.byYear[2025] === 3 && adopt.counts.byType.cloze === 1
    && adopt.counts.byType.listening === 1 && adopt.counts.papers === 3, JSON.stringify(adopt?.counts))
  check('frequency board years span every real year and recent counts the latest five',
    JSON.stringify(board.years) === '[2020,2021,2022,2023,2024,2025,2026]' && adopt?.counts.recent === 4 && board.sort === 'papers')
  check('frequency board takes the fuller mock total from the entry file', adopt?.counts.mock === 7)
  check('question-stem words (paragraph 2 …) do not count', !board.items.some(item => item.entryId === 'w:paragraph'))
  check('frequency board defaults to senior-school words', board.level === 'senior'
    && !board.items.some(item => item.entryId === 'w:the') && (await frequency.list({ level: 'initial' })).items[0]?.entryId === 'w:the')
  check('frequency board search ignores the level filter', (await frequency.list({ q: 'the' })).items[0]?.entryId === 'w:the')
  check('frequency board hides papers the viewer cannot read',
    (await frequency.list({ isHidden: id => id === 'paper-gaokao-2025-i' })).items.find(item => item.entryId === 'w:adopt')?.counts.real === 2)
  {
    const hideMock = id => id === 'paper-mock-x-2026-05-test'
    const fromBoard = (await frequency.list({ isHidden: hideMock })).items.find(item => item.entryId === 'w:adopt')?.counts.mock
    const fromSummary = frequency.summary({ entryId: 'w:adopt', counts: { mock: 7 } }, { isHidden: hideMock })?.counts.mock
    const realHidden = (await frequency.list({ isHidden: id => id === 'paper-gaokao-2020-i' })).items.find(item => item.entryId === 'w:adopt')?.counts.mock
    check('hidden mock papers come off the mock total the same way on the board and in the entry summary',
      fromBoard === 6 && fromSummary === 6 && realHidden === 7, JSON.stringify({ fromBoard, fromSummary, realHidden }))
  }
  check('frequency board clamps page size', (await frequency.list({ limit: 9999 })).items.length <= 100)
  const example = (paperId, group, n = 1) => ({ exampleId: `${paperId}-${group}-${n}`, text: 'They adopted it.',
    source: { paperId, groupId: `group:${paperId}:${group}`, locator: { paragraphId: `block:${paperId}:${group}:1`, sentence: 1 } } })
  const adoptEntry = { entryId: 'w:adopt', headword: 'adopt', counts: { mock: 7 }, senses: [
    { senseId: 'w:adopt#s1', glossZh: '采用', examples: [example('paper-gaokao-2020-i', 'reading-a'), example('paper-gaokao-2025-i', 'reading-b'),
      example('paper-gaokao-2025-i', 'cloze'), example('paper-gaokao-2026-ii', 'listening.long-form')] },
    { senseId: 'w:adopt#s2', glossZh: '收养', examples: [example('paper-gaokao-2025-i', 'reading-b', 2), example('paper-mock-x-2026-05-test', 'reading-c')] },
  ] }
  const passages = (await frequency.passages(adoptEntry, {}))
  check('passages list one row per group, real papers first and newest first',
    passages.items.length === 5 && passages.items[0].year === 2026 && passages.items.at(-1).source === 'mock'
    && passages.items.find(item => item.groupId.endsWith('reading-b'))?.hits === 2, JSON.stringify(passages.items.map(i => i.groupId)))
  check('passages filter by source and type keep facet counts',
    (await frequency.passages(adoptEntry, { source: 'real', type: 'reading' })).items.length === 2
    && passages.facets.source.real === 4 && passages.facets.source.mock === 1
    && JSON.stringify((await frequency.passages(adoptEntry, { type: 'reading' })).bySource) === JSON.stringify({ real: 2, mock: (await frequency.passages(adoptEntry, { source: 'mock', type: 'reading' })).total }))
  check('passages carry their sentences, sense facets and option (考点) flag',
    passages.items.find(item => item.groupId.endsWith('reading-b'))?.sentences.length === 2
    && passages.facets.senses['w:adopt#s2'] === 2 && passages.items.find(item => item.groupId.endsWith('cloze'))?.tested === true
    && (await frequency.passages(adoptEntry, { senseId: 'w:adopt#s2' })).items.length === 2)
  check('passages hide groups that have no stored sentence yet',
    (await frequency.passages({ ...adoptEntry, senses: [] }, {})).items.length === 0)
  check('group types follow the otter index contract keys', groupTypeOf('group:p:seven-choices') === 'sevenChoices'
    && groupTypeOf('group:p:grammar-fill') === 'grammarFill' && groupTypeOf('group:p:writing-short-error-correction') === 'errorCorrection'
    && groupTypeOf('group:p:reading') === 'reading')
  check('phrases and off-list words get their own level', levelOf({ headword: 'take off', kind: 'phrase' }, levels) === 'phrase'
    && levelOf({ headword: 'zebrafish', kind: 'word', lists: [] }, levels) === 'beyond')
  {
    const cold = createOtterFrequency({ otter, readShards: () => shards, levels })
    const first = cold.summary({ entryId: 'w:adopt', counts: { mock: 7 } })
    let ticked = false
    setImmediate(() => { ticked = true })
    const midway = !cold.summary({ entryId: 'w:adopt', counts: { mock: 7 } })
    await cold.ready()
    check('building the frequency index yields to the event loop instead of blocking requests', ticked && midway)
    check('the board does not sort by the undeduplicated mock count', (await cold.list({ sort: 'mock' })).sort === 'papers')
    const warm = cold.summary({ entryId: 'w:adopt', counts: { mock: 7 } })
    check('entry frequency summary warms in the background and then carries papers, years and the denominator',
      first === null && warm?.counts.papers === 3 && warm.realPapers === 3 && warm.years.length === 7)
  }
  check('frequency and passages routes are registered',
    Boolean(routeBy('GET', '/api/paper-dictionary/frequency')) && Boolean(routeBy('GET', '/api/paper-dictionary/entries/w%3Aadopt/passages')))
  {
    // The read switch: with the side index ready (the server's facade has ready, not available) the board is read in the
    // insights worker; QUESTION_BANK_OTTER_READS=git and a not-ready index keep the git data.
    const calls = []
    shareInsightsClient(() => ({ call: async (_index, op, args) => { calls.push(op); return { side: true, op, staff: args.staff } } }))
    // This fixture has no otter dictionary: the git board answers 503, which is fine here (only who answers counts).
    const settle = promise => promise.catch(error => ({ error: error.code }))
    try {
      const side = await settle(runtime.frequency({ query: { sort: 'real' }, context: { ...context, otterIndex: { ready: true } }, userId: 'local' }))
      check('the board reads the side index in the insights worker once it is ready', side?.side === true && calls.join() === 'otterBoard', JSON.stringify(side))
      const notReady = await settle(runtime.frequency({ query: { sort: 'real' }, context: { ...context, otterIndex: { ready: false } }, userId: 'local' }))
      const gitRuntime = createPaperDictionaryRuntime({ rootDir: temp, env: { QUESTION_BANK_PAPER_DICTIONARY_PATH: fixturePath, QUESTION_BANK_OTTER_READS: 'git' },
        loadSource: () => source })
      const rolledBack = await settle(gitRuntime.frequency({ query: { sort: 'real' }, context: { ...context, otterIndex: { ready: true } }, userId: 'local' }))
      check('a not-ready index and the git switch keep the git board', !notReady?.side && !rolledBack?.side && calls.length === 1)
    } finally {
      shareInsightsClient(null)
    }
  }
}

try {
  await verifyBrowser()
} catch (error) {
  failed += 1
  console.error(`FAIL browser dictionary harness\n  ${error?.stack || error}`)
}

rmSync(temp, { recursive: true, force: true })
if (failed > 0) {
  console.error(`FAILED ${failed}  passed ${passed}`)
  process.exit(1)
}
console.log(`OK ${passed}`)
