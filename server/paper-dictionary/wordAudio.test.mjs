import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ACCEPTED_FILE, buildTable, readEntries, readJson, readLedger, TABLE_FILE, tableText } from '../../scripts/word-audio/ledger.mjs'
import { checkStore } from '../../scripts/word-audio/check-store.mjs'
import { allowedAudioUrl, wordAudioUrl } from '../../shared/paper-dictionary/audioUrl.mjs'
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
  const { table } = buildTable({ rows: readLedger(), entries: readEntries(), accepted: readJson(ACCEPTED_FILE).items })
  assert.ok(readFileSync(TABLE_FILE, 'utf8') === tableText(table), 'word-audio.json 过时了，重跑 build-word-audio.mjs')
})
