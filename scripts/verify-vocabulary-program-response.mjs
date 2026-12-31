// 词汇课程接口的回包（BUB-706）：分批拼、只存压缩字节，内容和一口气拼的逐字相同。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync } from 'node:zlib'
import { PROGRAM_BATCH_ENTRIES, readVocabularyProgramResponse } from '../server/vocabulary/programResponse.mjs'
import { createVocabularyRoutes } from '../server/vocabulary/vocabularyRoutes.mjs'
import { ensureSharedVocabularyShape, getVocabularyProgram } from '../server/vocabulary/vocabularyStore.mjs'

const PROGRAM = 'gaokao-curriculum-3000-frequency-v1'
const temp = mkdtempSync(path.join(tmpdir(), 'eqb-vocabulary-program-'))
const dbPath = path.join(temp, 'bank.sqlite')
// 和 server/api.mjs 的 openDatabase 一样：等锁 0 毫秒，谁挡着谁就当场报错。
const open = ({ readOnly = true } = {}) => {
  const db = new DatabaseSync(dbPath, { readOnly })
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 0')
  return db
}
const withDb = (work, options = { readOnly: false }) => { const db = open(options); try { return work(db) } finally { db.close() } }
const wanted = (id = PROGRAM) => withDb(db => JSON.stringify({ program: getVocabularyProgram(db, id) }), { readOnly: true })
const text = bytes => gunzipSync(bytes).toString()
let clock = 0
const touch = db => db.prepare('UPDATE vocabulary_programs SET updated_at = ? WHERE id = ?').run(`2026-12-24T00:00:00.${String(++clock).padStart(3, '0')}Z`, PROGRAM)
// 模拟重新导入：所有词条的词义一起换，词表那一行的时间也换。
const reimport = mark => withDb(db => {
  db.exec('BEGIN')
  db.prepare('UPDATE vocabulary_entries SET teaching_sense = ? WHERE program_id = ?').run(mark, PROGRAM)
  touch(db)
  db.exec('COMMIT')
})
const marksIn = body => [...new Set(JSON.parse(body).program.entries.map(entry => entry.teachingSense))]

// 数查询：onPage 在每批词条读完后调。
let pages = []
let onPage = null
const counted = options => {
  const db = open(options)
  return new Proxy(db, { get(target, key) {
    if (key !== 'prepare') return typeof target[key] === 'function' ? target[key].bind(target) : target[key]
    return sql => {
      const statement = target.prepare(sql)
      if (!sql.includes('FROM vocabulary_entries')) return statement
      return { all: (...args) => { const rows = statement.all(...args); pages.push(rows.length); queueMicrotask(() => onPage?.()); return rows } }
    }
  } })
}
const read = (id = PROGRAM, from = counted) => { pages = []; return readVocabularyProgramResponse(from, id) }

try {
  withDb(ensureSharedVocabularyShape)
  const imported = spawnSync(process.execPath, ['scripts/vocabulary/import-gaokao-frequency-program.mjs', '--golden-sample', '--publish', '--db', dbPath,
    '--learning', 'data/vocabulary/gaokao-frequency-golden-learning-reviewed-v1.json',
    '--visual', 'data/vocabulary/gaokao-frequency-golden-visual-manifest-v1.json',
    '--american-audio', 'data/vocabulary/gaokao-frequency-golden-american-audio-manifest-v1.json',
    '--british-audio', 'data/vocabulary/gaokao-frequency-golden-british-audio-manifest-v1.json'],
  { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8' })
  assert.equal(imported.status, 0, imported.stderr || imported.stdout)
  // 金样本 90 个词，抄成 1,000 多个。
  withDb(db => {
    const columns = db.prepare('PRAGMA table_info(vocabulary_entries)').all().map(column => column.name)
    const changed = { id: "id || '-' || :copy", visual_key: "visual_key || '-' || :copy", audio_key: "audio_key || '-' || :copy", source_order: 'source_order + :copy * 100000' }
    const copy = db.prepare(`INSERT INTO vocabulary_entries (${columns.join()}) SELECT ${columns.map(name => changed[name] ?? name).join()}
      FROM vocabulary_entries WHERE program_id = :id AND rowid <= :last`)
    const last = db.prepare('SELECT MAX(rowid) AS last FROM vocabulary_entries').get().last
    db.exec('BEGIN')
    for (let at = 1; at <= 12; at += 1) copy.run({ copy: at, id: PROGRAM, last })
    db.exec('COMMIT')
  })
  const total = withDb(db => db.prepare('SELECT COUNT(*) AS n FROM vocabulary_entries').get().n)
  assert.ok(total > 1000, `${total}`)

  // 逐字相同；每批有上限；同时来的只拼一次；第二次不再读词条；存的是压缩字节。
  const before = wanted()
  const [first, second] = await Promise.all([read(), readVocabularyProgramResponse(counted, PROGRAM)])
  assert.equal(text(first), before)
  assert.equal(first, second, 'two readers at once share one computation')
  assert.equal(pages.reduce((sum, n) => sum + n, 0), total, 'every entry is read once')
  assert.ok(Math.max(...pages) <= PROGRAM_BATCH_ENTRIES && PROGRAM_BATCH_ENTRIES <= 50, `${Math.max(...pages)} entries at once`)
  assert.equal(await read(), first)
  assert.deepEqual(pages, [], 'the second request reads no entry')
  assert.ok(first.length < before.length / 5, 'only the compressed bytes are kept')
  console.log(`PASS ${total} entries in batches of ${PROGRAM_BATCH_ENTRIES}, same body as in one go, kept compressed (${before.length} -> ${first.length})`)

  // 重新导入后马上是新的；拼到一半换了词表，不出半新半旧；每次都换就一口气拼一份，不留。
  reimport('one')
  assert.deepEqual(marksIn(text(await read())), ['one'])
  const changing = async times => {
    reimport(`start-${times}`)
    let left = times
    let seen = 0
    onPage = () => { seen += 1; if (seen % 4 === 3 && left > 0) { left -= 1; reimport(`moved-${times}-${left}`) } }
    try { return text(await read()) } finally { onPage = null }
  }
  assert.deepEqual(marksIn(await changing(1)), ['moved-1-0'])
  // 中途的每次重导都是别的连接在写：等锁 0 毫秒也写得进，说明让出时没占着库。
  const restless = await changing(1000)
  assert.equal(marksIn(restless).length, 1, 'one version only')
  assert.equal(text(await read()), wanted())
  assert.ok(pages.length > 0, 'a body read while the program kept changing is not kept')
  reimport(marksIn(restless)[0])
  assert.equal(restless, wanted(), 'the one-go fallback gives the same body')
  console.log('PASS re-import: new body at once, never half old half new, other connections can write between batches')

  // 出错：合用的人都拿到错，下一次重新拼。
  reimport('broken')
  onPage = null
  const broken = options => { const db = counted(options); return new Proxy(db, { get: (target, key) => key === 'prepare'
    ? sql => { if (sql.includes('FROM vocabulary_entries')) throw new Error('read failed'); return target.prepare(sql) } : target[key] }) }
  const failed = await Promise.allSettled([read(PROGRAM, broken), readVocabularyProgramResponse(broken, PROGRAM)])
  assert.ok(failed.every(item => item.status === 'rejected' && item.reason.message === 'read failed'))
  assert.equal(text(await read()), wanted())
  assert.equal(await read('no-such-program'), null)
  console.log('PASS a failure is not kept, an unknown program is null')

  // 接口：收不收 gzip 内容都一样；没有这本是 404。
  const route = createVocabularyRoutes().find(item => item.method === 'GET' && item.pattern.test(`/api/vocabulary/programs/${PROGRAM}`))
  const context = { openDatabase: open, sendJson: (response, status, body) => { response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(body)) } }
  const outcomes = []
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://local')
    outcomes.push(Promise.resolve(route.handle({ request, response, url, match: url.pathname.match(route.pattern), context }))
      .then(() => 'ok', error => { response.destroy(error); return error.code ?? error.message }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const get = (id, headers) => new Promise((resolve, reject) => http.get({ port: server.address().port, path: `/api/vocabulary/programs/${id}`, headers }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk)).on('error', reject).on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }))
    }).on('error', reject))
    const zipped = await get(PROGRAM, { 'accept-encoding': 'gzip, br' })
    assert.equal(zipped.headers['content-encoding'], 'gzip')
    assert.match(zipped.headers.vary, /Accept-Encoding/i)
    assert.equal(text(zipped.body), wanted())
    for (const headers of [{}, { 'accept-encoding': 'identity' }, { 'accept-encoding': 'gzip;q=0' }]) {
      const plain = await get(PROGRAM, headers)
      assert.equal(plain.headers['content-encoding'], undefined)
      assert.equal(plain.headers['content-type'], 'application/json; charset=utf-8')
      assert.equal(plain.body.toString(), wanted())
    }
    const missing = await get('no-such-program', {})
    assert.deepEqual([missing.status, JSON.parse(missing.body)], [404, { error: 'program_not_found' }])
    // 不收 gzip 的人下载到一半走了：不当成接口出错。
    await new Promise(resolve => http.get({ port: server.address().port, path: `/api/vocabulary/programs/${PROGRAM}` }, response => {
      response.once('data', () => { response.destroy(); resolve() })
    }))
    assert.deepEqual([...new Set(await Promise.all(outcomes))], ['ok'])
  } finally { server.close(); server.closeAllConnections() }
  console.log('PASS route: same body with and without gzip, unknown program 404, a reader who leaves is no error')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
