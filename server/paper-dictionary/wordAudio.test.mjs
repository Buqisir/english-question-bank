import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ACCEPTED_FILE, audioIdOf, buildTable, readEntries, readJson, readLedger, TABLE_FILE, tableText } from '../../scripts/word-audio/ledger.mjs'
import { PROGRAM_FILE, buildProgramAudio, programWords } from '../../scripts/word-audio/programs.mjs'
import { checkStore } from '../../scripts/word-audio/check-store.mjs'
import { allowedAudioUrl, wordAudioUrl } from '../../shared/paper-dictionary/audioUrl.mjs'
import { applyVocabularyAudio, programAudioOf } from '../vocabulary/programAudio.mjs'
import { framesOf, joinWords, stalePairs } from '../../scripts/word-audio/pairs.mjs'
import { handleWordAudio, withWordAudio, wordAudioOf } from './wordAudio.mjs'

const hash = text => createHash('sha256').update(text).digest('hex')
const id = text => hash(text).slice(0, 32)

test('the table hangs a recording on its reading, never on another reading or a changed one', () => {
  const entries = new Map([
    ['w:row', { entryId: 'w:row', kind: 'word', headword: 'row', pronunciations: [{ pronunciationId: 'w:row#p', ipa: { uk: '/rəʊ/', us: '/roʊ/' } }] }],
    ['w:color', { entryId: 'w:color', kind: 'word', headword: 'color', pronunciations: [{ pronunciationId: 'w:color#p', ipa: { uk: '/ˈkʌlə/', us: '/ˈkʌlər/' } }] }],
    ['p:drag on', { entryId: 'p:drag on', kind: 'phrase', headword: 'drag on' }],
  ])
  const row = (name, accent, text, ipa, keys, more = {}) => ({ sha256: hash(name), bytes: '1', batch: 'one', item: name, accent, text, ipa, review: 'pass', keys, headword: text, ...more })
  const rows = [
    row('row-uk', 'british', 'row', '/rəʊ/', 'w:row#p'),
    row('row-us-wrong', 'american', 'row', '/raʊ/', 'w:row#p'),
    row('color-uk', 'british', 'color', '/ˈkʌlə/', 'w:color#p'),
    row('colour-uk', 'british', 'colour', '/ˈkʌlə/', 'w:color#p'),
    row('color-us-held', 'american', 'color', '/ˈkʌlər/', 'w:color#p', { review: 'held' }),
    row('drag-uk', 'british', 'drag on', '', 'p:drag@on'),
    row('drag-us', 'american', 'drag on', '', 'w:gone#p'),
  ]
  const built = more => buildTable({ rows: [...rows, ...more], entries, accepted: [], formIpa: {}, formRows: [] })
  const first = built([])
  assert.deepEqual(first.table, { 'w:color#p': [id('color-uk'), null], 'w:row#p': [id('row-uk'), null] })
  assert.deepEqual(first.dropped.map(({ item }) => item), ['row-us-wrong', 'drag-uk', 'drag-us'])
  // 重录追加在后面，用后一份。
  assert.deepEqual(built([row('row-uk-2', 'british', 'row', '/rəʊ/', 'w:row#p', { batch: 'two' })]).table['w:row#p'], [id('row-uk-2'), null])
})

test('a phrase borrows the recording of the hyphenated word it spells, km borrows kilometre, and an own recording wins', () => {
  const word = (key, headword, uk) => [key, { entryId: key, kind: 'word', headword, pronunciations: [{ pronunciationId: `${key}#p-main`, ipa: { uk, us: uk } }] }]
  const phrase = (key, headword) => [key, { entryId: key, kind: 'phrase', headword }]
  const entries = [word('w:present-day', 'present-day', '/a/'), phrase('p:present', 'present day'), phrase('p:other', 'other day'), phrase('p:own', 'own goal'), word('w:own-goal', 'own-goal', '/b/'),
    word('w:kilometre', 'kilometre', '/k/'), word('w:km', 'km', '/k/')]
  const row = (name, text, ipa, keys) => ({ sha256: hash(name), batch: 'one', item: name, accent: 'british', text, ipa, review: 'machine', keys, headword: text })
  const rows = [row('pd', 'present-day', '/a/', 'w:present-day#p-main'), row('og', 'own-goal', '/b/', 'w:own-goal#p-main'), row('own', 'own goal', '', 'p:own'), row('k', 'kilometre', '/k/', 'w:kilometre#p-main'), row('lost', 'an', '/c/', '')]
  const build = map => buildTable({ rows, entries: new Map(map), accepted: [], formIpa: {}, formRows: [] })
  const { table, dropped } = build(entries)
  assert.deepEqual(table['p:present'], [id('pd'), null])
  assert.deepEqual(table['p:own'], [id('own'), null])
  assert.equal(table['p:other'], undefined)
  assert.deepEqual(table['w:km#p-main'], [id('k'), null])
  assert.deepEqual(dropped.map(({ item }) => item), ['lost'], 'a recording without a reading is listed, not lost')
  assert.equal(build([...entries.slice(0, -1), word('w:km', 'km', '/other/')]).table['w:km#p-main'], undefined)
})

test('the vocabulary lists play the new recordings, and keep the old one only for a side without', () => {
  const old = accent => ({ key: 'k', version: 'google', path: `/old-${accent}.mp3`, voice: 'v' })
  const table = readJson(PROGRAM_FILE)
  const both = 'gaokao-frequency-0002-be'
  const renewed = applyVocabularyAudio({ id: both, audio: old('us'), audioVariants: { american: old('us'), british: old('uk') } })
  assert.deepEqual([renewed.audio.path, renewed.audioVariants.american.path, renewed.audioVariants.british.path, renewed.audio.key], [wordAudioUrl(table[both][1]), wordAudioUrl(table[both][1]), wordAudioUrl(table[both][0]), 'k'])
  // 万唯词表原来没有英音地址。一张卡两个词的地址不一样，另有一条测。
  const wanwei = Object.keys(table).find(key => key.startsWith('wanwei-') && table[key].every(id => id && !id.includes('-')))
  assert.equal(applyVocabularyAudio({ id: wanwei, audio: old('us') }).audioVariants.british.path, wordAudioUrl(table[wanwei][0]))
  // 只录了英音的：词表里现在没有这样的词，用造的。
  const half = { british: '/new-uk.mp3', american: null }
  const mixed = applyVocabularyAudio({ id: both, audio: old('us'), audioVariants: { american: old('us'), british: old('uk') } }, () => half)
  assert.deepEqual([mixed.audio.path, mixed.audioVariants.british.path], ['/old-us.mp3', '/new-uk.mp3'])
  const untouched = { id: 'unknown', audio: old('us') }
  assert.equal(applyVocabularyAudio(untouched), untouched)
})

test('entries get the new recording per accent and keep an older one for the missing side', () => {
  const entry = { entryId: 'w:accent', kind: 'word', pronunciations: [{ pronunciationId: 'w:none#p', ipa: {}, audio: { uk: '/old-uk.mp3', us: null } }] }
  assert.deepEqual(withWordAudio(entry).pronunciations[0].audio, { uk: '/old-uk.mp3', us: null })
  assert.equal(wordAudioOf('w:none#p'), null)
  // 部署前打开的旧页面直接读 audio.uk：没有录音也要是对象。
  assert.deepEqual(withWordAudio({ entryId: 'w:x', kind: 'word', pronunciations: [{ pronunciationId: 'w:none#p' }] }).pronunciations[0].audio, { uk: null, us: null })
  // 真实词条：英美不能对调，新录音盖过旧的，几种读音各是各的，短语挂在词条上。
  const table = readJson(TABLE_FILE)
  const urls = key => ({ uk: wordAudioUrl(table[key][0]), us: wordAudioUrl(table[key][1]) })
  const ledger = new Map(readLedger().map(row => [row.sha256.slice(0, 32), row]))
  for (const key of ['w:record#p-nominal', 'w:indicate#p-main', 'w:give-up']) {
    assert.deepEqual(table[key].map(one => ledger.get(one).accent), ['british', 'american'], key)
  }
  const old = { uk: '/old-uk.mp3', us: '/old-us.mp3' }
  const record = withWordAudio({ ...readEntries().get('w:record'), pronunciations: readEntries().get('w:record').pronunciations.map(item => ({ ...item, audio: old })) })
  assert.ok(record.pronunciations.length > 1)
  for (const item of record.pronunciations) assert.deepEqual(item.audio, urls(item.pronunciationId))
  assert.notDeepEqual(record.pronunciations[0].audio, record.pronunciations[1].audio)
  assert.deepEqual(record.audio, { uk: null, us: null })
  assert.deepEqual(withWordAudio(readEntries().get('w:give-up')).audio, urls('w:give-up'))
  assert.equal(allowedAudioUrl(wordAudioUrl(id('a'))), `/api/word-audio/${id('a')}.mp3`)
  assert.equal(allowedAudioUrl(`/api/word-audio/${id('a')}.mp3/../x`), null)
})

test('the route serves whole files and ranges, and nothing outside the folder', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'word-audio-'))
  const server = http.createServer((request, response) => { if (!handleWordAudio(request, response, new URL(request.url, 'http://x').pathname, dir)) response.writeHead(418).end() })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }) })
  writeFileSync(path.join(dir, `${id('sound')}.mp3`), 'sound')
  const get = (url, init) => fetch(`http://127.0.0.1:${server.address().port}${url}`, init)
  const url = wordAudioUrl(id('sound'))
  const whole = await get(url)
  assert.deepEqual([whole.status, whole.headers.get('content-type'), whole.headers.get('cache-control'), await whole.text()], [200, 'audio/mpeg', 'public, max-age=31536000, immutable', 'sound'])
  const part = await get(url, { headers: { range: 'bytes=1-2' } })
  assert.deepEqual([part.status, await part.text()], [206, 'ou'])
  assert.equal((await get(url, { method: 'HEAD' })).status, 200)
  for (const [bad, init] of [[wordAudioUrl(id('none'))], ['/api/word-audio/..%2f..%2fpackage.json'], [url, { method: 'POST' }]]) {
    const refused = await get(bad, init)
    assert.deepEqual([refused.status, refused.headers.get('cache-control')], [404, 'no-store'], bad)
  }
  writeFileSync(path.join(dir, `${id('empty')}.mp3`), '')
  assert.equal((await get(wordAudioUrl(id('empty')))).status, 404)
  assert.equal((await get(`${url}?clip=0,1`)).status, 404)
  assert.equal((await get('/api/other')).status, 418)

  const rows = [{ sha256: hash('sound'), bytes: '5' }, { sha256: hash('gone'), bytes: '4' }]
  writeFileSync(path.join(dir, 'extra.mp3'), 'x')
  assert.deepEqual(checkStore(dir, rows), { listed: 2, missing: [`${id('gone')}.mp3`], damaged: [], extra: [`${id('empty')}.mp3`, 'extra.mp3'].sort() })
  writeFileSync(path.join(dir, `${id('sound')}.mp3`), 'soynd')
  assert.deepEqual(checkStore(dir, rows).damaged, [`${id('sound')}.mp3`])
})

test('the committed table is what the ledger and today\'s dictionary give', () => {
  // 改了词典的音标、编号或短语写法，要重跑 node scripts/word-audio/build-word-audio.mjs，不然会放错音。
  const rows = readLedger(), entries = readEntries()
  const { table } = buildTable({ rows, entries, accepted: readJson(ACCEPTED_FILE).items })
  assert.ok(readFileSync(TABLE_FILE, 'utf8') === tableText(table), 'word-audio.json 过时了，重跑 build-word-audio.mjs')
  const programs = buildProgramAudio({ words: programWords(), entries, table, rows })
  assert.ok(readFileSync(PROGRAM_FILE, 'utf8') === tableText(programs.table), 'program-audio.json 过时了，重跑 build-word-audio.mjs')
  assert.deepEqual(stalePairs(programs.table), [], '两个词接成的录音过时了，重跑 build-word-audio.mjs')
})

test('a card with two words plays both recordings, one after the other', () => {
  const { british, american } = programAudioOf('wanwei-basic-0487-actor---actress')
  for (const url of [british, american]) {
    const [, first, second] = /^\/vocabulary-assets\/word-pairs-v1\/([0-9a-f]{32})-([0-9a-f]{32})\.mp3$/.exec(url)
    assert.notEqual(first, second)
    framesOf(readFileSync(new URL(`../../app/public${url}`, import.meta.url)))
  }
  const frame = mark => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0xc0]), Buffer.alloc(413, mark)])
  const info = frame(0)
  info.write('Info', 21, 'latin1')
  // 记总长的那一帧要去掉：留着的话播放器只放头一个词。
  const marks = framesOf(joinWords(Buffer.concat([info, frame(1)]), Buffer.concat([info, frame(2)]))).map(item => item[9])
  assert.deepEqual([marks[0], marks.at(-1), marks.slice(1, -1).every(mark => mark === 0), marks.length > 4], [1, 2, true, true])
  assert.throws(() => framesOf(Buffer.from('not an mp3')))
  // a / an 两个都是弱读：a 用 #p-main 那条，an 只用按 /ən/ 录的，不拿重读的 /æn/ 配。
  const weakAn = side => audioIdOf(readLedger().filter(row => row.text === 'an' && row.ipa === '/ən/' && row.accent === side).at(-1).sha256)
  const weakA = readJson(TABLE_FILE)['w:a#p-main']
  assert.deepEqual(readJson(PROGRAM_FILE)['wanwei-core-0001-a---an'], [`${weakA[0]}-${weakAn('british')}`, `${weakA[1]}-${weakAn('american')}`])
})
